import { z } from 'zod';
import { canonicalJson, sha256Hex } from './data-utils';
import { draftUnitsSchema, type Trip } from './model';
import type { ReceiptEditor } from './receipt-processing';
import { capturePaymentDraftEpoch, receiptSlot } from './payment-recovery-storage';

const id = z.string().min(1).max(100);
const percentages = z.record(id, z.number().finite().min(0).max(100)).optional();
const fields = z.object({
  payer: id, percentages, splitMembers: z.array(id).max(50).optional(),
  items: z.array(z.object({ id, members: z.array(id).max(50), percentages,
    splitMode: z.enum(['default', 'custom']).optional(), units: draftUnitsSchema.optional() }).strict()).max(200),
}).strict();
const checkpoint = z.object({ version: z.literal(1), digest: z.string(), fields }).strict();

// Keep only editable sharing details. Never persist OCR, messages, the image,
// a confirmation or the financial values of the scanned lines.
export function allocations(entry: ReceiptEditor) {
  const { payer, percentages, splitMembers } = entry;
  return { payer, percentages, splitMembers, items: entry.items.map(({ id, members, percentages, splitMode, units }) =>
    ({ id, members, percentages, splitMode, units })) };
}

export function applyAllocations(entry: ReceiptEditor, input: unknown, trip: Trip): ReceiptEditor | null {
  const parsed = fields.safeParse(input);
  if (!parsed.success) return null;
  const { items, payer, splitMembers, percentages } = parsed.data;
  const known = new Set(trip.members.map(member => member.id));
  const participants = [payer, ...splitMembers ?? [], ...Object.keys(percentages ?? {}),
    ...items.flatMap(item => [...item.members, ...Object.keys(item.percentages ?? {}), ...Object.keys(item.units?.allocations ?? {})])];
  if (participants.some(member => !known.has(member)) || items.length !== entry.items.length ||
      items.some((item, index) => item.id !== entry.items[index].id)) return null;
  return { ...entry, payer, splitMembers, percentages, items: entry.items.map((item, i) => ({
    ...item, members: items[i].members, splitMode: items[i].splitMode, percentages: items[i].percentages, units: items[i].units,
  })) };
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
  const baseline = canonicalJson(allocations(initial));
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
  function write(data: ReturnType<typeof allocations> | null) {
    queue = queue.then(async () => {
      const context = await ready;
      if (!context || blocked) { if (data) fail(); return; }
      if (!data && !owned) return;
      const entry = data && checkpoint.parse({ version: 1, digest: context.digest, fields: data });
      const result = await receiptSlot(context.scope, current, { expected: revision, entry });
      if (result.status !== 'current') return fail();
      revision = result.value.revision;
      owned = !!entry;
    }).catch(fail);
  }
  return {
    entryId,
    update(entry: ReceiptEditor) {
      if (!matchesLines(entry)) { alert('unavailable'); return; }
      const data = allocations(entry), value = canonicalJson(data);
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
      previous = canonicalJson(allocations(restored));
      owned = true;
      blocked = false;
      alert('clear');
      return parsed.data.fields;
    },
  };
}
