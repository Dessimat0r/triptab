import { expect, test, type Page } from '@playwright/test';
import type { OfflineExpense } from '../../lib/offline-store';

// Both pages use real IndexedDB, but no app, account or server.
async function openStore(page: Page) {
  await page.route('https://queue.test/**', route =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Queue</title>' }));
  await page.goto('https://queue.test/');
  await page.addScriptTag({ path: 'public/offline-store.js' });
}

const row: OfflineExpense = {
  id: 'a', accountId: 'alice', tripId: 'trip', createdAt: 1,
  expense: {
    id: 'a', title: 'Ticket', date: '2026-12-01', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice',
    items: [{ id: 'ticket', name: 'Ticket', amount: 1000, members: ['alice'] }],
    tax: 0, tip: 0, discount: 0, source: 'manual',
  },
};

test('a late acknowledgement, upload checkpoint and stale editor cannot erase a newer edit', async ({ page, context }) => {
  const other = await context.newPage();
  await Promise.all([openStore(page), openStore(other)]);
  // Simulate a pre-update queue entry; sync has already read it.
  await page.evaluate(entry => window.TripTabOffline!.operation('queue', 'put', entry), row);
  const before = await page.evaluate(() => window.TripTabOffline!.operation<OfflineExpense>('queue', 'get', 'a'));
  const latest = await other.evaluate(async () => {
    const store = window.TripTabOffline!;
    const original = await store.operation<OfflineExpense>('queue', 'get', 'a');
    const edit = structuredClone(original);
    edit.expense.items[0].amount = 1200;
    return store.replace(original, edit);
  });
  expect(latest.revision).toBeTruthy();
  expect(await page.evaluate(expected => window.TripTabOffline!.isCurrent(expected), before)).toBe(false);
  await expect(page.evaluate(expected => window.TripTabOffline!.remove(expected), before)).rejects.toThrow(/changed/);
  await expect(page.evaluate(expected => window.TripTabOffline!.replace(expected, { ...expected, receiptId: 'old' }), before)).rejects.toThrow(/changed/);
  expect(await page.evaluate(() => window.TripTabOffline!.operation('queue', 'get', 'a'))).toEqual(latest);
  await page.evaluate(expected => window.TripTabOffline!.remove(expected), latest);
  await expect(other.evaluate(entry => window.TripTabOffline!.replace(entry, entry), latest)).rejects.toThrow(/changed/);
  expect(await page.evaluate(() => window.TripTabOffline!.operation('queue', 'getAll'))).toEqual([]);
});

test('consuming a shared photo commits with the expense exactly once', async ({ page }) => {
  await openStore(page);
  const result = await page.evaluate(async entry => {
    const store = window.TripTabOffline!;
    await store.operation('settings', 'put', { key: 'active', accountId: entry.accountId });
    await store.operation('contexts', 'put', { accountId: entry.accountId, trips: [{ id: entry.tripId, currency: 'GBP', members: [{ id: 'alice' }] }] });
    const photo = new Blob(['synthetic'], { type: 'image/png' });
    const id = await store.receivePhoto(photo);
    await store.enqueue({ ...entry, photo }, id);
    const second = { ...entry, id: 'b', expense: { ...entry.expense, id: 'b' }, photo };
    const rejected = await store.enqueue(second, id).then(() => false, () => true);
    const rows = await store.operation<OfflineExpense[]>('queue', 'getAll');
    return { rejected, ids: rows.map(value => value.id), photo: await rows[0].photo?.text(),
      shared: await store.operation('shared', 'getAll') };
  }, row);
  expect(result).toEqual({ rejected: true, ids: ['a'], photo: 'synthetic', shared: [] });
});


test('a stale capture cannot enqueue for another account, revoked holiday or changed currency', async ({ page }) => {
  await openStore(page);
  const result = await page.evaluate(async entry => {
    const store = window.TripTabOffline!;
    const context = { accountId: entry.accountId, trips: [{ id: entry.tripId, currency: 'GBP', members: [{ id: 'alice' }] }] };
    const active = (accountId: string) => store.operation('settings', 'put', { key: 'active', accountId });
    await store.operation('contexts', 'put', context);
    await active('bob');
    const photo = new Blob(['synthetic'], { type: 'image/png' });
    const id = await store.receivePhoto(photo);
    const attempt = () => store.enqueue({ ...entry, photo }, id, 'GBP').then(() => 'saved', (error: Error) => error.message);
    const otherAccount = await attempt();
    await active(entry.accountId);
    await store.operation('contexts', 'put', { ...context, trips: [] });
    const revoked = await attempt();
    await store.operation('contexts', 'put', { ...context, trips: [{ ...context.trips[0], currency: 'EUR' }] });
    const changedCurrency = await attempt();
    const before = await store.operation('queue', 'getAll');
    const photos = await store.operation('shared', 'getAll');
    await store.operation('contexts', 'put', context);
    const saved = await attempt();
    return { otherAccount, revoked, changedCurrency, before, photoCount: (photos as unknown[]).length, saved,
      after: (await store.operation<OfflineExpense[]>('queue', 'getAll')).map(row => row.id),
      shared: await store.operation('shared', 'getAll') };
  }, row);
  expect(result).toEqual({ otherAccount: expect.stringContaining('changed accounts'), revoked: expect.stringContaining('holiday details changed'),
    changedCurrency: expect.stringContaining('holiday details changed'), before: [], photoCount: 1, saved: 'saved', after: ['a'], shared: [] });
});
