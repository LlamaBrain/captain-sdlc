import assert from "node:assert/strict";
import test from "node:test";
import { createGitHubHostTransport } from "../src/github-host-transport.js";

const repository = { id: 41001, fullName: "captain-fixture/native-evidence" };
const endpoint = `/repos/${repository.fullName}`;
const ref = "refs/heads/evidence";
const reviewed = "a".repeat(40);
const tip = "b".repeat(40);
const artifactPath = "proof/0.19.2 run.mp4";
const bytes = Buffer.from([0, 255, 10, 128, 42]);

function fixture({ diverged = false, advanced = false } = {}) {
  let refReads = 0;
  const rawRoutes: string[] = [];
  const transport = createGitHubHostTransport(async args => {
    const route = args.find(argument => argument.startsWith("/"));
    let payload: unknown;
    if (route === "/user") payload = { id: 5555 };
    else if (route === endpoint) payload = { id: repository.id, full_name: repository.fullName, private: true, visibility: "private" };
    else if (route === `${endpoint}/git/ref/heads/evidence`) {
      refReads++;
      payload = { ref, object: { type: "commit", sha: advanced && refReads >= 2 ? "c".repeat(40) : tip } };
    } else if (route === `${endpoint}/compare/${reviewed}...${tip}?per_page=1&page=1`) {
      payload = { status: diverged ? "diverged" : "ahead", base_commit: { sha: reviewed }, merge_base_commit: { sha: reviewed } };
    } else assert.fail(`Unexpected JSON request ${route}`);
    return { stdout: `HTTP/2 200 OK\r\n\r\n${JSON.stringify(payload)}`, exitCode: 0 };
  }, async args => {
    const route = args.find(argument => argument.startsWith("/repos/"));
    assert.ok(route);
    assert.ok(args.includes("Accept: application/vnd.github.raw+json"));
    rawRoutes.push(route);
    return { stdout: Buffer.concat([Buffer.from("HTTP/2 200 OK\r\nContent-Type: application/octet-stream\r\n\r\n"), bytes]), exitCode: 0 };
  });
  return { transport, rawRoutes };
}

test("evidence reader verifies committed reachability and returns the exact binary payload", async () => {
  const { transport, rawRoutes } = fixture();
  const reader = transport.evidenceReader(ref);
  assert.deepEqual(await reader.getRepository(repository), { repository, visibility: "private" });

  const result = await reader.readArtifact({ repository, commit: reviewed, path: artifactPath });
  assert.deepEqual(result, { repository, commit: reviewed, path: artifactPath, bytes });
  assert.deepEqual(rawRoutes, [`${endpoint}/contents/proof/0.19.2%20run.mp4?ref=${reviewed}`]);
});

test("evidence reader refuses an unreachable commit on the configured custody ref", async () => {
  const { transport, rawRoutes } = fixture({ diverged: true });
  await assert.rejects(() => transport.evidenceReader(ref).readArtifact({ repository, commit: reviewed, path: artifactPath }), /reachable/i);
  assert.deepEqual(rawRoutes, []);
});

test("evidence reader refuses path traversal or changed branch custody", async () => {
  const { transport, rawRoutes } = fixture({ advanced: true });
  const reader = transport.evidenceReader(ref);
  await assert.rejects(() => reader.readArtifact({ repository, commit: reviewed, path: "proof/../private.log" }), /path/i);
  assert.deepEqual(rawRoutes, []);
  await assert.rejects(() => reader.readArtifact({ repository, commit: reviewed, path: artifactPath }), /ref changed/i);
  assert.equal(rawRoutes.length, 1);
});
