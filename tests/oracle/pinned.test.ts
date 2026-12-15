/**
 * Hand-derived expected vectors (package 2.1). Each case states its working,
 * so a reviewer can check the expected values without running any code.
 *
 * Two assertions per case:
 *  - the oracle must give exactly the hand-derived values (blocking);
 *  - TripTab's write path (`stamped`) must meet the policy (blocking), unless
 *    the case is a registered known defect. A known defect asserts TripTab's
 *    current, wrong result; when the remediation lands that assertion fails
 *    and the case must be converted to a blocking one (see README).
 *  - A known defect that package 1.6 contains (`contained`) asserts both that
 *    the write path refuses it as a new entry and the wrong result an entry
 *    already stored under its rule still gets, until package 3.2.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { judge } from './compare';
import { loadClass } from './corpus';
import { expectedEntry } from './policy';
import { observe, writeRefusal } from './triptab';
import type { Adjustment, Expense, Fixture, Intent, Trip } from './types';
import { loadRegister } from './register';

const NAMES = ['ada', 'ben', 'cam', 'dan'];
/** Package 1.6's refusal of a new multi-use offer whose line parts are not what it means (lib/offer-containment.ts). */
const CONTAINED = (uses: number) => new RegExp(`is used ${uses} times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items\\.`);
const member = (name: string) => ({ id: `id-${name}`, name: name[0].toUpperCase() + name.slice(1) });
const id = (name: string) => `id-${name}`;

type Line = [amount: number, owners: string[]];
function fixture(name: string, options: {
  currency?: string; receiptCurrency?: string; lines: Line[]; adjustments?: Adjustment[]; rate?: number;
  extra?: Partial<Expense>; intent?: Intent; people?: number;
}): Fixture {
  const people = NAMES.slice(0, options.people ?? NAMES.length).map(member);
  const expense: Expense = {
    id: `pinned-${name}`, title: name, date: '2026-10-01', currency: options.receiptCurrency ?? options.currency ?? 'GBP',
    payer: id('ada'), tax: 0, tip: 0, discount: 0,
    items: options.lines.map(([amount, owners], k) => ({ id: `i${k}`, name: `Line ${k}`, amount, members: owners.map(id) })),
    ...(options.adjustments ? { adjustments: options.adjustments } : {}),
    ...(options.rate ? { fx: { rate: options.rate, asOf: '2026-10-01', source: 'manual' as const } } : {}),
    ...options.extra,
  };
  const trip: Trip = { id: `trip-${name}`, name, currency: options.currency ?? 'GBP', members: people, expenses: [expense], drafts: [], payments: [] };
  return { id: `pinned/${name}`, class: 'pinned', seed: 0, index: 0, tags: [], trip, intent: options.intent ?? {} };
}
const byName = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([name, v]) => [id(name), v]));

type Case = {
  fixture: Fixture;
  why: string;
  total: number;
  pinned: Record<string, number>;
  tie?: { members: string[]; extraUnits: number; floor: number };
  /** Hand-derived receipt lines (receipt hundredths), by adjustment ID and item ID. */
  lines?: {
    amounts: Record<string, number>;
    parts?: Record<string, Record<string, number>>;
    net: Record<string, number>;
    /** Offer uses as stated: [sorted item IDs, saving]. */
    uses?: Record<string, [string[], number][]>;
    /** Exact ties in a printed split: no approved rule picks the line, so any admissible resolution passes. */
    ties?: Record<string, { items: string[]; extra: number }>;
  };
  /** Registered defect: TripTab's current (wrong) shares by name, and its current line parts where those are wrong too. */
  known?: {
    register: string; observed: Record<string, number>; parts?: Record<string, Record<string, number>>;
    /** Package 1.6 refuses this case as a new entry; the known wrong result is then asserted on an
     * entry already stored under `mode`, the rule the write path stamped on it before 1.6. */
    contained?: { refusal: RegExp; mode: 'receipt-offers' };
  };
};

