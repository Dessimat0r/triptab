import { transpileWithSharedImports } from './helpers/transpile';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { ModuleKind, ScriptTarget } from 'typescript';
import {
  activateReceipt, deleteReceipt, maintainAbandonedUploads, maintainReceipts, maintainSystemReceipts, markRemovedReceipts,
  purgeDeletingReceipts, RECEIPT_LIMITS, ReceiptLifecycleError, reserveReceipt,
  storeReceipt, sweepReceiptOrphans,
} from '../lib/receipt-lifecycle';
import type { Trip } from '../lib/model';
import { ledgerEtag } from '../lib/ledger-freshness';
import type { ActivityEvent } from '../lib/audit';

class SQLiteStatement {
  private values: (string | number | null)[] = [];
  constructor(private readonly sqlite: DatabaseSync, readonly sql: string) {}
  bind(...values: (string | number | null)[]) { this.values = values; return this; }
  async first<T>() { return (this.sqlite.prepare(this.sql).get(...this.values) || null) as T | null; }
  async all<T>() { return { results: this.sqlite.prepare(this.sql).all(...this.values) as T[] }; }
  runSync() {
    const statement = this.sqlite.prepare(this.sql);
    const results = statement.columns().length ? statement.all(...this.values) : [];
    if (!statement.columns().length) statement.run(...this.values);
    return { results, meta: { changes: Number(this.sqlite.prepare('SELECT changes() AS changes').get()?.changes || 0) }, success: true };
  }
  async run() { return this.runSync(); }
}
class SQLiteD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  beforeWriteBatch?: () => Promise<unknown> | unknown;
  beforeReceiptBatch?: () => Promise<unknown> | unknown;
  private pending: Promise<unknown> = Promise.resolve();
  prepare(sql: string) { return new SQLiteStatement(this.sqlite, sql); }
  async batch(statements: SQLiteStatement[]) {
    if (statements.some(statement => /^UPDATE sync_state/.test(statement.sql.trim())) && this.beforeWriteBatch) {
      const hook = this.beforeWriteBatch; this.beforeWriteBatch = undefined; await this.pending; await hook();
    }
    if (statements.some(statement => /^(INSERT(?: OR IGNORE)? INTO|UPDATE|DELETE FROM) receipts\b/.test(statement.sql.trim())) && this.beforeReceiptBatch) {
      const hook = this.beforeReceiptBatch; this.beforeReceiptBatch = undefined; await this.pending; await hook();
    }
    const operation = this.pending.then(() => {
      this.sqlite.exec('BEGIN');
      try { const results = statements.map(statement => statement.runSync()); this.sqlite.exec('COMMIT'); return results; }
      catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
    });
    this.pending = operation.catch(() => {}); return operation;
  }
  asD1() { return this as unknown as D1Database; }
}
class MemoryR2 {
  readonly objects = new Map<string, { bytes: Uint8Array; contentType: string }>();
  readonly putCalls: string[] = [];
  readonly deleteCalls: string[] = [];
  failPut = false;
  failDelete = false;
  beforePut?: (key: string) => Promise<void>;
  beforeDelete?: (key: string) => Promise<void>;
  async put(key: string, bytes: Uint8Array, options: { httpMetadata: { contentType: string } }) {
    this.putCalls.push(key);
    await this.beforePut?.(key);
    this.objects.set(key, { bytes: new Uint8Array(bytes), contentType: options.httpMetadata.contentType });
    if (this.failPut) throw new Error('Simulated ambiguous R2 put failure');
  }
  async get(key: string) {
    const object = this.objects.get(key);
    return object ? { body: new Uint8Array(object.bytes), httpMetadata: { contentType: object.contentType } } : null;
  }
  pageSize = 256;
  cursors: (string | undefined)[] = [];
  async list({ cursor, limit }: { cursor?: string; limit: number }) {
    this.cursors.push(cursor);
    const all = [...this.objects.keys()].sort().filter(path => !cursor || path > cursor);
    const objects = all.slice(0, Math.min(limit, this.pageSize)).map(key => ({ key }));
    return { objects, truncated: objects.length < all.length, cursor: objects.at(-1)?.key };
  }
  async delete(key: string | string[]): Promise<void> {
    if (Array.isArray(key)) { for (const path of key) await this.delete(path); return; }
    this.deleteCalls.push(key);
    await this.beforeDelete?.(key);
    if (this.failDelete) throw new Error('Simulated R2 outage');
    this.objects.delete(key);
  }
  asR2() { return this as unknown as R2Bucket; }
}

const binding: { DB?: D1Database; RECEIPTS?: R2Bucket } = {};
Object.defineProperty(globalThis, Symbol.for('triptab.receipt-test-env'), { value: binding, configurable: true });
const dataUrl = (source: string) => 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
const envUrl = dataUrl("export const env=globalThis[Symbol.for('triptab.receipt-test-env')];");
const lifecycleUrl = new URL('../lib/receipt-lifecycle.ts', import.meta.url).href;
const storeSource = await readFile(new URL('../lib/store.ts', import.meta.url), 'utf8');
const storeCompiled = transpileWithSharedImports(storeSource, { compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 } }).outputText
  .replace("'zod'", JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve('zod').replace(/\.cjs$/, '.js')).href))
  .replace("'cloudflare:workers'", JSON.stringify(envUrl))
  .replace("'./model'", JSON.stringify(new URL('../lib/model.ts', import.meta.url).href))
  .replace("'./receipt-memory-ownership'", JSON.stringify(new URL('../lib/receipt-memory-ownership.ts', import.meta.url).href)).replace("'./payment-links'", JSON.stringify(new URL('../lib/payment-links.ts', import.meta.url).href))
  .replace("'./receipt-context'", JSON.stringify(new URL('../lib/receipt-context.ts', import.meta.url).href))
  .replace("'./auth'", JSON.stringify(new URL('../lib/auth.ts', import.meta.url).href))
  .replace("'./activity-scope'", JSON.stringify(new URL('../lib/activity-scope.ts', import.meta.url).href))
  .replace("'./receipt-lifecycle'", JSON.stringify(lifecycleUrl))
  .replace("'./notifications'", JSON.stringify(dataUrl('export const activityNotification=()=>null; export const notifyMembers=async()=>{};')));
const storeUrl = dataUrl(storeCompiled);
const store = await import(storeUrl) as typeof import('../lib/store');
const routeSource = await readFile(new URL('../app/api/receipt/route.ts', import.meta.url), 'utf8');
const routeCompiled = transpileWithSharedImports(routeSource, { compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 } }).outputText
  .replace("'@/lib/store'", JSON.stringify(storeUrl))
  .replace("'@/lib/receipt-lifecycle'", JSON.stringify(lifecycleUrl));
const route = await import(dataUrl(routeCompiled)) as typeof import('../app/api/receipt/route');

