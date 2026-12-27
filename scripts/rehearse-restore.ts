// SQLite only. Never accept a writable destination from the caller. The copy,
// including the temporary writer interlock, is destroyed after verification.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { newRevision } from '../lib/allocation-dual-write';
import { parseStoredTrip } from '../lib/model';
import { readCapture } from './compare-reconciliation';
import { verifyAllocations } from './verify-allocations';

function integrity(db: DatabaseSync) {
  if (db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok'
    || db.prepare('PRAGMA foreign_key_check').get()) throw Error('Restore failed integrity checks.');
}

export async function rehearseRestore(input: string, baseline: string, actorId: string, calculationCommit: string) {
  const capture = readCapture(baseline);
  if (capture.start.calculationCommit !== calculationCommit) throw Error('Calculation build mismatch.');
  const directory = mkdtempSync(join(tmpdir(), 'triptab-rehearsal-'));
  const path = join(directory, 'isolated.sqlite');
  try {
    const source = new DatabaseSync(input, { readOnly: true });
    try { await backup(source, path); } finally { source.close(); }
    const db = new DatabaseSync(path);
    let reconstructed = 0;
    try {
      integrity(db);
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='allocation_revision_events'").get()) {
        db.exec(readFileSync(new URL('../drizzle/0023_allocation_revision_events.sql', import.meta.url), 'utf8'));
      }
      db.exec(readFileSync(new URL('./freeze-trips.sql', import.meta.url), 'utf8'));
      const before = await verifyAllocations(path, baseline);
      if (before.invalid || before.unavailable || before.unexpected || before.differentTotals || before.differentMemberShares
        || before.balanceFailures || !before.entries) throw Error('Unresolved source differences.');
      // Keep all prior saves and tombstones. A removed ID cannot be reconstructed.
      const lookup = db.prepare('SELECT data FROM trips WHERE id=? AND revision=?');
      const latest = db.prepare('SELECT revision, content FROM latest_allocation_revision WHERE trip_id=? AND expense_id=?');
      const insert = db.prepare(`INSERT INTO allocation_revision_events (trip_id,expense_id,revision,sha256,content)
        SELECT id, ?, 1, ?, ? FROM trips WHERE id=? AND revision=?`);
      db.exec('BEGIN IMMEDIATE');
      for (const [id, snapshot] of capture.trips) {
        const row = lookup.get(id, snapshot.revision);
        if (!row) throw Error('Trip revision changed.');
        const trip = parseStoredTrip(JSON.parse(String(row.data)));
        for (const entry of trip.expenses) {
          const prior = latest.get(id, entry.id);
          if (prior?.content === null) throw Error('Conflicting removal history.');
          if (prior) continue;
          const record = await newRevision(entry, trip, 1, {
            actorId, calculationCommit, sourceTripRevision: snapshot.revision, recordedAt: new Date().toISOString(),
          }, capture.start.asOf);
          if (insert.run(entry.id, record.sha256, record.content, id, snapshot.revision).changes !== 1) throw Error('Stale reconstruction.');
          reconstructed++;
        }
      }
      if (reconstructed !== before.missing) throw Error('Incomplete reconstruction.');
      db.exec('COMMIT');
      integrity(db);
    } finally { db.close(); }
    const after = await verifyAllocations(path, baseline);
    if (readCapture(baseline).digest !== capture.digest) throw Error('Capture changed during rehearsal.');
    return { ...after, mode: 'isolated-restore', reconstructed, retained: after.entries - reconstructed };
  } finally { rmSync(directory, { recursive: true, force: true }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 6) throw Error();
    const result = await rehearseRestore(process.argv[2], process.argv[3], process.argv[4], process.argv[5]);
    console.log(JSON.stringify(result));
    if (!result.match) process.exitCode = 2;
  } catch {
    console.error('Restore rehearsal incomplete. Check source integrity, build, baseline and allocation history.');
    process.exitCode = 1;
  }
}
