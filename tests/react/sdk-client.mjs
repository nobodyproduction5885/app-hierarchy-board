import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Exercise the real SDK while exposing only the result fields this browser
// acceptance uses. The companion declaration does not relax React strictness.
export async function connectSdkClient(endpoint, agentToken) {
    const client = new Client({ name: 'react-owner-acceptance', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint + '/mcp'), {
        requestInit: { headers: { authorization: 'Bearer ' + agentToken } }
    }));
    return {
        listTools: () => client.listTools(),
        callTool: params => client.callTool(params),
        close: () => client.close()
    };
}
