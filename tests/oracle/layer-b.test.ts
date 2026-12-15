/**
 * Layer B mutation tests: the expected-failure register is exact per
 * fixture, expense, member, item and adjustment, and it does not move when
 * the observed vectors are refreshed.
 *
 * Each test takes a real fixture and TripTab's fresh result, then mutates
 * that result the way a changed calculation would: consistently, so the
 * mutated record is what the changed app would store (balances and
 * transfers recomputed where liabilities change; re-serialised variants
 * left agreeing with the changed result). It then:
 *  1. refreshes the observed vector from the mutated record (what
 *     `oracle:freeze --phase observed` would write), so Layer A passes, and
 *     checks that the committed frozen vector would have caught it;
 *  2. runs Layer B with the committed register, unrefreshed, and asserts the
 *     exact unexpected and resolved issue keys.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { identity, judge } from './compare';
import { loadClass } from './corpus';
import { describeChange } from './mode-check';
import { expectedEntry } from './policy';
import { forStorage, fromStorage, type LineRecord, type ObservedRecord, type StoredRecord } from './records';
import { layerB, loadRegister, registeredIssues } from './register';
import { OBSERVED_DIR, readJsonlGz } from './store';
import { observe } from './triptab';
import type { Fixture } from './types';

const MODE = 'stamped' as const;
const { cases } = loadRegister(MODE);
const registered = registeredIssues(cases);
const byId = new Map(cases.map(c => [c.f, c.i]));

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
type Shares = Record<string, number>;
const shares = (r: ObservedRecord, k: number) => (r.e![k] as [string | null, number, Shares])[2];
const unitOf = (f: Fixture) => (['JPY', 'KRW', 'VND', 'ISK', 'CLP'].includes(f.trip.currency) ? 100 : 1);

const frozenCache = new Map<string, StoredRecord[]>();
function committed(fixture: Fixture): StoredRecord {
  const cls = fixture.id.split('/')[0];
  if (!frozenCache.has(cls)) frozenCache.set(cls, readJsonlGz<StoredRecord>(path.join(OBSERVED_DIR, MODE, `${cls}.jsonl.gz`)).records);
  const record = frozenCache.get(cls)!.find(r => r.id === fixture.id);
  assert.ok(record, fixture.id);
  return record;
}

/** The changed app agrees with itself under re-serialisation: drop the touched entries from the variant results. */
function settleVariants(r: ObservedRecord, touched: number[]) {
  for (const [kind, value] of Object.entries(r.v ?? {})) {
    if (typeof value === 'string') continue;
    (r.v as Record<string, number[]>)[kind] = value.filter(k => !touched.includes(k));
    const vs = r.vs?.[kind as keyof typeof r.vs];
    if (vs) for (const k of touched) delete vs[String(k)];
  }
}

/** Shares moved by `delta` (member → units): restate balances and suggest fresh transfers that clear them. */
function restateLedger(r: ObservedRecord, delta: Shares) {
  assert.ok(r.b && typeof r.b === 'object' && !r.p, 'restateLedger needs computed balances and no recorded settlement');
  const balances = { ...r.b };
  for (const [id, d] of Object.entries(delta)) balances[id] = (balances[id] ?? 0) - d;
  r.b = balances;
  const debtors = Object.entries(balances).filter(([, v]) => v < 0).map(([id, v]) => [id, -v] as [string, number]).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const creditors = Object.entries(balances).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const x: [string, string, number][] = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const amount = Math.min(debtors[i][1], creditors[j][1]);
    x.push([debtors[i][0], creditors[j][0], amount]);
    debtors[i][1] -= amount;
    creditors[j][1] -= amount;
    if (!debtors[i][1]) i++;
    if (!creditors[j][1]) j++;
  }
  r.x = x;
}

/**
 * Refresh the observed vector from the mutated record and run Layer B with
 * the committed (unrefreshed) register.
 */
