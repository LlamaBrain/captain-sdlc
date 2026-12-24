import assert from "node:assert/strict";
import { execFileSync, fork } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const workerFile = fileURLToPath(new URL("./hosted-crash.worker.mjs", import.meta.url));
const gitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name))),
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Captain fixture",
  GIT_AUTHOR_EMAIL: "captain@example.invalid",
  GIT_COMMITTER_NAME: "Captain fixture",
  GIT_COMMITTER_EMAIL: "captain@example.invalid",
};

function git(cwd, args, input) {
  return execFileSync("git", args, {
    cwd, input, encoding: "utf8", env: gitEnvironment, windowsHide: true,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  }).trim();
}

function fixture(t) {
  const temp = realpathSync(os.tmpdir());
  const root = mkdtempSync(path.join(temp, "captain-hosted-crash-"));
  const workers = new Set();
  t.after(async () => {
    await Promise.all([...workers].map(child => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, "exit");
      child.kill("SIGKILL");
      return closed;
    }));
    assert.equal(realpathSync(root), root);
    assert.equal(path.dirname(root), temp);
    assert.match(path.basename(root), /^captain-hosted-crash-/);
    assert.equal(lstatSync(root).isSymbolicLink(), false);
    rmSync(root, { recursive: true, force: true });
    assert.equal(existsSync(root), false);
  });
  const checkout = path.join(root, "local");
  const hostRepo = path.join(root, "host.git");
  const putLog = path.join(root, "host-puts.log");
  const hostState = path.join(root, "fake-host-state.json");
  const pending = path.join(root, "fixture-attempt.json");
  const completed = path.join(root, "fixture-completed.json");
  const requestFile = path.join(root, "fixture-request.json");
  const local = (args, input) => git(checkout, args, input);
  const host = (args, input) => git(hostRepo, args, input);
  const put = (file, content) => writeFileSync(path.join(checkout, file), content + "\n");
  const commit = (file, content) => {
    put(file, content);
    local(["add", "--", file]);
    local(["commit", "-m", "fixture: " + file]);
    return local(["rev-parse", "HEAD"]);
  };
  git(root, ["init", "--initial-branch=dev", checkout]);
  local(["config", "core.autocrlf", "false"]);
  const approvedBase = commit("shared.txt", "base");
  local(["branch", "main", approvedBase]);
  local(["switch", "-c", "captain/fixture"]);
  const approvedHead = commit("source.txt", "scope");
  local(["switch", "dev"]);
  const targetBefore = commit("before.txt", "independent target work");
  git(root, ["clone", "--bare", checkout, hostRepo]);

  local(["branch", "unrelated", approvedBase]);
  put("shared.txt", "retained fixture stash");
  local(["stash", "push", "-m", "fixture owner keeps this stash"]);
  put("private.txt", "retained unrelated untracked bytes");
  const refsBefore = local(["show-ref"]);
  const statusBefore = local(["--no-optional-locks", "status", "--porcelain"]);
  const hostMain = host(["rev-parse", "refs/heads/main"]);
  const hostSource = host(["rev-parse", "refs/heads/captain/fixture"]);
  const repository = { id: 42, fullName: "Example/captain" };
  const nonce = "2".repeat(64);
  const request = {
    repository, number: 9, sourceRef: "refs/heads/captain/fixture", targetRef: "refs/heads/dev",
    approvedBase, sourceBase: approvedBase, approvedHead, approvedPaths: ["source.txt"],
    nonce, commitTitle: "Implement approved fixture",
    commitMessage: "Scoped fixture change.\n\nCaptain-Retirement: " + nonce,
  };
  writeFileSync(requestFile, JSON.stringify(request), { flag: "wx", flush: true });
  return { checkout, hostRepo, putLog, hostState, pending, completed, requestFile, workers,
    local, host, refsBefore, statusBefore, hostMain, hostSource, request, targetBefore };
}

function launch(fixture, action, answer) {
  return new Promise((resolve, reject) => {
    const child = fork(workerFile, [action, fixture.checkout, fixture.requestFile, fixture.pending, fixture.completed], {
      stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true,
    });
    fixture.workers.add(child);
    child.on("error", reject);
    child.on("message", message => {
      if (message.error) {
        reject(new Error(message.error));
        return;
      }
      try {
        const response = answer(message.args, message.input, child);
        if (response) child.send({ id: message.id, response });
      } catch (error) {
        child.kill("SIGKILL");
        reject(error);
      }
    });
    child.on("exit", (code, signal) => resolve({ code, signal }));
  });
}

