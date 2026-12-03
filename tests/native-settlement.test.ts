import assert from 'node:assert/strict';
import test from 'node:test';
import { previewAdjustment } from '../lib/adjustment-preview';
import { FINANCIAL_FORMAT, FINANCIAL_FORMAT_HEADER, financialFormatRefusal } from '../lib/financial-format';
import { previewImport } from '../lib/import-ledger';
import { settlementImpact } from '../lib/settlement-impact';
import {
  NATIVE_SETTLEMENT_RULE, balances, convertAmount, expenseShares, expenseTotal, prepareCalculationRules, settlements, shares, validateLedger,
  type Adjustment, type Expense, type Trip,
} from '../lib/model';

const members = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }];
const base: Expense = {
  id: 'e', title: 'Lunch', date: '2026-08-15', time: '12:00', timezone: 'Europe/London',
  currency: 'JPY', payer: 'b', tax: 0, tip: 0, discount: 0,
  items: [{ id: 'food', name: 'Lunch', amount: 10000, members: ['a'] }],
};
const charge: Adjustment = { id: 'charge', kind: 'charge', amount: 100, scope: { type: 'receipt' }, memberSplit: { mode: 'equal', memberIds: ['a', 'b'] } };
const holiday = (expenses: Expense[]): Trip => ({
  id: 'holiday', name: 'Tokyo', currency: 'JPY', members, expenses, drafts: [], payments: [],
});

test('rounds a foreign half-unit tie once without changing the saved legacy result', () => {
  const legacy: Expense = {
    ...base, currency: 'GBP', items: [{ ...base.items[0], amount: 1250, members: ['a', 'b'] }],
    fx: { rate: 140.04, asOf: base.date, source: 'manual' }, adjustmentAllocation: 'native-minor-units',
  };
  assert.equal(expenseTotal(legacy, 'JPY'), 175000);
  const saved = validateLedger({ trips: [holiday([legacy])] }).trips[0];
  assert.equal(saved.expenses[0].adjustmentAllocation, NATIVE_SETTLEMENT_RULE);
  assert.equal(expenseTotal(saved.expenses[0], 'JPY'), 175100);
  const parts = expenseShares(saved.expenses[0], members, 'JPY');
  assert.equal(parts.reduce((sum, n) => sum + n, 0), 175100);
  assert.ok(parts.every(n => n % 100 === 0));
  assert.equal(convertAmount(1, 49.99999999999999, 100), 0, 'the exact half boundary is not rounded twice');
  assert.equal(convertAmount(1, 50, 100), 100);
  const original = { trips: [holiday([legacy])] };
  const change = { ...legacy, items: [{ ...legacy.items[0], amount: 3750 }] };
  const updated = validateLedger({ trips: [holiday([change])] }, { previous: original }).trips[0];
  assert.equal(updated.expenses[0].adjustmentAllocation, NATIVE_SETTLEMENT_RULE);
  assert.equal(expenseTotal(updated.expenses[0], 'JPY'), 525200);
});

test('preserves exact settled history on rename or import while new adjustment shares are whole', () => {
  const legacy: Expense = { ...base, adjustments: [charge], adjustmentAllocation: 'receipt-offers' };
  const original = { trips: [holiday([legacy])] };
  assert.deepEqual(expenseShares(legacy, members, 'JPY'), [10050, 50]);
  const renamed = validateLedger({ trips: [holiday([{ ...legacy, title: 'Cover charge' }])] }, { previous: original }).trips[0];
  assert.equal(renamed.expenses[0].adjustmentAllocation, 'receipt-offers');
  assert.deepEqual(balances(renamed), [-10050, 10050]);

  const saved = validateLedger(original).trips[0];
  assert.deepEqual(expenseShares(saved.expenses[0], members, 'JPY'), [10100, 0]);
  assert.deepEqual(previewAdjustment(base, members, charge, undefined, 'JPY').outcome, {
    total: 10100, changes: [{ id: 'a', change: 100 }],
  });
  const [suggestion] = settlements(saved);
  assert.deepEqual(suggestion, { from: 'a', to: 'b', amount: 10100 });
  const paid = validateLedger({ trips: [{ ...saved, payments: [{ ...suggestion, id: 'paid', date: base.date }] }] }, { previous: { trips: [saved] } }).trips[0];
  assert.deepEqual(balances(paid), [0, 0]);
  assert.deepEqual(balances(validateLedger({ trips: [{ ...paid, payments: [] }] }, { previous: { trips: [paid] } }).trips[0]), [-10100, 10100]);

  const [copy] = previewImport(JSON.stringify({ schemaVersion: 1, amountScale: 100, data: { trips: [{
    ...saved, expenses: [legacy, { ...saved.expenses[0], id: 'v2' }],
  }] } }), 'trip.json').trips;
  assert.deepEqual(copy.expenses.map(value => value.adjustmentAllocation), ['receipt-offers', NATIVE_SETTLEMENT_RULE]);
  assert.deepEqual(copy.expenses.map(value => expenseShares(value, members, 'JPY')),
    [expenseShares(legacy, members, 'JPY'), expenseShares({ ...saved.expenses[0], id: 'v2' }, members, 'JPY')]);
});

