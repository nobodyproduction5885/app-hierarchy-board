import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { openBoardTools } from './board-tools';
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';
import { validateBoard } from '../../packages/core/model.mjs';
import type { Board } from '../../packages/contracts/index';

type Fixture = ReturnType<typeof readWorkspace>;
type Rpc = { method: string; payload: Record<string, unknown> };
type Point = { x: number; y: number };
const boardId = 'board-parity';
const record = (workspace: Fixture) => workspace.boards[boardId]!;
const node = (workspace: Fixture, id: string) => record(workspace).board.nodes.find(item => item.id === id)!;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const canvas = (page: Page) => page.locator('.react-canvas');
const item = (page: Page, id: string) => canvas(page).locator(`[data-canvas-node-id="${id}"]`);
const handle = (page: Page, id: string) => item(page, id).locator(`[data-drag-handle="${id}"]`);
const review = (page: Page) => page.getByRole('region', { name: 'Proposal review', exact: true });
const choice = (page: Page) => page.getByRole('region', { name: 'Nest or merge', exact: true });
const byId = (board: Board) => ({ ...board, nodes: [...board.nodes].sort((a, b) => a.id.localeCompare(b.id)) });
const invalidated = (workspace: Fixture) => workspace.proposals.map(proposal => proposal.boardId === boardId && proposal.status === 'pending' ? { ...proposal, status: 'stale' } : proposal);

// Disposable real-origin IndexedDB setup/observation only. Actions under test
// use Edge pointer, wheel and keyboard inputs and the existing service/store.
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
async function ready(page: Page, revision = 3) {
  await expect(page.locator('.board-counts')).toContainText(`Revision ${revision}`);
  await expect(button(page, 'Refresh boards')).toBeEnabled();
  await expect(page.getByText('Saving and refreshing…', { exact: true })).toHaveCount(0);
}
async function openCanvas(page: Page) {
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^Canvas/ }).click();
  await expect(canvas(page)).toBeVisible();
  await canvas(page).scrollIntoViewIfNeeded();
}
async function seed(page: Page, workspace: Fixture) {
  await storage(page, workspace);
  await page.reload();
  await ready(page, record(workspace).board.revision);
  await openCanvas(page);
  await button(page, 'Fit board').click();
}
async function center(locator: Locator): Promise<Point> {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}
// Relative-to-canvas positions exclude document scrolling caused by Edge's
// automated interactions. Board-node drag movement is measured in this space.
async function centerWithinCanvas(page: Page, locator: Locator): Promise<Point> {
  const node = await center(locator);
  const outer = await canvas(page).boundingBox();
  expect(outer).not.toBeNull();
  return { x: node.x - outer!.x, y: node.y - outer!.y };
}
async function drag(page: Page, from: Point, to: Point, end = true) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 6 });
  if (end) await page.mouse.up();
}
async function camera(page: Page) {
  return canvas(page).locator('.canvas-world').evaluate(element => {
    const matrix = new DOMMatrixReadOnly(getComputedStyle(element).transform);
    return { x: matrix.e, y: matrix.f, scale: matrix.a };
  });
}
async function emptyPoint(page: Page) {
  // The taller canvas-first workspace can extend below the Edge viewport
  // after interacting with the toolbar. Mouse dispatch outside the viewport
  // does not produce a canvas pan, so bring the host fully into view first.
  await canvas(page).scrollIntoViewIfNeeded();
  const box = await canvas(page).boundingBox();
  expect(box).not.toBeNull();
  const at = { x: box!.x + 8, y: box!.y + box!.height - 8 };
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(at.y).toBeLessThan(viewport!.height);
  expect(at.y).toBeGreaterThanOrEqual(0);
  return at;
}
async function fitContains(page: Page, ids: string[]) {
  const outer = await canvas(page).boundingBox();
  for (const id of ids) {
    const box = await item(page, id).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(outer!.x);
    expect(box!.y).toBeGreaterThanOrEqual(outer!.y);
    expect(box!.x + box!.width).toBeLessThanOrEqual(outer!.x + outer!.width + 1);
    expect(box!.y + box!.height).toBeLessThanOrEqual(outer!.y + outer!.height + 1);
  }
}
async function moveWithinParent(page: Page, id = 'alpha', units = { x: 12, y: 12 }, end = true) {
  const from = await center(item(page, id));
  const scale = (await camera(page)).scale;
  await drag(page, from, { x: from.x + units.x * scale, y: from.y + units.y * scale }, end);
}
async function moveToDelivery(page: Page, id = 'alpha') {
  const from = await center(id === 'planning' || id === 'nested' ? handle(page, id) : item(page, id));
  const target = await item(page, 'delivery').boundingBox();
  await drag(page, from, { x: target!.x + target!.width / 2, y: target!.y + Math.min(100, target!.height / 2) });
}
async function undoRestores(page: Page, before: Fixture, revision: number) {
  await button(page, 'Undo').click();
  await ready(page, revision);
  expect(byId(record(await storage(page)).board)).toEqual(byId({ ...record(before).board, revision }));
}
async function rename(page: Page, name: string) {
  await openBoardTools(page);
  await button(page, 'Rename board').click();
  await page.getByLabel('Board name', { exact: true }).fill(name);
  await button(page, 'Save board name').click();
  await ready(page, 4);
}
async function lockStorage(page: Page) {
  await page.evaluate(async () => {
    const state = window as unknown as { holdCanvasTest: boolean; canvasTestReleased: Promise<void> };
    state.holdCanvasTest = true;
    const db = await new Promise<IDBDatabase>(resolve => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction('state', 'readwrite');
    state.canvasTestReleased = new Promise<void>(resolve => { tx.oncomplete = () => { db.close(); resolve(); }; });
    const pump = () => { if (state.holdCanvasTest) tx.objectStore('state').get('workspace').onsuccess = pump; };
    pump();
  });
}
async function unlockStorage(page: Page) {
  await page.evaluate(async () => {
    const state = window as unknown as { holdCanvasTest: boolean; canvasTestReleased: Promise<void> };
    state.holdCanvasTest = false;
    await state.canvasTestReleased;
  });
}

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) errors.push(message.text()); });
  await page.setViewportSize({ width: 1920, height: 1200 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await seed(page, readWorkspace());
});
test.afterEach(() => { expect(errors).toEqual([]); });

