// Exact remainder helpers shared by the rehearsals and the reviewed contract.
import { sha256Hex } from './data-utils';
import { allocateExact, candidateProportionalWeights, currencyQuantum, expenseTotal, namedEntitlements, total, type Currency, type Expense } from './model';
import { adjustmentSchema } from './adjustments';
import { previewConfirmedPortionUses } from './offer-evidence-candidate';

export async function allocateStableUnits(expenseId: string, units: number, ids: string[], weights: bigint[]) {
  if (!expenseId || !Number.isSafeInteger(units) || units <= 0 || ids.length !== weights.length
    || new Set(ids).size !== ids.length || ids.some(id => !id) || weights.some(w => w < BigInt(0))
    || !weights.some(Boolean)) throw Error('Invalid allocation inputs.');
  const keys = await Promise.all(ids.map(async id => ({
    id, key: await sha256Hex(JSON.stringify(['triptab-tie-v1', expenseId, id])),
  })));
  keys.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ranks = new Map(keys.map(({ id }, i) => [id, i]));
  return allocateExact(units, weights, ids.map(id => ranks.get(id)!));
}

export async function equalMembershipShares(expenseId: string, amount: number, currency: Currency, selected: string[]) {
  const quantum = currencyQuantum(currency);
  const units = await allocateStableUnits(expenseId, amount / quantum, selected, selected.map(() => BigInt(1)));
  return new Map(selected.map((id, i) => [id, units[i] * quantum]));
}

// Limit this rehearsal to the fixed printed adjustments covered by the
// independent oracle. Never infer an offer policy from a stored discount.
export async function namedCandidateShares(entry: Expense, members: { id: string }[], currency: Currency) {
  if (!entry.adjustments?.some(a => a.memberSplit) || !entry.adjustments.every(a =>
    a.amount !== undefined && a.rule === undefined && a.percent === undefined
    && (a.scope.type === 'receipt' || (!a.memberSplit && a.allocation !== undefined)))) {
    throw Error('Outside the fixed adjustment contract.');
  }
  return namedExactShares(entry, members, currency);
}

export async function namedExactShares(entry: Expense, members: { id: string }[], currency: Currency) {
  const quantum = currencyQuantum(currency);
  const amount = expenseTotal(entry, currency);
  const units = await allocateStableUnits(entry.id, amount / quantum, members.map(m => m.id), namedEntitlements(entry, members));
  return units.map(value => value * quantum);
}

type ConfirmedOfferAllocation = {
  adjustmentId: string;
  prices: Parameters<typeof previewConfirmedPortionUses>[3];
  groups: Parameters<typeof previewConfirmedPortionUses>[4];
};

/**
 * Isolated combined rehearsal: use explicitly confirmed per-use line savings
 * as fixed parts in an in-memory projection before the named single rounding.
 * No persisted rule, adjustment record, history or approval is changed.
 * Reject overlapping item scopes until a stacked-offer policy is accepted.
 */
function projectConfirmedOffers(entry: Expense, evidence: readonly ConfirmedOfferAllocation[], confirmedReceiptTotal: number) {
  const adjustments = entry.adjustments ?? [];
  const offers = adjustments.filter(row => row.rule);
  const byId = new Map(evidence.map(row => [row.adjustmentId, row]));
  if (!entry.currency || !offers.length || evidence.length > 20 || byId.size !== evidence.length
      || byId.size !== offers.length || new Set(adjustments.map(row => row.id)).size !== adjustments.length
      || !offers.every(row => byId.has(row.id)) || !Number.isSafeInteger(confirmedReceiptTotal)
      || confirmedReceiptTotal <= 0 || confirmedReceiptTotal % currencyQuantum(entry.currency)) {
    throw Error('Confirm the receipt total and one set of evidence for each offer.');
  }
  const lines = entry.items.map(item => {
    if (item.amount === null) throw Error('Confirm every item amount.');
    return { id: item.id, amount: item.amount, quantity: item.quantity };
  });
  const projected = adjustments.map(row => {
    if (!row.rule) return row;
    if (row.scope.type !== 'items' || row.stacking) throw Error('Stacked or receipt-wide offers require separate evidence.');
    const scope = row.scope;
    // The fixed line projection is exact for non-overlapping offers only.
    // A shared line may contain differently priced units; do not infer how
    // another discount would affect those units from the aggregated values.
    if (adjustments.some(other => other.id !== row.id && other.scope.type === 'items'
      && other.scope.itemIds.some(id => scope.itemIds.includes(id)))) {
      throw Error('Overlapping item adjustments require separate evidence.');
    }
    const confirmed = byId.get(row.id)!;
    const preview = previewConfirmedPortionUses(lines, row, entry.currency, confirmed.prices, confirmed.groups);
    if (preview.total <= 0) throw Error('A zero-saving offer needs separate review.');
    return adjustmentSchema.parse({ id: row.id, kind: row.kind, label: row.label, source: row.source,
      sourceLineIndex: row.sourceLineIndex, amount: preview.total,
      scope: { type: 'items', itemIds: scope.itemIds }, allocation: preview.allocation });
  });
  const projection = { ...entry, adjustments: projected };
  if (total(projection) !== confirmedReceiptTotal) throw Error('Confirmed offer savings do not reconcile to the receipt total.');
  return projection;
}

export async function namedConfirmedOfferCandidateShares(entry: Expense, members: { id: string }[], currency: Currency,
  evidence: readonly ConfirmedOfferAllocation[], confirmedReceiptTotal: number) {
  return namedCandidateShares(projectConfirmedOffers(entry, evidence, confirmedReceiptTotal), members, currency);
}

/** A D1-only receipt is not required to contain a named credit. Apply the
 * same confirmed projection and stable final rounding, without changing the
 * existing named candidate contract or any saved calculation rule. */
export async function confirmedOfferCandidateShares(entry: Expense, members: { id: string }[], currency: Currency,
  evidence: readonly ConfirmedOfferAllocation[], confirmedReceiptTotal: number) {
  const projection = projectConfirmedOffers(entry, evidence, confirmedReceiptTotal);
  if (projection.adjustments?.some(row => row.memberSplit)) return namedCandidateShares(projection, members, currency);
  if (!projection.adjustments?.every(row => row.amount !== undefined && row.rule === undefined
      && row.percent === undefined && (row.scope.type === 'receipt' || row.allocation !== undefined))) {
    throw Error('Outside the fixed adjustment contract.');
  }
  const quantum = currencyQuantum(currency);
  const units = await allocateStableUnits(entry.id, expenseTotal(projection, currency) / quantum,
    members.map(member => member.id), candidateProportionalWeights(projection, members));
  return units.map(value => value * quantum);
}
