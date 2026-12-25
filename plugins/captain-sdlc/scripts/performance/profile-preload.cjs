"use strict";

const childProcess = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsPromises = require("node:fs/promises");
const { syncBuiltinESMExports } = require("node:module");
const path = require("node:path");
const timers = require("node:timers/promises");

const output = process.env.CAPTAIN_PROFILE_OUTPUT;
const stringify = JSON.stringify;
const writeFileSync = fs.writeFileSync;
const operations = {};

function record(operation, started) {
  const entry = operations[operation] ??= { count: 0, ms: 0 };
  entry.count++;
  entry.ms += performance.now() - started;
}

const gitVerbs = new Set([
  "add", "branch", "cat-file", "check-attr", "check-ignore", "checkout", "clone",
  "commit", "config", "diff", "diff-tree", "fetch", "for-each-ref", "hash-object",
  "init", "lfs", "log", "ls-files", "ls-tree", "merge", "merge-base", "read-tree",
  "rev-parse", "show", "show-ref", "status", "symbolic-ref", "update-index",
  "update-ref", "version", "worktree", "write-tree", "--version",
]);

function classify(file, args = [], envPairs = []) {
  const binary = path.basename(file ?? "").toLowerCase().replace(/\.exe$/, "");
  switch (binary) {
    case "git": {
      let index = 0;
      while (index < args.length && args[index].startsWith("-") && args[index] !== "--version") {
        index += args[index] === "-c" || args[index] === "-C" ? 2 : 1;
      }
      return "process.git." + (gitVerbs.has(args[index]) ? args[index] : "other");
    }
    case "git-lfs": return "process.git-lfs";
    case "powershell":
    case "pwsh":
      if (envPairs.some(value => value.startsWith("CAPTAIN_LFS_ACL_PATH=")) ||
          args.some(value => /\bGet-Acl\b/i.test(value))) return "process.powershell.acl";
      if (envPairs.some(value => value.startsWith("CAPTAIN_LFS_MOVE_SOURCE=")) ||
          args.some(value => value.includes("CaptainMoveDirectory"))) return "process.powershell.move";
      return "process.powershell.other";
    case "captain-windows-fs":
    case "captain-filesystem":
    case "captain-winfs":
      return "process.native-fs." + (["read-acl", "move-directory"].includes(args[0]) ? args[0] : "other");
    case "node":
    case "cmd":
    case "csc":
    case "dotnet":
    case "esbuild": return "process." + binary;
    default: return "process.other";
  }
}

function timedSync(object, key, operation) {
  const original = object[key];
  object[key] = function (...args) {
    const name = typeof operation === "function" ? operation(args) : operation;
    const started = performance.now();
    try {
      return original.apply(this, args);
    } finally {
      record(name, started);
    }
  };
}

function timedPromise(object, key, operation = () => "fs." + key) {
  const original = object[key];
  object[key] = function (...args) {
    const name = operation(args);
    const started = performance.now();
    const result = original.apply(this, args);
    result.then(() => record(name, started), () => record(name, started));
    return result;
  };
}

const source = () => {
  const filename = process.argv[1];
  if (!filename) return undefined;
  const relative = path.relative(process.env.CAPTAIN_PROFILE_ROOT ?? process.cwd(), filename);
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return undefined;
  return relative;
};

if (output) {
  const spawn = childProcess.ChildProcess.prototype.spawn;
  childProcess.ChildProcess.prototype.spawn = function (options) {
    const name = classify(options?.file, options?.args?.slice(1), options?.envPairs);
    const started = performance.now();
    try {
      const result = spawn.call(this, options);
      this.once("close", () => record(name, started));
      return result;
    } catch (error) {
      record(name, started);
      throw error;
    }
  };
  for (const key of ["execFileSync", "spawnSync"]) {
    timedSync(childProcess, key, ([file, args]) => classify(file, Array.isArray(args) ? args : []));
  }
  timedSync(childProcess, "execSync", () => "process.shell");

  if (process.env.CAPTAIN_PROFILE_DETAIL === "1") {
    const operations = [
      "access", "chmod", "copyFile", "link", "lstat", "mkdir", "open", "readFile",
      "readdir", "realpath", "rename", "stat", "unlink", "utimes", "writeFile",
    ];
    for (const key of operations) timedPromise(fsPromises, key);
    for (const key of ["mkdtemp", "rm"]) {
      timedPromise(fsPromises, key, ([file]) =>
        typeof file === "string" && path.basename(file).startsWith("captain-lfs-ff-")
          ? "fixture." + key : "fs." + key);
    }
    for (const key of ["update", "digest"]) {
      timedSync(crypto.Hash.prototype, key, "hash." + key);
      timedSync(crypto.Hmac.prototype, key, "signing." + key);
    }
    timedSync(JSON, "stringify", "serialization.stringify");
    timedSync(JSON, "parse", "serialization.parse");
    timedPromise(timers, "setTimeout", () => "wait.timer");
  }
  syncBuiltinESMExports();

  process.once("exit", () => {
    const usage = process.resourceUsage();
    const record = {
      source: source(), pid: process.pid, started: performance.timeOrigin,
      ended: performance.timeOrigin + performance.now(), usage, operations,
    };
    writeFileSync(path.join(output, "process-" + process.pid + "-" + performance.timeOrigin + ".json"),
      stringify(record) + "\n", { flag: "wx" });
  });
}
