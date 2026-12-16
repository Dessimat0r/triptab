import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculationSize, explainedOfferRefusals, GUIDANCE_WORK_LIMIT, offerContainmentError, offerContainmentRefusals } from '../lib/offer-containment';
import { ZodError } from 'zod';
import { LedgerValidationError, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * Refusal guidance (review findings B3, and the final B2/B3 corrections). Guidance is optional and
 * separate from the mandatory check: it is built directly from the refusal (no search), within a
 * fixed budget, and a remedy is named only when the whole changed receipt is shown to work: the
 * targeted offer passes, and no other offer, later, overlapping or historical, newly fails. Each
 * suggestion here is applied by hand, independently of the containment code, and must be accepted;
 * an alternative that would fail is not offered; and where none is shown to work, the refusal states
 * its reason only, without promising a workaround.
 */
const members = ['ada', 'ben', 'cam', 'dan'].map(id => ({ id, name: id }));
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const SEPARATE = /add each use as its own offer on just its items/i;
const NO_REMEDY = /own items\.$/;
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

// The review's reproduction: 42 items, so "2 for £1.50" is used 21 times.
const items42 = Array.from({ length: 42 }, (_, k) => item(k, 100 + 7 * k));

test('42 items, 21 uses: separate uses would exceed the 20-adjustment limit, so the refusal states its reason only', () => {
  const entry = receipt(items42, [offer(items42, { buy: 2, benefit: 'price', value: 150 })]);
  const message = offerContainmentError(entry)!;
  assert.match(message, NOTICE);
  assert.match(message, /used 21 times/);
  assert.doesNotMatch(message, SEPARATE);
  assert.match(message, NO_REMEDY, 'no workaround is promised');
  assert.doesNotMatch(message, /manually|no supported way/);
});

test('42 items, 21 uses, printed saving differing: clearing it would still be refused, so nothing is suggested', () => {
  const entry = receipt(items42, [offer(items42, { buy: 2, benefit: 'price', value: 150 }, { printedAmount: 1234 })]);
  const message = offerContainmentError(entry)!;
  assert.match(message, /printed saving differs/);
  assert.match(message, NO_REMEDY);
  const cleared = structuredClone(entry); delete cleared.adjustments![0].printedAmount;
  assert.equal(accepted(cleared), false, 'indeed: clearing the printed saving leaves the pooled split');
});

const four = [350, 300, 280, 250].map((amount, k) => item(k, amount));
const deal = offer(four, { buy: 2, benefit: 'price', value: 500 }, { label: '2 for £5' });
const separate = (original: ReturnType<typeof offer>, uses: [string, number][][]) => uses.map((use, k) => ({ ...original, id: `${original.id}-${k}`,
  scope: { type: 'items', itemIds: use.map(([id]) => id), ...(use.some(([, count]) => count) ? { portions: Object.fromEntries(use.filter(([, n]) => n)) } : {}) } }));

test('other adjustments use the capacity: separate uses are suggested only while they fit, and work when they do', () => {
  // 18 coupons + the offer: splitting gives 18 + 2 = 20, within the limit.
  assert.match(offerContainmentError(receipt(four, [deal, ...coupons(18)]))!, SEPARATE);
  assert.ok(accepted(receipt(four, [...separate(deal, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]), ...coupons(18)])));
  // 19 coupons + the offer: splitting would need 21.
  const message = offerContainmentError(receipt(four, [deal, ...coupons(19)]))!;
  assert.doesNotMatch(message, SEPARATE);
  assert.match(message, NO_REMEDY);
  assert.equal(accepted(receipt(four, [...separate(deal, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]), ...coupons(19)])), false, 'would indeed exceed the limit');
});

test('separate uses on a shared quantity line are expressed with portion counts, and work', () => {
  // A quantity of 3 at £1.50 each and three £1.50 items, "1p off every two": uses {A, A}, {A, B}, {C, D}.
  const items = [item(0, 450, 3), item(1, 150), item(2, 150), item(3, 150)];
  const penny = offer(items, { buy: 2, benefit: 'amount', value: 1 }, { label: '1p off every two' });
  assert.match(offerContainmentError(receipt(items, [penny]))!, SEPARATE);
  assert.ok(accepted(receipt(items, separate(penny, [[['x0', 2]], [['x0', 1], ['x1', 1]], [['x2', 1], ['x3', 1]]]))));
});

test('an offer in an overlap group is split with each use on its own letter, as the editor assigns them, and that works', () => {
  const grouped = { ...deal, group: 'A' };
  assert.match(offerContainmentError(receipt(four, [grouped]))!, SEPARATE);
  const sameLetter = separate(grouped, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]);
  assert.equal(accepted(receipt(four, sameLetter)), false, 'one letter on both uses is refused');
  assert.ok(accepted(receipt(four, sameLetter.map((value, k) => ({ ...value, group: 'AB'[k] })))), 'a letter each is accepted');
});