const offer = (lines: number[], rest: Partial<Adjustment>): Adjustment => ({ id: 'offer', kind: 'discount', scope: { type: 'items', itemIds: lines.map(k => `i${k}`) }, ...rest });
const BOGOF = { version: 1 as const, buy: 2, cheapest: 1, benefit: 'price' as const, value: 0, pairing: 'highest-lowest' as const };
const SECOND_FOR_1 = { ...BOGOF, value: 100 };

const fixture1193 = loadClass('review-f2').find(f => f.id === 'review-f2/1001/1193')!;
const [p0, p1] = fixture1193.trip.members.map(m => m.id);

const CASES: Case[] = [
  {
    fixture: fixture1193,
    why: 'Items 560.24 + 0.03 + 6.64 = 566.91 shared by both: 283.455 each. The named £6.49 charge is shared equally: 3.245 each. Exact entitlement 286.70 each, no remainder.',
    total: 57340, pinned: { [p0]: 28670, [p1]: 28670 },
    lines: { amounts: { 'e001193-647c7374-n0': 649 }, net: { 'e001193-647c7374-i0': 56024, 'e001193-647c7374-i1': 3, 'e001193-647c7374-i2': 664 } },
    known: { register: 'F2', observed: { [p0]: 28671, [p1]: 28669 } },
  },
  {
    fixture: fixture('ten-three-ways', { lines: [[1000, ['ada', 'ben', 'cam']]], people: 3 }),
    why: '£10 / 3 = 3.333…: 3.33 each and one penny left. The three remainders are identical, an exact tie: any one person may get it (package 3.1 defines who).',
    total: 1000, pinned: {}, tie: { members: ['ada', 'ben', 'cam'], extraUnits: 1, floor: 333 },
  },
  {
    fixture: fixture('two-items-two-people', { lines: [[35, ['ada', 'ben']], [129, ['ada', 'ben']]], people: 2 }),
    why: '(0.35 + 1.29) / 2 = 0.82 each exactly. Rounding each item first (0.175, 0.645) would give 0.83 / 0.81.',
    total: 164, pinned: { ada: 82, ben: 82 },
  },
  {
    fixture: fixture('weighted-remainders', { lines: [[1000, ['ada', 'ben', 'cam']]], people: 3, extra: { items: [{ id: 'i0', name: 'Line 0', amount: 1000, members: [id('ada'), id('ben'), id('cam')], units: { total: 7, allocations: { [id('ada')]: 1, [id('ben')]: 2, [id('cam')]: 4 } } }] } }),
    why: '£10 by units 1:2:4: 142.857…p, 285.714…p, 571.428…p. Floors 142 + 285 + 571 = 998p; remainders 0.857, 0.714, 0.429: the two pence go to Ada and Ben.',
    total: 1000, pinned: { ada: 143, ben: 286, cam: 571 },
  },
  {
    fixture: fixture('near-tie', { lines: [[1, ['ada', 'ben']]], people: 2, extra: { items: [{ id: 'i0', name: 'Line 0', amount: 1, members: [id('ada'), id('ben')], units: { total: 1000000, allocations: { [id('ada')]: 500000.000001, [id('ben')]: 499999.999999 } } }] } }),
    why: 'One penny by units 500000.000001 : 499999.999999. Remainders 0.500000000001 and 0.499999999999 differ by 2 × 10⁻¹²: not a tie, so the penny is Ada\'s.',
    total: 1, pinned: { ada: 1, ben: 0 },
  },
  {
    fixture: fixture('yen-three-ways', { currency: 'JPY', lines: [[100000, ['ada', 'ben', 'cam']]], people: 3 }),
    why: '¥1,000 / 3 = ¥333.33…; yen are whole units: ¥333 each and one yen left, an exact tie.',
    total: 100000, pinned: {}, tie: { members: ['ada', 'ben', 'cam'], extraUnits: 1, floor: 33300 },
  },
  {
    fixture: fixture('euro-to-pound', { currency: 'GBP', receiptCurrency: 'EUR', rate: 0.85, lines: [[1000, ['ada', 'ben', 'cam']]], people: 3 }),
    why: '€10.00 at 0.85 = £8.50, converted once. £8.50 / 3 = 2.833…: 2.83 each and one penny left, an exact tie.',
    total: 850, pinned: {}, tie: { members: ['ada', 'ben', 'cam'], extraUnits: 1, floor: 283 },
  },
  {
    fixture: fixture('euro-to-yen-two', { currency: 'JPY', receiptCurrency: 'EUR', rate: 157.44, lines: [[1000, ['ada', 'ben']]], people: 2 }),
    why: '€10.00 at 157.44 = ¥1,574.40, rounded to whole yen: ¥1,574. ¥787 each.',
    total: 157400, pinned: { ada: 78700, ben: 78700 },
  },
  {
    fixture: fixture('euro-to-yen-three', { currency: 'JPY', receiptCurrency: 'EUR', rate: 157.44, lines: [[1000, ['ada', 'ben', 'cam']]], people: 3 }),
    why: '¥1,574 / 3 = ¥524.67: ¥524 each and two yen left, the remainders tie.',
    total: 157400, pinned: {}, tie: { members: ['ada', 'ben', 'cam'], extraUnits: 2, floor: 52400 },
  },
  {
    fixture: fixture('pound-to-dong-uneven', { currency: 'VND', receiptCurrency: 'GBP', rate: 32000, lines: [[835, ['ada']], [400, ['ben']]], people: 2 }),
    why: '£12.35 at 32,000 = ₫395,200. Ada 8.35/12.35 × 395,200 = ₫267,200; Ben ₫128,000. Both exact.',
    total: 39520000, pinned: { ada: 26720000, ben: 12800000 },
  },
  {
    fixture: fixture('pound-to-dong-thirds', { currency: 'VND', receiptCurrency: 'GBP', rate: 32000, lines: [[1235, ['ada', 'ben', 'cam']]], people: 3 }),
    why: '₫395,200 / 3 = ₫131,733.33: ₫131,733 each and one dong left, an exact tie.',
    total: 39520000, pinned: {}, tie: { members: ['ada', 'ben', 'cam'], extraUnits: 1, floor: 13173300 },
  },
  {
    fixture: fixture('equal-intent-600', { lines: [[60000, ['ada', 'ben', 'cam']]], people: 3, extra: { percentages: { [id('ada')]: 33.34, [id('ben')]: 33.33, [id('cam')]: 33.33 } }, intent: { equalAmong: { 'pinned-equal-intent-600': [id('ada'), id('ben'), id('cam')] } } }),
    why: '"Split equally" on £600 between three: £200 each (plan 3.1 acceptance). The editor stores it as 33.34 / 33.33 / 33.33 %.',
    total: 60000, pinned: { ada: 20000, ben: 20000, cam: 20000 },
    known: { register: 'F1', observed: { ada: 20004, ben: 19998, cam: 19998 } },
  },
  // Promotions: the review's hand-checked cases (FINANCIAL_CROSSCHECK.md §6).
  {
    fixture: fixture('bogof-preset', { lines: [[1000, ['ada']], [800, ['ben']], [600, ['cam']], [50, ['dan']]], adjustments: [offer([0, 1, 2, 3], { rule: BOGOF, rewardOnly: true })], intent: { offerUses: { offer: [['i0', 'i3'], ['i1', 'i2']] } } }),
    why: 'Pairs (10, 0.50) and (8, 6): the cheaper item of each pair is free, and the saving goes to it.',
    total: 1800, pinned: { ada: 1000, ben: 800, cam: 0, dan: 0 },
    lines: { amounts: { offer: 650 }, parts: { offer: { i0: 0, i1: 0, i2: 600, i3: 50 } }, net: { i0: 1000, i1: 800, i2: 0, i3: 0 }, uses: { offer: [[['i0', 'i3'], 50], [['i1', 'i2'], 600]] } },
  },
  {
    fixture: fixture('second-for-a-pound', { lines: [[1000, ['ada']], [800, ['ben']], [600, ['cam']], [200, ['dan']]], adjustments: [offer([0, 1, 2, 3], { rule: SECOND_FOR_1, rewardOnly: true })], intent: { offerUses: { offer: [['i0', 'i3'], ['i1', 'i2']] } } }),
    why: 'Pairs (10, 2) and (8, 6): each cheaper item costs £1.',
    total: 2000, pinned: { ada: 1000, ben: 800, cam: 100, dan: 100 },
    lines: { amounts: { offer: 600 }, parts: { offer: { i0: 0, i1: 0, i2: 500, i3: 100 } }, net: { i0: 1000, i1: 800, i2: 100, i3: 100 }, uses: { offer: [[['i0', 'i3'], 100], [['i1', 'i2'], 500]] } },
  },
  {
    fixture: fixture('custom-cheapest-at-a-pound', { lines: [[1000, ['ada']], [800, ['ben']], [600, ['cam']], [50, ['dan']]], adjustments: [offer([0, 1, 2, 3], { rule: { version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 100 }, rewardOnly: true })], intent: { offerUses: { offer: [['i0', 'i1'], ['i2', 'i3']] } } }),
    why: 'Uses (10, 8) and (6, 0.50). 8 drops to £1 and saves 7; 0.50 is already below £1 and saves nothing, so it gets none of the 7.',
    total: 1750, pinned: { ada: 1000, ben: 100, cam: 600, dan: 50 },
    lines: { amounts: { offer: 700 }, parts: { offer: { i0: 0, i1: 700, i2: 0, i3: 0 } }, net: { i0: 1000, i1: 100, i2: 600, i3: 50 }, uses: { offer: [[['i0', 'i1'], 700], [['i2', 'i3'], 0]] } },
    known: { register: 'D1', observed: { ada: 1000, ben: 141, cam: 600, dan: 9 }, parts: { offer: { i0: 0, i1: 659, i2: 0, i3: 41 } }, contained: { refusal: CONTAINED(2), mode: 'receipt-offers' } },
  },
  {
    fixture: fixture('custom-pound-off-cheaper', { lines: [[1000, ['ada']], [800, ['ben']], [600, ['cam']], [200, ['dan']]], adjustments: [offer([0, 1, 2, 3], { rule: { version: 1, buy: 2, cheapest: 1, benefit: 'amount', value: 100 }, rewardOnly: true })], intent: { offerUses: { offer: [['i0', 'i1'], ['i2', 'i3']] } } }),
    why: 'Each use saves £1 on its cheaper portion: 8 → 7 and 2 → 1.',
    total: 2400, pinned: { ada: 1000, ben: 700, cam: 600, dan: 100 },
    lines: { amounts: { offer: 200 }, parts: { offer: { i0: 0, i1: 100, i2: 0, i3: 100 } }, net: { i0: 1000, i1: 700, i2: 600, i3: 100 }, uses: { offer: [[['i0', 'i1'], 100], [['i2', 'i3'], 100]] } },
    known: { register: 'D1', observed: { ada: 1000, ben: 640, cam: 600, dan: 160 }, parts: { offer: { i0: 0, i1: 160, i2: 0, i3: 40 } }, contained: { refusal: CONTAINED(2), mode: 'receipt-offers' } },
  },
  {
    fixture: fixture('two-for-five', { lines: [[350, ['ada']], [300, ['ada']], [280, ['ben']], [250, ['ben']]], people: 2, adjustments: [offer([0, 1, 2, 3], { rule: { version: 1, buy: 2, benefit: 'price', value: 500 } })], intent: { offerUses: { offer: [['i0', 'i1'], ['i2', 'i3']] } } }),
    why: 'Two deals of 2 for £5: Ada bought 3.50 + 3.00 and Ben 2.80 + 2.50. Each pays £5 for their own deal.',
    total: 1000, pinned: { ada: 500, ben: 500 },
    // 150 over 350 : 300 is 80.77 / 69.23, so 81 / 69; 30 over 280 : 250 is 15.85 / 14.15, so 16 / 14.
    lines: { amounts: { offer: 180 }, parts: { offer: { i0: 81, i1: 69, i2: 16, i3: 14 } }, net: { i0: 269, i1: 231, i2: 264, i3: 236 }, uses: { offer: [[['i0', 'i1'], 150], [['i2', 'i3'], 30]] } },
    known: { register: 'D1', observed: { ada: 551, ben: 449 }, parts: { offer: { i0: 53, i1: 46, i2: 43, i3: 38 } }, contained: { refusal: CONTAINED(2), mode: 'receipt-offers' } },
  },
  {
    fixture: fixture('coupon-then-basket', { lines: [[600, ['ada']], [300, ['ben']], [900, ['cam']]], people: 3, adjustments: [offer([0, 1], { amount: 300 }), { id: 'basket', kind: 'discount', percent: 10, scope: { type: 'receipt' } }] }),
    why: 'The £3 coupon reduces 6 and 3 in proportion, to 4 and 2. The 10% voucher applies to the remaining £15 (printed £1.50), shared by net items: 3.60 / 1.80 / 8.10.',
    total: 1350, pinned: { ada: 360, ben: 180, cam: 810 },
    lines: { amounts: { offer: 300, basket: 150 }, parts: { offer: { i0: 200, i1: 100 } }, net: { i0: 400, i1: 200, i2: 900 } },
  },
  {
    fixture: fixture('penny-coupon-tie', { lines: [[300, ['ada']], [300, ['ben']]], people: 2, adjustments: [offer([0, 1], { amount: 1 })] }),
    why: 'A 1p coupon over two £3 lines: each line\'s exact part is 0.5p, an exact tie. No approved rule says which printed line carries the penny, so either is admissible; the member shares follow the line TripTab printed it on. By receipt line order it is line 0: Ada 2.99, Ben 3.00.',
    total: 599, pinned: { ada: 299, ben: 300 },
    lines: { amounts: { offer: 1 }, parts: { offer: { i0: 1, i1: 0 } }, net: { i0: 299, i1: 300 }, ties: { offer: { items: ['i0', 'i1'], extra: 1 } } },
  },
];

