import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { moveWindowsDirectoryNoReplace, readWindowsAcl } from "../src/windows-filesystem.js";

const exec = promisify(execFile);
const windowsOnly = { skip: process.platform !== "win32" };

async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "captain-windows-fs-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function legacyAcl(file: string) {
  const powershell = path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0");
  const env = { ...process.env, CAPTAIN_TEST_ACL_PATH: file, PSModulePath: path.join(powershell, "Modules") };
  const script = "$ErrorActionPreference = 'Stop'; [Console]::Out.Write((Get-Acl -LiteralPath $env:CAPTAIN_TEST_ACL_PATH).Sddl)";
  return (await exec(path.join(powershell, "powershell.exe"), ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    env, windowsHide: true
  })).stdout.trim();
}

test("packaged Windows helper preserves legacy SDDL for inherited and protected ACLs", windowsOnly, async t => {
  const root = await fixture(t), directory = path.join(root, "été [literal] 目录");
  const file = path.join(directory, "asset's [literal].txt");
  await mkdir(directory);
  await writeFile(file, "payload");
  for (const entry of [directory, file]) {
    assert.equal(await readWindowsAcl(entry), await legacyAcl(entry));
  }

  const before = await legacyAcl(directory);
  const icacls = path.join(process.env.SystemRoot!, "System32", "icacls.exe");
  await exec(icacls, [directory, "/inheritance:d", "/grant", "*S-1-1-0:(OI)(CI)R"], { windowsHide: true });
  const inherited = path.join(directory, "created after inheritance change.txt");
  await writeFile(inherited, "payload");
  const protectedAcl = await legacyAcl(directory);
  assert.notEqual(protectedAcl, before);
  assert.equal(await readWindowsAcl(directory), protectedAcl);
  assert.equal(await readWindowsAcl(inherited), await legacyAcl(inherited));
  await assert.rejects(readWindowsAcl(path.join(root, "missing")), /ACL metadata could not be verified/);
});

test("packaged Windows helper reads long paths and moves the same directory without replacement", windowsOnly, async t => {
  const root = await fixture(t), short = path.join(root, "acl-reference.txt");
  const parent = path.join(root, ...Array.from({ length: 6 }, (_, index) => `component-${index}-${"x".repeat(32)}`));
  const source = path.join(parent, "source [literal]"), destination = path.join(parent, "destination [literal]");
  const file = path.join(source, "native long-path asset.txt"), collision = path.join(parent, "occupied.txt");
  assert.ok(file.length > 260);
  await mkdir(source, { recursive: true });
  await writeFile(short, "payload");
  await link(short, file);
  await writeFile(collision, "foreign");
  await mkdir(destination);
  const original = await lstat(source, { bigint: true });
  const foreign = await lstat(destination, { bigint: true });

  assert.equal(await readWindowsAcl(file), await legacyAcl(short));
  await assert.rejects(moveWindowsDirectoryNoReplace(source, collision), /no-replace move was refused/);
  await assert.rejects(moveWindowsDirectoryNoReplace(source, destination), /no-replace move was refused/);
  assert.equal(await readFile(collision, "utf8"), "foreign");
  assert.equal((await lstat(destination, { bigint: true })).ino, foreign.ino);
  assert.equal((await lstat(source, { bigint: true })).ino, original.ino);

  const available = path.join(parent, "vacant [literal]");
  await moveWindowsDirectoryNoReplace(source, available);
  const moved = await lstat(available, { bigint: true });
  assert.equal(moved.dev, original.dev);
  assert.equal(moved.ino, original.ino);
  assert.equal(await readFile(path.join(available, path.basename(file)), "utf8"), "payload");
  await assert.rejects(lstat(source), { code: "ENOENT" });
  await assert.rejects(moveWindowsDirectoryNoReplace(source, path.join(parent, "another vacant")), /no-replace move was refused/);
});

test("a relocated Windows runtime requires its own packaged filesystem helper", windowsOnly, async t => {
  const root = await fixture(t), dist = path.join(root, "dist"), bin = path.join(root, "bin");
  const installedModule = path.join(dist, "windows-filesystem.mjs");
  const source = path.join(root, "source"), target = path.join(root, "target");
  await Promise.all([mkdir(dist), mkdir(bin), mkdir(source)]);
  await copyFile(new URL("../dist/windows-filesystem.js", import.meta.url), installedModule);
  const installed = await import(pathToFileURL(installedModule).href) as typeof import("../src/windows-filesystem.js");

  const helperMissing = (error: any) => error.cause?.code === "ENOENT";
  await assert.rejects(installed.readWindowsAcl(source), helperMissing);
  await assert.rejects(installed.moveWindowsDirectoryNoReplace(source, target), helperMissing);
  assert.ok((await lstat(source)).isDirectory());
  await assert.rejects(lstat(target), { code: "ENOENT" });

  await copyFile(new URL("../bin/captain-filesystem.exe", import.meta.url), path.join(bin, "captain-filesystem.exe"));
  assert.equal(await installed.readWindowsAcl(source), await legacyAcl(source));
  await installed.moveWindowsDirectoryNoReplace(source, target);
  assert.ok((await lstat(target)).isDirectory());
});
