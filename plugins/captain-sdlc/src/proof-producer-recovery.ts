import { isCaptainPackageTicket } from "./focused-node-ticket.js";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { LifecycleStore } from "./lifecycle.js";
import { inspectInterruptedRelease, putAuthorizedOnceExact, readAuthorizedLeaseSnapshotReadOnly, readAuthorizedReadOnly, releaseAuthorizedLeaseAtGeneration } from "./authority.js";

type Host = { machine: string; boot: string; producer: "live" | "stopped" | "unknown" };
type Probe = (pid: number) => Promise<Host>;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const witnesses = "proof-producer-observations", interruptions = "proof-interruptions";
class AwaitingRestart extends Error {}

// A missing PID alone says nothing about detached grandchildren. Record a kernel
// boot identity on this machine and require a subsequent boot for an unreceipted tree.
async function localHost(pid: number): Promise<Host> {
  let machine: string, boot: string;
  if (process.platform === "win32") {
    const ps = path.join(process.env.SystemRoot!, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const { stdout } = await promisify(execFile)(ps, ["-NoProfile", "-NonInteractive", "-Command", [
      "$ErrorActionPreference='Stop'",
      "$id=[string](Get-CimInstance Win32_ComputerSystemProduct).UUID",
      "$start=(Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime()",
      "$event=Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Microsoft-Windows-Kernel-General';Id=12} -MaxEvents 1",
      "if ([Math]::Abs(($event.TimeCreated.ToUniversalTime()-$start).TotalMinutes) -gt 2) {throw 'Unverified Windows boot'}",
      "[Console]::WriteLine($id+' '+$event.TimeCreated.ToUniversalTime().Ticks)",
    ].join("; ")], { windowsHide: true, timeout: 30000 });
    [machine, boot] = stdout.trim().split(" ");
    if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(machine) ||
        /^[0-]+$|^[f-]+$/i.test(machine) || !/^\d{18}$/.test(boot)) throw new Error("Unknown Windows machine or boot");
  } else if (process.platform === "linux") {
    machine = (await readFile("/etc/machine-id","utf8")).trim();
    boot = (await readFile("/proc/sys/kernel/random/boot_id","utf8")).trim();
    if (!/^[a-f0-9]{32}$/.test(machine) || !/^[a-f0-9-]{36}$/.test(boot)) throw new Error("Unknown Linux machine or boot");
  } else throw new Error("Independent process tree termination evidence unavailable on this host");
  let producer: Host["producer"] = "live";
  try { process.kill(pid, 0); }
  catch (err) { producer = (err as NodeJS.ErrnoException).code === "ESRCH" ? "stopped" : "unknown"; }
  return { machine: digest(hostname() + "\0" + machine), boot, producer };
}

async function inspect(root: string, intent: string) {
  const lifecycle = new LifecycleStore(root, async () => { throw new Error("Recovery cannot execute commands"); });
  const run = await lifecycle.readRuntimeCompatibleRun(intent);
  const leaseId = digest("worktree-mutation\0" + run.runId);
  const { lease, finish } = await inspectInterruptedRelease(root, leaseId);
  if (!lease || lease.legacy || lease.revision === null) throw new Error("No authenticated proof producer generation");
  const payload = lease.payload, pid = payload.ownerPid;
  if (payload.runId !== run.runId || payload.intentId !== intent || payload.operation !== "output-producer" ||
      payload.ownerHost !== hostname() || typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0)
    throw new Error("Unrecognized or foreign proof producer");
  const revision = lease.revision - (lease.state === "released" ? 1 : 0);
  const generation = digest(JSON.stringify({ leaseId, revision, state: "held", payload }));
  const operation = { schemaVersion: 1, intentId: intent, runId: run.runId, leaseId, revision, generation,
    operation: payload.operation, pid, host: hostname() };
  return { operation, run, payload, state: lease.state, finish };
}

async function prior<T>(root: string, bucket: string, key: string): Promise<T | undefined> {
  try { await stat(path.join(root,bucket,key + ".json")); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return; throw err; }
  return readAuthorizedReadOnly<T>(root,bucket,key);
}

type Observation = Awaited<ReturnType<typeof inspect>>["operation"] & {
  runRevision: number; head: string; tree: string; machine: string; boot: string;
};
type Interruption = Observation & { outcome: "interrupted"; subsequentBoot: string; partialReport?: string };

