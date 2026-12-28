import 'fake-indexeddb/auto';
import { capturePaymentDraftEpoch, receiptSlot } from '../lib/payment-recovery-storage';
import test from 'node:test';
import assert from 'node:assert/strict';
import { allocations, applyAllocations, receiptEdits, receiptEvidenceRecoveryComplete, receiptTextRecoveryComplete, sameReceiptRecoveryBasis, receiptAllocationRecovery } from '../lib/receipt-allocation-recovery';
import type { ReceiptEditor } from '../lib/receipt-processing';
import type { Trip } from '../lib/model';
import { adjustmentIntents, recordAdjustmentIntents } from '../lib/receipt-adjustment-recovery';
import type { Adjustment } from '../lib/adjustments';
import { adjustmentCandidates } from '../lib/adjustment-preview';
import { editReadingName, setPairedTranslation } from '../lib/receipt-languages';

const receipt: ReceiptEditor = {
  id: 'entry', draftId: 'draft', receiptId: 'private-image', title: 'Personal title',
  currency: 'GBP', date: '2026-12-18', time: '12:00', timezone: 'Europe/London',
  payer: 'a', items: [{ id: 'line', amount: 1250, name: 'Personal item', members: ['a', 'b'] }],
  tax: 0, tip: 0, discount: 0,
};
const trip: Trip = { id: 'trip', name: 'Test', currency: 'GBP', ownerId: 'owner', members: [
  { id: 'a', name: 'A' }, { id: 'b', name: 'B' },
], expenses: [], payments: [], drafts: [] };

test('local sharing projection excludes evidence and restores explicit people only on the same lines', () => {
  const fields = allocations(receipt);
  assert.doesNotMatch(JSON.stringify(fields), /Personal|private-image|1250/);
  const mine = { ...fields, payer: 'b', items: [{ id: 'line', members: ['b'], splitMode: 'custom' }] };
  const restored = applyAllocations(receipt, mine, trip)!;
  assert.equal(restored.receiptId, receipt.receiptId);
  assert.equal(restored.items[0].amount, 1250);
  assert.deepEqual(restored.items[0].members, ['b']);
  assert.equal(applyAllocations(receipt, { ...mine, receiptId: 'forged' }, trip), null);
  assert.equal(applyAllocations(receipt, { ...mine, items: [{ ...mine.items[0], amount: 1 }] }, trip), null);
  assert.equal(applyAllocations(receipt, { ...mine, items: [{ ...mine.items[0], id: 'different' }] }, trip), null);
  assert.equal(applyAllocations(receipt, mine, { ...trip, members: [trip.members[0]] }), null);
});

test('version-two projection includes only changed user-entered names and restores the exact raw values', () => {
  const changed: ReceiptEditor = { ...receipt, title: '  Corrected café  ', fieldSources: { title: 'user' },
    items: [{ ...receipt.items[0], name: '', fieldSources: { name: 'user' } }] };
  const data = receiptEdits(changed, receipt);
  assert.deepEqual(data.text, { title: '  Corrected café  ', names: [{ id: 'line', name: '' }] });
  assert.doesNotMatch(JSON.stringify(data), /Personal|private-image|1250/);
  const restored = applyAllocations(receipt, data, trip)!;
  assert.equal(restored.title, changed.title);
  assert.equal(restored.fieldSources?.title, 'user');
  assert.equal(restored.items[0].name, '');
  assert.equal(restored.items[0].fieldSources?.name, 'user');
  assert.equal(restored.items[0].amount, 1250);
  assert.equal(restored.currency, 'GBP');
  assert.equal(restored.receiptId, 'private-image');
  assert.equal(receiptEdits(receipt, receipt).text, undefined);
  assert.equal(receiptEdits({ ...changed, fieldSources: { title: 'receipt' },
    items: [{ ...changed.items[0], fieldSources: { name: 'receipt' } }] }, receipt).text, undefined);
  assert.equal(receiptEdits({ ...receipt, items: [{ ...changed.items[0], nameLanguage: 'fr' }] }, receipt).text, undefined);
});

test('recovered text refuses extra fields, duplicate or unknown line identifiers and overlong input', () => {
  const data = allocations(receipt);
  assert.equal(applyAllocations(receipt, { ...data, text: { title: 'x', receiptScan: {} } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { title: 'x'.repeat(201) } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { names: [{ id: 'other', name: 'x' }] } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { names: [{ id: 'line', name: 'x' }, { id: 'line', name: 'y' }] } }, trip), null);
  assert.equal(applyAllocations(receipt, { ...data, text: { names: [{ id: 'line', name: 'x', amount: 1 }] } }, trip), null);
});

test('resume refuses competing editor changes, but permits a background reference-rate result', () => {
  assert.equal(sameReceiptRecoveryBasis(receipt, receipt), true);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, tax: 10 }, receipt), false);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, title: 'other' }, receipt), false);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, items: [{ ...receipt.items[0], amount: 1200 }] }, receipt), false);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, fx: { rate: 0.86, source: 'reference', asOf: receipt.date } }, receipt), true);
  assert.equal(sameReceiptRecoveryBasis({ ...receipt, fx: { rate: 0.86, source: 'manual', asOf: receipt.date } }, receipt), false);
});

test('purchase fields recover only explicit changes and invalidate stale FX with payer provenance intact', () => {
  const start: ReceiptEditor = { ...receipt, fx: { source: 'manual', rate: 0.95, asOf: receipt.date } };
  const edit: ReceiptEditor = { ...start, title: 'Dinner', date: '', time: '11:10', timezone: 'Europe/Paris', payer: 'b',
    fieldSources: { title: 'user', date: 'user', time: 'user', timezone: 'user', payer: 'user' } };
  const data = receiptEdits(edit, start);
  assert.deepEqual(data.purchase, { date: '', time: '11:10', timezone: 'Europe/Paris' });
  assert.equal(receiptEdits({ ...edit, fieldSources: { date: 'receipt' } }, start).purchase, undefined);
  const resumed = applyAllocations(start, data, trip)!;
  assert.deepEqual(resumed.fieldSources, edit.fieldSources);
  assert.equal(resumed.fx, undefined);
  assert.equal(resumed.date, '');
  assert.equal(resumed.time, edit.time);
  assert.equal(resumed.timezone, edit.timezone);
  assert.equal(applyAllocations(start, allocations(start), trip)?.fx, start.fx);
  for (const purchase of [{ date: '2026-02-30' }, { time: '25:02' }, { timezone: '+02:00' }, { fx: start.fx }]) {
    assert.equal(applyAllocations(start, { ...data, purchase }, trip), null);
  }
});

test('recover explicit same-currency amount corrections and unresolved raw amounts, not OCR amounts or consent', () => {
  const before: ReceiptEditor = { ...receipt,
    receiptScan: { version: 1, status: 'matched', printedTotal: 1250, warnings: [],
      acknowledgement: { fingerprint: 'scan-v1:' + 'a'.repeat(64), reason: 'Earlier review' } },
  };
  const changed: ReceiptEditor = { ...before, tip: 100, fieldSources: { tip: 'user' },
    items: [{ ...before.items[0], amount: 1200, fieldSources: { amount: 'user' } }] };
  const data = receiptEdits(changed, before, { 'item:line': '1000001.25', discount: '.', forged: '1000002', tax: '12.00' });
  assert.deepEqual(data.money, { currency: 'GBP', items: [{ id: 'line', amount: 1200 }], tip: 100,
    unfinished: { 'item:line': '1000001.25', discount: '.' } });
  assert.doesNotMatch(JSON.stringify(data), /Personal|private-image|1250|Earlier review/);
  const resumed = applyAllocations(before, data, trip)!;
  assert.equal(resumed.items[0].amount, 1200);
  assert.equal(resumed.items[0].fieldSources?.amount, 'user');
  assert.equal(resumed.tip, 100);
  assert.equal(resumed.fieldSources?.tip, 'user');
  assert.equal(resumed.receiptScan?.printedTotal, 1250);
  assert.equal(resumed.receiptScan?.acknowledgement, undefined);
  assert.equal(receiptEdits({ ...changed, currency: 'EUR' }, before).money, undefined);
  assert.equal(receiptEdits({ ...changed, tip: 0, fieldSources: {},
    items: [{ ...changed.items[0], fieldSources: { amount: 'ai' } }] }, before).money, undefined);
});

test('money recovery refuses mismatched currencies, forged fields, duplicate lines and invalid raw text', () => {
  const base = allocations(receipt);
  for (const money of [
    { currency: 'EUR', tip: 100 },
    { currency: 'GBP', items: [{ id: 'line', amount: 100000001 }] },
    { currency: 'GBP', items: [{ id: 'line', amount: 100 }, { id: 'line', amount: 200 }] },
    { currency: 'GBP', items: [{ id: 'other', amount: 100 }] },
    { currency: 'GBP', unfinished: { 'item:other': '1000001' } },
    { currency: 'GBP', unfinished: { 'item:line': '12.00' } },
    { currency: 'GBP', unfinished: { bank: '1000001' } },
    { currency: 'GBP', confirmation: true },
  ]) assert.equal(applyAllocations(receipt, { ...base, money }, trip), null);
});

