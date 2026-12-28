import assert from 'node:assert/strict';
import test from 'node:test';
import { applySavedExpenseEdit, bindSavedExpenseDraftSession, captureAccountManualRecoveryCopies, clearAccountManualRecoveryCopies, captureAccountSavedExpenseEdits, clearAccountSavedExpenseEdits, clearRevertedSavedExpenseEdit, clearSavedExpenseEditIfCurrent, purgeUnavailableExpenseEdits, readSavedExpenseEdit, savedExpenseDraftSessionIsCurrent, savedExpenseEditDiffers, savedExpenseEdits, savedExpenseLogoutEpoch, writeSavedExpenseEdit, writePendingUnsavedEntry, readPendingUnsavedEntries, clearPendingUnsavedEntry } from '../lib/unsaved-entry';
import { mergeExpenseEdits } from '../lib/expense-merge';
import type { Expense, Trip } from '../lib/model';

const base: Expense = { id: 'bill-entry', title: 'Manual dinner', date: '2026-12-01', time: '19:00', timezone: 'Europe/London',
  currency: 'GBP', payer: 'a', tax: 0, tip: 0, discount: 0,
  items: [{ id: 'line', name: 'Dinner', amount: 2020, members: ['a', 'b'] }] };
const mine: Expense = { ...base, title: 'My dinner edit', items: [{ ...base.items[0], amount: 2323 }] };
const now = new Date('2026-12-03T09:00:00.000Z');
function store() {
  const entries = new Map<string, string>();
  const storage = { get length() { return entries.size; }, key: (index: number) => Array.from(entries.keys())[index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => entries.set(key, value),
    removeItem: (key: string) => { entries.delete(key); }, clear: () => entries.clear() } satisfies Storage;
  return { storage, entries };
}

test('TT-07: saved manual edits are allowlisted, scoped, revisioned and expire', () => {
  const { storage, entries } = store();
  // Extra runtime values can never ride along with the saved manual edit.
  assert.ok(writeSavedExpenseEdit(storage, 'a:1', 'trip', base,
    { ...mine, raw: 'private-OCR', image: 'blob:private' } as Expense, 10, now));
  const [contents] = entries.values();
  assert.doesNotMatch(contents, /private-OCR|blob:private/);
  assert.equal(readSavedExpenseEdit(storage, 'a:1', 'trip', base.id, now.getTime())?.revision, 10);
  for (const [accountId, tripId, expenseId] of [['other', 'trip', base.id], ['a:1', 'other', base.id], ['a:1', 'trip', 'other']])
    assert.equal(readSavedExpenseEdit(storage, accountId, tripId, expenseId, now.getTime()), null);
  assert.equal(writeSavedExpenseEdit(storage, 'a:1', 'trip', { ...base, receiptId: 'photo' }, mine, 10, now), null);
  assert.equal(writeSavedExpenseEdit(storage, 'a:1', 'trip', base, { ...mine, source: 'ai' }, 10, now), null);
  assert.equal(readSavedExpenseEdit(storage, 'a:1', 'trip', base.id, now.getTime() + 7 * 86400_000), null);
  assert.equal(entries.size, 0);
});

test('TT-07: same authoritative ledger scope prunes moved, deleted or already saved edits only', () => {
  const { storage, entries } = store();
  const trip: Trip = { id: 'trip', ownerId: 'owner', name: 'Trip', currency: 'GBP', expenses: [mine],
    payments: [], drafts: [], members: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] };
  assert.ok(writeSavedExpenseEdit(storage, 'owner', trip.id, base, mine, 1));
  assert.ok(writeSavedExpenseEdit(storage, 'other', trip.id, base, mine, 1));
  purgeUnavailableExpenseEdits(storage, 'owner', [trip]);
  assert.equal(savedExpenseEdits(storage, 'owner', trip.id).length, 0);
  assert.equal(savedExpenseEdits(storage, 'other', trip.id).length, 1, 'never reads or purges another account');
  assert.ok(writeSavedExpenseEdit(storage, 'owner', trip.id, base, mine, 1));
  purgeUnavailableExpenseEdits(storage, 'owner', [{ ...trip, id: 'moved-trip', expenses: [base] }]);
  assert.equal(entries.size, 1, 'a record in a different trip cannot be recovered into that trip');
});

