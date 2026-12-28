import { z } from 'zod';
import type { Adjustment } from './adjustments';
import { boundedArray, boundedRecord } from './bounded-validation';
import { canonicalJson } from './data-utils';
import { formatMoneyInput } from './money-format';
import type { Currency } from './model';
import type { ReceiptEditor } from './receipt-processing';
import { receiptReviewPoints, reconcileReceiptScan, requiresPrintedAdjustmentLink } from './receipt-scan';

const id = z.string().min(1).max(100);
const raw = z.string().max(400);
const currency = z.string().regex(/^[A-Z]{3}$/);
const itemRaw = boundedRecord(z.record(id, raw), 200, 'Too many item inputs.');
const memberRaw = boundedRecord(z.record(id, raw), 50, 'Too many member inputs.');
const kind = z.enum(['discount', 'charge']);
const form = z.object({
  kind, label: z.string().max(80), mode: z.enum(['amount', 'percent', 'rule']),
  ruleMode: z.enum(['', 'custom', 'bogof', 'secondPrice', 'bundle', 'percentage', 'fixed']),
  benefit: z.enum(['price', 'percent', 'amount']), ruleValue: raw, buy: raw, cheapest: raw, cap: raw, limit: raw,
  pairing: z.literal('highest-lowest').nullable(), ruleCurrency: currency.nullable(), savedName: z.string().max(80),
  printedText: raw, stacking: z.boolean(), group: z.string().regex(/^(?:[A-T])?$/),
  portions: itemRaw,
  purchased: itemRaw, sharing: z.enum(['items', 'cheapest', 'equal', 'exact']),
  people: boundedArray(id, 50).nullable(), memberAmounts: memberRaw,
  amountText: raw, percentText: raw, scopeType: z.enum(['receipt', 'items']),
  itemIds: boundedArray(id, 200), manual: z.boolean(), parts: itemRaw,
}).strict();
const formOrigin = z.discriminatedUnion('type', [
  z.object({ type: z.literal('existing') }).strict(),
  z.object({ type: z.literal('new'), kind }).strict(),
  z.object({ type: z.literal('difference'), kind }).strict(),
  z.object({ type: z.literal('linked'), lineIndex: z.number().int().min(0).max(999) }).strict(),
]);
export const adjustmentFormCheckpointSchema = z.object({
  version: z.literal(1), id, entryId: id, currency: currency.nullable(), settlement: currency,
  origin: formOrigin, changes: form.partial().strict(),
}).strict();
export type AdjustmentFormCheckpoint = z.infer<typeof adjustmentFormCheckpointSchema>;
export type AdjustmentFormValues = z.infer<typeof form>;
export type AdjustmentDraft = Partial<Omit<Adjustment, 'scope'>> & {
  scope?: Adjustment['scope']; editing?: string; difference?: true;
  resume?: AdjustmentFormValues; recovery?: AdjustmentFormCheckpoint;
};

export function initialAdjustmentFormValues(draft: AdjustmentDraft, code: ReceiptEditor['currency']): AdjustmentFormValues {
  const texts = (values: Record<string, number>) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, formatMoneyInput(value, code)]));
  return {
    kind: draft.kind ?? 'discount', label: draft.label ?? '', mode: draft.rule ? 'rule' : draft.percent !== undefined ? 'percent' : 'amount',
    ruleMode: draft.rule ? 'custom' : '', benefit: draft.rule?.benefit ?? 'percent',
    ruleValue: draft.rule ? String(draft.rule.benefit === 'percent' ? draft.rule.value : draft.rule.value / 100) : '',
    buy: draft.rule?.buy?.toString() ?? '', cheapest: draft.rule?.cheapest?.toString() ?? '',
    cap: draft.rule?.cap === undefined ? '' : String(draft.rule.cap / 100), limit: draft.rule?.limit?.toString() ?? '',
    pairing: draft.rule?.pairing ?? null, ruleCurrency: draft.rule?.currency ?? null, savedName: '',
    printedText: draft.printedAmount === undefined ? '' : formatMoneyInput(draft.printedAmount, code),
    stacking: draft.stacking ?? false, group: draft.group ?? '',
    portions: draft.scope?.type === 'items' ? Object.fromEntries(Object.entries(draft.scope.portions ?? {}).map(([key,value])=>[key,String(value)])) : {}, purchased: {},
    sharing: draft.memberSplit?.mode ?? (draft.rewardOnly ? 'cheapest' : 'items'),
    people: draft.memberSplit?.mode === 'equal' ? draft.memberSplit.memberIds : draft.memberSplit?.mode === 'exact' ? Object.keys(draft.memberSplit.amounts) : null,
    memberAmounts: draft.memberSplit?.mode === 'exact' ? texts(draft.memberSplit.amounts) : {},
    amountText: draft.amount ? formatMoneyInput(draft.amount, code) : '',
    percentText: draft.percent !== undefined ? String(draft.percent) : '',
    scopeType: draft.scope?.type ?? 'items', itemIds: draft.scope?.type === 'items' ? draft.scope.itemIds : [],
    manual: !!draft.allocation, parts: texts(draft.allocation ?? {}),
  };
}