const actor = 'receipt-owner', member = 'receipt-member', outsider = 'receipt-outsider';
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);
const imageKey = (id: string, owner = actor) => `${encodeURIComponent(owner)}/${id}`;
function trip(id = 'trip-1', owner = actor): Trip {
  return { id, ownerId: owner, name: 'Holiday', currency: 'GBP', members: [{ id: 'a', name: 'Owner', userId: owner, email: `${owner}@example.com` }, { id: 'b', name: 'Bob' }], expenses: [], payments: [], drafts: [] };
}
function expense(receiptId: string) {
  return { id: 'expense-1', title: 'Dinner', currency: 'GBP' as const, payer: 'a', date: '2026-10-04', time: '20:30', timezone: 'Europe/Lisbon', items: [{ id: 'food', name: 'Dinner', amount: 5000, members: ['a', 'b'] }], tax: 0, tip: 0, discount: 0, receiptId };
}
async function storage() {
  const database = new SQLiteD1(), bucket = new MemoryR2();
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) database.sqlite.exec(await readFile(new URL(`../drizzle/${name}`, import.meta.url), 'utf8'));
  for (const id of [actor, member, outsider]) database.sqlite.prepare('INSERT INTO profiles (id,email,display_name,created_at) VALUES (?,?,?,?)').run(id, `${id}@example.com`, id, '2026-10-04T00:00:00Z');
  addTrip(database);
  database.sqlite.prepare('INSERT INTO memberships (trip_id,user_id,member_id) VALUES (?,?,?)').run('trip-1', member, 'b');
  binding.DB = database.asD1(); binding.RECEIPTS = bucket.asR2();
  return { database, bucket };
}
function addTrip(database: SQLiteD1, id = 'trip-1', owner = actor) {
  database.sqlite.prepare('INSERT INTO trips (id,owner,data) VALUES (?,?,?)').run(id, owner, JSON.stringify(trip(id, owner)));
  database.sqlite.prepare('INSERT INTO memberships (trip_id,user_id,member_id) VALUES (?,?,?)').run(id, owner, 'a');
}
function seedReceipt(database: SQLiteD1, id = crypto.randomUUID(), options: { state?: string; createdAt?: string; owner?: string; tripId?: string; legacyCleanupAfter?: string } = {}) {
  database.sqlite.prepare('INSERT INTO receipts (id,owner,trip_id,created_at,state,legacy_cleanup_after) VALUES (?,?,?,?,?,?)').run(id, options.owner || actor, options.tripId || 'trip-1', options.createdAt ?? new Date().toISOString(), options.state || 'active', options.legacyCleanupAfter || '');
  return id;
}
function count(database: SQLiteD1, table = 'receipts') { return database.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count as number; }
function receiptEvents(database: SQLiteD1, id?: string): ActivityEvent[] {
  const rows = database.sqlite.prepare(`SELECT * FROM activity_events WHERE entity_type='receipt' ${id ? 'AND entity_id=?' : ''} ORDER BY sequence`).all(...(id ? [id] : []));
  return rows.map(row => ({
    id: String(row.id), sequence: Number(row.sequence), tripId: String(row.trip_id), entityType: 'receipt', entityId: String(row.entity_id),
    actorId: String(row.actor_id), actorName: String(row.actor_name), createdAt: String(row.created_at), revision: Number(row.revision),
    action: row.action as ActivityEvent['action'], source: row.source as ActivityEvent['source'],
    before: row.before_data ? JSON.parse(String(row.before_data)) : null, after: row.after_data ? JSON.parse(String(row.after_data)) : null,
  }));
}
function failReceiptAudit(database: SQLiteD1, condition: string) {
  database.sqlite.exec(`CREATE TRIGGER reject_receipt_audit BEFORE INSERT ON activity_events
    WHEN NEW.entity_type='receipt' AND (${condition}) BEGIN SELECT RAISE(ABORT, 'receipt audit unavailable'); END`);
}
function provider(user = actor) { return { 'oai-authenticated-user-id': user, 'oai-authenticated-user-email': `${user}@example.com`, 'oai-authenticated-user-full-name': user }; }
function request(method: string, query: string, options: { user?: string | null; type?: string; body?: Uint8Array<ArrayBuffer>; origin?: string; length?: string; attempt?: string } = {}) {
  const headers = { ...(options.user === null ? {} : provider(options.user || actor)), origin: options.origin || 'https://triptab.test', 'content-type': options.type || 'image/png', ...(options.length ? { 'content-length': options.length } : {}), ...(options.attempt ? { 'X-TripTab-Receipt-Attempt': options.attempt } : {}) };
  return new Request(`https://triptab.test/api/receipt?${query}`, { method, headers, ...(options.body ? { body: options.body } : {}) });
}
async function upload(database: SQLiteD1, bucket: MemoryR2, owner = actor, tripId = 'trip-1') {
  const id = crypto.randomUUID();
  await storeReceipt(database.asD1(), bucket.asR2(), owner, tripId, id, png, 'image/png');
  return id;
}

test('receipt migrations preserve unknown upload age and give legacy images a migration-anchored grace period', async () => {
  const database = new SQLiteD1();
  for (const name of ['0000_charming_zeigeist.sql', '0001_regular_maginty.sql', '0002_windy_cammi.sql', '0003_rainy_blazing_skull.sql']) database.sqlite.exec(await readFile(new URL(`../drizzle/${name}`, import.meta.url), 'utf8'));
  addTrip(database);
  const id = crypto.randomUUID(); database.sqlite.prepare('INSERT INTO receipts (id,owner,trip_id) VALUES (?,?,?)').run(id, actor, 'trip-1');
  const before = database.sqlite.prepare('SELECT data FROM trips').get()?.data;
  database.sqlite.exec(await readFile(new URL('../drizzle/0004_hot_old_lace.sql', import.meta.url), 'utf8'));
  assert.deepEqual({ ...database.sqlite.prepare('SELECT owner,trip_id,created_at,state FROM receipts WHERE id=?').get(id) }, { owner: actor, trip_id: 'trip-1', created_at: '', state: 'active' });
  assert.equal(database.sqlite.prepare('SELECT data FROM trips').get()?.data, before);
  database.sqlite.exec(await readFile(new URL('../drizzle/0005_audit_coverage.sql', import.meta.url), 'utf8'));
  assert.deepEqual({ ...database.sqlite.prepare('SELECT content_type,size_bytes,sha256 FROM receipts WHERE id=?').get(id) }, { content_type: '', size_bytes: 0, sha256: '' });
  const pending = crypto.randomUUID(), known = crypto.randomUUID();
  database.sqlite.prepare("INSERT INTO receipts (id,owner,trip_id,created_at,state) VALUES (?,?,?,'','pending')").run(pending, actor, 'trip-1');
  database.sqlite.prepare("INSERT INTO receipts (id,owner,trip_id,created_at,state) VALUES (?,?,?,?,'active')").run(known, actor, 'trip-1', new Date(Date.now() + RECEIPT_LIMITS.orphanAgeMs).toISOString());
  const migrationStarted = Date.now();
  database.sqlite.exec(await readFile(new URL('../drizzle/0006_receipt_cleanup.sql', import.meta.url), 'utf8'));
  const migrationFinished = Date.now();
  const legacy = database.sqlite.prepare('SELECT created_at,legacy_cleanup_after FROM receipts WHERE id=?').get(id);
  assert.equal(legacy?.created_at, '', 'the migration does not invent an original upload timestamp');
  const deadline = Date.parse(String(legacy?.legacy_cleanup_after));
  assert.ok(deadline >= migrationStarted + RECEIPT_LIMITS.orphanAgeMs - 1 && deadline <= migrationFinished + RECEIPT_LIMITS.orphanAgeMs + 1);
  for (const untouched of [pending, known]) assert.equal(database.sqlite.prepare('SELECT legacy_cleanup_after FROM receipts WHERE id=?').get(untouched)?.legacy_cleanup_after, '');
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql') && file > '0006_receipt_cleanup.sql').sort()) database.sqlite.exec(await readFile(new URL(`../drizzle/${name}`, import.meta.url), 'utf8'));
  assert.equal(await sweepReceiptOrphans(database.asD1(), actor, deadline - 1), 0);
  const bucket = new MemoryR2(); bucket.objects.set(imageKey(id), { bytes: png, contentType: 'image/png' });
  const result = await maintainSystemReceipts(database.asD1(), bucket.asR2(), { now: deadline, sweepLimit: 1, purgeLimit: 1 });
  assert.deepEqual(result, { marked: 1, deleted: 1, failed: 0 });
  assert.equal(bucket.objects.size, 0);
  const events = receiptEvents(database, id);
  assert.equal(events.length, 2); assert.equal(events[0].before?.createdAt, ''); assert.equal(events[0].before?.legacyCleanupAfter, legacy?.legacy_cleanup_after);
  assert.equal(events[0].after?.reason, 'orphan-expired'); assert.equal(events[1].source, 'system');
});

