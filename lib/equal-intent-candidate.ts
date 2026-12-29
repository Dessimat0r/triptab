// Rehearsal only. This payload is never a ledger field or an accepted rule.
// Supply a validated, unstamped new expense and an explicit editor choice.
import { canonicalJson, sha256Hex } from './data-utils';
import { z } from 'zod';
import { allocateStableUnits } from './allocation-candidate';
import { boundedArray } from './bounded-validation';
import { financialValue, NATIVE_SETTLEMENT_RULE, candidateExpenseTotal, currencyQuantum, memberPresent, candidateProportionalWeights, type Trip, type Expense } from './model';

const id = z.string().min(1).max(100);
const selection = z.object({ itemId: id, memberIds: boundedArray(id, 50, 1) }).strict();
const intent = z.object({
  version: z.literal('equal-items-v1'), expenseId: id, items: boundedArray(selection, 200, 1),
}).strict();

export async function rehearseEqualItems(trip: Trip, expense: Expense, choice: unknown) {
  const selected = intent.parse(choice);
  const members = trip.members;
  const roster = new Set(members.map(member => member.id));
  if (selected.expenseId !== expense.id || trip.expenses.some(entry => entry.id === expense.id)
    || expense.adjustmentAllocation !== undefined || expense.percentages || expense.memberWeights
    || expense.adjustments?.length || !roster.has(expense.payer) || roster.size !== members.length
    || roster.size > 50 || selected.items.length !== expense.items.length) throw Error('Expected a new equal split.');

  const byLine = new Map(selected.items.map(item => [item.itemId, item.memberIds]));
  const participants = new Set<string>();
  for (const item of expense.items) {
    const ids = byLine.get(item.id);
    if (!ids || item.units || item.percentages || ids.length !== item.members.length
      || new Set(ids).size !== ids.length || new Set(item.members).size !== ids.length
      || ids.some(value => !roster.has(value) || !item.members.includes(value))) {
      throw Error('Review the people sharing each item.');
    }
    ids.forEach(value => participants.add(value));
    byLine.delete(item.id);
  }
  const amount = candidateExpenseTotal({ ...expense, adjustmentAllocation: NATIVE_SETTLEMENT_RULE }, trip.currency);
  const quantum = currencyQuantum(trip.currency);
  const ids = members.map(member => member.id);
  const absent = members.filter(member => participants.has(member.id) && !memberPresent(member, expense.date))
    .map(member => member.id).sort();
  const weights = candidateProportionalWeights(expense, members);
  const units = await allocateStableUnits(selected.expenseId, amount / quantum, ids, weights);
  // Canonicalise the membership sets only. The original entry stays intact.
  for (const item of selected.items) item.memberIds.sort();
  selected.items.sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
  return { intent: selected, absent, shares: new Map(ids.map((id, index) => [id, units[index] * quantum])) };
}

// Persist only the choice and a fingerprint. The caller retains the digest
// independently of draft storage. Replay always rechecks the posting guard.
const review = z.object({
  version: z.literal('equal-review-v1'),
  basis: z.string().regex(/^[a-f0-9]{64}$/),
  choice: intent,
}).strict();
const byteLimit = 4 * 1024 * 1024;

function basis(trip: Trip, expense: Expense) {
  const roster = trip.members.map(({ id, joinedOn, leftOn, retired }) => ({ id, joinedOn, leftOn, retired }))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return sha256Hex(canonicalJson({
    tripId: trip.id, currency: trip.currency, roster, expenseId: expense.id,
    date: expense.date, fx: expense.fx, financial: financialValue(expense),
  }));
}

export async function prepareEqualReview(trip: Trip, expense: Expense, choice: unknown) {
  const snapshot = structuredClone({ trip, expense });
  const result = await rehearseEqualItems(snapshot.trip, snapshot.expense, choice);
  const content = canonicalJson({
    version: 'equal-review-v1', basis: await basis(snapshot.trip, snapshot.expense), choice: result.intent,
  });
  if (new TextEncoder().encode(content).length > byteLimit) throw Error('Equal review is too large.');
  return { content, digest: await sha256Hex(content), ...result };
}

export async function replayEqualReview(trip: Trip, expense: Expense, content: string, expectedDigest: string) {
  const snapshot = structuredClone({ trip, expense });
  if (content.length > byteLimit || new TextEncoder().encode(content).length > byteLimit
    || await sha256Hex(content) !== expectedDigest) throw Error('Review the equal split again.');
  const value = review.parse(JSON.parse(content));
  if (value.basis !== await basis(snapshot.trip, snapshot.expense)) throw Error('The equal split changed.');
  return rehearseEqualItems(snapshot.trip, snapshot.expense, value.choice);
}
