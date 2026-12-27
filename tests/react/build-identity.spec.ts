import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect, test } from '@playwright/test';

// Playwright loads this test through Node ESM. JSON named imports require
// unsupported syntax; CommonJS require reads the same local package manifest.
const { version } = createRequire(import.meta.url)('../../package.json') as { version: string };

const files = { 'assets/example.js': 'b'.repeat(64), 'index.html': 'a'.repeat(64) };
const fixture = { name: 'Hierarchy Board', version, formatVersion: 1, renderer: 'react', files };

test('About exposes version and a disclosed manifest fingerprint without claiming native identity', async ({ page }) => {
  await page.route('**/build-info.json', route => route.fulfill({ json: fixture }));
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: 'Board settings' }).click();
  const about = page.getByRole('region', { name: 'About Hierarchy Board' });
  const fingerprint = createHash('sha256').update(JSON.stringify([version, Object.entries(files)])).digest('hex');
  await expect(about.getByText(`Version ${version}`, { exact: true })).toBeVisible();
  await expect(about.getByRole('status')).toContainText(fingerprint.slice(0, 12));
  await expect(about.getByText(fingerprint, { exact: true })).toBeHidden();
  await about.getByText('Frontend build details', { exact: true }).click();
  await expect(about.getByText(fingerprint, { exact: true })).toBeVisible();
  await expect(about).toContainText('does not verify loaded files or identify the installed executable or installer');
  await expect(about).not.toContainText('assets/example.js');
});

test('malformed build metadata stays unavailable and cannot inject displayed content', async ({ page }) => {
  await page.route('**/build-info.json', route => route.fulfill({ json: {
    ...fixture, version: '<img src=x onerror=alert(1)>', files: { '../private-file': 'a'.repeat(64) },
  } }));
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Board views' }).getByRole('button', { name: 'Board settings' }).click();
  const about = page.getByRole('region', { name: 'About Hierarchy Board' });
  await expect(about.getByRole('status')).toHaveText('Frontend build details are unavailable.');
  await expect(about.getByText(`Version ${version}`, { exact: true })).toBeVisible();
  await expect(about.locator('img')).toHaveCount(0);
  await expect(about).not.toContainText('private-file');
  await expect(about.getByText('Frontend build details', { exact: true })).toHaveCount(0);
});
