import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offerParts, type Line } from './offers';
import { observeOfferLines, writeRefusal } from './triptab';
import type { Adjustment, Fixture } from './types';

const BUYER = ['oracle-a', 'oracle-b'];
const ITEM_IDS = ['line-a', 'line-b', 'line-c', 'line-d'];

function fixture(amounts: number[], rule: NonNullable<Adjustment['rule']>, rewardOnly: boolean): Fixture {
  return {
    id: 'pinned-offer-lines/1/0', class: 'pinned-offer-lines', seed: 1, index: 0, tags: [],
    intent: { offerUses: { deal: [[ITEM_IDS[0], ITEM_IDS[1]], [ITEM_IDS[2], ITEM_IDS[3]]] } },
    trip: { id: 'oracle-trip', name: 'Oracle trip', currency: 'GBP',
      members: BUYER.map(id => ({ id, name: id })), payments: [], drafts: [],
      expenses: [{
        id: 'oracle-expense', title: 'Offer receipt', date: '2026-10-31', currency: 'GBP', payer: BUYER[0],
        items: amounts.map((amount, i) => ({ id: ITEM_IDS[i], name: ITEM_IDS[i], amount, members: [BUYER[i < 2 ? 0 : 1]] })),
        tax: 0, tip: 0, discount: 0,
        adjustments: [{ id: 'deal', kind: 'discount', scope: { type: 'items', itemIds: ITEM_IDS }, rule, rewardOnly }],
      }],
    },
  };
}

function expectedOfferLines(f: Fixture): Record<string, number> {
  const expense = f.trip.expenses[0];
  const lines = new Map<string, Line>(expense.items.map((item, position) =>
    [item.id, { price: BigInt(item.amount), id: item.id, position }]));
  const discounted = offerParts(expense.adjustments![0], lines, f.intent.offerUses!.deal);
  return Object.fromEntries(expense.items.map(({ id }) => [id, Number(discounted.get(id) ?? BigInt(0))]));
}

function bogof() {
  const f = fixture([1000, 600, 800, 50],
    { version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 0, pairing: 'highest-lowest' }, true);
  f.intent.offerUses!.deal = [[ITEM_IDS[0], ITEM_IDS[3]], [ITEM_IDS[2], ITEM_IDS[1]]];
  return f;
}
// For this preset, highest-lowest pairs 1,000 with 50 and 800 with 600.
const BOGOF_PARTS = { 'line-a': 0, 'line-b': 600, 'line-c': 0, 'line-d': 50 };

test('preset BOGOF matches the independent allocation on each receipt line', () => {
  const f = bogof();
  assert.deepEqual(expectedOfferLines(f), BOGOF_PARTS);
  assert.deepEqual(observeOfferLines(f, 'deal'), BOGOF_PARTS);
});

// The containment message of package 1.6 (lib/offer-containment.ts), as the write path reports it.
const CONTAINED = /“This offer” is used 2 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items\./;

test('two uses of a fixed-price offer: exact line parts; package 1.6 refuses it as new, and known D1 stays on stored entries', () => {
  const f = fixture([350, 300, 280, 250], { version: 1, buy: 2, benefit: 'price', value: 500 }, false);
  // The first use saves 150 (81 + 69); the second saves 30 (16 + 14).
  assert.deepEqual(expectedOfferLines(f), { 'line-a': 81, 'line-b': 69, 'line-c': 16, 'line-d': 14 });
  // Package 1.6: a new entry with this offer is refused, so the write path cannot store D1's pooled parts.
  assert.match(writeRefusal(f) ?? '', CONTAINED);
  assert.throws(() => observeOfferLines(f, 'deal'), CONTAINED);
  // An entry already stored under receipt-offers (the rule the write path stamped before 1.6) is still
  // read with D1: the 180 discount is pooled and apportioned across all four lines. Package 3.2 fixes it.
  assert.deepEqual(observeOfferLines(f, 'deal', 'receipt-offers'), { 'line-a': 53, 'line-b': 46, 'line-c': 43, 'line-d': 38 });
});

test('two uses of a percentage off the cheaper item: refused as new since the 1.6 follow-up, known D1 on stored entries', () => {
  // Ada buys 9.50 + 7.00 and Ben 5.20 + 3.10, as two uses of "buy 2, 50% off the cheaper".
  const f = fixture([950, 700, 520, 310], { version: 1, buy: 2, cheapest: 1, benefit: 'percent', value: 50 }, false);
  // Use 1 saves 50% of 7.00 = 3.50, over 9.50 : 7.00 → 201.52 / 148.48 → 202 / 148.
  // Use 2 saves 50% of 3.10 = 1.55, over 5.20 : 3.10 → 97.11 / 57.89 → 97 / 58.
  assert.deepEqual(expectedOfferLines(f), { 'line-a': 202, 'line-b': 148, 'line-c': 97, 'line-d': 58 });
  // The saving is proportional to the cheaper item only, so pooling 5.05 across all four lines moves
  // savings between the uses: Ada is credited 3.36 instead of 3.50 and Ben 1.69 instead of 1.55.
  // Package 1.6 let this through as "a percentage"; its follow-up refuses it as a new entry.
  assert.match(writeRefusal(f) ?? '', CONTAINED);
  assert.throws(() => observeOfferLines(f, 'deal'), CONTAINED);
  // An entry already stored under receipt-offers keeps the pooled parts. Package 3.2 fixes it.
  assert.deepEqual(observeOfferLines(f, 'deal', 'receipt-offers'), { 'line-a': 193, 'line-b': 143, 'line-c': 106, 'line-d': 63 });
});

test('same-buyer penny movement is detected even when the totals remain identical', () => {
  const f = bogof();
  const observed = observeOfferLines(f, 'deal');
  const moved = { ...observed, 'line-a': observed['line-a'] + 1, 'line-b': observed['line-b'] - 1 };
  assert.equal(moved['line-a'] + moved['line-b'], observed['line-a'] + observed['line-b']);
  assert.notDeepEqual(moved, expectedOfferLines(f));
});