test('native receipt route uploads valid image, stores active metadata and protects image reads', async () => {
  const { database, bucket } = await storage();
  const initialTag = await ledgerEtag(database.asD1(), actor);
  const response = await route.POST(request('POST', 'tripId=trip-1', { body: png }));
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const id = (await response.json() as { receiptId: string }).receiptId;
  assert.equal(count(database), 1); assert.ok(bucket.objects.has(imageKey(id)));
  const row = database.sqlite.prepare('SELECT state,created_at FROM receipts WHERE id=?').get(id);
  assert.equal(row?.state, 'active'); assert.ok(Number.isFinite(Date.parse(String(row?.created_at))));
  const events = receiptEvents(database, id);
  assert.equal(events.length, 2);
  assert.deepEqual(events.map(event => [event.action, event.before?.state, event.after?.state, event.after?.reason]), [
    ['create', undefined, 'pending', 'upload-started'], ['update', 'pending', 'active', 'upload-complete'],
  ]);
  for (const event of events) {
    assert.equal(event.actorId, actor); assert.equal(event.actorName, actor); assert.equal(event.source, 'web'); assert.equal(event.revision, 0);
    assert.ok(Number.isFinite(Date.parse(event.createdAt)));
    assert.equal(event.after?.uploaderId, actor); assert.equal(event.after?.initiatorId, actor);
    assert.equal(event.after?.sizeBytes, png.byteLength); assert.equal(event.after?.contentType, 'image/png');
    assert.equal(event.after?.sha256, createHash('sha256').update(png).digest('hex'));
    assert.deepEqual(Object.keys(event.after || {}).sort(), ['contentType', 'createdAt', 'id', 'initiatorId', 'initiatorName', 'reason', 'sha256', 'sizeBytes', 'state', 'uploaderId'].sort());
  }
  assert.equal((await store.readLedger(actor)).revision, 0, 'image metadata does not mutate the financial revision');
  assert.notEqual(await ledgerEtag(database.asD1(), actor), initialTag, 'receipt activity changes visible freshness');
  const image = await route.GET(request('GET', `id=${id}`));
  assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/png'); assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), png);
  assert.equal((await route.GET(request('GET', `id=${id}`, { user: outsider }))).status, 404);
  assert.equal((await route.GET(request('GET', `id=${id}`, { user: null }))).status, 401);
});

test('upload endpoint rejects unauthorized, cross-origin, oversized and disguised files before reserving storage', async context => {
  context.mock.method(console, 'error', () => {});
  const { database, bucket } = await storage();
  assert.equal((await route.POST(request('POST', 'tripId=trip-1', { body: png, user: null }))).status, 401);
  assert.equal((await route.POST(request('POST', 'tripId=trip-1', { body: png, user: outsider }))).status, 403);
  assert.ok((await route.POST(request('POST', 'tripId=trip-1', { body: png, origin: 'https://evil.test' }))).status >= 400);
  assert.equal((await route.POST(request('POST', 'tripId=trip-1', { body: png, type: 'image/gif' }))).status, 400);
  assert.equal((await route.POST(request('POST', 'tripId=trip-1', { body: new Uint8Array([1, 2, 3, 4]) }))).status, 400);
  assert.equal((await route.POST(request('POST', 'tripId=trip-1', { body: png, length: String(6 * 1024 * 1024) }))).status, 413);
  assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0);
  assert.equal(receiptEvents(database).length, 0); assert.equal(bucket.putCalls.length, 0);
});

test('atomic pending reservations enforce trip quota even when two uploads race for the final slot', async () => {
  const { database, bucket } = await storage();
  for (let index = 0; index < RECEIPT_LIMITS.perTrip - 1; index++) seedReceipt(database);
  const results = await Promise.allSettled([upload(database, bucket), upload(database, bucket)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const failure = (results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason;
  assert.ok(failure instanceof ReceiptLifecycleError && failure.status === 409);
  assert.equal(count(database), RECEIPT_LIMITS.perTrip); assert.equal(bucket.objects.size, 1);
  assert.equal(receiptEvents(database).length, 2, 'the rejected quota reservation creates no event');
});

test('account quota spans trips and rejects storage work before writing additional objects', async () => {
  const { database, bucket } = await storage(); addTrip(database, 'trip-2'); addTrip(database, 'trip-3');
  for (let index = 0; index < RECEIPT_LIMITS.perUser - 1; index++) seedReceipt(database, crypto.randomUUID(), { tripId: index < 200 ? 'trip-1' : index < 400 ? 'trip-2' : 'trip-3' });
  const results = await Promise.allSettled([upload(database, bucket, actor, 'trip-3'), upload(database, bucket, actor, 'trip-3')]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(count(database), RECEIPT_LIMITS.perUser); assert.equal(bucket.objects.size, 1);
  assert.equal(receiptEvents(database).length, 2);
});

test('pending and deleting receipts cannot be read or attached to posted expenses or drafts', async () => {
  const { database } = await storage(); const id = crypto.randomUUID();
  await reserveReceipt(database.asD1(), actor, 'trip-1', id);
  assert.equal(await store.receiptAccess(actor, id), null);
  let state = await store.readLedger(actor); state.data.trips[0].expenses = [expense(id)];
  await assert.rejects(store.writeLedger(actor, state.data, state.revision), /does not belong/);
  state = await store.readLedger(actor); state.data.trips[0].drafts = [{ ...expense(id), id: 'draft-1', status: 'review' }];
  await assert.rejects(store.writeLedger(actor, state.data, state.revision), /does not belong/);
  database.sqlite.prepare("UPDATE receipts SET state='deleting' WHERE id=?").run(id);
  assert.equal(await store.receiptAccess(actor, id), null);
  await assert.rejects(activateReceipt(database.asD1(), actor, 'trip-1', id), /upload or your trip access changed/);
  assert.equal(count(database, 'activity_events'), 1, 'only the successful pending reservation is audited');
});

test('shared image survives the Undo window, then maintenance removes it after the last reference', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  let state = await store.readLedger(actor);
  state.data.trips[0].expenses = [expense(id)]; state.data.trips[0].drafts = [{ ...expense(id), id: 'draft-1', status: 'review' }];
  state = await store.writeLedger(actor, state.data, state.revision);
  await assert.rejects(deleteReceipt(database.asD1(), bucket.asR2(), member, id), (error: unknown) => error instanceof ReceiptLifecycleError && error.status === 409);
  state.data.trips[0].expenses = [];
  state = await store.writeLedger(actor, state.data, state.revision);
  assert.equal(count(database), 1); assert.ok(bucket.objects.has(imageKey(id)));
  state.data.trips[0].drafts = [];
  await store.writeLedger(actor, state.data, state.revision, { source: 'chatgpt' });
  assert.equal(count(database), 1); assert.equal(bucket.objects.size, 1);
  const deadline=Date.parse(String(database.sqlite.prepare('SELECT until FROM receipt_restore_holds WHERE receipt_id=?').get(id)?.until));
  assert.deepEqual(await maintainSystemReceipts(database.asD1(),bucket.asR2(),{now:deadline-1}),{marked:0,deleted:0,failed:0});
  assert.deepEqual(await maintainSystemReceipts(database.asD1(),bucket.asR2(),{now:deadline}),{marked:1,deleted:1,failed:0});
  const events = await store.readActivity(actor, 'trip-1');
  assert.ok(events.events.some(event => event.entityType === 'draft' && event.action === 'delete' && event.before?.receiptId === id));
  const receiptHistory = receiptEvents(database, id);
  assert.equal(receiptHistory[2].source, 'chatgpt'); assert.equal(receiptHistory[2].actorId, actor);
  assert.equal(receiptHistory[2].after?.reason, 'receipt-detached');
  assert.equal(receiptHistory[3].source, 'system'); assert.equal(receiptHistory[4].action,'delete');
});

test('receipt DELETE enforces auth/origin/membership/reference protection and returns private responses', async context => {
  context.mock.method(console, 'error', () => {});
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  assert.equal((await route.DELETE(request('DELETE', `id=${id}`, { user: null }))).status, 401);
  assert.equal((await route.DELETE(request('DELETE', `id=${id}`, { user: outsider }))).status, 404);
  assert.ok((await route.DELETE(request('DELETE', `id=${id}`, { origin: 'https://evil.test' }))).status >= 400);
  assert.equal((await route.DELETE(request('DELETE', `id=${id}&id=${id}`))).status, 400);
  assert.equal(receiptEvents(database, id).length, 2, 'rejected deletion requests leave audit unchanged');
  const response = await route.DELETE(request('DELETE', `id=${id}`, { user: member }));
  assert.equal(response.status, 200); assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await response.json(), { receiptId: id, deleted: true, pending: false });
  assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0);
  assert.equal((await route.GET(request('GET', `id=${id}`))).status, 404);
  const events = receiptEvents(database, id);
  assert.equal(events.length, 4);
  assert.equal(events[2].actorId, member); assert.equal(events[2].source, 'web');
  assert.equal(events[2].after?.reason, 'image-deletion'); assert.equal(events[2].after?.uploaderId, actor);
  assert.equal(events[3].actorId, 'system'); assert.equal(events[3].actorName, 'TripTab'); assert.equal(events[3].source, 'system');
  assert.equal(events[3].before?.initiatorId, member); assert.equal(events[3].before?.deletionReason, 'image-deletion');
  assert.equal(events[3].action, 'delete'); assert.equal(events[3].after, null);
});

test('R2 deletion failure retains an inaccessible tombstone and later DELETE retries successfully', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket); bucket.failDelete = true;
  const failed = await route.DELETE(request('DELETE', `id=${id}`, { user: member }));
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'Receipt deletion could not finish. Try again shortly.' });
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'deleting');
  assert.ok(bucket.objects.has(imageKey(id))); assert.equal((await route.GET(request('GET', `id=${id}`))).status, 404);
  assert.equal(receiptEvents(database, id).length, 3, 'storage failure records intent, never completion');
  bucket.failDelete = false;
  assert.equal((await route.DELETE(request('DELETE', `id=${id}`))).status, 200);
  assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0);
  assert.equal(receiptEvents(database, id).length, 4);
  assert.equal(receiptEvents(database, id)[3].before?.initiatorId, member, 'another participant retry retains the original initiator');
  await maintainReceipts(database.asD1(), bucket.asR2(), actor);
  assert.equal(receiptEvents(database, id).length, 4, 'completed cleanup produces no repeated events');
});

