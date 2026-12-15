import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAdjustments } from '../lib/adjustments';
import { builtInOffers } from '../lib/offer-rules';
import { expenseShares, LedgerValidationError, stampCalculationRules, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * Package 1.6: containment of multi-use custom offers (D1).
 *
 * Vectors come from FINANCIAL_CROSSCHECK.md §6 and promos-crosscheck.mts, derived by
 * hand and not by TripTab. `current` is what today's calculation stores for entries that
 * already exist; `expected` is what package 3.2 must produce. Package 3.2 flips the refusal
 * assertions in this file to successful allocations that equal `expected`.
 */
const members = ['ada', 'ben', 'cam', 'dan'].map(id => ({ id, name: id }));
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const line = (id: string, amount: number, owner: string, extra: Record<string, unknown> = {}) => ({ id, name: id, amount, members: [owner], ...extra });
const baseTrip = (expenses: unknown[] = []): Trip => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses } as unknown as Trip);
const receipt = (id: string, items: ReturnType<typeof line>[], adjustments: unknown[], extra: Record<string, unknown> = {}) => ({
  id, title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items, adjustments, ...extra }) as unknown as Expense;
const offer = (items: { id: string }[], rule: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: 'offer', kind: 'discount', scope: { type: 'items', itemIds: items.map(item => item.id) }, rule: { version: 1, ...rule }, ...extra });

const fourItems = (fourth: number) => [line('i0', 1000, 'ada'), line('i1', 800, 'ben'), line('i2', 600, 'cam'), line('i3', fourth, 'dan')];
const caseA = () => { const items = fourItems(50); return receipt('a', items, [offer(items, { buy: 2, cheapest: 1, benefit: 'price', value: 100 }, { rewardOnly: true })]); };
// The brief repeats £0.50 for the fourth item here; the audit's own case, whose expected 10/7/6/1 only holds, uses £2.
const caseB = () => { const items = fourItems(200); return receipt('b', items, [offer(items, { buy: 2, cheapest: 1, benefit: 'amount', value: 100 }, { rewardOnly: true })]); };
const caseC = () => { const items = [line('i0', 350, 'ada'), line('i1', 300, 'ada'), line('i2', 280, 'ben'), line('i3', 250, 'ben')];
  return receipt('c', items, [offer(items, { buy: 2, benefit: 'price', value: 500 })]); };

export const d1 = {
  A: { make: caseA, current: [1000, 141, 600, 9], expected: [1000, 100, 600, 50] },
  B: { make: caseB, current: [1000, 640, 600, 160], expected: [1000, 700, 600, 100] },
  C: { make: caseC, current: [551, 449], expected: [500, 500] },
} as const;

const net = (expense: Expense) => applyAdjustments(expense.items, expense.adjustments, expense.currency).net;
const perPerson = (expense: Expense) => expenseShares(expense, members, 'GBP').slice(0, 2);
const outcome = (name: keyof typeof d1, expense: Expense) => name === 'C' ? perPerson(expense) : net(expense);
const write = (entry: Expense, previous: Ledger | undefined, options: Parameters<typeof validateLedger>[1] = {}) =>
  validateLedger({ trips: [{ ...baseTrip([entry]) }] }, { source: 'web', ...(previous ? { previous } : {}), ...options });
const empty: Ledger = { trips: [baseTrip()] };
const saved = (entry: Expense): Ledger => ({ trips: [baseTrip([entry])] });
/** An entry exactly as an earlier release stored it: financial rule stamped, containment not applied. */
const historicalEntry = (entry: Expense) => stampCalculationRules(entry, members, 'GBP');

for (const [name, vector] of Object.entries(d1) as [keyof typeof d1, (typeof d1)[keyof typeof d1]][]) {
  test(`D1 case ${name}: the stored calculation is pinned per line, and differs from the expected vector`, () => {
    const entry = vector.make();
    assert.deepEqual(outcome(name, entry), vector.current, 'what existing entries keep');
    assert.notDeepEqual(vector.current, vector.expected);
    // Same aggregate saving, so an aggregate-only assertion could never see the defect.
    assert.equal(vector.current.reduce((a, b) => a + b, 0), vector.expected.reduce((a, b) => a + b, 0));
  });
  for (const [path, previous, options] of [
    ['web, new expense', empty, { source: 'web' }], ['mcp, new expense', empty, { source: 'mcp' }],
    ['import, new trip', undefined, { source: 'web', preserveCalculationRules: true }],
  ] as const) test(`D1 case ${name}: refused (${path}), with per-line vector retained for package 3.2`, () => {
    assert.throws(() => write(vector.make(), previous, options), (error: unknown) => error instanceof LedgerValidationError && NOTICE.test(error.message));
  });
  test(`D1 case ${name}: a new draft carrying it is refused`, () => {
    const { items, adjustments, ...rest } = vector.make() as unknown as Record<string, unknown> & { items: unknown[]; adjustments: unknown[] };
    const draft = { ...rest, id: 'draft', status: 'review', items, adjustments };
    assert.throws(() => validateLedger({ trips: [{ ...baseTrip(), drafts: [draft] }] }, { source: 'mcp', previous: empty }), NOTICE);
  });
}

