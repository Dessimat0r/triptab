/**
 * The comparator's tie-count and offer-use checks, on hand-built
 * expectations so that each case isolates one rule:
 *
 *  - an exact tie group's count is judged from its own members' shares; an
 *    inadmissible or sub-unit share on any other member never suppresses it;
 *  - an offer's uses are compared as multisets of item sets, so a duplicated,
 *    missing or extra use is a grouping violation, and every formed use is
 *    still checked for its own saving.
 *
 * Layer B evidence on real fixtures, with refreshed observed vectors, is in
 * layer-b.test.ts.
 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { judgeEntry, judgeUses, type Expectation } from './compare';
import type { ExpectedEntry } from './policy';
import { Q } from './rational';
import type { ObservedEntry } from './records';

const E = 'e1';

/**
 * Five members, total 1,003 hundredths of a two-decimal currency, quantum 1:
 *   a 300, b 300 exactly (pinned);
 *   c, d, e 134⅓ each: an exact tie, floor 134, one extra unit between them.
 */
function tied(quantum = 1): Expectation {
  const third = (n: number) => Q.of(n * quantum * 3 + quantum).div(Q.of(3));
  const exact = new Map<string, Q>([['a', Q.of(300 * quantum)], ['b', Q.of(300 * quantum)], ['c', third(134)], ['d', third(134)], ['e', third(134)]]);
  const value: ExpectedEntry = {
    expenseId: E, currency: quantum === 1 ? 'GBP' : 'JPY', quantum, total: 1003 * quantum, exact,
    floor: new Map([...exact].map(([id, v]) => [id, v.div(Q.of(quantum)).floor()])),
    pinned: new Map([['a', 300 * quantum], ['b', 300 * quantum]]),
    tie: { members: ['c', 'd', 'e'], extraUnits: 1, floor: new Map([['c', 134 * quantum], ['d', 134 * quantum], ['e', 134 * quantum]]) },
    lines: { minor: BigInt(1), adjustments: new Map(), net: new Map() } as unknown as ExpectedEntry['lines'],
  };
  return { ok: true, value };
}
const entry = (shares: Record<string, number>): ObservedEntry => [null, Object.values(shares).reduce((s, v) => s + v, 0), shares];
const keys = (expected: Expectation, shares: Record<string, number>, prefix = '') => judgeEntry(expected, entry(shares), E, prefix).issues;

describe('tie-count is judged from the tie group\'s own members', () => {
  test('every admissible resolution of the tie passes', () => {
    for (const winner of ['c', 'd', 'e']) {
      const shares = { a: 300, b: 300, c: 134, d: 134, e: 134, [winner]: 135 };
      assert.deepEqual(keys(tied(), shares), [], `${winner} winning the tie is admissible`);
    }
  });

  test('too many and too few extra units in the group are each a tie-count violation', () => {
    assert.deepEqual(keys(tied(), { a: 300, b: 299, c: 135, d: 135, e: 134 }), [`share:inadmissible|${E}|b`, `entry:tie-count|${E}`]);
    assert.deepEqual(keys(tied(), { a: 301, b: 300, c: 134, d: 134, e: 134 }), [`share:inadmissible|${E}|a`, `entry:tie-count|${E}`]);
  });

  test('an unrelated inadmissible share does not suppress the tie count (named/210109/0 and 182, reduced)', () => {
    // The tie winner gives its unit to a member who is already failing: the group is one unit short.
    assert.deepEqual(keys(tied(), { a: 302, b: 299, c: 134, d: 134, e: 134 }), [`share:inadmissible|${E}|a`, `share:inadmissible|${E}|b`, `entry:tie-count|${E}`]);
    // Every member of the group takes an extra unit while an unrelated member is inadmissible.
    assert.deepEqual(keys(tied(), { a: 298, b: 300, c: 135, d: 135, e: 135 }), [`share:inadmissible|${E}|a`, `entry:tie-count|${E}`]);
  });

  test('an unrelated sub-unit share does not suppress the tie count', () => {
    const q = 100;
    assert.deepEqual(keys(tied(q), { a: 30050, b: 30050, c: 13400, d: 13400, e: 13400 }),
      [`share:quantum|${E}|a`, `share:quantum|${E}|b`, `entry:tie-count|${E}`], 'the group is one unit short');
    assert.deepEqual(keys(tied(q), { a: 30050, b: 29750, c: 13500, d: 13500, e: 13500 }),
      [`share:quantum|${E}|a`, `share:quantum|${E}|b`, `entry:tie-count|${E}`], 'the group has two units too many');
    assert.deepEqual(keys(tied(q), { a: 30050, b: 29950, c: 13500, d: 13400, e: 13400 }),
      [`share:quantum|${E}|a`, `share:quantum|${E}|b`], 'with the group\'s count right, only the sub-unit shares fail');
  });

  test('a tie member\'s own inadmissible or sub-unit share leaves the count undefined: the member\'s key reports it', () => {
    assert.deepEqual(keys(tied(), { a: 300, b: 300, c: 136, d: 134, e: 133 }), [`share:inadmissible|${E}|c`, `share:inadmissible|${E}|e`]);
    assert.deepEqual(keys(tied(100), { a: 30000, b: 30000, c: 13450, d: 13450, e: 13400 }), [`share:quantum|${E}|c`, `share:quantum|${E}|d`]);
  });

  test('stored-input and stated-intent judgements apply the same rule', () => {
    const shares = { a: 302, b: 297, c: 135, d: 135, e: 134 };
    const stored = keys(tied(), shares);
    assert.ok(stored.includes(`entry:tie-count|${E}`));
    assert.deepEqual(keys(tied(), shares, 'intent:'), stored.map(k => `intent:${k}`));
  });
});

