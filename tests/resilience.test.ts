import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { findLikelyDuplicates } from '../lib/duplicates';
import { calculationHealth } from '../lib/calculation-health';
import { adoptLegacyUnsavedEntry, checkpointRelation, clearUnsavedEntry, readUnsavedEntries, writeUnsavedEntry, persistManualPhotoBasis } from '../lib/unsaved-entry';
import { validateLedger, type Expense, type Trip } from '../lib/model';

const members = [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }];
const entry = (id: string, title: string, amount: number, overrides: Partial<Expense> = {}): Expense => ({ id, title, date: '2026-11-06', time: '19:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'a', tax: 0, tip: 0, discount: 0, items: [{ id: `${id}-i`, name: title, amount, members: ['a', 'b'] }], ...overrides });
const trip = (expenses: Expense[]): Trip => ({ id: 't', name: 'Trip', currency: 'GBP', members, expenses, drafts: [], payments: [] });

test('F-09: the same restaurant bill entered twice is flagged; different days, amounts and names are not', () => {
  const saved = trip([entry('one', 'Pizza Express', 4520, { payer: 'b' })]);
  assert.deepEqual(findLikelyDuplicates(saved, entry('two', 'PIZZA EXPRESS!', 4520)).map(match => match.id), ['one']);
  assert.deepEqual(findLikelyDuplicates(saved, entry('two', 'Pizza Express Soho', 4540)).map(match => match.id), ['one'], 'within 1% and a contained name');
  assert.deepEqual(findLikelyDuplicates(saved, entry('two', 'Pizza Express', 4520, { date: '2026-11-07' })), [], 'different day');
  assert.deepEqual(findLikelyDuplicates(saved, entry('two', 'Pizza Express', 5200)), [], 'different amount');
  assert.deepEqual(findLikelyDuplicates(saved, entry('two', 'Taxi', 4520)), [], 'same total, unrelated name');
  assert.deepEqual(findLikelyDuplicates(saved, entry('one', 'Pizza Express', 4520)), [], 'editing the entry itself');
  // A second scan of one receipt matches on the printed total even if names differ.
  const scanned = trip([entry('scan1', 'Tesco Express', 450, { receiptScan: { version: 1, printedTotal: 450, status: 'matched', warnings: [] } })]);
  assert.equal(findLikelyDuplicates(scanned, entry('scan2', 'Groceries', 450, { receiptScan: { version: 1, printedTotal: 450, status: 'matched', warnings: [] } })).length, 1);
});

test('F-20: a broken legacy expense is named; the rest still totals, marked incomplete', () => {
  const valid = validateLedger({ trips: [trip([entry('ok', 'Dinner', 2000), entry('ok2', 'Lunch', 1000)])] }).trips[0];
  const broken = { ...valid, expenses: [...valid.expenses, { ...entry('bad', 'Old receipt', 500), currency: 'EUR' as const }] };
  const health = calculationHealth(broken);
  assert.deepEqual(health.failing.map(value => value.id), ['bad']);
  assert.match(health.failing[0].message, /exchange rate|bank charge/);
  assert.equal(health.partialSpent, 3000);
  assert.deepEqual(calculationHealth(valid).failing, []);
});

async function drafts<T extends { id: string } = { id: string }>(storage: Storage, accountId: string, tripId: string) {
  return (await readUnsavedEntries<T>(storage, accountId, tripId)).drafts;
}

test('F-18: unsaved entries are kept per account and trip, and storage failures never throw', async () => {
  const values = new Map<string, string>();
  const storage = { getItem: (k: string) => values.get(k) ?? null, setItem: (k: string, v: string) => { values.set(k, v); }, removeItem: (k: string) => { values.delete(k); } } as unknown as Storage;
  const owner = { accountId: 'gary', tripId: 't', entryId: 'draft-1', revision: null };
  const draft = { id: 'draft-1', title: 'Coffee' };
  assert.equal(await writeUnsavedEntry(storage, owner, draft, { now: new Date('2026-11-06T10:00:00Z') }), 'committed');
  const [stored] = await drafts(storage, 'gary', 't');
  assert.equal(stored.savedAt, '2026-11-06T10:00:00.000Z');
  assert.deepEqual(stored.entry, draft);
  assert.deepEqual(stored.ownership, { accountId: owner.accountId, tripId: owner.tripId, entryId: owner.entryId, revision: owner.revision });
  assert.deepEqual(await drafts(storage, 'sam', 't'), []);
  assert.deepEqual(await drafts(storage, 'gary', 'other'), []);
  const broken = { getItem() { throw Error('blocked'); } } as unknown as Storage;
  assert.equal(await writeUnsavedEntry(broken, { ...owner, tripId: 'blocked', revision: null }, draft), 'unavailable');
  assert.equal((await readUnsavedEntries(broken, 'gary', 'blocked')).available, false);
  // A committed slot stays readable and comparable without localStorage.
  assert.deepEqual((await drafts(broken, 'gary', 't'))[0].entry, draft);
  assert.equal(await clearUnsavedEntry(broken, owner), 'committed');
  values.set('triptab:unsaved-entry:v2:gary:t', JSON.stringify({ ...stored, generation: 'old', accountId: 'gary', tripId: 't' }));
  assert.deepEqual(await drafts(storage, 'gary', 't'), [], 'an older bundle cannot restore the discarded slot');
});

test('clearing a recoverable draft requires the matching account, trip, entry and revision', async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => { values.delete(key); },
  } as unknown as Storage;
  const draft = { id: 'draft', title: 'Coffee' };
  const owner = { accountId: 'alice', tripId: 'holiday', entryId: draft.id, revision: null };
  const now = new Date('2026-11-06T10:00:00Z');
  assert.equal(await writeUnsavedEntry(storage, owner, draft, { now }), 'committed');
  assert.equal(await writeUnsavedEntry(storage, { ...owner, tripId: 'other-holiday', revision: null }, draft, { now }), 'committed');
  assert.equal(await writeUnsavedEntry(storage, { ...owner, accountId: 'bob', revision: null }, draft, { now }), 'committed');
  assert.equal(await clearUnsavedEntry(storage, { ...owner, accountId: 'bob' }), 'changed');
  assert.equal(await clearUnsavedEntry(storage, { ...owner, tripId: 'other-holiday' }), 'changed');
  assert.equal(await clearUnsavedEntry(storage, { ...owner, entryId: 'untouched-new-editor' }), 'changed');
  const stale = { ...owner };
  const latest = { ...draft, title: 'New title' };
  assert.equal(await writeUnsavedEntry(storage, owner, latest, { now }), 'committed');
  assert.notEqual(owner.revision, stale.revision, 'writes at the same timestamp have distinct generations');
  assert.equal(await clearUnsavedEntry(storage, stale), 'changed');
  assert.deepEqual((await drafts(storage, 'alice', 'holiday'))[0].entry, latest);
  assert.equal(await clearUnsavedEntry(storage, owner), 'committed');
  assert.deepEqual(await drafts(storage, 'alice', 'holiday'), []);
  assert.equal(await writeUnsavedEntry(storage, stale, draft), 'changed', 'a stale editor cannot reacquire an empty slot');
  assert.deepEqual((await drafts(storage, 'alice', 'other-holiday'))[0].entry, draft);
  assert.deepEqual((await drafts(storage, 'bob', 'holiday'))[0].entry, draft);
});

