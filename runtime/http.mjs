import { readFile, stat, realpath } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
export const securityHeaders = {
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
};
export function sendJSON(response, status, payload, headers = {}) { response.writeHead(status, { ...securityHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); response.end(payload === undefined ? '' : JSON.stringify(payload)); }
export async function readJSON(request, maxBytes = 5 * 1024 * 1024) {
    if (!String(request.headers['content-type'] || '').toLowerCase().startsWith('application/json'))
        throw Object.assign(new Error('Content-Type must be application/json.'), { code: 'CONTENT_TYPE', httpStatus: 415 });
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > maxBytes)
            throw Object.assign(new Error('Request exceeds 5 MiB.'), { code: 'SIZE_LIMIT', httpStatus: 413 });
        chunks.push(chunk);
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    }
    catch {
        throw Object.assign(new Error('Invalid JSON request.'), { code: 'INVALID_JSON', httpStatus: 400 });
    }
}
export async function staticFile(request, response, root) {
    if (!['GET', 'HEAD'].includes(request.method)) {
        sendJSON(response, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Use GET or HEAD.' } });
        return;
    }
    let relative;
    try {
        relative = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    }
    catch {
        sendJSON(response, 400, { error: { code: 'INVALID_PATH', message: 'Invalid path.' } });
        return;
    }
    if (relative.includes('\0') || relative.includes('\\')) {
        sendJSON(response, 400, { error: { code: 'INVALID_PATH', message: 'Invalid path.' } });
        return;
    }
    if (relative === '/runtime-info') {
        sendJSON(response, 200, { mode: 'browser' });
        return;
    }
    relative = relative === '/' ? '/index.html' : relative;
    const base = resolve(root);
    const path = resolve(base, '.' + relative);
    if (!path.startsWith(base + sep)) {
        sendJSON(response, 403, { error: { code: 'FORBIDDEN', message: 'Path is outside public assets.' } });
        return;
    }
    const mime = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.txt': 'text/plain; charset=utf-8' }[extname(path)];
    if (!mime) {
        sendJSON(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
        return;
    }
    try {
        const resolved = await realpath(path);
        if (!resolved.startsWith(base + sep)) {
            sendJSON(response, 403, { error: { code: 'FORBIDDEN', message: 'Symlink leaves public assets.' } });
            return;
        }
        const info = await stat(resolved);
        if (!info.isFile()) {
            sendJSON(response, 404, { error: { code: 'NOT_FOUND', message: 'Not found.' } });
            return;
        }
        const data = await readFile(resolved);
        response.writeHead(200, { ...securityHeaders, 'content-type': mime, 'content-length': data.length, 'cache-control': 'no-cache' });
        response.end(request.method === 'HEAD' ? undefined : data);
    }
    catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
            sendJSON(response, 404, { error: { code: 'NOT_FOUND', message: 'Asset not found. Run the web build first.' } });
        }
        else {
            sendJSON(response, 500, { error: { code: 'ASSET_ERROR', message: 'Unable to read public asset.' } });
        }
    }
}
