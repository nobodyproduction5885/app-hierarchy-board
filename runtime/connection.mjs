import { open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

/** Private descriptor input only; never return a raw parse or filesystem error. */
export async function readConnection(file) {
    try {
        if (typeof file !== 'string' || !isAbsolute(file) || /[\0\r\n]/.test(file)) throw new Error();
        const handle = await open(file, 'r');
        let descriptor;
        try {
            const stat = await handle.stat();
            if (!stat.isFile() || stat.size > 64 * 1024) throw new Error();
            // Read at most one byte beyond the limit, including if the file grows
            // between stat and read. Do not allocate from an untrusted file size.
            const bytes = Buffer.alloc(64 * 1024 + 1);
            let length = 0;
            while (length < bytes.length) {
                const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
                if (!bytesRead) break;
                length += bytesRead;
            }
            if (length > 64 * 1024) throw new Error();
            descriptor = JSON.parse(bytes.subarray(0, length).toString('utf8'));
        }
        finally { await handle.close(); }
        if (!descriptor || Object.keys(descriptor).sort().join(',') !== 'agentToken,endpoint,instanceId,version') throw new Error();
        const url = new URL(descriptor.endpoint);
        if (descriptor.version !== 1 || !/^[a-f0-9]{32}$/.test(descriptor.instanceId)
            || typeof descriptor.agentToken !== 'string' || !/^[a-f0-9]{64}$/.test(descriptor.agentToken)
            || url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port
            || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error();
        return { endpoint: url.origin, agentToken: descriptor.agentToken };
    }
    catch { throw new Error('Invalid or unreadable local MCP connection descriptor.'); }
}