const resolve = (values: Record<string, number>, f: Fixture) => (f.class === 'pinned' ? byName(values) : values);
const stamped = loadRegister('stamped');
const big = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, BigInt(v)]));

describe('pinned expected vectors', () => {
  for (const c of CASES) {
    const f = c.fixture;
    test(`${f.id}: oracle gives the hand-derived allocation`, () => {
      const entry = expectedEntry(f.trip.expenses[0], f.trip, f);
      assert.equal(entry.total, c.total, c.why);
      assert.deepEqual(Object.fromEntries(entry.pinned), resolve(c.pinned, f), c.why);
      if (c.tie) {
        assert.ok(entry.tie, c.why);
        assert.deepEqual(entry.tie.members, c.tie.members.map(id).sort(), c.why);
        assert.equal(entry.tie.extraUnits, c.tie.extraUnits, c.why);
        for (const name of c.tie.members) assert.equal(entry.tie.floor.get(id(name)), c.tie.floor, c.why);
      } else assert.equal(entry.tie, null, c.why);
      if (!c.lines) { assert.equal(entry.lines.adjustments.size, 0); return; }
      const lines = entry.lines;
      assert.deepEqual(Object.fromEntries(lines.net), big(c.lines.net), `${c.why} (net item prices)`);
      assert.deepEqual(Object.fromEntries([...lines.adjustments].map(([k, a]) => [k, Number(a.amount)])), c.lines.amounts, `${c.why} (adjustment amounts)`);
      for (const [adjustment, parts] of Object.entries(c.lines.parts ?? {})) {
        assert.deepEqual(Object.fromEntries(lines.adjustments.get(adjustment)!.parts!), big(parts), `${c.why} (${adjustment} line parts)`);
      }
      for (const [adjustment, uses] of Object.entries(c.lines.uses ?? {})) {
        assert.deepEqual(lines.adjustments.get(adjustment)!.uses!.map(u => [u.items, Number(u.saving)]), uses, `${c.why} (${adjustment} uses)`);
      }
      for (const [adjustment, a] of [...lines.adjustments]) {
        const tie: { items: string[]; extra: number } | undefined = c.lines.ties?.[adjustment];
        assert.deepEqual(a.ties.map(t => ({ items: t.items, extra: t.extra })), tie ? [tie] : [], `${c.why} (${adjustment} ties)`);
      }
    });

    test(`${f.id}: TripTab ${c.known ? `(known defect ${c.known.register})` : 'meets the policy'}`, () => {
      const contained = c.known?.contained;
      if (contained) {
        // The write path refuses the new entry outright, and the stamped register holds that refusal.
        assert.match(writeRefusal(f) ?? '', contained.refusal, `Package 1.6 no longer refuses known defect ${c.known!.register} as a new entry. Investigate before updating this case.`);
        const refused = judge(f, observe(f, 'stamped'), { stamped: true });
        assert.deepEqual(refused.issues.map(issue => issue.split('|')[0]), ['trip-refused']);
      }
      const record = observe(f, contained?.mode ?? 'stamped');
      const verdict = judge(f, record, { stamped: !contained });
      const entry = verdict.entries[0];
      const observedShares = record.e?.[0]?.[2];
      if (!c.known) {
        assert.equal(entry.verdict, 'pass', `${c.why}\nTripTab: ${JSON.stringify(record.e?.[0])} (${entry.detail ?? ''})`);
        if (entry.intent) assert.equal(entry.intent, 'pass', c.why);
        assert.deepEqual(entry.issues, [], `${c.why}\nTripTab's shares or receipt lines differ: ${entry.issues.join(', ')}\n${JSON.stringify(record.l?.[0])}`);
        return;
      }
      assert.ok(stamped.register.entries.some(e => e.id === c.known!.register), `${c.known.register} is not in the stamped register`);
      for (const [adjustment, parts] of Object.entries(c.known.parts ?? {})) {
        const line = record.l?.[0];
        assert.ok(line && typeof line === 'object');
        assert.deepEqual(line.a[adjustment][1], parts, `TripTab's line parts for known defect ${c.known.register} changed. Investigate before updating this case.`);
        assert.ok(entry.issues.some(issue => issue.startsWith(`line:part|${f.trip.expenses[0].id}|${adjustment}|`)), 'The line-part difference must be detected');
      }
      const expectedShares = { ...resolve(c.pinned, f) };
      const nonzero = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).filter(([, v]) => v !== 0));
      assert.notDeepEqual(nonzero(observedShares as Record<string, number>), nonzero(expectedShares),
        `Known defect ${c.known.register} no longer reproduces: TripTab now gives the expected allocation. `
        + 'Its remediation has landed: make this case blocking (remove `known`) and remove the defect from the register.');
      assert.deepEqual(nonzero(observedShares as Record<string, number>), nonzero(resolve(c.known.observed, f)),
        `TripTab's result for known defect ${c.known.register} changed without reaching the policy. Investigate before updating this case.`);
    });
  }

  test('review-f2/1001/1193 is in the stamped register as F2, by member', () => {
    const c = stamped.cases.find(x => x.f === 'review-f2/1001/1193');
    assert.ok(c);
    for (const id of [p0, p1]) assert.deepEqual(c.i[`share:inadmissible|e001193-647c7374|${id}`], ['F2']);
  });
});
