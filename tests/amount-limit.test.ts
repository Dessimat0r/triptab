import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { amountTextProblem, MAX_AMOUNT_HUNDREDTHS, parseAmountText } from '../lib/amount-text';
import { paymentCapacityNotice, amountLimitMessage, maxAmountText, settlementPlan, settlementPlanText } from '../lib/amount-limit';
import { expenseSaveBlockers } from '../lib/expense-readiness';
import { adjustmentSchema } from '../lib/adjustments';
import { offerRuleSchema } from '../lib/offer-rules';
import { MAX_AMOUNT, paymentSchema, settlements, type Trip } from '../lib/model';

const read = (path: string) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('the amount limit is one number: every writer and the offline page carry the same value', async () => {
  assert.equal(MAX_AMOUNT_HUNDREDTHS, 100000000);
  assert.equal(MAX_AMOUNT, MAX_AMOUNT_HUNDREDTHS);
  const copies: [string, RegExp, number][] = [
      ['public/offline-capture.js', /const MAX_AMOUNT = (\d+);/, 1],
  ];
  for (const [file, pattern, count] of copies) {
    const found = [...(await read(file)).matchAll(new RegExp(pattern, 'g'))].map(match => Number(match[1]));
    assert(found.length >= count, file);
    assert(found.every(value => value === MAX_AMOUNT_HUNDREDTHS), `${file} drifted from the shared limit`);
  }
  // The shared, format-aware schemas are exercised at the actual legacy boundary.
  for (const amount of [MAX_AMOUNT, MAX_AMOUNT + 1]) {
    assert.equal(adjustmentSchema.safeParse({id:'discount',kind:'discount',amount,scope:{type:'receipt'}}).success, amount === MAX_AMOUNT);
    assert.equal(offerRuleSchema.safeParse({version:1,benefit:'amount',value:amount}).success, amount === MAX_AMOUNT);
  }
  // The printed-evidence editor now uses the shared parser directly. Its
  // exact limit and raw-input behavior are exercised in receipt-scan-ui.test.ts.
  const route = await read('app/mcp/route.ts');
  for (const match of route.matchAll(/(?:maximum: |max\()(-?\d{9})\b/g)) assert.equal(Math.abs(Number(match[1])), MAX_AMOUNT_HUNDREDTHS, 'MCP route');
  assert(!/amount > 100000000|n <= 100000000/.test(await read('components/trip-app.tsx')));
});

test('the limit is told apart from an unreadable amount, and compared exactly', () => {
  assert.equal(amountTextProblem('1000000'), null);
  assert.equal(amountTextProblem('1000000.00'), null);
  assert.equal(amountTextProblem('1000000.01'), 'limit');
  assert.equal(amountTextProblem('1000000,01'), 'limit');
  assert.equal(amountTextProblem('1000001'), 'limit');
  assert.equal(amountTextProblem('9'.repeat(400)), 'limit');
  assert.equal(amountTextProblem('9'.repeat(400) + '.99'), 'limit');
  assert.equal(amountTextProblem('1,234.56'), 'format');
  assert.equal(amountTextProblem('-5'), 'format');
  assert.equal(amountTextProblem('12.345'), 'format');
  assert.equal(amountTextProblem(''), null);
  assert.equal(amountTextProblem('.'), null);
  // The old parser's answer is unchanged for everything it already accepted.
  assert.deepEqual(parseAmountText('12,5'), { text: '12.5', hundredths: 1250 });
  assert.equal(parseAmountText('1000000.01'), null);
});

test('the message names the same maximum the schema enforces, in the field currency', () => {
  assert.equal(maxAmountText('VND'), '₫1,000,000');
  assert.equal(maxAmountText('GBP'), '£1,000,000.00');
  assert.equal(amountLimitMessage('VND'), 'Too large to record. The most TripTab can record in one amount is ₫1,000,000. Your entry has not been changed.');
  assert.match(settlementPlanText(120000000, 'VND'), /₫1,000,000 \+ ₫200,000/);
  assert.equal(settlementPlan(120000001, 'VND'), null);
  assert.equal(paymentSchema.safeParse({ id: 'p', from: 'a', to: 'b', amount: MAX_AMOUNT, date: '2026-12-01' }).success, true);
  assert.equal(paymentSchema.safeParse({ id: 'p', from: 'a', to: 'b', amount: MAX_AMOUNT + 100, date: '2026-12-01' }).success, false);
});

test('Save is refused while an amount is over the limit, whatever value is stored', () => {
  const entry = { id: 'e', title: 'Hotel', currency: 'VND', payer: 'a', date: '2026-12-01', time: '10:00', timezone: 'UTC',
    items: [{ id: 'i', name: 'Hotel', amount: 120000, members: ['a', 'b'] }], tax: 0, tip: 0, discount: 0 } as unknown as Parameters<typeof expenseSaveBlockers>[0];
  assert.deepEqual(expenseSaveBlockers(entry, { currency: 'VND' }), []);
  const blockers = expenseSaveBlockers(entry, { currency: 'VND' }, { amountLimits: [{ message: amountLimitMessage('VND'), target: 'expense-quick-amount' }] });
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].message, amountLimitMessage('VND'));
  assert.equal(blockers[0].target, 'expense-quick-amount');
});

