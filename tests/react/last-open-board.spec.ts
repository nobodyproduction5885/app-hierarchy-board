import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';

type Fixture = ReturnType<typeof readWorkspace>;

const key = (mode: string) => `hierarchy-board:last-open-board:v1:${mode}`;
const picker = (page: Page) => page.getByLabel('Board', { exact: true });

async function workspaceData(page: Page, replacement?: Fixture): Promise<Fixture> {
  // Preserve the typed fixture outside Playwright's serialization boundary.
  // Its recursive service/history shape cannot safely be inferred by page.evaluate.
  return await page.evaluate(async (data: unknown) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction('state', data ? 'readwrite' : 'readonly');
        const result = data ? tx.objectStore('state').put(data, 'workspace')
          : tx.objectStore('state').get('workspace');
        tx.oncomplete = () => resolve(data ?? result.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, replacement as unknown) as Fixture;
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await workspaceData(page, readWorkspace()); // Disposable real-origin IndexedDB only.
  await page.reload();
  await expect(picker(page)).toHaveValue('board-parity');
});

test('reopens the last successfully selected board after reload and refresh, without writing workspace', async ({ page }) => {
  const before = await workspaceData(page);
  await picker(page).selectOption('board-second');
  await expect(picker(page)).toHaveValue('board-second');
  await expect.poll(() => page.evaluate(k => localStorage.getItem(k), key('browser')))
    .toBe('board-second');

  await page.reload();
  await expect(picker(page)).toHaveValue('board-second');
  await page.getByRole('button', { name: 'Refresh boards', exact: true }).click();
  await expect(picker(page)).toHaveValue('board-second');
  expect(await workspaceData(page)).toEqual(before);
});

test('ignores stale or other-mode board preferences and repairs the browser preference', async ({ page }) => {
  const before = await workspaceData(page);
  await page.evaluate(keys => {
    localStorage.setItem(keys.browser, 'board-no-longer-exists');
    localStorage.setItem(keys.connected, 'board-second');
    localStorage.setItem(keys.desktop, 'board-empty');
  }, { browser: key('browser'), connected: key('connected'), desktop: key('desktop') });

  await page.reload();
  await expect(picker(page)).toHaveValue('board-parity');
  expect(await page.evaluate(k => localStorage.getItem(k), key('browser')))
    .toBe('board-parity');
  expect(await page.evaluate(k => localStorage.getItem(k), key('connected')))
    .toBe('board-second');
  expect(await page.evaluate(k => localStorage.getItem(k), key('desktop')))
    .toBe('board-empty');
  expect(await workspaceData(page)).toEqual(before);
});

test('blocked local preference storage cannot prevent opening or switching boards', async ({ page }) => {
  const before = await workspaceData(page);
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    const deny = (key: string) => {
      if (key.startsWith('hierarchy-board:last-open-board:v1:'))
        throw new DOMException('Synthetic display preference denial', 'SecurityError');
    };
    Storage.prototype.getItem = function (key: string) { deny(key); return get.call(this, key); };
    Storage.prototype.setItem = function (key: string, value: string) {
      deny(key); return set.call(this, key, value);
    };
    Storage.prototype.removeItem = function (key: string) { deny(key); return remove.call(this, key); };
  });

  await page.reload();
  await expect(picker(page)).toHaveValue('board-parity');
  await picker(page).selectOption('board-empty');
  await expect(picker(page)).toHaveValue('board-empty');
  await page.reload();
  await expect(picker(page)).toHaveValue('board-parity'); // No preference was saved.
  expect(await workspaceData(page)).toEqual(before);
});

test('connected mode reopens its own board without adopting the browser preference', async ({ page }) => {
  const browserBefore = await workspaceData(page);
  const browserPreference = await page.evaluate(k => localStorage.getItem(k), key('browser'));
  let connected = readWorkspace();
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as {
      method: string; payload: Record<string, unknown>;
    };
    // runtimeInfo is transport metadata, not a workspace-service operation.
    if (request.method === 'runtimeInfo') {
      await route.fulfill({ json: { result: { mode: 'connected' } } });
      return;
    }
    const next = dispatch(connected, request.method, request.payload, 'human');
    connected = next.workspace;
    await route.fulfill({ json: { result: next.result } });
  });
  await page.evaluate(k => {
    localStorage.setItem(k, 'board-empty');
    sessionStorage.setItem('hb-ui-access', 'synthetic-last-board-only');
  }, key('connected'));
  await page.reload();
  await expect(page.locator('.connection-status')).toHaveText('Connected: connected');
  await expect(picker(page)).toHaveValue('board-empty');
  expect(await page.evaluate(k => localStorage.getItem(k), key('connected')))
    .toBe('board-empty');
  expect(await page.evaluate(k => localStorage.getItem(k), key('browser')))
    .toBe(browserPreference);
  expect(await workspaceData(page)).toEqual(browserBefore); // Standalone is untouched.
  expect(connected.boards['board-empty']!.board.revision).toBe(0);
});
