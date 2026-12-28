import test from 'node:test';
import assert from 'node:assert/strict';
import { initialAdjustmentFormValues, projectAdjustmentForm, restoreAdjustmentForm } from '../lib/adjustment-form-recovery';
import { canonicalJson } from '../lib/data-utils';
import { allocations, applyAllocations } from '../lib/receipt-allocation-recovery';
import type { ReceiptEditor } from '../lib/receipt-processing';
import type { Trip } from '../lib/model';
import type { Adjustment } from '../lib/adjustments';

const members = [{id:'a',name:'A'},{id:'b',name:'B'}];
const receipt: ReceiptEditor = {
  id:'draft', draftId:'draft', receiptId:'private-photo', title:'Private receipt title',
  currency:'EUR', date:'2026-12-28', time:'12:00', timezone:'Europe/London', payer:'a',
  items:[{id:'item',name:'Private printed item',amount:500,members:['a','b']}], tax:0,tip:0,discount:0,
  receiptScan:{version:1,status:'needs-review',printedCurrency:'EUR',printedTotal:400,warnings:[],
    sourceLines:[{lineIndex:4,observedText:'Private printed promotion',amount:-100,kind:'adjustment',mappedTo:'unmapped'}]},
};
const trip: Trip = {id:'trip',name:'Trip',currency:'GBP',members,expenses:[],drafts:[],payments:[]};

test('unfinished new adjustment form recovers exact raw text and selected people without applying money',()=>{
  const draft = {id:'new-form',kind:'charge' as const};
  const values = {...initialAdjustmentFormValues(draft, receipt.currency),label:' Typed service ',amountText:'1000001,25',
    scopeType:'receipt' as const,sharing:'exact' as const,people:['a','b'],memberAmounts:{a:'1,25',b:'.'}};
  const checkpoint = projectAdjustmentForm(draft, values, receipt, members, 'GBP')!;
  assert.deepEqual(checkpoint.changes,{label:values.label,amountText:values.amountText,scopeType:'receipt',sharing:'exact',people:['a','b'],memberAmounts:values.memberAmounts});
  assert.doesNotMatch(JSON.stringify(checkpoint), /Private|private-photo|printedTotal|"amount":500/);
  const restored = restoreAdjustmentForm(checkpoint,receipt,members,'GBP')!;
  assert.deepEqual(restored.resume,values);
  assert.equal(restored.id,draft.id);
  const entry = applyAllocations(receipt,{...allocations(receipt),adjustmentForm:checkpoint},trip)!;
  assert.equal(entry.adjustments,undefined);
  assert.equal(canonicalJson(entry.items),canonicalJson(receipt.items));
  assert.equal(entry.receiptScan?.printedTotal,400);
  assert.equal(applyAllocations(receipt,{...allocations(receipt),adjustmentForm:checkpoint},{...trip,currency:'EUR'}),null);
  assert.equal(restoreAdjustmentForm({...checkpoint,changes:{...checkpoint.changes,people:['a','unknown']}},receipt,members,'GBP'),null);
  assert.equal(restoreAdjustmentForm({...checkpoint,changes:{...checkpoint.changes,parts:{unknown:'3.00'}}},receipt,members,'GBP'),null);
  assert.equal(restoreAdjustmentForm({...checkpoint,changes:{...checkpoint.changes,sourceLineIndex:4}},receipt,members,'GBP'),null);
  assert.equal(restoreAdjustmentForm({...checkpoint,entryId:'other'},receipt,members,'GBP'),null);
  assert.equal(restoreAdjustmentForm({...checkpoint,changes:{...checkpoint.changes,amountText:'x'.repeat(401)}},receipt,members,'GBP'),null);
});

test('existing and printed-line adjustment forms reconstruct original evidence by reference',()=>{
  const row: Adjustment = {id:'old',kind:'discount',label:'Private existing label',amount:100,source:'receipt',scope:{type:'items',itemIds:['item']},sourceLineIndex:4};
  const existing = {...receipt,adjustments:[row]};
  const draft = {...row,editing:'old'};
  const values = {...initialAdjustmentFormValues(draft,receipt.currency),amountText:'0,75'};
  const saved = projectAdjustmentForm(draft,values,existing,members,'GBP')!;
  assert.deepEqual(saved.changes,{amountText:'0,75'});
  assert.deepEqual(saved.origin,{type:'existing'});
  assert.doesNotMatch(JSON.stringify(saved),/Private existing label|private-photo|sourceLineIndex/);
  assert.equal(restoreAdjustmentForm(saved,existing,members,'GBP')?.label,row.label);
  assert.deepEqual(restoreAdjustmentForm(saved,existing,members,'GBP')?.resume,values);
  assert.equal(restoreAdjustmentForm(saved,receipt,members,'GBP'),null);
  assert.equal(projectAdjustmentForm(draft,values,{...existing,adjustments:[{...row,amount:200}]},members,'GBP'),null);
  const linked = {id:'linked',kind:'discount' as const,sourceLineIndex:4,amount:100,label:'Private printed promotion'};
  const typed = {...initialAdjustmentFormValues(linked,receipt.currency),itemIds:['item']};
  const checkpoint = projectAdjustmentForm(linked,typed,receipt,members,'GBP')!;
  assert.deepEqual(checkpoint.origin,{type:'linked',lineIndex:4});
  assert.deepEqual(checkpoint.changes,{itemIds:['item']});
  assert.doesNotMatch(JSON.stringify(checkpoint),/Private printed promotion|private-photo/);
  assert.deepEqual(restoreAdjustmentForm(checkpoint,receipt,members,'GBP')?.resume,typed);
  assert.equal(restoreAdjustmentForm(checkpoint,existing,members,'GBP'),null);
  assert.equal(restoreAdjustmentForm(checkpoint,{...receipt,receiptScan:{...receipt.receiptScan!,sourceLines:[...receipt.receiptScan!.sourceLines!,...receipt.receiptScan!.sourceLines!]}},members,'GBP'),null);
});

test('difference shortcut restores the independently calculated suggestion, never its printed money',()=>{
  const draft = {id:'difference',kind:'discount' as const,difference:true as const,amount:100};
  const values = {...initialAdjustmentFormValues(draft,receipt.currency),label:'My correction'};
  const data = projectAdjustmentForm(draft,values,receipt,members,'GBP')!;
  assert.deepEqual(data.origin,{type:'difference',kind:'discount'});
  assert.deepEqual(data.changes,{label:'My correction'});
  assert.doesNotMatch(JSON.stringify(data),/"amount":100|printedTotal|Private/);
  assert.deepEqual(restoreAdjustmentForm(data,receipt,members,'GBP')?.resume,values);
  assert.equal(projectAdjustmentForm(draft,values,{...receipt,items:[{...receipt.items[0],amount:600}]},members,'GBP'),null);
});

test('unsubmitted offer count text stays exact and is independent of committed item quantity',()=>{
  const draft = {id:'offer',kind:'discount' as const};
  const values = {...initialAdjustmentFormValues(draft,receipt.currency),mode:'rule' as const,ruleMode:'custom' as const,
    buy:'2e-',cheapest:'1',limit:'201',itemIds:['item'],purchased:{item:'-1'},portions:{item:'.'}};
  const checkpoint = projectAdjustmentForm(draft,values,receipt,members,'GBP')!;
  assert.deepEqual(restoreAdjustmentForm(checkpoint,receipt,members,'GBP')?.resume,values);
  assert.equal(applyAllocations(receipt,{...allocations(receipt),adjustmentForm:checkpoint},trip)?.items[0].quantity,undefined);
});
