// Part B, model level: what TripTab does with imperfect (SIMULATED) recognition output.
// Each case runs the production transformation lib/receipt-ai.ts applyReceiptTranscription
// (the same function the processing route uses), then the shared posting gate
// lib/expense-readiness.ts expenseSaveBlockers, then the footer's one-tap path
// (acknowledgeReceiptReview + receiptScanSaveError + expenseSchema), exactly as
// components/trip-app.tsx submitExpense does. No browser, no provider, no key.
import { applyReceiptTranscription } from '../../../../../lib/receipt-ai.ts';
import { expenseSaveBlockers } from '../../../../../lib/expense-readiness.ts';
import { acknowledgeReceiptReview, pendingReviewActions, receiptScanSaveError, reconcileReceiptScan } from '../../../../../lib/receipt-scan.ts';
import { expenseSchema, expenseShares, total } from '../../../../../lib/model.ts';
import { transcription } from './harness.mts';
import { writeFileSync } from 'node:fs';

const trip: any = { id: 't', name: 'Audit', currency: 'GBP', members: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }, { id: 'cara', name: 'Cara' }], expenses: [], drafts: [], payments: [] };
const waiting = () => ({ id: 'draft-1', receiptId: 'photo-1', title: '', currency: 'GBP', payer: 'alice', status: 'waiting', items: [], tax: 0, tip: 0, discount: 0,
  fieldSources: { title: 'default', currency: 'default', date: 'default', time: 'default', timezone: 'default', payer: 'default', tax: 'default', tip: 'default', discount: 'default' } } as any);
const adj = (lineIndex: number, text: string, amount: number, mappedTo: string, kind = 'adjustment') => ({ lineIndex, observedText: text, confidence: 'high', kind, amount, mappedTo });

