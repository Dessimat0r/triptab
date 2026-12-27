import { MAX_AMOUNT_HUNDREDTHS } from './amount-text';
import { formatMoney } from './money-format';
import { currencyQuantum } from './model';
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

/** Keep the full debt separate from the next independently confirmed payment. */
export function settlementPlan(amount: number, currency: string) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount % currencyQuantum(currency)) return null;
  return {
    next: Math.min(amount, MAX_AMOUNT_HUNDREDTHS),
    fullPayments: Math.floor(amount / MAX_AMOUNT_HUNDREDTHS),
    remainder: amount % MAX_AMOUNT_HUNDREDTHS,
  };
}

export function settlementPlanText(amount: number, currency: string): string {
  const plan = settlementPlan(amount, currency);
  if (!plan) return t('This historical balance needs review before payment.');
  if (amount <= MAX_AMOUNT_HUNDREDTHS) return '';
  const max = maxAmountText(currency);
  const parts = plan.fullPayments === 1 ? max : plan.fullPayments + ' × ' + max;
  return t('Suggested payments: {parts}. Record each separately.', {
    parts: parts + (plan.remainder ? ' + ' + formatMoney(plan.remainder, currency) : ''),
  });
}

/** Shown beside an amount that replaced over-limit text but is not yet a complete amount. */
export function amountUnfinishedMessage(): string {
  return t('This amount is not finished, so the earlier amount cannot be saved in its place. Enter a complete amount to continue.');
}