test('typed reading-name recovery preserves paired evidence from the authorized line, never copies OCR or AI evidence', () => {
  const original = setPairedTranslation({ ...receipt.items[0], name: 'Wasser', nameLanguage: 'de' as const }, 'en', 'Water', 'de');
  const initial = { ...receipt, items: [original] };
  const corrected = editReadingName(original, 'en', '  Sparkling water  ');
  const data = receiptEdits({ ...initial, items: [corrected] }, initial);
  assert.deepEqual(data.translated, [{ id:'line', language:'en', text:'  Sparkling water  ', source:'original' }]);
  assert.doesNotMatch(JSON.stringify(data), /Wasser|"sourceText"|"pairedText"|private-image|"provenance"/);
  const restored = applyAllocations(initial, data, trip)!;
  assert.deepEqual(restored.items[0].translations, corrected.translations);
  assert.equal(restored.items[0].name, original.name);
  assert.equal(restored.items[0].amount, original.amount);
  const refreshed = setPairedTranslation(original, 'en', 'New automatic pairing', 'de', 'user');
  const selected = { ...initial, items:[refreshed] };
  const refresh = receiptEdits(selected, initial);
  assert.equal(refresh.translated, undefined);
  assert.deepEqual(refresh.pairs,[{id:'line',language:'en',source:'original',sourceLanguage:'de',output:{kind:'new',value:'New automatic pairing'}}]);
  assert.doesNotMatch(JSON.stringify(refresh), /Wasser|Water|"sourceText"|"pairedText"|"provenance"/);
  assert.equal(receiptTextRecoveryComplete(selected,initial,refresh),true);
  assert.deepEqual(applyAllocations(initial,refresh,trip)?.items[0].translations,refreshed.translations);
  const impossible={...initial,items:[{...refreshed,translations:{en:{...refreshed.translations!.en!,sourceText:'unrelated source'}}}]};
  const incomplete=receiptEdits(impossible,initial);
  assert.equal(incomplete.pairs,undefined);
  assert.equal(receiptTextRecoveryComplete(impossible,initial,incomplete),false);
  assert.equal(receiptTextRecoveryComplete({ ...initial, items:[corrected] }, initial, data), true);
  assert.equal(receiptEdits(initial, initial).translated, undefined);
});

test('new typed translations keep the source name from before or after an original-name correction', () => {
  const original = { ...receipt.items[0], name: 'Brot', nameLanguage: 'de' as const };
  const initial = { ...receipt, items:[original] };
  const renamed = { ...original, name:'Vollkornbrot', fieldSources:{name:'user' as const} };
  for (const [edited, source] of [
    [{ ...editReadingName(original, 'en', 'Bread'), name:renamed.name, fieldSources:renamed.fieldSources }, 'original'],
    [editReadingName(renamed, 'en', 'Bread'), 'edited'],
  ] as const) {
    const data = receiptEdits({ ...initial, items:[edited] }, initial);
    assert.deepEqual(data.text?.names, [{id:'line',name:renamed.name}]);
    assert.deepEqual(data.translated, [{id:'line',language:'en',text:'Bread',source}]);
    const restored = applyAllocations(initial,data,trip)!;
    assert.equal(restored.items[0].name, edited.name);
    assert.deepEqual(restored.items[0].translations, edited.translations);
  }
});

test('selected forward and reverse pairing refreshes recover against exact authorised names without copying earlier text',()=>{
  const original=setPairedTranslation({...receipt.items[0],name:'Brot',nameLanguage:'de' as const},'en','Bread','de');
  const initial={...receipt,items:[original]};
  const renamed={...original,name:'Vollkornbrot',fieldSources:{name:'user' as const}};
  const cases=[
    editReadingName(setPairedTranslation(renamed,'en','Wholemeal bread','de','user'),'en','Wholegrain loaf'),
    setPairedTranslation({...original,name:'pain complet',nameLanguage:'fr' as const,fieldSources:{name:'user' as const}},'en','Bread','fr','user'),
    {...setPairedTranslation(original,'en','First result','de','user'),name:'Vollkornbrot',fieldSources:{name:'user' as const}},
    setPairedTranslation({...original,name:'Vollkornbrot',fieldSources:{name:'user' as const}},'en','Bread','de','user'),
  ];
  for(const edited of cases){
    const working={...initial,items:[edited]},data=receiptEdits(working,initial);
    assert.equal(receiptTextRecoveryComplete(working,initial,data),true);
    assert.equal(data.pairs?.length,1);
    const restored=applyAllocations(initial,data,trip);
    assert(restored);
    assert.equal(restored.items[0].name,edited.name);
    assert.equal(restored.items[0].nameLanguage,edited.nameLanguage);
    assert.deepEqual(restored.items[0].translations,edited.translations);
    assert.equal(restored.items[0].amount,original.amount);
    assert.doesNotMatch(JSON.stringify(data), /"sourceText"|"pairedText"|"provenance"|Brot|"Bread"/);
  }
  const withUnknown={...receipt.items[0],name:'Brot'};
  const detected=setPairedTranslation(withUnknown,'en','Bread','de','user');
  const unknown={...receipt,items:[withUnknown]},data=receiptEdits({...unknown,items:[detected]},unknown);
  assert.equal(data.pairs?.[0].establishLanguage,true);
  assert.equal(applyAllocations(unknown,data,trip)?.items[0].nameLanguage,'de');
});

test('pair recovery rejects unknown items, duplicate pair edits, copied evidence and unsupported original-language changes',()=>{
  const base=allocations(receipt);
  const good={id:'line',language:'fr',source:'original',output:{kind:'new',value:'Pain'}};
  for(const pairs of [
    [{...good,id:'unknown'}],[good,good],[{...good,source:'edited'}],[{...good,output:{kind:'prior-reading'}}],
    [{...good,output:{kind:'new',value:'x'.repeat(201)}}],[{...good,sourceText:'copied'}],[{...good,provenance:'ai'}],
    [{...good,establishLanguage:true}],[{...good,output:{kind:'new',value:'   '}}]
  ])assert.equal(applyAllocations(receipt,{...base,pairs},trip),null);
  assert.equal(applyAllocations(receipt,{...base,pairs:[good],translated:[{id:'line',language:'fr',text:'Pain',source:'original'}]},trip),null);
});

test('translation recovery rejects forged, duplicate, unbound and overlong fields', () => {
  const base = allocations(receipt);
  const edit = { id:'line',language:'fr',text:'Pain',source:'original' };
  for (const translated of [
    [{...edit,id:'unknown'}], [edit,edit], [{...edit, language:'invalid'}],
    [{...edit, text:'x'.repeat(201)}], [{...edit,source:'edited'}],
    [{...edit, sourceText:'forged'}], [ {...edit, provenance:'ai'} ],
  ]) assert.equal(applyAllocations(receipt,{...base,translated},trip),null);
});

test('explicit foreign receipt bank charge survives recovery, including raw over-limit input', () => {
  const start: ReceiptEditor = { ...receipt, currency: 'EUR', receiptScan: { version: 1, status: 'matched',
    printedTotal: 1250, printedCurrency: 'EUR', warnings: [],
    acknowledgement: { fingerprint: 'scan-v1:' + 'b'.repeat(64), reason: 'Old consent' } } };
  const changed = { ...start, bankAmount: 1479 };
  const intent = { receiptCurrency: 'EUR' as const, settlementCurrency: 'GBP', amount: 1479 };
  const raw = { bank: '1000001.25' };
  const data = receiptEdits(changed, start, raw, intent);
  assert.deepEqual(data.money, { currency: 'EUR', items: undefined,
    bank: { settlementCurrency: 'GBP', amount: 1479 }, unfinished: raw });
  assert.doesNotMatch(JSON.stringify(data), /1250|Old consent|private-image/);
  const restored = applyAllocations(start, data, trip)!;
  assert.equal(restored.bankAmount, 1479);
  assert.equal(restored.receiptScan?.acknowledgement, undefined);
  assert.equal(restored.receiptScan?.printedTotal, 1250);
  assert.equal(receiptEdits(changed, start, raw).money, undefined);
  assert.equal(receiptEdits(changed, start, raw, { ...intent, amount: 1400 }).money, undefined);
  assert.equal(receiptEdits(changed, start, raw, { ...intent, receiptCurrency: 'USD' }).money, undefined);
  assert.equal(applyAllocations(start, data, { ...trip, currency: 'USD' }), null);
  assert.equal(applyAllocations({ ...start, currency: 'GBP' }, { ...data, money: { ...data.money, currency: 'GBP' } }, trip), null);
});

