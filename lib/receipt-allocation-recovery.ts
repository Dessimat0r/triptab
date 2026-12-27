import { z } from 'zod';
import { canonicalJson, sha256Hex } from './data-utils';
import { draftSchema, draftUnitsSchema, type Trip } from './model';
import { receiptEditableValue, userReceiptField, type ReceiptEditor } from './receipt-processing';
import { capturePaymentDraftEpoch, receiptSlot } from './payment-recovery-storage';

const id = z.string().min(1).max(100);
const percentages = z.record(id, z.number().finite().min(0).max(100)).optional();
const fields = z.object({
  payer: id, percentages, splitMembers: z.array(id).max(50).optional(),
  items: z.array(z.object({ id, members: z.array(id).max(50), percentages,
    splitMode: z.enum(['default', 'custom']).optional(), units: draftUnitsSchema.optional() }).strict()).max(200),
}).strict();
const textEdits = z.object({
  title: z.string().max(200).optional(),
  names: z.array(z.object({ id, name: z.string().max(200) }).strict()).max(200).optional(),
}).strict();
const editableFields = fields.extend({ text: textEdits.optional() }).strict();
const purchaseKeys = ['date', 'time', 'timezone'] as const;
const purchase = draftSchema.pick({ date: true, time: true, timezone: true }).strict().extend({
  date: draftSchema.shape.date.or(z.literal('')),
  time: draftSchema.shape.time.or(z.literal('')),
});
const purchaseFields = editableFields.extend({ purchase: purchase.optional() }).strict();
const checkpoint = z.discriminatedUnion('version', [
  z.object({ version: z.literal(1), digest: z.string(), fields }).strict(),
  z.object({ version: z.literal(2), digest: z.string(), fields: editableFields }).strict(),
  z.object({ version: z.literal(3), digest: z.string(), fields: purchaseFields }).strict(),
]);

// Keep only editable sharing details. Never persist OCR, messages, the image,
// a confirmation or the financial values of the scanned lines.
export function allocations(entry: ReceiptEditor) {
  const { payer, percentages, splitMembers } = entry;
  return { payer, percentages, splitMembers, items: entry.items.map(({ id, members, percentages, splitMode, units }) =>
    ({ id, members, percentages, splitMode, units })) };
}

/**
 * Preserve only explicitly entered text which differs from the authorised
 * opening value. Do not duplicate scanned OCR or translation evidence, nor
 * capture a name whose original language or translation set changed.
 */
export function receiptEdits(entry: ReceiptEditor, initial: ReceiptEditor) {
  const title = entry.fieldSources?.title === 'user' && entry.title !== initial.title ? entry.title : undefined;
  const names = entry.items.flatMap((item, index) => {
    const before = initial.items[index];
    return before?.id === item.id && item.fieldSources?.name === 'user' && item.name !== before.name &&
      item.nameLanguage === before.nameLanguage && canonicalJson(item.translations) === canonicalJson(before.translations)
      ? [{ id: item.id, name: item.name }] : [];
  });
  const changes = Object.fromEntries(purchaseKeys.flatMap(key =>
    entry.fieldSources?.[key] === 'user' && entry[key] !== initial[key] ? [[key, entry[key]]] : []));
  return { ...allocations(entry), ...(Object.keys(changes).length ? { purchase: changes } : {}), ...(title !== undefined || names.length ? { text: { title, names: names.length ? names : undefined } } : {}) };
}

export function applyAllocations(entry: ReceiptEditor, input: unknown, trip: Trip): ReceiptEditor | null {
  const parsed = purchaseFields.safeParse(input);
  if (!parsed.success) return null;
  const { items, payer, splitMembers, percentages, text } = parsed.data;
  const known = new Set(trip.members.map(member => member.id));
  const participants = [payer, ...splitMembers ?? [], ...Object.keys(percentages ?? {}),
    ...items.flatMap(item => [...item.members, ...Object.keys(item.percentages ?? {}), ...Object.keys(item.units?.allocations ?? {})])];
  if (participants.some(member => !known.has(member)) || items.length !== entry.items.length ||
      items.some((item, index) => item.id !== entry.items[index].id)) return null;
  const names = new Map((text?.names ?? []).map(item => [item.id, item.name]));
  if (names.size !== (text?.names?.length ?? 0) || [...names.keys()].some(key => !entry.items.some(item => item.id === key))) return null;
  // Match the live controls. A rate for the old purchase instant cannot
  // authorise the new one. Restore the checkpoint's dated allocations too.
  let updated = entry;
  for (const key of purchaseKeys) {
    const value = parsed.data.purchase?.[key];
    if (value !== undefined) updated = { ...userReceiptField(updated, key, value), fx: undefined };
  }
  if (payer !== entry.payer) updated = userReceiptField(updated, 'payer', payer);
  return { ...updated, payer, splitMembers, percentages,
    ...(text?.title !== undefined ? { title: text.title, fieldSources: { ...updated.fieldSources, title: 'user' as const } } : {}),
    items: entry.items.map((item, i) => ({
      ...item, members: items[i].members, splitMode: items[i].splitMode, percentages: items[i].percentages, units: items[i].units,
      ...(names.has(item.id) ? { name: names.get(item.id)!, fieldSources: { ...item.fieldSources, name: 'user' as const } } : {}),
    })) };
}

