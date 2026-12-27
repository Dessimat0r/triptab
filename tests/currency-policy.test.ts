import assert from 'node:assert/strict';
import test from 'node:test';
import { CURRENCIES, checkCandidateAmount, currencyPolicy, displayDecimals, type Currency } from '../lib/currency-policy';
import { candidateExpenseTotal, expenseTotal, MAX_AMOUNT, NATIVE_SETTLEMENT_RULE, paymentSchema, type Expense } from '../lib/model';
import { formatMoney, formatMoneyAverage, formatMoneyInput } from '../lib/money-format';
import { FINANCIAL_FORMAT, FINANCIAL_FORMAT_HEADER, financialFormatRefusal } from '../lib/financial-format';

function dinner(currency: Currency, amount: number, rate?: number): Expense {
  return { id: 'meal', title: 'Meal', payer: 'a', date: '2026-12-27', time: '20:00', timezone: 'Europe/London',
    currency, tax: 0, tip: 0, discount: 0, adjustmentAllocation: NATIVE_SETTLEMENT_RULE,
    items: [{ id: 'line', name: 'Dinner', amount, members: ['a','b'] }],
    ...(rate ? { fx: { rate, asOf: '2026-12-27', source: 'manual' as const } } : {}) };
}

test('every currency has bounded entry and payment limits with safe aggregation and visible historic fractions', () => {
  for (const { code } of CURRENCIES) {
    const policy = currencyPolicy(code);
    assert.equal(policy.entry, ['VND','IDR','KRW','COP','CLP','ARS'].includes(code) ? 100_000_000_000 : MAX_AMOUNT);
    assert.ok(Number.isSafeInteger(1000 * (policy.entry + policy.payment)));
    assert.equal(displayDecimals(code, 101), 2);
    assert.equal(displayDecimals(code, 100), policy.quantum === 100 ? 0 : 2);
    for (const kind of ['entry','payment'] as const) {
      const limit = policy[kind];
      assert.equal(checkCandidateAmount(code, kind, limit), limit);
      for (const invalid of [0, -1, NaN, 0.1, limit + 1, limit + policy.quantum]) assert.throws(() => checkCandidateAmount(code, kind, invalid));
    }
    assert.equal(candidateExpenseTotal(dinner(code, policy.entry), code), policy.entry);
    assert.throws(() => candidateExpenseTotal(dinner(code, policy.entry + policy.quantum), code));
  }
});

test('wider currency rehearsal checks both sides of FX and leaves format 5 closed', () => {
  const vnd = dinner('VND', 150_000_000);
  const euro = dinner('EUR', 20_000, 27000);
  assert.equal(candidateExpenseTotal(vnd, 'VND'), 150_000_000);
  assert.equal(candidateExpenseTotal(dinner('IDR', 200_000_000, 0.00005), 'GBP'), 10000);
  assert.equal(candidateExpenseTotal(euro, 'VND'), 540_000_000);
  assert.equal(checkCandidateAmount('VND', 'payment', 120_000_000), 120_000_000);
  assert.throws(() => candidateExpenseTotal(dinner('IDR', 200_000_000, 1), 'GBP'));
  assert.throws(() => candidateExpenseTotal(dinner('VND', 150_000_001), 'VND'));
  assert.throws(() => expenseTotal(vnd, 'VND'));
  assert.throws(() => expenseTotal(euro, 'VND'));
  assert.equal(paymentSchema.safeParse({ from: 'a', to: 'b', id: 'p', date: '2026-12-27', amount: 120_000_000 }).success, false);
  assert.equal(FINANCIAL_FORMAT, 5);
  for (const format of [3,4,6]) {
    const request = new Request('https://local.test', { headers: { [FINANCIAL_FORMAT_HEADER]: String(format) } });
    assert.equal(financialFormatRefusal(request)?.status, 426);
  }
});

test('whole-unit editor text and derived averages keep historic monetary fractions exact', () => {
  assert.equal(formatMoneyInput(70000, 'JPY'), '700');
  assert.equal(formatMoneyInput(0, 'VND'), '0');
  assert.equal(formatMoneyInput(70001, 'JPY'), '700.01');
  assert.equal(formatMoneyInput(70000, 'GBP'), '700.00');
  assert.equal(formatMoneyInput(123, null), '1.23');
  assert.equal(formatMoneyAverage(70000, 6, 'JPY'), formatMoney(11700, 'JPY'));
  assert.equal(formatMoneyAverage(701, 2, 'GBP'), formatMoney(351, 'GBP'));
  assert.equal(formatMoneyAverage(0, 0, 'JPY'), formatMoney(0, 'JPY'));
  assert.notEqual(formatMoney(70001, 'JPY'), formatMoney(70000, 'JPY'));
});
