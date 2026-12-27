import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';

export const PRODUCTION_ID = 'com.nobodyworld.hierarchyboard';

export function isolatedWindow(base, identifier, title) {
  assert.equal(base.identifier, PRODUCTION_ID);
  assert.notEqual(identifier, PRODUCTION_ID);
  assert.equal(base.app.windows.length, 1);
  assert.equal(base.app.windows[0].label, 'main');
  assert.deepEqual(base.app.security.capabilities, ['main-capability']);
  return { identifier, productName: title, app: { windows: [{ ...base.app.windows[0], title }] } };
}

function assertDirectPath(path) {
  try {
    const stat = lstatSync(path);
    assert.ok(!stat.isSymbolicLink() && relative(realpathSync.native(path), path) === '',
      'Development paths must resolve directly');
    if (stat.isFile()) assert.equal(stat.nlink, 1, 'Development files must be independent');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    assertDirectPath(dirname(path));
  }
}

export function developmentProfile(base, root, name, env) {
  assert.match(name, /^[a-z][a-z0-9-]{0,23}$/);
  assert.ok(!Object.keys(env).some(key => /^(WEBVIEW2_|TAURI_CONFIG$)/i.test(key) && env[key]),
    'Inherited WebView2 or Tauri overrides cannot identify an isolated profile');
  for (const path of [root, env.APPDATA, env.LOCALAPPDATA]) {
    assert.ok(typeof path === 'string' && isAbsolute(path));
    assertDirectPath(path);
  }
  const hash = value => createHash('sha256').update(value).digest('hex');
  const source = process.platform === 'win32' ? realpathSync.native(root).toLowerCase() : realpathSync.native(root);
  const identifier = 'com.nobodyworld.hierarchydev.w' + hash(source).slice(0, 12) + '.' + name;
  const port = 20000 + parseInt(hash(identifier).slice(0, 8), 16) % 20000;
  const directory = join(root, '.nw', 'native-development', identifier);
  const data = join(env.APPDATA, identifier);
  const webview = join(env.LOCALAPPDATA, identifier);
  for (const path of [directory, join(directory,'target','debug'), join(directory,'hierarchy-node.exe'),
    join(directory,'tauri-profile.json'), join(directory,'vite-cache'), data, webview, join(webview,'EBWebView'),
    ...['workspace.sqlite','workspace.sqlite-wal','workspace.sqlite-shm','mcp-connection.json'].map(file => join(data,file))]) {
    assertDirectPath(path);
  }
  assert.ok(!existsSync(join(data, 'mcp-connection.json')), 'A running or stale profile descriptor requires review');
  const overlay = isolatedWindow(base, identifier, 'Hierarchy Board Dev ' + name);
  // Tauri applies JSON merge-patch. Null removes the production Vite hook.
  overlay.build = { beforeDevCommand: null, devUrl: 'http://127.0.0.1:' + port };
  overlay.bundle = { active: false, externalBin: [], resources: [] };
  return { identifier, port, directory, data, webview, overlay };
}

export async function startDevelopmentServer(configFile, profile) {
  const { createServer } = await import('vite');
  const server = await createServer({ configFile, cacheDir: join(profile.directory, 'vite-cache'),
    server: { host: '127.0.0.1', port: profile.port, strictPort: true } });
  try {
    await server.listen();
    return server;
  } catch (error) {
    await server.close();
    throw error;
  }
}
