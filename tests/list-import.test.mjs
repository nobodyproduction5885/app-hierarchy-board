import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { previewImport, previewList } from '../packages/core/import.mjs';
import { LIMITS } from '../packages/core/model.mjs';
import { dispatch } from '../packages/service/workspace.mjs';
import { SQLiteStore } from '../packages/storage/sqlite.mjs';

test('lines stay literal, ordered and independently addressable', () => {
  const { board, warnings } = previewList('  Oak \r\n\nMaple\rOak\n{"id": "x"}\n', ' Trees ');
  assert.equal(board.name, 'Trees');
  assert.deepEqual(board.nodes.map(n => n.label), ['Oak', 'Maple', 'Oak', '{"id": "x"}']);
  assert.equal(new Set(board.nodes.map(n => n.id)).size, 4);
  assert.ok(board.nodes.every(n => n.parentId === null && n.kind === 'item'));
  assert.equal(warnings.length, 1);
  assert.deepEqual(previewImport(JSON.stringify(board)).board, board);
});

test('list limits are enforced before applying any change', () => {
  for (const [input, code] of [[' \r\n ', 'EMPTY_LIST'], ['a'.repeat(LIMITS.label + 1), 'INVALID_LABEL'],
    ['x\n'.repeat(LIMITS.nodes + 1), 'NODE_LIMIT'], ['é'.repeat(LIMITS.bytes / 2 + 1), 'SIZE_LIMIT']]) {
    assert.throws(() => previewList(input), { code });
  }
  const { board } = previewList('Seed\n'.repeat(LIMITS.nodes));
  assert.equal(board.nodes.length, LIMITS.nodes);
  assert.equal(new Set(Object.values(board.layout).map(p => [p.x, p.y].join(','))).size, LIMITS.nodes);
});

test('flat and nested fixtures preserve identity, parentage and layout across portable JSON', async () => {
  for (const file of ['planning-flat', 'nested']) {
    const source = await readFile(new URL('../examples/' + file + '.json', import.meta.url), 'utf8');
    const { board } = previewImport(source);
    assert.deepEqual(previewImport(JSON.stringify(board)).board, board);
    if (file === 'planning-flat') {
      assert.equal(board.nodes.find(n => n.id === 'outline').kind, 'container');
      assert.deepEqual(board.nodes.filter(n => n.label === 'Index').map(n => n.parentId), ['outline', 'art']);
    }
  }
});

test('SQL rollback, reopening, undo, redo and independent backup preserve approved list contents', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hierarchy-list-'));
  let store = new SQLiteStore(dir);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const call = (method, payload, role = 'human') => store.transact(w => dispatch(w, method, payload, role));
  const { board } = previewList('Oak\nMaple\nOak', 'Trees');
  assert.throws(() => call('importNew', { board }, 'agent'), { code: 'FORBIDDEN' });
  assert.equal(call('listBoards', {}).length, 1);
  const { board: saved } = call('importNew', { board, name: board.name });
  const boardId = saved.id;
  const backup = store.backup();
  assert.throws(() => store.transact(w => {
    dispatch(w, 'undo', { boardId, expectedRevision: 1 });
    throw new Error('Simulated interruption');
  }), /Simulated interruption/);
  store.close();
  store = new SQLiteStore(dir);
  assert.deepEqual(call('export', { boardId }), saved);
  call('undo', { boardId, expectedRevision: 1 });
  assert.equal(call('export', { boardId }).nodes.length, 0);
  const copy = new DatabaseSync(backup.path, { readOnly: true });
  try {
    assert.equal(copy.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    const { payload } = copy.prepare('SELECT payload FROM workspace WHERE id=1').get();
    const recovered = JSON.parse(payload).boards[boardId].board;
    assert.deepEqual(recovered, saved);
    assert.deepEqual(previewImport(JSON.stringify(recovered)).board, saved);
  } finally { copy.close(); }
  call('redo', { boardId, expectedRevision: 2 });
  assert.deepEqual(call('export', { boardId }).nodes, board.nodes);
  assert.equal(call('export', { boardId: 'board-example' }).revision, 0);
});
