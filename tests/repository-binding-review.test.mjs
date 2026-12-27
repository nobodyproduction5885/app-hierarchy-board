import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { previewRepositoryCrosswalk } from '../packages/core/repository-crosswalk.mjs';
import { inspectRepositoryBindingProposal } from '../packages/core/repository-binding-review.mjs';
import { dispatch } from '../packages/service/workspace.mjs';
import { previewImport } from '../packages/core/import.mjs';

const fixture = new URL('./fixtures/repository-crosswalk/', import.meta.url);
const read = name => readFile(new URL(name, fixture), 'utf8');
const [boardText, planText, sourceText, definitionsText] = await Promise.all([
  read('pilot-board.json'), read('pilot-plan.json'),
  read('tag-target/baseline-query.json'), read('org-variables.v1.json'),
]);
const board = JSON.parse(boardText);
const candidate = (await previewRepositoryCrosswalk({ boardText, planText, sourceText, definitionsText })).candidateBoard;
const proposal = value => ({ type: 'import', mode: 'replace', board: value });
const edit = value => ({ type: 'edit', id: 'repo-card', changes: { data: value.nodes.find(node => node.id === 'repo-card').data } });
const inspect = value => inspectRepositoryBindingProposal(board, value);
const clone = value => structuredClone(value);

test('saved preview has one reviewable binding, with all other board content unchanged', () => {
  const impact = inspect(proposal(candidate));
  assert.ok(impact);
  assert.equal(impact.referenceOnly, true);
  assert.equal(impact.unchangedOutsideBindings, true);
  assert.equal(impact.rows.length, 1);
  assert.deepEqual(impact.rows[0], {
    nodeId: 'repo-card', localLabel: 'My repository card',
    previousId: null, nextId: '1402281047',
    observedName: 'Nobodyworld/synthetic-repo', kind: 'bind', valid: true,
  });
  assert.equal(board.nodes[1].data.nwRepositoryReference, undefined);
  assert.equal(previewImport(JSON.stringify(candidate)).board.nodes[1].id, 'repo-card');
});

test('narrow selected-node edit(data) shows only the exact immutable binding delta', () => {
  const impact = inspect(edit(candidate));
  assert.ok(impact);
  assert.equal(impact.referenceOnly, true);
  assert.deepEqual(impact.rows.map(row => [row.nodeId, row.previousId, row.nextId]), [['repo-card', null, '1402281047']]);
  assert.equal(inspect({ ...edit(candidate), changes: { ...edit(candidate).changes, label: 'Changed local label' } }).referenceOnly, false);
  const changed = clone(candidate);
  changed.nodes[1].data.localValue = { preserve: false };
  assert.equal(inspect(edit(changed)).referenceOnly, false);
});

test('ordinary operations and native imports without changed binding metadata retain their existing review path', () => {
  assert.equal(inspectRepositoryBindingProposal(board, { type: 'delete', ids: ['repo-card'] }), null);
  assert.equal(inspectRepositoryBindingProposal(board, { type: 'import', mode: 'update', board: candidate }), null);
  assert.equal(inspect(proposal(board)), null);
});

test('local label/layout/notes/tag/metadata/board identity changes cannot masquerade as reference-only', () => {
  const transforms = [
    value => { value.nodes[1].label = 'Unexpected rename'; },
    value => { value.layout['repo-card'].x++; },
    value => { value.nodes[1].notes = 'Unexpected note'; },
    value => { value.nodes[1].tags.push('unexpected'); },
    value => { value.nodes[1].data.localValue = 'overwritten'; },
    value => { value.nodes.pop(); delete value.layout['generic-card']; },
    value => { value.name = 'Different board'; },
    value => { value.id = 'other-board'; },
    value => { value.revision++; },
  ];
  for (const transform of transforms) {
    const modified = clone(candidate);
    transform(modified);
    const impact = inspect(proposal(modified));
    assert.ok(impact);
    assert.equal(impact.referenceOnly, false);
    assert.equal(impact.unchangedOutsideBindings, false);
  }
});

