import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { FINANCIAL_FORMAT, FINANCIAL_FORMAT_HEADER, FINANCIAL_FORMAT_REQUIRED_HEADER } from '../lib/financial-format';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

test('a format-5 client cannot authorise a stale worker, including MCP, imports and queued uploads', async () => {
  const f = await createReceiptOperationWorker({ bindings: { TRIPTAB_REQUIRED_FINANCIAL_FORMAT: String(FINANCIAL_FORMAT) } });
  try {
    const before = await f.readLedger();
    const history = await f.historyCount();
    const body = await f.processBody();
    await f.control('/__test/hooks', { requiredFormat: '6' });
    const post = { method: 'POST', body: 'not parsed' };
    for (const path of ['/api/ledger', '/api/import', '/api/offline-expenses', '/api/invite', '/api/trip', '/api/receipt', '/api/account', '/api/remind']) {
      const response = await f.request(path, post);
      assert.equal(response.status, 426, path);
      assert.equal(response.headers.get(FINANCIAL_FORMAT_REQUIRED_HEADER), '6');
      assert.match(await response.text(), /Nothing was saved/);
    }
    assert.equal((await f.request('/api/ledger')).status, 426);
    for (const name of ['get_trip_ledger', 'create_holiday']) {
      const response = await f.worker.dispatchFetch(f.origin + '/mcp', {
        method: 'POST', headers: { 'content-type': 'application/json', 'oai-authenticated-user-id': f.owner.id,
          [FINANCIAL_FORMAT_HEADER]: '6' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
      });
      assert.equal(response.status, 426);
      assert.match(await response.text(), /Nothing was saved/);
    }
    assert.equal((await f.process(body)).status, 426);
    assert.equal((await f.tick()).disabled, true);
    assert.equal((await f.control('/__test/provider')).calls, 0);
    assert.deepEqual(await f.operations(), []);
    assert.equal((await f.database.prepare('SELECT COUNT(*) AS n FROM auth_rate_limits').first())?.n, 0);
    await f.control('/__test/hooks', { requiredFormat: 'invalid' });
    assert.equal((await f.request('/api/ledger', post)).status, 503);
    await f.control('/__test/hooks', { requiredFormat: String(FINANCIAL_FORMAT) });
    assert.equal(await f.historyCount(), history);
    assert.deepEqual(await f.readLedger(), before);
  } finally { await f.dispose(); }
});

test('the database interlock stops old writers and rolls their preceding batch statements back', async () => {
  const f = await createReceiptOperationWorker();
  try {
    const before = await f.readLedger();
    const db = f.database;
    const sql = await readFile(new URL('../scripts/freeze-trips.sql', import.meta.url), 'utf8');
    await db.batch(sql.split('--> statement-breakpoint').map(statement => db.prepare(statement.trim())));
    for (const statement of [
      "INSERT INTO trips (id,owner,data) SELECT 'second',owner,data FROM trips",
      "UPDATE trips SET data='{}'",
      'DELETE FROM trips',
      "INSERT OR REPLACE INTO trips (id,owner,data) SELECT id,owner,'{}' FROM trips",
    ]) {
      await assert.rejects(db.batch([db.prepare('UPDATE sync_state SET revision=revision+1'), db.prepare(statement)]), /Trip writes paused/);
      assert.deepEqual(await f.readLedger(), before);
    }
    const updated = structuredClone(before);
    updated.data.trips[0].name = 'Blocked rename';
    const response = await f.request('/api/ledger', { method: 'POST', body: JSON.stringify(updated) });
    assert.equal(response.status, 500);
    assert.deepEqual(await f.readLedger(), before);
  } finally { await f.dispose(); }
});
