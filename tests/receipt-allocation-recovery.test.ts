import test from 'node:test';
import assert from 'node:assert/strict';
import { allocations, applyAllocations, receiptEdits, sameReceiptRecoveryBasis } from '../lib/receipt-allocation-recovery';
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

test('version-two projection includes only changed user-entered names and restores the exact raw values', () => {
  const changed: ReceiptEditor = { ...receipt, title: '  Corrected café  ', fieldSources: { title: 'user' },
    items: [{ ...receipt.items[0], name: '', fieldSources: { name: 'user' } }] };
  const data = receiptEdits(changed, receipt);
  assert.deepEqual(data.text, { title: '  Corrected café  ', names: [{ id: 'line', name: '' }] });
  assert.doesNotMatch(JSON.stringify(data), /Personal|private-image|1250/);
  const restored = applyAllocations(receipt, data, trip)!;
  assert.equal(restored.title, changed.title);
  assert.equal(restored.fieldSources?.title, 'user');
  assert.equal(restored.items[0].name, '');
  assert.equal(restored.items[0].fieldSources?.name, 'user');
  assert.equal(restored.items[0].amount, 1250);
  assert.equal(restored.currency, 'GBP');
  assert.equal(restored.receiptId, 'private-image');
  assert.equal(receiptEdits(receipt, receipt).text, undefined);
  assert.equal(receiptEdits({ ...changed, fieldSources: { title: 'receipt' },
    items: [{ ...changed.items[0], fieldSources: { name: 'receipt' } }] }, receipt).text, undefined);
  assert.equal(receiptEdits({ ...receipt, items: [{ ...changed.items[0], nameLanguage: 'fr' }] }, receipt).text, undefined);
});

test('recovered text refuses extra fields, duplicate or unknown line identifiers and overlong input', () => {
  const data = allocations(receipt);
  assert.equal(applyAllocations(receipt, { ...data, text: { title: 'x', receiptScan: {} } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { title: 'x'.repeat(201) } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { names: [{ id: 'other', name: 'x' }] } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { names: [{ id: 'line', name: 'x' }, { id: 'line', name: 'y' }] } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { names: [{ id: 'line', name: 'x', amount: 1 }] } }, trip), null);
});

test('resume refuses competing editor changes, but permits a background reference-rate result', () => {
  assert.equal(sameReceiptRecoveryBasis(receipt, receipt), true);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, tax: 10 }, receipt), false);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, title: 'other' }, receipt), false);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, items: [{ ...receipt.items[0], amount: 1200 }] }, receipt), false);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, fx: { rate: 0.86, source: 'reference', asOf: receipt.date } }, receipt), true);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, fx: { rate: 0.86, source: 'manual', asOf: receipt.date } }, receipt), false);
});

test('purchase fields recover only explicit changes and invalidate stale FX with payer provenance intact', () => {
  const start: ReceiptEditor = { ...receipt, fx: { source: 'manual', rate: 0.95, asOf: receipt.date } };
  const edit: ReceiptEditor = { ...start, title: 'Dinner', date: '', time: '11:10', timezone: 'Europe/Paris', payer: 'b',
    fieldSources: { title: 'user', date: 'user', time: 'user', timezone: 'user', payer: 'user' } };
  const data = receiptEdits(edit, start);
  assert.deepEqual(data.purchase, { date: '', time: '11:10', timezone: 'Europe/Paris' });
  assert.equal(receiptEdits({ ...edit, fieldSources: { date: 'receipt' } }, start).purchase, undefined);
  const resumed = applyAllocations(start, data, trip)!;
  assert.deepEqual(resumed.fieldSources, edit.fieldSources);
  assert.equal(resumed.fx, undefined);
  assert.equal(resumed.date, '');
  assert.equal(resumed.time, edit.time);
  assert.equal(resumed.timezone, edit.timezone);
  assert.equal(applyAllocations(start, allocations(start), trip)?.fx, start.fx);
  for (const purchase of [{ date: '2026-02-30' }, { time: '25:02' }, { timezone: '+02:00' }, { fx: start.fx }]) {
    assert.equal(applyAllocations(start, { ...data, purchase }, trip), null);
  }
});
