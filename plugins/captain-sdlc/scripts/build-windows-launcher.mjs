import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'win32') {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const compiler = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const bin = path.join(root, 'bin');
  mkdirSync(bin, { recursive: true });
  for (const [source, executable] of [
    ['windows-hook-launcher.cs', 'captain-hook.exe'],
    ['windows-filesystem-helper.cs', 'captain-filesystem.exe'],
  ]) {
    const result = spawnSync(compiler, ['/nologo', '/target:winexe', '/optimize+', '/platform:anycpu',
      `/out:${path.join(bin, executable)}`, path.join(root, 'scripts', source)],
    { stdio: 'inherit', windowsHide: true });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Windows ${executable} compilation failed: ${result.status}`);
  }
}
