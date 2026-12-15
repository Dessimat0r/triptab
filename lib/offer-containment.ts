import { applyAdjustments, type Adjustment, type AppliedAdjustment, type OfferUseTrace } from './adjustments';
import { canonicalJson } from './data-utils';
import type { OfferRule } from './offer-rules';

/**
 * Package 1.6 containment (finding D1), completed by its follow-up. One policy for every writer:
 * the web editor, `validateLedger` (API, import, offline sync), MCP and receipt proposals.
 *
 * An item offer with a qualifying quantity (`buy`) can be used several times on one receipt. The
 * calculator adds the uses' savings together and spreads the total over the lines by price
 * (FINANCIAL_CROSSCHECK §6). That is only right when the result happens to match what the offer
 * means. It is not safe because of its benefit type: a percentage off the cheapest item of each
 * use is proportional to that item, not to the use, so a pooled spread moves saving between uses.
 * A pairing tag is not safe either: it only says the offer is a pair preset.
 *
 * So nothing is trusted from the rule's shape. For every offer used more than once, the saving
 * each use earns is taken from the calculator, the allocation the offer's stored choice *means*
 * is rebuilt here from those uses, and TripTab's own line parts must match it:
 *
 *  - "Give saving to discounted portions" (`rewardOnly`): each use's saving on that use's
 *    rewarded portions, in proportion to price.
 *  - Otherwise, by default: each use's saving stays inside that use, in proportion to price.
 *  - Deliberate proportional sharing (owner decision D01): an uncustomised "Buy one, get one
 *    free" or "Buy one, get one for a set price" preset left on "Share across the offer's items"
 *    spreads the total saving over all the promotion's items in proportion to price. The editor
 *    states this meaning where the choice is made. The tag alone does not qualify: the rule must be
 *    exactly the preset's shape, and the calculation must still match.
 *
 * A saving that is not the sum of the uses' savings (a printed amount that differs from the
 * calculation, or a binding maximum) cannot be divided between uses by any recorded rule, so such
 * an offer is refused when it is used more than once. Line parts are compared in the calculator's
 * own minor units. An exact tie for the last unit may go either way within a use, but the parts
 * must be jointly admissible: one tie choice per use whose sum is exactly TripTab's parts.
 *
 * Only NEW or CHANGED offers are refused. An offer whose record, qualifying lines and whole result
 * are exactly as stored on the previous version of the same entry keeps its calculation. Package
 * 3.2 replaces this with a per-use calculation.
 */

/** Offers that can be used more than once on a receipt, so their allocation is checked here. */
export function repeatableOffer(rule: OfferRule | undefined): boolean {
  return !!rule?.buy;
}

const PRESET_KEYS = new Set(['version', 'buy', 'cheapest', 'benefit', 'value', 'pairing', 'currency']);

/**
 * An uncustomised pair preset ("Buy one, get one free" or "… for a set price") whose saving the
 * person chose to share across the promotion's items (D01). No maximum, use limit or other change.
 */
export function promotionSharing(adjustment: Pick<Adjustment, 'rule' | 'rewardOnly' | 'allocation'>): boolean {
  const rule = adjustment.rule;
  return !!rule && !adjustment.rewardOnly && !adjustment.allocation && rule.pairing === 'highest-lowest'
    && rule.buy === 2 && rule.cheapest === 1 && rule.benefit === 'price'
    && Object.entries(rule).every(([key, value]) => value === undefined || PRESET_KEYS.has(key));
}

type Entry = { items: Parameters<typeof applyAdjustments>[0]; adjustments?: readonly Adjustment[]; currency?: string | null };
export type OfferRefusalReason = 'printed' | 'cap' | 'shared';
export type OfferRefusal = { id: string; label: string; uses: number; reason: OfferRefusalReason; discountedPortions?: boolean };

const labelOf = (adjustment: Adjustment) => adjustment.label?.trim() || 'This offer';
const inputs = (entry: Entry, adjustment: Adjustment) => canonicalJson(adjustment.scope.type === 'items'
  ? adjustment.scope.itemIds.map(id => { const item = entry.items.find(value => value.id === id); return [id, item?.amount ?? null, item?.quantity?.total ?? null]; }) : null);
const withoutSource = (adjustment: Adjustment) => canonicalJson({ ...adjustment, source: undefined });

function calculate(entry: Entry) {
  const uses = new Map<string, OfferUseTrace[]>();
  const { applied } = applyAdjustments(entry.items, entry.adjustments, entry.currency, { offerUses: (id, value) => uses.set(id, value) });
  return { applied, uses };
}

/**
 * What largest remainder may give each line when `saving` is spread over lines weighted by price:
 * a part every admissible result gives (`fixed`), plus, where an exact tie for the last units may
 * go either way, `picks` further units to be given to distinct lines among `tied`, one each.
 */
