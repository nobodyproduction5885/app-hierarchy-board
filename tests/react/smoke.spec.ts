import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import fixture from '../fixtures/renderer-parity.json' with { type: 'json' };
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List / }).click(); // List-centric tests explicitly switch from the Canvas default.
});
test.afterEach(() => { expect(errors).toEqual([]); });

// Test-only data seeding in real IndexedDB, in a fresh nonpersistent Edge context.
// No production adapter, worker, policy, or live workspace is replaced.
async function seed(page: Page, workspace: unknown) {
  await page.evaluate(async data => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('state', 'readwrite');
        tx.objectStore('state').put(data, 'workspace');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, workspace);
  await page.reload();
  if (Object.keys((workspace as { boards?: Record<string, unknown> }).boards ?? {}).length) {
    await selectList(page);
  }
}
async function selectList(page: Page) {
  // Reload resolves before the asynchronous IndexedDB workspace read in some
  // Edge runs. Do not sample mobile-navigation visibility until ready.
  await expect(page.locator('.board-counts')).toBeVisible();
  const openNavigation = page.getByRole('button', { name: 'Open navigation' });
  // At narrow widths the navigation is display:none until its button opens it.
  // Role locators exclude hidden navigation, so open first, then locate it.
  if (await openNavigation.isVisible()) await openNavigation.click();
  const navigation = page.getByRole('navigation', { name: 'Board views' });
  await expect(navigation).toBeVisible();
  const list = navigation.getByRole('button', { name: /^List / });
  await expect(list).toBeVisible();
  await list.click();
}
async function persisted(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const request = db.transaction('state', 'readonly').objectStore('state').get('workspace');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
}
const row = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`);
const selectNode = (page: Page, id: string) => row(page, id).getByRole('button');
const details = (page: Page) => page.getByRole('complementary', { name: 'Details', exact: true });
const nav = (page: Page, name: string) => page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: new RegExp('^' + name) });
async function unchanged(page: Page, workspace: unknown) {
  expect(await persisted(page)).toEqual(workspace);
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test('production origin, board counts/identity, nested List/tree and inert labels', async ({ page }, info) => {
  expect(page.url()).toBe('http://127.0.0.1:4311/');
  await expect(page).toHaveTitle('Hierarchy Board');
  await expect(page.locator('.connection-status')).toHaveText('Connected: browser');
  await expect(page.locator('vite-error-overlay')).toHaveCount(0);
  const workspace = readWorkspace();
  await seed(page, workspace);
  await expect(page.getByRole('heading', { name: fixture.board.name, exact: true })).toBeVisible();
  await expect(page.locator('.board-identity')).toContainText(fixture.board.id);
  await expect(page.locator('.board-counts')).toHaveText('3 items · 3 categories · 1 unsorted · Revision 3');
  expect(await page.locator('[data-node-id]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-node-id'))))
    .toEqual(['planning', 'nested', 'alpha', 'beta', 'delivery', 'loose']);
  await expect(row(page, 'alpha')).toHaveAttribute('data-depth', '2');
  await expect(selectNode(page, 'alpha')).toHaveAccessibleName(/Level 3\. Path: Planning \/ Nested \/ Same label\./);
  await expect(row(page, 'alpha').getByRole('cell').last()).toContainText('nested');
  await expect(page.locator('[data-category-id="planning"] > ul > [data-category-id="nested"]')).toBeVisible();
  await expect(page.locator('[data-category-id="planning"] > button')).toContainText('2 items');
  await expect(page.locator('[data-inventory-id="loose"]')).toContainText(fixture.board.nodes[5]!.label);
  await selectNode(page, 'loose').click();
  await expect(details(page)).toContainText(fixture.board.nodes[5]!.label);
  await expect(page.locator('img')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('list-desktop.png'), fullPage: true });
  await unchanged(page, workspace);
});

test('search/filter, hidden selection, no results, category and unsorted navigation', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await selectNode(page, 'alpha').click();
  await page.getByRole('searchbox').fill('  SAME LABEL  ');
  await expect(page.locator('[data-node-id]')).toHaveCount(2);
  await page.getByLabel('Filter', { exact: true }).selectOption('container');
  await expect(page.getByText('No matching items or categories', { exact: true })).toBeVisible();
  await expect(page.locator('.selection-status')).toContainText('1 selected · 1 hidden by filters');
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await expect(selectNode(page, 'alpha')).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Filter', { exact: true }).selectOption('unsorted');
  await expect(page.locator('[data-node-id]')).toHaveCount(1);
  await expect(row(page, 'loose')).toBeVisible();
  await page.getByRole('searchbox').fill('missing');
  await expect(page.getByText('No matching unsorted items.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Clear filters' }).click();
  await page.locator('[data-category-id="nested"] > button').click();
  await expect(details(page).locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', 'nested');
  await page.locator('[data-inventory-id="loose"] > button').click();
  await expect(selectNode(page, 'loose')).toHaveAttribute('aria-pressed', 'true');
  await nav(page, 'History').click();
  await page.keyboard.press('/');
  await expect(page.getByRole('searchbox')).toBeFocused();
  await page.getByRole('searchbox').fill('Same');
  await page.keyboard.press('/');
  await expect(page.getByRole('searchbox')).toHaveValue('Same/');
  await unchanged(page, workspace);
});

test('duplicate-label IDs, additive pointer and keyboard selection, details close/focus', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await selectNode(page, 'alpha').click();
  await expect(details(page).locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', 'alpha');
  await expect(selectNode(page, 'beta')).toHaveAttribute('aria-pressed', 'false');
  await selectNode(page, 'beta').click({ modifiers: ['Shift'] });
  await expect(details(page).getByRole('heading', { name: '2 nodes selected' })).toBeVisible();
  await details(page).getByText('Advanced selection IDs', { exact: true }).click();
  await expect(details(page).locator('.selection-list code')).toHaveText(['alpha', 'beta']);
  await details(page).getByRole('button', { name: 'Inspect Same label, ID beta' }).click();
  await expect(selectNode(page, 'alpha')).toHaveAttribute('aria-pressed', 'false');
  await details(page).getByText('Advanced details', { exact: true }).click();
  await expect(details(page).getByLabel('Node metadata')).toContainText('"source": "beta"');
  await selectNode(page, 'alpha').focus();
  await page.keyboard.press('Shift+Enter');
  await expect(page.locator('.selection-status')).toContainText('2 selected');
  await selectNode(page, 'loose').focus();
  await page.keyboard.press('Shift+Space');
  await expect(page.locator('.selection-status')).toContainText('3 selected');
  await selectNode(page, 'beta').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.selection-status')).toContainText('1 selected');
  await page.getByRole('button', { name: 'Close details', exact: true }).click();
  await expect(details(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show details' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(details(page).locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', 'beta');
  await page.getByRole('button', { name: 'Clear selection', exact: true }).click();
  await expect(details(page)).toHaveCount(0);
  await unchanged(page, workspace);
});

test('notes, tags, metadata and actual service-preserved merge origins', async ({ page }, info) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await selectNode(page, 'alpha').click();
  await expect(details(page)).toContainText('Fixture notes');
  await expect(details(page).locator('.tags')).toContainText('fixture');
  await details(page).getByText('Advanced details', { exact: true }).click();
  await expect(details(page).getByLabel('Node metadata')).toHaveText(JSON.stringify({ source: 'alpha' }, null, 2));
  await expect(details(page).locator('.detail-path')).toHaveText('Planning / Nested / Same label');
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await selectList(page);
  await expect(page.locator('.selection-status')).toContainText('0 selected');
  await selectNode(page, 'delivery').click();
  const target = workspace.boards['board-second']!.board.nodes.find((node: { id: string }) => node.id === 'delivery');
  await details(page).getByText('Advanced details', { exact: true }).click();
  await expect(details(page).getByLabel('Merged origins', { exact: true })).toHaveText(JSON.stringify(target!.origins, null, 2));
  await expect(details(page).getByLabel('Merged origins', { exact: true })).toContainText('Origin notes <b>inert</b>');
  await expect(details(page).locator('b')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('merge-origins.png'), fullPage: true });
  await unchanged(page, workspace);
});

test('history is newest first with retained counts, refresh preserves navigation, no raw patches', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await nav(page, 'History').click();
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible();
  await expect(page.getByText('1 reversible changes · 1 available to redo', { exact: true })).toBeVisible();
  const history = page.getByRole('list', { name: 'Board history' });
  await expect(history.getByRole('heading')).toHaveText([...workspace.boards['board-parity']!.history].reverse().map(entry => entry.summary));
  await expect(history.getByRole('listitem').first()).toContainText('Revision 3');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  await expect(page.locator('body')).not.toContainText('HIDDEN_');
  await page.getByRole('button', { name: 'Refresh boards' }).click();
  await expect(page.locator('.connection-status')).toHaveText('Connected: browser');
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible();
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await nav(page, 'History').click();
  await expect(page.getByText('1 reversible changes · 0 available to redo', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Board history' }).getByRole('listitem')).toHaveCount(1);
  await unchanged(page, workspace);
});

test('proposal summaries stay scoped and free of exact operations and transport bodies until review', async ({ page }, info) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await nav(page, 'Change requests').click();
  const requests = page.getByRole('list', { name: 'Board change requests' });
  await expect(requests.getByRole('listitem')).toHaveCount(4);
  for (const status of ['Pending', 'Stale', 'Rejected', 'Committed']) await expect(requests.getByText(status, { exact: true })).toBeVisible();
  await expect(page.getByText('1 pending · 4 total', { exact: true })).toBeVisible();
  await expect(requests).toContainText('Agent · Based on revision 3');
  await expect(requests).toContainText('Committed revision 1');
  await expect(page.locator('body')).not.toContainText('HIDDEN_');
  await expect(page.getByRole('button', { name: /accept|reject|approve|commit|agent access|duplicate/i })).toHaveCount(0);
  // Import is a workspace entry point. It does not add any proposal-resolution
  // authority to this summary view; approval still requires an exact preview.
  await expect(page.getByRole('button', { name: 'Import JSON', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Review proposal ID / })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath('request-statuses.png'), fullPage: true });
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await nav(page, 'Change requests').click();
  // The synthetic second-board merge now uses real saved-owner review, not a direct commit.
  await expect(page.getByText('0 pending · 1 total', { exact: true })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Board change requests' }).getByRole('listitem')).toHaveCount(1);
  await unchanged(page, workspace);
});

test('duplicate board names are identifiable; switching resets selection/filter; empty states', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  const options = page.getByLabel('Board', { exact: true }).locator('option');
  await expect(options).toHaveText(['Parity fixture · board-parity', 'Parity fixture · board-second', 'Empty board']);
  await selectNode(page, 'alpha').click();
  await page.getByRole('searchbox').fill('Same label');
  await page.getByLabel('Filter', { exact: true }).selectOption('item');
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await selectList(page);
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await expect(page.getByLabel('Filter', { exact: true })).toHaveValue('all');
  await expect(page.locator('.selection-status')).toContainText('0 selected');
  await page.getByRole('button', { name: 'Refresh boards' }).click();
  await expect(page.locator('.connection-status')).toHaveText('Connected: browser');
  await expect(page.getByLabel('Board', { exact: true })).toHaveValue('board-second');
  await page.getByLabel('Board', { exact: true }).selectOption('board-empty');
  // Board switching intentionally restores the canvas-first view. Verify that
  // empty-state guidance, then switch to List for its accessible empty message.
  await expect(nav(page, 'Canvas')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.canvas-empty')).toContainText('Create a category to start the canvas.');
  await selectList(page);
  await expect(page.getByText('This board is empty', { exact: true })).toBeVisible();
  await nav(page, 'History').click();
  await expect(page.getByText('No history yet', { exact: true })).toBeVisible();
  await nav(page, 'Change requests').click();
  await expect(page.getByText('No change requests yet', { exact: true })).toBeVisible();
  await unchanged(page, workspace);
});

test('System/Light/Dark tokens, refresh/reload and persisted appearance preserve workspace', async ({ page }, info) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  const preferences = await page.evaluate(() => ({ ...localStorage }));
  await selectNode(page, 'alpha').click();
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(16, 18, 22)');
  await page.screenshot({ path: info.outputPath('react-dark.png'), fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel('Appearance', { exact: true }).selectOption('light');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(246, 247, 249)');
  await page.screenshot({ path: info.outputPath('react-light.png'), fullPage: true });
  await page.getByLabel('Appearance', { exact: true }).selectOption('system');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.getByRole('button', { name: 'Refresh boards' }).click();
  await expect(page.locator('.connection-status')).toHaveText('Connected: browser');
  await expect(selectNode(page, 'alpha')).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await selectList(page);
  await expect(page.locator('[data-node-id]')).toHaveCount(6);
  await expect(page.getByLabel('Appearance', { exact: true })).toHaveValue('system');
  expect(await page.evaluate(() => ({ ...localStorage }))).toEqual({
    ...preferences, 'hb:theme': JSON.stringify('system'),
  });
  await unchanged(page, workspace);
});

test('legacy appearance preference survives reload without changing the workspace', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await page.evaluate(() => localStorage.setItem('hb:theme', JSON.stringify('dark')));
  await page.reload();
  await selectList(page);
  await expect(page.getByLabel('Appearance', { exact: true })).toHaveValue('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByLabel('Appearance', { exact: true }).selectOption('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => localStorage.getItem('hb:theme'))).toBe('"light"');
  await page.reload();
  await selectList(page);
  await expect(page.getByLabel('Appearance', { exact: true })).toHaveValue('light');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await unchanged(page, workspace);
});

test('invalid appearance preference safely falls back to System', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  for (const raw of ['{', '"sepia"', 'null', '{}']) {
    await page.evaluate(value => localStorage.setItem('hb:theme', value), raw);
    await page.reload();
    await selectList(page);
    await expect(page.getByLabel('Appearance', { exact: true })).toHaveValue('system');
  }
  await unchanged(page, workspace);
});

test('denied appearance preference storage never prevents theme changes or board reads', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await page.addInitScript(() => {
    const read = Storage.prototype.getItem;
    const write = Storage.prototype.setItem;
    Storage.prototype.getItem = function (key: string) {
      if (key === 'hb:theme') throw new DOMException('Synthetic theme storage denial', 'SecurityError');
      return read.call(this, key);
    };
    Storage.prototype.setItem = function (key: string, value: string) {
      if (key === 'hb:theme') throw new DOMException('Synthetic theme storage denial', 'SecurityError');
      return write.call(this, key, value);
    };
  });
  await page.reload();
  await selectList(page);
  await expect(page.getByLabel('Appearance', { exact: true })).toHaveValue('system');
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await selectList(page);
  await expect(page.getByLabel('Appearance', { exact: true })).toHaveValue('system');
  await unchanged(page, workspace);
});

test('narrow navigation, selection, inspector, history and requests without horizontal overflow', async ({ page }, info) => {
  const workspace = readWorkspace();
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, workspace);
  await expect(page.getByRole('complementary', { name: 'Workspace navigation' })).toBeHidden();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.getByRole('button', { name: 'Close navigation' })).toHaveAttribute('aria-expanded', 'true');
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await expect(page.getByRole('complementary', { name: 'Workspace navigation' })).toBeHidden();
  await selectList(page);
  await page.getByRole('searchbox').fill('Delivery');
  await selectNode(page, 'delivery').click();
  await details(page).getByText('Advanced details', { exact: true }).click();
  await expect(details(page).getByLabel('Merged origins', { exact: true })).toBeVisible();
  await noOverflow(page);
  await page.screenshot({ path: info.outputPath('react-mobile.png'), fullPage: true });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await nav(page, 'History').click();
  await expect(page.getByRole('heading', { name: 'History', exact: true })).toBeVisible();
  await expect(page.getByRole('main')).toBeFocused();
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await page.getByLabel('Board', { exact: true }).selectOption('board-parity');
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await nav(page, 'Change requests').click();
  await expect(page.getByRole('list', { name: 'Board change requests' })).toBeVisible();
  for (const width of [320, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await noOverflow(page);
    await page.getByRole('button', { name: 'Open navigation' }).click();
    await nav(page, 'List').click();
    await selectNode(page, 'alpha').click();
    await noOverflow(page);
  }
  await unchanged(page, workspace);
});

test('empty workspace is explicit', async ({ page }) => {
  const workspace = { version: 1, sequence: 0, boards: {}, proposals: [] };
  await seed(page, workspace);
  await expect(page.getByText('No boards available', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Board', { exact: true })).toHaveCount(0);
  await unchanged(page, workspace);
});

test('unauthorized connected mode fails closed without using existing browser fixture', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.reload();
  await expect(page.getByText('Workspace unavailable', { exact: true })).toBeVisible();
  await expect(page.locator('[data-node-id]')).toHaveCount(0);
  await expect(page.locator('.connection-status')).toHaveCount(0);
  await unchanged(page, workspace);
});

for (const failedMethod of ['listBoards', 'getBoard', 'listProposals']) {
  test(`connected ${failedMethod} failure removes stale content and keeps error details private`, async ({ page }) => {
    const workspace = readWorkspace();
    await seed(page, workspace);
    let failing = false;
    const methods: string[] = [];
    await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
    await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-test-only'));
    await page.route('**/ui/rpc', async route => {
      const { method, payload } = route.request().postDataJSON() as { method: string; payload: object };
      methods.push(method);
      const json = failing && method === failedMethod ? { error: { code: 'PRIVATE_CODE', message: 'HIDDEN_TRANSPORT', details: 'HIDDEN_DETAILS' } } :
        { result: method === 'runtimeInfo' ? { mode: 'connected' } : dispatch(workspace, method, payload).result };
      await route.fulfill({ json });
    });
    await page.reload();
    await expect(page.locator('.connection-status')).toHaveText('Connected: connected');
    await expect(page.getByRole('heading', { name: fixture.board.name, exact: true })).toBeVisible();
    failing = true;
    await page.getByRole('button', { name: 'Refresh boards' }).click();
    await expect(page.getByText('Workspace unavailable', { exact: true })).toBeVisible();
    await expect(page.locator('[data-node-id], [data-inspected-id]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: fixture.board.name, exact: true })).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('HIDDEN_');
    await expect(page.locator('body')).not.toContainText('PRIVATE_CODE');
    expect(methods.every(method => ['runtimeInfo', 'listBoards', 'getBoard', 'listProposals'].includes(method))).toBe(true);
    await unchanged(page, workspace);
  });
}

test('late connected refresh cannot replace the newly selected board', async ({ page }) => {
  const workspace = readWorkspace();
  await seed(page, workspace);
  let hold = false;
  let release!: () => void;
  let observed!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { observed = resolve; });
  const methods: string[] = [];
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-test-only'));
  await page.route('**/ui/rpc', async route => {
    const { method, payload } = route.request().postDataJSON() as { method: string; payload: { boardId?: string } };
    methods.push(method);
    if (hold && method === 'getBoard' && payload.boardId === 'board-parity') {
      observed();
      await held;
    }
    await route.fulfill({ json: { result: method === 'runtimeInfo' ? { mode: 'connected' } : dispatch(workspace, method, payload).result } });
  });
  await page.reload();
  await expect(page.locator('.connection-status')).toHaveText('Connected: connected');
  hold = true;
  await page.getByRole('button', { name: 'Refresh boards' }).click();
  await requested;
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await selectList(page);
  await expect(page.locator('.board-identity')).toContainText('board-second');
  release();
  // A subsequent successful refresh is an explicit synchronization point.
  await page.getByRole('button', { name: 'Refresh boards' }).click();
  await expect(page.locator('.connection-status')).toHaveText('Connected: connected');
  await expect(page.getByLabel('Board', { exact: true })).toHaveValue('board-second');
  await expect(page.locator('[data-node-id]')).toHaveCount(5);
  expect(methods.every(method => ['runtimeInfo', 'listBoards', 'getBoard', 'listProposals'].includes(method))).toBe(true);
  await unchanged(page, workspace);
});

test('deep category navigation and long IDs/content fit a narrow workspace', async ({ page }) => {
  const workspace = readWorkspace();
  const board = workspace.boards['board-parity']!.board;
  let parent = 'planning';
  for (let depth = 1; depth <= 30; depth++) {
    const id = 'deep-' + depth;
    board.nodes.push({ id, parentId: parent, kind: 'container', label: 'Nested category ' + depth, data: {} });
    board.layout[id] = { x: 0, y: 0, width: 280, height: 110 };
    parent = id;
  }
  const id = 'long-' + 'x'.repeat(170);
  board.nodes.push({ id, parentId: parent, kind: 'item', label: 'L'.repeat(240),
    notes: '<script>inert notes</script>', tags: ['t'.repeat(80)], data: { long: 'value'.repeat(160) } });
  board.layout[id] = { x: 0, y: 0 };
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, workspace);
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await noOverflow(page);
  await page.locator('[data-category-id="deep-30"] > button').click();
  await expect(details(page).locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', 'deep-30');
  await selectNode(page, id).click();
  await expect(selectNode(page, id)).toHaveAccessibleName(/Level 32\./);
  await expect(details(page)).toContainText('<script>inert notes</script>');
  await noOverflow(page);
  await unchanged(page, workspace);
});

