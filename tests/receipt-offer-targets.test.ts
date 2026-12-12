import assert from 'node:assert/strict';
import { test } from 'node:test';
import { draftSchema, type Trip } from '../lib/model';
import { receiptContext } from '../lib/receipt-ai';
import { applyReceiptChanges, type ReceiptChanges } from '../lib/receipt-proposals';

const trip: Trip = { id: 't', name: 'Trip', currency: 'GBP', members: [{ id: 'a', name: 'Alice' }], drafts: [], expenses: [], payments: [] };
const draft = draftSchema.parse({
  id: 'd', title: 'Meal', payer: 'a', currency: 'GBP', tax: 0, tip: 0, discount: 0, status: 'review',
  items: ['side', 'main', 'drink'].map(id => ({ id, name: id, amount: 500, members: ['a'] })),
  conversation: [{ id: 'q', authorMemberId: 'a', role: 'user', text: 'Apply the offer', createdAt: '2026-11-24T12:00:00Z' }],
  receiptScan: { version: 1, status: 'needs-review', warnings: [], sourceLines: [3, 4].map(lineIndex =>
    ({ lineIndex, kind: 'adjustment', amount: -100, observedText: 'Offer', mappedTo: 'unmapped' })) },
});
type Offer = NonNullable<ReceiptChanges['offers']>[number];
const offer: Offer = { adjustmentId: null, label: null, group: null, sourceLineIndex: null, preset: 'fixed', presetValue: 100,
  savedRule: null, custom: null, split: null, stacking: null, items: [{ itemId: null, itemIndex: 1, portions: null }] };
const changes: ReceiptChanges = { metadata: null, items: [], removeItemIds: [], clear: [], remember: null, aliases: [], offers: [offer] };

test('offer indexes stay bound to the initial receipt, or the explicit scan order', () => {
  const result = applyReceiptChanges(trip, draft, { ...changes, removeItemIds: ['side'] });
  assert.deepEqual(result.draft.adjustments?.[0].scope, { type: 'items', itemIds: ['main'] });
  const scan = applyReceiptChanges(trip, draft, changes, { recognition: true, scannedItemIds: ['main', 'drink'] });
  assert.deepEqual(scan.draft.adjustments?.[0].scope, { type: 'items', itemIds: ['drink'] });
  assert.throws(() => applyReceiptChanges(trip, draft, { ...changes, removeItemIds: ['main'] }), /qualifying/);
  for (const itemIndex of [0, 99]) {
    assert.throws(() => applyReceiptChanges(trip, draft, { ...changes, offers: [{ ...offer,
      items: [{ itemId: 'main', itemIndex, portions: null }] }] }), /qualify/);
  }
});

test('a printed line cannot override a stale or conflicting adjustment ID', () => {
  const linked = draftSchema.parse({ ...draft, adjustments: [3, 4].map(sourceLineIndex => ({
    id: 'id' + sourceLineIndex, sourceLineIndex, kind: 'discount', amount: 100, scope: { type: 'receipt' },
  })) });
  const original = structuredClone(linked);
  const edit = (adjustmentId: string) => applyReceiptChanges(trip, linked, { ...changes, offers: [{
    ...offer, adjustmentId, sourceLineIndex: 4, preset: null, presetValue: null, items: null, label: 'Coupon',
  }] });
  assert.throws(() => edit('missing'), /no longer/);
  assert.throws(() => edit('id3'), /do not match/);
  assert.deepEqual(linked, original);
  assert.equal(edit('id4').draft.adjustments?.[1].label, 'Coupon');
});

test('free preset rejects a nonzero override; explicit second prices remain valid', () => {
  const items = [0, 1].map(itemIndex => ({ itemId: null, itemIndex, portions: null }));
  const apply = (preset: Offer['preset'], presetValue: number | null) => applyReceiptChanges(trip, draft,
    { ...changes, offers: [{ ...offer, items, preset, presetValue }] }).draft.adjustments?.[0].rule?.value;
  assert.throws(() => apply('bogof', 100), /second-price/);
  assert.equal(apply('bogof', null), 0);
  assert.equal(apply('bogof', 0), 0);
  assert.equal(apply('secondPrice', 100), 100);
});

test('vision only receives printed evidence, while chat keeps adjustment allocations', () => {
  const adjustment = { id: 'deal', kind: 'discount' as const, amount: 100, sourceLineIndex: 3,
    memberSplit: { mode: 'exact' as const, amounts: { a: 100 } }, scope: { type: 'items' as const, itemIds: ['main'] },
    allocation: { main: 100 } };
  const bill = { ...draft, adjustments: [adjustment] };
  const vision = receiptContext(trip, bill, 'a').receipt.adjustments;
  assert.deepEqual(JSON.parse(JSON.stringify(vision)), [{ id: 'deal', kind: 'discount', amount: 100, sourceLineIndex: 3 }]);
  assert.deepEqual(receiptContext(trip, bill, 'a', 'q', 'en', true).receipt.adjustments, [adjustment]);
});