export type AdmissibleSplit = { fixed: Map<number, number>; tied: number[]; picks: number };

export function admissibleSplit(saving: number, weights: Map<number, number>): AdmissibleSplit {
  const lines = [...weights.keys()];
  const fixed = new Map<number, number>(lines.map(line => [line, 0]));
  if (!saving || !lines.length) return { fixed, tied: [], picks: 0 };
  const total = lines.reduce((sum, line) => sum + BigInt(weights.get(line)!), BigInt(0));
  const weight = (line: number) => total > BigInt(0) ? BigInt(weights.get(line)!) : BigInt(1);
  const denominator = total > BigInt(0) ? total : BigInt(lines.length);
  const exact = lines.map(line => BigInt(saving) * weight(line));
  const remainders = exact.map(value => value % denominator);
  lines.forEach((line, k) => fixed.set(line, Number(exact[k] / denominator)));
  let left = saving - [...fixed.values()].reduce((sum, value) => sum + value, 0);
  const classes = [...new Set(remainders.filter(value => value > BigInt(0)))].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  for (const remainder of classes) {
    if (left <= 0) break;
    const members = lines.filter((_, k) => remainders[k] === remainder);
    // A whole class that fits gets its unit for certain; a class larger than what is left is the
    // one exact tie, and any `left` of its members may take the remaining units.
    if (members.length > left) return { fixed, tied: members, picks: left };
    for (const line of members) fixed.set(line, fixed.get(line)! + 1);
    left -= members.length;
  }
  return { fixed, tied: [], picks: 0 };
}

/**
 * Whether `parts` (line index to part) is the sum of one admissible split per group, chosen
 * together. Checking each line against its own lowest and highest part is not enough: the same tie
 * resolved one way for a line and the other way for its neighbour can hand one use two units and
 * another none. Each group's tie is a choice of `picks` distinct lines from `tied`, and each line
 * needs exactly the units its part leaves after every fixed part. That is a bipartite assignment,
 * decided exactly by maximum flow.
 */
export function jointlyAdmissible(splits: readonly AdmissibleSplit[], parts: ReadonlyMap<number, number>): boolean {
  const need = new Map<number, number>();
  for (const [line, part] of parts) need.set(line, part);
  for (const { fixed } of splits) for (const [line, part] of fixed) need.set(line, (need.get(line) ?? 0) - part);
  if ([...need.values()].some(value => value < 0 || !Number.isSafeInteger(value))) return false;
  const required = splits.reduce((sum, split) => sum + split.picks, 0);
  if ([...need.values()].reduce((sum, value) => sum + value, 0) !== required) return false;
  if (!required) return true;
  // Augmenting paths: group g sends `picks` units, each along a distinct tied line, into lines
  // that each accept exactly `need` units.
  const holder = new Map<number, Set<number>>(); // line -> groups currently giving it a unit
  const taken = splits.map(() => new Set<number>()); // group -> lines it currently gives a unit
  const load = (line: number) => holder.get(line)?.size ?? 0;
  const augment = (group: number, visited: Set<number>): boolean => {
    for (const line of splits[group].tied) {
      if (taken[group].has(line) || visited.has(line) || !(need.get(line) ?? 0)) continue;
      visited.add(line);
      const give = () => { taken[group].add(line); holder.set(line, (holder.get(line) ?? new Set()).add(group)); return true; };
      if (load(line) < need.get(line)!) return give();
      // Full: move one of its current givers to another line, if that giver can go elsewhere.
      for (const other of [...holder.get(line)!]) {
        taken[other].delete(line); holder.get(line)!.delete(other);
        if (augment(other, visited)) return give();
        taken[other].add(line); holder.get(line)!.add(other);
      }
    }
    return false;
  };
  for (let group = 0; group < splits.length; group++) {
    for (let unit = 0; unit < splits[group].picks; unit++) if (!augment(group, new Set())) return false;
  }
  return true;
}

