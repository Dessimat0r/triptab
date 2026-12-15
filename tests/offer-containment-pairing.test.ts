import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAdjustments } from '../lib/adjustments';
import { builtInOffers } from '../lib/offer-rules';
import { LedgerValidationError, stampCalculationRules, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * PR #110 review: a `pairing` tag is not evidence that an offer is safe. The calculator keeps
 * each pair's own saving only in its exact branch (rewardOnly, saving equals the sum of the pair
 * savings: no printed override, no binding cap). Every other tagged multi-use rule pools savings
 * across pairs exactly like an untagged one, and is accepted only where that pooled result is what
 * the offer means: the uncustomised preset shared across the offer's items (D01).
 */
const members = ['ada', 'ben', 'cam', 'dan'].map(id => ({ id, name: id }));
const NOTICE = /can’t yet keep each use’s saving with its own items/;
const items = [1000, 800, 600, 200].map((amount, i) => ({ id: `i${i}`, name: `Item ${i}`, amount, members: [members[i].id] }));
const trip = (expenses: unknown[] = []) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses }) as unknown as Trip;
const empty: Ledger = { trips: [trip()] };
const tagged = (rule: Record<string, unknown>, extra: Record<string, unknown> = {}, id = 'p') => ({ id, title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items,
  adjustments: [{ id: 'offer', kind: 'discount', scope: { type: 'items', itemIds: items.map(item => item.id) }, ...extra,
    rule: { version: 1, buy: 2, cheapest: 1, pairing: 'highest-lowest', ...rule } }] }) as unknown as Expense;
const net = (entry: Expense) => applyAdjustments(entry.items, entry.adjustments, 'GBP').net;
const write = (entry: Expense, previous: Ledger | undefined = empty, source: 'web' | 'mcp' = 'web') =>
  validateLedger({ trips: [trip([entry])] }, { source, ...(previous ? { previous } : {}) }).trips[0].expenses[0];

/**
 * Tagged rules whose line parts do not match what they mean: each is refused. A customised preset
 * (another benefit, a limit or a maximum) means "each pair keeps its own saving", which the pooled
 * calculation does not do; a printed saving that differs, or a binding cap, cannot be divided by pair.
 */
const pooled: [string, Expense][] = [
  ['£1 off each pair, saving followed item shares', tagged({ benefit: 'amount', value: 100 })],
  ['50% off the second item of each pair, saving followed item shares', tagged({ benefit: 'percent', value: 50 })],
  ['second item for £1 with a use limit, saving followed item shares', tagged({ benefit: 'price', value: 100, limit: 2 })],
  ['second item for £1 with a maximum that does not bind, saving followed item shares', tagged({ benefit: 'price', value: 100, cap: 5000 })],
  ['£1 off each pair with a printed saving that differs', tagged({ benefit: 'amount', value: 100 }, { rewardOnly: true, printedAmount: 250 })],
  ['second item for £1, shared across the offer, with a printed saving that differs', tagged({ benefit: 'price', value: 100 }, { printedAmount: 1200 })],
  ['free second item, shared across the offer, with a printed saving that differs', tagged({ benefit: 'price', value: 0 }, { printedAmount: 650 })],
  ['£1.50 off each pair under a binding £1 cap', tagged({ benefit: 'amount', value: 150, cap: 100 }, { rewardOnly: true })],
];
const pinned: Record<string, number[]> = {
  '£1 off each pair, saving followed item shares': [923, 738, 554, 185],
  '£1 off each pair with a printed saving that differs': [1000, 800, 412, 138],
  '£1.50 off each pair under a binding £1 cap': [1000, 800, 525, 175],
};

for (const [name, entry] of pooled) {
  test(`tagged pooled allocation is refused on every path: ${name}`, () => {
    for (const source of ['web', 'mcp'] as const) assert.throws(() => write(entry, empty, source), (error: unknown) => error instanceof LedgerValidationError && NOTICE.test(error.message));
    assert.throws(() => validateLedger({ trips: [trip([entry])] }, { source: 'web', preserveCalculationRules: true }), NOTICE, 'import: no previous version');
    if (pinned[name]) assert.deepEqual(net(entry), pinned[name], 'what an existing entry of this shape keeps');
  });
  test(`tagged pooled allocation already stored stays readable and editable: ${name}`, () => {
    const historical = stampCalculationRules(structuredClone(entry), members, 'GBP');
    const before = net(historical);
    const result = write({ ...structuredClone(historical), title: 'Renamed' } as Expense, { trips: [trip([historical])] });
    assert.deepEqual(net(result), before);
    assert.deepEqual(result.adjustments, historical.adjustments);
    const changed = structuredClone(historical); changed.adjustments![0].rule!.value = (changed.adjustments![0].rule!.value as number) + 50;
    assert.throws(() => write(changed, { trips: [trip([historical])] }), NOTICE, 'a financial edit that keeps the id and the tag');
  });
}

/**
 * Package 1.6 follow-up (oracle OBS-2.1-3): owner decision D01 lets a preset's saving be shared
 * across all the promotion's items in proportion to price. Pairs (£10, £2) and (£8, £6) at £1 save
 * £1 + £5 = £6 in total; shared over £26 by price that is 2.31 / 1.85 / 1.38 / 0.46, so the lines are
 * 7.69 / 6.15 / 4.62 / 1.54. Hand-derived, and exactly what the calculator does.
 */
