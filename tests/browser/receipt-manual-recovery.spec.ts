import { expect, test } from '@playwright/test';

test('adding items to an unread receipt keeps the item editor open and focuses the new row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const draft = { id: 'waiting-receipt', receiptId: 'photo', title: 'Unread receipt', date: '2026-10-08',
    time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice', source: 'ai', status: 'waiting', tax: 0, tip: 0, discount: 0, items: [] };
  const trip = { id: 'receipt-trip', ownerId: 'owner', name: 'Test holiday', currency: 'GBP',
    members: [{ id: 'alice', name: 'Alice', userId: 'owner' }], expenses: [], payments: [], drafts: [draft] };
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/ledger') return route.fulfill({ json: { data: { trips: [trip] }, revision: 1 }, headers: { 'X-TripTab-Account': 'owner' } });
    if (pathname === '/api/profile') return route.fulfill({ json: { id: 'owner', email: 'alice@example.invalid', displayName: 'Alice', authMethod: 'password' } });
    if (pathname === '/api/receipt/ai-status') return route.fulfill({ json: { configured: false, connected: false, eligible: false } });
    if (pathname === '/api/receipt') return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ json: { items: [], events: [] } });
  });
  await page.goto('/expenses?receiptDraft=waiting-receipt&receiptTrip=receipt-trip');
  await expect(page.locator('.editor')).toBeVisible();
  const adding = page.getByRole('button', { name: 'Add item', exact: true });
  await adding.click();
  const first = page.getByRole('textbox', { name: 'Item 1 name', exact: true });
  await expect(first).toBeFocused();
  await first.fill('Bread');
  await adding.click();
  await expect(page.getByRole('textbox', { name: 'Item 2 name', exact: true })).toBeFocused();
  await expect(first).toHaveValue('Bread');
  await expect(adding).toBeVisible();
});