// The Captain ticket runner overwrites this TAP path on retry. Archive the exact
// bytes separately from accepted gate receipts. Other producers retain their own outputs.
async function archivePartial(root: string, generation: string, run: Awaited<ReturnType<typeof inspect>>["run"]) {
  if (!isCaptainPackageTicket(run.policy.commands.ticket)) return;
  const file = path.resolve(run.worktreePath, "plugins/captain-sdlc/Temp/automation-scratch/package-test.tap");
  let actual: string;
  try { actual = await realpath(file); }
  catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return; throw err; }
  const info = await stat(actual);
  if (path.relative(file,actual) || !info.isFile() || info.size > 64 * 1024 * 1024)
    throw new Error("Preserve the interrupted test output before recovery");
  const bytes = await readFile(actual);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  await putAuthorizedOnceExact(root, "proof-incomplete-output", generation, {
    schemaVersion:1, generation, sha256, content:bytes.toString("base64"), complete:false,
  });
  return sha256;
}

async function verifyUnsettled(root: string, intent: string, probe: Probe) {
  const { operation, run, state } = await inspect(root, intent);
  if (state !== "held" || run.phase !== "prove" || run.status === "green" || !run.committedState?.tree ||
      run.mutationOperation || run.commitOperation || run.preparedCommit || run.accountedCommit || run.terminalCommit ||
      run.evidence.some(e => e.producerGeneration === operation.generation))
    throw new Error("Expected an unsettled proof generation on an exact committed candidate");
  const host = await probe(operation.pid);
  if (host.producer !== "stopped" || !host.machine || !host.boot)
    throw new Error("Producer is live or its termination is unknown");
  const observation: Observation = { ...operation, runRevision:run.revision, head:run.committedState.head,
    tree:run.committedState.tree, machine:host.machine, boot:host.boot };
  return observation;
}

export async function observeProofProducer(root: string, intent: string, probe: Probe = localHost) {
  const now = await verifyUnsettled(root, intent, probe);
  const existing = await prior<Observation>(root, witnesses, now.generation);
  if (existing) {
    compare(existing, now);
    return existing;
  }
  return putAuthorizedOnceExact(root, witnesses, now.generation, now);
}

function compare(first: Observation, now: Observation) {
  if (first.machine !== now.machine) throw new Error("Proof producer machine changed");
  if (!first.boot || JSON.stringify({...first,boot:now.boot}) !== JSON.stringify(now))
    throw new Error("Proof run or producer generation changed");
}

export async function recoverProofProducer(root: string, intent: string, generation: string, probe: Probe = localHost) {
  const { operation, payload, state, run, finish } = await inspect(root, intent);
  if (operation.generation !== generation) throw new Error("Producer generation superseded");
  const first = await readAuthorizedReadOnly<Observation>(root, witnesses, generation);
  const existing = await prior<Interruption>(root, interruptions, generation);
  if (state === "released") {
    if (!existing || existing.outcome !== "interrupted" || !existing.subsequentBoot || existing.subsequentBoot === first.boot ||
        JSON.stringify(existing) !== JSON.stringify({...first, outcome:"interrupted", subsequentBoot:existing.subsequentBoot,partialReport:existing.partialReport}) ||
        first.generation !== generation || first.intentId !== intent || first.machine !== (await probe(operation.pid)).machine)
      throw new Error("Released generation has no matching interruption receipt");
    if (finish) {
      await finish();
      const confirmed = await readAuthorizedLeaseSnapshotReadOnly(root, operation.leaseId);
      if (confirmed?.state !== "released" || confirmed.revision !== operation.revision + 1)
        throw new Error("Producer generation superseded");
    }
    return existing;
  }
  const now = await verifyUnsettled(root,intent,probe);
  compare(first,now);
  if (first.boot === now.boot || (process.platform === "win32" && now.boot < first.boot))
    throw new AwaitingRestart("Child termination is unverified. Preserve the observation and retry after a verified host restart.");
  const partialReport = await archivePartial(root, generation, run);
  const receipt: Interruption = { ...first, outcome:"interrupted", subsequentBoot:existing?.subsequentBoot ?? now.boot,
    ...(partialReport ? { partialReport } : {}) };
  if (!receipt.subsequentBoot || receipt.subsequentBoot === first.boot) throw new Error("Invalid termination evidence");
  // A crash after signing is replayable. A stale receipt cannot release N+2.
  await putAuthorizedOnceExact(root, interruptions, generation, receipt);
  await releaseAuthorizedLeaseAtGeneration(root, operation.leaseId, intent, payload.leaseToken, operation.revision, generation);
  return receipt;
}

export async function reconcileProofWorktree(root: string, worktree: string) {
  const physical = await realpath(worktree), intent = path.basename(physical);
  const { run, operation, state } = await inspect(root,intent);
  if (await realpath(run.worktreePath) !== physical) throw new Error("Proof worktree does not match its signed owner");
  const observed = state === "held" ? await observeProofProducer(root,intent) : undefined;
  try { return await recoverProofProducer(root,intent,operation.generation); }
  catch (error) {
    if (!(error instanceof AwaitingRestart) || observed?.generation !== operation.generation) throw error;
    return { ...observed, outcome: "restart_required" as const, instruction: error.message };
  }
}