test('a dismissed legacy snapshot stays dismissed after a timestamp-only rewrite', async () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  } as unknown as Storage;
  const key = 'triptab:unsaved-entry:v1:alice:older';
  const legacy = (title: string, savedAt: string) => JSON.stringify({ entry: { id: 'draft', title }, savedAt });
  values.set(key, legacy('Original', '2026-11-06T10:00:00.000Z'));
  const [original] = await drafts<{ id: string; title: string }>(storage, 'alice', 'older');
  assert.equal(await adoptLegacyUnsavedEntry(storage, original, () => true), 'committed');
  values.set(key, legacy('Legacy edit', '2026-11-06T10:01:00.000Z'));
  const [, competing] = await drafts(storage, 'alice', 'older');
  assert.equal(await clearUnsavedEntry(storage, competing.ownership), 'committed');
  values.set(key, legacy('Legacy edit', '2026-11-06T10:02:00.000Z'));
  assert.deepEqual((await drafts<{ id: string; title: string }>(storage, 'alice', 'older')).map(draft => draft.entry.title), ['Original']);
  values.set(key, legacy('New legacy content', '2026-11-06T10:02:00.000Z'));
  assert.deepEqual((await drafts<{ id: string; title: string }>(storage, 'alice', 'older')).map(draft => draft.entry.title), ['Original', 'New legacy content']);
});

