import { monetarySchemaLimit } from './currency-policy';
// Dormant editor rehearsal. Keep the expected digest with trusted review
// state, never in a request alongside the draft being checked.
import { z } from 'zod';
import { confirmedOfferCandidateShares } from './allocation-candidate';
import { boundedArray } from './bounded-validation';
import { canonicalJson, sha256Hex } from './data-utils';
import { financialValue, type Expense, type Trip } from './model';

const id = z.string().min(1).max(100);
const money = z.number().int().nonnegative().max(monetarySchemaLimit);
const portion = z.object({ itemId: id, unit: z.number().int().min(0).max(199) }).strict();
const group = z.object({
  portions: boundedArray(portion, 200, 1),
  rewardPortions: boundedArray(portion, 200, 1).optional(),
  saving: money.optional(),
}).strict();
const evidence = boundedArray(z.object({
  adjustmentId: id,
  prices: boundedArray(portion.extend({ amount: money }), 40_000, 1),
  groups: boundedArray(group, 200, 2),
}).strict(), 20, 1);
const record = z.object({
  version: z.literal('confirmed-portions-v1'), basis: z.string().regex(/^[a-f0-9]{64}$/),
  receiptTotal: money.positive(), evidence,
}).strict();
const maxBytes = 4 * 1024 * 1024;
type Context = { trip: Pick<Trip, 'id' | 'members' | 'currency'>; expense: Expense };

async function reviewBasis({ trip, expense }: Context) {
  const roster = trip.members.map(member => member.id).sort();
  if (!roster.includes(expense.payer) || roster.length > 50 || new Set(roster).size !== roster.length)
    throw Error('Check the receipt participants.');
  // Preserve line order for minor-unit ties. Labels and user identities are
  // not part of the allocation. Keep the entire sibling financial context.
  return sha256Hex(canonicalJson({
    tripId: trip.id, currency: trip.currency, roster, expenseId: expense.id,
    financial: financialValue(expense), weights: expense.memberWeights,
    rule: expense.adjustmentAllocation, fx: expense.fx,
  }));
}

async function preview({ trip, expense }: Context, value: z.infer<typeof record>) {
  const shares = await confirmedOfferCandidateShares(expense, trip.members, trip.currency, value.evidence, value.receiptTotal);
  return new Map(trip.members.map(({ id }, i) => [id, shares[i]]));
}

export async function prepareOfferReview(context: Context, receiptTotal: number, confirmations: unknown) {
  const snapshot = structuredClone(context);
  const checked = evidence.parse(confirmations);
  const value = record.parse({ version: 'confirmed-portions-v1', receiptTotal, evidence: checked, basis: await reviewBasis(snapshot) });
  const content = canonicalJson(value);
  if (new TextEncoder().encode(content).length > maxBytes) throw Error('Offer review is too large.');
  return { content, digest: await sha256Hex(content), shares: await preview(snapshot, value) };
}

export async function replayOfferReview(context: Context, content: string, expectedDigest: string) {
  const snapshot = structuredClone(context);
  if (content.length > maxBytes || new TextEncoder().encode(content).length > maxBytes
    || await sha256Hex(content) !== expectedDigest) throw Error('Review the confirmed portions again.');
  const value = record.parse(JSON.parse(content));
  if (value.basis !== await reviewBasis(snapshot)) throw Error('The receipt changed. Review the confirmed portions again.');
  return { evidence: value.evidence, shares: await preview(snapshot, value) };
}
