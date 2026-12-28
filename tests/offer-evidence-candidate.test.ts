import assert from 'node:assert/strict';
import test from 'node:test';
import { previewConfirmedUses } from '../lib/offer-evidence-candidate';
import { applyAdjustments, type Adjustment } from '../lib/adjustments';
import { offerDetail, printedParts } from './oracle/offers';

const lines = [350, 300, 280, 250].map((amount, i) => ({ id: 'item-' + i, amount }));
const ids = lines.map(row => row.id);
const offer: Adjustment = { id: 'multi', kind: 'discount', scope: { type: 'items', itemIds: ids },
  rule: { version: 1, benefit: 'price', value: 500, buy: 2 } };
const groups = [{ items: ids.slice(0, 2) }, { items: ids.slice(2) }];

test('confirmed groups stay independent of price order, even across receipt currencies and exact remainder ties', () => {
  let compared = 0;
  for (const currency of ['GBP', 'JPY'] as const) {
    const scale = currency === 'JPY' ? 100 : 1;
    for (const benefit of ['price', 'amount', 'percent'] as const) {
      for (const rewardOnly of [true, false]) {
        for (let i = 0; i < 50; i++) {
          const items = lines.map(({ id }, j) => ({ id, amount: (500 + j * 53 + i * 17) * scale }));
          const uses = [[ids[0], ids[3]], [ids[1], ids[2]]];
          const adjustment = { ...offer, rewardOnly, rule: { version: 1 as const, buy: 2, benefit,
            cheapest: rewardOnly ? 1 : undefined, value: benefit === 'percent' ? 12.5 : 301 * scale } };
          const reference = offerDetail(adjustment, new Map(items.map(({ id, amount }, position) =>
            [id, { id, position, price: BigInt(amount) }])), uses, BigInt(scale));
          const result = previewConfirmedUses(items, adjustment, currency, uses.map(items => ({ items })));
          assert.deepEqual(result.uses.map(use => BigInt(use.saving)), reference.uses.map(use => use.saving));
          for (const id of ids) assert.equal(result.allocation[id], Number(reference.parts.get(id) ?? 0));
          assert.equal(Object.values(result.allocation).reduce((a, b) => a + b, 0), result.total);
          assert.deepEqual(previewConfirmedUses(items, adjustment, currency,
            uses.map(items => ({ items: [...items].reverse() })).reverse()).allocation, result.allocation);
          compared++;
        }
      }
    }
  }
  assert.equal(compared, 600);
});

test('binding caps and smaller printed totals need per-use evidence and preserve legacy replay', () => {
  const confirmed = [{ ...groups[0], saving: 80 }, { ...groups[1], saving: 20 }];
  for (const candidate of [{ ...offer, printedAmount: 100 }, { ...offer, rule: { ...offer.rule!, cap: 100 } }]) {
    const old = applyAdjustments(lines, [candidate], 'GBP');
    assert.throws(() => previewConfirmedUses(lines, candidate, 'GBP', groups), /Confirm each use/);
    assert.throws(() => previewConfirmedUses(lines, candidate, 'GBP', [confirmed[0], groups[1]]), /Confirm each use/);
    const result = previewConfirmedUses(lines, candidate, 'GBP', confirmed);
    assert.equal(result.total, 100);
    for (const use of confirmed) {
      const targets = lines.filter(line => use.items.includes(line.id));
      const expected = printedParts(BigInt(use.saving), targets.map(({ amount }, position) => ({ position, weight: BigInt(amount) })));
      assert.deepEqual(targets.map(({ id }) => result.allocation[id]), expected.map(Number));
    }
    assert.deepEqual(applyAdjustments(lines, [candidate], 'GBP'), old);
    assert.throws(() => previewConfirmedUses(lines, candidate, 'GBP', [{ ...groups[0], saving: 60 }, { ...groups[1], saving: 40 }]));
  }
});

test('rejects overlapping, unknown, ambiguous and non-native inputs without inferring a grouping', () => {
  for (const invalid of [[], [groups[0]], [groups[0], groups[0]], [groups[0], { items: [ids[2], 'other'] }]]) {
    assert.throws(() => previewConfirmedUses(lines, offer, 'GBP', invalid));
  }
  assert.throws(() => previewConfirmedUses(lines, offer, 'JPY', groups));
  assert.throws(() => previewConfirmedUses(lines, { ...offer, printedAmount: 181 }, 'GBP', groups));
  assert.throws(() => previewConfirmedUses(lines.map(line => ({ ...line, amount: 600 })),
    { ...offer, rewardOnly: true, rule: { ...offer.rule!, cheapest: 1 } }, 'GBP', groups), /tie/);
  assert.throws(() => previewConfirmedUses(lines, { ...offer, rule: { ...offer.rule!, currency: 'EUR' } }, 'GBP', groups));
});

test('equal remainders follow receipt position within each use even when evidence is reversed', () => {
  const items = lines.map(line => ({ ...line, amount: 100 }));
  const candidate = { ...offer, rule: { version: 1 as const, buy: 2, benefit: 'amount' as const, value: 1 } };
  const result = previewConfirmedUses(items, candidate, 'GBP', [{ items: [ids[3], ids[1]] }, { items: [ids[2], ids[0]] }]);
  assert.deepEqual(ids.map(id => result.allocation[id]), [1, 1, 0, 0]);
});
