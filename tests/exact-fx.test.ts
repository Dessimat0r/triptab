import test from 'node:test';
import assert from 'node:assert/strict';
import { EXACT_FX_RULE, canReviewExactFx, expenseShares, expenseTotal, validateLedger,
  type Expense, type Trip } from '../lib/model';
import { previewImport } from '../lib/import-ledger';
import { createReceiptFlowWorker, type ReceiptFlowSnapshot } from './helpers/receipt-flow-worker';

const members = [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }];
const meal: Expense = {
  id: 'e', date: '2026-11-30', time: '12:00', timezone: 'Europe/London', title: 'Lunch',
  currency: 'GBP', fx: { source: 'manual', rate: 200, asOf: '2026-11-30' }, payer: 'bob',
  items: [{ id: 'item', amount: 1001, name: 'Lunch', members: ['alice', 'bob'] }],
  adjustmentAllocation: 'native-settlement-v2', tax: 0, tip: 0, discount: 0,
  adjustments: [{ id: 'extra', kind: 'charge', amount: 100, scope: { type: 'receipt' },
    memberSplit: { mode: 'equal', memberIds: ['alice'] } }],
};
const bill = (expense: Expense): Trip => ({ id: 'trip', kind: 'bill', name: 'Table', members,
  expenses: [expense], drafts: [], payments: [], currency: 'JPY' });
const reviewed = (trip: Trip): Trip => ({ ...trip, expenses: trip.expenses.map((e, i) => i ? e : { ...e, adjustmentAllocation: EXACT_FX_RULE }) });
const save = (prior: Trip, next: Trip) => validateLedger({ trips: [next] }, { previous: { trips: [prior] }, source: 'web' }).trips[0];

test('FX: only the reviewed posted expense changes; repeat, rename and import retain its rule', () => {
  const before = { ...bill(meal), expenses: [meal, { ...meal, id: 'other' }] };
  assert.deepEqual(expenseShares(meal, members, 'JPY'), [120200, 100000]);
  assert.ok(canReviewExactFx(meal, 'JPY'));
  const next = save(before, reviewed(before));
  assert.deepEqual(expenseShares(next.expenses[0], members, 'JPY'), [120100, 100100]);
  assert.deepEqual(next, reviewed(before));
  assert.equal(canReviewExactFx(next.expenses[0], 'JPY'), false);
  assert.deepEqual(save(next, next), next);
  const changed = structuredClone(next);
  changed.expenses[0].title = 'Meal';
  changed.expenses[0].adjustmentAllocation = 'native-minor-units';
  assert.equal(save(next, changed).expenses[0].adjustmentAllocation, EXACT_FX_RULE);
  const imported = previewImport(JSON.stringify({ schemaVersion: 1, amountScale: 100, data: { trips: [next] } }), 'bill.json');
  assert.deepEqual(imported.trips[0].expenses, next.expenses);
});

test('FX: a split penny is shared before conversion, including percentage splits and bank overrides', () => {
  const receipt: Expense = { ...meal, currency: 'EUR', adjustmentAllocation: 'receipt-offers',
    fx: { source: 'reference', rate: 2, asOf: meal.date },
    items: [{ ...meal.items[0], amount: 1000, members: ['alice'] }],
    adjustments: [{ ...meal.adjustments![0], amount: 1, memberSplit: { mode: 'equal', memberIds: ['alice', 'bob'] } }] };
  const prior: Trip = { ...bill(receipt), currency: 'GBP' };
  assert.deepEqual(expenseShares(receipt, members, 'GBP'), [2002, 0]);
  const exact = save(prior, reviewed(prior)).expenses[0];
  assert.deepEqual(expenseShares(exact, members, 'GBP'), [2001, 1]);
  assert.deepEqual(expenseShares({ ...exact, percentages: { alice: 75, bob: 25 } }, members, 'GBP'), [1501, 501]);
  assert.deepEqual(expenseShares({ ...exact, bankAmount: 4004 }, members, 'GBP'), [4002, 2]);
  const discount: Expense = { ...exact, percentages: { alice: 75, bob: 25 },
    adjustments: [{ ...receipt.adjustments![0], kind: 'discount' }] };
  assert.deepEqual(expenseShares(discount, members, 'GBP'), [1499, 499]);
  const fixed: Expense = { ...exact, adjustments: [{ ...receipt.adjustments![0], memberSplit: { mode: 'exact', amounts: { bob: 1 } } }] };
  assert.deepEqual(expenseShares(fixed, members, 'GBP'), [2000, 2]);
  for (const bankAmount of [100, 200, 20100, 200200]) {
    const parts = expenseShares({ ...exact, bankAmount }, members, 'JPY');
    assert.ok(parts.every(value => value >= 0 && value % 100 === 0));
    assert.equal(parts.reduce((a, b) => a + b), bankAmount);
  }
});

