import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { staticFile } from '../../runtime/http.mjs';

test('default hashed assets and import worker work beneath a static subdirectory with CSP', async ({ page }) => {
  const root = fileURLToPath(new URL('../../dist', import.meta.url));
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/boards/')) req.url = req.url.slice('/boards'.length);
    void staticFile(req, res, root);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No loopback listener');
  const errors: string[] = [], workers: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('worker', worker => workers.push(worker.url()));
  try {
    const response = await page.goto('http://127.0.0.1:' + address.port + '/boards/');
    expect(response!.headers()['content-security-policy']).toContain("worker-src 'self'");
    await expect(page).toHaveTitle('Hierarchy Board');
    await expect(page.getByRole('heading', { name: 'Repository landscape', exact: true })).toBeVisible();
    await expect(page.locator('.current-board-label strong')).toHaveText('Repository landscape');
    await expect(page.getByLabel('Board', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Import JSON', exact: true }).click();
    await page.getByLabel('JSON data', { exact: true }).fill('["Subdirectory worker"]');
    await page.getByRole('button', { name: 'Validate & preview', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Import preview', exact: true })).toContainText('Subdirectory worker');
    expect(workers.some(url => /\/boards\/assets\/import-worker-[\w-]+\.js$/.test(url))).toBe(true);
    expect(errors).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});

