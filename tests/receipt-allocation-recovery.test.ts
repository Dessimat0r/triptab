import test from 'node:test';
import assert from 'node:assert/strict';
import { allocations, applyAllocations } from '../lib/receipt-allocation-recovery';
import type { ReceiptEditor } from '../lib/receipt-processing';
import type { Trip } from '../lib/model';

const receipt: ReceiptEditor = {
  id: 'entry', draftId: 'draft', receiptId: 'private-image', title: 'Personal title',
  currency: 'GBP', date: '2026-12-18', time: '12:00', timezone: 'Europe/London',
  payer: 'a', items: [{ id: 'line', amount: 1250, name: 'Personal item', members: ['a', 'b'] }],
  tax: 0, tip: 0, discount: 0,
};
const trip: Trip = { id: 'trip', name: 'Test', currency: 'GBP', ownerId: 'owner', members: [
  { id: 'a', name: 'A' }, { id: 'b', name: 'B' },
], expenses: [], payments: [], drafts: [] };

test('local sharing projection excludes evidence and restores explicit people only on the same lines', () => {
  const fields = allocations(receipt);
  assert.doesNotMatch(JSON.stringify(fields), /Personal|private-image|1250/);
  const mine = { ...fields, payer: 'b', items: [{ id: 'line', members: ['b'], splitMode: 'custom' }] };
  const restored = applyAllocations(receipt, mine, trip)!;
  assert.equal(restored.receiptId, receipt.receiptId);
  assert.equal(restored.items[0].amount, 1250);
  assert.deepEqual(restored.items[0].members, ['b']);
  assert.equal(applyAllocations(receipt, { ...mine, receiptId: 'forged' }, trip), null);
  assert.equal(applyAllocations(receipt, { ...mine, items: [{ ...mine.items[0], amount: 1 }] }, trip), null);
  assert.equal(applyAllocations(receipt, { ...mine, items: [{ ...mine.items[0], id: 'different' }] }, trip), null);
  assert.equal(applyAllocations(receipt, mine, { ...trip, members: [trip.members[0]] }), null);
});