test('existing affected entries stay readable, and unrelated edits keep the stored outcome', () => {
  for (const [name, vector] of Object.entries(d1) as [keyof typeof d1, (typeof d1)[keyof typeof d1]][]) {
    const historical = historicalEntry(vector.make());
    const edited = { ...structuredClone(historical), title: 'Renamed', date: '2026-10-02' } as Expense;
    const result = write(edited, saved(historical)).trips[0].expenses[0];
    assert.deepEqual(outcome(name, result), vector.current, `case ${name}: outcome unchanged`);
    assert.equal(result.title, 'Renamed');
    assert.deepEqual(result.adjustments, historical.adjustments);
    assert.equal(result.adjustmentAllocation, historical.adjustmentAllocation, 'saved calculation rule kept');
    // An unmodified re-save is also accepted.
    assert.doesNotThrow(() => write(structuredClone(historical), saved(historical)));
  }
});

test('a financial change cannot slip through by keeping the adjustment id', () => {
  const historical = historicalEntry(caseA());
  const previous = saved(historical);
  const change = (edit: (copy: Expense) => void) => { const copy = structuredClone(historical); edit(copy); return copy; };
  for (const [what, copy] of [
    ['rule value', change(c => { c.adjustments![0].rule!.value = 150; })],
    ['item price', change(c => { c.items[0].amount = 1100; })],
    ['qualifying items added (a third use)', change(c => { c.items.push(line('i4', 100, 'ada'), line('i5', 90, 'ben')); c.adjustments![0].scope = { type: 'items', itemIds: c.items.map(i => i.id) }; })],
    ['saving type', change(c => { c.adjustments![0].rule!.benefit = 'amount'; })],
  ] as const) assert.throws(() => write(copy, previous), NOTICE, what);
});

test('a copy of a historical affected offer is a new entry and is refused', () => {
  const historical = historicalEntry(caseC());
  const copy = { ...structuredClone(historical), id: 'copy' } as Expense;
  assert.throws(() => validateLedger({ trips: [baseTrip([historical, copy])] }, { source: 'web', previous: saved(historical) }), NOTICE);
  // Moving the adjustment into a different saved expense is the same thing.
  const other = receipt('other', [line('x', 100, 'ada')], []);
  const moved = { ...other, ...structuredClone(historical), id: 'other' } as Expense;
  assert.throws(() => validateLedger({ trips: [baseTrip([historical, moved])] }, { source: 'web', previous: { trips: [baseTrip([historical, other])] } }), NOTICE);
});

test('uses are counted from the receipt, not from whether repetition is allowed', () => {
  const rule = { buy: 2, benefit: 'price', value: 500 };
  const two = [line('i0', 350, 'ada'), line('i1', 300, 'ada')];
  const once = receipt('once', two, [offer(two, rule)]);
  assert.doesNotThrow(() => write(once, empty), 'one complete group is one use');
  // A limit does not hide a second use, and a limit of one over one group is one use.
  const four = caseC().items;
  assert.throws(() => write(receipt('limited', four, [offer(four, { ...rule, limit: 2 })]), empty), NOTICE);
  assert.doesNotThrow(() => write(receipt('limit-one', two, [offer(two, { ...rule, limit: 1 })]), empty));
  // The same line bought twice is two uses; a single line with quantity 2 is one.
  const single = [line('q', 700, 'ada', { quantity: { total: 2 } })];
  assert.doesNotThrow(() => write(receipt('qty2', single, [offer(single, rule)]), empty));
  // Two uses on one line cannot move saving between lines: £2 + £2 on the same line is what each use means.
  const quad = [line('q', 1400, 'ada', { quantity: { total: 4 } })];
  assert.doesNotThrow(() => write(receipt('qty4', quad, [offer(quad, rule)]), empty));
  // A quantity that forms a use with other lines is checked per use: (3.50, 3.50) saves £2 on q, (3.00, 2.80) saves £0.80 on
  // Ben's and Cam's lines; pooled by line price the £2.80 would be 1.53 / 0.66 / 0.61.
  const mixed = [line('q', 700, 'ada', { quantity: { total: 2 } }), line('b', 300, 'ben'), line('c', 280, 'cam')];
  assert.throws(() => write(receipt('mixed', mixed, [offer(mixed, rule)]), empty), NOTICE);
  // Selecting only two of four purchased portions is one use.
  assert.doesNotThrow(() => write(receipt('part', quad, [offer(quad, rule, { scope: { type: 'items', itemIds: ['q'], portions: { q: 2 } } })]), empty));
});