test('checkpoint discard follows the same publication but preserves a later edit', async () => {
  const entry = { id: 'draft', title: 'Checkpoint' };
  const owner = { accountId: 'alice', tripId: 'checkpoint', entryId: entry.id, revision: null };
  assert.equal(await writeUnsavedEntry(undefined, owner, entry), 'committed');
  const original = { ...owner };
  const publication = { editor: 'tab-editor', version: 1 };
  assert.equal(await writeUnsavedEntry(undefined, owner, entry, { publication, checkpointToken: 'first' }), 'committed');
  assert.equal(await clearUnsavedEntry(undefined, original, () => true, publication), 'committed',
    'a checkpoint published during confirmation is part of the discard');

  const snapshot = await readUnsavedEntries(undefined, owner.accountId, owner.tripId);
  const latest = { ...owner, revision: snapshot.vacancy };
  assert.equal(await writeUnsavedEntry(undefined, latest, entry, { publication: { ...publication, version: 2 }, checkpointToken: 'first' }), 'committed');
  const [shared] = (await readUnsavedEntries(undefined, owner.accountId, owner.tripId)).drafts;
  assert.equal(checkpointRelation(shared, { ...shared, token: 'first', ownership: original, publication: { editor: 'prior-editor', version: 1 } }), 'published');
  assert.equal(await clearUnsavedEntry(undefined, original, () => true, publication), 'changed',
    'a later publication cannot be discarded by a stale confirmation');
});

test('F-17: bills have their own limit, so many bills do not block holidays; messages are friendly', async () => {
  const { MAX_OPEN_BILLS, MAX_OPEN_HOLIDAYS } = await import('../lib/model');
  const bill = (index: number): Trip => ({ id: `b${index}`, kind: 'bill', name: `Bill ${index}`, currency: 'GBP', members, expenses: [], drafts: [], payments: [] });
  const holiday = (index: number): Trip => ({ id: `h${index}`, name: `Holiday ${index}`, currency: 'GBP', members, expenses: [], drafts: [], payments: [] });
  const full = [...Array.from({ length: MAX_OPEN_BILLS }, (_, i) => bill(i)), ...Array.from({ length: MAX_OPEN_HOLIDAYS }, (_, i) => holiday(i))];
  assert.equal(validateLedger({ trips: full }).trips.length, 150, '100 bills and 50 holidays are both allowed');
  assert.throws(() => validateLedger({ trips: [...full, bill(999)] }), /100 open bills.*Remove a settled bill from your list/);
  assert.throws(() => validateLedger({ trips: [...full.slice(0, 100), ...full.slice(100), holiday(999)] }), /50 open holidays/);
  assert.doesNotThrow(() => validateLedger({ trips: [...Array.from({ length: 60 }, (_, i) => bill(i)), holiday(1)] }), 'the old combined limit of 50 no longer blocks a holiday');
});

test('F-17: restoring is limited per kind, with a friendly message', async () => {
  const { storage } = await import('./helpers/sqlite-d1');
  const { setTripArchived } = await import('../lib/trip-lifecycle');
  const { MAX_OPEN_BILLS } = await import('../lib/model');
  const database = await storage();
  database.sqlite.prepare('INSERT INTO profiles (id,email,display_name,created_at) VALUES (?,?,?,?)').run('owner', 'o@example.test', 'Owner', '2026-11-06');
  const insert = database.sqlite.prepare('INSERT INTO trips(id,owner,data) VALUES(?,?,?)');
  for (let i = 0; i < MAX_OPEN_BILLS; i++) insert.run(`b${i}`, 'owner', JSON.stringify({ id: `b${i}`, kind: 'bill', name: `B${i}`, currency: 'GBP', members, expenses: [], drafts: [], payments: [] }));
  insert.run('archived-bill', 'owner', JSON.stringify({ id: 'archived-bill', kind: 'bill', name: 'Old bill', currency: 'GBP', members, expenses: [], drafts: [], payments: [] }));
  insert.run('archived-holiday', 'owner', JSON.stringify({ id: 'archived-holiday', name: 'Old holiday', currency: 'GBP', members, expenses: [], drafts: [], payments: [] }));
  database.sqlite.prepare('INSERT INTO trip_archives(user_id,trip_id,archived_at) VALUES (?,?,?)').run('owner', 'archived-bill', '2026-11-01');
  database.sqlite.prepare('INSERT INTO trip_archives(user_id,trip_id,archived_at) VALUES (?,?,?)').run('owner', 'archived-holiday', '2026-11-01');
  const actor = { id: 'owner', displayName: 'Owner' };
  await assert.rejects(setTripArchived(database.asD1(), actor, 'archived-bill', false), /100 open bills/);
  assert.deepEqual(await setTripArchived(database.asD1(), actor, 'archived-holiday', false), { archived: false }, 'a holiday restores despite 100 open bills');
});

