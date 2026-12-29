import { verifyAllocationRows, type AllocationRevisionRow } from '../lib/allocation-dual-write';
// Package 2.3a, baseline capture only. Run on an isolated, authorised copy.
import { createHash } from 'node:crypto';
import { closeSync, openSync, unlinkSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { currencyQuantum, expenseShares, expenseTotal, parseStoredTrip, type Expense, type Trip } from '../lib/model';

import { classifyNamedRounding } from './reconcile-f2';
import { diagnoseExpense, DiagnosticTotals, type Diagnostic } from './reconcile-diagnostics';

/** Diagnostic distance only. A nearest unit is not an authorised correction. */
function distanceToRecordableAmount(amount: number, quantum: number): number {
  const remainder = Math.abs(amount % quantum);
  return Math.min(remainder, quantum - remainder);
}

function currentAllocation(expense: Expense, trip: Trip) {
  try {
    if (!trip.members.some(member => member.id === expense.payer)) return null;
    const total = expenseTotal(expense, trip.currency);
    const shares = expenseShares(expense, trip.members, trip.currency);
    if (!Number.isSafeInteger(total) || shares.length !== trip.members.length
      || shares.some(share => !Number.isSafeInteger(share))
      || shares.reduce((n, share) => n + BigInt(share), BigInt(0)) !== BigInt(total)) return null;
    return { total, shares: trip.members.map(({ id }, index) => ({ memberId: id, amount: shares[index] })) };
  } catch {
    // Parser/calculator exceptions can include input values. Never emit them.
    return null;
  }
}

export function replayInputs(expense: Expense) {
  const { id, payer, date, currency, fx, bankAmount, splitMembers, percentages, memberWeights, tax, tip, discount } = expense;
  return {
    id, payer, date, currency, fx, bankAmount, splitMembers, percentages, memberWeights, tax, tip, discount,
    equalReceiptSplit: expense.equalReceiptSplit, reviewedAllocation: expense.reviewedAllocation,
    rule: expense.adjustmentAllocation ?? null,
    items: expense.items.map(({ id, amount, members, percentages, units, quantity }) =>
      ({ id, amount, members, percentages, units: units ? { total: units.total, allocations: units.allocations } : undefined, quantity: quantity?.total })),
    adjustments: expense.adjustments?.map(({ id, kind, amount, percent, rule, printedAmount, group, stacking, rewardOnly, memberSplit, scope, allocation, confirmedUses }) =>
      ({ id, kind, amount, percent, rule, printedAmount, group, stacking, rewardOnly, memberSplit, scope, allocation, confirmedUses })),
  };
}

export async function readAuthoritativeAllocations(db: DatabaseSync, trip: Trip) {
  if (!trip.allocationAuthority) return;
  const rows = db.prepare(`SELECT trip_id AS tripId, expense_id AS expenseId, revision, sha256, content
    FROM latest_allocation_revision WHERE trip_id=? AND
    (content IS NOT NULL OR expense_id IN (SELECT value FROM json_each(?)))`)
    .all(trip.id, JSON.stringify(trip.expenses.map(expense => expense.id))) as AllocationRevisionRow[];
  return verifyAllocationRows(trip, rows, true, true);
}

export async function captureReconciliationBaseline(input: string, output: string, metadata: { asOf: string; calculationCommit: string }) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(metadata.asOf)
    || new Date(metadata.asOf).toISOString() !== metadata.asOf
    || !/^[a-f0-9]{40}$/.test(metadata.calculationCommit)) throw new Error('Invalid snapshot metadata.');
  // Exclusive creation: a pre-existing output, symlink, or input path cannot be overwritten.
  const db = new DatabaseSync(input, { readOnly: true });
  try {
    const fd = openSync(output, 'wx', 0o600);
    let complete = false;
    try {
      const digest = createHash('sha256');
      const write = (value: unknown) => {
        const line = JSON.stringify(value) + '\n';
        writeFileSync(fd, line);
        digest.update(line);
      };
      const summary = {
        trips: 0, entries: 0, currentResultUnavailable: 0, previousAcceptanceUnknown: 0,
        settlementPrecisionTrips: 0, settlementPrecisionEntries: 0, settlementPrecisionMemberTripPairs: 0,
        namedRounding: {
          'same-currency': { scored: 0, flagged: 0, unscored: 0 },
          foreign: { scored: 0, flagged: 0, unscored: 0 },
        },
      };
      const totals = new DiagnosticTotals();
      write({ type: 'baseline', version: 1, ...metadata, interpretation: 'current-as-of', amounts: 'currency hundredths' });
      db.exec('BEGIN');
      for (const row of db.prepare('SELECT id, revision, data FROM trips ORDER BY id').iterate()) {
        const trip = parseStoredTrip(JSON.parse(String(row.data)));
        if (trip.id !== row.id || !Number.isSafeInteger(row.revision) || Number(row.revision) < 0
          || new Set(trip.members.map(member => member.id)).size !== trip.members.length
          || new Set(trip.expenses.map(expense => expense.id)).size !== trip.expenses.length) {
          throw new Error('Invalid trip identity or revision.');
        }
        await readAuthoritativeAllocations(db, trip);
        const entries = trip.expenses.map(expense => {
          const current = currentAllocation(expense, trip);
          if (current === null) summary.currentResultUnavailable++;
          summary.entries++;
          summary.previousAcceptanceUnknown++;
          return { inputs: replayInputs(expense), current };
        });
        const diagnostics = trip.expenses.flatMap((expense, index) => diagnoseExpense(expense, trip, entries[index].current));
        const namedRounding = trip.expenses.flatMap<{ expenseId: string } & Exclude<ReturnType<typeof classifyNamedRounding>, { status: 'not-applicable' }>>((expense, index) => {
          const result = classifyNamedRounding(expense, trip, entries[index].current);
          if (result.status === 'not-applicable') return [];
          const counts = summary.namedRounding[result.scope];
          const defect = result.scope === 'same-currency' ? 'F2-same-currency' : 'F2-foreign';
          if (result.status === 'unscored') {
            counts.unscored++;
            diagnostics.push({ defect, entryId: expense.id, status: 'unscored', reason: result.reason });
            return [{ expenseId: expense.id, ...result } as const];
          }
          counts.scored++;
          if (!result.findings.length) return [];
          counts.flagged++;
          diagnostics.push({
            defect, entryId: expense.id, status: 'flagged', reason: 'outside-exact-entitlement-bounds',
            memberIds: result.findings.map(value => value.memberId),
            distances: result.findings.map(value => value.distanceToAdmissibleHundredths),
          });
          return [{ expenseId: expense.id, ...result } as const];
        });
        // OPUS-02 detection: examine each expense before opposing sub-unit shares
        // can cancel at the trip balance. Do not infer how it was entered or
        // invent a valid replacement vector.
        const quantum = currencyQuantum(trip.currency);
        const affectedMembers = new Set<string>();
        const settlementPrecision = entries.flatMap(({ inputs, current }) => {
          if (quantum === 1) return [];
          if (current === null) {
            diagnostics.push({ defect: 'OPUS-02', entryId: inputs.id, status: 'unscored', reason: 'current-unavailable' });
            return [];
          }
          const totalOutOfQuantum = current.total % quantum !== 0;
          const affectedShares = current.shares.map(({ memberId, amount }) => ({
            memberId, distance: distanceToRecordableAmount(amount, quantum),
          })).filter(({ distance }) => distance !== 0);
          const memberIdsOutOfQuantum = affectedShares.map(({ memberId }) => memberId);
          if (!totalOutOfQuantum && !memberIdsOutOfQuantum.length) return [];
          memberIdsOutOfQuantum.forEach(memberId => affectedMembers.add(memberId));
          diagnostics.push({
            defect: 'OPUS-02', entryId: inputs.id, status: 'flagged', reason: 'sub-unit-expense-allocation',
            memberIds: memberIdsOutOfQuantum,
            distances: affectedShares.map(({ distance }) => distance),
          });
          return [{ expenseId: inputs.id, totalOutOfQuantum, memberIdsOutOfQuantum }];
        });
        if (settlementPrecision.length) {
          summary.settlementPrecisionTrips++;
          summary.settlementPrecisionEntries += settlementPrecision.length;
          summary.settlementPrecisionMemberTripPairs += affectedMembers.size;
        }
        const paymentPrecision: Diagnostic[] = trip.payments.filter(payment => payment.amount % quantum !== 0).map(payment => ({
          defect: 'OPUS-02', entryId: payment.id, status: 'flagged', reason: 'sub-unit-recorded-payment',
          memberIds: [payment.from, payment.to],
          // A sub-unit transfer affects each endpoint by the same magnitude.
          distances: [payment.from, payment.to].map(() => distanceToRecordableAmount(payment.amount, quantum)),
        }));
        const delimiterMemberIds = trip.members.filter(member => /[,;|]/.test(member.name)).map(member => member.id);
        totals.addTrip(trip.currency, [...diagnostics, ...paymentPrecision]);
        summary.trips++;
        write({
          type: 'trip', id: trip.id, revision: row.revision, currency: trip.currency,
          roster: trip.members.map(({ id, weight, joinedOn, leftOn, retired }) => ({ id, weight, joinedOn, leftOn, retired })),
          payments: trip.payments.map(({ id, from, to, amount, date }) => ({ id, from, to, amount, date })),
          entries, findings: { settlementPrecision, namedRounding, diagnostics, paymentPrecision, delimiterMemberIds },
          previousAcceptanceUnknown: trip.expenses.map(({ id }) => id),
        });
      }
      db.exec('COMMIT');
      const sha256 = digest.digest('hex');
      const aggregate = { ...summary, diagnostics: totals.summary(), sha256 };
      // Consumers must require a final trailer and match this digest before use.
      writeFileSync(fd, JSON.stringify({ type: 'complete', ...aggregate }) + '\n');
      complete = true;
      return aggregate;
    } finally {
      try { closeSync(fd); } finally { if (!complete) unlinkSync(output); }
    }
  } finally { db.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [, , input, output, asOf, calculationCommit] = process.argv;
    if (process.argv.length !== 6) throw new Error('Missing arguments.');
    const summary = await captureReconciliationBaseline(input, output, { asOf, calculationCommit });
    console.log(JSON.stringify(summary));
    if (summary.currentResultUnavailable) process.exitCode = 2;
  } catch {
    console.error('TripTab baseline capture failed. Supply an isolated authorised SQLite copy, a new private output path, an ISO UTC timestamp with milliseconds, and the full calculation commit SHA.');
    process.exitCode = 1;
  }
}
