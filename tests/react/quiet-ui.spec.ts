import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readWorkspace } from '../fixtures/react-workspace.mjs';

type Fixture = ReturnType<typeof readWorkspace>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function storage(page: Page, value?: Fixture): Promise<Fixture> {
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

async function seed(page: Page, fixture: Fixture) {
  // page.goto() resolves before React/BrowserStore finishes its async startup.
  // Wait for the actual initialized board; opening IDB too early can create a
  // same-named database without the app-owned 'state' object store.
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await storage(page, fixture);
  await page.reload();
  await expect(page.locator('.board-counts')).toContainText('Revision 3');
}

test('example board is clearly labeled and Import stays accessible without pushing canvas down', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await expect(page.getByText('Example · not synced', { exact: true })).toBeVisible();
  await expect(page.getByRole('note')).toContainText('not a live GitHub inventory');
  await expect(page.locator('.details-panel')).toHaveCount(0);
  const canvas = page.locator('.react-canvas');
  await expect(canvas).toBeVisible();
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.width).toBeGreaterThan(650);
  expect(box!.y).toBeLessThan(780);
  await button(page, 'Import your JSON board').click();
  await expect(page.getByRole('dialog', { name: 'Import a hierarchy' })).toBeVisible();
  await page.getByRole('dialog', { name: 'Import a hierarchy' })
    .getByRole('button', { name: 'Cancel', exact: true }).click();
});

test('canvas starts full width, retains stable accessible IDs, and discloses raw data only on request', async ({ page }) => {
  await page.goto('/');
  const fixture = readWorkspace();
  await seed(page, fixture);
  await expect(page.locator('.list-and-details')).toHaveClass(/details-closed/);
  await expect(page.locator('.details-panel')).toHaveCount(0);
  await expect(button(page, 'Edit selected node')).toHaveCount(0);
  await expect(button(page, 'Move selected nodes')).toHaveCount(0);
  await expect(button(page, 'Delete selected nodes')).toHaveCount(0);
  await expect(button(page, 'Merge category')).toHaveCount(0);
  await expect(page.getByText('Board tools', { exact: true })).toBeVisible();
  await expect(button(page, 'Rename board')).toHaveCount(0);
  await page.getByText('Board tools', { exact: true }).click();
  await expect(button(page, 'Rename board')).toBeVisible();
  await expect(button(page, 'Export JSON')).toBeVisible();
  await page.getByText('Board tools', { exact: true }).click();
  await expect(page.locator('.canvas-item-handle[data-drag-handle="alpha"] code')).toBeHidden();
  await expect(page.locator('.canvas-item-handle[data-drag-handle="alpha"]'))
    .toHaveAttribute('aria-label', /ID alpha/);
  await page.locator('.canvas-item-handle[data-drag-handle="alpha"]').click();
  const details = page.locator('.details-panel');
  await expect(details).toBeVisible();
  await expect(button(page, 'Edit selected node')).toBeVisible();
  await expect(button(page, 'Move selected nodes')).toBeVisible();
  await expect(button(page, 'Delete selected nodes')).toBeVisible();
  await expect(button(page, 'Merge category')).toHaveCount(0);
  await expect(details).toContainText('Fixture notes');
  await expect(details.getByLabel('Node metadata', { exact: true })).toBeHidden();
  await expect(details.getByText('Advanced details', { exact: true })).toBeVisible();
  await details.getByText('Advanced details', { exact: true }).click();
  await expect(details.getByLabel('Node metadata', { exact: true })).toContainText('"source": "alpha"');
  await expect(details.getByText('Node ID', { exact: true })).toBeVisible();
  expect(await storage(page)).toEqual(fixture);
  await button(page, 'Clear selection').click();
  await expect(details).toHaveCount(0);
  await expect(page.locator('.list-and-details')).toHaveClass(/details-closed/);
  expect(await storage(page)).toEqual(fixture);
});

