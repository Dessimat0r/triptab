import assert from 'node:assert/strict';
import test from 'node:test';
import { reviewOfferGroups } from '../lib/offer-review';
import { type Adjustment } from '../lib/adjustments';
import { expenseShares, validateLedger } from '../lib/model';
import type { ReceiptEditor } from '../lib/receipt-processing';

const members = [{ id: 'a', name: 'Ada' }, { id: 'b', name: 'Ben' }];
const entry: ReceiptEditor = { id: 'e', title: 'Groceries', date: '2026-11-01', time: '18:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'a', tax: 0, tip: 0, discount: 0,
  items: [350,300,280,250].map((amount,i) => ({ id: 'i'+i, name: 'Item '+i, amount, members: [i < 2 ? 'a' : 'b'] })) };
const offer: Adjustment = { id: 'two', kind: 'discount', group: 'A', scope: { type: 'items', itemIds: entry.items.map(i => i.id) },
  rule: { version: 1, buy: 2, benefit: 'price', value: 500 } };

test('a reviewed two for five saves as an ordinary fixed discount, with either split chosen explicitly', () => {
  const review = reviewOfferGroups(entry, offer)!;
  assert.deepEqual(review.groups, [{ lines: [0,1], saving: 150 }, { lines: [2,3], saving: 30 }]);
  assert.deepEqual(review.allocation, { i0: 81, i1: 69, i2: 16, i3: 14 });
  for (const allocation of [review.allocation, undefined]) {
    const adjustments = [{ ...offer, rule: undefined, source: 'user', amount: review.amount, allocation }];
    const [trip] = validateLedger({ trips: [{ id: 't', name: 'Shop', members, currency: 'GBP', expenses: [{ ...entry, adjustments }], drafts: [], payments: [] }] }).trips;
    assert.deepEqual(expenseShares(trip.expenses[0], trip.members, trip.currency), allocation ? [500,500] : [551,449]);
  }
});

test('the review keeps cheap rewards on their own lines and never invents a capped or overlapping breakdown', () => {
  const cheaper = { ...offer, rewardOnly: true, rule: { ...offer.rule!, cheapest: 1, value: 100 } };
  const items = entry.items.map((item, index) => ({ ...item, amount: [1000,800,600,50][index] }));
  assert.deepEqual(reviewOfferGroups({ ...entry, items }, cheaper)?.allocation, { i0: 0, i1: 700, i2: 0, i3: 0 });
  assert.equal(reviewOfferGroups(entry, { ...offer, printedAmount: 179 }), undefined);
  assert.equal(reviewOfferGroups(entry, { ...offer, rule: { ...offer.rule!, cap: 100 } }), undefined);
  assert.equal(reviewOfferGroups({ ...entry, adjustments: [{ ...offer, id: 'other' }] }, offer), undefined);
  assert.equal(reviewOfferGroups(entry, { ...offer, memberSplit: { mode: 'equal', memberIds: ['a'] } }), undefined);
});
