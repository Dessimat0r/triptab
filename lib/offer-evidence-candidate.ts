import { MAX_FINANCIAL_AMOUNT } from './financial-limits';
// Explicit evidence for the per-use calculation.
import { adjustmentSchema, type Adjustment } from './adjustments';
import { currencyPolicy, type Currency } from './currency-policy';
import { allocateExact } from './exact-allocation';
import { offerSaving } from './offer-rules';

type Line = { id: string; amount: number; quantity?: { total: number } };
type ConfirmedUse = { items: string[]; saving?: number; rewardItems?: string[] };

/**
 * Price pooling is unsafe when the actual groups differ from price order.
 * Accept an explicit partition of whole, single-portion lines. A capped or
 * smaller printed total additionally needs an exact saving for every group.
 * The result is a preview, never a ledger adjustment or a new rule stamp.
 */
export function previewConfirmedUses(lines: readonly Line[], offer: Adjustment, currency: Currency,
  groups: readonly ConfirmedUse[]) {
  const { quantum } = currencyPolicy(currency);
  const { rule, scope, rewardOnly, printedAmount, allocation, stacking, memberSplit } = adjustmentSchema.parse(offer);
  if (!rule?.buy || rule.pairing || scope.type !== 'items' || scope.portions || allocation || stacking || memberSplit
    || (rule.currency && rule.currency !== currency) || groups.length < 2 || groups.length > (rule.limit ?? 200)
    || lines.length > 200 || groups.length * rule.buy !== scope.itemIds.length) throw Error('Unsupported offer evidence.');
  const native = (amount: number) => {
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > MAX_FINANCIAL_AMOUNT || amount % quantum) {
      throw Error('Expected whole receipt units.');
    }
    return amount / quantum;
  };
  if (rule.benefit !== 'percent') native(rule.value);
  if (rule.cap !== undefined) native(rule.cap);
  if (printedAmount !== undefined) native(printedAmount);
  const positions = new Map(lines.map(({ id }, index) => [id, index]));
  if (positions.size !== lines.length) throw Error('Duplicate receipt line.');
  const remaining = new Set(scope.itemIds);
  const parts = new Map<string, number>();
  const percent = (amount: number, value: number) =>
    Number((BigInt(amount / quantum) * BigInt(Math.round(value * 100)) + BigInt(5000)) / BigInt(10000)) * quantum;
  const uses = groups.map(group => {
    if (group.items.length !== rule.buy) throw Error('Incomplete offer use.');
    const items = group.items.map(id => {
      const line = positions.get(id);
      if (line === undefined || !remaining.delete(id) || (lines[line].quantity?.total ?? 1) !== 1) {
        throw Error('Expected each qualifying portion exactly once.');
      }
      const price = lines[line].amount;
      native(price);
      parts.set(id, 0);
      return { line, price, id };
    }).sort((a, b) => a.price - b.price || a.line - b.line);
    const count = rule.cheapest ?? items.length;
    const tiedBoundary = count < items.length && items[count - 1].price === items[count].price;
    let reward = items.slice(0, count);
    if (group.rewardItems !== undefined) {
      if (!rewardOnly || group.rewardItems.length !== count || new Set(group.rewardItems).size !== count) {
        throw Error('Confirm exactly the discounted items in this use.');
      }
      const selected = new Set(group.rewardItems);
      const confirmed = items.filter(item => selected.has(item.id));
      // Every strictly cheaper portion is mandatory. At the tied boundary,
      // only the user's stated identity can choose the reward; no price guess.
      if (confirmed.length !== count || confirmed.some((item, index) => item.price !== reward[index].price)) {
        throw Error('The confirmed reward must be among the cheapest items in this use.');
      }
      reward = confirmed;
    } else if (rewardOnly && tiedBoundary) {
      throw Error('Confirm the discounted items for this price tie.');
    }
    const calculated = offerSaving({ ...rule, cap: undefined }, items, percent).amount;
    const saving = group.saving ?? calculated;
    if (saving > calculated) throw Error('The confirmed saving exceeds this use.');
    const targets = rewardOnly ? reward : items;
    const shares = allocateExact(native(saving), targets.map(item => BigInt(item.price)), targets.map(item => item.line));
    targets.forEach(({ id }, i) => parts.set(id, shares[i] * quantum));
    return { items: group.items.slice(), calculated, saving, ...(rewardOnly ? { rewardItems: reward.map(item => item.id) } : {}) };
  });
  const uncapped = uses.reduce((sum, use) => sum + use.calculated, 0);
  const maximum = Math.min(uncapped, rule.cap ?? uncapped);
  const total = printedAmount ?? maximum;
  native(total);
  if (total > maximum || (total !== uncapped && groups.some(group => group.saving === undefined))
      || uses.reduce((sum, use) => sum + use.saving, 0) !== total || remaining.size) {
    throw Error('Confirm each use against the receipt total and cap.');
  }
  return { total, uses, allocation: Object.fromEntries(parts) };
}

type PortionRef = { itemId: string; unit: number };
type PortionPrice = PortionRef & { amount: number };
type ConfirmedPortionUse = { portions: PortionRef[]; rewardPortions?: PortionRef[]; saving?: number };

