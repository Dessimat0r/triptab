import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calculationSize, explainedOfferRefusals, guidanceBudget, GUIDANCE_WORK_LIMIT, offerContainmentError, offerContainmentRefusals, type GuidanceBudget } from '../lib/offer-containment';
import { LedgerValidationError, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * Final B2 correction: every optional calculation guidance makes is projected on the receipt it would
 * calculate, replacement adjustments included, and runs only within GUIDANCE_WORK_LIMIT. The review's
 * case: 40 qualifying items, 24 unrelated lines of 200 units and one "2 for £5" used 20 times is 4,840
 * work units as entered, but adding each use as its own offer is 20 adjustments: 96,800. That
 * replacement must never be calculated. Mandatory validation is the same whatever guidance does.
 */
const members = [{ id: 'ada', name: 'ada' }];
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const SEPARATE = /add each use as its own offer on just its items/i;
const trip = (expenses: unknown[] = []) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses }) as unknown as Trip;
const empty: Ledger = { trips: [trip()] };
type Item = { id: string; name: string; amount: number; members: string[]; quantity?: { total: number } };
const qualifying: Item[] = Array.from({ length: 40 }, (_, k) => ({ id: `q${k}`, name: `Qualifying ${k}`, amount: 200 + 11 * k, members: ['ada'] }));
/** Unrelated lines holding `units` portions in all, at most 200 a line. */
const unrelated = (units: number): Item[] => Array.from({ length: Math.ceil(units / 200) }, (_, k) => {
  const total = Math.min(200, units - 200 * k);
  return { id: `u${k}`, name: `Unrelated ${k}`, amount: 150 * total, members: ['ada'], quantity: { total } };
});
const deal = { id: 'deal', kind: 'discount', label: '2 for £5', scope: { type: 'items', itemIds: qualifying.map(item => item.id) }, rule: { version: 1, buy: 2, benefit: 'price', value: 500 } };
const receipt = (items: Item[], adjustments: unknown[] = [deal]) =>
  ({ id: 'r', title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items, adjustments }) as unknown as Expense;
/** Each use as its own offer, by hand: chunks of two by price, highest first. */
const separated = (items: Item[]) => {
  const sorted = [...qualifying].sort((a, b) => b.amount - a.amount);
  return receipt(items, Array.from({ length: 20 }, (_, k) => ({ ...deal, id: `use-${k}`, scope: { type: 'items', itemIds: [sorted[2 * k].id, sorted[2 * k + 1].id] } })));
};
/** The production budget, recording each calculation guidance asks for: its projected size, and whether it ran. */
function recording(limit = GUIDANCE_WORK_LIMIT) {
  const inner = guidanceBudget(limit);
  const runs: { size: number; ran: boolean }[] = [];
  const budget: GuidanceBudget = { limit, run: (entry, calculation) => {
    const record = { size: calculationSize(entry), ran: false };
    runs.push(record);
    return inner.run(entry, () => { record.ran = true; return calculation(); });
  } };
  return { budget, runs };
}
const accepted = (expense: Expense) => {
  try { validateLedger({ trips: [trip([expense])] }, { source: 'web', previous: empty }); return true; }
  catch (error) { assert.ok(error instanceof LedgerValidationError, String(error)); return false; }
};

test('the review’s case: 4,840 as entered, 96,800 with each use as its own offer; the replacement never runs, and the refusal states its reason only', () => {
  const items = [...qualifying, ...unrelated(24 * 200)];
  const entry = receipt(items);
  assert.equal(calculationSize(entry), 4_840);
  assert.equal(calculationSize(separated(items)), 96_800);
  const { budget, runs } = recording();
  const [refusal] = explainedOfferRefusals(entry, undefined, budget);
  assert.equal(refusal.reason, 'shared');
  assert.equal(refusal.uses, 20);
  assert.deepEqual(refusal.guidance, { remedies: [] });
  // Guidance asked once, for the 96,800 replacement, and nothing ran: neither the uses nor the replacement assessment.
  assert.deepEqual(runs, [{ size: 96_800, ran: false }]);
  assert.ok(!runs.some(run => run.ran && run.size > GUIDANCE_WORK_LIMIT));
  const message = offerContainmentError(entry)!;
  assert.match(message, NOTICE);
  assert.doesNotMatch(message, SEPARATE);
  assert.match(message, /own items\.$/);
});

