import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAdjustments, adjustmentSchema, type Adjustment } from '../lib/adjustments';
import { builtInOffers } from '../lib/offer-rules';

const items = [2000, 1500, 1000, 500].map((amount, i) => ({ id: String(i), amount }));
const deal: Adjustment = {
  id: 'deal', kind: 'discount', rule: builtInOffers.secondPrice.rule, rewardOnly: true,
  scope: { type: 'items', itemIds: items.map(item => item.id) },
};
const two = [{ id: 'x', amount: 2000, quantity: { total: 2 } }];
const both: Adjustment = { ...deal, scope: { type: 'items', itemIds: ['x'] } };
const one = { type: 'items' as const, itemIds: ['x'], portions: { x: 1 } };

test('a portion charge after a discount uses the selected line, not a spent discount cursor', () => {
  const fixed = adjustmentSchema.parse({ id: 'c', kind: 'charge', amount: 200, scope: one });
  const result = applyAdjustments(two, [both, fixed]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.applied[1].amount, 200);
  assert.deepEqual(result.net, [1300]);
  const percent = adjustmentSchema.parse({ id: 'p', kind: 'charge', percent: 10, scope: one });
  assert.deepEqual(applyAdjustments(two, [both, percent]).net, [1200]);
  assert.deepEqual(applyAdjustments([{ ...two[0], amount: 0 }], [fixed]).net, [200]);
});

test('each second main costs its own set price before a stacked percentage', () => {
  const result = applyAdjustments(items, [deal]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.net, [2000, 1500, 100, 100]);
  const extra: Adjustment = { id: 'p', kind: 'discount', stacking: true, percent: 50, scope: { type: 'items', itemIds: ['2'] } };
  assert.deepEqual(applyAdjustments(items, [deal, extra]).net, [2000, 1500, 50, 100]);
  const cheap = [...items.slice(0, 3), { id: '3', amount: 50 }];
  assert.deepEqual(applyAdjustments(cheap, [deal]).net, [2000, 1500, 100, 50]);
  assert.equal(applyAdjustments(items, [{ ...deal, printedAmount: 700 }]).applied[0].amount, 700);
  assert.equal(applyAdjustments(items, [{ ...deal, rule: { ...builtInOffers.secondPrice.rule, cap: 800 } }]).applied[0].amount, 800);
});

test('partial-quantity fixed adjustment honours the manual split, total and portion limits', () => {
  const lines = [...two, { id: 'y', amount: 1000 }];
  const manual = (x: number, y: number) => adjustmentSchema.parse({
    id: 'm', kind: 'discount', amount: 500, allocation: { x, y },
    scope: { ...one, itemIds: ['x', 'y'] },
  });
  assert.deepEqual(applyAdjustments(lines, [manual(500, 0)]).net, [1500, 1000]);
  assert.match(applyAdjustments(lines, [manual(1, 0)]).errors.join(), /add up/);
  assert.match(applyAdjustments(lines, [{ ...manual(1100, 0), amount: 1100 }]).errors.join(), /qualifying portions/);
});

test('only actual outer pairs consume eligibility, even on a single quantity line', () => {
  const limited = { ...deal, rule: { ...builtInOffers.bogof.rule, limit: 1 } };
  const extra: Adjustment = { id: 'p', kind: 'discount', rule: { version: 1, benefit: 'percent', value: 50 }, scope: { type: 'items', itemIds: ['2'] } };
  const result = applyAdjustments(items, [limited, extra]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.net, [2000, 1500, 500, 0]);
  assert.match(applyAdjustments(items, [limited, { ...extra, scope: { type: 'items', itemIds: ['0'] } }]).errors.join(), /overlap/);
  const three = [{ id: 'x', amount: 3000, quantity: { total: 3 } }];
  const grouped = { ...limited, scope: both.scope };
  const next = { ...extra, scope: one };
  const remainder = applyAdjustments(three, [grouped, next]);
  assert.deepEqual(remainder.errors, []);
  assert.deepEqual(remainder.net, [1500]);
  assert.match(applyAdjustments(three, [grouped, next, { ...next, id: 'third' }]).errors.join(), /overlap/);
});
