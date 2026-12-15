/**
 * The oracle job's per-mode check, used by tests/oracle/mode-<mode>.test.ts:
 *
 * 1. Frozen observed vectors (Layer A). TripTab's result for every fixture,
 *    by member ID, must equal the committed vector exactly. Any change to an
 *    existing rule's output, or to today's write path, fails here with the
 *    members whose shares moved.
 * 2. The expected-failure register (Layer B). Every difference between
 *    TripTab and the independent policy must be listed in the mode's
 *    register, and each fixture must still show exactly the differences that
 *    were recorded for it. Remove resolved findings from that fixture only.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { identity, type TripJudgement } from './compare';
import { layerB, loadRegister, registeredIssues } from './register';
import { CLASSES, loadClass } from './corpus';
import { forStorage, fromStorage, type Mode, type ObservedRecord, type StoredRecord } from './records';
import { OBSERVED_DIR, readJson, readJsonlGz, type Manifest } from './store';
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
  const lineCount = Math.max(frozen.l?.length ?? 0, fresh.l?.length ?? 0);
  for (let k = 0; k < lineCount; k++) {
    const a = frozen.l?.[k] ?? null;
    const b = fresh.l?.[k] ?? null;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const label = `lines ${fixture.trip.expenses[k]?.id ?? k}`;
    if (!a || !b || typeof a === 'string' || typeof b === 'string') { out.push(`${label}: ${JSON.stringify(a)} → ${JSON.stringify(b)}`); continue; }
    for (const id of new Set([...Object.keys(a.n), ...Object.keys(b.n)])) {
      if (a.n[id] !== b.n[id]) out.push(`${label}: item ${id} net ${a.n[id]} → ${b.n[id]}`);
    }
    for (const id of new Set([...Object.keys(a.a), ...Object.keys(b.a)])) {
      if (JSON.stringify(a.a[id]) !== JSON.stringify(b.a[id])) out.push(`${label}: adjustment ${id} ${JSON.stringify(a.a[id])} → ${JSON.stringify(b.a[id])}`);
    }
  }
  for (const key of ['x', 'p', 'sb', 'v', 'ar'] as const) {
    if (JSON.stringify(frozen[key]) !== JSON.stringify(fresh[key])) out.push(`${key}: ${JSON.stringify(frozen[key])} → ${JSON.stringify(fresh[key])}`);
  }
  return out.length ? out : ['variant results (vh digest) changed'];
}

export function checkMode(mode: Mode) {
  const { register, cases } = loadRegister(mode);
  const registered = registeredIssues(cases);
  const manifest = readJson<Manifest>(path.join(OBSERVED_DIR, mode, 'MANIFEST.json'));
  const judged = new Map<string, { fixture: Fixture; judgement: TripJudgement; unexpected: string[]; resolved: string[] }>();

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
          judged.set(fixture.id, { fixture, ...layerB(fixture, fresh, mode, registered) });
        });
        assert.equal(changes.length, 0,
          `${changes.length} fixture(s) changed under "${mode}". An existing calculation's output moved; `
          + `if the change is deliberate and reviewed, see tests/oracle/README.md.\n  ${changes.slice(0, LIMIT).join('\n  ')}`);
      });
    }

    test('every fixture shows exactly its registered policy differences', () => {
      assert.equal(judged.size, register.fixturesJudged, 'Run the whole mode file: the register covers every class');
      const unregistered: string[] = [];
      const landed: string[] = [];
      let passing = 0;
      let unjudged = 0;
      let agreeRefused = 0;
      for (const [id, { judgement, unexpected, resolved }] of judged) {
        if (!judgement.issues.length) passing++;
        unjudged += judgement.entries.filter(e => e.verdict === 'unjudged').length;
        agreeRefused += judgement.entries.filter(e => e.verdict === 'agree-refused').length;
        for (const key of unexpected) unregistered.push(identity(mode, id, key));
        for (const key of resolved) landed.push(identity(mode, id, key));
      }
      for (const id of registered.keys()) assert.ok(judged.has(id), `Unknown registered fixture ${id}`);
      assert.equal(unregistered.length, 0,
        `${unregistered.length} unregistered difference(s) from the policy (a new defect, or a known one that moved to another expense, member, item or adjustment):\n  ${unregistered.slice(0, LIMIT).join('\n  ')}`);
      assert.equal(landed.length, 0,
        `${landed.length} registered difference(s) no longer reproduce. If a remediation landed, remove exactly these pairs from tests/fixtures/expected/${mode}/cases.jsonl.gz (npm run oracle:freeze -- --phase register) so they become blocking assertions:\n  ${landed.slice(0, LIMIT).join('\n  ')}`);
      assert.equal(passing, register.fixturesPassing, 'Fixtures meeting the policy');
      assert.equal(unjudged, register.entriesUnjudged, 'Entries the policy does not define');
      assert.equal(agreeRefused, register.entriesAgreeRefused, 'Entries the policy does not define and TripTab refuses');
    });
  });
}
