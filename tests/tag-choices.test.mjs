import test from 'node:test';
import assert from 'node:assert/strict';
import { tagChoices, matchingTagChoices, toggleTagChoice, addCustomTag } from '../react/tag-choices.mjs';
import { emptyBoard, validateBoard } from '../packages/core/model.mjs';
import { applyOperation, applyPatch, makePatch, newNode } from '../packages/core/operations.mjs';
import { previewImport } from '../packages/core/import.mjs';
import { createWorkspace, dispatch } from '../packages/service/workspace.mjs';

test('choices deduplicate exact values without rewriting selected legacy data', () => {
  const selected = Object.freeze(['Ops', 'ops', ' Ops ', '', 'ops, finance', 'Ops']);
  const available = Object.freeze(['ops', 'finance', 'ops, finance']);
  assert.deepEqual(tagChoices(available, selected), ['ops', 'finance', 'ops, finance', 'Ops', ' Ops ', '']);
  assert.deepEqual(selected, ['Ops', 'ops', ' Ops ', '', 'ops, finance', 'Ops']);
});

test('explicit toggles preserve unrelated values and permit re-adding a removed legacy tag', () => {
  const initial = Object.freeze(['Ops', ' ops ', '', 'ops, finance', 'Ops']);
  const removed = toggleTagChoice(initial, ' ops ');
  assert.equal(removed.error, null);
  assert.deepEqual(removed.tags, ['Ops', '', 'ops, finance', 'Ops']);
  assert.deepEqual(toggleTagChoice(removed.tags, ' ops ').tags, ['Ops', '', 'ops, finance', 'Ops', ' ops ']);
  assert.deepEqual(toggleTagChoice(toggleTagChoice(initial, '').tags, '').tags, ['Ops', ' ops ', 'ops, finance', 'Ops', '']);
  assert.deepEqual(initial, ['Ops', ' ops ', '', 'ops, finance', 'Ops']);
});

test('custom addition trims only the new value and treats commas as literal text', () => {
  const original = Object.freeze([' ops ', 'OPS', '', 'OPS']);
  const result = addCustomTag(original, '  ops, finance  ');
  assert.equal(result.error, null);
  assert.deepEqual(result.tags, [' ops ', 'OPS', '', 'OPS', 'ops, finance']);
  assert.deepEqual(addCustomTag(result.tags, 'ops, finance').tags, result.tags);
  assert.deepEqual(addCustomTag(result.tags, 'ops').tags, [...result.tags, 'ops']);
  for (const invalid of ['', '  ', 'x'.repeat(81)]) {
    const rejected = addCustomTag(original, invalid);
    assert.ok(rejected.error);
    assert.deepEqual(rejected.tags, original);
  }
  assert.equal(addCustomTag([], 'x'.repeat(80)).error, null);
  assert.equal(addCustomTag([], '😀'.repeat(40)).error, null);
  assert.ok(addCustomTag([], '😀'.repeat(41)).error);
});

test('the model limit counts preserved duplicate entries and still permits removal at capacity', () => {
  const full = Object.freeze(Array.from({ length: 30 }, (_, index) => index < 2 ? 'legacy' : `tag-${index}`));
  assert.ok(addCustomTag(full, 'another').error);
  assert.ok(toggleTagChoice(full, 'another').error);
  assert.deepEqual(addCustomTag(full, 'legacy').tags, full);
  const removed = toggleTagChoice(full, 'tag-29');
  assert.equal(removed.error, null);
  assert.equal(removed.tags.length, 29);
  const replaced = addCustomTag(removed.tags, 'another').tags;
  assert.equal(replaced.length, 30);
  validateBoard(applyOperation(emptyBoard('Tag limit'), {
    type: 'create', node: { ...newNode('item', 'Full selection'), tags: replaced },
  }).board);
  assert.deepEqual(full.slice(0, 2), ['legacy', 'legacy']);
});

test('large catalogs have bounded suggestions and case-insensitive search preserves exact identities', () => {
  const catalog = tagChoices(Array.from({ length: 1000 }, (_, index) => `Tag-${index}`), ['TAG-999']);
  const page = matchingTagChoices(catalog, ['Tag-0']);
  assert.equal(page.total, 1000);
  assert.ok(page.visible.length <= 24);
  assert.ok(!page.visible.includes('Tag-0'));
  assert.deepEqual(matchingTagChoices(catalog, [], 'tag-999'), { visible: ['Tag-999', 'TAG-999'], total: 2 });
  assert.deepEqual(matchingTagChoices(catalog, ['Tag-999'], 'tag-999'), { visible: ['TAG-999'], total: 1 });
});

test('legacy tag values survive an unrelated edit, export/import and exact undo', () => {
  const legacy = ['Ops', 'ops', ' Ops ', '', 'ops, finance', 'Ops'];
  const board = applyOperation(emptyBoard('Tag preservation'), {
    type: 'create', node: { ...newNode('item', 'Original'), tags: legacy },
  }).board;
  const node = board.nodes[0];
  const renamed = applyOperation(board, {
    type: 'edit', id: node.id, changes: { label: 'Renamed', tags: node.tags },
  }).board;
  assert.deepEqual(renamed.nodes[0].tags, legacy);
  const edited = applyOperation(renamed, {
    type: 'edit', id: node.id,
    changes: { tags: addCustomTag(node.tags, 'Review').tags },
  }).board;
  validateBoard(edited);
  assert.deepEqual(edited.nodes[0].tags, [...legacy, 'Review']);
  assert.deepEqual(previewImport(JSON.stringify(edited)).board.nodes[0].tags, [...legacy, 'Review']);
  const restored = applyPatch(edited, makePatch(board, edited), 'before');
  assert.deepEqual(restored.nodes[0], node);
  assert.deepEqual(board.nodes[0].tags, legacy);
});

test('service rejects invalid tag edits and creates without changing workspace, history or proposals', () => {
  const workspace = createWorkspace();
  const before = structuredClone(workspace);
  const board = Object.values(workspace.boards)[0].board;
  const invalidSelections = [Array.from({ length: 31 }, (_, index) => `tag-${index}`), ['x'.repeat(81)], ['valid', 7], 'not-an-array'];
  for (const tags of invalidSelections) {
    const operations = [
      { type: 'edit', id: board.nodes[0].id, changes: { tags } },
      { type: 'create', node: { ...newNode('item', 'Invalid tags'), tags } },
    ];
    for (const operation of operations) {
      for (const method of ['commit', 'propose']) {
        assert.throws(() => dispatch(workspace, method, {
          boardId: board.id, expectedRevision: board.revision,
          idempotencyKey: 'invalid-tag-boundary', operation,
        }), error => error.code === 'INVALID_TAGS');
        assert.deepEqual(workspace, before);
      }
    }
  }
});
