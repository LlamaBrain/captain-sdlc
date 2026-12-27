import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensureWorktree } from '../src/workspace.js';
import { readWorktreeRegistration } from '../src/worktree-storage.js';
import { WorktreeCompaction, type CompactionBinding } from '../src/worktree-compaction.js';

const exec = promisify(execFile);
const hash = (input: string | Buffer) => createHash('sha256').update(input).digest('hex');
const trusted = 'fixture compiler';
const owner = async () => {};
const git = async (cwd:string, ...args:string[]) => (await exec('git',args,{cwd,windowsHide:true})).stdout;

async function killAt(authority: string, binding: CompactionBinding, checkpoint: string) {
  const worker = `
    import { WorktreeCompaction } from './src/worktree-compaction.ts';
    const {authority,binding,checkpoint} = JSON.parse(process.argv[1]);
    const store = new WorktreeCompaction(authority,{[checkpoint]:async()=>{
      setInterval(()=>{},1000);
      process.send('checkpoint');
      await new Promise(()=>{});
    }});
    await store.compact(binding,{budgetBytes:0},async()=>{});
  `;
  const child=spawn(process.execPath,['--import','tsx','--input-type=module','--eval',worker,
    JSON.stringify({authority,binding,checkpoint})],{windowsHide:true,stdio:['ignore','ignore','inherit','ipc']});
  const closed=once(child,'close');
  try {
    const reached=await Promise.race([once(child,'message',{signal:AbortSignal.timeout(45_000)}),closed.then(()=>[])]);
    assert.equal(reached[0],'checkpoint');
  } finally {
    child.kill();
    await closed;
  }
  assert.deepEqual(await closed,[null,'SIGTERM']);
}

async function fixture(t: TestContext) {
  const temp = await realpath(fileURLToPath(new URL('.',import.meta.url)));
  const container = await mkdtemp(path.join(temp,'captain-compaction-'));
  t.after(async () => {
    assert.equal(path.dirname(container),temp);
    assert.ok(path.basename(container).startsWith('captain-compaction-'));
    await rm(container,{recursive:true});
  });
  const target = path.join(container,'checkout'), authority = path.join(container,'authority');
  await mkdir(target);
  await git(target,'init','-b','main');
  await git(target,'config','user.name','Captain Test');
  await git(target,'config','user.email','captain@example.invalid');
  await git(target,'config','core.autocrlf','false');
  await writeFile(path.join(target,'source.txt'),'original\n');
  await writeFile(path.join(target,'.gitignore'),'artifacts/\nTemp/\n.captain-sdlc/worktrees/\n');
  await git(target,'add','--all');
  await git(target,'commit','-m','test: baseline');
  const base = (await git(target,'rev-parse','HEAD')).trim();
  await git(target,'branch','task',base);
  const allocated = await ensureWorktree(target,base,'task','task',undefined,authority);
  const registration = await readWorktreeRegistration(authority,allocated.commonGitDir,allocated.worktreePath);
  assert.ok(registration);
  const binding: CompactionBinding = { registration, ownerId:'task', policy:{
    outputRetention:{schema_version:1,roots:{build:['artifacts/cache']}},
    sourceManifestExcludes:['Temp'], commands:{build:trusted},
  } };
  const write = async (relative:string,value:string) => {
    const file=path.join(allocated.worktreePath,relative);
    await mkdir(path.dirname(file),{recursive:true});
    await writeFile(file,value);
    return {path:relative,sha256:hash(value),bytes:Buffer.byteLength(value)};
  };
  const register = async (store:WorktreeCompaction, revision:number, ...files:Array<{path:string;sha256:string;bytes:number}>) => {
    return store.recordGeneratedOutput(binding,{ generationId:'generation-'+revision, revision, scope:'build', producerSha256:hash(trusted),files },owner);
  };
  return {container,target,authority,binding,base,write,register,worktree:allocated.worktreePath};
}

