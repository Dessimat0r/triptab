import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { adjustmentSchema, postedAdjustmentsSchema } from '../lib/adjustments';
import { itemTranslationsSchema, RECEIPT_LANGUAGES, tripLanguagePreferencesSchema } from '../lib/receipt-languages';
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

test('authenticated MCP percentage boundaries preserve storage and accept 50 travellers', async () => {
  const f = await createReceiptOperationWorker({
    bindings: { TRIPTAB_PRIVATE_ACCOUNTS: '[["op-owner","op-owner"],["op-other","op-other"]]' },
  });
  try {
    const start = await f.readLedger();
    const trip = start.data.trips[0];
    trip.members.push(...Array.from({ length: 48 }, (_, index) => ({ id: `member-${index}`, name: `Traveller ${index}` })));
    await f.saveLedger(start.data, start.revision);
    const before = await f.readLedger();
    const row = await f.tripRow(), history = await f.historyCount();
    const draft = before.data.trips[0].drafts[0];
    const members = trip.members.map(member => member.id);
    const percentages = Object.fromEntries(members.map(id => [id, 2]));
    const oversized = { ...percentages, extra: 2 };
    const mcp = async (change: Record<string, unknown>, revision = before.revision) => f.requestAs(
      { provider: { id: f.owner.id } }, '/mcp', { method: 'POST', body: json({
        jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_receipt_draft', arguments: {
          trip_id: f.tripId, revision, draft: { id: draft.id, ...change },
        } },
      }) },
    );
    const newItem = { id: 'item-1', name: 'Dinner', amount: 5000, members };
    for (const change of [
      { percentages: oversized },
      { metadataPatch: { percentages: oversized } },
      { upsertItems: [{ ...newItem, percentages: oversized }] },
      { percentages: { ...percentages, alice: -1 } },
      { metadataPatch: { percentages: { ...percentages, alice: 101 } } },
      { upsertItems: [{ ...newItem, percentages: { ...percentages, alice: '2' } }] },
    ]) {
      const response = await mcp(change);
      assert.equal(response.status, 200, 'MCP reports invalid tool arguments inside the result');
      const result = (await response.json() as { result: { isError: boolean; content: { text: string }[] } }).result;
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, /invalid percentages/i);
    }
    assert.deepEqual(await f.readLedger(), before);
    assert.deepEqual(await f.tripRow(), row);
    assert.equal(await f.historyCount(), history);

    const accepted = await mcp({ metadataPatch: { percentages }, upsertItems: [{ ...newItem, percentages }] });
    assert.equal(accepted.status, 200);
    const acceptedResult = (await accepted.json() as { result: { isError?: boolean; content: { text: string }[] } }).result;
    assert.equal(acceptedResult.isError, undefined, acceptedResult.content[0].text);
    const saved = await f.readLedger();
    assert.deepEqual(saved.data.trips[0].drafts[0].percentages, percentages);
    assert.deepEqual(saved.data.trips[0].drafts[0].items[0].percentages, percentages);
    const cleared = await mcp({ metadataPatch: { percentages: null } }, saved.revision);
    assert.equal((await cleared.json() as { result: { isError?: boolean } }).result.isError, undefined);
    const afterClear = (await f.readLedger()).data.trips[0].drafts[0];
    assert.equal(afterClear.percentages, undefined);
    assert.deepEqual(afterClear.items[0].percentages, percentages);
  } finally { await f.dispose(); }
});

test('adjustment maps apply existing cardinality limits before numeric validation', () => {
  const map = (size: number, value: number, prefix: string) =>
    Object.fromEntries(Array.from({ length: size }, (_, index) => [`${prefix}-${index}`, value]));
  const allocation = map(200, 1, 'item');
  const adjustment = { id: 'offer', kind: 'discount', amount: 200, scope: { type: 'items', itemIds: Object.keys(allocation) } };
  const exact = (size: number, value: number) => ({ ...adjustment, memberSplit: { mode: 'exact', amounts: map(size, value, 'member') } });
  const portions = (size: number, value: number) => ({
    ...adjustment, scope: { ...adjustment.scope, portions: map(size, value, 'item') },
  });
  const allocated = (size: number, value: number) => [{ ...adjustment, allocation: map(size, value, 'item') }];

  assert.equal(adjustmentSchema.safeParse(exact(50, 4)).success, true);
  assert.equal(adjustmentSchema.safeParse(portions(200, 1)).success, true);
  assert.equal(postedAdjustmentsSchema.safeParse(allocated(200, 1)).success, true);
  assert.equal(adjustmentSchema.safeParse(exact(50, -1)).success, false);
  assert.equal(adjustmentSchema.safeParse(portions(200, 0)).success, false);
  assert.equal(postedAdjustmentsSchema.safeParse(allocated(200, -1)).success, false);

  const cases = [
    [adjustmentSchema, exact(51, -1), ['memberSplit', 'amounts']],
    [adjustmentSchema, portions(201, 0), ['scope', 'portions']],
    [postedAdjustmentsSchema, allocated(201, -1), [0, 'allocation']],
  ] as const;
  for (const [schema, data, path] of cases) {
    const parsed = schema.safeParse(data);
    assert.equal(parsed.success, false);
    // Invalid numeric values would each report their own key in the path.
    assert.deepEqual(parsed.error?.issues.map(issue => issue.path), [path]);
  }
  // An unfinished draft can retain an unmatched allocation for someone to
  // review. The structural schema also reads already saved records.
  assert.deepEqual(adjustmentSchema.parse(allocated(201, 1)[0]).allocation, map(201, 1, 'item'));
});

