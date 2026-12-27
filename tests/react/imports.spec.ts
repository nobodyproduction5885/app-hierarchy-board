import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';
import { DEFAULT_PROFILE, previewImport } from '../../packages/core/import.mjs';
import { applyOperation } from '../../packages/core/operations.mjs';
import { emptyBoard, LIMITS } from '../../packages/core/model.mjs';

type Fixture = ReturnType<typeof readWorkspace>;
type Rpc = { method: string; payload: Record<string, unknown> };
const boardId = 'board-parity';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const form = (page: Page) => page.getByRole('region', { name: 'Import a hierarchy', exact: true });
const preview = (page: Page) => page.getByRole('region', { name: 'Import preview', exact: true });
const record = (state: Fixture) => state.boards[boardId]!;
const data = JSON.stringify([{ id: 'import-root', name: 'Group', children: [{ id: 'import-leaf', name: 'Imported item' }] }]);
const schema = JSON.stringify({ $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'array', items: { $ref: '#/$defs/record' },
  $defs: { record: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } } } });
const jsonFile = (text: string, name = 'fixture.json') => ({ name, mimeType: 'application/json', buffer: Buffer.from(text) });

// Fixture setup/observation uses real IndexedDB on the loopback origin. UI
// actions go through the actual BrowserStore and existing service reducer.
async function storage(page: Page, value?: Fixture): Promise<Fixture> {
  return await page.evaluate(async state => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('state', state ? 'readwrite' : 'readonly');
        const request = state ? tx.objectStore('state').put(state, 'workspace') : tx.objectStore('state').get('workspace');
        tx.oncomplete = () => resolve(state ?? request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, value as unknown) as Fixture;
}
async function ready(page: Page, revision = 3) {
  await expect(page.locator('.board-counts')).toContainText(`Revision ${revision}`);
  await expect(button(page, 'Refresh boards')).toBeEnabled();
  await expect(page.getByText('Saving and refreshing…', { exact: true })).toHaveCount(0);
}
async function openImport(page: Page, text = data, mode = 'new') {
  await button(page, 'Import JSON').click();
  await form(page).getByLabel('JSON data', { exact: true }).fill(text);
  await form(page).getByLabel('Import behavior', { exact: true }).selectOption(mode);
}
async function validate(page: Page) {
  await button(page, 'Validate & preview').click();
  await expect(preview(page)).toBeVisible();
  await expect(button(page, 'Refresh boards')).toBeEnabled();
}
async function openSchema(page: Page) { await form(page).getByText('Optional validation schema', { exact: true }).click(); }
async function apply(page: Page, schemaOnly = false) {
  await button(page, schemaOnly ? 'Save schema profile' : 'Approve import').click();
}
async function telemetry(page: Page) {
  return page.evaluate(() => (window as unknown as { workerEvidence: { urls: string[]; types: (string | undefined)[]; terminated: number } }).workerEvidence);
}
// Synthetic HTTP responses use the unchanged client transport and real service
// dispatch. No connected/native database, token or owner credentials are used.
async function connected(page: Page, state: Fixture, intercept?: (rpc: Rpc, serve: () => unknown) => Promise<unknown>) {
  const calls: Rpc[] = [];
  let current = structuredClone(state);
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-import-only'));
  await page.route('**/ui/rpc', async route => {
    const rpc = route.request().postDataJSON() as Rpc;
    calls.push(rpc);
    const serve = () => {
      try {
        const response = dispatch(current, rpc.method, rpc.payload, 'human');
        if (response.mutated) current = response.workspace;
        return { result: response.result };
      } catch (error) {
        return { error: { code: (error as { code: string }).code, message: 'PRIVATE_TRANSPORT_DETAIL' } };
      }
    };
    const response = rpc.method === 'runtimeInfo' ? { result: { mode: 'connected' } }
      : intercept ? await intercept(rpc, serve) : serve();
    await route.fulfill({ json: response });
  });
  await page.reload();
  await ready(page);
  return { calls, state: () => structuredClone(current) };
}
const writes = (calls: Rpc[]) => calls.filter(rpc => ['importNew', 'propose', 'getProposal', 'accept', 'commit', 'createBoard'].includes(rpc.method));
let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) errors.push(message.text()); });
  // Observe constructor/termination while delegating to the real module Worker.
  // No validator is substituted or executed on the UI thread.
  await page.addInitScript(() => {
    const evidence = { urls: [] as string[], types: [] as (string | undefined)[], terminated: 0 };
    (window as unknown as { workerEvidence: typeof evidence }).workerEvidence = evidence;
    const ActualWorker = window.Worker;
    window.Worker = class extends ActualWorker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options); evidence.urls.push(String(url)); evidence.types.push(options?.type);
      }
      override terminate() { evidence.terminated++; super.terminate(); }
    };
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await storage(page, readWorkspace());
  await page.reload();
  await ready(page);
});
test.afterEach(() => { expect(errors).toEqual([]); });

