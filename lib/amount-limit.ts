import { MAX_AMOUNT_HUNDREDTHS } from './amount-text';
import { formatMoney } from './money-format';
import { t } from './ui-language';

/** The largest single amount, written in the currency it is being entered in. */
export function maxAmountText(currency: string): string {
  try { return formatMoney(MAX_AMOUNT_HUNDREDTHS, currency); }
  catch { return `${(MAX_AMOUNT_HUNDREDTHS / 100).toLocaleString('en-GB')} ${currency}`; }
}

/** Shown beside an amount that is above the limit. Nothing typed is changed. */
export function amountLimitMessage(currency: string): string {
  return t('Too large to record. The most TripTab can record in one amount is {max}. Your entry has not been changed.', { max: maxAmountText(currency) });
}

/** Shown beside a suggested transfer that cannot be recorded as one payment. */
export function settlementLimitMessage(currency: string): string {
  return t('This transfer is above the {max} limit for one recorded payment, so it cannot be recorded as a single payment yet. The amount owed is shown in full and has not been reduced.', { max: maxAmountText(currency) });
}

/** Shown beside an amount that replaced over-limit text but is not yet a complete amount. */
export function amountUnfinishedMessage(): string {
  return t('This amount is not finished, so the earlier amount cannot be saved in its place. Enter a complete amount to continue.');
}
