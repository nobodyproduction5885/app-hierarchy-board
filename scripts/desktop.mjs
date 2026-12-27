/** Windows-native build entry. Does not install, download, pull, or kill any process. */
import { spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import { constants, existsSync } from 'node:fs';
import { developmentProfile, startDevelopmentServer, PRODUCTION_ID } from './native-profile.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from './build.mjs';
import { copyRuntimeDependencies } from './copy-runtime-dependencies.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mode = process.argv[2];
function check(condition, message) { if (!condition)
    throw new Error(message); }
async function development(cli, target) {
    const name = process.argv[3] ?? 'local';
    const config = JSON.parse(await readFile(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    const profile = developmentProfile(config, root, name, process.env);
    const targetDir = join(profile.directory, 'target');
    const env = { ...process.env, CARGO_TARGET_DIR: targetDir };
    await mkdir(profile.directory, { recursive: true });
    const binary = join(profile.directory, 'hierarchy-node.exe');
    // Keep each profile's Node sidecar stable across restarts and refuse a
    // changed runtime until the owner selects a fresh development profile.
    try { await cp(process.execPath, binary, { mode: constants.COPYFILE_EXCL, force: false, errorOnExist: true }); }
    catch (error) { if (error.code !== 'EEXIST' && error.code !== 'ERR_FS_CP_EEXIST') throw error; }
    const digest = bytes => createHash('sha256').update(bytes).digest('hex');
    check(digest(await readFile(binary)) === digest(await readFile(process.execPath)), 'Development Node identity changed.');
    const overlay = JSON.stringify(profile.overlay);
    const configPath = join(profile.directory, 'tauri-profile.json');
    try { await writeFile(configPath, overlay, { flag: 'wx' }); }
    catch (error) {
        if (error.code !== 'EEXIST' || await readFile(configPath, 'utf8') !== overlay) throw error;
    }
    // A debug build embeds the existing dist. Interactive dev owns its Vite
    // socket before starting Tauri and holds it for the whole native session.
    let server;
    try {
        if (mode === 'dev') {
            server = await startDevelopmentServer(join(root, 'vite.react.config.ts'), profile);
        }
        const args = mode === 'dev' ? ['dev', '--config', configPath] :
            ['build', '--debug', '--no-bundle', '--config', configPath, '--', '--locked'];
        const child = spawn(process.execPath, [cli, ...args], { cwd: root, stdio: 'inherit', env });
        const status = await new Promise((done, reject) => { child.once('error', reject); child.once('exit', done); });
        check(status === 0, `Tauri ${mode} failed (${status}).`);
        if (mode === 'build-dev') {
            const executable = join(targetDir, 'debug', 'hierarchy-board.exe');
            const bytes = await readFile(executable);
            check(bytes.includes(Buffer.from(profile.identifier)) && !bytes.includes(Buffer.from(PRODUCTION_ID)) &&
                !bytes.includes(Buffer.from(PRODUCTION_ID, 'utf16le')), 'Compiled development identity mismatch.');
            console.log(`DEVELOPMENT_BUILD_PASS: ${target}; EXE SHA-256 ${digest(bytes)}; ${executable}`);
        }
    } finally { if (server) await server.close(); }
}

async function prepare() {
    check(['dev', 'build-dev', 'build', 'prepare'].includes(mode), 'Use: node scripts/desktop.mjs dev|build-dev [profile] or build|prepare');
    const developmentMode = mode === 'dev' || mode === 'build-dev';
    check(process.argv.length <= (developmentMode ? 4 : 3) && !process.env.TAURI_CONFIG,
        'Unexpected native configuration or arguments.');
    check(process.platform === 'win32', 'This native packaging profile is Windows-first. Build it on Windows; the web/runtime remain portable.');
    const [major, minor] = process.versions.node.split('.').map(Number);
    check(major > 22 || (major === 22 && minor >= 16), 'Node.js 22.16 or newer is required.');
    await import('node:sqlite');
    const probe = spawnSync('rustc', ['-vV'], { encoding: 'utf8', timeout: 10000 });
    check(probe.status === 0, 'rustc is missing or failed. Install the Windows Rust/C++ prerequisites before this stage.');
    const target = probe.stdout.match(/^host: (.+)$/m)?.[1]?.trim();
    check(target?.endsWith('-pc-windows-msvc'), 'The Windows MSVC Rust toolchain is required.');
    check((process.arch === 'x64' && target.startsWith('x86_64-')) || (process.arch === 'arm64' && target.startsWith('aarch64-')), 'Node and the Rust host architecture do not match. Cross-compilation is not configured.');
    const cli = join(root, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
    if (mode !== 'prepare')
        check(existsSync(cli), 'Tauri CLI is missing. Run the explicit InstallDesktopTools stage or install package.json dev dependencies first.');
    if (developmentMode) return development(cli, target);
    const licenseCandidates = [process.env.HIERARCHY_NODE_LICENSE, join(dirname(process.execPath), 'LICENSE'), join(dirname(process.execPath), 'LICENSE.txt')].filter(Boolean);
    let license;
    for (const candidate of licenseCandidates) {
        try {
            await access(candidate);
            license = candidate;
            break;
        }
        catch { }
    }
    check(license, 'The Node distribution LICENSE file was not found. Set HIERARCHY_NODE_LICENSE to the matching installed Node distribution license. No binary was bundled.');
    await build();
    const binaries = join(root, 'src-tauri', 'binaries');
    const resources = join(root, 'src-tauri', 'resources');
    await mkdir(binaries, { recursive: true });
    await mkdir(resources, { recursive: true });
    await copyRuntimeDependencies(root, resources);
    const binary = join(binaries, `hierarchy-node-${target}.exe`);
    await cp(process.execPath, binary);
    // Preparation must not retain an older hashed/legacy frontend beside the default.
    await rm(join(resources, 'dist'), { recursive: true, force: true });
    for (const folder of ['runtime', 'dist'])
        await cp(join(root, folder), join(resources, folder), { recursive: true });
    for (const folder of ['core', 'service'])
        await cp(join(root, 'packages', folder), join(resources, 'packages', folder), { recursive: true });
    await mkdir(join(resources, 'packages', 'storage'), { recursive: true });
    await cp(join(root, 'packages', 'storage', 'sqlite.mjs'), join(resources, 'packages', 'storage', 'sqlite.mjs'));
    await cp(license, join(resources, 'NODE-LICENSE.txt'));
    const hash = createHash('sha256').update(await readFile(binary)).digest('hex');
    await writeFile(join(resources, 'runtime-provenance.json'), JSON.stringify({ node: process.version, target, nodeSha256: hash, application: '0.1.0', preparedAt: new Date().toISOString() }, null, 2) + '\n');
    console.log(`DESKTOP_PREPARE_PASS: Node ${process.version}; target ${target}; bundled Node SHA-256 ${hash}`);
    if (mode === 'prepare')
        return;
    const result = spawnSync(process.execPath, [cli, 'build', '--bundles', 'nsis', '--', '--locked'], { cwd: root, stdio: 'inherit' });
    if (result.error)
        throw result.error;
    check(result.status === 0, `Tauri ${mode} failed (${result.status ?? result.signal}).`);
}
prepare().catch(error => { console.error(`DESKTOP_BLOCKED: ${error.message}`); process.exitCode = 1; });
