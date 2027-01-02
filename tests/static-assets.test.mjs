import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile, realpath, mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { staticFile, securityHeaders } from '../runtime/http.mjs';

test('production static serving returns exact React assets and no legacy renderer routes', async () => {
  const root = fileURLToPath(new URL('../dist/', import.meta.url));
  const server = createServer((req, res) => { void staticFile(req, res, root); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const info = JSON.parse(await readFile(join(root, 'build-info.json'), 'utf8'));
    for (const path of ['/', ...Object.keys(info.files).map(path => '/' + path), '/build-info.json']) {
      const response = await fetch(origin + path);
      assert.equal(response.status, 200, path);
      assert.equal(response.headers.get('content-security-policy'), securityHeaders['Content-Security-Policy']);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(join(root, path === '/' ? 'index.html' : path.slice(1))), path);
    }
    const head = await fetch(origin, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
    assert.equal((await fetch(origin, { method: 'POST' })).status, 405);
    for (const path of ['/app.mjs', '/styles.css', '/ui/canvas.mjs', '/ui/dialogs.mjs',
      '/src/index.html', '/src/app.mjs', '/packages/core/model.mjs', '/examples/nested.json']) {
      assert.equal((await fetch(origin + path)).status, 404, path);
    }
    for (const path of ['/%00', '/%5csrc%5capp.mjs']) assert.equal((await fetch(origin + path)).status, 400);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await assert.rejects(fetch(origin));
  }
});

test('obsolete source option cannot select an alternate renderer root', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'hierarchy-static-removal-')));
  await mkdir(join(root, 'src'));
  await writeFile(join(root, 'index.html'), 'current root');
  await writeFile(join(root, 'src', 'index.html'), 'obsolete root');
  // An old caller's fourth argument has no effect after removing source support.
  const server = createServer((req, res) => { void staticFile(req, res, root, { source: true }); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}`);
    assert.equal(await response.text(), 'current root');
  } finally {
    server.closeAllConnections();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
