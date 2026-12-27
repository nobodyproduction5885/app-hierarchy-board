import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspace, dispatch, validateWorkspace } from '../packages/service/workspace.mjs';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import { exampleBoard } from '../packages/core/sample.mjs';
import { REVIEW_POLICY_FORMAT, effectiveReviewMode } from '../packages/service/review-policy.mjs';

const boardId = 'board-example';
const edit = id => ({ type: 'edit', id, changes: { notes: 'Updated by the owner' } });
const merge = { type: 'merge', sourceId: 'development', targetId: 'agents' };
const move = { type: 'move', ids: ['development'], parentId: 'apps' };
const create = (id, parentId) => ({ type: 'create',
    node: { id, kind: 'item', label: id, parentId, data: {} } });
const scope = (operation, revision = 0) =>
    ({ boardId, expectedRevision: revision, operation });
const isDenied = (fn, code) => assert.throws(fn, error => error?.code === code);

function context(initial = createWorkspace()) {
    let workspace = initial;
    return {
        call(method, payload = {}, role = 'human') {
            const next = dispatch(workspace, method, payload, role);
            workspace = next.workspace;
            return next.result;
        },
        state() { return structuredClone(workspace); },
        policy() { return this.call('getBoard', { boardId }).reviewPolicy; },
        set(mode, scopeNodeId = null, policyRevision, boardRevision) {
            return this.call('setReviewPolicy', { boardId, scopeNodeId, mode,
                expectedPolicyRevision: policyRevision ?? this.policy().revision,
                expectedRevision: boardRevision ?? this.call('getBoard', { boardId }).board.revision });
        },
    };
}
const assertUnchanged = (s, fn, code) => {
    const prior = s.state();
    isDenied(fn, code);
    assert.deepEqual(s.state(), prior);
};

test('default legacy workspace remains version 1, and safe owner editing/layout stays direct', () => {
    const s = context();
    const original = s.state();
    assert.equal(original.boards[boardId].reviewPolicy, undefined);
    assert.deepEqual(s.policy(), { format: REVIEW_POLICY_FORMAT, revision: 0,
        defaultMode: 'standard', overrides: {} });
    s.call('commit', scope(edit('example-development-0')));
    s.call('commit', scope({ type: 'position',
        positions: { development: { x: 72, y: 92 } } }, 1));
    s.call('commit', scope(create('new-in-apps', 'apps'), 2));
    assert.equal(s.call('getBoard', { boardId }).board.revision, 3);
    assert.equal(s.state().boards[boardId].reviewPolicy, undefined);
});

test('mandatory direct-owner review floor cannot be bypassed by request flags', () => {
    for (const operation of [merge, move, { type: 'delete', ids: ['development'] },
        { type: 'profile', profile: { kind: 'auto' } },
        { type: 'import', mode: 'replace', board: exampleBoard() }]) {
        const s = context();
        assertUnchanged(s, () => s.call('commit', {
            ...scope(operation), approved: true, actor: 'human',
            reviewPolicy: { mode: 'standard', autoApprove: true },
        }), 'REVIEW_REQUIRED');
    }
});

test('saved exact-owner review approves consequential change and retains Undo/Redo', () => {
    const s = context();
    const p = s.call('propose', { ...scope(merge), idempotencyKey: 'policy-merge' });
    assert.equal(p.reviewPolicyRevision, 0);
    assert.equal(s.call('getBoard', { boardId }).board.nodes.length, 22);
    s.call('accept', { proposalId: p.id });
    assert.equal(s.call('getBoard', { boardId }).board.nodes.length, 21);
    s.call('undo', { boardId, expectedRevision: 1 });
    assert.equal(s.call('getBoard', { boardId }).board.nodes.length, 22);
    s.call('redo', { boardId, expectedRevision: 2 });
    assert.equal(s.call('getBoard', { boardId }).board.nodes.length, 21);
});

test('owner-configured category review inherits to descendants; nearest explicit override is deterministic', () => {
    const s = context();
    const root = s.set('review');
    assert.equal(root.revision, 1);
    assert.equal(s.call('getBoard', { boardId }).board.revision, 0);
    const override = s.set('standard', 'development');
    assert.equal(override.revision, 2);
    assert.equal(effectiveReviewMode(s.call('getBoard', { boardId }).board, override,
        'example-development-0'), 'standard');
    assert.equal(effectiveReviewMode(s.call('getBoard', { boardId }).board, override,
        'example-apps-0'), 'review');
    s.call('commit', scope(edit('example-development-0')));
    assertUnchanged(s, () => s.call('commit', scope(edit('example-apps-0'), 1)), 'REVIEW_REQUIRED');
    const strict = s.set('review', 'development');
    assert.equal(strict.revision, 3);
    assertUnchanged(s, () => s.call('commit', scope(edit('example-development-0'), 1)), 'REVIEW_REQUIRED');
    assertUnchanged(s, () => s.call('commit', scope(create('new-app', 'apps'), 1)), 'REVIEW_REQUIRED');
    s.call('commit', scope({ type: 'collapse', id: 'development', collapsed: true }, 1));
    assert.equal(s.call('getBoard', { boardId }).board.revision, 2);
});

