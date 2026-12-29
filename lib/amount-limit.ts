import { currencyAmountLimit } from './currency-policy';
import { formatMoney } from './money-format';
import { currencyQuantum, MAX_TRIP_PAYMENTS } from './model';
import { t } from './ui-language';

/** The largest single amount, written in the currency it is being entered in. */
export function maxAmountText(currency: string): string {
  const limit = currencyAmountLimit(currency);
  try { return formatMoney(limit, currency); }
  catch { return `${(limit / 100).toLocaleString('en-GB')} ${currency}`; }
}

/** Shown beside an amount that is above the limit. Nothing typed is changed. */
export function amountLimitMessage(currency: string): string {
  return t('Too large to record. The most TripTab can record in one amount is {max}. Your entry has not been changed.', { max: maxAmountText(currency) });
}

/** Keep the full debt separate from the next independently confirmed payment. */
export function settlementPlan(amount: number, currency: string) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount % currencyQuantum(currency)) return null;
  const limit = currencyAmountLimit(currency, 'payment');
  return {
    next: Math.min(amount, limit),
    fullPayments: Math.floor(amount / limit),
    remainder: amount % limit,
  };
}

export function paymentCapacityNotice(recorded: number, transfers: readonly { amount: number }[], currency?: string) {
  const remaining = MAX_TRIP_PAYMENTS - recorded;
  if (remaining <= 0) return t('You have reached the payment limit. You can still review existing payments.');
  const limit = currencyAmountLimit(currency, 'payment');
  const required = transfers.reduce((sum, { amount }) => sum + Math.ceil(amount / limit), 0);
  return required > remaining
    ? t('Remaining payment slots: {count}. You cannot record all the suggested transfers. Check the balance after each payment.', { count: remaining })
    : '';
}

export function settlementPlanText(amount: number, currency: string, recorded = 0): string {
  const remaining = MAX_TRIP_PAYMENTS - recorded;
  if (remaining <= 0) return '';
  const plan = settlementPlan(amount, currency);
  if (!plan) return t('This historical balance needs review before payment.');
  const limit = currencyAmountLimit(currency, 'payment');
  if (amount <= limit) return '';
  const max = maxAmountText(currency);
  if (amount > remaining * limit) return t('Next payment: {max}. Check the remaining balance before paying more.', { max });
  const parts = plan.fullPayments === 1 ? max : plan.fullPayments + ' × ' + max;
  return t('Suggested payments: {parts}. Record each separately.', {
    parts: parts + (plan.remainder ? ' + ' + formatMoney(plan.remainder, currency) : ''),
  });
}

/** Shown beside an amount that replaced over-limit text but is not yet a complete amount. */
export function amountUnfinishedMessage(): string {
  return t('This amount is not finished, so the earlier amount cannot be saved in its place. Enter a complete amount to continue.');
}
