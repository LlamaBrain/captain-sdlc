import { strict as assert } from "node:assert";
import { copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { LifecycleStore, proofScopes } from "../src/lifecycle.js";
import { gateRunner, git, loadPolicy } from "../src/workspace.js";

const prefix = "npm --prefix plugins/captain-sdlc ";
const policy = JSON.parse(await readFile(new URL("../../../.captain-sdlc/codex-policy.json", import.meta.url), "utf8"));
const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));

test("pre-release captures exactly one command for each required stage", () => {
  assert.ok(policy.profiles.includes("pre-release"));
  const cold = proofScopes({profile:"pre-release", visualRequired:false}).map(scope => policy.commands[scope]);
  assert.deepEqual(cold, ["run build", "run test:package", "run smoke", "run typecheck", "run smoke:merge"].map(task => prefix + task));
  assert.deepEqual(policy.outputRetention.roots["super-smoke"], ["plugins/captain-sdlc/Temp/automation-scratch/merge/.captain-proof"]);
  assert.deepEqual(policy.outputRetention.roots["feature-smoke"], ["plugins/captain-sdlc/.captain-proof"]);
});

// Run the actual npm plan and dispatcher. Replace the expensive leaf programs
// only, so a nested build or repeated smoke really increments the invocation log.
test("cold pre-release invokes each producer once and reuses exact receipts after a failed merge smoke", async t => {
  const root = await mkdtemp(path.join(tmpdir(), "cap-pre-"));
  t.after(() => rm(root, {recursive:true,force:true}));
  const worktreePath = path.join(root, ".captain-sdlc/worktrees/release");
  const pkg = path.join(worktreePath, "plugins/captain-sdlc");
  const script = (name: string) => path.join(pkg, "scripts", name);
  await mkdir(script("."), {recursive:true});
  await git(["init", "-b", "release"],worktreePath);
  await writeFile(path.join(worktreePath,".gitignore"), "dist/\n.captain-proof/\n");
  const policyRoot=path.join(worktreePath,".captain-sdlc");
  await mkdir(policyRoot);
  for(const file of ["codex-policy.json","project-policy.json","captain.ignore"])
    await copyFile(new URL("../../../.captain-sdlc/"+file, import.meta.url),path.join(policyRoot,file));
  await git(["add", ".gitignore",".captain-sdlc"],worktreePath);
  await git(["-c", "user.email=fixture@example.invalid", "-c", "user.name=fixture", "commit", "-m", "fixture"],worktreePath);
  await copyFile(new URL("../scripts/npm-test.mjs", import.meta.url),script("npm-test.mjs"));
  const scripts = {...manifest.scripts,build:"node scripts/build.mjs",typecheck:"node scripts/typecheck.mjs"};
  await writeFile(path.join(pkg,"package.json"), JSON.stringify({name:manifest.name,scripts,type:"module"}));
  const feature = ["mcp-smoke","bookkeeping-mcp-smoke","orphan-lease-mcp-smoke","failed-begin-mcp-smoke","storage-mcp-smoke","lfs-mcp-smoke"];
  const merge = ["merge-mcp-smoke","merge-lifecycle-mcp-smoke"];
  const calls = () => readFile(path.join(pkg,"calls"),"utf8").then(s => s.trim().split("\n"));
  const contents = `
    import {appendFileSync, existsSync, mkdirSync, writeFileSync} from "node:fs";
    import {basename,join} from "node:path";
    import {pathToFileURL} from "node:url";
    export const windowsTestWorkers = () => 1;
    if (pathToFileURL(process.argv[1]).href === import.meta.url) {
      const name=basename(process.argv[1],".mjs");
      appendFileSync("calls",name+"\\n");
      if (name==="build") {
        mkdirSync("dist",{recursive:true});
        writeFileSync("dist/server.js","stable-build");
      }
      if (name==="mcp-smoke") {
        mkdirSync(".captain-proof",{recursive:true});
        writeFileSync(".captain-proof/smoke.json",JSON.stringify({at:Date.now()}));
      }
      if (name.startsWith("merge-")) {
        const dir=process.argv[3] || ".captain-proof";
        mkdirSync(dir,{recursive:true});
        writeFileSync(join(dir,name+".json"),String(Date.now()));
        if (name==="merge-lifecycle-mcp-smoke" && !existsSync("retry")) process.exitCode=1;
      }
    }
  `;
  for(const name of ["build","package-test-runner","typecheck",...feature,...merge]) await writeFile(script(name+".mjs"), contents);
  const binding = {branch:"release",commonGitDir:path.join(root,".git"),gitDir:path.join(root,".git/worktrees/release")};
  const state = {...binding,topLevel:worktreePath,head:"a".repeat(40),branchHead:"a".repeat(40),tree:"c".repeat(40),
    manifest:"a".repeat(64),productManifest:"d".repeat(64),status:""};
  let red = true;
  const store = new LifecycleStore(path.join(root,"authority"), async (command, cwd) => {
    if (red) return {exitCode:1,stdout:"fail 1",stderr:""};
    const result = await gateRunner(command,cwd);
    if(command!==policy.commands["super-smoke"]) assert.equal(result.exitCode,0,result.stderr+result.stdout);
    return result;
  }, async () => ({...state}));
  const id="release";
  // Exercise committed policy/retention capture. The instrumented package has no dependencies.
  const {dependencyPreparation, ...captured}=await loadPolicy(worktreePath,await git(["rev-parse","HEAD"],worktreePath));
  assert.deepEqual(captured.commands, policy.commands);
  await store.markIntent({intentId:id,sessionId:"session",turnId:"turn",projectRoot:root,prompt:"Prepare a release",requestedProfile:"pre-release"});
  await store.begin({intentId:id,objective:"release",projectRoot:root,worktreePath,baseHead:state.head,...binding,policy:captured});
  await store.recordRed(id);
  red=false;
  state.head=state.branchHead="b".repeat(40);
  await store.recordCommit(id,{head:state.head,tree:state.tree,commitCount:1,clean:true,subject:"fix(release): test (v1.0.1)",
    versionChanged:true,versionSurfacesValid:true,changelogChanged:true,preparedMergesValid:true,phaseCommitsValid:true},true);
  try { await assert.rejects(store.prove(id), /super-smoke proof failed/); }
  finally { t.diagnostic("Cold npm leaf invocations: " + (await calls()).join(", ")); }
  const cold = ["build","package-test-runner",...feature,"typecheck",...merge];
  assert.deepEqual(await calls(), cold);
  const failed = await store.status(id);
  const smoke = path.join(pkg,".captain-proof/smoke.json");
  const prior = await readFile(smoke,"utf8");
  const stamp = new Date("2026-01-01T00:00:00Z");
  await utimes(smoke,stamp,stamp);
  await utimes(path.join(pkg,"dist/server.js"),stamp,stamp);
  await writeFile(path.join(pkg,"retry"),"ok");
  const passed = await store.prove(id);
  assert.equal(passed.status,"green");
  assert.deepEqual(passed.evidence.slice(0,failed.evidence.length),failed.evidence);
  assert.deepEqual(passed.evidence.filter(item=>item.kind==="proof_reused").map(item=>item.scope),
    ["build","ticket","feature-smoke","affected-regression"]);
  assert.deepEqual(await calls(),[...cold,...merge]);
  assert.equal(await readFile(smoke,"utf8"),prior);
  for(const name of merge) assert.ok(await readFile(path.join(pkg,"Temp/automation-scratch/merge/.captain-proof",name+".json"),"utf8"));
  assert.equal((await store.prove(id)).revision,passed.revision);
  assert.deepEqual(await calls(),[...cold,...merge]);
  const standalone = await gateRunner(prefix+"test",worktreePath);
  assert.equal(standalone.exitCode,0,standalone.stderr);
  assert.deepEqual(await calls(),[...cold,...merge,"build","package-test-runner"]);
});

