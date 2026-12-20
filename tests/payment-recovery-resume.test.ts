import assert from 'node:assert/strict';
import test from 'node:test';
import { preparePaymentDraftResume } from '../lib/payment-recovery-resume';
import { createPaymentRecoveryDraft } from '../lib/payment-recovery';

const scope = { accountId: 'account', tripId: 'trip', entryId: 'payment', accountEpoch: null };
const revision = 'generation:one';
const fields = { from: 'a', to: 'b', amountText: '03.00', date: '2026-12-19', time: '', timezone: '', note: '', method: '' };
const trip = { id: scope.tripId, currency: 'GBP', members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], payments: [] };
const response = (account: string | null = scope.accountId, trips: unknown = [trip], version = 21) =>
  Response.json({ revision: version, data: { trips } }, { headers: account === null ? undefined : { 'X-TripTab-Account': account } });
const request = { scope, revision, isCurrent: () => true, minimumLedgerRevision: () => 20 };
const notCurrent = { status: 'blocked', reason: 'not-current' };

async function slot() {
  const entry = await createPaymentRecoveryDraft(scope.entryId, trip.currency, fields);
  assert.ok(entry);
  return { status: 'current' as const, value: {
    revision, draft: { entry, savedAt: '2026-12-19T01:00:00Z', ownership: {
      accountId: scope.accountId, tripId: scope.tripId, entryId: scope.entryId, revision,
    } },
  } };
}

test('reads the authorised trip fresh before looking up the selected draft, never posts', async () => {
  const calls: string[] = [];
  const actual = await preparePaymentDraftResume(request, {
    fetchLedger: async (path, init) => {
      calls.push('fetch');
      assert.equal(path, '/api/ledger');
      assert.equal(init?.method, 'GET');
      assert.equal(init?.cache, 'no-store');
      assert.equal(init?.redirect, 'error');
      assert.equal(new Headers(init?.headers).has('If-None-Match'), false);
      return response();
    },
    readDraft: async (value, guard) => { calls.push('read'); assert.deepEqual(value, scope); assert.ok(guard()); return slot(); },
  });
  assert.deepEqual(calls, ['fetch', 'read', 'read']);
  assert.deepEqual(actual, { status: 'fresh-entry', id: scope.entryId, fields });
});

test('never reads stored details without fresh, exact authorised trip evidence', async () => {
  for (const [fetchLedger, expected] of [
    [async () => response(null), notCurrent],
    [async () => response('another-account'), notCurrent],
    [async () => response(scope.accountId, [trip, trip]), notCurrent],
    [async () => response(scope.accountId, []), notCurrent],
    [async () => response(scope.accountId, [trip], 19), notCurrent],
    [async () => new Response(null, { status: 304 }), { status: 'unavailable' }],
    [async () => { throw Error('offline'); }, { status: 'unavailable' }],
    [async () => response(scope.accountId, [{ ...trip, payments: {} }]), { status: 'unavailable' }],
  ] as const) {
    let localReads = 0;
    assert.deepEqual(await preparePaymentDraftResume(request, { fetchLedger, readDraft: async () => { localReads++; return slot(); } }), expected);
    assert.equal(localReads, 0);
  }
});

test('discards a stale restore result if a newer slot, ledger or session wins while awaiting storage', async () => {
  for (const change of ['slot', 'ledger', 'session'] as const) {
    let current = true, minimum = 20, count = 0;
    const result = await preparePaymentDraftResume({ ...request, isCurrent: () => current, minimumLedgerRevision: () => minimum }, {
      fetchLedger: async () => response(),
      readDraft: async () => {
        const stored = await slot();
        if (++count !== 2) return stored;
        if (change === 'ledger') minimum = 22;
        if (change === 'session') current = false;
        if (change === 'slot') stored.value.revision = 'generation:two';
        return stored;
      },
    });
    assert.deepEqual(result, notCurrent);
    assert.equal(count, 2);
  }
});

test('a mounted chooser may require agreement with its displayed revision before reading details', async () => {
  let localReads = 0;
  const result = await preparePaymentDraftResume({ ...request, matchesLedgerRevision: observed => observed === 20 }, {
    fetchLedger: async () => response(scope.accountId, [trip], 21),
    readDraft: async () => { localReads++; return slot(); },
  });
  assert.deepEqual(result, notCurrent);
  assert.equal(localReads, 0);
});
