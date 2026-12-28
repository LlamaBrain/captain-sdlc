import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { qualificationChecks, readJson, samePath, sha256 } from "./release-package.mjs";
import { limitMs } from "./windows-qualification-budget.mjs";

const checkpoints = "windows-qualification-checkpoints";

async function isolatedAuthority() {
  const home = process.env.CODEX_HOME;
  if (!home || !path.isAbsolute(home)) return;
  const canonical = await realpath(home);
  if (samePath(canonical, path.join(homedir(), ".codex")) || !samePath(canonical, home)) return;
  const root = path.join(canonical, "plugins/data/captain-sdlc-personal");
  if (!samePath(root, await realpath(root).catch(() => ""))) return;
  // Only use an existing disposable profile. No profile or key bootstrap.
  const key = path.join(root, "authority.key");
  if (samePath(key, await realpath(key).catch(() => ""))) return root;
}

export async function retainFailure(report) {
  const root = await isolatedAuthority();
  if (!root) return false;
  const { putAuthorizedOnceExact } = await import("../dist/authority.js");
  await putAuthorizedOnceExact(root, checkpoints, report.id, {
    digest: sha256(JSON.stringify(report)),
  });
  return true;
}

// A report is a diagnostic, never a grant. Require the exact signed checkpoint,
// matching checkout, package, runtime and input policy. Consume it only once so a
// second failed retry cannot be forgotten by pointing back at an older report.
export async function loadRetry(file, identity, nextId) {
  const root = await isolatedAuthority();
  if (!root) throw new Error("Retry requires the original isolated CODEX_HOME authority");
  const report = await readJson(file);
  const { readAuthorizedReadOnly, putAuthorizedOnceExact } = await import("../dist/authority.js");
  const saved = await readAuthorizedReadOnly(root, checkpoints, report.id);
  if (saved.digest !== sha256(JSON.stringify(report)) ||
      report.state !== "failed" || !report.identity?.sourceHead ||
      !isDeepStrictEqual(report.identity, identity) || report.checks.build !== 0 ||
      report.checks.typecheck !== 0 || !Number.isSafeInteger(report.elapsedMs) ||
      report.elapsedMs < 1 || report.elapsedMs >= limitMs)
    throw new Error("Qualification retry does not match the authenticated failed candidate");
  for (const scope of qualificationChecks) {
    if (report.checks[scope] !== 0) continue;
    const stage = report.stages[scope];
    if (stage?.status !== 0 || sha256(await readFile(stage.log)) !== stage.logSha256)
      throw new Error("Qualification retry lost the original " + scope + " log");
  }
  await putAuthorizedOnceExact(root, "windows-qualification-retries", report.id, { nextId, digest: saved.digest });
  return report;
}