test('explicit bank charge removal and empty charge recover without copying an unedited charge', () => {
  const start: ReceiptEditor = { ...receipt, currency: 'EUR', bankAmount: 1400 };
  const intent = { receiptCurrency: 'EUR' as const, settlementCurrency: 'GBP', amount: null };
  const changed = { ...start, bankAmount: undefined };
  const data = receiptEdits(changed, start, {}, intent);
  assert.deepEqual(data.money?.bank, { settlementCurrency: 'GBP', amount: null });
  assert.equal(applyAllocations(start, data, trip)?.bankAmount, undefined);
  assert.equal(applyAllocations(start, { ...data, money: { ...data.money, unfinished: { bank: '1000001' } } }, trip), null);
  assert.equal(receiptEdits(start, start).money, undefined);
  const empty = receiptEdits({ ...changed, bankAmount: 0 }, changed, { bank: '.' }, { ...intent, amount: 0 });
  assert.equal(applyAllocations(changed, empty, trip)?.bankAmount, 0);
  assert.deepEqual(empty.money?.unfinished, { bank: '.' });
  for (const bank of [{ settlementCurrency: 'GBP', amount: -1 }, { settlementCurrency: 'GBP', amount: 1.5 },
    { settlementCurrency: 'EUR', amount: 1400 }, { settlementCurrency: 'GBP', amount: 1400, confirmed: true }]) {
    assert.equal(applyAllocations(start, { ...data, money: { ...data.money, bank } }, trip), null);
  }
});

test('manual FX recovery binds explicit intent to the precise purchase and both currencies', () => {
  const start: ReceiptEditor = { ...receipt, currency: 'EUR', receiptScan: { version: 1, status: 'matched',
    printedTotal: 1250, printedCurrency: 'EUR', warnings: [],
    acknowledgement: { fingerprint: 'scan-v1:' + 'c'.repeat(64), reason: 'Old consent' } } };
  const date = '2026-12-21', time = '10:21', timezone = 'Europe/Paris';
  const changed: ReceiptEditor = { ...start, date, time, timezone, fx: { rate: 0.75234567, source: 'manual', asOf: date },
    fieldSources: { date: 'user', time: 'user', timezone: 'user' } };
  const intent = { receiptCurrency: 'EUR' as const, settlementCurrency: 'GBP', date, time, timezone, rate: 0.75234567 };
  const data = receiptEdits(changed, start, {}, undefined, intent);
  assert.deepEqual(data.money?.fx, { date, time, timezone, settlementCurrency: 'GBP', rate: 0.75234567 });
  assert.doesNotMatch(JSON.stringify(data), /1250|Old consent|private-image/);
  const restored = applyAllocations(start, data, trip)!;
  assert.deepEqual(restored.fx, changed.fx);
  assert.equal(restored.receiptScan?.acknowledgement, undefined);
  assert.equal(receiptEdits(changed, start).money?.fx, undefined);
  for (const wrong of [{ ...intent, time: '10:22' }, { ...intent, date: start.date },
    { ...intent, timezone: 'Europe/London' }, { ...intent, receiptCurrency: 'USD' as const }, { ...intent, rate: 0.75 }]) {
    assert.equal(receiptEdits(changed, start, {}, undefined, wrong).money?.fx, undefined);
  }
  assert.equal(applyAllocations(start, data, { ...trip, currency: 'USD' }), null);
  for (const wrong of [{ ...data.money?.fx, rate: -1 }, { ...data.money?.fx, rate: Infinity },
    { ...data.money?.fx, asOf: date }, { ...data.money?.fx, date: start.date },
    { ...data.money?.fx, settlementCurrency: 'EUR' }]) {
    assert.equal(applyAllocations(start, { ...data, money: { ...data.money, fx: wrong } }, trip), null);
  }
});

test('explicit reference reset restores no rate, while automated reference results are never copied', () => {
  const start: ReceiptEditor = { ...receipt, currency: 'EUR', fx: { source: 'manual', rate: 0.75, asOf: receipt.date } };
  const reference = { ...start, fx: { source: 'reference' as const, rate: 0.864321, asOf: receipt.date } };
  const intent = { receiptCurrency: 'EUR' as const, settlementCurrency: 'GBP', date: start.date,
    time: start.time, timezone: start.timezone, rate: null };
  const data = receiptEdits(reference, start, {}, undefined, intent);
  assert.equal(data.money?.fx?.rate, null);
  assert.doesNotMatch(JSON.stringify(data), /0\.864321|reference/);
  assert.equal(applyAllocations(start, data, trip)?.fx, undefined);
  assert.equal(receiptEdits(reference, start).money, undefined);
  assert.equal(receiptEdits({ ...start, fx: undefined }, start, {}, undefined, intent).money?.fx?.rate, null);
  assert.equal(receiptEdits(start, start, {}, undefined, intent).money, undefined);
});

test('explicit receipt currency correction recovers the selected code and amounts, never the old conversion', () => {
  const start: ReceiptEditor = { ...receipt, currency: 'EUR', bankAmount: 1479, fx: { source:'manual', rate:0.73, asOf:receipt.date },
    receiptScan: { version:1, status:'matched', printedTotal:1250, printedCurrency:'EUR', warnings:[],
      acknowledgement:{fingerprint:'scan-v1:'+'d'.repeat(64),reason:'Old review'} } };
  const changed: ReceiptEditor = { ...start, currency:'USD', fx:undefined, bankAmount:undefined,
    fieldSources:{currency:'user'},
    items:[{...start.items[0],amount:1300,fieldSources:{amount:'user'}}] };
  const raw = {'item:line':'1000001.25'};
  const data = receiptEdits(changed,start,raw,undefined,undefined,'USD');
  assert.equal(data.currencyChange,'USD');
  assert.deepEqual(data.money,{currency:'USD',items:[{id:'line',amount:1300}],unfinished:raw});
  assert.doesNotMatch(JSON.stringify(data), /1250|1479|0\.73|Old review|private-image/);
  const restored = applyAllocations(start,data,trip)!;
  assert.equal(restored.currency,'USD');
  assert.equal(restored.fieldSources?.currency,'user');
  assert.equal(restored.items[0].amount,1300);
  assert.equal(restored.fx,undefined);
  assert.equal(restored.bankAmount,undefined);
  assert.equal(restored.receiptScan?.printedCurrency,'EUR');
  assert.equal(restored.receiptScan?.acknowledgement,undefined);
  assert.equal(receiptEdits(changed,start,raw).currencyChange,undefined);
  assert.equal(receiptEdits(changed,start,raw,undefined,undefined,'GBP').money,undefined);
  assert.equal(receiptEdits({...changed,fieldSources:{currency:'ai'}},start,raw,undefined,undefined,'USD').currencyChange,undefined);
  for (const value of ['XYZ','EUR',null]) assert.equal(applyAllocations(start,{...data,currencyChange:value},trip),null);
});

test('new currency conversion edits are bound to the selected currency, including switching back to the original', () => {
  const start: ReceiptEditor = {...receipt,currency:'EUR',bankAmount:740,fx:{source:'manual',rate:0.73,asOf:receipt.date}};
  const changed: ReceiptEditor = {...start,currency:'USD',bankAmount:829,fx:{source:'manual',rate:0.8,asOf:receipt.date},fieldSources:{currency:'user'}};
  const bank={receiptCurrency:'USD' as const,settlementCurrency:'GBP',amount:829};
  const fx={receiptCurrency:'USD' as const,settlementCurrency:'GBP',date:receipt.date,time:receipt.time,timezone:receipt.timezone,rate:0.8};
  const data=receiptEdits(changed,start,{},bank,fx,'USD');
  assert.deepEqual(data.money?.bank,{settlementCurrency:'GBP',amount:829});
  assert.equal(data.money?.fx?.rate,0.8);
  const restored=applyAllocations(start,data,trip)!;
  assert.equal(restored.currency,'USD');
  assert.equal(restored.bankAmount,829);
  assert.deepEqual(restored.fx,changed.fx);
  assert.equal(receiptEdits(changed,start,{}, {...bank,receiptCurrency:'EUR'}, {...fx,receiptCurrency:'EUR'},'USD').money,undefined);
  const back={...start,bankAmount:undefined,fx:undefined,fieldSources:{currency:'user' as const}};
  const reverted=receiptEdits(back,start,{},undefined,undefined,'EUR');
  assert.equal(reverted.currencyChange,'EUR');
  assert.equal(applyAllocations(start,reverted,trip)?.bankAmount,undefined);
  assert.equal(applyAllocations(start,reverted,trip)?.fx,undefined);
});

