/**
 * Judges observed TripTab results against the independent expectation.
 *
 * Everything is compared per entry and per member ID, never by list position
 * or name, and never only through balances: two wrong shares can net to a
 * right balance (cancelling errors). No TripTab imports.
 *
 * The result for a fixture is a sorted list of issue keys. A passing fixture
 * has none. The expected-failure register lists, for each known defect, the
 * fixtures that carry its issue keys.
 */
import { PolicyUndefined, expectedEntry, ledgerBalances, quantumOf, type ExpectedEntry } from './policy';
import { Q } from './rational';
import { UNRELATED_MEMBER } from './permute';
import { entryFailed, settlementPayments, type ObservedEntry, type ObservedRecord } from './records';
import type { Fixture, Trip } from './types';

/** TripTab's documented single-amount limit (1,000,000 major units, in hundredths), used only to judge recordability. */
export const RECORDABLE_LIMIT = 100_000_000;

export type EntryVerdict =
  | 'pass'            // every untied member pinned exactly, tie members admissible, total and conservation exact
  | 'agree-refused'   // the policy does not define a result and TripTab refused the entry
  | 'unjudged'        // the policy does not define a result but TripTab calculated one
  | 'refused'         // TripTab refused an entry the policy can calculate
  | 'total'           // the settlement total differs from the policy's C
  | 'conservation'    // shares do not sum to TripTab's own total
  | 'quantum'         // a share is not a whole settlement unit
  | 'inadmissible'    // a share is not the floor or ceiling of its exact entitlement
  | 'order'           // admissible, but an untied unit went to the wrong member (not by descending remainder)
  | 'tie-count';      // tied members received the wrong number of extra units

export type Expectation = { ok: true; value: ExpectedEntry } | { ok: false; reason: string };

/** The policy's expectation for one entry. `useIntent: false` judges stored percentages as stored (not the F1 intent). */
export function expectation(expense: Trip['expenses'][number], trip: Trip, intent: Fixture['intent'], useIntent = true): Expectation {
  try {
    return { ok: true, value: expectedEntry(expense, trip, { intent: useIntent ? intent : { offerUses: intent.offerUses } }) };
  } catch (error) {
    if (error instanceof PolicyUndefined) return { ok: false, reason: error.message };
    throw error;
  }
}

export function judgeEntry(expected: Expectation, observed: ObservedEntry): { verdict: EntryVerdict; detail?: string } {
  if (!expected.ok) return { verdict: entryFailed(observed) ? 'agree-refused' : 'unjudged', detail: expected.reason };
  if (entryFailed(observed)) return { verdict: 'refused', detail: observed[1].slice(1) };
  const want = expected.value;
  const [, total, shares] = observed;
  if (total !== want.total) return { verdict: 'total', detail: `${total} != ${want.total}` };
  const ids = new Set([...want.exact.keys(), ...Object.keys(shares)]);
  let sum = 0;
  for (const id of ids) {
    if (!want.exact.has(id)) return { verdict: 'conservation', detail: `share for unknown member ${id}` };
    sum += shares[id] ?? 0;
  }
  if (sum !== total) return { verdict: 'conservation', detail: `sum ${sum} != total ${total}` };
  const q = want.quantum;
  for (const id of ids) if ((shares[id] ?? 0) % q !== 0) return { verdict: 'quantum', detail: `${id}: ${shares[id]}` };
  for (const id of ids) {
    const share = shares[id] ?? 0;
    const units = want.exact.get(id)!.div(Q.of(q));
    const low = Number(units.floor()) * q;
    const high = Number(units.ceil()) * q;
    if (share !== low && share !== high) return { verdict: 'inadmissible', detail: `${id}: ${share} vs exact ${want.exact.get(id)!.toString()}` };
  }
  for (const [id, pinned] of want.pinned) {
    if ((shares[id] ?? 0) !== pinned) return { verdict: 'order', detail: `${id}: ${shares[id] ?? 0} != ${pinned}` };
  }
  if (want.tie) {
    const extra = want.tie.members.filter(id => (shares[id] ?? 0) === want.tie!.floor.get(id)! + q).length;
    if (extra !== want.tie.extraUnits) return { verdict: 'tie-count', detail: `${extra} != ${want.tie.extraUnits}` };
  }
  return { verdict: 'pass' };
}

