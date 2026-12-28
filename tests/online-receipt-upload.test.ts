import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { clearOnlineReceipt, listOnlineReceiptUploads, onlineReceiptBasis, pendingOnlineReceiptSchema, readOnlineReceipt, reviewOnlineReceiptTarget, startOnlineReceipt, uploadPreparedOnlineReceipt } from '../lib/online-receipt-upload';
import { capturePaymentDraftEpoch, clearSignedOutPaymentDrafts, receiptSlot, receiptUploadSlot } from '../lib/payment-recovery-storage';
import { preparePaymentDraftSignOut } from '../lib/payment-recovery-signout';
import type { ReceiptEditor } from '../lib/receipt-processing';
import type { Draft, Trip } from '../lib/model';
import { expenseSchema } from '../lib/model';

const owner='online-photo-owner',tripId='photo-holiday';
const editor:ReceiptEditor={id:'entry',title:'Synthetic private cafe',currency:'GBP',payer:'a',date:'2026-12-28',time:'12:00',timezone:'Europe/London',
  tax:0,tip:0,discount:0,items:[{id:'item',name:'Private purchase',amount:500,members:['a']}]};
const scope={accountId:owner,tripId,entryId:editor.id};
const current=()=>true;
const prepared=new Blob([new Uint8Array([1,2,3,4])],{type:'image/png'});
const imageId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const trip:Trip={id:tripId,name:'Trip',currency:'GBP',members:[{id:'a',name:'A'}],expenses:[],drafts:[],payments:[]};

test('online upload checkpoint uses exact prepared bytes and stable attempt, never overwrites a competing form',async()=>{
  assert.equal((await readOnlineReceipt(scope,current)).status,'empty');
  const first=await startOnlineReceipt(scope,editor,trip,'stable-draft',prepared,current,{blank:false,note:{id:'typed-note',text:'Typed synthetic note',createdAt:'2026-12-28T00:00:00.000Z'}});
  assert.equal(first.status,'ready');if(first.status!=='ready')return;
  const value=first.value;
  const stored = await receiptUploadSlot(value.scope, current);
  assert.equal(stored.status, "current");
  if (stored.status === "current") {
    const image = (stored.value.draft?.entry as { photo: { type: string; bytes: ArrayBuffer } }).photo;
    assert.equal(image.type, "image/png");
    assert.ok(image.bytes instanceof ArrayBuffer);
    assert.deepEqual([...new Uint8Array(image.bytes)], [1, 2, 3, 4]);
  }
  assert.doesNotMatch(JSON.stringify(value.entry),/Synthetic private|Private purchase|"items"|"amount"/);
  assert.equal(await onlineReceiptBasis({...editor,fx:{source:'reference',rate:1,asOf:editor.date}}),value.entry.basisDigest);
  assert.notEqual(await onlineReceiptBasis({...editor,title:'Changed'}),value.entry.basisDigest);
  const competing=await startOnlineReceipt(scope,{...editor,title:'Different'},trip,'other-draft',new Blob(['different'],{type:'image/jpeg'}),current);
  assert.equal(competing.status,'available');if(competing.status!=='available')return;
  assert.equal(competing.value.entry.attempt,value.entry.attempt);
  assert.deepEqual(competing.value.entry.capture,value.entry.capture);
  assert.deepEqual([...new Uint8Array(await competing.value.entry.photo.arrayBuffer())],[1,2,3,4]);
  assert.equal((await readOnlineReceipt({...scope,accountId:'other'},current)).status,'empty');
  assert.equal((await readOnlineReceipt({...scope,tripId:'other'},current)).status,'empty');
  const listed=await listOnlineReceiptUploads({accountId:owner,tripId},null,current);
  assert.equal(listed.status,'current');if(listed.status==='current') {
    assert.equal(listed.value.drafts.length,1);
    assert.deepEqual(Object.keys(listed.value.drafts[0]).sort(),['entryId','revision','savedAt']);
  }
  const epoch=await capturePaymentDraftEpoch(owner,current);
  assert.equal(epoch.status,'current');if(epoch.status==='current') {
    const receipt=await receiptSlot({...scope,accountEpoch:epoch.value},current);
    assert.equal(receipt.status,'current');if(receipt.status==='current')assert.equal(receipt.value.draft,null,'photo must not replace financial receipt recovery');
  }
  // Simulate a server accepting the first attempt but dropping its response.
  let calls=0,firstAttempt='';
  const transport=(async(_url:string,init:RequestInit)=>{
    calls++; const headers=new Headers(init.headers);
    assert.equal(init.method,'PUT');assert.equal(headers.get('X-TripTab-Account'),owner);
    const attempt=headers.get('X-TripTab-Receipt-Attempt')!;
    if(!firstAttempt)firstAttempt=attempt;else assert.equal(attempt,firstAttempt);
    assert.deepEqual([...new Uint8Array(await (init.body as Blob).arrayBuffer())],[1,2,3,4]);
    if(calls===1)throw Error('response lost');
    return new Response(JSON.stringify({receiptId:imageId}),{status:200});
  }) as typeof fetch;
  await assert.rejects(()=>uploadPreparedOnlineReceipt(value,current,transport),/response lost/);
  const reopened=await readOnlineReceipt(scope,current);
  assert.equal(reopened.status,'available');if(reopened.status!=='available')return;
  assert.equal(reopened.value.entry.attempt,firstAttempt);
  const uploaded=await uploadPreparedOnlineReceipt(reopened.value,current,transport);
  assert.equal(uploaded.status,'ready');if(uploaded.status!=='ready')return;
  assert.equal(uploaded.value.entry.uploadedReceiptId,imageId);
  assert.equal(calls,2);
  assert.equal((await uploadPreparedOnlineReceipt(uploaded.value,current,transport)).status,'ready');
  assert.equal(calls,2,'known receipt ID does not send another image');
  assert.equal((await clearOnlineReceipt(uploaded.value,current,{ledger:trip})).status,'stale');
  const draft={...editor,id:'stable-draft',receiptId:imageId,status:'waiting'} as Draft;
  assert.equal((await clearOnlineReceipt(uploaded.value,current,{ledger:{...trip,drafts:[{...draft,id:'wrong'}]}})).status,'stale');
  assert.equal((await clearOnlineReceipt(uploaded.value,current,{ledger:{...trip,drafts:[draft]}})).status,'current');
  assert.equal((await readOnlineReceipt(scope,current)).status,'empty');
});

