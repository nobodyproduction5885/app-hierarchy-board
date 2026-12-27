import type { Page } from '@playwright/test';

// Board-scoped secondary actions are available in an accessible disclosure,
// but never occupy the canvas action bar until the user requests them.
// In Settings, the same controls are already visible and need no disclosure.
export async function openBoardTools(page: Page): Promise<void> {
  const menu = page.locator('.board-action-menu');
  if (await menu.count() && (await menu.getAttribute('open')) === null) {
    await menu.locator('summary').click();
  }
}
