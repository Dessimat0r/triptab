/**
 * The observed side: runs TripTab's own model over oracle fixtures and
 * reports raw results keyed by member ID. It makes no judgement.
 *
 * This is the only oracle module that imports TripTab code
 * (`independence.test.ts` enforces it). Nothing in policy.ts, offers.ts,
 * compare.ts or generate.ts may import this file's TripTab dependencies.
 *
 * Modes:
 *  - `stamped`: the write path for a new entry today. The trip is posted
 *    through `validateLedger(..., { previous, source: 'web' })`, which stamps
 *    the current calculation rule, exactly as the December review's
 *    run_triptab.mts and f2-named-rounding.mts did.
 *  - one mode per calculation rule, and `legacy` for an entry with no rule:
 *    the read path for a stored entry. Every entry is given that rule and read
 *    with `parseStoredTrip`, `expenseTotal`, `expenseShares`, `balances` and
 *    `settlements`, so each historical rule's behaviour is frozen on the whole
 *    corpus, whether or not that rule would be stamped on it today.
 *
 * Receipt lines: for every entry with adjustments the driver also records
 * what `applyAdjustments` resolves, by ID: each adjustment's amount and its
 * part on each item, and each item's net price. For an item offer it records
 * the uses TripTab forms (`offerSaving`'s selection, in use order) and each
 * use's saving, from TripTab's own `offerSaving` applied to that use.
 */
import {
  balances, expenseShares, expenseTotal, parseStoredTrip, settlements, validateLedger, type Trip as AppTrip,
} from '../../lib/model';
import { applyAdjustments, percentOf } from '../../lib/adjustments';
import { offerSaving } from '../../lib/offer-rules';
import { UNRELATED_MEMBER, VARIANTS, variant, type Variant } from './permute';
import { type LineRecord, type Mode, type ObservedEntry, type ObservedRecord } from './records';
import type { Fixture, Trip } from './types';

export { MODES, RULE_MODES, type Mode, type ObservedRecord } from './records';


const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const message = (error: unknown) => {
  // Schema refusals carry a list of issues; keep their messages, not the JSON dump.
  const issues = (error as { issues?: { message?: string }[] } | null)?.issues;
  const text = Array.isArray(issues) ? issues.map(issue => issue.message ?? '').join('; ') : error instanceof Error ? error.message : String(error);
  return text.split('\n')[0].slice(0, 200);
};
const byId = (trip: AppTrip, values: number[]) => Object.fromEntries(trip.members.map((m, i) => [m.id, values[i]]));

function entries(trip: AppTrip): ObservedEntry[] {
  return trip.expenses.map(expense => {
    const rule = expense.adjustmentAllocation ?? null;
    try {
      const total = expenseTotal(expense, trip.currency);
      return [rule, total, byId(trip, expenseShares(expense, trip.members, trip.currency))];
    } catch (error) {
      return [rule, `!${message(error)}`];
    }
  });
}

type AppExpense = AppTrip['expenses'][number];

/** The uses TripTab forms for an item offer, and each use's saving; null where portions or quantities make uses inexact. */
function offerUses(expense: AppExpense, adjustmentIndex: number): [string[], number][] | null {
  const adjustments = expense.adjustments ?? [];
  const adjustment = adjustments[adjustmentIndex];
  if (!adjustment.rule || adjustment.scope.type !== 'items' || adjustment.scope.portions) return null;
  if (expense.items.some(item => (item as { quantity?: { total: number } }).quantity)) return null;
  // Net prices just before this adjustment: item-scoped adjustments apply in list order.
  const before = adjustments.slice(0, adjustmentIndex).filter(value => value.scope.type === 'items');
  const { net, errors } = applyAdjustments(expense.items, before, expense.currency);
  if (errors.length) return null;
  const scope = adjustment.scope;
  const portions = scope.itemIds.map(id => {
    const line = expense.items.findIndex(item => item.id === id);
    return { line, price: net[line] ?? 0 };
  });
  const rule = adjustment.rule;
  const offer = offerSaving(rule, portions, percentOf);
  const size = rule.pairing ? 2 : rule.buy ?? offer.selected.length;
  if (!size) return [];
  const uses: [string[], number][] = [];
  for (let start = 0; start < offer.selected.length; start += size) {
    const use = offer.selected.slice(start, start + size);
    const saving = offerSaving({ ...rule, limit: undefined, cap: undefined }, use, percentOf).amount;
    uses.push([use.map(portion => expense.items[portion.line].id!).sort(), saving]);
  }
  return uses;
}

/** Receipt lines as TripTab resolves them (see the module comment). */
function lines(expense: AppExpense): LineRecord | string | null {
  if (!expense.adjustments?.length) return null;
  try {
    const result = applyAdjustments(expense.items, expense.adjustments, expense.currency);
    if (result.errors.length) return `!${result.errors[0]}`;
    const record: LineRecord = { n: {}, a: {} };
    expense.items.forEach((item, k) => { record.n[item.id!] = result.net[k] as number; });
    expense.adjustments.forEach((adjustment, k) => {
      const applied = result.applied.find(value => value.id === adjustment.id);
      if (!applied) return;
      const uses = offerUses(expense, k);
      record.a[adjustment.id] = [applied.amount, applied.allocation ?? null, ...(uses ? [uses] : [])] as LineRecord['a'][string];
    });
    return record;
  } catch (error) {
    return `!${message(error)}`;
  }
}

