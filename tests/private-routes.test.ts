import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

// Synthetic Dispatch inputs, real private policy, route handlers, D1 and R2.
// No password or TripTab session is required for any of these requests.
const owner = { provider: { id: 'op-owner' } };
const guest = { provider: { id: 'subject-b' } };
const excluded = { provider: { id: 'third', email: 'guest@example.test' } };
const post = (body: object) => ({ method: 'POST', body: JSON.stringify(body) });
async function setup(t: TestContext) {
  const f = await createReceiptOperationWorker({ bindings: {
    TRIPTAB_PRIVATE_ACCOUNTS: JSON.stringify([['op-owner', 'op-owner'], ['subject-b', 'guest']]),
  } });
  t.after(() => f.dispose());
  await f.createAccount({ id: 'guest', name: 'Bob', email: 'guest@example.test', link: { providerId: guest.provider.id } });
  await f.createAccount({ id: 'third', name: 'Third', email: 'third@example.test' });
  return f;
}

test('private invitation creation and acceptance bind the guest and notify only the owner', async t => {
  const f = await setup(t);
  const create = post({ mode: 'create', tripId: f.tripId, memberId: 'bob' });
  assert.equal((await f.requestAs(excluded, '/api/invite', create)).status, 401);
  assert.equal((await f.requestAs(guest, '/api/invite', create)).ok, false);
  const created = await f.requestAs(owner, '/api/invite', create);
  assert.equal(created.status, 200);
  const token = new URL((await created.json() as { url: string }).url).searchParams.get('invite');
  assert.ok(token);
  const path = '/api/invite?token=' + encodeURIComponent(token);
  assert.equal((await f.requestAs(excluded, path)).status, 401);
  const preview = await f.requestAs(guest, path);
  assert.equal(preview.status, 200);
  const { historySnapshot } = await preview.json() as { historySnapshot: string };
  const accept = post({ mode: 'accept', token, acceptHistory: true, historySnapshot });
  assert.equal((await f.requestAs(excluded, '/api/invite', accept)).status, 401);
  assert.equal((await f.requestAs(guest, '/api/invite', accept)).status, 200);
  assert.equal((await f.database.prepare("SELECT user_id FROM memberships WHERE trip_id=? AND member_id='bob'")
    .bind(f.tripId).first())?.user_id, 'guest');
  await f.waitFor(async () => !!await f.database.prepare("SELECT 1 FROM notifications WHERE user_id='op-owner'").first(), 'join notification');
  assert.equal((await f.requestAs(guest, '/api/invite', accept)).status, 200);
  const inbox = async (who: typeof owner) => {
    const response = await f.requestAs(who, '/api/notifications');
    assert.equal(response.status, 200);
    return (await response.json() as { notifications: unknown[] }).notifications;
  };
  assert.equal((await inbox(owner)).length, 1);
  assert.deepEqual(await inbox(guest), []);
  assert.equal((await f.requestAs(excluded, '/api/notifications')).status, 401);
  assert.equal(await f.database.prepare("SELECT 1 FROM notifications WHERE user_id='third'").first(), null);
});

test('private deletion requires the authorised subject through commit and only targets its own synthetic profile', async t => {
  const f = await setup(t);
  const remove = post({ action: 'delete', confirmation: 'guest@example.test' });
  const active = async () => (await f.database.prepare("SELECT id FROM profiles WHERE deleted_at='' ORDER BY id").all()).results.map(row => row.id);
  for (const who of [{}, excluded, { sessionToken: f.sessionToken }])
    assert.equal((await f.requestAs(who, '/api/account', remove)).status, 401);
  assert.equal((await f.requestAs(owner, '/api/account', remove)).status, 400);
  await f.control('/__test/hooks', { pauseNextCommit: true });
  const pending = f.requestAs(guest, '/api/account', remove);
  await f.waitFor(async () => (await f.control('/__test/hooks')).atCommit, 'deletion commit');
  await f.database.prepare("DELETE FROM auth_links WHERE oai_user_id='subject-b'").run();
  await f.control('/__test/hooks', { proceed: true });
  assert.equal((await pending).status, 409);
  assert.deepEqual(await active(), ['guest', 'op-owner', 'third']);
  assert.equal((await f.requestAs(guest, '/api/account', remove)).status, 401);
  await f.database.prepare("INSERT INTO auth_links(oai_user_id,user_id,created_at) VALUES('subject-b','guest',?)")
    .bind(new Date().toISOString()).run();
  const before = await f.tripRow();
  assert.equal((await f.requestAs(guest, '/api/account', remove)).status, 200);
  assert.deepEqual(await active(), ['op-owner', 'third']);
  assert.deepEqual(await f.tripRow(), before);
  assert.equal((await f.requestAs(guest, '/api/profile')).status, 401);
});

