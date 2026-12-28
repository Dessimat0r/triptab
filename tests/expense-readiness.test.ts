import assert from 'node:assert/strict';
import test from 'node:test';
import { assignUnassignedItems, EXPENSE_TARGETS, expenseSaveBlockers, hasReceiptDiscussion, unassignedItemIds, visibleExpenseBlockers } from '../lib/expense-readiness';
import { expenseSchema } from '../lib/model';
import type { ReceiptEditor } from '../lib/receipt-processing';
import { acknowledgeReceiptDifference, acknowledgeReceiptReview, carryReviewAcknowledgements, pendingReviewActions, receiptScanFingerprint, receiptScanSaveError } from '../lib/receipt-scan';

const trip = { currency: 'EUR' as const };
function receipt(overrides: Partial<ReceiptEditor> = {}): ReceiptEditor {
  return {
    id: 'receipt', draftId: 'draft', receiptId: 'photo', title: 'Lunch', date: '2026-10-05', time: '12:00', timezone: 'Europe/Vienna',
    payer: 'alice', currency: 'EUR', tax: 0, tip: 0, discount: 0,
    items: [
      { id: 'soup', name: 'Soup', amount: 600, members: [] },
      { id: 'pizza', name: 'Pizza', amount: 1200, members: [], quantity: { total: 2, label: 'slices' }, units: { total: 2, allocations: {}, label: 'slices' } },
      { id: 'beer', name: 'Beer', amount: 500, members: ['bob'] },
    ],
    receiptScan: { version: 1, printedTotal: 2300, printedCurrency: 'EUR', status: 'matched', warnings: [] },
    ...overrides,
  };
}

test('one choice assigns every unassigned line and keeps existing splits and printed quantities', () => {
  const entry = receipt();
  assert.deepEqual(unassignedItemIds(entry), ['soup', 'pizza']);
  const next = assignUnassignedItems(entry, ['alice', 'bob', 'alice']);
  assert.deepEqual(next.items.map(item => item.members), [['alice', 'bob'], ['alice', 'bob'], ['bob']]);
  assert.equal(next.items[1].units, undefined, 'pending consumption units are replaced by an equal split');
  assert.deepEqual(next.items[1].quantity, { total: 2, label: 'slices' }, 'printed quantity stays as evidence');
  assert.deepEqual(unassignedItemIds(next), []);
  assert.equal(expenseSchema.safeParse(next).success, true);
  assert.equal(assignUnassignedItems(next, ['alice']), next, 'nothing left to assign is a no-op');
  assert.equal(assignUnassignedItems(entry, []), entry);
});

test('a whole-receipt percentage split has no unassigned lines to choose for', () => {
  const entry = receipt({ percentages: { alice: 50, bob: 50 } });
  assert.deepEqual(unassignedItemIds(entry), []);
  assert.equal(assignUnassignedItems(entry, ['alice']), entry);
});

test('a reviewed difference stays acknowledged when only people are assigned, not when a price changes', () => {
  const mismatch = receipt({ receiptScan: { version: 1, printedTotal: 2301, printedCurrency: 'EUR', status: 'matched', warnings: [] } });
  const acknowledged = acknowledgeReceiptDifference(mismatch, 'Verified receipt rounding.');
  assert.equal(receiptScanSaveError(acknowledged), null);
  const assigned = assignUnassignedItems(acknowledged, ['alice']);
  assert.equal(receiptScanSaveError(assigned), null, 'assignment carries the acknowledgement');
  assert.notEqual(assigned.receiptScan!.acknowledgement!.fingerprint, acknowledged.receiptScan!.acknowledgement!.fingerprint);
  assert.equal(assigned.receiptScan!.acknowledgement!.fingerprint, receiptScanFingerprint(assigned));
  const repriced = { ...assigned, items: assigned.items.map(item => item.id === 'soup' ? { ...item, amount: 700 } : item) };
  assert.match(receiptScanSaveError(repriced)!, /do not match/, 'a price change still needs a new check');
});

