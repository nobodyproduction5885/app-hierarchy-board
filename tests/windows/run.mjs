import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute } from 'node:path';
import { spawn } from 'node:child_process';

if (process.platform !== 'win32') throw new Error('This acceptance driver requires Windows.');
const args = process.argv.slice(2);
const configAt = args.indexOf('--config');
if (configAt < 0 || !args[configAt + 1] || !isAbsolute(args[configAt + 1])) {
  throw new Error('Usage: npm run test:native:windows -- --config <absolute private JSON path> [--mode all|native|connected]');
}
if (args.some((value, i) => i % 2 === 0 && !['--config', '--mode'].includes(value)) || args.length % 2) {
  throw new Error('Only --config and --mode are supported.');
}
const config = JSON.parse(readFileSync(args[configAt + 1], 'utf8').replace(/^\uFEFF/, ''));
const modeAt = args.indexOf('--mode');
const mode = modeAt < 0 ? 'all' : args[modeAt + 1];
if (!['all', 'native', 'connected'].includes(mode)) throw new Error('Invalid acceptance mode.');
if (!isAbsolute(config.pwshPath)) throw new Error('Configure the explicit PowerShell executable.');
const entry = fileURLToPath(new URL('./Start-Acceptance.ps1', import.meta.url));
const child = spawn(config.pwshPath, [
  '-NoLogo', '-NoProfile', '-File', entry, '-ConfigPath', args[configAt + 1], '-Mode', mode,
], { stdio: 'inherit', windowsHide: true });
child.on('error', error => { console.error(error.message); process.exitCode = 1; });
child.on('exit', (code, signal) => { process.exitCode = signal ? 1 : (code ?? 1); });