test('Canvas/List switch renders nested stable IDs from board layout and duplicate labels remain distinct', async ({ page }, info) => {
  const before = await storage(page);
  expect(page.url()).toBe('http://127.0.0.1:4311/');
  await expect(page.locator('.selection-status')).toHaveText('5 canvas nodes · 0 selected');
  await expect(page.getByLabel('Filter', { exact: true })).toHaveCount(0);
  await expect(item(page, 'planning').locator('[data-canvas-node-id="nested"] [data-canvas-node-id="alpha"]')).toHaveCount(1);
  for (const id of ['planning', 'nested', 'delivery', 'alpha', 'beta']) {
    const layout = record(before).board.layout[id]!;
    await expect(item(page, id)).toHaveCSS('left', `${layout.x}px`);
    await expect(item(page, id)).toHaveCSS('top', `${layout.y}px`);
  }
  await item(page, 'alpha').click();
  await expect(page.locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', 'alpha');
  await item(page, 'beta').click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-status')).toContainText('2 selected');
  await page.getByText('Advanced selection IDs', { exact: true }).click();
  await expect(page.locator('.selection-list code')).toHaveText(['alpha', 'beta']);
  await item(page, 'alpha').click({ modifiers: ['Shift'] });
  await expect(page.locator('[data-inspected-id]')).toHaveAttribute('data-inspected-id', 'beta');
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List/ }).click();
  await expect(page.locator('.hierarchy-table [data-node-id="beta"]')).toHaveAttribute('data-selected', 'true');
  await openCanvas(page);
  await expect(item(page, 'beta')).toHaveClass(/selected/);
  await expect(canvas(page).locator('img, script')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('canvas-desktop.png'), fullPage: true });
  expect(await storage(page)).toEqual(before);
});

