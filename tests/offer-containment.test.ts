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
const NOTICE = /can’t yet share that saving/;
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
  const quad = [line('q', 1400, 'ada', { quantity: { total: 4 } })];
  assert.throws(() => write(receipt('qty4', quad, [offer(quad, rule)]), empty), NOTICE);
  // Selecting only two of four purchased portions is one use.
  assert.doesNotThrow(() => write(receipt('part', quad, [offer(quad, rule, { scope: { type: 'items', itemIds: ['q'], portions: { q: 2 } } })]), empty));
});

test('turning a single-use offer into a multi-use one is a financial change that is refused', () => {
  const single = [line('q', 700, 'ada', { quantity: { total: 2 } })];
  const historical = write(receipt('e', single, [offer(single, { buy: 2, benefit: 'price', value: 500 })]), empty).trips[0].expenses[0];
  const grown = structuredClone(historical);
  grown.items[0] = { ...grown.items[0], amount: 1400, quantity: { total: 4 } };
  assert.throws(() => write(grown, saved(historical)), NOTICE);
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
  const supported = make();
  applyOfferProposals(trip, supported, [proposal(null, 'bogof')], {});
  assert.equal(supported.adjustments!.length, 1, 'presets are still proposed');
});