test('a maximum that binds while the printed saving matches it: removing only the maximum is not offered', () => {
  const capped = offer(four, { buy: 2, benefit: 'price', value: 500, cap: 50 }, { printedAmount: 50, label: '2 for £5' });
  const [refusal] = explainedOfferRefusals(receipt(four, [capped]));
  assert.equal(refusal.reason, 'cap');
  assert.ok(!refusal.guidance!.remedies.includes('remove-cap'));
  const removed = structuredClone(capped); delete (removed.rule as { cap?: number }).cap;
  assert.equal(accepted(receipt(four, [removed])), false, 'the printed 50p would then differ from the 180p calculation');
});

test('separate uses are suggested only for a split refusal: a printed saving or a maximum is not kept by them', () => {
  for (const extra of [{ printedAmount: 150 }, { rule: { version: 1, buy: 2, benefit: 'price', value: 500, cap: 100 } }]) {
    const message = offerContainmentError(receipt(four, [{ ...deal, ...extra }]))!;
    assert.doesNotMatch(message, SEPARATE, JSON.stringify(extra));
  }
});

test('the message stays short: one statement and at most two suggestions', () => {
  for (const entry of [receipt(four, [deal]), receipt(items42, [offer(items42, { buy: 2, benefit: 'price', value: 150 })]), receipt(four, [deal, ...coupons(19)])]) {
    const message = offerContainmentError(entry)!;
    assert.ok(message.split('. ').length <= 2, message);
    assert.ok((message.match(/, or /g) ?? []).length <= 1, message);
  }
});

// The final review's overlapping-offer case: four £1 items; "10p off every two" printed 40p, then
// "10% off every two" printed 36p. The second's 36p is 10% of what the first's printed 40p leaves.
const pounds = [0, 1, 2, 3].map(k => item(k, 100));
const tenPence = offer(pounds, { buy: 2, benefit: 'amount', value: 10 }, { id: 'first', label: '10p off every two', printedAmount: 40 });
const tenPercent = offer(pounds, { buy: 2, benefit: 'percent', value: 10 }, { id: 'second', label: '10% off every two', printedAmount: 36, stacking: true });

test('overlapping offers: a remedy that would make a later offer fail is not suggested (clearing the printed saving)', () => {
  const entry = receipt(pounds, [tenPence, tenPercent]);
  assert.deepEqual(offerContainmentRefusals(entry).map(refusal => [refusal.id, refusal.reason]), [['first', 'printed']], 'only the first fails now');
  const message = offerContainmentError(entry)!;
  assert.match(message, /“10p off every two” is used 2 times on this receipt and its printed saving differs/);
  assert.doesNotMatch(message, /Clear the printed saving/i);
  assert.doesNotMatch(message, SEPARATE);
  assert.match(message, NO_REMEDY);
  // By hand: clearing it leaves the first saving 20p, so the second calculates 38p against its printed 36p.
  const cleared = structuredClone(entry); delete cleared.adjustments![0].printedAmount;
  assert.throws(() => validateLedger({ trips: [trip([cleared])] }, { source: 'web', previous: empty }), /“10% off every two” is used 2 times on this receipt and its printed saving differs/);
  // Without the second offer the same remedy works, and is suggested.
  assert.match(offerContainmentError(receipt(pounds, [tenPence]))!, /Clear the printed saving\.$/);
  assert.ok(accepted(receipt(pounds, [{ ...tenPence, printedAmount: undefined }])));
});

test('overlapping offers: separating the uses is not suggested when a later offer would then fail', () => {
  // By hand, the review's second recommendation: the first offer as two single uses also leaves the second at 38p.
  const separated = receipt(pounds, [...separate({ ...tenPence, printedAmount: undefined } as never, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]), tenPercent]);
  assert.throws(() => validateLedger({ trips: [trip([separated])] }, { source: 'web', previous: empty }), /“10% off every two” is used 2 times on this receipt and its printed saving differs/);
  // And for a split refusal, where separate uses are otherwise offered: "2 for £5" pooled, then
  // "10% off the cheapest of every two" printed at what the pooled split leaves (46p).
  const cheapest = offer(four, { buy: 2, cheapest: 1, benefit: 'percent', value: 10 }, { id: 'second', label: '10% off the cheaper', printedAmount: 46, stacking: true });
  const entry = receipt(four, [deal, cheapest]);
  assert.deepEqual(offerContainmentRefusals(entry).map(refusal => [refusal.id, refusal.reason]), [['deal', 'shared']]);
  assert.match(offerContainmentError(receipt(four, [deal]))!, SEPARATE, 'alone, separate uses work and are suggested');
  const message = offerContainmentError(entry)!;
  assert.doesNotMatch(message, SEPARATE);
  assert.match(message, NO_REMEDY);
  const split = receipt(four, [...separate(deal, [[['x0', 0], ['x1', 0]], [['x2', 0], ['x3', 0]]]), cheapest]);
  assert.throws(() => validateLedger({ trips: [trip([split])] }, { source: 'web', previous: empty }), /“10% off the cheaper” is used 2 times on this receipt and its printed saving differs/);
});

