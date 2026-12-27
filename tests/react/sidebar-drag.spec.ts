import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openBoardTools } from './board-tools';
import { readWorkspace } from '../fixtures/react-workspace.mjs';

type Fixture = ReturnType<typeof readWorkspace>;
const boardId = 'board-parity';
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const canvas = (page: Page) => page.locator('.react-canvas');
const node = (page: Page, id: string) => canvas(page).locator(`[data-canvas-node-id="${id}"]`);
const target = (page: Page, id: string) => node(page, id).locator(`[data-drag-handle="${id}"]`);
const explorer = (page: Page, id: string) => page.locator(`[data-category-id="${id}"] > .node-button, [data-tree-item-id="${id}"] > .node-button, [data-inventory-id="${id}"] > .node-button`);
const review = (page: Page) => page.getByRole('region', { name: 'Proposal review', exact: true });
const choice = (page: Page) => page.getByRole('region', { name: 'Nest or merge', exact: true });
async function storage(page: Page, value?: Fixture): Promise<Fixture> {
  // Avoid recursively inferring the full service fixture through Playwright's
  // generic evaluate/serialization types; it is test-only IndexedDB data.
  return await page.evaluate(async data => {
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
  }, value as unknown) as Fixture;
}
async function ready(page: Page, revision = 3) {
  await expect(page.locator('.board-counts')).toContainText(`Revision ${revision}`);
  await expect(button(page, 'Refresh boards')).toBeEnabled();
}
async function dragToCategory(page: Page, id: string, categoryId: string) {
  const source = explorer(page, id);
  const destination = target(page, categoryId);
  await expect(source).toHaveAttribute('draggable', 'true');
  await source.dragTo(destination, {
    sourcePosition: { x: 22, y: 18 },
    targetPosition: { x: 42, y: 28 },
  });
}
async function dragToBlankCanvas(page: Page, id: string) {
  await canvas(page).scrollIntoViewIfNeeded();
  const box = await canvas(page).boundingBox();
  expect(box).not.toBeNull();
  await explorer(page, id).dragTo(canvas(page), {
    sourcePosition: { x: 22, y: 18 },
    targetPosition: { x: box!.width - 14, y: box!.height - 14 },
  });
}
let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') errors.push(message.text());
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await storage(page, readWorkspace());
  await page.reload();
  await ready(page);
  await expect(canvas(page)).toBeVisible();
  await button(page, 'Fit board').click();
});
test.afterEach(() => { expect(errors).toEqual([]); });

test('Unsorted Explorer item can be dropped into a category but is not committed until owner approval', async ({ page }) => {
  const before = await storage(page);
  await dragToCategory(page, 'loose', 'delivery');
  await expect(review(page)).toBeVisible();
  await ready(page);
  const proposal = (await storage(page)).proposals.find(p => !before.proposals.some(old => old.id === p.id))!;
  expect(proposal).toMatchObject({ boardId, baseRevision: 3, actor: 'human', status: 'pending',
    operation: { type: 'move', ids: ['loose'], parentId: 'delivery', positions: { loose: { x: expect.any(Number), y: expect.any(Number) } } } });
  expect((await storage(page)).boards).toEqual(before.boards);
  await button(page, 'Approve change').click();
  await ready(page, 4);
  const after = await storage(page);
  expect(after.boards[boardId]!.board.nodes.find(n => n.id === 'loose')!.parentId).toBe('delivery');
  expect(after.boards[boardId]!.undo).toHaveLength(before.boards[boardId]!.undo.length + 1);
  await button(page, 'Undo').click();
  await ready(page, 5);
  expect((await storage(page)).boards[boardId]!.board.nodes.find(n => n.id === 'loose')!.parentId).toBeNull();
});

test('categorized Explorer items drag within the same parent as one undoable position change', async ({ page }) => {
  const before = await storage(page);
  await expect(explorer(page, 'beta')).toBeVisible();
  await dragToCategory(page, 'beta', 'planning');
  await ready(page, 4);
  const after = await storage(page);
  expect(after.proposals).toEqual(before.proposals.map(p =>
    p.boardId === boardId && p.status === 'pending' ? { ...p, status: 'stale' } : p));
  expect(after.boards[boardId]!.board.nodes).toEqual(before.boards[boardId]!.board.nodes);
  expect(after.boards[boardId]!.board.layout.beta).not.toEqual(before.boards[boardId]!.board.layout.beta);
  expect(after.boards[boardId]!.history.at(-1)?.kind).toBe('commit');
  await button(page, 'Undo').click();
  await ready(page, 5);
  expect((await storage(page)).boards[boardId]!.board.layout.beta).toEqual(before.boards[boardId]!.board.layout.beta);
});

