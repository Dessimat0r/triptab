import { transpileWithSharedImports } from './helpers/transpile';
import assert from 'node:assert/strict';
import { reserveReceipt } from '../lib/receipt-lifecycle';
import { readFile, readdir } from 'node:fs/promises';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import test from 'node:test';
import { ModuleKind, ScriptTarget } from 'typescript';

class SQLiteStatement {
  private values: SQLInputValue[] = [];
  constructor(private readonly sqlite: DatabaseSync, readonly sql: string) {}
  bind(...values: SQLInputValue[]) { this.values = values; return this; }
  async first<T>() { return (this.sqlite.prepare(this.sql).get(...this.values) || null) as T | null; }
  async all<T>() { return { results: this.sqlite.prepare(this.sql).all(...this.values) as T[] }; }
  runSync() {
    const statement = this.sqlite.prepare(this.sql);
    const results = statement.columns().length ? statement.all(...this.values) : (statement.run(...this.values), []);
    return { results, meta: { changes: Number(this.sqlite.prepare('SELECT changes() AS count').get()!.count) } };
  }
  async run() { return this.runSync(); }
}
class SQLiteD1 {
  readonly sqlite = new DatabaseSync(':memory:');
  private pending: Promise<unknown> = Promise.resolve();
  prepare(sql: string) { return new SQLiteStatement(this.sqlite, sql); }
  batch(statements: D1PreparedStatement[]) {
    const operation = this.pending.then(() => {
      this.sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => (statement as unknown as SQLiteStatement).runSync());
        this.sqlite.exec('COMMIT'); return results;
      } catch (error) { this.sqlite.exec('ROLLBACK'); throw error; }
    });
    this.pending = operation.catch(() => {});
    return operation;
  }
  asD1() { return this as unknown as D1Database; }
}
async function storage() {
  const database = new SQLiteD1();
  for (const file of (await readdir(new URL('../drizzle/', import.meta.url))).filter(name => name.endsWith('.sql')).sort()) {
    database.sqlite.exec(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
  }
  database.sqlite.prepare('INSERT INTO trips (id,owner,data) VALUES (?,?,?)')
    .run('quiet-holiday', 'absent-owner', JSON.stringify({ expenses: [{ receiptId: 'attached-image' }], drafts: [] }));
  return database;
}
function image(database: SQLiteD1, id: string, state = 'active', createdAt = '2026-10-01T00:00:00Z') {
  database.sqlite.prepare('INSERT INTO receipts (id,owner,trip_id,state,created_at,content_type,size_bytes,sha256) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, 'absent-owner', 'quiet-holiday', state, createdAt, 'image/jpeg', 100, 'a'.repeat(64));
}
function dataUrl(source: string) { return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64'); }
function compile(source: string) { return transpileWithSharedImports(source, { compilerOptions: { target: ScriptTarget.ES2022, module: ModuleKind.ESNext } }).outputText; }
const boundary: { requests: number; connectors: number; resumes?: number; resumeTimes?: number[]; failResume?: boolean } = { requests: 0, connectors: 0 };
Object.defineProperty(globalThis, Symbol.for('triptab.scheduler-test'), { value: boundary, configurable: true });
const handlerUrl = dataUrl("export default {fetch(){globalThis[Symbol.for('triptab.scheduler-test')].requests++;return new Response('TripTab');}};");
const contextUrl = dataUrl("export function runWithConnectorBinding(binding,run){globalThis[Symbol.for('triptab.scheduler-test')].connectors++;return run();}");
const workerSource = compile(await readFile(new URL('../build/sites-worker.ts', import.meta.url), 'utf8'))
  .replace('"vinext/server/fetch-handler"', JSON.stringify(handlerUrl))
  .replace('"../lib/connector-context"', JSON.stringify(contextUrl))
  .replace('"../lib/receipt-lifecycle"', JSON.stringify(new URL('../lib/receipt-lifecycle.ts', import.meta.url).href))
  .replace("'../lib/calculation-review-retention'", JSON.stringify(new URL('../lib/calculation-review-retention.ts', import.meta.url).href))
  .replace("'../lib/trip-lifecycle'", JSON.stringify(new URL('../lib/trip-lifecycle.ts', import.meta.url).href))
  .replace("'../lib/notifications'", JSON.stringify(dataUrl('export const flushNotificationDigests=async()=>0;')))
  // R07: the receipt resume runner has its own Miniflare tests (receipt-background.test.ts); here, record its dispatch.
  .replace('"../lib/receipt-background"', JSON.stringify(dataUrl("export const runReceiptOperationTick=async(env,options)=>{const b=globalThis[Symbol.for('triptab.scheduler-test')];b.resumes=(b.resumes||0)+1;b.resumeTimes=[...(b.resumeTimes||[]),options.now];if(b.failResume)throw new Error('db error: secret-resource-id');return {resumed:0,skipped:0,stored:0,failed:0};};")))
  .replaceAll('import.meta.env.DEV', 'false');
const worker = (await import(dataUrl(workerSource)) as { default: {
  scheduled(controller: ScheduledController, env: unknown, ctx: unknown): Promise<void>;
} }).default;

test('N05: the pinned Worker configuration explicitly enables browser disconnect signals', async () => {
  const config = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  const flags = config.match(/compatibility_flags:\s*\[([^\]]+)\]/)?.[1] ?? '';
  assert.match(flags, /["']enable_request_signal["']/, 'the pinned pre-2026-11-17 date does not enable request.signal by default');
  assert.match(flags, /["']nodejs_compat["']/);
});
const scheduledTime = Date.parse('2026-10-04T13:00:00Z');
function dispatch(env: unknown) {
  const pending: Promise<unknown>[] = [];
  const returned = worker.scheduled({ cron: '*/15 * * * *', scheduledTime, noRetry() {} } as ScheduledController, env, {
    waitUntil(task: Promise<unknown>) { pending.push(task); },
  });
  assert.equal(pending.length, 1, 'the actual Worker registers its cleanup lifetime with waitUntil');
  assert.equal(returned, pending[0], 'Cron observes the same cleanup failure directly from the handler');
  return returned;
}

test('scheduled Worker cleans a quiet holiday in bounded audited runs without participant or connector requests', async () => {
  const database = await storage();
  for (let index = 0; index < 21; index++) image(database, `old-image-${String(index).padStart(2, '0')}`);
  image(database, 'attached-image');
  image(database, 'recent-image', 'active', '2026-10-03T13:01:00Z');
  image(database, 'pending-image', 'pending');
  const removed: string[] = [];
  const env = { DB: database.asD1(), RECEIPTS: { async delete(key: string) { removed.push(key); } } };
  await dispatch(env);
  assert.equal(removed.length, 20, 'each scheduled invocation uses the system helper’s bounded default');
  const first = database.sqlite.prepare('SELECT * FROM activity_events ORDER BY sequence').all();
  assert.equal(first.length, 40);
  assert.ok(first.every(event => event.actor_id === 'system' && event.actor_name === 'TripTab' && event.source === 'system' && event.entity_type === 'receipt'));
  assert.equal(first.filter(event => event.action === 'update').length, 20);
  assert.equal(first.filter(event => event.action === 'delete').length, 20);
  assert.ok(first.filter(event => event.action === 'delete').every(event => JSON.parse(String(event.before_data)).deletionReason === 'orphan-expired'));
  await dispatch(env);
  assert.equal(removed.length, 21);
  assert.equal(database.sqlite.prepare('SELECT COUNT(*) AS count FROM activity_events').get()!.count, 42);
  assert.deepEqual(database.sqlite.prepare('SELECT id FROM receipts ORDER BY id').all().map(row => row.id), ['attached-image', 'pending-image', 'recent-image']);
  await dispatch(env);
  assert.equal(removed.length, 21, 'repeated runs do not repeat completed deletes');
  assert.equal(database.sqlite.prepare('SELECT COUNT(*) AS count FROM activity_events').get()!.count, 42);
  assert.equal(boundary.requests, 0);
  assert.equal(boundary.connectors, 0);
});

test('partial object deletion failure is reported safely and a later scheduled run completes the retained intent once', async () => {
  const database = await storage();
  image(database, 'retry-image');
  let fail = true;
  const env = { DB: database.asD1(), RECEIPTS: { async delete() { if (fail) throw new Error('PRIVATE_BUCKET/private-receipt-key'); } } };
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  try {
    console.warn = (...values: unknown[]) => { warnings.push(values); };
    await assert.rejects(dispatch(env), error => error instanceof Error && error.message === 'TripTab scheduled receipt cleanup did not complete.');
    assert.deepEqual(warnings, [['TripTab scheduled receipt cleanup did not complete.']]);
    assert.doesNotMatch(JSON.stringify(warnings), /PRIVATE_BUCKET|private-receipt-key|retry-image/);
    assert.equal(database.sqlite.prepare('SELECT state FROM receipts WHERE id=?').get('retry-image')!.state, 'deleting');
    assert.equal(database.sqlite.prepare('SELECT COUNT(*) AS count FROM activity_events').get()!.count, 1);
    fail = false;
    await dispatch(env);
    const events = database.sqlite.prepare('SELECT action,before_data FROM activity_events ORDER BY sequence').all();
    assert.deepEqual(events.map(event => event.action), ['update', 'delete']);
    assert.equal(JSON.parse(String(events[1].before_data)).deletionReason, 'orphan-expired');
    assert.equal(database.sqlite.prepare('SELECT COUNT(*) AS count FROM receipts WHERE id=?').get('retry-image')!.count, 0);
    await dispatch(env);
    assert.equal(database.sqlite.prepare('SELECT COUNT(*) AS count FROM activity_events').get()!.count, 2);
  } finally { console.warn = originalWarn; }
});

test('scheduled database failures and missing bindings expose a generic failure without resource values', async () => {
  const warnings: unknown[][] = [];
  const originalWarn = console.warn;
  try {
    console.warn = (...values: unknown[]) => { warnings.push(values); };
    for (const env of [{}, { DB: { prepare() { throw new Error('PRIVATE_DATABASE_ID and financial contents'); } }, RECEIPTS: { delete() {} } }]) {
      await assert.rejects(dispatch(env), error => error instanceof Error && error.message === 'TripTab scheduled receipt cleanup did not complete.');
    }
    assert.equal(warnings.length, 2);
    assert.ok(warnings.every(values => values.length === 1 && values[0] === 'TripTab scheduled receipt cleanup did not complete.'));
    assert.doesNotMatch(JSON.stringify(warnings), /PRIVATE_DATABASE_ID|financial contents/);
  } finally { console.warn = originalWarn; }
});

test('portable and managed Worker configurations retain a real 15-minute UTC Cron declaration and the per-minute receipt resume for build and preview', async () => {
  const source = await readFile(new URL('../vite.config.ts', import.meta.url), 'utf8');
  const pluginUrl = dataUrl('export default ()=>({name:"vinext-fixture"}); export function sites(options){return {name:"sites-fixture",options};} export function connectorPreview(){return {name:"connector-fixture"};}');
  const viteUrl = dataUrl('export const defineConfig=config=>config;');
  const cloudflareUrl = dataUrl('export function cloudflare(options){return {name:"cloudflare-fixture",options};}');
  const hostingUrl = dataUrl('export default {d1:"DB",r2:"RECEIPTS"};');
  const flags = ['TRIPTAB_BUNDLE_INVENTORY_DIR', 'RECEIPT_AI_OWNER_EMAIL', 'CLOUDFLARE_CF_FETCH_ENABLED', 'WRANGLER_SEND_METRICS', 'WRANGLER_WRITE_LOGS', 'WRANGLER_LOG_PATH', 'WRANGLER_REGISTRY_PATH', 'MINIFLARE_REGISTRY_PATH'];
  const previous = flags.map(name => [name, process.env[name]] as const);
  try {
    delete process.env.TRIPTAB_BUNDLE_INVENTORY_DIR;
    for (const profile of ['portable', 'managed-linux']) {
      const profileUrl = dataUrl(`export const readExecutionProfile=()=>${JSON.stringify(profile)};`);
      const compiled = compile(source)
        .replace('"vinext"', JSON.stringify(pluginUrl)).replace('"vite"', JSON.stringify(viteUrl))
        .replace('"./.openai/hosting.json"', JSON.stringify(hostingUrl))
        .replace('"./scripts/execution-profile.mjs"', JSON.stringify(profileUrl))
        .replace('"./build/sites-vite-plugin"', JSON.stringify(pluginUrl))
        .replace('"./build/dependency-inventory"', JSON.stringify(new URL('../build/dependency-inventory.ts', import.meta.url).href))
        .replace('"./build/connector-preview-plugin.mjs"', JSON.stringify(pluginUrl))
        .replace('"@cloudflare/vite-plugin"', JSON.stringify(cloudflareUrl));
      for (const email of [undefined, '', 'not-an-email']) {
        if (email === undefined) delete process.env.RECEIPT_AI_OWNER_EMAIL; else process.env.RECEIPT_AI_OWNER_EMAIL = email;
        await assert.rejects(import(dataUrl(compiled + `\n// invalid ${profile}:${String(email)}`)), /Set RECEIPT_AI_OWNER_EMAIL/);
      }
      process.env.RECEIPT_AI_OWNER_EMAIL = ' CI-OWNER@EXAMPLE.INVALID ';
      const configure = (await import(dataUrl(compiled)) as { default: (context: { command: string }) => Promise<{ plugins: { name: string; options?: { config?: Record<string, unknown> } }[] }> }).default;
      for (const command of ['serve', 'build']) {
        const configured = await configure({ command });
        assert.ok(!configured.plugins.some(plugin => plugin.name === 'triptab-dependency-inventory'));
        const config = configured.plugins.find(plugin => plugin.name === 'cloudflare-fixture')!.options!.config!;
        assert.deepEqual(config.triggers, { crons: ['*/15 * * * *', '* * * * *'] });
        assert.equal(config.main, './build/sites-worker.ts');
        assert.deepEqual(config.vars, { RECEIPT_AI_OWNER_EMAIL: 'ci-owner@example.invalid' });
        assert.deepEqual(config.d1_databases, [{ binding: 'DB', database_name: 'site-creator-d1', database_id: '00000000-0000-4000-8000-000000000000' }]);
        assert.deepEqual(config.r2_buckets, [{ binding: 'RECEIPTS', bucket_name: 'site-creator-r2' }]);
        assert.equal(Boolean(config.services), command === 'serve');
      }
      process.env.TRIPTAB_BUNDLE_INVENTORY_DIR = '/unused-fixture-output';
      try {
        const configured = await configure({ command: 'build' });
        assert.ok(configured.plugins.some(plugin => plugin.name === 'triptab-dependency-inventory'));
        assert.deepEqual(configured.plugins.find(plugin => plugin.name === 'cloudflare-fixture')!.options!.config!.triggers, { crons: ['*/15 * * * *', '* * * * *'] });
      } finally { delete process.env.TRIPTAB_BUNDLE_INVENTORY_DIR; }
    }
  } finally {
    for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  }
});

test('R07: the per-minute trigger only resumes interrupted receipt readings; maintenance runs also resume them', async () => {
  const database = await storage();
  image(database, 'old-image-a');
  const removed: string[] = [];
  const env = { DB: database.asD1(), RECEIPTS: { async delete(key: string) { removed.push(key); } } };
  boundary.resumes = 0; boundary.resumeTimes = []; boundary.failResume = false;
  const pending: Promise<unknown>[] = [];
  const returned = worker.scheduled({ cron: '* * * * *', scheduledTime, noRetry() {} } as ScheduledController, env, { waitUntil(task: Promise<unknown>) { pending.push(task); } });
  assert.equal(pending.length, 1); assert.equal(returned, pending[0]);
  await returned;
  assert.equal(boundary.resumes, 1);
  assert.deepEqual(boundary.resumeTimes, [scheduledTime]);
  assert.equal(removed.length, 0, 'the per-minute trigger does no receipt cleanup');
  await dispatch(env);
  assert.equal(boundary.resumes, 2, 'the 15-minute maintenance also resumes readings');
  assert.equal(removed.length, 1);
  // A resume failure fails the invocation without forwarding resource values.
  boundary.failResume = true;
  const warn = console.warn; const warnings: unknown[] = []; console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    await assert.rejects(worker.scheduled({ cron: '* * * * *', scheduledTime, noRetry() {} } as ScheduledController, env, { waitUntil() {} }),
      (error: Error) => !error.message.includes('secret-resource-id'));
    await assert.rejects(dispatch(env), (error: Error) => !error.message.includes('secret-resource-id'));
  } finally { console.warn = warn; boundary.failResume = false; }
  assert(!JSON.stringify(warnings).includes('secret-resource-id'));
});

test('the Worker entry exports only handlers and its default handler object (workerd refuses other named exports)', async () => {
  const source = await readFile(new URL('../build/sites-worker.ts', import.meta.url), 'utf8');
  const named = [...source.matchAll(/^export\s+(?:const|let|var|class|async\s+function|function)\s+(\w+)/gm)].map(match => match[1]);
  // secureResponse is a plain function export the runtime accepts as a (never invoked) handler shape; constants are not.
  assert.deepEqual(named.filter(name => !/^[a-z]/.test(name) || /^[A-Z_]+$/.test(name)), []);
  assert(!/^export\s+const\s+[A-Z_]+\s*=/m.test(source), 'no exported constants');
});

test('quarter-hour worker releases abandoned quota and revisits a late upload without an uploader', async () => {
  const database = await storage(), id = crypto.randomUUID();
  const db = database.asD1(), key = 'absent-owner/' + id;
  await reserveReceipt(db, 'absent-owner', 'quiet-holiday', id);
  database.sqlite.exec("UPDATE receipt_upload_leases SET until='2000-01-01T00:00:00.000Z'");
  const objects = new Set<string>();
  const env = { DB: db, RECEIPTS: {
    async list() { return { objects: [...objects].map(key => ({ key })), truncated: false }; },
    async delete(keys: string[]) { for (const path of keys) objects.delete(path); },
  } };
  await dispatch(env);
  assert.equal(database.sqlite.prepare('SELECT id FROM receipts WHERE id=?').get(id), undefined);
  objects.add(key);
  await dispatch(env);
  assert.equal(objects.size, 0);
  assert.equal(database.sqlite.prepare("SELECT COUNT(*) n FROM activity_events WHERE entity_id=? AND action='delete'").get(id)?.n, 1);
});


test('quarter-hour Worker erases expired proposal bytes in bounded batches without discarding other approvals', async () => {
  const database = await storage();
  const insert = database.sqlite.prepare(`INSERT INTO calculation_approvals(trip_id,trip_revision,expense_id,proposal,member_id,account_id,approved_at,review_data)
    VALUES('quiet-holiday',0,'meal',?,'member','owner',?,?)`);
  const expired = new Date(scheduledTime - 24 * 60 * 60 * 1000).toISOString();
  const fresh = new Date(scheduledTime - 1000).toISOString();
  for (let i = 0; i < 101; i++) insert.run(`expired-${i}`, expired, '{"private":"synthetic"}');
  insert.run('fresh', fresh, '{"private":"different"}');
  insert.run('completed', expired, null);
  const count = () => database.sqlite.prepare('SELECT COUNT(*) n FROM calculation_approvals WHERE review_data IS NOT NULL').get()!.n;
  const env = { DB: database.asD1(), RECEIPTS: { async delete() {} } };
  await dispatch(env);
  assert.equal(count(), 2);
  await dispatch(env);
  assert.equal(count(), 1);
  assert.equal(database.sqlite.prepare("SELECT review_data FROM calculation_approvals WHERE proposal='fresh'").get()!.review_data, '{"private":"different"}');
  assert.equal(database.sqlite.prepare('SELECT COUNT(*) n FROM calculation_approvals').get()!.n, 103);
});


test('a proposal cleanup failure retries without withholding existing bill/photo purges or receipt resumption', async () => {
  const database = await storage();
  database.sqlite.prepare('INSERT INTO trips(id,owner,data) VALUES(?,?,?)').run('expired-bill','deleted:absent-owner',
    JSON.stringify({ kind: 'bill', expenses: [], drafts: [], deletion: { at: '2026-08-01T00:00:00.000Z' } }));
  database.sqlite.prepare(`INSERT INTO receipts(id,owner,trip_id,state,created_at,content_type,size_bytes,sha256) VALUES(?,?,?,?,?,?,?,?)`)
    .run('deleted-bill-image', 'absent-owner', 'expired-bill', '2026-08-01T00:00:00.000Z', 'active', 'image/jpeg', 100, 'a'.repeat(64));
  database.sqlite.prepare(`INSERT INTO calculation_approvals(trip_id,trip_revision,expense_id,proposal,member_id,account_id,approved_at,review_data)
    VALUES('quiet-holiday',0,'meal','expired','member','owner','2000-01-01T00:00:00.000Z','{}')`).run();
  const originalPrepare = database.prepare.bind(database);
  let fail = true;
  database.prepare = sql => {
    if (fail && sql.startsWith('UPDATE calculation_approvals SET review_data')) throw new Error('PRIVATE_PROPOSAL');
    return originalPrepare(sql);
  };
  const deleted: string[] = [];
  const env = { DB: database.asD1(), RECEIPTS: { async delete(key: string) { deleted.push(key); } } };
  boundary.resumes = 0;
  const originalWarn = console.warn, warnings: unknown[][] = [];
  console.warn = (...values: unknown[]) => { warnings.push(values); };
  try {
    await assert.rejects(dispatch(env), /TripTab scheduled receipt cleanup did not complete/);
    assert.equal(database.sqlite.prepare("SELECT id FROM trips WHERE id='expired-bill'").get(), undefined);
    assert.equal(database.sqlite.prepare("SELECT id FROM receipts WHERE id='deleted-bill-image'").get(), undefined);
    assert.ok(deleted.some(key => key.includes('deleted-bill-image')));
    assert.equal(boundary.resumes, 1);
    assert.equal(database.sqlite.prepare("SELECT review_data FROM calculation_approvals WHERE proposal='expired'").get()!.review_data, '{}');
    assert.doesNotMatch(JSON.stringify(warnings), /PRIVATE_PROPOSAL/);
    fail = false;
    await dispatch(env);
    assert.equal(database.sqlite.prepare("SELECT review_data FROM calculation_approvals WHERE proposal='expired'").get()!.review_data, null);
    assert.equal(boundary.resumes, 2);
  } finally { console.warn = originalWarn; }
});
