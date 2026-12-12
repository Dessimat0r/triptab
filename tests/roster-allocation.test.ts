import assert from 'node:assert/strict';
import test from 'node:test';
import { balances, settlements, travellerFinancialPreview, validateLedger, type Expense, type Trip } from '../lib/model';

const members = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }];
const newcomer = { id: 'c', name: 'Carol' };
const meal: Expense = {
  id: 'e1', title: 'Meal', currency: 'GBP', date: '2026-11-21', time: '12:00', timezone: 'Europe/London',
  items: [{ id: 'food', name: 'Food', amount: 1001, members: ['a', 'b'] }],
  payer: 'b', tax: 0, discount: 0, tip: 0, adjustmentAllocation: 'native-minor-units',
};
function settled(...expenses: Expense[]): Trip {
  const trip: Trip = { id: 'trip', name: 'Weekend', currency: 'GBP', members, expenses, drafts: [], payments: [] };
  trip.payments = settlements(trip).map((payment, i) => ({ ...payment, id: String(i), date: meal.date }));
  assert.deepEqual(balances(trip), [0, 0]);
  return trip;
}
function changeRoster(prior: Trip, changes: Partial<Trip> = {}) {
  const next = { ...prior, members: [...prior.members, newcomer], ...changes };
  return validateLedger({ trips: [next] }, { previous: { trips: [prior] } }).trips[0];
}

test('adding a traveller cannot reopen an untouched receipt or bypass the check with a rename', () => {
  const trip = settled(meal);
  assert.equal(trip.payments[0].amount, 500);
  assert.throws(() => changeRoster(trip), /redistribute.*Meal/);
  assert.throws(() => changeRoster(trip, { expenses: [{ ...meal, title: 'Lunch' }] }), /redistribute.*Meal/);
  assert.deepEqual(balances(trip), [0, 0]);
});

test('legacy all-traveller tips cannot silently charge a newcomer', () => {
  const trip = settled({ ...meal, adjustmentAllocation: undefined, tip: 3000, items: [{ ...meal.items[0], amount: 0 }] });
  assert.equal(trip.payments[0].amount, 1500);
  assert.throws(() => changeRoster(trip), /redistribute.*Meal/);
});

test('counterbalancing shifts on separate receipts still require review', () => {
  const trip = settled(meal, { ...meal, id: 'e2' });
  assert.deepEqual(balances({ ...trip, members: [...members, newcomer] }), [0, 0, 0]);
  assert.throws(() => changeRoster(trip), /redistribute/);
});

test('roster edits with unchanged amounts and explicit split edits remain available', () => {
  const exact = { ...meal, items: [{ ...meal.items[0], amount: 1000 }] };
  const trip = settled(exact);
  const added = changeRoster(trip);
  assert.deepEqual(balances(added), [0, 0, 0]);
  assert.deepEqual(added.expenses, trip.expenses);
  assert.deepEqual(balances(changeRoster(added, { members: [...members].reverse() })), [0, 0]);
  assert.deepEqual(balances(changeRoster(settled(meal), { expenses: [exact] })), [0, 0, 0]);
});

test('invitation preview counts adjustment-only participation once for both split modes', () => {
  const trip = settled({
    ...meal, adjustmentAllocation: 'receipt-offers', items: [{ ...meal.items[0], members: ['b'] }],
    adjustments: [
      { id: 'one', kind: 'charge', amount: 100, scope: { type: 'receipt' }, memberSplit: { mode: 'equal', memberIds: ['a'] } },
      { id: 'two', kind: 'charge', amount: 200, scope: { type: 'receipt' }, memberSplit: { mode: 'exact', amounts: { a: 200 } } },
    ],
  });
  for (const adjustments of [trip.expenses[0].adjustments!, ...trip.expenses[0].adjustments!.map(value => [value])]) {
    const preview = travellerFinancialPreview({ ...trip, expenses: [{ ...trip.expenses[0], adjustments }] }, 'a');
    assert.ok(preview.available);
    assert.equal(preview.expenseCount, 1);
    assert.equal(preview.costShare, adjustments.reduce((sum, entry) => sum + entry.amount!, 0));
  }
});
