import assert from "node:assert/strict";
import test from "node:test";
import type { GitHubInvocation } from "../src/github-host-transport.js";

const collectorModule = new URL("../src/metrics/hosted-actions-collector.js", import.meta.url).href;
const captain = { id: 27, fullName: "Example/captain" };
const consumer = { id: 68, fullName: "Example/consumer" };
const head = "a".repeat(40);
const base = "b".repeat(40);
const workflowRevision = "c".repeat(40);
const start = "2026-12-01T00:00:00.000Z";
const end = "2026-12-02T00:00:00.000Z";
const created = "2026-12-01T01:00:00Z";
const started = "2026-12-01T01:10:00Z";
const done = "2026-12-01T01:20:00Z";
const collectedAt = Date.parse(end);

function providerRepository(repository = captain) {
  return { id: repository.id, full_name: repository.fullName };
}

function providerRun(id: number, overrides = {}) {
  return {
    id, workflow_id: 8, name: "Tests", path: ".github/workflows/tests.yml",
    event: "pull_request", head_sha: head, head_branch: "topic", head_repository: providerRepository(),
    repository: providerRepository(), created_at: created, updated_at: done, run_started_at: started,
    status: "completed", conclusion: "success", run_attempt: 1, check_suite_id: 103,
    pull_requests: [{
      number: 4, head: { ref: "topic", sha: head, repo: providerRepository() },
      base: { ref: "dev", sha: base, repo: providerRepository() },
    }],
    referenced_workflows: [{ path: "Example/captain/.github/workflows/reuse.yml@refs/tags/v1", sha: workflowRevision }],
    ...overrides,
  };
}

function providerJob(runId: number, id: number, overrides = {}) {
  return {
    id, run_id: runId, head_sha: head, name: "Tests (windows-2022)",
    status: "completed", conclusion: "success", created_at: created, started_at: started, completed_at: done,
    labels: ["windows-2022"], runner_id: 51, runner_group_id: 9,
    check_run_url: `https://api.github.com/repos/${captain.fullName}/check-runs/${id}`,
    steps: [{ number: 1, name: "Set up job", status: "completed", conclusion: "success", started_at: started, completed_at: done }],
    ...overrides,
  };
}

const runs = (rows: ReturnType<typeof providerRun>[], count = rows.length) => ({ total_count: count, workflow_runs: rows });
const jobs = (rows: ReturnType<typeof providerJob>[], count = rows.length) => ({ total_count: count, jobs: rows });

function fixture(respond: (pathname: string, query: URLSearchParams) => unknown) {
  const calls: string[] = [];
  const violate: string[] = [];
  const invoke: GitHubInvocation = async (args, input) => {
    const endpoint = args.find(arg => arg.startsWith("/"));
    if (args.slice(0, 3).join(" ") !== "api --hostname github.com" ||
        args[args.indexOf("--method") + 1] !== "GET" || input !== undefined || !endpoint) {
      violate.push(args.join(" "));
      throw new Error("Unexpected GitHub invocation");
    }
    calls.push(endpoint);
    const url = new URL(endpoint, "https://api.github.com");
    const response = await respond(url.pathname, url.searchParams);
    const result = response as { httpStatus?: number; body?: unknown; headers?: string };
    const status = result?.httpStatus ?? 200;
    return {
      stdout: `HTTP/2.0 ${status}\r\nContent-Type: application/json\r\n${result?.headers ?? ""}\r\n${JSON.stringify(result?.httpStatus ? result.body : response)}`,
      exitCode: status < 400 ? 0 : 1,
    };
  };
  const conform = () => assert.deepEqual(violate, []);
  return { invoke, calls, conform };
}

const selection = { repositories: [captain], start, end };
const repoPath = `/repos/${captain.fullName}`;