test('explicit manual line addition and removal recover only chosen IDs, typed values and allocations', () => {
  const start: ReceiptEditor = {...receipt, items:[receipt.items[0],{id:'remove',name:'Scanned private line',amount:600,members:['a']}],
    receiptScan:{version:1,status:'matched',printedTotal:1850,printedCurrency:'GBP',warnings:[],
      acknowledgement:{fingerprint:'scan-v1:'+'e'.repeat(64),reason:'Earlier approval'}}};
  const added = {id:'manual',name:'  Missing line  ',amount:250,members:['b'],splitMode:'custom' as const,
    fieldSources:{name:'user' as const,amount:'user' as const}};
  const edit: ReceiptEditor = {...start,items:[start.items[0],added]};
  const lineChange={added:['manual'],removed:['remove']};
  const raw={'item:manual':'1000001.25'};
  const data=receiptEdits(edit,start,raw,undefined,undefined,undefined,lineChange);
  assert.deepEqual(data.lineChange,lineChange);
  assert.deepEqual(data.text?.names,[{id:'manual',name:added.name}]);
  assert.deepEqual(data.money?.items,[{id:'manual',amount:250}]);
  assert.deepEqual(data.money?.unfinished,raw);
  assert.equal(receiptTextRecoveryComplete(edit,start,data),true);
  assert.doesNotMatch(JSON.stringify(data),/Scanned private line|Personal item|private-image|Earlier approval|1850|1250/);
  const restored=applyAllocations(start,data,trip)!;
  assert.deepEqual(restored.items.map(item=>[item.id,item.name,item.amount,item.members]),edit.items.map(item=>[item.id,item.name,item.amount,item.members]));
  assert.equal(restored.receiptScan?.printedTotal,1850);
  assert.equal(restored.receiptScan?.acknowledgement,undefined);
  const unapproved=receiptEdits(edit,start,raw);
  assert.equal(unapproved.lineChange,undefined);
  assert.equal(receiptTextRecoveryComplete(edit,start,unapproved),false);
  assert.equal(applyAllocations(start,unapproved,trip),null);
});

test('line recovery refuses wrong scope, forged evidence and non-manual new values', () => {
  const start: ReceiptEditor={...receipt,items:[receipt.items[0],{id:'remove',name:'Scanned',amount:600,members:['a']}]};
  const added={id:'manual',name:'',amount:0,members:['a'],splitMode:'default' as const};
  const edit: ReceiptEditor={...start,items:[start.items[0],added]};
  const change={added:['manual'],removed:['remove']};
  const data=receiptEdits(edit,start,{},undefined,undefined,undefined,change);
  assert.equal(receiptTextRecoveryComplete(edit,start,data),true);
  for(const lineChange of [
    {added:['manual','manual'],removed:['remove']}, {added:['line'],removed:['remove']},
    {added:['manual'],removed:['unknown']}, {added:['manual'],removed:['remove','remove']},
    {added:[],removed:['remove','line']}, {added:['manual'],removed:['remove'],receiptId:'forged'},
    {added:Array(201).fill('manual'),removed:['remove']},
  ]) assert.equal(applyAllocations(start,{...data,lineChange},trip),null);
  assert.equal(applyAllocations(start,{...data,items:[data.items[1],data.items[0]]},trip),null);
  for(const item of [
    {...added,name:'OCR copied name',fieldSources:{name:'receipt' as const}},
    {...added,amount:250,fieldSources:{amount:'ai' as const}},
    {...added,nameLanguage:'de' as const},
  ]) {
    const candidate={...edit,items:[edit.items[0],item]};
    const projection=receiptEdits(candidate,start,{},undefined,undefined,undefined,change);
    assert.equal(receiptTextRecoveryComplete(candidate,start,projection),false);
  }
  const removedOnly={...start,items:[start.items[0]]};
  const removed=receiptEdits(removedOnly,start,{},undefined,undefined,undefined,{added:[],removed:['remove']});
  assert.deepEqual(applyAllocations(start,removed,trip)?.items.map(item=>item.id),['line']);
  assert.equal(removed.money,undefined);
});

test('explicit printed evidence corrections recover separately from item values and never restore prior approval', () => {
  const scan: NonNullable<ReceiptEditor['receiptScan']> = { version:1,status:'matched',printedTotal:1250,printedSubtotal:1250,
    printedCurrency:'GBP',warnings:[],acknowledgement:{fingerprint:'scan-v1:'+'f'.repeat(64),reason:'Earlier review'} };
  const start={...receipt,receiptScan:scan};
  const edit: ReceiptEditor={...start,receiptScan:{...scan,printedTotal:1301,printedSubtotal:null,printedCurrency:'EUR',
    fieldSources:{printedTotal:'user',printedSubtotal:'user',printedCurrency:'user'}}};
  const data=receiptEdits(edit,start);
  assert.deepEqual(data.printed,{printedTotal:1301,printedSubtotal:null,printedCurrency:'EUR'});
  assert.equal(receiptEvidenceRecoveryComplete(edit,start,data),true);
  assert.doesNotMatch(JSON.stringify(data),/1250|Earlier review|private-image/);
  const restored=applyAllocations(start,data,trip)!;
  assert.equal(restored.currency,'GBP');
  assert.equal(restored.items[0].amount,1250);
  assert.equal(restored.receiptScan?.printedTotal,1301);
  assert.equal(restored.receiptScan?.printedSubtotal,null);
  assert.equal(restored.receiptScan?.printedCurrency,'EUR');
  assert.deepEqual(restored.receiptScan?.fieldSources,edit.receiptScan?.fieldSources);
  assert.equal(restored.receiptScan?.acknowledgement,undefined);
  assert.equal(receiptEdits(start,start).printed,undefined);
  assert.equal(applyAllocations(receipt,data,trip),null);
  for(const printed of [{printedCurrency:'XYZ'},{printedTotal:-1},{printedTotal:1.5},{printedTotal:100000001},
    {printedTotal:1300,acknowledgement:true},{}]) assert.equal(applyAllocations(start,{...data,printed},trip),null);
});

test('unsupported adjustment, location and provider evidence edits cannot replace a durable projection', () => {
  const start: ReceiptEditor={...receipt,receiptScan:{version:1,status:'matched',printedTotal:1250,printedCurrency:'GBP',warnings:[]}};
  const newerName: ReceiptEditor={...start,title:'Changed title',fieldSources:{title:'user'}};
  assert.equal(receiptEvidenceRecoveryComplete(newerName,start,receiptEdits(newerName,start)),true);
  const changed: ReceiptEditor[]=[
    {...newerName,adjustments:[{id:'tip',kind:'charge',amount:100,scope:{type:'receipt'},source:'user'}]},
    {...newerName,locationHint:{latitude:53.4,longitude:-3.05,accuracy:25,capturedAt:'2026-12-18T12:00:00.000Z'}},
    {...newerName,receiptScan:{...start.receiptScan!,printedTotal:1330,fieldSources:{printedTotal:'receipt'}}},
    {...newerName,receiptScan:undefined},
  ];
  for(const entry of changed) {
    const data=receiptEdits(entry,start);
    assert.equal(data.text?.title,'Changed title');
    assert.equal(receiptEvidenceRecoveryComplete(entry,start,data),false);
  }
  // Derived status/acknowledgement does not masquerade as another typed edit.
  const reviewed={...newerName,receiptScan:{...start.receiptScan!,status:'needs-review' as const}};
  assert.equal(receiptEvidenceRecoveryComplete(reviewed,start,receiptEdits(reviewed,start)),true);
});

test('unfinished printed evidence stays separate from line money and the last independently valid evidence', () => {
  const start: ReceiptEditor = { ...receipt, currency: 'EUR', receiptScan: { version: 1, status: 'matched',
    printedSubtotal: 1250, printedTotal: 1250, printedCurrency: 'GBP', warnings: [],
    acknowledgement: { fingerprint: 'scan-v1:' + 'f'.repeat(64), reason: 'Old review' } } };
  const raw = { printedSubtotal: '.', printedTotal: '1000001,25' };
  const data = receiptEdits(start, start, raw);
  assert.deepEqual(data.money?.unfinished, raw);
  assert.equal(data.printed, undefined);
  assert.doesNotMatch(JSON.stringify(data), /1250|Old review|private-image/);
  const restored = applyAllocations(start, data, trip)!;
  assert.equal(restored.receiptScan?.printedTotal, 1250);
  assert.equal(restored.receiptScan?.printedCurrency, 'GBP');
  assert.equal(restored.items[0].amount, 1250);
  assert.equal(restored.receiptScan?.acknowledgement, undefined);
  assert.equal(receiptEdits(receipt, receipt, raw).money, undefined);
  assert.equal(applyAllocations(receipt, { ...allocations(receipt), money: { currency: 'GBP', unfinished: raw } }, trip), null);
  for (const value of ['', '12.30', 'not money']) {
    assert.equal(applyAllocations(start, { ...data, money: { ...data.money, unfinished: { printedTotal: value } } }, trip), null);
  }
});

