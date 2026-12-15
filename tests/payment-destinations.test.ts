import assert from 'node:assert/strict';
import test from 'node:test';
import type { Ledger, Trip } from '../lib/model';
import type { PayTo, PayToSource } from '../lib/payment-links';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

/**
 * Package 1.8 (OPUS-06, C01, OPUS-07): payment destination ownership,
 * provenance and invitation binding, through the production ledger, trip and
 * invitation route handlers on an isolated Miniflare D1 database with every
 * migration. Accounts and data are synthetic. Every refusal is checked to leave
 * the stored trip, its revision, memberships, invitations and history unchanged.
 */
type Identity = { sessionToken?: string; provider?: { id: string; email?: string } };
type Member = Trip['members'][number] & { payToSource?: PayToSource };

async function setup() {
  const f = await createReceiptOperationWorker();
  const owner: Identity = { sessionToken: f.sessionToken };
  const account = async (id: string, name: string, extra: { password?: boolean } = {}) =>
    f.createAccount({ id, name, email: `${id}@example.test`, session: true, ...extra }) as Promise<Identity>;
  const read = async (who: Identity) => {
    const response = await f.requestAs(who, '/api/ledger');
    assert.equal(response.status, 200, await response.clone().text());
    return response.json() as Promise<{ data: Ledger; revision: number }>;
  };
  /** A ledger save through POST /api/ledger, changing one traveller. */
  const edit = async (who: Identity, memberId: string, change: (member: Member) => void) => {
    const ledger = await read(who);
    const member = ledger.data.trips.find(trip => trip.id === f.tripId)!.members.find(value => value.id === memberId) as Member;
    change(member);
    return f.requestAs(who, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) });
  };
  const setPayTo = (who: Identity, memberId: string, payTo: PayTo | undefined) => edit(who, memberId, member => {
    if (payTo) member.payTo = payTo; else delete member.payTo;
  });
  const stored = async (memberId: string) => (JSON.parse((await f.tripRow()).data) as Trip).members.find(member => member.id === memberId) as Member;
  const snapshot = async () => ({
    trip: await f.tripRow(), history: await f.historyCount(),
    memberships: (await f.database.prepare('SELECT * FROM memberships ORDER BY trip_id, user_id').all()).results,
    invites: (await f.database.prepare('SELECT * FROM invites ORDER BY token_hash').all()).results,
  });
  const invite = async (memberId: string, email?: string) => {
    const response = await f.request('/api/invite', { method: 'POST', body: JSON.stringify({ mode: 'create', tripId: f.tripId, memberId, email }) });
    assert.equal(response.status, 200, await response.clone().text());
    return new URL((await response.json() as { url: string }).url).searchParams.get('invite')!;
  };
  const preview = (who: Identity, token: string) => f.requestAs(who, `/api/invite?token=${token}`);
  const accept = (who: Identity, token: string, historySnapshot: string, paymentDetails?: 'keep' | 'clear') => f.requestAs(who, '/api/invite', {
    method: 'POST', body: JSON.stringify({ mode: 'accept', token, acceptHistory: true, historySnapshot, ...(paymentDetails ? { paymentDetails } : {}) }) });
  const join = async (who: Identity, memberId: string, paymentDetails?: 'keep' | 'clear') => {
    const token = await invite(memberId);
    const info = await preview(who, token);
    assert.equal(info.status, 200, await info.clone().text());
    const response = await accept(who, token, (await info.json() as { historySnapshot: string }).historySnapshot, paymentDetails);
    assert.equal(response.status, 200, await response.clone().text());
    return token;
  };
  const leave = (who: Identity) => f.requestAs(who, '/api/trip', { method: 'POST', body: JSON.stringify({ action: 'leave', tripId: f.tripId }) });
  // Alice (owner) and Bob are on the seeded trip. Add Mallory, Carol and Rae as travellers without accounts.
  const ledger = await read(owner);
  ledger.data.trips.find(trip => trip.id === f.tripId)!.members.push({ id: 'mallory', name: 'Mallory' }, { id: 'carol', name: 'Carol' }, { id: 'rae', name: 'Rae' });
  assert.equal((await f.requestAs(owner, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) })).status, 200);
  const mallory = await account('acct-mallory', 'Mallory');
  await join(mallory, 'mallory');
  return { f, owner, mallory, account, read, edit, setPayTo, stored, snapshot, invite, preview, accept, join, leave };
}