test("collects bounded run and attempt-specific job pages with exact provider identities", async () => {
  const { collectHostedActions } = await import(collectorModule);
  const { invoke, calls, conform } = fixture((pathname, query) => {
    if (pathname === repoPath) return providerRepository();
    if (pathname === repoPath + "/actions/runs") {
      assert.equal(query.get("created"), start + ".." + end);
      assert.equal(query.get("per_page"), "1");
      if (query.get("page") === "1") return runs([providerRun(339, { run_attempt: 2 })], 2);
      assert.equal(query.get("page"), "2");
      return runs([providerRun(338, { event: "push", pull_requests: [] })], 2);
    }
    if (pathname === repoPath + "/actions/runs/339/attempts/1") {
      return providerRun(339, { run_attempt: 1, conclusion: "failure" });
    }
    if (pathname === repoPath + "/actions/runs/339/attempts/2/jobs") {
      if (query.get("page") === "1") return jobs([providerJob(339, 901)], 2);
      return jobs([providerJob(339, 902, { name: "Tests (ubuntu-24.04)", labels: ["ubuntu-24.04"] })], 2);
    }
    if (pathname === repoPath + "/actions/runs/339/attempts/1/jobs") {
      return jobs([providerJob(339, 899, { conclusion: "failure" })]);
    }
    if (pathname === repoPath + "/actions/runs/338/attempts/1/jobs") return jobs([]);
    assert.fail("unexpected endpoint " + pathname);
  });
  const result = await collectHostedActions({ ...selection, limits: { pageSize: 1 } }, { invoke, now: () => collectedAt });
  const [found] = result.repositories;
  assert.equal(found.coverage.state, "complete");
  assert.equal(result.overhead.requests, calls.length);
  assert.equal(result.overhead.elapsedMs, 0);
  assert.deepEqual(found.repository, captain);
  assert.deepEqual(found.runs.map(run => run.id), [339, 338]);
  const [run] = found.runs;
  assert.equal(run.headSha, head);
  assert.equal(run.path, ".github/workflows/tests.yml");
  assert.equal(run.pullRequests[0].baseSha, base);
  assert.equal(run.referencedWorkflows[0].sha, workflowRevision);
  assert.deepEqual(run.attempts.map(attempt => [attempt.number, attempt.conclusion]), [[1, "failure"], [2, "success"]]);
  const [first, latest] = run.attempts;
  assert.equal(first.complete, true);
  assert.equal(first.jobs[0].checkRunId, 899);
  assert.equal(first.jobs[0].name, "Tests (windows-2022)");
  assert.equal(first.jobs[0].steps[0].name, "Set up job");
  assert.deepEqual(latest.jobs.map(job => job.id), [901, 902]);
  assert.deepEqual(latest.jobs[1].labels, ["ubuntu-24.04"]);
  conform();
});

test("validates exact selected repositories and seed IDs before querying their Actions", async () => {
  const { collectHostedActions } = await import(collectorModule);
  const { invoke, calls, conform } = fixture(pathname => {
    assert.equal(pathname, repoPath);
    return { id: captain.id + 1, full_name: captain.fullName };
  });
  await assert.rejects(collectHostedActions({ ...selection, seeds: [{ repositoryId: consumer.id, runId: 75 }] }, { invoke }), /repository|authoriz/i);
  await assert.rejects(collectHostedActions({ repositories: [{ ...captain, fullName: "https://other.example/acme/repo" }], start, end }, { invoke }), /repository|invalid/i);
  assert.deepEqual(calls, []);
  const result = await collectHostedActions(selection, { invoke, now: () => collectedAt });
  assert.deepEqual(calls, [repoPath]);
  assert.equal(result.repositories[0].coverage.state, "unavailable");
  assert.equal(result.repositories[0].coverage.gaps[0].code, "repository-identity");
  assert.match(result.repositories[0].coverage.gaps[0].nextRead, /Example\/captain/);
  conform();
});

