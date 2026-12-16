import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtInOffers, offerRuleSchema } from '../lib/offer-rules';
import { offerContainmentError, promotionSharing, repeatableOffer } from '../lib/offer-containment';
import { namedAdjustmentHeading, namedAdjustments } from '../lib/whole-bill-note';
import { expenseSaveBlockers } from '../lib/expense-readiness';
import { expenseShares, expenseSchema, type Expense } from '../lib/model';
import type { ReceiptEditor } from '../lib/receipt-processing';

const rule = (fields: Record<string, unknown>) => offerRuleSchema.parse({ version: 1, ...fields });

test('every repeatable offer is checked, and only the uncustomised pair presets may share across the offer', () => {
  // No benefit type is exempt: percentages and free items are checked against what they mean too.
  for (const shape of [{ buy: 2, benefit: 'price', value: 500 }, { buy: 2, cheapest: 1, benefit: 'percent', value: 50 }, { buy: 2, benefit: 'percent', value: 25 },
    { buy: 3, cheapest: 1, benefit: 'price', value: 0 }, builtInOffers.bogof.rule, builtInOffers.secondPrice.rule]) assert.equal(repeatableOffer(rule(shape)), true, JSON.stringify(shape));
  for (const shape of [builtInOffers.bundle.rule, builtInOffers.percentage.rule, builtInOffers.fixed.rule]) assert.equal(repeatableOffer(rule(shape)), false, JSON.stringify(shape));
  assert.equal(repeatableOffer(undefined), false);
  // D01 sharing: the preset exactly, its own price and a matching currency allowed; the tag alone is not enough.
  const share = (fields: Record<string, unknown>, extra: Record<string, unknown> = {}) => promotionSharing({ rule: rule(fields), ...extra });
  assert.equal(share(builtInOffers.bogof.rule), true);
  assert.equal(share(builtInOffers.secondPrice.rule), true);
  assert.equal(share({ ...builtInOffers.secondPrice.rule, value: 350, currency: 'GBP' }), true);
  assert.equal(share(builtInOffers.secondPrice.rule, { rewardOnly: true }), false, 'discounted portions is a different choice');
  assert.equal(share(builtInOffers.secondPrice.rule, { allocation: { a: 1 } }), false, 'a manual split is a different choice');
  for (const customised of [{ benefit: 'amount', value: 100 }, { benefit: 'percent', value: 50 }, { cap: 500 }, { limit: 2 }]) {
    assert.equal(share({ ...builtInOffers.secondPrice.rule, ...customised }), false, JSON.stringify(customised));
  }
  assert.equal(share({ buy: 2, cheapest: 1, benefit: 'price', value: 100 }), false, 'untagged custom rule');
  // The editor's parsed rule carries absent optional fields as undefined: still the preset.
  assert.equal(promotionSharing({ rule: { ...builtInOffers.secondPrice.rule, cap: undefined, limit: undefined } as never }), true);
});

const items = [350, 300, 280, 250].map((amount, i) => ({ id: `i${i}`, name: `Item ${i}`, amount, members: [i < 2 ? 'ada' : 'ben'] }));
const deal = { id: 'deal', kind: 'discount' as const, label: '2 for £5', scope: { type: 'items' as const, itemIds: items.map(item => item.id) }, rule: rule({ buy: 2, benefit: 'price', value: 500 }) };

test('one policy for every writer: the same refusal text, and the previous entry decides', () => {
  const entry = { items, adjustments: [deal], currency: 'GBP' };
  const message = offerContainmentError(entry);
  assert.match(message!, /2 for £5/);
  assert.match(message!, /add each use as its own offer on just its items/i);
  // A manual split is not suggested: TripTab could not check the split a person would then type.
  assert.doesNotMatch(message!, /manually/);
  // It never recommends a configuration that is itself refused (package 1.6 suggested a set-price preset it refused).
  assert.doesNotMatch(message!, /Buy one, get one|percentage/);
  assert.equal(offerContainmentError(entry, entry), undefined, 'unchanged');
  assert.equal(offerContainmentError({ ...entry, items: items.map(item => ({ ...item, name: 'Renamed', members: ['ben'] })) }, entry), undefined, 'names and people are not financial inputs of the offer');
  assert.match(offerContainmentError({ ...entry, items: items.map((item, i) => i ? item : { ...item, amount: 360 }) }, entry)!, /2 for £5/);
  assert.match(offerContainmentError(entry, { ...entry, adjustments: [{ ...deal, id: 'other' }] })!, /2 for £5/, 'a different adjustment id is a new offer');
});

test('the save checklist blocks a changed affected offer, but not an unchanged historical one', () => {
  const entry = { id: 'e', title: 'Meal', currency: 'GBP', payer: 'ada', date: '2026-10-01', time: '12:00', timezone: 'Europe/London', tax: 0, tip: 0, discount: 0,
    items, adjustments: [deal] } as unknown as ReceiptEditor;
  const keys = (previous?: unknown) => expenseSaveBlockers(entry, { currency: 'GBP' }, { previous: previous as never }).map(blocker => blocker.key);
  assert.ok(keys().includes('offer-containment'));
  assert.ok(!keys(entry).includes('offer-containment'));
});

test('D2: with a named credit and a 50/50 whole bill, the named credit applies first and the note matches the shares', () => {
  const members = [{ id: 'ada', name: 'Ada' }, { id: 'ben', name: 'Ben' }];
  const meal = [{ id: 'main', name: 'Meal', amount: 1500, members: [] as string[] }, { id: 'wine', name: 'Wine', amount: 500, members: [] as string[] }];
  const entry = { id: 'd2', title: 'Dinner', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items: meal, percentages: { ada: 50, ben: 50 },
    adjustments: [{ id: 'coupon', kind: 'discount', label: 'Coupon', amount: 400, scope: { type: 'items', itemIds: ['main'] }, memberSplit: { mode: 'exact', amounts: { ada: 400 } } }] };
  const stored = expenseSchema.parse(entry) as Expense;
  assert.deepEqual(expenseShares(stored, members, 'GBP'), [600, 1000], 'the calculation is unchanged: £6 and £10, never £8 each');
  const named = namedAdjustments(stored, members);
  assert.deepEqual(named, [{ label: 'Coupon', kind: 'discount', amount: 400, people: [{ id: 'ada', name: 'Ada', amount: 400 }] }]);
  assert.equal(namedAdjustmentHeading(named), 'Named credits');
  assert.deepEqual(namedAdjustments({ ...stored, adjustments: [] }, members), [], 'no named credits: the concise sentence stays');
  assert.deepEqual(namedAdjustments({ ...stored, adjustments: [{ ...stored.adjustments![0], memberSplit: undefined }] }, members), []);
  assert.equal(namedAdjustmentHeading([{ ...named[0], kind: 'charge' }]), 'Named charges');
  assert.equal(namedAdjustmentHeading([named[0], { ...named[0], kind: 'charge' }]), 'Named credits and charges');
});
