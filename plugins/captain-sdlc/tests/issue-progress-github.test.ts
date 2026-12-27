import assert from "node:assert/strict";
import test from "node:test";
import type { GitHubIssueObservation } from "../src/github-host-transport.js";
import type { IssueProgressScope } from "../src/issue-progress.js";
import { createGitHubIssueProgressHost, GitHubIssueProgressHostError } from "../src/issue-progress-github.js";

const repository = { id: 394, fullName: "Fixture/Captain" };
const issue = { repositoryId: repository.id, number: 18, nodeId: "I_fixture_18" };
const scope: IssueProgressScope = { repository, issue, visibility: "private", taskId: "fixture-18", targetRef: "refs/heads/dev" };
const actorId = 714;
const correlation = "c".repeat(64);
const body = `Ready for review.\n\n<!-- captain-issue-progress:${correlation} -->`;
const request = { scope, actorId, correlation, body };
const issuePath = `/repos/${repository.fullName}/issues/${issue.number}`;
const commentsPath = `/repos/${repository.fullName}/issues/comments`;
const apiBase = "https://api.github.com";

function comment(id: number, text = body, author = actorId) {
  return { id, body: text, user: { id: author }, issue_url: apiBase + issuePath, url: `${apiBase}${commentsPath}/${id}` };
}

type ResponseOptions = {
  subject?: Partial<GitHubIssueObservation>;
  actor?: number;
  visibility?: "public" | "private";
  pages?: unknown[][];
  fetched?: unknown;
  created?: unknown;
  appendError?: Error;
  onContext?: () => void;
};

function fixture(options: ResponseOptions = {}) {
  const events: string[] = [];
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  const host = createGitHubIssueProgressHost({
    async readIssue(repo, number) {
      events.push("issue");
      assert.deepEqual(repo, repository);
      assert.equal(number, issue.number);
      return { repository, visibility: "private", number, nodeId: issue.nodeId, state: "open", locked: false,
        title: "Human title", body: "Human description", milestoneNumber: null, ...options.subject };
    },
    async readContext(repo) {
      events.push("actor");
      assert.deepEqual(repo, repository);
      options.onContext?.();
      return { repository, actorId: options.actor ?? actorId, visibility: options.visibility ?? "private" };
    },
    async api(method, path, input) {
      events.push(method);
      calls.push({ method, path, ...(input ? { body: input } : {}) });
      if (method === "POST") {
        assert.equal(path, `${issuePath}/comments`);
        if (options.appendError) throw options.appendError;
        return options.created ?? comment(30);
      }
      if (path === `${commentsPath}/30`) return options.fetched ?? comment(30);
      const sequence = new RegExp(`^${issuePath}/comments\\?per_page=100&page=([0-9]+)$`).exec(path);
      assert.ok(sequence, `Unexpected comment request ${path}`);
      return options.pages?.[Number(sequence[1]) - 1] ?? [];
    },
  });
  return { calls, events, host };
}

test("bounded issue-specific discussion reads work for closed issues and include copied or malformed correlation candidates", async () => {
  const first = Array.from({ length: 100 }, (_, index) => comment(index + 1, `Human comment ${index + 1}`, 833));
  const malformed = comment(102, `Human text ${correlation} without the Captain marker`, 877);
  const subject = fixture({ subject: { state: "closed", locked: true }, pages: [first, [comment(101), malformed]] });

  const result = await subject.host.listComments(scope, correlation);

  assert.deepEqual(result, { complete: true, comments: [
    { repository, issue, id: 101, actorId, body },
    { repository, issue, id: 102, actorId: 877, body: malformed.body },
  ] });
  assert.deepEqual(subject.calls, [
    { method: "GET", path: `${issuePath}/comments?per_page=100&page=1` },
    { method: "GET", path: `${issuePath}/comments?per_page=100&page=2` },
  ]);
});

test("maxed-out discussion and repeated or unordered IDs are incomplete", async () => {
  const pages = Array.from({ length: 10 }, (_, page) =>
    Array.from({ length: 100 }, (_, index) => comment(page * 100 + index + 1, "Unrelated discussion")));
  const bounded = fixture({ pages });
  assert.equal((await bounded.host.listComments(scope, correlation)).complete, false);
  assert.equal(bounded.calls.length, 10);
  const repeated = fixture({ pages: [pages[0], [comment(100)]] });
  assert.equal((await repeated.host.listComments(scope, correlation)).complete, false);
  assert.equal(repeated.calls.length, 2);
});