test("marks a bounded or changing history partial and deduplicates run and job identities", async () => {
  const { collectHostedActions } = await import(collectorModule);
  const { invoke, calls } = fixture(pathname => {
    if (pathname === repoPath) return providerRepository();
    if (pathname === repoPath + "/actions/runs") return runs([providerRun(339)], 3);
    if (pathname === repoPath + "/actions/runs/339/attempts/1/jobs") return jobs([providerJob(339, 901)], 3);
    assert.fail("unexpected endpoint " + pathname);
  });
  const result = await collectHostedActions({
    ...selection, limits: { pageSize: 1, runPages: 2, jobPages: 2 },
  }, { invoke, now: () => collectedAt });
  const [found] = result.repositories;
  assert.equal(found.coverage.state, "partial");
  assert.equal(found.runs.length, 1);
  assert.equal(found.runs[0].attempts[0].jobs.length, 1);
  assert.equal(found.runs[0].attempts[0].complete, false);
  assert.equal(calls.length, 5);
  assert.ok(found.coverage.gaps.some(gap => gap.code === "run-page-limit"));
  assert.ok(found.coverage.gaps.some(gap => gap.code === "job-page-limit"));
});

test("stops at rate, request, and elapsed limits without retrying or starting another repository", async () => {
  const { collectHostedActions } = await import(collectorModule);
  for (const expected of ["rate-limit", "request-limit", "deadline"]) {
    let now = collectedAt;
    const { invoke, calls } = fixture(pathname => {
      if (pathname === repoPath) {
        if (expected === "deadline") now += 101;
        return providerRepository();
      }
      assert.equal(pathname, repoPath + "/actions/runs");
      assert.equal(expected, "rate-limit");
      return { httpStatus: 403, headers: "X-RateLimit-Remaining: 0\r\n", body: { message: "rate limit exceeded" } };
    });
    const result = await collectHostedActions({
      ...selection, repositories: [captain, consumer],
      limits: { maxRequests: expected === "request-limit" ? 1 : 20, maxElapsedMs: 100 },
    }, { invoke, now: () => now });
    assert.equal(calls.length, expected === "rate-limit" ? 2 : 1);
    assert.equal(result.overhead.requests, calls.length);
    assert.ok(result.repositories[0].coverage.gaps.some(gap => gap.code === expected));
    assert.equal(result.repositories[1].coverage.state, "unavailable");
  }
});

test("revalidates a cached attempt only against confirmed run metadata and refreshes changed inputs", async () => {
  const { collectHostedActions } = await import(collectorModule);
  let updated = done;
  const { invoke, calls } = fixture(pathname => {
    if (pathname === repoPath) return providerRepository();
    if (pathname === repoPath + "/actions/runs") return runs([providerRun(339, { updated_at: updated })]);
    if (pathname === repoPath + "/actions/runs/339/attempts/1/jobs") return jobs([providerJob(339, 901)]);
    assert.fail("unexpected endpoint " + pathname);
  });
  const fresh = await collectHostedActions(selection, { invoke, now: () => collectedAt });
  assert.equal(calls.length, 3);
  const replay = await collectHostedActions({ ...selection, previous: fresh }, { invoke, now: () => collectedAt + 500 });
  assert.equal(calls.length, 5);
  assert.equal(replay.overhead.reusedAttempts, 1);
  assert.equal(replay.repositories[0].runs[0].attempts[0].readAt, fresh.repositories[0].runs[0].attempts[0].readAt);
  assert.equal(replay.repositories[0].runs[0].attempts[0].source, "cache");

  updated = "2026-12-01T01:30:00Z";
  const changed = await collectHostedActions({ ...selection, previous: replay }, { invoke, now: () => collectedAt + 1000 });
  assert.equal(calls.length, 8);
  assert.equal(changed.overhead.reusedAttempts, 0);
  assert.equal(changed.repositories[0].runs[0].attempts[0].source, "github");
});

