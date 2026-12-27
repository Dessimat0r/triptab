import assert from 'node:assert/strict';
import test from 'node:test';
import { createPaymentRecoveryDraft, reviewRecoveredPayment } from '../lib/payment-recovery';
import type { Payment, Trip } from '../lib/model';

const original: Payment = { id: 'payment', from: 'a', to: 'b', amount: 2000, date: '2026-12-18', note: 'Fictional original note' };
const fields = { from: 'a', to: 'b', amountText: '1000000.01', date: '2026-12-18', time: '', timezone: 'Europe/London', method: '', note: 'Fictional edited note' };
const trip: Pick<Trip, 'id' | 'currency' | 'members' | 'payments'> = {
  id: 'trip', currency: 'GBP', members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], payments: [],
};
const ownership = { accountId: 'account', tripId: trip.id, entryId: original.id, revision: 'generation:1' };
const context = { trip, accountId: 'account', expectedGeneration: 'generation:1', isCurrent: () => true };

test('restores verbatim draft inputs into a fresh form, with no confirmation or validated amount', async () => {
  const entry = await createPaymentRecoveryDraft(original.id, trip.currency, fields);
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry }, context),
    { status: 'fresh-entry', id: original.id, fields });
  assert.equal(await createPaymentRecoveryDraft(original.id, trip.currency, { ...fields, amountText: '9'.repeat(401) }), null);
  assert.equal(await createPaymentRecoveryDraft(original.id, trip.currency, fields, { ...original, id: 'different' }), null);
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry: { ...entry, review: original } }, context),
    { status: 'blocked', reason: 'invalid-draft' });
});

test('never releases fields to another account, trip, generation, or logged-out editor', async () => {
  const entry = await createPaymentRecoveryDraft(original.id, trip.currency, fields);
  const stored = { ownership, entry };
  for (const scope of [
    { ...context, accountId: 'different' }, { ...context, trip: { ...trip, id: 'different' } },
    { ...context, expectedGeneration: 'generation:2' }, { ...context, isCurrent: () => false },
  ]) assert.deepEqual(await reviewRecoveredPayment(stored, scope), { status: 'blocked', reason: 'not-current' });
  assert.deepEqual(await reviewRecoveredPayment({ ...stored, ownership: { ...ownership, entryId: 'different' } }, context),
    { status: 'blocked', reason: 'invalid-draft' });
  assert.deepEqual(await reviewRecoveredPayment(stored, { ...context, trip: { ...trip, currency: 'EUR' } }),
    { status: 'blocked', reason: 'currency-changed' });
});

test('keeps a new occupied ID separate from current, removed, or remotely changed edits', async () => {
  const created = await createPaymentRecoveryDraft(original.id, trip.currency, fields);
  const edited = await createPaymentRecoveryDraft(original.id, trip.currency, fields, original);
  assert.ok(edited && edited.kind === 'edit');
  assert.equal(JSON.stringify(edited).includes('Fictional original note'), false);
  const withOriginal = { ...context, trip: { ...trip, payments: [original] } };
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry: created }, withOriginal),
    { status: 'blocked', reason: 'id-already-recorded' });
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry: edited }, context),
    { status: 'blocked', reason: 'original-removed' });
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry: edited }, {
    ...withOriginal, trip: { ...trip, payments: [{ ...original, amount: 2500 }] },
  }), { status: 'blocked', reason: 'original-changed' });
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry: edited }, withOriginal),
    { status: 'fresh-entry', id: original.id, fields, original });
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry: created }, {
    ...context, trip: { ...trip, members: [trip.members[0]] },
  }), { status: 'blocked', reason: 'member-unavailable' });
});

test('rechecks account/logout epoch after comparing an original asynchronously', async () => {
  const entry = await createPaymentRecoveryDraft(original.id, trip.currency, fields, original);
  let current = true;
  const pending = reviewRecoveredPayment({ ownership, entry }, {
    ...context, trip: { ...trip, payments: [original] }, isCurrent: () => current,
  });
  current = false;
  assert.deepEqual(await pending, { status: 'blocked', reason: 'not-current' });
});

test('History keeps its source and raw fields only while the original ID is absent', async () => {
  const source = { actorName: 'Sam', createdAt: '2026-12-18T12:00:00Z' };
  const entry = await createPaymentRecoveryDraft(original.id, trip.currency, fields, undefined, source);
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry }, context),
    { status: 'fresh-entry', id: original.id, fields, source });
  assert.deepEqual(await reviewRecoveredPayment({ ownership, entry }, { ...context, trip: { ...trip, payments: [original] } }),
    { status: 'blocked', reason: 'id-already-recorded' });
  assert.equal(await createPaymentRecoveryDraft(original.id, trip.currency, fields, original, source), null);
});