const long45 = Array.from({ length: 45 }, (_, i) => [`Product ${i + 1}`, 99 + 17 * i] as [string, number]);
const sum = (rows: [string, number][]) => rows.reduce((s, [, a]) => s + a, 0);
const cases: Record<string, { truth: string; t: any }> = {
  'clean': { truth: 'Coffee 2.50 + Pastry 3.50 = 6.00 printed', t: transcription({ items: [['Coffee', 250], ['Pastry', 350]], printedTotal: 600 }) },
  'missing-item': { truth: 'Receipt has Coffee 2.50, Pastry 3.50, Juice 2.00 = 8.00; reader dropped Juice', t: transcription({ items: [['Coffee', 250], ['Pastry', 350]], printedTotal: 800 }) },
  'missing-item-no-total': { truth: 'Same, and the total was not readable', t: transcription({ items: [['Coffee', 250], ['Pastry', 350]], printedTotal: null }) },
  'wrong-price': { truth: 'Pastry is 3.50; read as 8.50 (3->8)', t: transcription({ items: [['Coffee', 250], ['Pastry', 850]], printedTotal: 600 }) },
  'wrong-price-low-conf': { truth: 'Pastry 3.50 read as 8.50, flagged low confidence, total unreadable', t: transcription({ items: [['Coffee', 250], ['Pastry', 850, 'low']], printedTotal: null, warnings: [{ code: 'low-confidence', lineIndex: 1, observedText: 'Pastry 8.50?' }] }) },
  'wrong-quantity': { truth: '2 x Beer 9.00 read as quantity 3 (price correct)', t: { ...transcription({ items: [['Beer', 900]], printedTotal: 900 }), items: [{ id: null, name: 'Beer', amount: 900, quantity: { total: 3, label: 'bottles', sourceText: '3 x 4.50' }, scanSource: { lineIndex: 0, observedText: '2 x Beer 9.00', confidence: 'high' } }] } },
  'duplicate-line': { truth: 'One physical Cola 3.00 line read twice', t: transcription({ items: [['Cola', 300, 'high', 0], ['Cola', 300, 'high', 0], ['Crisps', 150, 'high', 1]], printedTotal: 450, warnings: [{ code: 'possible-duplicate', lineIndex: 0, observedText: 'Cola 3.00' }] }) },
  'duplicate-line-no-total': { truth: 'Same, total unreadable', t: transcription({ items: [['Cola', 300, 'high', 0], ['Cola', 300, 'high', 0], ['Crisps', 150, 'high', 1]], printedTotal: null, warnings: [{ code: 'possible-duplicate', lineIndex: 0, observedText: 'Cola 3.00' }] }) },
  'subtotal-only-mismatch': { truth: 'Items 6.00, printed subtotal misread 6.50, printed total 6.00', t: transcription({ items: [['Coffee', 250], ['Pastry', 350]], printedSubtotal: 650, printedTotal: 600 }) },
  'refund-unmapped-with-total': { truth: 'Shirt 20.00, RETURN -5.00, printed total 15.00', t: transcription({ items: [['Shirt', 2000]], printedTotal: 1500, sourceLines: [adj(1, 'RETURN SOCKS -5.00', -500, 'unmapped')], warnings: [{ code: 'unmapped-adjustment', lineIndex: 1, observedText: 'RETURN SOCKS -5.00' }] }) },
  'refund-unmapped-no-total': { truth: 'Same, total unreadable', t: transcription({ items: [['Shirt', 2000]], printedTotal: null, sourceLines: [adj(1, 'RETURN SOCKS -5.00', -500, 'unmapped')], warnings: [{ code: 'unmapped-adjustment', lineIndex: 1, observedText: 'RETURN SOCKS -5.00' }] }) },
  'refund-after-total': { truth: 'Total 20.00 printed before a separate REFUND -5.00 section', t: transcription({ items: [['Shirt', 2000]], printedTotal: 2000, sourceLines: [adj(1, 'REFUND -5.00', -500, 'unmapped')], warnings: [{ code: 'unmapped-adjustment', lineIndex: 1, observedText: 'REFUND -5.00' }] }) },
  'bogof-recognised-offer': { truth: 'Crisps 3.00 x2 BOGOF -3.00, Milk 1.50, total 4.50 (offer via changes.offers, the instructed path)', t: transcription({ items: [['Crisps', 300], ['Crisps', 300], ['Milk', 150]], printedTotal: 450,
    sourceLines: [adj(3, 'BOGOF -3.00', -300, 'unmapped')], changes: { metadata: null, items: [], removeItemIds: [], clear: [], remember: null, aliases: [],
      offers: [{ adjustmentId: null, label: null, group: null, items: [{ itemId: null, itemIndex: 0, portions: null }, { itemId: null, itemIndex: 1, portions: null }], sourceLineIndex: 3, preset: 'bogof', presetValue: null, maxUses: null, savedRule: null, custom: null, split: null, stacking: null }] } }) },
  'bogof-misidentified-scope': { truth: 'BOGOF on crisps, but reader put Milk in the offer too', t: transcription({ items: [['Crisps', 300], ['Crisps', 300], ['Milk', 150]], printedTotal: 450,
    sourceLines: [adj(3, 'BOGOF -3.00', -300, 'unmapped')], changes: { metadata: null, items: [], removeItemIds: [], clear: [], remember: null, aliases: [],
      offers: [{ adjustmentId: null, label: null, group: null, items: [0, 1, 2].map(i => ({ itemId: null, itemIndex: i, portions: null })), sourceLineIndex: 3, preset: null, presetValue: null, maxUses: null, savedRule: null, custom: null, split: null, stacking: null }] } }) },
  'coupon-as-receipt-wide': { truth: 'A 1.00 coupon on Milk only, reader made it receipt-wide', t: transcription({ items: [['Crisps', 300], ['Milk', 150]], printedTotal: 350,
    sourceLines: [adj(2, 'MILK COUPON -1.00', -100, 'adjustment')], adjustments: [{ kind: 'discount', label: 'Coupon', amount: 100, percent: null, scope: 'receipt', itemIndexes: [], sourceLineIndex: 2, confidence: 'high' }] }) },
  'coupon-in-discount-field-and-line': { truth: 'Reader put 2.00 voucher in discount AND kept the line as discount evidence', t: transcription({ items: [['Dinner', 1000]], printedTotal: 800, discount: 200, sourceLines: [adj(1, 'VOUCHER -2.00', -200, 'discount')] }) },
  'restaurant-service-tip': { truth: 'Pasta 14.00 + Pizza 16.00, 12.5% service 3.75 printed, total 33.75; diners add 2.00 cash tip', t: transcription({ items: [['Pasta', 1400], ['Pizza', 1600]], printedTotal: 3375,
    sourceLines: [adj(2, 'Service 12.5% 3.75', 375, 'adjustment')], adjustments: [{ kind: 'charge', label: 'Service 12.5%', amount: 375, percent: null, scope: 'receipt', itemIndexes: [], sourceLineIndex: 2, confidence: 'high' }] }) },
  'restaurant-service-as-tip-field': { truth: 'Same, reader put service in tip field and also mapped the line to tip', t: transcription({ items: [['Pasta', 1400], ['Pizza', 1600]], printedTotal: 3375, tip: 375, sourceLines: [adj(2, 'Service 12.5% 3.75', 375, 'tip')] }) },
  'restaurant-vat-double': { truth: 'VAT 20% included (5.00) but reader also added it as tax', t: transcription({ items: [['Pasta', 1400], ['Pizza', 1600]], printedTotal: 3000, tax: 500, sourceLines: [adj(2, 'VAT 20% incl 5.00', 500, 'included', 'tax-summary')] }) },
  'long-45': { truth: `45 lines, total ${sum(long45)}`, t: transcription({ title: 'Supermarket', items: long45, printedTotal: sum(long45) }) },
  'long-45-one-missed': { truth: '45 lines, reader missed line 30', t: transcription({ title: 'Supermarket', items: long45.filter((_, i) => i !== 29), printedTotal: sum(long45) }) },
  'unreadable-price': { truth: 'Cake price unreadable', t: transcription({ items: [['Tea', 250], ['Cake', null]], printedTotal: 900 }) },
  'currency-ambiguous': { truth: 'Bare $ sign; reader returned null currency', t: transcription({ currency: null, items: [['Taco', 500]], printedTotal: 500, warnings: [{ code: 'ambiguous-currency', lineIndex: null, observedText: '$5.00' }] }) },
};

