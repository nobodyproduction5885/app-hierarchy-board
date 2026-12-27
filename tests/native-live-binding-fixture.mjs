import assert from 'node:assert/strict';

/** Constructs only a disposable first-binding edit from two reviewed fixture
 * node versions. Never writes, approves, fetches GitHub, or grants authority.
 * Saved approval remains in packages/service.
 */
export function firstBindingFixtureOperation(unboundBoard, boundCandidate) {
  const current = unboundBoard.nodes.find(node => node.id === 'repo-card');
  const candidate = boundCandidate.nodes.find(node => node.id === 'repo-card');
  assert.ok(current?.kind === 'item' && candidate?.kind === 'item',
    'single fixture item required');
  assert.equal(Object.hasOwn(current.data, 'nwRepositoryReference'), false,
    'fixture must start with no repository identity');
  assert.ok(candidate.data?.nwRepositoryReference,
    'crosswalk fixture must contain a bounded candidate identity');
  const { nwRepositoryReference, ...remaining } = candidate.data;
  assert.deepEqual(remaining, current.data,
    'candidate must preserve unrelated local item metadata');
  assert.equal(nwRepositoryReference.entity_ref?.id, '1402281047');
  return { type: 'edit', id: 'repo-card', changes: {
    data: structuredClone(candidate.data),
  } };
}
