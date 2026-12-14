/**
 * The oracle job's per-mode check, used by tests/oracle/mode-<mode>.test.ts:
 *
 * 1. Frozen observed vectors (Layer A). TripTab's result for every fixture,
 *    by member ID, must equal the committed vector exactly. Any change to an
 *    existing rule's output, or to today's write path, fails here with the
 *    members whose shares moved.
 * 2. The expected-failure register (Layer B). Every difference between
 *    TripTab and the independent policy must be listed in the mode's
 *    register, and every listed fixture must still show one of its entry's
 *    differences. A listed fixture that now meets the policy fails too: its
 *    remediation has landed, so remove it from the register and the fixture
 *    becomes a blocking assertion.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import type { Register } from './attribution';
import { judge, type TripJudgement } from './compare';
import { CLASSES, loadClass } from './corpus';
import { forStorage, fromStorage, type Mode, type ObservedRecord, type StoredRecord } from './records';
import { EXPECTED_DIR, OBSERVED_DIR, readJson, readJsonlGz, type Manifest } from './store';
import { observe } from './triptab';
import type { Fixture } from './types';

const LIMIT = 25;

/** What changed between a frozen and a fresh record, by member ID. */
export function describeChange(fixture: Fixture, frozen: ObservedRecord, fresh: ObservedRecord): string[] {
  const out: string[] = [];
  if (frozen.refused !== fresh.refused) out.push(`trip: refused ${JSON.stringify(frozen.refused)} → ${JSON.stringify(fresh.refused)}`);
  const entries = Math.max(frozen.e?.length ?? 0, fresh.e?.length ?? 0);
  for (let k = 0; k < entries; k++) {
    const a = frozen.e?.[k];
    const b = fresh.e?.[k];
    const label = `entry ${fixture.trip.expenses[k]?.id ?? k}`;
    if (!a || !b) { out.push(`${label}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`); continue; }
    if (a[0] !== b[0]) out.push(`${label}: rule ${a[0]} → ${b[0]}`);
    if (a.length !== b.length || a[1] !== b[1]) { out.push(`${label}: total ${JSON.stringify(a[1])} → ${JSON.stringify(b[1])}`); continue; }
    if (a.length === 3 && b.length === 3) {
      for (const id of new Set([...Object.keys(a[2]), ...Object.keys(b[2])])) {
        if (a[2][id] !== b[2][id]) out.push(`${label}: member ${id} share ${a[2][id]} → ${b[2][id]}`);
      }
    }
  }
  const map = (value: ObservedRecord['b']) => (typeof value === 'object' ? value : {});
  if (typeof frozen.b !== typeof fresh.b || (typeof frozen.b === 'string' && frozen.b !== fresh.b)) out.push(`balances: ${JSON.stringify(frozen.b)} → ${JSON.stringify(fresh.b)}`);
  else for (const id of new Set([...Object.keys(map(frozen.b)), ...Object.keys(map(fresh.b))])) {
    if (map(frozen.b)[id] !== map(fresh.b)[id]) out.push(`balances: member ${id} ${map(frozen.b)[id]} → ${map(fresh.b)[id]}`);
  }
  for (const key of ['x', 'p', 'sb', 'v', 'ar'] as const) {
    if (JSON.stringify(frozen[key]) !== JSON.stringify(fresh[key])) out.push(`${key}: ${JSON.stringify(frozen[key])} → ${JSON.stringify(fresh[key])}`);
  }
  return out.length ? out : ['variant results (vh digest) changed'];
}

export function checkMode(mode: Mode) {
  const register = readJson<Register>(path.join(EXPECTED_DIR, mode, 'register.json'));
  const manifest = readJson<Manifest>(path.join(OBSERVED_DIR, mode, 'MANIFEST.json'));
  const judged = new Map<string, { fixture: Fixture; judgement: TripJudgement }>();

  describe(`oracle mode "${mode}"`, () => {
    for (const cls of CLASSES) {
      test(`${cls}: TripTab's results equal the frozen observed vectors, by member ID`, () => {
        const file = `${cls}.jsonl.gz`;
        const { records, digest } = readJsonlGz<StoredRecord>(path.join(OBSERVED_DIR, mode, file));
        assert.equal(digest, manifest.files[file]?.sha256, `${mode}/${file} does not match its MANIFEST.json`);
        const fixtures = loadClass(cls);
        assert.equal(records.length, fixtures.length);
        const changes: string[] = [];
        fixtures.forEach((fixture, k) => {
          assert.equal(records[k].id, fixture.id);
          const fresh = observe(fixture, mode);
          if (JSON.stringify(forStorage(fresh)) !== JSON.stringify(records[k])) {
            changes.push(`${fixture.id}:\n    ${describeChange(fixture, fromStorage(records[k]), fresh).slice(0, 8).join('\n    ')}`);
          }
          judged.set(fixture.id, { fixture, judgement: judge(fixture, fresh, { stamped: mode === 'stamped' }) });
        });
        assert.equal(changes.length, 0,
          `${changes.length} fixture(s) changed under "${mode}". An existing calculation's output moved; `
          + `if the change is deliberate and reviewed, see tests/oracle/README.md.\n  ${changes.slice(0, LIMIT).join('\n  ')}`);
      });
    }

    test('every difference from the policy is registered, and every registered failure still fails', () => {
      assert.equal(judged.size, register.fixturesJudged, 'Run the whole mode file: the register covers every class');
      const covered = new Map<string, Set<string>>();
      for (const entry of register.entries) {
        assert.equal(entry.status, 'expected-failure');
        assert.equal(entry.count, entry.fixtures.length, `${entry.id}: count`);
        for (const id of entry.fixtures) {
          const set = covered.get(id) ?? new Set();
          entry.issues.forEach(issue => set.add(issue));
          covered.set(id, set);
        }
      }
      const unregistered: string[] = [];
      let passing = 0;
      for (const [id, { judgement }] of judged) {
        if (!judgement.issues.length) passing++;
        const missing = judgement.issues.filter(issue => !covered.get(id)?.has(issue));
        if (missing.length) {
          const detail = judgement.entries.map((e, k) => (e.verdict === 'pass' ? '' : ` entry ${k}: ${e.verdict} ${e.detail ?? ''}`)).filter(Boolean).join(';');
          unregistered.push(`${id}: ${missing.join(', ')}${detail ? ` (${detail.trim()})` : ''}`);
        }
      }
      const landed: string[] = [];
      for (const entry of register.entries) {
        for (const id of entry.fixtures) {
          const issues = judged.get(id)?.judgement.issues ?? [];
          if (!issues.some(issue => entry.issues.includes(issue))) landed.push(`${entry.id} ${id}`);
        }
      }
      assert.equal(unregistered.length, 0,
        `${unregistered.length} unregistered difference(s) from the policy under "${mode}" (a new defect, or a fixed one that moved). Shares are compared by member ID:\n  ${unregistered.slice(0, LIMIT).join('\n  ')}`);
      assert.equal(landed.length, 0,
        `${landed.length} registered expected failure(s) now meet the policy under "${mode}". The remediation has landed: `
        + `remove these fixtures from tests/fixtures/expected/${mode}/register.json so they become blocking assertions:\n  ${landed.slice(0, LIMIT).join('\n  ')}`);
      assert.equal(passing, register.fixturesPassing, 'Fixtures meeting the policy');
    });
  });
}