test('TT-07: reverting an edit clears only this editor’s persisted write', () => {
  const { storage } = store();
  const sameMillisecond = new Date();
  const first = writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 1, sameMillisecond)!;
  const second = writeSavedExpenseEdit(storage, 'owner', 'trip', base, { ...mine, title: 'Other browser edit' }, 2, sameMillisecond, first.generation)!;
  assert.notEqual(first.generation, second.generation, 'ownership cannot rely on wall clock precision');
  assert.equal(writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 3, sameMillisecond), null, 'clean original editor never owns another draft');
  assert.equal(writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 3, sameMillisecond, first.generation), null, 'older tab cannot overwrite a newer draft');
  assert.equal(clearSavedExpenseEditIfCurrent(storage, first), false, 'stale close or banner discard cannot delete newer generation');
  assert.equal(clearRevertedSavedExpenseEdit(storage, 'owner', 'trip', base, base, first.generation), true);
  assert.equal(readSavedExpenseEdit(storage, 'owner', 'trip', base.id)?.changes.title, 'Other browser edit');
  assert.equal(clearRevertedSavedExpenseEdit(storage, 'owner', 'trip', base, base, second.generation), true);
  assert.equal(readSavedExpenseEdit(storage, 'owner', 'trip', base.id), null);
});

test('TT-07: successful logout rotates only the active account’s draft epoch and clears its drafts', () => {
  const { storage } = store();
  const existing = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage } });
  try {
    assert.ok(writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 1));
    assert.ok(writeSavedExpenseEdit(storage, 'other', 'trip', base, mine, 1));
    const before = savedExpenseLogoutEpoch(storage, 'owner');
    const activeSession = bindSavedExpenseDraftSession(storage, null, 'owner');
    const otherBefore = savedExpenseLogoutEpoch(storage, 'other');
    clearAccountSavedExpenseEdits('owner');
    assert.notEqual(savedExpenseLogoutEpoch(storage, 'owner'), before);
    assert.equal(bindSavedExpenseDraftSession(storage, activeSession, 'owner'), activeSession, 'same-profile refresh cannot adopt the new epoch');
    assert.equal(savedExpenseDraftSessionIsCurrent(storage, activeSession, 'owner'), false, 'opening after logout cannot revive a stale session');
    const signedInAgain = bindSavedExpenseDraftSession(storage, null, 'owner');
    assert.equal(savedExpenseDraftSessionIsCurrent(storage, signedInAgain, 'owner'), true);
    assert.equal(savedExpenseLogoutEpoch(storage, 'other'), otherBefore);
    assert.equal(readSavedExpenseEdit(storage, 'owner', 'trip', base.id), null);
    assert.ok(readSavedExpenseEdit(storage, 'other', 'trip', base.id));
  } finally {
    if (existing) Object.defineProperty(globalThis, 'window', existing);
    else delete (globalThis as { window?: Window }).window;
  }
});

test('TT-07: projection rehydrates with fresh metadata and existing three-way conflicts', () => {
  const { storage } = store();
  writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 1, now);
  const draft = readSavedExpenseEdit(storage, 'owner', 'trip', base.id, now.getTime())!;
  const latest: Expense = { ...base, title: 'Their edit', tip: 100, languageViewId: 'server-metadata' };
  const actual = mergeExpenseEdits(applySavedExpenseEdit(latest, draft.base), applySavedExpenseEdit(latest, draft.changes), latest);
  assert.deepEqual(actual.conflicts.map(value => value.key), ['title']);
  const resolved = mergeExpenseEdits(applySavedExpenseEdit(latest, draft.base), applySavedExpenseEdit(latest, draft.changes), latest, { title: 'mine' });
  assert.equal(resolved.merged.title, mine.title);
  assert.equal(resolved.merged.tip, 100);
  assert.equal(resolved.merged.languageViewId, 'server-metadata');
  assert.equal(resolved.merged.items[0].amount, 2323);
});