function afterRefresh(fixture: Fixture, original: ObservedRecord, mutated: ObservedRecord) {
  const frozen = committed(fixture);
  // The committed vector is TripTab today; the mutation is a change to it that Layer A reports...
  assert.equal(JSON.stringify(forStorage(original)), JSON.stringify(frozen), `${fixture.id}: the fresh record must match the committed vector`);
  assert.notEqual(JSON.stringify(forStorage(mutated)), JSON.stringify(frozen), 'the mutation must change the observed vector');
  assert.ok(describeChange(fixture, fromStorage(frozen), mutated).length > 0);
  // ...until the vector is refreshed: then Layer A passes.
  const refreshed = forStorage(mutated);
  assert.equal(JSON.stringify(forStorage(mutated)), JSON.stringify(refreshed));
  // Layer B with the committed register: today's record matches it exactly.
  const before = layerB(fixture, original, MODE, registered);
  assert.deepEqual([before.unexpected, before.resolved], [[], []], `${fixture.id}: today's record must match the register`);
  // The oracle job judges the fresh record; the register is not refreshed.
  return layerB(fixture, mutated, MODE, registered);
}

const fixturesOf = (...classes: string[]) => classes.flatMap(cls => loadClass(cls));

/** A fixture's registered keys grouped by the expense they name; keys naming no expense are under ''. */
function byExpense(f: Fixture, keys: Record<string, string[]>) {
  const ids = new Set(f.trip.expenses.map(e => e.id));
  const out = new Map<string, string[]>();
  for (const key of Object.keys(keys).sort()) {
    const e = ids.has(key.split('|')[1]) ? key.split('|')[1] : '';
    out.set(e, [...(out.get(e) ?? []), key]);
  }
  return out;
}
const SHARE = /^share:(inadmissible|order)\|/;
const shareOrVariant = (key: string) => SHARE.test(key) || key.startsWith('variant:');
const computed = (r: ObservedRecord) => !r.p && !!r.b && typeof r.b === 'object' && !!r.e?.every(e => e.length === 3);


/** Entry index → policy pinned shares, for untied, defined entries. */
function pinned(f: Fixture, r: ObservedRecord, k: number): Shares | undefined {
  const line = r.l?.[k];
  const printed = line && typeof line === 'object' ? Object.fromEntries(Object.entries(line.a).map(([id, a]) => [id, a[1] ?? undefined])) : undefined;
  let value;
  try { value = expectedEntry(f.trip.expenses[k], f.trip, f, printed); } catch { return undefined; }
  if (value.tie) return undefined;
  return Object.fromEntries([...value.pinned].map(([id, v]) => [id, Number(v)]));
}