test('retargeted, missing or malformed bindings are not approvable reference-only imports', () => {
  const scenarios = [
    value => { value.nodes[1].data.nwRepositoryReference.entity_ref.id = '1402281048'; },
    value => { value.nodes[1].data.nwRepositoryReference.definition.encodingStatus = 'accepted'; },
    value => { value.nodes[1].data.nwRepositoryReference.lifecycle = 'active'; },
    value => { value.nodes[1].data.nwRepositoryReference.executionAuthorized = true; },
    value => { value.nodes[1].data.nwRepositoryReference.observation.catalog.status = 'accepted'; },
    value => { value.nodes[1].data.nwRepositoryReference.observation.coverage = 'all'; },
    value => { value.nodes[1].data.nwRepositoryReference.observation.commit = '0'.repeat(40); },
    value => { value.nodes[1].data.nwRepositoryReference.observation.workspaceId = null; },
    value => { value.nodes[1].data.nwRepositoryReference.observation.record.ref.id = '1402281048'; },
  ];
  for (const transform of scenarios) {
    const modified = clone(candidate);
    transform(modified);
    const impact = inspect(proposal(modified));
    assert.ok(impact);
    assert.equal(impact.referenceOnly, false);
    assert.equal(impact.rows[0].valid, false);
  }
});

test('same-ID source refresh is visible; rebind, source downgrade, workspace change and unlink are refused', () => {
  const before = clone(candidate);
  const after = clone(before);
  const binding = after.nodes[1].data.nwRepositoryReference;
  binding.observation.workspaceRevision++;
  binding.observation.record.observedName = 'New source name';
  assert.equal(inspectRepositoryBindingProposal(before, proposal(after)).referenceOnly, true);
  const contradictory = clone(before);
  contradictory.nodes[1].data.nwRepositoryReference.observation.record.observedName = 'Conflicting same-revision name';
  assert.equal(inspectRepositoryBindingProposal(before, proposal(contradictory)).referenceOnly, false);
  const oldBinding = before.nodes[1].data.nwRepositoryReference;
  for (const transform of [
    value => { value.entity_ref.id = '1402281048'; value.observation.record.ref.id = '1402281048'; },
    value => { value.observation.workspaceRevision = oldBinding.observation.workspaceRevision - 1; },
    value => { value.observation.workspaceId = '87654321-1234-4234-8234-123456789abc'; },
  ]) {
    const invalid = clone(after);
    transform(invalid.nodes[1].data.nwRepositoryReference);
    assert.equal(inspectRepositoryBindingProposal(before, proposal(invalid)).referenceOnly, false);
  }
  const removed = clone(before);
  delete removed.nodes[1].data.nwRepositoryReference;
  assert.equal(inspectRepositoryBindingProposal(before, proposal(removed)).referenceOnly, false);
});

test('disposable existing-board workflow leaves proposal inert until owner approval and Undo restores exactly', () => {
  const record = { board: clone(board), undo: [], redo: [], history: [], agentAccess: true };
  const state = { version: 1, sequence: 0, boards: { [board.id]: record }, proposals: [] };
  const operation = edit(candidate);
  const proposed = dispatch(state, 'propose', {
    boardId: board.id, expectedRevision: board.revision,
    idempotencyKey: 'owner-binding-review-pilot', operation,
  }, 'human');
  assert.equal(proposed.result.status, 'pending');
  assert.equal(inspectRepositoryBindingProposal(proposed.workspace.boards[board.id].board, proposed.result.operation).referenceOnly, true);
  assert.deepEqual(proposed.workspace.boards[board.id].board, board);
  assert.throws(() => dispatch(proposed.workspace, 'accept', { proposalId: proposed.result.id }, 'agent'),
    error => error.code === 'FORBIDDEN');
  const accepted = dispatch(proposed.workspace, 'accept', { proposalId: proposed.result.id }, 'human');
  assert.equal(accepted.workspace.boards[board.id].board.revision, board.revision + 1);
  assert.deepEqual(accepted.workspace.boards[board.id].board.nodes, candidate.nodes);
  const undone = dispatch(accepted.workspace, 'undo', { boardId: board.id, expectedRevision: board.revision + 1 }, 'human');
  const restored = clone(undone.workspace.boards[board.id].board);
  restored.revision = board.revision;
  assert.deepEqual(restored, board);
  const redone = dispatch(undone.workspace, 'redo', { boardId: board.id, expectedRevision: board.revision + 2 }, 'human');
  assert.deepEqual(redone.workspace.boards[board.id].board.nodes, candidate.nodes);
  assert.deepEqual(state.boards[board.id].board, board);
});
