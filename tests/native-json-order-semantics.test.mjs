import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dispatch, createWorkspace } from '../packages/service/workspace.mjs';
import { previewRepositoryCrosswalk } from '../packages/core/repository-crosswalk.mjs';
import { firstBindingFixtureOperation } from './native-live-binding-fixture.mjs';

// Simulates serde_json Value's default BTreeMap key-ordering semantics.
// The actual Rust bridge must instead retain the incoming JS key order.
function sortedJSON(value) {
  if (Array.isArray(value)) return value.map(sortedJSON);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortedJSON(value[key])]));
  }
  return value;
}
const fixture = file => readFile(new URL('./fixtures/repository-crosswalk/' + file, import.meta.url), 'utf8');

test('default Rust-style key sorting changes legitimate owner-binding review classification', async () => {
  const [boardText, planText, sourceText, definitionsText] = await Promise.all([
    fixture('pilot-board.json'), fixture('pilot-plan.json'),
    fixture('tag-target/baseline-query.json'), fixture('org-variables.v1.json'),
  ]);
  const candidate = (await previewRepositoryCrosswalk({
    boardText, planText, sourceText, definitionsText,
  })).candidateBoard;
  assert.ok(candidate, 'source-pinned synthetic binding required');
  const source = createWorkspace();
  const imported = dispatch(source, 'importNew', { board: JSON.parse(boardText), name: 'Native fixture' }, 'human');
  const current = imported.workspace;
  const initial = imported.result.board;
  const request = { boardId: initial.id, expectedRevision: initial.revision,
    operation: firstBindingFixtureOperation(initial, candidate) };
  assert.throws(() => dispatch(current, 'commit', request, 'human'),
    error => error?.code === 'REVIEW_REQUIRED', 'original JS owner request must require saved review');
  const reordered = sortedJSON(request);
  assert.notEqual(JSON.stringify(reordered.operation), JSON.stringify(request.operation),
    'transport simulation must reorder the original request');
  assert.throws(() => dispatch(current, 'commit', reordered, 'human'),
    error => error?.code === 'REFERENCE_TRANSITION_REQUIRED',
    'key sorting changes the reference-integrity check from reviewed to refused');
  assert.deepEqual(current, imported.workspace, 'both refusal paths must leave state unchanged');
});

test('Rust owner bridge declares insertion-order retention for all nested JSON Values', async () => {
  const cargo = await readFile(new URL('../src-tauri/Cargo.toml', import.meta.url), 'utf8');
  assert.match(cargo, /^serde_json\s*=\s*\{\s*version\s*=\s*"1"\s*,\s*features\s*=\s*\["preserve_order"\]\s*\}/m);
  const rust = await readFile(new URL('../src-tauri/src/lib.rs', import.meta.url), 'utf8');
  assert.match(rust, /payload:\s*Value/);
  assert.match(rust, /json!\(\{"method":method,"payload":payload\}\)/);
});
