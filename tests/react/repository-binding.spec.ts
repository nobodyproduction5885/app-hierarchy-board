import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { Board } from '../../packages/contracts/index';
import { readFile } from 'node:fs/promises';
import { readWorkspace } from '../fixtures/react-workspace.mjs';
import { dispatch } from '../../packages/service/workspace.mjs';
import { CROSSWALK_PLAN_FORMAT, TAG_TARGET_SOURCE_PIN, previewRepositoryCrosswalk, sha256Text }
  from '../../packages/core/repository-crosswalk.mjs';

type Fixture = ReturnType<typeof readWorkspace>;
const boardId = 'board-parity';
const read = (path: string) => readFile(new URL('../fixtures/repository-crosswalk/' + path, import.meta.url), 'utf8');
const baseline = await read('tag-target/baseline-query.json');
const refreshed = await read('tag-target/rename-reuse-query.json');
const reused = await read('tag-target/reused-name-new-id-get.json');
const definitionsText = await read('org-variables.v1.json');
const button = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });
const form = (page: Page) => page.getByRole('region', { name: 'Repository identity binding' });
const review = (page: Page) => page.getByRole('region', { name: 'Proposal review' });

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
async function openLink(page: Page) {
  const start = await button(page, 'Link repository identity').count()
    ? 'Link repository identity' : 'Review repository link';
  await button(page, start).click();
  await expect(form(page)).toBeVisible();
}
async function preview(page: Page, snapshot = baseline, id = '1402281047') {
  await form(page).getByLabel('Tag Target query/get JSON', { exact: true }).fill(snapshot);
  await form(page).getByLabel('Repository identity (immutable GitHub ID)', { exact: true }).selectOption(id);
  await button(page, 'Validate & preview identity').click();
  await expect(page.getByRole('region', { name: 'Repository binding preview' })).toBeVisible();
  await expect(button(page, 'Create binding proposal')).toBeEnabled();
}
async function propose(page: Page) {
  await button(page, 'Create binding proposal').click();
  await expect(review(page)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Repository identity impact' })).toBeVisible();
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

test('cancel and preview are persistence-inert for the disposable board', async ({ page }) => {
  const before = await storage(page);
  await openLink(page);
  await preview(page);
  await expect(form(page)).toContainText('1402281047');
  await expect(button(page, 'Refresh boards')).toBeEnabled();
  expect(await storage(page)).toEqual(before);
  await form(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(form(page)).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
});

test('proposal requires separate owner approval and survives export, Undo and Redo', async ({ page }) => {
  const before = await storage(page);
  await openLink(page);
  await preview(page);
  await propose(page);
  const pending = await storage(page);
  const created = pending.proposals.find(item => !before.proposals.some(previous => previous.id === item.id));
  expect(created).toMatchObject({ boardId, baseRevision: 3, status: 'pending', actor: 'human' });
  expect(created?.operation).toMatchObject({ type: 'edit', id: 'alpha', changes: { data: expect.objectContaining({ nwRepositoryReference: expect.any(Object) }) } });
  expect(pending.boards).toEqual(before.boards);
  await expect(review(page)).toContainText('Only the displayed reference metadata changes');
  await button(page, 'Approve change').click();
  await ready(page, 4);
  const saved = await storage(page);
  const prior = before.boards[boardId]!.board.nodes.find(node => node.id === 'alpha')!;
  const current = saved.boards[boardId]!.board.nodes.find(node => node.id === 'alpha')!;
  expect(current.id).toBe(prior.id);
  expect(current.parentId).toBe(prior.parentId);
  expect(current.label).toBe(prior.label);
  expect(current.tags).toEqual(prior.tags);
  expect(saved.boards[boardId]!.board.layout).toEqual(before.boards[boardId]!.board.layout);
  expect(current.data.nwRepositoryReference).toMatchObject({
    entity_ref: { kind: 'nw.repository', namespace: 'github.com/repository', id: '1402281047' },
    upstreamProvenance: 'unverified', lifecycle: 'unknown', executionAuthorized: false,
  });
  expect(saved.proposals.find(item => item.id === created?.id)?.status).toBe('committed');
  await button(page, 'Undo').click();
  await ready(page, 5);
  const undone = await storage(page);
  expect(undone.boards[boardId]!.board.nodes.find(node => node.id === 'alpha')!.data).toEqual(prior.data);
  await button(page, 'Redo').click();
  await ready(page, 6);
  expect((await storage(page)).boards[boardId]!.board.nodes.find(node => node.id === 'alpha')!.data).toEqual(current.data);
});

test('same-ID rename observation preserves a local binding; name reuse never retargets', async ({ page }) => {
  await openLink(page); await preview(page); await propose(page);
  await button(page, 'Approve change').click(); await ready(page, 4);
  await openLink(page);
  await preview(page, refreshed);
  await propose(page);
  await expect(review(page)).toContainText('1402281047');
  await button(page, 'Approve change').click(); await ready(page, 5);
  const saved = (await storage(page)).boards[boardId]!.board.nodes.find(node => node.id === 'alpha')!;
  expect(saved.data.nwRepositoryReference).toMatchObject({
    entity_ref: { id: '1402281047' },
    observation: { record: { observedName: 'Nobodyworld/shared-display-name' } },
  });
  await openLink(page);
  await form(page).getByLabel('Tag Target query/get JSON', { exact: true }).fill(reused);
  await form(page).getByLabel('Repository identity (immutable GitHub ID)', { exact: true }).selectOption('1402281048');
  await button(page, 'Validate & preview identity').click();
  await expect(form(page).getByRole('alert')).toContainText('already linked to a different immutable repository ID');
  await expect(button(page, 'Create binding proposal')).toBeDisabled();
  expect((await storage(page)).boards[boardId]!.board.nodes.find(node => node.id === 'alpha')!.data).toEqual(saved.data);
});

test('invalid source and changed revision never create or replay a proposal', async ({ page }) => {
  const before = await storage(page);
  await openLink(page);
  await form(page).getByLabel('Tag Target query/get JSON', { exact: true }).fill('{"records":[{"ref":{"kind":"nw.repository","namespace":"github.com/repository","id":"1402281047"}}]}');
  await form(page).getByLabel('Repository identity (immutable GitHub ID)', { exact: true }).selectOption('1402281047');
  await button(page, 'Validate & preview identity').click();
  await expect(form(page).getByRole('alert')).toBeVisible();
  expect(await storage(page)).toEqual(before);
  await preview(page);
  const changed = dispatch(before, 'commit', { boardId, expectedRevision: 3,
    operation: { type: 'renameBoard', name: 'Changed concurrently' } }, 'human').workspace;
  await storage(page, changed);
  await button(page, 'Refresh boards').click();
  await ready(page, 4);
  await expect(form(page)).toHaveCount(0);
  expect((await storage(page)).proposals).toEqual(changed.proposals);
});

test('malicious reference proposal with unrelated edits cannot be approved in the UI', async ({ page }) => {
  const base = readWorkspace();
  const board = base.boards[boardId]!.board;
  const boardText = JSON.stringify(board);
  const parsed = JSON.parse(baseline) as { workspaceId: string; workspaceRevision: number };
  const plan = {
    format: CROSSWALK_PLAN_FORMAT,
    board: { id: board.id, revision: board.revision, sha256: await sha256Text(boardText) },
    source: { ...TAG_TARGET_SOURCE_PIN, sha256: await sha256Text(baseline),
      workspaceId: parsed.workspaceId, workspaceRevision: parsed.workspaceRevision },
    bindings: [{ nodeId: 'alpha', entity_ref: {
      kind: 'nw.repository', namespace: 'github.com/repository', id: '1402281047',
    } }],
  };
  const candidate = (await previewRepositoryCrosswalk({
    boardText, planText: JSON.stringify(plan), sourceText: baseline, definitionsText,
  })).candidateBoard as Board;
  const data = candidate.nodes.find(node => node.id === 'alpha')!.data;
  const created = dispatch(base, 'propose', {
    boardId, expectedRevision: board.revision, idempotencyKey: 'unsafe-reference-proposal',
    operation: { type: 'edit', id: 'alpha', changes: { data, label: 'Unexpected source-controlled rename' } },
  }, 'human');
  await storage(page, created.workspace);
  await button(page, 'Refresh boards').click(); await ready(page);
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^Change requests/ }).click();
  await button(page, 'Review proposal ID ' + created.result.id).click();
  await expect(review(page).getByRole('alert')).toContainText('Approval is blocked here');
  await expect(button(page, 'Approve change')).toHaveCount(0);
  expect((await storage(page)).boards[boardId]!.board).toEqual(board);
  await button(page, 'Reject proposal').click();
  // Click starts an asynchronous service transaction. Wait for refresh and the
  // persisted rejection instead of racing IndexedDB immediately after click.
  await ready(page);
  await expect.poll(async () => (await storage(page)).proposals
    .find(item => item.id === created.result.id)?.status).toBe('rejected');
  expect((await storage(page)).boards[boardId]!.board).toEqual(board);
});


async function bindBaseline(page: Page) {
  await openLink(page);
  await preview(page);
  await propose(page);
  await button(page, 'Approve change').click();
  await ready(page, 4);
}
const transitionForm = (page: Page) => page.getByRole('region', { name: 'Repository identity transition' });

test('unlink requires a separate exact saved owner approval and is reversible', async ({ page }) => {
  await bindBaseline(page);
  const before = await storage(page);
  await button(page, 'Change repository link').click();
  await expect(transitionForm(page)).toBeVisible();
  await transitionForm(page).getByLabel(/Type this exact confirmation/).fill('UNLINK alpha 1402281047');
  await button(page, 'Validate & preview transition').click();
  await expect(page.getByRole('region', { name: 'Repository transition preview' })).toBeVisible();
  expect(await storage(page)).toEqual(before);
  await button(page, 'Create transition proposal').click();
  await expect(review(page)).toBeVisible();
  await expect(review(page)).toContainText('Unlink local repository identity');
  await expect(button(page, 'Approve transition')).toBeEnabled();
  const pending = await storage(page);
  expect(pending.boards).toEqual(before.boards);
  expect(pending.proposals.some(p => p.status === 'pending' && !!p.bindingTransition)).toBe(true);
  await button(page, 'Approve transition').click();
  await ready(page, 5);
  await expect.poll(async () => ((await storage(page)) as Fixture & { bindingTransitionReceipts?: unknown[] }).bindingTransitionReceipts?.length).toBe(1);
  const after = (await storage(page)).boards[boardId]!.board;
  const oldNode = before.boards[boardId]!.board.nodes.find(n => n.id === 'alpha')!;
  const newNode = after.nodes.find(n => n.id === 'alpha')!;
  expect(newNode.data.nwRepositoryReference).toBeUndefined();
  expect(newNode.label).toBe(oldNode.label);
  expect(newNode.parentId).toBe(oldNode.parentId);
  expect(newNode.tags).toEqual(oldNode.tags);
  expect(after.layout).toEqual(before.boards[boardId]!.board.layout);
  await button(page, 'Undo').click(); await ready(page, 6);
  expect((await storage(page)).boards[boardId]!.board.nodes.find(n => n.id === 'alpha')!.data).toEqual(oldNode.data);
  await button(page, 'Redo').click(); await ready(page, 7);
  expect((await storage(page)).boards[boardId]!.board.nodes.find(n => n.id === 'alpha')!.data.nwRepositoryReference).toBeUndefined();
});

test('rebind uses explicit old/new numeric IDs and immutable saved source', async ({ page }) => {
  await bindBaseline(page);
  const before = await storage(page);
  await button(page, 'Change repository link').click();
  await transitionForm(page).getByLabel('Transition action').selectOption('rebind');
  await transitionForm(page).getByLabel('Tag Target query/get JSON', { exact: true }).fill(refreshed);
  await transitionForm(page).getByLabel('New immutable GitHub repository ID').selectOption('1402281048');
  await transitionForm(page).getByLabel(/Type this exact confirmation/).fill('REBIND alpha 1402281047 TO 1402281048');
  await button(page, 'Validate & preview transition').click();
  await expect(page.getByRole('region', { name: 'Repository transition preview' })).toBeVisible();
  expect(await storage(page)).toEqual(before);
  await button(page, 'Create transition proposal').click();
  await expect(review(page)).toBeVisible();
  await expect(review(page)).toContainText('Rebind local repository identity');
  await expect(review(page)).toContainText('1402281047');
  await expect(review(page)).toContainText('1402281048');
  await expect(review(page)).toContainText('Nobodyworld/shared-display-name');
  await button(page, 'Approve transition').click();
  await ready(page, 5);
  const current = (await storage(page)).boards[boardId]!.board.nodes.find(n => n.id === 'alpha')!;
  const prior = before.boards[boardId]!.board.nodes.find(n => n.id === 'alpha')!;
  expect(current.data.nwRepositoryReference).toMatchObject({
    entity_ref: { id: '1402281048' }, lifecycle: 'unknown', upstreamProvenance: 'unverified',
  });
  expect(current.label).toBe(prior.label);
  expect(current.parentId).toBe(prior.parentId);
  expect(current.tags).toEqual(prior.tags);
});

test('invalid transition confirmation and cancellation never mutate saved data', async ({ page }) => {
  await bindBaseline(page);
  const before = await storage(page);
  await button(page, 'Change repository link').click();
  await transitionForm(page).getByLabel('Transition action').selectOption('rebind');
  await transitionForm(page).getByLabel('Tag Target query/get JSON', { exact: true }).fill(refreshed);
  await transitionForm(page).getByLabel('New immutable GitHub repository ID').selectOption('1402281048');
  await transitionForm(page).getByLabel(/Type this exact confirmation/).fill('REBIND alpha 1402281047 TO 1402281047');
  await expect(button(page, 'Validate & preview transition')).toBeDisabled();
  await transitionForm(page).getByLabel(/Type this exact confirmation/).fill('REBIND alpha 1402281047 TO 1402281048');
  await button(page, 'Validate & preview transition').click();
  await expect(page.getByRole('region', { name: 'Repository transition preview' })).toBeVisible();
  await transitionForm(page).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(transitionForm(page)).toHaveCount(0);
  expect(await storage(page)).toEqual(before);
});
