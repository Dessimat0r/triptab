import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test, { type TestContext } from 'node:test';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';
import { unstable_splitSqlQuery } from 'wrangler';

const pair = JSON.stringify([['subject-a', 'alice'], ['subject-b', 'bob']]);
const old = '2020-01-01T00:00:00.000Z';
const later = '2020-02-01T00:00:00.000Z';

// No fixture policy override. Only Dispatch's input and the push service are
// simulated. The scheduler function and inbox route share isolated D1 state.
async function setup(t: TestContext, configuration: string | undefined) {
  const bundle = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      import { GET } from './app/api/notifications/route';
      import { flushNotificationDigests, notifyReceiptReady } from './lib/notifications';
      export default { async fetch(request, env) {
        if (new URL(request.url).pathname === '/__test/flush')
          return Response.json(await flushNotificationDigests(env.DB));
        if (new URL(request.url).pathname === '/__test/ready')
          return Response.json(await notifyReceiptReady({ userId: 'excluded', tripId: 'excluded-0', operationKey: 'saved' }));
        return GET(request);
      } };` },
    bundle: true, format: 'esm', write: false, external: ['cloudflare:workers'],
  });
  const pushes: string[] = [];
  const key = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const worker = new Miniflare({
    modules: true, script: bundle.outputFiles[0].text, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'],
    d1Databases: ['DB'], d1Persist: false, r2Buckets: ['RECEIPTS'], r2Persist: false,
    bindings: {
      ...(configuration === undefined ? {} : { TRIPTAB_PRIVATE_ACCOUNTS: configuration }),
      VAPID_PUBLIC_KEY: 'a'.repeat(87), VAPID_PRIVATE_KEY: JSON.stringify(await crypto.subtle.exportKey('jwk', key.privateKey)),
    },
    outboundService(request: {url:string}) {
      pushes.push(request.url);
      return new Response(null, { status: 201 });
    },
  });
  t.after(() => worker.dispose());
  const db = await worker.getD1Database('DB');
  for (const name of (await readdir('drizzle')).filter(file => file.endsWith('.sql')).sort()) {
    const sql = await readFile('drizzle/' + name, 'utf8');
    await db.batch(unstable_splitSqlQuery(sql).map(statement => db.prepare(statement)));
  }
  for (const [subject, user] of [['subject-a', 'alice'], ['subject-b', 'bob'], ['subject-c', 'excluded']]) {
    await db.batch([
      db.prepare('INSERT INTO profiles(id,email,display_name,created_at) VALUES(?,?,?,?)').bind(user, user + '@example.test', user, old),
      db.prepare('INSERT INTO auth_links(oai_user_id,user_id,created_at) VALUES(?,?,?)').bind(subject, user, old),
      db.prepare("INSERT INTO notification_preferences(user_id,scope,delivery,reminders,receipt_ready) VALUES(?,?,'daily',?,?)")
        .bind(user, user === 'bob' ? 'involved' : 'all', Number(user === 'bob'), Number(user === 'alice')),
      db.prepare('INSERT INTO push_subscriptions(endpoint,user_id,created_at,generation) VALUES(?,?,?,1)').bind(endpoint(user), user, old),
    ]);
  }
  const seed = async (user: string, count: number, date = later) => {
    await db.batch(Array.from({ length: count }, (_, i) => {
      const trip = user + '-' + i;
      return [
        db.prepare('INSERT INTO trips(id,owner,data) VALUES(?,?,?)').bind(trip, user, JSON.stringify({ name: trip })),
        db.prepare('INSERT INTO notification_digests(user_id,trip_id,updates,created_at) VALUES(?,?,3,?)').bind(user, trip, date),
      ];
    }).flat());
  };
  const flush = async () => (await worker.dispatchFetch('https://private.test/__test/flush')).json();
  const inbox = (subject: string) => worker.dispatchFetch('https://private.test/api/notifications', {
    headers: { 'oai-authenticated-user-id': subject },
  });
  const rows = async (query: string) => (await db.prepare(query).all()).results;
  const excludedReceipt = async () => {
    await db.prepare("UPDATE notification_preferences SET receipt_ready=1,delivery='immediate' WHERE user_id='excluded'").run();
    await db.prepare(`INSERT INTO receipt_operations(operation_key,user_id,trip_id,draft_id,kind,status,attempt_id,lease_until,created_at,updated_at)
      VALUES('saved','excluded','excluded-0','draft','scan','stored','attempt',0,1,1)`).run();
    return (await worker.dispatchFetch('https://private.test/__test/ready')).json();
  };
  return { seed, flush, inbox, rows, pushes, excludedReceipt };
}
const endpoint = (user: string) => 'https://fcm.googleapis.com/fcm/send/' + user;

test('20 older excluded digests cannot starve either permitted account', async t => {
  const f = await setup(t, pair);
  await f.seed('excluded', 20, old);
  await f.seed('alice', 1);
  await f.seed('bob', 1);
  const excluded = () => f.rows("SELECT * FROM notification_digests WHERE user_id='excluded' ORDER BY trip_id");
  const preferences = () => f.rows('SELECT * FROM notification_preferences ORDER BY user_id');
  const before = await excluded(), settings = await preferences();
  assert.equal(before.length, 20);
  assert.equal(await f.flush(), 2);
  assert.equal(await f.flush(), 0);
  assert.deepEqual(await excluded(), before);
  assert.deepEqual(await preferences(), settings);
  assert.deepEqual(f.pushes.sort(), [endpoint('alice'), endpoint('bob')]);
  for (const [subject, user] of [['subject-a', 'alice'], ['subject-b', 'bob']]) {
    const response = await f.inbox(subject);
    assert.equal(response.status, 200);
    const { notifications } = await response.json() as {notifications: { title: string; body: string }[]};
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].title, 'TripTab daily summary');
    assert.equal(notifications[0].body, '3 updates to ' + user + '-0. Open TripTab to review the activity.');
  }
  assert.equal((await f.inbox('subject-c')).status, 401);
  assert.deepEqual(await f.rows("SELECT * FROM notifications WHERE user_id='excluded'"), []);
});

test('mixed daily batches advance without duplicating summaries or waking excluded devices', async t => {
  const f = await setup(t, pair);
  await f.seed('alice', 13, old);
  await f.seed('excluded', 9, '2020-01-15T00:00:00.000Z');
  await f.seed('bob', 12);
  assert.equal(await f.flush(), 20);
  assert.equal(await f.flush(), 5);
  assert.equal(await f.flush(), 0);
  assert.deepEqual(await f.rows('SELECT user_id, COUNT(DISTINCT body) AS n FROM notifications GROUP BY user_id ORDER BY user_id'),
    [{ user_id: 'alice', n: 13 }, { user_id: 'bob', n: 12 }]);
  assert.deepEqual(await f.rows('SELECT user_id, COUNT(*) AS n FROM notification_digests GROUP BY user_id'), [{ user_id: 'excluded', n: 9 }]);
  assert.deepEqual(f.pushes.sort(), [...Array(13).fill(endpoint('alice')), ...Array(12).fill(endpoint('bob'))]);
});

for (const configuration of [undefined, 'malformed', '[["subject-a","alice"]]']) {
  test('no authentication, inbox delivery or push with private configuration ' + configuration, async t => {
    const f = await setup(t, configuration);
    await f.seed('alice', 1);
    assert.equal((await f.inbox('subject-a')).status, 401);
    assert.equal(await f.flush(), 0);
    assert.deepEqual(await f.rows('SELECT * FROM notifications'), []);
    assert.equal((await f.rows('SELECT * FROM notification_digests')).length, 1);
    assert.deepEqual(f.pushes, []);
  });
}

test('a stored reading cannot notify an excluded account that opted into receipt alerts', async t => {
  const f = await setup(t, pair);
  await f.seed('excluded', 1);
  assert.equal(await f.excludedReceipt(), false);
  assert.deepEqual(await f.rows('SELECT * FROM notifications'), []);
  assert.deepEqual(f.pushes, []);
});
