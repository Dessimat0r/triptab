import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { Log, LogLevel, Miniflare } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';
import { activateReceipt, maintainAbandonedUploads, reserveReceipt } from '../lib/receipt-lifecycle';

test('native D1/R2: migration gives old pending uploads a grace period and reconciles a late put', async () => {
  const worker = new Miniflare({
    modules: true, script: 'export default {fetch(){return new Response("Receipt lifecycle fixture")}}',
    compatibilityDate: '2026-05-15',
    d1Databases: { DB: 'upload-test-d1' }, r2Buckets: { RECEIPTS: 'upload-test-r2' },
    d1Persist: false, r2Persist: false, log: new Log(LogLevel.NONE),
  });
  const trip = 'isolated-trip';
  const owner = 'fixture/alice';
  const expired = 'ee000000-0000-4000-8000-000000000000';
  const active = 'aa000000-0000-4000-8000-000000000000';
  const old = '2025-01-02T00:00:00.000Z';
  const key = (id: string) => `${encodeURIComponent(owner)}/${id}`;
  try {
    const database = await worker.getD1Database('DB');
    const imageBucket = await worker.getR2Bucket('RECEIPTS');
    const db = database as unknown as D1Database;
    const bucket = imageBucket as unknown as R2Bucket;
    const files = (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql')).sort();
    const migration = '0020_receipt_upload_leases.sql';
    async function apply(file: string) {
      const sql = unstable_splitSqlQuery(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
      await database.batch(sql.map(statement => database.prepare(statement)));
    }
    for (const file of files.filter(file => file < migration)) await apply(file);
    await database.prepare("INSERT INTO trips (id,owner,data) VALUES (?, ?, '{\"expenses\":[],\"drafts\":[]}')").bind(trip, owner).run();
    await reserveReceipt(db, owner, trip, expired, old);
    const before = await database.prepare('SELECT * FROM receipts WHERE id=?').bind(expired).first();
    assert.equal(before?.state, 'pending');
    const migrationStarted = Date.now();
    await apply(migration);
    assert.deepEqual(await database.prepare('SELECT * FROM receipts WHERE id=?').bind(expired).first(), before);
    const lease = await database.prepare('SELECT until FROM receipt_upload_leases WHERE receipt_id=?')
      .bind(expired).first<{ until: string }>();
    assert.ok(lease && Date.parse(lease.until) > migrationStarted + 23 * 60 * 60 * 1000);
    assert.deepEqual(await maintainAbandonedUploads(db, bucket), { retired: 0, removed: 0 });

    await reserveReceipt(db, owner, trip, active);
    await imageBucket.put(key(active), 'active receipt');
    await activateReceipt(db, owner, trip, active);
    await database.prepare('UPDATE receipt_upload_leases SET until=? WHERE receipt_id=?').bind(old, expired).run();
    assert.deepEqual(await maintainAbandonedUploads(db, bucket), { retired: 1, removed: 0 });
    await assert.rejects(activateReceipt(db, owner, trip, expired), /upload.*changed/i);
    await assert.rejects(reserveReceipt(db, owner, trip, expired), /retired/i);

    // A remote put can arrive after D1 retired this upload and after the
    // invocation's first R2 scan. No live browser remains to schedule a delete.
    await imageBucket.put(key(expired), 'delayed receipt');
    await imageBucket.put(`not-owner/${expired}`, 'unrelated key');
    assert.deepEqual(await maintainAbandonedUploads(db, bucket), { retired: 0, removed: 1 });
    assert.equal(await imageBucket.head(key(expired)), null);
    assert.ok(await imageBucket.head(key(active)));
    assert.ok(await imageBucket.head(`not-owner/${expired}`));
    assert.deepEqual(await maintainAbandonedUploads(db, bucket), { retired: 0, removed: 0 });
  } finally {
    await worker.dispose();
  }
});
