import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { IDBFactory } from 'fake-indexeddb';
import type { OfflineExpense } from '../lib/offline-store';

const source = await readFile(new URL('../public/offline-store.js', import.meta.url), 'utf8');
const entry: OfflineExpense = {
  id: 'expense', accountId: 'alice', tripId: 'trip', createdAt: 1,
  expense: {
    id: 'expense', title: 'Ticket', date: '2026-12-01', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice',
    items: [{ id: 'ticket', name: 'Ticket', amount: 1000, members: ['alice'] }], tax: 0, tip: 0, discount: 0, source: 'manual',
  },
};
const context = { accountId: 'alice', trips: [{ id: 'trip', currency: 'GBP', members: [{ id: 'alice' }] }] };
async function setup() {
  const window = vm.createContext({ indexedDB: new IDBFactory(), Blob, crypto });
  vm.runInContext(source, window);
  const store = window.TripTabOffline as NonNullable<Window['TripTabOffline']>;
  await store.operation('settings', 'put', { key: 'active', accountId: entry.accountId });
  await store.operation('contexts', 'put', context);
  return store;
}

test('capture losing its account during asynchronous photo packing cannot commit', async () => {
  const store = await setup();
  let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const photo = new Blob(['synthetic'], { type: 'image/png' });
  const bytes = photo.arrayBuffer.bind(photo);
  photo.arrayBuffer = async () => { await held; return bytes(); };
  const saving = store.enqueue({ ...entry, photo }, undefined, 'GBP');
  await store.operation('settings', 'delete', 'active');
  finish();
  await assert.rejects(saving, /changed accounts/);
  assert.equal((await store.operation<OfflineExpense[]>('queue', 'getAll')).length, 0);
});

test('stale trip or currency rejects without consuming shared photo; a valid retry commits once', async () => {
  const store = await setup();
  const photo = new Blob(['synthetic'], { type: 'image/png' });
  const sharedId = await store.receivePhoto(photo);
  await store.operation('contexts', 'put', { ...context, trips: [] });
  await assert.rejects(store.enqueue({ ...entry, photo }, sharedId, 'GBP'), /holiday details changed/);
  await store.operation('contexts', 'put', { ...context, trips: [{ ...context.trips[0], currency: 'EUR' }] });
  await assert.rejects(store.enqueue({ ...entry, photo }, sharedId, 'GBP'), /holiday details changed/);
  assert.equal((await store.operation<unknown[]>('shared', 'getAll')).length, 1);
  assert.equal((await store.operation<unknown[]>('queue', 'getAll')).length, 0);
  await store.operation('contexts', 'put', context);
  await store.enqueue({ ...entry, photo }, sharedId, 'GBP');
  await assert.rejects(store.enqueue({ ...entry, photo }, sharedId, 'GBP'), /changed or was already synced/);
  const rows = await store.operation<OfflineExpense[]>('queue', 'getAll');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, entry.id);
  assert.equal(await rows[0].photo?.text(), 'synthetic');
  assert.equal((await store.operation<unknown[]>('shared', 'getAll')).length, 0);
});
