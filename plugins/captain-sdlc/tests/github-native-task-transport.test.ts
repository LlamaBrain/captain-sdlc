import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubHostTransport } from "../src/github-host-transport.js";

const repository = { id: 41001, fullName: "captain-fixture/native-tasks" };
const endpoint = `/repos/${repository.fullName}`;
const repositoryUrl = `https://api.github.com${endpoint}`;
const fixtureIssue = {
  number: 6, node_id: "I_fixture_six", repository_url: repositoryUrl,
  title: "Review a synthetic plan", body: "Original human description.",
  state: "open", locked: false, milestone: { number: 2 },
};

function fixture(responses: ReadonlyMap<string, unknown>) {
  const observed: Array<{ method: string; route: string; input: string | undefined }> = [];
  const transport = createGitHubHostTransport(async (args, input) => {
    const method = args[args.indexOf("--method") + 1];
    const route = args.find(argument => argument.startsWith("/repos/"));
    assert.ok(route);
    observed.push({ method, route, input });
    assert.ok(responses.has(route), `Unexpected request ${method} ${route}`);
    return { stdout: `HTTP/2 200 OK\r\n\r\n${JSON.stringify(responses.get(route))}`, exitCode: 0 };
  });
  return { transport, observed };
}

test("native issue intake observes exact repository, visibility and human issue fields without a write", async () => {
  const { transport, observed } = fixture(new Map<string, unknown>([
    [endpoint, { id: repository.id, full_name: repository.fullName, visibility: "private", private: true, has_issues: true }],
    [`${endpoint}/issues/6`, fixtureIssue],
  ]));
  const issue = await transport.tasks.readIssue(repository, 6);

  assert.deepEqual(issue, { repository, visibility: "private", number: 6, nodeId: "I_fixture_six", title: fixtureIssue.title,
    body: fixtureIssue.body, state: "open", locked: false, milestoneNumber: 2 });
  assert.deepEqual(observed, [
    { method: "GET", route: endpoint, input: undefined },
    { method: "GET", route: `${endpoint}/issues/6`, input: undefined },
  ]);
});

test("native issue intake stops at an observed replacement repository", async () => {
  const { transport, observed } = fixture(new Map<string, unknown>([
    [endpoint, { id: repository.id + 1, full_name: repository.fullName, visibility: "public", private: false, has_issues: true }],
  ]));

  await assert.rejects(() => transport.tasks.readIssue(repository, 6), /repository/i);
  assert.deepEqual(observed, [{ method: "GET", route: endpoint, input: undefined }]);
});

test("native issue intake protects against PRs on the Issues endpoint and mismatched issue responses", async () => {
  for (const issue of [
    { ...fixtureIssue, pull_request: { url: `${repositoryUrl}/pulls/6` } },
    { ...fixtureIssue, number: 7 },
    { ...fixtureIssue, repository_url: `https://api.github.com/repos/captain-fixture/other` },
  ]) {
    const { transport } = fixture(new Map<string, unknown>([
      [endpoint, { id: repository.id, full_name: repository.fullName, visibility: "public", private: false, has_issues: true }],
      [`${endpoint}/issues/6`, issue],
    ]));

    await assert.rejects(() => transport.tasks.readIssue(repository, 6), /issue/i);
  }
});