test('camera controls, wheel anchoring and four pan paths have zero persistence delta', async ({ page }) => {
  const before = await storage(page);
  const preferences = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
  const middle = await center(item(page, 'beta'));
  // Edge wheel client coordinates are integers. Compare against the actual
  // integer anchor supplied to the browser, not a fractional element center.
  const anchor = { x: Math.round(middle.x), y: Math.round(middle.y) };
  const outer = await canvas(page).boundingBox();
  const original = await camera(page);
  const world = { x: (anchor.x - outer!.x - original.x) / original.scale, y: (anchor.y - outer!.y - original.y) / original.scale };
  await page.mouse.move(anchor.x, anchor.y);
  await page.mouse.wheel(0, -125);
  await expect.poll(async () => (await camera(page)).scale).toBeGreaterThan(original.scale);
  const zoomed = await camera(page);
  expect((anchor.x - outer!.x - zoomed.x) / zoomed.scale).toBeCloseTo(world.x, 1);
  expect((anchor.y - outer!.y - zoomed.y) / zoomed.scale).toBeCloseTo(world.y, 1);
  await button(page, 'Zoom in').click();
  expect((await camera(page)).scale).toBeGreaterThan(zoomed.scale);
  await button(page, 'Zoom out').click();
  await button(page, 'Fit board').click();
  await fitContains(page, ['planning', 'delivery']);
  for (const method of ['empty', 'middle', 'space', 'mode']) {
    const old = await camera(page);
    const from = method === 'empty' ? await emptyPoint(page) : await center(item(page, 'beta'));
    if (method === 'space') await page.keyboard.down('Space');
    if (method === 'mode') await button(page, 'Pan mode').click();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down({ button: method === 'middle' ? 'middle' : 'left' });
    await page.mouse.move(from.x + 24, from.y - 16, { steps: 4 });
    await page.mouse.up({ button: method === 'middle' ? 'middle' : 'left' });
    if (method === 'space') await page.keyboard.up('Space');
    if (method === 'mode') await button(page, 'Select mode').click();
    expect((await camera(page)).x).toBeCloseTo(old.x + 24, 1);
    expect((await camera(page)).y).toBeCloseTo(old.y - 16, 1);
  }
  await item(page, 'alpha').click();
  await button(page, 'Fit selection').click();
  await fitContains(page, ['alpha']);
  expect(await storage(page)).toEqual(before);
  const afterPreferences = await page.evaluate(() => ({ local: { ...localStorage }, session: { ...sessionStorage } }));
  const withoutCamera = (values: object) => Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith('hierarchy-board:react-camera:v1:')));
  expect(withoutCamera(afterPreferences.local)).toEqual(withoutCamera(preferences.local));
  expect(afterPreferences.session).toEqual(preferences.session);
  expect(Object.keys(afterPreferences.local).filter(key => key.startsWith('hierarchy-board:react-camera:v1:'))).toEqual([`hierarchy-board:react-camera:v1:${boardId}`]);
  const preference = JSON.parse(afterPreferences.local[`hierarchy-board:react-camera:v1:${boardId}`]!);
  expect(preference.version).toBe(1);
  const shown = await camera(page);
  expect(preference.x).toBeCloseTo(shown.x, 2);
  expect(preference.y).toBeCloseTo(shown.y, 2);
  expect(preference.scale).toBeCloseTo(shown.scale, 5);
});

test('camera restores a local UI preference per board across navigation and reload without workspace persistence', async ({ page }) => {
  const before = await storage(page);
  await button(page, 'Zoom in').click();
  const first = await camera(page);
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await openCanvas(page);
  await button(page, 'Fit board').click();
  await button(page, 'Zoom out').click();
  const second = await camera(page);
  expect(second).not.toEqual(first);
  await page.getByLabel('Board', { exact: true }).selectOption(boardId);
  await openCanvas(page);
  expect(await camera(page)).toEqual(first);
  await page.getByLabel('Board', { exact: true }).selectOption('board-second');
  await openCanvas(page);
  expect(await camera(page)).toEqual(second);
  await page.reload();
  const picker = page.getByLabel('Board', { exact: true });
  await expect(picker).toHaveValue('board-second');
  await openCanvas(page);
  expect(await camera(page)).toEqual(second);
  await picker.selectOption(boardId);
  await expect(picker).toHaveValue(boardId);
  await openCanvas(page);
  expect(await camera(page)).toEqual(first);
  expect(await storage(page)).toEqual(before);
});

test('Shift-drag marquee selects stable IDs without changing any persisted record', async ({ page }) => {
  const before = await storage(page);
  const root = await item(page, 'planning').boundingBox();
  const beta = await item(page, 'beta').boundingBox();
  await page.keyboard.down('Shift');
  await drag(page, { x: root!.x - 8, y: root!.y - 8 }, { x: beta!.x + beta!.width + 8, y: beta!.y + beta!.height + 8 });
  await page.keyboard.up('Shift');
  await expect(page.locator('.selection-status')).toContainText('4 selected');
  for (const id of ['planning', 'nested', 'alpha', 'beta']) await expect(item(page, id)).toHaveClass(/selected/);
  await expect(item(page, 'delivery')).not.toHaveClass(/selected/);
  expect(await storage(page)).toEqual(before);
});

