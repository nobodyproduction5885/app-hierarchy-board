import type { IncomingMessage, ServerResponse } from 'node:http';

// Public application boundary. SDK 1.x transport declarations are incompatible
// with exactOptionalPropertyTypes; keep that setting enabled for React callers.
export function createMcpHttp(call: (method: string, payload: Record<string, unknown>) => unknown): {
    readonly activeRequestCount: number;
    handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
    close(): Promise<void>;
};