test('a stale acknowledgement is never refreshed by an allocation change', () => {
  const stale = receiptScanFingerprint(receipt({ tax: 1 }));
  const mismatch = receipt({ receiptScan: { version: 1, printedTotal: 2301, printedCurrency: 'EUR', status: 'matched', warnings: [], acknowledgement: { fingerprint: stale } } });
  const next = carryReviewAcknowledgements(mismatch, { ...mismatch, items: mismatch.items.map(item => ({ ...item, members: ['alice'] })) });
  assert.equal(next.receiptScan!.acknowledgement!.fingerprint, stale);
  assert.match(receiptScanSaveError(next)!, /do not match/);
});

test('bulk review confirms checkable warnings and missing evidence but never a difference', () => {
  const entry = receipt({
    items: receipt().items.map(item => ({ ...item, members: ['alice'], scanSource: { confidence: 'low' as const } })),
    receiptScan: { version: 1, printedTotal: null, printedSubtotal: 2200, printedCurrency: 'EUR', status: 'incomplete', warnings: [
      { code: 'possible-duplicate', itemIds: ['soup', 'pizza'] }, { code: 'image-may-be-incomplete' },
    ] },
  });
  assert.equal(pendingReviewActions(entry), 3 + 1 + 1 + 1, 'three low-confidence lines, duplicate, image and missing total');
  assert(receiptScanSaveError(entry));
  const reviewed = acknowledgeReceiptReview(entry);
  assert.equal(pendingReviewActions(reviewed), 0);
  assert.match(receiptScanSaveError(reviewed)!, /written reason/);
  assert.equal(receiptScanSaveError(acknowledgeReceiptDifference(reviewed, 'Subtotal includes a printed deposit.')), null);
  assert.equal(reviewed.receiptScan!.printedTotal, null, 'no printed evidence is invented');
});

test('one review action cannot dismiss an unreadable price or a different printed currency', () => {
  const unreadable = acknowledgeReceiptReview(receipt({ items: [{ id: 'soup', name: 'Soup', amount: null, members: ['alice'] }] }));
  assert.match(receiptScanSaveError(unreadable)!, /Complete unreadable/);
  const currency = acknowledgeReceiptReview(receipt({ currency: 'GBP', items: receipt().items.map(item => ({ ...item, members: ['alice'] })) }));
  assert.match(receiptScanSaveError(currency)!, /resolve the receipt scan warnings/);
  assert(expenseSaveBlockers(currency, { currency: 'GBP' }).some(blocker => blocker.key === 'scan-currency'));
});

test('the save checklist names each remaining step and is empty once the expense can be saved', () => {
  const entry = receipt({ title: ' ', currency: 'CZK', receiptScan: { version: 1, printedTotal: 2300, printedCurrency: 'CZK', status: 'matched', warnings: [] } });
  const keys = expenseSaveBlockers(entry, trip).map(blocker => blocker.key);
  assert.deepEqual(keys, ['title', 'unassigned', 'fx']);
  assert.match(expenseSaveBlockers(entry, trip).find(blocker => blocker.key === 'unassigned')!.message, /2 items/);
  const ready = assignUnassignedItems({ ...entry, title: 'Lunch', fx: { rate: 0.04, asOf: '2026-10-05', source: 'reference' } }, ['alice', 'bob']);
  assert.deepEqual(expenseSaveBlockers(ready, trip), []);
  assert.equal(expenseSchema.safeParse(ready).success, true);
  assert.deepEqual(expenseSaveBlockers({ ...ready, bankAmount: 0 }, trip).map(blocker => blocker.key), ['bank']);
});

test('an unapplied discount or charge targets its inline action without changing other readiness rules', () => {
  const entry = assignUnassignedItems(receipt(), ['alice']);
  assert.deepEqual(expenseSaveBlockers(entry, trip), []);
  for (const kind of ['discount', 'charge'] as const) {
    const blockers = expenseSaveBlockers(entry, trip, { pendingAdjustment: kind });
    assert.deepEqual(visibleExpenseBlockers(blockers, 'manual'), [{
      key: 'adjustment',
      message: `Apply or cancel the ${kind} before saving`,
      target: EXPENSE_TARGETS.adjustment,
      focus: '[data-apply-adjustment]:not(:disabled)',
    }]);
  }
});

