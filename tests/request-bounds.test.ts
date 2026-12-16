import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { boundedArray, parseWithIssueLimit } from '../lib/bounded-validation';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';
import { receiptFlowImage } from './helpers/receipt-flow-worker';
import { TRIPTAB_IMPORT_REQUEST_BYTES } from '../lib/import-export-limits';
import { FINANCIAL_FORMAT, FINANCIAL_FORMAT_HEADER } from '../lib/financial-format';

const json = (value: unknown, bytes?: number) => {
  const body = JSON.stringify(value);
  return bytes ? body + ' '.repeat(bytes - Buffer.byteLength(body)) : body;
};

test('array limits stop nested item parsers and issue collection stops at five confirmed errors', () => {
  let visits = 0;
  const element = z.string().superRefine((_, context) => {
    visits++;
    context.addIssue({ code: 'custom', message: 'Check this value.' });
  });
  const schema = z.object({ nested: z.object({ items: boundedArray(element, 20) }) });
  assert.throws(() => parseWithIssueLimit(schema, { nested: { items: Array(21).fill('item') } }), z.ZodError);
  assert.equal(visits, 0);
  assert.throws(() => parseWithIssueLimit(schema, { nested: { items: Array(20).fill('item') } }),
    error => error instanceof z.ZodError && error.issues.length === 5);
  assert.equal(visits, 5);
  const alternative = z.union([z.literal('one'), z.literal('two')]);
  assert.equal(parseWithIssueLimit(boundedArray(alternative, 20), Array(20).fill('two')).length, 20);
});

test('ledger limits precede writes, and malformed edits expose bounded, actionable issues', async () => {
  const f = await createReceiptOperationWorker();
  try {
    const before = await f.readLedger(), history = await f.historyCount();
    const post = (value: unknown) => f.request('/api/ledger', { method: 'POST', body: json(value) });
    const oversized = await f.request('/api/ledger', { method: 'POST', body: ' '.repeat(2_000_001) });
    assert.equal(oversized.status, 413);
    assert.ok((await oversized.text()).length < 128);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < 4; i++) controller.enqueue(new Uint8Array(500_001));
        controller.close();
      },
    });
    const streamed = await f.worker.dispatchFetch(f.origin + '/api/ledger', {
      method: 'POST', body: stream, duplex: 'half',
      headers: { origin: f.origin, cookie: `tt_session=${f.sessionToken}`, [FINANCIAL_FORMAT_HEADER]: String(FINANCIAL_FORMAT) },
    } as never);
    assert.equal(streamed.status, 413);
    assert.ok((await streamed.text()).length < 128);

    const tooMany = await post({ revision: before.revision, data: { trips: Array(201).fill({}) } });
    assert.equal(tooMany.status, 400);
    const collection = await tooMany.json() as { issues: { path: string; message: string }[] };
    assert.deepEqual(collection.issues.map(issue => issue.path), ['trips']);
    assert.match(collection.issues[0].message, /at most 200/);

    const trip = before.data.trips[0];
    const nested = await post({ revision: before.revision, data: { trips: [{ ...trip, drafts: [
      { ...trip.drafts[0], items: Array(201).fill({}) },
    ] }] } });
    assert.equal(nested.status, 400);
    const nestedBody = await nested.json() as typeof collection;
    assert.deepEqual(nestedBody.issues.map(issue => issue.path), ['trips → 1 → drafts → 1 → items']);
    assert.match(nestedBody.issues[0].message, /at most 200/);

    const malformed = await post({ revision: before.revision, data: { trips: Array(100).fill({
      kind: 'private-input-marker', currency: 'private-input-marker', members: [{}],
    }) } });
    assert.equal(malformed.status, 400);
    const body = await malformed.text();
    assert.ok(Buffer.byteLength(body) < 1024);
    assert.doesNotMatch(body, /private-input-marker/);
    assert.equal((JSON.parse(body) as typeof collection).issues.length, 5);
    assert.deepEqual(await f.readLedger(), before);
    assert.equal(await f.historyCount(), history);
  } finally { await f.dispose(); }
});

