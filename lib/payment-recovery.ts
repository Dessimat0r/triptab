import { z } from 'zod';
import { canonicalJson, sha256Hex } from './data-utils';
import { CURRENCIES, type Payment, type Trip } from './model';
import type { UnsavedEntryOwnership } from './unsaved-entry';

const currencyCodes = new Set<string>(CURRENCIES.map(({ code }) => code));
const fieldsSchema = z.object({
  from: z.string().max(100), to: z.string().max(100),
  // Keep invalid or over-limit input verbatim. Do not coerce it to a payment.
  amountText: z.string().max(400), date: z.string().max(10), time: z.string().max(8),
  timezone: z.string().max(100), method: z.string().max(80), note: z.string().max(500),
}).strict();
const shared = {
  version: z.literal(1), id: z.string().min(1).max(100),
  currency: z.string().refine(value => currencyCodes.has(value)), fields: fieldsSchema,
};
const sourceSchema = z.object({
  actorName: z.string().max(500), createdAt: z.string().min(1).max(100),
}).strict();
export type PaymentRestoration = z.infer<typeof sourceSchema>;
const draftSchema = z.discriminatedUnion('kind', [
  z.object({ ...shared, kind: z.literal('restore'), source: sourceSchema }).strict(),
  z.object({ ...shared, kind: z.literal('new') }).strict(),
  z.object({ ...shared, kind: z.literal('edit'), originalDigest: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]);
export type PaymentRecoveryFields = z.infer<typeof fieldsSchema>;
export type PaymentRecoveryDraft = z.infer<typeof draftSchema>;

/** Check the version and retain only the explicitly supported editor fields. */
export function parsePaymentRecoveryDraft(input: unknown): PaymentRecoveryDraft | null {
  const result = draftSchema.safeParse(input);
  return result.success ? result.data : null;
}

function paymentDigest(payment: Payment) {
  const { id, from, to, amount, date, time, timezone, method, note } = payment;
  return sha256Hex(canonicalJson({ id, from, to, amount, date, time, timezone, method, note }));
}

/** Prepare an editor-only payload, never a ledger payment or a stored Review state. */
export async function createPaymentRecoveryDraft(id: string, currency: string, fields: PaymentRecoveryFields,
  original?: Payment, source?: PaymentRestoration): Promise<PaymentRecoveryDraft | null> {
  if (original && (source || original.id !== id)) return null;
  const common = { version: 1, id, currency, fields };
  try {
    const result = draftSchema.safeParse(original
      ? { ...common, kind: 'edit', originalDigest: await paymentDigest(original) }
      : source ? { ...common, kind: 'restore', source } : { ...common, kind: 'new' });
    return result.success ? result.data : null;
  } catch { return null; }
}

type BlockedReason = 'not-current' | 'invalid-draft' | 'currency-changed' | 'member-unavailable'
  | 'id-already-recorded' | 'original-removed' | 'original-changed';
export type PaymentRecoveryResume =
  | { status: 'fresh-entry'; id: string; fields: PaymentRecoveryFields; original?: Payment; source?: PaymentRestoration }
  | { status: 'blocked'; reason: BlockedReason };

/**
 * Read-only eligibility for a later shared-store consumer. The caller reads
 * the selected slot again under its generation guard and supplies a fresh,
 * authorised trip. isCurrent checks the authenticated account, logout epoch
 * and currently selected slot/trip; recheck it after any async comparison.
 * No status implies the draft should be erased or that a transfer occurred.
 */
export async function reviewRecoveredPayment(
  stored: { ownership: UnsavedEntryOwnership; entry: unknown },
  context: { trip: Pick<Trip, 'id' | 'currency' | 'members' | 'payments'>; accountId: string; expectedGeneration: string; isCurrent: () => boolean },
): Promise<PaymentRecoveryResume> {
  const blocked = (reason: BlockedReason): PaymentRecoveryResume => ({ status: 'blocked', reason });
  const { ownership } = stored;
  const { trip, accountId, expectedGeneration, isCurrent } = context;
  if (!accountId || !expectedGeneration.startsWith('generation:') || ownership.accountId !== accountId || ownership.tripId !== trip.id
    || ownership.revision !== expectedGeneration || ownership.lost || !isCurrent()) return blocked('not-current');
  const data = parsePaymentRecoveryDraft(stored.entry);
  if (!data || data.id !== ownership.entryId) return blocked('invalid-draft');

  if (data.currency !== trip.currency) return blocked('currency-changed');
  if ([data.fields.from, data.fields.to].some(id => id && !trip.members.some(member => member.id === id))) {
    return blocked('member-unavailable');
  }

  const currentPayment = trip.payments.find(payment => payment.id === data.id);
  const live = currentPayment && { ...currentPayment };
  if (data.kind !== 'edit' && live) return blocked('id-already-recorded');
  if (data.kind === 'edit') {
    if (!live) return blocked('original-removed');
    let digest: string;
    try { digest = await paymentDigest(live); } catch { return blocked('not-current'); }
    if (!isCurrent()) return blocked('not-current');
    if (digest !== data.originalDigest) return blocked('original-changed');
  }
  return { status: 'fresh-entry', id: data.id, fields: data.fields,
    ...(data.kind === 'restore' ? { source: data.source } : {}), ...(live ? { original: live } : {}) };
}
