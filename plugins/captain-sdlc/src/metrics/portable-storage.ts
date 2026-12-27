import { randomUUID } from "node:crypto";
import { link, mkdir, open, realpath, unlink } from "node:fs/promises";
import path from "node:path";
import { readMetricsInput } from "./input.js";
import { buildPortableMetrics, type PortableMetricsExportOptions } from "./portable.js";

async function publishBytes(target: string, content: Buffer) {
  const temporary = target + "." + randomUUID() + ".tmp";
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, target);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const prior = await readMetricsInput(target, content.byteLength, true);
      if (!Buffer.from(prior, "utf8").equals(content)) throw new Error("Portable metrics destination already contains different bytes");
    }
  } finally {
    await unlink(temporary);
  }
}

async function canonicalDestination(directory: string): Promise<string> {
  try {
    return await realpath(directory);
  } catch (error) {
    const parent = path.dirname(directory);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === directory) throw error;
    return path.join(await canonicalDestination(parent), path.basename(directory));
  }
}
/** Publish the manifest last, so local readers only discover a completed pair. */
export async function writePortableMetrics(directory: string, options: PortableMetricsExportOptions) {
  const output = buildPortableMetrics(options);
  directory = path.resolve(directory);
  if (path.relative(directory, await canonicalDestination(directory)) !== "") {
    throw new Error("Portable metrics destination must use real directories");
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if (path.relative(directory, await realpath(directory)) !== "") throw new Error("Portable metrics destination changed");
  await publishBytes(path.join(directory, "bundle.json"), output.bundle);
  await publishBytes(path.join(directory, "manifest.json"), output.manifest);
  return { manifest: output.manifestDigest, bundle: output.bundleDigest };
}