test('applied adjustment deltas recover in order without duplicating unchanged original evidence', () => {
  const retained: Adjustment = { id: 'keep', kind: 'discount', amount: 20, label: 'Private unchanged coupon', scope: { type: 'receipt' }, source: 'receipt' };
  const edited: Adjustment = { id: 'edit', kind: 'discount', amount: 100, label: 'Private scanned reduction', scope: { type: 'items', itemIds: ['line'] }, source: 'receipt' };
  const removed: Adjustment = { id: 'remove', kind: 'charge', amount: 50, scope: { type: 'receipt' }, source: 'user' };
  const start: ReceiptEditor = { ...receipt, adjustments: [retained, edited, removed],
    receiptScan: { version: 1, status: 'matched', warnings: [], printedTotal: 1130,
      acknowledgement: { fingerprint: 'scan-v1:' + 'a'.repeat(64), reason: 'Earlier consent' } } };
  const candidate: Adjustment = { ...edited, amount: undefined, percent: 10, source: 'user' };
  const added: Adjustment = { id: 'new', kind: 'charge', amount: 75, label: 'Typed service', scope: { type: 'receipt' }, source: 'user' };
  const changed: ReceiptEditor = { ...start, adjustments: [retained, candidate, added] };
  const intent = adjustmentIntents();
  recordAdjustmentIntents(intent, start, changed);
  assert.equal(receiptEvidenceRecoveryComplete(changed, start, receiptEdits(changed, start)), false);
  const data = receiptEdits(changed, start, {}, undefined, undefined, undefined, undefined, intent);
  assert.ok(data.adjustments);
  assert.deepEqual(data.adjustments.removed, ['remove']);
  assert.deepEqual(data.adjustments.edited, [{ id: 'edit', set: { percent: 10 }, unset: ['amount'], evidence: undefined }]);
  assert.deepEqual(data.adjustments.added[0].set, { kind: 'charge', label: 'Typed service', amount: 75, scope: { type: 'receipt' } });
  assert.doesNotMatch(JSON.stringify(data), /Private|Earlier consent|1130|private-image/);
  assert.equal(receiptEvidenceRecoveryComplete(changed, start, data), true);
  const resumed = applyAllocations(start, data, trip)!;
  assert.deepEqual(JSON.parse(JSON.stringify(resumed.adjustments)), JSON.parse(JSON.stringify(changed.adjustments)));
  assert.equal(resumed.receiptScan?.acknowledgement, undefined);
  assert.equal(resumed.items[0].amount, 1250);
  // A later changed provider proposal must not borrow the form's permission.
  const raced = { ...changed, adjustments: [retained, { ...candidate, percent: 20 }, added] };
  assert.equal(receiptEvidenceRecoveryComplete(raced, start, receiptEdits(raced, start, {}, undefined, undefined, undefined, undefined, intent)), false);
  for (const bad of [
    { ...data.adjustments, removed: ['unknown'] },
    { ...data.adjustments, edited: [...data.adjustments.edited, ...data.adjustments.edited] },
    { ...data.adjustments, edited: [{ ...data.adjustments.edited[0], set: { percent: 10, sourceLineIndex: 8 } }] },
    { ...data.adjustments, edited: [{ id: 'edit', set: { scope: { type: 'items', itemIds: ['unknown'] } }, unset: [] }] },
    { ...data.adjustments, added: [{ ...data.adjustments.added[0], set: { ...data.adjustments.added[0].set, memberSplit: { mode: 'equal', memberIds: ['other'] } } }] },
  ]) assert.equal(applyAllocations(start, { ...data, adjustments: bad }, trip), null);
});

test('applied printed-line linkage and offer quantities recover by reference, not copied OCR', () => {
  const start: ReceiptEditor = { ...receipt, receiptScan: { version: 1, status: 'needs-review', warnings: [],
    sourceLines: [{ lineIndex: 7, observedText: 'Private offer text', amount: -400, kind: 'adjustment', mappedTo: 'unmapped' }] } };
  const offer: Adjustment = { id: 'offer', kind: 'discount', label: 'Private offer text', scope: { type: 'items', itemIds: ['line'] }, group: 'A',
    rule: { version: 1, benefit: 'price', value: 0, buy: 2, cheapest: 1, pairing: 'highest-lowest' },
    printedAmount: 400, sourceLineIndex: 7, source: 'user' };
  const changed: ReceiptEditor = { ...start, adjustments: [offer],
    items: [{ ...start.items[0], quantity: { total: 2 }, fieldSources: { quantity: 'user' } }] };
  const intent = adjustmentIntents();
  recordAdjustmentIntents(intent, start, changed);
  const data = receiptEdits(changed, start, {}, undefined, undefined, undefined, undefined, intent);
  assert.deepEqual(data.adjustments?.added[0].evidence, { lineIndex: 7, label: true, printedAmount: true });
  assert.deepEqual(data.adjustments?.quantities, [{ id: 'line', total: 2 }]);
  assert.doesNotMatch(JSON.stringify(data), /Private offer text|400|sourceLineIndex/);
  const resumed = applyAllocations(start, data, trip)!;
  assert.deepEqual(JSON.parse(JSON.stringify(resumed.adjustments)), [offer]);
  assert.deepEqual(resumed.items[0].quantity, { total: 2 });
  assert.equal(resumed.items[0].fieldSources?.quantity, 'user');
  assert.equal(receiptEvidenceRecoveryComplete(changed, start, data), true);
  // Editing an existing linked adjustment can reconstruct newly confirmed
  // printed data from its existing link, but cannot relink that record.
  const originalLinked: ReceiptEditor = { ...start, adjustments: [{ id: 'offer', kind: 'discount', amount: 400,
    scope: { type: 'items', itemIds: ['line'] }, sourceLineIndex: 7, source: 'receipt' }] };
  const updatedLinked = { ...changed, adjustments: [offer] };
  const linkedIntent = adjustmentIntents();
  recordAdjustmentIntents(linkedIntent, originalLinked, updatedLinked);
  const linkedData = receiptEdits(updatedLinked, originalLinked, {}, undefined, undefined, undefined, undefined, linkedIntent);
  assert.deepEqual(linkedData.adjustments?.edited[0].evidence, { lineIndex: 7, label: true, printedAmount: true });
  assert.doesNotMatch(JSON.stringify(linkedData), /Private offer text|400/);
  assert.deepEqual(JSON.parse(JSON.stringify(applyAllocations(originalLinked, linkedData, trip)?.adjustments)), [offer]);
  assert.equal(applyAllocations(originalLinked, { ...linkedData, adjustments: { ...linkedData.adjustments!, edited: [{
    ...linkedData.adjustments!.edited[0], evidence: { lineIndex: 8, label: true },
  }] } }, trip), null);
  const noSource = { ...start, receiptScan: { ...start.receiptScan!, sourceLines: [] } };
  assert.equal(applyAllocations(noSource, data, trip), null);
  const duplicateSource = { ...start, receiptScan: { ...start.receiptScan!, sourceLines: [...start.receiptScan!.sourceLines!, ...start.receiptScan!.sourceLines!] } };
  assert.equal(applyAllocations(duplicateSource, data, trip), null);
  const backgroundQuantity = { ...start, items: [{ ...start.items[0], quantity: { total: 2 }, fieldSources: { quantity: 'receipt' as const } }] };
  assert.equal(receiptEvidenceRecoveryComplete(backgroundQuantity, start, receiptEdits(backgroundQuantity, start)), false);
});

test('confirmed common offer-scope edits preserve the exact reviewed ordered list and only changed fields', () => {
  const first: Adjustment = { id: 'a1', kind: 'discount', amount: 100, scope: { type: 'items', itemIds: ['line'] }, group: 'A', source: 'user' };
  const second: Adjustment = { ...first, id: 'a2', amount: 200, label: 'Unchanged other rule' };
  const start: ReceiptEditor = { ...receipt, items: [...receipt.items, { id: 'two', name: 'Other', amount: 1000, members: ['a'] }], adjustments: [first, second] };
  const changed: ReceiptEditor = { ...start, adjustments: adjustmentCandidates(start.adjustments!, { ...first, scope: { type: 'items', itemIds: ['line', 'two'] } }, first.id)! };
  const intent = adjustmentIntents();
  recordAdjustmentIntents(intent, start, changed);
  const data = receiptEdits(changed, start, {}, undefined, undefined, undefined, undefined, intent);
  assert.deepEqual(data.adjustments?.edited.map(value => [value.id, value.set]), [['a1', { scope: { type: 'items', itemIds: ['line', 'two'] } }], ['a2', { scope: { type: 'items', itemIds: ['line', 'two'] } }]]);
  assert.doesNotMatch(JSON.stringify(data), /Unchanged other rule|1000/);
  assert.deepEqual(JSON.parse(JSON.stringify(applyAllocations(start, data, trip)?.adjustments)), changed.adjustments);
  assert.equal(receiptEvidenceRecoveryComplete(changed, start, data), true);
  assert.equal(receiptEvidenceRecoveryComplete({ ...changed, adjustments: [...changed.adjustments!].reverse() }, start, receiptEdits({ ...changed, adjustments: [...changed.adjustments!].reverse() }, start, {}, undefined, undefined, undefined, undefined, intent)), false);
});

