import test from 'node:test';
import assert from 'node:assert/strict';
import { preparePrivateSetup, privatePair, matchPrivateSetup } from '../lib/private-setup';
import { hashPassword, performAuthAction } from '../lib/auth';
import { claimOperation, interruptedOperations, OPERATION_LEASE_MS } from '../lib/receipt-operations';
import { storage } from './helpers/sqlite-d1';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

const ids = ['op-owner', 'other'];
const post = (body: unknown) => ({ method: 'POST', body: JSON.stringify(body) });
const password = 'private test password';
const email = 'op-owner@example.test';

test('private pair rejects missing, malformed, duplicate, wildcard and extended membership', () => {
  for (const raw of [undefined, '', 'not json', 'null', '[]', '["a"]', '["a",1]', '["a","a"]',
    '["a","*"]', '["a"," "]', '["a","deleted:b"]', '["a","b","c"]']) assert.equal(privatePair(raw), null);
  assert.deepEqual(privatePair(JSON.stringify(ids)), ids);
});

test('setup needs the original account, code, verified mapping and live approval window', async () => {
  const { grant, code } = await preparePrivateSetup(ids[0], email);
  const allow = (id: string) => ids.includes(id);
  const raw = JSON.stringify([grant]);
  assert.equal(await matchPrivateSetup(undefined, email, code, allow), null);
  assert.equal(await matchPrivateSetup(raw, email, code, () => false), null);
  assert.equal(await matchPrivateSetup(raw, 'wrong@example.test', code, allow), null);
  for (const entry of [{ ...grant, expires: Date.now() - 1 }, { ...grant, id: ids[1] }, { ...grant, expires: grant.expires - 100 }]) {
    assert.equal(await matchPrivateSetup(JSON.stringify([entry]), email, code, allow), null);
  }
});

test('private setup preserves both existing accounts and trips, and rejects registration, replay and a third user', async () => {
  const first = await preparePrivateSetup(ids[0], email);
  const second = await preparePrivateSetup(ids[1], 'other@example.test');
  const f = await createReceiptOperationWorker({ bindings: { TRIPTAB_PRIVATE_ACCOUNT_IDS: JSON.stringify(ids),
    TRIPTAB_PRIVATE_SETUP: JSON.stringify([first.grant, second.grant]) } });
  try {
    await f.createAccount({ id: 'other', name: 'Other', email: 'other@example.test' });
    await f.database.prepare('INSERT INTO memberships(trip_id,user_id,member_id) VALUES(?,?,?)')
      .bind(f.tripId, 'other', 'bob').run();
    const outsider = await f.createAccount({ id: 'third', name: 'Third', email: 'third@example.test', session: true });
    const third = await hashPassword(password);
    await f.database.prepare('INSERT INTO auth_credentials(user_id,email,password_hash,password_salt,iterations,created_at) VALUES(?,?,?,?,?,?)')
      .bind('third', 'third@example.test', third.hash, third.salt, third.iterations, new Date().toISOString()).run();
    const auth = (details: unknown) => f.requestAs({}, '/api/auth', post(details));
    const before = await f.tripRow();
    for (const path of ['/api/auth', '/api/profile', '/api/ledger', '/api/receipt?id=' + f.receiptId, '/api/receipt/ai-status']) {
      assert.equal((await f.requestAs(outsider, path)).status, 401, path);
    }
    assert.equal((await auth({ action: 'register', email: 'new@example.test', password })).status, 403);
    assert.equal((await auth({ action: 'login', email: 'third@example.test', password })).status, 401);
    assert.equal((await f.requestAs(outsider, '/api/auth', post({ action: 'set_password', password, currentPassword: password }))).status, 401);
    const setup = { action: 'first_password', email, password, code: first.code };
    assert.equal((await auth({ ...setup, code: second.code })).status, 403);
    const race = await Promise.all([auth(setup), auth(setup)]);
    assert.deepEqual(race.map(r => r.status).sort(), [200, 403]);
    assert.equal(race.find(r => !r.ok)!.headers.has('set-cookie'), false);
    const accepted = race.find(r => r.ok)!;
    const result = await accepted.json() as { profile: { id: string }; emailVerified: boolean };
    assert.equal(result.profile.id, f.owner.id);
    assert.equal(result.emailVerified, false);
    const cookie = accepted.headers.get('set-cookie')!.split(';')[0];
    assert.equal((await f.requestAs({}, '/api/receipt?id=' + f.receiptId, { headers: { cookie } })).status, 200);
    assert.equal((await f.request('/api/ledger')).status, 401, 'old session was revoked');
    assert.equal((await auth({ ...setup, password: 'different password' })).status, 403);
    const login = await auth({ action: 'login', email, password });
    assert.equal(login.status, 200);
    const otherPassword = 'separate test password';
    const otherEmail = 'other@example.test';
    const other = await auth({ ...setup, code: second.code, email: otherEmail, password: otherPassword });
    assert.equal(other.status, 200);
    assert.equal((await other.json() as { profile: { id: string } }).profile.id, 'other');
    const otherLogin = await auth({ action: 'login', email: otherEmail, password: otherPassword });
    assert.equal(otherLogin.status, 200);
    assert.equal((await otherLogin.clone().json() as { profile: { id: string } }).profile.id, ids[1]);
    assert.equal((await login.clone().json() as { profile: { id: string } }).profile.id, ids[0]);
    for (const response of [login, otherLogin]) {
      const browser = { headers: { cookie: response.headers.get('set-cookie')!.split(';')[0] } };
      const ledger = await f.requestAs({}, '/api/ledger', browser);
      assert.equal(ledger.status, 200);
      const { data } = await ledger.json() as { data: { trips: { id: string }[] } };
      assert.deepEqual(data.trips.map(trip => trip.id), [f.tripId]);
    }
    assert.deepEqual(await f.tripRow(), before);
    const history = await f.database.prepare('SELECT * FROM account_activity_events').all();
    for (const value of [password, first.code, second.code, first.grant.digest]) assert(!JSON.stringify(history).includes(value));
  } finally { await f.dispose(); }
});