test('a suggested transfer above the limit is reported in full and is the unreduced debt', () => {
  const trip = { id: 't', ownerId: 'o', name: 'Synthetic VND trip', currency: 'VND',
    members: [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Binh' }], expenses: [], drafts: [], payments: [] } as unknown as Trip;
  // Three ordinary ₫800,000 expenses paid by Binh and shared equally: each is
  // within the limit, but Ana's accumulated debt is ₫1,200,000.
  for (const id of ['e1', 'e2', 'e3']) trip.expenses.push({ id, title: 'Villa ' + id, date: '2026-12-01', time: '10:00', timezone: 'UTC', currency: 'VND', payer: 'b',
    items: [{ id: 'i' + id, name: 'Villa', amount: 80000000, members: ['a', 'b'] }], tax: 0, tip: 0, discount: 0, source: 'manual',
    adjustmentAllocation: 'native-settlement-v2' } as unknown as Trip['expenses'][number]);
  const [transfer] = settlements(trip);
  assert.deepEqual(transfer, { from: 'a', to: 'b', amount: 120000000 });
  assert(transfer.amount > MAX_AMOUNT);
  assert.deepEqual(settlementPlan(2 * MAX_AMOUNT, 'GBP'), { fullPayments: 2, next: MAX_AMOUNT, remainder: 0 });
  assert.deepEqual(settlementPlan(3 * MAX_AMOUNT + 1, 'GBP'), { fullPayments: 3, next: MAX_AMOUNT, remainder: 1 });
  for (const amount of [100000000, 20000000]) {
    const due = settlements(trip)[0];
    assert.equal(settlementPlan(due.amount, trip.currency)?.next, amount);
    trip.payments.push(paymentSchema.parse({ ...due, amount, id: 'paid-' + amount, date: '2026-12-27' }));
  }
  assert.deepEqual(settlements(trip), []);
});

test('payment entry refuses an amount above the limit before anything can be saved', async () => {
  const source = await read('components/payment-editor.tsx');
  assert.match(source, /amountTextProblem\(value, currency, "payment"\) === "limit"\) throw new Error\(amountLimitMessage\(currency\)\)/);
  assert.match(source, /disabled=\{locked \|\| \(!review && amountOverLimit\)\}/);
  assert(!/maxLength=\{16\}/.test(source), 'a long paste is no longer cut to 16 characters');
});

test('recovery keeps over-limit text beside the entry, never inside it, and ignores junk', async () => {
  const { cleanAmountDrafts, readUnsavedEntries, writeUnsavedEntry, writeSavedExpenseEdit, readSavedExpenseEdit, savedExpenseStillNeedsRecovery } = await import('../lib/unsaved-entry');
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } } as unknown as Storage;
  const entry = { id: 'e1', title: 'Hotel', items: [{ id: 'i1', amount: 15000000 }] };
  const owner = { accountId: 'acct', tripId: 'trip', entryId: entry.id, revision: null };
  assert.equal(await writeUnsavedEntry(storage, owner, entry, { amountDrafts: { 'item:i1': '1500000' } }), 'committed');
  const [stored] = (await readUnsavedEntries<typeof entry>(storage, 'acct', 'trip')).drafts;
  assert.deepEqual(stored.amountDrafts, { 'item:i1': '1500000' });
  assert.deepEqual(stored.entry, entry, 'the entry still holds only the earlier valid number');
  assert.equal(await writeUnsavedEntry(storage, owner, entry), 'committed');
  assert.deepEqual((await readUnsavedEntries(storage, 'acct', 'trip')).drafts[0].amountDrafts, {});
  // Nothing that can legitimately exist is dropped: a 401-character paste is kept (cut to 400, still unresolved),
  // a key for a 100-character item ID fits, and every field of a 200-item editor fits. Only non-text and absurd keys go.
  const cleaned = cleanAmountDrafts({ ok: '12', n: 5, long: '9'.repeat(401), ['item:' + 'k'.repeat(100)]: '1', ['k'.repeat(121)]: '1' });
  assert.deepEqual(Object.keys(cleaned).sort(), ['item:' + 'k'.repeat(100), 'long', 'ok'].sort());
  assert.equal(cleaned.long.length, 400);
  const many = Object.fromEntries(Array.from({ length: 204 }, (_, index) => [index < 200 ? `item:i${index}` : ['tax', 'tip', 'discount', 'bank'][index - 200], '1500000']));
  assert.equal(Object.keys(cleanAmountDrafts(many)).length, 204, 'every field of the largest editor is kept');
  assert.equal(Object.keys(cleanAmountDrafts(Object.fromEntries(Array.from({ length: 500 }, (_, index) => [`f${index}`, '1'])))).length, 210);
  assert.deepEqual(cleanAmountDrafts([1, 2]), {});
  assert.deepEqual(cleanAmountDrafts(null), {});

  const expense = { id: 'saved', title: 'Villa', date: '2026-10-04', time: '09:00', timezone: 'UTC', currency: 'VND', payer: 'a', tax: 0, tip: 0, discount: 0,
    items: [{ id: 'si', name: 'Villa', amount: 25000000, members: ['a', 'b'] }] } as unknown as Parameters<typeof writeSavedExpenseEdit>[3];
  // Nothing but an invalid amount differs from the saved expense: it is still recoverable work.
  const ownership = writeSavedExpenseEdit(storage, 'acct', 'trip', expense, { ...expense } as Parameters<typeof writeSavedExpenseEdit>[4], 1, new Date(), undefined, { 'item:si': '2500000' });
  assert(ownership);
  const edit = readSavedExpenseEdit(storage, 'acct', 'trip', 'saved')!;
  assert.deepEqual(edit.amountDrafts, { 'item:si': '2500000' });
  assert.equal(savedExpenseStillNeedsRecovery(edit, expense), true);
  assert.equal(writeSavedExpenseEdit(storage, 'acct', 'trip', expense, { ...expense } as Parameters<typeof writeSavedExpenseEdit>[4], 1, new Date(), 'none'), null);
});