test('unfinished explicit exchange rate text is scoped and never substitutes a fetched rate', () => {
  const start: ReceiptEditor = { ...receipt, currency: 'EUR', fx: { source: 'reference', rate: 0.86, asOf: receipt.date },
    receiptScan: { version: 1, status: 'matched', printedTotal: 1250, warnings: [],
      acknowledgement: { fingerprint: 'scan-v1:' + 'b'.repeat(64), reason: 'Old consent' } } };
  const changed = { ...start, fx: undefined };
  const intent = { receiptCurrency: 'EUR' as const, settlementCurrency: 'GBP',
    date: start.date, time: start.time, timezone: start.timezone, rate: null };
  for (const text of ['', '.', '0,', '1e-', '100000001', '-2', '1,2.3']) {
    const raw = { fx: text };
    const data = receiptEdits(changed, start, raw, undefined, intent);
    assert.deepEqual(data.money?.unfinished, raw);
    assert.equal(data.money?.fx?.rate, null);
    assert.doesNotMatch(JSON.stringify(data), /0\.86|Old consent/);
    const restored = applyAllocations(start, data, trip)!;
    assert.equal(restored.fx, undefined);
    assert.equal(restored.receiptScan?.acknowledgement, undefined);
    assert.equal(applyAllocations(start, data, { ...trip, currency: 'USD' }), null);
    assert.equal(applyAllocations(start, { ...data, money: { ...data.money, fx: undefined } }, trip), null);
    assert.equal(applyAllocations(start, { ...data, money: { ...data.money, fx: { ...data.money!.fx!, rate: 0.75 } } }, trip), null);
    assert.equal(applyAllocations(start, { ...data, money: { ...data.money, unfinished: { fx: '0.75' } } }, trip), null);
    assert.equal(receiptEdits(changed, start, raw).money, undefined);
    assert.equal(receiptEdits(changed, start, raw, undefined, { ...intent, date: '2026-12-19' }).money, undefined);
  }
});

test('explicit typed place and device-hint removal recover without copying original coordinates',()=>{
  const hint={latitude:12.3456,longitude:45.6789,accuracy:15,capturedAt:'2026-12-18T12:00:00.000Z'};
  const original:ReceiptEditor={...receipt,location:{label:'Original private printed address',source:'receipt'},locationHint:hint};
  const changed:ReceiptEditor={...original,location:{label:'  Typed cafe  ',source:'user'},locationHint:undefined,fieldSources:{location:'user'}};
  const data=receiptEdits(changed,original,{},undefined,undefined,undefined,undefined,undefined,{label:'  Typed cafe  ',removeHint:true});
  assert.deepEqual(data.place,{label:'  Typed cafe  ',removeHint:true});
  assert.doesNotMatch(JSON.stringify(data),/Original private|latitude|longitude|accuracy|capturedAt|12\.3456/);
  assert.equal(receiptEvidenceRecoveryComplete(changed,original,data),true);
  const restored=applyAllocations(original,data,trip)!;
  assert.deepEqual(restored.location,changed.location);
  assert.equal(restored.locationHint,undefined);
  assert.equal(restored.fieldSources?.location,'user');
  const unrecorded=receiptEdits(changed,original);
  assert.equal(unrecorded.place,undefined);
  assert.equal(receiptEvidenceRecoveryComplete(changed,original,unrecorded),false);
  const newHint={...changed,locationHint:{...hint,latitude:2}};
  assert.equal(receiptEvidenceRecoveryComplete(newHint,original,receiptEdits(newHint,original,{},undefined,undefined,undefined,undefined,undefined,{label:'  Typed cafe  '})),false);
  assert.equal(applyAllocations(original,{...data,place:{...data.place,latitude:1}},trip),null);
  assert.equal(applyAllocations(original,{...data,place:{label:'',removeHint:true}},trip),null);
  const cleared={...original,location:undefined,fieldSources:{location:'user' as const}};
  const removal=receiptEdits(cleared,original,{},undefined,undefined,undefined,undefined,undefined,{label:null});
  assert.deepEqual(removal.place,{label:null});
  assert.equal(applyAllocations(original,removal,trip)?.location,undefined);
});

test('dependent photo operation waits for exact receipt recovery projection and rejects unsupported edits',async()=>{
  const accountId='flush-account',current=()=>true,notices:string[]=[];
  const scopeTrip={...trip,id:'flush-trip'};
  const recovery=receiptAllocationRecovery(accountId,scopeTrip,receipt,current,current,value=>notices.push(value));
  const changed:ReceiptEditor={...receipt,title:'Typed title',fieldSources:{title:'user'}};
  assert.equal(await recovery.flush(changed),true);
  const epoch=await capturePaymentDraftEpoch(accountId,current);assert.equal(epoch.status,'current');
  if(epoch.status!=='current')return;
  const scope={accountId,tripId:scopeTrip.id,entryId:receipt.draftId!,accountEpoch:epoch.value};
  const slot=await receiptSlot(scope,current);
  assert.equal(slot.status,'current');if(slot.status!=='current')return;
  assert(slot.value.draft);
  const prior=structuredClone(slot.value.draft);
  const unsupported={...changed,title:'Automatic unreadable change',fieldSources:{title:'ai' as const}};
  assert.equal(await recovery.flush(unsupported),false);
  const after=await receiptSlot(scope,current);
  assert.equal(after.status,'current');if(after.status!=='current')return;
  assert.deepEqual(after.value.draft,prior,'unsupported projection must retain earlier owned checkpoint');
  assert(notices.includes('unavailable'));
  const competing=receiptAllocationRecovery(accountId,scopeTrip,receipt,current,current,()=>{});
  assert.equal(await competing.flush(receipt),false);
});

