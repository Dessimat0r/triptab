import { z } from 'zod';
import { boundedArray } from './bounded-validation';
import { accountIdSchema } from './payment-links';
import { sha256Hex } from './data-utils';
import { CURRENCIES } from './model';

const MAX_RECORD_BYTES = 4 * 1024 * 1024;
const id = z.string().min(1).max(100);
const positiveInteger = z.number().int().safe().positive();
const amount = z.number().int().safe();
const timestamp = z.string().datetime({ precision: 3 });
const currencyCodes = new Set<string>(CURRENCIES.map(({ code }) => code));
const currency = z.string().refine(value => currencyCodes.has(value));
const pointerSchema = z.object({
  tripId: id, expenseId: id, revision: positiveInteger, sha256: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const rosterMember = z.object({ memberId: id, weight: z.number().int().safe().positive().optional() }).strict().readonly();
const memberShare = z.object({ memberId: id, amount }).strict().readonly();
const provenanceFields = {
  actorId: accountIdSchema,
  recordedAt: timestamp,
  calculationCommit: z.string().regex(/^[a-f0-9]{40}$/),
  sourceTripRevision: z.number().int().safe().nonnegative(),
};
const provenance = z.discriminatedUnion('origin', [
  z.object({ ...provenanceFields, origin: z.literal('save') }).strict(),
  z.object({ ...provenanceFields, origin: z.literal('reconstruction'), currentAsOf: timestamp }).strict(),
]).refine(value => value.origin === 'save' || value.currentAsOf <= value.recordedAt).readonly();

const recordSchema = z.object({
  version: z.literal(1),
  tripId: id, expenseId: id, revision: positiveInteger,
  payer: id,
  entryCurrency: currency, settlementCurrency: currency,
  entryTotal: positiveInteger, settlementTotal: positiveInteger,
  // Rule identifiers describe the recorded calculation; the reader never runs that rule.
  rule: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).nullable(),
  shares: boundedArray(memberShare, 50, 1).readonly(),
  replay: z.object({
    roster: boundedArray(rosterMember, 50, 1).readonly(),
    // Preserve JSON text rather than normalising the old calculation's key order.
    // This is internal replay input only, never a source of authoritative money.
    inputJson: z.string().min(2).max(MAX_RECORD_BYTES),
  }).strict().readonly(),
  provenance,
  // Copying an existing vector is an Undo operation, not a new calculation.
  restoration: z.object({
    actorId: accountIdSchema, recordedAt: timestamp,
    operationCommit: z.string().regex(/^[a-f0-9]{40}$/),
    sourceTripRevision: z.number().int().safe().nonnegative(),
    restoredFromRevision: positiveInteger,
    restoredFromSha256: pointerSchema.shape.sha256,
  }).strict().readonly().optional(),
}).strict().readonly();

export type AllocationRevisionPointer = z.infer<typeof pointerSchema>;
export type AllocationRevision = z.infer<typeof recordSchema>;
export type AllocationRevisionRead = { status: 'recorded'; record: AllocationRevision } | { status: 'unavailable' };

/**
 * Decode one future sidecar record against its trusted active pointer.
 * No store access, no balance recomputation, no legacy fallback. Existing
 * ledgers do not carry the pointer and no live reader calls this yet.
 */
export async function readAllocationRevision(pointer: AllocationRevisionPointer | null, content: string | null): Promise<AllocationRevisionRead> {
  const expected = pointerSchema.safeParse(pointer);
  if (!expected.success || !content || content.length > MAX_RECORD_BYTES) return { status: 'unavailable' };

  try {
    const bytes = new TextEncoder().encode(content);
    if (bytes.length > MAX_RECORD_BYTES || await sha256Hex(bytes) !== expected.data.sha256) return { status: 'unavailable' };
    const decoded = recordSchema.safeParse(JSON.parse(content));
    if (!decoded.success) return { status: 'unavailable' };

    const record = decoded.data;
    if (record.tripId !== expected.data.tripId || record.expenseId !== expected.data.expenseId
      || record.revision !== expected.data.revision
      || (record.restoration && (record.restoration.restoredFromRevision !== record.revision - 2
        || record.restoration.recordedAt < record.provenance.recordedAt))
      || (record.entryCurrency === record.settlementCurrency && record.entryTotal !== record.settlementTotal)) return { status: 'unavailable' };

    const memberIds = new Set(record.shares.map(({ memberId }) => memberId));
    const rosterIds = new Set(record.replay.roster.map(({ memberId }) => memberId));
    if (memberIds.size !== record.shares.length || rosterIds.size !== record.replay.roster.length
      || memberIds.size !== rosterIds.size || !memberIds.has(record.payer)
      || Array.from(memberIds).some(id => !rosterIds.has(id))) return { status: 'unavailable' };
    const combined = record.shares.reduce((n, share) => n + BigInt(share.amount), BigInt(0));
    if (combined !== BigInt(record.settlementTotal)) return { status: 'unavailable' };

    const replayInput: unknown = JSON.parse(record.replay.inputJson);
    if (!replayInput || typeof replayInput !== 'object' || Array.isArray(replayInput)) return { status: 'unavailable' };
    return { status: 'recorded', record };
  } catch {
    // Do not disclose stored JSON, IDs or calculator inputs in an error.
    return { status: 'unavailable' };
  }
}

/** Read the latest sidecar event using one coherent storage query. A removal
 * means the old record is inactive, even though its immutable history remains.
 * Callers must authorise the trip before invoking this internal reader.
 */
export async function readActiveAllocationSidecar(database: D1Database, tripId: string, expenseId: string): Promise<AllocationRevisionRead> {
  const row = await database.prepare(`
    SELECT revision, sha256, content FROM latest_allocation_revision WHERE trip_id = ? AND expense_id = ?
  `).bind(tripId, expenseId).first<{ revision: number; sha256: string | null; content: string | null }>();
  if (!row || row.sha256 === null || row.content === null) return { status: 'unavailable' };
  return readAllocationRevision({ tripId, expenseId, revision: row.revision, sha256: row.sha256 }, row.content);
}