function opening(entry: ReceiptEditor, checkpoint: Pick<AdjustmentFormCheckpoint, 'id' | 'origin'>): AdjustmentDraft | null {
  const { id, origin } = checkpoint;
  if (origin.type === 'existing') {
    const rows = (entry.adjustments ?? []).filter(row => row.id === id);
    return rows.length === 1 ? { ...rows[0], editing: id } : null;
  }
  if (entry.adjustments?.some(row => row.id === id)) return null;
  if (origin.type === 'new') return { id, kind: origin.kind };
  const scan = reconcileReceiptScan(entry);
  if (!scan) return null;
  if (origin.type === 'difference') {
    const mismatch = scan.warnings.find(warning => warning.code === 'total-mismatch')
      ?? scan.warnings.find(warning => warning.code === 'subtotal-mismatch');
    if (!mismatch) return null;
    const difference = mismatch.difference ?? 0;
    const amount = origin.kind === 'discount' ? (difference > 0 ? difference : undefined) : difference < 0 ? -difference : undefined;
    return { id, kind: origin.kind, difference: true, ...(amount ? { amount } : {}), scope: origin.kind === 'charge' ? { type: 'receipt' } : undefined };
  }
  const lines = scan.sourceLines?.filter(line => line.lineIndex === origin.lineIndex && requiresPrintedAdjustmentLink(line)) ?? [];
  const points = receiptReviewPoints(entry).filter(point => point.code === 'unmapped-adjustment' && point.lineIndex === origin.lineIndex);
  if (lines.length !== 1 || points.length !== 1 || entry.adjustments?.some(row => row.sourceLineIndex === origin.lineIndex)) return null;
  const line = lines[0], point = points[0];
  if (point.observedText !== undefined && point.observedText !== line.observedText) return null;
  return { id, kind: (line.amount ?? 0) > 0 ? 'charge' : 'discount', sourceLineIndex: origin.lineIndex,
    ...(line.amount ? { amount: Math.abs(line.amount) } : {}), ...(point.observedText ? { label: point.observedText.slice(0, 80) } : {}) };
}

function validChoices(values: AdjustmentFormValues, entry: ReceiptEditor, members: readonly { id: string }[]) {
  const items = new Set(entry.items.map(item => item.id)), people = new Set(members.map(member => member.id));
  return new Set(values.itemIds).size === values.itemIds.length
    && (values.people === null || new Set(values.people).size === values.people.length)
    && [...values.itemIds, ...Object.keys(values.portions), ...Object.keys(values.purchased), ...Object.keys(values.parts)].every(value => items.has(value))
    && [...values.people ?? [], ...Object.keys(values.memberAmounts)].every(value => people.has(value));
}

function originOf(draft: AdjustmentDraft): AdjustmentFormCheckpoint['origin'] {
  return draft.editing ? { type: 'existing' }
    : draft.sourceLineIndex !== undefined ? { type: 'linked', lineIndex: draft.sourceLineIndex }
    : draft.difference ? { type: 'difference', kind: draft.kind ?? 'discount' } : { type: 'new', kind: draft.kind ?? 'discount' };
}

/** A stale edit cannot replace a row or linked suggestion that changed. */
export function adjustmentOpeningMatches(draft: AdjustmentDraft, entry: ReceiptEditor) {
  if (!draft.id) return false;
  const base = opening(entry, { id: draft.id, origin: originOf(draft) });
  return !!base && base.sourceLineIndex === draft.sourceLineIndex
    && canonicalJson(initialAdjustmentFormValues(base, entry.currency)) === canonicalJson(initialAdjustmentFormValues(draft, entry.currency));
}

/** Store only user-changed controls; existing adjustment and OCR opening values
 * are reconstructed from the authorised entry, never copied to the checkpoint. */
export function projectAdjustmentForm(draft: AdjustmentDraft, values: AdjustmentFormValues, entry: ReceiptEditor,
  members: readonly { id: string }[], settlement: Currency): AdjustmentFormCheckpoint | null {
  const origin = originOf(draft);
  if (!draft.id) return null;
  const base = opening(entry, { id: draft.id, origin });
  if (!base || base.sourceLineIndex !== draft.sourceLineIndex || canonicalJson(initialAdjustmentFormValues(base, entry.currency)) !== canonicalJson(initialAdjustmentFormValues(draft, entry.currency))) return null;

  if (!form.safeParse(values).success || !validChoices(values, entry, members)
    || values.ruleCurrency !== null && values.ruleCurrency !== entry.currency && values.ruleCurrency !== base.rule?.currency) return null;
  const initial = initialAdjustmentFormValues(base, entry.currency);
  const changes = Object.fromEntries(Object.entries(values).filter(([field, value]) => canonicalJson(value) !== canonicalJson(initial[field as keyof AdjustmentFormValues])));
  const parsed = adjustmentFormCheckpointSchema.safeParse({ version: 1, id: draft.id, entryId: entry.id,
    currency: entry.currency, settlement, origin, changes });
  return parsed.success ? parsed.data : null;
}

export function restoreAdjustmentForm(input: unknown, entry: ReceiptEditor, members: readonly { id: string }[], settlement: Currency): AdjustmentDraft | null {
  const parsed = adjustmentFormCheckpointSchema.safeParse(input);
  if (!parsed.success) return null;
  const checkpoint = parsed.data;
  if (checkpoint.entryId !== entry.id || checkpoint.currency !== entry.currency || checkpoint.settlement !== settlement) return null;
  const base = opening(entry, checkpoint);
  if (!base) return null;
  const values = form.safeParse({ ...initialAdjustmentFormValues(base, entry.currency), ...checkpoint.changes });
  if (!values.success || !validChoices(values.data, entry, members)
    || values.data.ruleCurrency !== null && values.data.ruleCurrency !== entry.currency && values.data.ruleCurrency !== base.rule?.currency) return null;
  return { ...base, resume: values.data, recovery: checkpoint };
}
