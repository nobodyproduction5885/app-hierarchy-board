import assert from 'node:assert/strict';
import { createConnection } from 'node:net';

/** Only a refused connection proves the recorded loopback listener is gone. */
export function isLoopbackPortClosed(port) {
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, 'valid recorded loopback port required');
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port });
    const finish = (error, value) => {
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    socket.once('connect', () => finish(null, false));
    socket.once('error', error => error.code === 'ECONNREFUSED' ? finish(null, true) : finish(error));
    socket.setTimeout(1000, () => finish(new Error('Loopback listener closure is unknown: probe timed out')));
  });
}
