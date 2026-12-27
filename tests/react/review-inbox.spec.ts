import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';

type Fixture = ReturnType<typeof readWorkspace>;

async function storage(page: Page, initial?: Fixture): Promise<Fixture> {
  return await page.evaluate(async data => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('hierarchy-board-v1', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const tx = db.transaction('state', data ? 'readwrite' : 'readonly');
        const op = data ? tx.objectStore('state').put(data, 'workspace') :
          tx.objectStore('state').get('workspace');
        tx.oncomplete = () => resolve(data ?? op.result);
        tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  }, initial as unknown) as Fixture;
}

test('navigation contrast and Explorer all-toggle are presentation-only', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Board views' });
  const active = nav.getByRole('button', { name: 'Canvas', exact: true });
  const inactive = nav.getByRole('button', { name: /^History/ });
  await expect(active).toHaveAttribute('aria-current', 'page');
  const activeColor = await active.evaluate(element => getComputedStyle(element).backgroundColor);
  const inactiveColor = await inactive.evaluate(element => getComputedStyle(element).backgroundColor);
  expect(activeColor).not.toBe(inactiveColor);

  const explorer = page.locator('#category-explorer');
  const initialCount = await explorer.locator('[data-tree-item-id]').count();
  expect(initialCount).toBeGreaterThan(0);
  const initialRevision = await page.locator('.board-counts').innerText();
  const leaf = (await explorer.locator('[data-tree-item-id] .node-button > span').first().innerText()).trim();
  await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Expand all', exact: true })).toBeEnabled();
  expect(await explorer.locator('[data-tree-item-id]').count()).toBeLessThan(initialCount);

  await page.getByLabel('Search items and categories').fill(leaf);
  await expect(explorer).toContainText(leaf);
  await expect(page.getByRole('button', { name: 'Expand all', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
  await page.getByRole('button', { name: 'Expand all', exact: true }).click();
  await expect(explorer.locator('[data-tree-item-id]')).toHaveCount(initialCount);
  expect(await page.locator('.board-counts').innerText()).toBe(initialRevision);
});

test('navigation distinguishes active, inactive and keyboard focus in light and dark themes', async ({ page }) => {
  await page.goto('/');
  // The initial page navigation can resolve before the standalone IndexedDB
  // workspace/store has opened. Wait for the actual loaded board first.
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  const before = await storage(page);
  const nav = page.getByRole('navigation', { name: 'Board views' });
  const active = nav.getByRole('button', { name: 'Canvas', exact: true });
  const inactive = nav.getByRole('button', { name: /^History/ });
  for (const theme of ['light', 'dark']) {
    await page.getByLabel('Appearance', { exact: true }).selectOption(theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(active).toHaveAttribute('aria-current', 'page');
    const activeColor = await active.evaluate(element => getComputedStyle(element).backgroundColor);
    const inactiveColor = await inactive.evaluate(element => getComputedStyle(element).backgroundColor);
    expect(activeColor).not.toBe(inactiveColor);
    await nav.getByRole('button', { name: /^List / }).focus();
    await page.keyboard.press('Tab');
    await expect(inactive).toBeFocused();
    expect(await inactive.evaluate(element => getComputedStyle(element).outlineStyle)).not.toBe('none');
  }
  expect(await storage(page)).toEqual(before);
});

test('global Explorer collapse retains the selected nested item without a workspace write', async ({ page }) => {
  await page.goto('/');
  const explorer = page.locator('#category-explorer');
  const selected = explorer.locator('[data-tree-item-id="example-development-0"] .node-button');
  const other = explorer.locator('[data-tree-item-id="example-apps-0"]');
  await selected.click();
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  const unchanged = await storage(page);
  await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
  await expect(selected).toBeVisible();
  await expect(other).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Expand all', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Expand all', exact: true }).click();
  await expect(other).toBeVisible();
  await page.getByRole('button', { name: 'Collapse all', exact: true }).click();
  await expect(other).toHaveCount(0);
  // A different selection from List reveals that item's hidden Explorer path.
  await page.getByRole('navigation', { name: 'Board views' })
    .getByRole('button', { name: /^List / }).click();
  await page.locator('[data-node-id="example-apps-0"] .node-button').click();
  await expect(other).toBeVisible();
  expect(await storage(page)).toEqual(unchanged);
});

test('right-side review requires saved exact operation and human decision', async ({ page }) => {
  await page.goto('/');
  const fixture = readWorkspace();
  const proposal = fixture.proposals.find(item => item.boardId === 'board-parity' && item.status === 'pending');
  expect(proposal).toBeDefined();
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await storage(page, fixture);
  await page.reload();
  await expect(page.locator('.board-counts')).toContainText('Revision 3');
  await page.getByRole('navigation', { name: 'Board views' })
    .getByRole('button', { name: /^List / }).click();
  await page.locator('[data-node-id="alpha"] .node-button').click();
  const shortcut = page.locator('.review-inbox-shortcut > button');
  await expect(shortcut).toContainText('1 pending');
  await shortcut.click();
  const inbox = page.getByRole('complementary', { name: 'Review inbox' });
  await expect(inbox).toBeVisible();
  await expect(inbox.getByText(proposal!.summary, { exact: true })).toBeVisible();
  await inbox.getByRole('button', { name: 'Close review inbox' }).click();
  await expect(inbox).toHaveCount(0);
  await expect(shortcut).toBeFocused();
  await shortcut.click();
  const reviewButton = inbox.getByRole('button', { name: `Review notification ID ${proposal!.id}` });
  await reviewButton.focus();
  await page.keyboard.press('Delete');
  await expect(page.getByRole('dialog', { name: 'Confirm change' })).toHaveCount(0);
  expect(await storage(page)).toEqual(fixture);
  await reviewButton.click();
  await expect(inbox.getByRole('region', { name: 'Proposal review' })).toBeVisible();
  expect(await storage(page)).toEqual(fixture); // Review itself never writes.
  await inbox.getByRole('button', { name: 'Reject proposal' }).click();
  await expect(inbox.getByText('No pending requests.')).toBeVisible();
  await expect(shortcut).toBeFocused();
  await expect(page.getByRole('status', { name: 'Operation notification' })).toContainText('Proposal rejected.');
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(page.locator('.mutation-notice')).toHaveCount(0);
});

test('synthetic connected backup result has a visible dismissible notification', async ({ page }) => {
  await page.goto('/');
  let workspace = readWorkspace();
  let backupCalls = 0;
  const path = 'C:\\Synthetic\\backups\\workspace-fixture.sqlite';
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-ux-test-only'));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as { method: string; payload: Record<string, unknown> };
    let response: unknown;
    if (request.method === 'runtimeInfo') {
      response = { result: { mode: 'connected' } };
    } else if (request.method === 'backup') {
      backupCalls++;
      response = { result: { path } }; // No real filesystem operation.
    } else {
      const value = dispatch(workspace, request.method, request.payload, 'human');
      workspace = value.workspace;
      response = { result: value.result };
    }
    await route.fulfill({ json: response });
  });
  await page.reload();
  // Connected RPC fixture is named Parity fixture, not the browser's sample board.
  await expect(page.getByRole('heading', { name: workspace.boards['board-parity']!.board.name, exact: true })).toBeVisible();
  await expect(page.locator('.connection-status')).toHaveText('Connected: connected');
  await page.getByRole('button', { name: 'Board settings', exact: true }).click();
  await page.getByRole('button', { name: 'Create backup', exact: true }).click();
  const toast = page.getByRole('status', { name: 'Operation notification' });
  await expect(toast).toContainText('Backup complete');
  await expect(toast).toContainText(path);
  expect(backupCalls).toBe(1);
  await page.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(toast).toHaveCount(0);
});