test('the uncustomised set-price preset may share its saving across the offer’s items (D01)', () => {
  const shared = tagged({ benefit: 'price', value: 100 });
  assert.deepEqual(net(write(shared)), [769, 615, 462, 154]);
  assert.deepEqual(net(write(shared, empty, 'mcp')), [769, 615, 462, 154]);
  assert.doesNotThrow(() => validateLedger({ trips: [trip([stampCalculationRules(structuredClone(shared), members, 'GBP')])] }, { source: 'web', preserveCalculationRules: true }), 'import');
  // The preset's own price is its parameter, not a customisation: £3 saves £0 + £3. Over £26 by price that is
  // 115.38 / 92.31 / 69.23 / 23.08 pence; floors 299, the last penny to the largest remainder (the £10 line).
  assert.deepEqual(net(write(tagged({ benefit: 'price', value: 300 }))), [884, 708, 531, 177]);
  // A printed saving equal to the calculation is the same offer.
  assert.deepEqual(net(write(tagged({ benefit: 'price', value: 100 }, { printedAmount: 600 }))), [769, 615, 462, 154]);
  // A quantity change is checked on the new receipt, not carried through.
  const grown = tagged({ benefit: 'price', value: 100 });
  grown.items = [...items, { id: 'i4', name: 'Item 4', amount: 500, members: ['ada'] }, { id: 'i5', name: 'Item 5', amount: 300, members: ['ben'] }];
  grown.adjustments![0].scope = { type: 'items', itemIds: grown.items.map(item => item.id) };
  assert.doesNotThrow(() => write(grown));
});

test('exact per-pair allocation is still accepted, and each pair keeps its own saving', () => {
  // Pairs are (£10, £2) and (£8, £6). A fixed £1 saving per pair and a £1 second price both land on the discounted item of their own pair.
  assert.deepEqual(net(write(tagged({ benefit: 'amount', value: 100 }, { rewardOnly: true }))), [1000, 800, 500, 100]);
  assert.deepEqual(net(write(tagged({ benefit: 'price', value: 100 }, { rewardOnly: true }))), [1000, 800, 100, 100]);
  const offer = applyAdjustments(items, tagged({ benefit: 'amount', value: 100 }, { rewardOnly: true }).adjustments).applied[0];
  assert.equal(offer.perUse, true, 'the calculator reports that it allocated per use');
  // The same fixed saving, pooled, is a different answer, which is why the two must not share one verdict.
  assert.notDeepEqual(pinned['£1 off each pair, saving followed item shares'], [1000, 800, 500, 100]);
});

test('supported presets remain available, including a customised free item', () => {
  for (const preset of [builtInOffers.bogof, builtInOffers.secondPrice]) {
    assert.doesNotThrow(() => write(tagged({ benefit: preset.rule.benefit, value: preset.rule.value }, { rewardOnly: true })), preset.name);
  }
  assert.deepEqual(net(write(tagged({ benefit: 'price', value: 0 }, { rewardOnly: true }))), [1000, 800, 0, 0]);
  // The free-item preset shared across the offer's items is D01's own example: accepted.
  assert.doesNotThrow(() => write(tagged({ benefit: 'price', value: 0 })));
  // A pair preset customised to a percentage is no longer the preset: its default keeps each pair's saving in that pair, which the pooled split does not.
  assert.throws(() => write(tagged({ benefit: 'percent', value: 50 })), NOTICE);
  assert.doesNotThrow(() => write(tagged({ benefit: 'percent', value: 50 }, { rewardOnly: true })));
  // One pair is one use, whatever the sharing.
  const one = tagged({ benefit: 'amount', value: 100 });
  one.items = items.slice(0, 2); one.adjustments![0].scope = { type: 'items', itemIds: ['i0', 'i1'] };
  assert.doesNotThrow(() => write(one));
});

test('D1 case C per line: redistribution between two items of the same person is visible', () => {
  const lines = [350, 300, 280, 250].map((amount, i) => ({ id: `i${i}`, name: `Item ${i}`, amount, members: [i < 2 ? 'ada' : 'ben'] }));
  const entry = { ...tagged({}), items: lines,
    adjustments: [{ id: 'offer', kind: 'discount', scope: { type: 'items', itemIds: lines.map(line => line.id) }, rule: { version: 1, buy: 2, benefit: 'price', value: 500 } }] } as unknown as Expense;
  // Stored today: £1.80 is pooled over all four lines by price, so each line carries a part of the other deal's saving.
  assert.deepEqual(net(entry), [297, 254, 237, 212], 'current per-line outcome (Ada £5.51, Ben £4.49)');
  // Package 3.2 target, per line: each deal keeps its own £1.50 / £0.30 saving, shared within the deal by price (the neutral default).
  const expectedAfter32 = [269, 231, 264, 236];
  assert.equal(expectedAfter32[0] + expectedAfter32[1], 500, 'Ada pays £5');
  assert.equal(expectedAfter32[2] + expectedAfter32[3], 500, 'Ben pays £5');
  for (const [line, value] of expectedAfter32.entries()) assert.notEqual(net(entry)[line], value, `line ${line} differs per line, not just in the person total`);
  assert.throws(() => write(entry), NOTICE);
});
