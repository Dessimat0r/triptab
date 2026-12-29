import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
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
    const snapshot = await get();
    const trip = snapshot.data.trips[0];
    const replacement = async (current: Trip, entry: Expense) => (await prepareReviewedAllocation({
      ...entry, items: [{ ...entry.items[0], amount: 1000 }],
    }, current, 'equal-items')).expense;
    const next = withCorrection(trip, await replacement(trip, trip.expenses[0]));
    const proof = await correctionReview(trip, next, meal.id, snapshot.revisions[trip.id]);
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
    const approved = await vote(snapshot, next, proof.fingerprint, 'guest');
    assert.equal(approved.status, 200, await approved.text());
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
