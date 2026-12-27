import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOperation } from '../packages/core/operations.mjs';
import { validateBoard } from '../packages/core/model.mjs';
import { createService } from '../packages/service/workspace.mjs';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';
import fixture from './fixtures/renderer-parity.json' with { type: 'json' };
import { parityWorkspace } from './fixtures/parity-workspace.mjs';

const boardId = fixture.board.id;
const parents = board => Object.fromEntries(board.nodes.map(node => [node.id, node.parentId]));
const atRevision = (board, revision) => ({ ...board, revision });
// The accepted patch engine restores by ID; array insertion order is not a hierarchy contract.
const byId = board => ({ ...board, nodes: [...board.nodes].sort((a, b) => a.id.localeCompare(b.id)) });

function harness(t) {
  const directory = mkdtempSync(join(tmpdir(), 'hierarchy-parity-'));
  const store = new SQLiteStore(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  store.transact(() => ({ workspace: parityWorkspace(), result: null, mutated: true }));
  return { owner: createService(store), agent: createService(store, 'agent') };
}

test('parity fixture freezes the list/get/export boundary with stable duplicate-label IDs', async t => {
  const { owner } = harness(t);
  validateBoard(fixture.board);
  assert.deepEqual(await owner.call('listBoards'), [fixture.summary]);
  const record = await owner.call('getBoard', { boardId });
  const { reviewPolicy, ...legacyRecord } = record;
  assert.equal(reviewPolicy.revision, 0);
  assert.deepEqual(legacyRecord, parityWorkspace().boards[boardId]);
  assert.deepEqual(await owner.call('export', { boardId }), fixture.board);
  assert.deepEqual(record.board.nodes.filter(node => node.label === 'Same label').map(node => node.id), ['alpha', 'beta']);
});

test('parity move is an inert proposal until approval, with exact retry/undo/redo semantics', async t => {
  const { owner } = harness(t);
  const request = { boardId, expectedRevision: 0, idempotencyKey: 'fixture-move', operation: fixture.move };
  const proposal = await owner.call('propose', request);
  assert.equal(proposal.baseRevision, 0);
  assert.equal(proposal.status, 'pending');
  assert.deepEqual((await owner.call('getBoard', { boardId })).board, fixture.board);
  assert.deepEqual(await owner.call('propose', request), proposal);
  const accepted = await owner.call('accept', { proposalId: proposal.id });
  assert.deepEqual(parents(accepted.board), fixture.movedParents);
  assert.equal(accepted.board.revision, 1);
  assert.deepEqual(accepted.board.nodes.find(node => node.id === 'alpha').data, { source: 'alpha' });
  assert.equal((await owner.call('propose', request)).status, 'committed');
  assert.deepEqual((await owner.call('undo', { boardId, expectedRevision: 1 })).board, atRevision(fixture.board, 2));
  assert.deepEqual((await owner.call('redo', { boardId, expectedRevision: 2 })).board, atRevision(accepted.board, 3));
  assert.equal((await owner.call('getBoard', { boardId })).history.length, 3);
});

test('parity merge agrees between pure core preview and transactional service, preserving origins', async t => {
  const { owner } = harness(t);
  const before = structuredClone(fixture.board);
  const preview = applyOperation(fixture.board, fixture.merge);
  assert.deepEqual(fixture.board, before);
  assert.deepEqual(parents(preview.board), fixture.mergedParents);
  const proposal = await owner.call('propose', {
    boardId, expectedRevision: 0, idempotencyKey: 'parity-merge',
    operation: fixture.merge,
  });
  const committed = await owner.call('accept', { proposalId: proposal.id });
  assert.deepEqual(committed.board, preview.board);
  const target = committed.board.nodes.find(node => node.id === 'delivery');
  assert.deepEqual(target.data, { purpose: 'ship' });
  assert.equal(target.origins[0].id, 'planning');
  assert.deepEqual(target.origins[0].data, { purpose: 'plan' });
  assert.deepEqual(byId((await owner.call('undo', { boardId, expectedRevision: 1 })).board), byId(atRevision(before, 2)));
});

test('parity cycle/stale/idempotency failures and cancellation leave the board intact', async t => {
  const { owner } = harness(t);
  await assert.rejects(owner.call('commit', { boardId, expectedRevision: 0,
    operation: { type: 'move', ids: ['planning'], parentId: 'nested' } }), { code: 'CYCLE' });
  const request = { boardId, expectedRevision: 0, idempotencyKey: 'fixture-cancel', operation: fixture.move };
  const proposal = await owner.call('propose', request);
  await assert.rejects(owner.call('propose', { ...request, operation: fixture.merge }), { code: 'IDEMPOTENCY_CONFLICT' });
  await owner.call('reject', { proposalId: proposal.id });
  assert.deepEqual((await owner.call('getBoard', { boardId })).board, fixture.board);
  const stale = await owner.call('propose', { ...request, idempotencyKey: 'fixture-stale' });
  await owner.call('commit', { boardId, expectedRevision: 0, operation: { type: 'edit', id: 'alpha', changes: { label: 'Renamed' } } });
  const before = await owner.call('getBoard', { boardId });
  assert.equal(before.board.nodes.find(node => node.id === 'beta').label, 'Same label');
  assert.equal((await owner.call('getProposal', { proposalId: stale.id })).status, 'stale');
  await assert.rejects(owner.call('accept', { proposalId: stale.id }), { code: 'PROPOSAL_CLOSED' });
  await assert.rejects(owner.call('commit', { boardId, expectedRevision: 0, operation: fixture.move }), { code: 'STALE_REVISION' });
  assert.deepEqual(await owner.call('getBoard', { boardId }), before);
});

test('parity transport payload cannot grant an agent commit or approval authority', async t => {
  const { owner, agent } = harness(t);
  assert.deepEqual(await agent.call('listBoards'), []);
  await owner.call('setAgentAccess', { boardId, enabled: true });
  const request = { boardId, expectedRevision: 0, idempotencyKey: 'fixture-agent', operation: fixture.move,
    role: 'human', actor: 'human', approved: true };
  await assert.rejects(agent.call('commit', request), { code: 'FORBIDDEN' });
  const proposal = await agent.call('propose', request);
  assert.equal(proposal.actor, 'agent');
  await assert.rejects(agent.call('accept', { proposalId: proposal.id, approved: true, role: 'human' }), { code: 'FORBIDDEN' });
  assert.deepEqual((await owner.call('getBoard', { boardId })).board, fixture.board);
  await owner.call('setAgentAccess', { boardId, enabled: false });
  assert.equal((await owner.call('getProposal', { proposalId: proposal.id })).status, 'rejected');
  assert.deepEqual(await owner.call('export', { boardId }), fixture.board);
});