/** A daily rate can arrive while the editor opens; other local edits must
 * never be silently combined with an earlier recovery choice. */
export function sameReceiptRecoveryBasis(entry: ReceiptEditor, initial: ReceiptEditor): boolean {
  const basis = (value: ReceiptEditor) => {
    const { fx, ...rest } = receiptEditableValue(value);
    // A user-entered rate is an edit, not a background reference result.
    return canonicalJson({ ...rest, fx: fx?.source === 'manual' ? fx : undefined });
  };
  return basis(entry) === basis(initial);
}

export type ReceiptRecoveryStatus = 'available' | 'unavailable' | 'clear';
export function receiptAllocationRecovery(accountId: string, trip: Trip, initial: ReceiptEditor,
  current: () => boolean, mounted: () => boolean, notify: (status: ReceiptRecoveryStatus) => void) {
  const entryId = initial.draftId!;
  const source = (value: Trip) => canonicalJson([value.currency, value.members, value.drafts.find(d => d.id === entryId),
    value.expenses.find(e => e.id === initial.expenseId)]);
  const original = source(trip);
  const matchesLines = (entry: ReceiptEditor) => entry.items.length === initial.items.length &&
    entry.items.every((item, index) => item.id === initial.items[index].id);
  const baseline = canonicalJson(receiptEdits(initial, initial));
  let previous = baseline;
  let revision: string | null = null;
  let owned = false, blocked = false;
  const alert = (status: ReceiptRecoveryStatus) => { if (mounted()) notify(status); };
  const fail = () => { blocked = true; alert('unavailable'); };
  const ready = (async () => {
    const epoch = await capturePaymentDraftEpoch(accountId, current);
    if (epoch.status !== 'current') return;
    const scope = { accountId, tripId: trip.id, entryId, accountEpoch: epoch.value };
    const digest = await sha256Hex(original);
    const read = await receiptSlot(scope, current);
    if (read.status !== 'current') return;
    revision = read.value.revision;
    if (read.value.draft) {
      blocked = true;
      alert('available');
    }
    return { scope, digest };
  })().catch(() => undefined);
  let queue = Promise.resolve();
  function write(data: ReturnType<typeof receiptEdits> | null) {
    queue = queue.then(async () => {
      const context = await ready;
      if (!context || blocked) { if (data) fail(); return; }
      if (!data && !owned) return;
      const entry = data && checkpoint.parse({ version: data.purchase ? 3 : data.text ? 2 : 1, digest: context.digest, fields: data });
      const result = await receiptSlot(context.scope, current, { expected: revision, entry });
      if (result.status !== 'current') return fail();
      revision = result.value.revision;
      owned = !!entry;
    }).catch(fail);
  }
  return {
    entryId,
    canResume(entry: ReceiptEditor) { return sameReceiptRecoveryBasis(entry, initial); },
    update(entry: ReceiptEditor) {
      if (!matchesLines(entry)) { alert('unavailable'); return; }
      const data = receiptEdits(entry, initial), value = canonicalJson(data);
      if (previous === value) return;
      previous = value;
      write(value === baseline ? null : data);
    },
    clear() { write(null); },
    async choose(fresh: Trip, discard: boolean, stillCurrent: () => boolean) {
      const context = await ready;
      if (!context || !mounted() || !blocked || !revision || previous !== baseline || fresh.id !== trip.id) return;
      const valid = () => mounted() && stillCurrent() && previous === baseline;
      const read = await receiptSlot(context.scope, valid, discard ? { expected: revision, entry: null } : undefined);
      if (read.status !== 'current' || !valid()) return;
      if (discard) {
        revision = read.value.revision;
        blocked = false;
        alert('clear');
        return;
      }
      if (source(fresh) !== original || read.value.revision !== revision) return;
      const parsed = checkpoint.safeParse(read.value.draft?.entry);
      if (!parsed.success || parsed.data.digest !== context.digest) return;
      const restored = applyAllocations(initial, parsed.data.fields, fresh);
      if (!restored) return;
      previous = canonicalJson(receiptEdits(restored, initial));
      owned = true;
      blocked = false;
      alert('clear');
      return parsed.data.fields;
    },
  };
}