async function refused(response: { status: number; text(): Promise<string> }, status: number, pattern?: RegExp) {
  const text = await response.text();
  assert.equal(response.status, status, text);
  if (pattern) assert.match(text, pattern);
  return text;
}

async function withWorker(run: (context: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
  const context = await setup();
  try { await run(context); } finally { await context.f.dispose(); }
}
const recent = (source: PayToSource | undefined) => !!source && Math.abs(Date.parse(source.at) - Date.now()) < 60_000;

test('OPUS-06: any member may add details for an unlinked traveller who has none, and the server records who and when', () => withWorker(async ({ mallory, setPayTo, stored, f }) => {
  const history = await f.historyCount();
  assert.equal((await setPayTo(mallory, 'carol', { monzo: 'carolm' })).status, 200);
  const carol = await stored('carol');
  assert.deepEqual(carol.payTo, { monzo: 'carolm' });
  assert.deepEqual({ ...carol.payToSource, at: undefined }, { by: 'mallory', name: 'Mallory', role: 'member', at: undefined });
  assert.ok(recent(carol.payToSource));
  // No account ID or email is stored in the provenance.
  assert.doesNotMatch(JSON.stringify(carol.payToSource), /acct-|@/);
  const event = await f.database.prepare("SELECT actor_id, after_data FROM activity_events WHERE entity_type='member' AND entity_id='carol' ORDER BY sequence DESC LIMIT 1").first<{ actor_id: string; after_data: string }>();
  assert.equal(event!.actor_id, 'acct-mallory');
  assert.deepEqual(JSON.parse(event!.after_data).payToSource, carol.payToSource);
  assert.ok(await f.historyCount() > history);
}));

test('OPUS-06: another member cannot replace, extend or remove details already saved for an unlinked traveller (403, nothing stored)', () => withWorker(async ({ f, owner, mallory, account, join, read, setPayTo, stored, snapshot }) => {
  assert.equal((await setPayTo(owner, 'carol', { monzo: 'carolm' })).status, 200);
  const bob = await account('acct-bob', 'Bob');
  await join(bob, 'bob');
  for (const [who, payTo] of [[mallory, { monzo: 'mallorym' }], [mallory, { monzo: 'carolm', bank: 'NEW ACCOUNT 00-00-00 12345678' }], [mallory, undefined], [bob, { revolut: 'bobrev' }]] as const) {
    const before = await snapshot();
    await refused(await setPayTo(who, 'carol', payTo), 403, /Only the organiser can replace or remove them/);
    assert.deepEqual(await snapshot(), before, 'a refused replacement changes nothing');
  }
  assert.deepEqual((await stored('carol')).payTo, { monzo: 'carolm' });
  // Removing Carol (to re-add her with other details) is the same change and is refused too.
  const ledger = await read(mallory);
  const trip = ledger.data.trips.find(value => value.id === f.tripId)!;
  trip.members = trip.members.filter(member => member.id !== 'carol');
  trip.members.push({ id: 'carol-2', name: 'Carol', payTo: { monzo: 'mallorym' } });
  const before = await snapshot();
  await refused(await f.requestAs(mallory, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) }), 403, /Only the organiser/);
  assert.deepEqual(await snapshot(), before);
}));

test('OPUS-06: the organiser may replace an unlinked traveller’s details, and provenance updates to them', () => withWorker(async ({ owner, mallory, setPayTo, stored }) => {
  assert.equal((await setPayTo(mallory, 'carol', { monzo: 'mallorym' })).status, 200);
  assert.equal((await stored('carol')).payToSource?.role, 'member');
  assert.equal((await setPayTo(owner, 'carol', { revolut: 'carol.r' })).status, 200);
  const carol = await stored('carol');
  assert.deepEqual(carol.payTo, { revolut: 'carol.r' });
  assert.deepEqual({ ...carol.payToSource, at: undefined }, { by: 'alice', name: 'Alice', role: 'owner', at: undefined });
  assert.ok(recent(carol.payToSource));
  // Removing them clears the provenance too.
  assert.equal((await setPayTo(owner, 'carol', undefined)).status, 200);
  assert.equal((await stored('carol')).payTo, undefined);
  assert.equal((await stored('carol')).payToSource, undefined);
}));

