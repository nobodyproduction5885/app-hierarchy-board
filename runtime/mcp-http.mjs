import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createToolServer } from './mcp-server.mjs';
import { securityHeaders, sendJSON } from './http.mjs';

/** Stateless JSON Streamable HTTP, inside the runtime's existing auth/Host/Origin guards. */
export function createMcpHttp(call) {
    const active = new Set();
    let closed = false;
    return {
        get activeRequestCount() { return active.size; },
        async handle(req, res) {
            if (closed || active.size >= 32) {
                sendJSON(res, 503, { error: { code: 'MCP_UNAVAILABLE', message: 'The local MCP endpoint is busy or closing.' } });
                return;
            }
            const { server } = createToolServer(call);
            const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true,
                maxRequestBodySize: 5 * 1024 * 1024
            });
            let closing;
            const close = () => closing ??= server.close().finally(() => active.delete(close));
            active.add(close);
            const disconnected = () => { void close(); };
            res.once('close', disconnected);
            for (const [name, value] of Object.entries(securityHeaders)) res.setHeader(name, value);
            res.setHeader('Cache-Control', 'no-store');
            try {
                await server.connect(transport);
                // Parsing, protocol-version negotiation, envelopes and responses are SDK-owned.
                await transport.handleRequest(req, res);
            }
            finally {
                res.off('close', disconnected);
                await close();
            }
        },
        async close() {
            closed = true;
            await Promise.all([...active].map(close => close()));
        }
    };
}
