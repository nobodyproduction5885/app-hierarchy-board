import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readWorkspace } from '../fixtures/react-workspace.mjs';

type Fixture = ReturnType<typeof readWorkspace>;
const boardId = 'board-parity';
const record = (state: Fixture) => state.boards[boardId]!;
const explorer = (page: Page) => page.getByRole('complementary', { name: 'Workspace navigation' });
const views = (page: Page) => page.getByRole('navigation', { name: 'Board views' });

async function storage(page: Page, state?: Fixture): Promise<Fixture> {
  // Keep the Playwright serialization boundary shallow: workspace history and
  // operations carry deeply recursive types, but the saved fixture shape stays typed.
  return await page.evaluate(async (value: unknown) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction('state', value ? 'readwrite' : 'readonly');
        const request = value ? tx.objectStore('state').put(value, 'workspace') : tx.objectStore('state').get('workspace');
        tx.oncomplete = () => resolve(value ?? request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, state as unknown) as Fixture;
}

async function ready(page: Page, revision: number) {
  await expect(page.locator('.board-counts')).toContainText(`Revision ${revision}`);
  await expect(page.getByRole('button', { name: 'Refresh boards', exact: true })).toBeEnabled();
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await storage(page, readWorkspace());
  await page.reload();
  await ready(page, 3);
});

test('category creation stays top level while explicit subcategory creation nests', async ({ page }) => {
  await explorer(page).getByRole('button', { name: 'Planning, Category, ID planning', exact: true }).click();
  await page.getByRole('button', { name: 'Create category', exact: true }).click();
  let form = page.getByRole('form', { name: 'Create category' });
  await expect(form.locator('.creation-destination')).toContainText('Parent category: Top level');
  await form.getByLabel('Name', { exact: true }).fill('Top-level peer');
  await form.getByLabel('Name', { exact: true }).press('Enter');
  await ready(page, 4);
  const afterTop = await storage(page);
  expect(record(afterTop).board.nodes.find(node => node.label === 'Top-level peer')?.parentId).toBeNull();
  await explorer(page).getByRole('button', { name: 'Planning, Category, ID planning', exact: true }).click();
  await page.getByRole('button', { name: 'Create subcategory', exact: true }).click();
  form = page.getByRole('form', { name: 'Create category' });
  await expect(form.locator('.creation-destination')).toContainText('Parent category: Planning');
  await form.getByLabel('Name', { exact: true }).fill('Nested peer');
  await form.getByLabel('Name', { exact: true }).press('Enter');
  await ready(page, 5);
  const after = await storage(page);
  expect(record(after).board.nodes.find(node => node.label === 'Nested peer')?.parentId).toBe('planning');
  expect(record(after).undo).toHaveLength(record(afterTop).undo.length + 1);
  expect(after.boards['board-second']).toEqual(afterTop.boards['board-second']);
});

