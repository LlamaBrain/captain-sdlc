import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  buildTaskEvidenceManifest,
  verifyTaskEvidenceCustody,
} from "../src/task-evidence.js";

const sourceRepository = { id: 101, fullName: "example/source" };
const destinationRepository = { id: 102, fullName: "example/evidence" };
const destinationCommit = "6".repeat(40);
const revisions = {
  tested: "1".repeat(40),
  testedTree: "2".repeat(40),
  base: "3".repeat(40),
  target: "4".repeat(40),
};
const publicPath = "proof/check.log";
const privatePath = "proof/private-diagnostics.log";
const localPath = "proof/local-original.log";
const publicBytes = Buffer.from("résultat\n", "utf8");
const privateBytes = Buffer.from("PRIVATE DIAGNOSTICS\n", "utf8");
const localBytes = Buffer.from("LOCAL ORIGINAL\n", "utf8");

function artifact(
  path: string,
  bytes: Uint8Array,
  visibility: "public-safe" | "private" | "local-only",
  required: boolean,
) {
  return { path, mediaType: "text/plain", encoding: "utf8" as const, visibility, required, bytes };
}

function evidenceInput(attemptId: string, outcome: "failed" | "passed" = "passed") {
  return {
    binding: {
      repository: sourceRepository,
      taskId: "task-101",
      intentId: "intent-101",
      runId: "run-qualification",
      attemptId,
    },
    revisions: { ...revisions },
    verification: {
      producer: "captain",
      version: "0.19.2",
      scenario: "interrupted compaction",
      phase: "qualification",
      check: "independent verification",
      outcome,
      recordedAt: "2026-12-24T18:00:00.000Z",
    },
    artifacts: [
      artifact(publicPath, publicBytes, "public-safe", true),
      artifact(privatePath, privateBytes, "private", false),
      artifact(localPath, localBytes, "local-only", false),
    ],
  };
}

function selection(visibility: "public" | "private" = "public", selectedPaths = [publicPath]) {
  return { repository: destinationRepository, visibility, commit: destinationCommit, selectedPaths };
}

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

type ArtifactRead = { repository: typeof destinationRepository; commit: string; path: string };
type ArtifactReply = ArtifactRead & { bytes: Uint8Array };

function independentReader({
  visibility = "public",
  retrieve = (request: ArtifactRead) => ({ ...request, bytes: Buffer.from(publicBytes) }),
}: {
  visibility?: "public" | "private";
  retrieve?: (request: ArtifactRead) => ArtifactReply;
} = {}) {
  const repositoryReads: Array<typeof destinationRepository> = [];
  const artifactReads: ArtifactRead[] = [];
  return {
    repositoryReads,
    artifactReads,
    async getRepository(repository: typeof destinationRepository) {
      repositoryReads.push(repository);
      return { repository: destinationRepository, visibility };
    },
    async readArtifact(request: ArtifactRead) {
      artifactReads.push(request);
      return retrieve(request);
    },
  };
}

function requireOriginal(result: Awaited<ReturnType<typeof verifyTaskEvidenceCustody>>) {
  assert.equal(result.state, "blocked");
  assert.equal(result.retainOriginal, true);
  assert.equal(result.reference, undefined);
}

test("a versioned manifest binds producer, task, attempt, and independent revision facts", () => {
  const failedInput = evidenceInput("attempt-1", "failed");
  const passedInput = evidenceInput("attempt-2", "passed");
  const privateStagingPath = "C:/captain-private/local-original.log";
  const rawPrivatePrompt = "private operator prompt";
  const locallyAnnotatedInput = { ...failedInput, privateStagingPath, rawPrivatePrompt };
  const failed = buildTaskEvidenceManifest(locallyAnnotatedInput);
  const passed = buildTaskEvidenceManifest({
    ...passedInput,
    revisions: { ...passedInput.revisions, integrated: "5".repeat(40) },
  });

  assert.equal(failed.schemaVersion, 1);
  assert.deepEqual(failed.binding, failedInput.binding);
  assert.deepEqual(passed.binding, passedInput.binding);
  assert.equal(failed.revisions.tested, passed.revisions.tested);
  assert.deepEqual(failed.revisions, revisions);
  assert.deepEqual(passed.revisions, { ...revisions, integrated: "5".repeat(40) });
  assert.deepEqual(failed.verification, failedInput.verification);
  assert.deepEqual(passed.verification, passedInput.verification);
  assert.deepEqual(failed.artifacts.find((item) => item.path === publicPath), {
    path: publicPath,
    mediaType: "text/plain",
    encoding: "utf8",
    visibility: "public-safe",
    required: true,
    bytes: publicBytes.byteLength,
    sha256: digest(publicBytes),
  });
  assert.deepEqual(buildTaskEvidenceManifest(failedInput), failed);
  for (const privateValue of [privateStagingPath, rawPrivatePrompt, privateBytes.toString()]) {
    assert.ok(!JSON.stringify(failed).includes(privateValue));
  }
});

