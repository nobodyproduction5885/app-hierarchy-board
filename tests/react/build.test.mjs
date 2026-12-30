import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';

import { productionCsp } from '../../react/production-csp.mjs';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');

test('only current shared source remains and the legacy command is unavailable', async () => {
  for (const path of ['src/app.mjs', 'src/index.html', 'src/styles.css', 'src/ui/canvas.mjs',
    'src/ui/dialogs.mjs', 'tests/browser_test.py', 'tests/browser_legacy_live.py']) {
    await assert.rejects(access(new URL(`../../${path}`, import.meta.url)), { code: 'ENOENT' }, path);
  }
  const sourceRoot = fileURLToPath(new URL('../../src/', import.meta.url));
  const shared = (await readdir(sourceRoot, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => relative(sourceRoot, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
  assert.deepEqual(shared, ['assets/icon.svg', 'client.mjs', 'import-worker.mjs', 'theme.mjs', 'ui/html.mjs']);
  assert.deepEqual(Object.keys(await import('../../src/ui/html.mjs')), ['downloadJSON']);
  for (const [consumer, dependency] of [
    ['client.ts', '../src/client.mjs'], ['ImportForm.tsx', '../src/import-worker.mjs'],
    ['main.tsx', '../src/theme.mjs'], ['App.tsx', '../src/ui/html.mjs'], ['index.html', '../src/assets/icon.svg'],
  ]) assert.ok((await read(`../../react/${consumer}`)).includes(dependency), `${consumer} resolves ${dependency}`);
  const vite = await read('../../vite.react.config.ts');
  assert.ok(vite.includes('./react/production-csp.mjs'));
  assert.doesNotMatch(vite, /src\/index\.html/);
  const server = await read('../../scripts/serve.mjs');
  assert.doesNotMatch(server, /--source|source\s*\?/);
  const rejected = spawnSync(process.execPath, [fileURLToPath(new URL('../../scripts/serve.mjs', import.meta.url)), '--source'],
    { encoding: 'utf8', timeout: 5000, windowsHide: true });
  assert.equal(rejected.error, undefined, 'removed flag must fail before starting a server');
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /Supported options:/);
});

test('Vite output uses relative local assets and the accepted production CSP', async () => {
  const html = await read('../../dist/index.html');
  const policy = text => text.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1]?.replaceAll('&#39;', "'");
  assert.equal(createHash('sha256').update(productionCsp).digest('hex'),
    'ff38bd095dcf5f0ddc0b74edb4eef0dd57fe7825890fd7178df1316d98edfb26', 'exact accepted production policy');
  assert.equal(policy(html), productionCsp);
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>[^<]+<\/script>/i.test(html), 'no inline boot scripts');
  const assets = [...html.matchAll(/(?:src|href)="([^"]+)"/g)].map(match => match[1]);
  assert.ok(assets.some(asset => asset.endsWith('.js')));
  assert.ok(assets.some(asset => asset.endsWith('.css')));
  for (const asset of assets) {
    assert.match(asset, /^\.\/assets\//);
    assert.ok((await read(`../../dist/${asset}`)).length > 0);
  }
  const css = await read(`../../dist/${assets.find(asset => asset.endsWith('.css'))}`);
  assert.match(css, /--nw-color-surface-canvas/);
  assert.match(css, /data-theme[=\s]*["']?dark/);
});

test('web, connected runtime and Tauri share the default React build and development entry', async () => {
  const pkg = JSON.parse(await read('../../package.json'));
  assert.equal(pkg.scripts.build, 'node scripts/build.mjs');
  assert.equal(pkg.scripts['build:web'], 'node scripts/build.mjs');
  assert.equal(pkg.scripts['build:react'], pkg.scripts.build);
  assert.equal(pkg.scripts.dev, pkg.scripts['dev:react']);
  assert.equal(pkg.scripts['dev:web'], pkg.scripts.dev + ' --open');
  assert.equal(pkg.scripts.start, 'node scripts/serve.mjs');
  assert.equal(pkg.scripts['test:native:windows'], 'node tests/windows/run.mjs');
  const tauri = JSON.parse(await read('../../src-tauri/tauri.conf.json'));
  assert.equal(tauri.build.frontendDist, '../dist');
  assert.equal(tauri.build.beforeDevCommand.script, 'npm run dev');
  assert.equal(tauri.build.devUrl, 'http://127.0.0.1:3144');
  assert.match(await read('../../runtime/server.mjs'), /webRoot = join\(ROOT, 'dist'\)/);
  const desktop = await read('../../scripts/desktop.mjs');
  assert.match(desktop, /import \{ build \} from '\.\/build.mjs'/);
  assert.match(desktop, /'--bundles', 'nsis', '--', '--locked'/, 'release packaging forwards the locked graph to Cargo');
  const vite = await read('../../vite.react.config.ts');
  assert.match(vite, /outDir: fileURLToPath\(new URL\('\.\/dist', import\.meta\.url\)\)/);
  assert.doesNotMatch(vite, /dist-react/);
  assert.match(vite, /server: \{ host: '127.0.0.1', port: 3144, strictPort: true \}/);
});

test('the sole tracked product distribution exactly matches reproducible React bytes', async () => {
  const cwd = fileURLToPath(new URL('../../', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  const tracked = git('ls-files', '--', 'dist').split('\n');
  const built = (await readdir(new URL('../../dist/', import.meta.url), { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile()).map(entry => relative(cwd, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
  assert.ok(tracked.includes('dist/index.html'));
  assert.ok(tracked.includes('dist/build-info.json'));
  assert.deepEqual(tracked.sort(), built, 'every accepted distribution file remains tracked');
  assert.equal(git('ls-files', '--', 'dist-react'), '', 'no second product distribution');
  const info = JSON.parse(await read('../../dist/build-info.json'));
  assert.equal(info.renderer, 'react');
  assert.equal(info.builtAt, undefined);
  assert.deepEqual(Object.keys(info.files).sort(), built.filter(path => path !== 'dist/build-info.json').map(path => path.slice(5)));
  for (const path of built) {
    const bytes = await readFile(join(cwd, path));
    const indexed = execFileSync('git', ['show', `:${path}`], { cwd });
    assert.deepEqual(bytes, indexed, `${path}: build must reproduce the tracked product bytes`);
    if (path !== 'dist/build-info.json') assert.equal(createHash('sha256').update(bytes).digest('hex'), info.files[path.slice(5)]);
  }
  const entry = await read('../../dist/index.html');
  assert.match(entry, /<div id="root">/);
  assert.doesNotMatch(entry, /src\/app\.mjs/);
  assert.ok(built.some(path => /assets\/import-worker-[\w-]+\.js$/.test(path)));
});

test('React CSS resolves released/shared and app-owned tokens without override debt', async () => {
  const files = (await readdir(new URL('../../react/', import.meta.url))).filter(name => name.endsWith('.css'));
  const styles = await Promise.all(files.map(name => read(`../../react/${name}`)));
  const css = styles.join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /!\s*important\b/i);
  const released = await readFile(new URL(import.meta.resolve('@nobodyworld/ui-tokens/tokens.css')), 'utf8');
  const declarations = new Set([...`${released}\n${css}`.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
  for (const [, token] of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(declarations.has(token), `${token} is released or declared locally`);
  const tokens = await read('../../react/canvas-tokens.css');
  const expected = { blue: '#4878c4', violet: '#9571c0', teal: '#40967f', amber: '#b58b37', rose: '#b66d90', slate: '#71829c' };
  for (const [color, hex] of Object.entries(expected)) {
    assert.match(tokens, new RegExp(`--canvas-tone-${color}: ${hex};`));
    assert.equal(css.split(hex).length - 1, 1, `${color} has one app-owned identity definition`);
  }
  for (let i = 0; i < files.length; i++) if (files[i] !== 'canvas-tokens.css') {
    assert.doesNotMatch(styles[i], /#[\da-f]{3,8}\b|\brgba?\(/i, 'literal colors/effects belong to the canvas semantic layer');
  }
  const pkg = JSON.parse(await read('../../package.json'));
  const lock = JSON.parse(await read('../../package-lock.json'));
  for (const name of ['ui-tokens', 'ui-react', 'ui-icons']) {
    const id = `@nobodyworld/${name}`;
    const source = `file:vendor/${name}`;
    const bundled = JSON.parse(await read(`../../vendor/${name}/package.json`));
    const installed = JSON.parse(await read(`../../node_modules/${id}/package.json`));
    assert.equal(pkg.dependencies[id], source);
    assert.equal(lock.packages[''].dependencies[id], source);
    assert.equal(lock.packages[`node_modules/${id}`].resolved, source);
    assert.equal(lock.packages[`node_modules/${id}`].version, '0.1.0');
    for (const manifest of [bundled, installed]) {
      assert.equal(manifest.name, id);
      assert.equal(manifest.version, '0.1.0');
    }
  }
  execFileSync(process.execPath, ['scripts/verify-vendor.mjs'], { cwd: fileURLToPath(new URL('../../', import.meta.url)) });
});