test('same-parent pointer reposition commits a single direct position and stable duplicate ID', async ({ page }) => {
  const before = await storage(page);
  await moveWithinParent(page);
  await ready(page, 4);
  const after = await storage(page);
  expect(record(after).board.nodes).toEqual(record(before).board.nodes);
  expect(record(after).board.layout.alpha!.x).toBeCloseTo(record(before).board.layout.alpha!.x + 12, 0);
  expect(record(after).board.layout.alpha!.y).toBeCloseTo(record(before).board.layout.alpha!.y + 12, 0);
  expect(record(after).board.layout.beta).toEqual(record(before).board.layout.beta);
  expect(after.proposals).toEqual(invalidated(before));
  expect(after.sequence).toBe(before.sequence + 1);
  expect(record(after).history.at(-1)).toMatchObject({ kind: 'commit', revision: 4, summary: 'Repositioned 1 node' });
  expect(after.boards['board-second']).toEqual(before.boards['board-second']);
  await expect(review(page)).toHaveCount(0);
  validateBoard(record(after).board);
  await undoRestores(page, before, 5);
});

test('cross-parent item pointer drop is proposal-only until explicit approval with reviewed positions', async ({ page }, info) => {
  const before = await storage(page);
  await moveToDelivery(page);
  await expect(review(page)).toBeVisible();
  await ready(page);
  const proposed = await storage(page);
  const proposal = proposed.proposals.find(entry => !before.proposals.some(old => old.id === entry.id))!;
  expect(proposed.boards).toEqual(before.boards);
  expect(proposed.sequence).toBe(before.sequence + 1);
  expect(proposal).toMatchObject({ boardId, baseRevision: 3, status: 'pending', actor: 'human', operation: { type: 'move', ids: ['alpha'], parentId: 'delivery', positions: { alpha: { x: expect.any(Number), y: expect.any(Number) } } } });
  expect(proposal.idempotencyKey).toMatch(/^ui_[0-9a-f-]{36}$/);
  expect(JSON.parse(await review(page).getByLabel('Exact operation', { exact: true }).innerText())).toEqual(proposal.operation);
  await page.screenshot({ path: info.outputPath('pointer-proposal.png'), fullPage: true });
  await button(page, 'Cancel review').click();
  expect(await storage(page)).toEqual(proposed);
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^Change requests/ }).click();
  await button(page, `Review proposal ID ${proposal.id}`).click();
  await button(page, 'Approve change').click();
  await ready(page, 4);
  const after = await storage(page);
  expect(node(after, 'alpha').parentId).toBe('delivery');
  expect(node(after, 'beta')).toEqual(node(before, 'beta'));
  expect(after.proposals.find(entry => entry.id === proposal.id)).toMatchObject({ status: 'committed', committedRevision: 4 });
  expect(record(after).history).toHaveLength(record(before).history.length + 1);
  validateBoard(record(after).board);
  await undoRestores(page, before, 5);
});

for (const action of ['Nest', 'Merge']) {
  test(`category pointer drop offers ${action}, choice cancel is inert, and only approval commits`, async ({ page }) => {
    const before = await storage(page);
    await moveToDelivery(page, 'planning');
    await expect(choice(page)).toBeVisible();
    await expect(choice(page).getByRole('button', { name: 'Nest', exact: true })).toBeEnabled();
    await expect(choice(page).getByRole('button', { name: 'Merge', exact: true })).toBeEnabled();
    expect(await storage(page)).toEqual(before);
    await choice(page).getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await storage(page)).toEqual(before);
    await moveToDelivery(page, 'planning');
    await choice(page).getByRole('button', { name: action, exact: true }).click();
    await expect(review(page)).toBeVisible();
    await ready(page);
    const proposed = await storage(page);
    const proposal = proposed.proposals.find(entry => !before.proposals.some(old => old.id === entry.id))!;
    expect(proposed.boards).toEqual(before.boards);
    expect(proposal.operation).toMatchObject(action === 'Nest' ? { type: 'move', ids: ['planning'], parentId: 'delivery', positions: { planning: { x: expect.any(Number), y: expect.any(Number) } } } : { type: 'merge', sourceId: 'planning', targetId: 'delivery' });
    await button(page, 'Approve change').click();
    await ready(page, 4);
    const after = await storage(page);
    if (action === 'Nest') {
      expect(node(after, 'planning').parentId).toBe('delivery');
      expect(node(after, 'nested').parentId).toBe('planning');
    } else {
      expect(record(after).board.nodes.some(entry => entry.id === 'planning')).toBe(false);
      expect(node(after, 'nested').parentId).toBe('delivery');
      expect(node(after, 'delivery').origins).toContainEqual(expect.objectContaining({ id: 'planning' }));
    }
    expect(node(after, 'alpha').parentId).toBe('nested');
    validateBoard(record(after).board);
    await undoRestores(page, before, 5);
  });
}

