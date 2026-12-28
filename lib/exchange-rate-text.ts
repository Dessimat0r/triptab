/** Editing a rate is different from editing money: fraction precision is not
 * restricted to two decimals. Keep the existing input bounds, accept either
 * decimal separator and the scientific notation used by small stored rates. */
export function parseExchangeRateText(raw: string): number | undefined {
  const value = raw.trim().replace(',', '.');
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return undefined;
  const rate = Number(value);
  return Number.isFinite(rate) && rate >= 0.00000001 && rate <= 100000000 ? rate : undefined;
}
