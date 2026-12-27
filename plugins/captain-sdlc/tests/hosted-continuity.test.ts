import assert from "node:assert/strict";
import test from "node:test";
import { makeHostedContinuityObserver } from "../src/hosted-continuity.js";
import { createGitHubHostTransport, type GitHubRepositoryObservation } from "../src/github-host-transport.js";

const repository = { id: 42, fullName: "Fixture/continuity" };
const source = "a".repeat(40), target = "b".repeat(40);
const branches = [{ ref: "refs/heads/dev", head: target }, { ref: "refs/heads/topic", head: source }];
const result: GitHubRepositoryObservation = { repository, branches, complete: true, pulls: [{ repository, number: 7, state: "open", draft: true,
  source: { repository, ref: "refs/heads/topic", head: source }, target: { repository, ref: "refs/heads/dev", head: target }, merged: false, landed: null }] };

test("bounded hosted refresh coalesces starts and retains the last verified observation through outages", async () => {
  let now = 10_000, requests = 0;
  let observation = result;
  let available = true;
  const hosted = makeHostedContinuityObserver(async () => {
    requests++;
    if (!available) throw new Error("provider unavailable");
    return observation;
  }, () => now);
  const [first, same] = await Promise.all([hosted(repository.fullName), hosted(repository.fullName.toLowerCase())]);
  assert.deepEqual(first, same);
  assert.equal(first.state, "verified");
  assert.equal(requests, 1);
  now += 1_000;
  assert.deepEqual(await hosted(repository.fullName), first);
  assert.equal(requests, 1);

  available = false;
  now += 31_000;
  const stale = await hosted(repository.fullName);
  assert.deepEqual(stale, { ...first, state: "stale" });
  assert.deepEqual(await hosted(repository.fullName), stale);
  assert.equal(requests, 2);

  available = true;
  observation = { ...result, complete: false, branches: [], pulls: [] };
  now += 31_000;
  assert.deepEqual(await hosted(repository.fullName), stale);
  observation = { ...result, pulls: [{ ...result.pulls[0], source: { ...result.pulls[0].source, head: "c".repeat(40) } }] };
  now += 31_000;
  const refreshed = await hosted(repository.fullName);
  assert.equal(refreshed.state, "verified");
  assert.deepEqual(refreshed.pull_requests?.map(pull => [pull.number, pull.source_head]), [[7, "c".repeat(40)]]);
  assert.equal(requests, 4);
});

test("GitHub observation reads exact branches and all-state pull requests through read-only authenticated requests", async () => {
  const hostRepo = { id: repository.id, full_name: repository.fullName };
  const readEndpoints: string[] = [];
  const transport = createGitHubHostTransport(async (args, body) => {
    assert.equal(args[args.indexOf("--method") + 1], "GET");
    assert.equal(body, undefined);
    const endpoint = args.at(-1)!;
    readEndpoints.push(endpoint);
    const response = endpoint === "/user" ? { id: 123 } : endpoint.endsWith("/continuity") ? hostRepo :
      endpoint.includes("/branches?") ? [{ name: "dev", commit: { sha: target } }] : [{ number: 7, draft: false, state: "closed",
        merged_at: null, merge_commit_sha: null, head: { repo: hostRepo, ref: "topic", sha: source },
        base: { repo: hostRepo, ref: "dev", sha: target } }];
    return { stdout: `HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(response)}`, exitCode: 0 };
  });
  const view = await transport.observeRepository(repository.fullName);
  assert.deepEqual(view.repository, repository);
  assert.deepEqual(view.branches, [branches[0]]);
  assert.deepEqual(view.pulls.map(pull => [pull.number, pull.state, pull.source.head]), [[7, "closed", source]]);
  assert.equal(view.complete, true);
  assert.equal(readEndpoints.length, 4);
  assert.ok(readEndpoints.some(endpoint => endpoint.includes("state=all")));
});
