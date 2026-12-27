import { expect, test } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';
import { parityWorkspace } from '../fixtures/parity-workspace.mjs';
import type { Board } from '../../packages/contracts/index';

const palette = { blue: '#4878c4', violet: '#9571c0', teal: '#40967f', amber: '#b58b37', rose: '#b66d90', slate: '#71829c' };
const canvas = (page: Page) => page.locator('.react-canvas');
const node = (page: Page, id: string) => canvas(page).locator(`[data-canvas-node-id="${id}"]`);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

// Only seed/read disposable IndexedDB. Every state transition below uses real
// browser input and the existing renderer/service, without CSS/class injection.
async function storage(page: Page, workspace?: ReturnType<typeof parityWorkspace>) {
  return page.evaluate(async value => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<ReturnType<typeof parityWorkspace>>((resolve, reject) => {
        const tx = db.transaction('state', value ? 'readwrite' : 'readonly');
        const request = value ? tx.objectStore('state').put(value, 'workspace') : tx.objectStore('state').get('workspace');
        tx.oncomplete = () => resolve(value ?? request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, workspace);
}

async function capture(page: Page, info: TestInfo, name: string, dragging = false) {
  if (!dragging) await page.mouse.move(0, 0);
  // Full-page capture from a scrolled viewport can displace fixed elements and
  // leave a compositor seam. Use the same origin without altering app CSS.
  await page.locator('.app-header').scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true, animations: 'disabled' });
}

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  test(`presentation ${width}px ${theme}: palette, selection, drop, drag, dim and collapse`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (['warning', 'error'].includes(message.type())) errors.push(message.text()); });
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
    const fixture = parityWorkspace();
    const board = fixture.boards['board-parity']!.board as Board;
    const ids = ['planning', 'nested', 'delivery', 'alpha', 'beta', 'slate'];
    board.nodes.push({ id: 'slate', kind: 'item', label: 'Slate item', parentId: 'delivery', data: {} },
      { id: 'fallback', kind: 'item', label: 'Default slate', parentId: 'delivery', data: {} });
    board.layout.slate = { x: 20, y: 80 };
    board.layout.fallback = { x: 20, y: 140 };
    ids.forEach((id, i) => { board.nodes.find(item => item.id === id)!.color = Object.keys(palette)[i] as keyof typeof palette; });
    board.nodes.find(item => item.id === 'alpha')!.label = 'Find amber';
    await storage(page, fixture);
    await page.reload();
    await expect(page.locator('.board-counts')).toContainText('Revision 0');
    await page.getByLabel('Appearance', { exact: true }).selectOption(theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    if (width === 390) await button(page, 'Open navigation').click();
    await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List / }).click();
    await capture(page, info, 'list');
    if (width === 390) await button(page, 'Open navigation').click();
    await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^Canvas/ }).click();
    // Without a selection the inspector must not consume canvas width.
    await expect(page.locator('.details-panel')).toHaveCount(0);
    await button(page, 'Fit board').click();
    await canvas(page).scrollIntoViewIfNeeded();
    expect(page.url()).toBe('http://127.0.0.1:4311/');
    await expect(page).toHaveTitle(/Hierarchy Board/);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    const tones = await Promise.all(ids.map(id => node(page, id).evaluate(element => getComputedStyle(element).getPropertyValue('--canvas-tone').trim())));
    expect(tones).toEqual(Object.values(palette));
    expect(new Set(tones).size).toBe(6);
    expect(await node(page, 'fallback').evaluate(element => getComputedStyle(element).getPropertyValue('--canvas-tone').trim())).toBe(palette.slate);
    await expect(node(page, 'alpha')).toHaveCSS('width', '282px');
    await expect(node(page, 'alpha')).toHaveCSS('height', '40px');
    await expect(node(page, 'nested').locator('.canvas-category-header')).toHaveCSS('height', '56px');
    await capture(page, info, 'palette');

    await node(page, 'alpha').click();
    await expect(node(page, 'alpha')).toHaveClass(/selected/);
    await expect(node(page, 'alpha')).toHaveCSS('outline-style', 'solid');
    await expect(node(page, 'alpha')).toHaveCSS('outline-width', '2px');
    await capture(page, info, 'selected');
    await canvas(page).scrollIntoViewIfNeeded();
    const from = await node(page, 'alpha').boundingBox();
    const to = await node(page, 'delivery').boundingBox();
    await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 6 });
    await expect(node(page, 'alpha')).toHaveClass(/dragging/);
    await expect(node(page, 'alpha')).toHaveCSS('box-shadow', 'rgba(0, 0, 0, 0.133) 0px 8px 25px 0px');
    await expect(node(page, 'delivery')).toHaveClass(/drop-target/);
    await expect(node(page, 'delivery')).toHaveCSS('outline-style', 'dashed');
    await capture(page, info, 'drag-drop', true);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(node(page, 'alpha')).not.toHaveClass(/dragging/);
    await expect(node(page, 'delivery')).not.toHaveClass(/drop-target/);
    expect(await storage(page)).toEqual(fixture);

    await page.getByRole('searchbox').fill('Find amber');
    await expect(node(page, 'alpha')).not.toHaveClass(/dimmed/);
    await expect(node(page, 'delivery')).toHaveCSS('opacity', '0.3');
    await expect(node(page, 'slate')).toHaveClass(/dimmed/);
    await expect(node(page, 'slate')).toHaveCSS('opacity', '1');
    await canvas(page).scrollIntoViewIfNeeded();
    await capture(page, info, 'dimmed');
    await button(page, 'Clear filters').click();
    expect(await storage(page)).toEqual(fixture);
    await button(page, 'Collapse Planning, ID planning').click();
    await expect(button(page, 'Expand Planning, ID planning')).toHaveAttribute('aria-expanded', 'false');
    await expect(node(page, 'planning')).toHaveCSS('height', '58px');
    await expect(node(page, 'nested')).toHaveCount(0);
    await expect(page.locator('.board-counts')).toContainText('Revision 1');
    await canvas(page).scrollIntoViewIfNeeded();
    await capture(page, info, 'collapsed');
    await button(page, 'Undo').click();
    await expect(page.locator('.board-counts')).toContainText('Revision 2');
    await expect(node(page, 'nested')).toBeVisible();
    expect((await storage(page)).boards['board-parity']!.board.nodes).toEqual(board.nodes);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(errors).toEqual([]);
  });
}
