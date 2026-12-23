import { readFileSync, writeFileSync } from "node:fs";
import { createGitHubHostTransport } from "../src/github-host-transport.js";
import { verifyHostedSquash } from "../src/hosted-squash.js";

// This process and its files exist only in the crash acceptance fixture.
const [action, checkout, requestFile, pending, completed] = process.argv.slice(2);
const request = JSON.parse(readFileSync(requestFile, "utf8"));
const waiting = new Map();
let nextRequest = 0;

process.on("message", message => {
  const complete = waiting.get(message.id);
  if (!complete) return;
  waiting.delete(message.id);
  complete(message.response);
});

const transport = createGitHubHostTransport((args, input) => new Promise((resolve, reject) => {
  const id = ++nextRequest;
  waiting.set(id, resolve);
  process.send({ id, args, input }, error => {
    if (!error) return;
    waiting.delete(id);
    reject(error);
  });
}));

try {
  if (action === "start") {
    const { repository, number, approvedHead, nonce } = request;
    const attempt = { method: "squash", repository, pullRequest: number, sourceHead: approvedHead, nonce };
    writeFileSync(pending, JSON.stringify(attempt), { flag: "wx", flush: true });
    const receipt = await transport.mergeSquash(request);
    writeFileSync(completed, JSON.stringify(receipt), { flag: "wx", flush: true });
  } else if (action === "resume") {
    const mergeAttempt = JSON.parse(readFileSync(pending, "utf8"));
    const provider = { readPullRequest: transport.readPullRequest, readBranchHead: transport.readBranchHead };
    const proof = await verifyHostedSquash(checkout, { ...request, mergeAttempt }, provider);
    writeFileSync(completed, JSON.stringify(proof), { flag: "wx", flush: true });
  } else {
    throw new Error("Unknown crash fixture worker action");
  }
  process.disconnect();
} catch (error) {
  process.exitCode = 1;
  process.send({ error: error.message }, () => process.disconnect());
}
