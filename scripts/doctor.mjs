import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve, dirname, join } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [major, minor] = process.versions.node.split('.').map(Number);
const ok = major > 22 || (major === 22 && minor >= 16);
const output = { node: process.versions.node, nodeSupported: ok, platform: process.platform, architecture: process.arch, webBuilt: existsSync(join(root, 'dist', 'index.html')), tauriCLI: existsSync(join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js')), rust: false, checks: [] };
const rust = spawnSync('rustc', ['--version'], { encoding: 'utf8', timeout: 10000 });
output.rust = rust.status === 0;
output.rustVersion = rust.stdout?.trim() || null;
try {
    await import('node:sqlite');
    output.sqlite = true;
}
catch (error) {
    output.sqlite = false;
    output.checks.push(error.message);
}
if (!ok)
    output.checks.push('Node.js 22.16+ is required for the local SQLite runtime.');
if (!output.tauriCLI)
    output.checks.push('Native build only: install package.json development dependencies. The web build does not need them.');
if (!output.rust)
    output.checks.push('Native build only: Rust and platform build prerequisites are required.');
if (process.platform === 'win32')
    output.checks.push('Confirm Microsoft C++ Build Tools and WebView2 Runtime before desktop acceptance.');
console.log(JSON.stringify(output, null, 2));
if (!ok)
    process.exitCode = 1;
