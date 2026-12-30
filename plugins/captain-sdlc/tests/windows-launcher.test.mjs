import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const launcher = path.join(root, 'bin', 'captain-hook.exe');
const run = (args, input = '') => spawnSync(launcher, args, { input, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
const config = JSON.parse(readFileSync(path.join(root, 'hooks', 'hooks.json'), 'utf8'));

function runRegisteredMutationHook(input, pluginRoot = root) {
  const [group] = config.hooks.PreToolUse;
  const [handler] = group.hooks;
  return spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', handler.commandWindows], {
    env: { ...process.env, PLUGIN_ROOT: pluginRoot }, input, encoding: 'utf8', windowsHide: true, timeout: 15000,
  });
}

test('launcher has the Windows GUI subsystem so it does not allocate a console', () => {
  const pe = readFileSync(launcher);
  assert.equal(pe.readUInt16LE(pe.readUInt32LE(0x3c) + 24 + 68), 2);
});

test('launcher preserves stdin, Unicode, stdout, stderr and blocking exit code', () => {
  const result = run(['-e', "let s='';process.stdin.setEncoding('utf8');process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{process.stdout.write(s);process.stderr.write('denied');process.exitCode=2;});"], '{"prompt":"café ☃"}');
  assert.equal(result.error, undefined);
  assert.equal(result.stdout, '{"prompt":"café ☃"}');
  assert.equal(result.stderr, 'denied');
  assert.equal(result.status, 2);
});

test('launcher preserves argument quoting and empty arguments', () => {
  const args = ['space value', 'a"b', 'trailing\\', '', 'C:\\space path\\'];
  const result = run(['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))', '--', ...args]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), args);
});

test('launcher drains large stdout and stderr without deadlocking', () => {
  const result = run(['-e', "process.stdout.write('o'.repeat(200000));process.stderr.write('e'.repeat(200000));"]);
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0);
  assert.equal(result.stdout.length, 200000);
  assert.equal(result.stderr.length, 200000);
});

test('Codex hook groups route every Windows hook through the hidden launcher', () => {
  const scripts = {
    UserPromptSubmit: 'user-prompt.mjs',
    PreToolUse: 'mutation-gate.mjs',
    Stop: 'completion-gate.mjs',
    SubagentStop: 'completion-gate.mjs',
  };
  assert.deepEqual(Object.keys(config.hooks).sort(), Object.keys(scripts).sort());
  for (const [event, script] of Object.entries(scripts)) {
    const groups = config.hooks[event];
    assert.equal(groups.length, 1, `${event} must have one Codex matcher group`);
    assert.ok(Array.isArray(groups[0].hooks), `${event} must nest commands in a Codex hooks array`);
    assert.equal(groups[0].hooks.length, 1, `${event} must dispatch exactly one command`);
    const [handler] = groups[0].hooks;
    assert.equal(handler.type, 'command');
    assert.equal(handler.command, `node "\${PLUGIN_ROOT}/scripts/${script}"`);
    assert.equal(handler.commandWindows, `try { $hook = Start-Process -FilePath (Join-Path $env:PLUGIN_ROOT 'bin/captain-hook.exe') -ArgumentList ('"{0}"' -f (Join-Path $env:PLUGIN_ROOT 'scripts/${script}')) -NoNewWindow -Wait -PassThru -ErrorAction Stop; exit $hook.ExitCode } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }`);
    assert.equal(handler.async, undefined);
  }
});

test('DF-057 registered Windows commands preserve distinct parent and child observations', async t => {
  const { mkdtemp, readdir, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const data = await mkdtemp(path.join(tmpdir(), 'captain-stop-'));
  t.after(() => rm(data, { recursive:true, force:true }));
  const env = { ...process.env, PLUGIN_ROOT:root, PLUGIN_DATA:data, CAPTAIN_PLUGIN_DATA:data, CODEX_PLUGIN_DATA:data };
  for (const event of ['SubagentStop', 'Stop', 'SubagentStop']) {
    const [handler] = config.hooks[event][0].hooks;
    const input = JSON.stringify({ hook_event_name:event, session_id:'parent', cwd:root, turn_id:'turn',
      ...(event === 'SubagentStop' ? {agent_type:'worker', agent_id:'child'} : {}) });
    const result = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', handler.commandWindows],
      { env, input, encoding:'utf8', windowsHide:true, timeout:15000 });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
  }
  const names = await readdir(path.join(data, 'completion-observations'));
  assert.deepEqual(names.map(name => name.split('-')[0]).sort(), ['Stop', 'SubagentStop']);
});

test('DF-009 registered Windows hook accepts shell_command inspection before Begin', () => {
  const result = runRegisteredMutationHook(JSON.stringify({
    cwd: root, tool_name: 'shell_command', tool_input: { command: 'git status --short --branch' },
  }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
});

test('actual mutation hook still denies mutations without a permit', () => {
  const result = runRegisteredMutationHook(JSON.stringify({
    cwd: path.join(root, 'nonexistent-repository'), tool_name: 'apply_patch', tool_input: { command: '*** Add File: example.txt' }
  }));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).hookSpecificOutput.permissionDecision, 'deny');
});

test('the registered Windows hook reports launcher failure to Codex', () => {
  const result = runRegisteredMutationHook('{');
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /SyntaxError/);
  const missingLauncher = runRegisteredMutationHook('{}', path.join(root, 'nonexistent-plugin-root'));
  assert.equal(missingLauncher.error, undefined);
  assert.equal(missingLauncher.status, 1, missingLauncher.stderr);
  assert.ok(missingLauncher.stderr.trim());
});

test('cancelling launcher terminates Node and its descendant', async () => {
  const child = spawn(launcher, ['-e', "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true});console.log(JSON.stringify([process.pid,c.pid]));setInterval(()=>{},1000);"], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const started = await Promise.race([once(child.stdout, 'data'), new Promise((_, reject) => setTimeout(() => reject(new Error('child startup timeout')), 5000).unref())]);
  const ids = JSON.parse(String(started[0]));
  child.kill();
  await once(child, 'close');
  for (let retry = 0; retry < 40; retry++) {
    if (ids.every(id => { try { process.kill(id, 0); return false; } catch (error) { return error.code === 'ESRCH'; } })) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  assert.fail('hook process survived launcher cancellation');
});

test("Windows release launchers reproduce exactly across two clean build directories", {skip:process.platform !== "win32"}, async t => {
  const {mkdtempSync,mkdirSync,copyFileSync,rmSync} = await import("node:fs");
  const {tmpdir}=await import("node:os");
  const {createHash}=await import("node:crypto");
  const compile=()=>{
    const fixture=mkdtempSync(path.join(tmpdir(),"captain-launcher-"));
    t.after(()=>rmSync(fixture,{force:true,recursive:true}));
    const scripts=path.join(fixture,"scripts");
    mkdirSync(scripts);
    for(const file of ["build-windows-launcher.mjs","windows-hook-launcher.cs","windows-filesystem-helper.cs"])
      copyFileSync(path.join(root,"scripts",file),path.join(scripts,file));
    const result=spawnSync(process.execPath,[path.join(scripts,"build-windows-launcher.mjs")],
      {cwd:fixture,windowsHide:true,encoding:"utf8"});
    assert.equal(result.status,0,result.stdout+result.stderr);
    return ["captain-hook.exe","captain-filesystem.exe"].map(name=>
      createHash("sha256").update(readFileSync(path.join(fixture,"bin",name))).digest("hex"));
  };
  assert.deepEqual(compile(),compile());
});