for (const name of ['nested', 'flat', 'native-board']) for (const intake of ['paste', 'upload']) {
  test(`actual module worker validates ${intake} ${name} JSON with persistence-inert bounded preview`, async ({ page }, info) => {
    const before = await storage(page);
    const text = await readFile(new URL(`../../examples/${name}.json`, import.meta.url), 'utf8');
    const expected = previewImport(text);
    expect(expected.kind).toBe('board');
    await openImport(page, intake === 'paste' ? text : '');
    if (intake === 'upload') await form(page).getByLabel('Choose JSON file', { exact: true }).setInputFiles(jsonFile(text));
    const worker = page.waitForEvent('worker');
    await validate(page);
    expect((await worker).url()).toMatch(/\/assets\/import-worker-[\w-]+\.js$/);
    await expect(preview(page)).toContainText(expected.summary);
    await expect(preview(page).locator('li')).toHaveCount(Math.min(7, expected.board!.nodes.length));
    for (const node of expected.board!.nodes.slice(0, 7)) await expect(preview(page)).toContainText(`ID: ${node.id}`);
    expect(await telemetry(page)).toMatchObject({ types: ['module'], terminated: 1 });
    expect(await storage(page)).toEqual(before);
    if (name === 'nested' && intake === 'paste') await form(page).screenshot({ path: info.outputPath('nested-import-form.png') });
    await button(page, 'Cancel').click();
    expect(await storage(page)).toEqual(before);
  });
}

test('file drag/drop and repeated file chooser intake invalidate preview', async ({ page }) => {
  const before = await storage(page);
  await openImport(page, '');
  const transfer = await page.evaluateHandle(text => {
    const result = new DataTransfer(); result.items.add(new File([text], 'dropped.json', { type: 'application/json' })); return result;
  }, data);
  await page.getByTestId('import-drop-zone').dispatchEvent('dragover', { dataTransfer: transfer });
  await page.getByTestId('import-drop-zone').dispatchEvent('drop', { dataTransfer: transfer });
  await expect(form(page).getByLabel('JSON data', { exact: true })).toHaveValue(data);
  await validate(page);
  await form(page).getByLabel('Choose JSON file', { exact: true }).setInputFiles(jsonFile(data));
  await expect(preview(page)).toHaveCount(0);
  await expect(button(page, 'Approve import')).toBeDisabled();
  await validate(page);
  expect(await storage(page)).toEqual(before);
});

for (const format of ['nested', 'flat']) test(`custom ${format} mapping and root path match core normalization`, async ({ page }) => {
  const text = JSON.stringify({ payload: { rows: format === 'nested'
    ? [{ key: 'mapped-root', title: { text: 'Group' }, descendants: [{ key: 'mapped-child', title: { text: 'Child' } }] }]
    : [{ key: 'mapped-root', title: { text: 'Group' }, kind: 'category' }, { key: 'mapped-child', title: { text: 'Child' }, parent: 'mapped-root' }] } });
  const profile = { kind: format, rootPath: 'payload.rows', idField: 'key', labelField: 'title.text', parentField: 'parent', childrenField: 'descendants', kindField: 'kind' };
  const before = await storage(page);
  await openImport(page, text, 'replace');
  for (const [label, value] of Object.entries({ 'Name field': 'title.text', 'ID field': 'key', 'Parent field': 'parent', 'Children field': 'descendants', 'Root path': 'payload.rows' }))
    await form(page).getByLabel(label, { exact: true }).fill(value);
  await form(page).getByLabel('Format', { exact: true }).selectOption(format);
  await openSchema(page);
  await form(page).getByLabel('Validation schema JSON', { exact: true }).fill('{"type":"object","required":["payload"]}');
  await validate(page);
  expect(await storage(page)).toEqual(before);
  await apply(page); await ready(page, 4);
  const expected = previewImport(text, profile).board!;
  expect(record(await storage(page)).board).toMatchObject({ nodes: expected.nodes, layout: expected.layout, profile });
});

