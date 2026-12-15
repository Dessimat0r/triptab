import { applyAdjustments, type Adjustment } from './adjustments';
import { canonicalJson } from './data-utils';
import type { OfferRule } from './offer-rules';

/**
 * Package 1.6 containment (finding D1). One policy for every writer.
 *
 * A custom rule that needs a quantity (`buy`) and saves a set price or a fixed
 * amount per use pools those savings across uses and then redistributes the
 * total by price, so one use's saving can land on another use's items
 * (FINANCIAL_CROSSCHECK §6). Package 3.2 replaces this with a per-use rule.
 * Until then, a NEW or CHANGED offer of that shape that is used more than once
 * on its receipt is refused. Entries already stored keep their calculation:
 * only an offer whose record and whole result are unchanged is let through.
 *
 * Unaffected: percentages (savings are proportional to price), cheapest-free
 * (a set price of zero saves each reward in full in every use, so the sharing choice is
 * presentation only), any rule the calculator allocates per use (`perUse`: BOGOF and
 * set-price pairs with the saving on the discounted portions), and one-use offers.
 * Tagged rules outside that branch (follow item shares, a printed saving that differs,
 * a binding cap) pool exactly like untagged ones and are refused. The number of uses comes from the receipt, through
 * the calculator itself, not from whether repetition is allowed.
 */

/**
 * The rule shapes whose per-use savings are not proportional to price. A `pairing` tag is NOT a
 * safe marker: the calculator only keeps each pair's own saving in its exact branch (see
 * `perUse`), and a customised preset, a client-supplied rule or a printed/capped saving falls out of it.
 */
export function pooledSavingShape(rule: OfferRule | undefined): boolean {
  return !!rule?.buy && (rule.benefit === 'amount' || rule.benefit === 'price' && rule.value > 0);
}

type Entry = { items: Parameters<typeof applyAdjustments>[0]; adjustments?: readonly Adjustment[]; currency?: string | null };
export type OfferRefusal = { id: string; label: string; uses: number };

const labelOf = (adjustment: Adjustment) => adjustment.label?.trim() || 'This offer';
const inputs = (entry: Entry, adjustment: Adjustment) => canonicalJson(adjustment.scope.type === 'items'
  ? adjustment.scope.itemIds.map(id => { const item = entry.items.find(value => value.id === id); return [id, item?.amount ?? null, item?.quantity?.total ?? null]; }) : null);
const withoutSource = (adjustment: Adjustment) => canonicalJson({ ...adjustment, source: undefined });

/** Offers on this receipt whose shape pools savings and that are used more than once. */
export function multiUsePooledOffers(entry: Entry): OfferRefusal[] {
  const candidates = (entry.adjustments ?? []).filter(adjustment => pooledSavingShape(adjustment.rule));
  if (!candidates.length) return [];
  const { applied } = applyAdjustments(entry.items, entry.adjustments, entry.currency);
  return candidates.flatMap(adjustment => {
    const result = applied.find(value => value.id === adjustment.id);
    const uses = result?.uses ?? 0;
    // Allocated per use by the calculator itself (BOGOF and set-price second item, discounted portions): correct.
    if (result?.perUse) return [];
    return uses > 1 ? [{ id: adjustment.id, label: labelOf(adjustment), uses }] : [];
  });
}

/**
 * The offers a write may not create or change. An affected offer already on
 * the previous version of this same entry is allowed only when its record and
 * its resulting amounts, parts and uses are exactly as stored, so retaining the
 * adjustment ID never carries a financial change through. A copy, a moved
 * record or a different entry has no previous version and is refused.
 */
export function offerContainmentRefusals(entry: Entry, previous?: Entry): OfferRefusal[] {
  const affected = multiUsePooledOffers(entry);
  if (!affected.length) return [];
  const after = applyAdjustments(entry.items, entry.adjustments, entry.currency).applied;
  const before = previous ? applyAdjustments(previous.items, previous.adjustments, previous.currency).applied : [];
  return affected.filter(refusal => {
    const now = entry.adjustments!.find(value => value.id === refusal.id)!;
    const old = previous?.adjustments?.find(value => value.id === refusal.id);
    if (!old || withoutSource(old) !== withoutSource(now)) return true;
    // Its qualifying lines are inputs too: a new price or quantity is a financial change even
    // when this offer's own parts happen to come out the same.
    if (inputs(entry, now) !== inputs(previous!, old)) return true;
    const result = (list: typeof after) => canonicalJson(list.find(value => value.id === refusal.id) ?? null);
    return result(before) !== result(after);
  });
}

export function offerContainmentMessage(refusals: readonly OfferRefusal[]): string {
  const [first] = refusals;
  const name = refusals.length > 1 ? `${first.label} and ${refusals.length - 1} more` : first.label;
  return `“${name}” uses a set price or fixed amount off ${first.uses} times, and TripTab can’t yet share that saving fairly between the uses. `
    + 'Choose Buy one, get one free or Buy one, get one for a set price, use a percentage, or give each item its part with Split between items manually.';
}

/** The refusal message, or undefined when every offer on the entry may be written. */
export function offerContainmentError(entry: Entry, previous?: Entry): string | undefined {
  const refusals = offerContainmentRefusals(entry, previous);
  return refusals.length ? offerContainmentMessage(refusals) : undefined;
}
