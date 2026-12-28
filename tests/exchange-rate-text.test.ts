import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExchangeRateText } from '../lib/exchange-rate-text';

test('manual rate accepts precise positive bounded decimals without changing the financial calculation', () => {
  for (const [raw, expected] of [['0,75234567', 0.75234567], ['.85', 0.85], ['1e-8', 0.00000001], ['100000000', 100000000], [' 1.00001 ', 1.00001]] as const) assert.equal(parseExchangeRateText(raw), expected);
  for (const raw of ['', '.', '0,', '1.', '0', '1e-', '-1', 'Infinity', '1e999', '0.000000001', '100000001', '1,2.3', '0x10']) assert.equal(parseExchangeRateText(raw), undefined);
});
