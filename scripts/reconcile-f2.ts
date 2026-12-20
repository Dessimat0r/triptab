import type { Expense, Trip } from '../lib/model';
import { expectedEntry } from '../tests/oracle/policy';
import { Q } from '../tests/oracle/rational';

type CurrentAllocation = { total: number; shares: { memberId: string; amount: number }[] };
type Scope = 'same-currency' | 'foreign';
type UnscoredReason = 'unsupported-adjustments' | 'current-unavailable' | 'oracle-unavailable' | 'different-total' | 'nonrecordable-quantum';
type Finding = { memberId: string; distanceToAdmissibleHundredths: number };
export type NamedRoundingAssessment = { status: 'not-applicable' }
  | { status: 'unscored'; scope: Scope; reason: UnscoredReason }
  | { status: 'scored'; scope: Scope; findings: Finding[] };

/** F2: compare saved shares with independent floor/ceiling bounds, not an alternative allocation. */
export function classifyNamedRounding(expense: Expense, trip: Pick<Trip, 'id' | 'currency' | 'members'>,
  current: CurrentAllocation | null): NamedRoundingAssessment {
  const adjustments = expense.adjustments ?? [];
  if (!adjustments.some(adjustment => adjustment.memberSplit)) return { status: 'not-applicable' };
  const scope = expense.currency === trip.currency ? 'same-currency' : 'foreign';
  const unscored = (reason: UnscoredReason): NamedRoundingAssessment => ({ status: 'unscored', scope, reason });

  // No inference about printed-line ties, offer grouping, or mixed adjustment semantics.
  if (!adjustments.every(adjustment => adjustment.amount !== undefined && adjustment.rule === undefined
    && adjustment.percent === undefined && (adjustment.scope.type === 'receipt'
      || (!adjustment.memberSplit && adjustment.allocation !== undefined)))) {
    return unscored('unsupported-adjustments');
  }
  if (!current) return unscored('current-unavailable');

  try {
    // Only the expense's pinned weights are input to its accepted split, not
    // a later change in the roster's default weights. Names are immaterial.
    const expectation = expectedEntry(expense, {
      id: trip.id, currency: trip.currency, name: '', members: trip.members.map(({ id }) => ({ id, name: '' })),
      expenses: [], drafts: [], payments: [],
    });
    if (expectation.total !== current.total) return unscored('different-total');
    const quantum = BigInt(expectation.quantum);
    if (BigInt(current.total) % quantum !== BigInt(0)
      || current.shares.some(({ amount }) => BigInt(amount) % quantum !== BigInt(0))) return unscored('nonrecordable-quantum');

    const findings: Finding[] = [];
    for (const { memberId, amount } of current.shares) {
      const floor = expectation.floor.get(memberId);
      const exact = expectation.exact.get(memberId);
      if (floor === undefined || exact === undefined) return unscored('oracle-unavailable');
      const low = floor * quantum;
      const high = exact.div(Q.of(quantum)).ceil() * quantum;
      const observed = BigInt(amount);
      const distance = observed < low ? low - observed : observed > high ? observed - high : BigInt(0);
      if (distance > BigInt(0)) {
        const delta = Number(distance);
        if (!Number.isSafeInteger(delta)) return unscored('oracle-unavailable');
        findings.push({ memberId, distanceToAdmissibleHundredths: delta });
      }
    }
    return { status: 'scored', scope, findings };
  } catch {
    // Never disclose stored inputs from an oracle diagnostic.
    return unscored('oracle-unavailable');
  }
}
