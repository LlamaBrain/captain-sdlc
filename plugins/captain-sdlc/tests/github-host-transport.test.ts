import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubHostTransport, GitHubHostError } from "../src/github-host-transport.js";

const repository = { id: 42, fullName: "Example/captain" };
const sourceHead = "a".repeat(40);
const targetHead = "b".repeat(40);
const landed = "c".repeat(40);
const nonce = "d".repeat(64);
const commitMessage = `Preserve exact state.\n\nCaptain-Retirement: ${nonce}`;
const request = {
  repository, number: 7, sourceRef: "refs/heads/captain/task", targetRef: "refs/heads/dev",
  approvedHead: sourceHead, nonce, commitTitle: "Fix scoped retirement", commitMessage,
};
const rawRepo = { id: repository.id, full_name: repository.fullName };
const pull = (overrides = {}) => ({
  number: 7, state: "open", draft: false, merged: false, merged_at: null, merge_commit_sha: landed,
  head: { ref: "captain/task", sha: sourceHead, repo: rawRepo },
  base: { ref: "dev", sha: targetHead, repo: rawRepo },
  ...overrides,
});

function fixture(respond) {
  const calls = [];
  const transport = createGitHubHostTransport(async (args, input) => {
    calls.push({ args, input });
    assert.deepEqual(args.slice(0, 3), ["api", "--hostname", "github.com"]);
    const method = args[args.indexOf("--method") + 1];
    const endpoint = args.find(value => value.startsWith("/"));
    let response;
    if (endpoint === "/user") response = { id: 123 };
    else if (endpoint === "/repos/Example/captain") response = rawRepo;
    else response = await respond(method, endpoint, input, args);
    const { status, body } = response?.httpStatus ?
      { status: response.httpStatus, body: response.body } : { status: 200, body: response };
    return { stdout: `HTTP/2.0 ${status}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body)}\n`,
      exitCode: status < 400 ? 0 : 1 };
  });
  return { transport, calls };
}

test("normalizes exact PR and current target tip; an open PR test merge hash is not landed", async () => {
  const { transport } = fixture((method, endpoint) => {
    assert.equal(method, "GET");
    if (endpoint.endsWith("/pulls/7")) return pull();
    assert.equal(endpoint, "/repos/Example/captain/git/ref/heads/release%2Fdev");
    return { ref: "refs/heads/release/dev", object: { type: "commit", sha: targetHead } };
  });
  assert.deepEqual(await transport.readPullRequest(repository, 7), {
    number: 7, state: "open", draft: false, merged: false, landed: null,
    source: { repository, ref: "refs/heads/captain/task", head: sourceHead },
    target: { repository, ref: "refs/heads/dev", head: targetHead },
  });
  assert.equal(await transport.readBranchHead(repository, "refs/heads/release/dev"), targetHead);
});

test("checks repository, exact PR binding and journal trailer, then issues one squash PUT pinned to the source SHA", async () => {
  const { transport, calls } = fixture((method, endpoint, input, args) => {
    if (method === "GET") return pull();
    assert.equal(method, "PUT");
    assert.equal(endpoint, "/repos/Example/captain/pulls/7/merge");
    assert.ok(args.includes("--input"));
    assert.ok(args.includes("-"));
    assert.ok(!args.some(value => /admin|bypass|force|Retirement/.test(value)));
    assert.deepEqual(JSON.parse(input), {
      sha: sourceHead, merge_method: "squash", commit_title: request.commitTitle, commit_message: commitMessage,
    });
    return { merged: true, sha: landed };
  });
  assert.deepEqual(await transport.mergeSquash(request), {
    method: "squash", repository, pullRequest: 7, sourceHead, landed,
  });
  assert.equal(calls.filter(({ args }) => args.includes("PUT")).length, 1);
});

test("retries transient authenticated reads within a bounded attempt budget", async () => {
  for (const transientResponses of [2, 3]) {
    let attempts = 0;
    const { transport, calls } = fixture(() => ++attempts <= transientResponses
      ? { httpStatus: 503, body: { message: "temporary outage" } } : pull());
    const read = transport.readPullRequest(repository, 7);
    if (transientResponses === 2) assert.equal((await read).number, 7);
    else await assert.rejects(read, error => error instanceof GitHubHostError && error.status === 503);
    assert.equal(attempts, 3);
    assert.ok(calls.every(({ args }) => args.includes("GET")));
  }
});

