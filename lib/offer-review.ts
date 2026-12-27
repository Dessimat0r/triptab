import { adjustmentSchema, applyAdjustments, applyPerUseAdjustments, type Adjustment } from './adjustments';
import type { ReceiptEditor } from './receipt-processing';

/**
 * A fixed line allocation can carry a confirmed saving without teaching old
 * clients a new rule. Only offer it for complete, independent groups. A partial
 * quantity, overlapping offer or capped saving needs separate review.
 */
export function reviewOfferGroups(entry: ReceiptEditor, offer: Adjustment) {
  if (!offer.rule?.buy || offer.rule.pairing || offer.scope.type !== 'items' || offer.memberSplit
    || offer.allocation || offer.stacking || offer.kind !== 'discount') return;
  const scope = offer.scope;
  const chosen = new Set(scope.itemIds);
  if (scope.itemIds.some(id => {
    const item = entry.items.find(value => value.id === id);
    return !item || item.amount === null || (scope.portions?.[id] ?? item.quantity?.total ?? 1) !== (item.quantity?.total ?? 1);
  })) return;
  if (entry.adjustments?.some(other => other.id !== offer.id && other.scope.type === 'items'
    && ((offer.group && other.group === offer.group) || other.scope.itemIds.some(id => chosen.has(id))))) return;

  const groups: { lines: number[]; saving: number }[] = [];
  const observed = applyAdjustments(entry.items, [offer], entry.currency, { offerUses: () => ({
    use: (set, _reward, saving) => {
      if (groups.length < 20) groups.push({ lines: set.map(portion => portion.line), saving });
    },
    done: () => undefined,
  }) });
  const applied = observed.applied[0];
  if (observed.errors.length || !applied?.amount || groups.length < 2 || groups.length !== applied.uses
    || groups.reduce((sum, group) => sum + group.saving, 0) !== applied.amount) return;
  const exact = applyPerUseAdjustments(entry.items, [offer], entry.currency);
  const allocation = exact.applied[0]?.allocation;
  if (!allocation || exact.errors.length || !exact.applied[0].perUse) return;
  const fixed = adjustmentSchema.safeParse({
    ...offer, amount: applied.amount, rule: undefined, printedAmount: undefined, rewardOnly: undefined,
    source: 'user', allocation,
  });
  if (!fixed.success) return;
  const replay = applyAdjustments(entry.items, [fixed.data], entry.currency);
  if (replay.errors.length || replay.net.some((amount, index) => amount !== exact.net[index])) return;
  return { groups, amount: applied.amount, allocation };
}
