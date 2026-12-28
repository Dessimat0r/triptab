import { amountTextProblem, parseAmountText } from './amount-text';

/** A selected line/person must have an explicit, valid number. Zero is
 * permitted when typed, but missing, malformed or excessive text is not zero. */
export function explicitAdjustmentAmounts(ids: readonly string[], fields: Readonly<Record<string, string>>) {
  const amounts: Record<string, number> = {};
  let problem: 'limit' | 'unfinished' | null = null;
  for (const id of ids) {
    const text = Object.hasOwn(fields, id) ? fields[id] : '';
    const value = parseAmountText(text)?.hundredths;
    if (value === undefined) {
      if (amountTextProblem(text) === 'limit') problem = 'limit';
      else if (!problem) problem = 'unfinished';
    } else Object.defineProperty(amounts, id, { value, enumerable: true, writable: true, configurable: true });
  }
  return { amounts: problem ? undefined : amounts, problem };
}