test('sign-out fences a live prepared photo slot and rejects inappropriate payloads',async()=>{
  const scope={accountId:'logout-photo',tripId,entryId:editor.id};
  const first=await startOnlineReceipt(scope,editor,trip,'draft',prepared,current);
  assert.equal(first.status,'ready');if(first.status!=='ready')return;
  const {value}=first;
  assert.equal(pendingOnlineReceiptSchema.safeParse({...value.entry,photo:new Blob(['bad'],{type:'text/html'})}).success,false);
  assert.equal(pendingOnlineReceiptSchema.safeParse({...value.entry,photo:new Blob([new Uint8Array(5*1024*1024+1)],{type:'image/png'})}).success,false);
  assert.equal((await clearSignedOutPaymentDrafts(scope.accountId,value.scope.accountEpoch)).status,'current');
  let calls=0;
  const transport=(async()=>{calls++;throw Error('unexpected send')}) as typeof fetch;
  assert.equal((await uploadPreparedOnlineReceipt(value,current,transport)).status,'stale');
  assert.equal(calls,0);
  assert.equal((await readOnlineReceipt(scope,current)).status,'empty');
  assert.equal((await clearOnlineReceipt(value,current,{discard:true})).status,'stale');
});

test('expired or superseded attempt never sends bytes or clears a newer recovery record',async()=>{
  const identity={accountId:'expired-photo',tripId,entryId:editor.id};
  const first=await startOnlineReceipt(identity,editor,trip,'draft',prepared,current);
  assert.equal(first.status,'ready');if(first.status!=='ready')return;
  const {value}=first;
  const expired={...value.entry,attempt:`${Date.now()-8*86400000}.${crypto.randomUUID()}`};
  const next=await receiptUploadSlot(value.scope,current,{expected:value.revision,entry:expired});
  assert.equal(next.status,'current');
  let calls=0;
  const transport=(async()=>{calls++;throw Error('unexpected send')}) as typeof fetch;
  assert.equal((await uploadPreparedOnlineReceipt(value,current,transport)).status,'stale');
  assert.equal((await clearOnlineReceipt(value,current,{discard:true})).status,'stale');
  const newer=await readOnlineReceipt(identity,current);
  assert.equal(newer.status,'available');if(newer.status!=='available')return;
  await assert.rejects(()=>uploadPreparedOnlineReceipt(newer.value,current,transport),/expired/);
  assert.equal(calls,0);
  assert.equal((await readOnlineReceipt(identity,current)).status,'available');
  assert.equal((await clearOnlineReceipt(newer.value,current,{discard:true})).status,'current');
});

