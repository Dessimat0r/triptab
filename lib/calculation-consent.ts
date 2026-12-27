import { canonicalJson, sha256Hex } from './data-utils';
import { balances, expenseShares, expenseTotal, type Trip } from './model';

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
  const roster = before.members.map(m => m.id);
  const affected = roster.filter((_, i) => previous.balances[i] !== proposed.balances[i]);
  const fingerprint = await sha256Hex(canonicalJson({
    version: 1, tripId: before.id, currency: before.currency, revision, entryId, roster, previous, proposed,
  }));
  return { previous, proposed, affected, fingerprint };
}
