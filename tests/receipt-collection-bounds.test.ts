import assert from 'node:assert/strict';
import test from 'node:test';
import { receiptTranscriptionSchema } from '../lib/receipt-ai';
import { receiptChangesSchema } from '../lib/receipt-proposals';
import { receiptEvaluationResultsSchema } from '../lib/receipt-evaluation';
import { readFinancialCopyMetadata } from '../lib/financial-csv-copy';

const receipt = { title:'Synthetic receipt', currency:'GBP', items:[], tax:0, tip:0, discount:0,
  printedTotal:0, date:null, time:null, summary:'No readable items.' };
const changes = { metadata:null, items:[], removeItemIds:[], clear:[], remember:null, aliases:[] };

function rejectsBeforeChildren(schema: {safeParse(input:unknown): {success:boolean; error?: {issues:{path:(number|string)[];message:string}[]}}},
  data: Record<string,unknown>, path: (string|number)[], count: number) {
  const result = schema.safeParse(data);
  assert.equal(result.success,false);
  assert.deepEqual(result.error!.issues.map(issue=>issue.path), [path]);
  assert.match(result.error!.issues[0].message, new RegExp('at most '+count));
}
test('oversized provider arrays stop before allocating their child validation issues', () => {
  assert.equal(receiptTranscriptionSchema.safeParse(receipt).success,true);
  rejectsBeforeChildren(receiptTranscriptionSchema,{...receipt, items:Array(201).fill({})}, ['items'],200);
  rejectsBeforeChildren(receiptTranscriptionSchema,{...receipt, warnings:Array(201).fill({})}, ['warnings'],200);
  rejectsBeforeChildren(receiptTranscriptionSchema,{...receipt, adjustments:Array(21).fill({})}, ['adjustments'],20);
  const adjustment = { kind:'discount',label:null,amount:10,percent:null,scope:'items',itemIndexes:Array(201).fill(-1),sourceLineIndex:null,confidence:null };
  rejectsBeforeChildren(receiptTranscriptionSchema,{...receipt, adjustments:[adjustment]}, ['adjustments',0,'itemIndexes'],200);
  const valid = {...receipt,items:Array.from({length:200},()=>({id:null,name:'Item',amount:1}))};
  assert.equal(receiptTranscriptionSchema.safeParse(valid).success,true);
});
test('proposal member lists and outer collections enforce the same pre-existing caps before parsing children', () => {
  assert.equal(receiptChangesSchema.safeParse(changes).success,true);
  rejectsBeforeChildren(receiptChangesSchema,{...changes,items:Array(201).fill({})}, ['items'],200);
  rejectsBeforeChildren(receiptChangesSchema,{...changes,aliases:Array(51).fill({})}, ['aliases'],50);
  const item = {id:null,itemIndex:0,name:null,amount:null,members:Array(51).fill(null),units:null,percentages:null};
  rejectsBeforeChildren(receiptChangesSchema,{...changes,items:[item]}, ['items',0,'members'],50);
  assert.equal(receiptChangesSchema.safeParse({...changes,items:[{...item,members:Array(50).fill('member')}]}).success,true);
});
test('offline receipt evaluation and reversible CSV protections do not relax their exact limits', () => {
  rejectsBeforeChildren(receiptEvaluationResultsSchema,{corpusVersion:1,results:Array(201).fill({})},['results'],200);
  const copy = {type:'expense',payer:'member',shares:Array(50).fill(1)};
  assert.deepEqual(readFinancialCopyMetadata(JSON.stringify(copy),2),copy);
  for (const shares of [[],Array(51).fill(-1)]) assert.throws(()=>readFinancialCopyMetadata(JSON.stringify({...copy,shares}),2),/Row 2: invalid TripTab copy data/);
});
