import { createServer } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { writeFile, readFile, unlink, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import { createService } from '../packages/service/workspace.mjs';
import { readJSON, sendJSON, staticFile } from './http.mjs';
import { createMcpHttp } from './mcp-http.mjs';
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function equals(a, b) { return typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b)); }
export async function startRuntime({ port = 3145, dataDir = join(homedir(), '.hierarchy-board'), webRoot = join(ROOT, 'dist'), ready = false } = {}) {
    const store = new SQLiteStore(dataDir);
    const uiToken = randomBytes(32).toString('hex');
    const agentToken = randomBytes(32).toString('hex');
    const instanceId = randomBytes(16).toString('hex');
    const connectionFile = join(resolve(dataDir), 'mcp-connection.json');
    let endpoint;
    let closed = false;
    let requestCount = 0;
    let windowStart = Date.now();
    const agentMethods = new Set(['listBoards', 'getSubtree', 'search', 'propose', 'getProposal', 'listProposals']);
    const humanService = createService(store, 'human');
    const agentService = createService(store, 'agent');
    const call = async (method, payload, role) => {
        if (role === 'agent' && !agentMethods.has(method))
            throw Object.assign(new Error('Agent connections cannot call this method.'), { code: 'FORBIDDEN' });
        return (role === 'human' ? humanService : agentService).call(method, payload);
    };
    const mcp = createMcpHttp((method, payload) => call(method, payload, 'agent'));
    const info = () => ({ mode: 'connected', connectionFile, endpoint, mcpCommand: { command: process.execPath, args: [join(ROOT, 'runtime', 'mcp.mjs'), '--connection', connectionFile] } });
    const server = createServer(async (req, res) => {
        try {
            if (req.headers.host !== new URL(endpoint).host && req.headers.host !== `localhost:${new URL(endpoint).port}`) {
                sendJSON(res, 403, { error: { code: 'HOST_REJECTED', message: 'Invalid Host header.' } });
                return;
            }
            const origin = req.headers.origin;
            if (origin && origin !== endpoint && origin !== endpoint.replace('127.0.0.1', 'localhost')) {
                sendJSON(res, 403, { error: { code: 'ORIGIN_REJECTED', message: 'Cross-origin requests are not allowed.' } });
                return;
            }
            const path = new URL(req.url, endpoint).pathname;
            if (path === '/runtime-info' && req.method === 'GET') {
                sendJSON(res, 200, { mode: 'connected' });
                return;
            }
            if (['/ui/rpc', '/agent/rpc', '/mcp'].includes(path)) {
                if (req.method !== 'POST') {
                    sendJSON(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Only JSON POST is supported.' } }, { Allow: 'POST' });
                    return;
                }
                const role = path === '/ui/rpc' ? 'human' : 'agent';
                const provided = String(req.headers.authorization || '');
                const expected = `Bearer ${role === 'human' ? uiToken : agentToken}`;
                if (!equals(provided, expected)) {
                    sendJSON(res, 401, { error: { code: 'UNAUTHORIZED', message: 'A valid connection-specific bearer token is required.' } });
                    return;
                }
                if (Date.now() - windowStart > 60000) {
                    windowStart = Date.now();
                    requestCount = 0;
                }
                if (++requestCount > 1200) {
                    sendJSON(res, 429, { error: { code: 'RATE_LIMIT', message: 'Too many requests. Retry later.' } });
                    return;
                }
                if (path === '/mcp') {
                    await mcp.handle(req, res);
                    return;
                }
                const body = await readJSON(req);
                if (!body || typeof body.method !== 'string')
                    throw Object.assign(new Error('A method is required.'), { code: 'INVALID_REQUEST' });
                let result;
                if (body.method === 'runtimeInfo' && role === 'human')
                    result = info();
                else if (body.method === 'backup' && role === 'human')
                    result = store.backup();
                else
                    result = await call(body.method, body.payload || {}, role);
                sendJSON(res, 200, { result });
                return;
            }
            await staticFile(req, res, webRoot);
        }
        catch (error) {
            const status = error.httpStatus || ({ FORBIDDEN: 403, NOT_FOUND: 404, STALE_REVISION: 409, IDEMPOTENCY_CONFLICT: 409, PROPOSAL_CLOSED: 409 }[error.code]) || 400;
            if (!res.headersSent)
                sendJSON(res, status, { error: { code: error.code || 'REQUEST_ERROR', message: error.message, details: error.details } });
            else
                res.end();
        }
    });
    server.requestTimeout = 15000;
    server.headersTimeout = 10000;
    server.keepAliveTimeout = 3000;
    await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { endpoint = `http://127.0.0.1:${server.address().port}`; resolveListen(); }); });
    await mkdir(dataDir, { recursive: true, mode: 0o700 });
    await writeFile(connectionFile, JSON.stringify({ version: 1, endpoint, agentToken, instanceId }, null, 2), { mode: 0o600 });
    const close = async () => { if (closed)
        return; closed = true; await mcp.close(); server.closeAllConnections(); await new Promise(resolveClose => server.close(resolveClose)); store.close(); try {
        const descriptor = JSON.parse(await readFile(connectionFile, 'utf8'));
        if (descriptor.instanceId === instanceId)
            await unlink(connectionFile);
    }
    catch { } };
    return { server, store, endpoint, uiToken, agentToken, connectionFile, instanceId, close, info: info(), mcp };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const args = process.argv.slice(2);
    const value = (flag, fallback) => { const i = args.indexOf(flag); return i < 0 ? fallback : args[i + 1]; };
    try {
        const port = Number(value('--port', process.env.HIERARCHY_PORT || 3145));
        if (!Number.isInteger(port) || port < 0 || port > 65535)
            throw new Error('Port must be an integer from 0 to 65535.');
        const runtime = await startRuntime({ port, dataDir: resolve(value('--data-dir', process.env.HIERARCHY_DATA_DIR || join(homedir(), '.hierarchy-board'))), webRoot: resolve(value('--web-root', join(ROOT, 'dist'))) });
        if (args.includes('--desktop') || args.includes('--json-ready'))
            console.log(JSON.stringify({ ready: true, ...runtime.info, uiToken: runtime.uiToken }));
        else {
            console.log('Hierarchy Board · connected local workspace');
            console.log(`Private owner URL (do not share): ${runtime.endpoint}/#access=${runtime.uiToken}`);
            console.log(`MCP descriptor: ${runtime.connectionFile}`);
            console.log('Press Ctrl+C to stop. MCP access is disabled per board until you enable it.');
        }
        if (args.includes('--open')) {
            const url = `${runtime.endpoint}/#access=${runtime.uiToken}`;
            const command = process.platform === 'win32' ? 'rundll32' : process.platform === 'darwin' ? 'open' : 'xdg-open';
            const launchArgs = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', url] : [url];
            const child = spawn(command, launchArgs, { detached: true, stdio: 'ignore' });
            child.on('error', () => { });
            child.unref();
        }
        const stop = () => runtime.close().then(() => process.exit(0));
        process.once('SIGINT', stop);
        process.once('SIGTERM', stop);
        if (args.includes('--desktop')) {
            process.stdin.resume();
            process.stdin.once('end', stop);
        }
    }
    catch (error) {
        console.error(`Runtime failed: ${error.message}`);
        process.exitCode = 1;
    }
}