test('opening Details never resizes the canvas during an active pointer gesture', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  const fixture = readWorkspace();
  await seed(page, fixture);
  const canvas = page.locator('.react-canvas');
  await canvas.scrollIntoViewIfNeeded();
  const source = page.locator('.canvas-item-handle[data-drag-handle="alpha"]');
  const at = await source.boundingBox();
  const before = await canvas.boundingBox();
  expect(at).not.toBeNull();
  expect(before).not.toBeNull();
  await page.mouse.move(at!.x + at!.width / 2, at!.y + at!.height / 2);
  await page.mouse.down();
  await page.mouse.move(at!.x + at!.width / 2 + 15, at!.y + at!.height / 2, { steps: 4 });
  const during = await canvas.boundingBox();
  expect(during).not.toBeNull();
  expect(during!.width).toBeCloseTo(before!.width, 0);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.locator('.canvas-node.dragging')).toHaveCount(0);
  expect(await storage(page)).toEqual(fixture);
});

test('settings offer normal tasks first while retaining exact board identities under Advanced', async ({ page }) => {
  await page.goto('/');
  const fixture = readWorkspace();
  await seed(page, fixture);
  await page.getByRole('navigation', { name: 'Board views' })
    .getByRole('button', { name: 'Board settings' }).click();
  await expect(page.getByRole('heading', { name: 'Board settings', exact: true })).toBeVisible();
  await expect(page.locator('.settings-facts')).toBeHidden();
  await page.getByText('Advanced board information', { exact: true }).click();
  await expect(page.locator('.settings-facts')).toBeVisible();
  await expect(page.locator('.settings-facts')).toContainText('board-parity');
  await expect(page.locator('.settings-facts')).toContainText('Current revision');
  await expect(button(page, 'Export JSON')).toBeVisible();
  await expect(page.getByLabel('Board appearance', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Appearance', { exact: true })).toHaveCount(1);
  await expect(page.getByLabel('Appearance', { exact: true })).toBeVisible();
  expect(await storage(page)).toEqual(fixture);
});

test('focused toolbar, navigation and menu controls never nudge or delete a canvas selection', async ({ page }) => {
  await page.goto('/');
  const fixture = readWorkspace();
  await seed(page, fixture);
  const handle = page.locator('.canvas-item-handle[data-drag-handle="alpha"]');
  await handle.click();
  await expect(handle).toHaveAttribute('aria-pressed', 'true');
  const before = await storage(page);

  const zoom = button(page, 'Zoom in');
  await zoom.focus();
  await expect(zoom).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Delete');

  const canvasView = page.getByRole('navigation', { name: 'Board views' })
    .getByRole('button', { name: 'Canvas', exact: true });
  await canvasView.focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Backspace');

  const sidebar = page.getByRole('complementary', { name: 'Workspace navigation' })
    .getByRole('button', { name: 'Planning, Category, ID planning', exact: true });
  await sidebar.focus();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Delete');

  const tools = page.locator('.board-action-menu > summary');
  await tools.focus();
  await page.keyboard.press('Enter');
  await expect(button(page, 'Export JSON')).toBeVisible(); // Native summary activation.
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('form', { name: 'Edit selected node' })).toHaveCount(0);
  expect(await storage(page)).toEqual(before); // No position/history/proposal write.
});

test('focused canvas handle keeps arrow nudge and Delete approval preview without bypass', async ({ page }) => {
  await page.goto('/');
  const fixture = readWorkspace();
  await seed(page, fixture);
  const handle = page.locator('.canvas-item-handle[data-drag-handle="alpha"]');
  await handle.click();
  await handle.focus();
  await expect(handle).toBeFocused();
  const before = await storage(page);
  const oldLayout = before.boards['board-parity']!.board.layout.alpha!;

  await page.keyboard.press('ArrowRight');
  await expect(page.locator('.board-counts')).toContainText('Revision 4');
  const after = await storage(page);
  expect(after.boards['board-parity']!.board.layout.alpha).toEqual({
    ...oldLayout, x: oldLayout.x + 5,
  });
  expect(after.boards['board-parity']!.undo).toHaveLength(
    before.boards['board-parity']!.undo.length + 1,
  );
  expect(after.proposals).toEqual(
    before.proposals.map(p => p.boardId === 'board-parity' && p.status === 'pending'
      ? { ...p, status: 'stale' } : p),
  );

  await handle.focus();
  await page.keyboard.press('Delete');
  const draft = page.getByRole('form', { name: 'Delete selected nodes', exact: true });
  await expect(draft).toBeVisible();
  expect(await storage(page)).toEqual(after); // Opening a draft cannot commit a delete.
  await draft.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(draft).toHaveCount(0);
  expect(await storage(page)).toEqual(after);
});
