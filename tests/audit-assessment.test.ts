import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const audit = (file: string) => readFileSync('docs/audit/independent-review-2026-12-13/' + file + '.md', 'utf8');

test('audit progress counts each registered finding and planned package once and credits only implemented work', () => {
  const register = audit('CONSOLIDATED_FINDINGS').split('## Register by root cause')[1].split('## Where this register')[0];
  const expected = [...register.matchAll(/^\| ((?:OPUS-|[A-Z])\d+) \|/gm)].map(match => match[1]);
  assert.equal(new Set(expected).size, 59);
  const plan = [...audit('FINAL_REMEDIATION_PLAN').matchAll(/^#### (\d\.\d) ·/gm)].map(match => match[1]);
  assert.equal(new Set(plan).size, 28);
  const matrix = audit('ENGINEERING_MATRIX');
  const findings: string[] = [], packages: string[] = [], states: string[] = [], packageStates: string[] = [];
  for (const line of matrix.split('\n').filter(value => /^\| \d\.\d /.test(value))) {
    const [, number, state, ids] = line.split('|').map(value => value.trim());
    packages.push(number);
    assert.match(state, /^[VIPNB]$/);
    packageStates.push(state);
    if (ids === '-') continue;
    let status = '';
    for (const part of ids.split(', ')) {
      const pieces = part.split(' ');
      if (pieces.length === 2) status = pieces.shift()!;
      assert.match(status, /^[VIPNB]$/);
      findings.push(pieces.join(' '));
      states.push(status);
    }
  }
  assert.deepEqual(packages.sort(), plan.sort());
  assert.deepEqual(findings.sort(), expected.sort());
  const count = (status: string, list = states) => list.filter(value => value === status).length;
  const verified = count('V'), implemented = verified + count('I');
  const percentage = (n: number) => Math.round(100 * n / findings.length);
  assert.ok(matrix.includes(percentage(implemented) + '% implemented (' + implemented + '/59)'));
  assert.ok(matrix.includes(percentage(verified) + '% verified (' + verified + '/59)'));
  for (const [name, list] of [['59 findings', states], ['28 packages', packageStates]] as const) {
    assert.ok(matrix.includes('Of ' + name + ': ' + [...'VIPNB'].map(status => status + '=' + count(status, list)).join(', ')));
  }
});
