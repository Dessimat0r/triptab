/**
 * Judges observed TripTab results against the independent expectation.
 *
 * Everything is compared per entry, per member ID, per item ID and per
 * adjustment ID, never by list position or name, and never only through
 * balances: two wrong shares can net to a right balance (cancelling errors),
 * and two wrong line parts can net to a right share.
 *
 * Every violation is reported, not only the first. Each one is an issue key:
 *
 *   <invariant>|<expense ID>|<subject>      for an entry: subject is a member
 *                                           ID, an item ID, an adjustment ID
 *                                           or "<adjustment ID>|<item ID>"
 *   <invariant>|<subject>                   for the trip: subject is a member
 *                                           ID or "<from>><to>" for a transfer
 *
 * The register stores these keys per fixture and per calculation mode, so a
 * failure that moves to another expense, member, item or adjustment, or a new
 * failure beside a known one, is a different key. `identity()` prints the
 * full identity: mode, fixture and key. No TripTab imports.
 */
import { PolicyUndefined, expectedEntry, ledgerBalances, quantumOf, type ExpectedEntry, type PrintedChoice } from './policy';
import { Q } from './rational';
import { UNRELATED_MEMBER } from './permute';
import { entryFailed, settlementPayments, type LineRecord, type ObservedEntry, type ObservedRecord } from './records';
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

/** The full identity of one issue: calculation mode, fixture ID and issue key. */
export const identity = (mode: string, fixtureId: string, key: string) => `${mode} › ${fixtureId} › ${key}`;

export type Expectation = { ok: true; value: ExpectedEntry } | { ok: false; reason: string };

/** TripTab's printed line parts for one entry, used only to pick among admissible resolutions of an exact line tie. */
export function printedChoice(lines: LineRecord | string | null | undefined): PrintedChoice | undefined {
  if (!lines || typeof lines === 'string') return undefined;
  return Object.fromEntries(Object.entries(lines.a).map(([id, value]) => [id, value[1] ?? undefined]));
}

/** The policy's expectation for one entry. `useIntent: false` judges stored percentages as stored (not the F1 intent). */
export function expectation(expense: Trip['expenses'][number], trip: Trip, intent: Fixture['intent'], useIntent = true, printed?: PrintedChoice): Expectation {
  try {
    return { ok: true, value: expectedEntry(expense, trip, { intent: useIntent ? intent : { offerUses: intent.offerUses } }, printed) };
  } catch (error) {
    if (error instanceof PolicyUndefined) return { ok: false, reason: error.message };
    throw error;
  }
}

export const normalise = (text: string) => text.replace(/\|/g, '/').replace(/\b[A-Z]{3}\b/g, 'XXX').replace(/“[^”]*”/g, '“…”').replace(/\d[\d,]*/g, 'N').slice(0, 120);

const PRIORITY: EntryVerdict[] = ['total', 'conservation', 'quantum', 'inadmissible', 'order', 'tie-count'];

export type EntryJudgement = { verdict: EntryVerdict; detail?: string; issues: string[] };

/**
 * Every violation in one entry's shares. `prefix` marks a judgement against
 * stated intent (`intent:`) rather than the stored inputs.
 */
export function judgeEntry(expected: Expectation, observed: ObservedEntry, expenseId = '-', prefix = ''): EntryJudgement {
  if (!expected.ok) return { verdict: entryFailed(observed) ? 'agree-refused' : 'unjudged', detail: expected.reason, issues: [] };
  if (entryFailed(observed)) return { verdict: 'refused', detail: observed[1].slice(1), issues: [`${prefix}entry:refused|${expenseId}|${normalise(observed[1].slice(1))}`] };
  const want = expected.value;
  const [, total, shares] = observed;
  const found: { verdict: EntryVerdict; key: string; detail: string }[] = [];
  const add = (verdict: EntryVerdict, subject: string, detail: string) => found.push({ verdict, key: `${prefix}${verdict === 'total' || verdict === 'conservation' || verdict === 'tie-count' ? 'entry' : 'share'}:${verdict}|${expenseId}${subject ? `|${subject}` : ''}`, detail });
  if (total !== want.total) add('total', '', `${total} != ${want.total}`);
  const ids = [...new Set([...want.exact.keys(), ...Object.keys(shares)])].sort();
  let sum = 0;
  for (const id of ids) {
    if (!want.exact.has(id)) { if ((shares[id] ?? 0) !== 0) add('conservation', id, `share for unknown member ${id}`); continue; }
    sum += shares[id] ?? 0;
  }
  if (sum !== total) add('conservation', '', `sum ${sum} != total ${total}`);
  const q = want.quantum;
  // The tie group's count is judged from its own members' shares. It is undefined only when a
  // member of the group is itself not a whole unit or outside floor/ceiling (reported on that
  // member); a violation on any other member never suppresses it.
  const tied = new Set(want.tie?.members ?? []);
  let tieJudgeable = true;
  for (const id of ids) {
    if (!want.exact.has(id)) continue;
    const share = shares[id] ?? 0;
    if (share % q !== 0) { add('quantum', id, `${id}: ${share}`); if (tied.has(id)) tieJudgeable = false; continue; }
    const units = want.exact.get(id)!.div(Q.of(q));
    const low = Number(units.floor()) * q;
    const high = Number(units.ceil()) * q;
    if (share !== low && share !== high) { add('inadmissible', id, `${id}: ${share} vs exact ${want.exact.get(id)!.toString()}`); if (tied.has(id)) tieJudgeable = false; continue; }
    const pinned = want.pinned.get(id);
    if (pinned !== undefined && share !== pinned) add('order', id, `${id}: ${share} != ${pinned}`);
  }
  if (want.tie && tieJudgeable) {
    const extra = want.tie.members.filter(id => (shares[id] ?? 0) === want.tie!.floor.get(id)! + q).length;
    if (extra !== want.tie.extraUnits) add('tie-count', '', `${extra} != ${want.tie.extraUnits}`);
  }
  if (!found.length) return { verdict: 'pass', issues: [] };
  const first = PRIORITY.find(verdict => found.some(f => f.verdict === verdict))!;
  return { verdict: first, detail: found.find(f => f.verdict === first)!.detail, issues: found.map(f => f.key) };
}

