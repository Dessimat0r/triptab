import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { expireCalculationReviews } from '../lib/calculation-review-retention';
import { correctionReview, withCorrection } from '../lib/calculation-consent';
import type { Expense, Ledger, Trip } from '../lib/model';
import { prepareReviewedAllocation } from '../lib/reviewed-allocation';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

const meal: Expense = { id: 'lunch', title: 'Lunch', currency: 'GBP', payer: 'alice', date: '2026-12-01',
  time: '12:00', timezone: 'Europe/London', tax: 0, tip: 0, discount: 0,
  items: [{ id: 'meal', name: 'Lunch', amount: 1200, members: ['alice', 'bob'] }] };
type Snapshot = { data: Ledger; revision: number; revisions: Record<string, number> };

test('two linked travellers approve the same saved calculation correction and settled debt stays settled', async () => {
  const fixture = await createReceiptOperationWorker({ financialFormat: 6, bindings: { TRIPTAB_REQUIRED_FINANCIAL_FORMAT: '6' } });
  const get = async () => await fixture.readLedger() as Snapshot;
  try {
    const initial = await get();
    await fixture.saveLedger({ trips: [{ ...initial.data.trips[0], expenses: [meal, { ...meal, id: 'settled-lunch' }],
      payments: [{ id: 'transfer', from: 'bob', to: 'alice', date: meal.date, amount: 600 }] }] }, initial.revision);
    const token = randomBytes(32).toString('base64url');
    const now = new Date().toISOString();
    const database = fixture.database;
    await database.batch([
      database.prepare("INSERT INTO profiles(id,email,display_name,created_at) VALUES('guest','guest@example.test','Bob',?)").bind(now),
      database.prepare("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,'guest',?,?)")
        .bind(createHash('sha256').update(token).digest('hex'), new Date(Date.now() + 600000).toISOString(), now),
      database.prepare("INSERT INTO memberships(trip_id,user_id,member_id) VALUES(?,'guest','bob')").bind(fixture.tripId),
    ]);
    let snapshot = await get();
    const trip = snapshot.data.trips[0];
    const replacement = async (current: Trip, entry: Expense) => (await prepareReviewedAllocation({
      ...entry, items: [{ ...entry.items[0], amount: 1000 }],
    }, current, 'equal-items')).expense;
    let next = withCorrection(trip, await replacement(trip, trip.expenses[0]));
    let proof = await correctionReview(trip, next, meal.id, snapshot.revisions[trip.id]);
    assert.deepEqual(proof.affected, ['alice', 'bob']);
    const requestAs = (path: string, account = fixture.owner.id, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => account === fixture.owner.id
      ? fixture.request(path, init) : fixture.worker.dispatchFetch(fixture.origin + path, { ...init, headers: {
        ...init.headers, origin: fixture.origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json',
        cookie: `tt_session=${token}`, 'X-TripTab-Financial-Format': '6',
      } });
    const vote = (current: Snapshot, proposed: Trip, fingerprint: string, account = fixture.owner.id) => requestAs('/api/ledger', account, {
      method: 'POST', headers: { 'X-TripTab-Account': account, 'X-TripTab-Correction': fingerprint },
      body: JSON.stringify({ data: { trips: [proposed] }, tripRevisions: current.revisions }),
    });
    const first = await vote(snapshot, next, proof.fingerprint);
    assert.equal(first.status, 412);
    assert.match(await first.text(), /approval was recorded/);
    assert.deepEqual((await get()).data, snapshot.data);
    const pending = await requestAs(`/api/calculation-review?tripId=${trip.id}&expenseId=${meal.id}`, 'guest');
    assert.equal(pending.status, 200);
    const pendingReview = await pending.json() as { fingerprint: string; fields: { reviewedAllocation: unknown } };
    assert.equal(pendingReview.fingerprint, proof.fingerprint);
    assert.deepEqual(pendingReview.fields.reviewedAllocation, next.expenses[0].reviewedAllocation);
    const pendingCount = async () => (await database.prepare(`SELECT COUNT(*) n FROM calculation_approvals
      WHERE trip_id=? AND review_data IS NOT NULL`).bind(trip.id).first<{ n: number }>())!.n;
    assert.equal(await pendingCount(), 1);
    // First approval becomes unavailable after the exact 24h boundary. The
    // scheduled cleanup's SQL removes the bytes, not just the read result.
    await database.prepare("UPDATE calculation_approvals SET approved_at='2000-01-01T00:00:00.000Z' WHERE trip_id=?").bind(trip.id).run();
    assert.equal(await (await requestAs(`/api/calculation-review?tripId=${trip.id}&expenseId=${meal.id}`, 'guest')).json(), null);
    assert.equal(await expireCalculationReviews(database), 1);
    assert.equal(await pendingCount(), 0);
    assert.equal((await vote(snapshot, next, proof.fingerprint)).status, 412);
    assert.equal(await pendingCount(), 1, 'a fresh vote repopulates the cleared proposal, not its old timestamp');
    assert.equal((await (await requestAs(`/api/calculation-review?tripId=${trip.id}&expenseId=${meal.id}`, 'guest')).json() as { fingerprint: string }).fingerprint, proof.fingerprint);
    // A legitimate unrelated change invalidates the entire previous revision
    // in its ledger transaction and must not reuse its earlier vote.
    const oldFingerprint = proof.fingerprint;
    await fixture.saveLedger({ trips: [{ ...trip, name: 'Renamed trip' }] }, snapshot.revision);
    assert.equal(await pendingCount(), 0);
    snapshot = await get();
    const renamed = snapshot.data.trips[0];
    next = withCorrection(renamed, await replacement(renamed, renamed.expenses[0]));
    proof = await correctionReview(renamed, next, meal.id, snapshot.revisions[trip.id]);
    assert.notEqual(proof.fingerprint, oldFingerprint);
    assert.equal((await vote(snapshot, next, oldFingerprint, 'guest')).status, 412);
    assert.equal((await vote(snapshot, next, proof.fingerprint)).status, 412);
    assert.equal(await pendingCount(), 1);
    const approved = await vote(snapshot, next, proof.fingerprint, 'guest');
    assert.equal(approved.status, 200, await approved.text());
    assert.equal(await pendingCount(), 0, 'successful final ledger mutation clears every pending payload');
    assert.equal((await database.prepare('SELECT COUNT(*) n FROM calculation_approvals WHERE trip_id=? AND proposal=?').bind(trip.id, proof.fingerprint).first<{ n: number }>())!.n, 2);
    const current = await get();
    assert.deepEqual(current.data.trips[0].payments, trip.payments);
    assert.equal(current.data.trips[0].expenses[0].items[0].amount, 1000);

    // Once the remaining 500 is paid, neither account can register a vote
    // that would introduce a residual. Recorded transfers stay intact.
    const settled = { ...current.data.trips[0], payments: [...trip.payments, { id: 'remainder', from: 'bob', to: 'alice', date: meal.date, amount: 500 }] };
    await fixture.saveLedger({ trips: [settled] }, current.revision);
    const afterPayment = await get();
    const savedTrip = afterPayment.data.trips[0];
    const edit = withCorrection(savedTrip, await replacement(savedTrip, savedTrip.expenses[1]));
    const blocked = await correctionReview(savedTrip, edit, edit.expenses[1].id, afterPayment.revisions[trip.id]);
    assert.equal(blocked.reopensSettlement, true);
    const refused = await vote(afterPayment, edit, blocked.fingerprint);
    assert.equal(refused.status, 412);
    assert.match(await refused.text(), /reopen a settled balance/);
    assert.deepEqual((await get()).data, afterPayment.data);
  } finally { await fixture.worker.dispose(); }
});


test('actual trip route keeps recoverable bill data, removes approval rows on permanent deletion and rejects stale expense payloads', async () => {
  const fixture = await createReceiptOperationWorker({ kind: 'bill', financialFormat: 6, bindings: { TRIPTAB_REQUIRED_FINANCIAL_FORMAT: '6' } });
  const get = async () => await fixture.readLedger() as Snapshot;
  try {
    const initial = await get();
    const old = initial.data.trips[0];
    await fixture.saveLedger({ trips: [{ ...old, expenses: [meal] }] }, initial.revision);
    const current = await get();
    const trip = current.data.trips[0];
    const db = fixture.database;
    // Seed a pending historical proposal in the exact current schema. The
    // preceding two-account test exercises issuance via the real vote route.
    const seed = async (revision: number) => db.prepare(`INSERT INTO calculation_approvals
      (trip_id,trip_revision,expense_id,proposal,member_id,account_id,approved_at,review_data)
      VALUES(?,?,?,'synthetic-proposal','alice',?,?,?)`).bind(trip.id, revision, meal.id,
      fixture.owner.id, new Date().toISOString(), '{"items":[{"name":"private synthetic review"}]}').run();
    const pending = async () => (await db.prepare('SELECT review_data FROM calculation_approvals WHERE trip_id=? ORDER BY trip_revision').bind(trip.id).all<{ review_data: string | null }>()).results;
    const action = async (name: string) => {
      const response = await fixture.request('/api/trip', { method: 'POST', body: JSON.stringify({ action: name, tripId: trip.id, confirmName: trip.name }) });
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    await seed(current.revisions[trip.id]);
    await action('archive');
    assert.equal(typeof (await pending())[0].review_data, 'string');
    await action('restore');
    assert.equal(typeof (await pending())[0].review_data, 'string');
    await fixture.saveLedger({ trips: [{ ...trip, expenses: [] }] }, current.revision);
    assert.deepEqual((await pending()).map(row => row.review_data), [null]);
    let latest = await get();
    await fixture.saveLedger({ trips: [trip] }, latest.revision);
    latest = await get();
    await seed(latest.revisions[trip.id]);
    assert.equal((await action('delete') as { restorable?: boolean }).restorable, true);
    assert.deepEqual((await pending()).map(row => row.review_data), [null, null]);
    const retained = await db.prepare("SELECT json_array_length(data,'$.expenses') n FROM trips WHERE id=?").bind(trip.id).first<{ n: number }>();
    assert.equal(retained?.n, 1);
    await action('purge-deleted');
    assert.deepEqual(await pending(), []);
    assert.equal(await db.prepare('SELECT id FROM trips WHERE id=?').bind(trip.id).first(), null);
  } finally { await fixture.worker.dispose(); }
});