test('resize, collapse/expand and Arrange/Tidy use service history and Undo restores each result', async ({ page }) => {
  const before = await storage(page);
  const resize = item(page, 'delivery').locator('[data-resize]').first();
  const from = await center(resize);
  const scale = (await camera(page)).scale;
  await drag(page, from, { x: from.x + 30 * scale, y: from.y + 24 * scale });
  await ready(page, 4);
  const resized = await storage(page);
  expect(record(resized).board.layout.delivery!.width).toBeCloseTo(record(before).board.layout.delivery!.width! + 30, 0);
  expect(record(resized).board.layout.delivery!.height).toBeCloseTo(record(before).board.layout.delivery!.height! + 24, 0);
  expect(record(resized).history.at(-1)?.summary).toBe('Resized “Delivery”');
  await undoRestores(page, before, 5);
  await item(page, 'planning').getByRole('button', { name: 'Collapse Planning, ID planning', exact: true }).click();
  await ready(page, 6);
  expect(node(await storage(page), 'planning').collapsed).toBe(true);
  await expect(item(page, 'alpha')).toBeHidden();
  const collapsed = await storage(page);
  await page.getByRole('searchbox').fill('fixture');
  await expect(item(page, 'alpha')).toBeVisible();
  await expect(item(page, 'alpha')).not.toHaveClass(/dimmed/);
  await expect(item(page, 'planning')).not.toHaveClass(/dimmed/);
  await expect(item(page, 'nested')).not.toHaveClass(/dimmed/);
  await expect(item(page, 'beta')).toHaveClass(/dimmed/);
  expect(await storage(page)).toEqual(collapsed);
  await page.getByRole('searchbox').fill('');
  await expect(item(page, 'alpha')).toBeHidden();
  expect(await storage(page)).toEqual(collapsed);
  await item(page, 'planning').getByRole('button', { name: 'Expand Planning, ID planning', exact: true }).click();
  await ready(page, 7);
  expect(node(await storage(page), 'planning').collapsed).toBe(false);
  await expect(item(page, 'alpha')).toBeVisible();
  await button(page, 'Undo').click();
  await ready(page, 8);
  expect(node(await storage(page), 'planning').collapsed).toBe(true);
  await undoRestores(page, before, 9);
  const beforeTidy = await storage(page);
  await button(page, 'Arrange / Tidy').click();
  await ready(page, 10);
  const tidied = await storage(page);
  expect(record(tidied).history.at(-1)?.summary).toBe('Arranged the board');
  expect(record(tidied).board.layout).not.toEqual(record(beforeTidy).board.layout);
  expect(record(tidied).board.nodes).toEqual(record(beforeTidy).board.nodes);
  await fitContains(page, ['planning', 'delivery']);
  const fitted = await camera(page);
  const panFrom = await emptyPoint(page);
  await drag(page, panFrom, { x: panFrom.x + 24, y: panFrom.y - 20 });
  expect(await camera(page)).not.toEqual(fitted);
  await button(page, 'Arrange / Tidy').click();
  await ready(page, 10);
  await expect.poll(() => camera(page)).toEqual(fitted);
  expect(await storage(page)).toEqual(tidied);
  await undoRestores(page, beforeTidy, 11);
  expect((await storage(page)).proposals).toEqual(invalidated(before));
});

test('Arrow nudges are exactly 5/20 units with stable IDs and Ctrl/Cmd Undo/Redo shortcuts', async ({ page }) => {
  const before = await storage(page);
  await item(page, 'alpha').click();
  await page.keyboard.press('ArrowRight');
  await ready(page, 4);
  let after = await storage(page);
  expect(record(after).board.layout.alpha).toEqual({ ...record(before).board.layout.alpha, x: record(before).board.layout.alpha!.x + 5 });
  await page.keyboard.press('Shift+ArrowDown');
  await ready(page, 5);
  after = await storage(page);
  expect(record(after).board.layout.alpha).toEqual({ ...record(before).board.layout.alpha, x: record(before).board.layout.alpha!.x + 5, y: record(before).board.layout.alpha!.y + 20 });
  expect(record(after).board.layout.beta).toEqual(record(before).board.layout.beta);
  await page.keyboard.press('ControlOrMeta+z');
  await ready(page, 6);
  expect(record(await storage(page)).board.layout.alpha!.y).toBe(record(before).board.layout.alpha!.y);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await ready(page, 7);
  expect(record(await storage(page)).board.layout.alpha).toEqual(record(after).board.layout.alpha);
  await page.keyboard.press('ControlOrMeta+z');
  await ready(page, 8);
  await page.keyboard.press('ControlOrMeta+y');
  await ready(page, 9);
  expect(record(await storage(page)).board.layout.alpha).toEqual(record(after).board.layout.alpha);
  expect((await storage(page)).proposals).toEqual(invalidated(before));
});

