import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

let harness: string;
type Store = typeof import('../../lib/payment-recovery-storage');
type Recovery = typeof import('../../lib/payment-recovery');
type TestWindow = Window & { paymentDraftTest: Store & Pick<Recovery, 'reviewRecoveredPayment'> };
const origin = 'http://127.0.0.1:18794';
const scope = { accountId: 'account', tripId: 'trip', entryId: 'entry' };
const draft = {
  version: 1 as const, kind: 'new' as const, id: scope.entryId, currency: 'GBP',
  fields: { from: 'one', to: 'two', amountText: '1000000.01', date: '2026-12-18', time: '', timezone: '', method: '', note: 'Fictional payment' },
};

test.beforeAll(async () => {
  // Bundle the actual modules into the synthetic test page, not into a
  // production route. These checks use native IndexedDB in both engines.
  const entry = fileURLToPath(new URL('./fixtures/payment-draft-test-entry.ts', import.meta.url));
  const built = await build({
    configFile: false, logLevel: 'error',
    build: { write: false, minify: false, lib: { entry, name: 'paymentDraftTest', formats: ['iife'] } },
  });
  const result = Array.isArray(built) ? built[0] : built;
  if (!('output' in result)) throw new Error('missing browser harness');
  const chunk = result.output.find(output => output.type === 'chunk');
  if (!chunk || chunk.type !== 'chunk') throw new Error('missing browser harness chunk');
  harness = chunk.code;
});

async function open(page: Page) {
  await page.route(origin + '/**', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Payment recovery test</title>',
  }));
  await page.addInitScript({ content: harness });
  await page.goto(origin);
}

test('payment checkpoint survives closing the page, without sharing or replacing an old expense slot', async ({ page, context }) => {
  await open(page);
  const first = await page.evaluate(async ({ scope, draft }) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('triptab-manual-recovery', 1);
      request.onupgradeneeded = () => { request.result.createObjectStore('drafts'); };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite');
      tx.objectStore('drafts').put({ record: { entry: { id: scope.entryId, note: 'Expense only' } } },
        'triptab:unsaved-entry:v2:account:trip');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return (window as TestWindow).paymentDraftTest.checkpointPaymentDraft(scope, null, draft, () => true);
  }, { scope, draft });
  expect(first.status).toBe('current');
  await page.close();
  const reopened = await context.newPage();
  await open(reopened);
  const resumed = await reopened.evaluate(async scope => {
    const store = (window as TestWindow).paymentDraftTest;
    const same = await store.readPaymentDraft(scope, () => true);
    const mismatches = await Promise.all([
      { ...scope, accountId: 'other' }, { ...scope, tripId: 'other' }, { ...scope, entryId: 'other' },
    ].map(other => store.readPaymentDraft(other, () => true)));
    if (same.status !== 'current' || !same.value.draft || !same.value.revision) throw new Error('Draft unavailable');
    const edit = await store.reviewRecoveredPayment(same.value.draft, { accountId: scope.accountId,
      trip: { id: scope.tripId, payments: [], currency: 'GBP', members: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }] },
      expectedGeneration: same.value.revision, isCurrent: () => true });
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('triptab-manual-recovery', 1);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const legacy = await new Promise<unknown>((resolve, reject) => {
      const r = db.transaction('drafts').objectStore('drafts').get('triptab:unsaved-entry:v2:account:trip');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    db.close();
    return { edit, mismatches, legacy, loggedOut: await store.readPaymentDraft(scope, () => false) };
  }, scope);
  expect(resumed.edit).toEqual({ status: 'fresh-entry', id: scope.entryId, fields: draft.fields });
  expect(resumed.mismatches).toEqual(Array(3).fill({ status: 'current', value: { revision: null, draft: null } }));
  expect(resumed.loggedOut).toEqual({ status: 'stale' });
  expect(resumed.legacy).toEqual({ record: { entry: { id: scope.entryId, note: 'Expense only' } } });
});

test('only one parallel checkpoint wins and discard cannot erase a newer edit or resurrect an old one', async ({ page, context }) => {
  await open(page);
  const second = await context.newPage();
  await open(second);
  const results = await Promise.all([page, second].map((tab, i) => tab.evaluate(({ scope, draft, i }) =>
    (window as TestWindow).paymentDraftTest.checkpointPaymentDraft(scope, null, { ...draft, fields: { ...draft.fields, note: 'Tab ' + i } }, () => true),
  { scope, draft, i })));
  expect(results.map(result => result.status).sort()).toEqual(['current', 'stale']);
  const steps = await second.evaluate(async ({ scope, draft, results }) => {
    const store = (window as TestWindow).paymentDraftTest;
    const winner = results.find(result => result.status === 'current');
    if (winner?.status !== 'current') throw new Error('No winner');
    const updated = await store.checkpointPaymentDraft(scope, winner.value, draft, () => true);
    if (updated.status !== 'current') throw new Error('No update');
    const invalid = await store.checkpointPaymentDraft(scope, updated.value, { ...draft, confirmation: true }, () => true);
    const staleDiscard = await store.discardPaymentDraft(scope, winner.value, () => true);
    const loggedOutDiscard = await store.discardPaymentDraft(scope, updated.value, () => false);
    const retained = await store.readPaymentDraft(scope, () => true);
    const discarded = await store.discardPaymentDraft(scope, updated.value, () => true);
    const replay = await store.checkpointPaymentDraft(scope, null, draft, () => true);
    const after = await store.readPaymentDraft(scope, () => true);
    return { invalid, staleDiscard, loggedOutDiscard, retained, discarded, replay, after };
  }, { scope, draft, results });
  expect([steps.invalid, steps.staleDiscard, steps.loggedOutDiscard, steps.replay]).toEqual(Array(4).fill({ status: 'stale' }));
  expect(steps.retained).toMatchObject({ status: 'current', value: { draft: { entry: draft } } });
  expect(steps.discarded).toMatchObject({ status: 'current', value: expect.stringMatching(/^vacant:/) });
  expect(steps.after).toMatchObject({ status: 'current', value: { draft: null } });
});