test('a missing private custody directory cannot prove removal',async t=>{
  const f=await fixture(t);
  const crashing=new WorktreeCompaction(f.authority,{afterUnlink:async()=>{throw new Error('simulated process loss');}});
  const old=await f.write('artifacts/cache/discard.bin','discarded');
  await f.register(crashing,1,old);
  await f.register(crashing,2,await f.write('artifacts/cache/current.bin','latest'));
  await assert.rejects(crashing.compact(f.binding,{budgetBytes:0},owner),/simulated process loss/);
  const quarantine=path.join(f.binding.registration.git_dir,'captain-compaction');
  const [operation]=await readdir(quarantine);
  await rmdir(path.join(quarantine,operation));
  const store=new WorktreeCompaction(f.authority);
  const report=await store.compact(f.binding,{budgetBytes:0},owner);
  assert.equal(report.recoveredBytes,0);
  assert.match(report.operations[0].reason??'',/quarantine.*(missing|changed)/i);
  assert.equal((await store.pendingOwners(f.binding.registration.common_git_dir)).length,1);
});

test('dirty retained checkout compacts signed superseded files and preserves exact authored state',async t=>{
  const f=await fixture(t), store=new WorktreeCompaction(f.authority);
  const old=await f.write('artifacts/cache/old.bin','old-output');
  await f.register(store,1,old);
  const fresh=await f.write('artifacts/cache/new.bin','new-output');
  await f.register(store,2,fresh);
  await f.write('artifacts/cache/unsigned-notes.txt','authored in output root');
  await f.write('Temp/excluded-only.txt','authored under exclusion');
  await f.write('source.txt','staged\n');
  await git(f.worktree,'add','--','source.txt');
  await f.write('source.txt','working bytes\n');
  await f.write('untracked.txt','unrelated work\n');
  const index=await readFile(path.join(f.binding.registration.git_dir,'index'));
  const before=await git(f.worktree,'--no-optional-locks','status','--porcelain=v1','-z');
  const current=await store.inventory(f.binding,{budgetBytes:0});
  assert.equal(current.reclaimableBytes,old.bytes);
  assert.ok(current.retainedBytes>fresh.bytes);
  const report=await store.compact(f.binding,{budgetBytes:0},owner);
  assert.equal(report.recoveredBytes,old.bytes);
  assert.equal(report.reclaimableBytes,0);
  assert.equal(report.overBudgetBytes,report.retainedBytes);
  await assert.rejects(access(path.join(f.worktree,old.path)),{code:'ENOENT'});
  assert.equal(await readFile(path.join(f.worktree,fresh.path),'utf8'),'new-output');
  assert.equal(await readFile(path.join(f.worktree,'artifacts/cache/unsigned-notes.txt'),'utf8'),'authored in output root');
  assert.equal(await readFile(path.join(f.worktree,'Temp/excluded-only.txt'),'utf8'),'authored under exclusion');
  assert.equal(await readFile(path.join(f.worktree,'source.txt'),'utf8'),'working bytes\n');
  assert.equal(await readFile(path.join(f.worktree,'untracked.txt'),'utf8'),'unrelated work\n');
  assert.deepEqual(await readFile(path.join(f.binding.registration.git_dir,'index')),index);
  assert.equal(await git(f.worktree,'--no-optional-locks','status','--porcelain=v1','-z'),before);
  assert.equal((await git(f.worktree,'rev-parse','HEAD')).trim(),f.base);
});

test('excluded and tracked paths cannot obtain generated ownership',async t=>{
  const f=await fixture(t), store=new WorktreeCompaction(f.authority);
  const excluded=await f.write('Temp/authored.log','outside any registered output');
  await assert.rejects(f.register(store,1,excluded),/output root|registered output/);
  const tracked=await f.write('artifacts/cache/tracked.log','legitimate staged work');
  await git(f.worktree,'add','--force','--',tracked.path);
  await assert.rejects(f.register(store,1,tracked),/tracked/);
  assert.equal(await readFile(path.join(f.worktree,tracked.path),'utf8'),'legitimate staged work');
});

test('budget respects newest artifacts, protected descendants, and active dependencies',async t=>{
  const f=await fixture(t), store=new WorktreeCompaction(f.authority);
  const dependency=await f.write('artifacts/cache/dependency.bin','referenced');
  await f.register(store,1,dependency);
  const currentProof=await f.write('artifacts/cache/reports/current.json','held as proof');
  const available=await f.write('artifacts/cache/available.bin','unreferenced');
  await f.register(store,2,currentProof,available);
  const latest=await f.write('artifacts/cache/latest.bin','latest');
  await f.register(store,3,latest);
  f.binding.policy.artifactPaths={smoke:currentProof.path};
  assert.equal((await store.compact(f.binding,{budgetBytes:1000},owner)).recoveredBytes,0);
  const report=await store.compact(f.binding,{budgetBytes:0,activeGenerations:['generation-1'],protectedPaths:['artifacts/cache/reports']},owner);
  assert.equal(report.recoveredBytes,available.bytes);
  assert.equal(report.reclaimableBytes,0);
  await access(path.join(f.worktree,dependency.path));
  await access(path.join(f.worktree,currentProof.path));
  await access(path.join(f.worktree,latest.path));
  assert.ok(report.overBudgetBytes>0);
});

