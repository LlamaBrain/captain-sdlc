import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const framework = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  // Use the SDK's deterministic compiler with the original .NET Framework
  // references. The legacy framework csc embeds a fresh MVID in each output.
  const dotnet = path.join(process.env.ProgramFiles, 'dotnet', 'dotnet.exe');
  function sdk(...args) {
    const result = spawnSync(dotnet, args, {cwd:root, encoding:'utf8', windowsHide:true});
    if (result.status !== 0) throw new Error('Windows launcher builds require the selected .NET SDK. ' +
      (result.error?.message ?? result.stderr));
    return result.stdout.trim();
  }
  const version = sdk('--version');
  const location = sdk('--list-sdks').split(/\r?\n/).find(line => line.startsWith(version + ' ['));
  if (!location?.endsWith(']')) throw new Error('Could not locate Roslyn for the selected .NET SDK ' + version);
  const compiler = path.join(location.slice(version.length + 2, -1), version, 'Roslyn', 'bincore', 'csc.dll');
  const refs = ['mscorlib.dll','System.dll','System.Core.dll'].map(name => '/reference:' + path.join(framework, name));
  mkdirSync(path.join(root, 'bin'), { recursive: true });
  for (const [source, executable] of [
    ['windows-hook-launcher.cs', 'captain-hook.exe'],
    ['windows-filesystem-helper.cs', 'captain-filesystem.exe'],
  ]) {
    const result = spawnSync(dotnet, [compiler, '/nologo', '/noconfig', '/nostdlib+', '/deterministic+',
      '/target:winexe', '/optimize+', '/platform:anycpu', ...refs,
      '/out:bin/' + executable, 'scripts/' + source],
    { cwd:root, stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Windows ' + executable + ' compilation failed: ' + result.status);
  }
}
