import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const helper = fileURLToPath(new URL("../bin/captain-filesystem.exe", import.meta.url));
const nativePath = (file: string) => path.toNamespacedPath(path.resolve(file));
const options = { windowsHide: true, maxBuffer: 1024 * 1024 };

export async function readWindowsAcl(file: string): Promise<string> {
  if (process.platform !== "win32") throw new Error("Windows ACL inspection is unavailable on this platform");
  let descriptor: string;
  try {
    descriptor = (await exec(helper, ["read-acl", nativePath(file)], { ...options, timeout: 30_000 })).stdout.trim();
  } catch (error) {
    throw new Error(`Windows ACL metadata could not be verified: ${file}`, { cause: error });
  }
  if (!descriptor.startsWith("O:") || !descriptor.includes("G:") || !descriptor.includes("D:")) {
    throw new Error(`Windows ACL metadata is incomplete: ${file}`);
  }
  return descriptor;
}

/** MoveFileW refuses an existing destination, including an empty directory. */
export async function moveWindowsDirectoryNoReplace(source: string, destination: string): Promise<void> {
  if (process.platform !== "win32") throw new Error("no-replace directory move requires Windows");
  try {
    await exec(helper, ["move-directory", nativePath(source), nativePath(destination)], { ...options, timeout: 300_000 });
  } catch (error) {
    throw new Error("Windows directory destination exists or the no-replace move was refused", { cause: error });
  }
}