test('creating in a collapsed searched category expands its ancestry, selects it and Undo removes only it', async ({ page }) => {
  const before = await storage(page);
  const navigation = explorer(page);
  await navigation.getByRole('button', { name: 'Planning, Category, ID planning', exact: true }).click();
  await navigation.getByRole('button', { name: 'Collapse Planning in Explorer', exact: true }).click();
  await page.getByLabel('Search items and categories', { exact: true }).fill('Planning');
  await page.getByRole('button', { name: 'Create item', exact: true }).click();
  const form = page.getByRole('form', { name: 'Create item' });
  await expect(form.locator('.creation-destination')).toContainText('Category: Planning');
  await expect(form.getByLabel('Category', { exact: true })).toBeHidden();
  await form.getByLabel('Name', { exact: true }).fill('Find this after save');
  await form.getByLabel('Name', { exact: true }).press('Enter');
  await ready(page, 4);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Search items and categories', { exact: true })).toHaveValue('');
  const after = await storage(page);
  const node = record(after).board.nodes.find(value => value.label === 'Find this after save')!;
  expect(node.parentId).toBe('planning');
  await expect(navigation.locator(`[data-tree-item-id="${node.id}"] > button`)).toBeVisible();
  await expect(navigation.locator(`[data-tree-item-id="${node.id}"] > button`)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', node.id);
  expect(after.sequence).toBe(before.sequence + 1);
  expect(record(after).undo).toHaveLength(record(before).undo.length + 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await ready(page, 5);
  expect(record(await storage(page)).board.nodes).toEqual(record(before).board.nodes);
});

test('an Unsorted item is selected and listed in Explorer after name-only creation', async ({ page }) => {
  const before = await storage(page);
  await page.getByRole('button', { name: 'Create item', exact: true }).click();
  const form = page.getByRole('form', { name: 'Create item' });
  await expect(form.locator('.creation-destination')).toContainText('Category: Unsorted');
  await expect(form.locator('.creation-destination')).toContainText('find this item in Unsorted');
  await form.getByLabel('Name', { exact: true }).fill('New root item');
  await form.getByLabel('Name', { exact: true }).press('Enter');
  await ready(page, 4);
  const after = await storage(page);
  const node = record(after).board.nodes.find(value => value.label === 'New root item')!;
  expect(node.parentId).toBeNull();
  await expect(explorer(page).locator(`[data-inventory-id="${node.id}"] > button`)).toBeVisible();
  await expect(explorer(page).locator(`[data-inventory-id="${node.id}"] > button`)).toHaveAttribute('aria-pressed', 'true');
  expect(after.sequence).toBe(before.sequence + 1);
});

test('Close and Escape dismiss an unsaved name without changing the workspace', async ({ page }) => {
  const before = await storage(page);
  for (const close of ['button', 'escape']) {
    await page.getByRole('button', { name: 'Create item', exact: true }).click();
    const form = page.getByRole('form', { name: 'Create item' });
    await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
    await form.getByLabel('Name', { exact: true }).fill('Unsaved');
    if (close === 'button') await page.getByRole('button', { name: 'Close Create item', exact: true }).click();
    else await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create item', exact: true })).toBeFocused();
    expect(await storage(page)).toEqual(before);
  }
});

test('clicking a detail tag searches names and tags without modifying saved data', async ({ page }) => {
  const before = await storage(page);
  await explorer(page).getByRole('button', { name: 'Same label, Item, ID alpha', exact: true }).click();
  await page.getByRole('button', { name: 'Search for tag fixture', exact: true }).click();
  await expect(page.getByLabel('Search items and categories', { exact: true })).toHaveValue('fixture');
  await expect(explorer(page).locator('[data-tree-item-id="alpha"]')).toBeVisible();
  await expect(explorer(page).locator('[data-tree-item-id="beta"]')).toHaveCount(0);
  await views(page).getByRole('button', { name: /^List / }).click();
  await expect(page.locator('[data-node-id="alpha"]')).toBeVisible();
  await expect(page.locator('[data-node-id="beta"]')).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
});

test('Create and add another saves two item pills in one category with distinct undoable commits', async ({ page }) => {
  const before = await storage(page);
  await explorer(page).getByRole('button', { name: 'Planning, Category, ID planning', exact: true }).click();
  await page.getByRole('button', { name: 'Create item', exact: true }).click();

  let form = page.getByRole('form', { name: 'Create item' });
  await expect(form.locator('.creation-destination')).toContainText('Category: Planning');
  await form.getByLabel('Name', { exact: true }).fill('First quick item');
  await form.getByRole('button', { name: 'Create and add another', exact: true }).click();
  await ready(page, 4);

  form = page.getByRole('form', { name: 'Create item' });
  await expect(form).toBeVisible();
  await expect(form.locator('.creation-destination')).toContainText('Category: Planning');
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('');
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
  const halfway = await storage(page);
  expect(halfway.sequence).toBe(before.sequence + 1);
  expect(record(halfway).board.nodes.filter(node => node.label === 'First quick item')).toHaveLength(1);

  await form.getByLabel('Name', { exact: true }).fill('Second quick item');
  await form.getByLabel('Name', { exact: true }).press('Enter');
  await ready(page, 5);
  await expect(page.getByRole('form', { name: 'Create item' })).toHaveCount(0);

  const after = await storage(page);
  const made = record(after).board.nodes.filter(node =>
    node.label === 'First quick item' || node.label === 'Second quick item');
  expect(made).toHaveLength(2);
  expect(made.map(node => node.parentId)).toEqual(['planning', 'planning']);
  expect(new Set(made.map(node => node.id)).size).toBe(2);
  expect(record(after).undo).toHaveLength(record(before).undo.length + 2);

  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await ready(page, 6);
  const undone = record(await storage(page)).board.nodes;
  expect(undone.some(node => node.label === 'First quick item')).toBe(true);
  expect(undone.some(node => node.label === 'Second quick item')).toBe(false);
});

test('repeat category creation keeps root destination and Escape discards only the unfinished draft', async ({ page }) => {
  const before = await storage(page);
  await page.getByRole('button', { name: 'Create category', exact: true }).click();
  let form = page.getByRole('form', { name: 'Create category' });
  await form.getByLabel('Name', { exact: true }).fill('First quick category');
  await form.getByRole('button', { name: 'Create and add another', exact: true }).click();
  await ready(page, 4);

  form = page.getByRole('form', { name: 'Create category' });
  await expect(form.locator('.creation-destination')).toContainText('Parent category: Top level');
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('');
  await expect(form.getByLabel('Name', { exact: true })).toBeFocused();
  await form.getByLabel('Name', { exact: true }).fill('Do not create me');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const after = await storage(page);
  expect(after.sequence).toBe(before.sequence + 1);
  expect(record(after).board.nodes.filter(node => node.label === 'First quick category' &&
    node.parentId === null && node.kind === 'container')).toHaveLength(1);
  expect(record(after).board.nodes.some(node => node.label === 'Do not create me')).toBe(false);
});

test('Copy board JSON uses the exact export document without changing saved data or revealing workspace authority', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const before = await storage(page);
  await page.locator('.board-action-menu summary').click();
  await page.locator('.board-action-menu').getByRole('button', { name: 'Copy board JSON', exact: true }).click();
  await expect(page.getByText('Board JSON copied. Paste it into your notes or ChatGPT.', { exact: true })).toBeVisible();

  const copied = await page.evaluate(() => navigator.clipboard.readText());
  const document = JSON.parse(copied);
  expect(document).toEqual(record(before).board);
  expect(document.proposals).toBeUndefined();
  expect(document.history).toBeUndefined();
  expect(document.undo).toBeUndefined();
  expect(document.agentAccess).toBeUndefined();
  expect(await storage(page)).toEqual(before);
});