test('fresh ledger and recovered editor must still identify the exact unmodified target',async()=>{
  const identity={accountId:'target-photo',tripId,entryId:editor.id};
  const expense=expenseSchema.parse({...editor,receiptId:imageId});
  const existingEditor={...expense,expenseId:editor.id};
  const ledger={...trip,expenses:[expense]} as Trip;
  const started=await startOnlineReceipt(identity,existingEditor,ledger,'replacement-draft',prepared,current);
  assert.equal(started.status,'ready');if(started.status!=='ready')return;
  const {value}=started;
  assert.equal(await reviewOnlineReceiptTarget(value,ledger,existingEditor,current),'ready');
  assert.equal(await reviewOnlineReceiptTarget(value,{...ledger,name:'Renamed trip'},existingEditor,current),'ready');
  assert.equal(await reviewOnlineReceiptTarget(value,{...ledger,expenses:[]},existingEditor,current),'conflict');
  assert.equal(await reviewOnlineReceiptTarget(value,{...ledger,expenses:[{...expense,title:'Remote edit'}]},existingEditor,current),'conflict');
  assert.equal(await reviewOnlineReceiptTarget(value,ledger,{...existingEditor,title:'Unrestored edits'},current),'conflict');
  assert.equal(await reviewOnlineReceiptTarget(value,{...ledger,drafts:[{...expense,id:'competing',expenseId:expense.id,status:'waiting'} as Draft]},existingEditor,current),'conflict');
  assert.equal(await reviewOnlineReceiptTarget(value,{...ledger,currency:'EUR'},existingEditor,current),'conflict');
  assert.equal(await reviewOnlineReceiptTarget(value,{...ledger,id:'other-trip'},existingEditor,current),'stale');
  assert.equal(await reviewOnlineReceiptTarget(value,ledger,existingEditor,()=>false),'stale');
  const uploaded=await uploadPreparedOnlineReceipt(value,current,(async()=>new Response(JSON.stringify({receiptId:'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'}))) as typeof fetch);
  assert.equal(uploaded.status,'ready');if(uploaded.status!=='ready')return;
  const linked={...expense,id:'replacement-draft',expenseId:expense.id,receiptId:uploaded.value.entry.uploadedReceiptId,status:'waiting'} as Draft;
  assert.equal(await reviewOnlineReceiptTarget(uploaded.value,{...ledger,drafts:[linked]},existingEditor,current),'linked');
});

test('first selection refuses a missing saved draft or occupied new target',async()=>{
  const identity={accountId:'occupied-photo',tripId,entryId:editor.id};
  const draft={...editor,id:'existing-draft',status:'waiting'} as Draft;
  assert.equal((await startOnlineReceipt(identity,{...editor,draftId:draft.id},trip,draft.id,prepared,current)).status,'stale');
  assert.equal((await startOnlineReceipt(identity,editor,{...trip,drafts:[draft]},draft.id,prepared,current)).status,'stale');
  assert.equal((await readOnlineReceipt(identity,current)).status,'empty');
});

test('inbox retains one new prepared capture, stable draft and explicit metadata through response loss',async()=>{
  const {startInboxOnlineReceipt,reviewInboxReceiptTarget,inboxReceiptDraft,INBOX_UPLOAD_ENTRY}=await import('../lib/online-receipt-upload');
  const identity={accountId:'inbox-photo',tripId};
  const details={title:'Typed café',typed:true,payer:'a',currency:'GBP' as const,
    location:{label:'Synthetic city',source:'user' as const},
    note:{id:'note',text:'Shared coffee',createdAt:'2026-12-28T00:00:00.000Z'}};
  const started=await startInboxOnlineReceipt(identity,trip,prepared,details,current);
  assert.equal(started.status,'ready');if(started.status!=='ready')return;
  const saved=started.value;
  assert.equal(saved.scope.entryId,INBOX_UPLOAD_ENTRY);
  const other=await startInboxOnlineReceipt(identity,trip,new Blob(['other'],{type:'image/png'}),{...details,title:'Another'},current);
  assert.equal(other.status,'available');if(other.status!=='available')return;
  assert.equal(other.value.entry.attempt,saved.entry.attempt);
  assert.equal(await reviewInboxReceiptTarget(saved,{...trip,members:[{id:'b',name:'B'}]},current),'conflict');
  let calls=0;
  const transport=(async(_url:string,init:RequestInit)=>{
    calls++;assert.equal(new Headers(init.headers).get('X-TripTab-Receipt-Attempt'),saved.entry.attempt);
    assert.deepEqual([...new Uint8Array(await (init.body as Blob).arrayBuffer())],[1,2,3,4]);
    if(calls===1)throw Error('response lost');
    return new Response(JSON.stringify({receiptId:imageId}));
  }) as typeof fetch;
  await assert.rejects(()=>uploadPreparedOnlineReceipt(saved,current,transport),/response lost/);
  const resumed=await readOnlineReceipt({...identity,entryId:INBOX_UPLOAD_ENTRY},current);
  assert.equal(resumed.status,'available');if(resumed.status!=='available')return;
  assert.equal(await reviewInboxReceiptTarget(resumed.value,trip,current),'ready');
  const uploaded=await uploadPreparedOnlineReceipt(resumed.value,current,transport);
  assert.equal(uploaded.status,'ready');if(uploaded.status!=='ready')return;
  const draft=inboxReceiptDraft(uploaded.value.entry)!;
  assert.equal(draft.id,saved.entry.draftId);assert.equal(draft.title,details.title);
  assert.equal(draft.fieldSources?.title,'user');assert.equal(draft.location?.label,details.location.label);
  assert.equal(draft.conversation?.[0].text,details.note.text);
  assert.deepEqual(draft.items,[]);
  const linked={...trip,drafts:[draft]};
  assert.equal(await reviewInboxReceiptTarget(uploaded.value,linked,current),'linked');
  assert.equal((await clearOnlineReceipt(uploaded.value,current,{ledger:linked})).status,'current');
  assert.equal((await readOnlineReceipt({...identity,entryId:INBOX_UPLOAD_ENTRY},current)).status,'empty');
});

