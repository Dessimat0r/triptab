import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

let harness: string;
type Store = typeof import('../../lib/payment-recovery-storage');
type Recovery = typeof import('../../lib/payment-recovery');
type Mount = typeof import('./fixtures/payment-draft-test-entry').mountPaymentEditor;
type Resume = typeof import('../../lib/payment-recovery-resume');
declare global {
  interface Window { paymentDraftTest: Store & Pick<Recovery, 'reviewRecoveredPayment'> & Resume & typeof import('../../lib/payment-recovery-signout') & { mountPaymentEditor: Mount }; paymentEditorEvents: ReturnType<Mount> }
}
const origin = 'http://127.0.0.1:18794';
const scope = { accountId: 'account', tripId: 'trip', entryId: 'entry', accountEpoch: null };
const draft = {
  version: 1 as const, kind: 'new' as const, id: scope.entryId, currency: 'GBP',
  fields: { from: 'one', to: 'two', amountText: '1000000.01', date: '2026-12-18', time: '', timezone: '', method: '', note: 'Fictional payment' },
};

test.beforeAll(async () => {
  // Bundle the actual modules into the synthetic test page, not into a
  // production route. These checks use native IndexedDB in both engines.
  const entry = fileURLToPath(new URL('./fixtures/payment-draft-test-entry.tsx', import.meta.url));
  const built = await build({
    configFile: false, logLevel: 'error', esbuild: { jsx: 'automatic' }, define: { 'process.env.NODE_ENV': JSON.stringify('production'), 'process.env.NEXT_PUBLIC_TRIPTAB_FINANCIAL_FORMAT': JSON.stringify('5') },
    resolve: { alias: { '@': fileURLToPath(new URL('../../', import.meta.url)) } },
    build: { write: false, minify: false, lib: { entry, name: 'PaymentDraftHarnessBundle', formats: ['iife'] } },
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
    return window.paymentDraftTest.checkpointPaymentDraft(scope, null, draft, () => true);
  }, { scope, draft });
  expect(first.status).toBe('current');
  await page.close();
  const reopened = await context.newPage();
  await open(reopened);
  const resumed = await reopened.evaluate(async scope => {
    const store = window.paymentDraftTest;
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
    window.paymentDraftTest.checkpointPaymentDraft(scope, null, { ...draft, fields: { ...draft.fields, note: 'Tab ' + i } }, () => true),
  { scope, draft, i })));
  expect(results.map(result => result.status).sort()).toEqual(['current', 'stale']);
  const steps = await second.evaluate(async ({ scope, draft, results }) => {
    const store = window.paymentDraftTest;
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


test('explicit logout clears all payment drafts for only that account and fences other tabs even after the same account signs in', async ({ page, context }) => {
  await open(page);
  const second = await context.newPage();
  await open(second);
  const otherTrip = { ...scope, tripId: 'another-trip' };
  const otherAccount = { ...scope, accountId: 'account-with-same-prefix' };
  const unused = { ...scope, entryId: 'never-written' };
  await page.evaluate(async ({ scope, otherTrip, otherAccount, draft }) => {
    const store = window.paymentDraftTest;
    const saved = await Promise.all([scope, otherTrip, otherAccount].map(key => store.checkpointPaymentDraft(key, null, draft, () => true)));
    if (saved.some(result => result.status !== 'current')) throw Error('Fixture drafts not created');
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('triptab-manual-recovery', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite');
      tx.objectStore('drafts').put('legacy expense', 'triptab:unsaved-entry:v2:account:trip');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    db.close();
  }, { scope, otherTrip, otherAccount, draft });

  const raced = await Promise.all([
    page.evaluate(({ scope, draft }) => window.paymentDraftTest.checkpointPaymentDraft(scope, null, draft, () => true),
      { scope: unused, draft: { ...draft, id: unused.entryId } }),
    second.evaluate(scope => window.paymentDraftTest.clearSignedOutPaymentDrafts(scope.accountId, scope.accountEpoch), scope),
  ]);
  expect(raced[1].status).toBe('current');

  const result = await page.evaluate(async ({ scope, otherTrip, otherAccount, unused, draft }) => {
    const store = window.paymentDraftTest;
    const renewed = await store.capturePaymentDraftEpoch(scope.accountId, () => true);
    if (renewed.status !== 'current' || !renewed.value) throw Error('Logout did not rotate epoch');
    const newScope = { ...scope, accountEpoch: renewed.value };
    const purged = await Promise.all([scope, otherTrip, unused].map(key => store.readPaymentDraft({ ...key, accountEpoch: renewed.value }, () => true)));
    const oldRead = await store.readPaymentDraft(scope, () => true);
    const oldWrite = await store.checkpointPaymentDraft(unused, null, { ...draft, id: unused.entryId }, () => true);
    const signedInWrite = await store.checkpointPaymentDraft(newScope, null, draft, () => true);
    const replayedLogout = await store.clearSignedOutPaymentDrafts(scope.accountId, scope.accountEpoch);
    const signedInDraft = await store.readPaymentDraft(newScope, () => true);
    const other = await store.readPaymentDraft(otherAccount, () => true);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('triptab-manual-recovery', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const legacy = await new Promise<unknown>((resolve, reject) => {
      const read = db.transaction('drafts').objectStore('drafts').get('triptab:unsaved-entry:v2:account:trip');
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    });
    db.close();
    return { purged, oldRead, oldWrite, signedInWrite, replayedLogout, signedInDraft, other, legacy };
  }, { scope, otherTrip, otherAccount, unused, draft });
  expect(result.purged).toEqual(Array(3).fill({ status: 'current', value: { revision: null, draft: null } }));
  expect([result.oldRead, result.oldWrite, result.replayedLogout]).toEqual(Array(3).fill({ status: 'stale' }));
  expect(result.signedInWrite.status).toBe('current');
  expect(result.signedInDraft).toMatchObject({ status: 'current', value: { draft: { entry: draft } } });
  expect(result.other).toMatchObject({ status: 'current', value: { draft: { entry: draft } } });
  expect(result.legacy).toBe('legacy expense');
});

test('discovers only the current trip drafts without exposing contents, including beyond a page of discarded slots', async ({ page }) => {
  await open(page);
  const result = await page.evaluate(async ({ scope, draft }) => {
    const store = window.paymentDraftTest;
    const trip = { accountId: 'account,"test"', tripId: 'trip,"test"', accountEpoch: scope.accountEpoch };
    const fixture = async (entryId: string, selector = trip, discard = false) => {
      const key = { ...selector, entryId };
      const saved = await store.checkpointPaymentDraft(key, null, { ...draft, id: entryId }, () => true);
      if (saved.status !== 'current') throw Error('Fixture save failed');
      if (discard && (await store.discardPaymentDraft(key, saved.value, () => true)).status !== 'current')
        throw Error('Fixture discard failed');
      return saved.value;
    };
    await Promise.all(Array.from({ length: 25 }, (_, i) => fixture('a' + String(i).padStart(2, '0'), trip, true)));
    const revision = await fixture('z-open');
    await fixture('other-trip', { ...trip, tripId: trip.tripId + ':suffix' });
    await fixture('other-account', { ...trip, accountId: trip.accountId + ':suffix' });
    const first = await store.listPaymentDrafts(trip, null, () => true);
    if (first.status !== 'current') throw Error('Draft listing failed');
    const next = await store.listPaymentDrafts(trip, first.value.afterEntryId, () => true);
    const guarded = await store.listPaymentDrafts(trip, null, () => false);
    await store.clearSignedOutPaymentDrafts(trip.accountId, trip.accountEpoch);
    const afterLogout = await store.listPaymentDrafts(trip, null, () => true);
    return { first, next, guarded, afterLogout, revision };
  }, { scope, draft });
  expect(result.first).toEqual({ status: 'current', value: { drafts: [], afterEntryId: 'a24' } });
  expect(result.next).toEqual({ status: 'current', value: {
    drafts: [{ entryId: 'z-open', savedAt: expect.any(String), revision: result.revision }], afterEntryId: null,
  } });
  expect(result.guarded).toEqual({ status: 'stale' });
  expect(result.afterLogout).toEqual({ status: 'stale' });
});

test('resumes the selected native checkpoint only after a fresh authenticated request and never submits a payment', async ({ page }) => {
  await open(page);
  const stored = await page.evaluate(({ scope, draft }) =>
    window.paymentDraftTest.checkpointPaymentDraft(scope, null, draft, () => true), { scope, draft });
  if (stored.status !== 'current') throw Error('Fixture draft unavailable');
  await page.reload();
  const methods: string[] = [];
  await page.route(origin + '/api/ledger', async route => {
    methods.push(route.request().method());
    await route.fulfill({
      json: { revision: 9, data: { trips: [{ id: scope.tripId, currency: 'GBP',
        members: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }], payments: [] }] } },
      headers: { 'X-TripTab-Account': scope.accountId, 'Cache-Control': 'private, no-store' },
    });
  });
  const resume = () => page.evaluate(({ scope, revision }) => window.paymentDraftTest.preparePaymentDraftResume({
    scope, revision, isCurrent: () => true, minimumLedgerRevision: () => 8,
  }), { scope, revision: stored.value });
  expect(await resume()).toEqual({ status: 'fresh-entry', id: scope.entryId, fields: draft.fields });
  await page.route(origin + '/api/ledger', async route => {
    methods.push(route.request().method());
    await route.abort('internetdisconnected');
  });
  expect(await resume()).toEqual({ status: 'unavailable' });
  const retained = await page.evaluate(scope => window.paymentDraftTest.readPaymentDraft(scope, () => true), scope);
  expect(retained).toMatchObject({ status: 'current', value: { revision: stored.value, draft: { entry: draft } } });
  expect(methods).toEqual(['GET', 'GET']);
});

test('restored raw payment fields open in the mounted editor and require a new Review before Confirm', async ({ page }) => {
  await open(page);
  await page.evaluate(fields => {
    window.paymentEditorEvents = window.paymentDraftTest.mountPaymentEditor(fields);
  }, { ...draft.fields, amountText: '03,75', timezone: '' });
  await expect(page.getByText('Payment draft recovered. Review the details before recording it.')).toBeVisible();
  await expect(page.getByLabel('Amount (GBP)')).toHaveValue('03,75');
  await expect(page.getByLabel('Timezone')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Confirm payment' })).toHaveCount(0);
  expect(await page.evaluate(() => window.paymentEditorEvents.changes)).toEqual([]);
  await page.getByLabel('Note (optional)').fill('Changed after reload');
  const changes = await page.evaluate(() => window.paymentEditorEvents.changes);
  expect(changes).toEqual([{ ...draft.fields, amountText: '03,75', timezone: '', note: 'Changed after reload' }]);
  await page.getByRole('button', { name: 'Review payment' }).click();
  await expect(page.getByRole('button', { name: 'Confirm payment' })).toBeVisible();
  expect(await page.evaluate(() => window.paymentEditorEvents.saved)).toEqual([]);
  expect(await page.evaluate(() => window.paymentEditorEvents.changes)).toEqual(changes);
  await page.getByRole('button', { name: 'Confirm payment' }).click();
  expect(await page.evaluate(() => window.paymentEditorEvents.saved)).toEqual([
    { id: 'recovered', from: 'one', to: 'two', amount: 375, date: draft.fields.date, note: 'Changed after reload' },
  ]);
  expect(await page.evaluate(() => window.paymentEditorEvents.discards)).toBe(0);
});

test('a restored form keeps its raw fields open if exact discard cannot be confirmed', async ({ page }) => {
  await open(page);
  await page.evaluate(fields => {
    window.paymentEditorEvents = window.paymentDraftTest.mountPaymentEditor(fields);
  }, draft.fields);
  await page.getByRole('button', { name: 'Close payment editor' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByText('TripTab could not discard this payment draft. Your details are still here.')).toBeVisible();
  await expect(page.getByLabel('Amount (GBP)')).toHaveValue(draft.fields.amountText);
  await page.evaluate(() => { window.paymentEditorEvents.allowDiscard = true; });
  await page.getByRole('button', { name: 'Close payment editor' }).click();
  await page.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByRole('button', { name: 'Close payment editor' })).toHaveCount(0);
  expect(await page.evaluate(() => ({
    discards: window.paymentEditorEvents.discards, closed: window.paymentEditorEvents.closed, saved: window.paymentEditorEvents.saved,
  }))).toEqual({ discards: 2, closed: true, saved: [] });
});

test('prepared sign-out cleans only after successful matching proof and a current browser session', async ({ page }) => {
  await open(page);
  const outcome = await page.evaluate(async ({ scope, draft }) => {
    const store = window.paymentDraftTest;
    const other = { ...scope, accountId: 'other' };
    await store.checkpointPaymentDraft(scope, null, draft, () => true);
    await store.checkpointPaymentDraft(other, null, draft, () => true);
    const reply = (accountId: string, status = 200) =>
      new Response(null, { status, headers: { 'X-TripTab-Account': accountId } });
    const guard = () => true;
    const result = [];
    for (const [proof, status] of [['other', 200], [scope.accountId, 503]] as const) {
      const clear = await store.preparePaymentDraftSignOut(scope.accountId, guard);
      if (!clear) throw Error('Unable to prepare exact cleanup');
      await clear(reply(proof, status));
      result.push(await store.readPaymentDraft(scope, guard));
    }
    let current = true;
    const stale = await store.preparePaymentDraftSignOut(scope.accountId, () => current);
    if (!stale) throw Error('Unable to arm stale case');
    current = false;
    await stale(reply(scope.accountId));
    result.push(await store.readPaymentDraft(scope, guard));
    const clear = await store.preparePaymentDraftSignOut(scope.accountId, guard);
    if (!clear) throw Error('Unable to arm valid case');
    await clear(reply(scope.accountId));
    const epoch = await store.capturePaymentDraftEpoch(scope.accountId, guard);
    if (epoch.status !== 'current') throw Error('Epoch unavailable after logout');
    return { result, old: await store.readPaymentDraft(scope, guard),
      active: await store.readPaymentDraft({ ...scope, accountEpoch: epoch.value }, guard),
      other: await store.readPaymentDraft(other, guard) };
  }, { scope, draft });
  for (const retained of outcome.result) expect(retained).toMatchObject({ status: 'current', value: { draft: { entry: draft } } });
  expect(outcome.old).toEqual({ status: 'stale' });
  expect(outcome.active).toMatchObject({ status: 'current', value: { draft: null } });
  expect(outcome.other).toMatchObject({ status: 'current', value: { draft: { entry: draft } } });
});
