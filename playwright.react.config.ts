import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '@playwright/test';

const url = 'http://127.0.0.1:4311';
export default defineConfig({
  testDir: './tests/react',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'line',
  outputDir: process.env.HIERARCHY_REACT_TEST_OUTPUT ?? mkdtempSync(join(tmpdir(), 'hierarchy-react-')),
  use: {
    baseURL: url,
    browserName: 'chromium',
    channel: process.env.HIERARCHY_REACT_BROWSER ?? (process.platform === 'win32' ? 'msedge' : 'chromium'),
    viewport: { width: 1280, height: 900 },
    headless: true,
    screenshot: 'only-on-failure',
    trace: 'off',
  },
  webServer: {
    command: 'npm start -- --port 4311',
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    url,
    reuseExistingServer: false,
    timeout: 30_000,
  },
});
