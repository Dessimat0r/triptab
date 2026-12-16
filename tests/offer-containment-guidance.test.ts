import assert from 'node:assert/strict';
import { test } from 'node:test';
import { offerContainmentError, offerContainmentRefusals } from '../lib/offer-containment';
import { ZodError } from 'zod';
import { LedgerValidationError, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * Review finding B3: a refusal suggests only alternatives shown to work on the receipt in front of
 * it. Each suggestion here is applied by hand, independently of the containment code, and must be
 * accepted; an alternative that would fail must not be offered; and where none works, the message
 * says so plainly without promising a workaround.
 */
const members = ['ada', 'ben', 'cam', 'dan'].map(id => ({ id, name: id }));
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const SEPARATE = /add each use as its own offer on just its items/i;
const MANUAL = /enter the saving as an amount and use Split between items manually/i;
const trip = (expenses: unknown[] = []) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses }) as unknown as Trip;
const empty: Ledger = { trips: [trip()] };
type Item = { id: string; name: string; amount: number; members: string[]; quantity?: { total: number } };
const item = (k: number, amount: number, quantity?: number): Item => ({ id: `x${k}`, name: `Item ${k}`, amount, members: [members[k % 4].id], ...(quantity ? { quantity: { total: quantity } } : {}) });
const receipt = (items: Item[], adjustments: unknown[]) => ({ id: 'r', title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items, adjustments }) as unknown as Expense;
const offer = (items: Item[], rule: object, extra: object = {}) => ({ id: 'deal', kind: 'discount', label: '2 for £1.50', scope: { type: 'items', itemIds: items.map(i => i.id) }, rule: { version: 1, ...rule }, ...extra });
const coupons = (count: number) => Array.from({ length: count }, (_, k) => ({ id: `c${k}`, kind: 'discount', label: `Coupon ${k}`, amount: 1, scope: { type: 'receipt' } }));
const accepted = (expense: Expense) => {
  try { validateLedger({ trips: [trip([expense])] }, { source: 'web', previous: empty }); return true; }
  catch (error) { assert.ok(error instanceof LedgerValidationError || error instanceof ZodError, String(error)); return false; }
};
/** Largest remainder, ties in input order: the per-use split, by hand. */
const split = (amount: number, weights: number[]) => {
  const total = weights.reduce((a, b) => a + b, 0);
  const out = weights.map(w => Math.floor(amount * w / total));
  const order = weights.map((w, k) => ({ k, r: amount * w % total })).sort((a, b) => b.r - a.r || a.k - b.k);
  for (let left = amount - out.reduce((a, b) => a + b, 0), i = 0; left > 0; left--, i++) out[order[i].k]++;
  return out;
};
/** Chunked uses of two, by price then line, and each use's saving for a set price, by hand. */
const pairsOf = (items: Item[]) => {
  const sorted = [...items].sort((a, b) => b.amount - a.amount || items.indexOf(a) - items.indexOf(b));
  return Array.from({ length: sorted.length / 2 }, (_, k) => sorted.slice(2 * k, 2 * k + 2));
};
const manual = (items: Item[], original: ReturnType<typeof offer>, price = 150) => {
  const allocation: Record<string, number> = {};
  for (const use of pairsOf(items)) {
    const saving = Math.max(0, use[0].amount + use[1].amount - price);
    split(saving, use.map(i => i.amount)).forEach((part, k) => { allocation[use[k].id] = part; });
  }
  const amount = Object.values(allocation).reduce((a, b) => a + b, 0);
  return { id: original.id, kind: 'discount', label: original.label, amount, scope: original.scope, allocation };
};

// The review's reproduction: 42 items, so "2 for £1.50" is used 21 times.
const items42 = Array.from({ length: 42 }, (_, k) => item(k, 100 + 7 * k));

test('42 items, 21 uses: adding each use as its own offer would exceed the 20-adjustment limit, so it is not suggested', () => {
  const entry = receipt(items42, [offer(items42, { buy: 2, benefit: 'price', value: 150 })]);
  const message = offerContainmentError(entry)!;
  assert.match(message, NOTICE);
  assert.match(message, /used 21 times/);
  assert.doesNotMatch(message, SEPARATE);
  // The manual split it does suggest works when entered.
  assert.match(message, MANUAL);
  assert.ok(accepted(receipt(items42, [manual(items42, offer(items42, { buy: 2, benefit: 'price', value: 150 }))])));
});

