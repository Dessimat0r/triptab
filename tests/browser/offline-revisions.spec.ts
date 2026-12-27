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

test('sign-out consumes only approved local revisions for the confirmed account', async ({ page }) => {
  await openStore(page);
  const remaining = await page.evaluate(async entry => {
    const store = window.TripTabOffline!;
    const create = async (id: string, accountId = 'alice') => {
      await store.operation('settings', 'put', { key: 'active', accountId });
      await store.operation('contexts', 'put', { accountId, trips: [{ id: entry.tripId, currency: 'GBP', members: [{ id: 'alice' }] }] });
      return store.enqueue({ ...entry, accountId, id, expense: { ...entry.expense, id } });
    };
    const first = await create('first'), second = await create('second');
    await create('third', 'bob');
    await store.replace(second, { ...second, expense: { ...second.expense, title: 'Updated' } });
    await store.operation('settings', 'put', { key: 'capture:alice', revision: 'newer' });
    await store.clearCapture!('alice', { entries: [first, second], photos: [], revision: 'older' });
    const queue = await store.operation<OfflineExpense[]>('queue', 'getAll');
    return { ids: queue.map(value => value.id), slot: await store.operation('settings', 'get', 'capture:alice') };
  }, row);
  expect(remaining).toEqual({ ids: ['second', 'third'], slot: { key: 'capture:alice', revision: 'newer' } });
});


test('a legacy opened capture cannot write after the active account or holiday changes', async ({ page }) => {
  await openStore(page);
  const result = await page.evaluate(async entry => {
    const store = window.TripTabOffline!;
    const ctx = { accountId: entry.accountId, trips: [{ id: entry.tripId, currency: 'GBP', members: [{ id: 'alice' }] }] };
    await store.operation('contexts', 'put', ctx);
    await store.operation('settings', 'put', { key: 'active', accountId: 'bob' });
    const photo = new Blob(['synthetic'], { type: 'image/png' });
    const id = await store.receivePhoto(photo);
    const attempt = () => store.enqueue({ ...entry, photo }, id).then(() => 'saved', (error: Error) => error.message);
    const changed = await attempt();
    await store.operation('settings', 'put', { key: 'active', accountId: entry.accountId });
    await store.operation('contexts', 'put', { ...ctx, trips: [] });
    const removed = await attempt();
    const before = await store.operation('queue', 'getAll');
    const photos = await store.operation<unknown[]>('shared', 'getAll');
    await store.operation('contexts', 'put', ctx);
    const saved = await attempt();
    return { changed, removed, before, photoCount: photos.length, saved, after: (await store.operation<OfflineExpense[]>('queue', 'getAll')).map(row => row.id), shared: await store.operation('shared', 'getAll') };
  }, row);
  expect(result).toEqual({ changed: expect.stringContaining('Offline details changed'), removed: expect.stringContaining('Offline details changed'),
    before: [], photoCount: 1, saved: 'saved', after: ['a'], shared: [] });
});
