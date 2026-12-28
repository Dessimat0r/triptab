import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAllocations, receiptAllocationRecovery } from '../lib/receipt-allocation-recovery';
import { captureSignOutDrafts, clearSignedOutPaymentDrafts, receiptSlot, savedReceiptSlot } from '../lib/payment-recovery-storage';
import type { Expense, Trip } from '../lib/model';

test('posted scan edits are distinct from a same-ID receipt draft and reject stale targets, owners and logout epochs', async () => {
  const expense: Expense = { id: 'one', sourceDraftId: 'one', receiptId: 'photo', title: 'Original',
    date: '2026-12-01', time: '12:00', timezone: 'Europe/London', payer: 'a', currency: 'GBP', tax: 0, tip: 0, discount: 0,
    items: [{ id: 'row', name: 'Tea', amount: 500, members: ['a','b'] }] };
  const trip: Trip = { id: 'scan-trip', name: 'Trip', currency: 'GBP', members: [{ id:'a', name:'A' }, { id:'b', name:'B' }],
    expenses: [expense], drafts: [], payments: [] };
  const scope = { accountId: 'scan-account', tripId: trip.id, entryId: expense.id, accountEpoch: null };
  const initial = { ...expense, expenseId: expense.id };
  const current = () => true;
  const controller = () => receiptAllocationRecovery(scope.accountId, trip, initial, current, current, () => {});
  const first = controller();
  const changed = { ...initial, payer: 'b', fieldSources: { payer: 'user' as const } };
  assert.equal(await first.flush(changed), true);
  const read = await receiptSlot(scope, current);
  assert.equal(read.status, 'current');
  if (read.status === 'current') assert.equal(read.value.draft, null);
  const saved = async () => {
    const result = await savedReceiptSlot(scope, current);
    assert.equal(result.status, 'current');
    if (result.status === 'current') return result.value;
  };
  const prior = await saved();
  assert.ok(prior?.draft);
  assert.doesNotMatch(JSON.stringify(prior), /Tea|Original|photo/);
  const next = controller();
  for (const fresh of [{ ...trip, currency: 'EUR' as const }, { ...trip, expenses: [] },
    { ...trip, expenses: [{ ...expense, receiptId: 'replacement' }] }, { ...trip, members: trip.members.slice(0,1) },
    { ...trip, drafts: [{ ...expense, expenseId: expense.id, status: 'review' as const }] }]) {
    assert.equal(await next.choose(fresh, false, current), undefined);
    assert.deepEqual(await saved(), prior);
  }
  const restored = applyAllocations(initial, await next.choose(trip, false, current), trip)!;
  assert.equal(restored.payer, 'b');
  const updated = { ...restored, title: 'Later', fieldSources: { ...restored.fieldSources, title: 'user' as const } };
  assert.equal(await next.flush(updated), true);
  await first.clearConfirmed();
  assert.ok(JSON.stringify(await saved()).includes('Later'));
  const approval = await captureSignOutDrafts(scope.accountId, current);
  assert.equal(approval.status, 'current');
  if (approval.status !== 'current') return;
  assert.equal(approval.value.revisions.size, 1);
  assert.equal((await clearSignedOutPaymentDrafts(scope.accountId, null, undefined, approval.value.revisions, approval.value.manualRevisions)).status, 'current');
  assert.equal((await savedReceiptSlot(scope, current)).status, 'stale');
  assert.equal(await next.flush(changed), false);
});