test('unrelated or changed generated paths are retained instead of reclassified from an exclusion',async t=>{
  const f=await fixture(t), store=new WorktreeCompaction(f.authority);
  const old=await f.write('artifacts/cache/replaced.bin','old bytes');
  await f.register(store,1,old);
  await f.register(store,2,await f.write('artifacts/cache/current.bin','latest'));
  await f.write(old.path,'replacement bytes');
  await f.write('artifacts/cache/extra.bin','unsigned extra');
  const result=await store.compact(f.binding,{budgetBytes:0},owner);
  assert.equal(result.recoveredBytes,0);
  assert.equal(result.reclaimableBytes,0);
  assert.equal(await readFile(path.join(f.worktree,old.path),'utf8'),'replacement bytes');
  await access(path.join(f.worktree,'artifacts/cache/extra.bin'));
});

test('inventory-only roots report diagnostics and retain nested clones without measuring inside them',async t=>{
  const f=await fixture(t), store=new WorktreeCompaction(f.authority);
  f.binding.inventoryRoots=['diagnostics','clone'];
  const log=await f.write('diagnostics/current.log','current diagnostic');
  await git(f.worktree,'clone','--quiet',f.target,'clone');
  const cloneSource=path.join(f.worktree,'clone/source.txt');
  const before=await readFile(cloneSource);
  const discarded=await f.write('artifacts/cache/discard.bin','discarded');
  await f.register(store,1,discarded);
  await f.register(store,2,await f.write('artifacts/cache/current.bin','latest'));
  const result=await store.compact(f.binding,{budgetBytes:0},owner);
  assert.equal(result.recoveredBytes,discarded.bytes);
  assert.equal(result.complete,false);
  assert.ok(result.items.some(item=>item.path===log.path&&item.bytes===log.bytes&&item.disposition==='retained'));
  assert.ok(result.items.some(item=>item.path==='clone'&&item.disposition==='retained'));
  assert.ok(result.items.every(item=>!item.path.startsWith('clone/')));
  assert.deepEqual(await readFile(cloneSource),before);
  const enrolled=await store.inventory(f.binding,{budgetBytes:0,measureNestedClone:async (absolute,limit)=>{
    assert.equal(absolute,path.join(f.worktree,'clone'));
    assert.deepEqual(limit,{maxEntries:1024});
    return {bytes:47,complete:true,reason:'measured managed clone retained'};
  }});
  assert.equal(enrolled.complete,true);
  assert.equal(enrolled.retainedBytes,result.retainedBytes+47);
  assert.equal(enrolled.reclaimableBytes,0);
  assert.deepEqual(enrolled.items.find(item=>item.path==='clone'),{
    path:'clone',bytes:47,disposition:'retained',reason:'measured managed clone retained',
  });
});

test('aliases count each known logical hardlinked file once without claiming physical allocation',async t=>{
  const f=await fixture(t), store=new WorktreeCompaction(f.authority);
  const old=await f.write('artifacts/cache/shared.bin','same allocation');
  await f.register(store,1,old);
  const latest=await f.write('artifacts/cache/current.bin','latest');
  await f.register(store,2,latest);
  await link(path.join(f.worktree,old.path),path.join(f.worktree,'artifacts/cache/alias.bin'));
  const report=await store.compact(f.binding,{budgetBytes:0},owner);
  assert.equal(report.measurement,'logical');
  assert.equal(report.allocatedBytes,null);
  assert.equal(report.retainedBytes,old.bytes+latest.bytes);
  assert.equal(report.reclaimableBytes,0);
  assert.equal(report.recoveredBytes,0);
  await access(path.join(f.worktree,old.path));
  await access(path.join(f.worktree,'artifacts/cache/alias.bin'));
});