test('ambiguous upload failure plus deletion outage keeps cleanup metadata until maintenance succeeds', async () => {
  const { database, bucket } = await storage(); bucket.failPut = true; bucket.failDelete = true;
  await assert.rejects(upload(database, bucket), (error: unknown) => error instanceof ReceiptLifecycleError && error.status === 503);
  assert.equal(count(database), 1); assert.equal(bucket.objects.size, 1);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts').get()?.state, 'deleting');
  bucket.failDelete = false;
  const result = await maintainReceipts(database.asD1(), bucket.asR2(), actor);
  assert.equal(result.deleted, 1); assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0);
});

test('standalone bill photo is readable by bill members and protected until removed', async () => {
  const { database, bucket } = await storage();
  const id = await upload(database, bucket);
  const current: Trip = { ...trip(), kind: 'bill', billPhotoId: id };
  database.sqlite.prepare('UPDATE trips SET data=? WHERE id=?').run(JSON.stringify(current), current.id);
  // Expiry and explicit receipt deletion must not remove a photo still on the bill.
  database.sqlite.prepare('UPDATE receipts SET created_at=? WHERE id=?')
    .run(new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString(), id);
  assert.equal(await sweepReceiptOrphans(database.asD1(), actor), 0);
  assert.equal(await markRemovedReceipts(database.asD1(), member, [id]), 0);
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2()), { marked: 0, deleted: 0, failed: 0 });
  const image = await route.GET(request('GET', 'id=' + id, { user: member }));
  assert.equal(image.status, 200);
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), png);
  // Detaching the independent photo is a metadata-only change; the object is then reclaimable.
  database.sqlite.prepare('UPDATE trips SET data=? WHERE id=?').run(JSON.stringify({ ...current, billPhotoId: undefined }), current.id);
  assert.equal(await markRemovedReceipts(database.asD1(), actor, [id]), 1);
  assert.equal((await purgeDeletingReceipts(database.asD1(), bucket.asR2(), actor)).deleted, 1);
  assert.equal(bucket.objects.has(imageKey(id)), false);
});

test('orphan sweep is bounded and protects references, recent uploads, unknown historical age and other trips', async () => {
  const { database, bucket } = await storage(); addTrip(database, 'private-trip', outsider);
  const old = new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString();
  const unknown = seedReceipt(database, crypto.randomUUID(), { createdAt: '' });
  const recent = seedReceipt(database); const pending = seedReceipt(database, crypto.randomUUID(), { state: 'pending' });
  const stalledPending = seedReceipt(database, crypto.randomUUID(), { state: 'pending', createdAt: old });
  const linked = seedReceipt(database, crypto.randomUUID(), { createdAt: old });
  const foreign = seedReceipt(database, crypto.randomUUID(), { owner: outsider, tripId: 'private-trip', createdAt: old });
  const holiday = trip(); holiday.expenses = [expense(linked)]; database.sqlite.prepare('UPDATE trips SET data=? WHERE id=?').run(JSON.stringify(holiday), 'trip-1');
  for (let index = 0; index < RECEIPT_LIMITS.sweepBatch + 3; index++) {
    const id = seedReceipt(database, crypto.randomUUID(), { createdAt: old }); bucket.objects.set(imageKey(id), { bytes: png, contentType: 'image/png' });
  }
  assert.equal(await sweepReceiptOrphans(database.asD1(), actor), RECEIPT_LIMITS.sweepBatch);
  assert.equal((await purgeDeletingReceipts(database.asD1(), bucket.asR2(), actor)).deleted, RECEIPT_LIMITS.sweepBatch);
  assert.equal(bucket.objects.size, 3);
  assert.equal((await maintainReceipts(database.asD1(), bucket.asR2(), actor)).deleted, 3);
  assert.equal(count(database), 6);
  for (const id of [unknown, recent, pending, stalledPending, linked, foreign]) assert.ok(database.sqlite.prepare('SELECT id FROM receipts WHERE id=?').get(id));
});

test('deletion mark winning after financial prevalidation makes the actual CAS reject reattachment with no audit/money changes', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  const initialAudit = count(database, 'activity_events');
  const state = await store.readLedger(actor); state.data.trips[0].expenses = [expense(id)];
  database.beforeWriteBatch = () => markRemovedReceipts(database.asD1(), actor, [id]);
  await assert.rejects(store.writeLedger(actor, state.data, state.revision), /CONFLICT/);
  assert.equal((await store.readLedger(actor)).data.trips[0].expenses.length, 0);
  assert.equal((await store.readLedger(actor)).revision, 0); assert.equal(count(database, 'activity_events'), initialAudit + 1, 'only the winning deletion intent is recorded');
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'deleting');
  await purgeDeletingReceipts(database.asD1(), bucket.asR2(), actor);
  assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0);
});

test('financial attachment winning first makes the later deletion mark a no-op', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  const state = await store.readLedger(actor); state.data.trips[0].expenses = [expense(id)];
  await store.writeLedger(actor, state.data, state.revision);
  assert.equal(await markRemovedReceipts(database.asD1(), actor, [id]), 0);
  assert.equal((await purgeDeletingReceipts(database.asD1(), bucket.asR2(), actor)).deleted, 0);
  assert.equal(count(database), 1); assert.ok(bucket.objects.has(imageKey(id)));
});

test('failed object cleanup cannot undo a financial deletion or permit reattachment', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  let state = await store.readLedger(actor); state.data.trips[0].expenses = [expense(id)]; state = await store.writeLedger(actor, state.data, state.revision);
  bucket.failDelete = true; state.data.trips[0].expenses = [];
  state = await store.writeLedger(actor, state.data, state.revision);
  assert.equal(state.data.trips[0].expenses.length, 0); assert.equal(state.revision, 2);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'active');
  const deadline=Date.parse(String(database.sqlite.prepare('SELECT until FROM receipt_restore_holds WHERE receipt_id=?').get(id)?.until));
  assert.equal((await maintainSystemReceipts(database.asD1(),bucket.asR2(),{now:deadline})).failed,1);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'deleting');
  state.data.trips[0].expenses = [expense(id)]; await assert.rejects(store.writeLedger(actor, state.data, state.revision), /does not belong/);
  bucket.failDelete = false; assert.equal((await maintainReceipts(database.asD1(), bucket.asR2(), actor)).deleted, 1);
});

test('upload access loss cleans reserved metadata and object even after uploader leaves trip membership', async () => {
  const { database, bucket } = await storage();
  bucket.beforePut = async () => { database.sqlite.prepare('DELETE FROM memberships WHERE user_id=?').run(member); };
  await assert.rejects(upload(database, bucket, member), (error: unknown) => error instanceof ReceiptLifecycleError && error.status === 409);
  assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0);
});

test('orphan sweep cannot race a slow pending put; successful activation starts its full attachment window', async () => {
  const { database, bucket } = await storage();
  bucket.beforePut = async key => {
    const id = key.split('/').at(-1)!;
    database.sqlite.prepare('UPDATE receipts SET created_at=? WHERE id=?').run(new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString(), id);
    const result = await maintainReceipts(database.asD1(), bucket.asR2(), actor);
    assert.equal(result.marked, 0); assert.equal(result.deleted, 0);
    assert.equal(count(database), 1);
    assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'pending');
  };
  const id = await upload(database, bucket);
  assert.equal(count(database), 1); assert.equal(bucket.objects.size, 1);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts').get()?.state, 'active');
  assert.equal(await sweepReceiptOrphans(database.asD1(), actor), 0);
  await deleteReceipt(database.asD1(), bucket.asR2(), actor, id);
  assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0);
});