test('turning a single-use offer into a multi-use one is a financial change that is checked', () => {
  const single = [line('q', 700, 'ada', { quantity: { total: 2 } }), line('b', 300, 'ben'), line('c', 280, 'cam')];
  const rule = { buy: 2, benefit: 'price', value: 500 };
  const one = receipt('e', single, [offer(single, rule, { scope: { type: 'items', itemIds: ['q'] } })]);
  const historical = write(one, empty).trips[0].expenses[0];
  // The same offer grown to cover the other lines is two uses whose pooled split moves saving: refused.
  const grown = structuredClone(historical);
  grown.adjustments![0].scope = { type: 'items', itemIds: ['q', 'b', 'c'] };
  assert.throws(() => write(grown, saved(historical)), NOTICE);
  // A quantity change that keeps every use on the one line is still correct, so it is accepted.
  const more = structuredClone(historical);
  more.items[0] = { ...more.items[0], amount: 1400, quantity: { total: 4 } };
  assert.doesNotThrow(() => write(more, saved(historical)));
});

test('supported promotions keep working, per line', () => {
  const four = fourItems(50);
  const ok = (id: string, adjustments: unknown[], items = four) => write(receipt(id, items, adjustments), empty).trips[0].expenses[0];
  assert.deepEqual(net(ok('bogof', [offer(four, builtInOffers.bogof.rule, { rewardOnly: true })])), [1000, 800, 0, 0]);
  assert.deepEqual(net(ok('second', [offer(four, builtInOffers.secondPrice.rule, { rewardOnly: true })])), [1000, 800, 100, 50]);
  assert.deepEqual(net(ok('percent', [offer(four, { benefit: 'percent', value: 10 })])), [900, 720, 540, 45]);
  assert.deepEqual(net(ok('percent-buy', [offer(four, { buy: 2, benefit: 'percent', value: 50 })])), [500, 400, 300, 25]);
  const cheapestFree = (adjustment: Record<string, unknown>) => net(ok('cheapest', [offer(four, adjustment, { rewardOnly: true })]));
  assert.deepEqual(cheapestFree({ buy: 2, cheapest: 1, benefit: 'percent', value: 100 }), [1000, 0, 600, 0]);
  assert.deepEqual(cheapestFree({ buy: 2, cheapest: 1, benefit: 'price', value: 0 }), [1000, 0, 600, 0]);
  const three = [line('i0', 300, 'ada'), line('i1', 200, 'ben'), line('i2', 100, 'cam'), line('i3', 300, 'ada'), line('i4', 200, 'ben'), line('i5', 100, 'cam')];
  assert.deepEqual(net(ok('three', [offer(three, { buy: 3, cheapest: 1, benefit: 'price', value: 0 }, { rewardOnly: true })], three)), [300, 0, 100, 300, 200, 0]);
  const pair = four.slice(0, 2);
  assert.deepEqual(net(ok('single', [offer(pair, { buy: 2, benefit: 'price', value: 1200 })], pair)), [667, 533]);
  assert.deepEqual(net(ok('fixed', [offer(four, { benefit: 'amount', value: 100 })])), [959, 767, 576, 48]);
  const manual = [{ id: 'manual', kind: 'discount', amount: 300, scope: { type: 'items', itemIds: ['i0', 'i1'] }, allocation: { i0: 100, i1: 200 } }];
  assert.deepEqual(net(ok('manual', manual)), [900, 600, 600, 50]);
});