test("current policy uses its prebuilt package gate and still authenticates historical signed command hashes", async () => {
  const {validateSignedGates, signedCommands} = await import("../scripts/signed-windows-proof.mjs");
  const {createHash} = await import("node:crypto");
  const expected = {intentId:"one",head:"a".repeat(40),tree:"b".repeat(40),producerId:"producer"};
  const evidence=Object.entries(signedCommands).map(([scope, command])=>({
    scope, head:expected.head,tree:expected.tree,proofReceiptVersion:1,exitCode:0,
    commandSha256:createHash("sha256").update(String(command)).digest("hex"),
    timing:{durationMs:1,startedAt:"2026-12-01T10:00:00.000Z",endedAt:"2026-12-01T10:00:00.001Z",producerId:expected.producerId},
  }));
  const complete={kind:"proof_passed",head:expected.head,tree:expected.tree};
  const run={intentId:"one",phase:"complete",status:"green",profile:"feature",policy,committedState:expected,evidence:[...evidence,complete]};
  assert.equal(signedCommands.ticket,prefix+"run test:package");
  assert.equal(validateSignedGates(run,expected)["test:package"].scope,"ticket");
  const legacy={...run,policy:{...policy,commands:{...policy.commands,ticket:prefix+"test"}}};
  assert.throws(()=>validateSignedGates(legacy,expected));
  evidence[1].commandSha256=createHash("sha256").update(prefix+"test").digest("hex");
  assert.equal(validateSignedGates(legacy,expected)["test:package"].scope,"ticket");
  assert.throws(()=>validateSignedGates(run,expected));
});