test('reservation audit failure rolls back its quota slot before any R2 write', async context => {
  context.mock.method(console, 'error', () => {});
  const { database, bucket } = await storage();
  failReceiptAudit(database, "NEW.action='create'");
  const response = await route.POST(request('POST', 'tripId=trip-1', { body: png }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Unable to complete this request right now. Try again shortly.' });
  assert.equal(count(database), 0); assert.equal(receiptEvents(database).length, 0); assert.equal(bucket.putCalls.length, 0);
  database.sqlite.exec('DROP TRIGGER reject_receipt_audit');
  assert.equal((await route.POST(request('POST', 'tripId=trip-1', { body: png }))).status, 200);
  assert.equal(receiptEvents(database).length, 2);
});

test('activation audit failure cannot fabricate success and records failed-upload cleanup', async () => {
  const { database, bucket } = await storage(); const id = crypto.randomUUID();
  failReceiptAudit(database, "json_extract(NEW.after_data,'$.state')='active'");
  await assert.rejects(storeReceipt(database.asD1(), bucket.asR2(), actor, 'trip-1', id, png, 'image/png'), (error: unknown) => error instanceof ReceiptLifecycleError && error.status === 503);
  assert.equal(count(database), 0); assert.equal(bucket.objects.size, 0); assert.equal(bucket.putCalls.length, 1);
  const events = receiptEvents(database, id);
  assert.deepEqual(events.map(event => [event.action, event.after?.state, event.source]), [
    ['create', 'pending', 'web'], ['update', 'deleting', 'system'], ['delete', undefined, 'system'],
  ]);
  assert.equal(events[1].before?.state, 'pending'); assert.equal(events[1].after?.reason, 'upload-failed');
  assert.equal(events[1].actorId, 'system'); assert.equal(events[1].after?.initiatorId, actor);
  assert.equal(events[2].before?.deletionReason, 'upload-failed'); assert.equal(events[2].before?.initiatorId, actor);
});

test('deletion-intent audit failure rolls back the mark and prevents R2 deletion', async context => {
  context.mock.method(console, 'error', () => {});
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  failReceiptAudit(database, "json_extract(NEW.after_data,'$.state')='deleting'");
  const response = await route.DELETE(request('DELETE', `id=${id}`, { user: member }));
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { error: 'Unable to complete this request right now. Try again shortly.' });
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'active');
  assert.equal(bucket.deleteCalls.length, 0); assert.ok(bucket.objects.has(imageKey(id))); assert.equal(receiptEvents(database, id).length, 2);
  database.sqlite.exec('DROP TRIGGER reject_receipt_audit');
  assert.equal((await route.DELETE(request('DELETE', `id=${id}`, { user: member }))).status, 200);
  assert.equal(receiptEvents(database, id).length, 4);
});

test('completion audit failure retains metadata for an idempotent retry after R2 bytes are gone', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  failReceiptAudit(database, "NEW.action='delete'");
  const response = await route.DELETE(request('DELETE', `id=${id}`, { user: member }));
  assert.equal(response.status, 503); assert.equal(bucket.objects.size, 0);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'deleting');
  assert.equal(receiptEvents(database, id).length, 3, 'metadata deletion and its completion event roll back together');
  database.sqlite.exec('DROP TRIGGER reject_receipt_audit');
  assert.equal((await route.DELETE(request('DELETE', `id=${id}`))).status, 200);
  const events = receiptEvents(database, id);
  assert.equal(events.length, 4); assert.equal(events[3].before?.initiatorId, member);
  assert.equal(bucket.deleteCalls.length, 2); assert.equal(count(database), 0);
});

test('two cleanup workers deleting the same tombstone append only one completion event', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  assert.equal(await markRemovedReceipts(database.asD1(), member, [id]), 1);
  let entered = 0, release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  bucket.beforeDelete = async () => { entered++; if (entered === 2) release(); await ready; };
  const results = await Promise.all([
    purgeDeletingReceipts(database.asD1(), bucket.asR2(), actor),
    purgeDeletingReceipts(database.asD1(), bucket.asR2(), member),
  ]);
  assert.equal(results.reduce((sum, result) => sum + result.deleted, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.failed, 0), 0);
  assert.equal(bucket.deleteCalls.length, 2); assert.equal(count(database), 0);
  const events = receiptEvents(database, id);
  assert.equal(events.length, 4); assert.equal(events.filter(event => event.action === 'delete').length, 1);
});

test('a financial attachment winning after deletion preselection creates no deletion intent', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  database.beforeReceiptBatch = async () => {
    const state = await store.readLedger(actor); state.data.trips[0].expenses = [expense(id)];
    await store.writeLedger(actor, state.data, state.revision);
  };
  assert.equal(await markRemovedReceipts(database.asD1(), member, [id]), 0);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'active');
  assert.ok(bucket.objects.has(imageKey(id))); assert.equal(receiptEvents(database, id).length, 2);
  assert.equal((await store.readLedger(actor)).data.trips[0].expenses[0].receiptId, id);
});

test('membership revocation winning after deletion preselection creates no resource event', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  database.beforeReceiptBatch = () => { database.sqlite.prepare('DELETE FROM memberships WHERE trip_id=? AND user_id=?').run('trip-1', member); };
  assert.equal(await markRemovedReceipts(database.asD1(), member, [id]), 0);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'active');
  assert.ok(bucket.objects.has(imageKey(id))); assert.equal(receiptEvents(database, id).length, 2);
});

test('orphan cleanup is attributed to maintenance and records the expiry cause', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  const old = new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString();
  database.sqlite.prepare('UPDATE receipts SET created_at=? WHERE id=?').run(old, id);
  const result = await maintainReceipts(database.asD1(), bucket.asR2(), member);
  assert.deepEqual(result, { marked: 1, deleted: 1, failed: 0 });
  const events = receiptEvents(database, id);
  assert.equal(events.length, 4); assert.equal(events[2].after?.reason, 'orphan-expired');
  assert.equal(events[2].before?.createdAt, old); assert.equal(events[3].before?.deletionReason, 'orphan-expired');
  for (const event of events.slice(2)) { assert.equal(event.actorId, 'system'); assert.equal(event.actorName, 'TripTab'); assert.equal(event.source, 'system'); }
});

test('a concurrent attachment protects an orphan selected by maintenance without a false cleanup event', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  database.sqlite.prepare('UPDATE receipts SET created_at=? WHERE id=?').run(new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString(), id);
  database.beforeReceiptBatch = async () => {
    const state = await store.readLedger(actor); state.data.trips[0].expenses = [expense(id)];
    await store.writeLedger(actor, state.data, state.revision);
  };
  assert.equal(await sweepReceiptOrphans(database.asD1(), member), 0);
  assert.equal(receiptEvents(database, id).length, 2); assert.ok(bucket.objects.has(imageKey(id)));
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'active');
});

test('competing activation requests record only the successful state transition', async () => {
  const { database } = await storage(); const id = crypto.randomUUID();
  await reserveReceipt(database.asD1(), actor, 'trip-1', id);
  const results = await Promise.allSettled([
    activateReceipt(database.asD1(), actor, 'trip-1', id), activateReceipt(database.asD1(), actor, 'trip-1', id),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const failure = (results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason;
  assert.ok(failure instanceof ReceiptLifecycleError && failure.status === 409);
  assert.equal(receiptEvents(database, id).length, 2);
});

test('global maintenance cleans quiet trips across accounts with bounded mutation and object batches', async () => {
  const { database, bucket } = await storage(); addTrip(database, 'quiet-private-trip', outsider);
  const now = Date.now(), old = new Date(now - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString();
  const ids: string[] = [];
  for (let index = 0; index < RECEIPT_LIMITS.sweepBatch + 3; index++) {
    const owner = index % 2 ? outsider : actor;
    const id = seedReceipt(database, crypto.randomUUID(), { owner, tripId: owner === outsider ? 'quiet-private-trip' : 'trip-1', createdAt: old });
    ids.push(id); bucket.objects.set(imageKey(id, owner), { bytes: png, contentType: 'image/png' });
  }
  database.sqlite.prepare('DELETE FROM memberships').run();
  const revision = (await store.readLedger(actor)).revision;
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2(), { now }), { marked: 20, deleted: 20, failed: 0 });
  assert.equal(bucket.objects.size, 3); assert.equal(count(database), 3); assert.equal(bucket.deleteCalls.length, 20);
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2(), { now, sweepLimit: 1, purgeLimit: 1 }), { marked: 1, deleted: 1, failed: 0 });
  assert.equal(bucket.objects.size, 2); assert.equal(count(database), 2);
  const events = receiptEvents(database);
  assert.equal(events.length, 42); assert.equal(events.some(event => event.tripId === 'quiet-private-trip'), true);
  for (const event of events) { assert.equal(event.actorId, 'system'); assert.equal(event.source, 'system'); }
  assert.equal((await store.readLedger(actor)).revision, revision);
  assert.equal(ids.length, 23);
});

