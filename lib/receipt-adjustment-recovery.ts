import { z } from 'zod';
import { adjustmentRecoveryPatch, adjustmentSchema, MAX_ADJUSTMENTS, type Adjustment } from './adjustments';
import { boundedArray } from './bounded-validation';
import { canonicalJson } from './data-utils';
import { requiresPrintedAdjustmentLink } from './receipt-scan';
import type { ReceiptEditor } from './receipt-processing';

const id = z.string().min(1).max(100);
const field = adjustmentRecoveryPatch.keyof();
const keys = field.options;
const evidenceReference = z.object({
  lineIndex: z.number().int().min(0).max(999),
  label: z.literal(true).optional(), amount: z.literal(true).optional(), printedAmount: z.literal(true).optional(),
}).strict();
const patch = z.object({
  id, set: adjustmentRecoveryPatch, unset: boundedArray(field, keys.length),
  evidence: evidenceReference.optional(),
}).strict();
export const adjustmentRecoverySchema = z.object({
  added: boundedArray(patch, MAX_ADJUSTMENTS),
  edited: boundedArray(patch, MAX_ADJUSTMENTS),
  removed: boundedArray(id, MAX_ADJUSTMENTS),
  quantities: boundedArray(z.object({ id, total: z.number().int().min(2).max(200) }).strict(), 200),
}).strict();
export type AdjustmentRecovery = z.infer<typeof adjustmentRecoverySchema>;
type Patch = z.infer<typeof patch>;
type Ref = z.infer<typeof evidenceReference>;
export type AdjustmentIntents = { rows: Map<string, Adjustment | null>; quantities: Map<string, number> };
export const adjustmentIntents = (): AdjustmentIntents => ({ rows: new Map(), quantities: new Map() });

const same = (left: unknown, right: unknown) => canonicalJson(left) === canonicalJson(right);

function sourceEvidence(entry: ReceiptEditor, ref: Ref) {
  const lines = entry.receiptScan?.sourceLines?.filter(line => line.lineIndex === ref.lineIndex && requiresPrintedAdjustmentLink(line)) ?? [];
  if (lines.length !== 1) return null;
  const line = lines[0], amount = line.amount ? Math.abs(line.amount) : undefined;
  const label = line.observedText?.slice(0, 80).trim() || undefined;
  if (ref.label && !label || ref.amount && !amount || ref.printedAmount && !(line.amount && line.amount < 0)) return null;
  return { sourceLineIndex: ref.lineIndex, ...(ref.label ? { label } : {}), ...(ref.amount ? { amount } : {}),
    ...(ref.printedAmount ? { printedAmount: amount } : {}) };
}

// This is called only at the actual applied adjustment change boundary. The
// in-memory intent binds the exact result of the preview (including grouped
// scope changes); no later reader/provider change is authorised by it.
export function recordAdjustmentIntents(intents: AdjustmentIntents, before: ReceiptEditor, after: ReceiptEditor) {
  const old = new Map((before.adjustments ?? []).map(row => [row.id, row]));
  const next = new Map((after.adjustments ?? []).map(row => [row.id, row]));
  for (const [id, value] of next) {
    if (!same(value, old.get(id)) && value.source === 'user') intents.rows.set(id, structuredClone(value));
  }
  for (const id of old.keys()) if (!next.has(id)) intents.rows.set(id, null);
  for (const item of after.items) {
    const prior = before.items.find(row => row.id === item.id);
    if (prior && !prior.quantity && item.quantity && item.fieldSources?.quantity === 'user'
        && same(item.quantity, { total: item.quantity.total }) && Number.isInteger(item.quantity.total)
        && item.quantity.total >= 2 && item.quantity.total <= 200) intents.quantities.set(item.id, item.quantity.total);
  }
}

function delta(row: Adjustment, before: Adjustment | undefined, initial: ReceiptEditor): Patch | null {
  if (row.source !== 'user' || before && row.sourceLineIndex !== before.sourceLineIndex) return null;
  let evidence: Ref | undefined;
  if (row.sourceLineIndex !== undefined) {
    evidence = { lineIndex: row.sourceLineIndex };
    const basis = sourceEvidence(initial, evidence);
    // A historical linked row may point to an earlier scan no longer present.
    // Keep its existing link unchanged, but never create an unverified one.
    if (!basis && !before) return null;
    if (!basis) evidence = undefined;
    if (basis && evidence) {
      const line = initial.receiptScan!.sourceLines!.find(value => value.lineIndex === row.sourceLineIndex && requiresPrintedAdjustmentLink(value))!;
      if (row.label && row.label !== before?.label && row.label === line.observedText?.slice(0, 80).trim()) evidence.label = true;
      if (row.amount !== undefined && row.amount !== before?.amount && row.amount === Math.abs(line.amount ?? 0)) evidence.amount = true;
      if (row.printedAmount !== undefined && row.printedAmount !== before?.printedAmount && row.printedAmount === -(line.amount ?? 0)) evidence.printedAmount = true;
      if (before && !evidence.label && !evidence.amount && !evidence.printedAmount) evidence = undefined;
    }
  }
  const set = Object.fromEntries(keys.flatMap(key => {
    if (key === 'label' && evidence?.label || key === 'amount' && evidence?.amount || key === 'printedAmount' && evidence?.printedAmount) return [];
    return row[key] !== undefined && !same(row[key], before?.[key]) ? [[key, row[key]]] : [];
  }));
  const unset = keys.filter(key => before?.[key] !== undefined && row[key] === undefined);
  const validated = patch.safeParse({ id: row.id, set, unset, evidence });
  return validated.success ? validated.data : null;
}

