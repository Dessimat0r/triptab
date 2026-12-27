import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { allocateStableUnits, equalMembershipShares, namedCandidateShares } from '../lib/allocation-candidate';
import { validateLedger } from '../lib/model';
import { expectedEntry } from './oracle/policy';
import { loadClass } from './oracle/corpus';
import { EXPECTED_DIR, readJson } from './oracle/store';

function rank(expense: string, member: string) {
  return createHash('sha256').update(JSON.stringify(['triptab-tie-v1', expense, member]), 'utf8').digest('hex');
}

test('candidate matches all independently scored named adjustments, including all 227 previously flagged cases', async () => {
  const archive = readJson<{ scored: string[]; inadmissible: string[] }>(join(EXPECTED_DIR, 'review-f2', 'python-oracle-verdicts.json'));
  const ids = new Set(archive.scored);
  const failures = new Set(archive.inadmissible);
  assert.equal(ids.size, 1102);
  assert.equal(failures.size, 227);
  for (const fixture of loadClass('review-f2')) {
    if (!ids.delete(fixture.id)) continue;
    const trip = validateLedger({ trips: [fixture.trip] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true }).trips[0];
    const expense = trip.expenses[0];
    const expected = expectedEntry(expense, { id: trip.id, name: '', currency: trip.currency, members: trip.members.map(({ id }) => ({ id, name: '' })), expenses: [], drafts: [], payments: [] });
    const reference = new Map(expected.pinned);
    if (expected.tie) {
      const tie = expected.tie;
      const ordered = [...tie.members].sort((a, b) => Buffer.compare(Buffer.from(rank(expense.id, a)), Buffer.from(rank(expense.id, b))));
      ordered.forEach((id, i) => reference.set(id, tie.floor.get(id)! + (i < tie.extraUnits ? expected.quantum : 0)));
    }
    const amounts = await namedCandidateShares(expense, trip.members, trip.currency);
    assert.deepEqual(amounts, trip.members.map(m => reference.get(m.id) ?? 0), fixture.id);
    assert.equal(amounts.reduce((a, b) => a + b, 0), expected.total);
    if (fixture.id === 'review-f2/1001/1193') assert.deepEqual(amounts.filter(Boolean), [28670, 28670]);
    failures.delete(fixture.id);
    const copy = structuredClone(expense);
    for (const item of copy.items) item.members.reverse();
    for (const a of copy.adjustments ?? []) if (a.memberSplit?.mode === 'equal') a.memberSplit.memberIds.reverse();
    const members = [...trip.members].reverse().concat({ id: 'uninvolved', name: 'Extra' });
    assert.deepEqual(await namedCandidateShares(copy, members, trip.currency), [...amounts].reverse().concat(0), fixture.id);
  }
  assert.equal(ids.size, 0);
  assert.equal(failures.size, 0);
});

test('stable ranking applies only to exact ties and does not bias the first traveller', async () => {
  const ids = ['z', 'a', '人'];
  assert.deepEqual([...(await equalMembershipShares('meal', 60000, 'GBP', ids)).values()], [20000, 20000, 20000]);
  const big = BigInt(10) ** BigInt(25);
  const wins = [0, 0, 0];
  for (let i = 0; i < 900; i++) {
    const id = 'meal-' + i;
    const amounts = await equalMembershipShares(id, 100, 'JPY', ids);
    const winner = ids.indexOf([...amounts].find(([, amount]) => amount === 100)![0]);
    wins[winner]++;
    assert.deepEqual(await equalMembershipShares(id, 100, 'JPY', [...ids].reverse()), amounts);
    const other = (winner + 1) % 3;
    const weights = ids.map((_, j) => big + BigInt(Number(j === other)));
    assert.equal((await allocateStableUnits(id, 1, ids, weights))[other], 1);
  }
  for (const count of wins) assert.ok(Math.abs(count - 300) <= 50, JSON.stringify(wins));
  await assert.rejects(equalMembershipShares('meal', 1, 'JPY', ids));
  await assert.rejects(equalMembershipShares('meal', 100, 'GBP', ['a', 'a']));
});