test('schema file replacement invalidates approval and retains no automatic validation', async ({ page }) => {
  const before = await storage(page);
  await openImport(page); await openSchema(page); await validate(page);
  await form(page).getByLabel('Choose schema JSON', { exact: true }).setInputFiles(jsonFile(schema));
  await expect(button(page, 'Validate & preview')).toBeEnabled();
  await expect(preview(page)).toHaveCount(0);
  await expect(button(page, 'Approve import')).toBeDisabled();
  expect((await telemetry(page)).urls).toHaveLength(1);
  expect(await storage(page)).toEqual(before);
});

test('the exact 4 MiB source boundary remains accepted', async ({ page }) => {
  const before = await storage(page);
  const text = data + ' '.repeat(LIMITS.bytes - Buffer.byteLength(data));
  await openImport(page, '');
  await form(page).getByLabel('Choose JSON file', { exact: true }).setInputFiles(jsonFile(text));
  await validate(page);
  await expect(preview(page)).toContainText('1 items and 1 categories');
  expect(await storage(page)).toEqual(before);
});

test('a simulated worker exception is terminated and its private message is suppressed', async ({ page }) => {
  const before = await storage(page);
  await page.route('**/assets/import-worker-*.js', route => route.fulfill({ contentType: 'text/javascript',
    body: 'self.onmessage = () => { throw new Error("PRIVATE_WORKER_DETAIL"); };' }));
  await openImport(page); await button(page, 'Validate & preview').click();
  await expect(form(page).getByRole('alert')).toContainText('No changes were made');
  await expect(form(page).getByRole('alert')).not.toContainText('PRIVATE_WORKER_DETAIL');
  expect(await telemetry(page)).toMatchObject({ types: ['module'], terminated: 1 });
  expect(await storage(page)).toEqual(before);
});

for (const mode of ['new', 'replace']) test(`connected simulation: ${mode} lock lasts through exact-board refresh`, async ({ page }) => {
  let wrote = false;
  let waiting = false;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const rpc = await connected(page, readWorkspace(), async (request, serve) => {
    if (wrote && request.method === 'getBoard') { waiting = true; await held; }
    const response = serve();
    if (['importNew', 'accept'].includes(request.method)) wrote = true;
    return response;
  });
  await openImport(page, data, mode); await validate(page); await apply(page);
  await expect.poll(() => waiting).toBe(true);
  await expect(button(page, 'Refresh boards')).toBeDisabled();
  await expect(button(page, 'New board')).toBeDisabled();
  await expect(button(page, 'Approve import')).toBeDisabled();
  await expect(page.getByLabel('Board', { exact: true })).toBeDisabled();
  release(); await ready(page, mode === 'new' ? 1 : 4);
  expect(writes(rpc.calls).map(call => call.method)).toEqual(mode === 'new' ? ['importNew'] : ['propose', 'getProposal', 'accept']);
});

test('connected simulation: rejected accept leaves the saved proposal for normal review', async ({ page }) => {
  const before = readWorkspace();
  const rpc = await connected(page, before, async (request, serve) => request.method === 'accept'
    ? { error: { code: 'FORBIDDEN', message: 'PRIVATE_APPROVAL_DETAIL' } } : serve());
  await openImport(page, data, 'replace'); await validate(page); await apply(page); await ready(page);
  await expect(page.getByRole('alert')).toContainText('Review existing change requests');
  await expect(page.getByRole('alert')).not.toContainText('PRIVATE_');
  expect(rpc.state().boards).toEqual(before.boards);
  expect(rpc.state().proposals.at(-1)!.status).toBe('pending');
  await button(page, 'Cancel').click();
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^Change requests/ }).click();
  await expect(page.getByRole('heading', { name: 'Change requests', exact: true })).toBeVisible();
  expect(writes(rpc.calls).map(call => call.method)).toEqual(['propose', 'getProposal', 'accept']);
});

