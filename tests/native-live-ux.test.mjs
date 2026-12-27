import test from 'node:test';
import assert from 'node:assert/strict';
import { createWorkspace, dispatch } from '../packages/service/workspace.mjs';
import { nativeUxFixture } from './native-live-ux.mjs';

test('native UX fixture imports through the real service with complete layout and independent ancestor paths', async () => {
  const fixture = await nativeUxFixture();
  const original = createWorkspace();
  const before = structuredClone(original);
  const imported = dispatch(original, 'importNew', { board: fixture, name: 'Disposable native UX fixture' }, 'human');
  assert.deepEqual(original, before);
  const board = imported.result.board;
  assert.equal(board.nodes.find(node => node.id === 'alpha').parentId, 'nested');
  assert.equal(board.nodes.find(node => node.id === 'gamma').parentId, 'delivery');
  assert.deepEqual(board.layout.gamma, { x: 20, y: 80 });
  assert.ok(board.nodes.every(node => Object.hasOwn(board.layout, node.id)));
  assert.notEqual(board.id, fixture.id);
  assert.equal(Object.keys(imported.workspace.boards).length, Object.keys(before.boards).length + 1);
});