function waitingFixture(tripId:string){
  const initial:ReceiptEditor={...receipt,id:'waiting-draft',draftId:'waiting-draft',title:'',items:[],fieldSources:{}};
  const {draftId:_,...data}=initial;void _;
  const waiting={...trip,id:tripId,drafts:[{...data,status:'waiting' as const}]};
  const scanned:ReceiptEditor={...initial,title:'Recognised shop',items:[{id:'scan-line',name:'Recognised bread',amount:765,members:['a','b']}],fieldSources:{title:'receipt'}};
  const {draftId:__,...scannedData}=scanned;void __;
  const reviewed={...waiting,drafts:[{...scannedData,status:'review' as const}]};
  const personalised:ReceiptEditor={...initial,title:'  Typed café  ',date:'2026-12-19',payer:'b',
    location:{label:'My typed place',source:'user'},fieldSources:{title:'user',date:'user',payer:'user',location:'user'}};
  return {initial,waiting,scanned,reviewed,personalised};
}
async function waitRecoveryStatus(start:(notify:(value:string)=>void)=>ReturnType<typeof receiptAllocationRecovery>,expected:string){
  let resolve!:()=>void;
  const status=new Promise<void>(done=>resolve=done);
  const controller=start(value=>{if(value===expected)resolve();});
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{await Promise.race([status,new Promise<void>((_,reject)=>{timer=setTimeout(()=>reject(Error('Missing recovery state '+expected)),1500);})]);}
  finally{clearTimeout(timer);}
  return controller;
}
test('pre-proposal personal details survive reload and require an explicit scoped resume with recognised amounts',async()=>{
  const account='waiting-personal-reload',current=()=>true;
  const {initial,waiting,scanned,reviewed,personalised}=waitingFixture('waiting-personal-trip');
  const first=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  assert.equal(first.waiting,true);assert.equal(await first.flush(personalised),true);
  const epoch=await capturePaymentDraftEpoch(account,current);assert.equal(epoch.status,'current');if(epoch.status!=='current')return;
  const scope={accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value};
  const stored=await receiptSlot(scope,current);assert.equal(stored.status,'current');if(stored.status!=='current')return;
  const payload=stored.value.draft?.entry as {version:number;personal:unknown};
  assert.equal(payload.version,17);
  assert.deepEqual(payload.personal,{title:personalised.title,purchase:{date:personalised.date},payer:'b',place:{label:'My typed place'}});
  assert.deepEqual(Object.keys(payload).sort(),["binding","digest","personal","version"]);
  assert.doesNotMatch(JSON.stringify(payload.personal),/private-image|Personal item|1250|scan-line|765/);
  const reopened=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,waiting,initial,current,current,notify),'available');
  const fields=await reopened.choose(waiting,false,current);
  assert.ok(fields);const restored=applyAllocations(initial,fields,waiting)!;
  assert.equal(restored.title,personalised.title);assert.equal(restored.date,personalised.date);assert.equal(restored.payer,'b');
  assert.deepEqual(restored.location,personalised.location);
  const prior=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'prior-personal');
  const result=await prior.choose(reviewed,false,current);
  assert.ok(result);const withScan=applyAllocations(scanned,result,reviewed)!;
  assert.deepEqual(JSON.parse(JSON.stringify(withScan.items)),JSON.parse(JSON.stringify(scanned.items)));
  assert.equal(withScan.title,personalised.title);assert.equal(withScan.payer,'b');assert.equal(withScan.date,personalised.date);
  const migrated=await receiptSlot(scope,current);assert.equal(migrated.status,'current');if(migrated.status==='current')assert.notEqual((migrated.value.draft?.entry as {version:number}).version,17);
});
test('waiting details cannot be rebased onto another photo or changed roster, and unsupported money is not copied',async()=>{
  const account='waiting-personal-isolation',current=()=>true;
  const {initial,waiting,scanned,reviewed,personalised}=waitingFixture('waiting-personal-isolation');
  const first=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  assert.equal(await first.flush(personalised),true);
  assert.equal(await first.flush({...personalised,tip:100,fieldSources:{...personalised.fieldSources,tip:'user'}},{tip:'1000001'}),false);
  const epoch=await capturePaymentDraftEpoch(account,current);if(epoch.status!=='current')throw Error('missing epoch');
  const scope={accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value};
  const before=await receiptSlot(scope,current);
  assert.doesNotMatch(JSON.stringify(before),/1000001|"tip"/);
  for(const [candidate,entry] of [
    [{...reviewed,drafts:reviewed.drafts.map(d=>({...d,receiptId:'different-photo'}))},{...scanned,receiptId:'different-photo'}],
    [{...reviewed,members:reviewed.members.slice(0,1)},scanned],
  ] as const){
    const other=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,candidate as Trip,entry,current,current,notify),'available');
    assert.equal(await other.choose(candidate as Trip,false,current),undefined);
    assert.deepEqual(await receiptSlot(scope,current),before);
  }
});
test('a still-mounted first scan adopts only its exact waiting personal generation',async()=>{
  const account='waiting-personal-handoff',current=()=>true;
  const {initial,waiting,scanned,reviewed,personalised}=waitingFixture('waiting-handoff-trip');
  const first=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  first.update(personalised);
  const displayed:ReceiptEditor={...scanned,title:personalised.title,date:personalised.date,payer:personalised.payer,location:personalised.location,
    fieldSources:personalised.fieldSources};
  const handoff=first.finishWaiting(displayed);assert.ok(handoff);
  const next=receiptAllocationRecovery(account,reviewed,scanned,current,current,()=>{},handoff);
  next.recordPlaceEdit(scanned,displayed);
  assert.equal(await next.flush(displayed),true);
  const epoch=await capturePaymentDraftEpoch(account,current);if(epoch.status!=='current')throw Error('missing epoch');
  const slot=await receiptSlot({accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value},current);
  assert.equal(slot.status,'current');if(slot.status==='current'){
    assert.notEqual((slot.value.draft?.entry as {version:number}).version,17);
    assert.doesNotMatch(JSON.stringify(slot.value.draft?.entry),/Recognised bread|765/);
  }
});

test('an explicitly selected pre-recognition revision cannot replace a newer or tampered checkpoint',async()=>{
  const account='waiting-personal-cas',current=()=>true;
  const {initial,waiting,scanned,reviewed,personalised}=waitingFixture('waiting-cas-trip');
  const first=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  assert.equal(await first.flush(personalised),true);
  const prior=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'prior-personal');
  const epoch=await capturePaymentDraftEpoch(account,current);if(epoch.status!=='current')throw Error('missing epoch');
  const scope={accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value};
  const stored=await receiptSlot(scope,current);
  if(stored.status!=='current'||!stored.value.draft)throw Error('missing checkpoint');
  const payload=stored.value.draft.entry as {version:number;personal:Record<string,unknown>};
  const forged=await receiptSlot(scope,current,{expected:stored.value.revision,entry:{...payload,personal:{...payload.personal,money:{amount:999999}}}});
  assert.equal(forged.status,'current');
  assert.equal(await prior.choose(reviewed,false,current),undefined);
  assert.deepEqual(await receiptSlot(scope,current),forged);
  const untrusted=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'available');
  assert.equal(await untrusted.choose(reviewed,false,current),undefined);
  assert.deepEqual(await receiptSlot(scope,current),forged);
});

test('explicit pre-recognition lines, shares and unresolved amount text resume only against the unchanged waiting draft',async()=>{
  const account='waiting-manual-unchanged',current=()=>true;
  const {initial,waiting,scanned,reviewed,personalised}=waitingFixture('waiting-manual-trip');
  const controller=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  controller.recordLineAdd(initial,'manual-line');
  const entry:ReceiptEditor={...personalised,items:[{id:'manual-line',name:'Manual bread',amount:1250,members:['b'],splitMode:'default',fieldSources:{name:'user',amount:'user'}}]};
  controller.recordPlaceEdit(initial,entry);
  const raw={'item:manual-line':'1000001'};
  assert.equal(await controller.flush(entry,raw),true);
  const epoch=await capturePaymentDraftEpoch(account,current);if(epoch.status!=='current')throw Error('missing epoch');
  const scope={accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value};
  const saved=await receiptSlot(scope,current);if(saved.status!=='current'||!saved.value.draft)throw Error('missing checkpoint');
  assert.equal((saved.value.draft.entry as {version:number}).version,18);
  assert.doesNotMatch(JSON.stringify(saved.value.draft.entry),/Recognised bread|scan-line|private-image/);
  const reopened=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,waiting,initial,current,current,notify),'waiting-manual');
  const fields=await reopened.choose(waiting,false,current);
  assert.ok(fields);
  assert.deepEqual(fields.money?.unfinished,raw);
  const restored=applyAllocations(initial,fields,waiting)!;
  assert.equal(restored.title,entry.title);assert.equal(restored.payer,entry.payer);assert.equal(restored.date,entry.date);
  assert.deepEqual(restored.items.map(({id,name,amount,members})=>({id,name,amount,members})),entry.items.map(({id,name,amount,members})=>({id,name,amount,members})));
  assert.equal(await reopened.flush(restored,raw),true);
  // A provider result is a different basis; inspect only, never merge old
  // manual IDs, amounts or splits into the recognised receipt automatically.
  const changed=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'prior-manual');
  assert.equal(await changed.choose(reviewed,false,current),undefined);
  const prior=await changed.inspectPriorManual(reviewed,current);
  assert.ok(prior);
  assert.equal(prior.fields.text?.names?.[0].name,'Manual bread');
  assert.deepEqual(prior.fields.money?.unfinished,raw);
  assert.equal(prior.currency,entry.currency);
  changed.update({...scanned,title:'Another title',fieldSources:{title:'user'}});
  assert.deepEqual(await receiptSlot(scope,current),saved,'recognised edits must not replace an unresolved manual checkpoint');
  assert.equal(await changed.inspectPriorManual({...reviewed,members:[...reviewed.members,{id:'c',name:'C'}]},current),undefined);
  await changed.choose(reviewed,true,current);
  const discarded=await receiptSlot(scope,current);assert.equal(discarded.status,'current');if(discarded.status==='current')assert.equal(discarded.value.draft,null);
});

test('unsupported waiting edits retain the older exact manual line rather than replacing it with personal fields',async()=>{
  const account='waiting-manual-refusal',current=()=>true;
  const {initial,waiting,personalised,reviewed,scanned}=waitingFixture('waiting-manual-refusal-trip');
  const controller=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  controller.recordLineAdd(initial,'manual-line');
  const entry:ReceiptEditor={...initial,items:[{id:'manual-line',name:'Earlier line',amount:100,members:['a'],splitMode:'default',fieldSources:{name:'user',amount:'user'}}]};
  assert.equal(await controller.flush(entry),true);
  const epoch=await capturePaymentDraftEpoch(account,current);if(epoch.status!=='current')throw Error('missing epoch');
  const scope={accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value};
  const before=await receiptSlot(scope,current);
  assert.equal(await controller.flush({...personalised,items:entry.items},{'item:forged':'1000001'}),false);
  assert.deepEqual(await receiptSlot(scope,current),before);
  const wrong=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,{...reviewed,drafts:reviewed.drafts.map(d=>({...d,receiptId:'other'}))},
    {...scanned,receiptId:'other'},current,current,notify),'available');
  assert.equal(await wrong.inspectPriorManual(reviewed,current),undefined);
  assert.deepEqual(await receiptSlot(scope,current),before);
});

