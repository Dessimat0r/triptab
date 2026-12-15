/**
 * The expected-failure register: its format, loading and the exact
 * comparison the oracle job makes (Layer B). No TripTab imports.
 *
 * Per calculation mode, tests/fixtures/expected/<mode>/ holds:
 *  - register.json: a readable summary per finding (fixtures, issue pairs and
 *    counts per invariant) and the digest of the cases file;
 *  - cases.jsonl.gz: one line per failing fixture, `{ f, i }`, where `i` maps
 *    each exact issue key (see compare.ts) to the findings that explain it.
 *
 * A fixture must show exactly its registered keys: a new key, a key that
 * moved to another expense, member, item or adjustment, or a resolved key
 * all fail the job.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { judge } from './compare';
import type { Mode, ObservedRecord } from './records';
import { EXPECTED_DIR, readJson, readJsonlGz } from './store';
import type { Fixture } from './types';

export type RegisterCase = { f: string; i: Record<string, string[]> };

export type RegisterEntry = {
  id: string;
  finding: string;
  remediation: string;
  summary: string;
  status: 'expected-failure';
  /** Fixtures with at least one key attributed to this finding. */
  fixtures: number;
  /** Fixture–key pairs attributed to this finding. */
  pairs: number;
  /** Pairs per invariant (the part of a key before the first "|"). */
  invariants: Record<string, number>;
};

export type Register = {
  mode: Mode;
  description: string;
  fixturesJudged: number;
  fixturesPassing: number;
  /** Entries whose result the recorded policy does not define, though TripTab calculated one (not judged). */
  entriesUnjudged: number;
  /** Entries the policy does not define and TripTab refused (agreement). */
  entriesAgreeRefused: number;
  fixturesRegistered: number;
  pairs: number;
  cases: { file: string; records: number; sha256: string };
  entries: RegisterEntry[];
};

type MechanismText = Record<string, { id: string; finding: string; remediation: string; summary: string }>;

export const invariantOf = (key: string) => key.split('|')[0];

/** The register summary for a mode's cases. */
export function summarise(mode: Mode, description: string, counts: { judged: number; passing: number; unjudged: number; agreeRefused: number }, cases: RegisterCase[], mechanisms: MechanismText, digest = ''): Register {
  const entries: RegisterEntry[] = [];
  for (const id of Object.keys(mechanisms)) {
    let fixtures = 0;
    let pairs = 0;
    const invariants: Record<string, number> = {};
    for (const c of cases) {
      const keys = Object.entries(c.i).filter(([, ids]) => ids.includes(id)).map(([key]) => key);
      if (!keys.length) continue;
      fixtures++;
      pairs += keys.length;
      for (const key of keys) invariants[invariantOf(key)] = (invariants[invariantOf(key)] ?? 0) + 1;
    }
    if (!fixtures) continue;
    entries.push({ ...mechanisms[id], status: 'expected-failure', fixtures, pairs, invariants: Object.fromEntries(Object.entries(invariants).sort()) });
  }
  return {
    mode, description, fixturesJudged: counts.judged, fixturesPassing: counts.passing,
    entriesUnjudged: counts.unjudged, entriesAgreeRefused: counts.agreeRefused,
    fixturesRegistered: cases.length, pairs: cases.reduce((s, c) => s + Object.keys(c.i).length, 0),
    cases: { file: 'cases.jsonl.gz', records: cases.length, sha256: digest },
    entries,
  };
}

/** Load a mode's register and its cases, checking the digest and that the summary matches the cases. */
export function loadRegister(mode: Mode): { register: Register; cases: RegisterCase[] } {
  const dir = path.join(EXPECTED_DIR, mode);
  const register = readJson<Register>(path.join(dir, 'register.json'));
  const { records: cases, digest } = readJsonlGz<RegisterCase>(path.join(dir, register.cases.file));
  assert.equal(digest, register.cases.sha256, `${mode}/${register.cases.file} does not match register.json`);
  assert.equal(cases.length, register.cases.records);
  const findings = Object.fromEntries(register.entries.map(e => [e.id, e]));
  const again = summarise(mode, register.description, {
    judged: register.fixturesJudged, passing: register.fixturesPassing, unjudged: register.entriesUnjudged, agreeRefused: register.entriesAgreeRefused,
  }, cases, findings, digest);
  assert.deepEqual(again.entries, register.entries, `${mode}: register.json's per-finding counts do not match its cases`);
  for (const c of cases) for (const [key, ids] of Object.entries(c.i)) {
    assert.ok(ids.length > 0, `${mode} ${c.f} ${key}: no finding`);
    for (const id of ids) assert.ok(findings[id], `${mode} ${c.f} ${key}: unknown finding ${id}`);
  }
  return { register, cases };
}

/** The exact registered keys per fixture. */
export function registeredIssues(cases: RegisterCase[]): Map<string, Set<string>> {
  const covered = new Map<string, Set<string>>();
  for (const c of cases) {
    assert.ok(!covered.has(c.f), `duplicate fixture ${c.f}`);
    covered.set(c.f, new Set(Object.keys(c.i)));
  }
  return covered;
}

export function diffRegisteredIssues(expected: Iterable<string>, actual: Iterable<string>) {
  const known = new Set(expected);
  const observed = new Set(actual);
  return {
    unexpected: [...observed].filter(issue => !known.has(issue)).sort(),
    resolved: [...known].filter(issue => !observed.has(issue)).sort(),
  };
}

/**
 * Layer B for one fixture: judge an observed record against the policy and
 * diff its keys with the fixture's registered keys. This is exactly what the
 * oracle job does after Layer A has checked the record against its frozen
 * vector.
 */
export function layerB(fixture: Fixture, record: ObservedRecord, mode: Mode, registered: Map<string, Set<string>>) {
  const judgement = judge(fixture, record, { stamped: mode === 'stamped' });
  return { judgement, ...diffRegisteredIssues(registered.get(fixture.id) ?? [], judgement.issues) };
}
