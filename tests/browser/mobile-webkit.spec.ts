import { expect, test } from '@playwright/test';

test('iPhone touch navigation opens and closes the expense editor', async ({ page }) => {
  const account = 'mobile-owner';
  const trip = {
    id: 'mobile-trip', ownerId: account, name: 'Mobile weekend', currency: 'GBP',
    members: [{ id: 'a', name: 'Alex', userId: account }, { id: 'b', name: 'Sam' }],
    expenses: [{
      id: 'coffee', title: 'Earlier coffee', date: '2026-10-04', time: '09:00', timezone: 'Europe/London',
      currency: 'GBP', payer: 'a', tax: 0, tip: 0, discount: 0,
      items: [{ id: 'line', name: 'Earlier coffee', amount: 400, members: ['a', 'b'] }],
    }],
    payments: [], drafts: [],
  };
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      writes.push(pathname);
      return route.fulfill({ status: 405, json: {} });
    }
    const json = pathname === '/api/ledger' ? { data: { trips: [trip] }, revision: 1 }
      : pathname === '/api/profile' ? { id: account, displayName: 'Alex', email: 'alex@example.invalid', authMethod: 'password' }
      : { events: [], notifications: [], items: [] };
    return route.fulfill({ json, headers: pathname === '/api/ledger' ? { 'X-TripTab-Account': account } : {} });
  });
  await page.goto('/expenses');
  await expect(page.getByText('Earlier coffee', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  const add = page.getByRole('button', { name: 'Add expense', exact: true });
  await add.tap();
  await expect(page.getByRole('textbox', { name: 'Expense name', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save expense', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: 'Close editor' }).tap();
  await expect(page.locator('.editor')).toHaveCount(0);
  await expect(add).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect(writes).toEqual([]);
});
