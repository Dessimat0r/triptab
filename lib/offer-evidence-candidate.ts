// Isolated rehearsal only. No format-5 reader or writer imports this module.
import { adjustmentSchema, type Adjustment } from './adjustments';
import { currencyPolicy, type Currency } from './currency-policy';
import { allocateExact } from './model';
import { offerSaving } from './offer-rules';

type Line = { id: string; amount: number; quantity?: { total: number } };
type ConfirmedUse = { items: string[]; saving?: number };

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
    if (!Number.isSafeInteger(amount) || amount < 0 || amount > 100_000_000 || amount % quantum) {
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
    if (rewardOnly && count < items.length && items[count - 1].price === items[count].price) {
      throw Error('Confirm the discounted items for this price tie.');
    }
    const calculated = offerSaving({ ...rule, cap: undefined }, items, percent).amount;
    const saving = group.saving ?? calculated;
    if (saving > calculated) throw Error('The confirmed saving exceeds this use.');
    const targets = rewardOnly ? items.slice(0, count) : items;
    const shares = allocateExact(native(saving), targets.map(item => BigInt(item.price)), targets.map(item => item.line));
    targets.forEach(({ id }, i) => parts.set(id, shares[i] * quantum));
    return { items: group.items.slice(), calculated, saving };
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
