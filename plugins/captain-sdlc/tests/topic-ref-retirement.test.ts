import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { retireLocalTopicRef, retireRemoteTopicRef } from "../src/topic-ref-retirement.js";

const sourceRef = "refs/heads/captain/topic";
const otherRef = "refs/heads/captain/other";
const mainRef = "refs/heads/main";
const devRef = "refs/heads/dev";
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Captain fixture",
  GIT_AUTHOR_EMAIL: "captain@example.invalid",
  GIT_COMMITTER_NAME: "Captain fixture",
  GIT_COMMITTER_EMAIL: "captain@example.invalid",
};

const allow = async () => ({ integrationVerified: true, allowed: true });

function git(cwd, args) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
}

const trim = value => value.trim();

function fixture(t) {
  const temp = realpathSync(os.tmpdir());
  const root = mkdtempSync(path.join(temp, "captain-ref-retirement-"));
  t.after(() => {
    assert.equal(realpathSync(root), root);
    assert.equal(path.dirname(root), temp);
    assert.match(path.basename(root), /^captain-ref-retirement-/);
    assert.equal(lstatSync(root).isSymbolicLink(), false);
    rmSync(root, { recursive: true, force: true });
  });
  const checkout = path.join(root, "source");
  const bare = path.join(root, "host.git");
  const local = args => git(checkout, args);
  const host = args => git(bare, args);
  git(root, ["init", "-b", "dev", checkout]);
  local(["commit", "--allow-empty", "-m", "fixture base"]);
  const source = trim(local(["rev-parse", "HEAD"]));
  for (const ref of [sourceRef, otherRef, mainRef]) local(["update-ref", ref, source]);
  local(["commit", "--allow-empty", "-m", "fixture later"]);
  const advanced = trim(local(["rev-parse", "HEAD"]));
  git(root, ["clone", "--bare", checkout, bare]);
  const pushes = [];
  const localCalls = [];
  const localAdapter = {
    async run(args) {
      localCalls.push(args);
      return local(args);
    },
    start(args) {
      localCalls.push(args);
      return spawn("git", args, { cwd: checkout, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    },
  };
  const remote = {
    async readHead(ref) {
      const value = trim(local(["ls-remote", "--refs", "--", bare, ref]));
      if (!value) return null;
      const [oid, observed] = value.split("\t");
      assert.equal(observed, ref);
      return oid;
    },
    async deleteWithLease(command) {
      pushes.push(command);
      local(["push", "--porcelain", command.lease, "--", bare, command.refspec]);
    },
  };
  const selection = { ref: sourceRef, expectedHead: source };
  return { checkout, local, host, localAdapter, remote, localCalls, pushes, source, advanced, selection };
}

test("prunes exactly one integrated local ref and one exact remote ref, then replays verified absences", async t => {
  const f = fixture(t);
  assert.equal((await retireLocalTopicRef(f.selection, allow, f.localAdapter)).state, "retired");
  assert.equal((await retireRemoteTopicRef(f.selection, allow, f.remote)).state, "retired");
  assert.deepEqual(f.pushes, [{ lease: `--force-with-lease=${sourceRef}:${f.source}`, refspec: `:${sourceRef}` }]);
  assert.ok(f.localCalls.some(args => JSON.stringify(args) ===
    JSON.stringify(["update-ref", "--stdin"])));
  assert.equal(trim(f.local(["for-each-ref", "--format=%(refname)", sourceRef])), "");
  assert.equal(await f.remote.readHead(sourceRef), null);
  assert.equal(trim(f.local(["rev-parse", otherRef])), f.source);
  assert.equal(trim(f.host(["rev-parse", otherRef])), f.source);
  assert.equal((await retireLocalTopicRef(f.selection, allow, f.localAdapter)).state, "already-absent");
  assert.equal((await retireRemoteTopicRef(f.selection, allow, f.remote)).state, "already-absent");
  assert.equal(f.pushes.length, 1);
});

test("absent refs still require exact integration authority", async t => {
  const f = fixture(t);
  const selection = { ...f.selection, ref: "refs/heads/captain/missing" };
  const unrelated = async () => ({ integrationVerified: false, allowed: true });
  assert.equal((await retireLocalTopicRef(selection, unrelated, f.localAdapter)).reason, "integration-unverified");
  assert.equal((await retireRemoteTopicRef(selection, unrelated, f.remote)).reason, "integration-unverified");
  assert.equal(f.localCalls.length, 0);
  assert.equal(f.pushes.length, 0);
});

test("main and dev remain protected even with affirmed authority and exact tips", async t => {
  const f = fixture(t);
  for (const [ref, expectedHead] of [[mainRef, f.source], [devRef, f.advanced], ["refs/heads/Main", f.source]]) {
    assert.equal((await retireLocalTopicRef({ ref, expectedHead }, allow, f.localAdapter)).reason, "protected-ref");
    assert.equal((await retireRemoteTopicRef({ ref, expectedHead }, allow, f.remote)).reason, "protected-ref");
  }
  assert.equal(trim(f.local(["rev-parse", mainRef])), f.source);
  assert.equal(trim(f.host(["rev-parse", devRef])), f.advanced);
  assert.equal(f.localCalls.length, 0);
  assert.equal(f.pushes.length, 0);
});

test("worktree occupancy, active ownership, and a dependent ref each preserve the selected ref", async t => {
  const f = fixture(t);
  const container = path.join(f.checkout, ".captain-sdlc", "worktrees");
  mkdirSync(container, { recursive: true });
  f.local(["worktree", "add", path.join(container, "live"), "captain/topic"]);
  assert.equal((await retireLocalTopicRef(f.selection, allow, f.localAdapter)).reason, "checked-out");
  const active = async () => ({ integrationVerified: true, allowed: false, detail: "Active signed operation owns source" });
  const dependent = async () => ({ integrationVerified: true, allowed: false, detail: "An open dependent PR uses source" });
  for (const authorize of [active, dependent]) {
    assert.equal((await retireLocalTopicRef(f.selection, authorize, f.localAdapter)).reason, "authority-blocked");
    assert.equal((await retireRemoteTopicRef(f.selection, authorize, f.remote)).reason, "authority-blocked");
  }
  assert.equal(trim(f.local(["rev-parse", sourceRef])), f.source);
  assert.equal(await f.remote.readHead(sourceRef), f.source);
  assert.equal(f.pushes.length, 0);
});

test("canceled ownership between preflight and local/remote mutation leaves both refs intact", async t => {
  const f = fixture(t);
  for (const request of [
    authorize => retireLocalTopicRef(f.selection, authorize, f.localAdapter),
    authorize => retireRemoteTopicRef(f.selection, authorize, f.remote),
  ]) {
    let checks = 0;
    const canceled = async () => ({ integrationVerified: true, allowed: ++checks === 1, detail: "retirement canceled" });
    assert.equal((await request(canceled)).reason, "authority-blocked");
    assert.equal(checks, 2);
  }
  assert.equal(trim(f.local(["rev-parse", sourceRef])), f.source);
  assert.equal(await f.remote.readHead(sourceRef), f.source);
  assert.equal(f.pushes.length, 0);
});

test("rejects a source advanced before the Git compare-and-swap, both locally and on a real bare remote", async t => {
  const f = fixture(t);
  const raceLocal = { ...f.localAdapter, start(args) {
    f.local(["update-ref", sourceRef, f.advanced, f.source]);
    return f.localAdapter.start(args);
  } };
  const raceRemote = { ...f.remote, async deleteWithLease(command) {
    f.host(["update-ref", sourceRef, f.advanced, f.source]);
    await f.remote.deleteWithLease(command);
  } };
  const localResult = await retireLocalTopicRef(f.selection, allow, raceLocal);
  const remoteResult = await retireRemoteTopicRef(f.selection, allow, raceRemote);
  assert.equal(localResult.reason, "head-changed");
  assert.equal(remoteResult.reason, "head-changed");
  assert.equal(localResult.observedHead, f.advanced);
  assert.equal(remoteResult.observedHead, f.advanced);
  assert.equal(trim(f.local(["rev-parse", sourceRef])), f.advanced);
  assert.equal(await f.remote.readHead(sourceRef), f.advanced);
  assert.equal(f.pushes.length, 1);
});

test("never follows a symbolic branch to prune its target", async t => {
  const f = fixture(t);
  f.local(["symbolic-ref", sourceRef, otherRef]);
  assert.equal((await retireLocalTopicRef(f.selection, allow, f.localAdapter)).reason, "symbolic-ref");
  assert.equal(trim(f.local(["symbolic-ref", sourceRef])), otherRef);
  assert.equal(trim(f.local(["rev-parse", otherRef])), f.source);
});

test("preserves the symbolic target if the approved ref is replaced during the Git compare-and-swap", async t => {
  const f = fixture(t);
  const replaceWithAlias = { ...f.localAdapter, start(args) {
    f.local(["symbolic-ref", sourceRef, otherRef]);
    return f.localAdapter.start(args);
  } };
  const result = await retireLocalTopicRef(f.selection, allow, replaceWithAlias);
  assert.equal(result.reason, "symbolic-ref");
  assert.equal(trim(f.local(["symbolic-ref", sourceRef])), otherRef);
  assert.equal(trim(f.local(["rev-parse", otherRef])), f.source);
});

test("an indeterminate remote mutation is observed without a second delete", async t => {
  const f = fixture(t);
  const lostResponse = { ...f.remote, async deleteWithLease(command) {
    await f.remote.deleteWithLease(command);
    throw new Error("fake lost transport response");
  } };
  const result = await retireRemoteTopicRef(f.selection, allow, lostResponse);
  assert.equal(result.state, "already-absent");
  assert.equal(f.pushes.length, 1);
  assert.equal(await f.remote.readHead(sourceRef), null);
  assert.equal(await f.remote.readHead(otherRef), f.source);
});
