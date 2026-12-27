import { createHash } from "node:crypto";
import { lstat, open, realpath } from "node:fs/promises";
import path from "node:path";
import type { RepositoryNativeEvidencePolicy } from "./repository-native-policy.js";
import { validArtifactPath, type TaskEvidenceManifest } from "./task-evidence.js";

type Artifact = TaskEvidenceManifest["artifacts"][number];
export type EvidenceCaptureFile = Omit<Artifact, "bytes"> & { sourcePath: string; byteLength: number };

const maxBlobBytes = 9_000_000;
const maxFiles = 32;
const samePath = (left: string, right: string) => process.platform === "win32"
  ? left.toLowerCase() === right.toLowerCase() : left === right;

async function readCapture(root: string, source: EvidenceCaptureFile) {
  const { sourcePath, byteLength, sha256 } = source;
  let filename = root;
  for (const name of sourcePath.split("/")) {
    filename = path.join(filename, name);
    if ((await lstat(filename)).isSymbolicLink()) throw new Error("Evidence selection crosses a link or reparse point");
  }
  if (!samePath(await realpath(filename), filename)) throw new Error("Evidence selection crosses a link or reparse point");
  const entry = await lstat(filename, { bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n || entry.size !== BigInt(byteLength)) {
    throw new Error("Evidence selection changed or is not a singly linked regular file");
  }
  const fd = await open(filename, "r");
  try {
    const before = await fd.stat({ bigint: true });
    if (entry.dev !== before.dev || entry.ino !== before.ino || entry.mtimeNs !== before.mtimeNs || entry.ctimeNs !== before.ctimeNs) {
      throw new Error("Evidence file changed before readback");
    }
    const bytes = Buffer.alloc(byteLength + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    const observed = bytes.subarray(0, offset);
    const after = await fd.stat({ bigint: true });
    if (observed.byteLength !== byteLength || createHash("sha256").update(observed).digest("hex") !== sha256 ||
        before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs || before.size !== after.size ||
        !samePath(await realpath(filename), filename)) throw new Error("Evidence changed from the exact selected bytes");
    return observed;
  } finally {
    await fd.close();
  }
}

/** Read only preselected output bytes within the committed evidence policy. */
export async function readTaskEvidenceCapture(worktree: string, policy: RepositoryNativeEvidencePolicy,
    selection: readonly EvidenceCaptureFile[]) {
  if (selection.length > maxFiles || selection.some(file => !Number.isSafeInteger(file.byteLength) ||
      file.byteLength < 0 || file.byteLength > maxBlobBytes) ||
      selection.reduce((bytes, file) => bytes + file.byteLength, 0) > policy.maxSelectedBytes) {
    throw new Error("Selected captures exceed the configured evidence byte budget");
  }
  for (const { sourcePath, sha256 } of selection) {
    if (!validArtifactPath(sourcePath) || !policy.sourceRoots.some(allowed => sourcePath.startsWith(`${allowed}/`))) {
      throw new Error("Select a file inside a registered evidence root");
    }
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error("Evidence selection requires the exact SHA-256");
  }
  if (!selection.length) return [];
  const root = await realpath(worktree);
  if (!samePath(root, path.resolve(worktree)) || (await lstat(worktree)).isSymbolicLink()) {
    throw new Error("Evidence worktree is a link or reparse point");
  }
  const artifacts = [];
  for (const file of selection) {
    const { path, mediaType, encoding, visibility, required } = file;
    artifacts.push({ path, mediaType, encoding, visibility, required, bytes: await readCapture(root, file) });
  }
  return artifacts;
}