describe('offer uses are compared with their multiplicity', () => {
  const stated = [{ items: ['i0', 'i2'], saving: BigInt(270) }, { items: ['i1', 'i5'], saving: BigInt(745) }, { items: ['i3', 'i4'], saving: BigInt(1189) }];
  const formed: [string[], number][] = [[['i0', 'i2'], 270], [['i1', 'i5'], 745], [['i3', 'i4'], 1189]];
  const judge = (uses: [string[], number][]) => judgeUses(stated, uses, E, 'o0');
  const grouping = `offer:grouping|${E}|o0`;
  const saving = (label: string) => `offer:use-saving|${E}|o0|${label}`;

  test('the stated uses pass, in any order and with items in any order', () => {
    assert.deepEqual(judge(formed), []);
    assert.deepEqual(judge([formed[2], formed[0], formed[1]]), []);
    assert.deepEqual(judge([[['i2', 'i0'], 270], [['i5', 'i1'], 745], [['i4', 'i3'], 1189]]), []);
  });

  test('an identical duplicated use (offers/210110/19\'s first use, saving 270) is a grouping violation', () => {
    assert.deepEqual(judge([formed[0], ...formed]), [grouping]);
  });

  test('a duplicated use with a different saving is a grouping violation and a saving violation', () => {
    assert.deepEqual(judge([...formed, [['i0', 'i2'], 300]]), [grouping, saving('i0+i2')]);
    assert.deepEqual(judge([[['i0', 'i2'], 300], ...formed]), [grouping, saving('i0+i2')], 'whichever copy comes first');
  });

  test('a missing use and an extra use are grouping violations', () => {
    assert.deepEqual(judge(formed.slice(1)), [grouping]);
    assert.deepEqual(judge([...formed, [['i6', 'i7'], 100]]), [grouping]);
    assert.deepEqual(judge([formed[0], formed[1], [['i3'], 1189]]), [grouping]);
  });

  test('a wrong saving on one use is reported on that use only', () => {
    assert.deepEqual(judge([formed[0], [['i1', 'i5'], 744], formed[2]]), [saving('i1+i5')]);
  });

  test('a grouping violation does not suppress a wrong saving on an unaffected use', () => {
    // Items swapped between the first two uses, and the third use's saving wrong.
    assert.deepEqual(judge([[['i0', 'i5'], 270], [['i1', 'i2'], 745], [['i3', 'i4'], 1190]]), [grouping, saving('i3+i4')]);
    // One use missing and another's saving wrong.
    assert.deepEqual(judge([[['i1', 'i5'], 700], formed[2]]), [grouping, saving('i1+i5')]);
  });

  test('item sets are identified unambiguously, whatever characters an item ID contains', () => {
    const odd = [{ items: ['a+b', 'c'], saving: BigInt(1) }, { items: ['a', 'b+c'], saving: BigInt(2) }];
    assert.deepEqual(judgeUses(odd, [[['a+b', 'c'], 1], [['a', 'b+c'], 2]], E, 'o0'), []);
    assert.deepEqual(judgeUses(odd, [[['a+b', 'c'], 1], [['a+b', 'c'], 1]], E, 'o0'), [grouping]);
  });
});
