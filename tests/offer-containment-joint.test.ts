import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAdjustments } from '../lib/adjustments';
import { admissibleSplit, jointlyAdmissible, misallocatedOffers, type AdmissibleSplit } from '../lib/offer-containment';
import { LedgerValidationError, stampCalculationRules, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * PR #113 correction: containment must accept an offer's line parts only when they are JOINTLY
 * admissible, the sum of one admissible split per use chosen together. Checking every line against
 * its own lowest and highest possible part let an exact tie be resolved one way on one line and the
 * other way on its neighbour, so one use could take two units and another none.
 */
const members = ['ada', 'ben', 'cam', 'dan'].map(id => ({ id, name: id }));
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const trip = (expenses: unknown[] = []) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses }) as unknown as Trip;
const empty: Ledger = { trips: [trip()] };
type Line = { id: string; name: string; amount: number; members: string[]; quantity?: { total: number } };
const line = (k: number, amount: number, quantity?: number): Line => ({ id: `i${k}`, name: `Item ${k}`, amount, members: [members[k % 4].id], ...(quantity ? { quantity: { total: quantity } } : {}) });
const entry = (items: Line[], rule: Record<string, unknown>, extra: Record<string, unknown> = {}, order = items.map(item => item.id)) => ({
  id: 'r', title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items,
  adjustments: [{ id: 'offer', kind: 'discount', label: '1p off every two', scope: { type: 'items', itemIds: order }, rule: { version: 1, ...rule }, ...extra }] }) as unknown as Expense;
const write = (expense: Expense, previous: Ledger | undefined = empty, options: Parameters<typeof validateLedger>[1] = {}) =>
  validateLedger({ trips: [trip([expense])] }, { source: 'web', ...(previous ? { previous } : {}), ...options }).trips[0].expenses[0];
const allocation = (expense: Expense) => applyAdjustments(expense.items, expense.adjustments, 'GBP').applied[0].allocation;
const refused = (fn: () => unknown) => assert.throws(fn, (error: unknown) => error instanceof LedgerValidationError && NOTICE.test(error.message));

const penny = { buy: 2, benefit: 'amount', value: 1 };
const fourPounds = () => [0, 1, 2, 3].map(k => line(k, 100));

test('reported case: four £1 items, an untagged 1p off every two, shared proportionally, is refused on every path', () => {
  const expense = entry(fourPounds(), penny);
  // The pooled calculation is unchanged: [1, 1, 0, 0]. Each line is within its own bounds, but the
  // first use (lines 0 and 1) gets 2p and the second (lines 2 and 3) nothing.
  assert.deepEqual(allocation(expense), { i0: 1, i1: 1, i2: 0, i3: 0 });
  for (const [previous, options] of [[empty, { source: 'web' }], [empty, { source: 'mcp' }], [undefined, { source: 'web', preserveCalculationRules: true }]] as const) {
    refused(() => write(expense, previous, options));
  }
  const [refusal] = misallocatedOffers(expense);
  assert.deepEqual({ reason: refusal.reason, uses: refusal.uses }, { reason: 'shared', uses: 2 });
  assert.equal(refusal.discountedPortions, undefined, 'the rule has no discounted portions to suggest');
});

test('the same exact tie, resolved one unit per use by the calculator, is accepted', () => {
  // Listing the items 0, 2, 1, 3 makes the pooled split give lines 0 and 2 the unit: one per use.
  const expense = entry(fourPounds(), penny, {}, ['i0', 'i2', 'i1', 'i3']);
  assert.deepEqual(allocation(expense), { i0: 1, i1: 0, i2: 1, i3: 0 });
  assert.doesNotThrow(() => write(expense));
});

test('several quantities on one receipt line: a line shared by two uses cannot hide a use left without its saving', () => {
  // A quantity of 3 at £1.50 each, then three £1.50 items. The uses are {A, A}, {A, B}, {C, D}. The
  // pooled split [2, 1, 0, 0] keeps every line within its own bounds (A 1–2, B 0–1, C 0–1, D 0–1),
  // but the third use gets nothing and the second two units.
  const items = [line(0, 450, 3), line(1, 150), line(2, 150), line(3, 150)];
  const expense = entry(items, penny);
  assert.deepEqual(allocation(expense), { i0: 2, i1: 1, i2: 0, i3: 0 });
  refused(() => write(expense));
  // Quantities whose uses each stay inside one line, or split exactly, are accepted.
  for (const [lines, expected] of [
    [[line(0, 400, 4)], { i0: 2 }],
    [[line(0, 200, 2), line(1, 200, 2)], { i0: 1, i1: 1 }],
    [[line(0, 300, 3), line(1, 100)], { i0: 2, i1: 0 }],
  ] as const) {
    const ok = entry([...lines], penny);
    assert.deepEqual(allocation(ok), expected);
    assert.doesNotThrow(() => write(ok), JSON.stringify(expected));
  }
});

test('historical entries keep their calculation: the reported shape, stored before, is unchanged by an unrelated edit', () => {
  const historical = stampCalculationRules(entry(fourPounds(), penny), members, 'GBP');
  const previous: Ledger = { trips: [trip([historical])] };
  const renamed = write({ ...structuredClone(historical), title: 'Renamed' } as Expense, previous);
  assert.deepEqual(allocation(renamed), { i0: 1, i1: 1, i2: 0, i3: 0 }, 'not recalculated');
  refused(() => write({ ...structuredClone(historical), items: historical.items.map((item, k) => k ? item : { ...item, amount: 101 }) } as Expense, previous));
});