test('historical reference publishes the exact compact archive before compaction can move it',async t=>{
  const f=await fixture(t);
  const archiveRoot=path.join(f.container,'archive');
  const archived=await f.write('artifacts/cache/historical.log','historical reference');
  const archivedPath=path.join(archiveRoot,'fixture','retained-storage','checkpoint-1','files',archived.path);
  let publishObserved=false;
  const store=new WorktreeCompaction(f.authority,{afterQuarantine:async()=>{
    assert.equal(await readFile(archivedPath,'utf8'),'historical reference');
    publishObserved=true;
  }});
  await f.register(store,1,archived);
  await f.register(store,2,await f.write('artifacts/cache/current.log','latest'));
  const result=await store.compact(f.binding,{budgetBytes:0,referenceArchive:{archiveRoot,projectKey:'fixture',
    projectRoot:f.target, commonGitDir:f.binding.registration.common_git_dir, sourceWorktree:f.worktree, controlRoots:[],
    feature:'retained-storage',identity:'checkpoint-1', provenance:{sourceOid:f.base,targetOid:f.base,disposition:'historical proof'},
    artifacts:[{relative:archived.path,sha256:archived.sha256,bytes:archived.bytes}],
  }},owner);
  assert.equal(publishObserved,true,result.operations[0]?.reason);
  assert.equal(result.recoveredBytes,archived.bytes);
  await assert.rejects(access(path.join(f.worktree,archived.path)),{code:'ENOENT'});
  assert.equal(await readFile(archivedPath,'utf8'),'historical reference');
});

for(const checkpoint of ['afterQuarantine','afterUnlink'] as const) {
  test(`signed compaction resumes after killing the worker at ${checkpoint} and preserves replacement bytes`,{timeout:90_000},async t=>{
    const f=await fixture(t);
    const crashing=new WorktreeCompaction(f.authority);
    const old=await f.write('artifacts/cache/discard.bin','discarded');
    await f.register(crashing,1,old);
    await f.register(crashing,2,await f.write('artifacts/cache/latest.bin','latest'));
    await killAt(f.authority,f.binding,checkpoint);
    await assert.rejects(access(path.join(f.worktree,old.path)),{code:'ENOENT'});
    await f.write(old.path,'authored replacement');
    const replacement=await lstat(path.join(f.worktree,old.path),{bigint:true});
    const fresh=new WorktreeCompaction(f.authority);
    assert.deepEqual(await fresh.pendingOwners(f.binding.registration.common_git_dir),[{ownerId:'task',worktreePath:f.worktree}]);
    const result=await fresh.compact(f.binding,{budgetBytes:0},owner);
    assert.equal(result.recoveredBytes,old.bytes);
    assert.equal((await lstat(path.join(f.worktree,old.path),{bigint:true})).ino,replacement.ino);
    assert.equal(await readFile(path.join(f.worktree,old.path),'utf8'),'authored replacement');
    assert.deepEqual(await fresh.pendingOwners(f.binding.registration.common_git_dir),[]);
    assert.equal((await fresh.compact(f.binding,{budgetBytes:0},owner)).recoveredBytes,0);
  });
}

test('startup-only recovery finishes its old plan without authorizing a new one',async t=>{
  const f=await fixture(t);
  const interrupted=new WorktreeCompaction(f.authority,{afterQuarantine:async()=>{throw new Error('interrupted');}});
  const largest=await f.write('artifacts/cache/large.bin','older, larger output');
  const independent=await f.write('artifacts/cache/small.bin','small');
  await f.register(interrupted,1,largest,independent);
  await f.register(interrupted,2,await f.write('artifacts/cache/current.log','latest'));
  await assert.rejects(interrupted.compact(f.binding,{budgetBytes:independent.bytes+6},owner),/interrupted/);
  const fresh=new WorktreeCompaction(f.authority);
  const recovered=await fresh.compact(f.binding,{budgetBytes:0,recoveryOnly:true},owner);
  assert.equal(recovered.recoveredBytes,largest.bytes);
  assert.equal(recovered.reclaimableBytes,independent.bytes);
  assert.equal(recovered.operations.length,1);
  await access(path.join(f.worktree,independent.path));
  assert.equal((await fresh.pendingOwners(f.binding.registration.common_git_dir)).length,0);
});
