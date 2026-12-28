import assert from 'node:assert/strict';
import test from 'node:test';
import { newRevision } from '../lib/allocation-dual-write';
import { rehearseNamedCorrection } from '../lib/correction-candidate';
import { validateLedger, type Trip } from '../lib/model';
import { loadClass } from './oracle/corpus';
import { expectedEntry } from './oracle/policy';

const fixtures = loadClass('review-f2');
const now = Date.parse('2026-12-28T08:00:00.000Z');
const provenance = { actorId: 'payer', recordedAt: new Date(now - 86400000).toISOString(),
  sourceTripRevision: 2, calculationCommit: 'f'.repeat(40) };
async function snapshot(trip: Trip, reconstructed = false) {
  const { content, ...pointer } = await newRevision(trip.expenses[0], trip, 1, provenance,
    reconstructed ? provenance.recordedAt : undefined);
  return { trip, tripRevision: 3, content, pointer, links: trip.members.map(({ id }) => ({ memberId: id, accountId: 'user-' + id })) };
}
function settled() {
  const fixture = fixtures.find(value => value.id === 'review-f2/1001/1193')!;
  const trip = validateLedger({ trips: [fixture.trip] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true }).trips[0];
  trip.payments.push({ id: 'paid', date: '2026-11-01', from: trip.members[1].id, to: trip.members[0].id, amount: 28669 });
  return trip;
}

test('settled historical review keeps the accepted payment and shows the penny residual for both affected travellers', async () => {
  const evidence = await snapshot(settled());
  const frozen = structuredClone(evidence);
  const preview = await rehearseNamedCorrection(evidence, [], now);
  assert.deepEqual(preview.rows.map(row => [row.previous, row.proposed, row.before, row.after]),
    [[28671, 28670, 0, 1], [28669, 28670, 0, -1]]);
  assert.equal(preview.wasSettled, true);
  assert.equal(preview.paymentCount, 1);
  assert.equal(preview.defaultAction, 'keep');
  const votes = evidence.links.map(link => ({ ...link, fingerprint: preview.fingerprint, approvedAt: now - 1 }));
  const [a,b] = votes;
  for (const invalid of [[a,a], [a,{...b, accountId:a.accountId}], [a,{...b,approvedAt:now+1}], [a,{...b,approvedAt:now-86400000}]]) {
    assert.deepEqual((await rehearseNamedCorrection(evidence, invalid, now)).missing, [b.memberId]);
  }
  assert.equal((await rehearseNamedCorrection(evidence, votes, now)).consent, 'unanimous');
  for (const links of [[a], [a,{...b,accountId:a.accountId}]]) {
    assert.equal((await rehearseNamedCorrection({...evidence,links}, votes, now)).consent, 'blocked');
  }
  for (const changed of [{ ...evidence, tripRevision: 4 }, { ...evidence, links: [evidence.links[0], {...evidence.links[1],accountId:'other'}] },
    {...evidence, trip:{...evidence.trip, payments:[{...evidence.trip.payments[0],id:'different-payment'}]}}]) {
    assert.equal((await rehearseNamedCorrection(changed, votes, now)).missing.length, 2);
  }
  assert.deepEqual(evidence, frozen);
});

test('reconstruction, corrupt evidence and changed saved inputs cannot stand in for accepted history', async () => {
  const evidence = await snapshot(settled());
  await assert.rejects(rehearseNamedCorrection(await snapshot(settled(), true), [], now));
  await assert.rejects(rehearseNamedCorrection({...evidence, content:evidence.content+' '}, [], now));
  evidence.trip.expenses[0].items[0].amount += 1;
  await assert.rejects(rehearseNamedCorrection(evidence, [], now));
});

test('foreign-currency proposals preserve the independent total and every pinned share, including unchanged cases', async () => {
  let compared = 0;
  for (const fixture of fixtures) {
    if (fixture.trip.expenses[0].currency === fixture.trip.currency) continue;
    const trip = validateLedger({ trips: [fixture.trip] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true }).trips[0];
    const reference = expectedEntry(trip.expenses[0], { id: trip.id, name: trip.name, currency: trip.currency,
      members: trip.members.map(({ id, name }) => ({ id, name })), expenses: [], drafts: [], payments: [] });
    if (reference.tie) continue;
    const result = await rehearseNamedCorrection(await snapshot(trip), [], now);
    assert.equal(result.total, reference.total);
    assert.deepEqual(result.rows.map(row => row.proposed), trip.members.map(member => reference.pinned.get(member.id) ?? 0));
    assert.deepEqual(result.missing, result.rows.filter(row => row.before !== row.after).map(row => row.memberId));
    assert.equal(result.consent, result.missing.length ? 'waiting' : 'unchanged');
    if (++compared === 100) break;
  }
  assert.equal(compared, 100);
});