test('the save checklist reports unreadable prices, unfinished item splits and review points', () => {
  const entry = receipt({
    items: [{ id: 'soup', name: '', amount: null, members: ['alice'] }, { id: 'pizza', name: 'Pizza', amount: 1200, members: ['alice', 'bob'], percentages: { alice: 10, bob: 10 } }],
    receiptScan: { version: 1, printedTotal: null, printedCurrency: 'EUR', status: 'incomplete', warnings: [] },
  });
  assert.deepEqual(expenseSaveBlockers(entry, trip).map(blocker => blocker.key), ['prices', 'names', 'item-split']);
});

test('routine scan summaries keep More options closed; a traveller\'s receipt message opens it', () => {
  const at = '2026-10-05T12:00:00.000Z';
  const note = { id: 'note', role: 'user' as const, text: 'Gary had the decaf', createdAt: at };
  const summary = { id: 'summary', role: 'assistant' as const, text: 'Read 3 items.', createdAt: at };
  assert.equal(hasReceiptDiscussion(undefined), false);
  assert.equal(hasReceiptDiscussion([summary]), false, 'an automatic scan summary is routine');
  assert.equal(hasReceiptDiscussion([summary, { ...summary, id: 'rescan' }]), false, 'so are repeated scans');
  assert.equal(hasReceiptDiscussion([summary, { id: 'item', role: 'user', text: 'Who had this?', createdAt: at, itemId: 'soup' }]), false, 'item discussions show with their item');
  assert.equal(hasReceiptDiscussion([note, { ...summary, replyTo: 'note' }]), true, 'the reply to an upload note is shown');
  assert.equal(hasReceiptDiscussion([summary, { id: 'q', role: 'user', text: 'Is service included?', createdAt: at }]), true);
});


test('every transient state has a reason and receipt processing suppresses incoming field requests', () => {
  const blank = receipt({ title: '', currency: null, items: [] });
  for (const [state, key, message] of [
    [{ processing: true }, 'processing', 'Reading the receipt…'],
    [{ uploading: true }, 'uploading', 'Uploading photo…'],
    [{ conflict: true }, 'conflict', 'Resolve the edit conflict above'],
    [{ offline: true }, 'offline', 'You’re offline. Reconnect to save'],
  ] as const) {
    const blockers = expenseSaveBlockers(blank, trip, state);
    assert.equal(blockers[0].key, key); assert.equal(blockers[0].message, message);
    if ('processing' in state || 'uploading' in state) assert.equal(blockers.length, 1);
  }
  const ready = assignUnassignedItems(receipt(), ['alice']);
  for (let flags = 0; flags < 32; flags++) {
    const state = { uploading: !!(flags & 1), processing: !!(flags & 2), conflict: !!(flags & 4), offline: !!(flags & 8), fxLookupPending: !!(flags & 16) };
    assert.equal(expenseSaveBlockers(ready, trip, state).length > 0, !!(flags & 15), JSON.stringify(state));
  }
  assert(expenseSaveBlockers({ ...ready, bankAmount: 100 }, trip).some(blocker => blocker.key === 'bank-currency'));
  assert.match(expenseSaveBlockers({ ...ready, currency: 'GBP', receiptScan: undefined }, trip, { fxLookupPending: true }).at(-1)!.message, /Finding an exchange rate/);
});


test('ambiguous currency, missing total and low confidence need one fresh confirmation after any edits', () => {
  let entry = assignUnassignedItems(receipt({fieldSources:{currency:'ai'},receiptScan:{version:1,printedTotal:null,status:'incomplete',warnings:[{code:'ambiguous-currency'}]},items:[{id:'coffee',name:'Coffee',amount:4210,members:[],scanSource:{confidence:'low'}}]}), ['alice']);
  assert.equal(pendingReviewActions(entry),3);assert.deepEqual(expenseSaveBlockers(entry,trip),[]);
  for (const change of [{tax:40},{tip:10},{discount:20},{currency:'EUR' as const}]) {
    entry={...entry,...change};const final=acknowledgeReceiptReview(entry);
    assert.equal(receiptScanSaveError(final),null);assert.equal(pendingReviewActions(final),0);
    assert.equal(final.fieldSources?.currency,'user');assert.equal(final.receiptScan?.missingTotalAcknowledgement?.fingerprint,receiptScanFingerprint(final));
    assert.equal(entry.receiptScan?.missingTotalAcknowledgement,undefined);
  }
});