test('a failed amount transaction leaves both the prior shared generation and its ownership intact', async t => {
  const { writeUnsavedEntry, readUnsavedEntries } = await import('../lib/unsaved-entry');
  const entry = { id: 'e', amount: 15000000 };
  const owner = { accountId: 'acct', tripId: 'aborted-write', entryId: entry.id, revision: null };
  assert.equal(await writeUnsavedEntry(undefined, owner, entry), 'committed');
  const stale = { ...owner };
  assert.equal(await writeUnsavedEntry(undefined, owner, entry), 'committed');
  const expected = owner.revision;
  const amountDrafts = { 'item:i': '1500000' };
  t.mock.method(IDBObjectStore.prototype, 'put', () => { throw new DOMException('injected refusal', 'QuotaExceededError'); });
  assert.equal(await writeUnsavedEntry(undefined, stale, entry, { amountDrafts }), 'changed');
  assert.equal(await writeUnsavedEntry(undefined, owner, entry, { amountDrafts }), 'unavailable');
  const [surviving] = (await readUnsavedEntries(undefined, owner.accountId, owner.tripId)).drafts;
  assert.equal(owner.revision, expected);
  assert.equal(surviving.ownership.revision, expected);
  assert.deepEqual(surviving.amountDrafts, {});
});

test('payment capacity is shared across transfers and never hides the outstanding balance', () => {
  const transfers = [{ amount: 120000000 }, { amount: 100 }];
  assert.equal(paymentCapacityNotice(997, transfers), '');
  assert.match(paymentCapacityNotice(998, transfers), /Remaining payment slots: 2/);
  assert.match(settlementPlanText(120000000, 'VND', 999), /Next payment: ₫1,000,000/);
  assert.doesNotMatch(settlementPlanText(120000000, 'VND', 999), /200,000/);
  assert.equal(settlementPlanText(120000000, 'VND', 1000), '');
  assert.match(paymentCapacityNotice(1000, []), /payment limit/);
  assert.equal(transfers[0].amount, 120000000);
});

test('capacity warnings agree with counting individual payments at exact limits and remainders', () => {
  // Independent simulation with the format 5 limits, including different payees.
  for (const first of [1, 99999999, 100000000, 100000001, 200000000, 300000001]) {
    for (const second of [100, 100000000, 200000100]) {
      let needed = 0;
      for (const amount of [first, second]) {
        for (let left = amount; left > 0; left -= 100000000) needed++;
      }
      for (let recorded = 990; recorded <= 1000; recorded++) {
        const warning = paymentCapacityNotice(recorded, [{ amount: first }, { amount: second }]);
        assert.equal(Boolean(warning), recorded + needed > 1000);
      }
    }
  }
});
