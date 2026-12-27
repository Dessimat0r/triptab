import { applyAdjustments, type Adjustment, type AdjustmentResult } from './adjustments';
import { currencyQuantum, expenseShares, prepareCalculationRules, shares, stampCalculationRules, total, type Currency, type Draft, type Expense } from './model';
import type { ReceiptEditor } from './receipt-processing';
import { canonicalJson } from './data-utils';

/**
 * The one ordered list a discount form previews, validates and saves (R03).
 *
 * Adjustments apply in list order, so a fixed amount and a percentage give
 * different totals depending on which comes first. An edited adjustment keeps
 * its original position; only a new one is appended. Building this list once
 * and reusing it everywhere is what keeps the preview equal to the saved entry.
 */
export function adjustmentCandidates(adjustments: readonly Adjustment[], candidate: Adjustment, editing?: string): Adjustment[] | null {
  const index = editing === undefined ? -1 : adjustments.findIndex(value => value.id === editing);
  // A stale edit must never recreate a deleted row or change the order of discounts.
  if (editing !== undefined && (index < 0 || candidate.id !== editing)) return null;
  const before = index < 0 ? undefined : adjustments[index];
  const group = candidate.group && candidate.group === before?.group && canonicalJson(candidate.scope) !== canonicalJson(before.scope) ? candidate.group : undefined;
  if (group && candidate.scope.type === 'items') {
    const ids = candidate.scope.itemIds;
    if (adjustments.some((value, position) => position !== index && value.group === group && value.allocation
      && (Object.keys(value.allocation).length !== ids.length || ids.some(id => !Object.hasOwn(value.allocation!, id))))) return null;
  }
  const list = adjustments.map((value, position) => {
    if (position === index) return candidate;
    if (!group || value.group !== group || candidate.scope.type !== 'items') return value;
    return { ...value, scope: candidate.scope, source: 'user' as const };
  });
  return index < 0 ? [...list, candidate] : list;
}

export type AdjustmentPreview = {
  /** The list Save stores, or null while the form has no valid candidate. */
  list: Adjustment[] | null;
  before: AdjustmentResult;
  after: AdjustmentResult;
  /** The receipt total and each person's change, or null when the shares cannot be calculated. */
  outcome: { total: number; changes: { id: string; change: number }[] } | null;
};

type Member = { id: string; weight?: number };

/** Entry shares under the calculation rule a save would stamp now, not the rule it was opened with. */
function stampedShares(entry: ReceiptEditor, adjustments: Adjustment[], members: readonly Member[], settlementCurrency?: Currency, previous?: Expense | Draft): number[] {
  const proposal = { ...entry, adjustments, status: 'review' as const };
  const stamped = settlementCurrency ? prepareCalculationRules(proposal, members, settlementCurrency, { previous })
    : stampCalculationRules(proposal, members);
  // This panel is labelled in receipt currency. Use the final settled shares
  // when it is also the native settlement currency, otherwise retain weights.
  return settlementCurrency && entry.currency === settlementCurrency && currencyQuantum(settlementCurrency) > 1 && total(stamped) > 0
    ? expenseShares({ ...stamped, status: 'review' }, [...members], settlementCurrency) : shares(stamped, [...members]);
}

export function previewAdjustment(entry: ReceiptEditor, members: readonly Member[], candidate: Adjustment | null, editing?: string, settlementCurrency?: Currency, previous?: Expense | Draft): AdjustmentPreview {
  const current = entry.adjustments ?? [];
  const before = applyAdjustments(entry.items, current, entry.currency);
  if (!candidate) return { list: null, before, after: before, outcome: null };
  const list = adjustmentCandidates(current, candidate, editing);
  if (!list) return { list: null, before, after: before, outcome: null };
  const after = applyAdjustments(entry.items, list, entry.currency);
  let outcome: AdjustmentPreview['outcome'] = null;
  if (!after.errors.length && !entry.items.some(item => item.amount === null)) {
    try {
      // Editing replaces an existing saving. Show only the difference from the current receipt.
      const old = stampedShares(entry, current, members, settlementCurrency, previous);
      const next = stampedShares(entry, list, members, settlementCurrency, previous);
      const total = after.net.reduce<number>((sum, net) => sum + (net ?? 0), 0) + after.receiptDelta + entry.tax + entry.tip - entry.discount;
      outcome = { total, changes: members.map((member, index) => ({ id: member.id, change: next[index] - old[index] })).filter(value => value.change) };
    } catch { outcome = null; }
  }
  return { list, before, after, outcome };
}