test('an existing, unrelated failure is not mistaken for one the remedy introduces', () => {
  // The first offer on four £1 items, and an unrelated pooled "2 for £5" on four other items.
  const others = [350, 300, 280, 250].map((amount, k) => ({ ...item(k, amount), id: `y${k}` }));
  const pooled = { ...offer(others, { buy: 2, benefit: 'price', value: 500 }, { label: '2 for £5' }), id: 'pooled' };
  const entry = receipt([...pounds, ...others], [tenPence, pooled]);
  assert.deepEqual(offerContainmentRefusals(entry).map(refusal => refusal.id), ['first', 'pooled']);
  assert.match(offerContainmentError(entry)!, /“10p off every two and 1 more”.* Clear the printed saving\.$/);
  // By hand: once cleared, only the unrelated offer is still refused, exactly as before.
  const cleared = receipt([...pounds, ...others], [{ ...tenPence, printedAmount: undefined }, pooled]);
  assert.deepEqual(offerContainmentRefusals(cleared).map(refusal => refusal.id), ['pooled']);
});

test('a historical offer that the remedy would change financially is protected: the remedy is not suggested', () => {
  // A stored entry, before containment: the first offer and a historical "10% off every two" over
  // six lines printed at 60p (not its 71p calculation), which stays only while exactly as stored.
  const lines = [100, 100, 100, 100, 300, 50].map((amount, k) => item(k, amount));
  const first = offer(lines.slice(0, 4), { buy: 2, benefit: 'amount', value: 10 }, { id: 'first', label: '10p off every two', printedAmount: 40 });
  const historical = offer(lines, { buy: 2, benefit: 'percent', value: 10 }, { id: 'historical', label: '10% off every two', printedAmount: 60, stacking: true });
  const previous = receipt(lines, [first, historical]);
  const edited = receipt(lines, [{ ...first, label: '10p off each pair' }, historical]);
  assert.deepEqual(offerContainmentRefusals(edited, previous).map(refusal => refusal.id), ['first'], 'the historical offer is unchanged, so kept');
  const message = offerContainmentError(edited, previous)!;
  assert.doesNotMatch(message, /Clear the printed saving/i);
  assert.match(message, NO_REMEDY);
  // By hand: clearing it moves the historical offer's stored parts, which is a financial change.
  const cleared = receipt(lines, [{ ...first, label: '10p off each pair', printedAmount: undefined }, historical]);
  assert.deepEqual(offerContainmentRefusals(cleared, previous).map(refusal => refusal.id), ['historical']);
});

test('guidance has a fixed budget: above it, the refusal states its reason and no extra calculation is made', () => {
  // 21 lines of 12 and the offer plus 19 coupons: 252 portions × 20 adjustments = 5,040 > 5,000.
  const big = Array.from({ length: 21 }, (_, k) => item(k, 12 * (300 + k), 12));
  const pooled = offer(big, { buy: 2, benefit: 'price', value: 500 }, { label: '2 for £5' });
  const over = receipt(big, [pooled, ...coupons(19)]);
  assert.ok(calculationSize(over) > GUIDANCE_WORK_LIMIT);
  const [refusal] = explainedOfferRefusals(over);
  assert.equal(refusal.guidance, undefined);
  assert.match(offerContainmentError(over)!, NO_REMEDY);
  // The mandatory check is unchanged by the budget: the same offers are refused either way.
  assert.deepEqual(explainedOfferRefusals(over).map(value => [value.id, value.reason]), offerContainmentRefusals(over).map(value => [value.id, value.reason]));
  // Just within the budget, guidance is worked out.
  const under = receipt(big.slice(0, 20), [offer(big.slice(0, 20), { buy: 2, benefit: 'price', value: 500 }, { label: '2 for £5' }), ...coupons(19)]);
  assert.ok(calculationSize(under) <= GUIDANCE_WORK_LIMIT);
  assert.ok(explainedOfferRefusals(under)[0].guidance);
});
