import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, dispatch } from '../packages/service/workspace.mjs';

const boardId = 'board-example';
const merge = { type: 'merge', sourceId: 'development', targetId: 'agents' };
const move = { type: 'move', ids: ['development'], parentId: 'apps' };

function context() {
  let state = createWorkspace();
  return {
    call(method, payload = {}, role = 'human') {
      const outcome = dispatch(state, method, payload, role);
      state = outcome.workspace;
      return outcome.result;
    },
    snapshot() { return structuredClone(state); },
  };
}
const denial = (fn, code) =>
  assert.throws(fn, e => e?.code === code);
const scoped = operation => ({ boardId, expectedRevision: 0, operation });

test('baseline: agent cannot directly commit structural changes even with forged human and policy flags', () => {
  const s = context();
  s.call('setAgentAccess', { boardId, enabled: true });
  const before = s.snapshot();
  denial(() => s.call('commit', {
    ...scoped(merge), actor: 'human', role: 'human',
    approved: true, trusted: true, reviewPolicy: { autoApprove: true },
  }, 'agent'), 'FORBIDDEN');
  assert.deepEqual(s.snapshot(), before);
});

test('baseline: a shared agent proposal records agent origin but never changes a board without owner acceptance', () => {
  const s = context();
  s.call('setAgentAccess', { boardId, enabled: true });
  const beforeNodes = s.snapshot().boards[boardId].board.nodes;
  const p = s.call('propose', {
    ...scoped(merge), idempotencyKey: 'baseline-agent-merge',
    actor: 'human', approved: true, reviewPolicy: { allow: true },
  }, 'agent');
  assert.equal(p.status, 'pending');
  assert.equal(p.actor, 'agent');
  assert.equal(s.call('getBoard', { boardId }).board.revision, 0);
  assert.deepEqual(s.snapshot().boards[boardId].board.nodes, beforeNodes);
  denial(() => s.call('accept', {
    proposalId: p.id, role: 'human', approved: true,
  }, 'agent'), 'FORBIDDEN');
  assert.deepEqual(s.snapshot().boards[boardId].board.nodes, beforeNodes);
  s.call('accept', { proposalId: p.id }, 'human');
  assert.equal(s.call('getBoard', { boardId }).board.revision, 1);
  assert.equal(s.call('getProposal', { proposalId: p.id }).status, 'committed');
});

test('baseline: agent cannot reject another saved proposal or change agent access', () => {
  const s = context();
  s.call('setAgentAccess', { boardId, enabled: true });
  const p = s.call('propose', {
    ...scoped(move), idempotencyKey: 'human-proposal',
  }, 'human');
  const before = s.snapshot();
  denial(() => s.call('reject', { proposalId: p.id }, 'agent'), 'FORBIDDEN');
  denial(() => s.call('setAgentAccess', {
    boardId, enabled: true, actor: 'human', trusted: true,
  }, 'agent'), 'FORBIDDEN');
  assert.deepEqual(s.snapshot(), before);
});

test('baseline: revision race marks a pending cross-parent proposal stale before owner acceptance', () => {
  const s = context();
  const p = s.call('propose', {
    ...scoped(move), idempotencyKey: 'baseline-cross-parent',
  }, 'human');
  const beforeParent = s.snapshot().boards[boardId].board.nodes
    .find(n => n.id === 'development').parentId;
  s.call('commit', {
    boardId, expectedRevision: 0,
    operation: { type: 'renameBoard', name: 'Changed by owner' },
  });
  assert.equal(s.call('getProposal', { proposalId: p.id }).status, 'stale');
  denial(() => s.call('accept', { proposalId: p.id }, 'human'), 'PROPOSAL_CLOSED');
  assert.equal(s.snapshot().boards[boardId].board.nodes
    .find(n => n.id === 'development').parentId, beforeParent);
});

test('baseline: replay of an accepted proposal is rejected and does not change the board again', () => {
  const s = context();
  const p = s.call('propose', {
    ...scoped(move), idempotencyKey: 'baseline-replay',
  }, 'human');
  s.call('accept', { proposalId: p.id }, 'human');
  const before = s.snapshot();
  denial(() => s.call('accept', { proposalId: p.id }, 'human'), 'PROPOSAL_CLOSED');
  assert.deepEqual(s.snapshot(), before);
});

test('policy: agents cannot change review policy or impersonate an owner', () => {
  const s = context();
  s.call('setAgentAccess', { boardId, enabled: true });
  const before = s.snapshot();
  denial(() => s.call('setReviewPolicy', {
    boardId, expectedRevision: 0, expectedPolicyRevision: 0,
    scopeNodeId: 'development', mode: 'standard', role: 'human',
  }, 'agent'), 'FORBIDDEN');
  assert.deepEqual(s.snapshot(), before);
});

test('policy: direct human merge requires a saved proposal at the service boundary', () => {
  const s = context();
  const before = s.snapshot();
  denial(() => s.call('commit', {
    ...scoped(merge),
    reviewPolicy: { requireApproval: false },
    actor: 'human', approved: true,
  }, 'human'), 'REVIEW_REQUIRED');
  assert.deepEqual(s.snapshot(), before);
});
