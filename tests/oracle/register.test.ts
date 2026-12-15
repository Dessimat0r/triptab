/**
 * The register format: exact keys per fixture, the digest and the summary
 * check. Mutation tests against real fixtures are in layer-b.test.ts.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODES } from './records';
import { diffRegisteredIssues, loadRegister, registeredIssues, summarise, type RegisterCase } from './register';

const cases: RegisterCase[] = [
  { f: 'first', i: { 'share:inadmissible|e1|m1': ['F2'], 'share:inadmissible|e1|m2': ['F2'] } },
  { f: 'second', i: { 'share:inadmissible|e1|m1': ['F2'], 'settled:policy-residual|m1': ['F2', 'F1'] } },
];
const text = {
  F1: { id: 'F1', finding: 'F1', remediation: '2.2', summary: '' },
  F2: { id: 'F2', finding: 'F2', remediation: '3.1', summary: '' },
};

test('an issue registered on a different fixture cannot silence a new failure', () => {
  const expected = registeredIssues(cases);
  assert.deepEqual(diffRegisteredIssues(expected.get('first')!, ['share:inadmissible|e1|m1', 'share:inadmissible|e1|m2', 'settled:policy-residual|m1']),
    { unexpected: ['settled:policy-residual|m1'], resolved: [] });
});

test('one resolved issue is detected while another issue still reproduces', () => {
  const expected = registeredIssues(cases);
  assert.deepEqual(diffRegisteredIssues(expected.get('second')!, ['share:inadmissible|e1|m1']),
    { unexpected: [], resolved: ['settled:policy-residual|m1'] });
  assert.deepEqual(diffRegisteredIssues(expected.get('second')!, ['settled:policy-residual|m1', 'share:inadmissible|e1|m1']),
    { unexpected: [], resolved: [] });
});

test('the same invariant on another member or expense is a different issue', () => {
  const expected = registeredIssues(cases);
  assert.deepEqual(diffRegisteredIssues(expected.get('first')!, ['share:inadmissible|e1|m1', 'share:inadmissible|e1|m3']),
    { unexpected: ['share:inadmissible|e1|m3'], resolved: ['share:inadmissible|e1|m2'] });
  assert.deepEqual(diffRegisteredIssues(expected.get('first')!, ['share:inadmissible|e2|m1', 'share:inadmissible|e2|m2']),
    { unexpected: ['share:inadmissible|e2|m1', 'share:inadmissible|e2|m2'], resolved: ['share:inadmissible|e1|m1', 'share:inadmissible|e1|m2'] });
});

test('a fixture may appear only once', () => {
  assert.throws(() => registeredIssues([...cases, { f: 'first', i: {} }]), /duplicate fixture first/);
});

test('the summary counts fixtures, pairs and invariants per finding', () => {
  const r = summarise('stamped', '', { judged: 3, passing: 1, unjudged: 0, agreeRefused: 0 }, cases, text);
  assert.equal(r.fixturesRegistered, 2);
  assert.equal(r.pairs, 4);
  assert.deepEqual(r.entries.map(e => [e.id, e.fixtures, e.pairs, e.invariants]), [
    ['F1', 1, 1, { 'settled:policy-residual': 1 }],
    ['F2', 2, 4, { 'settled:policy-residual': 1, 'share:inadmissible': 3 }],
  ]);
});

test('every committed register loads: digest, counts and mechanism IDs agree with its cases', () => {
  for (const mode of MODES) {
    const { register, cases: loaded } = loadRegister(mode);
    assert.equal(register.mode, mode);
    assert.equal(loaded.length, register.fixturesRegistered);
    assert.ok(register.fixturesPassing + register.fixturesRegistered <= register.fixturesJudged);
  }
});