test('reminder delivery requires a permitted recipient even with an active membership', async t => {
  const f = await setup(t);
  const current = await f.readLedger();
  const trip = current.data.trips[0];
  trip.expenses.push({
    id: 'meal', title: 'Meal', date: '2026-11-07', time: '12:00', timezone: 'Europe/London',
    currency: 'GBP', payer: 'alice', tax: 0, tip: 0, discount: 0,
    items: [{ id: 'line', name: 'Dinner', amount: 1000, members: ['alice', 'bob'] }],
  });
  await f.saveLedger(current.data, current.revision);
  await f.database.prepare("INSERT INTO memberships(trip_id,user_id,member_id) VALUES(?,'third','bob')").bind(f.tripId).run();
  const remind = () => f.requestAs(owner, '/api/remind', post({ tripId: f.tripId, from: 'bob', to: 'alice', amount: 500 }));
  assert.equal((await remind()).ok, false);
  assert.equal(await f.database.prepare("SELECT 1 FROM notifications WHERE user_id='third'").first(), null);
  assert.equal(await f.database.prepare('SELECT 1 FROM settlement_reminders').first(), null);
  await f.database.prepare("UPDATE memberships SET user_id='guest' WHERE trip_id=? AND member_id='bob'").bind(f.tripId).run();
  assert.equal((await remind()).status, 200);
  assert.equal((await f.database.prepare('SELECT user_id FROM notifications').first())?.user_id, 'guest');
});

// Package 1.8 under the real private policy (not the fixture substitute). A pinned
// ChatGPT account has no TripTab-confirmed mailbox, so an email-restricted invitation
// must fail closed and the private Site must not offer mailbox or password self-service.
async function invite(f: Awaited<ReturnType<typeof setup>>, memberId: string, email?: string) {
  const created = await f.requestAs(owner, '/api/invite', post({ mode: 'create', tripId: f.tripId, memberId, ...(email ? { email } : {}) }));
  assert.equal(created.status, 200, await created.clone().text());
  const token = new URL((await created.json() as { url: string }).url).searchParams.get('invite')!;
  return { token, path: '/api/invite?token=' + encodeURIComponent(token) };
}
async function accept(f: Awaited<ReturnType<typeof setup>>, who: typeof owner, link: { token: string; path: string }) {
  const preview = await f.requestAs(who, link.path);
  if (!preview.ok) return preview;
  const { historySnapshot } = await preview.json() as { historySnapshot: string };
  return f.requestAs(who, '/api/invite', post({ mode: 'accept', token: link.token, acceptHistory: true, historySnapshot }));
}