test('OPUS-06: a linked traveller’s details stay theirs alone; the organiser gains no override', () => withWorker(async ({ owner, mallory, setPayTo, stored, snapshot }) => {
  assert.equal((await setPayTo(mallory, 'mallory', { paypal: 'mallorypp' })).status, 200);
  assert.deepEqual({ ...(await stored('mallory')).payToSource, at: undefined }, { by: 'mallory', name: 'Mallory', role: 'self', at: undefined });
  const before = await snapshot();
  await refused(await setPayTo(owner, 'mallory', { paypal: 'alicepp' }), 403, /Only Mallory can change their own payment details/);
  await refused(await setPayTo(owner, 'mallory', undefined), 403);
  assert.deepEqual(await snapshot(), before);
  // Mallory cannot change the organiser's own linked traveller either.
  await refused(await setPayTo(mallory, 'alice', { paypal: 'mallorypp' }), 403, /Only Alice can change/);
}));

test('OPUS-06: a departed traveller’s own details keep their protection from members and the organiser', () => withWorker(async ({ owner, mallory, account, join, leave, setPayTo, stored, snapshot }) => {
  const rae = await account('acct-rae', 'Rae');
  await join(rae, 'rae');
  assert.equal((await setPayTo(rae, 'rae', { monzo: 'raem' })).status, 200);
  assert.equal((await leave(rae)).status, 200);
  assert.equal((await stored('rae')).userId, undefined, 'Rae is now an unlinked traveller');
  for (const who of [mallory, owner]) {
    const before = await snapshot();
    await refused(await setPayTo(who, 'rae', { monzo: 'replaced' }), 403, /before leaving/);
    await refused(await setPayTo(who, 'rae', undefined), 403, /before leaving/);
    assert.deepEqual(await snapshot(), before);
  }
  assert.deepEqual((await stored('rae')).payTo, { monzo: 'raem' });
}));

test('OPUS-06: details saved before provenance on a traveller who has since left are protected from history, not guessed', () => withWorker(async ({ f, owner, account, join, leave, setPayTo, stored, snapshot }) => {
  const rae = await account('acct-rae', 'Rae');
  await join(rae, 'rae');
  assert.equal((await setPayTo(rae, 'rae', { revolut: 'raerev' })).status, 200);
  // Simulate pre-1.8 data: the same details with no provenance field.
  const row = await f.tripRow();
  const legacy = JSON.parse(row.data) as Trip & { members: Member[] };
  delete legacy.members.find(member => member.id === 'rae')!.payToSource;
  await f.database.prepare('UPDATE trips SET data = ? WHERE id = ?').bind(JSON.stringify(legacy), f.tripId).run();
  assert.equal((await leave(rae)).status, 200);
  const before = await snapshot();
  await refused(await setPayTo(owner, 'rae', { revolut: 'aliceswap' }), 403, /before leaving/);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await stored('rae')).payToSource, undefined);
}));

test('OPUS-06: provenance a client sends is ignored; unchanged details keep the server’s record', () => withWorker(async ({ owner, mallory, edit, setPayTo, stored }) => {
  assert.equal((await setPayTo(owner, 'carol', { monzo: 'carolm' })).status, 200);
  const original = (await stored('carol')).payToSource;
  // Mallory forges "self" provenance on Carol's unchanged details while adding Bob's.
  assert.equal((await edit(mallory, 'carol', member => { member.payToSource = { by: 'carol', name: 'Carol', at: '2020-01-01T00:00:00.000Z', role: 'self' }; })).status, 200);
  assert.deepEqual((await stored('carol')).payToSource, original);
  assert.equal((await edit(mallory, 'bob', member => { member.payTo = { wise: 'bobw' }; member.payToSource = { by: 'bob', name: 'Bob', at: '2020-01-01T00:00:00.000Z', role: 'self' }; })).status, 200);
  const bob = await stored('bob');
  assert.equal(bob.payToSource?.by, 'mallory');
  assert.equal(bob.payToSource?.role, 'member');
  assert.ok(recent(bob.payToSource));
}));

