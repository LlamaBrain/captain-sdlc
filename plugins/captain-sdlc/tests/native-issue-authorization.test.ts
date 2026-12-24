import assert from "node:assert/strict";
import test from "node:test";
import { parseUserAuthorizations } from "../src/user-authorization.js";

const digest = "b".repeat(64);

test("an exact issue publication approval and revocation have their own signed operation", () => {
  const approve = `Approve issue publication ${digest.toUpperCase()}`;
  const revoke = `Revoke issue publication ${digest}`;
  assert.deepEqual(parseUserAuthorizations(`${approve}\n${revoke}`), [
    { operation: "publish-task-issue", decision: "approve", quote: approve, issuePublicationDigest: digest },
    { operation: "publish-task-issue", decision: "revoke", quote: revoke, issuePublicationDigest: digest },
  ]);
});

test("a discussion, quote or draft approval never grants issue publication", () => {
  const draft = `Approve draft publication ${digest}`;
  const receipts = parseUserAuthorizations([
    `Could I approve issue publication ${digest}?`, `> Approve issue publication ${digest}`, "```text",
    `Approve issue publication ${digest}`, "```", draft,
  ].join("\n"));
  assert.deepEqual(receipts, [{ operation: "publish-draft", decision: "approve", quote: draft, draftPublicationDigest: digest }]);
});