test('language maps apply the supported language set and saved preference limit', () => {
  const translation = { text: '茶', sourceText: '茶', pairedText: '茶', provenance: 'user' };
  const translations = Object.fromEntries(RECEIPT_LANGUAGES.map(([code]) => [code, translation]));
  assert.equal(itemTranslationsSchema.safeParse(translations).success, true);
  assert.equal(itemTranslationsSchema.safeParse({ en: { ...translation, provenance: 'invalid' } }).success, false);
  const excessiveTranslations = itemTranslationsSchema.safeParse({ ...translations, 'extra-language': 0 });
  assert.equal(excessiveTranslations.success, false);
  assert.deepEqual(excessiveTranslations.error?.issues.map(issue => issue.path), [[]]);

  const itemVersions = Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [`item-${index}`, 'reading']));
  assert.equal(tripLanguagePreferencesSchema.safeParse({ itemVersions }).success, true);
  assert.equal(tripLanguagePreferencesSchema.safeParse({ itemVersions: { 'item-0': 'invalid' } }).success, false);
  const excessivePreferences = tripLanguagePreferencesSchema.safeParse({ itemVersions: { ...itemVersions, extra: 'invalid' } });
  assert.equal(excessivePreferences.success, false);
  assert.deepEqual(excessivePreferences.error?.issues.map(issue => issue.path), [['itemVersions']]);
});

test('nested object and record parsing spends exactly five confirmed issues, preserving paths and ordinary parse behaviour', () => {
  let visits = 0;
  const bad = z.number().superRefine((_, ctx) => {
    visits++;
    ctx.addIssue({ code:'custom', message:'Check amount.' });
  });
  const schema = z.object({ first:boundedArray(bad,20), nested:z.object({ entries:z.record(z.string(),bad) }) });
  const entries = Object.fromEntries(Array.from({length:20},(_,i)=>['member-'+i,i]));
  const data = { first:[1,2], nested:{entries} };
  assert.throws(()=>parseWithIssueLimit(schema,data),error=>{
    assert.ok(error instanceof z.ZodError);
    assert.deepEqual(error.issues.map(issue=>issue.path),[
      ['first',0],['first',1],['nested','entries','member-0'],['nested','entries','member-1'],['nested','entries','member-2'],
    ]);
    return true;
  });
  assert.equal(visits,5);
  visits=0;
  const ordinary=schema.safeParse(data);
  assert.equal(ordinary.success,false);
  if(!ordinary.success)assert.equal(ordinary.error.issues.length,22);
  assert.equal(visits,22);
});

test('a speculative union may exhaust its local remaining budget without preventing a valid alternative',()=>{
  let speculative=0, subsequent=0;
  const failing=z.string().superRefine((_,ctx)=>{speculative++;ctx.addIssue({code:'custom',message:'Speculative'});});
  const good=z.string().superRefine(()=>{subsequent++;});
  const choice=z.union([boundedArray(failing,20),boundedArray(good,20)]);
  const input=Array(20).fill('valid');
  assert.deepEqual(parseWithIssueLimit(choice,input),input);
  assert.equal(speculative,5);
  assert.equal(subsequent,20);
});

test('sparse receipt-language records preserve the exact existing keys and reject unsupported keys', () => {
  const pair={text:'Bread',sourceText:'Pain',pairedText:'Bread',sourceLanguage:'fr',provenance:'user'};
  const value={en:pair};
  const result=parseWithIssueLimit(itemTranslationsSchema,value);
  assert.deepEqual(result,value);
  assert.deepEqual(Object.keys(result),['en']);
  assert.deepEqual(parseWithIssueLimit(itemTranslationsSchema,{}),{});
  assert.throws(()=>parseWithIssueLimit(itemTranslationsSchema,{notSupported:pair}),z.ZodError);
});

test('bounded parsing refuses unsupported speculative graph nodes on every attempt',()=>{
  const lazy=z.object({value:z.lazy(()=>z.string())});
  const intersection=z.intersection(z.object({left:z.string()}),z.object({right:z.string()}));
  for(const schema of [lazy,intersection])for(let attempt=0;attempt<2;attempt++)
    assert.throws(()=>parseWithIssueLimit(schema,{}),/Unsupported schema in bounded validation/);
  assert.equal(lazy.safeParse({value:'valid'}).success,true);
  assert.equal(intersection.safeParse({left:'a',right:'b'}).success,true);
});

test('a failed union branch cannot spend the four confirmed sibling issues or the final issue budget',()=>{
  let failures=0, valid=0, final=0;
  const bad=z.number().superRefine((_,ctx)=>ctx.addIssue({code:'custom',message:'Check amount.'}));
  const first=z.string().superRefine((_,ctx)=>{failures++;ctx.addIssue({code:'custom',message:'Speculative'});});
  const second=z.string().superRefine(()=>{valid++;});
  const tail=z.string().superRefine((_,ctx)=>{final++;ctx.addIssue({code:'custom',message:'Final'});});
  const schema=z.object({prior:boundedArray(bad,20),choice:z.union([boundedArray(first,20),boundedArray(second,20)]),tail:boundedArray(tail,20)});
  assert.throws(()=>parseWithIssueLimit(schema,{prior:[1,2,3,4],choice:Array(20).fill('valid'),tail:Array(20).fill('bad')}),error=>{
    assert.ok(error instanceof z.ZodError);
    assert.deepEqual(error.issues.map(issue=>issue.path),[['prior',0],['prior',1],['prior',2],['prior',3],['tail',0]]);
    return true;
  });
  assert.equal(failures,1);assert.equal(valid,20);assert.equal(final,1);
});
