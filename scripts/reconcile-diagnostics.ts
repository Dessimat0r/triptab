import { misallocatedOffers } from '../lib/offer-containment';
import { applyAdjustments } from '../lib/adjustments';
import { expenseShares, type Expense, type Trip } from '../lib/model';
import { expectedEntry } from '../tests/oracle/policy';
import { Q } from '../tests/oracle/rational';

export type CurrentAllocation = { total: number; shares: { memberId: string; amount: number }[] };
const classes = ['F1', 'F2-same-currency', 'F2-foreign', 'F3', 'F6', 'D1', 'R01', 'OPUS-02'] as const;
type Defect = typeof classes[number];
export type Diagnostic = { defect: Defect; entryId: string; reason: string } & (
  { status: 'unscored' }
  | { status: 'flagged'; memberIds: string[]; distances?: number[]; adjustmentIds?: string[] }
);

function entitlementDistances(expected: ReturnType<typeof expectedEntry>, current: CurrentAllocation) {
  return current.shares.flatMap(({ memberId, amount }) => {
    const quotient = expected.exact.get(memberId)!.div(Q.of(expected.quantum));
    const lower = Number(quotient.floor()) * expected.quantum;
    const upper = Number(quotient.ceil()) * expected.quantum;
    const distance = Math.max(lower - amount, amount - upper, 0);
    return distance ? [{ memberId, distance }] : [];
  });
}

function groupedOfferDistances(expense: Expense, trip: Trip, current: CurrentAllocation, flagged: Set<string>) {
  // A score is conditional on the groups the current engine actually formed.
  // Multiple offers, repeated physical portions and open stacking policies
  // still get a flag from containment, with no inferred replacement amount.
  const offer = expense.adjustments?.[0];
  if (expense.adjustments?.length !== 1 || !offer?.rule?.buy || offer.rule.pairing
    || offer.printedAmount !== undefined || !flagged.has(offer.id)
    || expense.items.some(item => (item.quantity?.total ?? 1) !== 1)) return [];
  const uses: string[][] = [];
  applyAdjustments(expense.items, expense.adjustments, expense.currency, {
    offerUses: id => id === offer.id ? {
      use: portions => uses.push(portions.map(portion => expense.items[portion.line].id)),
      done: () => {},
    } : undefined,
  });
  if (uses.length < 2) return [];
  try {
    const expected = expectedEntry(expense, { ...trip, drafts: [] }, { intent: { offerUses: { [offer.id]: uses } } });
    return expected.total === current.total ? entitlementDistances(expected, current) : [];
  } catch {
    return [];
  }
}

