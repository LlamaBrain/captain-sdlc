import { lstat, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { putAuthorizedOnceExact, readAuthorizedReadOnly } from './authority.js';
import { outputRoot } from './output-retention.js';
import { readWorktreeRegistration, storageRegistrationId, type WorktreeRegistration } from './worktree-storage.js';
import { assertWorktreeBinding, git, gitRaw, withReadOnlyGit } from './workspace.js';

type Identity = { dev:string; ino:string; created:string };
type SignedCloneIdentity = {
  id:string;
  root:string;
  owner:{registration:WorktreeRegistration;outputRoot:string};
  checkout:Identity;
  files:Array<Identity & {name:string;kind:'dir'|'file'}>;
  head?:string;
  producer?:{scope:string;revision:number;sha256:string};
};

export type ManagedCloneMeasurement = {
  root:string;
  bytes:number|null;
  disposition:'retained';
  complete:boolean;
  measurement:'logical';
  allocatedBytes:null;
  reason:string;
};

const maxInventoryEntries=8192;
const maxEnrollmentEntries=1024;
const unverifiedReverseDependencies='Reverse Git dependencies outside Captain-managed records are unverified.';
const same=(a:string,b:string)=>path.relative(a,b)==='';
const exact=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);

export function cloneRegistrationNamespace(registration: WorktreeRegistration) {
  return `owned-temp-clones-${storageRegistrationId(registration.common_git_dir,registration.worktree_path)}`;
}

async function stat(name:string) {
  try { return await lstat(name,{bigint:true}); }
  catch(error) { if ((error as NodeJS.ErrnoException)?.code!=='ENOENT') throw error; }
}

async function exactDirectory(name:string, entry?:Identity) {
  const info=await stat(name);
  return !!info?.isDirectory() && !info.isSymbolicLink() && !!info.ino && same(await realpath(name),name) &&
    (!entry || (info.dev.toString()===entry.dev && info.ino.toString()===entry.ino && info.birthtimeNs.toString()===entry.created));
}

async function directoryWitness(name:string): Promise<Identity> {
  const info=await stat(name);
  if (!info?.isDirectory() || !info.ino || info.isSymbolicLink() || !same(await realpath(name),name)) {
    throw new Error('Temporary clone enrollment requires a real directory.');
  }
  return {dev:info.dev.toString(),ino:info.ino.toString(),created:info.birthtimeNs.toString()};
}

async function assertCloneOuterBinding(dataRoot:string, registration:WorktreeRegistration, root:string,
    configuredSlot:string, identity:Identity) {
  const checkout=registration.worktree_path;
  const verified=await readWorktreeRegistration(dataRoot,registration.common_git_dir,checkout);
  if (!exact(verified,registration)) throw new Error('Temporary clone lost the exact signed checkout registration.');
  await assertWorktreeBinding(checkout,registration.branch,registration.common_git_dir,undefined,false,registration.git_dir);
  const output=path.join(checkout,outputRoot(configuredSlot));
  if (!same(path.dirname(root),output) || !await exactDirectory(checkout,identity)) {
    throw new Error('Temporary clone checkout or output slot changed.');
  }
  for (let cursor=output; !same(cursor,checkout); cursor=path.dirname(cursor)) {
    if (!await exactDirectory(cursor) || await stat(path.join(cursor,'.git'))) {
      throw new Error('Temporary clone output crosses linked or nested storage.');
    }
  }
  const name=path.relative(checkout,root).split(path.sep).join('/');
  if (await gitRaw(['ls-files','--stage','-z','--',name],checkout) || await gitRaw(['ls-tree','-z','HEAD','--',name],checkout)) {
    throw new Error('Temporary clone overlaps tracked outer worktree content.');
  }
  // Git's directory-form ignore query requires a physical directory check first.
  await directoryWitness(root);
  await git(['check-ignore','--no-index','--quiet','--',`${name}/`],checkout);
}

async function exactCloneHead(root:string, gitDir:string) {
  const [top,administration,common,...extra]=(await git(['rev-parse','--path-format=absolute','--show-toplevel',
    '--absolute-git-dir','--git-common-dir'],root)).split(/\r?\n/);
  if (!top || !administration || !common || extra.length || !same(top,root) || !same(administration,gitDir) || !same(common,gitDir)) {
    throw new Error('Temporary clone Git checkout or common-directory binding differs.');
  }
  for (const alternate of ['alternates','http-alternates']) if (await stat(path.join(gitDir,'objects','info',alternate))) {
    throw new Error('Temporary clone uses an external Git object dependency.');
  }
  const head=await git(['--no-lazy-fetch','rev-parse','--verify','HEAD^{commit}'],root);
  if (await git(['--no-lazy-fetch','cat-file','-t',head],root) !== 'commit') throw new Error('Temporary clone lacks its exact local HEAD commit.');
  return head;
}

async function scanClone(root:string,gitDir:string,max:number,independent:boolean) {
  let entries=0, bytes=0;
  const seen=new Set<string>(), issues=new Set<string>();
  async function visit(named:string) {
    for await (const child of await opendir(named)) {
      if (++entries>max) { issues.add('Inventory reached its entry bound.'); return; }
      const absolute=path.join(named,child.name), info=await stat(absolute);
      if (!info || !info.ino || info.isSymbolicLink()) { issues.add('An entry disappeared or has an unverified filesystem identity.'); continue; }
      if (info.isDirectory()) {
        if (!await exactDirectory(absolute) || (!same(absolute,gitDir) && await stat(path.join(absolute,'.git')))) {
          issues.add('Inventory found a nested checkout or reparse point.');
          continue;
        }
        await visit(absolute);
        if (entries>max) return;
        continue;
      }
      const key=`${info.dev}:${info.ino}`;
      if (seen.has(key)) continue;
      if (!info.isFile() || (independent && info.nlink!==1n) || BigInt(bytes)+info.size>BigInt(Number.MAX_SAFE_INTEGER)) {
        issues.add('Inventory found an alias or unmeasurable entry.');
        continue;
      }
      bytes+=Number(info.size);
      seen.add(key);
    }
  }
  try { await visit(root); }
  catch(error) { issues.add(`Inventory could not finish a directory read: ${(error as Error).message}`); }
  return {bytes,issues};
}