describe('Layer B detects changes the observed-vector refresh cannot hide', () => {
  test('a failure moving to another expense of the same fixture, with every aggregate balance unchanged', () => {
    // Entry A breaks the policy; entry B is correct and untied. Move A's error onto B: each member's total share is unchanged.
    let found = false;
    for (const f of fixturesOf('cancel', 'trips')) {
      const keys = byId.get(f.id);
      if (!keys || f.trip.expenses.length < 2) continue;
      const grouped = byExpense(f, keys);
      const a = f.trip.expenses.findIndex(e => grouped.get(e.id)?.some(k => SHARE.test(k)) && grouped.get(e.id)!.every(shareOrVariant));
      if (a < 0) continue;
      const r = observe(f, MODE);
      if (!computed(r)) continue;
      const policyA = pinned(f, r, a);
      if (!policyA) continue;
      const delta: Shares = Object.fromEntries(Object.entries(shares(r, a)).map(([id, v]) => [id, v - (policyA[id] ?? 0)] as [string, number]).filter(([, d]) => d));
      const b = f.trip.expenses.findIndex((e, k) => k !== a && !grouped.has(e.id) && pinned(f, r, k)
        && Object.entries(delta).every(([id, d]) => id in shares(r, k) && shares(r, k)[id] + d >= 0));
      if (b < 0) continue;
      const m = clone(r);
      for (const [id, d] of Object.entries(delta)) { shares(m, a)[id] -= d; shares(m, b)[id] += d; }
      settleVariants(m, [a, b]);
      const result = afterRefresh(f, r, m);
      assert.deepEqual(m.b, r.b, 'aggregate balances are unchanged');
      const ea = f.trip.expenses[a].id;
      const eb = f.trip.expenses[b].id;
      assert.deepEqual(result.resolved, grouped.get(ea), 'every registered failure on expense A is reported resolved');
      assert.deepEqual(result.unexpected.map(k => k.replace(SHARE, 'share:*|')), Object.keys(delta).map(id => `share:*|${eb}|${id}`).sort(),
        'the same members now fail on expense B');
      assert.match(identity(MODE, f.id, result.unexpected[0]), new RegExp(`^stamped › ${f.id} › share:\\w+\\|${eb}\\|`));
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  test('a failure moving to another member of the same expense', () => {
    let found = false;
    for (const f of fixturesOf('review-f2', 'named')) {
      const keys = byId.get(f.id);
      if (!keys || f.trip.expenses.length !== 1 || f.trip.members.length < 3) continue;
      const e = f.trip.expenses[0].id;
      const grouped = byExpense(f, keys);
      if (grouped.size !== 1 || !grouped.get(e)?.every(shareOrVariant)) continue;
      const r = observe(f, MODE);
      if (!computed(r)) continue;
      const policy = pinned(f, r, 0);
      if (!policy) continue;
      const delta = Object.entries(shares(r, 0)).map(([id, v]) => [id, v - (policy[id] ?? 0)] as [string, number]).filter(([, d]) => d);
      // Exactly one unit moved, from `loser` to `gainer`; the changed app gives it to a third member instead.
      if (delta.length !== 2 || Math.abs(delta[0][1]) !== unitOf(f)) continue;
      const [gainer, loser] = delta[0][1] > 0 ? [delta[0][0], delta[1][0]] : [delta[1][0], delta[0][0]];
      const third = Object.keys(policy).find(id => id !== gainer && id !== loser && policy[id] > 0);
      if (!third) continue;
      const m = clone(r);
      shares(m, 0)[gainer] -= unitOf(f);
      shares(m, 0)[third] += unitOf(f);
      settleVariants(m, [0]);
      restateLedger(m, { [gainer]: -unitOf(f), [third]: unitOf(f) });
      const result = afterRefresh(f, r, m);
      const registeredShares = grouped.get(e)!.filter(k => SHARE.test(k));
      assert.deepEqual(registeredShares.map(k => k.split('|')[2]).sort(), [gainer, loser].sort());
      assert.deepEqual(result.resolved, grouped.get(e)!.filter(k => !k.endsWith(`|${loser}`) || k.startsWith('variant:')),
        'the gainer no longer fails (its re-serialised variants agree with the changed app); the loser still does');
      assert.deepEqual(result.unexpected.map(k => k.replace(SHARE, 'share:*|')), [`share:*|${e}|${third}`]);
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  test('a line allocation moved between items: receipt total, member shares and balances unchanged', () => {
    let found = false;
    for (const f of fixturesOf('discounts')) {
      if (byId.has(f.id) || f.trip.expenses.length !== 1) continue;
      const r = observe(f, MODE);
      const line = r.l?.[0];
      if (!line || typeof line !== 'object') continue;
      const value = expectedEntry(f.trip.expenses[0], f.trip, f);
      const q = Number(value.lines.minor);
      const entry = Object.entries(line.a).find(([id, a]) => a[1] && Object.keys(a[1]).length >= 2
        && !value.lines.adjustments.get(id)?.ties.length && Object.values(a[1]).filter(v => v >= q).length >= 1);
      if (!entry) continue;
      const [adjustmentId, [, parts]] = entry;
      const items = Object.keys(parts!);
      const from = items.find(i => parts![i] >= q)!;
      const to = items.find(i => i !== from)!;
      const m = clone(r);
      const ml = m.l![0] as LineRecord;
      ml.a[adjustmentId][1]![from] -= q;
      ml.a[adjustmentId][1]![to] += q;
      ml.n[from] += q;
      ml.n[to] -= q;
      const result = afterRefresh(f, r, m);
      assert.deepEqual(m.e, r.e, 'receipt total and member shares are unchanged');
      assert.deepEqual(m.b, r.b, 'balances are unchanged');
      const e = f.trip.expenses[0].id;
      assert.deepEqual(result.unexpected, [
        `line:net|${e}|${from}`, `line:net|${e}|${to}`,
        `line:part|${e}|${adjustmentId}|${from}`, `line:part|${e}|${adjustmentId}|${to}`,
      ].sort());
      assert.deepEqual(result.resolved, []);
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  test('an offer\'s use grouping and per-use saving are checked, with shares unchanged', () => {
    let found = false;
    for (const f of fixturesOf('offers')) {
      if (byId.has(f.id)) continue;
      const r = observe(f, MODE);
      const line = r.l?.find(l => l && typeof l === 'object' && Object.values(l.a).some(a => a.length === 3 && a[2].length >= 2 && a[2][0][1] > 0));
      if (!line || typeof line !== 'object') continue;
      const k = r.l!.indexOf(line);
      const [adjustmentId] = Object.entries(line.a).find(([, a]) => a.length === 3 && a[2].length >= 2 && a[2][0][1] > 0)!;
      const usesOf = (record: ObservedRecord) => ((record.l![k] as LineRecord).a[adjustmentId] as [number, Record<string, number> | null, [string[], number][]])[2];
      const e = f.trip.expenses[k].id;
      // 1. Swap one item between the first two uses; the amount, line parts and shares are unchanged.
      const m = clone(r);
      const [u0, u1] = usesOf(m);
      [u0[0][0], u1[0][0]] = [u1[0][0], u0[0][0]];
      u0[0].sort(); u1[0].sort();
      const grouping = afterRefresh(f, r, m);
      assert.deepEqual(grouping.unexpected, [`offer:grouping|${e}|${adjustmentId}`]);
      assert.deepEqual(grouping.resolved, []);
      // 2. Same uses, one unit of saving moved from the first to the second; the offer's total saving is unchanged.
      const s = clone(r);
      const [v0, v1] = usesOf(s);
      v0[1] -= 1; v1[1] += 1;
      const saving = afterRefresh(f, r, s);
      assert.deepEqual(saving.unexpected, [v0, v1].map(u => `offer:use-saving|${e}|${adjustmentId}|${u[0].join('+')}`).sort());
      assert.deepEqual(saving.resolved, []);
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  test('an additional failure beside a registered one is reported, and the registered one is not', () => {
    let found = false;
    for (const f of fixturesOf('trips')) {
      const keys = byId.get(f.id);
      if (!keys || f.trip.expenses.length < 2) continue;
      const r = observe(f, MODE);
      if (!computed(r)) continue;
      const clean = f.trip.expenses.findIndex((e, k) => !Object.keys(keys).some(key => key.split('|')[1] === e.id) && pinned(f, r, k));
      if (clean < 0) continue;
      const [a, b] = Object.keys(shares(r, clean)).filter(id => shares(r, clean)[id] >= unitOf(f));
      if (!b) continue;
      const m = clone(r);
      shares(m, clean)[a] -= unitOf(f);
      shares(m, clean)[b] += unitOf(f);
      settleVariants(m, [clean]);
      restateLedger(m, { [a]: -unitOf(f), [b]: unitOf(f) });
      const result = afterRefresh(f, r, m);
      const e = f.trip.expenses[clean].id;
      assert.deepEqual(result.unexpected.map(k => k.replace(SHARE, 'share:*|')), [`share:*|${e}|${a}`, `share:*|${e}|${b}`].sort(),
        'exactly the new failure, by expense and member');
      assert.deepEqual(result.resolved, [], 'the registered failures still reproduce and stay silent');
      assert.ok(Object.keys(keys).length > 0);
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  test('one registered failure resolving while another remains', () => {
    let found = false;
    for (const f of fixturesOf('cancel', 'trips')) {
      const keys = byId.get(f.id);
      if (!keys) continue;
      const grouped = byExpense(f, keys);
      const failing = f.trip.expenses.map((e, k) => [e.id, k] as const).filter(([id]) => grouped.get(id)?.some(k => SHARE.test(k)));
      if (failing.length < 2) continue;
      const [ea, a] = failing[0];
      if (!grouped.get(ea)!.every(shareOrVariant)) continue;
      const r = observe(f, MODE);
      if (!computed(r)) continue;
      const policy = pinned(f, r, a);
      if (!policy) continue;
      const delta: Shares = Object.fromEntries(Object.entries(shares(r, a)).map(([id, v]) => [id, (policy[id] ?? 0) - v] as [string, number]).filter(([, d]) => d));
      const m = clone(r);
      for (const [id, d] of Object.entries(delta)) shares(m, a)[id] += d;
      settleVariants(m, [a]);
      restateLedger(m, delta);
      const result = afterRefresh(f, r, m);
      assert.deepEqual(result.resolved, grouped.get(ea), 'expense A\'s registered failures are reported resolved');
      assert.deepEqual(result.unexpected, []);
      const still = judge(f, m, { stamped: true }).issues;
      for (const key of grouped.get(failing[1][0])!) assert.ok(still.includes(key), `${key} still reproduces`);
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  test('opposite errors in two entries: every member\'s balance agrees, yet both entries are flagged', () => {
    let found = false;
    for (const f of fixturesOf('cancel')) {
      if (byId.has(f.id) || f.trip.expenses.length < 2) continue;
      const r = observe(f, MODE);
      if (!r.e?.every(e => e.length === 3) || !pinned(f, r, 0) || !pinned(f, r, 1)) continue;
      const q = unitOf(f);
      const [x, y] = Object.keys(shares(r, 0)).filter(id => shares(r, 0)[id] >= q && shares(r, 1)[id] >= q);
      if (!y) continue;
      const m = clone(r);
      shares(m, 0)[x] += q; shares(m, 0)[y] -= q;
      shares(m, 1)[x] -= q; shares(m, 1)[y] += q;
      settleVariants(m, [0, 1]);
      const result = afterRefresh(f, r, m);
      assert.deepEqual(m.b, r.b, 'every member\'s balance is unchanged');
      const [e0, e1] = f.trip.expenses.map(e => e.id);
      const shareKeys = result.unexpected.filter(k => k.startsWith('share:'));
      assert.deepEqual(shareKeys, [x, y].flatMap(id => [`share:inadmissible|${e0}|${id}`, `share:inadmissible|${e1}|${id}`]).sort());
      assert.ok(result.unexpected.includes('cancelling-errors'));
      assert.ok(!result.unexpected.some(k => k.startsWith('ledger:')));
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });
  // An exact tie group's count is judged from its own members. A violation on another member
  // of the same entry must not hide it (review of PR #112, finding 1).
  const fixture = (id: string) => fixturesOf(id.split('/')[0]).find(x => x.id === id)!;
  const tieOf = (f: Fixture, k: number) => expectedEntry(f.trip.expenses[k], f.trip, f).tie;

  test('a tie winner\'s unit moved to a member who is already failing: the tie group is short, and the tie count is reported', () => {
    const f = fixture('named/210109/0');
    const e = f.trip.expenses[0].id;
    const r = observe(f, MODE);
    const tie = tieOf(f, 0)!;
    assert.deepEqual([tie.members, tie.extraUnits], [['m00-300ce3', 'm03-6b694f', 'm05-676351', 'm06-bc6c04'], 1]);
    // Today: m00 wins the tie (the count is right); m01 is already inadmissible (F2).
    assert.equal(shares(r, 0)['m00-300ce3'], tie.floor.get('m00-300ce3')! + 1);
    assert.ok(byId.get(f.id)![`share:inadmissible|${e}|m01-9d53e1`]);
    const m = clone(r);
    shares(m, 0)['m00-300ce3'] -= 1;
    shares(m, 0)['m01-9d53e1'] += 1;
    settleVariants(m, [0]);
    restateLedger(m, { 'm00-300ce3': -1, 'm01-9d53e1': 1 });
    const result = afterRefresh(f, r, m);
    // m01 stays inadmissible under the same key, so before the fix this mutation was invisible.
    assert.ok(result.judgement.issues.includes(`share:inadmissible|${e}|m01-9d53e1`));
    assert.deepEqual(result.unexpected, [`entry:tie-count|${e}`]);
    assert.ok(result.resolved.every(k => k.startsWith(`variant:lists:failing-entry|${e}|`)), 'only the touched entry\'s re-serialisation keys resolve');
  });

  test('named/210109/182: the committed result gives the tie group three extra units for one, beside an unrelated inadmissible share', () => {
    const f = fixture('named/210109/182');
    const e = f.trip.expenses[0].id;
    const r = observe(f, MODE);
    const tie = tieOf(f, 0)!;
    assert.equal(tie.extraUnits, 1);
    assert.equal(tie.members.filter(id => shares(r, 0)[id] === tie.floor.get(id)! + 1).length, 3);
    const issues = judge(f, r, { stamped: true }).issues;
    assert.ok(issues.includes(`share:inadmissible|${e}|m06-808409`) && issues.includes(`entry:tie-count|${e}`));
    assert.deepEqual(byId.get(f.id)![`entry:tie-count|${e}`], ['F2'], 'registered individually, attributed to F2');
    // The changed app gives one of the three back to its untied owner: still the wrong count (two for one).
    const m = clone(r);
    shares(m, 0)['m00-7dde7a'] -= 1;
    shares(m, 0)['m06-808409'] += 1;
    settleVariants(m, [0]);
    restateLedger(m, { 'm00-7dde7a': -1, 'm06-808409': 1 });
    const result = afterRefresh(f, r, m);
    assert.ok(result.judgement.issues.includes(`entry:tie-count|${e}`), 'the tie group is still over its count');
    assert.ok(!result.unexpected.includes(`entry:tie-count|${e}`) && !result.resolved.includes(`entry:tie-count|${e}`));
  });

  test('an unrelated sub-unit share does not hide a tie count on a whole-unit settlement', () => {
    let found = false;
    for (const f of fixturesOf('fx', 'trips', 'cancel', 'equal', 'weighted')) {
      if (unitOf(f) !== 100) continue;
      const keys = byId.get(f.id) ?? {};
      const r = observe(f, MODE);
      if (!computed(r)) continue;
      const k = f.trip.expenses.findIndex((x, n) => !Object.keys(keys).some(key => key.split('|')[1] === x.id) && tieOf(f, n));
      if (k < 0) continue;
      const tie = tieOf(f, k)!;
      const winner = tie.members.find(id => shares(r, k)[id] === tie.floor.get(id)! + 100);
      const [a, b] = Object.keys(shares(r, k)).filter(id => !tie.members.includes(id) && shares(r, k)[id] >= 100).sort();
      if (!winner || !b) continue;
      // A and B lose and gain half a unit; the tie winner's unit goes to A.
      const m = clone(r);
      shares(m, k)[winner] -= 100;
      shares(m, k)[a] += 50;
      shares(m, k)[b] += 50;
      settleVariants(m, [k]);
      restateLedger(m, { [winner]: -100, [a]: 50, [b]: 50 });
      const result = afterRefresh(f, r, m);
      const e = f.trip.expenses[k].id;
      assert.deepEqual(result.unexpected.filter(key => !key.startsWith('settlement:')),
        [`entry:tie-count|${e}`, `share:quantum|${e}|${a}`, `share:quantum|${e}|${b}`].sort());
      assert.ok(result.unexpected.filter(key => key.startsWith('settlement:')).every(key => key.startsWith('settlement:not-whole-units|')));
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  test('legitimate alternative exact-tie winners still pass on a real fixture', () => {
    let found = false;
    for (const f of fixturesOf('equal', 'weighted')) {
      const keys = byId.get(f.id) ?? {};
      const r = observe(f, MODE);
      if (!computed(r) || f.trip.expenses.length !== 1) continue;
      const e = f.trip.expenses[0].id;
      if (Object.keys(keys).some(key => key.startsWith('share:') || key.startsWith('entry:'))) continue;
      const tie = tieOf(f, 0);
      if (!tie) continue;
      const q = unitOf(f);
      const winner = tie.members.find(id => shares(r, 0)[id] === tie.floor.get(id)! + q);
      const other = tie.members.find(id => shares(r, 0)[id] === tie.floor.get(id)!);
      if (!winner || !other) continue;
      const m = clone(r);
      shares(m, 0)[winner] -= q;
      shares(m, 0)[other] += q;
      assert.ok(!judge(f, m, { stamped: true }).issues.some(key => key.includes(`|${e}`) && !key.startsWith('variant:') && !key.startsWith('ledger:') && !key.startsWith('settlement:')),
        `${f.id}: ${other} winning the tie instead of ${winner} meets the policy`);
      found = true;
      break;
    }
    assert.ok(found, 'no candidate fixture');
  });

  // Duplicate promotion uses (review of PR #112, finding 2): offers/210110/19's first use is
  // [i0, i2] with a saving of 270. A map keyed by item set used to collapse a duplicate of it.
  test('offers/210110/19: a duplicated promotion use is a grouping violation, and its saving is still checked', () => {
    const f = fixture('offers/210110/19');
    assert.ok(!byId.has(f.id), 'meets the policy today');
    const r = observe(f, MODE);
    const k = 0;
    const e = f.trip.expenses[k].id;
    const [adjustmentId] = Object.entries((r.l![k] as LineRecord).a).find(([, a]) => a.length === 3)!;
    const usesOf = (record: ObservedRecord) => ((record.l![k] as LineRecord).a[adjustmentId] as [number, Record<string, number> | null, [string[], number][]])[2];
    const first = usesOf(r)[0];
    assert.deepEqual([first[0].map(id => id.split('-').pop()), first[1]], [['i0', 'i2'], 270]);
    const label = first[0].join('+');
    const mutate = (change: (uses: [string[], number][]) => void) => { const m = clone(r); change(usesOf(m)); return afterRefresh(f, r, m); };
    // 1. The first use and its saving of 270, duplicated.
    const duplicate = mutate(uses => { uses.push(clone(uses[0])); });
    assert.deepEqual([duplicate.unexpected, duplicate.resolved], [[`offer:grouping|${e}|${adjustmentId}`], []]);
    // 2. Duplicated with a different saving.
    const differing = mutate(uses => { uses.push([clone(uses[0][0]), 300]); });
    assert.deepEqual([differing.unexpected, differing.resolved], [[`offer:grouping|${e}|${adjustmentId}`, `offer:use-saving|${e}|${adjustmentId}|${label}`], []]);
    // 3. Uses reordered: equivalent, no difference.
    const reordered = clone(r);
    usesOf(reordered).reverse();
    assert.deepEqual(layerB(f, reordered, MODE, registered).judgement.issues, []);
    // 4. A use missing, and another use's saving wrong: both reported.
    const missing = mutate(uses => { uses.shift(); uses[0][1] += 1; });
    assert.deepEqual(missing.unexpected, [`offer:grouping|${e}|${adjustmentId}`, `offer:use-saving|${e}|${adjustmentId}|${usesOf(r)[1][0].join('+')}`]);
    // 5. An extra use, beside the stated ones.
    const extra = mutate(uses => { uses.push([[`${e}-i9`], 1]); });
    assert.deepEqual(extra.unexpected, [`offer:grouping|${e}|${adjustmentId}`]);
  });

  // Package 1.6 refuses some new offers outright (lib/offer-containment.ts). The refusal is
  // registered as an exact `trip-refused` key per fixture, so it cannot silently lift, spread
  // to another fixture or change reason, even after the observed vectors are refreshed.
  const CONTAINMENT = /can’t yet keep each use’s saving with its own items/;
  const containedCase = (mechanism: string) => cases.find(c => Object.entries(c.i).some(([key, ids]) => key.startsWith('trip-refused|') && CONTAINMENT.test(key) && ids.includes(mechanism)));

  test('a containment refusal that is lifted is reported resolved, and the pooled result it was hiding is unexpected', () => {
    const c = containedCase('D1');
    assert.ok(c, 'no contained D1 fixture in the stamped register');
    const f = fixturesOf(c.f.split('/')[0]).find(x => x.id === c.f)!;
    const r = observe(f, MODE);
    assert.match(r.refused ?? '', CONTAINMENT);
    // The changed app accepts the new entry with today's pooled calculation, as it did before 1.6.
    const m = observe(f, 'receipt-offers');
    assert.ok(m.e && !m.refused);
    const result = afterRefresh(f, r, m);
    assert.deepEqual(result.resolved, Object.keys(c.i), 'the refusal key is resolved');
    assert.ok(result.unexpected.some(k => k.startsWith(`line:part|${f.trip.expenses[0].id}|`)), 'D1\'s pooled line parts are unexpected');
    assert.ok(result.unexpected.some(k => k.startsWith('share:')), 'D1\'s moved shares are unexpected');
  });

  test('a containment refusal that spreads to a passing offer fixture is unexpected', () => {
    const f = fixturesOf('offers').find(x => !byId.has(x.id) && observe(x, MODE).e)!;
    assert.ok(f, 'no passing offer fixture');
    const r = observe(f, MODE);
    const message = '“This offer” is used 2 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items. Add each use as its own offer on just its items, or enter the saving as an amount and use Split between items manually.';
    const result = afterRefresh(f, r, { id: f.id, refused: message });
    assert.equal(result.unexpected.length, 1);
    assert.match(result.unexpected[0], /^trip-refused\|.*can’t yet keep each use’s saving/);
    assert.deepEqual(result.resolved, []);
  });

  test('a contained offer refused for another reason swaps exactly its refusal key', () => {
    const c = containedCase('D1');
    assert.ok(c, 'no contained D1 fixture in the stamped register');
    const f = fixturesOf(c.f.split('/')[0]).find(x => x.id === c.f)!;
    const r = observe(f, MODE);
    const result = afterRefresh(f, r, { id: f.id, refused: 'Converted amount is out of range' });
    assert.deepEqual(result.resolved, Object.keys(c.i));
    assert.deepEqual(result.unexpected, ['trip-refused|Converted amount is out of range']);
  });

  // The 1.6 follow-up accepts the 44 set-price presets shared across the offer's items (D01, formerly
  // OBS-2.1-3). They now pass with no register entry, so a refusal returning to one of them is unexpected.
  test('a containment refusal returning to a D01 preset shared across the offer is unexpected', () => {
    const shared = fixturesOf('offers').find(x => !byId.has(x.id) && x.trip.expenses.some(e => e.adjustments?.some(a => a.rule?.pairing
      && a.rule.benefit === 'price' && a.rule.value > 0 && !a.rewardOnly && (x.intent.offerUses?.[a.id]?.length ?? 0) > 1)))!;
    assert.ok(shared, 'no passing shared preset fixture');
    const r = observe(shared, MODE);
    assert.ok(r.e && !r.refused, 'accepted on the write path');
    const result = afterRefresh(shared, r, { id: shared.id, refused: '“Buy one, get one for a set price” is used 2 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items.' });
    assert.equal(result.unexpected.length, 1);
    assert.match(result.unexpected[0], /^trip-refused\|/);
    assert.deepEqual(result.resolved, []);
  });
});