/** A projection is complete or refused. It never copies unchanged rows or
 * printed text/amounts that can be reconstructed by their original line ID. */
export function projectAdjustmentRecovery(entry: ReceiptEditor, initial: ReceiptEditor, intents?: AdjustmentIntents): { complete: boolean; data?: AdjustmentRecovery } {
  const old = initial.adjustments ?? [], next = entry.adjustments ?? [];
  const oldIds = new Set(old.map(row => row.id)), nextIds = new Set(next.map(row => row.id));
  const removed = old.filter(row => !nextIds.has(row.id)).map(row => row.id);
  const added: Patch[] = [], edited: Patch[] = [], quantities: AdjustmentRecovery["quantities"] = [];
  if (oldIds.size !== old.length || nextIds.size !== next.length || next.length > MAX_ADJUSTMENTS
    || !same([...old.filter(row => nextIds.has(row.id)).map(row => row.id), ...next.filter(row => !oldIds.has(row.id)).map(row => row.id)], next.map(row => row.id))
    || removed.some(id => intents?.rows.get(id) !== null)) return { complete: false };
  for (const row of next) {
    const before = old.find(value => value.id === row.id);
    if (same(row, before)) continue;
    if (!same(intents?.rows.get(row.id), row)) return { complete: false };
    const change = delta(row, before, initial);
    if (!change) return { complete: false };
    (before ? edited : added).push(change);
  }
  for (const item of entry.items) {
    const before = initial.items.find(row => row.id === item.id);
    if (same(item.quantity, before?.quantity)) continue;
    if (before?.quantity || !item.quantity || item.fieldSources?.quantity !== 'user'
      || !same(item.quantity, { total: item.quantity.total }) || intents?.quantities.get(item.id) !== item.quantity.total) return { complete: false };
    quantities.push({ id: item.id, total: item.quantity.total });
  }
  if (!added.length && !edited.length && !removed.length && !quantities.length) return { complete: true };
  const parsed = adjustmentRecoverySchema.safeParse({ added, edited, removed, quantities });
  return parsed.success ? { complete: true, data: parsed.data } : { complete: false };
}

export function applyAdjustmentRecovery(entry: ReceiptEditor, data: AdjustmentRecovery, knownMembers: ReadonlySet<string>, knownItems: ReadonlySet<string>): ReceiptEditor | null {
  const initial = entry.adjustments ?? [], ids = new Set(initial.map(row => row.id));
  const seen = new Set<string>(), removed = new Set(data.removed);
  if (ids.size !== initial.length || removed.size !== data.removed.length || [...removed].some(id => !ids.has(id))) return null;
  data.removed.forEach(id => seen.add(id));
  const prepared = new Map<string, Adjustment>();
  for (const [edits, editing] of [[data.edited, true], [data.added, false]] as const) {
    for (const edit of edits) {
      if (seen.has(edit.id) || editing !== ids.has(edit.id) || !editing && edit.unset.length
        || new Set(edit.unset).size !== edit.unset.length || edit.unset.some(key => Object.hasOwn(edit.set, key))) return null;
      seen.add(edit.id);
      const before = editing ? initial.find(row => row.id === edit.id) : undefined;
      const evidence = edit.evidence && sourceEvidence(entry, edit.evidence);
      if (edit.evidence && (!evidence || editing && edit.evidence.lineIndex !== before?.sourceLineIndex
        || Object.keys(evidence).some(key => Object.hasOwn(edit.set, key) || edit.unset.includes(key as typeof keys[number])))) return null;
      const result: Record<string, unknown> = { ...before, ...evidence, ...edit.set, id: edit.id, source: 'user' };
      edit.unset.forEach(key => delete result[key]);
      const parsed = adjustmentSchema.safeParse(result);
      if (!parsed.success) return null;
      const row = parsed.data;
      const itemIds = row.scope.type === 'items' ? [...row.scope.itemIds, ...Object.keys(row.scope.portions ?? {}), ...Object.keys(row.allocation ?? {})] : [];
      const people = row.memberSplit?.mode === 'equal' ? row.memberSplit.memberIds : row.memberSplit?.mode === 'exact' ? Object.keys(row.memberSplit.amounts) : [];
      if (itemIds.some(id => !knownItems.has(id)) || people.some(id => !knownMembers.has(id))) return null;
      prepared.set(edit.id, row);
    }
  }
  const adjustments = [...initial.filter(row => !removed.has(row.id)).map(row => prepared.get(row.id) ?? row), ...data.added.map(value => prepared.get(value.id)!)];
  if (adjustments.length > MAX_ADJUSTMENTS) return null;
  const quantities = new Map(data.quantities.map(value => [value.id, value.total]));
  if (quantities.size !== data.quantities.length || [...quantities.keys()].some(id => !entry.items.some(item => item.id === id && !item.quantity))) return null;
  const items = entry.items.map(item => quantities.has(item.id) ? { ...item, quantity: { total: quantities.get(item.id)! },
    fieldSources: { ...item.fieldSources, quantity: 'user' as const } } : item);
  return { ...entry, adjustments, items };
}
