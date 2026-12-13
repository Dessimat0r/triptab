// Restaurant bill: printed 12.5% service charge, diners add a separate £2.00 cash tip
// afterwards in the editor's "Tip / service" field (userReceiptField, as the UI does).
// SIMULATED recognition, two equally plausible encodings of the same printed line:
//   A) service read as a receipt-wide charge adjustment (sourceLine mappedTo 'adjustment')
//   B) service read into the tip field (sourceLine mappedTo 'tip')
import { applyReceiptTranscription } from '../../../../../lib/receipt-ai.ts';
import { expenseSaveBlockers } from '../../../../../lib/expense-readiness.ts';
import { reconcileReceiptScan, receiptAmountBreakdown } from '../../../../../lib/receipt-scan.ts';
import { userReceiptField } from '../../../../../lib/receipt-processing.ts';
import { transcription } from './harness.mts';

const trip: any = { id: 't', name: 'Audit', currency: 'GBP', members: [{ id: 'alice', name: 'Alice' }, { id: 'bob', name: 'Bob' }], expenses: [], drafts: [], payments: [] };
const waiting = () => ({ id: 'd', receiptId: 'p', title: '', currency: 'GBP', payer: 'alice', status: 'waiting', items: [], tax: 0, tip: 0, discount: 0,
  fieldSources: { title: 'default', currency: 'default', date: 'default', time: 'default', timezone: 'default', payer: 'default', tax: 'default', tip: 'default', discount: 'default' } } as any);
const line = (mappedTo: string) => ({ lineIndex: 2, observedText: 'Service 12.5% 3.75', confidence: 'high', kind: 'adjustment', amount: 375, mappedTo });
const A = transcription({ items: [['Pasta', 1400], ['Pizza', 1600]], printedTotal: 3375, sourceLines: [line('adjustment')],
  adjustments: [{ kind: 'charge', label: 'Service 12.5%', amount: 375, percent: null, scope: 'receipt', itemIndexes: [], sourceLineIndex: 2, confidence: 'high' }] });
const B = transcription({ items: [['Pasta', 1400], ['Pizza', 1600]], printedTotal: 3375, tip: 375, sourceLines: [line('tip')] });
for (const [name, t] of [['A charge adjustment', A], ['B tip field', B]] as const) {
  const proposal: any = applyReceiptTranscription(trip, waiting(), t);
  const editor = { ...proposal, draftId: proposal.id, id: 'e', date: '2026-11-07', time: '19:30', timezone: 'Europe/London' };
  // The person types the total tip they actually left into "Tip / service".
  const typed = name.startsWith('A') ? 200 : proposal.tip + 200;
  const edited = userReceiptField(editor, 'tip', typed);
  const scan = reconcileReceiptScan(edited)!;
  const b = receiptAmountBreakdown(edited);
  console.log(name, '| before edit status', reconcileReceiptScan(editor)!.status, '| tip field after person edits:', typed,
    '| separateTip', b.separateTip, '| status', scan.status, '| warnings', scan.warnings.map(w => `${w.code}${w.difference ? ':' + w.difference : ''}`).join(','),
    '| blockers', expenseSaveBlockers(edited, trip, {}).map(x => x.key).join(','));
}