/** Why this offer's line parts are not what it means, or undefined when they are. */
function misallocation(adjustment: Adjustment, entry: Entry, result: AppliedAdjustment | undefined, uses: OfferUseTrace[] | undefined): OfferRefusalReason | undefined {
  if (!result || !uses || uses.length < 2 || adjustment.scope.type !== 'items') return undefined;
  const calculated = uses.reduce((sum, use) => sum + use.saving, 0);
  if (result.amount !== calculated) {
    return adjustment.printedAmount !== undefined && adjustment.printedAmount !== calculated ? 'printed' : adjustment.rule?.cap !== undefined ? 'cap' : 'shared';
  }
  const groups = promotionSharing(adjustment)
    ? [{ portions: uses.flatMap(use => use.portions), saving: calculated }]
    : uses.map(use => ({ portions: adjustment.rewardOnly ? use.reward : use.portions, saving: use.saving }));
  const splits = groups.map(group => {
    const weights = new Map<number, number>();
    for (const { line, price } of group.portions) weights.set(line, (weights.get(line) ?? 0) + price);
    return admissibleSplit(group.saving, weights);
  });
  // TripTab's part on every line the offer names, summed if a line is named more than once (the
  // calculator keys parts by item, so that cannot occur, but nothing is assumed from it).
  const parts = new Map<number, number>();
  for (const itemId of new Set(adjustment.scope.itemIds)) {
    const line = entry.items.findIndex(item => item.id === itemId);
    if (line < 0) return 'shared';
    parts.set(line, (parts.get(line) ?? 0) + (result.allocation?.[itemId] ?? 0));
  }
  if ([...parts.values()].reduce((sum, value) => sum + value, 0) !== calculated) return 'shared';
  return jointlyAdmissible(splits, parts) ? undefined : 'shared';
}

/** Offers on this receipt used more than once whose line parts do not match what the offer means. */
export function misallocatedOffers(entry: Entry): OfferRefusal[] {
  const candidates = (entry.adjustments ?? []).filter(adjustment => repeatableOffer(adjustment.rule) && adjustment.scope.type === 'items');
  if (!candidates.length) return [];
  const { applied, uses } = calculate(entry);
  return candidates.flatMap(adjustment => {
    const result = applied.find(value => value.id === adjustment.id);
    const reason = misallocation(adjustment, entry, result, uses.get(adjustment.id));
    if (!reason) return [];
    return [{ id: adjustment.id, label: labelOf(adjustment), uses: result?.uses ?? uses.get(adjustment.id)!.length, reason,
      ...(reason === 'shared' && discountedPortionsWorks(entry, adjustment) ? { discountedPortions: true } : {}) }];
  });
}

/** Whether "Give saving to discounted portions" would keep each use's saving, so the message may suggest it. */
function discountedPortionsWorks(entry: Entry, adjustment: Adjustment): boolean {
  if (adjustment.rewardOnly || !adjustment.rule?.cheapest || adjustment.allocation) return false;
  const variant = { ...adjustment, rewardOnly: true };
  const adjustments = entry.adjustments!.map(value => value.id === adjustment.id ? variant : value);
  const { applied, uses } = calculate({ ...entry, adjustments });
  const result = applied.find(value => value.id === adjustment.id);
  return !!result && !misallocation(variant, entry, result, uses.get(adjustment.id));
}

/**
 * The offers a write may not create or change. An affected offer already on the previous version
 * of this same entry is allowed only when its record and its resulting amounts, parts and uses are
 * exactly as stored, so retaining the adjustment ID never carries a financial change through. A
 * copy, a moved record or a different entry has no previous version and is refused.
 */
export function offerContainmentRefusals(entry: Entry, previous?: Entry): OfferRefusal[] {
  const affected = misallocatedOffers(entry);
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

/** Stable phrase in every refusal. The oracle attributes refusals by it. */
export const OFFER_CONTAINMENT_PHRASE = 'TripTab can’t yet keep each use’s saving with its own items';

export function offerContainmentMessage(refusals: readonly OfferRefusal[]): string {
  const [first] = refusals;
  const name = refusals.length > 1 ? `${first.label} and ${refusals.length - 1} more` : first.label;
  const use = 'add each use as its own offer on just its items';
  if (first.reason === 'printed') {
    return `“${name}” is used ${first.uses} times on this receipt and its printed saving differs from the offer’s own calculation, so ${OFFER_CONTAINMENT_PHRASE}. `
      + `Clear the printed saving, or ${use}.`;
  }
  if (first.reason === 'cap') {
    return `“${name}” is used ${first.uses} times on this receipt and its maximum saving applies, so ${OFFER_CONTAINMENT_PHRASE}. `
      + `Remove the maximum saving, or ${use}.`;
  }
  return `“${name}” is used ${first.uses} times on this receipt, and with this split ${OFFER_CONTAINMENT_PHRASE}. `
    + (first.discountedPortions ? `Choose Give saving to discounted portions, or ${use}.` : `${use[0].toUpperCase()}${use.slice(1)}, or enter the saving as an amount and use Split between items manually.`);
}

/** The refusal message, or undefined when every offer on the entry may be written. */
export function offerContainmentError(entry: Entry, previous?: Entry): string | undefined {
  const refusals = offerContainmentRefusals(entry, previous);
  return refusals.length ? offerContainmentMessage(refusals) : undefined;
}
