/**
 * Individual liabilities, not just aggregates: payer credits, payments,
 * settlements, already-settled trips and cancelling errors, judged by stable
 * member ID. Mutation tests prove the comparator catches what it claims to.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { judge } from './compare';
import { loadClass } from './corpus';
import { fromStorage, type ObservedRecord, type StoredRecord } from './records';
import { OBSERVED_DIR, readJsonlGz } from './store';
import { observe } from './triptab';
import type { Fixture } from './types';

const frozen = (cls: string) => {
  const records = readJsonlGz<StoredRecord>(path.join(OBSERVED_DIR, 'stamped', `${cls}.jsonl.gz`)).records.map(fromStorage);
  return loadClass(cls).map((f, k) => ({ f, record: records[k] }));
};
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const LEDGER = /^(ledger|settlement|settled:refused|settled:not-zero)[:|]/;
const has = (issues: string[], invariant: string) => issues.some(issue => issue === invariant || issue.startsWith(`${invariant}|`));

describe('ledger, payments and settlement (today\'s write path)', () => {
  const cases = ['trips', 'cancel'].flatMap(frozen);

  test('balances equal payer credits minus shares plus payments, for every member, and transfers clear them in whole units', () => {
    for (const { f, record } of cases) {
      const issues = judge(f, record, { stamped: true }).issues.filter(issue => LEDGER.test(issue));
      assert.deepEqual(issues, [], f.id);
    }
  });

  test('already-settled multi-expense trips: recording the suggested transfers leaves every member at zero', () => {
    const settled = cases.filter(({ f, record }) => f.intent.settleWithObservedPayments && f.trip.expenses.length > 1 && record.p);
    assert.ok(settled.length >= 400, `${settled.length}`);
    for (const { f, record } of settled) {
      assert.ok(record.sb && typeof record.sb === 'object', f.id);
      assert.ok(Object.values(record.sb).every(v => v === 0), f.id);
    }
  });

  test('settled trips still carry per-member policy residuals where entries differ from the policy', () => {
    const residual = cases.filter(({ f, record }) => has(judge(f, record, { stamped: true }).issues, 'settled:policy-residual'));
    assert.ok(residual.length > 0);
    for (const { f, record } of residual) {
      const j = judge(f, record, { stamped: true });
      assert.ok(Object.values(j.policyResidual!).some(Boolean), f.id);
      for (const [id, value] of Object.entries(j.policyResidual!)) {
        assert.equal(j.issues.includes(`settled:policy-residual|${id}`), value !== 0, `${f.id}: residual keyed by member ${id}`);
      }
      assert.equal(Object.values(j.policyResidual!).reduce((s, v) => s + v, 0), 0, `${f.id}: residuals net to zero`);
    }
  });

  test('cancelling errors are detected per entry even though every balance agrees', () => {
    const cancelling = cases.filter(({ f, record }) => judge(f, record, { stamped: true }).cancelling);
    assert.ok(cancelling.length >= 20, `${cancelling.length}`);
    for (const { f, record } of cancelling) {
      const j = judge(f, record, { stamped: true });
      assert.ok(j.entries.some(e => e.verdict !== 'pass'), f.id);
      assert.ok(!has(j.issues, 'ledger:balance'), f.id);
    }
  });
});

describe('comparator mutation tests', () => {
  // A clean two-person, multi-entry trip with every entry pinned and nonzero shares.
  const base = frozen('cancel').find(({ f, record }) => {
    const j = judge(f, record, { stamped: true });
    return !j.issues.length && f.trip.expenses.length >= 2 && j.policyResidual === undefined
      && record.e!.every(e => e.length === 3 && Object.values(e[2]).every(v => v >= 100));
  })!;
  const ids = () => base.f.trip.members.map(m => m.id);
  const share = (r: ObservedRecord, k: number) => (r.e![k] as [string | null, number, Record<string, number>])[2];
  const unit = (f: Fixture) => (['JPY', 'KRW', 'VND', 'ISK', 'CLP'].includes(f.trip.currency) ? 100 : 1);

  test('the base case passes', () => {
    assert.ok(base, 'no clean base fixture in the cancel class');
    assert.deepEqual(judge(base.f, base.record, { stamped: true }).issues, []);
  });

  test('opposite errors in two entries: balances agree, but both entries and the trip are flagged', () => {
    const r = clone(base.record);
    const [a, b] = ids();
    const q = unit(base.f) * 2;
    share(r, 0)[a] += q; share(r, 0)[b] -= q;
    share(r, 1)[a] -= q; share(r, 1)[b] += q;
    const j = judge(base.f, r, { stamped: true });
    assert.ok(j.cancelling);
    assert.ok(j.issues.includes('cancelling-errors'));
    assert.notEqual(j.entries[0].verdict, 'pass');
    assert.notEqual(j.entries[1].verdict, 'pass');
    assert.ok(!has(j.issues, 'ledger:balance'));
    // Each wrong share is its own issue, by expense and member.
    const [e0, e1] = base.f.trip.expenses.map(e => e.id);
    for (const e of [e0, e1]) for (const m of [a, b]) assert.ok(j.issues.some(k => k.endsWith(`|${e}|${m}`) && k.startsWith('share:')), `${e} ${m}: ${j.issues.join(', ')}`);
  });

  test('a moved share with unchanged stored balances is a balance mismatch', () => {
    const r = clone(base.record);
    const [a, b] = ids();
    share(r, 0)[a] += unit(base.f); share(r, 0)[b] -= unit(base.f);
    const issues = judge(base.f, r, { stamped: true }).issues;
    assert.ok(issues.includes(`ledger:balance|${a}`) && issues.includes(`ledger:balance|${b}`), issues.join(', '));
  });

  test('shares are compared by member ID, not position or name', () => {
    const r = clone(base.record);
    const [a, b] = ids();
    const entry = share(r, 0);
    [entry[a], entry[b]] = [entry[b], entry[a]];
    const differs = entry[a] !== entry[b];
    const j = judge(base.f, r, { stamped: true });
    if (differs) assert.notEqual(j.entries[0].verdict, 'pass');
    // Reordering the keys of a correct record changes nothing.
    const s = clone(base.record);
    s.e = s.e!.map(e => (e.length === 3 ? [e[0], e[1], Object.fromEntries(Object.entries(e[2]).reverse())] : e));
    assert.deepEqual(judge(base.f, s, { stamped: true }).issues, []);
  });

  test('a lost unit breaks conservation; a sub-unit share breaks the quantum', () => {
    const r = clone(base.record);
    share(r, 0)[ids()[0]] -= unit(base.f);
    assert.equal(judge(base.f, r, { stamped: true }).entries[0].verdict, 'conservation');
    if (unit(base.f) > 1) {
      const s = clone(base.record);
      share(s, 0)[ids()[0]] -= 50; share(s, 0)[ids()[1]] += 50;
      assert.equal(judge(base.f, s, { stamped: true }).entries[0].verdict, 'quantum');
    }
  });

  test('a transfer that does not clear the debts is flagged', () => {
    const r = clone(base.record);
    if (r.x?.length) {
      r.x[0][2] += unit(base.f);
      const issues = judge(base.f, r, { stamped: true }).issues;
      assert.ok(has(issues, 'settlement:does-not-clear'), issues.join(', '));
      assert.ok(issues.includes(`settlement:does-not-clear|${r.x[0][0]}`) || issues.includes(`settlement:does-not-clear|${r.x[0][1]}`), issues.join(', '));
    }
  });
});

describe('determinism', () => {
  test('observing the same fixtures twice, in either order, gives identical records', () => {
    const sample = ['equal', 'fx', 'named', 'offers', 'trips'].flatMap(cls => loadClass(cls).slice(0, 40));
    const first = sample.map(f => JSON.stringify(observe(f, 'stamped')));
    const second = [...sample].reverse().map(f => JSON.stringify(observe(f, 'stamped'))).reverse();
    assert.deepEqual(second, first);
  });
});
