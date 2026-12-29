import { allocateStableUnits, namedExactShares } from './allocation-candidate';
import { canonicalJson, sha256Hex } from './data-utils';
import {
  NATIVE_SETTLEMENT_RULE, candidateProportionalWeights, currencyQuantum, expenseTotal, financialValue,
  memberPresent, total as originalTotal, type Expense, type Trip,
} from './model';
import { REVIEWED_ALLOCATION_RULE, type ReviewedAllocation } from './reviewed-allocation-schema';

type Context = Pick<Trip, 'members' | 'currency'>;

export function reviewIntent(expense: Expense): ReviewedAllocation['intent'] | undefined {
  if (expense.adjustments?.some(row => row.confirmedUses)) return 'confirmed-offers';
  if (expense.adjustments?.some(row => row.memberSplit)) return 'exact-adjustments';
  if (expense.equalReceiptSplit) return 'equal-receipt';
  if (!expense.memberWeights && !expense.adjustments?.length && !expense.percentages
    && expense.items.every(item => !item.units && !item.percentages)) return 'equal-items';
}

/** Generate a review from explicit inputs. The server repeats this calculation
 * before a write. The digest sent by the editor identifies the preview it saw. */
export async function prepareReviewedAllocation(expense: Expense, trip: Context, intent: ReviewedAllocation['intent'], receiptTotal?: number) {
  const checked = { ...expense, acceptedAllocation: undefined, adjustmentAllocation: NATIVE_SETTLEMENT_RULE, reviewedAllocation: undefined };
  if (checked.equalReceiptSplit && !checked.percentages) throw Error('Choose who shares the whole bill.');
  if (intent !== (reviewIntent(checked) ?? 'exact-item-splits')) throw Error('Review the eligible splits and adjustments.');
  if (intent === 'confirmed-offers' && receiptTotal !== originalTotal(checked)) {
    throw Error('The confirmed offers must reconcile to the printed receipt total.');
  }
  const total = expenseTotal(checked, trip.currency);
  const quantum = currencyQuantum(trip.currency);
  const roster = trip.members.map(member => member.id);
  const amounts = checked.adjustments?.some(row => row.memberSplit)
    ? await namedExactShares(checked, trip.members, trip.currency)
    : (await allocateStableUnits(checked.id, total / quantum, roster,
      candidateProportionalWeights(checked, trip.members))).map(value => value * quantum);
  const shares = roster.flatMap((memberId, index) => amounts[index] ? [{ memberId, amount: amounts[index] }] : [])
    .sort((a, b) => a.memberId < b.memberId ? -1 : a.memberId > b.memberId ? 1 : 0);
  const basis = await sha256Hex(reviewedInputs(checked, trip.currency));
  const reviewedAllocation: ReviewedAllocation = { version: 1, intent, basis, ...(intent === 'confirmed-offers' ? { receiptTotal } : {}), currency: trip.currency, total, shares };
  const participants = new Set([...checked.items.flatMap(item => item.members), ...shares.map(share => share.memberId)]);
  const absent = trip.members.filter(member => participants.has(member.id) && !memberPresent(member, checked.date));
  const reviewed: Expense = { ...expense, adjustmentAllocation: REVIEWED_ALLOCATION_RULE, reviewedAllocation };
  return { expense: reviewed, absent };
}

/** Independently retained in the accepted expense, covered by the ledger CAS. */
export function reviewedInputs(expense: Expense, currency: Trip['currency']) {
  return canonicalJson({ version: 1, currency, id: expense.id, date: expense.date,
    inputs: financialValue(expense), memberWeights: expense.memberWeights });
}

export async function verifyReviewedAllocation(expense: Expense, trip: Context) {
  const review = expense.reviewedAllocation;
  if (!review) return false;
  const expected = await prepareReviewedAllocation(expense, trip, review.intent, review.receiptTotal);
  return canonicalJson(expected.expense.reviewedAllocation) === canonicalJson(review);
}
