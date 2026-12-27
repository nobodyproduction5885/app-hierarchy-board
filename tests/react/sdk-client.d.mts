export function connectSdkClient(endpoint: string, agentToken: string): Promise<{
    listTools(): Promise<{ tools: { name: string }[] }>;
    callTool(params: { name: string; arguments: Record<string, unknown> }): Promise<{
        isError?: boolean;
        structuredContent?: Record<string, unknown>;
    }>;
    close(): Promise<void>;
}>;