export async function enrollManagedClone(dataRoot:string,registration:WorktreeRegistration,
    selection:{path:string;head:string;outputRoot:string},producer:NonNullable<SignedCloneIdentity['producer']>,assertOwner:()=>Promise<void>) {
  const checkout=registration.worktree_path, root=path.join(checkout,selection.path), gitDir=path.join(root,'.git'), id=path.basename(root);
  if (!/^[a-f0-9]{32}$/.test(id) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(selection.head) ||
      !/^[a-z][a-z-]*$/.test(producer.scope) || !Number.isSafeInteger(producer.revision) || producer.revision<0 ||
      !/^[a-f0-9]{64}$/.test(producer.sha256)) throw new Error('Temporary clone enrollment requires an exact signed producer selection.');
  return withReadOnlyGit(async()=>{
    await assertOwner();
    const checkoutIdentity=await directoryWitness(checkout);
    await assertCloneOuterBinding(dataRoot,registration,root,selection.outputRoot,checkoutIdentity);
    const rootIdentity=await directoryWitness(root), gitIdentity=await directoryWitness(gitDir);
    const {issues}=await scanClone(root,gitDir,maxEnrollmentEntries,true);
    if (issues.size) throw new Error(`Temporary clone enrollment is unverified: ${[...issues].join(' ')}`);
    if (await exactCloneHead(root,gitDir) !== selection.head) throw new Error('Temporary clone HEAD differs from the producer manifest.');
    await assertOwner();
    await assertCloneOuterBinding(dataRoot,registration,root,selection.outputRoot,checkoutIdentity);
    if (!await exactDirectory(root,rootIdentity) || !await exactDirectory(gitDir,gitIdentity) ||
        await exactCloneHead(root,gitDir) !== selection.head) throw new Error('Temporary clone HEAD or physical identity differs during enrollment.');
    await assertOwner();
    const record:SignedCloneIdentity={id,root,owner:{registration,outputRoot:selection.outputRoot},checkout:checkoutIdentity,
      files:[{...rootIdentity,name:'',kind:'dir'},{...gitIdentity,name:'.git',kind:'dir'}],head:selection.head,producer};
    await putAuthorizedOnceExact(dataRoot,cloneRegistrationNamespace(registration),id,record);
  });
}

export async function measureManagedClone(dataRoot:string, registration:WorktreeRegistration, root:string,
    options:{maxEntries?:number} = {}): Promise<ManagedCloneMeasurement|undefined> {
  const max=options.maxEntries??maxInventoryEntries;
  if (!Number.isSafeInteger(max) || max<=0 || max>maxInventoryEntries) throw new Error('Temporary clone inventory entry bound is invalid.');
  const id=path.basename(root);
  if (!path.isAbsolute(root) || !/^[a-f0-9]{32}$/.test(id)) return;
  let record: SignedCloneIdentity;
  try { record=await readAuthorizedReadOnly<SignedCloneIdentity>(dataRoot,cloneRegistrationNamespace(registration),id); }
  catch(error) { if ((error as NodeJS.ErrnoException)?.code==='ENOENT') return; throw error; }
  if (!same(record.root,root)) return;
  const base={root,disposition:'retained',measurement:'logical',allocatedBytes:null} as const;
  const withheld=(reason:string):ManagedCloneMeasurement=>({...base,bytes:null,complete:false,reason:`${reason} ${unverifiedReverseDependencies}`});
  if (record.id!==id || !exact(registration,record.owner.registration)) return withheld('Signed temporary clone ownership changed.');
  const rootEntry=record.files.find(entry=>entry.name===''&&entry.kind==='dir');
  const gitEntry=record.files.find(entry=>entry.name==='.git'&&entry.kind==='dir');
  if (!rootEntry || !gitEntry) return withheld('Signed temporary clone lacks its physical identity.');
  const gitDir=path.join(root,'.git');
  try {
    await withReadOnlyGit(()=>assertCloneOuterBinding(dataRoot,registration,root,record.owner.outputRoot,record.checkout));
  } catch(error) { return withheld((error as Error).message); }
  if (!await exactDirectory(root,rootEntry)) return withheld('Temporary clone root identity changed.');
  if (!await exactDirectory(gitDir,gitEntry)) return withheld('Temporary clone Git directory identity changed.');

  const {bytes,issues}=await scanClone(root,gitDir,max,false);
  if (!await exactDirectory(root,rootEntry) || !await exactDirectory(gitDir,gitEntry)) {
    return withheld('Temporary clone or Git directory identity changed during inventory.');
  }
  if (record.head && !issues.size) {
    try {
      if (await withReadOnlyGit(()=>exactCloneHead(root,gitDir)) !== record.head) return withheld('Temporary clone HEAD changed after enrollment.');
    } catch(error) { return withheld((error as Error).message); }
  }
  return {...base,bytes,complete:!issues.size,reason:[unverifiedReverseDependencies,...issues].join(' ')};
}