for (const [name, units, offered] of [['below', 209, true], ['at', 210, true], ['above', 211, false]] as const) {
  test(`replacement workload ${name} the limit (${(40 + units) * 20}): separate uses ${offered ? 'are calculated, suggested and work' : 'are never calculated or suggested'}`, () => {
    const items = [...qualifying, ...unrelated(units)];
    const entry = receipt(items);
    const size = calculationSize(separated(items));
    assert.equal(size, (40 + units) * 20);
    assert.equal(size <= GUIDANCE_WORK_LIMIT, offered);
    const { budget, runs } = recording();
    const [refusal] = explainedOfferRefusals(entry, undefined, budget);
    assert.equal(refusal.guidance!.remedies.includes('separate-uses'), offered);
    assert.ok(!runs.some(run => run.ran && run.size > GUIDANCE_WORK_LIMIT), JSON.stringify(runs));
    if (offered) {
      // The uses' lines and the whole replacement receipt were each calculated once, within the limit.
      assert.deepEqual(runs, [{ size, ran: true }, { size, ran: true }]);
      assert.match(offerContainmentError(entry)!, SEPARATE);
      assert.ok(accepted(separated(items)), 'the suggested remedy, applied by hand, is accepted');
    } else {
      assert.deepEqual(runs, [{ size, ran: false }]);
      assert.match(offerContainmentError(entry)!, /own items\.$/);
    }
  });
}

test('an affordable direct remedy is still offered and works', () => {
  // The same deal as discounted portions of a cheapest-item offer: "half price on the cheaper" pooled.
  const half = { ...deal, label: 'Half price', rule: { version: 1, buy: 2, cheapest: 1, benefit: 'percent', value: 50 } };
  const items = [...qualifying, ...unrelated(24 * 200)];
  const { budget, runs } = recording();
  const [refusal] = explainedOfferRefusals(receipt(items, [half]), undefined, budget);
  assert.deepEqual(refusal.guidance!.remedies, ['discounted-portions'], 'separate uses (96,800) are not; the direct change (4,840) is');
  assert.deepEqual(runs, [{ size: 4_840, ran: true }, { size: 96_800, ran: false }]);
  assert.ok(accepted(receipt(items, [{ ...half, rewardOnly: true }])));
});

test('a previous version that guidance could not afford to calculate withholds the remedy, never the check', () => {
  // The final review's overlapping case on four £1 items: "10p off every two" printed 40p, edited, then an
  // unchanged "10% off every two" printed 36p. Clearing the first's printed saving would need the
  // historical safeguard to calculate the stored version (8,008, over the limit), so it is not offered.
  const items = qualifying.slice(0, 4).map(item => ({ ...item, amount: 100 }));
  const scope = { type: 'items', itemIds: items.map(item => item.id) };
  const first = { id: 'first', kind: 'discount', label: '10p off every two', scope, rule: { version: 1, buy: 2, benefit: 'amount', value: 10 }, printedAmount: 40 };
  const later = { id: 'later', kind: 'discount', label: '10% off every two', scope, rule: { version: 1, buy: 2, benefit: 'percent', value: 10 }, printedAmount: 36, stacking: true };
  const previous = receipt([...items, ...unrelated(4_000)], [first, later]);
  const current = receipt([...items, ...unrelated(2_000)], [{ ...first, label: 'Edited' }, later]);
  assert.equal(calculationSize(current), 4_008);
  assert.equal(calculationSize(previous), 8_008);
  const { budget, runs } = recording();
  const refusals = explainedOfferRefusals(current, previous, budget);
  assert.deepEqual(refusals.map(value => [value.id, value.reason]), [['first', 'printed']]);
  assert.deepEqual(refusals[0].guidance, { remedies: [] });
  assert.deepEqual(runs, [{ size: 4_008, ran: true }, { size: 8_008, ran: false }], 'the replacement ran; the stored version did not');
  // The mandatory check, which may need the stored version, is not budgeted and decides the same.
  assert.deepEqual(offerContainmentRefusals(current, previous).map(value => [value.id, value.reason]), [['first', 'printed']]);
});

test('mandatory validation is unaffected: the same offers are refused, for the same reasons, whatever the guidance budget', () => {
  for (const units of [0, 209, 210, 211, 24 * 200]) {
    const entry = receipt([...qualifying, ...unrelated(units)]);
    const mandatory = offerContainmentRefusals(entry).map(value => [value.id, value.reason, value.uses]);
    assert.deepEqual(mandatory, [['deal', 'shared', 20]]);
    for (const limit of [0, GUIDANCE_WORK_LIMIT, 1_000_000]) {
      const { budget, runs } = recording(limit);
      assert.deepEqual(explainedOfferRefusals(entry, undefined, budget).map(value => [value.id, value.reason, value.uses]), mandatory, `${units} units, limit ${limit}`);
      if (limit === 0) assert.ok(runs.every(run => !run.ran));
    }
    assert.throws(() => validateLedger({ trips: [trip([entry])] }, { source: 'web', previous: empty }), /“2 for £5” is used 20 times on this receipt, and with this split/);
  }
});
