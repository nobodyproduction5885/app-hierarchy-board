import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { staticFile, sendJSON } from '../runtime/http.mjs';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const at = args.indexOf('--port');
const port = Number(at >= 0 ? args[at + 1] : process.env.HIERARCHY_WEB_PORT || 3144);
if (args.some(arg => arg.startsWith('--') && !['--open', '--port'].includes(arg)))
    throw new Error('Supported options: --open, --port <port>.');
if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('Choose a valid --port.');
if (!existsSync(join(root, 'dist', 'index.html'))) {
    console.error('Missing web build. Run: node scripts/build.mjs');
    process.exit(1);
}
const server = createServer(async (req, res) => { if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host)) {
    sendJSON(res, 403, { error: { code: 'HOST_REJECTED', message: 'Invalid Host header.' } });
    return;
} await staticFile(req, res, join(root, 'dist')); });
server.on('error', error => { console.error(`Web server could not start: ${error.message}. No existing process was stopped. Use --port to choose another port.`); process.exitCode = 1; });
server.listen(port, '127.0.0.1', () => { const url = `http://127.0.0.1:${port}`; console.log(`Hierarchy Board: ${url}\nStandalone browser storage. Press Ctrl+C to stop.`); if (args.includes('--open')) {
    const command = process.platform === 'win32' ? 'rundll32' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const child = spawn(command, process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url], { detached: true, stdio: 'ignore' });
    child.on('error', () => { });
    child.unref();
} });
const close = () => { server.closeAllConnections(); server.close(() => process.exit(0)); };
process.once('SIGINT', close);
process.once('SIGTERM', close);