test('receipt chat refuses an affected custom offer, and a scan leaves its printed line unmapped', async () => {
  const { applyOfferProposals } = await import('../lib/receipt-offer-proposals');
  const { draftSchema } = await import('../lib/model');
  const mains = [350, 300, 280, 250].map((amount, i) => ({ id: `m${i}`, name: `Main ${i}`, amount, members: ['ada'] }));
  const make = () => draftSchema.parse({ id: 'd', title: 'Meal', payer: 'ada', currency: 'GBP', items: mains, tax: 0, tip: 0, discount: 0, status: 'review',
    receiptScan: { version: 1, status: 'needs-review', warnings: [], printedSubtotal: 1180, printedTotal: 1000,
      sourceLines: [{ lineIndex: 4, kind: 'adjustment', amount: -180, observedText: '2 for £5', mappedTo: 'unmapped' }] } });
  type Custom = { buy: number | null; cheapest: number | null; benefit: 'amount' | 'price' | 'percent'; value: number; cap: number | null; limit: number | null };
  const proposal = (custom: Custom | null, preset: 'bogof' | null = null) => ({ adjustmentId: null, label: null, group: null,
    items: mains.map(item => ({ itemId: item.id, itemIndex: null, portions: null })), sourceLineIndex: 4, preset, presetValue: null, savedRule: null, custom,
    split: null, stacking: null });
  const trip = { id: 't', name: 'T', currency: 'GBP', members, drafts: [], expenses: [], payments: [] } as unknown as Trip;
  const deal = proposal({ buy: 2, cheapest: null, benefit: 'price', value: 500, cap: null, limit: null });
  assert.throws(() => applyOfferProposals(trip, make(), [deal], {}), NOTICE);
  const scanned = make();
  applyOfferProposals(trip, scanned, [deal], { scan: true });
  assert.deepEqual(scanned.adjustments ?? [], [], 'nothing proposed');
  assert.equal(scanned.receiptScan!.sourceLines![0].mappedTo, 'unmapped', 'left for a person');
  // A preset whose printed line differs from its calculation over two uses is refused too: £1.80 printed, £5.30 calculated.
  assert.throws(() => applyOfferProposals(trip, make(), [proposal(null, 'bogof')], {}), NOTICE);
  // With the printed line matching the calculation (3.50 with 2.50 free, 3.00 with 2.80 free), the preset is proposed.
  const supported = make();
  supported.receiptScan!.sourceLines![0].amount = -530;
  applyOfferProposals(trip, supported, [proposal(null, 'bogof')], {});
  assert.equal(supported.adjustments!.length, 1, 'presets are still proposed');
});

/**
 * Package 1.6 follow-up: a percentage is not safe because it is a percentage. "Buy 2, 50% off the
 * cheaper" saves half of each use's cheaper item, which is proportional to that item, not to the use.
 *
 * Hand-derived. Uses are the price-descending pairs (9.50, 7.00) for Ada and (5.20, 3.10) for Ben.
 * Use 1 saves 3.50 (half of 7.00); use 2 saves 1.55 (half of 3.10); 5.05 in all.
 *  - Pooled over the four lines by price (what the calculator does with "Follow item shares"):
 *    5.05 x 9.50/24.80 = 1.934, x 7.00/24.80 = 1.425, x 5.20/24.80 = 1.059, x 3.10/24.80 = 0.631
 *    -> 1.93 / 1.43 / 1.06 / 0.63 (largest remainder), so Ada saves 3.36 and Ben 1.69: 0.14 of Ada's
 *    saving lands on Ben's items.
 *  - Each use keeping its saving: Ada 3.50, Ben 1.55.
 */
const halfOff = () => {
  const items = [line('i0', 950, 'ada'), line('i1', 700, 'ada'), line('i2', 520, 'ben'), line('i3', 310, 'ben')];
  return (extra: Record<string, unknown> = {}) => receipt('half', items, [offer(items, { buy: 2, cheapest: 1, benefit: 'percent', value: 50 }, { label: 'Half price', ...extra })]);
};