test('42 items, 21 uses, printed saving differing: nothing works, and the message says so without a workaround', () => {
  const entry = receipt(items42, [offer(items42, { buy: 2, benefit: 'price', value: 150 }, { printedAmount: 1234 })]);
  const message = offerContainmentError(entry)!;
  assert.match(message, /printed saving differs/);
  assert.doesNotMatch(message, SEPARATE);
  assert.doesNotMatch(message, MANUAL);
  assert.doesNotMatch(message, /Clear the printed saving/, 'clearing it leaves the pooled split, which is refused');
  assert.match(message, /would need 21 adjustments, more than the 20 a receipt can hold/);
  assert.match(message, /no supported way to record it on this receipt yet/);
  // Indeed: clearing the printed saving is still refused.
  const cleared = structuredClone(entry); delete cleared.adjustments![0].printedAmount;
  assert.equal(accepted(cleared), false);
});

const four = [350, 300, 280, 250].map((amount, k) => item(k, amount));
const deal = offer(four, { buy: 2, benefit: 'price', value: 500 }, { label: '2 for £5' });
const separate = (original: ReturnType<typeof offer>, uses: [string, number][][]) => uses.map((use, k) => ({ ...original, id: `${original.id}-${k}`,
  scope: { type: 'items', itemIds: use.map(([id]) => id), ...(use.some(([, count]) => count) ? { portions: Object.fromEntries(use.filter(([, n]) => n)) } : {}) } }));

test('other adjustments use the capacity: separate uses are suggested only while they fit, and work when they do', () => {
  // 18 coupons + the offer: splitting gives 18 + 2 = 20, within the limit.
  const fits = receipt(four, [deal, ...coupons(18)]);
  assert.match(offerContainmentError(fits)!, SEPARATE);
  assert.ok(accepted(receipt(four, [...separate(deal, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]), ...coupons(18)])));
  // 19 coupons + the offer: splitting would need 21.
  const full = receipt(four, [deal, ...coupons(19)]);
  const message = offerContainmentError(full)!;
  assert.doesNotMatch(message, SEPARATE);
  assert.match(message, MANUAL);
  assert.equal(accepted(receipt(four, [...separate(deal, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]), ...coupons(19)])), false, 'would indeed exceed the limit');
  assert.ok(accepted(receipt(four, [manual(four, deal, 500), ...coupons(19)])), 'the manual split suggested instead works');
});

test('separate uses on a shared quantity line are expressed with portion counts, and work', () => {
  // A quantity of 3 at £1.50 each and three £1.50 items, "1p off every two": uses {A, A}, {A, B}, {C, D}.
  const items = [item(0, 450, 3), item(1, 150), item(2, 150), item(3, 150)];
  const penny = offer(items, { buy: 2, benefit: 'amount', value: 1 }, { label: '1p off every two' });
  const message = offerContainmentError(receipt(items, [penny]))!;
  assert.match(message, SEPARATE);
  assert.ok(accepted(receipt(items, separate(penny, [[['x0', 2]], [['x0', 1], ['x1', 1]], [['x2', 1], ['x3', 1]]]))));
});

test('an offer in an overlap group is split with each use on its own letter, as the editor assigns them, and that works', () => {
  // The editor gives every item discount an overlap letter. Separate uses cannot share the original's:
  // a letter must cover the same portions on each discount it marks.
  const grouped = { ...deal, group: 'A' };
  assert.match(offerContainmentError(receipt(four, [grouped]))!, SEPARATE);
  const sameLetter = separate(grouped, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]);
  assert.equal(accepted(receipt(four, sameLetter)), false, 'one letter on both uses is refused');
  assert.ok(accepted(receipt(four, sameLetter.map((value, k) => ({ ...value, group: 'AB'[k] })))), 'a letter each is accepted');
});

test('a maximum that binds while the printed saving matches it: removing only the maximum is not offered, since the printed saving would then differ', () => {
  const capped = offer(four, { buy: 2, benefit: 'price', value: 500, cap: 50 }, { printedAmount: 50, label: '2 for £5' });
  const [refusal] = offerContainmentRefusals(receipt(four, [capped]));
  assert.equal(refusal.reason, 'cap');
  assert.ok(!refusal.guidance!.remedies.includes('remove-cap'));
  const removed = structuredClone(capped); delete (removed.rule as { cap?: number }).cap;
  assert.equal(accepted(receipt(four, [removed])), false, 'the printed 50p would then differ from the 100p calculation');
});

test('the message stays short: one statement and at most two suggestions', () => {
  for (const entry of [receipt(four, [deal]), receipt(items42, [offer(items42, { buy: 2, benefit: 'price', value: 150 })]), receipt(four, [deal, ...coupons(19)])]) {
    const message = offerContainmentError(entry)!;
    assert.ok(message.split('. ').length <= 2, message);
    assert.ok((message.match(/, or /g) ?? []).length <= 1, message);
  }
});
