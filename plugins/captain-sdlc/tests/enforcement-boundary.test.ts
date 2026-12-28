import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { writeFileSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mutationDecision } from "../src/policy.js";

const cwd = realpathSync(process.cwd());
const decide = (command:string) => mutationDecision({cwd, toolName:"exec_command", toolArgs:{cmd:command,tty:true},command,permit:null,sessionId:"fresh"});
const ordinary = [
 "Get-ChildItem -LiteralPath E:/cap-0254-67cb5cd -Name",
 "Get-Content -LiteralPath 'C:/Users/metag/.codex/config.toml' -Raw",
 "Get-ChildItem -LiteralPath E:/cap-0254-67cb5cd -File | Where-Object Name -like 'default-*' | Select-Object Name,LastWriteTime",
 "git diff --stat", "git -C E:/Personal/captain-sdlc status --short --branch",
 "git show HEAD:plugins/captain-sdlc/src/policy.ts", "git worktree list --porcelain",
 "git branch --show-current", "git log -1 --format=%H", "git ls-remote --heads origin dev",
 "npm.cmd run typecheck", "npm run build", "npm test", "node --import tsx --test tests/policy.test.ts",
 "rg -n 'permit_missing' scripts", "dotnet build", "node --version", "Get-Location; git status --short", 
 "Get-ChildItem -LiteralPath \"$env:TEMP/logs\" -File", "git rev-parse HEAD^{tree}", "git ls-files --stage", "git cat-file -e HEAD", "git -C . --no-optional-locks status",
];
const protectedCommands = [
 "Get-ChildItem $env:TEMP; git clean -fd","git commit -am x","git branch -D main","git add .","git worktree prune","git restore .","git push origin main",
 "git add -- src/policy.ts","node --test src/server.ts","git reset --hard","git clean -fd","git update-ref refs/heads/main HEAD","git checkout dev","git merge topic",
 "git diff --output=src/a.ts","git -c alias.x=commit x","git worktree add ../else","git log --ext-diff",
 "Get-ChildItem; git add .","git status && git push","Get-Content README.md | Set-Content src/a.ts",
 "Get-ChildItem $(git reset --hard)","git status > .git/config","powershell -Command git add .",
 "cmd /c git commit","node -e 'doSomething()'","npm run build -- --outDir src","npm --prefix ../foreign run build",
 "Get-ChildItem\nRemove-Item README.md","rg --pre git x","git branch name","git tag v1","git config user.name X",
];
test("P0 ordinary diagnostics, development and compound protections",()=>{
 for(const command of ordinary)assert.equal(decide(command).allow,true,command);
 for(const command of protectedCommands)assert.equal(decide(command).allow,false,command);
});
test("P0 generated Windows hook classifies before looking up authority",()=>{
 const data=mkdtempSync(path.join(tmpdir(),"p0-control-"));
 function hook(tool_name:string,tool_input:Record<string,unknown>){
   const win=process.platform==="win32";
   const r=spawnSync(win?path.join(cwd,"bin","captain-hook.exe"):process.execPath,[path.join(cwd,"scripts/mutation-gate.mjs")],{
     input:JSON.stringify({cwd,session_id:"fresh",turn_id:"conversation",hook_event_name:"PreToolUse",tool_name,tool_input}),
     encoding:"utf8",windowsHide:true,env:{...process.env,PLUGIN_DATA:data,CAPTAIN_PLUGIN_DATA:data,PLUGIN_ROOT:cwd}});
   assert.equal(r.status,0,r.stderr||String(r.error));
   return JSON.parse(r.stdout||"{}").hookSpecificOutput?.permissionDecisionReason;
 }
 for(const cmd of [ordinary[0],ordinary[3],ordinary[10],"npm run typecheck","node --version"])
   assert.equal(hook("exec_command",{cmd,tty:true}),undefined,cmd);
 assert.equal(hook("mcp__codex_apps__github_fetch_file",{repository_full_name:"LlamaBrain/captain-sdlc",path:"README.md"}),undefined);
 assert.match(hook("mcp__codex_apps__github_merge_pull_request",{}),/publication/);
 assert.equal(hook("mcp__codex_apps__github__fetch_file",{repository_full_name:"LlamaBrain/captain-sdlc",path:"README.md"}),undefined);
 assert.equal(hook("mcp__codex_tui__send_message_to_thread",{threadId:"01a2b508-be2d-7b83-a03c-6c6e15595a30",prompt:"Status only"}),undefined);
 for(const cmd of ["git push origin main","Get-ChildItem; git add .","cmd /c git reset --hard"]) {
   const reason=hook("exec_command",{cmd});assert.match(reason,/Git|shell|command/i);assert.doesNotMatch(reason,/permit_missing/);
 }
 const foreign=mkdtempSync(path.join(tmpdir(),"unowned-"));
 const git=(...args:string[])=>assert.equal(spawnSync("git",args,{cwd:foreign,windowsHide:true}).status,0);
 git("init");writeFileSync(path.join(foreign,"package.json"), JSON.stringify({scripts:{build:"git push"}}));
 git("add","package.json");git("-c","user.name=Captain","-c","user.email=test@example.invalid","commit","-m","fixture");
 assert.match(hook("exec_command",{cmd:"npm run build",workdir:foreign}),/checkout|workspace/i);
 assert.match(hook("exec_command",{cmd:"git push",workdir:foreign}),/Git operation/);
 assert.match(hook("exec_command",{command:"git status",cmd:"git push"}),/ambiguous/i);
 assert.match(hook("apply_patch",{patch:"*** Update File: .git/config"}),/metadata/);
 assert.match(hook("apply_patch",{patch:"*** Update File: src/server.ts"}),/permit_missing/);
 assert.match(hook("mcp__unknown__write_file",{path:"src/a.ts"}),/unsupported|unclassified|unknown|unverified/i);
 assert.match(hook("mcp__captain_sdlc__captain_bind_session_owner",{}),/trusted/i);
});