test('printed savings and binding maximums are still refused when the offer is used more than once', () => {
  const items = fourPounds();
  const printed = misallocatedOffers(entry(items, { buy: 2, benefit: 'amount', value: 10 }, { printedAmount: 15 }));
  assert.equal(printed[0]?.reason, 'printed');
  const cap = misallocatedOffers(entry(items, { buy: 2, benefit: 'amount', value: 10, cap: 15 }));
  assert.equal(cap[0]?.reason, 'cap');
});

// Direct tests of the joint check.
const split = (fixed: [number, number][], tied: number[] = [], picks = 0): AdmissibleSplit => ({ fixed: new Map(fixed), tied, picks });
const parts = (values: number[]) => new Map(values.map((value, k) => [k, value]));

test('admissibleSplit: certain units are fixed and only a genuine exact tie is left open', () => {
  const weights = (values: number[]) => new Map(values.map((value, k) => [k, value]));
  assert.deepEqual(admissibleSplit(1, weights([100, 100])), split([[0, 0], [1, 0]], [0, 1], 1));
  // Two units over two equal lines: both certain, no tie.
  assert.deepEqual(admissibleSplit(2, weights([100, 100, 200])), split([[0, 0], [1, 0], [2, 1]], [0, 1], 1));
  assert.deepEqual(admissibleSplit(3, weights([100, 100, 100, 100])), split([[0, 0], [1, 0], [2, 0], [3, 0]], [0, 1, 2, 3], 3));
  assert.deepEqual(admissibleSplit(5, weights([300, 200])), split([[0, 3], [1, 2]]));
  // A larger remainder takes its unit for certain before the tie.
  assert.deepEqual(admissibleSplit(4, weights([500, 300, 300])), split([[0, 2], [1, 1], [2, 1]]));
  assert.deepEqual(admissibleSplit(0, weights([100, 100])), split([[0, 0], [1, 0]]));
  assert.deepEqual(admissibleSplit(2, weights([0, 0])), split([[0, 1], [1, 1]]), 'no weight: equal shares');
});

test('jointlyAdmissible: individual bounds are not enough; the tie choices must fit together', () => {
  const uses = [split([[0, 0], [1, 0]], [0, 1], 1), split([[2, 0], [3, 0]], [2, 3], 1)];
  assert.equal(jointlyAdmissible(uses, parts([1, 1, 0, 0])), false, 'the reported allocation');
  assert.equal(jointlyAdmissible(uses, parts([0, 0, 1, 1])), false);
  for (const ok of [[1, 0, 1, 0], [1, 0, 0, 1], [0, 1, 1, 0], [0, 1, 0, 1]]) assert.equal(jointlyAdmissible(uses, parts(ok)), true, String(ok));
  assert.equal(jointlyAdmissible(uses, parts([1, 0, 1, 1])), false, 'one unit too many');
  assert.equal(jointlyAdmissible(uses, parts([1, 0, 0, 0])), false, 'one unit too few');
  // A line shared by two uses' ties (several quantities on one line) can take a unit from each.
  const shared = [split([[0, 0], [1, 0]], [0, 1], 1), split([[1, 0], [2, 0]], [1, 2], 1)];
  for (const ok of [[1, 1, 0], [1, 0, 1], [0, 2, 0], [0, 1, 1]]) assert.equal(jointlyAdmissible(shared, parts(ok)), true, String(ok));
  assert.equal(jointlyAdmissible(shared, parts([2, 0, 0])), false);
  assert.equal(jointlyAdmissible(shared, parts([0, 0, 2])), false);
  // One use cannot give the same line two tie units.
  assert.equal(jointlyAdmissible([split([[0, 0], [1, 0], [2, 0]], [0, 1, 2], 2)], parts([2, 0, 0])), false);
  // An assignment that needs a unit moved: use 0 first takes line 1, then must give it up to use 1.
  const chain = [split([[0, 0], [1, 0]], [1, 0], 1), split([[1, 0]], [1], 1)];
  assert.equal(jointlyAdmissible(chain, parts([1, 1])), true);
  assert.equal(jointlyAdmissible(chain, parts([0, 2])), true, "both uses give line 1 their unit");
  assert.equal(jointlyAdmissible(chain, parts([2, 0])), false);
});

test('jointlyAdmissible agrees with enumerating every combination of every use’s admissible splits', () => {
  let seed = 11;
  const next = (n: number) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed % n; };
  for (let run = 0; run < 3000; run++) {
    const lines = 2 + next(4);
    const splits = Array.from({ length: 1 + next(4) }, () => {
      const members = [...new Set(Array.from({ length: 1 + next(3) }, () => next(lines)))];
      const tied = members.filter(() => next(2));
      return split(members.map(k => [k, next(3)] as [number, number]), tied, tied.length ? next(tied.length + 1) : 0);
    });
    // Every combination by brute force.
    let reachable = new Set([JSON.stringify(Array(lines).fill(0))]);
    for (const s of splits) {
      const options: number[][] = [];
      for (let mask = 0; mask < 1 << s.tied.length; mask++) {
        if ([...Array(s.tied.length).keys()].filter(b => mask >> b & 1).length !== s.picks) continue;
        const vector = Array(lines).fill(0);
        for (const [k, v] of s.fixed) vector[k] += v;
        s.tied.forEach((k, b) => { if (mask >> b & 1) vector[k]++; });
        options.push(vector);
      }
      reachable = new Set([...reachable].flatMap(key => options.map(option => JSON.stringify((JSON.parse(key) as number[]).map((v, k) => v + option[k])))));
    }
    const candidate = Array.from({ length: lines }, () => next(5));
    const target = next(3) ? JSON.parse([...reachable][next(reachable.size)]) as number[] : candidate;
    assert.equal(jointlyAdmissible(splits, parts(target)), reachable.has(JSON.stringify(target)), JSON.stringify({ splits: splits.map(s => ({ ...s, fixed: [...s.fixed] })), target }));
  }
});
