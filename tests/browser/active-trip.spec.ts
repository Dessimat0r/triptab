import { expect, test } from '@playwright/test';

test('reload restores an accessible selected bill but never reuses it for another account', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  let owner = 'fixture-owner-a';
  let includeBill = true;
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    const members = [{ id: 'fixture-person', name: 'Example', userId: owner }];
    const base = { ownerId: owner, currency: 'GBP', members, expenses: [], payments: [], drafts: [] };
    const trips = [
      { ...base, id: 'fixture-holiday', name: 'Example holiday' },
      ...(includeBill ? [{ ...base, id: 'fixture-bill', name: 'Example bill', kind: 'bill' }] : []),
    ];
    const json = path === '/api/ledger' ? { data: { trips }, revision: 1 }
      : path === '/api/profile' ? { id: owner, displayName: 'Example', email: 'example@example.invalid', authMethod: 'password' }
      : path === '/api/receipt/ai-status' ? { accountId: owner, configured: false, connected: false, provider: 'api', eligible: false }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: path === '/api/ledger' ? { 'X-TripTab-Account': owner } : {} });
  });
  const sidebar = page.locator('#holiday-sidebar');
  const holiday = sidebar.locator('.tripnav-row > button').filter({ hasText: 'Example holiday' });
  const bill = sidebar.locator('.tripnav-row > button').filter({ hasText: 'Example bill' });
  await page.goto('/expenses');
  await expect(holiday).toHaveClass(/\bactive\b/);
  await expect.poll(() => page.evaluate(() => document.querySelector('.personal')?.textContent)).toContain('Example');
  await bill.click();
  await expect(bill).toHaveClass(/\bactive\b/);
  await page.reload();
  await expect(bill).toHaveClass(/\bactive\b/);

  owner = 'fixture-owner-b';
  await page.reload();
  await expect(holiday).toHaveClass(/\bactive\b/);
  await expect(bill).not.toHaveClass(/\bactive\b/);

  owner = 'fixture-owner-a';
  includeBill = false;
  await page.reload();
  await expect(holiday).toHaveClass(/\bactive\b/);
  await expect(bill).toHaveCount(0);
});
