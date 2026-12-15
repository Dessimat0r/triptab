import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyAdjustments } from '../lib/adjustments';
import { builtInOffers } from '../lib/offer-rules';
import { LedgerValidationError, stampCalculationRules, validateLedger, type Expense, type Ledger, type Trip } from '../lib/model';

/**
 * PR #110 review: a `pairing` tag is not evidence that an offer is safe. The calculator keeps
 * each pair's own saving only in its exact branch (rewardOnly, saving equals the sum of the pair
 * savings: no printed override, no binding cap). Every other tagged multi-use rule with a set price or
 * fixed amount pools savings across pairs exactly like an untagged one.
 */
const members = ['ada', 'ben', 'cam', 'dan'].map(id => ({ id, name: id }));
const NOTICE = /can’t yet share that saving/;
const items = [1000, 800, 600, 200].map((amount, i) => ({ id: `i${i}`, name: `Item ${i}`, amount, members: [members[i].id] }));
const trip = (expenses: unknown[] = []) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses }) as unknown as Trip;
const empty: Ledger = { trips: [trip()] };
const tagged = (rule: Record<string, unknown>, extra: Record<string, unknown> = {}, id = 'p') => ({ id, title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items,
  adjustments: [{ id: 'offer', kind: 'discount', scope: { type: 'items', itemIds: items.map(item => item.id) }, ...extra,
    rule: { version: 1, buy: 2, cheapest: 1, pairing: 'highest-lowest', ...rule } }] }) as unknown as Expense;
const net = (entry: Expense) => applyAdjustments(entry.items, entry.adjustments, 'GBP').net;
const write = (entry: Expense, previous: Ledger | undefined = empty, source: 'web' | 'mcp' = 'web') =>
  validateLedger({ trips: [trip([entry])] }, { source, ...(previous ? { previous } : {}) }).trips[0].expenses[0];

/** Tagged rules that stay pooled: each is the preset or a customised preset with its tag retained. */
const pooled: [string, Expense][] = [
  ['£1 off each pair, saving followed item shares', tagged({ benefit: 'amount', value: 100 })],
  ['second item for £1, saving followed item shares', tagged({ benefit: 'price', value: 100 })],
  ['second-for-a-set-price preset customised to £3', tagged({ benefit: 'price', value: 300 })],
  ['£1 off each pair with a printed saving that differs', tagged({ benefit: 'amount', value: 100 }, { rewardOnly: true, printedAmount: 250 })],
  ['£1.50 off each pair under a binding £1 cap', tagged({ benefit: 'amount', value: 150, cap: 100 }, { rewardOnly: true })],
];
const pinned: Record<string, number[]> = {
  '£1 off each pair, saving followed item shares': [923, 738, 554, 185],
  'second item for £1, saving followed item shares': [769, 615, 462, 154],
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
  // A free item saves its full price in every use, so sharing it is a deliberate presentation choice and not pooling of unequal savings.
  assert.doesNotThrow(() => write(tagged({ benefit: 'price', value: 0 })));
  assert.doesNotThrow(() => write(tagged({ benefit: 'percent', value: 50 })));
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
