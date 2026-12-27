import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createWorkspace, dispatch } from '../packages/service/workspace.mjs';
import { previewRepositoryCrosswalk } from '../packages/core/repository-crosswalk.mjs';
import { firstBindingFixtureOperation } from './native-live-binding-fixture.mjs';

const fixture = name => readFile(new URL('./fixtures/repository-crosswalk/' + name, import.meta.url), 'utf8');

test('native acceptance fixture cannot import an already-bound repository reference without owner review', async () => {
  const [boardText, planText, sourceText, definitionsText] = await Promise.all([
    fixture('pilot-board.json'), fixture('pilot-plan.json'),
    fixture('tag-target/baseline-query.json'), fixture('org-variables.v1.json'),
  ]);
  const candidate = (await previewRepositoryCrosswalk({
    boardText, planText, sourceText, definitionsText,
  })).candidateBoard;
  assert.ok(candidate, 'source-pinned candidate fixture required');
  let workspace = createWorkspace();
  const before = structuredClone(workspace);
  assert.throws(
    () => dispatch(workspace, 'importNew', { board: candidate, name: 'unsafe bound import' }, 'human'),
    error => error?.code === 'REFERENCE_TRANSITION_REQUIRED',
    'trusted service must reject direct import of new reference metadata');
  assert.deepEqual(workspace, before, 'denied import may not mutate workspace');
});

test('native acceptance fixture uses a saved owner proposal for its initial reference', async () => {
  const [boardText, planText, sourceText, definitionsText] = await Promise.all([
    fixture('pilot-board.json'), fixture('pilot-plan.json'),
    fixture('tag-target/baseline-query.json'), fixture('org-variables.v1.json'),
  ]);
  const unbound = JSON.parse(boardText);
  const candidate = (await previewRepositoryCrosswalk({
    boardText, planText, sourceText, definitionsText,
  })).candidateBoard;
  assert.ok(candidate);
  let workspace = createWorkspace();
  const call = (method, payload) => {
    const updated = dispatch(workspace, method, payload, 'human');
    workspace = updated.workspace;
    return updated.result;
  };
  const imported = call('importNew', { board: unbound, name: 'Disposable initial-binding board' });
  const boardId = imported.board.id;
  const initial = call('getBoard', { boardId }).board;
  const operation = firstBindingFixtureOperation(initial, candidate);
  const request = { boardId, expectedRevision: initial.revision, operation };
  assert.throws(() => call('commit', request),
    error => error?.code === 'REVIEW_REQUIRED',
    'first binding must never be committed directly by an owner payload');
  const saved = call('propose', { ...request, idempotencyKey: 'native-fixture-initial-binding' });
  assert.equal(saved.status, 'pending');
  assert.equal(call('getBoard', { boardId }).board.revision, initial.revision);
  assert.equal(Object.hasOwn(call('getBoard', { boardId }).board.nodes.find(n => n.id === 'repo-card').data,
    'nwRepositoryReference'), false);
  const approved = call('accept', { proposalId: saved.id });
  assert.equal(approved.board.revision, initial.revision + 1);
  assert.equal(approved.board.nodes.find(n => n.id === 'repo-card')
    .data.nwRepositoryReference.entity_ref.id, '1402281047');
  assert.throws(() => call('accept', { proposalId: saved.id }),
    error => error?.code === 'PROPOSAL_CLOSED');
});
