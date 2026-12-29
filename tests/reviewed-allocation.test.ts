import assert from 'node:assert/strict';
import test from 'node:test';
import { expenseShares, type Expense } from '../lib/model';
import { prepareReviewedAllocation } from '../lib/reviewed-allocation';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

const receipt: Expense = {
  id: 'reviewed-meal', title: 'Dinner', date: '2026-12-01', time: '12:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'alice', tax: 0, tip: 0, discount: 0,
  items: [1000, 800, 600, 50].map((amount, index) => ({
    id: `line-${index}`, name: `Dish ${index + 1}`, amount, members: [index % 2 ? 'bob' : 'alice'],
  })),
};
const itemIds = receipt.items.map(item => item.id);
const refs = itemIds.map(itemId => ({ itemId, unit: 0 }));
const offer = {
  id: 'offer', kind: 'discount' as const, scope: { type: 'items' as const, itemIds }, rewardOnly: true,
  rule: { version: 1 as const, buy: 2, cheapest: 1, benefit: 'price' as const, value: 100 },
  confirmedUses: {
    version: 1 as const, prices: refs.map((ref, index) => ({ ...ref, amount: receipt.items[index].amount! })),
    groups: [{ portions: refs.slice(0, 2) }, { portions: refs.slice(2) }],
  },
};

test('the format-6 ledger checks review evidence and round trips the per-use result', async () => {
  const fixture = await createReceiptOperationWorker({ financialFormat: 6, bindings: { TRIPTAB_REQUIRED_FINANCIAL_FORMAT: '6' } });
  try {
    const { data, revision } = await fixture.readLedger();
    const [trip] = data.trips;
    const legacy = await fixture.request('/api/ledger', { headers: { 'X-TripTab-Financial-Format': '5' } });
    assert.equal(legacy.status, 426);
    const { expense } = await prepareReviewedAllocation({ ...receipt, adjustments: [offer] }, trip, 'confirmed-offers', 1750);
    const submit = (entry: Expense) => fixture.request('/api/ledger', { method: 'POST',
      body: JSON.stringify({ data: { trips: [{ ...trip, expenses: [entry] }] }, revision }) });
    const tampered = structuredClone(expense);
    tampered.reviewedAllocation!.shares[0].amount++;
    tampered.reviewedAllocation!.shares[1].amount--;
    assert.equal((await submit(tampered)).status, 412);
    assert.equal((await fixture.readLedger()).revision, revision);
    const saved = await submit(expense);
    assert.equal(saved.status, 200, await saved.text());
    const reread = await fixture.readLedger();
    assert.deepEqual(expenseShares(reread.data.trips[0].expenses[0], trip.members, 'GBP'), [1600, 150]);
    const exported = await fixture.request(`/api/export?scope=trip&tripId=${trip.id}`);
    assert.equal(exported.status, 200);
    const document = await exported.json() as { data: { trips: typeof trip[] } };
    assert.deepEqual(document.data.trips[0].expenses[0].reviewedAllocation, expense.reviewedAllocation);
    assert.deepEqual(document.data.trips[0].expenses[0].adjustments![0].confirmedUses, offer.confirmedUses);
    await fixture.saveLedger({ trips: [{ ...reread.data.trips[0], expenses: [{ ...expense, title: 'Renamed' }] }] }, reread.revision);
    assert.deepEqual((await fixture.readLedger()).data.trips[0].expenses[0].reviewedAllocation, expense.reviewedAllocation);
  } finally { await fixture.worker.dispose(); }
});

test('explicit stacking uses the previously confirmed remainder of each portion', async () => {
  const trip = { currency: 'GBP' as const, members: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] };
  const second = { ...offer, id: 'second', stacking: true, rule: { ...offer.rule, benefit: 'amount' as const, value: 25 },
    confirmedUses: { ...offer.confirmedUses, prices: offer.confirmedUses.prices.map((price, i) => i === 1 ? { ...price, amount: 100 } : price) } };
  const entry = { ...receipt, adjustments: [offer, second] };
  const { expense } = await prepareReviewedAllocation(entry, trip, 'confirmed-offers', 1700);
  assert.deepEqual(expenseShares(expense, trip.members, 'GBP'), [1600, 100]);
  await assert.rejects(prepareReviewedAllocation({ ...entry, adjustments: [offer, { ...second, stacking: false }] }, trip, 'confirmed-offers', 1700));
  await assert.rejects(prepareReviewedAllocation({ ...entry, adjustments: [offer, { ...second, confirmedUses: offer.confirmedUses }] }, trip, 'confirmed-offers', 1700));
});
