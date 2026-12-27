import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRuntime } from '../runtime/server.mjs';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import { previewRepositoryCrosswalk, sha256Text, TAG_TARGET_SOURCE_PIN } from '../packages/core/repository-crosswalk.mjs';
import { BINDING_TRANSITION_PLAN_FORMAT } from '../packages/core/repository-binding-transition.mjs';

const read = name => readFile(new URL('./fixtures/repository-crosswalk/' + name, import.meta.url), 'utf8');
const [nativeBoard, crosswalk, originalSource, newSource, definitionsText] = await Promise.all([
    read('pilot-board.json'), read('pilot-plan.json'), read('tag-target/baseline-query.json'),
    read('tag-target/rename-reuse-query.json'), read('org-variables.v1.json'),
]);
const initial = (await previewRepositoryCrosswalk({ boardText: nativeBoard,
    planText: crosswalk, sourceText: originalSource, definitionsText })).candidateBoard;
async function request() {
    const source = JSON.parse(newSource);
    const plan = {
        format: BINDING_TRANSITION_PLAN_FORMAT, action: 'rebind',
        board: { id: initial.id, revision: initial.revision,
            sha256: await sha256Text(JSON.stringify(initial)) },
        nodeId: 'repo-card',
        previousRef: { kind: 'nw.repository', namespace: 'github.com/repository', id: '1402281047' },
        nextRef: { kind: 'nw.repository', namespace: 'github.com/repository', id: '1402281048' },
        confirmation: 'REBIND repo-card 1402281047 TO 1402281048',
        source: { ...TAG_TARGET_SOURCE_PIN, sha256: await sha256Text(newSource),
            workspaceId: source.workspaceId, workspaceRevision: source.workspaceRevision },
    };
    return { boardId: initial.id, expectedRevision: initial.revision, idempotencyKey: 'runtime-transition',
        planText: JSON.stringify(plan), sourceText: newSource, definitionsText };
}
async function call(endpoint, token, method, payload, path = '/ui/rpc') {
    const response = await fetch(endpoint + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ method, payload }),
    });
    return { status: response.status, body: await response.json() };
}
test('real loopback/SQLite boundary keeps agent blocked and owner transitions atomic', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hierarchy42-runtime-'));
    let runtime;
    try {
        runtime = await startRuntime({ port: 0, dataDir: dir });
        runtime.store.transact(workspace => {
            workspace.boards[initial.id] = {
                board: structuredClone(initial), undo: [], redo: [], history: [], agentAccess: true,
            };
            return { workspace, result: null, mutated: true };
        });
        const input = await request();
        const forbidden = await call(runtime.endpoint, runtime.agentToken,
            'proposeBindingTransition', input, '/agent/rpc');
        assert.equal(forbidden.status, 403);
        assert.equal(forbidden.body.error.code, 'FORBIDDEN');

        const spoof = await call(runtime.endpoint, runtime.uiToken,
            'proposeBindingTransition', { ...input, actor: 'human', approved: true });
        assert.notEqual(spoof.status, 200);
        assert.equal(spoof.body.error.code, 'TRANSITION_SHAPE');

        const created = await call(runtime.endpoint, runtime.uiToken,
            'proposeBindingTransition', input);
        assert.equal(created.status, 200, JSON.stringify(created.body.error));
        assert.equal(created.body.result.status, 'pending');
        const pid = created.body.result.id;
        assert.equal(runtime.store.transact(w => ({ workspace:w, result:w.boards[initial.id].board.revision, mutated:false })), initial.revision);

        const readAgent = await call(runtime.endpoint, runtime.agentToken,
            'getProposal', { proposalId: pid }, '/agent/rpc');
        assert.equal(readAgent.status, 200);
        assert.equal(readAgent.body.result.bindingTransition, undefined);
        assert.equal(readAgent.body.result.operation, undefined);

        const generic = await call(runtime.endpoint, runtime.uiToken,
            'accept', { proposalId: pid });
        assert.notEqual(generic.status, 200);
        assert.equal(generic.body.error.code, 'TRANSITION_REVIEW_REQUIRED');

        const accepted = await call(runtime.endpoint, runtime.uiToken,
            'acceptBindingTransition', { proposalId: pid });
        assert.equal(accepted.status, 200, JSON.stringify(accepted.body.error));
        assert.equal(accepted.body.result.board.revision, initial.revision + 1);
        assert.equal(accepted.body.result.board.nodes.find(n => n.id === 'repo-card')
            .data.nwRepositoryReference.entity_ref.id, '1402281048');
        const second = await call(runtime.endpoint, runtime.uiToken,
            'acceptBindingTransition', { proposalId: pid });
        assert.equal(second.status, 400, 'dedicated replay must refuse a closed owner transition');
        assert.equal(second.body.error.code, 'TRANSITION_REVIEW_REQUIRED',
            'dedicated owner protocol checks pending state before the generic reducer');
        const genericClosed = await call(runtime.endpoint, runtime.uiToken,
            'accept', { proposalId: pid });
        assert.equal(genericClosed.status, 409, 'generic accept must reject resolved proposals');
        assert.equal(genericClosed.body.error.code, 'PROPOSAL_CLOSED',
            'generic reducer reports exact resolved status');
        assert.equal(runtime.store.transact(w => ({
            workspace:w, result:w.boards[initial.id].board.revision, mutated:false,
        })), initial.revision + 1, 'both replay attempts must be non-mutating');

        const undone = await call(runtime.endpoint, runtime.uiToken,
            'undo', { boardId: initial.id, expectedRevision: initial.revision + 1 });
        assert.equal(undone.status, 200);
        assert.equal(undone.body.result.board.nodes.find(n => n.id === 'repo-card')
            .data.nwRepositoryReference.entity_ref.id, '1402281047');
        await runtime.close();
        runtime = undefined;

        const reopened = new SQLiteStore(dir);
        try {
            const saved = reopened.transact(w => ({
                workspace: w,
                result: { board:w.boards[initial.id].board,
                    receipts:w.bindingTransitionReceipts, proposal:w.proposals.find(p => p.id === pid) },
                mutated:false,
            }));
            assert.equal(saved.receipts.length, 1);
            assert.equal(saved.proposal.bindingTransition.evidence, undefined);
            assert.equal(saved.proposal.status, 'committed');
            assert.equal(saved.board.nodes.find(n => n.id === 'repo-card')
                .data.nwRepositoryReference.entity_ref.id, '1402281047');
        } finally { reopened.close(); }
    } finally {
        if (runtime) await runtime.close();
        await rm(dir, { recursive: true, force: true });
    }
});
