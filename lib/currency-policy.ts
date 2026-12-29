import { LEGACY_AMOUNT_LIMIT, MAX_FINANCIAL_AMOUNT, WIDE_AMOUNT_LIMIT } from './financial-limits';
import { wideFinancialFormat } from './financial-format';

export const CURRENCIES = [
  { code: 'GBP', name: 'British pound' },
  { code: 'EUR', name: 'Euro' },
  { code: 'CHF', name: 'Swiss franc' },
  { code: 'CZK', name: 'Czech koruna' },
  { code: 'DKK', name: 'Danish krone' },
  { code: 'HUF', name: 'Hungarian forint' },
  { code: 'ISK', name: 'Icelandic króna' },
  { code: 'NOK', name: 'Norwegian krone' },
  { code: 'PLN', name: 'Polish złoty' },
  { code: 'RON', name: 'Romanian leu' },
  { code: 'SEK', name: 'Swedish krona' },
  { code: 'TRY', name: 'Turkish lira' },
  { code: 'ALL', name: 'Albanian lek' },
  { code: 'BAM', name: 'Bosnia and Herzegovina convertible mark' },
  { code: 'MKD', name: 'Macedonian denar' },
  { code: 'MDL', name: 'Moldovan leu' },
  { code: 'RSD', name: 'Serbian dinar' },
  { code: 'UAH', name: 'Ukrainian hryvnia' },
  { code: 'GEL', name: 'Georgian lari' },
  { code: 'AMD', name: 'Armenian dram' },
  { code: 'AZN', name: 'Azerbaijani manat' },
  { code: 'BGN', name: 'Bulgarian lev (legacy receipts)' },
  { code: 'USD', name: 'US dollar' },
  { code: 'AUD', name: 'Australian dollar' },
  { code: 'CAD', name: 'Canadian dollar' },
  { code: 'NZD', name: 'New Zealand dollar' },
  { code: 'JPY', name: 'Japanese yen' },
  { code: 'CNY', name: 'Chinese yuan' },
  { code: 'HKD', name: 'Hong Kong dollar' },
  { code: 'SGD', name: 'Singapore dollar' },
  { code: 'KRW', name: 'South Korean won' },
  { code: 'TWD', name: 'New Taiwan dollar' },
  { code: 'THB', name: 'Thai baht' },
  { code: 'VND', name: 'Vietnamese đồng' },
  { code: 'IDR', name: 'Indonesian rupiah' },
  { code: 'MYR', name: 'Malaysian ringgit' },
  { code: 'PHP', name: 'Philippine peso' },
  { code: 'INR', name: 'Indian rupee' },
  { code: 'LKR', name: 'Sri Lankan rupee' },
  { code: 'AED', name: 'UAE dirham' },
  { code: 'ILS', name: 'Israeli new shekel' },
  { code: 'EGP', name: 'Egyptian pound' },
  { code: 'MAD', name: 'Moroccan dirham' },
  { code: 'ZAR', name: 'South African rand' },
  { code: 'KES', name: 'Kenyan shilling' },
  { code: 'MXN', name: 'Mexican peso' },
  { code: 'BRL', name: 'Brazilian real' },
  { code: 'ARS', name: 'Argentine peso' },
  { code: 'CLP', name: 'Chilean peso' },
  { code: 'COP', name: 'Colombian peso' },
  { code: 'PEN', name: 'Peruvian sol' },
] as const;

export type Currency = typeof CURRENCIES[number]['code'];

// All values remain hundredths. The expanded table is selected by build format.
const nativeUnits = new Set(['ISK', 'JPY', 'KRW', 'VND', 'CLP']);
const wider = new Set(['VND', 'IDR', 'KRW', 'COP', 'CLP', 'ARS']);
const policies = new Map(CURRENCIES.map(({ code }) => {
  const quantum = nativeUnits.has(code) ? 100 : 1;
  const limit = wider.has(code) ? WIDE_AMOUNT_LIMIT : LEGACY_AMOUNT_LIMIT;
  return [code, Object.freeze({ quantum, decimals: quantum === 100 ? 0 : 2, entry: limit, payment: limit })];
}));

export function currencyPolicy(currency: Currency) {
  const policy = policies.get(currency);
  if (!policy) throw new Error('Unsupported currency');
  return policy;
}

export function currencyQuantum(currency: string) {
  return policies.get(currency as Currency)?.quantum ?? 1;
}

export function displayDecimals(currency: string, amount: number) {
  // Historical fractional values must remain visible.
  return amount % 100 === 0 ? policies.get(currency as Currency)?.decimals ?? 2 : 2;
}

export function checkCandidateAmount(currency: Currency, kind: 'entry' | 'payment', amount: number) {
  const policy = currencyPolicy(currency);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > policy[kind] || amount % policy.quantum) {
    throw new Error('Amount is outside the proposed currency limits.');
  }
  return amount;
}

export function currencyAmountLimit(currency: string | null | undefined, kind: 'entry' | 'payment' = 'entry') {
  if (!wideFinancialFormat) return LEGACY_AMOUNT_LIMIT;
  return currency ? policies.get(currency as Currency)?.[kind] ?? LEGACY_AMOUNT_LIMIT : MAX_FINANCIAL_AMOUNT;
}