test('same-parent moves respect source review scope; cross-parent moves always require saved review', () => {
    const s = context();
    s.set('review', 'development');
    const sameParent = { type: 'move', ids: ['example-development-0'], parentId: 'development' };
    assertUnchanged(s, () => s.call('commit', scope(sameParent)), 'REVIEW_REQUIRED');
    assertUnchanged(s, () => s.call('commit', scope(move)), 'REVIEW_REQUIRED');
    const pending = s.call('propose', { ...scope(move), idempotencyKey: 'strict-destination' });
    s.call('accept', { proposalId: pending.id });
    assert.equal(s.call('getBoard', { boardId }).board.nodes.find(n => n.id === 'development').parentId, 'apps');
});

test('policy changes are audited, revision-checked, independent of board history, and invalidate pending proposals', () => {
    const s = context();
    const proposed = s.call('propose', { ...scope(edit('example-apps-0')), idempotencyKey: 'policy-stale' });
    const before = s.call('getBoard', { boardId });
    const policy = s.set('review', 'apps');
    assert.equal(policy.revision, 1);
    const after = s.call('getBoard', { boardId });
    assert.equal(after.board.revision, before.board.revision);
    assert.equal(after.undo.length, before.undo.length);
    assert.equal(after.history.at(-1).kind, 'policy');
    assert.equal(after.history.at(-1).policyRevision, 1);
    assert.equal(s.call('getProposal', { proposalId: proposed.id }).status, 'stale');
    isDenied(() => s.call('accept', { proposalId: proposed.id }), 'PROPOSAL_CLOSED');
    assertUnchanged(s, () => s.set('standard', 'apps', 0), 'STALE_POLICY');
    assertUnchanged(s, () => s.call('setReviewPolicy', {
        boardId, expectedRevision: 9, expectedPolicyRevision: 1,
        scopeNodeId: 'apps', mode: 'standard',
    }), 'STALE_REVISION');
});

test('invalid scopes, forged fields, and agent policy writes fail closed', () => {
    const s = context();
    s.call('setAgentAccess', { boardId, enabled: true });
    assertUnchanged(s, () => s.call('setReviewPolicy', {
        boardId, expectedRevision: 0, expectedPolicyRevision: 0,
        scopeNodeId: 'apps', mode: 'standard', role: 'human', approved: true,
    }, 'agent'), 'FORBIDDEN');
    for (const id of ['example-apps-0', 'missing-category']) {
        assertUnchanged(s, () => s.set('review', id), id === 'missing-category' ? 'NOT_FOUND' : 'INVALID_POLICY_SCOPE');
    }
    assertUnchanged(s, () => s.set('inherit'), 'INVALID_POLICY');
    assertUnchanged(s, () => s.set('autoApprove', 'apps'), 'INVALID_POLICY');
    assertUnchanged(s, () => s.call('setReviewPolicy', {
        boardId, expectedRevision: 0, expectedPolicyRevision: 0,
        scopeNodeId: 'apps', mode: 'review', approved: true,
    }), 'INVALID_POLICY');
    assertUnchanged(s, () => s.call('commit', {
        ...scope(edit('example-apps-0')), role: 'human', approved: true,
    }, 'agent'), 'FORBIDDEN');
});

test('policy revision pin rejects a saved proposal when stored policy changes', () => {
    const s = context();
    const p = s.call('propose', { ...scope(merge), idempotencyKey: 'policy-race' });
    const tampered = s.state();
    tampered.boards[boardId].reviewPolicy = {
        format: REVIEW_POLICY_FORMAT, revision: 1,
        defaultMode: 'review', overrides: {},
    };
    isDenied(() => dispatch(tampered, 'accept', { proposalId: p.id }), 'STALE_POLICY');
    assert.equal(tampered.proposals[0].status, 'pending');
});

test('removed category policy is retired and not silently restored by Undo or name reuse', () => {
    const s = context();
    s.set('review', 'development');
    const p = s.call('propose', { ...scope(merge), idempotencyKey: 'policy-retirement' });
    s.call('accept', { proposalId: p.id });
    const after = s.call('getBoard', { boardId });
    assert.equal(after.reviewPolicy.revision, 2);
    assert.deepEqual(after.reviewPolicy.overrides, {});
    assert.deepEqual(after.history.at(-1).retiredReviewScopes, ['development']);
    s.call('undo', { boardId, expectedRevision: 1 });
    assert.equal(s.call('getBoard', { boardId }).board.nodes.some(n => n.id === 'development'), true);
    assert.deepEqual(s.policy().overrides, {});
    validateWorkspace(s.state());
});

