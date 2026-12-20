import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyNamedRounding, type NamedRoundingAssessment } from '../scripts/reconcile-f2';
import { expenseShares, expenseTotal, validateLedger } from '../lib/model';
import { loadClass } from './oracle/corpus';
import { EXPECTED_DIR, readJson } from './oracle/store';
import { join } from 'node:path';

const fixtures = loadClass('review-f2');
function classifyFixture(fixture: typeof fixtures[number]): NamedRoundingAssessment | null {
  let trip;
  let current;
  try {
    trip = validateLedger({ trips: [fixture.trip] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true }).trips[0];
    const expense = trip.expenses[0];
    const total = expenseTotal(expense, trip.currency);
    const shares = expenseShares(expense, trip.members, trip.currency);
    current = { total, shares: trip.members.map(({ id }, index) => ({ memberId: id, amount: shares[index] })) };
  } catch {
    return null;
  }
  return classifyNamedRounding(trip.expenses[0], trip, current);
}

test('the detector reproduces the independently archived F2 fixture IDs, not a live rate', () => {
  const archived = readJson<{ scored: string[]; inadmissible: string[] }>(
    join(EXPECTED_DIR, 'review-f2', 'python-oracle-verdicts.json'),
  );
  const scored: string[] = [];
  const flagged: string[] = [];
  const scopes = { 'same-currency': 0, foreign: 0 };
  for (const fixture of fixtures) {
    const result = classifyFixture(fixture);
    if (!result) continue;
    assert.equal(result.status, 'scored', fixture.id);
    if (result.status !== 'scored') continue;
    scored.push(fixture.id);
    if (!result.findings.length) continue;
    flagged.push(fixture.id);
    scopes[result.scope]++;
  }
  assert.deepEqual(scored.sort(), [...archived.scored].sort());
  assert.deepEqual(flagged.sort(), [...archived.inadmissible].sort());
  assert.deepEqual(scopes, { 'same-currency': 36, foreign: 191 });
});

test('does not guess a diagnosis when totals differ or operations are outside the reference subset', () => {
  const fixture = fixtures.find(value => value.id === 'review-f2/1001/1193')!;
  const trip = validateLedger({ trips: [fixture.trip] }).trips[0];
  const expense = trip.expenses[0];
  assert.deepEqual(classifyNamedRounding(expense, trip, null), {
    status: 'unscored', scope: 'same-currency', reason: 'current-unavailable',
  });
  assert.deepEqual(classifyNamedRounding(expense, trip, { total: 1, shares: [] }), {
    status: 'unscored', scope: 'same-currency', reason: 'different-total',
  });
  const mixed = { ...expense, adjustments: expense.adjustments?.map(adjustment => ({
    ...adjustment, amount: undefined, percent: 1,
  })) };
  assert.deepEqual(classifyNamedRounding(mixed, trip, null), {
    status: 'unscored', scope: 'same-currency', reason: 'unsupported-adjustments',
  });
});
