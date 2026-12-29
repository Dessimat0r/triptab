import { transpileWithSharedImports } from './helpers/transpile';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { ModuleKind, ScriptTarget } from 'typescript';

let sqlite: DatabaseSync;
let receiptBinding = true;
let supportsInventory = true;
const binding = { db: () => ({ prepare: (sql: string) => {
  let values: (string | number | null)[] = [];
  return { bind(...bindings: (string | number | null)[]) { values = bindings; return this; }, all: async () => ({ results: sqlite.prepare(sql).all(...values) }) };
} }), bucket: () => { if (!receiptBinding) throw Error('Missing secret resource'); return { get() {}, put() {}, delete() {}, list: supportsInventory ? () => {} : undefined }; } };
Object.defineProperty(globalThis, Symbol.for('triptab.health-test'), { value: binding, configurable: true });
const boundary = 'data:text/javascript;base64,' + Buffer.from("export const {db,bucket}=globalThis[Symbol.for('triptab.health-test')];").toString('base64');
const compiled = transpileWithSharedImports(await readFile(new URL('../app/healthz/route.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ModuleKind.ESNext, target: ScriptTarget.ES2022 } }).outputText.replace("'@/lib/store'", JSON.stringify(boundary));
const { GET } = await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64')) as typeof import('../app/healthz/route');

test('readiness passes with the complete schema and receipt capability without exposing data', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 200); assert.deepEqual(await response.json(), { status: 'ready' }); assert.equal(response.headers.get('cache-control'), 'no-store');
});
test('missing migration produces a generic unavailable status instead of a false healthy result', async () => {
  sqlite = new DatabaseSync(':memory:'); sqlite.exec('CREATE TABLE receipts(id TEXT); CREATE TABLE activity_events(sequence INTEGER);'); receiptBinding = true;
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('receipt AI cannot report ready until encrypted key and gated plan storage is migrated', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 9).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('the previous receipt-cleanup schema cannot report ready without the message registry migration', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 6).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('a partially applied registry migration without its unique lookup index cannot report ready', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  sqlite.exec('DROP INDEX receipt_messages_trip_message_idx');
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('receipt history cannot report ready before the scope index migration', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 7).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('each missing receipt family index makes partial scope migration unavailable', async context => {
  for (const index of ['activity_events_trip_entity_idx', 'activity_events_draft_before_expense_idx', 'activity_events_draft_after_expense_idx', 'activity_events_expense_before_source_draft_idx', 'activity_events_expense_after_source_draft_idx']) await context.test(index, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
    sqlite.exec(`DROP INDEX ${index}`);
    const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});
test('missing receipt binding also fails readiness without disclosing internal details', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = false;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});

test('readiness rejects each missing 0005 history object and metadata column even with later migrations present', async context => {
  for (const [kind, name, table] of [
    ['TABLE', 'account_activity_events', ''],
    ['INDEX', 'account_activity_events_id_idx', ''], ['INDEX', 'account_activity_events_user_sequence_idx', ''],
    ['TRIGGER', 'activity_events_no_replace', ''], ['TRIGGER', 'account_activity_events_no_update', ''],
    ['TRIGGER', 'account_activity_events_no_delete', ''], ['TRIGGER', 'account_activity_events_no_replace', ''],
    ['COLUMN', 'audit_id', 'invites'], ['COLUMN', 'generation', 'push_subscriptions'],
    ['COLUMN', 'content_type', 'receipts'], ['COLUMN', 'size_bytes', 'receipts'], ['COLUMN', 'sha256', 'receipts'],
  ]) await context.test(`${table ? table + '.' : ''}${name}`, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const file of (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
    sqlite.exec(kind === 'COLUMN' ? `ALTER TABLE ${table} DROP COLUMN ${name}` : `DROP ${kind} ${name}`);
    const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});

test('receipt history cannot report ready without its current and historical link projections', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 8).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('each missing metadata lookup index makes partial receipt projection migration unavailable', async context => {
  for (const index of ['current_receipt_links_entity_idx', 'current_receipt_links_expense_idx', 'current_receipt_links_source_idx', 'current_receipt_links_receipt_idx', 'receipt_history_links_snapshot_idx', 'receipt_history_links_entity_idx', 'receipt_history_links_expense_idx', 'receipt_history_links_source_idx', 'receipt_history_links_receipt_idx']) await context.test(index, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
    sqlite.exec(`DROP INDEX ${index}`);
    const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});

test('receipt history cannot report ready without transactional projection and version maintenance', async context => {
  for (const trigger of ['current_receipt_links_insert', 'current_receipt_links_update', 'current_receipt_links_delete', 'receipt_history_links_insert', 'receipt_history_links_no_update', 'receipt_history_links_no_delete', 'receipt_history_links_no_replace']) await context.test(trigger, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
    sqlite.exec(`DROP TRIGGER ${trigger}`);
    const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});

test('partial registry migrations cannot report ready without their indexed identity maintenance', async context => {
  for (const [type, name] of [['INDEX', 'receipt_messages_trip_message_idx'],
    ['TRIGGER', 'receipt_messages_from_activity'], ['TRIGGER', 'receipt_messages_no_update'],
    ['TRIGGER', 'receipt_messages_no_delete'], ['TRIGGER', 'receipt_messages_no_replace']]) await context.test(name, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const file of (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
    sqlite.exec(`DROP ${type} ${name}`);
    const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});

test('readiness rejects each missing 0005 history object and metadata column even with later migrations present', async context => {
  for (const [kind, name, table] of [
    ['TABLE', 'account_activity_events', ''],
    ['INDEX', 'account_activity_events_id_idx', ''], ['INDEX', 'account_activity_events_user_sequence_idx', ''],
    ['TRIGGER', 'activity_events_no_replace', ''], ['TRIGGER', 'account_activity_events_no_update', ''],
    ['TRIGGER', 'account_activity_events_no_delete', ''], ['TRIGGER', 'account_activity_events_no_replace', ''],
    ['COLUMN', 'audit_id', 'invites'], ['COLUMN', 'generation', 'push_subscriptions'],
    ['COLUMN', 'content_type', 'receipts'], ['COLUMN', 'size_bytes', 'receipts'], ['COLUMN', 'sha256', 'receipts'],
  ]) await context.test(`${table ? table + '.' : ''}${name}`, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const file of (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
    sqlite.exec(kind === 'COLUMN' ? `ALTER TABLE ${table} DROP COLUMN ${name}` : `DROP ${kind} ${name}`);
    const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});

test('bilingual receipts cannot report ready before private language preferences migrate',async()=>{
  sqlite=new DatabaseSync(':memory:');receiptBinding=true;
  for(const name of (await readdir(new URL('../drizzle/',import.meta.url))).filter(name=>name.endsWith('.sql')&&Number(name.slice(0,4))<=10).sort())sqlite.exec(await readFile(new URL('../drizzle/'+name,import.meta.url),'utf8'));
  const response=await GET();assert.equal(response.status,503);assert.deepEqual(await response.json(),{status:'unavailable'});
});

test('F-16: readiness requires migration 0014 (trip revision column and its maintenance triggers)', async context => {
  for (const [kind, name] of [['COLUMN', 'revision'], ['TRIGGER', 'trips_revision_update'], ['TRIGGER', 'memberships_revision_insert'],
    ['TRIGGER', 'memberships_revision_delete'], ['TRIGGER', 'memberships_revision_update']]) await context.test(name, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const file of (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
    sqlite.exec(kind === 'COLUMN' ? 'DROP TRIGGER trips_revision_update; DROP TRIGGER memberships_revision_insert; DROP TRIGGER memberships_revision_delete; DROP TRIGGER memberships_revision_update; DROP TRIGGER calculation_reviews_stale; ALTER TABLE trips DROP COLUMN revision' : `DROP TRIGGER ${name}`);
    const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});
test('R11: a database at 0014 without the membership no-op guard cannot report ready', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 14).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('R06: a database without the receipt operation claims (0016) cannot report ready', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 15).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('R07: a database at 0016 without the receipt job columns and resume index (0017) cannot report ready', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 16).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('N05: a database at 0017 without the receipt-ready preference column (0018) cannot report ready', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= 17).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  const response = await GET(); assert.equal(response.status, 503); assert.deepEqual(await response.json(), { status: 'unavailable' });
});
test('R07: readiness requires the 0017 resume index on its own', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const file of (await readdir(new URL('../drizzle/', import.meta.url))).filter(file => file.endsWith('.sql')).sort()) sqlite.exec(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
  assert.equal((await GET()).status, 200);
  sqlite.exec('DROP INDEX receipt_operations_resume_idx');
  assert.equal((await GET()).status, 503);
});

test('0020: readiness requires upload fencing, a cursor row and R2 list capability', async () => {
  sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
  for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) {
    if (name.startsWith('0020_')) assert.equal((await GET()).status, 503);
    sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
  }
  assert.equal((await GET()).status, 200);
  supportsInventory = false;
  try { assert.equal((await GET()).status, 503); } finally { supportsInventory = true; }
  for (const change of ['DELETE FROM receipt_inventory', 'DROP INDEX receipt_upload_leases_due_idx',
    'DROP TABLE receipt_upload_retirements', 'DROP TRIGGER receipt_upload_start', 'DROP TRIGGER receipt_upload_finish',
    'DROP TRIGGER receipt_upload_retire', 'DROP TRIGGER receipt_upload_no_reuse']) {
    sqlite.exec('BEGIN; ' + change);
    assert.equal((await GET()).status, 503, change);
    sqlite.exec('ROLLBACK');
  }
});

test('0022, 0024 and 0025: receipt replay and affected-traveller approval storage must be ready', async context => {
  for (const [limit, missing] of [[21, 'receipt replay'], [23, 'calculation consent'], [24, 'calculation review retention']] as const) {
    await context.test(missing, async () => {
      sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
      for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql') && Number(name.slice(0, 4)) <= limit).sort()) {
        sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
      }
      const response = await GET();
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { status: 'unavailable' });
    });
  }
});

test('0022, 0024 and 0025: readiness detects incomplete required storage even if later migrations exist', async context => {
  for (const change of ['DROP INDEX receipt_upload_attempts_expiry_idx', 'DROP TABLE receipt_upload_attempts', 'DROP TABLE calculation_approvals',
    'DROP INDEX calculation_reviews_expiry_idx; ALTER TABLE calculation_approvals DROP COLUMN approved_at',
    'DROP INDEX calculation_reviews_expiry_idx', 'DROP TRIGGER calculation_reviews_stale', 'DROP TRIGGER calculation_reviews_delete']) await context.test(change, async () => {
    sqlite = new DatabaseSync(':memory:'); receiptBinding = true;
    for (const name of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) {
      sqlite.exec(await readFile(new URL('../drizzle/' + name, import.meta.url), 'utf8'));
    }
    sqlite.exec(change);
    const response = await GET();
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { status: 'unavailable' });
  });
});
