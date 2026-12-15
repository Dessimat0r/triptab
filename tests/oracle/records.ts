/**
 * Observed-record format and calculation modes, shared by the driver and the
 * comparator. Pure data: no TripTab imports.
 */
import { createHash } from 'node:crypto';
import type { Variant } from './permute';
import type { Payment } from './types';

/** The eight named calculation rules, and `legacy` for an entry saved with no rule. */
export const RULE_MODES = [
  'legacy', 'selected-participants', 'receipt-total', 'rotating-remainder', 'native-minor-units',
  'scoped-adjustments', 'receipt-offers', 'native-settlement-v2', 'exact-fx-v1',
] as const;
/** `stamped` is today's write path for a new entry; the others are read paths for stored entries. */
export const MODES = ['stamped', ...RULE_MODES] as const;
export type Mode = typeof MODES[number];

/**
 * TripTab's receipt lines for one entry with adjustments, in receipt-currency
 * hundredths: `n` each item's net price by item ID; `a` each adjustment by ID
 * as [amount, part by item ID (item-scoped only) or null, and for an item
 * offer the uses TripTab formed as [sorted item IDs, saving]].
 */
export type LineRecord = {
  n: Record<string, number>;
  a: Record<string, [number, Record<string, number> | null] | [number, Record<string, number> | null, [string[], number][]]>;
};

/** One entry: [rule, total, shares by member ID] or [rule, "!message"]. */
export type ObservedEntry = [string | null, number, Record<string, number>] | [string | null, string];
export type ObservedRecord = {
  id: string;
  /** The trip was refused as a whole (validation or structure). */
  refused?: string;
  e?: ObservedEntry[];
  /** Receipt lines per entry (null: no adjustments; "!message": TripTab could not resolve them). */
  l?: (LineRecord | string | null)[];
  /** Balances by member ID, or "!message" when the trip cannot be balanced. */
  b?: Record<string, number> | string;
  /** Suggested transfers [from, to, amount]. */
  x?: [string, string, number][];
  /** Payments recorded from the suggested transfers, for trips settled as observed. */
  p?: [string, string, number][];
  /** Balances after recording those payments. */
  sb?: Record<string, number> | string;
  /** Variants that changed some member's share: variant → entry indexes (or "!message"). */
  v?: Partial<Record<Variant, number[] | string>>;
  /** For each changed entry, its result under the variant: variant → entry index → entry. Not frozen (see `vh`). */
  vs?: Partial<Record<Variant, Record<string, ObservedEntry>>>;
  /** Frozen form of `vs`: the first 16 hex digits of its SHA-256. */
  vh?: string;
  /** Stamped mode only: the roster guard's answer to appending an unrelated traveller. */
  ar?: string;
};

/**
 * Frozen form of a record (what tests/fixtures/observed holds). It lists the
 * trip's member IDs once (`m`) and stores shares, balances and transfers as
 * arrays in that order, so a frozen file is compact; `fromStorage` restores
 * member-ID maps and every comparison is by member ID. Variant results are
 * needed only to classify a permutation difference, which the oracle job
 * recomputes from a fresh run, so they are frozen as a digest (`vh`).
 */
export type StoredRecord = {
  id: string;
  m?: string[];
  refused?: string;
  e?: ([string | null, number, number[]] | [string | null, string])[];
  l?: ObservedRecord['l'];
  b?: number[] | string;
  x?: [number, number, number][];
  p?: [number, number, number][];
  sb?: number[] | string;
  v?: ObservedRecord['v'];
  vh?: string;
  ar?: string;
};

export function forStorage(record: ObservedRecord): StoredRecord {
  const out: StoredRecord = { id: record.id };
  if (record.refused !== undefined) out.refused = record.refused;
  const first = record.e?.find(entry => entry.length === 3) as [string | null, number, Record<string, number>] | undefined;
  const ids = first ? Object.keys(first[2]) : record.b && typeof record.b === 'object' ? Object.keys(record.b) : undefined;
  const index = (id: string) => {
    const at = ids!.indexOf(id);
    if (at < 0) throw new Error(`Unknown member ${id} in ${record.id}`);
    return at;
  };
  const vector = (values: Record<string, number>) => {
    if (Object.keys(values).length !== ids!.length || Object.keys(values).some((id, k) => ids![k] !== id)) throw new Error(`Member order differs in ${record.id}`);
    return ids!.map(id => values[id]);
  };
  if (ids) out.m = ids;
  if (record.e) out.e = record.e.map(entry => (entry.length === 3 ? [entry[0], entry[1], vector(entry[2])] : entry));
  if (record.l) out.l = record.l;
  if (record.b !== undefined) out.b = typeof record.b === 'string' ? record.b : vector(record.b);
  if (record.x) out.x = record.x.map(([from, to, amount]) => [index(from), index(to), amount]);
  if (record.p) out.p = record.p.map(([from, to, amount]) => [index(from), index(to), amount]);
  if (record.sb !== undefined) out.sb = typeof record.sb === 'string' ? record.sb : vector(record.sb);
  if (record.v) out.v = record.v;
  if (record.vs) out.vh = createHash('sha256').update(JSON.stringify(record.vs)).digest('hex').slice(0, 16);
  if (record.ar !== undefined) out.ar = record.ar;
  return out;
}

/** Restore member-ID maps from a frozen record (variant results stay digested). */
export function fromStorage(stored: StoredRecord): ObservedRecord {
  const ids = stored.m ?? [];
  const map = (values: number[]) => Object.fromEntries(ids.map((id, k) => [id, values[k]]));
  const out: ObservedRecord = { id: stored.id };
  if (stored.refused !== undefined) out.refused = stored.refused;
  if (stored.e) out.e = stored.e.map(entry => (entry.length === 3 ? [entry[0], entry[1], map(entry[2])] : entry));
  if (stored.l) out.l = stored.l;
  if (stored.b !== undefined) out.b = typeof stored.b === 'string' ? stored.b : map(stored.b);
  if (stored.x) out.x = stored.x.map(([from, to, amount]) => [ids[from], ids[to], amount]);
  if (stored.p) out.p = stored.p.map(([from, to, amount]) => [ids[from], ids[to], amount]);
  if (stored.sb !== undefined) out.sb = typeof stored.sb === 'string' ? stored.sb : map(stored.sb);
  if (stored.v) out.v = stored.v;
  if (stored.ar !== undefined) out.ar = stored.ar;
  return out;
}

export const entryFailed = (entry: ObservedEntry): entry is [string | null, string] => entry.length === 2;

/** Payments recorded from suggested transfers, as trip payments. */
export const settlementPayments = (record: ObservedRecord): Payment[] =>
  (record.p ?? []).map(([from, to, amount], k) => ({ id: `settle-${k}`, from, to, amount, date: '2026-10-31' }));