const normalise = (text: string) => text.replace(/\b[A-Z]{3}\b/g, 'XXX').replace(/“[^”]*”/g, '“…”').replace(/\d[\d,]*/g, 'N').slice(0, 120);

export type TripJudgement = {
  issues: string[];
  entries: { verdict: EntryVerdict; detail?: string; intent?: EntryVerdict }[];
  /** Per-entry, per-member differences from pinned policy shares, when every entry is fully pinned. */
  cancelling: boolean;
  /** Under the policy, with the same recorded payments: what each member would owe (negative) or be owed. */
  policyResidual?: Record<string, number>;
};

/**
 * Judge one fixture's observed record. `trip` is the fixture trip; the
 * observed record supplies the shares, totals, balances, transfers and any
 * payments recorded to settle the trip.
 */
export function judge(fixture: Fixture, record: ObservedRecord, options: { stamped: boolean }): TripJudgement {
  const issues = new Set<string>();
  const trip = fixture.trip;
  if (record.refused) {
    // The whole trip was refused: judge each entry the policy can calculate as refused.
    // A trip is validated as a whole: refusing it is right when the policy also rejects one of its entries.
    const entries = trip.expenses.map(expense => judgeEntry(expectation(expense, trip, fixture.intent), [null, `!${record.refused}`]));
    if (!entries.some(entry => entry.verdict === 'agree-refused')) issues.add(`trip-refused:${normalise(record.refused)}`);
    return { issues: [...issues].sort(), entries, cancelling: false };
  }
  const observed = record.e!;
  const expectations = trip.expenses.map(expense => expectation(expense, trip, fixture.intent, false));
  const entries = trip.expenses.map((expense, index) => {
    const result: TripJudgement['entries'][number] = judgeEntry(expectations[index], observed[index]);
    if (fixture.intent.equalAmong?.[expense.id]) result.intent = judgeEntry(expectation(expense, trip, fixture.intent, true), observed[index]).verdict;
    return result;
  });
  entries.forEach(entry => {
    if (entry.verdict === 'refused') issues.add(`entry-refused:${normalise(entry.detail ?? '')}`);
    else if (entry.verdict !== 'pass' && entry.verdict !== 'agree-refused') issues.add(`entry:${entry.verdict}`);
    if (entry.intent && entry.intent !== 'pass' && entry.intent !== 'agree-refused') issues.add(`intent:${entry.intent}`);
  });

  // Ledger: TripTab's balances must equal payer credits minus shares plus payments, by member ID.
  const allComputed = observed.every(entry => !entryFailed(entry));
  if (allComputed) {
    const fromShares = (shares: Record<string, number>[], payments: Trip['payments']) => ledgerBalances({ ...trip, payments },
      trip.expenses.map((expense, index) => ({ payer: expense.payer, total: (observed[index] as [string | null, number, Record<string, number>])[1], shares: new Map(Object.entries(shares[index])) })));
    const observedShares = observed.map(entry => (entry as [string | null, number, Record<string, number>])[2]);
    if (typeof record.b === 'string') issues.add(`ledger-refused:${normalise(record.b.slice(1))}`);
    else if (record.b) {
      const mine = fromShares(observedShares, trip.payments);
      if ([...mine].some(([id, value]) => BigInt(record.b && typeof record.b === 'object' ? record.b[id] ?? 0 : 0) !== value)
        || Object.keys(record.b).some(id => !mine.has(id))) issues.add('ledger:balance-mismatch');
      if ([...mine.values()].reduce((s, v) => s + v, BigInt(0)) !== BigInt(0)) issues.add('ledger:not-zero-sum');
      // Suggested transfers must clear the trip, in whole units, within n-1 transfers, each recordable.
      const remaining = new Map(mine);
      const q = quantumOf(trip.currency);
      for (const [from, to, amount] of record.x ?? []) {
        remaining.set(from, (remaining.get(from) ?? BigInt(0)) + BigInt(amount));
        remaining.set(to, (remaining.get(to) ?? BigInt(0)) - BigInt(amount));
        if (amount <= 0 || amount % q !== 0) issues.add('settlement:not-whole-units');
        if (amount > RECORDABLE_LIMIT) issues.add('settlement:unrecordable');
      }
      if ([...remaining.values()].some(v => v !== BigInt(0))) issues.add('settlement:does-not-clear');
      if ((record.x ?? []).length > Math.max(trip.members.length - 1, 0)) issues.add('settlement:too-many-transfers');
      if (record.p) {
        const settledBalances = fromShares(observedShares, [...trip.payments, ...settlementPayments(record)]);
        if (typeof record.sb === 'string') issues.add(`settled-refused:${normalise(record.sb.slice(1))}`);
        else if ([...settledBalances.values()].some(v => v !== BigInt(0)) || Object.values(record.sb ?? {}).some(v => v !== 0)) issues.add('settled:not-zero');
      }
    }
  }

  // Cancelling errors and the policy residual need every entry fully pinned.
  let cancelling = false;
  let policyResidual: Record<string, number> | undefined;
  const intentExpectations = trip.expenses.map(expense => expectation(expense, trip, fixture.intent, true));
  const pinnedAll = allComputed && intentExpectations.every(e => e.ok && !e.value.tie);
  if (pinnedAll) {
    const policyEntries = trip.expenses.map((expense, index) => {
      const value = (intentExpectations[index] as { ok: true; value: ExpectedEntry }).value;
      return { payer: expense.payer, total: value.total, shares: value.pinned };
    });
    const observedEntries = trip.expenses.map((expense, index) => {
      const [, total, shares] = observed[index] as [string | null, number, Record<string, number>];
      return { payer: expense.payer, total, shares: new Map(Object.entries(shares)) };
    });
    const wrongEntry = observedEntries.some((entry, index) => [...policyEntries[index].shares].some(([id, v]) => (entry.shares.get(id) ?? 0) !== v));
    const policyBalances = ledgerBalances(trip, policyEntries);
    const observedBalances = ledgerBalances(trip, observedEntries);
    const sameBalances = [...policyBalances].every(([id, v]) => observedBalances.get(id) === v);
    cancelling = wrongEntry && sameBalances && trip.expenses.length > 1;
    if (cancelling) issues.add('cancelling-errors');
    if (record.p) {
      const settledPolicy = ledgerBalances({ ...trip, payments: [...trip.payments, ...settlementPayments(record)] }, policyEntries);
      policyResidual = Object.fromEntries([...settledPolicy].map(([id, v]) => [id, Number(v)]));
      if (Object.values(policyResidual).some(Boolean)) issues.add('settled:policy-residual');
    }
  }

  // Invariance: no financially equivalent re-serialisation may move a share (by member ID).
  //   variant:<kind>                 only exact-tie winners moved: both results meet the policy;
  //   variant:<kind>:untied          the entry met the policy, the re-serialised one does not;
  //   variant:<kind>:failing-entry   the entry already fails the policy and its error moved.
  const ok = (verdict: EntryVerdict) => verdict === 'pass' || verdict === 'agree-refused';
  for (const [kind, value] of Object.entries(record.v ?? {})) {
    if (typeof value === 'string') { issues.add(`variant-refused:${kind}`); continue; }
    let label = '';
    for (const index of value) {
      let entry = record.vs?.[kind as keyof typeof record.vs]?.[String(index)];
      if (!entry) { label = ':untied'; continue; }
      if (kind === 'append' && !entryFailed(entry)) {
        const { [UNRELATED_MEMBER.id]: unrelated = 0, ...rest } = entry[2];
        if (unrelated !== 0) issues.add('variant:append:charges-unrelated');
        entry = [entry[0], entry[1], rest];
      }
      const base = judgeEntry(expectations[index], observed[index]).verdict;
      const moved = judgeEntry(expectations[index], entry).verdict;
      if (ok(base) && !ok(moved)) label = ':untied';
      else if (!ok(base) && label !== ':untied') label = ':failing-entry';
    }
    issues.add(`variant:${kind}${label}`);
  }
  if (options.stamped && record.ar && record.ar !== 'accepted') issues.add(`append-refused:${normalise(record.ar)}`);
  return { issues: [...issues].sort(), entries, cancelling, policyResidual };
}
