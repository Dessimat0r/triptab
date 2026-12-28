import { expect, test } from '@playwright/test';
import { validateLedger, type Trip } from '../../lib/model';

test('a posted scan resumes only its edited fields after a fresh read and requires amount review before saving', async ({ page }) => {
  const expense = { id: 'scan', title: 'Original lunch', receiptId: 'photo-private', sourceDraftId: 'scan',
    source: 'ai' as const, currency: 'GBP' as const, date: '2026-12-01', time: '12:00', timezone: 'Europe/London',
    payer: 'a', tax: 0, tip: 0, discount: 0, fieldSources: { title: 'receipt' as const },
    items: [{ id: 'item1', name: 'Private soup', amount: 950, members: ['a','b'] }] };
  let trip: Trip = { id: 'holiday', currency: 'GBP', name: 'Trip', ownerId: 'owner',
    members: [{ id: 'a', name: 'Anne', userId: 'owner' }, { id: 'b', name: 'Bob' }], expenses: [expense], drafts: [], payments: [] };
  let reads = 0, posts = 0;
  await page.route('**/api/**', async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === '/api/ledger') {
      if (req.method() === 'POST') {
        trip = validateLedger(req.postDataJSON().data, { source: 'web', previous: { trips: [trip] } }).trips[0];
        posts++;
      } else reads++;
      return route.fulfill({ json: { revision: posts + 1, data: { trips: [trip] } }, headers: { 'X-TripTab-Account': 'owner' } });
    }
    if (path === '/api/receipt') return route.fulfill({ contentType: 'image/png', path: 'tests/fixtures/receipts/v1/images/long-receipt.png' });
    return route.fulfill({ json: path === '/api/profile' ? { id: 'owner', displayName: 'Anne', email: 'anne@example.invalid' }
      : path === '/api/trip-language' ? { accountId: 'owner', tripId: trip.id, revision: 1, preferences: { readingLanguage: 'en', primaryVersion: 'reading', itemVersions: {} } }
      : { configured: false, connected: false, events: [], notifications: [], items: [] } });
  });
  const read = () => page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('triptab-manual-recovery', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      return await new Promise<string | null>((resolve, reject) => {
        const key = 'triptab:unsaved-entry:typed:v1:' + JSON.stringify(['owner', 'holiday', 'saved-receipt', 'scan']);
        const request = db.transaction('drafts').objectStore('drafts').get(key);
        request.onsuccess = () => resolve(request.result?.draft ? JSON.stringify(request.result.draft) : null);
        request.onerror = () => reject(request.error);
      });
    } finally { db.close(); }
  });
  await page.goto('/expenses');
  const open = page.locator('.expense-open', { hasText: 'Original lunch' });
  await open.click();
  const title = page.getByRole('textbox', { name: 'Expense name', exact: true });
  await title.fill('  Revised lunch  ');
  await expect.poll(read).toContain('  Revised lunch  ');
  expect(await read()).not.toMatch(/Original lunch|Private soup|photo-private|receiptScan/);
  page.once('dialog', dialog => void dialog.accept());
  await page.reload();
  await open.click();
  await expect(title).toHaveValue('Original lunch');
  const before = reads;
  await page.locator('.saved-expense-recovery').getByRole('button', { name: 'Resume', exact: true }).click();
  await expect(title).toHaveValue('  Revised lunch  ');
  expect(reads).toBeGreaterThan(before);
  expect(posts).toBe(0);
  const save = page.getByRole('button', { name: 'Save expense', exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel('Enter the total from your records', { exact: false }).fill('9.50');
  await save.click();
  await expect(page.locator('.editor')).toHaveCount(0);
  await expect.poll(read).toBeNull();
  expect(posts).toBe(1);
  expect(trip.expenses).toMatchObject([{ id: 'scan', receiptId: expense.receiptId, title: '  Revised lunch  ', items: [{ amount: 950 }] }]);
});
