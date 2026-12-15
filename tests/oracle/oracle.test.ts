/**
 * Unit tests of the oracle itself, against values derived by hand. These do
 * not run TripTab.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { offerDetail, offerParts, printedParts, printedSplit, printedPercent, receiptOfferSaving, savingOfUse } from './offers';
import { allocateUnits, expectedEntry, ledgerBalances, PolicyUndefined, quantumOf, settlementTotal } from './policy';
import { Rng } from './prng';
import { Q, sum } from './rational';
import type { Adjustment, Expense, Trip } from './types';

const b = (n: number) => BigInt(n);
const ids = (...names: string[]) => names.map(name => ({ id: name, name }));
const expense = (rest: Partial<Expense>): Expense => ({
  id: 'e', title: 'e', date: '2026-10-01', currency: 'GBP', payer: 'a', tax: 0, tip: 0, discount: 0, items: [], ...rest,
});
const trip = (rest: Partial<Trip>): Trip => ({ id: 't', name: 't', currency: 'GBP', members: ids('a', 'b', 'c'), expenses: [], drafts: [], payments: [], ...rest });

describe('exact rationals', () => {
  test('decimal parsing is exact, including exponent notation', () => {
    assert.ok(Q.decimal('0.1').add(Q.decimal('0.2')).eq(Q.decimal('0.3')));
    assert.equal(Q.decimal(5.2e-7).toString(), '13/25000000');
    assert.equal(Q.decimal('157.44').toString(), '3936/25');
    assert.equal(Q.decimal('-1.50').toString(), '-3/2');
    assert.throws(() => Q.decimal('1,5'));
  });
  test('floor, ceil, fractional part and half-up rounding', () => {
    assert.equal(Q.of(7, 2).floor(), b(3));
    assert.equal(Q.of(-7, 2).floor(), b(-4));
    assert.equal(Q.of(-7, 2).ceil(), b(-3));
    assert.equal(Q.of(-7, 2).frac().toString(), '1/2');
    assert.equal(Q.of(5, 2).roundHalfUp(), b(3));
    assert.equal(Q.of(-5, 2).roundHalfUp(), b(-3));
    assert.equal(Q.of(249, 100).roundHalfUp(), b(2));
  });
  test('comparison is exact where floating point is not', () => {
    const third = Q.of(1, 3);
    const nearly = Q.of(10 ** 15, 3 * 10 ** 15 + 1);
    assert.equal(nearly.cmp(third), -1);
    assert.equal(1e15 / (3e15 + 1) < 1 / 3, true); // floats also see it, but:
    const a = Q.of(1, 3).add(Q.of(1, 10 ** 15).mul(Q.of(1, 10 ** 15)));
    assert.equal(a.cmp(third), 1); // a difference of 10^-30: invisible to floats
    assert.equal(sum([Q.of(1, 3), Q.of(1, 3), Q.of(1, 3)]).eq(Q.one), true);
  });
  test('rejects unsafe integers', () => {
    assert.throws(() => Q.of(2 ** 60));
  });
});

describe('seeded generator', () => {
  test('is deterministic per seed', () => {
    const a = new Rng(1001);
    const c = new Rng(1001);
    const left = Array.from({ length: 20 }, () => a.u32());
    assert.deepEqual(left, Array.from({ length: 20 }, () => c.u32()));
    assert.notDeepEqual(left, Array.from({ length: 20 }, () => new Rng(1002).u32()));
  });
  test('int stays in range', () => {
    const r = new Rng(7);
    for (let k = 0; k < 1000; k++) {
      const v = r.int(-3, 3);
      assert.ok(v >= -3 && v <= 3 && Number.isInteger(v));
    }
  });
});

describe('allocation (policy rule 8)', () => {
  const units = (entries: [string, Q][]) => new Map(entries);
  test('whole units, then descending exact remainder', () => {
    const r = allocateUnits(b(1000), units([['a', Q.of(1000, 7)], ['b', Q.of(2000, 7)], ['c', Q.of(4000, 7)]]));
    assert.deepEqual([...r.floor.values()], [b(142), b(285), b(571)]);
    assert.deepEqual([...r.pinnedExtra].sort(), ['a', 'b']);
    assert.equal(r.tie, null);
  });
  test('an exact tie straddling the remaining units is reported, not resolved', () => {
    const r = allocateUnits(b(10), units([['c', Q.of(10, 3)], ['a', Q.of(10, 3)], ['b', Q.of(10, 3)]]));
    assert.deepEqual(r.tie, { members: ['a', 'b', 'c'], extraUnits: 1 });
    assert.equal(r.pinnedExtra.size, 0);
  });
  test('a tie group that fits entirely is not a tie', () => {
    // Remainders 0.75, 0.75, 0.25, 0.25 and two units left: both 0.75s get one. No tie.
    const r = allocateUnits(b(2), units([['a', Q.of(3, 4)], ['b', Q.of(3, 4)], ['c', Q.of(1, 4)], ['d', Q.of(1, 4)]]));
    assert.deepEqual([...r.pinnedExtra].sort(), ['a', 'b']);
    assert.equal(r.tie, null);
    // Remainders 0.75, 0.5, 0.5, 0.25 and two units left: 0.75 gets one, the 0.5s tie for the other.
    const s = allocateUnits(b(2), units([['a', Q.of(1, 2)], ['b', Q.of(1, 2)], ['c', Q.of(3, 4)], ['d', Q.of(1, 4)]]));
    assert.deepEqual([...s.pinnedExtra], ['c']);
    assert.deepEqual(s.tie, { members: ['a', 'b'], extraUnits: 1 });
  });
  test('remainders 10^-30 apart are not a tie', () => {
    const tiny = Q.of(1, 10 ** 15).mul(Q.of(1, 10 ** 15));
    const r = allocateUnits(b(1), units([['a', Q.of(1, 2).sub(tiny)], ['b', Q.of(1, 2).add(tiny)]]));
    assert.deepEqual([...r.pinnedExtra], ['b']);
    assert.equal(r.tie, null);
  });
});

describe('settlement total (policy rule 7)', () => {
  test('same currency: the receipt total itself', () => {
    assert.equal(settlementTotal(expense({}), 'GBP', Q.of(1234)), b(1234));
    assert.throws(() => settlementTotal(expense({}), 'GBP', Q.of(2469, 2)), PolicyUndefined);
  });
  test('foreign: converted once, half-up to the settlement quantum', () => {
    assert.equal(settlementTotal(expense({ currency: 'EUR', fx: { rate: 0.85, asOf: 'x', source: 'manual' } }), 'GBP', Q.of(1001)), b(851)); // 850.85
    assert.equal(settlementTotal(expense({ currency: 'EUR', fx: { rate: 157.44, asOf: 'x', source: 'manual' } }), 'JPY', Q.of(1000)), b(157400)); // ¥1,574.40
    assert.equal(settlementTotal(expense({ currency: 'EUR', fx: { rate: 157.45, asOf: 'x', source: 'manual' } }), 'JPY', Q.of(1000)), b(157500)); // ¥1,574.50 rounds up
    assert.equal(settlementTotal(expense({ currency: 'EUR', bankAmount: 860 }), 'GBP', Q.of(1000)), b(860));
  });
  test('ISO 4217 quanta', () => {
    assert.equal(quantumOf('GBP'), 1);
    for (const currency of ['JPY', 'KRW', 'VND', 'ISK', 'CLP']) assert.equal(quantumOf(currency), 100);
  });
});

describe('receipt entitlement', () => {
  test('named amounts are combined exactly before rounding (fixture 1193 shape)', () => {
    const e = expense({
      items: [{ id: 'i0', name: 'x', amount: 56024, members: ['a', 'b'] }, { id: 'i1', name: 'y', amount: 3, members: ['a', 'b'] }, { id: 'i2', name: 'z', amount: 664, members: ['a', 'b'] }],
      adjustments: [{ id: 'n', kind: 'charge', amount: 649, scope: { type: 'receipt' }, memberSplit: { mode: 'equal', memberIds: ['a', 'b'] } }],
    });
    const r = expectedEntry(e, trip({ members: ids('a', 'b') }));
    assert.equal(r.total, 57340);
    assert.deepEqual(Object.fromEntries(r.pinned), { a: 28670, b: 28670 });
  });
  test('whole-bill percentages, and equal intent overriding them (F1)', () => {
    const e = expense({ id: 'f1', items: [{ id: 'i', name: 'x', amount: 60000, members: ['a', 'b', 'c'] }], percentages: { a: 33.34, b: 33.33, c: 33.33 } });
    const t = trip({});
    assert.deepEqual(Object.fromEntries(expectedEntry(e, t).pinned), { a: 20004, b: 19998, c: 19998 });
    assert.deepEqual(Object.fromEntries(expectedEntry(e, t, { intent: { equalAmong: { f1: ['a', 'b', 'c'] } } }).pinned), { a: 20000, b: 20000, c: 20000 });
  });
  test('a discount larger than its base is undefined, not guessed', () => {
    const e = expense({ items: [{ id: 'i', name: 'x', amount: 100, members: ['a'] }], adjustments: [{ id: 'd', kind: 'discount', amount: 200, scope: { type: 'receipt' } }] });
    assert.throws(() => expectedEntry(e, trip({})), PolicyUndefined);
  });
});

describe('printed receipt lines', () => {
  test('largest remainder, ties by line position', () => {
    assert.deepEqual(printedParts(b(300), [{ position: 0, weight: b(600) }, { position: 1, weight: b(300) }]), [b(200), b(100)]);
    assert.deepEqual(printedParts(b(1), [{ position: 0, weight: b(1) }, { position: 1, weight: b(1) }]), [b(1), b(0)]);
    // ¥10 over ¥5 + ¥71 lines, whole yen: exact ¥0.66 and ¥9.34, so ¥1 and ¥9.
    assert.deepEqual(printedParts(b(1000), [{ position: 0, weight: b(500) }, { position: 1, weight: b(7100) }], b(100)), [b(100), b(900)]);
  });
  test('an exact tie between printed lines is reported with who may take how many units', () => {
    // 1p over two equal lines: 0.5p each. Line order gives it to line 0; the tie says either may take it.
    assert.deepEqual(printedSplit(b(1), [{ position: 0, weight: b(300) }, { position: 1, weight: b(300) }]),
      { parts: [b(1), b(0)], tie: { indexes: [0, 1], extra: 1, floor: [b(0), b(0)] } });
    // 2p over three equal lines: two of the three take a penny.
    assert.deepEqual(printedSplit(b(2), [0, 1, 2].map(position => ({ position, weight: b(100) }))).tie,
      { indexes: [0, 1, 2], extra: 2, floor: [b(0), b(0), b(0)] });
    // 10p over 1:1:2: 2.5, 2.5, 5; the 5p line is untied and pinned.
    assert.deepEqual(printedSplit(b(10), [{ position: 0, weight: b(1) }, { position: 1, weight: b(1) }, { position: 2, weight: b(2) }]),
      { parts: [b(3), b(2), b(5)], tie: { indexes: [0, 1], extra: 1, floor: [b(2), b(2)] } });
    // A tie that fits wholly in the remaining units, or distinct remainders, is no tie.
    assert.equal(printedSplit(b(2), [{ position: 0, weight: b(1) }, { position: 1, weight: b(1) }]).tie, null);
    assert.equal(printedSplit(b(3), [{ position: 0, weight: b(600) }, { position: 1, weight: b(300) }]).tie, null);
    // Whole yen: ¥1 over two equal lines ties in units of 100 hundredths.
    assert.deepEqual(printedSplit(b(100), [{ position: 0, weight: b(500) }, { position: 1, weight: b(500) }], b(100)),
      { parts: [b(100), b(0)], tie: { indexes: [0, 1], extra: 1, floor: [b(0), b(0)] } });
  });
  test('offer detail: uses as stated, each use\'s printed saving, its parts and ties by item', () => {
    const line = (id: string, position: number, price: number) => ({ id, position, price: b(price) });
    const lines = new Map([['p', line('p', 0, 350)], ['q', line('q', 1, 300)], ['r', line('r', 2, 200)], ['s', line('s', 3, 200)]]);
    // Any two for £5, applied to the whole use: £6.50 → £1.50 saved, split 81/69; £4 → no saving.
    const twoForFive: Adjustment = { id: 'o', kind: 'discount', rule: { version: 1, buy: 2, benefit: 'price', value: 500 }, scope: { type: 'items', itemIds: ['p', 'q', 'r', 's'] } };
    const detail = offerDetail(twoForFive, lines, [['p', 'q'], ['r', 's']]);
    assert.deepEqual(detail.uses, [{ items: ['p', 'q'], saving: b(150) }, { items: ['r', 's'], saving: b(0) }]);
    assert.deepEqual(Object.fromEntries(detail.parts), { p: b(81), q: b(69), r: b(0), s: b(0) });
    assert.deepEqual(detail.ties, []);
    // £1 off any two at £2 each: 50p each, an even split; £1.01 off ties on the last penny.
    const off = (value: number): Adjustment => ({ id: 'o', kind: 'discount', rule: { version: 1, buy: 2, benefit: 'amount', value }, scope: { type: 'items', itemIds: ['r', 's'] } });
    assert.deepEqual(offerDetail(off(100), lines, [['r', 's']]).ties, []);
    const tied = offerDetail(off(101), lines, [['r', 's']]);
    assert.deepEqual(tied.ties.map(t => ({ items: t.items, extra: t.extra, floor: Object.fromEntries(t.floor) })), [{ items: ['r', 's'], extra: 1, floor: { r: b(50), s: b(50) } }]);
    assert.deepEqual(Object.fromEntries(tied.parts), { r: b(51), s: b(50) });
  });
  test('percentages print half-up in the receipt quantum', () => {
    assert.equal(printedPercent(b(1500), 10), b(150));
    assert.equal(printedPercent(b(1005), 10), b(101)); // 100.5 → 101
    assert.equal(printedPercent(b(1500), 10, b(100)), b(200)); // ¥15 × 10% = ¥1.50 → ¥2
  });
  test('offer savings per use', () => {
    const line = (id: string, position: number, price: number) => ({ id, position, price: b(price) });
    const bogof = { version: 1 as const, buy: 2, cheapest: 1, benefit: 'price' as const, value: 0, pairing: 'highest-lowest' as const };
    assert.equal(savingOfUse(bogof, [line('x', 0, 1000), line('y', 1, 50)]).saving, b(50));
    assert.equal(savingOfUse({ version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 100 }, [line('x', 0, 600), line('y', 1, 50)]).saving, b(0));
    assert.equal(savingOfUse({ version: 1, buy: 2, benefit: 'price', value: 500 }, [line('x', 0, 350), line('y', 1, 300)]).saving, b(150));
    assert.throws(() => savingOfUse(bogof, [line('x', 0, 300), line('y', 1, 300), line('z', 2, 300)]));
    const adjustment: Adjustment = { id: 'o', kind: 'discount', rule: { version: 1, buy: 2, cheapest: 1, benefit: 'amount', value: 100 }, rewardOnly: true, scope: { type: 'items', itemIds: ['p', 'q', 'r', 's'] } };
    const lines = new Map([['p', line('p', 0, 1000)], ['q', line('q', 1, 800)], ['r', line('r', 2, 600)], ['s', line('s', 3, 200)]]);
    assert.deepEqual(Object.fromEntries(offerParts(adjustment, lines, [['p', 'q'], ['r', 's']])), { q: b(100), s: b(100) }); // only rewarded portions get a part
    assert.equal(receiptOfferSaving({ version: 1, benefit: 'percent', value: 10 }, b(1005)), b(101));
  });
});

describe('ledger (policy rule 9)', () => {
  test('payer credit, share debits and payments by member ID', () => {
    const t = trip({ payments: [{ id: 'p', from: 'b', to: 'a', amount: 100, date: 'x' }] });
    const balances = ledgerBalances(t, [{ payer: 'a', total: 300, shares: new Map([['a', 100], ['b', 100], ['c', 100]]) }]);
    assert.deepEqual(Object.fromEntries(balances), { a: b(100), b: b(0), c: b(-100) });
    assert.throws(() => ledgerBalances(t, [{ payer: 'zz', total: 1, shares: new Map() }]));
  });
});
