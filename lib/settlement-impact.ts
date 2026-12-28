import { balances, prepareCalculationRules, settlements, type Expense, type Trip } from './model';
import { translateUi, type UiValues } from './ui-language';

/**
 * What an edit or deletion does to who owes whom (F-13). Recorded payments
 * are never changed: the result says which new transfers would be needed
 * afterwards, using the same balance and settlement rules as the app.
 */
export type SettlementImpact = {
  /** The trip had recorded payments and every balance was zero before the change. */
  wasSettled: boolean;
  /** Recorded payments exist, so the change can reopen or alter settled amounts. */
  hasPayments: boolean;
  /** Transfers needed after the change. */
  after: { from: string; to: string; amount: number }[];
  /** Each person's balance change, in settlement minor units (positive: gets back more). */
  changes: { memberId: string; change: number }[];
  /** False when an entry cannot be calculated; the caller must not present figures. */
  available: boolean;
};

export function settlementImpact(trip: Trip, change: { replace: Expense } | { remove: string }): SettlementImpact {
  const hasPayments = trip.payments.length > 0;
  let next: Trip;
  if ('remove' in change) {
    next = { ...trip, expenses: trip.expenses.filter(expense => expense.id !== change.remove) };
  } else {
    const previous = trip.expenses.find(expense => expense.id === change.replace.id);
    const replacement = prepareCalculationRules({ ...change.replace }, trip.members, trip.currency, { previous });
    next = { ...trip, expenses: previous
      ? trip.expenses.map(expense => expense.id === replacement.id ? replacement : expense)
      : [replacement, ...trip.expenses] };
  }
  try {
    const before = balances(trip), after = balances(next);
    return {
      wasSettled: hasPayments && before.every(value => value === 0),
      hasPayments,
      after: settlements(next),
      changes: trip.members.map((member, index) => ({ memberId: member.id, change: after[index] - before[index] })).filter(value => value.change),
      available: true,
    };
  } catch {
    return { wasSettled: false, hasPayments, after: [], changes: [], available: false };
  }
}

/** Plain-language summary, e.g. "This bill was settled. After this change, Sam pays Gary £5.00." */
export function describeSettlementImpact(impact: SettlementImpact, options: {
  kind: 'bill' | 'holiday'; name: (memberId: string) => string; money: (amount: number) => string; action: 'change' | 'deletion';
  translate?: (key: string, values?: UiValues) => string;
}): string | null {
  if (!impact.hasPayments) return null;
  // Formatting is independent of the financial calculation. Translate each
  // complete sentence and transfer, preserving names and amounts as values.
  const text = options.translate ?? ((key, values) => translateUi(key, 'en', values));
  const deletion = options.action === 'deletion';
  if (!impact.available) return text(deletion ? 'Recorded payments stay as they are. Check the balances after this deletion.'
    : 'Recorded payments stay as they are. Check the balances after this change.');
  const lead = text(impact.wasSettled ? options.kind === 'bill' ? 'This bill was settled.' : 'This holiday was settled.'
    : 'Recorded payments stay as they are.');
  const result = impact.after.length
    ? text(deletion ? 'After this deletion, {transfers}.' : 'After this change, {transfers}.', {
        transfers: impact.after.map(transfer => text('{from} pays {to} {amount}', {
          from: options.name(transfer.from), to: options.name(transfer.to), amount: options.money(transfer.amount),
        })).join(', '),
      })
    : text(deletion ? 'After this deletion, everyone is still settled.' : 'After this change, everyone is still settled.');
  return `${lead} ${result}`;
}
