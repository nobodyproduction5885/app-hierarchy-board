import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readWorkspace } from '../fixtures/react-workspace.mjs';

type Fixture = ReturnType<typeof readWorkspace>;
const button = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });

async function storage(page: Page, value?: Fixture): Promise<Fixture> {
  return await page.evaluate(async state => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction('state', state ? 'readwrite' : 'readonly');
        const request = state ? tx.objectStore('state').put(state, 'workspace') : tx.objectStore('state').get('workspace');
        tx.oncomplete = () => resolve(state ?? request.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, value as unknown) as Fixture;
}
async function ready(page: Page, revision = 3) {
  await expect(page.locator('.board-counts')).toContainText('Revision ' + revision);
  await expect(button(page, 'Refresh boards')).toBeEnabled();
  await expect(page.getByText('Saving and refreshing…', { exact: true })).toHaveCount(0);
}
async function selectItem(page: Page) {
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List / }).click();
  await page.locator('[data-node-id="alpha"] button').first().click();
}
let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', message => { if (['error', 'warning'].includes(message.type())) errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await storage(page, readWorkspace());
  await page.reload();
  await ready(page);
  await selectItem(page);
});
test.afterEach(() => { expect(errors).toEqual([]); });

test('the public binding notice cannot edit a board or submit a proposal', async ({ page }) => {
  const before = await storage(page);
  await button(page, 'Link repository identity').click();
  const panel = page.getByRole('region', { name: 'Repository bindings' });
  await expect(panel.getByRole('status')).toContainText('unavailable in this edition');
  await expect(panel.locator('input, textarea, select')).toHaveCount(0);
  await expect(button(page, 'Create binding proposal')).toHaveCount(0);
  await expect(button(page, 'Validate & preview identity')).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
  await page.reload();
  await ready(page);
  expect(await storage(page)).toEqual(before);
});
