import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtInOffers, offerRuleSchema } from '../lib/offer-rules';
import { offerContainmentError, pooledSavingShape } from '../lib/offer-containment';
import { namedAdjustmentHeading, namedAdjustments } from '../lib/whole-bill-note';
import { expenseSaveBlockers } from '../lib/expense-readiness';
import { expenseShares, expenseSchema, type Expense } from '../lib/model';
import type { ReceiptEditor } from '../lib/receipt-processing';

const rule = (fields: Record<string, unknown>) => offerRuleSchema.parse({ version: 1, ...fields });

test('the policy names exactly the shapes whose per-use savings are not proportional to price', () => {
  const affected: Record<string, unknown>[] = [{ buy: 2, benefit: 'price', value: 500 }, { buy: 3, benefit: 'amount', value: 100 },
    { buy: 2, cheapest: 1, benefit: 'price', value: 100 }, { buy: 2, cheapest: 1, benefit: 'amount', value: 100, limit: 3 },
    // A pairing tag is not a safe marker: this shape is affected, and allowed only where the calculator allocates per use (see offer-containment-pairing.test.ts).
    builtInOffers.secondPrice.rule, { ...builtInOffers.bogof.rule, benefit: 'amount', value: 100 }];
  const unaffected: Record<string, unknown>[] = [{ benefit: 'percent', value: 10 }, { buy: 2, benefit: 'percent', value: 25 }, { buy: 2, cheapest: 1, benefit: 'percent', value: 100 },
    { buy: 3, cheapest: 1, benefit: 'price', value: 0 }, { benefit: 'price', value: 500 }, { benefit: 'amount', value: 100 },
    builtInOffers.bogof.rule, builtInOffers.bundle.rule, builtInOffers.percentage.rule, builtInOffers.fixed.rule];
  for (const shape of affected) assert.equal(pooledSavingShape(rule(shape)), true, JSON.stringify(shape));
  for (const shape of unaffected) assert.equal(pooledSavingShape(rule(shape)), false, JSON.stringify(shape));
  assert.equal(pooledSavingShape(undefined), false);
});

const items = [350, 300, 280, 250].map((amount, i) => ({ id: `i${i}`, name: `Item ${i}`, amount, members: [i < 2 ? 'ada' : 'ben'] }));
const deal = { id: 'deal', kind: 'discount' as const, label: '2 for £5', scope: { type: 'items' as const, itemIds: items.map(item => item.id) }, rule: rule({ buy: 2, benefit: 'price', value: 500 }) };

test('one policy for every writer: the same refusal text, and the previous entry decides', () => {
  const entry = { items, adjustments: [deal], currency: 'GBP' };
  const message = offerContainmentError(entry);
  assert.match(message!, /2 for £5/);
  assert.match(message!, /Buy one, get one free/);
  assert.match(message!, /percentage/);
  assert.match(message!, /manually/);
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
