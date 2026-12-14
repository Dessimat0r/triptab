// Driver: runs TripTab's own model over independent fixtures and prints raw results as JSONL.
// It makes no judgement; oracle.py compares these numbers with exact rational expectations.
// Usage (repo root): node --import tsx docs/audit/independent-review-2026-12-13/evidence/finance/run_triptab.mts fixtures.jsonl > out.jsonl
import { readFileSync } from 'node:fs';
import { validateLedger, expenseShares, expenseTotal, shares, balances, settlements } from '../../../../../lib/model.ts';
import { applyAdjustments } from '../../../../../lib/adjustments.ts';

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

function reverseKeys<T extends Record<string, unknown>>(record: T): T {
  return Object.fromEntries(Object.entries(record).reverse()) as T;
}

/** Same values, keys in reverse order: what a client that serialises in another order would post (F3). */
function permuted(trip: any) {
  const copy = clone(trip);
  let changed = false;
  for (const expense of copy.expenses) {
    if (expense.percentages && Object.keys(expense.percentages).length > 1) { expense.percentages = reverseKeys(expense.percentages); changed = true; }
    for (const item of expense.items) if (item.percentages && Object.keys(item.percentages).length > 1) { item.percentages = reverseKeys(item.percentages); changed = true; }
  }
  return changed ? copy : undefined;
}

const lines = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean);
lines.forEach((line, index) => {
  const fixture = JSON.parse(line);
  const out: Record<string, unknown> = { index, kind: fixture.kind, seed: fixture.seed };
  let ledger: any;
  try {
    ledger = validateLedger({ trips: [clone(fixture.trip)] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true });
  } catch (error) {
    out.validationError = message(error);
    console.log(JSON.stringify(out));
    return;
  }
  const trip = ledger.trips[0];
  const expense = trip.expenses[0];
  out.rule = expense.adjustmentAllocation ?? null;
  out.memberWeights = expense.memberWeights ?? null;
  try {
    out.total = expenseTotal(expense, trip.currency);
    out.shares = expenseShares(expense, trip.members, trip.currency);
    out.receiptShares = shares(expense, trip.members);
    out.applied = applyAdjustments(expense.items, expense.adjustments, expense.currency).applied;
    out.balances = balances(trip);
    out.settlements = settlements(trip);
  } catch (error) {
    out.calcError = message(error);
  }
  // F3: the server stores posted key order verbatim and prepareCalculationRules treats a
  // reorder as "unchanged", so the saved rule is kept and nothing is restamped.
  const reordered = permuted(trip);
  if (reordered) {
    try {
      const saved = validateLedger({ trips: [reordered] }, { previous: ledger, source: 'web', claimEditedProposals: true });
      const e2 = saved.trips[0].expenses[0];
      out.permutedRule = e2.adjustmentAllocation ?? null;
      out.permutedShares = expenseShares(e2, saved.trips[0].members, saved.trips[0].currency);
    } catch (error) { out.permutedError = message(error); }
  }
  // Late joiner: append a traveller who is on no expense, as the members screen does.
  try {
    const joined = clone(trip);
    joined.members.push({ id: 'zz-late-joiner', name: 'Late joiner' });
    validateLedger({ trips: [joined] }, { previous: ledger, source: 'web', claimEditedProposals: true });
    out.addTraveller = 'accepted';
  } catch (error) { out.addTraveller = message(error); }
  console.log(JSON.stringify(out));
});
