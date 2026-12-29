import { LEGACY_AMOUNT_LIMIT, currencyAmountLimit } from './currency-policy';

/**
 * The most one recorded amount may be, in hundredths (1,000,000 whole units).
 * The server, the ledger schema and the offline page enforce the same number;
 * tests/amount-limit-sources.test.ts fails if any copy drifts.
 */
export const MAX_AMOUNT_HUNDREDTHS = LEGACY_AMOUNT_LIMIT;

/**
 * Money typed as text, in exact hundredths. One "." or "," is the decimal
 * separator, so "12,50" and "12.50" are both 1250. Anything else (grouping
 * separators, signs, a third decimal) is rejected rather than reinterpreted:
 * "1,234.56" must never silently become another amount. `null` means
 * rejected; "" and a bare separator are unfinished input. An amount above
 * the limit is also `null` here: use `amountTextProblem` to tell the person
 * which of the two it was instead of discarding what they typed.
 */
export function parseAmountText(text: string, currency?: string | null, kind: 'entry' | 'payment' = 'entry'): { text: string; hundredths: number | undefined } | null {
  const s = text.trim().replace(",", ".");
  if (!/^\d*(\.\d{0,2})?$/.test(s)) return null;
  if (!s || s === ".") return { text: s, hundredths: undefined };
  const n = Math.round(Number(s) * 100);
  return Number.isSafeInteger(n) && n <= currencyAmountLimit(currency, kind) ? { text: s, hundredths: n } : null;
}

/**
 * Why typed text is not an amount: `limit` for well-formed digits above the
 * maximum (compared exactly, so a 400-digit paste cannot overflow into a
 * smaller number), `format` for anything else unreadable, or null.
 */
export function amountTextProblem(text: string, currency?: string | null, kind: 'entry' | 'payment' = 'entry'): "limit" | "format" | null {
  const s = text.trim().replace(",", ".");
  if (!/^\d*(\.\d{0,2})?$/.test(s)) return "format";
  if (parseAmountText(text, currency, kind)) return null;
  const [whole, fraction = ""] = s.split(".");
  return BigInt(whole || "0") * BigInt(100) + BigInt(fraction.padEnd(2, "0") || "0") > BigInt(currencyAmountLimit(currency, kind)) ? "limit" : "format";
}

/** Whole units the limit allows, as plain digits for messages. */
export const MAX_AMOUNT_UNITS = MAX_AMOUNT_HUNDREDTHS / 100;
