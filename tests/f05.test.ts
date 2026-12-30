import { parsePrivateAccounts } from '../lib/private-accounts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { claimOperation, interruptedOperations, OPERATION_LEASE_MS } from '../lib/receipt-operations';
import { storage } from './helpers/sqlite-d1';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

const ids = ['op-owner', 'other'];
const post = (action: string) => ({ method: 'POST', body: JSON.stringify({ action }) });

test('private access requires exactly two distinct subjects and two distinct profile IDs', () => {
  for (const raw of [undefined, '', 'null', 'bad', '[]', '{}', '[["a","a"]]', '[["a","a"],["b","b"],["c","c"]]',
    '[["a","a"],["a","b"]]', '[["a","a"],["b","a"]]', '[["*","a"],["b","b"]]', '[["a","a"],["b"," "]]'])
    assert.equal(parsePrivateAccounts(raw), null);
});

// Miniflare with independent D1/R2. Synthetic subjects model the result of
// Dispatch. These tests cannot demonstrate hosted provenance.
test('two pinned ChatGPT identities preserve linked and legacy accounts without provisioning', async () => {
  const bindings = { RECEIPT_AI_OWNER_EMAIL: 'op-owner@example.test', TRIPTAB_PRIVATE_ACCOUNTS: JSON.stringify([[ids[0], ids[0]], ['site-b', ids[1]]]) };
  const f = await createReceiptOperationWorker({ bindings });
  try {
    const a = { provider: { id: f.owner.id } };
    const b = { provider: { id: 'site-b', email: f.owner.email } };
    assert.equal((await f.requestAs(b, '/api/ledger')).status, 401);
    await f.createAccount({ id: ids[1], name: 'Bob', email: 'bob@example.test', link: { providerId: 'site-b' } });
    const third = await f.createAccount({ id: 'third', name: 'Third', email: 'third@example.test', session: true });
    const receipt = '/api/receipt?id=' + f.receiptId;
    assert.equal((await f.requestAs(b, receipt)).status, 404);
    await f.database.prepare('INSERT INTO memberships(trip_id,user_id,member_id) VALUES(?,?,?)').bind(f.tripId, ids[1], 'bob').run();
    const privateTrip = await f.seedReading(b, 'private-b');
    const photo = JSON.parse(await privateTrip.body()).receiptId;
    assert.equal((await f.requestAs(a, '/api/receipt?id=' + photo)).status, 404);
    const snapshot = () => Promise.all(['profiles','auth_links','auth_sessions','auth_credentials','trips','memberships','receipt_ai_settings']
      .map(async table => (await f.database.prepare('SELECT * FROM ' + table).all()).results));
    const before = await snapshot();
    for (const [who, allowed] of [[a, true], [{ ...b, sessionToken: f.sessionToken }, false]] as const) {
      const status = await f.requestAs(who, '/api/receipt/ai-status');
      assert.equal(status.status, 200);
      assert.equal((await status.json() as {manageable:boolean}).manageable, allowed);
      const tool = await f.requestAs(who, '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc:'2.0', id:1,
        method:'tools/call', params:{name:'get_trip_ledger', arguments:{}} }) });
      assert.equal(tool.status, 200);
      assert.ok((await tool.json() as {result?:unknown}).result);
    }
    for (const [index, who] of [a,b].entries()) {
      const auth = await f.requestAs(who, '/api/auth');
      const state = await auth.json() as { profile: { id: string; email: string }; emailVerified: boolean };
      assert.equal(state.profile.id, ids[index]);
      assert.equal(state.profile.email, index ? 'bob@example.test' : f.owner.email);
      assert.equal(state.emailVerified, false);
      const ledger = await (await f.requestAs(who, '/api/ledger')).json() as {data:{trips:{id:string}[]}};
      assert.deepEqual(ledger.data.trips.map(t => t.id).sort(), (index ? [f.tripId,'private-b'] : [f.tripId]).sort());
      assert.equal((await f.requestAs(who, receipt)).status, 200);
      assert.equal((await f.requestAs(who, '/api/auth', { ...post('logout'), headers: { 'X-TripTab-Account': ids[index] } })).status, 200);
      const headers = { cookie: 'tt_signed_out=1' };
      assert.equal((await f.requestAs(who, '/api/profile', { headers })).status, 401);
      const resume = await f.requestAs(who, '/api/auth', { ...post('chatgpt_login'), headers });
      assert.equal((await resume.json() as typeof state).profile.id, ids[index]);
    }
    for (const who of [{}, third, { sessionToken: f.sessionToken }, { provider: { id: 'third', email: f.owner.email } },
      { provider: { id: 'unknown' } }, { provider: { id: ids[1] } }, { provider: { id: 'site-b, site-b' } }]) {
      for (const path of ['/api/ledger','/api/profile','/api/export',receipt,'/api/receipt/ai-status'])
        assert.equal((await f.requestAs(who, path)).status, 401, path);
      const resume = await f.requestAs(who, '/api/auth', post('chatgpt_login'));
      assert.equal((await resume.json() as {authenticated:boolean}).authenticated, false);
      assert.equal((await f.requestAs(who, '/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc:'2.0', id:1, method:'tools/call',
        params:{name:'get_trip_ledger', arguments:{}} }) })).status, 401);
    }
    for (const action of ['register','set_password','login','first_password','link_chatgpt','unlink_chatgpt','reset_password'])
      assert.equal((await f.requestAs(a, '/api/auth', post(action))).status, 403);
    assert.deepEqual(await snapshot(), before);
    await f.database.prepare("DELETE FROM auth_links WHERE oai_user_id='site-b'").run();
    assert.equal((await f.requestAs(b, '/api/profile')).status, 401);
    await f.database.prepare('DELETE FROM receipt_ai_settings').run();
    const setup = await f.requestAs({ provider: f.owner }, '/api/receipt/ai-settings', {
      method: 'POST', body: JSON.stringify({ provider: 'api' }),
    });
    assert.equal(setup.status, 403);
  } finally { await f.dispose(); }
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

