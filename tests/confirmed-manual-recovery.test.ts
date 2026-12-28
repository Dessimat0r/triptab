import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import assert from 'node:assert/strict';
import test,{beforeEach} from 'node:test';
import { manualRecoveryAcknowledged, settleConfirmedManualRecovery } from '../lib/confirmed-manual-recovery';
import { expenseSchema,stampCalculationRules,type Trip } from '../lib/model';
import type { ReceiptEditor } from '../lib/receipt-processing';
import { readUnsavedEntries, writeUnsavedEntry, clearUnsavedEntry,type UnsavedEntry,type UnsavedEntryOwnership } from '../lib/unsaved-entry';
import { preparePaymentDraftSignOut } from '../lib/payment-recovery-signout';
import { randomUUID } from 'node:crypto';

beforeEach(()=>{
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:new IDBFactory()});
  Object.defineProperty(globalThis.navigator,'locks',{configurable:true,value:{request:async(name:string,options:unknown,callback?:(lock:unknown)=>unknown)=>{
    const run=typeof options==='function'?options:callback;return run?.({name,mode:'exclusive'});
  }}});
});
const entry:ReceiptEditor={id:'manual-1',title:'Booked during pending recovery',date:'2026-12-28',time:'13:36',timezone:'Asia/Ho_Chi_Minh',currency:'VND',payer:'ana',source:'manual',
  items:[{id:'line',name:'Booked during pending recovery',amount:25000000,members:['ana','binh'],splitMode:'default',fieldSources:{name:'user',amount:'user'}}],
  tax:0,tip:0,discount:0,fieldSources:{title:'user',date:'default',time:'default',timezone:'default',currency:'default',payer:'default',tax:'default',tip:'default',discount:'default'}};
const trip:Trip={id:'trip',name:'Synthetic',currency:'VND',members:[{id:'ana',name:'Ana'},{id:'binh',name:'Binh'}],expenses:[],payments:[],drafts:[]};
const record:UnsavedEntry<ReceiptEditor>={entry,savedAt:'2026-12-28T06:36:33Z',ownership:{accountId:'owner',tripId:'trip',entryId:entry.id,revision:'exact'},publication:{editor:'writer',version:5},amountDrafts:{}};
const saved={...stampCalculationRules(expenseSchema.parse(entry),trip.members,trip.currency),languageViewId:entry.id};

test('only an exact modern manual checkpoint is acknowledged by the same authoritative saved expense',()=>{
  const accepted={...trip,expenses:[saved]};
  assert.equal(manualRecoveryAcknowledged(record,accepted,'owner'),true);
  for(const rejected of [
    {...record,entry:{...entry,title:'Newer personal title'}},
    {...record,entry:{...entry,items:[{...entry.items[0],amount:30000000}]}},
    {...record,entry:{...entry,items:[{...entry.items[0],members:['ana']}]}},
    {...record,entry:{...entry,location:{label:'New place',source:'user' as const}}},
    {...record,entry:{...entry,receiptId:'new-photo'}},
    {...record,amountDrafts:{'item:line':'1500000'}},
    {...record,adjustmentForm:null},
    {...record,ownership:{...record.ownership,tripId:'other'}},
    {...record,ownership:{...record.ownership,accountId:'different'}},
    {...record,ownership:{...record.ownership,revision:'legacy:old'}},
    {...record,publication:undefined},
  ])assert.equal(manualRecoveryAcknowledged(rejected,accepted,'owner'),false);
  for(const different of [{...saved,id:'other'},{...saved,title:'Remote change'},{...saved,languageViewId:'different'}, {...saved,sourceDraftId:'receipt'}])
    assert.equal(manualRecoveryAcknowledged(record,{...trip,expenses:[different]},'owner'),false);
  assert.equal(manualRecoveryAcknowledged(record,trip,'owner'),false);
});

test('confirmed cleanup waits for the exact storage boundary and does not delete a newer queued publication',async()=>{
  for(const newer of [false,true]){
    const owner:UnsavedEntryOwnership={accountId:'owner',tripId:'trip-'+newer,entryId:entry.id,revision:null,unclaimed:true};
    const writer=randomUUID();
    assert.equal(await writeUnsavedEntry(undefined,owner,entry,{publication:{editor:writer,version:1}}),'committed');
    const recovery={owner,writer,version:1,latestValue:'submitted'};
    let release!:()=>void,entered!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve}),started=new Promise<void>(resolve=>{entered=resolve});
    let first=true;
    Object.defineProperty(globalThis.navigator,'locks',{configurable:true,value:{request:async(name:string,options:unknown,callback?:(lock:unknown)=>unknown)=>{
      if(first){first=false;entered();await gate;}
      const run=typeof options==='function'?options:callback;return run?.({name,mode:'exclusive'});
    }}});
    let finished=false;
    const cleanup=settleConfirmedManualRecovery(recovery,'submitted',async(pinned,_token,publication)=>{
      await clearUnsavedEntry(undefined,pinned,()=>true,publication);
    }).then(()=>{finished=true;});
    await started;assert.equal(finished,false);assert.equal(recovery.version,2);
    if(newer){
      assert.equal(await writeUnsavedEntry(undefined,owner,{...entry,title:'Newer entry'},{publication:{editor:writer,version:3}}),'committed');
      recovery.version=3;recovery.latestValue='newer';
    }
    release();await cleanup;
    const records=(await readUnsavedEntries<ReceiptEditor>(undefined,'owner',owner.tripId)).drafts;
    if(newer)assert.equal(records[0].entry.title,'Newer entry');else assert.equal(records.length,0);
  }
});

test('explicit logout retires only approved modern manual generations and keeps changed and other-account slots',async()=>{
  const accountId='manual-signout', changed={accountId,tripId:'changed',entryId:entry.id,revision:null,unclaimed:true} as UnsavedEntryOwnership;
  const approved={...changed,tripId:'approved'},other={...changed,accountId:'manual-signout-other'};
  const writer=randomUUID();
  for(const owner of [changed,approved,other])assert.equal(await writeUnsavedEntry(undefined,owner,entry,{publication:{editor:writer,version:1}}),'committed');
  const cleanup=await preparePaymentDraftSignOut(accountId,()=>true);
  assert.ok(cleanup);
  assert.equal(await writeUnsavedEntry(undefined,changed,{...entry,title:'Changed after the approval snapshot'},{publication:{editor:writer,version:2}}),'committed');
  await cleanup(new Response(null,{headers:{'X-TripTab-Account':accountId}}));
  const removed=await readUnsavedEntries<ReceiptEditor>(undefined,accountId,approved.tripId);
  assert.equal(removed.drafts.length,0);assert.match(removed.vacancy??'',/^vacant:/);
  const updated=await readUnsavedEntries<ReceiptEditor>(undefined,accountId,changed.tripId);
  assert.equal(updated.drafts[0]?.entry.title,'Changed after the approval snapshot');
  assert.equal((await readUnsavedEntries<ReceiptEditor>(undefined,other.accountId,other.tripId)).drafts[0]?.entry.title,entry.title);
});