test('duplicate labels, warnings and schema descriptions render as inert text; preview is bounded at seven', async ({ page }, info) => {
  const before = await storage(page);
  const label = '<img src=x onerror=alert(1)>';
  await openImport(page, JSON.stringify(Array.from({ length: 12 }, (_, n) => ({ id: `dup-${n}`, name: label }))));
  await openSchema(page);
  await form(page).getByLabel('Validation schema JSON', { exact: true }).fill(JSON.stringify({ type: 'array', description: '<script>alert(2)</script>' }));
  await validate(page);
  await expect(preview(page)).toContainText(`Duplicate labels kept as distinct identities: ${label}`);
  await expect(preview(page).locator('li')).toHaveCount(7);
  await expect(preview(page)).toContainText('12 total nodes');
  await expect(form(page).locator('img, script')).toHaveCount(0);
  await expect(page).toHaveTitle(/Hierarchy Board/);
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('import-preview-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await form(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('import-preview-mobile.png'), fullPage: true });
  expect(await storage(page)).toEqual(before);
});

for (const intake of ['paste', 'upload']) test(`optional schema ${intake} validates original source with local refs`, async ({ page }) => {
  const before = await storage(page);
  await openImport(page);
  await openSchema(page);
  if (intake === 'paste') await form(page).getByLabel('Validation schema JSON', { exact: true }).fill(schema);
  else await form(page).getByLabel('Choose schema JSON', { exact: true }).setInputFiles(jsonFile(schema));
  await validate(page);
  expect(await storage(page)).toEqual(before);
  await apply(page); await ready(page, 1);
  const after = await storage(page);
  const id = await page.getByLabel('Board', { exact: true }).inputValue();
  expect(after.boards[id]!.board.schema).toEqual(JSON.parse(schema));
});

const schemaFailures = [
  ['mismatched source', { type: 'object' }], ['unsupported keyword', { pattern: '.*' }],
  ['external ref', { $ref: 'https://example.invalid/schema.json' }], ['file ref', { $ref: 'file:///private.json' }],
  ['bare ref', { $ref: '#' }], ['missing local ref', { $ref: '#/$defs/missing' }],
  ['recursive ref', { $ref: '#/$defs/loop', $defs: { loop: { $ref: '#/$defs/loop' } } }],
] as const;
for (const [name, value] of schemaFailures) test(`schema fails closed: ${name}`, async ({ page }) => {
  const before = await storage(page);
  await openImport(page); await openSchema(page);
  await form(page).getByLabel('Validation schema JSON', { exact: true }).fill(JSON.stringify(value));
  await button(page, 'Validate & preview').click();
  await expect(form(page).getByRole('alert')).toContainText('No changes were made');
  await expect(button(page, 'Approve import')).toBeDisabled();
  expect(await storage(page)).toEqual(before);
  expect(await telemetry(page)).toMatchObject({ types: ['module'], terminated: 1 });
});

function deepInput() {
  let node: unknown = { id: 'last', name: 'Last' };
  for (let n = 0; n < 34; n++) node = { id: `depth-${n}`, name: 'Deep', children: [node] };
  return JSON.stringify([node]);
}
const invalidInputs = [
  ['malformed JSON', '{PRIVATE_JSON_DETAIL'],
  ['duplicate IDs', '[{"id":"dup","name":"A"},{"id":"dup","name":"B"}]'],
  ['missing parent', '[{"id":"child","name":"Child","parentId":"absent"}]'],
  ['cycle', '[{"id":"a","name":"A","parentId":"b"},{"id":"b","name":"B","parentId":"a"}]'],
  ['depth limit', deepInput()], ['node limit', JSON.stringify(Array.from({ length: LIMITS.nodes + 1 }, (_, n) => ({ id: `n-${n}`, name: 'Node' })))],
  ['label limit', JSON.stringify([{ name: 'x'.repeat(LIMITS.label + 1) }])],
  ...['__proto__', 'constructor', 'prototype'].map(key => [`reserved ${key}`, `[{"name":"Safe","${key}":{}}]`]),
] as const;
for (const [name, text] of invalidInputs) test(`worker validation rejects ${name} without any write`, async ({ page }) => {
  const before = await storage(page);
  await openImport(page, text);
  await button(page, 'Validate & preview').click();
  await expect(form(page).getByRole('alert')).toContainText('No changes were made');
  await expect(button(page, 'Approve import')).toBeDisabled();
  expect(await storage(page)).toEqual(before);
  expect(await telemetry(page)).toMatchObject({ types: ['module'], terminated: 1 });
  await expect(form(page).getByRole('alert')).not.toContainText('PRIVATE_JSON_DETAIL');
});

for (const field of ['JSON data', 'Validation schema JSON', 'Name field', 'ID field', 'Parent field', 'Children field', 'Root path', 'Format', 'Import behavior']) {
  test(`${field} changes invalidate approval and never write`, async ({ page }) => {
    const before = await storage(page);
    await openImport(page); await openSchema(page); await validate(page);
    const input = form(page).getByLabel(field, { exact: true });
    if (field === 'Format') await input.selectOption('flat');
    else if (field === 'Import behavior') await input.selectOption('replace');
    else await input.fill(field === 'JSON data' ? data + ' ' : field === 'Validation schema JSON' ? '{"type":"array"}' : 'different');
    await expect(preview(page)).toHaveCount(0);
    await expect(button(page, 'Approve import')).toBeDisabled();
    expect(await storage(page)).toEqual(before);
  });
}

for (const target of ['data', 'schema'] as const) for (const intake of ['paste', 'upload']) {
  test(`oversized ${target} ${intake} rejects 4 MiB by UTF-8 bytes and invalidates old preview`, async ({ page }) => {
    const before = await storage(page);
    await openImport(page); await openSchema(page); await validate(page);
    // Fewer than 4 MiB UTF-16 code units, more than 4 MiB UTF-8 bytes.
    const oversized = JSON.stringify('é'.repeat(LIMITS.bytes / 2 + 1));
    if (intake === 'paste') {
      await form(page).getByLabel(target === 'data' ? 'JSON data' : 'Validation schema JSON', { exact: true }).fill(oversized);
      await button(page, 'Validate & preview').click();
    } else await form(page).getByLabel(target === 'data' ? 'Choose JSON file' : 'Choose schema JSON', { exact: true }).setInputFiles(jsonFile(oversized));
    await expect(form(page).getByRole('alert')).toContainText('4 MiB');
    await expect(button(page, 'Approve import')).toBeDisabled();
    await expect(preview(page)).toHaveCount(0);
    expect(await storage(page)).toEqual(before);
    expect((await telemetry(page)).urls).toHaveLength(1);
    if (intake === 'upload') await expect(button(page, 'Validate & preview')).toBeDisabled();
  });
}

test('simple dot mappings fail closed on reserved keys and do not evaluate JSONPath or expressions', async ({ page }) => {
  const before = await storage(page);
  await openImport(page);
  for (const path of ['__proto__', 'constructor.name', 'prototype', '$[*]', 'globalThis.PRIVATE_MAPPING=1']) {
    await form(page).getByLabel('Root path', { exact: true }).fill(path);
    await button(page, 'Validate & preview').click();
    await expect(form(page).getByRole('alert')).toContainText('No changes were made');
    await expect(button(page, 'Approve import')).toBeDisabled();
  }
  expect(await page.evaluate(() => 'PRIVATE_MAPPING' in window)).toBe(false);
  expect(await storage(page)).toEqual(before);
});

for (const native of [false, true]) test(`New board ${native ? 'native name' : 'default name'} is one Undoable imported transaction`, async ({ page }) => {
  const before = await storage(page);
  const text = native ? await readFile(new URL('../../examples/native-board.json', import.meta.url), 'utf8') : data;
  const normalized = previewImport(text).board!;
  await openImport(page, text); await validate(page); await apply(page); await ready(page, 1);
  const id = await page.getByLabel('Board', { exact: true }).inputValue();
  const after = await storage(page);
  expect(before.boards[id]).toBeUndefined();
  expect(after.boards[id]!.board).toEqual({ ...normalized, id, revision: 1, name: normalized.name === 'Imported board' ? 'Imported hierarchy' : normalized.name });
  expect(after.boards[id]).toMatchObject({ agentAccess: false, redo: [] });
  expect(after.boards[id]!.undo).toHaveLength(1); expect(after.boards[id]!.history).toHaveLength(1);
  for (const [key, value] of Object.entries(before.boards)) expect(after.boards[key]).toEqual(value);
  expect(after.proposals).toEqual(before.proposals); expect(after.sequence).toBe(before.sequence + 1);
  await button(page, 'Undo').click(); await ready(page, 2);
  const undone = (await storage(page)).boards[id]!;
  expect(undone.board).toMatchObject({ id, name: after.boards[id]!.board.name, nodes: [], layout: {}, profile: {} });
  expect(undone.undo).toHaveLength(0); expect(undone.redo).toHaveLength(1);
});

for (const mode of ['replace', 'append', 'update'] as const) test(`${mode} uses core semantics and one Undoable proposal import`, async ({ page }) => {
  const before = await storage(page);
  const text = mode === 'update' ? JSON.stringify([{ id: 'alpha', name: 'Updated alpha' }, { id: 'added', name: 'Added' }]) : data;
  await openImport(page, text, mode); await validate(page); await apply(page); await ready(page, 4);
  const normalized = previewImport(text).board!;
  const expected = applyOperation(record(before).board, { type: 'import', board: normalized, mode }).board;
  const after = await storage(page);
  expect(record(after).board).toEqual(expected);
  expect(record(after).undo).toHaveLength(record(before).undo.length + 1);
  expect(record(after).history).toHaveLength(record(before).history.length + 1);
  expect(after.sequence).toBe(before.sequence + 2);
  expect(after.proposals.at(-1)).toMatchObject({ boardId, baseRevision: 3, status: 'committed', actor: 'human', operation: { type: 'import', mode } });
  for (const [key, value] of Object.entries(before.boards)) if (key !== boardId) expect(after.boards[key]).toEqual(value);
  await button(page, 'Undo').click(); await ready(page, 5);
  expect(record(await storage(page)).board).toEqual({ ...record(before).board, revision: 5 });
  await page.reload(); await ready(page, 5);
});

test('Append duplicate-ID conflict is atomic, including zero proposal delta', async ({ page }) => {
  const before = await storage(page);
  await openImport(page, '[{"id":"alpha","name":"Collision"}]', 'append');
  await validate(page); await apply(page); await ready(page);
  await expect(page.getByRole('alert')).toContainText('Import IDs conflict');
  await expect(button(page, 'Approve import')).toBeDisabled();
  expect(await storage(page)).toEqual(before);
});

test('schema-only profile saves no inventory and is Undoable', async ({ page }) => {
  const before = await storage(page);
  await openImport(page, schema); await validate(page);
  await expect(preview(page)).toContainText('Valid schema profile');
  await expect(preview(page)).toContainText('No inventory will be created');
  expect(await storage(page)).toEqual(before);
  await apply(page, true); await ready(page, 4);
  const after = await storage(page);
  expect(record(after).board).toEqual({ ...record(before).board, revision: 4, schema: JSON.parse(schema), profile: DEFAULT_PROFILE });
  expect(Object.keys(after.boards)).toEqual(Object.keys(before.boards));
  expect(record(after).history).toHaveLength(record(before).history.length + 1);
  expect(after.proposals.at(-1)).toMatchObject({ operation: { type: 'profile' }, status: 'committed' });
  await button(page, 'Undo').click(); await ready(page, 5);
  expect(record(await storage(page)).board).toEqual({ ...record(before).board, revision: 5 });
});

test('New-board service capacity failure writes nothing', async ({ page }) => {
  const before = await storage(page);
  for (let n = Object.keys(before.boards).length; n < 50; n++) {
    const board = emptyBoard(`Capacity ${n}`);
    before.boards[board.id] = { board: { ...board, formatVersion: 1 }, undo: [], redo: [], history: [], agentAccess: false };
  }
  await storage(page, before); await page.reload(); await ready(page);
  await openImport(page); await validate(page); await apply(page); await ready(page);
  await expect(page.getByRole('alert')).toContainText('board limit');
  expect(await storage(page)).toEqual(before);
});

for (const mode of ['replace', 'profile', 'new']) test(`${mode} preview after an external revision change ${mode === 'new' ? 'imports independently' : 'refuses stale revision without replay'}`, async ({ page }) => {
  const before = await storage(page);
  await openImport(page, mode === 'profile' ? schema : data, mode === 'profile' ? 'new' : mode); await validate(page);
  const advanced = dispatch(before, 'commit', { boardId, expectedRevision: 3, operation: { type: 'renameBoard', name: 'Changed elsewhere' } }, 'human').workspace;
  await storage(page, advanced);
  await apply(page, mode === 'profile'); await ready(page, mode === 'new' ? 1 : 4);
  if (mode === 'new') expect((await storage(page)).boards[boardId]).toEqual(advanced.boards[boardId]);
  else {
    await expect(page.getByRole('alert')).toContainText('This preview was not applied');
    expect(await storage(page)).toEqual(advanced);
    await expect(button(page, 'Approve import')).toBeDisabled();
  }
  expect((await telemetry(page)).urls).toHaveLength(1);
});

test('three-second worker deadline terminates a simulated stalled worker without writes', async ({ page }) => {
  const before = await storage(page);
  // Only this test substitutes the worker response, to simulate a stall. The
  // production worker itself is exercised by every normal validation test.
  await page.route('**/assets/import-worker-*.js', route => route.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {};' }));
  await openImport(page);
  const start = Date.now(); await button(page, 'Validate & preview').click();
  await expect(button(page, 'New board')).toBeDisabled();
  await expect(button(page, 'Refresh boards')).toBeDisabled();
  await expect(form(page).getByRole('alert')).toContainText('Validation exceeded 3 seconds');
  expect(Date.now() - start).toBeGreaterThanOrEqual(2900);
  expect(await telemetry(page)).toMatchObject({ types: ['module'], terminated: 1 });
  expect(await storage(page)).toEqual(before);
});

test('explicit source edit cancels an old worker; only a newly validated source can approve', async ({ page }) => {
  const before = await storage(page);
  await page.route('**/assets/import-worker-*.js', route => route.fulfill({ contentType: 'text/javascript', body: 'self.onmessage = () => {};' }), { times: 1 });
  await openImport(page); await button(page, 'Validate & preview').click();
  await expect(button(page, 'Refresh boards')).toBeDisabled();
  await form(page).getByLabel('JSON data', { exact: true }).fill('[{"id":"replacement","name":"Replacement"}]');
  await expect(button(page, 'Approve import')).toBeDisabled();
  await validate(page);
  await expect(preview(page)).toContainText('Replacement');
  await expect(preview(page)).not.toContainText('import-root');
  expect(await telemetry(page)).toMatchObject({ types: ['module', 'module'], terminated: 2 });
  expect(await storage(page)).toEqual(before);
});

for (const mode of ['new', 'replace', 'append', 'update', 'profile']) test(`connected simulation: exact ${mode} payloads and synchronous double-approve lock`, async ({ page }) => {
  const before = readWorkspace();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const rpc = await connected(page, before, async (request, serve) => {
    if (['propose', 'importNew'].includes(request.method)) await held;
    return serve();
  });
  const text = mode === 'profile' ? schema : data;
  await openImport(page, text, mode === 'profile' ? 'new' : mode); await validate(page);
  const name = mode === 'profile' ? 'Save schema profile' : 'Approve import';
  await button(page, name).evaluate(element => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await expect.poll(() => writes(rpc.calls).length).toBe(1);
  await expect(button(page, 'Refresh boards')).toBeDisabled();
  await expect(button(page, 'New board')).toBeDisabled();
  await expect(form(page).getByLabel('JSON data', { exact: true })).toBeDisabled();
  release(); await ready(page, mode === 'new' ? 1 : 4);
  const observed = writes(rpc.calls);
  if (mode === 'new') {
    expect(observed.map(call => call.method)).toEqual(['importNew']);
    expect(Object.keys(observed[0]!.payload).sort()).toEqual(['board', 'name']);
    expect(observed[0]!.payload.name).toBe('Imported hierarchy');
    const supplied = observed[0]!.payload.board as { id: string };
    expect(supplied).toEqual({ ...previewImport(text).board, id: supplied.id });
    const id = await page.getByLabel('Board', { exact: true }).inputValue();
    expect(before.boards[id]).toBeUndefined();
    expect(rpc.state().boards[id]!.board).toEqual({ ...supplied, id, name: 'Imported hierarchy', revision: 1 });
  } else {
    expect(observed.map(call => call.method)).toEqual(['propose', 'getProposal', 'accept']);
    const payload = observed[0]!.payload;
    expect(Object.keys(payload).sort()).toEqual(['boardId', 'expectedRevision', 'idempotencyKey', 'operation']);
    expect(payload).toMatchObject({ boardId, expectedRevision: 3, idempotencyKey: expect.stringMatching(/^ui_/) });
    const normalized = previewImport(text);
    const operation = payload.operation as { board?: { id: string } };
    const expected = mode === 'profile' ? { type: 'profile', schema: JSON.parse(schema), profile: DEFAULT_PROFILE }
      : { type: 'import', mode, board: { ...normalized.board, id: operation.board!.id } };
    expect(payload.operation).toEqual(expected);
    const saved = rpc.state().proposals.at(-1)!;
    expect(observed[1]!.payload).toEqual({ proposalId: saved.id });
    expect(observed[2]!.payload).toEqual({ proposalId: saved.id });
  }
  await expect(page.getByText('PRIVATE_TRANSPORT_DETAIL', { exact: false })).toHaveCount(0);
});

for (const change of ['id', 'boardId', 'baseRevision', 'operation', 'status', 'actor', 'idempotencyKey']) {
  test(`connected simulation: changed exact proposal ${change} never accepts or replays`, async ({ page }) => {
    const before = readWorkspace();
    const rpc = await connected(page, before, async (request, serve) => {
      const response = serve() as { result: Record<string, unknown> };
      if (request.method === 'getProposal') return { result: { ...response.result, [change]: change === 'operation'
        ? { type: 'delete', ids: ['alpha'] } : change === 'baseRevision' ? 99 : 'PRIVATE_CHANGED_VALUE' } };
      return response;
    });
    await openImport(page, data, 'replace'); await validate(page); await apply(page); await ready(page);
    await expect(page.getByRole('alert')).toContainText('proposal was saved');
    await expect(page.getByRole('alert')).not.toContainText('PRIVATE_');
    await expect(button(page, 'Approve import')).toBeDisabled();
    expect(writes(rpc.calls).map(call => call.method)).toEqual(['propose', 'getProposal']);
    expect(rpc.state().boards).toEqual(before.boards);
    expect(rpc.state().proposals.at(-1)!.status).toBe('pending');
    await button(page, 'Refresh boards').click(); await ready(page);
    expect(writes(rpc.calls).map(call => call.method)).toEqual(['propose', 'getProposal']);
  });
}

for (const failure of ['importNew', 'propose', 'getProposal', 'accept', 'refresh-new', 'refresh-import']) {
  test(`connected simulation: private ${failure} failure never replays an ambiguous write`, async ({ page }) => {
    let wrote = false;
    const before = readWorkspace();
    const rpc = await connected(page, before, async (request, serve) => {
      if (request.method === failure) {
        // Model a lost acknowledgement after the actual write, not just a
        // guaranteed rejection. The UI must consume approval in both cases.
        const response = serve(); void response;
        return { error: { code: 'UNKNOWN', message: 'PRIVATE_ERROR_PATH_TOKEN', details: ['PRIVATE_DETAILS'] } };
      }
      const response = serve();
      if (['importNew', 'accept'].includes(request.method)) wrote = true;
      if (failure.startsWith('refresh-') && wrote && request.method === 'getBoard')
        return { error: { code: 'UNKNOWN', message: 'PRIVATE_REFRESH_PATH_TOKEN' } };
      return response;
    });
    const isNew = ['importNew', 'refresh-new'].includes(failure);
    await openImport(page, data, isNew ? 'new' : 'replace'); await validate(page); await apply(page);
    await expect(page.getByRole('alert')).toContainText(/could not be confirmed|could not be refreshed/);
    await expect(page.getByRole('alert')).not.toContainText('PRIVATE_');
    await expect(page.getByText('Saving and refreshing…', { exact: true })).toHaveCount(0);
    if (failure.startsWith('refresh-')) await expect(page.getByRole('heading', { name: 'Workspace unavailable' })).toBeVisible();
    else await expect(button(page, 'Approve import')).toBeDisabled();
    const expected = isNew ? ['importNew'] : failure === 'propose' ? ['propose']
      : failure === 'getProposal' ? ['propose', 'getProposal'] : ['propose', 'getProposal', 'accept'];
    expect(writes(rpc.calls).map(call => call.method)).toEqual(expected);
    await page.reload();
    await expect(page.getByText('Opening workspace…', { exact: true })).toHaveCount(0);
    expect(writes(rpc.calls).map(call => call.method)).toEqual(expected);
    if (failure === 'getProposal' || failure === 'propose') {
      expect(rpc.state().boards).toEqual(before.boards);
      expect(rpc.state().proposals.at(-1)!.status).toBe('pending');
    }
  });
}
