import assert from 'node:assert/strict';
import test from 'node:test';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

// In-process route contracts only. No network target, gateway simulation,
// provider verifier substitution or real accounts. Hosted checks stay private.
const bindings = { TRIPTAB_PRIVATE_ACCOUNT_IDS: JSON.stringify(['op-owner', 'other']), RECEIPT_AI_OWNER_EMAIL: 'op-owner@example.test' };
const post = (value: unknown) => ({ method: 'POST', body: JSON.stringify(value) });

test('F-05: only a live session scopes account and receipt access, never MCP', async () => {
  const f = await createReceiptOperationWorker({ bindings });
  try {
    const provider = { id: 'fixture-link', email: f.owner.email };
    await f.database.prepare('INSERT INTO auth_links(oai_user_id,user_id,created_at) VALUES(?,?,?)')
      .bind(provider.id, f.owner.id, new Date().toISOString()).run();
    const other = await f.createAccount({ id: 'other', email: 'other@example.test', name: 'Other', session: true });
    const receipt = '/api/receipt?id=' + f.receiptId;
    const before = await f.tripRow();
    const edit = await f.readLedger();
    edit.data.trips[0].name = 'Unauthorised edit';
    const snapshot = async () => Promise.all(['profiles', 'auth_sessions', 'auth_links', 'auth_credentials', 'receipt_ai_settings']
      .map(async table => (await f.database.prepare('SELECT * FROM ' + table).all()).results));
    const accounts = await snapshot();
    for (const identity of [{ provider }, { provider: f.owner }, { provider: { id: 'fresh', email: f.owner.email } },
      { provider, sessionToken: 'x'.repeat(43) }]) {
      const result = await f.requestAs(identity, '/api/auth');
      assert.equal(result.headers.has('set-cookie'), false);
      assert.deepEqual(await result.json(), { authenticated: false, emailVerified: false, chatgptAvailable: false, chatgptLinked: false, hasPassword: false });
      for (const path of ['/api/ledger', '/api/profile', '/api/export', receipt, '/api/receipt/ai-status']) {
        assert.equal((await f.requestAs(identity, path)).status, 401, path);
      }
      assert.equal((await f.requestAs(identity, '/api/ledger', post(edit))).status, 401);
      for (const action of ['chatgpt_login', 'set_password', 'link_chatgpt']) {
        const response = await f.requestAs(identity, '/api/auth', post({ action, password: 'synthetic credential' }));
        assert.equal(response.status, 401, action);
        assert.equal(response.headers.has('set-cookie'), false);
      }
    }
    const mixed = { ...other, provider };
    const state = await (await f.requestAs(mixed, '/api/auth')).json() as { profile: { id: string }; emailVerified: boolean };
    assert.equal(state.profile.id, 'other');
    assert.equal(state.emailVerified, false);
    assert.deepEqual((await (await f.requestAs(mixed, '/api/ledger')).json() as { data: { trips: unknown[] } }).data.trips, []);
    assert.equal((await f.requestAs(mixed, receipt)).status, 404);
    assert.equal((await f.requestAs(mixed, '/api/ledger', post(edit))).ok, false);
    assert.equal((await f.requestAs(mixed, '/api/receipt/ai-settings', { method: 'DELETE' })).status, 403);
    assert.equal((await f.requestAs({ ...other, provider: { id: 'fresh' } }, '/api/auth', post({ action: 'link_chatgpt' }))).status, 401);
    for (const identity of [{ provider }, mixed, { sessionToken: f.sessionToken }]) {
      const response = await f.requestAs(identity, '/mcp', post({ jsonrpc: '2.0', method: 'tools/call', id: 1,
        params: { name: 'get_trip_ledger', arguments: {} } }));
      assert.equal(response.status, 401);
      assert.equal((await response.json() as { error: { code: number } }).error.code, -32001);
    }
    assert.deepEqual(await snapshot(), accounts);
    assert.deepEqual(await f.tripRow(), before);
    assert.equal((await f.request(receipt)).status, 200);
    assert.equal((await (await f.request('/api/receipt/ai-status')).json() as { manageable: boolean }).manageable, true);
    await f.database.prepare('DELETE FROM receipt_ai_settings').run();
    assert.equal((await f.requestAs({ sessionToken: f.sessionToken, provider }, '/api/receipt/ai-settings', post({ provider: 'api' }))).status, 403);
    assert.equal(await f.database.prepare('SELECT 1 FROM receipt_ai_settings').first(), null);
    await f.database.prepare("UPDATE auth_sessions SET expires_at='2000-01-01T00:00:00.000Z'").run();
    assert.equal((await f.requestAs(mixed, '/api/ledger')).status, 401);
    await f.database.prepare('DELETE FROM auth_sessions').run();
    assert.equal((await f.requestAs(mixed, '/api/ledger')).status, 401);
  } finally { await f.dispose(); }
});

for (const phase of ['spend', 'commit'] as const) test(`F-05: a legacy provider grant cannot authorise ${phase} even with a matching link`, async () => {
  const f = await createReceiptOperationWorker({ bindings });
  try {
    await f.database.prepare('INSERT INTO auth_links(oai_user_id,user_id,created_at) VALUES(?,?,?)')
      .bind('old', f.owner.id, new Date().toISOString()).run();
    await f.control('/__test/hooks', phase === 'spend' ? { pauseBeforeSpend: true, releaseSpend: false } : { pauseNextCommit: true });
    const before = await f.tripRow();
    const pending = f.process(await f.processBody());
    await f.waitFor(async () => !!(await f.control('/__test/hooks'))[phase === 'spend' ? 'atSpend' : 'atCommit'], phase);
    const change = await f.database.prepare("UPDATE receipt_operations SET grant_kind='chatgpt',grant_ref='old'").run();
    assert.equal(change.meta.changes, 1);
    await f.control('/__test/hooks', { releaseSpend: true, proceed: true });
    assert.equal((await pending).status, 409);
    assert.equal((await f.control('/__test/provider')).calls, phase === 'spend' ? 0 : 1);
    assert.deepEqual(await f.tripRow(), before);
  } finally { await f.dispose(); }
});
