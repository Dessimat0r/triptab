import assert from 'node:assert/strict';
import test from 'node:test';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';
import { applyAdjustments } from '../lib/adjustments';
import { expenseShares, parseStoredTrip, stampCalculationRules, type Expense } from '../lib/model';

/**
 * Package 1.6 write-boundary coverage through the production routes: every refusal leaves
 * the stored trip, its history and the sync revision exactly as they were, and a stored
 * historical offer stays editable for unrelated fields.
 */
type Fixture = Awaited<ReturnType<typeof createReceiptOperationWorker>>;
const members = [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }];
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const two = (id: string, prices: number[], owners: string[]) => prices.map((amount, i) => ({ id: `${id}-${i}`, name: `Item ${i}`, amount, members: [owners[i]] }));
// FINANCIAL_CROSSCHECK §6, case C: two deals of "2 for £5".
const dealExpense = (id: string, extra: Partial<Expense> = {}): Expense => {
  const items = two(id, [350, 300, 280, 250], ['alice', 'alice', 'bob', 'bob']);
  return { id, title: 'Meal deal', date: '2026-10-01', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice', tax: 0, tip: 0, discount: 0, items,
    adjustments: [{ id: 'deal', kind: 'discount', label: '2 for £5', scope: { type: 'items', itemIds: items.map(item => item.id) }, rule: { version: 1, buy: 2, benefit: 'price', value: 500 } }],
    ...extra } as Expense;
};
const state = async (f: Fixture) => ({ trip: await f.tripRow(), history: await f.historyCount(),
  sync: (await f.database.prepare('SELECT revision FROM sync_state WHERE id=1').first<{ revision: number }>())!.revision });
/** A trip row as an earlier release stored it, written straight to storage (the route now refuses this shape). */
async function seedHistorical(f: Fixture, entry: Expense) {
  const row = await f.tripRow();
  const trip = JSON.parse(row.data);
  trip.expenses = [stampCalculationRules(entry, members, 'GBP')];
  await f.database.prepare('UPDATE trips SET data=? WHERE id=?').bind(JSON.stringify(trip), f.tripId).run();
}
const storedExpense = async (f: Fixture, id: string) => parseStoredTrip(JSON.parse((await f.tripRow()).data)).expenses.find(value => value.id === id)!;

test('containment: /api/ledger refuses a new affected offer and persists nothing', async () => {
  const f = await createReceiptOperationWorker();
  try {
    const snapshot = await f.readLedger();
    snapshot.data.trips.find(t => t.id === f.tripId)!.expenses = [dealExpense('new')];
    const before = await state(f);
    const response = await f.request('/api/ledger', { method: 'POST', body: JSON.stringify(snapshot) });
    assert.equal(response.status, 400);
    assert.match(await response.text(), NOTICE);
    assert.deepEqual(await state(f), before);
  } finally { await f.dispose(); }
});

test('containment: a bypass of the client, by direct API call with a changed historical offer, is refused', async () => {
  const f = await createReceiptOperationWorker();
  try {
    await seedHistorical(f, dealExpense('old'));
    const before = await state(f);
    for (const change of [(e: Expense) => { e.adjustments![0].rule!.value = 600; }, (e: Expense) => { e.items[0].amount = 360; },
      (e: Expense) => { e.id = 'copy'; }]) {
      const snapshot = await f.readLedger();
      const trip = snapshot.data.trips.find(t => t.id === f.tripId)!;
      const edited = structuredClone(trip.expenses[0]); change(edited);
      trip.expenses = edited.id === 'old' ? [edited] : [...trip.expenses, edited];
      const response = await f.request('/api/ledger', { method: 'POST', body: JSON.stringify(snapshot) });
      const text = await response.text();
      assert.equal(response.status, 400, text); assert.match(text, NOTICE);
      assert.deepEqual(await state(f), before);
    }
  } finally { await f.dispose(); }
});

test('containment: an unrelated edit of a stored affected entry keeps its allocation, shares and rule', async () => {
  const f = await createReceiptOperationWorker();
  try {
    await seedHistorical(f, dealExpense('old'));
    const original = await storedExpense(f, 'old');
    const sharesBefore = expenseShares(original, members, 'GBP'), netBefore = applyAdjustments(original.items, original.adjustments, 'GBP').net;
    const snapshot = await f.readLedger();
    const expense = snapshot.data.trips.find(t => t.id === f.tripId)!.expenses[0];
    expense.title = 'Renamed meal deal'; expense.date = '2026-10-02';
    const response = await f.request('/api/ledger', { method: 'POST', body: JSON.stringify(snapshot) });
    assert.equal(response.status, 200, await response.text());
    const after = await storedExpense(f, 'old');
    assert.equal(after.title, 'Renamed meal deal');
    assert.deepEqual(after.adjustments, original.adjustments);
    assert.equal(after.adjustmentAllocation, original.adjustmentAllocation);
    assert.deepEqual(expenseShares(after, members, 'GBP'), sharesBefore);
    assert.deepEqual(applyAdjustments(after.items, after.adjustments, 'GBP').net, netBefore);
    assert.deepEqual(sharesBefore, [551, 449], 'the stored historical allocation, not the 3.2 vector');
  } finally { await f.dispose(); }
});