/**
 * Every violation in one entry's receipt lines, by adjustment ID and item ID:
 * each adjustment's amount, each item-scoped part (exact where untied; floor
 * or ceiling with the right count where the printed split is an exact tie),
 * each item's net price and, for an offer with stated uses, TripTab's
 * grouping and each use's saving.
 */
export function judgeLines(expected: ExpectedEntry, observed: LineRecord | string | null | undefined, expenseId: string): string[] {
  const issues: string[] = [];
  if (!expected.lines.adjustments.size) return issues;
  if (observed === null || observed === undefined) return [`line:missing|${expenseId}`];
  if (typeof observed === 'string') return [`line:refused|${expenseId}|${normalise(observed.slice(1))}`];
  const step = expected.lines.minor;
  for (const [adjustmentId, want] of expected.lines.adjustments) {
    const got = observed.a[adjustmentId];
    if (!got) { issues.push(`line:adjustment-missing|${expenseId}|${adjustmentId}`); continue; }
    if (BigInt(got[0]) !== want.amount) issues.push(`line:amount|${expenseId}|${adjustmentId}`);
    if (want.parts) {
      const parts = got[1] ?? {};
      for (const [itemId, part] of want.parts) {
        const value = parts[itemId];
        const tie = want.ties.find(t => t.items.includes(itemId));
        if (value === undefined) { issues.push(`line:part-missing|${expenseId}|${adjustmentId}|${itemId}`); continue; }
        if (!tie) { if (BigInt(value) !== part) issues.push(`line:part|${expenseId}|${adjustmentId}|${itemId}`); continue; }
        const floor = tie.floor.get(itemId)!;
        if (BigInt(value) !== floor && BigInt(value) !== floor + step) issues.push(`line:part-inadmissible|${expenseId}|${adjustmentId}|${itemId}`);
      }
      for (const itemId of Object.keys(parts)) if (!want.parts.has(itemId) && parts[itemId] !== 0) issues.push(`line:part-unexpected|${expenseId}|${adjustmentId}|${itemId}`);
      for (const tie of want.ties) {
        const admissible = tie.items.every(id => parts[id] !== undefined && (BigInt(parts[id]) === tie.floor.get(id)! || BigInt(parts[id]) === tie.floor.get(id)! + step));
        const extra = tie.items.filter(id => parts[id] !== undefined && BigInt(parts[id]) === tie.floor.get(id)! + step).length;
        if (admissible && extra !== tie.extra) issues.push(`line:part-tie-count|${expenseId}|${adjustmentId}`);
      }
    }
    if (want.uses) {
      const formed = got[2];
      if (!formed) { issues.push(`offer:uses-missing|${expenseId}|${adjustmentId}`); continue; }
      issues.push(...judgeUses(want.uses, formed, expenseId, adjustmentId));
    }
  }
  for (const [itemId, net] of expected.lines.net) {
    const value = observed.n[itemId];
    if (value === undefined || BigInt(value) !== net) issues.push(`line:net|${expenseId}|${itemId}`);
  }
  return issues;
}

/** A use's identity: its set of item IDs. Unambiguous whatever characters an ID contains. */
const identityOfUse = (items: readonly string[]) => JSON.stringify([...items].sort());
/** A use's subject in an issue key: its item IDs, sorted, joined by "+". */
const labelOfUse = (items: readonly string[]) => [...items].sort().join('+');