export function diagnoseExpense(expense: Expense, trip: Trip, current: CurrentAllocation | null): Diagnostic[] {
  const findings: Diagnostic[] = [];
  const entryId = expense.id;
  const unscored = (defect: Defect, reason: string) => findings.push({ defect, entryId, status: 'unscored', reason });
  const flag = (defect: Defect, reason: string, memberIds: string[], distances?: number[], adjustmentIds?: string[]) =>
    findings.push({ defect, entryId, status: 'flagged', reason, memberIds, distances, adjustmentIds });

  const percentages = Object.entries(expense.percentages ?? {});
  if (percentages.length > 1) {
    const ids = percentages.map(([id]) => id);
    const points = percentages.map(([, amount]) => Math.round(amount * 100));
    const low = Math.floor(10000 / ids.length), high = Math.ceil(10000 / ids.length);
    // This stored shape is consistent with the old equal-split UI. It cannot
    // prove that equal sharing was the person's intent.
    if (low !== high && points.every(value => value === low || value === high)
      && points.reduce((sum, value) => sum + value, 0) === 10000) {
      if (!current) unscored('F1', 'current-unavailable');
      else {
        try {
          const expected = expectedEntry(expense, { ...trip, drafts: [] }, { intent: { equalAmong: { [entryId]: ids } } });
          if (expected.total !== current.total) unscored('F1', 'different-total');
          else {
            const violations = entitlementDistances(expected, current);
            if (violations.length) flag('F1', 'rounded-equality-candidate',
              violations.map(value => value.memberId), violations.map(value => value.distance));
          }
        } catch { unscored('F1', 'oracle-unavailable'); }
      }
    }
    if (!current) unscored('F3', 'current-unavailable');
    else {
      try {
        const reversed = expenseShares({ ...expense, percentages: Object.fromEntries([...percentages].reverse()) }, trip.members, trip.currency);
        const shifts = current.shares.flatMap(({ memberId, amount }, index) => {
          const distance = Math.abs(amount - reversed[index]);
          return distance ? [{ memberId, distance }] : [];
        });
        if (shifts.length) flag('F3', 'percentage-order-sensitive', shifts.map(value => value.memberId), shifts.map(value => value.distance));
      } catch { unscored('F3', 'comparison-unavailable'); }
    }
    if (trip.members.some(member => member.joinedOn || member.leftOn)) {
      if (!current || expense.fieldSources?.date === 'default') unscored('F6', 'date-or-current-unavailable');
      else {
        const absent = new Set(trip.members.filter(({ joinedOn, leftOn }) =>
          (joinedOn && expense.date < joinedOn) || (leftOn && expense.date > leftOn)).map(({ id }) => id));
        const shares = current.shares.filter(({ memberId, amount }) => absent.has(memberId) && amount > 0);
        if (shares.length) flag('F6', 'share-outside-roster-dates',
          shares.map(value => value.memberId), shares.map(value => value.amount));
      }
    }
  }

  if (expense.adjustments?.some(value => value.rule?.buy && value.scope.type === 'items')) {
    if (!current) unscored('D1', 'current-unavailable');
    else {
      try {
        const observed = misallocatedOffers(expense);
        if (observed.length) {
          const ids = new Set(observed.map(value => value.id));
          const lineIds = new Set(expense.adjustments.flatMap(adjustment =>
            ids.has(adjustment.id) && adjustment.scope.type === 'items' ? adjustment.scope.itemIds : []));
          const differences = groupedOfferDistances(expense, trip, current, ids);
          const memberIds = differences.length ? differences.map(value => value.memberId) : [...new Set(idsOfAffectedLines(expense, lineIds))];
          flag('D1', 'multi-use-offer-outside-recorded-choice', memberIds,
            differences.length ? differences.map(value => value.distance) : undefined, [...ids]);
        }
      } catch { unscored('D1', 'comparison-unavailable'); }
    }
  }

  const resolvedMoney = expense.receiptScan?.warnings.filter(warning => warning.code === 'unmapped-adjustment' && warning.resolved) ?? [];
  if (resolvedMoney.some(warning => {
    const lines = expense.receiptScan?.sourceLines?.filter(line =>
      (warning.lineIndex === undefined || warning.lineIndex === line.lineIndex)
      && (warning.observedText === undefined || warning.observedText === line.observedText)) ?? [];
    if (!lines.length) return true;
    return lines.some(line => (!line.mappedTo || line.mappedTo === 'unmapped' || line.mappedTo === 'adjustment')
      && (line.lineIndex === undefined || !expense.adjustments?.some(adjustment => adjustment.sourceLineIndex === line.lineIndex)));
  })) flag('R01', 'resolved-warning-without-mapped-money-line', []);

  return findings;
}

function idsOfAffectedLines(expense: Expense, lineIds: Set<string>) {
  if (expense.percentages) return Object.keys(expense.percentages).filter(id => expense.percentages![id] > 0);
  return expense.items.filter(item => lineIds.has(item.id)).flatMap(item => item.members);
}

type Magnitude = { largest: number; absoluteTotal: bigint };
type Aggregate = { trips: number; entries: number; memberTripPairs: number; unscored: number; money: Map<string, Magnitude> };

export class DiagnosticTotals {
  private readonly totals = new Map<Defect, Aggregate>(classes.map(defect => [defect, {
    trips: 0, entries: 0, memberTripPairs: 0, unscored: 0, money: new Map(),
  }]));

  addTrip(currency: string, rows: Diagnostic[]) {
    for (const [defect, totals] of this.totals) {
      const findings = rows.filter(row => row.defect === defect);
      const flagged = findings.filter(row => row.status === 'flagged');
      totals.unscored += new Set(findings.filter(row => row.status === 'unscored').map(row => row.entryId)).size;
      if (!flagged.length) continue;
      totals.trips++;
      totals.entries += new Set(flagged.map(row => row.entryId)).size;
      totals.memberTripPairs += new Set(flagged.flatMap(row => row.memberIds)).size;
      const distances = flagged.flatMap(row => row.distances ?? []);
      if (distances.length) {
        const previous = totals.money.get(currency) ?? { largest: 0, absoluteTotal: BigInt(0) };
        for (const distance of distances) {
          previous.largest = Math.max(previous.largest, distance);
          previous.absoluteTotal += BigInt(distance);
        }
        totals.money.set(currency, previous);
      }
    }
  }

  summary() {
    return Object.fromEntries([...this.totals].map(([defect, { money, ...counts }]) => [defect, {
      ...counts, money: Object.fromEntries([...money].map(([currency, { largest, absoluteTotal }]) =>
        [currency, { largest, absoluteTotal: absoluteTotal.toString() }])),
    }]));
  }
}
