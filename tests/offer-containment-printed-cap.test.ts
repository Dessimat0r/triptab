import assert from 'node:assert/strict';
import { test } from 'node:test';
import { builtInOffers } from '../lib/offer-rules';
import { misallocatedOffers, offerContainmentRefusals, type OfferRemedy } from '../lib/offer-containment';
import { LedgerValidationError, stampCalculationRules, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * Review finding B1: a printed saving and a maximum saving are checked independently of each other
 * and of the allocation, so neither can hide a failure of another:
 *   1. the offer's own saving (after its maximum) against the sum of its uses' savings;
 *   2. the saving applied (the printed amount, if any) against the offer's own saving;
 *   3. the joint admissibility of the line parts.
 * The expected outcome of every combination is worked out here by hand, not by the containment code.
 * Every alternative a refusal suggests is then applied and must be accepted (B3).
 */
const members = ['ada', 'ben', 'cam', 'dan'].map(id => ({ id, name: id }));
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const trip = (expenses: unknown[] = []) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses }) as unknown as Trip;
const empty: Ledger = { trips: [trip()] };
const items = [0, 1, 2, 3].map(k => ({ id: `i${k}`, name: `Item ${k}`, amount: 100, members: [members[k].id] }));
const write = (expense: Expense, previous: Ledger | undefined = empty) =>
  validateLedger({ trips: [trip([expense])] }, { source: 'web', ...(previous ? { previous } : {}) }).trips[0].expenses[0];
const accepted = (expense: Expense, previous?: Ledger) => { try { write(expense, previous); return true; } catch (error) { assert.ok(error instanceof LedgerValidationError && NOTICE.test(error.message), String(error)); return false; } };

// Each rule gives 10p per use on four £1 items: two uses, 20p before any maximum. With equal prices
// every use's 10p splits 5p/5p over its items, or lands whole on its one discounted item.
const rules = {
  'custom, every item': { rule: { buy: 2, benefit: 'amount', value: 10 }, choices: [false] },
  'custom, cheapest item': { rule: { buy: 2, cheapest: 1, benefit: 'amount', value: 10 }, choices: [false, true] },
  'tagged set-price preset': { rule: { buy: 2, cheapest: 1, benefit: 'price', value: 90, pairing: 'highest-lowest' }, choices: [false, true] },
  // Without a maximum this is the uncustomised preset shared across the offer (D01); a maximum customises it.
  'set-price preset, shared across the offer': { rule: { ...builtInOffers.secondPrice.rule, value: 90 }, choices: [false] },
} as const;
const UNCAPPED = 20;
const printedCases = [undefined, 20, 15, 18] as const;
const capCases = [undefined, 25, 20, 15] as const; // none, not binding, exactly the total (not binding), binding

const expense = (rule: object, rewardOnly: boolean, printed?: number, cap?: number) => ({
  id: 'r', title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items,
  adjustments: [{ id: 'offer', kind: 'discount', label: '10p off every two', scope: { type: 'items', itemIds: items.map(item => item.id) },
    rule: { version: 1, ...rule, ...(cap === undefined ? {} : { cap }) }, ...(printed === undefined ? {} : { printedAmount: printed }), ...(rewardOnly ? { rewardOnly: true } : {}) }],
}) as unknown as Expense;

/** The expected outcome, by hand: which of the independent conditions fail. */
function expected(printed?: number, cap?: number) {
  const calculated = Math.min(UNCAPPED, cap ?? Infinity);
  const applied = printed ?? calculated;
  const capBinds = calculated !== UNCAPPED, printedDiffers = applied !== calculated;
  return capBinds && printedDiffers ? 'printed-and-cap' : capBinds ? 'cap' : printedDiffers ? 'printed' : undefined;
}