test('explicit receipt weights stay fractional for conversion to a cent currency', () => {
  const entry: Expense = { ...base, adjustments: [charge], adjustmentAllocation: NATIVE_SETTLEMENT_RULE,
    fx: { rate: 0.67, asOf: base.date, source: 'manual' } };
  assert.deepEqual(shares(entry, members), [10050, 50]);
  assert.deepEqual(expenseShares(entry, members, 'GBP'), [6734, 33]);
  const alreadyWhole: Expense = { ...base, adjustmentAllocation: NATIVE_SETTLEMENT_RULE,
    adjustments: [{ ...charge, memberSplit: { mode: 'equal', memberIds: ['b'] } }] };
  assert.deepEqual(expenseShares(alreadyWhole, members, 'JPY'), [10000, 100]);
});

test('preview, save and revision impact agree for descriptive and money edits of a legacy receipt', () => {
  const old: Expense = { ...base, currency: 'GBP', items: [{ ...base.items[0], amount: 1250 }],
    fx: { rate: 140.04, asOf: base.date, source: 'manual' }, adjustmentAllocation: 'native-minor-units',
    memberWeights: { a: 2 } };
  const trip: Trip = { ...holiday([old]), payments: [{ id: 'old-payment', from: 'a', to: 'b', amount: 175000, date: base.date }] };
  const rename = { ...old, title: 'Lunch at the station', adjustmentAllocation: NATIVE_SETTLEMENT_RULE, memberWeights: {} };
  const renamedPreview = prepareCalculationRules({ ...rename }, members, 'JPY', { previous: old });
  assert.equal(renamedPreview.adjustmentAllocation, 'native-minor-units');
  assert.deepEqual(renamedPreview.memberWeights, { a: 2 });
  assert.equal(expenseTotal(renamedPreview, 'JPY'), 175000);
  assert.deepEqual(settlementImpact(trip, { replace: rename }).changes, []);
  const renamed = validateLedger({ trips: [{ ...trip, expenses: [rename] }] }, { previous: { trips: [trip] } }).trips[0];
  assert.deepEqual(balances(renamed), [0, 0]);

  const edited = { ...old, bankAmount: undefined, items: [{ ...old.items[0], amount: 3750 }] };
  const editedPreview = prepareCalculationRules({ ...edited }, members, 'JPY', { previous: old });
  assert.equal(editedPreview.adjustmentAllocation, NATIVE_SETTLEMENT_RULE);
  assert.equal(editedPreview.memberWeights, undefined);
  assert.equal(expenseTotal(editedPreview, 'JPY'), 525200);
  const editedSaved = validateLedger({ trips: [{ ...trip, expenses: [edited] }] }, { previous: { trips: [trip] } }).trips[0];
  assert.deepEqual(settlementImpact(trip, { replace: edited }).after, settlements(editedSaved));
  assert.deepEqual(settlements(editedSaved), [{ from: 'a', to: 'b', amount: 350200 }]);
  assert.deepEqual(editedSaved.payments, renamed.payments);
});

test('changing an adjustment label and taking ownership never resplits the posted amount', () => {
  const legacy: Expense = { ...base, adjustments: [{ ...charge, source: 'receipt', sourceLineIndex: 1 }], adjustmentAllocation: 'receipt-offers' };
  const rename: Expense = { ...legacy, adjustments: [{ ...legacy.adjustments![0], label: 'Service charge' }] };
  const original = { trips: [holiday([legacy])] };
  const result = validateLedger({ trips: [holiday([rename])] }, { previous: original, claimEditedProposals: true }).trips[0].expenses[0];
  assert.equal(result.adjustments![0].source, 'user');
  assert.equal(result.adjustments![0].sourceLineIndex, 1);
  assert.equal(result.adjustmentAllocation, 'receipt-offers');
  assert.deepEqual(expenseShares(result, members, 'JPY'), [10050, 50]);
  assert.deepEqual(previewAdjustment(legacy, members, rename.adjustments![0], charge.id, 'JPY', legacy).outcome, {
    total: 10100, changes: [{ id: 'a', change: 50 }, { id: 'b', change: 50 }],
  });
});

test('financial format 3 cannot read or write a ledger saved by the newer client', () => {
  const request = (declared: string) => new Request('https://triptab.test/api/ledger', { headers: { [FINANCIAL_FORMAT_HEADER]: declared } });
  assert.equal(FINANCIAL_FORMAT, 4);
  assert.equal(financialFormatRefusal(request('3'))?.status, 426);
  assert.equal(financialFormatRefusal(request(String(FINANCIAL_FORMAT))), null);
});
