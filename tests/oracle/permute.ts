/**
 * Financially equivalent re-serialisations of a trip, for permutation and
 * roster-append invariance (plan 2.1). Pure data transforms; no TripTab code.
 *
 *  - members:  trip-member order reversed.
 *  - keys:     key order reversed in every ID-keyed map (receipt and item
 *              percentages, unit allocations, exact named amounts, weights).
 *  - lists:    the people on every item and every equal named adjustment
 *              listed in reverse.
 *  - append:   one traveller who is on no entry appended to the roster.
 *
 * Under the approved policy none of these may change any member's share,
 * compared by member ID. Older rules' differences are recorded, not fixed.
 */
import type { Trip } from './types';

export const VARIANTS = ['members', 'keys', 'lists', 'append'] as const;
export type Variant = typeof VARIANTS[number];

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const reverseKeys = <T extends Record<string, unknown>>(record: T): T => Object.fromEntries(Object.entries(record).reverse()) as T;

export const UNRELATED_MEMBER = { id: 'zz-unrelated-traveller', name: 'Late joiner' };

export function variant(trip: Trip, kind: Variant): Trip {
  const copy = clone(trip);
  switch (kind) {
    case 'members':
      copy.members.reverse();
      break;
    case 'keys':
      for (const e of copy.expenses) {
        if (e.percentages) e.percentages = reverseKeys(e.percentages);
        if (e.memberWeights) e.memberWeights = reverseKeys(e.memberWeights);
        for (const item of e.items) {
          if (item.percentages) item.percentages = reverseKeys(item.percentages);
          if (item.units) item.units.allocations = reverseKeys(item.units.allocations);
        }
        for (const a of e.adjustments ?? []) if (a.memberSplit?.mode === 'exact') a.memberSplit.amounts = reverseKeys(a.memberSplit.amounts);
      }
      break;
    case 'lists':
      for (const e of copy.expenses) {
        for (const item of e.items) item.members.reverse();
        for (const a of e.adjustments ?? []) if (a.memberSplit?.mode === 'equal') a.memberSplit.memberIds.reverse();
      }
      break;
    case 'append':
      copy.members.push({ ...UNRELATED_MEMBER });
      break;
  }
  return copy;
}