/** Applies a suggested alternative to the record, independently of the containment code. */
function withRemedy(entry: Expense, remedy: OfferRemedy): Expense {
  const next = structuredClone(entry);
  const offer = next.adjustments![0];
  if (remedy === 'clear-printed' || remedy === 'clear-printed-and-cap') delete offer.printedAmount;
  if (remedy === 'remove-cap' || remedy === 'clear-printed-and-cap') delete offer.rule!.cap;
  if (remedy === 'discounted-portions') offer.rewardOnly = true;
  if (remedy === 'separate-uses') {
    // The uses, by hand: chunks of two by price then line, or highest with lowest for the preset.
    const uses = offer.rule!.pairing ? [['i0', 'i3'], ['i1', 'i2']] : [['i0', 'i1'], ['i2', 'i3']];
    next.adjustments = uses.map((ids, k) => ({ ...offer, id: `use-${k}`, printedAmount: undefined, scope: { type: 'items', itemIds: ids } }));
  }
  if (remedy === 'manual') throw new Error('a printed or capped offer is never given a manual split');
  return next;
}

for (const [name, { rule, choices }] of Object.entries(rules)) {
  for (const rewardOnly of choices) {
    test(`printed saving × maximum, ${name}, ${rewardOnly ? 'discounted portions' : 'default split'}: each condition decides on its own`, () => {
      for (const printed of printedCases) for (const cap of capCases) {
        const entry = expense(rule, rewardOnly, printed, cap);
        const want = expected(printed, cap);
        const label = JSON.stringify({ printed, cap, want });
        assert.equal(misallocatedOffers(entry)[0]?.reason, want, label);
        assert.equal(accepted(entry), want === undefined, label);
        if (!want) continue;
        // The message names every failed condition.
        assert.throws(() => write(entry), (error: Error) => (want !== 'cap' ? /printed saving differs/.test(error.message) : true)
          && (want !== 'printed' ? /maximum saving applies/.test(error.message) : !/maximum saving applies/.test(error.message)), label);
        // Every suggested alternative works when applied; none is offered that would not.
        const [refusal] = offerContainmentRefusals(entry);
        assert.ok(refusal.guidance, label);
        for (const remedy of refusal.guidance!.remedies) assert.ok(accepted(withRemedy(entry, remedy)), `${label} ${remedy}`);
        // Clearing the printed saving alone never resolves a binding maximum, so it is never offered then.
        if (want === 'printed-and-cap') assert.ok(!refusal.guidance!.remedies.includes('clear-printed'), label);
      }
    });
  }
}

test('the reported bypass: printed 20p equal to the uses’ total hides a binding 15p maximum no longer', () => {
  const entry = expense(rules['custom, every item'].rule, false, 20, 15);
  assert.equal(misallocatedOffers(entry)[0]?.reason, 'printed-and-cap');
  assert.throws(() => write(entry), (error: Error) => /printed saving differs/.test(error.message) && /maximum saving applies/.test(error.message)
    && /Remove the maximum saving/.test(error.message) && !/Clear the printed saving[,.]/.test(error.message));
});

test('a printed saving equal to a binding maximum is refused for the maximum, not accepted as matching', () => {
  const entry = expense(rules['custom, every item'].rule, false, 15, 15);
  assert.equal(misallocatedOffers(entry)[0]?.reason, 'cap');
  assert.equal(accepted(entry), false);
});

test('historical printed and capped offers keep their calculation under the historical-edit safeguards', () => {
  const stored = stampCalculationRules(expense(rules['custom, every item'].rule, false, 20, 15), members, 'GBP');
  const previous: Ledger = { trips: [trip([stored])] };
  assert.ok(accepted({ ...structuredClone(stored), title: 'Renamed' } as Expense, previous), 'unchanged offer, unrelated edit');
  const changed = structuredClone(stored); changed.adjustments![0].printedAmount = 19;
  assert.equal(accepted(changed as Expense, previous), false, 'a changed printed saving is a new financial change');
  const moved = structuredClone(stored); moved.adjustments![0].id = 'copy';
  assert.equal(accepted(moved as Expense, previous), false, 'a copy has no previous version');
});