test('photo-linked manual edits never project a local attachment or replace another attachment', () => {
  const { storage } = store();
  const original = { ...base, receiptId: 'photo' };
  const edited = { ...mine, receiptId: 'photo' };
  const owner = writeSavedExpenseEdit(storage, 'owner', 'trip', original, edited, 10);
  assert.ok(owner);
  const [draft] = savedExpenseEdits(storage, 'owner', 'trip');
  assert.equal(draft.attachment, 'photo');
  assert.ok(!('receiptId' in draft.changes));
  assert.equal(applySavedExpenseEdit({ ...base, receiptId: 'server' }, draft.changes).receiptId, 'server');
  assert.equal(writeSavedExpenseEdit(storage, 'owner', 'trip', original, mine, 10, new Date(), owner.generation), null);
  assert.equal(savedExpenseEdits(storage, 'owner', 'trip')[0].generation, owner.generation);
});

test('saved edit storage refusal leaves its exact prior generation and does not report successful removal', () => {
  const { storage, entries } = store();
  const owned = writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 1)!;
  const [before] = entries.values();
  storage.setItem = () => { throw new DOMException('Quota refused', 'QuotaExceededError'); };
  assert.equal(writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 2, new Date(), owned.generation, { 'item:line': '1000001' }), null);
  assert.equal([...entries.values()][0], before);
  assert.equal(savedExpenseEditDiffers(base, mine), true);
  assert.equal(savedExpenseEditDiffers(base, base), false);
  storage.removeItem = () => { throw new Error('Removal refused'); };
  assert.equal(clearRevertedSavedExpenseEdit(storage, 'owner', 'trip', base, base, owned.generation), false);
  assert.equal([...entries.values()][0], before);
});

test('an otherwise unchanged saved expense retains a pending adjustment form without applying it', async () => {
  const { initialAdjustmentFormValues, projectAdjustmentForm, restoreAdjustmentForm } = await import('../lib/adjustment-form-recovery');
  const { savedExpenseStillNeedsRecovery } = await import('../lib/unsaved-entry');
  const {storage} = store();
  const members = [{id:'a'},{id:'b'}];
  const draft = {id:'pending-adjustment',kind:'charge' as const};
  const values = {...initialAdjustmentFormValues(draft,base.currency),label:'My service',amountText:'.'};
  const checkpoint = projectAdjustmentForm(draft,values,base,members,'GBP')!;
  const owned = writeSavedExpenseEdit(storage,'owner','trip',base,base,1,new Date(),undefined,{},checkpoint)!;
  const stored = readSavedExpenseEdit(storage,'owner','trip',base.id)!;
  assert.deepEqual(stored.adjustmentForm,checkpoint);
  assert.equal(savedExpenseStillNeedsRecovery(stored,base),true);
  assert.equal(stored.changes.adjustments,undefined);
  assert.deepEqual(restoreAdjustmentForm(stored.adjustmentForm,applySavedExpenseEdit(base,stored.changes),members,'GBP')?.resume,values);
  assert.equal(writeSavedExpenseEdit(storage,'owner','trip',base,base,2,new Date(),owned.generation,{},null),null);
  assert.deepEqual(readSavedExpenseEdit(storage,'owner','trip',base.id)?.adjustmentForm,checkpoint);
  assert.equal(clearRevertedSavedExpenseEdit(storage,'owner','trip',base,base,owned.generation,{},checkpoint),false);
  assert.equal(clearRevertedSavedExpenseEdit(storage,'owner','trip',base,base,owned.generation),true);
  assert.equal(readSavedExpenseEdit(storage,'owner','trip',base.id),null);
});

