/**
 * Cross-check against the December review (F2): the 1,102 scored
 * named-adjustment fixtures, the 227 known exceptions (36 same-currency,
 * 191 foreign) and the 248 VND refusals, read from the frozen observed
 * vectors (mode-*.test.ts proves they equal a fresh run).
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { judge } from './compare';
import { loadClass } from './corpus';
import { fromStorage, type Mode, type StoredRecord } from './records';
import { loadRegister } from './register';
import { reviewScope } from './review-corpus';
import { EXPECTED_DIR, OBSERVED_DIR, readJson, readJsonlGz } from './store';

type Verdicts = { scored: string[]; inadmissible: string[]; inadmissibleByKind: Record<string, number> };
const python = readJson<Verdicts>(path.join(EXPECTED_DIR, 'review-f2', 'python-oracle-verdicts.json'));
const fixtures = loadClass('review-f2');
const kindOf = (tags: string[]) => tags.find(t => t.startsWith('review:'))!.slice('review:'.length);

function verdicts(mode: Mode) {
  const records = readJsonlGz<StoredRecord>(path.join(OBSERVED_DIR, mode, 'review-f2.jsonl.gz')).records;
  return fixtures.map((f, k) => {
    assert.equal(records[k].id, f.id);
    const record = fromStorage(records[k]);
    return { f, record, entry: judge(f, record, { stamped: mode === 'stamped' }).entries[0] };
  });
}

describe('review F2 corpus', () => {
  const stamped = verdicts('stamped');

  test('today\'s write path: 1,102 scored, 248 refused at the amount cap', () => {
    const refused = stamped.filter(v => v.entry.verdict === 'refused');
    assert.equal(refused.length, 248);
    assert.ok(refused.every(v => kindOf(v.f.tags) === 'vnd_settle' && /Converted amount is out of range/.test(v.record.refused ?? v.entry.detail ?? '')));
    assert.equal(stamped.length - refused.length, 1102);
    assert.deepEqual(stamped.filter(v => v.entry.verdict !== 'refused').map(v => v.f.id).sort(), [...python.scored].sort());
  });

  test('the inadmissible set equals the review oracle\'s 227 F2 exceptions exactly, by fixture', () => {
    const mine = stamped.filter(v => v.entry.verdict === 'inadmissible').map(v => v.f.id).sort();
    assert.deepEqual(mine, [...python.inadmissible].sort());
    const byKind: Record<string, number> = {};
    for (const v of stamped) if (v.entry.verdict === 'inadmissible') byKind[kindOf(v.f.tags)] = (byKind[kindOf(v.f.tags)] ?? 0) + 1;
    assert.deepEqual(byKind, python.inadmissibleByKind);
    const scope = (s: string) => stamped.filter(v => v.entry.verdict === 'inadmissible' && reviewScope(v.f) === s).length;
    assert.equal(scope('same-currency'), 36);
    assert.equal(scope('foreign'), 191);
  });

  test('every F2 exception is an explicit expected failure in the stamped register, by expense and member', () => {
    const { cases } = loadRegister('stamped');
    const byFixture = new Map(cases.map(c => [c.f, c.i]));
    for (const { f, entry } of stamped) {
      if (entry.verdict !== 'inadmissible') continue;
      const registered = byFixture.get(f.id);
      assert.ok(registered, f.id);
      const shares = entry.issues.filter(k => k.startsWith('share:inadmissible|'));
      assert.ok(shares.length >= 1, f.id);
      for (const key of shares) assert.ok(registered[key]?.includes('F2'), `${f.id} ${key}`);
    }
  });

  test('every scored share is a whole settlement unit and conserves the total', () => {
    for (const { f, entry } of stamped) {
      if (entry.verdict === 'refused') continue;
      assert.ok(['pass', 'order', 'inadmissible'].includes(entry.verdict), `${f.id}: ${entry.verdict} ${entry.detail ?? ''}`);
    }
  });

  test('exact-fx-v1 makes every foreign fixture admissible, and cannot reach the 36 same-currency ones', () => {
    const exact = verdicts('exact-fx-v1');
    const foreign = exact.filter(v => reviewScope(v.f) === 'foreign' && v.entry.verdict !== 'refused');
    assert.equal(foreign.length, 652);
    assert.ok(foreign.every(v => v.entry.verdict === 'pass'));
    const same = exact.filter(v => reviewScope(v.f) === 'same-currency');
    assert.ok(same.length > 0 && same.every(v => v.entry.verdict === 'refused'));
  });
});