test('containment: import and offline sync refuse an affected offer and create nothing', async () => {
  const f = await createReceiptOperationWorker();
  try {
    const before = await state(f);
    const trip = { id: 'imported', name: 'Imported', currency: 'GBP', members, expenses: [dealExpense('imp')], drafts: [], payments: [] };
    const imported = await f.request('/api/import', { method: 'POST', body: JSON.stringify({ accountId: f.owner.id, trip, memberId: 'alice' }) });
    assert.equal(imported.status, 400); assert.match(await imported.text(), NOTICE);
    const offline = await f.request('/api/offline-expenses', { method: 'POST', body: JSON.stringify({ accountId: f.owner.id, tripId: f.tripId, expense: dealExpense('queued') }) });
    assert.notEqual(offline.status, 200); assert.match(await offline.text(), NOTICE);
    assert.deepEqual(await state(f), before);
    assert.equal(await f.database.prepare('SELECT 1 FROM trips WHERE id=?').bind('imported').first(), null);
  } finally { await f.dispose(); }
});

test('containment: MCP refuses an affected offer in a draft with the reason and persists nothing', async () => {
  const f = await createReceiptOperationWorker();
  try {
    const account = await f.createAccount({ id: 'mcp-user', email: 'mcp@example.test', name: 'Mcp', password: true, link: { providerId: 'mcp-provider' }, session: true });
    void account;
    const identity = { provider: { id: 'mcp-provider', email: 'mcp@example.test' } };
    const reading = await f.seedReading(identity, 'mcp-trip');
    const snapshot = await reading.read();
    const before = await reading.trip(), history = await reading.history();
    const items = two('m', [350, 300, 280, 250], ['me', 'me', 'friend', 'friend']);
    const call = async (draft: Record<string, unknown>) => (await (await f.requestAs(identity, '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'create_expense_draft', arguments: { trip_id: 'mcp-trip', revision: snapshot.revision, draft } } }) })).json()) as { result: { isError?: boolean; content: { text: string }[] } };
    const result = await call({ id: 'mcp-new', title: 'Meal deal', currency: 'GBP', payer: 'me', items: items.map(({ id, name, amount, members }) => ({ id, name, amount, members })),
      adjustments: [{ id: 'deal', kind: 'discount', scope: { type: 'items', itemIds: items.map(item => item.id) }, rule: { version: 1, buy: 2, benefit: 'price', value: 500 } }] });
    assert.equal(result.result.isError, true, JSON.stringify(result));
    assert.match(result.result.content[0].text, NOTICE);
    assert.deepEqual(await reading.trip(), before); assert.equal(await reading.history(), history);
    // The same call with a supported shape, a percentage, is accepted.
    const ok = await call({ id: 'mcp-ok', title: 'Meal deal', currency: 'GBP', payer: 'me', items: items.map(({ id, name, amount, members }) => ({ id, name, amount, members })),
      adjustments: [{ id: 'pct', kind: 'discount', scope: { type: 'items', itemIds: items.map(item => item.id) }, rule: { version: 1, benefit: 'percent', value: 10 } }] });
    assert.notEqual(ok.result.isError, true, JSON.stringify(ok));
  } finally { await f.dispose(); }
});

test('containment: a client-supplied pairing tag does not bypass it on /api/ledger, and the exact per-pair form is accepted', async () => {
  const f = await createReceiptOperationWorker();
  try {
    const entry = (id: string, extra: Record<string, unknown>) => {
      const items = [1000, 800, 600, 200].map((amount, i) => ({ id: `${id}-${i}`, name: `Item ${i}`, amount, members: [i % 2 ? 'bob' : 'alice'] }));
      return { id, title: 'Pairs', date: '2026-10-01', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice', tax: 0, tip: 0, discount: 0, items,
        adjustments: [{ id: 'pairs', kind: 'discount', scope: { type: 'items', itemIds: items.map(item => item.id) }, ...extra,
          rule: { version: 1, buy: 2, cheapest: 1, pairing: 'highest-lowest', benefit: 'amount', value: 100 } }] } as unknown as Expense;
    };
    const post = async (expense: Expense) => {
      const snapshot = await f.readLedger();
      snapshot.data.trips.find(t => t.id === f.tripId)!.expenses = [expense];
      return f.request('/api/ledger', { method: 'POST', body: JSON.stringify(snapshot) });
    };
    const before = await state(f);
    for (const extra of [{}, { rewardOnly: true, printedAmount: 250 }]) {
      const refused = await post(entry('pooled', extra));
      assert.equal(refused.status, 400); assert.match(await refused.text(), NOTICE);
      assert.deepEqual(await state(f), before);
    }
    const accepted = await post(entry('exact', { rewardOnly: true }));
    assert.equal(accepted.status, 200, await accepted.text());
    const stored = await storedExpense(f, 'exact');
    assert.deepEqual(applyAdjustments(stored.items, stored.adjustments, 'GBP').net, [1000, 800, 500, 100]);
  } finally { await f.dispose(); }
});

test('containment: /api/ledger refuses a pooled exact tie that gives one use both units, and accepts one unit per use', async () => {
  // PR #113 correction. Four £1 items and an untagged "1p off every two": each use must get exactly 1p.
  const f = await createReceiptOperationWorker();
  try {
    const entry = (id: string, order: number[]) => {
      const items = [100, 100, 100, 100].map((amount, i) => ({ id: `${id}-${i}`, name: `Item ${i}`, amount, members: [i < 2 ? 'alice' : 'bob'] }));
      return { id, title: 'Pennies', date: '2026-10-01', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice', tax: 0, tip: 0, discount: 0, items,
        adjustments: [{ id: 'penny', kind: 'discount', scope: { type: 'items', itemIds: order.map(i => items[i].id) }, rule: { version: 1, buy: 2, benefit: 'amount', value: 1 } }] } as unknown as Expense;
    };
    const post = async (expense: Expense) => {
      const snapshot = await f.readLedger();
      snapshot.data.trips.find(t => t.id === f.tripId)!.expenses = [expense];
      return f.request('/api/ledger', { method: 'POST', body: JSON.stringify(snapshot) });
    };
    const before = await state(f);
    const pooled = entry('pooled', [0, 1, 2, 3]);
    assert.deepEqual(applyAdjustments(pooled.items, pooled.adjustments, 'GBP').net, [99, 99, 100, 100], 'the first use takes 2p, the second none');
    const refused = await post(pooled);
    assert.equal(refused.status, 400); assert.match(await refused.text(), NOTICE);
    assert.deepEqual(await state(f), before);
    const accepted = await post(entry('perUse', [0, 2, 1, 3]));
    assert.equal(accepted.status, 200, await accepted.text());
    const stored = await storedExpense(f, 'perUse');
    assert.deepEqual(applyAdjustments(stored.items, stored.adjustments, 'GBP').net, [99, 100, 99, 100]);
  } finally { await f.dispose(); }
});

test('containment: a printed saving equal to the uses’ total cannot hide a binding maximum (B1) on any write route', async () => {
  // Four £1 items, 10p off every two: 20p before the maximum, a 15p maximum, and 20p printed.
  const f = await createReceiptOperationWorker();
  try {
    const capped = (id: string): Expense => {
      const items = [100, 100, 100, 100].map((amount, i) => ({ id: `${id}-${i}`, name: `Item ${i}`, amount, members: [i < 2 ? 'alice' : 'bob'] }));
      return { id, title: 'Capped', date: '2026-10-01', time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice', tax: 0, tip: 0, discount: 0, items,
        adjustments: [{ id: 'capped', kind: 'discount', label: '10p off every two', printedAmount: 20, scope: { type: 'items', itemIds: items.map(item => item.id) },
          rule: { version: 1, buy: 2, benefit: 'amount', value: 10, cap: 15 } }] } as unknown as Expense;
    };
    const before = await state(f);
    const snapshot = await f.readLedger();
    snapshot.data.trips.find(t => t.id === f.tripId)!.expenses = [capped('ledger')];
    const ledger = await f.request('/api/ledger', { method: 'POST', body: JSON.stringify(snapshot) });
    const text = await ledger.text();
    assert.equal(ledger.status, 400, text); assert.match(text, NOTICE); assert.match(text, /maximum saving applies/);
    const offline = await f.request('/api/offline-expenses', { method: 'POST', body: JSON.stringify({ accountId: f.owner.id, tripId: f.tripId, expense: capped('queued') }) });
    assert.notEqual(offline.status, 200); assert.match(await offline.text(), NOTICE);
    const trip = { id: 'imported-capped', name: 'Imported', currency: 'GBP', members, expenses: [capped('imp')], drafts: [], payments: [] };
    const imported = await f.request('/api/import', { method: 'POST', body: JSON.stringify({ accountId: f.owner.id, trip, memberId: 'alice' }) });
    assert.equal(imported.status, 400); assert.match(await imported.text(), NOTICE);
    assert.deepEqual(await state(f), before, 'trip, history and sync revision unchanged');
    assert.equal(await f.database.prepare('SELECT 1 FROM trips WHERE id=?').bind('imported-capped').first(), null);
  } finally { await f.dispose(); }
});
