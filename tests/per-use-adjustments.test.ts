import test from 'node:test';
import assert from 'node:assert/strict';
import { applyAdjustments, applyPerUseAdjustments, type Adjustment } from '../lib/adjustments';
import type { OfferRule } from '../lib/offer-rules';

function calculate(prices: number[], rule: Partial<OfferRule>, rewardOnly = true, overrides: Partial<Adjustment> = {}) {
  const items = prices.map((amount, index) => ({ id: String(index), amount }));
  const adjustment: Adjustment = { id: 'deal', kind: 'discount', scope: { type: 'items', itemIds: items.map(i => i.id) },
    rule: { version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 100, ...rule }, rewardOnly, ...overrides };
  return { candidate: applyPerUseAdjustments(items, [adjustment]), legacy: applyAdjustments(items, [adjustment]) };
}

test('custom offers keep the saving on the actual reward units without changing old receipts', () => {
  const { candidate, legacy } = calculate([1000,800,600,50], {});
  assert.deepEqual(candidate.net, [1000,100,600,50]);
  assert.deepEqual(legacy.net, [1000,141,600,9]);
  assert.deepEqual(calculate([1000,800,600,200], { benefit: 'amount' }).candidate.net, [1000,700,600,100]);
  assert.deepEqual(calculate([1000,800,600,50], { pairing: 'highest-lowest', value: 0 }).candidate.net, [1000,800,0,0]);
  assert.deepEqual(calculate([1000,800,600,200], { pairing: 'highest-lowest' }).candidate.net, [1000,800,100,100]);
});

test('shared two for five rounds within each use, preserving the shared preset and refusing unknown splits', () => {
  const prices = [350,300,280,250];
  const rule = { cheapest: undefined, value: 500 };
  const { candidate } = calculate(prices, rule, false);
  assert.deepEqual(candidate.net, [269,231,264,236]);
  const shared = calculate(prices, { pairing: 'highest-lowest' }, false);
  assert.deepEqual(shared.candidate, shared.legacy);
  assert.match(calculate(prices, { ...rule, cap: 100 }, false).candidate.errors[0], /separately/);
  assert.match(calculate(prices, rule, false, { printedAmount: 170 }).candidate.errors[0], /separately/);
});
