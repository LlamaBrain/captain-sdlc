import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
const sha = (value) => createHash("sha256").update(value).digest("hex");
// Existing signed runs keep the original npm ticket. Newly captured policies
// use the prebuilt package suite. Never match arbitrary command suffixes.
export function isCaptainPackageTicket(command) {
    return command === "npm --prefix plugins/captain-sdlc test" ||
        command === "npm --prefix plugins/captain-sdlc run test:package";
}
// The reporter runs in Node's controller, outside the test subprocess. Never
// interpret test stdout, an assertion's message or a shell exit as a verdict.
const reporter = `
export default async function* report(events) {
  const results = [];
  for await (const {type, data} of events) {
    if (type === "test:pass" || type === "test:fail") {
      const error = data.details.error;
      results.push({type, file:data.file, name:data.name, nesting:data.nesting,
        failure:error?.failureType, code:error?.cause?.code, skip:data.skip, todo:data.todo});
    }
    if (type === "test:summary" && !data.file) {
      yield JSON.stringify({results, counts:data.counts, summary:"fail " + data.counts.failed});
    }
  }
}`;
async function identity(run, filter) {
    const match = /^node:([A-Za-z0-9][A-Za-z0-9_-]*\.test\.ts):([A-Za-z0-9][A-Za-z0-9 _.,-]{0,239})$/.exec(filter);
    if (!match || filter.length > 512 || filter !== filter.trim())
        throw new Error("invalid focused Node selector");
    if (run.profile !== "feature" || run.policy.profile !== "feature" || !isCaptainPackageTicket(run.policy.commands.ticket))
        throw new Error("focused Node selectors require the trusted Captain feature ticket");
    const [, file, title] = match;
    const cwd = path.join(run.worktreePath, "plugins/captain-sdlc");
    const test = path.join(cwd, "tests", file);
    const stat = await lstat(test).catch(() => undefined);
    if (!stat?.isFile() || stat.nlink !== 1 || path.relative(await realpath(run.worktreePath), await realpath(test)) !== path.join("plugins", "captain-sdlc", "tests", file))
        throw new Error("focused Node test must be a regular file inside its owned worktree");
    const args = ["--import", "tsx", "--test", "--test-timeout=60000", "--test-name-pattern=^" + title.replaceAll(".", "\\.") + "$", test];
    const command = JSON.stringify({ node: process.execPath, args, reporterSha256: sha(reporter), testSha256: sha(await readFile(test)) });
    const binding = { filter, command, commandSha256: sha(command), policyCommandSha256: sha(run.policy.commands.ticket) };
    const prior = run.taskTicket;
    if (prior && (prior.filter !== filter || prior.command !== command || prior.commandSha256 !== binding.commandSha256 || prior.policyCommandSha256 !== binding.policyCommandSha256))
        throw new Error("focused Node test or bound immutable selector changed");
    return { binding, cwd, test, title, args };
}
export async function focusedNodeTicket(run, filter) {
    if (!run.taskTicket && run.phase !== "tdd_red")
        throw new Error("focused Node selector must be bound at Red");
    const { binding, cwd, test, title, args } = await identity(run, filter);
    const execute = async () => {
        const env = { ...process.env };
        for (const key of Object.keys(env)) {
            if (/^(?:GIT_|CAPTAIN_|CODEX_PLUGIN_DATA$|PLUGIN_DATA$|NODE_(?:OPTIONS|PATH|TEST_))/i.test(key))
                delete env[key];
        }
        env.GIT_TERMINAL_PROMPT = "0";
        const result = await new Promise(resolve => {
            execFile(process.execPath, ["--test-reporter=data:text/javascript," + encodeURIComponent(reporter), ...args], { cwd, env, windowsHide: true, timeout: 60_000, encoding: "utf8" }, (error, stdout, stderr) => resolve({ exitCode: !error ? 0 : !error.killed && error.code === 1 ? 1 : -1, stdout, stderr }));
        });
        await identity({ ...run, taskTicket: binding }, filter);
        const { results, counts } = (() => { try {
            return JSON.parse(result.stdout);
        }
        catch {
            return {};
        } })();
        const event = results?.[0];
        const pass = result.exitCode === 0 && event?.type === "test:pass";
        const fail = result.exitCode === 1 && event?.type === "test:fail" && event.failure === "testCodeFailure" && event.code === "ERR_ASSERTION";
        if ((!pass && !fail) || results?.length !== 1 || event.name !== title || event.file !== test || event.nesting !== 0 ||
            event.skip || event.todo || counts?.tests !== 1 || counts.passed !== Number(pass) || counts.failed !== Number(fail) ||
            counts.cancelled || counts.skipped || counts.todo || counts.suites)
            throw new Error("focused Node ticket infrastructure failure or missing unique assertion result");
        return result;
    };
    return { command: binding.command, binding, execute };
}
export async function requireFocusedGreen(run) {
    const ticket = run.taskTicket;
    if (!ticket?.filter.startsWith("node:"))
        return;
    await identity(run, ticket.filter);
    const last = [...run.evidence].reverse().find(item => item.kind === "iteration" && item.scope === "ticket");
    if (!last || last.exitCode !== 0 || last.ticketFilter !== ticket.filter || last.commandSha256 !== ticket.commandSha256)
        throw new Error("focused Node ticket requires Green via captain_run_check on the bound ticket before final commit or proof");
}
