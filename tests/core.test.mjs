import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { emptyBoard, validateBoard, safeJSON, descendants, absolutePosition, topmostIds, nodeIndex, descendantItemCounts, depthOf, pathOf, counts } from '../packages/core/model.mjs';
import { exampleBoard } from '../packages/core/sample.mjs';
import { applyOperation, makePatch, applyPatch, newNode } from '../packages/core/operations.mjs';
import { previewImport, normalizeImport } from '../packages/core/import.mjs';
import { checkSchema, validateSchemaData } from '../packages/core/schema.mjs';
const sort = board => JSON.stringify({ nodes: [...board.nodes].sort((a, b) => a.id.localeCompare(b.id)), layout: Object.fromEntries(Object.entries(board.layout).sort()), name: board.name, profile: board.profile });
const throwsCode = (fn, code) => assert.throws(fn, error => error.code === code);
test('example board has valid, stable identities', () => { const board = exampleBoard(); assert.equal(board.nodes.length, 22); validateBoard(board); assert.equal(descendants(board, 'development').length, 4); });
test('pure operation does not mutate source', () => { const before = exampleBoard(); const serialized = JSON.stringify(before); const next = applyOperation(before, { type: 'edit', id: 'development', changes: { label: 'New tools' } }); assert.equal(JSON.stringify(before), serialized); assert.equal(next.board.nodes.find(n => n.id === 'development').label, 'New tools'); assert.equal(next.board.revision, 1); });
test('moving parent preserves relative coordinates of all contents', () => { const board = exampleBoard(); const child = 'example-development-0'; const old = absolutePosition(board, child); const next = applyOperation(board, { type: 'position', positions: { development: { x: 200, y: 180 } } }).board; const now = absolutePosition(next, child); assert.equal(now.x - old.x, 160); assert.equal(now.y - old.y, 140); assert.deepEqual(board.layout[child], next.layout[child]); });
test('reparenting preserves identity and all descendants', () => { const b = exampleBoard(); const next = applyOperation(b, { type: 'move', ids: ['development'], parentId: 'apps' }).board; assert.equal(next.nodes.length, b.nodes.length); assert.equal(next.nodes.find(n => n.id === 'development').parentId, 'apps'); assert.equal(descendants(next, 'apps').length, 9); });
test('self nesting and ancestor cycles fail', () => { const b = exampleBoard(); throwsCode(() => applyOperation(b, { type: 'move', ids: ['apps'], parentId: 'apps' }), 'CYCLE'); const nested = applyOperation(b, { type: 'move', ids: ['development'], parentId: 'apps' }).board; throwsCode(() => applyOperation(nested, { type: 'move', ids: ['apps'], parentId: 'development' }), 'CYCLE'); });
test('same selection never moves both parent and child', () => { assert.deepEqual(topmostIds(exampleBoard(), ['development', 'example-development-0']), ['development']); });
test('merge preserves nodes, subcategories and source metadata; undo is exact', () => { let b = exampleBoard(); b.nodes.find(n => n.id === 'development').data = { purpose: 'tools' }; const n = applyOperation(b, { type: 'merge', sourceId: 'development', targetId: 'agents' }).board; assert.equal(n.nodes.length, b.nodes.length - 1); assert.equal(n.nodes.find(n => n.id === 'example-development-0').parentId, 'agents'); assert.equal(n.nodes.find(n => n.id === 'agents').origins[0].data.purpose, 'tools'); const restored = applyPatch(n, makePatch(b, n), 'before'); assert.equal(sort(restored), sort(b)); assert.equal(restored.revision, 2); });
test('ancestor/descendant merges are rejected', () => { const b = applyOperation(exampleBoard(), { type: 'move', ids: ['development'], parentId: 'apps' }).board; throwsCode(() => applyOperation(b, { type: 'merge', sourceId: 'apps', targetId: 'development' }), 'INVALID_MERGE'); throwsCode(() => applyOperation(b, { type: 'merge', sourceId: 'development', targetId: 'apps' }), 'INVALID_MERGE'); });
test('delete subtree is one fully reversible patch', () => { const b = exampleBoard(); const next = applyOperation(b, { type: 'delete', ids: ['development'] }).board; assert.equal(next.nodes.length, b.nodes.length - 5); assert.equal(sort(applyPatch(next, makePatch(b, next), 'before')), sort(b)); });
test('create duplicate identifier is rejected', () => { const b = exampleBoard(); throwsCode(() => applyOperation(b, { type: 'create', node: { ...newNode('item', 'Duplicate'), 'id': 'development' } }), 'DUPLICATE_ID'); });
test('editing cannot change IDs or parent outside move command', () => { throwsCode(() => applyOperation(exampleBoard(), { type: 'edit', id: 'development', changes: { id: 'evil' } }), 'INVALID_OPERATION'); });
test('collapse leaves all hierarchy data intact', () => { const b = exampleBoard(); const next = applyOperation(b, { type: 'collapse', id: 'development', collapsed: true }).board; assert.equal(next.nodes.length, b.nodes.length); assert.equal(next.nodes.find(n => n.id === 'development').collapsed, true); });
test('resize respects children and clamps to content', () => { const next = applyOperation(exampleBoard(), { type: 'resize', id: 'development', width: 20, height: 20 }).board; assert.ok(next.layout.development.width >= 322); assert.ok(next.layout.development.height >= 270); });
test('nonfinite positions and missing parents are rejected', () => { throwsCode(() => applyOperation(exampleBoard(), { type: 'position', positions: { development: { x: Infinity, y: 10 } } }), 'INVALID_DATA'); throwsCode(() => applyOperation(exampleBoard(), { type: 'move', ids: ['development'], parentId: 'missing' }), 'NOT_FOUND'); });
test('safe parser rejects reserved object keys and oversized payloads', () => { throwsCode(() => safeJSON('{"__proto__":{"polluted":true}}'), 'UNSAFE_KEY'); throwsCode(() => safeJSON(' '.repeat(4 * 1024 * 1024 + 1)), 'SIZE_LIMIT'); assert.equal({}.polluted, undefined); });
test('native import round trips model and layout', () => { const b = exampleBoard(); assert.equal(sort(previewImport(JSON.stringify(b)).board), sort(b)); });
test('nested profile normalizes a genuine tree with stable source IDs', async () => { const text = await readFile(new URL('../examples/nested.json', import.meta.url), 'utf8'); const result = previewImport(text); assert.equal(result.board.nodes.find(n => n.id === 'repo-planner').parentId, 'planning'); assert.equal(result.board.nodes.find(n => n.id === 'planning').parentId, 'apps'); });
test('flat profile derives containers and supports numeric IDs', () => { const b = normalizeImport([{ id: 1, name: 'Parent' }, { id: 2, name: 'Child', parentId: 1 }]); assert.equal(b.nodes[0].kind, 'container'); assert.equal(b.nodes[1].parentId, '1'); });
test('mapped fields and nested root path work', () => { const raw = { payload: { entries: [{ key: 'a', title: 'A', owner: null }, { key: 'b', title: 'B', owner: 'a' }] } }; const b = normalizeImport(raw, { kind: 'flat', rootPath: 'payload.entries', idField: 'key', labelField: 'title', parentField: 'owner' }); assert.equal(b.nodes[1].parentId, 'a'); });
test('string list import creates unsorted items', () => { const b = normalizeImport(['First', 'Second']); assert.equal(b.nodes.length, 2); assert.ok(b.nodes.every(n => n.parentId === null && n.kind === 'item')); });
test('duplicate IDs are rejected; duplicate labels are explicitly preserved', () => { throwsCode(() => normalizeImport([{ id: 'a', name: 'x' }, { id: 'a', name: 'y' }]), 'DUPLICATE_ID'); const result = previewImport('[{"id":"a","name":"same"},{"id":"b","name":"same"}]'); assert.equal(result.board.nodes.length, 2); assert.equal(result.warnings.length, 1); });
test('orphan parent and cyclic imports fail before mutation', () => { throwsCode(() => normalizeImport([{ id: 'a', name: 'A', parentId: 'missing' }]), 'MISSING_PARENT'); throwsCode(() => normalizeImport([{ id: 'a', name: 'A', parentId: 'b' }, { id: 'b', name: 'B', parentId: 'a' }]), 'CYCLE'); });
test('unsupported native version is never silently migrated', () => { throwsCode(() => previewImport('{"formatVersion":500}'), 'FORMAT_VERSION'); });
test('schema validates required/type/enum bounds and rejects invalid data', () => { const schema = { type: 'array', minItems: 1, items: { type: 'object', required: ['name'], properties: { name: { type: 'string', minLength: 2 } } } }; assert.equal(validateSchemaData(schema, [{ name: 'Good' }]), true); throwsCode(() => validateSchemaData(schema, [{ name: 2 }]), 'SCHEMA_VALIDATION'); throwsCode(() => validateSchemaData(schema, [{}]), 'SCHEMA_VALIDATION'); });
test('schema unknown keywords and remote references fail closed', () => { throwsCode(() => checkSchema({ type: 'string', pattern: 'a+' }), 'UNSUPPORTED_SCHEMA'); throwsCode(() => checkSchema({ $ref: 'https://attacker.invalid/a' }), 'EXTERNAL_REF'); throwsCode(() => checkSchema({ $ref: 'file:///secret' }), 'EXTERNAL_REF'); });
test('local refs, anyOf, oneOf and const validation work', () => { const s = { $defs: { label: { type: 'string', minLength: 2 } }, type: 'object', properties: { name: { $ref: '#/$defs/label' }, kind: { enum: ['item', 'container'] } } }; validateSchemaData(s, { name: 'OK', kind: 'item' }); throwsCode(() => validateSchemaData(s, { name: 'x' }), 'SCHEMA_VALIDATION'); throwsCode(() => validateSchemaData({ oneOf: [{ type: 'number' }, { type: 'integer' }] }, 1), 'SCHEMA_VALIDATION'); validateSchemaData({ anyOf: [{ const: 'yes' }, { const: 'no' }] }, 'yes'); });
test('schema-only upload is a profile, not invented inventory', () => { const r = previewImport('{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"array"}'); assert.equal(r.kind, 'schema'); assert.equal(r.board, undefined); });
test('append rejects collision while update preserves absent records', () => { const b = exampleBoard(); const incoming = normalizeImport([{ id: 'example-development-0', name: 'Changed' }]); throwsCode(() => applyOperation(b, { type: 'import', board: incoming, mode: 'append' }), 'DUPLICATE_ID'); const updated = applyOperation(b, { type: 'import', board: incoming, mode: 'update' }).board; assert.equal(updated.nodes.length, b.nodes.length); assert.equal(updated.nodes.find(n => n.id === 'example-development-0').label, 'Changed'); });
test('new-board imports can be undone without deleting the board', () => { const before = emptyBoard(); const after = applyOperation(before, { type: 'import', board: exampleBoard(), mode: 'replace' }).board; const restored = applyPatch(after, makePatch(before, after), 'before'); assert.equal(restored.id, before.id); assert.equal(restored.nodes.length, 0); });

test('shared hierarchy index preserves paths, positions and nested item counts', () => {
  const board = emptyBoard('Index parity');
  for (const [id, kind, parentId] of [
    ['leaf', 'item', 'child'], ['outside', 'item', null], ['child', 'container', 'root'],
    ['root', 'container', null], ['empty', 'container', 'root'], ['second', 'item', 'root'],
  ]) {
    board.nodes.push({ id, kind, parentId, label: 'Repeated name', data: {} });
    board.layout[id] = kind === 'container' ? { x: -20, y: 30, width: 320, height: 160 } : { x: 7, y: -3 };
  }
  const index = nodeIndex(board);
  const totals = descendantItemCounts(board, index);
  for (const node of board.nodes) {
    assert.equal(depthOf(board, node.id, index), depthOf(board, node.id));
    assert.equal(pathOf(board, node.id, index), pathOf(board, node.id));
    assert.deepEqual(absolutePosition(board, node.id, index), absolutePosition(board, node.id));
    if (node.kind === 'container') assert.equal(totals.get(node.id) ?? 0, counts(board, node.id).items);
  }
  assert.deepEqual(absolutePosition(board, 'leaf', index), { x: -33, y: 57 });
  assert.equal(totals.get('root'), 2);
});