test('FX: legacy half-unit totals change only on review, never for an unaffected or domestic receipt', () => {
  const old: Expense = { ...meal, adjustmentAllocation: 'native-minor-units', adjustments: undefined,
    items: [{ ...meal.items[0], amount: 1250 }], fx: { rate: 140.04, source: 'manual', asOf: meal.date } };
  const trip = bill(old);
  assert.equal(expenseTotal(save(trip, trip).expenses[0], 'JPY'), 175000);
  assert.ok(canReviewExactFx(old, 'JPY'));
  assert.equal(expenseTotal(save(trip, reviewed(trip)).expenses[0], 'JPY'), 175100);
  assert.equal(canReviewExactFx({ ...old, bankAmount: 170000 }, 'JPY'), false);
  assert.equal(canReviewExactFx(old, 'GBP'), false);
  assert.equal(canReviewExactFx(old, 'EUR'), false);
});

test('FX: no new row, draft, unrelated edit, combined payment, MCP or client-supplied rate can opt in', () => {
  const prior = bill(meal), next = reviewed(prior);
  assert.throws(() => save({ ...prior, expenses: [] }, next), /Review FX/);
  assert.throws(() => save(prior, { ...prior, drafts: [{ ...next.expenses[0], id: 'new', status: 'review' }] }), /Review FX/);
  assert.throws(() => save(prior, { ...next, members: [...members, { id: 'c', name: 'Carol' }] }), /Review FX/);
  assert.throws(() => save(prior, { ...next, payments: [{ id: 'p', date: meal.date, from: 'alice', to: 'bob', amount: 100 }] }), /Review FX/);
  assert.throws(() => save(prior, { ...next, expenses: [{ ...next.expenses[0], fx: { ...meal.fx!, rate: 1 } }] }), /Review FX/);
  assert.throws(() => validateLedger({ trips: [next] }, { previous: { trips: [prior] }, source: 'mcp' }), /Review FX/);
});

test('FX: production ledger route rejects stale payment/roster snapshots and preserves reviewed deletion history', async () => {
  const f = await createReceiptFlowWorker();
  try {
    const post = async (snapshot: ReceiptFlowSnapshot, trip: Trip, expected = 200) => {
      const { revisions } = snapshot as ReceiptFlowSnapshot & { revisions: Record<string, number> };
      const response = await f.browserRequest('/api/ledger', { method: 'POST',
        body: JSON.stringify({ revision: snapshot.revision, tripRevisions: revisions, data: { trips: [trip] } }) });
      const text = await response.text();
      assert.equal(response.status, expected, text);
      return JSON.parse(text) as ReceiptFlowSnapshot;
    };
    const initial = await f.readLedger();
    const before = await post(initial, { ...initial.data.trips[0], expenses: [{ ...meal, currency: 'EUR' }] });
    const prior = before.data.trips[0];
    const paid = await post(before, { ...prior, payments: [{ id: 'p', date: meal.date, from: 'alice', to: 'bob', amount: 123 }] });
    await post(before, reviewed(prior), 409);
    const joined = await post(paid, { ...paid.data.trips[0], members: [...paid.data.trips[0].members, { id: 'c', name: 'Carol' }] });
    await post(paid, reviewed(paid.data.trips[0]), 409);
    const corrected = await post(joined, reviewed(joined.data.trips[0]));
    const current = corrected.data.trips[0];
    assert.equal(current.expenses[0].adjustmentAllocation, EXACT_FX_RULE);
    assert.deepEqual(current.payments, paid.data.trips[0].payments);
    const deleted = await post(corrected, { ...current, expenses: [] });
    const restored = await post(deleted, current);
    assert.deepEqual(restored.data.trips[0].expenses, current.expenses);
  } finally { await f.dispose(); }
});