test('C01: the server refuses a provider address, another provider’s link or hidden characters, and changes nothing', () => withWorker(async ({ mallory, setPayTo, snapshot }) => {
  for (const payTo of [{ monzo: 'revolut.me' }, { monzo: 'evil.example.com' }, { revolut: 'paypal.me' }, { bank: 'Sort code 00‮00 00' }, { bank: 'IBAN​ GB00' }]) {
    const before = await snapshot();
    await refused(await setPayTo(mallory, 'carol', payTo as PayTo), 400);
    assert.deepEqual(await snapshot(), before);
  }
  assert.equal((await setPayTo(mallory, 'carol', { monzo: 'carol.m', revolut: 'carol_r', bank: 'Carol Example\nGB00 TEST 0000' })).status, 200);
}));

test('C01: existing valid details saved before provenance keep working and are labelled, not attributed', () => withWorker(async ({ f, owner, read, stored }) => {
  const row = await f.tripRow();
  const legacy = JSON.parse(row.data) as Trip;
  legacy.members.find(member => member.id === 'carol')!.payTo = { monzo: 'carolm', paypal: 'CarolP', bank: 'GB00 TEST' };
  await f.database.prepare('UPDATE trips SET data = ? WHERE id = ?').bind(JSON.stringify(legacy), f.tripId).run();
  // An unrelated save leaves them and their (absent) provenance as they were.
  const ledger = await read(owner);
  ledger.data.trips.find(trip => trip.id === f.tripId)!.name = 'Renamed holiday';
  assert.equal((await f.requestAs(owner, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) })).status, 200);
  const carol = await stored('carol');
  assert.deepEqual(carol.payTo, { monzo: 'carolm', paypal: 'CarolP', bank: 'GB00 TEST' });
  assert.equal(carol.payToSource, undefined);
  const { paymentLinks, paymentSourceText } = await import('../lib/payment-links');
  assert.deepEqual(paymentLinks(carol.payTo, 1000, 'GBP', 'x').map(link => link.href), ['https://paypal.me/CarolP/10.00GBP', 'https://monzo.me/carolm/10.00?d=x']);
  assert.equal(paymentSourceText(carol, []), 'Added before TripTab recorded who sets payment details');
}));

test('OPUS-06: a joiner sees inherited details and who entered them, and must keep or remove them explicitly', () => withWorker(async ({ mallory, account, setPayTo, stored, invite, preview, accept, snapshot }) => {
  assert.equal((await setPayTo(mallory, 'carol', { monzo: 'mallorym' })).status, 200);
  const carol = await account('acct-carol', 'Carol');
  const token = await invite('carol');
  const info = await (await preview(carol, token)).json() as { historySnapshot: string; paymentDetails: { payTo: PayTo; source: PayToSource } };
  assert.deepEqual(info.paymentDetails.payTo, { monzo: 'mallorym' });
  assert.equal(info.paymentDetails.source.name, 'Mallory');
  assert.equal(info.paymentDetails.source.role, 'member');
  for (const choice of [undefined, 'maybe']) {
    const before = await snapshot();
    await refused(await accept(carol, token, info.historySnapshot, choice as 'keep'), 409, /keep or remove the payment details/);
    assert.deepEqual(await snapshot(), before, 'no choice, no join');
  }
  assert.equal((await accept(carol, token, info.historySnapshot, 'clear')).status, 200);
  const joined = await stored('carol');
  assert.equal(joined.userId, 'acct-carol');
  assert.equal(joined.payTo, undefined);
  assert.equal(joined.payToSource, undefined);
}));

