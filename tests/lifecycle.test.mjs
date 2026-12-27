import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatch } from '../packages/service/workspace.mjs';
import { validateBoard } from '../packages/core/model.mjs';
import { readWorkspace } from './fixtures/react-workspace.mjs';

const boardId = 'board-parity';

test('lifecycle and access authority comes from the connection, never caller payload fields', () => {
    const workspace = readWorkspace();
    const before = structuredClone(workspace);
    for (const [method, payload] of [
        ['createBoard', { name: 'Unauthorized' }],
        ['duplicateBoard', { boardId }],
        ['setAgentAccess', { boardId, enabled: false }],
    ]) {
        assert.throws(() => dispatch(workspace, method, { ...payload, role: 'human', actor: 'human', approved: true }, 'agent'), error => error.code === 'FORBIDDEN');
        assert.deepEqual(workspace, before);
    }
});

test('duplicate creates a unique board with the entire portable document and a fresh record', () => {
    const workspace = readWorkspace();
    const source = workspace.boards[boardId];
    source.board.profile = { label: 'Portable profile', nested: [1, true] };
    source.board.schema = { type: 'object', description: '<script>inert schema</script>' };
    const before = structuredClone(workspace);
    const first = dispatch(workspace, 'duplicateBoard', { boardId });
    const second = dispatch(first.workspace, 'duplicateBoard', { boardId });
    for (const result of [first.result, second.result]) {
        assert.match(result.id, /^board_[0-9a-f-]{36}$/);
        assert.equal(before.boards[result.id], undefined);
        assert.deepEqual(result, { ...source.board, id: result.id, name: source.board.name + ' · copy', revision: 0 });
        assert.deepEqual(second.workspace.boards[result.id], { board: result, undo: [], redo: [], history: [], agentAccess: false });
        validateBoard(result);
    }
    assert.notEqual(first.result.id, second.result.id);
    for (const [id, record] of Object.entries(before.boards)) assert.deepEqual(second.workspace.boards[id], record);
    assert.deepEqual(second.workspace.proposals, before.proposals);
    assert.deepEqual(workspace, before);
});

test('board capacity errors are atomic for create and duplicate', () => {
    let workspace = readWorkspace();
    while (Object.keys(workspace.boards).length < 50) workspace = dispatch(workspace, 'createBoard', { name: 'Capacity fixture' }).workspace;
    const before = structuredClone(workspace);
    for (const method of ['createBoard', 'duplicateBoard']) {
        assert.throws(() => dispatch(workspace, method, { boardId, name: 'No partial write' }), error => error.code === 'BOARD_LIMIT');
        assert.deepEqual(workspace, before);
    }
});

test('revoking access rejects only pending agent proposals without board revision or history changes', () => {
    let workspace = readWorkspace();
    workspace = dispatch(workspace, 'propose', { boardId, expectedRevision: 3, idempotencyKey: 'human-pending-access-test', operation: { type: 'renameBoard', name: 'Human pending' } }).workspace;
    const before = structuredClone(workspace);
    const result = dispatch(workspace, 'setAgentAccess', { boardId, enabled: false });
    assert.deepEqual(result.workspace.boards[boardId], { ...before.boards[boardId], agentAccess: false });
    assert.deepEqual(result.workspace.proposals, before.proposals.map(proposal => proposal.boardId === boardId && proposal.actor === 'agent' && proposal.status === 'pending' ? { ...proposal, status: 'rejected' } : proposal));
    assert.equal(result.workspace.sequence, before.sequence + 1);
    assert.deepEqual(workspace, before);
    const rejected = result.workspace.proposals.find(proposal => proposal.actor === 'agent' && proposal.status === 'rejected');
    assert.throws(() => dispatch(result.workspace, 'accept', { proposalId: rejected.id }), error => error.code === 'PROPOSAL_CLOSED');
    assert.throws(() => dispatch(result.workspace, 'getBoard', { boardId }, 'agent'), error => error.code === 'NOT_FOUND');
});

test('export is exactly the portable board document and does not mutate workspace state', () => {
    const workspace = readWorkspace();
    const before = structuredClone(workspace);
    const result = dispatch(workspace, 'export', { boardId });
    assert.deepEqual(result.result, before.boards[boardId].board);
    assert.equal(result.mutated, false);
    assert.deepEqual(result.workspace, before);
    assert.deepEqual(workspace, before);
    for (const excluded of ['boards', 'sequence', 'undo', 'redo', 'history', 'proposals', 'agentAccess', 'role', 'actor', 'approved', 'credentials']) assert.equal(Object.hasOwn(result.result, excluded), false);
});
