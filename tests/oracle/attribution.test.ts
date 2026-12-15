/**
 * D1 is registered only where the evidence shows it (review of PR #112,
 * finding 3). A custom multi-use offer is necessary for D1 but not
 * sufficient: D1 is a saving moving between uses. Every registered key
 * attributed to D1, in every calculation mode, must therefore rest on
 * TripTab's own printed lines (committed observed vectors) moving a saving
 * between the uses of a custom multi-use offer:
 *
 *  - on an accepted entry: the key's own expense, under the key's mode;
 *  - on package 1.6's containment refusal (no lines are printed): the same
 *    receipt as a stored entry under `receipt-offers`, the rule the write path
 *    stamped before 1.6. Line allocation does not depend on the calculation
 *    rule, so those lines are the ones the refused entry would print.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { customMultiUse, savingsMove } from './attribution';
import { loadClass } from './corpus';
import { MODES, fromStorage, type Mode, type ObservedRecord, type StoredRecord } from './records';
import { loadRegister } from './register';
import { OBSERVED_DIR, readJsonlGz } from './store';
import type { Fixture } from './types';

const frozen = new Map<string, Map<string, ObservedRecord>>();
function committed(mode: Mode, fixtureId: string): ObservedRecord {
  const cls = fixtureId.split('/')[0];
  const file = `${mode}/${cls}`;
  if (!frozen.has(file)) {
    const records = readJsonlGz<StoredRecord>(path.join(OBSERVED_DIR, mode, `${cls}.jsonl.gz`)).records;
    frozen.set(file, new Map(records.map(r => [r.id, fromStorage(r)])));
  }
  return frozen.get(file)!.get(fixtureId)!;
}
const fixtures = new Map<string, Fixture>();
function fixture(id: string): Fixture {
  if (!fixtures.has(id)) for (const f of loadClass(id.split('/')[0])) fixtures.set(f.id, f);
  return fixtures.get(id)!;
}
const CONTAINMENT = /can’t yet keep each use’s saving with its own items/;
const PERCENT_87 = 'offers/210110/87';

describe('D1 is attributed only where a saving moves between uses', () => {
  for (const mode of MODES) {
    test(`${mode}: every key attributed to D1 rests on its own expense's lines moving a saving`, () => {
      const { cases } = loadRegister(mode);
      let keys = 0;
      for (const c of cases) {
        const f = fixture(c.f);
        const record = committed(mode, c.f);
        for (const [key, ids] of Object.entries(c.i)) {
          if (!ids.includes('D1')) continue;
          keys++;
          const expenseId = key.split('|')[1];
          const k = f.trip.expenses.findIndex(e => e.id === expenseId);
          if (key.startsWith('trip-refused|')) {
            assert.match(key, CONTAINMENT, `${mode} › ${c.f} › ${key}: only package 1.6's containment refusal is D1's`);
            const stored = committed('receipt-offers', c.f);
            assert.ok(f.trip.expenses.some((e, n) => savingsMove(e, f, stored.l?.[n])), `${mode} › ${c.f}: the stored-entry calculation moves no saving between uses`);
          } else if (k >= 0) {
            assert.ok(savingsMove(f.trip.expenses[k], f, record.l?.[k]), `${mode} › ${c.f} › ${key}: expense's lines move no saving between uses`);
          } else {
            // Trip-level keys (cancelling errors, a policy residual): D1 from a failing entry that shows it.
            assert.ok(f.trip.expenses.some((e, n) => savingsMove(e, f, record.l?.[n])), `${mode} › ${c.f} › ${key}: no entry moves a saving between uses`);
          }
        }
      }
      assert.ok(keys > 0, `${mode}: no D1 keys at all`);
    });
  }

  // Package 1.6 refused 90 set-price or amount-off offers; its follow-up also contains the 16
  // percentages off the cheapest item that 1.6 accepted, and reports 6 such percentages on whole-unit
  // receipts (refused before for their sub-unit total) as containment refusals. No D1 entry is accepted.
  test('stamped: every D1 fixture is a containment refusal: 90 set price or amount off, 22 percentages', () => {
    const { cases } = loadRegister('stamped');
    const d1 = cases.filter(c => Object.values(c.i).some(ids => ids.includes('D1')));
    const refused = d1.filter(c => Object.keys(c.i).some(k => k.startsWith('trip-refused|') && CONTAINMENT.test(k)));
    assert.equal(d1.length, 112);
    assert.equal(refused.length, 112);
    for (const c of d1) assert.deepEqual(Object.values(c.i), [['D1']], `${c.f}: only the containment refusal`);
    const percent = refused.filter(c => fixture(c.f).trip.expenses.some(e => customMultiUse(e, fixture(c.f)) && (e.adjustments ?? []).some(a => a.rule?.buy && !a.rule.pairing && a.rule.benefit === 'percent')));
    assert.equal(percent.length, 22);
    const wholeUnit = percent.filter(c => ['JPY', 'KRW', 'VND'].includes(fixture(c.f).trip.expenses[0].currency ?? ''));
    assert.deepEqual(wholeUnit.map(c => c.f).sort(), ['47', '299', '331', '347', '504', '876'].map(n => `offers/210110/${n}`).sort());
    assert.ok(!d1.some(c => c.f === PERCENT_87), `${PERCENT_87} is not D1`);
  });

  test(`${PERCENT_87}: per-use savings with sub-yen printing are OBS-2.1-1, not D1, in every mode`, () => {
    const f = fixture(PERCENT_87);
    const e = f.trip.expenses[0];
    const offer = e.adjustments!.find(a => a.rule)!;
    // A percentage off the cheapest item of each use, credited to that item only, on a yen receipt.
    assert.ok(customMultiUse(e, f) && offer.rewardOnly && offer.rule!.benefit === 'percent' && e.currency === 'JPY');
    for (const mode of MODES) {
      const record = committed(mode, f.id);
      const lines = record.l?.[0];
      assert.ok(lines && typeof lines === 'object', `${mode}: lines printed`);
      const [, parts, uses] = lines.a[offer.id] as [number, Record<string, number>, [string[], number][]];
      // Each use's parts add up to that use's own saving: nothing moves between uses.
      for (const [items, saving] of uses) assert.equal(items.reduce((s, id) => s + (parts[id] ?? 0), 0), saving);
      assert.ok(!savingsMove(e, f, lines));
      // The savings are exact to the hundredth of a yen (¥378.25 and ¥9.75): whole-unit printing, OBS-2.1-1.
      assert.deepEqual(uses.map(([, saving]) => saving), [37825, 975]);
      const keys = loadRegister(mode).cases.find(c => c.f === f.id)?.i ?? {};
      assert.ok(Object.keys(keys).length > 0, `${mode}: registered`);
      for (const [key, ids] of Object.entries(keys)) {
        assert.ok(!ids.includes('D1'), `${mode} › ${key}: not D1`);
        if (key.startsWith('line:') || key.startsWith('offer:')) assert.ok(ids.includes('OBS-2.1-1'), `${mode} › ${key}: OBS-2.1-1`);
      }
    }
  });
});
