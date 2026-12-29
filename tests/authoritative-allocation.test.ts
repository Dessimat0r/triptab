import assert from 'node:assert/strict';
import test from 'node:test';
import { balances, expenseShares, settlements, type Trip } from '../lib/model';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

const recordingCommit = 'b'.repeat(40);

test('a verified historical vector survives a late join, export and another metadata write', async () => {
  const fixture = await createReceiptOperationWorker({ financialFormat: 6, bindings: {
    TRIPTAB_REQUIRED_FINANCIAL_FORMAT: '6', TRIPTAB_ALLOCATION_READ_CHECK: 'authoritative',
    TRIPTAB_ALLOCATION_RECORDING_COMMIT: recordingCommit,
  } });
  try {
    const before = await fixture.readLedger();
    const [trip] = before.data.trips;
    const entries: Trip['expenses'] = Array.from({ length: 10 }, (_, index) => ({
      id: `meal-${index}`, title: `Meal ${index + 1}`, time: '20:00', timezone: 'Europe/London', date: '2026-12-01',
      currency: 'GBP', payer: 'bob', tax: 0, tip: 0, discount: 0,
      items: [{ id: 'line', name: 'Dinner', members: ['alice', 'bob'], amount: 1001 }],
    }));
    const created = await fixture.saveLedger({ trips: [{ ...trip, expenses: entries }] }, before.revision);
    const saved = created.data.trips[0];
    const historic = saved.expenses.map(expense => expenseShares(expense, saved.members, 'GBP'));
    const settled = await fixture.saveLedger({ trips: [{ ...saved, payments: settlements(saved).map((payment, index) =>
      ({ ...payment, id: `payment-${index}`, date: '2026-12-02' })) }] }, created.revision);
    const previous = settled.data.trips[0];
    const members = [...previous.members, { id: 'carol', name: 'Carol' }];
    // The old rotating order actually differs for this set of expenses.
    assert.ok(previous.expenses.some((expense, i) => expenseShares({ ...expense, acceptedAllocation: undefined }, members, 'GBP')[0] !== historic[i][0]));
    const joined = await fixture.saveLedger({ trips: [{ ...previous, members }] }, settled.revision);
    assert.deepEqual(balances(joined.data.trips[0]), [0, 0, 0]);
    assert.deepEqual(joined.data.trips[0].expenses.map(expense => expenseShares(expense, members, 'GBP')), historic.map(split => [...split, 0]));
    assert.equal((await fixture.database.prepare('SELECT COUNT(*) AS count FROM allocation_revision_events').first<{ count: number }>())?.count, 10);
    const exported = await fixture.request(`/api/export?scope=trip&tripId=${trip.id}`);
    assert.equal(exported.status, 200);
    const document = await exported.json() as { data: { trips: Trip[] } };
    assert.deepEqual(balances(document.data.trips[0]), [0, 0, 0]);
    const forged = joined.data.trips[0];
    forged.expenses[0].acceptedAllocation!.shares[0].amount++;
    forged.expenses[0].title = 'Renamed meal';
    const renamed = await fixture.saveLedger({ trips: [forged] }, joined.revision);
    assert.deepEqual(balances(renamed.data.trips[0]), [0, 0, 0]);
    assert.deepEqual(expenseShares(renamed.data.trips[0].expenses[0], members, 'GBP'), [...historic[0], 0]);
    assert.doesNotMatch((await fixture.database.prepare('SELECT data FROM trips WHERE id=?').bind(trip.id).first<{ data: string }>())!.data, /acceptedAllocation/);
  } finally { await fixture.worker.dispose(); }
});