test("a fresh worker verifies a persisted hosted acceptance after a real kill without issuing a second PUT",
  { timeout: 45_000 }, async t => {
    const f = fixture(t);
    const { repository, number, approvedHead, sourceRef, targetRef, nonce } = f.request;
    const rawRepo = { id: repository.id, full_name: repository.fullName };
    function reply(args, input, child, killOnAcceptance) {
      assert.deepEqual(args.slice(0, 3), ["api", "--hostname", "github.com"]);
      const method = args[args.indexOf("--method") + 1];
      const endpoint = args.find(arg => arg.startsWith("/"));
      const accepted = existsSync(f.hostState) ? JSON.parse(readFileSync(f.hostState, "utf8")) : null;
      let body;
      if (method === "PUT") {
        appendFileSync(f.putLog, "PUT\n", { flush: true });
        assert.equal(killOnAcceptance, true, "a recovering worker must not send PUT");
        assert.equal(accepted, null);
        const pending = JSON.parse(readFileSync(f.pending, "utf8"));
        assert.deepEqual(pending, { method: "squash", repository, pullRequest: number, sourceHead: approvedHead, nonce });
        assert.equal(endpoint, "/repos/Example/captain/pulls/9/merge");
        const payload = JSON.parse(input);
        assert.deepEqual(payload, {
          sha: approvedHead, merge_method: "squash",
          commit_title: f.request.commitTitle, commit_message: f.request.commitMessage,
        });
        assert.equal(f.host(["rev-parse", sourceRef]), approvedHead);
        const parent = f.host(["rev-parse", targetRef]);
        const tree = f.host(["merge-tree", "--write-tree", parent, approvedHead]);
        const landed = f.host(["commit-tree", tree, "-p", parent, "-F", "-"],
          payload.commit_title + "\n\n" + payload.commit_message + "\n");
        f.host(["update-ref", targetRef, landed, parent]);
        writeFileSync(f.hostState, JSON.stringify({ landed, parent, mergedAt: "2026-12-22T12:00:00Z" }),
          { flag: "wx", flush: true });
        // The fake host has accepted and persisted the request; the real process
        // dies before it receives a response or can record a local receipt.
        assert.equal(child.kill("SIGKILL"), true);
        return undefined;
      }
      assert.equal(method, "GET");
      if (endpoint === "/user") body = { id: 123 };
      else if (endpoint === "/repos/Example/captain") body = rawRepo;
      else if (endpoint === "/repos/Example/captain/pulls/9") {
        body = { number, state: accepted ? "closed" : "open", draft: false, merged: Boolean(accepted),
          merged_at: accepted?.mergedAt ?? null, merge_commit_sha: accepted?.landed ?? null,
          head: { ref: sourceRef.slice(11), sha: approvedHead, repo: rawRepo },
          base: { ref: targetRef.slice(11), sha: f.targetBefore, repo: rawRepo } };
      } else {
        assert.equal(endpoint, "/repos/Example/captain/git/ref/heads/dev");
        body = { ref: targetRef, object: { type: "commit", sha: f.host(["rev-parse", targetRef]) } };
      }
      return { exitCode: 0, stdout: "HTTP/2.0 200\r\nContent-Type: application/json\r\n\r\n" + JSON.stringify(body) };
    }

    const interrupted = await launch(f, "start", (args, input, child) => reply(args, input, child, true));
    assert.equal(interrupted.signal, "SIGKILL");
    assert.equal(existsSync(f.completed), false);
    const hostAccepted = JSON.parse(readFileSync(f.hostState, "utf8"));
    assert.equal(hostAccepted.parent, f.targetBefore);
    await assert.doesNotReject(async () => f.local(["fetch", "--no-tags", "--no-write-fetch-head", f.hostRepo, targetRef]));
    assert.equal(f.local(["cat-file", "-t", hostAccepted.landed]), "commit");
    const restarted = await launch(f, "resume", (args, input, child) => reply(args, input, child, false));
    assert.deepEqual(restarted, { code: 0, signal: null });
    const recovered = JSON.parse(readFileSync(f.completed, "utf8"));
    assert.equal(recovered.landed, hostAccepted.landed);
    assert.equal(recovered.methodEvidence, "merge-body-correlation");
    assert.equal(readFileSync(f.putLog, "utf8"), "PUT\n");
    assert.equal(f.host(["rev-parse", "refs/heads/main"]), f.hostMain);
    assert.equal(f.host(["rev-parse", sourceRef]), f.hostSource);
    assert.equal(f.host(["rev-parse", targetRef]), hostAccepted.landed);
    assert.equal(f.local(["show-ref"]), f.refsBefore);
    assert.equal(f.local(["--no-optional-locks", "status", "--porcelain"]), f.statusBefore);
    assert.equal(readFileSync(path.join(f.checkout, "private.txt"), "utf8"), "retained unrelated untracked bytes\n");
  });