/** Isolated evidence adapter for quantities. A complete confirmed per-unit
 * price vector must reconcile to each printed line total; selected unit
 * identities are explicit, not guessed from an average or price order.
 * Keep a bounded 200 selected portions, matching the existing candidate. */
export function previewConfirmedPortionUses(lines: readonly Line[], input: Adjustment, currency: Currency,
  prices: readonly PortionPrice[], groups: readonly ConfirmedPortionUse[]) {
  const offer = adjustmentSchema.parse(input);
  if (offer.scope.type !== 'items' || lines.length > 200 || prices.length > 40_000 ||
      groups.length > 200 || groups.some(group => group.portions.length > 200 || (group.rewardPortions?.length ?? 0) > 200)) {
    throw Error('Unsupported portion evidence.');
  }
  const { quantum } = currencyPolicy(currency), scoped = new Set(offer.scope.itemIds);
  const positions = new Map(lines.map((line, position) => [line.id, { line, position }]));
  if (positions.size !== lines.length || scoped.size !== offer.scope.itemIds.length) throw Error('Duplicate receipt line.');
  const key = (ref: PortionRef) => JSON.stringify([ref.itemId, ref.unit]);
  const validAmount = (amount: number) => Number.isSafeInteger(amount) && amount >= 0 && amount <= MAX_FINANCIAL_AMOUNT && amount % quantum === 0;
  const evidence = new Map<string, PortionPrice & { position: number; id: string }>();
  const totals = new Map<string, { count: number; amount: number }>();
  let expectedSelected = 0;
  for (const id of scoped) {
    const source = positions.get(id)?.line;
    const purchased = source?.quantity?.total ?? 1;
    const chosen = offer.scope.portions?.[id] ?? purchased;
    if (!source || !validAmount(source.amount) || !Number.isInteger(purchased) || purchased < 1 || purchased > 200 || chosen > purchased) {
      throw Error('Invalid qualifying quantity or receipt total.');
    }
    expectedSelected += chosen;
  }
  if (expectedSelected > 200) throw Error('Too many confirmed portions.');
  for (const price of prices) {
    const source = positions.get(price.itemId), purchased = source?.line.quantity?.total ?? 1;
    if (!source || !scoped.has(price.itemId) || !Number.isInteger(price.unit) || price.unit < 0 || price.unit >= purchased
        || !validAmount(price.amount) || evidence.has(key(price))) throw Error('Invalid or repeated portion price.');
    evidence.set(key(price), { ...price, position: source.position, id: 'portion-' + source.position + '-' + price.unit });
    const total = totals.get(price.itemId) ?? { count: 0, amount: 0 };
    totals.set(price.itemId, { count: total.count + 1, amount: total.amount + price.amount });
  }
  for (const id of scoped) {
    const source = positions.get(id)!.line, total = totals.get(id);
    if (total?.count !== (source.quantity?.total ?? 1) || total.amount !== source.amount) {
      throw Error('Confirmed unit prices must reconcile to the full receipt line.');
    }
  }
  const selected = new Map<string, NonNullable<ReturnType<typeof evidence.get>>>();
  const counts = new Map<string, number>();
  const uses = groups.map(group => ({
    items: group.portions.map(ref => {
      const price = evidence.get(key(ref));
      if (!price || selected.has(price.id) || selected.size >= 200) throw Error('Confirm each qualifying portion exactly once.');
      selected.set(price.id, price);
      counts.set(ref.itemId, (counts.get(ref.itemId) ?? 0) + 1);
      return price.id;
    }),
    saving: group.saving,
    rewardItems: group.rewardPortions?.map(ref => {
      const price = evidence.get(key(ref));
      if (!price) throw Error('Unknown discounted portion.');
      return price.id;
    }),
  }));
  for (const id of scoped) {
    if (counts.get(id) !== (offer.scope.portions?.[id] ?? positions.get(id)!.line.quantity?.total ?? 1)) {
      throw Error('Confirmed uses must cover the chosen qualifying count.');
    }
  }
  const flattened = [...selected.values()].sort((a,b) => a.position - b.position || a.unit - b.unit);
  const preview = previewConfirmedUses(flattened.map(({id, amount}) => ({id, amount})),
    { ...offer, scope: { type: 'items', itemIds: flattened.map(item => item.id) } }, currency, uses);
  const parts = new Map([...scoped].map(id => [id, 0]));
  for (const price of flattened) parts.set(price.itemId, parts.get(price.itemId)! + preview.allocation[price.id]);
  const ref = (id: string): PortionRef => {
    const price = selected.get(id)!;
    return { itemId: price.itemId, unit: price.unit };
  };
  return {
    total: preview.total,
    allocation: Object.fromEntries(parts),
    portionSavings: flattened.map(({ id }) => ({ ...ref(id), amount: preview.allocation[id] })),
    uses: preview.uses.map(use => ({ portions: use.items.map(ref), calculated: use.calculated, saving: use.saving,
      ...(use.rewardItems ? { rewardPortions: use.rewardItems.map(ref) } : {}) })),
  };
}
