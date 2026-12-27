import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { createWorkspace, dispatch } from '../../packages/service/workspace.mjs';

type Stored = {
  sequence: number;
  boards: Record<string, { board: {
    revision: number; nodes: { id: string; label: string }[];
  }; reviewPolicy?: { revision: number; defaultMode: string; overrides: Record<string, string> };
    history: { kind: string }[] }>;
  proposals: { id: string; status: string; operation: { type: string } }[];
};

async function stored(page: Page): Promise<Stored> {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('hierarchy-board-v1', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<Stored>((resolve, reject) => {
        const tx = db.transaction('state', 'readonly');
        const req = tx.objectStore('state').get('workspace');
        req.onsuccess = () => resolve(req.result as Stored);
        req.onerror = () => reject(req.error);
      });
    } finally { db.close(); }
  });
}

const nav = (page: Page) => page.getByRole('navigation', { name: 'Board views' });

test('policy settings require separate confirmation and strict creation opens saved owner review', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape' })).toBeVisible();
  const boardId = 'board-example';
  await nav(page).getByRole('button', { name: 'Board settings' }).click();
  await expect(page.getByLabel('Policy scope')).toHaveValue('');
  await expect(page.getByLabel('Low-risk owner changes')).toHaveValue('standard');
  const before = await stored(page);
  await page.getByLabel('Low-risk owner changes').selectOption('review');
  await page.getByRole('button', { name: 'Review policy change' }).click();
  await expect(page.getByRole('group', { name: 'Confirm review policy change' })).toBeVisible();
  expect(await stored(page)).toEqual(before);
  await page.getByRole('button', { name: 'Apply reviewed policy' }).click();
  await expect(page.getByRole('status', { name: 'Operation notification' })).toContainText('Review policy saved.');
  let state = await stored(page);
  expect(state.boards[boardId]!.reviewPolicy).toMatchObject({ revision: 1, defaultMode: 'review' });
  expect(state.boards[boardId]!.history.at(-1)?.kind).toBe('policy');
  expect(state.boards[boardId]!.board.revision).toBe(0);

  await nav(page).getByRole('button', { name: 'Canvas', exact: true }).click();
  await page.getByRole('button', { name: 'Create item', exact: true }).click();
  const form = page.getByRole('form', { name: 'Create item' });
  await form.getByLabel('Name', { exact: true }).fill('Awaiting review');
  await form.getByRole('button', { name: 'Create item' }).click();
  await expect(page.getByRole('region', { name: 'Proposal review' })).toBeVisible();
  state = await stored(page);
  expect(state.boards[boardId]!.board.revision).toBe(0);
  expect(state.boards[boardId]!.board.nodes.some(n => n.label === 'Awaiting review')).toBe(false);
  expect(state.proposals.filter(p => p.status === 'pending' && p.operation.type === 'create')).toHaveLength(1);
  await page.getByRole('button', { name: 'Approve change' }).click();
  await expect(page.locator('.board-counts')).toContainText('Revision 1');
  state = await stored(page);
  expect(state.boards[boardId]!.board.nodes.some(n => n.label === 'Awaiting review')).toBe(true);
  expect(state.boards[boardId]!.reviewPolicy?.revision).toBe(1);
});

test('category overrides can be canceled without writing or weakening mandatory review', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape' })).toBeVisible();
  await nav(page).getByRole('button', { name: 'Board settings' }).click();
  await page.getByLabel('Policy scope').selectOption('development');
  await expect(page.getByLabel('Low-risk owner changes')).toHaveValue('inherit');
  const before = await stored(page);
  await page.getByLabel('Low-risk owner changes').selectOption('standard');
  await page.getByRole('button', { name: 'Review policy change' }).click();
  await page.getByRole('group', { name: 'Confirm review policy change' })
    .getByRole('button', { name: 'Cancel' }).click();
  expect(await stored(page)).toEqual(before);
  await page.getByLabel('Low-risk owner changes').selectOption('review');
  await page.getByRole('button', { name: 'Review policy change' }).click();
  await page.getByRole('button', { name: 'Apply reviewed policy' }).click();
  await expect(page.getByRole('status', { name: 'Operation notification' })).toContainText('Review policy saved.');
  const state = await stored(page);
  expect(state.boards['board-example']!.reviewPolicy?.overrides).toEqual({ development: 'review' });
});

test('failed proposal readback never reports a committed create or replays the request', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Repository landscape' })).toBeVisible();
  const boardId = 'board-example';
  let workspace = dispatch(createWorkspace(), 'setReviewPolicy', {
    boardId, expectedRevision: 0, expectedPolicyRevision: 0,
    scopeNodeId: null, mode: 'review',
  }).workspace;
  const calls: string[] = [];
  await page.route('**/runtime-info', route => route.fulfill({ json: { mode: 'connected' } }));
  await page.evaluate(() => sessionStorage.setItem('hb-ui-access', 'synthetic-review-readback-only'));
  await page.route('**/ui/rpc', async route => {
    const request = route.request().postDataJSON() as {
      method: string; payload?: Record<string, unknown>;
    };
    calls.push(request.method);
    if (request.method === 'runtimeInfo') {
      await route.fulfill({ json: { result: { mode: 'connected' } } });
      return;
    }
    if (request.method === 'getProposal') {
      await route.fulfill({ json: {
        error: { code: 'PRIVATE_REVIEW_ERROR', message: 'PRIVATE_REVIEW_TOKEN' },
      } });
      return;
    }
    try {
      const outcome = dispatch(workspace, request.method, request.payload ?? {}, 'human');
      workspace = outcome.workspace;
      await route.fulfill({ json: { result: outcome.result } });
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'REQUEST_ERROR';
      await route.fulfill({ json: { error: { code, message: 'Synthetic operation refused' } } });
    }
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Repository landscape' })).toBeVisible();
  await page.getByRole('button', { name: 'Create item', exact: true }).click();
  const form = page.getByRole('form', { name: 'Create item' });
  await form.getByLabel('Name', { exact: true }).fill('Review readback failure');
  await form.getByRole('button', { name: 'Create item' }).click();

  const notice = page.getByRole('alert', { name: 'Action needs attention' });
  await expect(notice).toContainText('A proposal was saved, but review could not be confirmed.');
  await expect(notice).not.toContainText('Changes saved.');
  await expect(page.locator('body')).not.toContainText('PRIVATE_REVIEW_TOKEN');
  await expect(page.getByRole('region', { name: 'Proposal review' })).toHaveCount(0);
  // The shared JS dispatch result is not typed; read the tested fields through
  // the same narrow fixture contract used for browser storage assertions.
  const saved = workspace as Stored;
  expect(saved.boards[boardId]!.board.revision).toBe(0);
  expect(saved.boards[boardId]!.board.nodes.some(n => n.label === 'Review readback failure')).toBe(false);
  expect(saved.proposals.filter(p => p.status === 'pending' &&
    p.operation.type === 'create')).toHaveLength(1);
  expect(calls.filter(m => m === 'commit')).toHaveLength(1);
  expect(calls.filter(m => m === 'propose')).toHaveLength(1);
  expect(calls.filter(m => m === 'getProposal')).toHaveLength(1);
  expect(calls.filter(m => m === 'accept')).toHaveLength(0);
});
