import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { openBoardTools } from './board-tools';
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';
import { validateBoard } from '../../packages/core/model.mjs';
import type { Board } from '../../packages/contracts/index';

type Fixture = ReturnType<typeof readWorkspace>;
type Rpc = { method: string; payload: Record<string, unknown> };
const boardId = 'board-parity';
const record = (workspace: Fixture) => workspace.boards[boardId]!;
const node = (workspace: Fixture, id: string) => record(workspace).board.nodes.find(item => item.id === id)!;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const row = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`);
const review = (page: Page) => page.getByRole('region', { name: 'Proposal review', exact: true });
const byId = (board: Board) => ({ ...board, nodes: [...board.nodes].sort((a, b) => a.id.localeCompare(b.id)) });
const pending = (workspace: Fixture) => workspace.proposals.find(proposal => proposal.boardId === boardId && proposal.status === 'pending')!;

// Disposable real-origin IndexedDB setup and observation only. Actions under
// test use rendered React controls, the real BrowserStore, and existing service.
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
async function seed(page: Page, workspace: Fixture) {
  await storage(page, workspace);
  await page.reload();
  await ready(page, record(workspace).board.revision);
}
async function requests(page: Page) {
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^Change requests/ }).click();
}
async function openProposal(page: Page, id: string) {
  await requests(page);
  await button(page, `Review proposal ID ${id}`).click();
  await expect(review(page)).toBeVisible();
  await expect(button(page, 'Refresh boards')).toBeEnabled();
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
    const state = window as unknown as { holdApprovalTest: boolean; approvalTestReleased: Promise<void> };
    state.holdApprovalTest = true;
    const db = await new Promise<IDBDatabase>(resolve => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
    });
    const tx = db.transaction('state', 'readwrite');
    state.approvalTestReleased = new Promise<void>(resolve => { tx.oncomplete = () => { db.close(); resolve(); }; });
    const pump = () => { if (state.holdApprovalTest) tx.objectStore('state').get('workspace').onsuccess = pump; };
    pump();
  });
}
async function unlockStorage(page: Page) {
  await page.evaluate(async () => {
    const state = window as unknown as { holdApprovalTest: boolean; approvalTestReleased: Promise<void> };
    state.holdApprovalTest = false;
    await state.approvalTestReleased;
  });
}
async function expectLocked(page: Page) {
  for (const name of ['Undo', 'Redo', 'Create item', 'Create category', 'Move selected nodes', 'Delete selected nodes', 'Merge category', 'Refresh boards']) {
    const control = button(page, name);
    if (await control.count()) await expect(control).toBeDisabled();
  }
  await expect(page.locator('.board-action-menu button').first()).toBeDisabled();
  await expect(page.getByLabel('Board', { exact: true })).toBeDisabled();
}
async function connected(page: Page, invoke: (request: Rpc) => Promise<unknown>) {
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-approval-test-only'));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as Rpc;
    const response = request.method === 'runtimeInfo' ? { result: { mode: 'connected' } } : await invoke(request);
    await route.fulfill({ json: response });
  });
  await page.reload();
  await ready(page);
}

let errors: string[];
test.beforeEach(async ({ page }) => {
  errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (['warning', 'error'].includes(message.type())) errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
  await seed(page, readWorkspace());
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List / }).click(); // Existing approval selectors use list rows.
});
test.afterEach(() => { expect(errors).toEqual([]); });

const operations = [
  { name: 'move', action: 'Move selected nodes', source: 'alpha', select: 'Move to', operation: { type: 'move', ids: ['alpha'], parentId: 'delivery' } },
  { name: 'merge', action: 'Merge category', source: 'planning', select: 'Merge into', operation: { type: 'merge', sourceId: 'planning', targetId: 'delivery' } },
  { name: 'delete', action: 'Delete selected nodes', source: 'planning', select: null, operation: { type: 'delete', ids: ['planning'] } },
] as const;

for (const scenario of operations) {
  test(`${scenario.name}: draft cancel, inert proposal, separate approval, one history entry and Undo`, async ({ page }, info) => {
    const before = await storage(page);
    await row(page, scenario.source).getByRole('button').click();
    await button(page, scenario.action).click();
    let form = page.getByRole('form', { name: scenario.action, exact: true });
    if (scenario.select) await form.getByLabel(scenario.select, { exact: true }).selectOption('delivery');
    await form.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(await storage(page)).toEqual(before);
    await button(page, scenario.action).click();
    form = page.getByRole('form', { name: scenario.action, exact: true });
    if (scenario.select) await form.getByLabel(scenario.select, { exact: true }).selectOption('delivery');
    await form.getByRole('button', { name: 'Create proposal', exact: true }).click();
    await expect(review(page)).toBeVisible();
    await ready(page);
    const proposed = await storage(page);
    const proposal = proposed.proposals.find(item => !before.proposals.some(previous => previous.id === item.id))!;
    expect(proposal).toMatchObject({ boardId, baseRevision: 3, status: 'pending', actor: 'human', operation: scenario.operation });
    expect(proposal.idempotencyKey).toMatch(/^ui_[0-9a-f-]{36}$/);
    expect(proposed.boards).toEqual(before.boards);
    expect(proposed.proposals).toHaveLength(before.proposals.length + 1);
    expect(proposed.sequence).toBe(before.sequence + 1);
    expect(JSON.parse(await review(page).getByLabel('Exact operation', { exact: true }).innerText())).toEqual(scenario.operation);
    if (scenario.name === 'delete') {
      expect(proposal.affected.slice().sort()).toEqual(['alpha', 'beta', 'nested', 'planning']);
      await expect(review(page)).toContainText('4 nodes');
    }
    await page.screenshot({ path: info.outputPath(`${scenario.name}-review.png`), fullPage: true });
    await button(page, 'Cancel review').click();
    expect(await storage(page)).toEqual(proposed);
    await openProposal(page, proposal.id);
    expect(await storage(page)).toEqual(proposed);
    await button(page, 'Approve change').click();
    await ready(page, 4);
    const after = await storage(page);
    expect(after.proposals.find(item => item.id === proposal.id)).toMatchObject({ status: 'committed', committedRevision: 4 });
    expect(after.sequence).toBe(proposed.sequence + 1);
    expect(record(after).history).toHaveLength(record(before).history.length + 1);
    expect(record(after).history.at(-1)).toMatchObject({ kind: 'commit', actor: 'human', revision: 4 });
    expect(record(after).undo).toHaveLength(record(before).undo.length + 1);
    expect(record(after).redo).toEqual([]);
    expect(after.boards['board-second']).toEqual(before.boards['board-second']);
    expect(after.boards['board-empty']).toEqual(before.boards['board-empty']);
    if (scenario.name === 'move') {
      expect(node(after, 'alpha').parentId).toBe('delivery');
      expect(node(after, 'beta')).toEqual(node(before, 'beta'));
    } else if (scenario.name === 'merge') {
      expect(record(after).board.nodes.some(item => item.id === 'planning')).toBe(false);
      expect(node(after, 'nested').parentId).toBe('delivery');
      expect(node(after, 'beta').parentId).toBe('delivery');
      expect(node(after, 'alpha').parentId).toBe('nested');
      expect(node(after, 'delivery').origins).toContainEqual(expect.objectContaining({ id: 'planning', data: { purpose: 'plan' } }));
    } else expect(record(after).board.nodes.map(item => item.id).sort()).toEqual(['delivery', 'loose']);
    validateBoard(record(after).board);
    await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^History/ }).click();
    await expect(page.getByRole('list', { name: 'Board history' }).getByRole('listitem')).toHaveCount(record(before).history.length + 1);
    await page.reload();
    await ready(page, 4);
    expect(await storage(page)).toEqual(after);
    await button(page, 'Undo').click();
    await ready(page, 5);
    const undone = await storage(page);
    expect(byId(record(undone).board)).toEqual(byId({ ...record(before).board, revision: 5 }));
    expect(record(undone).history).toHaveLength(record(before).history.length + 2);
    expect(record(undone).history.at(-1)).toMatchObject({ kind: 'undo', revision: 5 });
    expect(undone.proposals.find(item => item.id === proposal.id)?.status).toBe('committed');
  });
}

test('move and merge destination choices exclude self and related categories', async ({ page }) => {
  const before = await storage(page);
  await row(page, 'planning').getByRole('button').click();
  await row(page, 'alpha').getByRole('button').click({ modifiers: ['Shift'] });
  await button(page, 'Move selected nodes').click();
  let form = page.getByRole('form', { name: 'Move selected nodes' });
  let values = await form.getByLabel('Move to', { exact: true }).locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  expect(values).toContain('delivery');
  expect(values).not.toContain('planning');
  expect(values).not.toContain('nested');
  expect(values).not.toContain('alpha');
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await row(page, 'nested').getByRole('button').click();
  await button(page, 'Merge category').click();
  form = page.getByRole('form', { name: 'Merge category' });
  values = await form.getByLabel('Merge into', { exact: true }).locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  expect(values.filter(Boolean)).toEqual(['delivery']);
  await form.getByRole('button', { name: 'Cancel', exact: true }).click();
  await row(page, 'planning').getByRole('button').click();
  await button(page, 'Merge category').click();
  values = await page.getByLabel('Merge into', { exact: true }).locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value));
  expect(values.filter(Boolean)).toEqual(['delivery']);
  expect(await storage(page)).toEqual(before);
});

test('approved multiselect move keeps selected descendants with their ancestor and Undo restores structure and layout', async ({ page }) => {
  const before = await storage(page);
  await row(page, 'planning').getByRole('button').click();
  await row(page, 'alpha').getByRole('button').click({ modifiers: ['Shift'] });
  await row(page, 'loose').getByRole('button').click({ modifiers: ['Shift'] });
  await expect(page.locator('.selection-status')).toContainText('3 selected');
  await button(page, 'Move selected nodes').click();
  const form = page.getByRole('form', { name: 'Move selected nodes' });
  await form.getByLabel('Move to', { exact: true }).selectOption('delivery');
  await form.getByRole('button', { name: 'Create proposal', exact: true }).click();
  await expect(review(page)).toBeVisible();
  await ready(page);
  const operation = { type: 'move', ids: ['planning', 'loose'], parentId: 'delivery' };
  expect(JSON.parse(await review(page).getByLabel('Exact operation').innerText())).toEqual(operation);
  const proposed = await storage(page);
  expect(proposed.boards).toEqual(before.boards);
  const proposal = proposed.proposals.find(item => !before.proposals.some(previous => previous.id === item.id))!;
  expect(proposal.operation).toEqual(operation);
  await button(page, 'Approve change').click();
  await ready(page, 4);
  const after = await storage(page);
  expect(node(after, 'planning').parentId).toBe('delivery');
  expect(node(after, 'loose').parentId).toBe('delivery');
  expect(node(after, 'nested').parentId).toBe('planning');
  expect(node(after, 'alpha').parentId).toBe('nested');
  expect(node(after, 'beta').parentId).toBe('planning');
  expect(record(after).history).toHaveLength(record(before).history.length + 1);
  expect(record(after).history.at(-1)).toMatchObject({ kind: 'commit', revision: 4 });
  expect(record(after).undo).toHaveLength(record(before).undo.length + 1);
  expect(after.sequence).toBe(proposed.sequence + 1);
  expect(after.proposals.find(item => item.id === proposal.id)).toMatchObject({ status: 'committed', committedRevision: 4 });
  validateBoard(record(after).board);
  await button(page, 'Undo').click();
  await ready(page, 5);
  const undone = await storage(page);
  expect(byId(record(undone).board)).toEqual(byId({ ...record(before).board, revision: 5 }));
  expect(record(undone).board.layout).toEqual(record(before).board.layout);
  expect(record(undone).history).toHaveLength(record(before).history.length + 2);
  expect(record(undone).history.at(-1)).toMatchObject({ kind: 'undo', revision: 5 });
});

test('duplicate-label source and destination choices preserve stable IDs', async ({ page }) => {
  const before = await storage(page);
  for (const id of ['planning', 'nested', 'delivery']) node(before, id).label = 'Same category';
  await seed(page, before);
  await row(page, 'beta').getByRole('button').click();
  await button(page, 'Move selected nodes').click();
  const form = page.getByRole('form', { name: 'Move selected nodes' });
  // IDs remain exact option values; only identical full display paths
  // require an ID suffix. Nested categories use their readable ancestry.
  const choices = form.getByLabel('Move to', { exact: true });
  await expect(choices.locator('option[value="planning"]')).toHaveText('Same category · planning');
  await expect(choices.locator('option[value="nested"]')).toHaveText('Same category / Same category');
  await expect(choices.locator('option[value="delivery"]')).toHaveText('Same category · delivery');
  await choices.selectOption('delivery');
  await form.getByRole('button', { name: 'Create proposal' }).click();
  await expect(review(page)).toBeVisible();
  expect(JSON.parse(await review(page).getByLabel('Exact operation').innerText())).toEqual({ type: 'move', ids: ['beta'], parentId: 'delivery' });
  await button(page, 'Approve change').click();
  await ready(page, 4);
  const after = await storage(page);
  expect(node(after, 'beta')).toEqual({ ...node(before, 'beta'), parentId: 'delivery' });
  expect(node(after, 'alpha')).toEqual(node(before, 'alpha'));
  expect(node(after, 'nested').parentId).toBe('planning');
});

for (const decision of ['reject', 'accept'] as const) {
  test(`human can ${decision} an exact agent-origin proposal while operation content stays inert`, async ({ page }, info) => {
    const before = await storage(page);
    const proposal = pending(before);
    proposal.operation = { type: 'edit', id: 'beta', changes: { notes: '<img src=x onerror=alert(1)>\n<script>untrusted operation</script>' } };
    await seed(page, before);
    await openProposal(page, proposal.id);
    await expect(review(page)).toContainText('Agent');
    await expect(review(page)).toContainText(proposal.id);
    expect(JSON.parse(await review(page).getByLabel('Exact operation').innerText())).toEqual(proposal.operation);
    await expect(review(page).locator('img, script')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('HIDDEN_IDEMPOTENCY');
    await expect(page.locator('body')).not.toContainText('HIDDEN_TRANSPORT');
    expect(await storage(page)).toEqual(before);
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`agent-${decision}-mobile.png`), fullPage: true });
    await button(page, decision === 'reject' ? 'Reject proposal' : 'Approve change').click();
    await ready(page, decision === 'reject' ? 3 : 4);
    const after = await storage(page);
    expect(after.sequence).toBe(before.sequence + 1);
    const closed = after.proposals.find(item => item.id === proposal.id)!;
    expect(closed.status).toBe(decision === 'reject' ? 'rejected' : 'committed');
    expect(closed.resolvedAt).toBeTruthy();
    if (decision === 'reject') {
      expect(after.boards).toEqual(before.boards);
      expect(after.proposals).toEqual(before.proposals.map(item => item.id === proposal.id ? { ...item, status: 'rejected', resolvedAt: closed.resolvedAt } : item));
    } else {
      expect(node(after, 'beta').notes).toBe(proposal.operation.changes.notes);
      expect(record(after).history).toHaveLength(record(before).history.length + 1);
      expect(record(after).history.at(-1)).toMatchObject({ actor: 'agent', revision: 4 });
      await button(page, 'Undo').click();
      await ready(page, 5);
      expect(byId(record(await storage(page)).board)).toEqual(byId({ ...record(before).board, revision: 5 }));
    }
  });
}

test('closed proposal summaries have no review action and do not mutate the workspace', async ({ page }) => {
  const before = await storage(page);
  await requests(page);
  for (const proposal of before.proposals) {
    const control = button(page, `Review proposal ID ${proposal.id}`);
    if (proposal.status === 'pending') await expect(control).toBeEnabled();
    else await expect(control).toHaveCount(0);
  }
  expect(await storage(page)).toEqual(before);
});

test('proposal creation on a stale draft refuses without replay or adding a proposal', async ({ page, context }) => {
  await row(page, 'alpha').getByRole('button').click();
  await button(page, 'Move selected nodes').click();
  await page.getByLabel('Move to', { exact: true }).selectOption('delivery');
  const other = await context.newPage();
  await other.goto('/');
  await ready(other);
  await rename(other, 'Concurrent revision');
  const concurrent = await storage(other);
  await button(page, 'Create proposal').click();
  await ready(page, 4);
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('form')).toHaveCount(0);
  expect(await storage(page)).toEqual(concurrent);
  await button(page, 'Refresh boards').click();
  await ready(page, 4);
  expect(await storage(page)).toEqual(concurrent);
  await other.close();
});

for (const concurrentAction of ['stale', 'reject', 'accept'] as const) for (const decision of ['accept', 'reject'] as const) {
  test(`open review ${decision} refuses after another tab makes proposal ${concurrentAction}, with no replay`, async ({ page, context }) => {
    const proposal = pending(await storage(page));
    await openProposal(page, proposal.id);
    const other = await context.newPage();
    await other.goto('/');
    await ready(other);
    if (concurrentAction === 'stale') await rename(other, 'Changed while reviewing');
    else {
      await openProposal(other, proposal.id);
      await button(other, concurrentAction === 'accept' ? 'Approve change' : 'Reject proposal').click();
      await ready(other, concurrentAction === 'accept' ? 4 : 3);
    }
    const concurrent = await storage(other);
    await button(page, decision === 'accept' ? 'Approve change' : 'Reject proposal').click();
    await ready(page, record(concurrent).board.revision);
    await expect(page.getByRole('alert')).toBeVisible();
    expect(await storage(page)).toEqual(concurrent);
    await expect(button(page, 'Approve change')).toHaveCount(0);
    await expect(button(page, 'Reject proposal')).toHaveCount(0);
    await button(page, 'Refresh boards').click();
    await ready(page, record(concurrent).board.revision);
    expect(await storage(page)).toEqual(concurrent);
    await other.close();
  });
}

test('manual refresh invalidates an approval draft after the board revision changes', async ({ page, context }) => {
  await row(page, 'planning').getByRole('button').click();
  await button(page, 'Delete selected nodes').click();
  const other = await context.newPage();
  await other.goto('/');
  await ready(other);
  await rename(other, 'Changed before draft submission');
  const concurrent = await storage(other);
  await button(page, 'Refresh boards').click();
  await ready(page, 4);
  await expect(page.getByRole('form')).toHaveCount(0);
  expect(await storage(page)).toEqual(concurrent);
  await other.close();
});

for (const method of ['propose', 'accept', 'reject'] as const) {
  test(`${method} synchronous busy guard prevents same-turn duplicates during real IndexedDB delay`, async ({ page }) => {
    const before = await storage(page);
    if (method === 'propose') {
      await row(page, 'alpha').getByRole('button').click();
      await button(page, 'Move selected nodes').click();
      await page.getByLabel('Move to', { exact: true }).selectOption('delivery');
    } else await openProposal(page, pending(before).id);
    await lockStorage(page);
    try {
      if (method === 'propose') {
        await page.getByRole('form', { name: 'Move selected nodes' }).evaluate(element => {
          (element as HTMLFormElement).requestSubmit();
          (element as HTMLFormElement).requestSubmit();
        });
      } else {
        await button(page, method === 'accept' ? 'Approve change' : 'Reject proposal').evaluate(element => {
          // Synthetic same-turn activation supplements normal rendered inputs.
          (element as HTMLButtonElement).click();
          (element as HTMLButtonElement).click();
        });
      }
      await expectLocked(page);
      await expect(button(page, method === 'propose' ? 'Create proposal' : method === 'accept' ? 'Approve change' : 'Reject proposal')).toBeDisabled();
      await expect(button(page, method === 'propose' ? 'Cancel' : 'Cancel review')).toBeDisabled();
    } finally { await unlockStorage(page); }
    await ready(page, method === 'accept' ? 4 : 3);
    const after = await storage(page);
    expect(after.sequence).toBe(before.sequence + 1);
    expect(after.proposals).toHaveLength(before.proposals.length + (method === 'propose' ? 1 : 0));
    expect(record(after).history).toHaveLength(record(before).history.length + (method === 'accept' ? 1 : 0));
    if (method !== 'accept') expect(after.boards).toEqual(before.boards);
  });
}

for (const decision of ['accept', 'reject'] as const) {
  test(`connected ${decision} sends exact proposal payloads and keeps lock through post-resolution refresh failure`, async ({ page }) => {
    let workspace = readWorkspace();
    const browserBefore = await storage(page);
    const calls: Rpc[] = [];
    let holdRefresh = false;
    let release!: () => void;
    let observed!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const requested = new Promise<void>(resolve => { observed = resolve; });
    await connected(page, async request => {
      calls.push(request);
      if (holdRefresh && request.method === 'getBoard') {
        observed();
        await held;
        return { error: { code: 'PRIVATE_CODE', message: 'HIDDEN_PATH_AND_TOKEN', details: 'HIDDEN_DETAILS' } };
      }
      const next = dispatch(workspace, request.method, request.payload);
      workspace = next.workspace;
      if (request.method === decision) holdRefresh = true;
      return { result: next.result };
    });
    await row(page, 'alpha').getByRole('button').click();
    await button(page, 'Move selected nodes').click();
    await page.getByLabel('Move to', { exact: true }).selectOption('delivery');
    await button(page, 'Create proposal').click();
    await expect(review(page)).toBeVisible();
    const created = workspace.proposals.at(-1)!;
    const proposed = structuredClone(workspace);
    await button(page, decision === 'accept' ? 'Approve change' : 'Reject proposal').click();
    await requested;
    try { await expectLocked(page); } finally { release(); }
    await expect(page.getByText('Workspace unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toBeVisible();
    await expect(page.locator('[data-node-id]')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('HIDDEN_');
    await expect(page.locator('body')).not.toContainText('PRIVATE_CODE');
    expect(calls.filter(request => request.method === 'propose')).toEqual([{ method: 'propose', payload: { boardId, expectedRevision: 3, idempotencyKey: created.idempotencyKey, operation: { type: 'move', ids: ['alpha'], parentId: 'delivery' } } }]);
    expect(created.idempotencyKey).toMatch(/^ui_[0-9a-f-]{36}$/);
    expect(calls.filter(request => request.method === decision)).toEqual([{ method: decision, payload: { proposalId: created.id } }]);
    expect(calls.filter(request => request.method === 'commit')).toEqual([]);
    expect(workspace.proposals.find(item => item.id === created.id)?.status).toBe(decision === 'accept' ? 'committed' : 'rejected');
    expect(record(workspace).board.revision).toBe(decision === 'accept' ? 4 : 3);
    expect(record(workspace).history).toHaveLength(record(proposed).history.length + (decision === 'accept' ? 1 : 0));
    if (decision === 'reject') expect(workspace.boards).toEqual(proposed.boards);
    expect(await storage(page)).toEqual(browserBefore);
  });
}

test('connected exact getProposal payload displays only the returned operation and never transport secrets', async ({ page }) => {
  let workspace = readWorkspace();
  const proposal = pending(workspace);
  const calls: Rpc[] = [];
  await connected(page, async request => {
    calls.push(request);
    const next = dispatch(workspace, request.method, request.payload);
    workspace = next.workspace;
    return { result: next.result };
  });
  await openProposal(page, proposal.id);
  expect(calls.filter(request => request.method === 'getProposal')).toEqual([{ method: 'getProposal', payload: { proposalId: proposal.id } }]);
  expect(JSON.parse(await review(page).getByLabel('Exact operation').innerText())).toEqual(proposal.operation);
  await expect(page.locator('body')).not.toContainText('HIDDEN_IDEMPOTENCY');
  await expect(page.locator('body')).not.toContainText('HIDDEN_TRANSPORT');
  expect(calls.filter(request => ['propose', 'accept', 'reject', 'commit'].includes(request.method))).toEqual([]);
});

for (const changedField of ['id', 'boardId', 'baseRevision', 'status', 'operation'] as const) {
  test(`connected review refuses an unseen ${changedField} change before approval`, async ({ page }) => {
    let workspace = readWorkspace();
    const before = structuredClone(workspace);
    const proposal = pending(workspace);
    const calls: Rpc[] = [];
    let proposalReads = 0;
    await connected(page, async request => {
      calls.push(request);
      const next = dispatch(workspace, request.method, request.payload);
      workspace = next.workspace;
      if (request.method === 'getProposal' && ++proposalReads > 1) {
        const result = structuredClone(next.result);
        if (changedField === 'id') result.id = 'different-proposal';
        else if (changedField === 'boardId') result.boardId = 'board-second';
        else if (changedField === 'baseRevision') result.baseRevision = 2;
        else if (changedField === 'status') result.status = 'rejected';
        else result.operation = { type: 'delete', ids: ['planning'] };
        return { result };
      }
      return { result: next.result };
    });
    await openProposal(page, proposal.id);
    expect(JSON.parse(await review(page).getByLabel('Exact operation').innerText())).toEqual(proposal.operation);
    await button(page, 'Approve change').click();
    await expect(page.getByRole('alert')).toBeVisible();
    await ready(page);
    expect(calls.filter(request => ['accept', 'reject', 'propose', 'commit'].includes(request.method))).toEqual([]);
    expect(workspace).toEqual(before);
    await expect(button(page, 'Approve change')).toHaveCount(0);
  });
}

for (const method of ['getProposal', 'propose', 'accept', 'reject'] as const) {
  test(`connected ${method} private failure remains generic and never replays`, async ({ page }) => {
    let workspace = readWorkspace();
    const before = structuredClone(workspace);
    const calls: Rpc[] = [];
    await connected(page, async request => {
      calls.push(request);
      if (request.method === method) return { error: { code: 'PRIVATE_CODE', message: 'HIDDEN_PATH_AND_TOKEN', details: 'HIDDEN_DETAILS' } };
      const next = dispatch(workspace, request.method, request.payload);
      workspace = next.workspace;
      return { result: next.result };
    });
    if (method === 'propose') {
      await row(page, 'alpha').getByRole('button').click();
      await button(page, 'Move selected nodes').click();
      await page.getByLabel('Move to', { exact: true }).selectOption('delivery');
      await button(page, 'Create proposal').click();
    } else {
      await requests(page);
      await button(page, `Review proposal ID ${pending(workspace).id}`).click();
      if (method !== 'getProposal') {
        await expect(review(page)).toBeVisible();
        await button(page, method === 'accept' ? 'Approve change' : 'Reject proposal').click();
      }
    }
    await expect(page.getByRole('alert')).toBeVisible();
    await ready(page);
    await expect(page.locator('body')).not.toContainText('HIDDEN_PATH');
    await expect(page.locator('body')).not.toContainText('HIDDEN_DETAILS');
    await expect(page.locator('body')).not.toContainText('PRIVATE_CODE');
    expect(calls.filter(request => request.method === method)).toHaveLength(1);
    expect(workspace).toEqual(before);
    await button(page, 'Refresh boards').click();
    await ready(page);
    expect(calls.filter(request => request.method === method)).toHaveLength(1);
    expect(workspace).toEqual(before);
  });
}
