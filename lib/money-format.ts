import { currencyQuantum, displayDecimals } from './currency-policy';
import { getUiLocale } from './ui-language';
const currencyFormatters = new Map<string, Intl.NumberFormat>();

/** Format stored minor units consistently without retaining unbounded currencies. */
export function formatMoney(amount: number, currency: string): string {
  const digits = displayDecimals(currency, amount);
  const locale = getUiLocale();
  const key=`${locale}:${currency}:${digits}`;
  let formatter = currencyFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, {
      style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits,
    });
    if (currencyFormatters.size >= 64) currencyFormatters.clear();
    currencyFormatters.set(key, formatter);
  }
  return formatter.format(amount / 100);
}

/** Editable text uses the stored amount without hiding any legacy fraction. */
export function formatMoneyInput(amount: number, currency?: string | null): string {
  return (amount / 100).toFixed(displayDecimals(currency ?? '', amount));
}

/** Derived averages are estimates; display at the currency quantum, not fractional yen.
 * Never use this to display a posted balance, receipt amount or share. */
export function formatMoneyAverage(total: number, count: number, currency: string): string {
  const quantum = currencyQuantum(currency);
  return formatMoney(count > 0 ? Math.round(total / count / quantum) * quantum : 0, currency);
}