test('all hard blockers are listed together and confirmation cannot remove them', () => {
  const entry=receipt({currency:'GBP',receiptScan:{version:1,printedTotal:null,printedCurrency:'EUR',status:'incomplete',warnings:[{code:'ambiguous-currency'}]},items:[{id:'coffee',name:'',amount:null,members:[]}]});
  assert.deepEqual(expenseSaveBlockers(entry,trip).map(blocker=>blocker.key),['prices','names','scan-currency','unassigned','fx']);
  assert.deepEqual(expenseSaveBlockers(acknowledgeReceiptReview(entry),trip),expenseSaveBlockers(entry,trip));
});

test('the single-amount layout leads every line correction to the field it shows', () => {
  const line = receipt({ items: [{ id: 'coffee', name: '', amount: null, members: [] }] });
  const blockers = expenseSaveBlockers(line, trip);
  const manual = visibleExpenseBlockers(blockers, 'manual');
  const scanned = visibleExpenseBlockers(blockers, 'receipt');
  // A typed line takes the expense name; a receipt line keeps its own name field beside the amount.
  assert(!manual.some(blocker => blocker.key === 'names'));
  assert.equal(scanned.find(blocker => blocker.key === 'names')?.target, 'expense-item-coffee');
  for (const shown of [manual, scanned]) {
    assert.deepEqual(shown.find(blocker => blocker.key === 'prices'), { key: 'prices', message: 'Enter 1 unreadable price', target: EXPENSE_TARGETS.amount, focus: undefined });
    assert.equal(shown.find(blocker => blocker.key === 'unassigned')?.target, EXPENSE_TARGETS.shared);
  }
  assert.deepEqual(visibleExpenseBlockers(blockers, false), blockers, 'the item list shows every line control');
});

test('a named discount that would make a share negative blocks Save at the adjustments list', () => {
  const entry = receipt({ receiptScan: undefined, items: [
    { id: 'a', name: 'Tea', amount: 100, members: ['alice'] },
    { id: 'b', name: 'Lunch', amount: 2000, members: ['bob'] },
  ], adjustments: [{ id: 'coupon', kind: 'discount', scope: { type: 'receipt' }, amount: 400,
    memberSplit: { mode: 'equal', memberIds: ['alice'] } }] });
  const context = { ...trip, members: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] };
  const blockers = expenseSaveBlockers(entry, context);
  assert.deepEqual(blockers.map(value => value.target), ['expense-discounts']);
  entry.adjustments![0].amount = 100;
  assert.deepEqual(expenseSaveBlockers(entry, context), []);
});

test('editing an exact named discount’s recipient below its amount exposes the actual server validation before posting', () => {
  const entry = receipt({ receiptScan: undefined, currency: 'GBP', items: [
    { id: 'tea', name: 'Tea', amount: 300, members: ['alice'] },
    { id: 'meal', name: 'Meal', amount: 500, members: ['bob'] },
  ], adjustments: [{ id: 'voucher', kind: 'discount', scope: { type: 'receipt' }, amount: 200,
    memberSplit: { mode: 'exact', amounts: { alice: 200 } } }] });
  const context = { currency: 'GBP' as const, members: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }] };
  assert.deepEqual(expenseSaveBlockers(entry, context), []);
  const edited = { ...entry, items: entry.items.map(item => item.id === 'tea' ? { ...item, amount: 100 } : item) };
  assert.deepEqual(expenseSaveBlockers(edited, context), [{
    key: 'adjustment-shares', target: EXPENSE_TARGETS.discounts, focus: '.adjustment-row button',
    message: 'A discount exceeds someone’s share. Choose a different split.',
  }]);
  assert.deepEqual(expenseSaveBlockers(entry, context), []);
});

test('the bank charge replaces FX and must use the settlement currency’s native unit', () => {
  const entry = receipt({ items: [{ id: 'a', name: 'Dinner', amount: 1000, members: ['alice'] }],
    receiptScan: undefined, bankAmount: 150001 });
  const yen = { currency: 'JPY' as const };
  assert.deepEqual(expenseSaveBlockers(entry, yen).map(value => value.key), ['bank-unit']);
  assert.deepEqual(expenseSaveBlockers({ ...entry, bankAmount: 150000 }, yen), []);
});
