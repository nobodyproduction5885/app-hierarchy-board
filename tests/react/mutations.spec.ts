import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { openBoardTools } from './board-tools';
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { validateBoard } from '../../packages/core/model.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';

type Fixture = ReturnType<typeof readWorkspace>;
const boardId = 'board-parity';
const record = (workspace: Fixture) => workspace.boards[boardId]!;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const row = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`);
const node = (workspace: Fixture, id: string) => record(workspace).board.nodes.find(item => item.id === id)!;

// Disposable real-origin IndexedDB setup/observation only. Mutations under test
// use rendered forms/buttons, the unchanged transport, BrowserStore and service.
async function storage(page: Page, value?: Fixture): Promise<Fixture> {
  const result = await page.evaluate(async data => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction('state', data ? 'readwrite' : 'readonly');
        const request = data ? tx.objectStore('state').put(data, 'workspace') : tx.objectStore('state').get('workspace');
        tx.oncomplete = () => resolve(data ?? request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, value as unknown);
  return result as Fixture;
}
async function ready(page: Page, revision: number) {
  await expect(page.locator('.board-counts')).toContainText(`Revision ${revision}`);
  await expect(button(page, 'Refresh boards')).toBeEnabled();
  await expect(page.getByText('Saving and refreshing…', { exact: true })).toHaveCount(0);
}
async function openEdit(page: Page, id = 'alpha') {
  const list = page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List / });
  if ((await page.locator('.workspace').getAttribute('data-panel')) !== 'list') {
    // The mobile navigation is intentionally collapsed after reload; open it
    // through the real control rather than clicking a hidden view button.
    if (!await list.isVisible()) {
      await page.getByRole('button', { name: 'Open navigation', exact: true }).click();
    }
    await list.click();
  }
  await expect(page.locator('.workspace')).toHaveAttribute('data-panel', 'list');
  await row(page, id).getByRole('button').click();
  await button(page, 'Edit selected node').click();
  const form = page.getByRole('form', { name: 'Edit selected node' });
  await form.getByText('More options', { exact: true }).click();
  await form.getByText('Advanced metadata', { exact: true }).click();
  return form;
}
async function addTags(form: Locator, values: string[]) {
  const input = form.getByLabel('Tag name', { exact: true });
  if (!await input.isVisible()) await form.getByText('Add a custom tag', { exact: true }).click();
  for (const value of values) {
    await input.fill(value);
    await form.getByRole('button', { name: 'Add tag', exact: true }).click();
    await expect(form.getByRole('group', { name: 'Selected tags', exact: true })
      .getByRole('button', { name: value.trim(), exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
}
async function rename(page: Page, name: string) {
  await openBoardTools(page);
  await button(page, 'Rename board').click();
  await page.getByLabel('Board name', { exact: true }).fill(name);
  await button(page, 'Save board name').click();
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  await expect(button(page, 'Refresh boards')).toBeEnabled();
}
let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await storage(page, readWorkspace());
  await page.reload();
  await ready(page, 3);
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List / }).click(); // Existing mutation steps exercise List explicitly.
});
test.afterEach(() => { expect(errors).toEqual([]); });

test('create category and nested duplicate-label item use domain IDs, revisions and history', async ({ page }, info) => {
  const before = await storage(page);
  await button(page, 'Create category').click();
  let form = page.getByRole('form', { name: 'Create category' });
  await form.getByLabel('Name', { exact: true }).fill('New category');
  await form.getByText('More options', { exact: true }).click();
  await form.getByLabel('Color', { exact: true }).selectOption('violet');
  await form.getByRole('button', { name: 'Create category', exact: true }).click();
  await ready(page, 4);
  const categoryState = await storage(page);
  const category = record(categoryState).board.nodes.find(item => !record(before).board.nodes.some(old => old.id === item.id))!;
  expect(category).toMatchObject({ label: 'New category', kind: 'container', parentId: null, color: 'violet' });
  expect(category.id).toMatch(/^cat_[0-9a-f-]{36}$/);
  await row(page, category.id).getByRole('button').click();
  await button(page, 'Create item').click();
  form = page.getByRole('form', { name: 'Create item' });
  await expect(form.getByLabel('Category', { exact: true })).toBeHidden();
  await expect(form.locator('.creation-destination')).toContainText('Category: New category');
  await form.getByText('Change destination', { exact: true }).click();
  await expect(form.getByLabel('Category', { exact: true })).toHaveValue(category.id);
  await form.getByLabel('Name', { exact: true }).fill('Same label');
  await form.getByText('More options', { exact: true }).click();
  await form.getByText('Advanced metadata', { exact: true }).click();
  await form.getByLabel('Notes', { exact: true }).fill('Created through React');
  await addTags(form, [' new ', 'reviewed']);
  // Chips toggle an exact value without writing until the parent is submitted.
  await form.getByRole('button', { name: 'new', exact: true }).click();
  await expect(form.getByRole('button', { name: 'new', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await form.getByRole('button', { name: 'new', exact: true }).click();
  await expect(form.getByRole('button', { name: 'new', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await storage(page)).toEqual(categoryState);
  await form.getByLabel('Metadata JSON', { exact: true }).fill('{"origin":"React","nested":{"ready":true}}');
  await form.getByLabel('Color', { exact: true }).selectOption('teal');
  await page.screenshot({ path: info.outputPath('create-item-desktop.png'), fullPage: true });
  await form.getByRole('button', { name: 'Create item', exact: true }).click();
  await ready(page, 5);
  const after = await storage(page);
  const created = record(after).board.nodes.find(item => item.parentId === category.id)!;
  expect(created).toMatchObject({ kind: 'item', label: 'Same label', notes: 'Created through React', tags: ['reviewed', 'new'], color: 'teal', data: { origin: 'React', nested: { ready: true } } });
  expect(created.id).toMatch(/^item_[0-9a-f-]{36}$/);
  expect(new Set(record(after).board.nodes.map(item => item.id)).size).toBe(record(after).board.nodes.length);
  expect(record(after).board.nodes.filter(item => item.label === 'Same label')).toHaveLength(3);
  expect(record(after).undo).toHaveLength(record(before).undo.length + 2);
  expect(record(after).redo).toEqual([]);
  expect(after.sequence).toBe(before.sequence + 2);
  expect(after.boards['board-second']).toEqual(before.boards['board-second']);
  validateBoard(record(after).board);
  await row(page, created.id).getByRole('button').click();
  await button(page, 'Undo').click();
  await ready(page, 6);
  await expect(row(page, created.id)).toHaveCount(0);
  await expect(page.locator('.selection-status')).toContainText('0 selected');
  await button(page, 'Redo').click();
  await ready(page, 7);
  expect(node(await storage(page), created.id)).toEqual(created);
  const persisted = await storage(page);
  await page.reload();
  await ready(page, 7);
  expect(await storage(page)).toEqual(persisted);
});

for (const id of ['beta', 'nested']) {
  test(`edit ${id} preserves identity, parent, layout and other duplicate labels`, async ({ page }, info) => {
    const before = await storage(page);
    const form = await openEdit(page, id);
    await expect(form.getByRole('combobox', { name: 'Category', exact: true })).toHaveCount(0);
    await expect(form.getByRole('combobox', { name: 'Parent category', exact: true })).toHaveCount(0);
    await form.getByLabel('Name', { exact: true }).fill('Same label');
    await form.getByLabel('Notes', { exact: true }).fill('<script>inert notes</script>\nSecond line');
    await form.getByRole('button', { name: 'fixture', exact: true }).click();
    await expect(form.getByRole('button', { name: 'fixture', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await form.getByRole('button', { name: 'fixture', exact: true }).click();
    await addTags(form, ['red', 'green', 'blue']);
    expect(await storage(page)).toEqual(before);
    await form.getByLabel('Color', { exact: true }).selectOption('rose');
    await form.getByLabel('Metadata JSON', { exact: true }).fill('{"nested":{"value":[1,true,null]},"text":"<img src=x>"}');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await ready(page, 4);
    const after = await storage(page);
    expect(node(after, id)).toEqual({ ...node(before, id), label: 'Same label', notes: '<script>inert notes</script>\nSecond line', tags: ['red', 'green', 'blue'], color: 'rose', data: { nested: { value: [1, true, null] }, text: '<img src=x>' } });
    expect(record(after).board.layout).toEqual(record(before).board.layout);
    expect(record(after).board.nodes.filter(item => item.id !== id)).toEqual(record(before).board.nodes.filter(item => item.id !== id));
    await expect(row(page, id).getByRole('button')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', id);
    await expect(page.locator('.details-panel img, .details-panel script')).toHaveCount(0);
    await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
    await page.screenshot({ path: info.outputPath('edited-dark.png'), fullPage: true });
    await button(page, 'Undo').click();
    await ready(page, 5);
    expect(node(await storage(page), id)).toEqual(node(before, id));
    await button(page, 'Redo').click();
    await ready(page, 6);
    expect(node(await storage(page), id)).toEqual(node(after, id));
  });
}

test('rename, Undo and Redo survive reload with service counts and exact revisions', async ({ page }) => {
  const before = await storage(page);
  await rename(page, 'Renamed from React');
  await ready(page, 4);
  const renamed = await storage(page);
  expect(record(renamed).board).toEqual({ ...record(before).board, name: 'Renamed from React', revision: 4 });
  await page.reload();
  await ready(page, 4);
  expect(await storage(page)).toEqual(renamed);
  await button(page, 'Undo').click();
  await ready(page, 5);
  const undone = await storage(page);
  expect(record(undone).board).toEqual({ ...record(before).board, revision: 5 });
  await page.reload();
  await ready(page, 5);
  expect(await storage(page)).toEqual(undone);
  await button(page, 'Redo').click();
  await ready(page, 6);
  const redone = await storage(page);
  expect(record(redone).board).toEqual({ ...record(renamed).board, revision: 6 });
  expect(record(redone).history.slice(-3).map(entry => [entry.kind, entry.revision])).toEqual([['commit', 4], ['undo', 5], ['redo', 6]]);
  await expect(button(page, 'Redo')).toBeDisabled();
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^History/ }).click();
  await expect(page.getByText(`${record(redone).undo.length} reversible changes · 0 available to redo`, { exact: true })).toBeVisible();
  await page.getByLabel('Board', { exact: true }).selectOption('board-empty');
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(button(page, 'Redo')).toBeDisabled();
});

test('invalid metadata and names leave the entire persisted workspace unchanged', async ({ page }, info) => {
  const before = await storage(page);
  const form = await openEdit(page);
  for (const invalid of ['{', '[]', 'null', '"text"', '{"__proto__":{}}', '{"nested":{"constructor":"bad"}}', '{"number":1e400}']) {
    await form.getByLabel('Metadata JSON', { exact: true }).fill(invalid);
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(form.getByRole('alert')).toContainText('Metadata must be a valid JSON object');
    expect(await storage(page)).toEqual(before);
  }
  await form.getByLabel('Metadata JSON', { exact: true }).fill('{}');
  await form.getByLabel('Name', { exact: true }).fill('   ');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await expect(form.getByRole('alert')).toContainText('1–240');
  expect(await storage(page)).toEqual(before);
  await page.screenshot({ path: info.outputPath('validation-no-write.png'), fullPage: true });
  await page.reload();
  await ready(page, 3);
  expect(await storage(page)).toEqual(before);
});

test('custom tag controls bound input and selection without submitting the parent edit', async ({ page }, info) => {
  const before = await storage(page);
  node(before, 'alpha').tags = Array.from({ length: 29 }, (_, index) => `existing-${index}`);
  node(before, 'beta').tags = ['Available choice'];
  await storage(page, before);
  await page.reload();
  await ready(page, 3);
  const form = await openEdit(page);
  await form.getByText('Add a custom tag', { exact: true }).click();
  const input = form.getByLabel('Tag name', { exact: true });
  const selected = form.getByRole('group', { name: 'Selected tags', exact: true });
  await expect(input).toHaveAttribute('maxlength', '80');
  // Synthetic composition input checks the handler guard, not physical IME acceptance.
  await input.fill('Composition draft');
  const compositionDefaultPrevented = await input.evaluate(element => {
    const event = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true,
      keyCode: 229, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(compositionDefaultPrevented).toBe(true);
  await expect(selected.getByRole('button')).toHaveCount(29);
  await expect(input).toHaveValue('Composition draft');
  expect(await storage(page)).toEqual(before);

  const longest = 'x'.repeat(80);
  await input.fill(longest);
  await input.press('End');
  await input.press('y');
  await expect(input).toHaveValue(longest);
  await input.press('Enter');
  await expect(form).toBeVisible();
  await expect(selected.getByRole('button')).toHaveCount(30);
  await expect(input).toHaveValue('');
  expect(await storage(page)).toEqual(before);

  await input.fill('Cannot add a 31st tag');
  await expect(form.getByRole('button', { name: 'Add tag', exact: true })).toBeDisabled();
  await expect(form.getByRole('button', { name: 'Available choice', exact: true })).toBeDisabled();
  // Enter must also respect the cap and must never fall through to Save changes.
  await input.press('Enter');
  await expect(form.getByRole('alert')).toContainText('at most 30 tags');
  await expect(selected.getByRole('button')).toHaveCount(30);
  expect(await storage(page)).toEqual(before);

  await selected.getByRole('button', { name: longest, exact: true }).click();
  await expect(form.getByRole('button', { name: 'Available choice', exact: true })).toBeEnabled();
  await form.getByRole('button', { name: 'Available choice', exact: true }).click();
  await expect(selected.getByRole('button')).toHaveCount(30);
  await expect(selected.getByRole('button', { name: 'Available choice', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await storage(page)).toEqual(before);
  await page.screenshot({ path: info.outputPath('tag-limits-no-write.png'), fullPage: true });
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.reload();
  await ready(page, 3);
  expect(await storage(page)).toEqual(before);
});

for (const method of ['commit', 'undo', 'redo']) {
  test(`stale ${method} refuses without replay or persistence changes and refreshes the same board`, async ({ page, context }, info) => {
    const form = method === 'commit' ? await openEdit(page) : null;
    if (form) await form.getByLabel('Name', { exact: true }).fill('Stale must not apply');
    const other = await context.newPage();
    await other.goto('/');
    await ready(other, 3);
    await rename(other, 'Changed in another tab');
    await ready(other, 4);
    const concurrent = await storage(other);
    if (form) await form.getByRole('button', { name: 'Save changes' }).click();
    else await button(page, method === 'undo' ? 'Undo' : 'Redo').click();
    await expect(page.getByRole('alert')).toContainText('Your change was not applied');
    await ready(page, 4);
    await expect(page.getByRole('heading', { name: 'Changed in another tab', exact: true })).toBeVisible();
    await expect(page.getByRole('form')).toHaveCount(0);
    expect(await storage(page)).toEqual(concurrent);
    await page.screenshot({ path: info.outputPath('stale-refused.png'), fullPage: true });
    await button(page, 'Refresh boards').click();
    await ready(page, 4);
    expect(await storage(page)).toEqual(concurrent);
    await other.close();
  });
}

test('manual refresh invalidates an open draft instead of silently rebasing it', async ({ page, context }) => {
  const form = await openEdit(page);
  await form.getByLabel('Name', { exact: true }).fill('Draft on old revision');
  const other = await context.newPage();
  await other.goto('/');
  await ready(other, 3);
  await rename(other, 'New revision');
  const afterOther = await storage(other);
  await button(page, 'Refresh boards').click();
  await ready(page, 4);
  await expect(page.getByRole('form')).toHaveCount(0);
  await expect(page.getByText(/The board revision changed. The open form was closed/)).toBeVisible();
  expect(await storage(page)).toEqual(afterOther);
  await other.close();
});

test('busy lock prevents double submit and other mutations while real IndexedDB is delayed', async ({ page }, info) => {
  const before = await storage(page);
  const form = await openEdit(page);
  await form.getByLabel('Notes', { exact: true }).fill('One write only');
  // Hold a real transaction open with reads. No adapter or service is replaced.
  await page.evaluate(async () => {
    const state = window as unknown as { holdMutationTest: boolean; mutationTestReleased: Promise<void> };
    state.holdMutationTest = true;
    const db = await new Promise<IDBDatabase>(resolve => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction('state', 'readwrite');
    state.mutationTestReleased = new Promise<void>(resolve => { tx.oncomplete = () => { db.close(); resolve(); }; });
    const pump = () => { if (state.holdMutationTest) tx.objectStore('state').get('workspace').onsuccess = pump; };
    pump();
  });
  try {
    // Same-turn duplicate form events stress the synchronous guard in addition
    // to the visible disabled controls. These are synthetic overlap inputs.
    await form.evaluate(element => { (element as HTMLFormElement).requestSubmit(); (element as HTMLFormElement).requestSubmit(); });
    await expect(page.getByText('Saving and refreshing…', { exact: true })).toBeVisible();
    for (const name of ['Undo', 'Redo', 'Create item', 'Create category', 'Edit selected node', 'Refresh boards']) {
      const control = button(page, name);
      if (await control.count()) await expect(control).toBeDisabled();
    }
    await expect(page.locator('.board-action-menu button').first()).toBeDisabled();
    await expect(form.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await expect(form.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await expect(page.getByLabel('Board', { exact: true })).toBeDisabled();
    await page.screenshot({ path: info.outputPath('busy-locked.png'), fullPage: true });
  } finally {
    await page.evaluate(async () => {
      const state = window as unknown as { holdMutationTest: boolean; mutationTestReleased: Promise<void> };
      state.holdMutationTest = false;
      await state.mutationTestReleased;
    });
  }
  await ready(page, 4);
  const after = await storage(page);
  expect(after.sequence).toBe(before.sequence + 1);
  expect(record(after).history).toHaveLength(record(before).history.length + 1);
  expect(node(after, 'alpha').notes).toBe('One write only');
});

test('narrow create/cancel and unchanged edit have no persistence delta', async ({ page }, info) => {
  const before = await storage(page);
  // The legacy form supplies a default blue color when an imported node has
  // none. Use an explicit existing color for a genuinely unchanged edit.
  node(before, 'alpha').color = 'blue';
  await storage(page, before);
  await page.reload();
  await ready(page, 3);
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, 'Create item').click();
  await page.getByRole('form').getByLabel('Name', { exact: true }).fill('Canceled item');
  await page.screenshot({ path: info.outputPath('create-mobile.png'), fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await button(page, 'Cancel').click();
  expect(await storage(page)).toEqual(before);
  const form = await openEdit(page);
  await form.getByRole('button', { name: 'Save changes' }).click();
  await ready(page, 3);
  await expect(page.getByRole('form')).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
});

test('connected exact payload, refresh lock and failed post-write read do not replay or fall back', async ({ page }) => {
  let workspace = readWorkspace();
  const browserBefore = await storage(page);
  const requests: { method: string; payload: Record<string, unknown> }[] = [];
  let holdRefresh = false;
  let release!: () => void;
  let observed!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { observed = resolve; });
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-test-only'));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as { method: string; payload: Record<string, unknown> };
    requests.push(request);
    if (holdRefresh && request.method === 'getBoard') {
      observed();
      await held;
      await route.fulfill({ json: { error: { code: 'PRIVATE_CODE', message: 'HIDDEN_PATH_AND_TOKEN', details: 'HIDDEN_DETAILS' } } });
      return;
    }
    const next = request.method === 'runtimeInfo' ? { result: { mode: 'connected' }, workspace } : dispatch(workspace, request.method, request.payload);
    workspace = next.workspace;
    if (request.method === 'commit') holdRefresh = true;
    await route.fulfill({ json: { result: next.result } });
  });
  await page.reload();
  await ready(page, 3);
  await openBoardTools(page);
  await button(page, 'Rename board').click();
  await page.getByLabel('Board name', { exact: true }).fill('Committed once');
  await button(page, 'Save board name').click();
  await requested;
  await expect(button(page, 'Undo')).toBeDisabled();
  await expect(button(page, 'Refresh boards')).toBeDisabled();
  await expect(page.getByLabel('Board', { exact: true })).toBeDisabled();
  release();
  await expect(page.getByText('Workspace unavailable', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('change was saved');
  await expect(page.locator('[data-node-id]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('HIDDEN_');
  await expect(page.locator('body')).not.toContainText('PRIVATE_CODE');
  expect(requests.filter(request => request.method === 'commit')).toEqual([{ method: 'commit', payload: { boardId, expectedRevision: 3, operation: { type: 'renameBoard', name: 'Committed once' } } }]);
  expect(record(workspace).board.revision).toBe(4);
  expect(record(workspace).board.name).toBe('Committed once');
  expect(await storage(page)).toEqual(browserBefore);
});

