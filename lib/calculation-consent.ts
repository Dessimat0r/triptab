import { canonicalJson, sha256Hex } from './data-utils';
import { balances, expenseShares, expenseTotal, type Expense, type Trip } from './model';

// Compute from trusted saved inputs on the server. The client fingerprint
// identifies the exact review shown, never who is allowed to approve it.
export async function correctionReview(before: Trip, after: Trip, entryId: string, revision: number) {
  if (before.id !== after.id || before.currency !== after.currency || !Number.isSafeInteger(revision)
    || before.members.length !== after.members.length || before.members.some((m, i) => after.members[i].id !== m.id)) {
    throw Error('Refresh this trip before reviewing the calculation.');
  }
  const vector = (trip: Trip) => {
    const expense = trip.expenses.find(e => e.id === entryId);
    if (!expense) throw Error('The expense is no longer available.');
    return { rule: expense.adjustmentAllocation ?? null, payer: expense.payer, total: expenseTotal(expense, trip.currency),
      shares: expenseShares(expense, trip.members, trip.currency), balances: balances(trip) };
  };
  const previous = vector(before), proposed = vector(after);
  const replacement = after.expenses.find(expense => expense.id === entryId)!;
  const paid = new Set(before.payments.flatMap(payment => [payment.from, payment.to]));
  const reopensSettlement = before.members.some((member, index) => paid.has(member.id)
    && previous.balances[index] === 0 && proposed.balances[index] !== 0);
  const roster = before.members.map(m => m.id);
  const affected = roster.filter((_, i) => previous.balances[i] !== proposed.balances[i]);
  const fingerprint = await sha256Hex(canonicalJson({
    version: 1, tripId: before.id, currency: before.currency, revision, entryId, roster, previous, proposed, review: replacement.reviewedAllocation,
  }));
  return { previous, proposed, affected, fingerprint, reopensSettlement };
}

/** The historical entry keeps its identity, image, conversations and notes. */
export function correctionFields(entry: Expense) {
  const { currency, payer, fx, bankAmount, tax, tip, discount, items, adjustments,
    percentages, equalReceiptSplit, memberWeights, adjustmentAllocation, reviewedAllocation } = entry;
  return { currency, payer, fx, bankAmount, tax, tip, discount, items, adjustments,
    percentages, equalReceiptSplit, memberWeights, adjustmentAllocation, reviewedAllocation };
}

export function withCorrection(trip: Trip, replacement: Expense): Trip {
  return { ...trip, expenses: trip.expenses.map(expense => expense.id === replacement.id ? replacement : expense) };
}
