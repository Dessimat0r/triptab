import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { expenseShares, type Expense, type Trip } from '../lib/model';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

const date = '2026-12-01';
function meal(id: string, currency: Expense['currency'], amount: number, rate?: number): Expense {
  return { id, title: id, currency, payer: 'alice', date, time: '12:00', timezone: 'Europe/London',
    tax: 0, discount: 0, tip: 0, items: [{ id: 'line', name: 'Dinner', amount, members: ['bob'] }],
    ...(rate ? { fx: { rate, asOf: date, source: 'manual' } } : {}),
  };
}

test('wider native and foreign amounts round trip through the writer, payment, offline sync and financial export', async () => {
  const fixture = await createReceiptOperationWorker({ financialFormat: 7, bindings: {
    TRIPTAB_REQUIRED_FINANCIAL_FORMAT: '7', TRIPTAB_ALLOCATION_READ_CHECK: 'authoritative',
    TRIPTAB_ALLOCATION_RECORDING_COMMIT: 'd'.repeat(40),
  } });
  try {
    const initial = await fixture.readLedger();
    const [source] = initial.data.trips;
    const vnd: Trip = { ...source, id: 'vnd-trip', drafts: [], currency: 'VND',
      expenses: [meal('VND dinner', 'VND', 150_000_000), meal('EUR purchase', 'EUR', 20_000, 26100)],
      payments: [{ id: 'vnd-payment', from: 'bob', to: 'alice', amount: 120_000_000, date }],
    };
    const saved = await fixture.saveLedger({ trips: [source, vnd] }, initial.revision);
    const accepted = saved.data.trips.find(trip => trip.id === vnd.id)!;
    assert.deepEqual(accepted.expenses.map(entry => entry.acceptedAllocation?.total), [150_000_000, 522_000_000]);
    assert.equal(accepted.payments[0].amount, 120_000_000);
    // The offline writer receives the same table, even when source and
    // settlement currencies have different limits.
    const entry = meal('IDR receipt', 'IDR', 200_000_000, 0.00005);
    const sync = () => fixture.request('/api/offline-expenses', { method: 'POST', body: JSON.stringify({
      accountId: fixture.owner.id, tripId: source.id, expense: entry,
    }) });
    assert.equal((await sync()).status, 200);
    assert.equal((await sync()).status, 200);
    const rejected = await fixture.request('/api/offline-expenses', { method: 'POST', body: JSON.stringify({
      accountId: fixture.owner.id, tripId: source.id, expense: meal('Oversized GBP', 'GBP', 100_000_001),
    }) });
    assert.equal(rejected.status, 400);
    // A draft can carry a bank charge before posting. Its limit belongs to
    // the holiday settlement currency, not the receipt's wider source currency.
    const beforeDraft = await fixture.readLedger();
    const proposed = structuredClone(beforeDraft.data);
    const gbp = proposed.trips.find(trip => trip.id === source.id)!;
    gbp.drafts.push({ ...entry, id: 'bank-draft', status: 'review', bankAmount: 100_000_001 });
    const deniedDraft = await fixture.request('/api/ledger', { method: 'POST', body: JSON.stringify({ data: proposed, revision: beforeDraft.revision }) });
    assert.equal(deniedDraft.status, 400);
    assert.match(await deniedDraft.text(), /actual bank charge exceeds this currency/);
    const afterDraft = await fixture.readLedger();
    assert.equal(afterDraft.revision, beforeDraft.revision);
    assert(!afterDraft.data.trips.find(trip => trip.id === source.id)?.drafts.some(draft => draft.id === 'bank-draft'));
    const exported = await fixture.request(`/api/export?scope=trip&tripId=${vnd.id}`);
    assert.equal(exported.status, 200);
    const document = await exported.json() as { data: { trips: Trip[] } };
    const copy = { ...document.data.trips[0], id: 'vnd-copy', drafts: [] };
    const importCopy = (trip: Trip) => fixture.request('/api/import', { method: 'POST', body: JSON.stringify({
      accountId: fixture.owner.id, memberId: 'alice', trip,
    }) });
    const forged = structuredClone(copy);
    forged.expenses[1].acceptedAllocation!.total = 100_000_000_100;
    forged.expenses[1].acceptedAllocation!.shares.find(share => share.memberId === 'bob')!.amount = 100_000_000_100;
    assert.equal((await importCopy(forged)).status, 400);
    const imported = await importCopy(copy);
    assert.equal(imported.status, 200, await imported.text());
    const reread = await fixture.readLedger();
    const copied = reread.data.trips.find(trip => trip.id === copy.id)!;
    assert.deepEqual(copied.expenses.map(expense => [expense.id, expense.acceptedAllocation?.total]),
      accepted.expenses.map(expense => [expense.id, expense.acceptedAllocation?.total]));
    assert.deepEqual(copied.expenses.map(expense => expenseShares(expense, copied.members, 'VND')),
      [[0, 150_000_000], [0, 522_000_000]]);
    assert.deepEqual(copied.payments, accepted.payments);
    assert.equal(reread.data.trips.find(trip => trip.id === source.id)?.expenses.find(expense => expense.id === entry.id)?.acceptedAllocation?.total, 10_000);
    const csvExport = await fixture.request(`/api/export?scope=trip&format=csv&tripId=${vnd.id}`);
    assert.equal(csvExport.status, 200);
    // The browser's CSV preview is compiled for the same format as its writer.
    const csvPreview = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { readFileSync } from 'node:fs';
      import { previewImport } from './lib/import-ledger.ts';
      import { balances, expenseShares } from './lib/model.ts';
      const [trip] = previewImport(readFileSync(0, 'utf8'), 'holiday.csv').trips;
      console.log(JSON.stringify({ shares: trip.expenses.map(entry => expenseShares(entry, trip.members, trip.currency)), net: balances(trip) }));
    `], { input: await csvExport.text(), encoding: 'utf8', env: { ...process.env, NEXT_PUBLIC_TRIPTAB_FINANCIAL_FORMAT: '7' } });
    assert.equal(csvPreview.status, 0, csvPreview.stderr);
    assert.deepEqual(JSON.parse(csvPreview.stdout), { shares: [[0, 150_000_000], [0, 522_000_000]], net: [552_000_000, -552_000_000] });
    const obsolete = await fixture.request('/api/ledger', { headers: { 'X-TripTab-Financial-Format': '6' } });
    assert.equal(obsolete.status, 426);
  } finally { await fixture.worker.dispose(); }
});
