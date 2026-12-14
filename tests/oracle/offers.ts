/**
 * Independent offer (promotion) semantics for the oracle.
 *
 * Written from the offer-rule snapshot's documented meaning and from the
 * recorded expectations in FINANCIAL_CROSSCHECK.md §6 and the D1 acceptance
 * vectors, never from TripTab's implementation:
 *
 *  - A rule snapshot says how many portions form one use (`buy`; absent means
 *    every chosen portion is one use, a bundle), how many of the cheapest
 *    portions in a use are rewarded (`cheapest`; absent means all), and the
 *    benefit: `price` (rewarded portions together cost `value`), `amount`
 *    (`value` off the rewarded portions, at most their price) or `percent`
 *    (`value`% off the rewarded portions, printed half up to a whole minor
 *    unit of the receipt currency).
 *  - When the person chose "discounted portions" (`rewardOnly`), each use's
 *    saving goes to that use's rewarded portions, in proportion to price
 *    (§6: presets correct; D1: a custom offer's saving stays inside its use).
 *  - Otherwise, for a custom offer each use's saving stays inside that use and
 *    is spread over the use's portions in proportion to price (D1 acceptance
 *    vectors: "2 for £5" is £5/£5). For a tagged preset (`pairing`), the
 *    approved owner decision D01 (PROGRAMME.md, 7 November 2026) applies: the
 *    saving is spread over the promotion's items in proportion to price. The
 *    oracle reads "the promotion's items" as the portions that formed a use.
 *  - A line's part is a whole minor unit of the receipt currency, as printed
 *    on a receipt: largest remainder, exact ties by receipt line order.
 *  - Which portions form each use is an open product decision (plan §2.5,
 *    "Offer grouping and precedence"). Fixtures therefore state the uses in
 *    `intent.offerUses`; the oracle never infers a grouping.
 *  - Only one portion per line (quantity 1), distinct prices within a use and
 *    no `cap` or printed-amount override are generated, because the recorded
 *    policy does not decide those cases (the tie winner in a BOGOF over equal
 *    prices is silent in §6, and a binding cap's split is undecided).
 */
import { Q } from './rational';
import type { Adjustment } from './types';

export type Line = { id: string; position: number; price: bigint };

/**
 * Parts of `amount` in whole receipt minor units (`quantum` hundredths: 1, or
 * 100 for a whole-unit currency such as JPY), in proportion to `weights`,
 * largest remainder, exact ties by receipt line position.
 */
export function printedParts(amount: bigint, lines: { position: number; weight: bigint }[], quantum = BigInt(1)): bigint[] {
  if (amount < BigInt(0) || amount % quantum !== BigInt(0)) throw new Error('printedParts needs a non-negative amount in whole minor units');
  if (quantum !== BigInt(1)) return printedParts(amount / quantum, lines).map(part => part * quantum);
  const total = lines.reduce((s, line) => s + line.weight, BigInt(0));
  const weights = total > BigInt(0) ? lines.map(line => line.weight) : lines.map(() => BigInt(1));
  const denominator = weights.reduce((s, w) => s + w, BigInt(0));
  const quotas = weights.map(w => Q.of(amount * w, denominator));
  const parts = quotas.map(q => q.floor());
  let left = amount - parts.reduce((s, p) => s + p, BigInt(0));
  const order = quotas.map((q, k) => ({ k, frac: q.frac(), position: lines[k].position }))
    .sort((a, b) => b.frac.cmp(a.frac) || a.position - b.position);
  for (const { k } of order) {
    if (left <= BigInt(0)) break;
    parts[k] += BigInt(1);
    left -= BigInt(1);
  }
  return parts;
}

/** A printed percentage of a base, half up to a whole receipt minor unit. */
export const printedPercent = (base: bigint, percent: number, quantum = BigInt(1)) =>
  Q.of(base).mul(Q.decimal(percent)).div(Q.of(100)).div(Q.of(quantum)).roundHalfUp() * quantum;

/** The saving of one use, from its portions' current prices. */
export function savingOfUse(rule: NonNullable<Adjustment['rule']>, portions: Line[], quantum = BigInt(1)): { saving: bigint; reward: Line[] } {
  const byPrice = [...portions].sort((a, b) => (a.price < b.price ? -1 : a.price > b.price ? 1 : 0));
  if (rule.cheapest !== undefined) {
    const boundary = byPrice[rule.cheapest - 1];
    const next = byPrice[rule.cheapest];
    if (next && next.price === boundary.price) throw new Error('Ambiguous offer: the rewarded portion is a price tie');
  }
  const reward = rule.cheapest === undefined ? portions : byPrice.slice(0, rule.cheapest);
  const rewardTotal = reward.reduce((s, line) => s + line.price, BigInt(0));
  const value = rule.benefit === 'percent' ? BigInt(0) : BigInt(rule.value);
  const saving = rule.benefit === 'percent' ? printedPercent(rewardTotal, rule.value, quantum)
    : rule.benefit === 'amount' ? (value < rewardTotal ? value : rewardTotal)
      : (rewardTotal > value ? rewardTotal - value : BigInt(0));
  return { saving, reward };
}

/**
 * Line parts (minor units, positive = saving) of an item-scoped offer, keyed
 * by item ID, under the stated uses.
 */
export function offerParts(adjustment: Adjustment, lines: Map<string, Line>, uses: string[][], quantum = BigInt(1)): Map<string, bigint> {
  const rule = adjustment.rule;
  if (!rule) throw new Error('offerParts needs an offer rule');
  if (rule.limit !== undefined && uses.length > rule.limit) throw new Error('More uses than the offer allows');
  const parts = new Map<string, bigint>();
  const give = (targets: Line[], saving: bigint) => {
    const split = printedParts(saving, targets.map(line => ({ position: line.position, weight: line.price })), quantum);
    targets.forEach((line, k) => parts.set(line.id, (parts.get(line.id) ?? BigInt(0)) + split[k]));
  };
  const pooled = rule.pairing !== undefined && !adjustment.rewardOnly;
  let pooledSaving = BigInt(0);
  const pooledLines: Line[] = [];
  for (const use of uses) {
    const portions = use.map(id => {
      const line = lines.get(id);
      if (!line) throw new Error(`Offer use names an unknown line ${id}`);
      return line;
    });
    if (rule.buy !== undefined && portions.length !== rule.buy) throw new Error('A use must have exactly `buy` portions');
    const { saving, reward } = savingOfUse(rule, portions, quantum);
    if (pooled) { pooledSaving += saving; pooledLines.push(...portions); continue; }
    give(adjustment.rewardOnly ? reward : portions, saving);
  }
  if (pooled) give(pooledLines.sort((a, b) => a.position - b.position), pooledSaving);
  return parts;
}

/** A receipt-scoped offer (no `buy`) applied to the running receipt base. */
export function receiptOfferSaving(rule: NonNullable<Adjustment['rule']>, base: bigint, quantum = BigInt(1)): bigint {
  const positive = base > BigInt(0) ? base : BigInt(0);
  return savingOfUse({ ...rule, cheapest: undefined }, [{ id: 'receipt', position: 0, price: positive }], quantum).saving;
}