test('an exclusive per-editor network lock refuses conflicting cross-tab dispatch or discard',async()=>{
  const {withOnlineReceiptLock}=await import('../lib/online-receipt-upload');
  const held=new Set<string>();
  const locks={request:async<T>(name:string,_options:LockOptions,callback:(lock:Lock|null)=>Promise<T>)=>{
    if(held.has(name))return callback(null);
    held.add(name);try{return await callback({name,mode:'exclusive'});}finally{held.delete(name);}
  }} as LockManager;
  let release!:()=>void,started!:()=>void;
  const blocker=new Promise<void>(resolve=>{release=resolve;});
  const entered=new Promise<void>(resolve=>{started=resolve;});
  const first=withOnlineReceiptLock(scope,current,async()=>{started();await blocker;return 'first';},locks);
  await entered;
  await assert.rejects(()=>withOnlineReceiptLock(scope,current,async()=>assert.fail('competing request'),locks),/Another tab/);
  assert.equal(await withOnlineReceiptLock({...scope,accountId:'different'},current,async()=>42,locks),42);
  release();assert.equal(await first,'first');
  assert.equal(await withOnlineReceiptLock(scope,current,async()=>42,locks),42);
  await assert.rejects(()=>withOnlineReceiptLock(scope,()=>false,async()=>assert.fail('stale scope'),locks),/Another tab/);
});

test('explicit sign-out clears only observed typed generations and fences a concurrent tab', async () => {
  const accountId='signout-exact', scope={accountId,tripId,entryId:'changed',accountEpoch:null};
  const unchanged={...scope,entryId:'unchanged'};
  const newlyCreated={...scope,entryId:'new-after-confirm'};
  const other={...scope,accountId:'signout-exact-other'};
  const first=await receiptSlot(scope,current,{expected:null,entry:{typed:'before confirmation'}});
  assert.equal(first.status,'current');if(first.status!=='current')return;
  assert.equal((await receiptSlot(unchanged,current,{expected:null,entry:{typed:'approved'}})).status,'current');
  assert.equal((await receiptSlot(other,current,{expected:null,entry:{typed:'other account'}})).status,'current');
  const afterConfirmation=await preparePaymentDraftSignOut(accountId,current);
  assert.ok(afterConfirmation);
  assert.equal((await receiptSlot(scope,current,{expected:first.value.revision,entry:{typed:'newer edit'}})).status,'current');
  assert.equal((await receiptUploadSlot(newlyCreated,current,{expected:null,entry:{typed:'new photo attempt'}})).status,'current');
  await afterConfirmation(new Response(null,{headers:{'X-TripTab-Account':accountId}}));
  assert.equal((await receiptSlot(scope,current)).status,'stale');
  const epoch=await capturePaymentDraftEpoch(accountId,current);
  assert.equal(epoch.status,'current');if(epoch.status!=='current')return;
  const fresh={...scope,accountEpoch:epoch.value};
  const changed=await receiptSlot(fresh,current);
  assert.equal(changed.status,'current');
  if(changed.status==='current')assert.deepEqual(changed.value.draft?.entry,{typed:'newer edit'});
  const pending=await receiptUploadSlot({...newlyCreated,accountEpoch:epoch.value},current);
  assert.equal(pending.status,'current');
  if(pending.status==='current')assert.deepEqual(pending.value.draft?.entry,{typed:'new photo attempt'});
  const cleared=await receiptSlot({...unchanged,accountEpoch:epoch.value},current);
  assert.equal(cleared.status,'current');if(cleared.status==='current')assert.equal(cleared.value.draft,null);
  const retainedOther=await receiptSlot(other,current);
  assert.equal(retainedOther.status,'current');
  if(retainedOther.status==='current')assert.deepEqual(retainedOther.value.draft?.entry,{typed:'other account'});
});