test('the scheduled runner stores an allowed reading behind a full excluded batch', async () => {
  const f = await createReceiptOperationWorker({ bindings: {
    TRIPTAB_PRIVATE_ACCOUNTS: JSON.stringify([[ids[0], ids[0]], ['site-b', ids[1]]]),
  } });
  try {
    await f.control('/__test/provider', { holdNext: 1, release: false });
    const interrupted = f.process(await f.processBody());
    await f.waitFor(async () => (await f.control('/__test/provider')).held === 1, 'mocked provider');
    assert.equal((await f.database.prepare('SELECT grant_kind FROM receipt_operations').first())?.grant_kind, 'chatgpt');
    await f.database.prepare('UPDATE receipt_operations SET lease_until=1').run();
    for (let i = 0; i < 3; i++) {
      await f.database.prepare(`INSERT INTO receipt_operations
        (operation_key,user_id,trip_id,draft_id,kind,status,attempt_id,attempts,lease_until,created_at,updated_at,
         request_json,grant_kind,grant_ref,grant_expires_at,provider,auto_resumes)
        SELECT ?, 'excluded',trip_id,draft_id,kind,status,?,1,0,created_at,updated_at,
         request_json,grant_kind,grant_ref,grant_expires_at,provider,0 FROM receipt_operations WHERE user_id=?`)
        .bind('excluded-' + i, 'attempt-' + i, ids[0]).run();
    }
    assert.deepEqual(await f.tick(), { resumed: 1, skipped: 0, stored: 1, failed: 0, disabled: false });
    await f.control('/__test/provider', { release: true });
    assert.equal((await interrupted).status, 409);
    assert.equal((await f.currentDraft()).status, 'review');
    assert.equal((await f.operations()).filter(row => row.auto_resumes === 0 && row.status === 'running').length, 3);
  } finally { await f.dispose(); }
});