test('OPUS-06: keeping inherited details records the joiner’s confirmation and preserves their history and balances', () => withWorker(async ({ f, owner, read, account, setPayTo, stored, invite, preview, accept }) => {
  assert.equal((await setPayTo(owner, 'carol', { revolut: 'carol.r' })).status, 200);
  // Give Carol some financial history to preserve.
  const ledger = await read(owner);
  ledger.data.trips.find(trip => trip.id === f.tripId)!.payments.push({ id: 'pay-1', from: 'carol', to: 'alice', amount: 1234, date: '2026-09-28' });
  assert.equal((await f.requestAs(owner, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) })).status, 200);
  const financial = (data: string) => { const trip = JSON.parse(data) as Trip; return JSON.stringify([trip.expenses, trip.payments, trip.drafts]); };
  const before = financial((await f.tripRow()).data);
  const carol = await account('acct-carol', 'Carol');
  const token = await invite('carol');
  const info = await (await preview(carol, token)).json() as { historySnapshot: string };
  assert.equal((await accept(carol, token, info.historySnapshot, 'keep')).status, 200);
  const joined = await stored('carol');
  assert.deepEqual(joined.payTo, { revolut: 'carol.r' });
  assert.deepEqual({ ...joined.payToSource, at: undefined }, { by: 'carol', name: 'Carol', role: 'confirmed', at: undefined });
  assert.equal(financial((await f.tripRow()).data), before, 'joining changes no expense, payment or draft');
  // Now linked, only Carol can change them: the organiser no longer can.
  await refused(await setPayTo(owner, 'carol', { revolut: 'other.r' }), 403);
}));

test('OPUS-06: details substituted between the joiner’s review and the commit refuse the join', () => withWorker(async ({ f, owner, account, setPayTo, stored, invite, preview, accept, snapshot }) => {
  assert.equal((await setPayTo(owner, 'carol', { monzo: 'carolm' })).status, 200);
  const carol = await account('acct-carol', 'Carol');
  const token = await invite('carol');
  const info = await (await preview(carol, token)).json() as { historySnapshot: string };
  // The commit is prepared from the reviewed snapshot, then the organiser changes the details before it runs.
  await f.control('/__test/hooks', { pauseNextCommit: true });
  const pending = accept(carol, token, info.historySnapshot, 'keep');
  await f.waitFor(async () => (await f.control('/__test/hooks')).atCommit, 'prepared acceptance');
  assert.equal((await setPayTo(owner, 'carol', { monzo: 'swapped' })).status, 200);
  const before = await snapshot();
  await f.control('/__test/hooks', { proceed: true });
  await refused(await pending, 409);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await stored('carol')).userId, undefined);
  // A fresh review shows the new details, and an old snapshot cannot be replayed.
  await refused(await accept(carol, token, info.historySnapshot, 'keep'), 409);
}));

test('OPUS-06: a member’s prepared initial add is refused if the traveller joins before it commits', () => withWorker(async ({ f, mallory, account, setPayTo, stored, invite, preview, accept }) => {
  const carol = await account('acct-carol', 'Carol');
  const token = await invite('carol');
  const info = await (await preview(carol, token)).json() as { historySnapshot: string };
  await f.control('/__test/hooks', { pauseNextCommit: true });
  const pending = setPayTo(mallory, 'carol', { monzo: 'mallorym' });
  await f.waitFor(async () => (await f.control('/__test/hooks')).atCommit, 'prepared ledger save');
  assert.equal((await accept(carol, token, info.historySnapshot)).status, 200);
  const before = await f.tripRow();
  await f.control('/__test/hooks', { proceed: true });
  assert.equal((await pending).status, 409);
  assert.deepEqual(await f.tripRow(), before);
  assert.equal((await stored('carol')).payTo, undefined);
}));

