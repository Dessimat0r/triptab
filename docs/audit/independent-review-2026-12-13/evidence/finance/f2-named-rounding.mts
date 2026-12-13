// F2 evidence: named-adjustment rounding under the saved rule and under TripTab's existing exact-fx-v1 rule.
// Runs TripTab's own model over the oracle fixtures of the three named-adjustment kinds and writes
// oracle.py-compatible JSONL. It makes no judgement; oracle.py does that, sharing no code with TripTab.
//
//   saved_<label>.jsonl  the rule TripTab stamps on the entry (receipt-offers or native-settlement-v2)
//   exact_<label>.jsonl  the same saved entry after the real exact-fx-v1 opt-in write: validateLedger with
//                        the saved ledger as previous and the rule as the only change, as the review flow posts it
//
// The script also recomputes each entry directly with exact-fx-v1 and reports whether that matches the
// opt-in write and whether the converted total changes. Same-currency receipts are refused by both paths.
// Diagnostic only: it changes no application code and stores nothing.
//
// Usage (repo root):
//   node --import tsx docs/audit/independent-review-2026-12-13/evidence/finance/f2-named-rounding.mts \
//     fixtures.jsonl <outdir> <label> [fixture index to print ...]
import { readFileSync, writeFileSync } from 'node:fs';
import { validateLedger, expenseShares, expenseTotal, balances, settlements } from '../../../../../lib/model.ts';

const clone = <T,>(value: T): T => JSON.parse(JSON.stringify(value));
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const NAMED_KINDS = new Set(['named', 'fx_named', 'vnd_settle']);
const EXACT_FX = 'exact-fx-v1';

const [fixturePath, outDir, label, ...printArgs] = process.argv.slice(2);
const toPrint = new Set(printArgs.map(Number));
const lines = readFileSync(fixturePath, 'utf8').split('\n').filter(Boolean);
const saved: string[] = [];
const exact: string[] = [];
const refusals = new Map<string, number>();
const count = (key: string) => refusals.set(key, (refusals.get(key) ?? 0) + 1);
let foreign = 0, sameCurrency = 0, directDiffers = 0, totalChanged = 0;

function result(trip: any) {
  const expense = trip.expenses[0];
  return {
    rule: expense.adjustmentAllocation ?? null,
    total: expenseTotal(expense, trip.currency),
    shares: expenseShares(expense, trip.members, trip.currency),
    balances: balances(trip),
    settlements: settlements(trip),
  };
}

lines.forEach((line, index) => {
  const fixture = JSON.parse(line);
  if (!NAMED_KINDS.has(fixture.kind)) return;
  const base = { index, kind: fixture.kind, seed: fixture.seed };
  let ledger: any;
  try {
    ledger = validateLedger({ trips: [clone(fixture.trip)] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true });
  } catch (error) {
    // Refused on entry (for example the VND conversion cap): not scored under either rule.
    saved.push(JSON.stringify({ ...base, validationError: message(error) }));
    return;
  }
  const trip = ledger.trips[0];
  const isForeign = trip.expenses[0].currency !== trip.currency;
  if (isForeign) foreign++; else sameCurrency++;
  const before = result(trip);
  saved.push(JSON.stringify({ ...base, ...before }));

  // The real opt-in write: the rule is the only change, posted against the saved ledger.
  const posted = clone(trip);
  posted.expenses[0].adjustmentAllocation = EXACT_FX;
  let after: ReturnType<typeof result> | undefined;
  try {
    const next = validateLedger({ trips: [posted] }, { previous: ledger, source: 'web', claimEditedProposals: true });
    after = result(next.trips[0]);
    exact.push(JSON.stringify({ ...base, ...after }));
  } catch (error) {
    count(`${isForeign ? 'foreign' : 'same-currency'} opt-in write refused: ${message(error)}`);
    exact.push(JSON.stringify({ ...base, validationError: message(error) }));
  }

  // Direct recalculation of the saved entry with the rule switched, using TripTab's own code.
  const direct = clone(trip);
  direct.expenses[0].adjustmentAllocation = EXACT_FX;
  try {
    const value = result(direct);
    if (!after || JSON.stringify(value.shares) !== JSON.stringify(after.shares)) directDiffers++;
    if (value.total !== before.total) totalChanged++;
  } catch (error) {
    count(`${isForeign ? 'foreign' : 'same-currency'} direct calculation refused: ${message(error)}`);
  }

  if (toPrint.has(index)) {
    const e = trip.expenses[0];
    console.log(`fixture ${index} (${fixture.kind}, receipt ${e.id}, ${e.currency} settled in ${trip.currency}): `
      + `items ${e.items.map((item: any) => item.amount).join(' + ')}; named adjustments `
      + `${(e.adjustments ?? []).filter((a: any) => a.memberSplit).map((a: any) => `${a.kind} ${a.amount ?? `${a.percent}%`} ${a.memberSplit.mode} among ${(a.memberSplit.memberIds ?? Object.keys(a.memberSplit.amounts)).length}`).join('; ')}; `
      + `total ${before.total}; saved rule ${before.rule} shares ${JSON.stringify(before.shares)}; `
      + `exact-fx-v1 ${after ? JSON.stringify(after.shares) : 'refused'}`);
  }
});

writeFileSync(`${outDir}/saved_${label}.jsonl`, saved.join('\n') + '\n');
writeFileSync(`${outDir}/exact_${label}.jsonl`, exact.join('\n') + '\n');
console.log(`${label}: named-adjustment fixtures ${saved.length}; validated ${foreign + sameCurrency} `
  + `(${foreign} foreign, ${sameCurrency} same-currency); exact-fx-v1 direct result differs from the opt-in write: `
  + `${directDiffers}; converted total changed by exact-fx-v1: ${totalChanged}`);
for (const [key, n] of [...refusals].sort()) console.log(`  ${n}  ${key}`);