test('global maintenance protects pending uploads, recent images and all live expense/draft references', async () => {
  const { database, bucket } = await storage(); const now = Date.now(), old = new Date(now - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString();
  const expiredGrace = new Date(now - 1).toISOString();
  const pending = seedReceipt(database, crypto.randomUUID(), { state: 'pending', createdAt: old, legacyCleanupAfter: expiredGrace });
  const recent = seedReceipt(database), unknown = seedReceipt(database, crypto.randomUUID(), { createdAt: '' });
  const expenseImage = seedReceipt(database, crypto.randomUUID(), { createdAt: old });
  const draftImage = seedReceipt(database, crypto.randomUUID(), { createdAt: '', legacyCleanupAfter: expiredGrace });
  const holiday = trip(); holiday.expenses = [expense(expenseImage)]; holiday.drafts = [{ ...expense(draftImage), id: 'quiet-review', status: 'review' }];
  database.sqlite.prepare('UPDATE trips SET data=? WHERE id=?').run(JSON.stringify(holiday), 'trip-1');
  for (const id of [pending, recent, unknown, expenseImage, draftImage]) bucket.objects.set(imageKey(id), { bytes: png, contentType: 'image/png' });
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2(), { now }), { marked: 0, deleted: 0, failed: 0 });
  assert.equal(count(database), 5); assert.equal(bucket.objects.size, 5); assert.equal(receiptEvents(database).length, 0);
});

test('global cleanup retries a participant tombstone without access links and preserves the original initiator', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  bucket.failDelete = true;
  await assert.rejects(deleteReceipt(database.asD1(), bucket.asR2(), member, id), { status: 503 });
  database.sqlite.prepare('DELETE FROM memberships').run();
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2()), { marked: 0, deleted: 0, failed: 1 });
  assert.equal(receiptEvents(database, id).length, 3);
  bucket.failDelete = false;
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2()), { marked: 0, deleted: 1, failed: 0 });
  const events = receiptEvents(database, id);
  assert.equal(events.length, 4); assert.equal(events[3].before?.initiatorId, member); assert.equal(events[3].before?.deletionReason, 'image-deletion');
  assert.equal(events[3].actorId, 'system'); assert.equal(events[3].source, 'system'); assert.equal(count(database), 0);
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2()), { marked: 0, deleted: 0, failed: 0 });
  assert.equal(receiptEvents(database, id).length, 4);
});

test('a competing financial attachment prevents global cleanup from auditing or deleting a selected image', async () => {
  const { database, bucket } = await storage(); const id = await upload(database, bucket);
  database.sqlite.prepare('UPDATE receipts SET created_at=? WHERE id=?').run(new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString(), id);
  database.beforeReceiptBatch = async () => {
    const state = await store.readLedger(actor); state.data.trips[0].expenses = [expense(id)];
    await store.writeLedger(actor, state.data, state.revision);
  };
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2()), { marked: 0, deleted: 0, failed: 0 });
  assert.equal(receiptEvents(database, id).length, 2); assert.ok(bucket.objects.has(imageKey(id)));
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get(id)?.state, 'active');
});

test('legacy grace changes after global selection invalidate the exact deletion baseline', async () => {
  const { database, bucket } = await storage(); const now = Date.now();
  const id = seedReceipt(database, crypto.randomUUID(), { createdAt: '', legacyCleanupAfter: new Date(now - 1).toISOString() });
  bucket.objects.set(imageKey(id), { bytes: png, contentType: 'image/png' });
  const extended = new Date(now + RECEIPT_LIMITS.orphanAgeMs).toISOString();
  database.beforeReceiptBatch = () => { database.sqlite.prepare('UPDATE receipts SET legacy_cleanup_after=? WHERE id=?').run(extended, id); };
  assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2(), { now }), { marked: 0, deleted: 0, failed: 0 });
  assert.equal(receiptEvents(database, id).length, 0); assert.ok(bucket.objects.has(imageKey(id)));
  assert.equal(database.sqlite.prepare('SELECT legacy_cleanup_after FROM receipts WHERE id=?').get(id)?.legacy_cleanup_after, extended);
});

test('global maintenance validates strict bounds before doing any database or R2 work', async () => {
  const { database, bucket } = await storage();
  seedReceipt(database, crypto.randomUUID(), { createdAt: new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString() });
  for (const options of [{ sweepLimit: 0 }, { sweepLimit: 21 }, { sweepLimit: 1.5 }, { purgeLimit: NaN }, { purgeLimit: Infinity }, { purgeLimit: -1 }, { now: NaN }, { now: -1 }, { now: 8_640_000_000_000_001 }]) {
    await assert.rejects(maintainSystemReceipts(database.asD1(), bucket.asR2(), options), /Invalid receipt maintenance/);
  }
  assert.equal(receiptEvents(database).length, 0); assert.equal(bucket.deleteCalls.length, 0); assert.equal(count(database), 1);
});

test('global sweep audit failure rolls back all selected marks before deleting any objects', async () => {
  const { database, bucket } = await storage(); const old = new Date(Date.now() - 2 * RECEIPT_LIMITS.orphanAgeMs).toISOString();
  for (let index = 0; index < 2; index++) {
    const id = seedReceipt(database, crypto.randomUUID(), { createdAt: old }); bucket.objects.set(imageKey(id), { bytes: png, contentType: 'image/png' });
  }
  failReceiptAudit(database, "json_extract(NEW.after_data,'$.state')='deleting'");
  await assert.rejects(maintainSystemReceipts(database.asD1(), bucket.asR2()), /receipt audit unavailable/);
  assert.equal(database.sqlite.prepare("SELECT COUNT(*) AS n FROM receipts WHERE state='active'").get()?.n, 2);
  assert.equal(receiptEvents(database).length, 0); assert.equal(bucket.deleteCalls.length, 0); assert.equal(bucket.objects.size, 2);
});

test('global sweep cannot race a slow pending object put', async () => {
  const { database, bucket } = await storage();
  bucket.beforePut = async () => {
    assert.deepEqual(await maintainSystemReceipts(database.asD1(), bucket.asR2(), { now: Date.now() + 3 * RECEIPT_LIMITS.orphanAgeMs }), { marked: 0, deleted: 0, failed: 0 });
    assert.equal(database.sqlite.prepare('SELECT state FROM receipts').get()?.state, 'pending');
  };
  const id = await upload(database, bucket);
  assert.equal(receiptEvents(database, id).length, 2); assert.ok(bucket.objects.has(imageKey(id)));
});

test('Undo preserves the photo and trusted historical shares even after traveller weights change', async()=>{
  const {database,bucket}=await storage(); const id=await upload(database,bucket);
  let state=await store.readLedger(actor);
  const original={...expense(id),adjustmentAllocation:'receipt-total' as const};
  state.data.trips[0].expenses=[original]; state=await store.writeLedger(actor,state.data,state.revision,{preserveCalculationRules:true});
  const saved=structuredClone(state.data.trips[0].expenses[0]);
  state.data.trips[0].expenses=[]; state=await store.writeLedger(actor,state.data,state.revision);
  state.data.trips[0].members[0].weight=3;
  state.data.trips[0].expenses=[saved]; state=await store.writeLedger(actor,state.data,state.revision);
  assert.deepEqual(state.data.trips[0].expenses[0],saved);
  const deadline=Date.parse(String(database.sqlite.prepare('SELECT until FROM receipt_restore_holds WHERE receipt_id=?').get(id)?.until));
  assert.deepEqual(await maintainSystemReceipts(database.asD1(),bucket.asR2(),{now:deadline}),{marked:0,deleted:0,failed:0});
  assert.ok(bucket.objects.has(imageKey(id)));
});

