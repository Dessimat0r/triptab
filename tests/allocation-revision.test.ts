import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { readAllocationRevision, type AllocationRevisionPointer } from '../lib/allocation-revision';
import { expenseShares, parseStoredTrip } from '../lib/model';

const revision = {
  version: 1, tripId: 'trip', expenseId: 'dinner', revision: 2, payer: 'a',
  entryCurrency: 'JPY', settlementCurrency: 'JPY', entryTotal: 10100, settlementTotal: 10100,
  rule: null,
  shares: [{ memberId: 'b', amount: 5050 }, { memberId: 'a', amount: 5050 }],
  replay: {
    roster: [{ memberId: 'a' }, { memberId: 'b', weight: 2 }],
    inputJson: '{"percentages":{"b":50,"a":50}}',
  },
  provenance: {
    origin: 'reconstruction', actorId: 'operator', recordedAt: '2026-12-18T12:00:00.000Z',
    calculationCommit: 'a'.repeat(40), sourceTripRevision: 9,
    currentAsOf: '2026-12-18T11:00:00.000Z',
  },
};
function encode(value: unknown) {
  const content = JSON.stringify(value);
  const pointer: AllocationRevisionPointer = {
    tripId: revision.tripId, expenseId: revision.expenseId, revision: revision.revision,
    sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
  };
  return { content, pointer };
}

test('reads exact recorded member IDs and amounts without recalculation or rewriting replay order', async () => {
  const { pointer, content } = encode(revision);
  const read = await readAllocationRevision(pointer, content);
  assert.equal(read.status, 'recorded');
  if (read.status !== 'recorded') return;
  assert.deepEqual(read.record, revision);
  assert.equal(Object.isFrozen(read.record), true);
  assert.equal(Object.isFrozen(read.record.shares), true);
  assert.equal(Object.isFrozen(read.record.shares[0]), true);
  assert.equal(Object.isFrozen(read.record.replay.roster[0]), true);
  assert.equal(Object.isFrozen(read.record.provenance), true);
});

test('refuses missing or corrupt sidecar content and stale or cross-trip pointers', async () => {
  const { pointer, content } = encode(revision);
  const unavailable = { status: 'unavailable' };
  assert.deepEqual(await readAllocationRevision(pointer, null), unavailable);
  assert.deepEqual(await readAllocationRevision(null, content), unavailable);
  assert.deepEqual(await readAllocationRevision(pointer, content + ' '), unavailable);
  assert.deepEqual(await readAllocationRevision({ ...pointer, revision: 1 }, content), unavailable);
  assert.deepEqual(await readAllocationRevision({ ...pointer, tripId: 'other' }, content), unavailable);
  assert.deepEqual(await readAllocationRevision({ ...pointer, expenseId: 'other' }, content), unavailable);
  assert.deepEqual(await readAllocationRevision(pointer, 'a'.repeat(4 * 1024 * 1024 + 1)), unavailable);
});

test('rejects freshly digested but invalid record structure, roster, money and provenance', async () => {
  for (const invalid of [
    { ...revision, version: 2 },
    { ...revision, payer: 'stranger' },
    { ...revision, settlementCurrency: 'invalid' },
    { ...revision, entryTotal: 10000 },
    { ...revision, shares: Array.from({ length: 51 }, (_, i) => ({ memberId: `m${i}`, amount: 1 })) },
    { ...revision, shares: [{ memberId: 'a', amount: 5050 }, { memberId: 'a', amount: 5050 }] },
    { ...revision, shares: [{ memberId: 'c', amount: 5050 }, { memberId: 'b', amount: 5050 }] },
    { ...revision, shares: [{ memberId: 'a', amount: 5050 }, { memberId: 'b', amount: 5049 }] },
    { ...revision, shares: [{ memberId: 'a', amount: Number.MAX_SAFE_INTEGER + 1 }, { memberId: 'b', amount: 0 }] },
    { ...revision, provenance: { ...revision.provenance, currentAsOf: undefined } },
    { ...revision, provenance: { ...revision.provenance, currentAsOf: '2026-12-18T13:00:00.000Z' } },
    { ...revision, replay: { ...revision.replay, inputJson: '[]' } },
  ]) {
    const { pointer, content } = encode(invalid);
    assert.deepEqual(await readAllocationRevision(pointer, content), { status: 'unavailable' });
  }
});

test('an out-of-band sidecar does not change the existing trip wire payload or legacy calculation', async () => {
  const wire = JSON.stringify({
    id: 'trip', name: 'Fictional trip', currency: 'JPY',
    members: [{ id: 'a', name: 'Fictional A' }, { id: 'b', name: 'Fictional B' }],
    expenses: [{
      id: 'dinner', title: 'Test dinner', currency: 'JPY', payer: 'a', date: '2026-12-18',
      items: [{ id: 'one', name: 'Fictional item', amount: 10100, members: ['a', 'b'] }],
      tax: 0, tip: 0, discount: 0,
    }],
    drafts: [], payments: [],
  });
  const { pointer, content } = encode(revision);
  const before = parseStoredTrip(JSON.parse(wire));
  assert.deepEqual(expenseShares(before.expenses[0], before.members, before.currency), [5050, 5050]);
  await readAllocationRevision(pointer, content);
  const after = parseStoredTrip(JSON.parse(wire));
  assert.deepEqual(after, before);
  assert.deepEqual(expenseShares(after.expenses[0], after.members, after.currency), [5050, 5050]);
});
