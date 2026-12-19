import assert from 'node:assert/strict';
import test from 'node:test';
import { previewImport } from '../lib/import-ledger';
import { expenseShares, settlements, type Trip } from '../lib/model';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

test('a financial copy commits the source shares under a new owner and only links the chosen member', async () => {
  const fixture = await createReceiptOperationWorker();
  try {
    const snapshot = await fixture.readLedger();
    const original = snapshot.data.trips[0];
    const [payer, other] = original.members;
    original.expenses = Array.from({ length: 190 }, (_, index) => ({
      id: `meal-${index}`, title: `=Dinner ${index}`, date: '2026-12-01', time: '19:30', timezone: 'Europe/London',
      currency: original.currency, payer: index % 2 ? payer.id : other.id,
      items: [{ id: 'meal-line', name: 'Dinner', amount: 1001 + index, members: [payer.id, other.id] }],
      discount: 0, tax: 0, tip: 0,
    }));
    original.payments = Array.from({ length: 10 }, (_, index) => ({
      id: `payment-${index}`, amount: 300 + index, from: other.id, to: payer.id,
      date: '2026-12-01', note: `'Part payment ${index}`, method: '@cash',
    }));
    await fixture.saveLedger(snapshot.data, snapshot.revision);
    const saved = (await fixture.readLedger()).data.trips[0];
    const exported = await fixture.request(`/api/export?scope=trip&tripId=${saved.id}&format=csv`);
    assert.equal(exported.status, 200);
    const [copy] = previewImport(await exported.text(), 'copy.csv').trips;
    // The authoritative import also strips links if a submitted preview has
    // picked up source account fields. Only its explicit claimant is linked.
    copy.ownerId = 'source-owner';
    copy.members = copy.members.map(member => ({
      ...member, userId: 'source-account', email: 'source@example.test', payTo: { paypal: 'source' },
    }));
    const imported = await fixture.request('/api/import', {
      method: 'POST',
      body: JSON.stringify({ accountId: fixture.owner.id, trip: copy, memberId: other.id }),
    });
    assert.equal(imported.status, 200, await imported.text());
    const actual = (await fixture.readLedger()).data.trips.find(trip => trip.id === copy.id)!;
    assert.equal(actual.ownerId, fixture.owner.id);
    assert.deepEqual(actual.members.map(({ id, name, userId, email, payTo }) => ({ id, name, userId, email, payTo })),
      saved.members.map(({ id, name }) => ({
        id, name, userId: id === other.id ? fixture.owner.id : undefined,
        email: id === other.id ? fixture.owner.email : undefined, payTo: undefined,
      })));
    assert.deepEqual(actual.expenses.map(expense => expense.title), saved.expenses.map(expense => expense.title));
    const paymentFields = ({ from, to, amount, date, time, timezone, note, method }: Trip['payments'][number]) =>
      ({ from, to, amount, date, time, timezone, note, method });
    assert.deepEqual(actual.payments.map(paymentFields), saved.payments.map(paymentFields));
    const byId = (trip: Trip, index: number) => {
      const shares = expenseShares(trip.expenses[index], trip.members, trip.currency);
      return Object.fromEntries(trip.members.map(({ id }, i) => [id, shares[i]]));
    };
    for (let index = 0; index < saved.expenses.length; index++) assert.deepEqual(byId(actual, index), byId(saved, index));
    assert.deepEqual(settlements(actual), settlements(saved));
  } finally {
    await fixture.dispose();
  }
});