test("rejects a moved PR head, retarget, draft, fork or repository identity collision before any write", async () => {
  for (const mutation of [
    { head: { ...pull().head, sha: targetHead } },
    { base: { ...pull().base, ref: "main" } },
    { draft: true },
    { head: { ...pull().head, repo: { ...rawRepo, id: 99 } } },
    { base: { ...pull().base, repo: { ...rawRepo, id: 99 } } },
  ]) {
    const { transport, calls } = fixture(() => pull(mutation));
    await assert.rejects(() => transport.mergeSquash(request), /binding|repository|approved/);
    assert.equal(calls.some(({ args }) => args.includes("PUT")), false);
  }
});

test("validates repository selector, PR number, OID, branch and one exact trailer before accessing GitHub", async () => {
  for (const mutation of [
    { repository: { id: 1, fullName: "https://other.example/acme/repo" } },
    { number: 0 },
    { sourceRef: "refs/heads/../other" },
    { approvedHead: "HEAD" },
    { commitMessage: commitMessage + "\nCaptain-Retirement: " + nonce },
    { commitMessage: commitMessage.replace(nonce, "e".repeat(64)) },
    { commitMessage: commitMessage + " " },
    { commitTitle: "bad\ntitle" },
  ]) {
    const { transport, calls } = fixture(() => assert.fail("unexpected API call"));
    await assert.rejects(() => transport.mergeSquash({ ...request, ...mutation }), /invalid|exact/i);
    assert.equal(calls.length, 0);
  }
});

test("publishes no retry after known host policy refusal or a stale approved head", async () => {
  for (const status of [403, 405, 409]) {
    const { transport, calls } = fixture(method => method === "GET" ? pull() : {
      httpStatus: status, body: { message: "review or updated head required" },
    });
    await assert.rejects(() => transport.mergeSquash(request), error => {
      assert.ok(error instanceof GitHubHostError);
      assert.equal(error.status, status);
      assert.equal(error.kind, "refused");
      return true;
    });
    assert.equal(calls.filter(({ args }) => args.includes("PUT")).length, 1);
  }
});

test("an interrupted or unproven response leaves the journal to reconcile with GET, with no second PUT", async () => {
  for (const response of [new Error("timed out"), { merged: false }, { merged: true, sha: "short" }]) {
    const { transport, calls } = fixture(method => {
      if (method === "GET") return pull();
      if (response instanceof Error) throw response;
      return response;
    });
    await assert.rejects(() => transport.mergeSquash(request), error => {
      assert.ok(error instanceof GitHubHostError);
      assert.equal(error.kind, "indeterminate");
      assert.match(error.message, /read|reconcile/i);
      return true;
    });
    assert.equal(calls.filter(({ args }) => args.includes("PUT")).length, 1);
  }
});

test("lists all bounded open PR pages, including drafts and same-repository or fork dependencies", async () => {
  const { transport, calls } = fixture((method, endpoint) => {
    assert.equal(method, "GET");
    assert.ok(endpoint.includes("state=open&sort=created&direction=asc&per_page=100"));
    if (endpoint.endsWith("&page=1")) return Array.from({ length: 100 }, (_, i) => pull({ number: i + 1 }));
    return [pull({
      number: 101, draft: true,
      head: { ...pull().head, repo: { id: 55, full_name: "Elsewhere/captain" } },
      base: { ...pull().base, ref: "captain/task" },
    })];
  });
  const items = await transport.listOpenPullRequests(repository);
  assert.equal(items.length, 101);
  assert.equal(items.at(-1).draft, true);
  assert.equal(items.at(-1).source.repository.id, 55);
  assert.equal(items.at(-1).target.ref, request.sourceRef);
  assert.equal(calls.filter(({ args }) => args.some(value => value.includes("state=open"))).length, 2);
  assert.equal(calls.some(({ args }) => args.includes("PUT")), false);
});

test("ignores the merge test hash for closed work and rejects internally contradictory host evidence", async () => {
  const closed = fixture(() => pull({ state: "closed" })).transport;
  assert.equal((await closed.readPullRequest(repository, 7)).landed, null);
  const inconsistent = fixture(() => pull({
    state: "closed", merged: false, merged_at: "2026-12-22T12:00:00Z",
  })).transport;
  await assert.rejects(() => inconsistent.readPullRequest(repository, 7), /contradictory/);
});