test("verified custody references exactly the selected immutable public-safe payload", async () => {
  const input = evidenceInput("attempt-2");
  const manifest = buildTaskEvidenceManifest(input);
  const reader = independentReader();
  const result = await verifyTaskEvidenceCustody(manifest, selection(), reader);

  assert.equal(result.state, "verified");
  assert.deepEqual(reader.repositoryReads, [destinationRepository]);
  assert.deepEqual(reader.artifactReads, [{
    repository: destinationRepository,
    commit: destinationCommit,
    path: publicPath,
  }]);
  assert.deepEqual(result.reference?.binding, input.binding);
  assert.deepEqual(result.reference?.destination, {
    repository: destinationRepository,
    visibility: "public",
    commit: destinationCommit,
  });
  assert.deepEqual(result.reference?.artifacts, [{
    path: publicPath,
    bytes: publicBytes.byteLength,
    sha256: digest(publicBytes),
  }]);
  for (const privateValue of [privatePath, localPath, digest(privateBytes), digest(localBytes)]) {
    assert.ok(!JSON.stringify(result.reference).includes(privateValue));
  }
});

test("custody rejects insufficient or unsafe visibility and never retrieves denied payloads", async () => {
  const manifest = buildTaskEvidenceManifest(evidenceInput("attempt-2"));

  const privateBecamePublic = independentReader({ visibility: "public" });
  requireOriginal(await verifyTaskEvidenceCustody(
    manifest,
    selection("private", [publicPath, privatePath]),
    privateBecamePublic,
  ));
  assert.deepEqual(privateBecamePublic.repositoryReads, [destinationRepository]);
  assert.deepEqual(privateBecamePublic.artifactReads, []);

  for (const unsafeSelection of [
    selection("public", [publicPath, privatePath]),
    selection("private", [publicPath, localPath]),
    selection("public", []),
  ]) {
    const reader = independentReader({ visibility: unsafeSelection.visibility });
    requireOriginal(await verifyTaskEvidenceCustody(manifest, unsafeSelection, reader));
    assert.deepEqual(reader.artifactReads, []);
  }

  const localOnly = buildTaskEvidenceManifest({
    ...evidenceInput("attempt-2"),
    artifacts: [artifact(localPath, localBytes, "local-only", true)],
  });
  const localReader = independentReader({ visibility: "private" });
  requireOriginal(await verifyTaskEvidenceCustody(localOnly, selection("private", [localPath]), localReader));
  assert.deepEqual(localReader.repositoryReads, []);
  assert.deepEqual(localReader.artifactReads, []);
});

test("custody requires canonical artifact paths and an immutable destination commit", async () => {
  const input = evidenceInput("attempt-2");
  for (const path of ["../outside.log", "proof/../outside.log", "C:/outside.log", "proof\\check.log"]) {
    assert.throws(() => buildTaskEvidenceManifest({
      ...input,
      artifacts: [artifact(path, publicBytes, "public-safe", true)],
    }));
  }

  const manifest = buildTaskEvidenceManifest(input);
  const reader = independentReader();
  requireOriginal(await verifyTaskEvidenceCustody(manifest, { ...selection(), commit: "refs/heads/main" }, reader));
  assert.deepEqual(reader.repositoryReads, []);
  assert.deepEqual(reader.artifactReads, []);
});

test("denied or inexact readback preserves every required original and creates no custody reference", async () => {
  const input = evidenceInput("attempt-2");
  const manifest = buildTaskEvidenceManifest({
    ...input,
    artifacts: [
      artifact(publicPath, publicBytes, "public-safe", true),
      artifact(privatePath, privateBytes, "private", true),
    ],
  });
  const privateSelection = selection("private", [publicPath, privatePath]);
  const retrieveExact = (request: ArtifactRead) => ({
    ...request,
    bytes: Buffer.from(request.path === publicPath ? publicBytes : privateBytes),
  });
  const privateReader = independentReader({ visibility: "private", retrieve: retrieveExact });
  requireOriginal(await verifyTaskEvidenceCustody(manifest, selection("private"), privateReader));
  assert.deepEqual(privateReader.artifactReads, []);
  const verified = await verifyTaskEvidenceCustody(manifest, privateSelection, privateReader);
  assert.equal(verified.state, "verified");
  assert.deepEqual(verified.reference?.artifacts.map((item) => item.path).sort(), [publicPath, privatePath].sort());

  const defects: Array<[string, (reply: ArtifactReply) => ArtifactReply]> = [
    ["denied", () => { throw new Error("denied"); }],
    ["different repository", (reply) => ({ ...reply, repository: sourceRepository })],
    ["different commit", (reply) => ({ ...reply, commit: "7".repeat(40) })],
    ["different path", (reply) => ({ ...reply, path: "proof/another-artifact.log" })],
    ["different length", (reply) => ({ ...reply, bytes: Buffer.alloc(privateBytes.byteLength - 1) })],
    ["same length with different digest", (reply) => ({ ...reply, bytes: Buffer.alloc(privateBytes.byteLength) })],
  ];
  for (const [description, corrupt] of defects) {
    const reader = independentReader({
      visibility: "private",
      retrieve: (request) => request.path === publicPath
        ? { ...request, bytes: Buffer.from(publicBytes) }
        : corrupt({ ...request, bytes: Buffer.from(privateBytes) }),
    });
    const result = await verifyTaskEvidenceCustody(manifest, privateSelection, reader);
    assert.ok(reader.artifactReads.some((request) => request.path === privatePath), description);
    requireOriginal(result);
  }
});