test('private restricted invitations fail closed without a TripTab-confirmed mailbox and offer no self-service', async t => {
  const f = await setup(t);
  const restricted = await invite(f, 'bob', 'guest@example.test');
  // The gateway email claim is identity metadata, never mailbox proof (F-05, package 1.8).
  const claimed = { provider: { id: 'subject-b', email: 'guest@example.test' } };
  for (const who of [guest, claimed]) {
    const preview = await f.requestAs(who, restricted.path);
    assert.equal(preview.status, 403);
    assert.match((await preview.json() as { error: string }).error, /specific email address/);
    assert.equal((await f.requestAs(who, '/api/invite', post({ mode: 'accept', token: restricted.token, acceptHistory: true, historySnapshot: 'x' }))).status, 403);
  }
  assert.equal(await f.database.prepare("SELECT 1 FROM memberships WHERE user_id='guest'").first(), null);
  // No mailbox confirmation, password, registration or link change on the private Site.
  for (const action of ['request_verification', 'set_password', 'register', 'request_password_reset', 'link_chatgpt', 'unlink_chatgpt'])
    assert.equal((await f.requestAs(guest, '/api/auth', post({ action, email: 'guest@example.test', password: 'synthetic-password-1234', name: 'Bob' }))).status, 403, action);
  assert.equal(await f.database.prepare("SELECT 1 FROM auth_credentials WHERE user_id='guest'").first(), null);
  assert.equal(await f.database.prepare("SELECT 1 FROM auth_email_tokens").first(), null);
  // A mailbox the account had already confirmed before release is honoured unchanged.
  await f.database.prepare("INSERT INTO auth_credentials(user_id,email,password_hash,password_salt,iterations,created_at,mailbox_verified_at) VALUES('guest','guest@example.test','h','s',1,?,?)")
    .bind(new Date().toISOString(), new Date().toISOString()).run();
  assert.equal((await accept(f, guest, restricted)).status, 200);
  assert.equal((await f.database.prepare("SELECT user_id FROM memberships WHERE trip_id=? AND member_id='bob'").bind(f.tripId).first())?.user_id, 'guest');
  // An existing password still cannot open a session on the private Site.
  assert.equal((await f.requestAs(guest, '/api/auth', post({ action: 'login', email: 'guest@example.test', password: 'x' }))).status, 403);
});

test('private payment destinations keep package 1.8 authority for both pinned accounts', async t => {
  const f = await setup(t);
  const current = await f.readLedger();
  current.data.trips[0].members.push({ id: 'carol', name: 'Carol', payTo: { monzo: 'carolm' } });
  await f.saveLedger(current.data, current.revision);
  assert.equal((await accept(f, guest, await invite(f, 'bob'))).status, 200);
  const edit = async (who: typeof owner, memberId: string, payTo: Record<string, string>) => {
    const response = await f.requestAs(who, '/api/ledger');
    assert.equal(response.status, 200);
    const snapshot = await response.json() as Awaited<ReturnType<typeof f.readLedger>>;
    snapshot.data.trips.find(trip => trip.id === f.tripId)!.members.find(member => member.id === memberId)!.payTo = payTo as never;
    return f.requestAs(who, '/api/ledger', post(snapshot));
  };
  const stored = async (memberId: string) => (JSON.parse((await f.tripRow()).data) as { members: { id: string; payTo?: unknown; payToEndorsement?: { account: string } }[] })
    .members.find(member => member.id === memberId)!;
  const before = await f.tripRow();
  // The guest is a member, not the organiser: an unlinked traveller's saved details and the owner's own are out of reach.
  for (const [memberId, message] of [['carol', /Only the organiser can replace or remove them/], ['alice', /Only Alice can change their own payment details/]] as const) {
    const refused = await edit(guest, memberId, { monzo: 'mallorym' });
    assert.equal(refused.status, 403);
    assert.match((await refused.json() as { error: string }).error, message);
  }
  assert.deepEqual(await f.tripRow(), before);
  // Each pinned account controls only its own linked traveller; the endorsement is server-stamped.
  assert.equal((await edit(guest, 'bob', { monzo: 'bobm' })).status, 200);
  assert.deepEqual((await stored('bob')).payTo, { monzo: 'bobm' });
  assert.equal((await stored('bob')).payToEndorsement?.account, 'guest');
  const ownerOverride = await edit(owner, 'bob', { monzo: 'alicem' });
  assert.equal(ownerOverride.status, 403);
  assert.match((await ownerOverride.json() as { error: string }).error, /Only Bob can change their own payment details/);
  assert.deepEqual((await stored('bob')).payTo, { monzo: 'bobm' });
  // An excluded identity cannot read or write payment details at all.
  assert.equal((await f.requestAs(excluded, '/api/ledger')).status, 401);
});
