import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { allocationAppendAfterTripCas, planAllocationDualWrite, type AllocationRevisionRow } from '../lib/allocation-dual-write';
import { readAllocationRevision } from '../lib/allocation-revision';
import { expenseShares, validateLedger, type Trip } from '../lib/model';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

const provenance = {
  actorId: 'op-owner', recordedAt: '2026-12-18T12:00:00.000Z',
  calculationCommit: 'b'.repeat(40), sourceTripRevision: 1,
};

test('isolated D1 dual writes are atomic with the trip CAS, including a zero-row result', async () => {
  const fixture = await createReceiptOperationWorker();
  try {
    const db = fixture.database as unknown as D1Database;
    const sql = await readFile(new URL('./fixtures/allocation-revision-sidecar.sql', import.meta.url), 'utf8');
    await db.batch(sql.split('--> statement-breakpoint').map(part => db.prepare(part.trim())));
    const before = (await fixture.readLedger()).data.trips[0];
    const [payer, guest] = before.members;
    const proposed: Trip = { ...before, expenses: [{
      id: 'meal', title: 'Private meal title', currency: before.currency, payer: payer.id,
      date: '2026-10-15', time: '20:00', timezone: 'Europe/London',
      items: [{ id: 'line', name: 'Private line name', members: [payer.id, guest.id], amount: 1001 }],
      tax: 0, tip: 0, discount: 0,
    }] };
    const created = validateLedger({ trips: [proposed] }, { previous: { trips: [before] } }).trips[0];
    const readTrip = () => db.prepare('SELECT data, revision FROM trips WHERE id = ?').bind(created.id).first<{ data: string; revision: number }>();
    const latest = async () => {
      const rows = await db.prepare(`
        SELECT trip_id AS tripId, expense_id AS expenseId, revision, sha256, content
        FROM latest_allocation_revision WHERE trip_id = ? ORDER BY expense_id
      `).bind(created.id).all<AllocationRevisionRow>();
      return new Map(rows.results.map(row => [row.expenseId, row]));
    };
    const accepted = await readTrip();
    assert.ok(accepted);
    const commit = (trip: Trip, revision: number, rows: AllocationRevisionRow[]) => db.batch([
      db.prepare('UPDATE trips SET data = ? WHERE id = ? AND revision = ? AND data <> ?')
        .bind(JSON.stringify(trip), trip.id, revision, JSON.stringify(trip)),
      allocationAppendAfterTripCas(db, rows),
    ]);
    // D1 metadata includes mutations made by trip revision/projection triggers.
    const effects = ([tripWrite, append]: D1Result[]) => [Number(tripWrite.meta.changes > 0), append.meta.changes];
    const plan = (previous: Trip, next: Trip, sourceTripRevision: number) =>
      latest().then(rows => planAllocationDualWrite(previous, next, rows, { ...provenance, sourceTripRevision }));
    const create = await plan(before, created, accepted.revision);
    assert.equal(create.length, 1);
    assert.doesNotMatch(create[0].content!, /Private|Alice|Bob|@/);
    const createdResult = await commit(created, accepted.revision, create);
    assert.deepEqual(effects(createdResult), [1, 1]);
    assert.deepEqual(await latest(), new Map([['meal', create[0]]]));
    const active = create[0];
    assert.ok(active.content);
    const { content, ...pointer } = active;
    const decoded = await readAllocationRevision(pointer, content);
    assert.equal(decoded.status, 'recorded');
    if (decoded.status !== 'recorded') return;
    assert.deepEqual(decoded.record.shares.map(value => value.amount), expenseShares(created.expenses[0], created.members, created.currency));
    assert.equal(decoded.record.settlementTotal, 1001);

    const stable = (await readTrip())!;
    // The normal reader, which knows nothing about the sidecar, still sees
    // the same raw ledger and exactly the same shares.
    const ordinary = (await fixture.readLedger()).data.trips[0];
    assert.equal(ordinary.expenses[0].id, 'meal');
    assert.deepEqual(expenseShares(ordinary.expenses[0], ordinary.members, ordinary.currency), decoded.record.shares.map(s => s.amount));
    const metadata = structuredClone(created);
    metadata.expenses[0].title = 'Renamed meal';
    assert.deepEqual(await plan(created, metadata, stable.revision), []);
    const amended = structuredClone(metadata);
    amended.expenses[0].items[0].amount = 1501;
    const racingAmendment = structuredClone(amended);
    racingAmendment.expenses[0].items[0].amount = 2001;
    const left = await plan(created, amended, stable.revision);
    const right = await plan(created, racingAmendment, stable.revision);
    assert.equal(left[0].revision, 2);
    assert.equal(right[0].revision, 2);
    const racing = await Promise.all([commit(amended, stable.revision, left), commit(racingAmendment, stable.revision, right)]);
    assert.deepEqual(racing.map(result => effects(result)[0]).sort(), [0, 1]);
    assert.deepEqual(racing.map(result => effects(result)[1]).sort(), [0, 1]);
    const winner = racing[0][0].meta.changes ? amended : racingAmendment;
    const winnerRows = racing[0][0].meta.changes ? left : right;
    const postRace = (await readTrip())!;
    assert.equal(postRace.data, JSON.stringify(winner));
    assert.deepEqual([...(await latest()).values()], winnerRows);
    assert.deepEqual(effects(await commit(winner, postRace.revision, winnerRows)), [0, 0]);

    const removal = { ...winner, expenses: [] };
    const removed = await plan(winner, removal, postRace.revision);
    assert.equal(removed[0].content, null);
    // Corrupt sidecar state aborts the preceding trip change, too.
    await assert.rejects(commit(removal, postRace.revision, [{ ...removed[0], revision: 12 }]), /revision conflict/);
    assert.deepEqual(await readTrip(), postRace);
    assert.deepEqual([...(await latest()).values()], winnerRows);
    assert.deepEqual(effects(await commit(removal, postRace.revision, removed)), [1, 1]);
    assert.equal((await latest()).get('meal')?.revision, 3);
    assert.equal((await latest()).get('meal')?.content, null);
    await assert.rejects(plan(removal, winner, postRace.revision + 1), /verified restoration/);
    const acceptedRow = winnerRows[0];
    assert.ok(acceptedRow.content);
    const trusted = new Map([['meal', { original: acceptedRow, beforeImage: winner.expenses[0] }]]);
    const restored = await planAllocationDualWrite(removal, winner, await latest(), {
      ...provenance, sourceTripRevision: postRace.revision + 1,
    }, trusted);
    assert.equal(restored[0].revision, 4);
    assert.deepEqual(JSON.parse(restored[0].content!).shares, JSON.parse(acceptedRow.content).shares);
    assert.deepEqual(effects(await commit(winner, postRace.revision + 1, restored)), [1, 1]);
    assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM allocation_revision_events').first<{ count: number }>())?.count, 4);
    await assert.rejects(db.prepare('UPDATE allocation_revision_events SET sha256 = NULL WHERE revision = 1').run(), /immutable/);
  } finally {
    await fixture.dispose();
  }
});

test('saving renamed legacy percentages cannot replace an accepted allocation with reordered tie winners', async () => {
  const trip: Trip = {
    id: 'trip', name: 'Synthetic', currency: 'GBP', members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    payments: [], drafts: [], expenses: [{
      id: 'meal', title: 'Meal', currency: 'GBP', payer: 'a', date: '2026-10-15', time: '20:00', timezone: 'Europe/London',
      items: [{ id: 'line', name: 'Item', members: ['a', 'b'], amount: 1001 }],
      percentages: { a: 50, b: 50 }, tax: 0, tip: 0, discount: 0,
    }],
  };
  const edited = structuredClone(trip);
  edited.expenses[0].title = 'Corrected name';
  assert.deepEqual(await planAllocationDualWrite(trip, edited, new Map(), provenance), []);
  edited.expenses[0].percentages = { b: 50, a: 50 };
  assert.deepEqual(expenseShares(trip.expenses[0], trip.members, trip.currency), [501, 500]);
  assert.deepEqual(expenseShares(edited.expenses[0], trip.members, trip.currency), [500, 501]);
  await assert.rejects(planAllocationDualWrite(trip, edited, new Map(), provenance), /accepted allocation/);
});
