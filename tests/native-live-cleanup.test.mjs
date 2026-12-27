import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { isLoopbackPortClosed } from './native-live-cleanup.mjs';

test('native cleanup witness distinguishes an actual live loopback listener from its closure', async () => {
  const server = createServer(socket => socket.end());
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try { assert.equal(await isLoopbackPortClosed(port), false); }
  finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  assert.equal(await isLoopbackPortClosed(port), true);
});

test('native cleanup witness refuses missing or unbounded port identities', () => {
  for (const port of [undefined, null, 0, -1, 65536, '3145', 3.5])
    assert.throws(() => isLoopbackPortClosed(port));
});
