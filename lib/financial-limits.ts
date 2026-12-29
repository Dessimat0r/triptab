import { wideFinancialFormat } from './financial-format';

export const LEGACY_AMOUNT_LIMIT = 100_000_000;
export const WIDE_AMOUNT_LIMIT = 100_000_000_000;
export const MAX_FINANCIAL_AMOUNT = wideFinancialFormat ? WIDE_AMOUNT_LIMIT : LEGACY_AMOUNT_LIMIT;
