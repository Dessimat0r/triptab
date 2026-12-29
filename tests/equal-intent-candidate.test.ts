import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { prepareEqualReview, replayEqualReview, rehearseEqualItems } from '../lib/equal-intent-candidate';
import { expenseSchema, type Expense, type Trip } from '../lib/model';

const people = ['a', 'b', 'c'];
const trip: Trip = { id: 'trip', ownerId: 'owner', name: 'Demo', currency: 'GBP', expenses: [], drafts: [], payments: [],
  members: people.map(id => ({ id, name: id, joinedOn: id === 'c' ? '2026-12-02' : undefined })) };
const meal: Expense = { id: 'meal', time: '12:00', timezone: 'UTC', date: '2026-12-01', title: 'Meal', payer: 'a', currency: 'GBP',
  tax: 0, tip: 0, discount: 0, items: [{ id: 'x', name: 'Food', amount: 60000, members: people }] };
const choice = { version: 'equal-items-v1', expenseId: 'meal', items: [{ itemId: 'x', memberIds: [...people].reverse() }] };

test('explicit membership round trips independently of the roster, with an attendance warning', async () => {
  const before = structuredClone({ trip, meal, choice });
  const result = await rehearseEqualItems(trip, meal, choice);
  assert.deepEqual(result.absent, ['c']);
  assert.deepEqual([...result.shares.values()], [20000, 20000, 20000]);
  const restored = JSON.parse(JSON.stringify(result.intent));
  assert.deepEqual(restored.items, [{ itemId: 'x', memberIds: people }]);
  const retry = await rehearseEqualItems({ ...trip, members: [...trip.members].reverse() }, { ...meal, title: 'New title' }, restored);
  assert.deepEqual(retry, result);
  assert.deepEqual({ trip, meal, choice }, before);
  assert.equal(expenseSchema.safeParse({ ...meal, adjustmentAllocation: choice.version }).success, false);
});

test('stale, ambiguous, weighted or previously accepted entries never become equal by inference', async () => {
  const percentages = { a: 33.34, b: 33.33, c: 33.33 };
  for (const entry of [{ ...meal, percentages }, { ...meal, memberWeights: { a: 2 } },
    { ...meal, items: [{ ...meal.items[0], percentages }] }, { ...meal, id: 'changed' },
    { ...meal, adjustmentAllocation: 'receipt-total' as const }]) {
    await assert.rejects(rehearseEqualItems(trip, entry, choice));
  }
  await assert.rejects(rehearseEqualItems({ ...trip, expenses: [meal] }, meal, choice));
  for (const memberIds of [['a','b'], ['a','b','b'], ['a','b','other']]) {
    await assert.rejects(rehearseEqualItems(trip, meal, { ...choice, items: [{ itemId: 'x', memberIds }] }));
  }
  await assert.rejects(rehearseEqualItems(trip, meal, { ...choice, percentages }));
});

test('mixed-currency equal lines match independent sixths and exact half-up native FX rounding', async () => {
  for (let i = 1; i <= 160; i++) {
    const id = 'dinner-' + i;
    const x = i * 7, y = i * 3 + 1;
    const entry: Expense = { ...meal, id, currency: 'EUR', tax: 5, tip: 8, discount: 4,
      fx: { source: 'manual', asOf: meal.date, rate: 12.5 },
      items: [{ ...meal.items[0], amount: x }, { id: 'y', amount: y, members: ['b', 'a'], name: 'Extra' }] };
    const selection = { ...choice, expenseId: id, items: [...choice.items, { itemId: 'y', memberIds: ['a','b'] }] };
    const current: Trip = { ...trip, currency: 'VND', members: [{ id: 'extra', name: 'Extra' }, ...trip.members].reverse() };
    const result = await rehearseEqualItems(current, entry, selection);
    // Each EUR cent converts to 1/8 dong. Each participant gets 2x sixths of
    // the shared line, plus 3y sixths for the two sharing the second line.
    const dong = Math.floor((x + y + 9 + 4) / 8);
    const denominator = 6 * (x + y);
    const rows = people.map(member => {
      const numerator = dong * (2*x + (member === 'c' ? 0 : 3*y));
      const rank = createHash('sha256').update(JSON.stringify(['triptab-tie-v1', id, member])).digest('hex');
      return { member, amount: Math.floor(numerator / denominator), remainder: numerator % denominator, rank };
    }).sort((a, b) => b.remainder - a.remainder || (a.rank < b.rank ? -1 : 1));
    const extra = dong - rows.reduce((sum, row) => sum + row.amount, 0);
    rows.forEach((row, index) => assert.equal(result.shares.get(row.member), (row.amount + Number(index < extra)) * 100));
    assert.equal(result.shares.get('extra'), 0);
    assert.deepEqual(await rehearseEqualItems(current, { ...entry, items: [...entry.items].reverse() }, result.intent), result);
  }
});

test('saved equal review binds money and attendance across retries and refuses posted history', async () => {
  const { content, digest, ...expected } = await prepareEqualReview(trip, meal, choice);
  const retry = structuredClone(trip);
  retry.members.reverse();
  const pending = replayEqualReview(retry, { ...meal, title: 'Renamed' }, content, digest);
  retry.members[0].joinedOn = undefined;
  assert.deepEqual(await pending, expected);
  for (const changed of [retry, { ...trip, id: 'other' }, { ...trip, expenses: [meal] }])
    await assert.rejects(replayEqualReview(changed, meal, content, digest));
  for (const changed of [{ ...meal, date: '2026-12-02' }, { ...meal, tip: 100 }, { ...meal, payer: 'b' }])
    await assert.rejects(replayEqualReview(trip, changed, content, digest), /changed/);
  await assert.rejects(replayEqualReview(trip, meal, content + ' ', digest), /again/);
});

test('wide native totals survive review without admitting a wider format-5 expense', async () => {
  const local: Trip = { ...trip, currency: 'VND' };
  const entry: Expense = { ...meal, currency: 'VND', items: [{ ...meal.items[0], amount: 100_000_000_000 }] };
  const saved = await prepareEqualReview(local, entry, choice);
  const replay = await replayEqualReview(local, entry, saved.content, saved.digest);
  assert.deepEqual([...replay.shares.values()].sort((a, b) => a - b), [33_333_333_300, 33_333_333_300, 33_333_333_400]);
  assert.equal(expenseSchema.safeParse(entry).success, false);
  for (const amount of [100_000_000_100, 99_999_999_999])
    await assert.rejects(prepareEqualReview(local, { ...entry, items: [{ ...entry.items[0], amount }] }, choice));
});