test('percentage off the cheaper item, used twice: the pooled split is refused and the per-use one accepted', () => {
  const make = halfOff();
  const pooled = make();
  assert.deepEqual(applyAdjustments(pooled.items, pooled.adjustments, 'GBP').applied[0].allocation, { i0: 193, i1: 143, i2: 106, i3: 63 }, 'the calculation existing entries keep');
  assert.deepEqual(perPerson(pooled), [1650 - 336, 830 - 169]);
  for (const [path, previous, options] of [['web', empty, { source: 'web' }], ['mcp', empty, { source: 'mcp' }],
    ['import', undefined, { source: 'web', preserveCalculationRules: true }]] as const) {
    assert.throws(() => write(make(), previous, options), (error: unknown) => error instanceof LedgerValidationError && NOTICE.test(error.message), path);
  }
  // The message recommends a choice that works, and it does: each cheaper item at half price.
  assert.throws(() => write(make(), empty), /Choose Give saving to discounted portions/);
  const discounted = write(make({ rewardOnly: true }), empty).trips[0].expenses[0];
  assert.deepEqual(net(discounted), [950, 350, 520, 155]);
  assert.deepEqual(perPerson(discounted), [1300, 675], 'Ada saves 3.50, Ben 1.55');
  // So does the other alternative: one offer per use, each on just its own items.
  const items = make().items;
  const perUse = receipt('split', items, [offer(items.slice(0, 2), { buy: 2, cheapest: 1, benefit: 'percent', value: 50 }), { ...offer(items.slice(2), { buy: 2, cheapest: 1, benefit: 'percent', value: 50 }), id: 'offer-2' }]);
  assert.deepEqual(perPerson(write(perUse, empty).trips[0].expenses[0]), [1300, 675]);
  // A stored entry of the refused shape keeps its calculation on an unrelated edit.
  const historical = historicalEntry(make());
  assert.deepEqual(perPerson(write({ ...structuredClone(historical), title: 'Renamed' } as Expense, saved(historical)).trips[0].expenses[0]), [1314, 661]);
});

test('percentage offers whose saving is proportional to every portion of each use are preserved', () => {
  const four = fourItems(200);
  // Every portion rewarded: 25% of each pair, spread within the pair, is 25% of each line.
  assert.deepEqual(net(write(receipt('all', four, [offer(four, { buy: 2, benefit: 'percent', value: 25 })]), empty).trips[0].expenses[0]), [750, 600, 450, 150]);
  // A quantity line forming two uses on its own.
  const quad = [line('q', 1000, 'ada', { quantity: { total: 4 } })];
  assert.doesNotThrow(() => write(receipt('qty', quad, [offer(quad, { buy: 2, cheapest: 1, benefit: 'percent', value: 50 }, { rewardOnly: true })]), empty));
});

/**
 * A randomised check, independent of the containment code: whenever a repeated offer is accepted, its
 * line parts are exactly what its stored choice means, and whenever they are not, it is refused.
 *
 * The meaning is rebuilt here by hand. Units come from each line's quantity; uses from price-descending
 * units (the grouping the calculator states; pair presets use highest with lowest). For each use (or,
 * for D01, the whole promotion) every largest-remainder result is enumerated, every way an exact tie may
 * go included, and the admissible receipts are every sum of one such result per use. TripTab's parts
 * must be one of those sums exactly: no tolerance per line, so a tie resolved one way on one line and
 * the other way on its neighbour, handing one use two units and another none, is not admissible.
 * Prices repeat and quantities share lines so that exact ties are common.
 */