test('new expense adjustment form is part of the same owned transactional checkpoint', async () => {
  const { initialAdjustmentFormValues, projectAdjustmentForm, restoreAdjustmentForm } = await import('../lib/adjustment-form-recovery');
  const original = entry('typed-form-draft', 'Private manual expense', 1200);
  const form = {id:'charge-form',kind:'charge' as const};
  const values = {...initialAdjustmentFormValues(form,original.currency),amountText:'1000001,25',scopeType:'receipt' as const};
  const checkpoint = projectAdjustmentForm(form,values,original,members,'GBP')!;
  const owner = {accountId:'form-owner',tripId:'form-trip',entryId:original.id,revision:null as string|null};
  assert.equal(await writeUnsavedEntry(undefined,owner,original,{adjustmentForm:checkpoint}),'committed');
  const read = async () => (await readUnsavedEntries<Expense>(undefined,owner.accountId,owner.tripId)).drafts[0];
  const stored = await read();
  assert.deepEqual(stored.adjustmentForm,checkpoint);
  assert.deepEqual(restoreAdjustmentForm(stored.adjustmentForm,stored.entry,members,'GBP')?.resume,values);
  assert.equal(stored.entry.adjustments,undefined);
  assert.deepEqual((await readUnsavedEntries(undefined,'other-account',owner.tripId)).drafts,[]);
  const stale = {...owner};
  const corrected = {...checkpoint,changes:{...checkpoint.changes,amountText:'1.25'}};
  assert.equal(await writeUnsavedEntry(undefined,owner,original,{adjustmentForm:corrected}),'committed');
  assert.equal(await writeUnsavedEntry(undefined,stale,original,{adjustmentForm:checkpoint}),'changed');
  assert.equal(await writeUnsavedEntry(undefined,owner,original,{adjustmentForm:null}),'unavailable');
  assert.deepEqual((await read()).adjustmentForm,corrected);
  // Explicit cancellation publishes the same entry without a pending form.
  assert.equal(await writeUnsavedEntry(undefined,owner,original),'committed');
  assert.equal((await read()).adjustmentForm,undefined);
  assert.equal(await clearUnsavedEntry(undefined,owner),'committed');
});

test('photo basis forces a blank manual editor into the existing shared recovery slot before any dispatch',async()=>{
  const values=new Map<string,string>();
  const storage={length:0,key:()=>null,getItem:key=>values.get(key)??null,setItem:(key,value)=>{values.set(key,value)},removeItem:key=>{values.delete(key)},clear:()=>values.clear()} satisfies Storage;
  const blank=entry('blank-photo','',0);
  const owner={accountId:'photo-owner',tripId:'photo-trip',entryId:blank.id,revision:null,unclaimed:true};
  const checkpoints:(string|undefined)[]=[];
  const current=()=>true;
  assert.equal(await persistManualPhotoBasis(storage,owner,blank,{editor:'a',version:1},undefined,current,token=>checkpoints.push(token)),true);
  assert.equal((await drafts<Expense>(storage,owner.accountId,owner.tripId))[0].entry.id,blank.id);
  const competing={...owner,entryId:'different',revision:null,unclaimed:true};
  assert.equal(await persistManualPhotoBasis(storage,competing,entry('different','Other',500),{editor:'b',version:1},undefined,current,()=>{}),false);
  assert.equal((await drafts<Expense>(storage,owner.accountId,owner.tripId))[0].entry.id,blank.id);
  assert.equal(await persistManualPhotoBasis(storage,owner,{...blank,receiptId:'existing-photo'},{editor:'a',version:2},undefined,current,()=>{}),false);
  assert.equal(await persistManualPhotoBasis(storage,owner,blank,{editor:'a',version:2},undefined,()=>false,()=>{}),false);
});