test('visible connected workspace notices a newly saved agent proposal without manual refresh', async ({ page }) => {
  await page.goto('/');
  let workspace = readWorkspace();
  const calls: string[] = [];
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-notification-only'));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as { method: string; payload: Record<string, unknown> };
    calls.push(request.method);
    if (request.method === 'runtimeInfo') {
      await route.fulfill({ json: { result: { mode: 'connected' } } });
      return;
    }
    const outcome = dispatch(workspace, request.method, request.payload, 'human');
    workspace = outcome.workspace;
    await route.fulfill({ json: { result: outcome.result } });
  });
  await page.reload();
  const shortcut = page.locator('.review-inbox-shortcut > button');
  await expect(shortcut).toContainText('1 pending');
  await expect(shortcut.locator('span')).toHaveAttribute('aria-live', 'polite');
  const revision = workspace.boards['board-parity']!.board.revision;
  const saved = dispatch(workspace, 'propose', {
    boardId: 'board-parity', expectedRevision: revision,
    idempotencyKey: 'external-agent-after-window-open',
    operation: { type: 'edit', id: 'beta', changes: { notes: 'New external review' } },
  }, 'agent');
  workspace = saved.workspace;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(shortcut).toContainText('2 pending');
  await shortcut.click();
  const inbox = page.getByRole('complementary', { name: 'Review inbox' });
  await expect(inbox.getByRole('button', { name: `Review notification ID ${saved.result.id}` })).toBeVisible();
  expect(workspace.boards['board-parity']!.board.revision).toBe(revision);
  expect(workspace.proposals.find(proposal => proposal.id === saved.result.id)?.status).toBe('pending');
  expect(calls.filter(method => ['accept', 'reject', 'commit'].includes(method))).toEqual([]);
});

test('blank connected backup response cannot produce a success notification', async ({ page }) => {
  await page.goto('/');
  let workspace = readWorkspace();
  let backupCalls = 0;
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-invalid-backup'));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as { method: string; payload: Record<string, unknown> };
    if (request.method === 'runtimeInfo') {
      await route.fulfill({ json: { result: { mode: 'connected' } } });
      return;
    }
    if (request.method === 'backup') {
      backupCalls++;
      await route.fulfill({ json: { result: { path: '   ' } } });
      return;
    }
    const outcome = dispatch(workspace, request.method, request.payload, 'human');
    workspace = outcome.workspace;
    await route.fulfill({ json: { result: outcome.result } });
  });
  await page.reload();
  await page.getByRole('navigation', { name: 'Board views' })
    .getByRole('button', { name: 'Board settings' }).click();
  await page.getByRole('button', { name: 'Create backup', exact: true }).click();
  const notice = page.getByRole('alert', { name: 'Action needs attention' });
  await expect(notice).toContainText('Backup could not be completed.');
  await expect(page.getByText('Backup complete', { exact: true })).toHaveCount(0);
  expect(backupCalls).toBe(1);
  await notice.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(notice).toHaveCount(0);
});