test('saved owner approval of Undo retires a deleted category policy without corrupting the workspace', () => {
    const s = context();
    s.call('commit', scope({ type: 'create',
        node: { id: 'temporary-category', kind: 'container', label: 'Temporary category',
            parentId: null, data: {} } }));
    s.set('review', 'temporary-category');
    const proposal = s.call('propose', {
        ...scope({ type: 'undo' }, 1), idempotencyKey: 'reviewed-undo-category',
    });
    s.call('accept', { proposalId: proposal.id });
    assert.equal(s.call('getBoard', { boardId }).board.nodes.some(n => n.id === 'temporary-category'), false);
    assert.deepEqual(s.policy().overrides, {});
    assert.equal(s.policy().revision, 2);
    assert.deepEqual(s.state().boards[boardId].history.at(-1).retiredReviewScopes, ['temporary-category']);
    validateWorkspace(s.state());
});

test('agent board reads never reveal owner review policy configuration', () => {
    const s = context();
    s.set('review', 'development');
    s.call('setAgentAccess', { boardId, enabled: true });
    const result = s.call('getBoard', { boardId }, 'agent');
    assert.deepEqual(Object.keys(result), ['board']);
    assert.equal('reviewPolicy' in result.board, false);
    assert.equal('reviewPolicy' in s.call('export', { boardId }), false);
});

test('root and category updates may be explicitly restored to inherited behavior without needless writes', () => {
    const s = context();
    s.set('review', 'apps');
    const unchanged = s.set('review', 'apps');
    assert.equal(unchanged.revision, 1);
    assert.equal(s.state().sequence, 1);
    const removed = s.set('inherit', 'apps');
    assert.equal(removed.revision, 2);
    assert.deepEqual(removed.overrides, {});
    assert.equal(s.state().sequence, 2);
});

test('policy stays out of portable JSON, survives local duplicate, and cannot be imported', () => {
    const s = context();
    s.set('review', 'development');
    s.call('setAgentAccess', { boardId, enabled: true });
    const exported = s.call('export', { boardId });
    assert.equal('reviewPolicy' in exported, false);
    const copied = s.call('duplicateBoard', { boardId });
    const localCopy = s.call('getBoard', { boardId: copied.id });
    assert.equal(localCopy.reviewPolicy.revision, 1);
    assert.deepEqual(localCopy.reviewPolicy.overrides, { development: 'review' });
    assert.equal(localCopy.agentAccess, false);
    assert.equal(localCopy.undo.length, 0);
    const imported = s.call('importNew', { board: { ...exported,
        reviewPolicy: { defaultMode: 'standard', approved: true } }, name: 'New import' });
    assert.equal('reviewPolicy' in imported.board, false);
    assert.equal(s.call('getBoard', { boardId: imported.board.id }).reviewPolicy.revision, 0);
});

test('invalid persisted policy fails validation rather than acquiring trust from board metadata', () => {
    const w = createWorkspace();
    w.boards[boardId].reviewPolicy = { format: REVIEW_POLICY_FORMAT, revision: 1,
        defaultMode: 'standard', overrides: { invalid: 'review' } };
    isDenied(() => validateWorkspace(w), 'STORE_FORMAT');
    w.boards[boardId].reviewPolicy.overrides = {};
    validateWorkspace(w);
    w.boards[boardId].reviewPolicy.overrides = { development: 'autoApprove' };
    isDenied(() => validateWorkspace(w), 'STORE_FORMAT');
});

test('SQLite retains policy separately from portable board and legacy workspaces reopen without rewrite', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hierarchy-review-policy-'));
    try {
        let store = new SQLiteStore(dir);
        try {
            assert.equal(store.transact(w => dispatch(w, 'getBoard', { boardId })).reviewPolicy.revision, 0);
        } finally { store.close(); }
        store = new SQLiteStore(dir);
        try {
            const record = store.transact(w => dispatch(w, 'getBoard', { boardId }));
            assert.equal(record.board.revision, 0);
            store.transact(w => dispatch(w, 'setReviewPolicy', {
                boardId, expectedRevision: 0, expectedPolicyRevision: 0,
                scopeNodeId: 'development', mode: 'review',
            }));
        } finally { store.close(); }
        store = new SQLiteStore(dir);
        try {
            assert.equal(store.transact(w => dispatch(w, 'getBoard', { boardId })).reviewPolicy.revision, 1);
            const b = store.transact(w => dispatch(w, 'export', { boardId }));
            assert.equal('reviewPolicy' in b, false);
            isDenied(() => store.transact(w => dispatch(w, 'commit',
                scope(edit('example-development-0')))), 'REVIEW_REQUIRED');
        } finally { store.close(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
});
