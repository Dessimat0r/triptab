import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Register } from './attribution';
import { diffRegisteredIssues, registeredIssues } from './register';

const register: Register = {
  mode: 'stamped', description: '', fixturesJudged: 2, fixturesPassing: 0,
  entries: [{
    id: 'F2', finding: 'F2', remediation: '3.1', summary: '', status: 'expected-failure', count: 2,
    cases: [
      { fixtures: ['first'], issues: ['entry:inadmissible'] },
      { fixtures: ['second'], issues: ['entry:inadmissible', 'settled:policy-residual'] },
    ],
  }],
};

test('an issue registered on a different fixture cannot silence a new failure', () => {
  const expected = registeredIssues(register);
  assert.deepEqual(diffRegisteredIssues(expected.get('first')!, ['entry:inadmissible', 'settled:policy-residual']),
    { unexpected: ['settled:policy-residual'], resolved: [] });
});

test('one resolved issue is detected while another issue still reproduces', () => {
  const expected = registeredIssues(register);
  assert.deepEqual(diffRegisteredIssues(expected.get('second')!, ['entry:inadmissible']),
    { unexpected: [], resolved: ['settled:policy-residual'] });
  assert.deepEqual(diffRegisteredIssues(expected.get('second')!, ['settled:policy-residual', 'entry:inadmissible']),
    { unexpected: [], resolved: [] });
});