test("reads explicit seed runs only from their selected repository and reports unknown job metadata", async () => {
  const { collectHostedActions } = await import(collectorModule);
  const { invoke, calls } = fixture(pathname => {
    if (pathname === repoPath) return providerRepository();
    if (pathname === repoPath + "/actions/runs") return runs([providerRun(339)]);
    if (pathname === repoPath + "/actions/runs/338") return providerRun(338, { pull_requests: [], referenced_workflows: [] });
    if (pathname === repoPath + "/actions/runs/339/attempts/1/jobs") return jobs([]);
    if (pathname === repoPath + "/actions/runs/338/attempts/1/jobs") {
      return jobs([providerJob(338, 901, {
        started_at: null, completed_at: null, created_at: null, check_run_url: null, labels: [], runner_id: null,
        runner_group_id: null, steps: [],
      })]);
    }
    assert.fail("unexpected endpoint " + pathname);
  });
  const result = await collectHostedActions({
    ...selection, seeds: [{ repositoryId: captain.id, runId: 339 }, { repositoryId: captain.id, runId: 338 }],
  }, { invoke, now: () => collectedAt });
  assert.equal(calls.filter(pathname => pathname === repoPath + "/actions/runs/339").length, 0);
  const seed = result.repositories[0].runs.find(run => run.id === 338);
  assert.ok(seed);
  assert.deepEqual(seed.pullRequests, []);
  assert.equal(seed.attempts[0].jobs[0].startedAt, null);
  assert.equal(seed.attempts[0].jobs[0].runnerId, null);
  assert.equal(seed.attempts[0].jobs[0].checkRunId, null);
});

test("enriches only selected runs with immutable workflow and run-scoped artifact references", async () => {
  const { collectHostedActions } = await import(collectorModule);
  const artifactDigest = "sha256:" + "d".repeat(64);
  const blob = "e".repeat(40);
  const { invoke, calls, conform } = fixture((pathname, query) => {
    if (pathname === repoPath) return providerRepository();
    if (pathname === repoPath + "/actions/runs") {
      return runs([providerRun(339, {
        path: ".github/workflows/tests.yml@" + workflowRevision,
        referenced_workflows: [{ path: "Other/source/.github/workflows/reuse.yml@main", sha: workflowRevision }],
      })]);
    }
    if (pathname === repoPath + "/actions/runs/339/attempts/1/jobs") return jobs([]);
    if (pathname === repoPath + "/actions/runs/339/artifacts") {
      assert.equal(query.get("page"), "1");
      return { total_count: 1, artifacts: [{
        id: 991, name: "result", digest: artifactDigest, expired: false, size_in_bytes: 22,
      }] };
    }
    if (pathname === repoPath + "/contents/.github/workflows/tests.yml") {
      assert.equal(query.get("ref"), workflowRevision);
      return { type: "file", path: ".github/workflows/tests.yml", sha: blob, size: 40, content: "eW91IGRvIG5vdCBuZWVkIHRoaXM=" };
    }
    assert.fail("unexpected endpoint " + pathname);
  });
  const result = await collectHostedActions({
    ...selection, enrichSeeds: true, seeds: [{ repositoryId: captain.id, runId: 339 }],
  }, { invoke, now: () => collectedAt });
  const [run] = result.repositories[0].runs;
  assert.equal(run.artifacts.complete, true);
  assert.equal(run.artifacts.entries[0].digest, artifactDigest);
  assert.equal(run.attempts[0].artifacts, undefined);
  assert.deepEqual(run.workflowDefinitions, [{
    path: ".github/workflows/tests.yml", revision: workflowRevision, blob,
    url: "https://github.com/Example/captain/blob/" + workflowRevision + "/.github/workflows/tests.yml",
  }]);
  assert.ok(calls.every(pathname => pathname.startsWith(repoPath)));
  assert.ok(!JSON.stringify(result).includes("eW91IGRvIG5vdCBuZWVkIHRoaXM="));
  conform();
});