test('ledger, import, offline sync and receipt upload accept supported byte limits', async () => {
  const f = await createReceiptOperationWorker();
  try {
    const before = await f.readLedger();
    const update = structuredClone(before);
    update.data.trips[0].name = 'At the ledger limit';
    const ledger = await f.request('/api/ledger', { method: 'POST', body: json(update, 2_000_000) });
    assert.equal(ledger.status, 200, await ledger.text());

    const trip = { ...before.data.trips[0], id: 'import-at-limit', drafts: [] };
    const imported = await f.request('/api/import', {
      method: 'POST', body: json({ accountId: f.owner.id, trip, memberId: 'alice' }, TRIPTAB_IMPORT_REQUEST_BYTES),
    });
    assert.equal(imported.status, 200, await imported.text());

    const expense = { id: 'offline-at-limit', title: 'Dinner', payer: 'alice', currency: 'GBP', date: '2026-01-01',
      tax: 0, tip: 0, discount: 0, items: [{ id: 'meal', name: 'Dinner', members: ['alice'], amount: 100 }] };
    const synced = await f.request('/api/offline-expenses', {
      method: 'POST', body: json({ accountId: f.owner.id, tripId: f.tripId, expense }, 128_000),
    });
    assert.equal(synced.status, 200, await synced.text());

    const image = new Uint8Array(5 * 1024 * 1024);
    image.set(receiptFlowImage);
    const uploaded = await f.request(`/api/receipt?tripId=${f.tripId}`, {
      method: 'POST', headers: { 'content-type': 'image/png' }, body: image,
    });
    assert.equal(uploaded.status, 200, await uploaded.text());
    const after = await f.readLedger();
    assert.equal(after.data.trips.find(t => t.id === f.tripId)?.expenses[0].id, expense.id);
    assert.ok(after.data.trips.some(t => t.id === trip.id));
  } finally { await f.dispose(); }
});

test('invalid JSON, D1, R2, conflict, authentication, permissions and version failures retain their classes', async () => {
  const f = await createReceiptOperationWorker({
    bindings: { TRIPTAB_PRIVATE_ACCOUNTS: '[["op-owner","op-owner"],["op-other","op-other"]]' },
  });
  try {
    const before = await f.readLedger(), history = await f.historyCount();
    const malformed = await f.request('/api/ledger', { method: 'POST', body: '{' });
    assert.equal(malformed.status, 400);

    const changed = structuredClone(before);
    changed.data.trips[0].name = 'Change during D1 failure';
    await f.control('/__test/hooks', { failNextCommit: 'before' });
    const failed = await f.request('/api/ledger', { method: 'POST', body: json(changed) });
    assert.equal(failed.status, 500);
    const failure = await failed.text();
    assert.match(failure, /try again shortly/i);
    assert.doesNotMatch(failure, /D1|commit|check your entries/i);
    assert.deepEqual(await f.readLedger(), before);
    assert.equal(await f.historyCount(), history);

    await f.control('/__test/hooks', { failNextReceiptPut: true });
    const failedUpload = await f.request(`/api/receipt?tripId=${f.tripId}`, {
      method: 'POST', headers: { 'content-type': 'image/png' }, body: receiptFlowImage,
    });
    assert.equal(failedUpload.status, 503);
    const uploadFailure = await failedUpload.text();
    assert.match(uploadFailure, /try again/i);
    assert.doesNotMatch(uploadFailure, /R2_ERROR/);
    const historyAfterUploadCleanup = await f.historyCount();

    const conflict = await f.request('/api/ledger', { method: 'POST', body: json({ ...changed, revision: changed.revision + 1 }) });
    assert.equal(conflict.status, 409);

    const previousClient = await f.worker.dispatchFetch(f.origin + '/api/ledger', { method: 'POST', body: '{' });
    assert.equal(previousClient.status, 426);
    const unauthenticated = await f.worker.dispatchFetch(f.origin + '/api/ledger', {
      method: 'POST', body: '{', headers: { origin: f.origin, [FINANCIAL_FORMAT_HEADER]: String(FINANCIAL_FORMAT) },
    });
    assert.equal(unauthenticated.status, 401);
    await f.createAccount({ id: 'op-other', email: 'other@example.test', name: 'Other' });
    const forbidden = await f.requestAs({ provider: { id: 'op-other' } }, '/api/ledger', { method: 'POST', body: json(changed) });
    assert.equal(forbidden.status, 403);
    assert.deepEqual(await f.readLedger(), before);
    assert.equal(await f.historyCount(), historyAfterUploadCleanup);
    assert.equal((await f.database.prepare("SELECT COUNT(*) AS n FROM receipts WHERE state = 'active'").first<{ n: number }>())?.n, 1);
  } finally { await f.dispose(); }
});