test('accepted repeated offers always keep each use’s saving with that use', () => {
  let seed = 7;
  const next = (n: number) => { // mulberry32
    seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return (((t ^ (t >>> 14)) >>> 0) / 4294967296 * n) | 0;
  };
  /** Every largest-remainder split of `amount` over `weights`, by its defining property, not by its algorithm. */
  const splits = (amount: number, weights: number[]) => {
    const total = weights.reduce((a, b) => a + b, 0);
    const w = total ? weights : weights.map(() => 1), d = total || weights.length;
    const floor = w.map(x => Math.floor(amount * x / d)), rem = w.map(x => amount * x % d);
    const out: number[][] = [];
    for (let mask = 0; mask < 1 << w.length; mask++) {
      const up = w.map((_, k) => (mask >> k & 1) === 1);
      if (floor.reduce((a, b) => a + b, 0) + up.filter(Boolean).length !== amount) continue;
      // Only lines with a remainder take a unit, and never one with a smaller remainder than a line left out.
      if (up.some((u, k) => u && (!rem[k] || up.some((v, m) => !v && rem[m] > rem[k])))) continue;
      out.push(floor.map((f, k) => f + (up[k] ? 1 : 0)));
    }
    return out;
  };
  const unitPrices = (amount: number, count: number) => Array.from({ length: count }, (_, u) => Math.floor(amount / count) + (u < amount % count ? 1 : 0));
  let accepted = 0, refused = 0, tiedAccepted = 0, tiedRefused = 0;
  for (let run = 0; run < 1200; run++) {
    const lines = 2 + next(4);
    const palette = [100, 150, 200, 250, 300 + next(2700)];
    const items = Array.from({ length: lines }, (_, k) => {
      const quantity = next(3) ? 1 : 2 + next(2);
      return line(`i${k}`, palette[next(palette.length)] * quantity, members[k % 4].id, quantity > 1 ? { quantity: { total: quantity } } : {});
    });
    const units = items.flatMap((item, k) => unitPrices(item.amount, (item as { quantity?: { total: number } }).quantity?.total ?? 1).map(price => ({ k, price })));
    if (units.length % 2) { items.push(line(`i${lines}`, palette[next(palette.length)], members[lines % 4].id)); units.push({ k: lines, price: items[lines].amount }); }
    const benefit = (['percent', 'price', 'amount'] as const)[next(3)];
    const preset = next(4) === 0;
    const small = next(2) === 0; // small savings make remainders, and so exact ties, common
    const rule = preset ? { ...builtInOffers.secondPrice.rule, value: 50 * (1 + next(6)) }
      : { buy: 2, ...(next(4) ? { cheapest: 1 } : {}), benefit, value: benefit === 'percent' ? [1, 10, 25, 33.33, 50][next(5)] : small && benefit === 'amount' ? 1 + next(5) : 50 * (1 + next(6)) };
    const rewardOnly = 'cheapest' in rule && next(2) === 0;
    const order = items.map(item => item.id).sort(() => next(3) - 1); // the scope's order decides the calculator's ties
    const entry = receipt('r', items, [{ ...offer(items, rule, rewardOnly ? { rewardOnly: true } : {}), scope: { type: 'items', itemIds: order } }]);
    let ok = true;
    try { write(entry, empty); accepted++; } catch (error) { assert.match(String(error), NOTICE); refused++; ok = false; }
    // The meaning, rebuilt by hand.
    const sorted = [...units].sort((a, b) => b.price - a.price || a.k - b.k);
    const n = sorted.length;
    const uses = preset ? sorted.slice(0, n / 2).map((high, i) => [high, sorted[n - 1 - i]]) : Array.from({ length: n / 2 }, (_, i) => sorted.slice(2 * i, 2 * i + 2));
    const saving = (use: typeof units) => {
      const reward = 'cheapest' in rule ? [use[1]] : use;
      const base = reward.reduce((s, u) => s + u.price, 0);
      return { reward, value: rule.benefit === 'percent' ? Math.floor((base * Math.round(rule.value * 100) + 5000) / 10000)
        : rule.benefit === 'amount' ? Math.min(rule.value, base) : Math.max(0, base - rule.value) };
    };
    const groups = preset && !rewardOnly ? [{ targets: uses.flat(), value: uses.reduce((s, u) => s + saving(u).value, 0) }]
      : uses.map(use => ({ targets: rewardOnly ? saving(use).reward : use, value: saving(use).value }));
    let admissible = [items.map(() => 0)];
    let tie = false;
    for (const group of groups) {
      const keys = [...new Set(group.targets.map(u => u.k))];
      const options = splits(group.value, keys.map(k => group.targets.filter(u => u.k === k).reduce((s, u) => s + u.price, 0)));
      if (options.length > 1) tie = true;
      admissible = admissible.flatMap(sum => options.map(option => sum.map((v, k) => v + (keys.includes(k) ? option[keys.indexOf(k)] : 0))));
    }
    const allocation = applyAdjustments(entry.items, entry.adjustments, 'GBP').applied[0].allocation!;
    const actual = items.map(item => allocation[item.id] ?? 0);
    const matches = admissible.some(vector => vector.every((v, k) => v === actual[k]));
    const detail = () => JSON.stringify({ rule, rewardOnly, items: items.map(i => [i.amount, (i as { quantity?: { total: number } }).quantity?.total ?? 1]), order, actual });
    if (ok) assert.ok(matches, `accepted but not jointly admissible: ${detail()}`);
    else assert.ok(!matches, `refused although jointly admissible: ${detail()}`);
    if (tie) { if (ok) tiedAccepted++; else tiedRefused++; }
  }
  assert.ok(accepted > 50 && refused > 50, `both outcomes exercised (${accepted} accepted, ${refused} refused)`);
  assert.ok(tiedAccepted > 20 && tiedRefused > 20, `exact ties exercised both ways (${tiedAccepted} accepted, ${tiedRefused} refused)`);
});