function ledger(trip: AppTrip): { b: Record<string, number> | string; x?: [string, string, number][] } {
  try {
    const b = byId(trip, balances(trip));
    return { b, x: settlements(trip).map(t => [t.from, t.to, t.amount]) };
  } catch (error) {
    return { b: `!${message(error)}` };
  }
}

function prepared(fixtureTrip: Trip, mode: Mode): { trip?: AppTrip; refused?: string } {
  const input = clone(fixtureTrip);
  if (mode === 'stamped') {
    try {
      const saved = validateLedger({ trips: [input] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true });
      return { trip: saved.trips[0] };
    } catch (error) {
      return { refused: message(error) };
    }
  }
  for (const expense of input.expenses) {
    if (mode === 'legacy') delete expense.adjustmentAllocation;
    else expense.adjustmentAllocation = mode;
  }
  try {
    return { trip: parseStoredTrip(input) };
  } catch (error) {
    return { refused: message(error) };
  }
}

/** Shares of every entry under a variant of an already prepared trip, compared by member ID. */
function variance(trip: AppTrip, base: ObservedEntry[]): Pick<ObservedRecord, 'v' | 'vs'> {
  const out: Partial<Record<Variant, number[] | string>> = {};
  const results: Partial<Record<Variant, Record<string, ObservedEntry>>> = {};
  for (const kind of VARIANTS) {
    const changed: number[] = [];
    let other: AppTrip;
    try {
      other = parseStoredTrip(variant(trip as unknown as Trip, kind));
    } catch (error) {
      out[kind] = `!${message(error)}`;
      continue;
    }
    const after = entries(other);
    base.forEach((entry, index) => {
      const next = after[index];
      if (entry.length !== next.length) { changed.push(index); return; }
      if (entry.length === 2) { if (entry[1] !== next[1]) changed.push(index); return; }
      const [, total, shares] = entry;
      const [, total2, shares2] = next as [string | null, number, Record<string, number>];
      if (total !== total2 || Object.keys(shares2).some(id => (shares2[id] ?? 0) !== (shares[id] ?? 0))
        || Object.keys(shares).some(id => (shares[id] ?? 0) !== (shares2[id] ?? 0))) changed.push(index);
    });
    if (changed.length) {
      out[kind] = changed;
      results[kind] = Object.fromEntries(changed.map(index => [String(index), after[index]]));
    }
  }
  return Object.keys(out).length ? { v: out, vs: results } : {};
}

export function observe(fixture: Fixture, mode: Mode): ObservedRecord {
  const record: ObservedRecord = { id: fixture.id };
  const { trip, refused } = prepared(fixture.trip, mode);
  if (!trip) { record.refused = refused; return record; }
  record.e = entries(trip);
  const receiptLines = trip.expenses.map(lines);
  if (receiptLines.some(value => value !== null)) record.l = receiptLines;
  const { b, x } = ledger(trip);
  record.b = b;
  if (x) record.x = x;
  if (fixture.intent.settleWithObservedPayments && x) {
    const settledTrip = clone(trip);
    settledTrip.payments = [...settledTrip.payments, ...x.map(([from, to, amount], k) => ({ id: `settle-${k}`, from, to, amount, date: '2026-10-31' }))];
    record.p = x;
    record.sb = ledger(settledTrip).b;
  }
  Object.assign(record, variance(trip, record.e));
  if (mode === 'stamped') {
    // Package 2.2 replaces this guard for stored results; today it refuses when a share would move (F4).
    try {
      const appended = clone(trip);
      appended.members.push({ ...UNRELATED_MEMBER });
      validateLedger({ trips: [appended] }, { previous: { trips: [trip] }, source: 'web', claimEditedProposals: true });
      record.ar = 'accepted';
    } catch (error) {
      record.ar = message(error);
    }
  }
  return record;
}

/** Whether TripTab's write path for a new entry refuses this fixture, and with what message. */
export function writeRefusal(fixture: Fixture): string | undefined {
  return prepared(fixture.trip, 'stamped').refused;
}

/**
 * Observe the app's per-line parts for one item offer without modifying frozen ledger vectors.
 * `stamped` is the write path for a new entry; a rule mode reads the entry as already stored
 * under that rule (package 1.6 refuses some new offers that stored entries still calculate).
 */
export function observeOfferLines(fixture: Fixture, adjustmentId: string, mode: Mode = 'stamped'): Record<string, number> {
  const { trip, refused } = prepared(fixture.trip, mode);
  if (!trip) throw new Error(refused ?? 'Offer fixture did not prepare');
  const expense = trip.expenses[0];
  const result = applyAdjustments(expense.items, expense.adjustments, expense.currency);
  if (result.errors.length) throw new Error(result.errors.join('; '));
  const allocation = result.applied.find(adjustment => adjustment.id === adjustmentId)?.allocation;
  if (!allocation) throw new Error('Item offer has no line allocation');
  return allocation;
}