test("exact comment read is bound to both the issue URL and the validated current issue node", async () => {
  const closed = fixture({ subject: { state: "closed" } });
  assert.deepEqual(await closed.host.readComment(scope, 30), { id: 30, actorId, repository, issue, body });
  assert.deepEqual(closed.calls, [{ method: "GET", path: `${commentsPath}/30` }]);

  const foreign = fixture({ fetched: { ...comment(30), issue_url: `${apiBase}/repos/${repository.fullName}/issues/19` } });
  await assert.rejects(() => foreign.host.readComment(scope, 30), { kind: "read" });
  const changedSubject = fixture({ subject: { nodeId: "I_drifted" } });
  await assert.rejects(() => changedSubject.host.readComment(scope, 30), GitHubIssueProgressHostError);
  assert.deepEqual(changedSubject.calls, []);
});

test("malformed listing rows and substituted repository or comment URLs do not settle absence", async () => {
  const invalidRows = [{ ...comment(1), issue_url: `${apiBase}/repos/Fixture/Other/issues/18` },
    { ...comment(1), url: `${apiBase}${commentsPath}/2` }, { ...comment(1), body: undefined }];
  for (const row of invalidRows) {
    const subject = fixture({ pages: [[row]] });
    await assert.rejects(() => subject.host.listComments(scope, correlation), { kind: "read" });
    assert.equal(subject.calls.length, 1);
  }
});

test("one exact POST follows fresh issue and actor verification and only supplies the approved comment body", async () => {
  const subject = fixture();
  await subject.host.appendComment(request);

  assert.deepEqual(subject.events, ["issue", "actor", "POST"]);
  assert.deepEqual(subject.calls, [{ method: "POST", path: `${issuePath}/comments`, body: { body } }]);
});

test("closed, locked, replacement, wrong visibility and wrong actor issues never receive a POST", async () => {
  for (const options of [{ subject: { state: "closed" } }, { subject: { locked: true } }, { subject: { locked: undefined } },
    { subject: { nodeId: "I_replacement" } }, { subject: { visibility: "public" } }, { visibility: "public" }, { actor: actorId + 1 }] as const) {
    const subject = fixture(options);

    await assert.rejects(() => subject.host.appendComment(request), { kind: "refused" });
    assert.deepEqual(subject.calls, []);
  }
});

test("invalid correlation, malformed UTF-8, and a repository route mismatch stop before any provider access", async () => {
  for (const input of [{ ...request, correlation: "a".repeat(64) }, { ...request, body: `\uD800${body}` },
    { ...request, scope: { ...scope, issue: { ...issue, repositoryId: 999 } } }]) {
    const subject = fixture();
    await assert.rejects(() => subject.host.appendComment(input), { kind: "refused" });
    assert.deepEqual(subject.events, []);
  }
});

test("ambiguous and mismatched append responses never send a second POST", async () => {
  const lost = new Error("fixture response lost");
  const subject = fixture({ appendError: lost });
  await assert.rejects(() => subject.host.appendComment(request), error => error === lost);
  assert.equal(subject.calls.filter(call => call.method === "POST").length, 1);

  for (const created of [comment(30, `${body}\nChanged`), comment(30, body, actorId + 1), { ...comment(30), issue_url: "https://api.github.com/other" }]) {
    const response = fixture({ created });
    await assert.rejects(() => response.host.appendComment(request), { kind: "indeterminate" });
    assert.equal(response.calls.filter(call => call.method === "POST").length, 1);
  }
});

test("awaited checks do not let a changed caller object rewrite the authorized route or body", async () => {
  const changing = { ...request, scope: { ...scope, repository: { ...repository }, issue: { ...issue } } };
  const subject = fixture({ onContext: () => {
    changing.scope.issue.number = 99;
    changing.scope.repository.fullName = "Fixture/Other";
    changing.body = "unapproved text";
  } });

  await subject.host.appendComment(changing);

  assert.deepEqual(subject.calls, [{ method: "POST", path: `${issuePath}/comments`, body: { body } }]);
});