/**
 * An offer's uses as TripTab formed them, against the stated uses, as
 * multisets of item sets: a use formed twice, a use missing or an extra use
 * is a grouping violation. Every formed use whose item set is a stated use is
 * then checked individually for its saving, whether or not the grouping holds,
 * so a grouping violation never hides a wrong saving (including a wrong saving
 * on a duplicate of a stated use).
 */
export function judgeUses(stated: readonly { items: readonly string[]; saving: bigint }[], formed: readonly [readonly string[], number][], expenseId: string, adjustmentId: string): string[] {
  const issues: string[] = [];
  const want = new Map<string, { label: string; saving: bigint; count: number }>();
  for (const use of stated) {
    const id = identityOfUse(use.items);
    const known = want.get(id);
    if (known) known.count++;
    else want.set(id, { label: labelOfUse(use.items), saving: use.saving, count: 1 });
  }
  const made = new Map<string, number[]>();
  for (const [items, saving] of formed) {
    const id = identityOfUse(items);
    made.set(id, [...(made.get(id) ?? []), saving]);
  }
  const identities = new Set([...want.keys(), ...made.keys()]);
  if (formed.length !== stated.length || [...identities].some(id => (want.get(id)?.count ?? 0) !== (made.get(id)?.length ?? 0))) {
    issues.push(`offer:grouping|${expenseId}|${adjustmentId}`);
  }
  for (const [id, use] of want) {
    if ((made.get(id) ?? []).some(saving => BigInt(saving) !== use.saving)) issues.push(`offer:use-saving|${expenseId}|${adjustmentId}|${use.label}`);
  }
  return issues;
}

export type TripJudgement = {
  issues: string[];
  entries: { verdict: EntryVerdict; detail?: string; intent?: EntryVerdict; issues: string[] }[];
  /** Per-entry, per-member differences from pinned policy shares, when every entry is fully pinned. */
  cancelling: boolean;
  /** Under the policy, with the same recorded payments: what each member would owe (negative) or be owed. */
  policyResidual?: Record<string, number>;
};

/**
 * Judge one fixture's observed record. `trip` is the fixture trip; the
 * observed record supplies the shares, totals, receipt lines, balances,
 * transfers and any payments recorded to settle the trip.
 */