test('double-click and Enter edit selected ID; Delete/Backspace opens approval-gated deletion', async ({ page }) => {
  const before = await storage(page);
  await item(page, 'beta').dblclick();
  let form = page.getByRole('form', { name: 'Edit selected node', exact: true });
  await expect(form.getByLabel('Name', { exact: true })).toHaveValue('Same label');
  await form.getByText('More options', { exact: true }).click();
  await form.getByLabel('Notes', { exact: true }).fill('Canvas double-click edit');
  await form.getByRole('button', { name: 'Save changes' }).click();
  await ready(page, 4);
  expect(node(await storage(page), 'beta').notes).toBe('Canvas double-click edit');
  expect(node(await storage(page), 'alpha')).toEqual(node(before, 'alpha'));
  await item(page, 'alpha').click();
  await page.keyboard.press('Enter');
  form = page.getByRole('form', { name: 'Edit selected node', exact: true });
  await form.getByText('More options', { exact: true }).click();
  await expect(form.getByLabel('Notes', { exact: true })).toHaveValue('Fixture notes');
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  const beforeDelete = await storage(page);
  for (const key of ['Delete', 'Backspace']) {
    await item(page, 'alpha').click();
    await page.keyboard.press(key);
    const draft = page.getByRole('form', { name: 'Delete selected nodes', exact: true });
    await expect(draft).toBeVisible();
    expect(await storage(page)).toEqual(beforeDelete);
    await draft.getByRole('button', { name: 'Cancel', exact: true }).click();
  }
  expect(await storage(page)).toEqual(beforeDelete);
});

for (const cancel of ['Escape', 'pointercancel']) {
  for (const gesture of ['move', 'resize']) {
    test(`${cancel} cancels ${gesture} with zero persistence delta`, async ({ page }) => {
      const before = await storage(page);
      if (gesture === 'move') await moveWithinParent(page, 'alpha', { x: 15, y: 15 }, false);
      else {
        const from = await center(item(page, 'delivery').locator('[data-resize]').first());
        await drag(page, from, { x: from.x + 30, y: from.y + 20 }, false);
      }
      if (cancel === 'Escape') await page.keyboard.press('Escape');
      // Browser cancellation is explicitly synthetic; pointer motion/release
      // around it remain real Edge automation inputs, not a native OS claim.
      else await canvas(page).dispatchEvent('pointercancel', { pointerId: 1, pointerType: 'mouse', bubbles: true });
      await page.mouse.up();
      await expect(review(page)).toHaveCount(0);
      await ready(page);
      expect(await storage(page)).toEqual(before);
      for (const id of ['alpha', 'delivery']) {
        await expect(item(page, id)).toHaveCSS('left', `${record(before).board.layout[id]!.x}px`);
        await expect(item(page, id)).toHaveCSS('top', `${record(before).board.layout[id]!.y}px`);
      }
    });
  }
}

for (const operation of ['position', 'resize', 'collapse', 'tidy']) {
  test(`stale ${operation} fails closed against a concurrent real IndexedDB revision without replay`, async ({ page, context }) => {
    const other = await context.newPage();
    await other.goto('/');
    await ready(other);
    await rename(other, 'Changed elsewhere');
    const concurrent = await storage(other);
    await page.bringToFront();
    if (operation === 'position') await moveWithinParent(page);
    else if (operation === 'resize') {
      const from = await center(item(page, 'delivery').locator('[data-resize]').first());
      await drag(page, from, { x: from.x + 25, y: from.y + 25 });
    } else if (operation === 'collapse') await item(page, 'planning').getByRole('button', { name: 'Collapse Planning, ID planning', exact: true }).click();
    else await button(page, 'Arrange / Tidy').click();
    await expect(page.getByRole('alert')).toContainText('Your change was not applied');
    await ready(page, 4);
    expect(await storage(page)).toEqual(concurrent);
    await button(page, 'Refresh boards').click();
    await ready(page, 4);
    expect(await storage(page)).toEqual(concurrent);
    await other.close();
  });
}