test('nested category drag offers Nest versus Merge and keeps descendants until approved', async ({ page }) => {
  const before = await storage(page);
  await dragToCategory(page, 'planning', 'delivery');
  await expect(choice(page)).toBeVisible();
  expect((await storage(page)).boards).toEqual(before.boards);
  await choice(page).getByRole('button', { name: 'Nest', exact: true }).click();
  await expect(review(page)).toBeVisible();
  const proposal = (await storage(page)).proposals.find(p => !before.proposals.some(old => old.id === p.id))!;
  expect(proposal).toMatchObject({ operation: { type: 'move', ids: ['planning'], parentId: 'delivery' } });
  await button(page, 'Approve change').click();
  await ready(page, 4);
  const nodes = (await storage(page)).boards[boardId]!.board.nodes;
  expect(nodes.find(n => n.id === 'planning')!.parentId).toBe('delivery');
  expect(nodes.find(n => n.id === 'nested')!.parentId).toBe('planning');
  expect(nodes.find(n => n.id === 'alpha')!.parentId).toBe('nested');
  await button(page, 'Undo').click();
  await ready(page, 5);
  expect((await storage(page)).boards[boardId]!.board.nodes).toEqual(before.boards[boardId]!.board.nodes);
});

test('sidebar drag rejects self/descendant targets and an invisible Unsorted root drop', async ({ page }) => {
  const before = await storage(page);
  await dragToCategory(page, 'planning', 'nested');
  await expect(choice(page)).toHaveCount(0);
  await expect(review(page)).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
  await dragToBlankCanvas(page, 'loose');
  await expect(review(page)).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
});

test('an external drag payload without an in-app source never mutates a board', async ({ page }) => {
  const before = await storage(page);
  await canvas(page).evaluate(element => {
    const data = new DataTransfer();
    data.setData('application/x-nobodyworld-hierarchy-node', 'local');
    element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data }));
    element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
  });
  await expect(review(page)).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
});

test('Explorer collapse/search are local-only and preserve categorized item identities', async ({ page }) => {
  const before = await storage(page);
  await expect(explorer(page, 'alpha')).toBeVisible();
  await button(page, 'Collapse Nested in Explorer').click();
  await expect(explorer(page, 'alpha')).toHaveCount(0);
  await expect(node(page, 'alpha')).toBeVisible();
  await button(page, 'Expand Nested in Explorer').click();
  await expect(explorer(page, 'alpha')).toBeVisible();
  await page.getByRole('searchbox').fill('Same label');
  await expect(explorer(page, 'alpha')).toBeVisible();
  await expect(explorer(page, 'beta')).toBeVisible();
  await expect(explorer(page, 'delivery')).toHaveCount(0);
  await page.getByRole('searchbox').fill('');
  expect(await storage(page)).toEqual(before);
});

test('keyboard-only Move selected nodes remains a reviewable destination-picker alternative', async ({ page }) => {
  const before = await storage(page);
  await explorer(page, 'loose').focus();
  await page.keyboard.press('Enter');
  await expect(explorer(page, 'loose')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Move selected nodes').click();
  const form = page.getByRole('form', { name: 'Move selected nodes' });
  await form.getByLabel('Move to', { exact: true }).selectOption('delivery');
  await form.getByRole('button', { name: 'Create proposal' }).click();
  await expect(review(page)).toBeVisible();
  const pending = await storage(page);
  expect(pending.boards).toEqual(before.boards);
  expect(pending.proposals).toHaveLength(before.proposals.length + 1);
});

test('source release off canvas clears drag state without creating a proposal', async ({ page }) => {
  const before = await storage(page);
  await explorer(page, 'loose').dragTo(page.locator('.app-header'));
  await expect(review(page)).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
  // A second normal attempt still works: no stale drag session survives.
  await dragToCategory(page, 'loose', 'delivery');
  await expect(review(page)).toBeVisible();
});

test('stale sidebar drag is rejected by shared revision authority without replay', async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto('/');
  await ready(other);
  await openBoardTools(other);
  await button(other, 'Rename board').click();
  await other.getByLabel('Board name', { exact: true }).fill('Concurrent board rename');
  await button(other, 'Save board name').click();
  await ready(other, 4);
  const concurrent = await storage(other);
  await dragToCategory(page, 'loose', 'delivery');
  await ready(page, 4);
  expect((await storage(page)).boards).toEqual(concurrent.boards);
  expect((await storage(page)).proposals).toEqual(concurrent.proposals);
  await expect(review(page)).toHaveCount(0);
  await other.close();
});