export function judge(fixture: Fixture, record: ObservedRecord, options: { stamped: boolean }): TripJudgement {
  const issues = new Set<string>();
  const trip = fixture.trip;
  if (record.refused) {
    // The whole trip was refused: judge each entry the policy can calculate as refused.
    // A trip is validated as a whole: refusing it is right when the policy also rejects one of its entries.
    const entries = trip.expenses.map(expense => {
      const judged = judgeEntry(expectation(expense, trip, fixture.intent), [null, `!${record.refused}`], expense.id);
      return { ...judged, issues: [] as string[] };
    });
    if (!entries.some(entry => entry.verdict === 'agree-refused')) issues.add(`trip-refused|${normalise(record.refused)}`);
    return { issues: [...issues].sort(), entries, cancelling: false };
  }
  const observed = record.e!;
  const printed = trip.expenses.map((_, index) => printedChoice(record.l?.[index]));
  const expectations = trip.expenses.map((expense, index) => expectation(expense, trip, fixture.intent, false, printed[index]));
  const intentExpectations = trip.expenses.map((expense, index) => expectation(expense, trip, fixture.intent, true, printed[index]));
  const entries = trip.expenses.map((expense, index) => {
    const judged = judgeEntry(expectations[index], observed[index], expense.id);
    const result: TripJudgement['entries'][number] = { ...judged, issues: [...judged.issues] };
    if (fixture.intent.equalAmong?.[expense.id]) {
      const byIntent = judgeEntry(intentExpectations[index], observed[index], expense.id, 'intent:');
      result.intent = byIntent.verdict;
      if (byIntent.verdict !== 'refused') result.issues.push(...byIntent.issues);
    }
    if (expectations[index].ok) result.issues.push(...judgeLines((expectations[index] as { ok: true; value: ExpectedEntry }).value, record.l?.[index], expense.id));
    return result;
  });
  for (const entry of entries) entry.issues.forEach(issue => issues.add(issue));

  // Ledger: TripTab's balances must equal payer credits minus shares plus payments, by member ID.
  const allComputed = observed.every(entry => !entryFailed(entry));
  if (allComputed) {
    const fromShares = (shares: Record<string, number>[], payments: Trip['payments']) => ledgerBalances({ ...trip, payments },
      trip.expenses.map((expense, index) => ({ payer: expense.payer, total: (observed[index] as [string | null, number, Record<string, number>])[1], shares: new Map(Object.entries(shares[index])) })));
    const observedShares = observed.map(entry => (entry as [string | null, number, Record<string, number>])[2]);
    if (typeof record.b === 'string') issues.add(`ledger:refused|${normalise(record.b.slice(1))}`);
    else if (record.b) {
      const stated = record.b;
      const mine = fromShares(observedShares, trip.payments);
      for (const [id, value] of mine) if (BigInt(stated[id] ?? 0) !== value) issues.add(`ledger:balance|${id}`);
      for (const id of Object.keys(stated)) if (!mine.has(id)) issues.add(`ledger:balance|${id}`);
      if ([...mine.values()].reduce((s, v) => s + v, BigInt(0)) !== BigInt(0)) issues.add('ledger:not-zero-sum');
      // Suggested transfers must clear the trip, in whole units, within n-1 transfers, each recordable.
      const remaining = new Map(mine);
      const q = quantumOf(trip.currency);
      for (const [from, to, amount] of record.x ?? []) {
        remaining.set(from, (remaining.get(from) ?? BigInt(0)) + BigInt(amount));
        remaining.set(to, (remaining.get(to) ?? BigInt(0)) - BigInt(amount));
        if (amount <= 0 || amount % q !== 0) issues.add(`settlement:not-whole-units|${from}>${to}`);
        if (amount > RECORDABLE_LIMIT) issues.add(`settlement:unrecordable|${from}>${to}`);
      }
      for (const [id, value] of remaining) if (value !== BigInt(0)) issues.add(`settlement:does-not-clear|${id}`);
      if ((record.x ?? []).length > Math.max(trip.members.length - 1, 0)) issues.add('settlement:too-many-transfers');
      if (record.p) {
        const settledBalances = fromShares(observedShares, [...trip.payments, ...settlementPayments(record)]);
        if (typeof record.sb === 'string') issues.add(`settled:refused|${normalise(record.sb.slice(1))}`);
        else {
          for (const [id, value] of settledBalances) if (value !== BigInt(0)) issues.add(`settled:not-zero|${id}`);
          for (const [id, value] of Object.entries(record.sb ?? {})) if (value !== 0) issues.add(`settled:not-zero|${id}`);
        }
      }
    }
  }

  // Cancelling errors and the policy residual need every entry fully pinned.
  let cancelling = false;
  let policyResidual: Record<string, number> | undefined;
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
      for (const [id, value] of Object.entries(policyResidual)) if (value) issues.add(`settled:policy-residual|${id}`);
    }
  }

  // Invariance: no financially equivalent re-serialisation may move a share (by member ID).
  //   variant:<kind>|e|m                 only exact-tie winners moved: both results meet the policy;
  //   variant:<kind>:untied|e|m          the entry met the policy, the re-serialised one does not;
  //   variant:<kind>:failing-entry|e|m   the entry already fails the policy and its error moved.
  const ok = (verdict: EntryVerdict) => verdict === 'pass' || verdict === 'agree-refused';
  for (const [kind, value] of Object.entries(record.v ?? {})) {
    if (typeof value === 'string') { issues.add(`variant:${kind}:refused|${normalise(value.slice(1))}`); continue; }
    for (const index of value) {
      const expenseId = trip.expenses[index]?.id ?? String(index);
      let entry = record.vs?.[kind as keyof typeof record.vs]?.[String(index)];
      if (!entry) { issues.add(`variant:${kind}:unresolved|${expenseId}`); continue; }
      if (entryFailed(entry) || entryFailed(observed[index])) { issues.add(`variant:${kind}:refused|${expenseId}`); continue; }
      if (kind === 'append') {
        const { [UNRELATED_MEMBER.id]: unrelated = 0, ...rest } = entry[2];
        if (unrelated !== 0) issues.add(`variant:append:charges-unrelated|${expenseId}`);
        entry = [entry[0], entry[1], rest];
      }
      const base = judgeEntry(expectations[index], observed[index]).verdict;
      const moved = judgeEntry(expectations[index], entry).verdict;
      const label = ok(base) && !ok(moved) ? ':untied' : !ok(base) ? ':failing-entry' : '';
      const before = (observed[index] as [string | null, number, Record<string, number>])[2];
      const after = entry[2];
      const members = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(id => (before[id] ?? 0) !== (after[id] ?? 0));
      if (entry[1] !== (observed[index] as [string | null, number, Record<string, number>])[1]) issues.add(`variant:${kind}${label}:total|${expenseId}`);
      for (const id of members.sort()) issues.add(`variant:${kind}${label}|${expenseId}|${id}`);
    }
  }
  if (options.stamped && record.ar && record.ar !== 'accepted') issues.add(`append-refused|${normalise(record.ar)}`);
  return { issues: [...issues].sort(), entries, cancelling, policyResidual };
}
