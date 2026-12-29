// Run only on an authorised, isolated SQLite restore. Both commands open
// the source read-only. Rehearsal writes only to its own event database.
import { closeSync, openSync, readFileSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { readCapture } from './compare-reconciliation';
import { readAuthoritativeAllocations, replayInputs } from './reconcile';
import { newRevision } from '../lib/allocation-dual-write';
import { verifyBalances } from './verify-balances';
import { readAllocationRevision, type AllocationRevision } from '../lib/allocation-revision';
import { parseStoredTrip, total } from '../lib/model';

function rehearsalDatabase(path: string, digest: string) {
  let fresh = false;
  try {
    closeSync(openSync(path, 'wx', 0o600));
    fresh = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    const file = statSync(path);
    if (!file.isFile() || (file.mode & 0o077)) throw Error('Private rehearsal file required.');
  }
  const db = new DatabaseSync(path);
  try {
    if (fresh) {
      db.exec('BEGIN; CREATE TABLE rehearsal (digest TEXT PRIMARY KEY);');
      db.exec(readFileSync(new URL('../drizzle/0023_allocation_revision_events.sql', import.meta.url), 'utf8'));
      db.prepare('INSERT INTO rehearsal VALUES (?)').run(digest);
      db.exec('COMMIT');
    }
    if (db.prepare('SELECT digest FROM rehearsal').get()?.digest !== digest
      || db.prepare("SELECT 1 FROM sqlite_master WHERE name='trips'").get()) throw Error('Wrong rehearsal file.');
    return db;
  } catch (error) { db.close(); throw error; }
}

export async function verifyAllocations(input: string, baseline: string, rehearsal?: { output: string; actorId: string }) {
  const { start, trips, digest } = readCapture(baseline);
  const source = new DatabaseSync(input, { readOnly: true });
  let events = source;
  const result = { entries: 0, reconstructed: 0, matched: 0, missing: 0, invalid: 0, unavailable: 0,
    verifiedTrips: 0, verifiedBalances: 0, verifiedPayments: 0, balanceFailures: 0, differentTotals: 0, differentMemberShares: 0, unexpected: 0 };
  try {
    source.exec('BEGIN');
    if (source.prepare('SELECT count(*) AS n FROM trips').get()?.n !== trips.size) throw Error('Trip set changed.');
    if (rehearsal) events = rehearsalDatabase(rehearsal.output, digest);
    const latest = events.prepare('SELECT expense_id, revision, sha256, content FROM latest_allocation_revision WHERE trip_id=?');
    const insert = rehearsal && events.prepare('INSERT INTO allocation_revision_events VALUES (?,?,?,?,?)');
    const lookup = source.prepare('SELECT data, revision FROM trips WHERE id=?');
    for (const [id, snapshot] of trips) {
      const row = lookup.get(id);
      if (!row || row.revision !== snapshot.revision) throw Error('Trip revision changed.');
      const trip = parseStoredTrip(JSON.parse(String(row.data)));
      if (trip.allocationAuthority && rehearsal) throw Error('Authoritative shares require their original sidecar history.');
      const pinned = await readAuthoritativeAllocations(source, trip);
      const roster = trip.members.map(({ id, weight, joinedOn, leftOn, retired }) => ({ id, weight, joinedOn, leftOn, retired }));
      const payments = trip.payments.map(({ id, from, to, amount, date }) => ({ id, from, to, amount, date }));
      if (trip.id !== id || trip.currency !== snapshot.currency || JSON.stringify(roster) !== JSON.stringify(snapshot.roster)
        || JSON.stringify(payments) !== JSON.stringify(snapshot.payments) || trip.expenses.length !== snapshot.entries.length
        || trip.expenses.some((e, i) => JSON.stringify(replayInputs(e)) !== JSON.stringify(snapshot.entries[i].inputs))) {
        throw Error('Baseline inputs changed.');
      }
      if (insert) events.exec('BEGIN IMMEDIATE');
      const accepted: AllocationRevision[] = [];
      const records = new Map(latest.all(id).map(r => [String(r.expense_id), r]));
      for (const [index, expense] of trip.expenses.entries()) {
        result.entries++;
        const expected = snapshot.entries[index].current;
        const stored = records.get(expense.id);
        records.delete(expense.id);
        if (!expected) { result.unavailable++; continue; }
        if (!stored && insert && rehearsal) {
          const created = await newRevision(expense, trip, 1, {
            actorId: rehearsal.actorId, recordedAt: new Date().toISOString(),
            sourceTripRevision: snapshot.revision, calculationCommit: start.calculationCommit,
          }, start.asOf);
          insert.run(id, expense.id, 1, created.sha256, created.content);
          result.reconstructed++;
        }
        const active = stored ?? (insert && events.prepare(
          'SELECT revision, sha256, content FROM latest_allocation_revision WHERE trip_id=? AND expense_id=?'
        ).get(id, expense.id));
        if (!active || active.content === null) { result.missing++; continue; }
        const existing = pinned?.get(expense.id);
        const read = existing ? { status: 'recorded' as const, record: existing } : await readAllocationRevision({ tripId: id, expenseId: expense.id,
          revision: Number(active.revision), sha256: String(active.sha256) }, String(active.content));
        if (read.status !== 'recorded') { result.invalid++; continue; }
        const record = read.record;
        if (record.payer !== expense.payer || record.entryCurrency !== expense.currency ||
          record.settlementCurrency !== trip.currency || record.rule !== (expense.adjustmentAllocation ?? null)
          || record.entryTotal !== total(expense)) { result.invalid++; continue; }
        const amounts = new Map(record.shares.map(s => [s.memberId, s.amount]));
        let differences = 0;
        for (const share of expected.shares) {
          if ((amounts.get(share.memberId) ?? 0) !== share.amount) differences++;
          amounts.delete(share.memberId);
        }
        // The roster guard permits adding or retiring a zero-share traveller.
        differences += [...amounts.values()].filter(Boolean).length;
        result.differentMemberShares += differences;
        if (record.settlementTotal !== expected.total) result.differentTotals++;
        else if (!differences) {
          accepted.push(record);
          result.matched++;
        }
      }
      result.unexpected += [...records.values()].filter(r => r.content !== null).length;
      if (accepted.length === trip.expenses.length) {
        if (verifyBalances(trip, accepted)) {
          result.verifiedTrips++;
          result.verifiedBalances += trip.members.length;
          result.verifiedPayments += trip.payments.length;
        } else result.balanceFailures++;
      }
      if (insert) events.exec('COMMIT');
    }
    return { ...result, mode: rehearsal ? 'rehearsal' : 'verification',
      match: result.entries > 0 && result.entries === result.matched && result.unexpected === 0 && result.verifiedTrips === trips.size };
  } finally {
    if (events !== source) events.close();
    source.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [input, baseline, option, output, actorId] = process.argv.slice(2);
  try {
    if (process.argv.length !== 4 && !(process.argv.length === 7 && option === '--rehearse' && output && actorId)) throw Error();
    const result = await verifyAllocations(input, baseline, output ? { output, actorId } : undefined);
    console.log(JSON.stringify(result));
    if (!result.match) process.exitCode = 2;
  } catch {
    console.error('Allocation check failed. Check the private baseline, restored copy, migration and rehearsal file.');
    process.exitCode = 1;
  }
}