test('busy lock blocks overlapping canvas, camera, keyboard, mutation and approval inputs', async ({ page }) => {
  const before = await storage(page);
  await item(page, 'alpha').click();
  const oldCamera = await camera(page);
  await lockStorage(page);
  try {
    await page.keyboard.press('ArrowRight');
    await expect(page.getByText('Saving and refreshing…', { exact: true })).toBeVisible();
    for (const name of ['Undo', 'Redo', 'Create item', 'Create category', 'Move selected nodes', 'Delete selected nodes', 'Refresh boards', 'Zoom in', 'Zoom out', 'Fit board', 'Fit selection', 'Arrange / Tidy', 'Select mode', 'Pan mode']) {
      const control = button(page, name);
      if (await control.count()) await expect(control).toBeDisabled();
    }
    await expect(page.locator('.board-action-menu button').first()).toBeDisabled();
    const from = await center(item(page, 'beta'));
    await drag(page, from, { x: from.x + 30, y: from.y + 20 });
    await page.mouse.wheel(0, -150);
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Delete');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('form')).toHaveCount(0);
    await expect(choice(page)).toHaveCount(0);
    await expect(review(page)).toHaveCount(0);
    expect(await camera(page)).toEqual(oldCamera);
    await expect(page.locator('.selection-status')).toContainText('1 selected');
    await expect(item(page, 'alpha')).toHaveClass(/selected/);
  } finally { await unlockStorage(page); }
  await ready(page, 4);
  const after = await storage(page);
  expect(after.sequence).toBe(before.sequence + 1);
  expect(after.proposals).toEqual(invalidated(before));
  expect(record(after).history).toHaveLength(record(before).history.length + 1);
  expect(record(after).board.layout.alpha).toEqual({ ...record(before).board.layout.alpha, x: record(before).board.layout.alpha!.x + 5 });
  expect(record(after).board.layout.beta).toEqual(record(before).board.layout.beta);
});

test('connected-response simulation proves exact direct-layout/proposal payload authority', async ({ page }) => {
  let workspace = readWorkspace();
  const browserBefore = await storage(page);
  const requests: Rpc[] = [];
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-canvas-test-only'));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as Rpc;
    requests.push(request);
    const next = request.method === 'runtimeInfo' ? { result: { mode: 'connected' }, workspace } : dispatch(workspace, request.method, request.payload);
    workspace = next.workspace;
    await route.fulfill({ json: { result: next.result } });
  });
  await page.reload();
  await ready(page);
  await openCanvas(page);
  await button(page, 'Fit board').click();
  await item(page, 'alpha').click();
  await page.keyboard.press('ArrowRight');
  await ready(page, 4);
  expect(requests.filter(request => request.method === 'commit')).toEqual([{ method: 'commit', payload: { boardId, expectedRevision: 3, operation: { type: 'position', positions: { alpha: { x: 25, y: 80 } } } } }]);
  await moveToDelivery(page);
  await expect(review(page)).toBeVisible();
  await ready(page, 4);
  const proposals = requests.filter(request => request.method === 'propose');
  expect(proposals).toHaveLength(1);
  expect(proposals[0]!.payload).toEqual({ boardId, expectedRevision: 4, idempotencyKey: expect.stringMatching(/^ui_[0-9a-f-]{36}$/), operation: { type: 'move', ids: ['alpha'], parentId: 'delivery', positions: { alpha: { x: expect.any(Number), y: expect.any(Number) } } } });
  expect(requests.filter(request => request.method === 'commit')).toHaveLength(1);
  expect(requests.filter(request => request.method === 'accept')).toHaveLength(0);
  expect(node(workspace, 'alpha').parentId).toBe('nested');
  await button(page, 'Approve change').click();
  await ready(page, 5);
  expect(requests.filter(request => request.method === 'accept')).toHaveLength(1);
  expect(requests.filter(request => request.method === 'commit')).toHaveLength(1);
  expect(node(workspace, 'alpha').parentId).toBe('delivery');
  expect(await storage(page)).toEqual(browserBefore);
});

test('plain click normalizes multiple selection while Shift-click remains additive and inert', async ({ page }) => {
  const before = await storage(page);
  await item(page, 'alpha').click();
  await item(page, 'beta').click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-status')).toContainText('2 selected');
  await item(page, 'alpha').click();
  await expect(page.locator('.selection-status')).toContainText('1 selected');
  await expect(item(page, 'alpha')).toHaveClass(/selected/);
  await expect(item(page, 'beta')).not.toHaveClass(/selected/);
  await item(page, 'beta').click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-status')).toContainText('2 selected');
  expect(await storage(page)).toEqual(before);
});