test('an unreadable stored adjustment form blocks recovery rather than dropping the earlier expense edit', async () => {
  const { initialAdjustmentFormValues, projectAdjustmentForm } = await import('../lib/adjustment-form-recovery');
  const { savedExpenseStillNeedsRecovery } = await import('../lib/unsaved-entry');
  const {storage, entries} = store();
  const draft = {id:'pending',kind:'charge' as const};
  const checkpoint = projectAdjustmentForm(draft,{...initialAdjustmentFormValues(draft,base.currency),amountText:'.'},base,[{id:'a'},{id:'b'}],'GBP')!;
  const owned = writeSavedExpenseEdit(storage,'owner','trip',base,base,1,new Date(),undefined,{},checkpoint)!;
  const [key, raw] = [...entries.entries()][0];
  const malformed = JSON.stringify({...JSON.parse(raw),adjustmentForm:{version:999}});
  storage.setItem(key, malformed);
  const stored = readSavedExpenseEdit(storage,'owner','trip',base.id)!;
  assert.equal(stored.adjustmentForm,null);
  assert.equal(savedExpenseStillNeedsRecovery(stored,base),true);
  assert.equal(storage.getItem(key),malformed);
  assert.equal(writeSavedExpenseEdit(storage,'owner','trip',base,base,2,new Date(),owned.generation,{},null),null);
  assert.equal(storage.getItem(key),malformed);
  assert.equal(clearSavedExpenseEditIfCurrent(storage,owned),true);
});

test('new manual tab checkpoint quota refusal preserves prior exact bytes and competing drafts',()=>{
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
  const {storage,entries}=store();
  Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
  try {
    const owner={accountId:'owner',tripId:'trip',entryId:base.id,revision:null};
    const first=writePendingUnsavedEntry(owner,mine,{'item:line':'999999999'},{editor:'first',version:1});
    assert.equal(first.stored,true);assert(first.token);
    const other=writePendingUnsavedEntry({...owner,entryId:'other-entry'},{...base,id:'other-entry'},{},{editor:'second',version:1});
    assert.equal(other.stored,true);assert(other.token);
    const before=Array.from(entries.entries());
    const setItem=storage.setItem;
    storage.setItem=()=>{throw new DOMException('Quota','QuotaExceededError')};
    const refused=writePendingUnsavedEntry(owner,{...mine,title:'Later input'},{'item:line':'1600000'},{editor:'first',version:2},first.token);
    assert.deepEqual(refused,{token:first.token,stored:false});
    assert.deepEqual(Array.from(entries.entries()),before);
    const recovered=readPendingUnsavedEntries<Expense>('owner','trip').entries;
    assert.equal(recovered.length,2);
    assert.equal(recovered.find(row=>row.token===first.token)?.entry.title,mine.title);
    assert.equal(recovered.find(row=>row.token===first.token)?.amountDrafts?.['item:line'],'999999999');
    storage.setItem=setItem;
    assert.equal(clearPendingUnsavedEntry(owner,first.token),true);
    assert.equal(readPendingUnsavedEntries<Expense>('owner','trip').entries[0].token,other.token);
  } finally {
    if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);
    else Reflect.deleteProperty(globalThis,'sessionStorage');
  }
});