const rows: any[] = [];
for (const [name, { truth, t }] of Object.entries(cases)) {
  let proposal: any;
  try { proposal = applyReceiptTranscription(trip, waiting(), t, undefined, { processedAt: '2026-12-13T00:00:00Z' }); }
  catch (error) { rows.push({ name, truth, processing: `REFUSED: ${(error as Error).message}` }); continue; }
  const editor = { ...proposal, draftId: proposal.id, id: 'editor-1', date: '2026-11-07', time: '12:00', timezone: 'Europe/London' };
  const scan = reconcileReceiptScan(editor)!;
  const blockers = expenseSaveBlockers(editor, trip, {});
  const reviewed = acknowledgeReceiptReview(editor);
  const oneTapError = blockers.length ? '(blocked before submit)' : receiptScanSaveError(reviewed, { allowAcknowledgement: true }) ?? (expenseSchema.safeParse(reviewed).success ? null : 'schema');
  const posted = !blockers.length && !oneTapError;
  rows.push({ name, truth,
    items: proposal.items.map((i: any) => `${i.name}:${i.amount}${i.quantity ? `(q${i.quantity.total})` : ''}`).join(', '),
    adjustments: (proposal.adjustments ?? []).map((a: any) => `${a.kind}:${a.amount ?? a.percent ?? (a.rule ? 'rule' : '?')}@${a.scope.type}${a.scope.itemIds ? `[${a.scope.itemIds.length}]` : ''}${a.printedAmount ? ` printed ${a.printedAmount}` : ''}`).join('; '),
    tax: proposal.tax, tip: proposal.tip, discount: proposal.discount,
    itemisedTotal: proposal.items.some((i: any) => i.amount === null) ? null : total(proposal), printedTotal: scan.printedTotal ?? null,
    status: scan.status, warnings: scan.warnings.map((w: any) => w.code + (w.resolved ? '(resolved)' : '')).join(','),
    hardBlockers: blockers.map((b: any) => b.key).join(','), pointsConfirmedByOneTap: pendingReviewActions({ ...editor, receiptScan: { ...editor.receiptScan, acknowledgement: undefined, missingTotalAcknowledgement: undefined } }),
    oneTapPosts: posted, oneTapError,
    sharesIfPosted: posted ? expenseShares(reviewed, trip.members, 'GBP').join('/') : '',
  });
}
const out = JSON.stringify(rows, null, 1);
writeFileSync('/home/user/triptab/docs/audit/independent-review-2026-12-13/evidence/receipt/logs/model-matrix.json', out);
for (const row of rows) console.log(`${row.name.padEnd(34)} status=${String(row.status).padEnd(12)} total=${row.itemisedTotal}/${row.printedTotal} blockers=[${row.hardBlockers}] confirm=${row.pointsConfirmedByOneTap} oneTapPosts=${row.oneTapPosts} ${row.oneTapError ? 'err=' + row.oneTapError.slice(0, 60) : ''} warn=[${row.warnings}] adj=[${row.adjustments}] tax=${row.tax} tip=${row.tip} disc=${row.discount} ${row.processing ?? ''}`);
