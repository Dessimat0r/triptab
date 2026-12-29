import { amountTextProblem, parseAmountText } from './amount-text';

/** A selected line/person must have an explicit, valid number. Zero is
 * permitted when typed, but missing, malformed or excessive text is not zero. */
export function explicitAdjustmentAmounts(ids: readonly string[], fields: Readonly<Record<string, string>>, currency?: string | null) {
  const amounts: Record<string, number> = {};
  let problem: 'limit' | 'unfinished' | null = null;
  for (const id of ids) {
    const text = Object.hasOwn(fields, id) ? fields[id] : '';
    const value = parseAmountText(text, currency)?.hundredths;
    if (value === undefined) {
      if (amountTextProblem(text, currency) === 'limit') problem = 'limit';
      else if (!problem) problem = 'unfinished';
    } else Object.defineProperty(amounts, id, { value, enumerable: true, writable: true, configurable: true });
  }
  return { amounts: problem ? undefined : amounts, problem };
}

/** Preserve the editor's raw count separately. Invalid nonempty text must
 * never silently fall back to one purchased/qualifying portion. */
export function parseOfferPortionCount(raw: string, maximum = 200): number | undefined {
  const text = raw.trim();
  if (!/^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(text)) return undefined;
  const value = Number(text);
  return Number.isSafeInteger(value) && value >= 1 && value <= maximum ? value : undefined;
}