test('OPUS-06: a member who leaves while their initial add is prepared cannot commit it', () => withWorker(async ({ f, mallory, setPayTo, stored, leave }) => {
  await f.control('/__test/hooks', { pauseNextCommit: true });
  const pending = setPayTo(mallory, 'carol', { monzo: 'mallorym' });
  await f.waitFor(async () => (await f.control('/__test/hooks')).atCommit, 'prepared ledger save');
  assert.equal((await leave(mallory)).status, 200);
  const before = await f.tripRow(), history = await f.historyCount();
  await f.control('/__test/hooks', { proceed: true });
  assert.notEqual((await pending).status, 200);
  assert.deepEqual(await f.tripRow(), before); assert.equal(await f.historyCount(), history);
  assert.equal((await stored('carol')).payTo, undefined);
}));

test('OPUS-06: a linked traveller can keep details someone else entered for them, only exactly as shown', () => withWorker(async ({ f, owner, mallory, setPayTo, stored, snapshot }) => {
  // Details entered for Mallory's traveller before she joined, in data from before this package (no choice was asked).
  const row = await f.tripRow();
  const legacy = JSON.parse(row.data) as Trip;
  legacy.members.find(member => member.id === 'mallory')!.payTo = { monzo: 'fromsomeone' };
  await f.database.prepare('UPDATE trips SET data = ? WHERE id = ?').bind(JSON.stringify(legacy), f.tripId).run();
  const confirm = (who: Identity, payTo: PayTo) => f.requestAs(who, '/api/trip', { method: 'POST', body: JSON.stringify({ action: 'confirm-payment-details', tripId: f.tripId, payTo }) });
  let before = await snapshot();
  await refused(await confirm(mallory, { monzo: 'different' }), 409);
  await refused(await confirm(owner, { monzo: 'fromsomeone' }), 409);
  assert.deepEqual(await snapshot(), before);
  assert.equal((await confirm(mallory, { monzo: 'fromsomeone' })).status, 200);
  assert.deepEqual({ ...(await stored('mallory')).payToSource, at: undefined }, { by: 'mallory', name: 'Mallory', role: 'confirmed', at: undefined });
  before = await snapshot();
  assert.equal((await confirm(mallory, { monzo: 'fromsomeone' })).status, 200, 'confirming twice is a no-op');
  assert.deepEqual(await snapshot(), before);
  // Removing is an ordinary save of her own details.
  assert.equal((await setPayTo(mallory, 'mallory', undefined)).status, 200);
}));

test('OPUS-07: expired invitations, used or unused, reveal nothing and join nothing', () => withWorker(async ({ f, account, invite, preview, accept, join, snapshot }) => {
  const carol = await account('acct-carol', 'Carol');
  const unused = await invite('carol');
  const info = await (await preview(carol, unused)).json() as { historySnapshot: string };
  const bob = await account('acct-bob', 'Bob');
  const used = await join(bob, 'bob');
  await f.database.prepare('UPDATE invites SET expires_at = ?').bind('2020-01-01T00:00:00.000Z').run();
  const before = await snapshot();
  for (const [who, token] of [[carol, unused], [bob, used]] as const) {
    const text = await refused(await preview(who, token), 410, /expired/);
    assert.doesNotMatch(text, /Operations holiday|history|costShare/);
    await refused(await accept(who, token, info.historySnapshot), 410);
  }
  assert.deepEqual(await snapshot(), before);
}));

test('OPUS-07: a former member cannot use their own used invitation to read or rejoin the trip', () => withWorker(async ({ f, account, join, leave, preview, accept, snapshot }) => {
  const rae = await account('acct-rae', 'Rae');
  const token = await join(rae, 'rae');
  // While Rae is a member, the link is only a way back in: no financial preview.
  const current = await (await preview(rae, token)).json() as Record<string, unknown>;
  assert.equal(current.alreadyMember, true);
  assert.equal(current.history, undefined);
  assert.equal((await leave(rae)).status, 200);
  const before = await snapshot();
  const text = await refused(await preview(rae, token), 409, /already been used/);
  assert.doesNotMatch(text, /Operations holiday|history|costShare|netBalance/);
  await refused(await accept(rae, token, '0'.repeat(64)), 409);
  assert.deepEqual(await snapshot(), before);
  assert.equal(await f.database.prepare('SELECT 1 FROM memberships WHERE user_id = ?').bind('acct-rae').first(), null);
}));