test('explicit sign-out clears observed saved-edit bytes, not an edit replaced after confirmation',()=>{
  const {storage}=store();
  const existing=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:storage}});
  try{
    const before=writeSavedExpenseEdit(storage,'owner','trip',base,mine,1)!;
    const otherBase={...base,id:'approved'};
    assert.ok(writeSavedExpenseEdit(storage,'owner','trip',otherBase,{...mine,id:otherBase.id},1));
    assert.ok(writeSavedExpenseEdit(storage,'other','trip',base,mine,1));
    const confirmed=captureAccountSavedExpenseEdits('owner');
    assert.ok(confirmed);assert.equal(confirmed.size,2);
    assert.ok(writeSavedExpenseEdit(storage,'owner','trip',base,{...mine,title:'Newer draft'},2,new Date(),before.generation));
    const beforeEpoch=savedExpenseLogoutEpoch(storage,'owner');
    clearAccountSavedExpenseEdits('owner',confirmed);
    assert.notEqual(savedExpenseLogoutEpoch(storage,'owner'),beforeEpoch);
    assert.equal(readSavedExpenseEdit(storage,'owner','trip',base.id)?.changes.title,'Newer draft');
    assert.equal(readSavedExpenseEdit(storage,'owner','trip',otherBase.id),null);
    assert.ok(readSavedExpenseEdit(storage,'other','trip',base.id));
  }finally{
    if(existing)Object.defineProperty(globalThis,'window',existing);
    else delete (globalThis as {window?: Window}).window;
  }
});

test('manual sign-out removes only exact bound local and tab snapshots, never ambiguous or newer copies',()=>{
  const {storage:local}=store(),{storage:tab}=store();
  const existing=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:local,sessionStorage:tab}});
  const raw=(accountId:string,tripId:string,title:string)=>JSON.stringify({accountId,tripId,savedAt:now.toISOString(),entry:{...base,title},generation:'g'});
  const checkpoint=(accountId:string,tripId:string,title:string)=>JSON.stringify({token:'t',ownership:{accountId,tripId,entryId:base.id,revision:null},savedAt:now.toISOString(),entry:{...base,title}});
  try{
    local.setItem('triptab:unsaved-entry:v2:owner:approved',raw('owner','approved','Approved'));
    local.setItem('triptab:unsaved-entry:v2:owner:changed',raw('owner','changed','Before'));
    local.setItem('triptab:unsaved-entry:v2:owner-other:approved',raw('owner-other','approved','Other'));
    local.setItem('triptab:unsaved-entry:v1:owner:unbound',JSON.stringify({entry:base,savedAt:now.toISOString()}));
    tab.setItem('triptab:unsaved-entry:checkpoint:owner:approved',checkpoint('owner','approved','Approved'));
    tab.setItem('triptab:unsaved-entry:checkpoint:owner:changed',checkpoint('owner','changed','Before'));
    tab.setItem('triptab:unsaved-entry:checkpoint:owner-other:approved',checkpoint('owner-other','approved','Other'));
    const captured=captureAccountManualRecoveryCopies('owner');assert.ok(captured);
    assert.equal(captured.local.size,2);assert.equal(captured.tab.size,2);
    local.setItem('triptab:unsaved-entry:v2:owner:changed',raw('owner','changed','Newer'));
    tab.setItem('triptab:unsaved-entry:checkpoint:owner:changed',checkpoint('owner','changed','Newer'));
    clearAccountManualRecoveryCopies('other',captured);
    assert.ok(local.getItem('triptab:unsaved-entry:v2:owner:approved'));
    clearAccountManualRecoveryCopies('owner',captured);
    assert.equal(local.getItem('triptab:unsaved-entry:v2:owner:approved'),null);
    assert.equal(tab.getItem('triptab:unsaved-entry:checkpoint:owner:approved'),null);
    assert.match(local.getItem('triptab:unsaved-entry:v2:owner:changed')??'',/Newer/);
    assert.match(tab.getItem('triptab:unsaved-entry:checkpoint:owner:changed')??'',/Newer/);
    assert.ok(local.getItem('triptab:unsaved-entry:v1:owner:unbound'));
    assert.ok(local.getItem('triptab:unsaved-entry:v2:owner-other:approved'));
    assert.ok(tab.getItem('triptab:unsaved-entry:checkpoint:owner-other:approved'));
  }finally{
    if(existing)Object.defineProperty(globalThis,'window',existing);else delete (globalThis as {window?:Window}).window;
  }
});

