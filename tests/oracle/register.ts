import assert from 'node:assert/strict';
import type { Register } from './attribution';

/** Build the exact issue set per fixture; findings may share the same pair. */
export function registeredIssues(register: Register): Map<string, Set<string>> {
  const covered = new Map<string, Set<string>>();
  for (const entry of register.entries) {
    assert.equal(entry.status, 'expected-failure');
    const seen = new Set<string>();
    for (const group of entry.cases) {
      assert.ok(group.issues.length && group.fixtures.length, `${entry.id}: empty case group`);
      assert.equal(new Set(group.issues).size, group.issues.length, `${entry.id}: duplicate issue`);
      for (const id of group.fixtures) {
        assert.ok(!seen.has(id), `${entry.id}: duplicate fixture ${id}`);
        seen.add(id);
        const set = covered.get(id) ?? new Set<string>();
        for (const issue of group.issues) set.add(issue);
        covered.set(id, set);
      }
    }
    assert.equal(entry.count, seen.size, `${entry.id}: count`);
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