test('ancestor and descendant selections move and nudge each subtree only once', async ({ page }) => {
  const before = await storage(page);
  await handle(page, 'planning').click();
  await item(page, 'alpha').click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-status')).toContainText('2 selected');
  const from = await center(handle(page, 'planning'));
  const oldAlpha = await centerWithinCanvas(page, item(page, 'alpha'));
  const oldCamera = await camera(page);
  const scale = oldCamera.scale;
  await drag(page, from, { x: from.x + 18 * scale, y: from.y - 12 * scale });
  await ready(page, 4);
  const moved = await storage(page);
  expect(record(moved).board.layout.alpha).toEqual(record(before).board.layout.alpha);
  expect(record(moved).board.layout.nested).toEqual(record(before).board.layout.nested);
  expect(record(moved).board.layout.planning!.x).toBeCloseTo(record(before).board.layout.planning!.x + 18, 0);
  expect(record(moved).board.layout.planning!.y).toBeCloseTo(record(before).board.layout.planning!.y - 12, 0);
  // A gesture moving the ancestor must not pan the camera or reposition the
  // descendant independently. Compare within the same canvas coordinate system
  // even when Playwright scrolls the page to retain the moved control.
  expect(await camera(page)).toEqual(oldCamera);
  const movedAlpha = await centerWithinCanvas(page, item(page, 'alpha'));
  expect(movedAlpha.x - oldAlpha.x).toBeCloseTo(18 * scale, 0);
  expect(movedAlpha.y - oldAlpha.y).toBeCloseTo(-12 * scale, 0);
  // Re-establish both IDs explicitly if ordinary click normalized selection.
  await handle(page, 'planning').click();
  await item(page, 'alpha').click({ modifiers: ['Shift'] });
  await page.keyboard.press('Shift+ArrowRight');
  await ready(page, 5);
  const nudged = await storage(page);
  expect(record(nudged).board.layout.planning!.x).toBe(record(moved).board.layout.planning!.x + 20);
  expect(record(nudged).board.layout.alpha).toEqual(record(before).board.layout.alpha);
  expect(record(nudged).board.layout.nested).toEqual(record(before).board.layout.nested);
  expect(record(nudged).board.nodes).toEqual(record(before).board.nodes);
  expect(nudged.proposals).toEqual(invalidated(before));
  expect(record(nudged).history.slice(-2).map(entry => entry.summary)).toEqual(['Repositioned 1 node', 'Repositioned 1 node']);
});

test('pointer drop into empty board root remains proposal-only and becomes Unsorted only after approval', async ({ page }) => {
  const before = await storage(page);
  const outer = await canvas(page).boundingBox();
  await drag(page, await center(item(page, 'alpha')), { x: outer!.x + outer!.width - 12, y: outer!.y + outer!.height - 12 });
  await expect(review(page)).toBeVisible();
  await ready(page);
  const proposed = await storage(page);
  const proposal = proposed.proposals.find(entry => !before.proposals.some(old => old.id === entry.id))!;
  expect(proposed.boards).toEqual(before.boards);
  expect(proposal.operation).toMatchObject({ type: 'move', ids: ['alpha'], parentId: null, positions: { alpha: { x: expect.any(Number), y: expect.any(Number) } } });
  await button(page, 'Approve change').click();
  await ready(page, 4);
  const after = await storage(page);
  expect(node(after, 'alpha').parentId).toBeNull();
  expect(node(after, 'beta')).toEqual(node(before, 'beta'));
  await expect(item(page, 'alpha')).toHaveCount(0);
  await expect(page.locator('[data-inventory-id="alpha"]')).toBeVisible();
  await undoRestores(page, before, 5);
});

test('narrow canvas keeps toolbar readable, fits board and has no horizontal page overflow', async ({ page }, info) => {
  const before = await storage(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByLabel('Appearance', { exact: true }).selectOption('dark');
  await button(page, 'Fit board').click();
  await canvas(page).scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const name of ['Select mode', 'Pan mode', 'Zoom in', 'Zoom out', 'Fit board', 'Fit selection', 'Arrange / Tidy']) {
    await expect(button(page, name)).toBeVisible();
    const box = await button(page, name).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(391);
  }
  await page.screenshot({ path: info.outputPath('canvas-mobile.png'), fullPage: true });
  expect(await storage(page)).toEqual(before);
});
