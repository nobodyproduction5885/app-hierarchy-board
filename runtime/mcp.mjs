import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { BoardError } from '../packages/core/model.mjs';
import { readConnection } from './connection.mjs';
import { createToolServer } from './mcp-server.mjs';

const args = process.argv.slice(2);
const at = args.indexOf('--connection');
try {
    const descriptor = await readConnection(at >= 0 ? args[at + 1] : process.env.HIERARCHY_CONNECTION);
    const controller = new AbortController();
    const call = async (method, payload) => {
        const response = await fetch(`${descriptor.endpoint}/agent/rpc`, {
            method: 'POST', redirect: 'error',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${descriptor.agentToken}` },
            body: JSON.stringify({ method, payload }),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
        });
        const result = await response.json();
        if (result.error) {
            const code = typeof result.error.code === 'string' && /^[A-Z_]{1,64}$/.test(result.error.code)
                ? result.error.code : 'TOOL_ERROR';
            throw new BoardError(code, `The local runtime rejected this tool request (${code}).`);
        }
        if (!response.ok) throw new Error('Runtime request failed.');
        return result.result;
    };
    const { server, drain } = createToolServer(call);
    const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 6 * 1024 * 1024 });
    const writes = new Set();
    const send = transport.send.bind(transport);
    transport.send = message => {
        const write = send(message);
        writes.add(write);
        write.then(() => writes.delete(write), () => writes.delete(write));
        return write;
    };
    server.onerror = () => { process.stderr.write('MCP protocol or transport error.\n'); process.exitCode = 1; };
    await server.connect(transport);
    let ending;
    const end = () => ending ??= (async () => {
        // The official transport parsed the input. Let its dispatched handlers and
        // response writes finish before closing; do not terminate Windows pipes.
        await new Promise(setImmediate);
        await drain();
        await new Promise(setImmediate);
        await Promise.allSettled([...writes]);
        await server.close();
    })();
    process.stdin.once('end', () => { void end(); });
    process.stdin.once('error', () => { controller.abort(); process.exitCode = 1; void end(); });
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { controller.abort(); void end(); });
}
catch {
    process.stderr.write('Could not start MCP. Supply a valid local connection descriptor and start the runtime first.\n');
    process.exitCode = 1;
}
