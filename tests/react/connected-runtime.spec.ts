import { expect, test } from '@playwright/test';
import { mkdtemp, readFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRuntime } from '../../runtime/server.mjs';
import { connectSdkClient } from './sdk-client.mjs';
import { openBoardTools } from './board-tools';

// Actual SQLite, HTTP authorization and renderer. No intercepted RPC responses.
test('default connected React route preserves owner workflows and proposal-only MCP across restart', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const dataDir = await mkdtemp(join(tmpdir(), 'hierarchy-react-connected-'));
  const start = async () => {
    const value = await startRuntime({ port: 0, dataDir });
    expect(value.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    return { ...value, endpoint: String(value.endpoint) };
  };
  let runtime = await start();
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  const workers: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('worker', worker => workers.push(worker.url()));
  await page.addInitScript(() => {
    (window as any).cspFailures = [];
    document.addEventListener('securitypolicyviolation', event => {
      (window as any).cspFailures.push(event.violatedDirective);
    });
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const rpc = async (method: string, payload = {}, agent = false) => {
    const response = await fetch(runtime.endpoint + (agent ? '/agent/rpc' : '/ui/rpc'), {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + (agent ? runtime.agentToken : runtime.uiToken) },
      body: JSON.stringify({ method, payload }),
    });
    return { status: response.status, ...await response.json() };
  };
  let sdkClient: Awaited<ReturnType<typeof connectSdkClient>> | undefined;
  const mcp = async () => sdkClient ??= await connectSdkClient(runtime.endpoint, runtime.agentToken);
  const storedWorkspace = () => {
    const payload = runtime.store.database.prepare('SELECT payload FROM workspace WHERE id=1').get()?.payload;
    if (typeof payload !== 'string') throw new Error('SQLite workspace payload is missing');
    return JSON.parse(payload);
  };
  const ready = async () => {
    await expect(button('Refresh boards')).toBeEnabled();
    await expect(page.getByText('Saving and refreshing…', { exact: true })).toHaveCount(0);
  };
  const settings = async () => {
    await button('Board settings').click();
    // IDs and local connection information are intentionally hidden behind
    // Advanced until the owner explicitly opens them.
    await page.getByText('Advanced agent configuration', { exact: true }).click();
    await expect(page.getByLabel('MCP config', { exact: true })).toBeVisible();
  };
  const review = async (id: string) => {
    await button('Refresh boards').click(); await ready();
    await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^Change requests/ }).click();
    await button('Review proposal ID ' + id).click();
    await expect(page.getByRole('region', { name: 'Proposal review', exact: true })).toBeVisible();
  };
  try {
    const htmlResponse = await fetch(runtime.endpoint);
    expect(htmlResponse.headers.get('content-security-policy')).toContain("worker-src 'self'");
    const html = await htmlResponse.text();
    expect(html).toContain('id="root"');
    expect(html).not.toContain('src/app.mjs');
    await page.goto(runtime.endpoint);
    await expect(page.getByText('Workspace unavailable', { exact: true })).toBeVisible();
    await page.goto(runtime.endpoint + '/#access=' + runtime.uiToken);
    await page.reload();
    await expect(page.locator('.current-board-label strong')).toHaveText('Repository landscape');
    await expect(page.getByLabel('Board', { exact: true })).toHaveCount(0);
    await ready();
    expect(page.url()).not.toContain('#access=');
    await expect(page).toHaveTitle('Hierarchy Board');
    const boardId = await page.locator('.board-identity code').innerText();
    const initial = (await rpc('getBoard', { boardId })).result;
    await openBoardTools(page);
    await button('Rename board').click();
    await page.getByLabel('Board name', { exact: true }).fill('SQLite React acceptance');
    await button('Save board name').click(); await ready();
    expect((await rpc('getBoard', { boardId })).result.board.name).toBe('SQLite React acceptance');
    await button('Undo').click(); await ready();
    expect((await rpc('getBoard', { boardId })).result.board.name).toBe(initial.board.name);
    await button('Redo').click(); await ready();
    expect((await rpc('getBoard', { boardId })).result.board.name).toBe('SQLite React acceptance');
    await settings();
    const projected = JSON.parse(await page.getByLabel('MCP config', { exact: true }).innerText());
    expect(projected).toEqual({ mcpServers: { 'hierarchy-board': runtime.info.mcpCommand } });
    expect(JSON.stringify(projected)).not.toContain(runtime.uiToken);
    const descriptor = await readFile(runtime.connectionFile, 'utf8');
    expect(descriptor).not.toContain(runtime.uiToken);
    expect(Object.keys(JSON.parse(descriptor)).sort()).toEqual(['agentToken', 'endpoint', 'instanceId', 'version']);
    expect((await rpc('listBoards', {}, true)).result).toEqual([]);
    await page.getByLabel('Allow agent access').click();
    await expect(page.getByLabel('Allow agent access')).toBeChecked(); await ready();
    expect((await rpc('listBoards', {}, true)).result.some((board: any) => board.id === boardId)).toBe(true);
    const tools = (await (await mcp()).listTools()).tools;
    expect(tools).toHaveLength(8);
    expect(tools.some((tool: any) => /approve|accept|commit/.test(tool.name))).toBe(false);
    for (const name of ['hierarchy.approve', 'hierarchy.commit']) {
      expect((await (await mcp()).callTool({ name, arguments: { actor: 'human', role: 'human', approved: true } })).isError).toBe(true);
    }
    for (const method of ['accept', 'commit']) {
      expect((await rpc(method, { boardId, role: 'human', actor: 'human', approved: true }, true)).status).toBe(403);
    }
    const beforeProposal = (await rpc('getBoard', { boardId })).result;
    const propose = async (key: string) => {
      const record = (await rpc('getBoard', { boardId })).result;
      const response = await (await mcp()).callTool({ name: 'hierarchy.propose_merge', arguments: {
        boardId, expectedRevision: record.board.revision, idempotencyKey: key, sourceId: 'development', targetId: 'agents',
      } });
      expect(response.isError).toBe(false);
      const proposal = response.structuredContent?.result;
      if (!proposal || typeof proposal !== 'object' || !('id' in proposal) || typeof proposal.id !== 'string')
        throw new Error('SDK response did not contain a proposal ID');
      return { id: proposal.id };
    };
    const rejected = await propose('react-reject');
    expect((await rpc('getBoard', { boardId })).result).toEqual(beforeProposal);
    await review(rejected.id); await button('Reject proposal').click(); await ready();
    expect((await rpc('getProposal', { proposalId: rejected.id })).result.status).toBe('rejected');
    expect((await rpc('getBoard', { boardId })).result).toEqual(beforeProposal);
    const approved = await propose('react-approve');
    await review(approved.id); await button('Approve change').click(); await ready();
    expect((await rpc('getProposal', { proposalId: approved.id })).result.status).toBe('committed');
    expect((await rpc('getBoard', { boardId })).result.board.nodes).toHaveLength(initial.board.nodes.length - 1);
    await settings(); await page.getByLabel('Allow agent access').click();
    await expect(page.getByLabel('Allow agent access')).not.toBeChecked(); await ready();
    expect((await rpc('listBoards', {}, true)).result).toEqual([]);
    await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: /^List / }).click();
    await button('Import JSON').click();
    await page.getByLabel('Choose JSON file', { exact: true }).setInputFiles(join(process.cwd(), 'tests/windows/fixtures/native-import.json'));
    await page.getByText('Optional validation schema', { exact: true }).click();
    await page.getByLabel('Validation schema JSON', { exact: true }).fill('{"type":"array","minItems":2}');
    await button('Validate & preview').click();
    await expect(page.getByRole('region', { name: 'Import preview', exact: true })).toBeVisible();
    await button('Approve import').click(); await ready();
    const importedId = await page.getByLabel('Board', { exact: true }).inputValue();
    expect(importedId).not.toBe(boardId);
    const imported = (await rpc('getBoard', { boardId: importedId })).result;
    expect(imported.board.nodes).toHaveLength(7);
    expect(workers.some(url => /assets\/import-worker-[\w-]+\.js$/.test(url))).toBe(true);
    const downloaded = page.waitForEvent('download');
    await openBoardTools(page);
    await button('Export JSON').click();
    const download = await downloaded;
    expect(JSON.parse(await readFile((await download.path())!, 'utf8'))).toEqual(imported.board);
    await page.screenshot({ path: info.outputPath('connected-react.png'), fullPage: true });
    expect(await page.evaluate(() => (window as any).cspFailures)).toEqual([]);
    const beforeRestart = storedWorkspace();
    const oldEndpoint = runtime.endpoint;
    const connectionFile = runtime.connectionFile;
    await sdkClient?.close(); sdkClient = undefined;
    await runtime.close();
    await expect(access(connectionFile)).rejects.toThrow();
    await expect(fetch(oldEndpoint)).rejects.toThrow();
    runtime = await start();
    expect(storedWorkspace()).toEqual(beforeRestart);
    await page.goto(runtime.endpoint + '/#access=' + runtime.uiToken);
    await page.getByLabel('Board', { exact: true }).selectOption(importedId); await ready();
    expect((await rpc('getBoard', { boardId: importedId })).result).toEqual(imported);
    await button('Undo').click(); await ready();
    expect((await rpc('getBoard', { boardId: importedId })).result.board.nodes).toHaveLength(0);
    expect(errors).toEqual([]);
  } finally {
    const endpoint = runtime.endpoint;
    await sdkClient?.close();
    await runtime.close();
    await expect(access(runtime.connectionFile)).rejects.toThrow();
    await expect(fetch(endpoint)).rejects.toThrow();
    await context.close();
  }
});