test('explicit sign-out captures unambiguous legacy drafts for known holidays only and preserves changed bytes',()=>{
  const {storage:local}=store(),{storage:tab}=store();
  const existing=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:local,sessionStorage:tab}});
  const prefix='triptab:unsaved-entry:v1:';
  const raw=(title:string)=>JSON.stringify({entry:{...base,title},savedAt:now.toISOString()});
  try {
    local.setItem(prefix+'owner:current',raw('Known legacy'));
    local.setItem(prefix+'owner:changed',raw('Observed'));
    local.setItem(prefix+'owner:unknown',raw('Unknown'));
    local.setItem(prefix+'owner:other:trip',raw('Ambiguous delimiter'));
    local.setItem(prefix+'owner:conflicting',JSON.stringify({entry:base,savedAt:now.toISOString(),accountId:'other',tripId:'conflicting'}));
    local.setItem(prefix+'other:current',raw('Different owner'));
    local.setItem(prefix+'owner:corrupt','not a record');
    const captured=captureAccountManualRecoveryCopies('owner',['current','changed','other:trip','conflicting','corrupt']);
    assert.ok(captured);
    assert.deepEqual([...captured.local.keys()].sort(),[prefix+'owner:changed',prefix+'owner:current']);
    assert.equal(captureAccountManualRecoveryCopies('owner:other',['trip'])?.local.size,0);
    local.setItem(prefix+'owner:changed',raw('Newer'));
    clearAccountManualRecoveryCopies('other',captured);
    assert.ok(local.getItem(prefix+'owner:current'));
    clearAccountManualRecoveryCopies('owner',captured);
    assert.equal(local.getItem(prefix+'owner:current'),null);
    assert.match(local.getItem(prefix+'owner:changed')??'',/Newer/);
    for (const suffix of ['owner:unknown','owner:other:trip','owner:conflicting','other:current','owner:corrupt']) assert.ok(local.getItem(prefix+suffix));
  } finally {
    if(existing)Object.defineProperty(globalThis,'window',existing);else delete (globalThis as {window?:Window}).window;
  }
});

test('storage refusal cannot delete a saved edit or authorise a replacement', () => {
  const { storage, entries } = store();
  const owned = writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 1)!;
  const before = [...entries];
  const get = storage.getItem;
  storage.getItem = () => { throw Error('Read refused'); };
  assert.equal(readSavedExpenseEdit(storage, 'owner', 'trip', base.id), null);
  assert.equal(writeSavedExpenseEdit(storage, 'owner', 'trip', base, { ...mine, title: 'Other tab' }, 2), null);
  assert.deepEqual([...entries], before);
  storage.getItem = get;
  assert.equal(readSavedExpenseEdit(storage, 'owner', 'trip', base.id)?.generation, owned.generation);
});

test('over-limit expense edits cannot replace a good checkpoint or erase an unreadable generation', () => {
  const { storage, entries } = store();
  const owned = writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 1)!;
  const [[key, raw]] = entries;
  const percentages = Object.fromEntries(Array.from({ length: 51 }, (_, i) => ['member-' + i, 1]));
  for (const edit of [{ ...mine, percentages }, { ...mine, items: [{ ...mine.items[0], percentages }] }]) {
    assert.equal(writeSavedExpenseEdit(storage, 'owner', 'trip', base, edit, 2, new Date(), owned.generation), null);
    assert.equal(storage.getItem(key), raw);
  }
  const amountDrafts = Object.fromEntries(Array.from({ length: 211 }, (_, i) => ['line-' + i, '.']));
  const newer = JSON.stringify({ ...JSON.parse(raw), amountDrafts });
  storage.setItem(key, newer);
  assert.equal(readSavedExpenseEdit(storage, 'owner', 'trip', base.id), null);
  assert.equal(writeSavedExpenseEdit(storage, 'owner', 'trip', base, mine, 3), null);
  assert.equal(storage.getItem(key), newer);
});