test('OPUS-07: an address-restricted invitation needs a TripTab-confirmed matching email; a wrong, unconfirmed or gateway-only address is refused', () => withWorker(async ({ f, account, invite, preview, accept, snapshot }) => {
  const token = await invite('carol', 'carol@example.test');
  const wrong = await account('acct-other', 'Other');
  const unconfirmed = await account('acct-unconfirmed', 'Unconfirmed', { password: true });
  await f.database.prepare('UPDATE profiles SET email = ? WHERE id = ?').bind('carol@example.test', 'acct-unconfirmed').run();
  await f.database.prepare('UPDATE auth_credentials SET email = ? WHERE user_id = ?').bind('carol@example.test', 'acct-unconfirmed').run();
  // A ChatGPT-only identity whose gateway headers carry the invited address.
  const gateway: Identity = { provider: { id: 'gateway-carol', email: 'carol@example.test' } };
  const before = await snapshot();
  for (const who of [wrong, unconfirmed, gateway]) {
    const text = await refused(await preview(who, token), 403, /confirmed that address/);
    assert.doesNotMatch(text, /Operations holiday|historySnapshot|costShare/);
    await refused(await accept(who, token, '0'.repeat(64)), 403);
  }
  assert.deepEqual(await snapshot(), before);
  // Confirming the address through TripTab's own flow is what makes it count.
  await f.database.prepare('UPDATE auth_credentials SET email_verified_at = ? WHERE user_id = ?').bind(new Date().toISOString(), 'acct-unconfirmed').run();
  const info = await preview(unconfirmed, token);
  assert.equal(info.status, 200);
  assert.equal((await accept(unconfirmed, token, (await info.json() as { historySnapshot: string }).historySnapshot)).status, 200);
  assert.equal((await f.database.prepare('SELECT member_id FROM memberships WHERE user_id = ?').bind('acct-unconfirmed').first<{ member_id: string }>())?.member_id, 'carol');
}));

test('OPUS-07: losing the confirmed email, revocation or a competing join just before commit refuses acceptance', async context => {
  for (const race of ['unverified', 'revoked', 'claimed'] as const) await context.test(race, () => withWorker(async ({ f, owner, account, invite, preview, accept, snapshot }) => {
    const carol = await account('acct-carol', 'Carol', { password: true });
    await f.database.prepare('UPDATE auth_credentials SET email_verified_at = ?').bind(new Date().toISOString()).run();
    const token = await invite('carol', race === 'unverified' ? 'acct-carol@example.test' : undefined);
    const info = await (await preview(carol, token)).json() as { historySnapshot: string };
    const list = await (await f.requestAs(owner, `/api/invite?mode=list&tripId=${f.tripId}`)).json() as { invitations: { id: string }[] };
    await f.control('/__test/hooks', { pauseNextCommit: true });
    const pending = accept(carol, token, info.historySnapshot);
    await f.waitFor(async () => (await f.control('/__test/hooks')).atCommit, 'prepared acceptance');
    if (race === 'unverified') await f.database.prepare('UPDATE auth_credentials SET email_verified_at = NULL').run();
    if (race === 'revoked') assert.equal((await f.requestAs(owner, '/api/invite', { method: 'POST', body: JSON.stringify({ mode: 'revoke', tripId: f.tripId, invitationId: list.invitations[0].id }) })).status, 200);
    if (race === 'claimed') {
      // Another account is linked to the same traveller first (a competing join's committed result).
      await f.createAccount({ id: 'acct-other', name: 'Other', email: 'other@example.test' });
      await f.database.prepare('INSERT INTO memberships (trip_id, user_id, member_id) VALUES (?, ?, ?)').bind(f.tripId, 'acct-other', 'carol').run();
    }
    const before = await snapshot();
    await f.control('/__test/hooks', { proceed: true });
    assert.notEqual((await pending).status, 200);
    assert.deepEqual(await snapshot(), before);
    assert.equal(await f.database.prepare('SELECT 1 FROM memberships WHERE user_id = ?').bind('acct-carol').first(), null);
  }));
});
