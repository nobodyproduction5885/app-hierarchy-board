import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import { dispatch } from '../packages/service/workspace.mjs';
import { startRuntime } from '../runtime/server.mjs';
import { callTool } from '../runtime/protocol.mjs';
const boardId = 'board-example';
async function rpc(runtime, method, payload = {}, role = 'human') { const response = await fetch(runtime.endpoint + (role === 'human' ? '/ui/rpc' : '/agent/rpc'), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${role === 'human' ? runtime.uiToken : runtime.agentToken}` }, body: JSON.stringify({ method, payload }) }); return { status: response.status, ...await response.json() }; }
test('SQLite persists board and undo history across reopen', async () => { const dir = await mkdtemp(join(tmpdir(), 'hierarchy-store-')); try {
    let store = new SQLiteStore(dir);
    store.transact(w => dispatch(w, 'commit', { boardId, expectedRevision: 0, operation: { type: 'renameBoard', name: 'Persisted' } }));
    store.close();
    store = new SQLiteStore(dir);
    let r = store.transact(w => dispatch(w, 'getBoard', { boardId }));
    assert.equal(r.board.name, 'Persisted');
    assert.equal(r.undo.length, 1);
    store.transact(w => dispatch(w, 'undo', { boardId, expectedRevision: 1 }));
    r = store.transact(w => dispatch(w, 'getBoard', { boardId }));
    assert.equal(r.board.name, 'Repository landscape');
    store.close();
}
finally {
    await rm(dir, { recursive: true, force: true });
} });
test('SQLite rollback leaves the entire workspace unchanged', async () => { const dir = await mkdtemp(join(tmpdir(), 'hierarchy-rollback-')); try {
    const store = new SQLiteStore(dir);
    store.transact(w => dispatch(w, 'listBoards'));
    assert.throws(() => store.transact(w => dispatch(w, 'commit', { boardId, expectedRevision: 0, operation: { type: 'move', ids: ['apps'], parentId: 'apps' } })));
    assert.equal(store.transact(w => dispatch(w, 'getBoard', { boardId })).board.revision, 0);
    store.close();
}
finally {
    await rm(dir, { recursive: true, force: true });
} });
test('database backup can be opened independently', async () => { const dir = await mkdtemp(join(tmpdir(), 'hierarchy-backup-')); try {
    const store = new SQLiteStore(dir);
    store.transact(w => dispatch(w, 'listBoards'));
    const result = store.backup();
    assert.ok((await readFile(result.path)).length > 0);
        const restored = new DatabaseSync(result.path, { readOnly: true });
        const snapshot = JSON.parse(restored.prepare('SELECT payload FROM workspace WHERE id=1').get().payload);
        assert.equal(snapshot.boards[boardId].board.name, 'Repository landscape');
        restored.close();
    store.close();
}
finally {
    await rm(dir, { recursive: true, force: true });
} });
test('runtime separates owner/agent tokens, blocks origin and host spoofing', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hierarchy-http-'));
    const rt = await startRuntime({ port: 0, dataDir: dir });
    try {
        const descriptor = JSON.parse(await readFile(rt.connectionFile, 'utf8'));
        assert.equal(descriptor.uiToken, undefined);
        let response = await fetch(rt.endpoint + '/ui/rpc', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${rt.agentToken}` }, body: JSON.stringify({ method: 'listBoards' }) });
        assert.equal(response.status, 401);
        response = await fetch(rt.endpoint + '/ui/rpc', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${rt.uiToken}`, origin: 'https://attacker.invalid' }, body: '{}' });
        assert.equal(response.status, 403);
        const badHost = await new Promise((resolve, reject) => { const req = httpRequest(rt.endpoint + '/runtime-info', { headers: { Host: 'attacker.invalid' } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); req.end(); });
        assert.equal(badHost, 403);
        assert.deepEqual((await rpc(rt, 'listBoards', {}, 'agent')).result, []);
        await rpc(rt, 'setAgentAccess', { boardId, enabled: true });
        assert.equal((await rpc(rt, 'listBoards', {}, 'agent')).result.length, 1);
        assert.equal((await rpc(rt, 'commit', { boardId, expectedRevision: 0, operation: { type: 'renameBoard', name: 'Denied' } }, 'agent')).status, 403);
        assert.equal((await rpc(rt, 'getBoard', { boardId })).result.board.revision, 0);
    }
    finally {
        await rt.close();
        await rm(dir, { recursive: true, force: true });
    }
});
test('connected owner policy enforcement persists and agent RPC cannot configure or bypass review', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hierarchy-policy-http-'));
    const rt = await startRuntime({ port: 0, dataDir: dir });
    try {
        const initial = await rpc(rt, 'getBoard', { boardId });
        assert.equal(initial.status, 200);
        assert.equal(initial.result.reviewPolicy.revision, 0);
        const merge = { type: 'merge', sourceId: 'development', targetId: 'agents' };
        const refused = await rpc(rt, 'commit', {
            boardId, expectedRevision: 0, operation: merge, role: 'human', approved: true,
        });
        assert.equal(refused.error.code, 'REVIEW_REQUIRED');
        assert.equal((await rpc(rt, 'getBoard', { boardId })).result.board.revision, 0);
        const configured = await rpc(rt, 'setReviewPolicy', {
            boardId, expectedRevision: 0, expectedPolicyRevision: 0,
            scopeNodeId: 'development', mode: 'review',
        });
        assert.equal(configured.status, 200);
        assert.equal(configured.result.revision, 1);
        await rpc(rt, 'setAgentAccess', { boardId, enabled: true });
        const agentSetting = await rpc(rt, 'setReviewPolicy', {
            boardId, expectedRevision: 0, expectedPolicyRevision: 1,
            scopeNodeId: 'development', mode: 'standard', role: 'human',
        }, 'agent');
        assert.equal(agentSetting.status, 403);
        assert.equal(agentSetting.error.code, 'FORBIDDEN');
        const agentBoard = await rpc(rt, 'getBoard', { boardId }, 'agent');
        assert.equal(agentBoard.status, 403);
        assert.equal(agentBoard.error.code, 'FORBIDDEN');
        assert.equal(agentBoard.result, undefined);
        const sharedSubtree = await rpc(rt, 'getSubtree', {
            boardId, nodeId: 'development',
        }, 'agent');
        assert.equal(sharedSubtree.status, 200);
        assert.deepEqual(Object.keys(sharedSubtree.result).sort(),
            ['boardId', 'revision', 'total', 'nodes', 'nextOffset'].sort());
        assert.equal(sharedSubtree.result.boardId, boardId);
        assert.equal(sharedSubtree.result.revision, 0);
        assert.equal(JSON.stringify(sharedSubtree.result).includes('reviewPolicy'), false);
        const direct = await rpc(rt, 'commit', {
            boardId, expectedRevision: 0,
            operation: { type: 'edit', id: 'example-development-0', changes: { notes: 'Blocked' } },
        });
        assert.equal(direct.error.code, 'REVIEW_REQUIRED');
        const proposal = await rpc(rt, 'propose', {
            boardId, expectedRevision: 0, idempotencyKey: 'http-policy-merge',
            operation: merge,
        });
        assert.equal(proposal.result.reviewPolicyRevision, 1);
        assert.equal(proposal.result.status, 'pending');
        const accepted = await rpc(rt, 'accept', { proposalId: proposal.result.id });
        assert.equal(accepted.status, 200);
        assert.equal(accepted.result.board.revision, 1);
        assert.equal((await rpc(rt, 'export', { boardId })).result.reviewPolicy, undefined);
    } finally {
        await rt.close();
        await rm(dir, { recursive: true, force: true });
    }
});
test('MCP HTTP initialize/list/propose/approve/undo completes end-to-end', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hierarchy-mcp-'));
    const rt = await startRuntime({ port: 0, dataDir: dir });
    try {
        await rpc(rt, 'setAgentAccess', { boardId, enabled: true });
        const mcp = async (message) => { const response = await fetch(rt.endpoint + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${rt.agentToken}` }, body: JSON.stringify(message) }); return response.status === 202 ? null : response.json(); };
        const init = await mcp({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'acceptance', version: '1' } } });
        assert.equal(init.result.protocolVersion, '2025-06-18');
        const list = await mcp({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
        assert.equal(list.result.tools.length, 8);
        assert.ok(!list.result.tools.some(t => /approve|commit/.test(t.name)));
        const response = await mcp({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'hierarchy.propose_merge', arguments: { boardId, expectedRevision: 0, idempotencyKey: 'mcp-merge', sourceId: 'development', targetId: 'agents' } } });
        assert.equal(response.result.isError, false);
        const p = response.result.structuredContent.result;
        assert.equal((await rpc(rt, 'getBoard', { boardId })).result.board.nodes.length, 22);
        assert.equal((await rpc(rt, 'accept', { proposalId: p.id }, 'agent')).status, 403);
        assert.equal((await rpc(rt, 'accept', { proposalId: p.id })).status, 200);
        assert.equal((await rpc(rt, 'getBoard', { boardId })).result.board.nodes.length, 21);
        assert.equal((await rpc(rt, 'undo', { boardId, expectedRevision: 1 })).status, 200);
        assert.equal((await rpc(rt, 'getBoard', { boardId })).result.board.nodes.length, 22);
    }
    finally {
        await rt.close();
        await rm(dir, { recursive: true, force: true });
    }
});
test('MCP stdio handshake and read tool operate against live runtime', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hierarchy-stdio-'));
    const rt = await startRuntime({ port: 0, dataDir: dir });
    try {
        await rpc(rt, 'setAgentAccess', { boardId, enabled: true });
        const child = spawn(process.execPath, [fileURLToPath(new URL('../runtime/mcp.mjs', import.meta.url)), '--connection', rt.connectionFile], { stdio: ['pipe', 'pipe', 'pipe'] });
        const received = [];
        let buffer = '';
        let stderr = '';
        child.stdout.on('data', chunk => { buffer += chunk; let i; while ((i = buffer.indexOf('\n')) >= 0) {
            received.push(JSON.parse(buffer.slice(0, i)));
            buffer = buffer.slice(i + 1);
        } });
        child.stderr.on('data', d => stderr += d);
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'eof-acceptance', version: '1' } } }) + '\n');
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'hierarchy.list_boards', arguments: {} } }) + '\n');
        child.stdin.end();
        const exit = await new Promise((resolve, reject) => { const t = setTimeout(() => { child.kill(); reject(new Error('stdio client timed out')); }, 15000); child.once('exit', code => { clearTimeout(t); resolve(code); }); });
        assert.equal(exit, 0, stderr);
        assert.equal(received.length, 2);
        assert.equal(received[1].result.structuredContent.result[0].id, boardId);
    }
    finally {
        await rt.close();
        await rm(dir, { recursive: true, force: true });
    }
});
test('product tool registry rejects unknown tools without invoking the service', async () => {
    await assert.rejects(callTool('hierarchy.approve', {}, () => { throw new Error('must not call'); }), /Unknown tool/);
});