const offlineSource=transpileWithSharedImports(await readFile(new URL('../app/api/offline-expenses/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ModuleKind.ESNext,target:ScriptTarget.ES2022}}).outputText.replace("'@/lib/store'",JSON.stringify(storeUrl)).replace("'@/lib/model'",JSON.stringify(new URL('../lib/model.ts',import.meta.url).href));
const offlineRoute=await import(dataUrl(offlineSource)) as typeof import('../app/api/offline-expenses/route');
function offlineRequest(accountId=actor,entry=expense('')) {const {receiptId,...value}=entry;return new Request('https://triptab.test/api/offline-expenses',{method:'POST',headers:{...provider(),'X-TripTab-Financial-Format':'5','origin':'https://triptab.test','content-type':'application/json'},body:JSON.stringify({accountId,tripId:'trip-1',expense:receiptId ? {...value,receiptId} : value})});}
test('offline append retries concurrent financial writes without overwriting them and stable IDs are idempotent',async()=>{
  const {database}=await storage();let state=await store.readLedger(actor);
  database.beforeWriteBatch=async()=>{const fresh=await store.readLedger(actor);fresh.data.trips[0].expenses=[{...expense(''),receiptId:undefined,id:'other-writer'}];await store.writeLedger(actor,fresh.data,fresh.revision);};
  assert.equal((await offlineRoute.POST(offlineRequest())).status,200);
  assert.equal((await offlineRoute.POST(offlineRequest())).status,200);
  state=await store.readLedger(actor);assert.equal(state.data.trips[0].expenses.length,2);assert.ok(state.data.trips[0].expenses.some(value=>value.id==='other-writer'));
  assert.equal((await offlineRoute.POST(offlineRequest(outsider))).status,409);
  assert.equal((await offlineRoute.POST(offlineRequest(actor,{...expense(''),title:'Changed pending details'}))).status,409);
});
test('an offline expense photo is acknowledged by the actual route on both the first save and its retry', async () => {
  const { database, bucket } = await storage();
  const id = await upload(database, bucket);
  const first = await offlineRoute.POST(offlineRequest(actor, expense(id)));
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { saved: true, receiptId: id });
  const saved = await store.readLedger(actor);

  const retry = await offlineRoute.POST(offlineRequest(actor, expense(id)));
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { saved: true, receiptId: id });
  const replayed = await store.readLedger(actor);
  assert.equal(replayed.revision, saved.revision);
  assert.equal(replayed.data.trips[0].expenses.filter(entry => entry.id === expense(id).id).length, 1);
  assert.ok(bucket.objects.has(imageKey(id)));
});
test('queued photo operations reject an account switch before uploading or deleting',async()=>{
  const {database,bucket}=await storage();const id=await upload(database,bucket);
  const uploadRequest=request('POST','tripId=trip-1',{body:png});uploadRequest.headers.set('X-TripTab-Account',outsider);
  assert.equal((await route.POST(uploadRequest)).status,409);
  const deleteRequest=request('DELETE',`id=${id}`);deleteRequest.headers.set('X-TripTab-Account',outsider);
  assert.equal((await route.DELETE(deleteRequest)).status,409);assert.ok(bucket.objects.has(imageKey(id)));
});


test('exact Undo of a historical fractional króna payment preserves its original amount',async()=>{
  const {database}=await storage();const historical=trip();historical.currency='ISK';database.sqlite.prepare('UPDATE trips SET data=? WHERE id=?').run(JSON.stringify(historical),'trip-1');let state=await store.readLedger(actor);
  const payment={id:'legacy-payment',from:'b',to:'a',amount:50,date:'2026-10-10'};
  state.data.trips[0].payments=[payment];state=await store.writeLedger(actor,state.data,state.revision,{preserveCalculationRules:true});
  state.data.trips[0].payments=[];state=await store.writeLedger(actor,state.data,state.revision);
  state.data.trips[0].payments=[payment];state=await store.writeLedger(actor,state.data,state.revision);
  assert.deepEqual(state.data.trips[0].payments,[payment]);
});

const expireAttempts = (db: SQLiteD1) => db.sqlite.exec("UPDATE receipt_upload_leases SET until='2001-01-01T00:00:00.000Z'");
const reap = (db: SQLiteD1, r2: MemoryR2, sweepLimit?: number) => maintainAbandonedUploads(db.asD1(), r2.asR2(), { sweepLimit });

test('interrupted POST: a lost writer may finish after retirement, an empty pass and an earlier successful delete', async () => {
  const { database, bucket } = await storage();
  const id = crypto.randomUUID(), path = imageKey(id);
  await reserveReceipt(database.asD1(), actor, 'trip-1', id);
  // No catch/finally ever runs for this attempt.
  expireAttempts(database);
  bucket.objects.set(path, { bytes: png, contentType: 'image/png' });
  assert.deepEqual(await reap(database, bucket), { retired: 1, removed: 1 });
  assert.equal(count(database), 0);
  assert.equal(count(database, 'receipt_upload_retirements'), 1);
  assert.equal(receiptEvents(database, id).at(-1)?.before?.reason, 'upload-expired');
  await assert.rejects(activateReceipt(database.asD1(), actor, 'trip-1', id), /upload or your trip access/);
  await assert.rejects(reserveReceipt(database.asD1(), actor, 'trip-1', id), /already retired/);
  assert.deepEqual(await reap(database, bucket), { retired: 0, removed: 0 });
  bucket.objects.set(path, { bytes: png, contentType: 'image/png' });
  bucket.objects.set(imageKey(id, outsider), { bytes: png, contentType: 'image/png' });
  bucket.failDelete = true;
  await assert.rejects(reap(database, bucket), /R2 outage/);
  bucket.failDelete = false;
  assert.deepEqual(await reap(database, bucket), { retired: 0, removed: 1 });
  assert.deepEqual([...bucket.objects.keys()], [imageKey(id, outsider)]);
  assert.equal(receiptEvents(database, id).length, 2);
});

test('actual POST: a delayed put cannot activate after expiry or recreate a reservation', async () => {
  const { database, bucket } = await storage();
  bucket.beforePut = async () => {
    assert.deepEqual(await reap(database, bucket), { retired: 0, removed: 0 });
    expireAttempts(database);
    assert.deepEqual(await reap(database, bucket), { retired: 1, removed: 0 });
  };
  const result = await route.POST(request('POST', 'tripId=trip-1', { body: png }));
  assert.equal(result.status, 409);
  assert.equal(count(database), 0);
  assert.equal(bucket.objects.size, 1);
  assert.deepEqual(await reap(database, bucket), { retired: 0, removed: 1 });
  assert.equal(bucket.objects.size, 0);
});

test('activation or renewal wins the final lease comparison, and audit failure rolls back retirement', async () => {
  const { database, bucket } = await storage();
  const id = crypto.randomUUID(), current = crypto.randomUUID();
  for (const attempt of [id, current]) {
    await reserveReceipt(database.asD1(), actor, 'trip-1', attempt);
    bucket.objects.set(imageKey(attempt), { bytes: png, contentType: 'image/png' });
  }
  expireAttempts(database);
  database.beforeReceiptBatch = async () => {
    await activateReceipt(database.asD1(), actor, 'trip-1', id);
    database.sqlite.prepare("UPDATE receipt_upload_leases SET until='2099-01-01T00:00:00.000Z' WHERE receipt_id=?").run(current);
  };
  assert.deepEqual(await reap(database, bucket), { retired: 0, removed: 0 });
  expireAttempts(database);
  failReceiptAudit(database, "NEW.action='delete'");
  await assert.rejects(reap(database, bucket), /receipt audit unavailable/);
  assert.equal(count(database, 'receipt_upload_retirements'), 0);
  assert.equal(count(database, 'receipt_upload_leases'), 1);
  assert.equal(bucket.objects.size, 2);
  database.sqlite.exec('DROP TRIGGER reject_receipt_audit');
  const runs = await Promise.all([reap(database, bucket), reap(database, bucket)]);
  assert.equal(runs[0].retired + runs[1].retired, 1);
  assert.deepEqual([...bucket.objects.keys()], [imageKey(id)]);
  assert.equal(receiptEvents(database, current).length, 2);
});

test('a lost activation acknowledgement cannot tear down an already committed photo', async () => {
  const { database, bucket } = await storage();
  bucket.beforePut = async path => {
    await activateReceipt(database.asD1(), actor, 'trip-1', path.split('/')[1]);
  };
  await assert.rejects(upload(database, bucket), /upload or your trip access/);
  assert.equal(database.sqlite.prepare('SELECT state FROM receipts').get()?.state, 'active');
  assert.equal(bucket.objects.size, 1);
  assert.equal(count(database, 'receipt_upload_retirements'), 0);
});

test('expired reservations respect bill, expense, draft and undo links, including claims made after discovery', async () => {
  const { database, bucket } = await storage();
  const ids = Array.from({ length: 4 }, () => crypto.randomUUID());
  for (const id of ids) await reserveReceipt(database.asD1(), actor, 'trip-1', id);
  expireAttempts(database);
  database.beforeReceiptBatch = () => {
    database.sqlite.prepare("UPDATE trips SET data=? WHERE id='trip-1'").run(JSON.stringify({
      ...trip(), billPhotoId: ids[0], expenses: [expense(ids[1])], drafts: [{ ...expense(ids[2]), id: 'd' }],
    }));
    database.sqlite.prepare("INSERT INTO receipt_restore_holds VALUES (?, '2099-01-01T00:00:00.000Z')").run(ids[3]);
  };
  assert.deepEqual(await reap(database, bucket), { retired: 0, removed: 0 });
  assert.equal(count(database), 4);
  assert.equal(count(database, 'receipt_upload_retirements'), 0);
});

test('bounded inventory resumes beyond a failed page, cycles back, and keeps unrecognised keys', async () => {
  const { database, bucket } = await storage();
  const ids = Array.from({ length: 3 }, () => crypto.randomUUID()).sort();
  for (const id of ids) {
    await reserveReceipt(database.asD1(), actor, 'trip-1', id);
    bucket.objects.set(imageKey(id), { bytes: png, contentType: 'image/png' });
  }
  expireAttempts(database);
  bucket.pageSize = 1;
  bucket.failDelete = true;
  await assert.rejects(reap(database, bucket, 1), /R2 outage/);
  assert.equal(count(database), 2);
  bucket.failDelete = false;
  for (let page = 0; page < 3; page++) assert.deepEqual(await reap(database, bucket, 1), { retired: page < 2 ? 1 : 0, removed: 1 });
  assert.equal(bucket.objects.size, 0);
  assert.deepEqual(bucket.cursors, [undefined, imageKey(ids[0]), imageKey(ids[1]), undefined]);
  assert.equal(count(database, 'receipt_upload_leases'), 0);
});


test('queued photo replay after a lost acknowledgement returns the original active receipt with no second storage write', async () => {
  const { database, bucket } = await storage();
  const attempt = `${Date.now()}.${crypto.randomUUID()}`;
  const send = () => route.PUT(request('PUT', 'tripId=trip-1', { body: png, attempt }));
  assert.equal((await send()).status, 200); // Discard the original body.
  const replay = await send();
  assert.equal(replay.status, 200);
  const { receiptId } = await replay.json() as { receiptId: string };
  assert.equal(count(database), 1);
  assert.equal(count(database, 'receipt_upload_attempts'), 1);
  assert.deepEqual(bucket.putCalls, [imageKey(receiptId)]);
  assert.deepEqual(receiptEvents(database, receiptId).map(event => event.action), ['create', 'update']);
  assert.equal((await route.GET(request('GET', `id=${receiptId}`))).status, 200);

  const changed = new Uint8Array(png); changed[23] = 2;
  assert.equal((await route.PUT(request('PUT', 'tripId=trip-1', { body: changed, attempt }))).status, 409);
  addTrip(database, 'trip-2');
  assert.equal((await route.PUT(request('PUT', 'tripId=trip-2', { body: png, attempt }))).status, 409);
  assert.equal((await route.PUT(request('PUT', 'tripId=trip-1', { body: png, attempt, user: outsider }))).status, 403);
  assert.equal((await route.PUT(request('PUT', 'tripId=trip-1', { body: png, attempt, user: null }))).status, 401);
  assert.equal(bucket.putCalls.length, 1);
  assert.equal((await route.DELETE(request('DELETE', `id=${receiptId}`))).status, 200);
  assert.equal(count(database), 0);
  assert.equal((await send()).status, 410);
  assert.equal(bucket.putCalls.length, 1);
});

test('concurrent queued photo retries wait for the first upload and cannot take over its storage write', async () => {
  const { database, bucket } = await storage();
  const attempt = `${Date.now()}.${crypto.randomUUID()}`;
  const { promise: writing, resolve: entered } = Promise.withResolvers<void>();
  const { promise: unblock, resolve: release } = Promise.withResolvers<void>();
  bucket.beforePut = async () => { entered(); await unblock; };
  const send = () => route.PUT(request('PUT', 'tripId=trip-1', { body: png, attempt }));
  const first = send();
  try {
    const reached = await Promise.race([writing.then(() => true), first.then(() => false)]);
    assert.equal(reached, true);
    const duplicate = await send();
    assert.equal(duplicate.status, 409);
    assert.equal(count(database), 1);
    assert.equal(bucket.putCalls.length, 1);
  } finally { release(); }
  const saved = await first;
  assert.equal(saved.status, 200);
  assert.deepEqual(await (await send()).json(), await saved.json());
});

test('receipt audit failure rolls back the upload claim, and expired references cannot create receipts', async () => {
  const { database, bucket } = await storage();
  const attempt = `${Date.now()}.${crypto.randomUUID()}`;
  failReceiptAudit(database, "NEW.action='create'");
  const send = (key?: string) => route.PUT(request('PUT', 'tripId=trip-1', { body: png, attempt: key }));
  assert.equal((await send(attempt)).status, 500);
  assert.equal(count(database), 0);
  assert.equal(count(database, 'receipt_upload_attempts'), 0);
  assert.equal(bucket.putCalls.length, 0);
  database.sqlite.exec('DROP TRIGGER reject_receipt_audit');
  assert.equal((await send()).status, 400);
  const expired = `${Date.now() - 8 * 86400000}.${crypto.randomUUID()}`;
  assert.equal((await send(expired)).status, 410);
  assert.equal((await send(attempt)).status, 200);
  assert.equal(bucket.putCalls.length, 1);

  // A retained record whose timestamp is no longer accepted can be pruned
  // without touching the active upload or permitting an expired retry.
  const saved = database.sqlite.prepare('SELECT * FROM receipt_upload_attempts').get()!;
  database.sqlite.prepare(`INSERT INTO receipt_upload_attempts (owner, attempt_key, receipt_id, trip_id, content_type, size_bytes, sha256, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(saved.owner, expired, saved.receipt_id, saved.trip_id, saved.content_type, saved.size_bytes, saved.sha256, Date.now() - 1000);
  await maintainSystemReceipts(database.asD1(), bucket.asR2());
  assert.equal(count(database, 'receipt_upload_attempts'), 1);
  assert.equal(count(database), 1);
  assert.equal((await send(expired)).status, 410);
});

test('competing reservations that both initially read no attempt create exactly one receipt', async () => {
  const { database, bucket } = await storage();
  const attempt = `${Date.now()}.${crypto.randomUUID()}`;
  const { promise: beforeReserve, resolve: arrived } = Promise.withResolvers<void>();
  const { promise: wait, resolve: resume } = Promise.withResolvers<void>();
  database.beforeReceiptBatch = async () => { arrived(); await wait; };
  const send = () => route.PUT(request('PUT', 'tripId=trip-1', { body: png, attempt }));
  const first = send();
  try {
    assert.equal(await Promise.race([beforeReserve.then(() => true), first.then(() => false)]), true);
    const winner = await send();
    assert.equal(winner.status, 200);
    resume();
    const replay = await first;
    assert.equal(replay.status, 200);
    assert.deepEqual(await replay.json(), await winner.json());
  } finally { resume(); }
  assert.equal(count(database), 1);
  assert.equal(count(database, 'receipt_upload_attempts'), 1);
  assert.equal(bucket.putCalls.length, 1);
});