test('a profile change or credential collision cannot reassign an existing account during setup', async () => {
  const database = await storage();
  const { grant, code } = await preparePrivateSetup(ids[0], email);
  const request = new Request('https://example.test/api/auth');
  const options = { privateSetup: JSON.stringify([grant]), allowAccount: (id: string) => ids.includes(id) };
  const setup = () => performAuthAction(request, { action: 'first_password', password, code, email }, database.asD1(), options);
  const now = new Date().toISOString();
  for (const id of ids) database.sqlite.prepare('INSERT INTO profiles(id,email,display_name,created_at) VALUES(?,?,?,?)').run(id, email, id, now);
  database.beforeBatch = statements => {
    if (statements.some(s => s.sql.includes('INSERT INTO auth_credentials'))) {
      database.sqlite.prepare("UPDATE profiles SET email='changed@example.test' WHERE id=?").run(ids[0]);
    }
  };
  await assert.rejects(setup(), /Setup is unavailable/);
  database.beforeBatch = undefined;
  database.sqlite.prepare('UPDATE profiles SET email=? WHERE id=?').run(email, ids[0]);
  database.sqlite.prepare('INSERT INTO auth_credentials(user_id,email,password_hash,password_salt,iterations,created_at) VALUES(?,?,?,?,1,?)')
    .run(ids[1], email, 'hash', 'salt', now);
  await assert.rejects(setup(), /Setup is unavailable/);
  assert.equal(database.sqlite.prepare('SELECT * FROM auth_sessions').get(), undefined);
  assert.equal(database.sqlite.prepare('SELECT * FROM account_activity_events').get(), undefined);
});

test('foreign jobs do not consume the private pair\'s receipt resume batch', async () => {
  const database = await storage();
  try {
    const now = Date.now();
    for (const [index, user] of ['excluded', 'excluded', 'excluded', ids[0], ids[1]].entries()) {
      const claim = await claimOperation(database.asD1(),
        { tripId: 'synthetic-trip', draftId: 'draft-' + index, draftHash: 'revision' }, user,
        { now: now - OPERATION_LEASE_MS - 100 + index, grant: { kind: 'session', ref: 'synthetic-session' } });
      assert.equal(claim.owned, true);
    }
    const unscoped = await interruptedOperations(database.asD1(), now, 3);
    assert.deepEqual(unscoped.map(job => job.userId), ['excluded', 'excluded', 'excluded']);
    const scoped = await interruptedOperations(database.asD1(), now, 3, [ids[0], ids[1]]);
    assert.deepEqual(scoped.map(job => job.userId), ids);
  } finally { database.sqlite.close(); }
});