test('a stale manual comparison cannot show or discard a newer generation or another account',async()=>{
  const account='waiting-manual-cas',current=()=>true;
  const {initial,waiting,reviewed,scanned}=waitingFixture('waiting-manual-cas-trip');
  const first=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  first.recordLineAdd(initial,'manual');
  const entry:ReceiptEditor={...initial,items:[{id:'manual',name:'My earlier line',amount:500,members:['a'],splitMode:'default',fieldSources:{name:'user',amount:'user'}}]};
  assert.equal(await first.flush(entry),true);
  const other=receiptAllocationRecovery('different-account',reviewed,scanned,current,current,()=>{});
  assert.equal(await other.unresolvedManual(),false);
  assert.equal(await other.inspectPriorManual(reviewed,current),undefined);
  const stale=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'prior-manual');
  assert.equal(await stale.unresolvedManual(),true);
  const initialView=await stale.inspectPriorManual(reviewed,current);assert.ok(initialView);
  const epoch=await capturePaymentDraftEpoch(account,current);if(epoch.status!=='current')throw Error('missing epoch');
  const scope={accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value};
  const before=await receiptSlot(scope,current);if(before.status!=='current'||!before.value.draft)throw Error('missing checkpoint');
  const newer=await receiptSlot(scope,current,{expected:before.value.revision,entry:{...before.value.draft.entry as object,
    manual:{...initialView,fields:{...initialView.fields,text:{names:[{id:'manual',name:'Newer deliberate edit'}]}}}}});
  assert.equal(newer.status,'current');
  assert.equal(await stale.inspectPriorManual(reviewed,current),undefined);
  await stale.choose(reviewed,true,current);
  assert.equal(await stale.unresolvedManual(),true);
  assert.deepEqual(await receiptSlot(scope,current),newer);
});

test('pre-recognition applied and unfinished adjustments and explicit names are recovered without touching provider evidence',async()=>{
  const account='waiting-extra-edits',current=()=>true;
  const {initial,waiting,reviewed,scanned}=waitingFixture('waiting-extra-edits-trip');
  const {initialAdjustmentFormValues,projectAdjustmentForm,restoreAdjustmentForm}=await import('../lib/adjustment-form-recovery');
  const first=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  first.recordLineAdd(initial,'manual');
  const entry:ReceiptEditor={...initial,items:[{id:'manual',name:'Bread',amount:1250,members:['a','b'],splitMode:'default',fieldSources:{name:'user',amount:'user'}}]};
  const labelled:ReceiptEditor={...entry,items:[setPairedTranslation(entry.items[0],'fr','Pain',undefined,'user')]};
  const adjusted:ReceiptEditor={...labelled,adjustments:[{id:'offer',kind:'discount',amount:225,label:'Manual voucher',scope:{type:'items',itemIds:['manual']},source:'user'}]};
  first.recordAdjustmentChange(labelled,adjusted);
  const draft={id:'charge',kind:'charge' as const};
  const form=projectAdjustmentForm(draft,{...initialAdjustmentFormValues(draft,adjusted.currency),label:'Unfinished charge',amountText:'1.',scopeType:'receipt'},adjusted,waiting.members,waiting.currency)!;
  assert.ok(form);
  assert.equal(await first.flush(adjusted,{},form),true);
  const epoch=await capturePaymentDraftEpoch(account,current);if(epoch.status!=='current')throw Error('missing epoch');
  const scope={accountId:account,tripId:waiting.id,entryId:initial.draftId!,accountEpoch:epoch.value};
  const saved=await receiptSlot(scope,current);if(saved.status!=='current'||!saved.value.draft)throw Error('missing checkpoint');
  assert.equal((saved.value.draft.entry as {version:number}).version,19);
  assert.doesNotMatch(JSON.stringify(saved.value.draft.entry),/Recognised bread|scan-line|private-image|acknowledgement/);
  const reopened=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,waiting,initial,current,current,notify),'waiting-manual');
  const result=await reopened.choose(waiting,false,current);assert.ok(result);
  const restored=applyAllocations(initial,result,waiting)!;
  assert.deepEqual(restored.adjustments,adjusted.adjustments);
  assert.deepEqual(restored.items[0].translations,adjusted.items[0].translations);
  assert.equal(restoreAdjustmentForm(result.adjustmentForm,restored,waiting.members,waiting.currency)?.resume?.amountText,'1.');
  assert.equal(await reopened.flush(restored,{},result.adjustmentForm),true);
  const stale=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'prior-manual');
  assert.equal(await stale.choose(reviewed,false,current),undefined);
  const prior=await stale.inspectPriorManual(reviewed,current);assert.ok(prior);
  assert.equal(prior.fields.adjustments?.added[0].set.label,'Manual voucher');
  assert.equal(prior.fields.adjustmentForm?.changes.amountText,'1.');
  assert.equal(prior.fields.pairs?.[0].output.kind,'new');
  assert.equal(scanned.items[0].name,'Recognised bread');
  assert.deepEqual(await receiptSlot(scope,current),saved);
  // A forged stale reference to an OCR line cannot be displayed as a local value.
  const bad=await receiptSlot(scope,current,{expected:saved.value.revision,entry:{...saved.value.draft.entry as object,
    manual:{...prior,fields:{...prior.fields,adjustments:{...prior.fields.adjustments!,added:[{...prior.fields.adjustments!.added[0],
      set:{...prior.fields.adjustments!.added[0].set,scope:{type:'items',itemIds:['scan-line']}}}]}}}}});
  assert.equal(bad.status,'current');
  const invalid=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'prior-manual');
  assert.equal(await invalid.inspectPriorManual(reviewed,current),undefined);
  assert.deepEqual(await receiptSlot(scope,current),bad);
});

test('an unfinished adjustment before recognition survives without inventing items or values',async()=>{
  const account='waiting-charge-empty',current=()=>true;
  const {initial,waiting,reviewed,scanned}=waitingFixture('waiting-charge-empty-trip');
  const {initialAdjustmentFormValues,projectAdjustmentForm,restoreAdjustmentForm}=await import('../lib/adjustment-form-recovery');
  const first=receiptAllocationRecovery(account,waiting,initial,current,current,()=>{});
  const draft={id:'pending',kind:'charge' as const};
  const form=projectAdjustmentForm(draft,{...initialAdjustmentFormValues(draft,initial.currency),label:'Manual service',amountText:'1000001',scopeType:'receipt'},initial,waiting.members,waiting.currency)!;
  assert.ok(form);assert.equal(await first.flush(initial,{},form),true);
  const reopened=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,waiting,initial,current,current,notify),'waiting-manual');
  const result=await reopened.choose(waiting,false,current);assert.ok(result);
  const restored=applyAllocations(initial,result,waiting)!;
  assert.equal(restored.items.length,0);
  assert.equal(restored.adjustments,undefined);
  assert.equal(restoreAdjustmentForm(result.adjustmentForm,restored,waiting.members,waiting.currency)?.resume?.amountText,'1000001');
  const stale=await waitRecoveryStatus(notify=>receiptAllocationRecovery(account,reviewed,scanned,current,current,notify),'prior-manual');
  const prior=await stale.inspectPriorManual(reviewed,current);assert.ok(prior);
  assert.equal(prior.fields.adjustmentForm?.changes.amountText,'1000001');
  assert.equal(prior.fields.items.length,0);
  assert.equal(await stale.choose(reviewed,false,current),undefined);
});
test('oversized receipt percentages are refused before reading any participant value', () => {
  const fields = allocations(receipt);
  const percentages = Object.fromEntries(Array.from({ length: 51 }, (_, i) => ['person-' + i, 0]));
  let reads = 0;
  Object.defineProperty(percentages, 'person-0', { enumerable: true, get() { reads++; return 100; } });
  assert.equal(applyAllocations(receipt, { ...fields, percentages }, trip), null);
  assert.equal(applyAllocations(receipt, { ...fields, items: [{ ...fields.items[0], percentages }] }, trip), null);
  assert.equal(reads, 0);
  const members = Array.from({ length: 50 }, (_, i) => ({ id: 'person-' + i, name: String(i) }));
  const valid = Object.fromEntries(members.map(member => [member.id, 2]));
  const entry = { ...receipt, payer: members[0].id, items: [{ ...receipt.items[0], members: members.map(member => member.id) }] };
  const restored = applyAllocations(entry, { ...allocations(entry), percentages: valid }, { ...trip, members });
  assert.deepEqual(restored?.percentages, valid);
});
