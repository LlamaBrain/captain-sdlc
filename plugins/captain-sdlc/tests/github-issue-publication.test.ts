import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubHostTransport, GitHubHostError } from "../src/github-host-transport.js";

const repository = { id: 51001, fullName: "captain-fixture/review-notes" };
const endpoint = `/repos/${repository.fullName}`;
const correlation = "c".repeat(64);
const title = "Synthetic review task", body = "A scoped human-approved summary.";
const issue = { repository_url: `https://api.github.com${endpoint}`, number: 9, node_id: "I_fixture_9",
  state: "closed", title, body, locked: false, milestone: null, user: { id: 615 } };

function fixture(actorId = 615, loseCreate = false) {
  const requests: Array<{ method: string; route: string; payload?: unknown }> = [];
  const transport = createGitHubHostTransport(async (args, input) => {
    const method = args[args.indexOf("--method") + 1];
    const route = args.find(argument => argument.startsWith("/"));
    assert.ok(route);
    requests.push({ method, route, ...(input ? { payload: JSON.parse(input) } : {}) });
    let status = 200;
    let payload: unknown;
    if (route === "/user") payload = { id: actorId };
    else if (route === endpoint) payload = { id: repository.id, full_name: repository.fullName, private: false, visibility: "public", has_issues: true };
    else if (route.startsWith(`${endpoint}/issues?`)) {
      const params = new URLSearchParams(route.slice(route.indexOf("?") + 1));
      assert.equal(params.get("state"), "all");
      assert.equal(params.get("per_page"), "100");
      payload = [issue, { number: 10, pull_request: { url: `https://api.github.com${endpoint}/pulls/10` } }];
    } else if (route === `${endpoint}/issues/9`) payload = issue;
    else if (route === `${endpoint}/issues` && method === "POST") {
      if (loseCreate) throw Object.assign(new Error("response lost"), { code: "ECONNRESET" });
      status = 201;
      payload = { ...issue, state: "open" };
    } else assert.fail(`Unexpected GitHub route ${method} ${route}`);
    return { stdout: `HTTP/2 ${status} OK\r\n\r\n${JSON.stringify(payload)}`, exitCode: 0 };
  });
  return { transport, requests };
}

test("issue publication transport verifies authenticated actor and observes deliberately closed issues", async () => {
  const { transport, requests } = fixture();
  const adapter = transport.issuePublication;
  assert.deepEqual(await adapter.readContext(repository), { repository, visibility: "public", actorId: 615 });
  const observed = { repository, visibility: "public", actorId: 615, number: 9, nodeId: issue.node_id,
    state: "closed", title, body };
  assert.deepEqual(await adapter.listIssues(repository, correlation), { complete: true, issues: [observed] });
  assert.deepEqual(await adapter.readIssue(repository, 9), observed);
  assert.ok(requests.every(request => request.method === "GET"));
});

test("issue creation uses exact approved text and refuses changed actor or visibility before a write", async () => {
  const request = { repository, visibility: "public" as const, actorId: 615, title, body };
  const valid = fixture();
  await valid.transport.issuePublication.createIssue(request);
  assert.deepEqual(valid.requests.filter(item => item.method !== "GET"), [{ method: "POST", route: `${endpoint}/issues`, payload: { title, body } }]);

  for (const report of [{ fixture: fixture(616), request }, { fixture: fixture(), request: { ...request, visibility: "private" as const } }]) {
    await assert.rejects(() => report.fixture.transport.issuePublication.createIssue(report.request), /actor|visibility/i);
    assert.ok(report.fixture.requests.every(item => item.method === "GET"));
  }
});

test("the GitHub adapter sends no second create when the first response is lost", async () => {
  const { transport, requests } = fixture(615, true);
  await assert.rejects(() => transport.issuePublication.createIssue({ repository, visibility: "public", actorId: 615, title, body }),
    (error: unknown) => error instanceof GitHubHostError && error.kind === "indeterminate");
  assert.equal(requests.filter(request => request.method === "POST").length, 1);
});
