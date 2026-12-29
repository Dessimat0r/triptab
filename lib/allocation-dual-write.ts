import { withoutAcceptedAllocation } from './accepted-allocation';
import { readAllocationRevision, type AllocationRevision, type AllocationRevisionPointer } from './allocation-revision';
import { canonicalJson, sha256Hex } from './data-utils';
import { expenseShares, expenseTotal, financialValue, total, type Expense, type Trip } from './model';

type SaveProvenance = {
  actorId: string;
  recordedAt: string;
  calculationCommit: string;
  sourceTripRevision: number;
};
type RevisionRow = AllocationRevisionPointer & { content: string };
type RemovalRow = Omit<AllocationRevisionPointer, 'sha256'> & { sha256: null; content: null };
export type AllocationRevisionRow = RevisionRow | RemovalRow;
type RestoreEvidence = { beforeImage: Expense; original: RevisionRow };
// Use the same headroom as stored trip JSON below D1's 2 MB value limit.
const MAX_APPEND_BIND_BYTES = 1_900_000;

function expenseVector(expense: Expense, trip: Trip) {
  const amounts = expenseShares(expense, trip.members, trip.currency);
  return trip.members.map(({ id }, index) => ({ memberId: id, amount: amounts[index] }));
}

const intent = (entry: Expense) => ({
  ...financialValue(entry), rule: entry.adjustmentAllocation ?? null, memberWeights: entry.memberWeights, reviewedAllocation: entry.reviewedAllocation,
});
function comparableIntent(inputs: ReturnType<typeof intent>) {
  return canonicalJson({
    ...inputs,
    items: inputs.items.map(item => ({ ...item, members: [...item.members].sort() })),
    adjustments: inputs.adjustments?.map(adjustment => ({
      ...adjustment,
      memberSplit: adjustment.memberSplit?.mode === 'equal'
        ? { ...adjustment.memberSplit, memberIds: [...adjustment.memberSplit.memberIds].sort() }
        : adjustment.memberSplit,
    })),
  });
}
const roster = (trip: Trip) => trip.members.map(({ id, weight }) => ({ memberId: id, weight }));
const nonzeroShares = (shares: Readonly<ReturnType<typeof expenseVector>>) => canonicalJson(
  Object.fromEntries(shares.filter(({ amount }) => amount !== 0).map(({ memberId, amount }) => [memberId, amount])),
);

async function encodeRevision(tripId: string, expenseId: string, revision: number, content: string): Promise<RevisionRow> {
  const pointer = { tripId, expenseId, revision, sha256: await sha256Hex(content) };
  if ((await readAllocationRevision(pointer, content)).status !== 'recorded') throw new Error('Invalid allocation revision.');
  return { ...pointer, content };
}

export function newRevision(expense: Expense, trip: Trip, revision: number, provenance: SaveProvenance, currentAsOf?: string): Promise<RevisionRow> {
  const content = JSON.stringify({
    version: 1, tripId: trip.id, expenseId: expense.id, revision, payer: expense.payer,
    entryCurrency: expense.currency, settlementCurrency: trip.currency, entryTotal: total(expense),
    settlementTotal: expenseTotal(expense, trip.currency), rule: expense.adjustmentAllocation ?? null,
    shares: expenseVector(expense, trip),
    replay: {
      roster: roster(trip),
      // JSON.stringify keeps the key order used by old rules. Keep the FX quote
      // context out of the intent comparison when its numerical rate is equal.
      inputJson: JSON.stringify({ ...intent(expense), fx: expense.fx }),
    },
    provenance: currentAsOf === undefined ? { ...provenance, origin: 'save' } : { ...provenance, origin: 'reconstruction', currentAsOf },
  });
  return encodeRevision(trip.id, expense.id, revision, content);
}

function matchesAcceptedAllocation(record: AllocationRevision, expense: Expense, trip: Trip): boolean {
  return record.payer === expense.payer && record.entryCurrency === expense.currency
    && record.entryTotal === total(expense) && record.settlementCurrency === trip.currency
    && record.rule === (expense.adjustmentAllocation ?? null)
    && record.settlementTotal === expenseTotal(expense, trip.currency)
    && nonzeroShares(record.shares) === nonzeroShares(expenseVector(expense, trip));
}

async function requireAcceptedRevision(row: AllocationRevisionRow, expense: Expense, trip: Trip, authoritative = false): Promise<AllocationRevision> {
  if (row.tripId !== trip.id || row.expenseId !== expense.id || row.content === null) {
    throw new Error('Existing allocation revision is unavailable.');
  }
  const { content, ...pointer } = row;
  const saved = await readAllocationRevision(pointer, content);
  if (saved.status !== 'recorded') throw new Error('Existing allocation revision is unavailable.');
  const matches = authoritative ? matchesRecordedInputs(saved.record, expense, trip) : matchesAcceptedAllocation(saved.record, expense, trip);
  if (!matches) throw new Error('Existing allocation revision differs from the accepted ledger.');
  return saved.record;
}

function matchesRecordedInputs(record: AllocationRevision, expense: Expense, trip: Trip) {
  const replay = JSON.parse(record.replay.inputJson) as ReturnType<typeof intent> & { fx?: Expense['fx'] };
  const { fx: _quote, ...basis } = replay;
  return record.payer === expense.payer && record.entryCurrency === expense.currency
    && record.settlementCurrency === trip.currency && record.rule === (expense.adjustmentAllocation ?? null)
    && comparableIntent(basis) === comparableIntent(intent(expense))
    && record.shares.every(share => share.amount === 0 || trip.members.some(member => member.id === share.memberId));
}

function project(record: AllocationRevision): NonNullable<Expense['acceptedAllocation']> {
  return { version: 1, currency: record.settlementCurrency, total: record.settlementTotal,
    shares: record.shares.map(({ memberId, amount }) => ({ memberId, amount })) };
}


async function restoredRevision(expense: Expense, trip: Trip, tombstone: RemovalRow, evidence: RestoreEvidence, provenance: SaveProvenance, authoritative: boolean) {
  const { content, ...pointer } = evidence.original;
  if (tombstone.sha256 !== null || !Number.isSafeInteger(tombstone.revision + 1) || tombstone.revision < 2
    || pointer.tripId !== trip.id || pointer.expenseId !== expense.id || pointer.revision !== tombstone.revision - 1
    || evidence.beforeImage.id !== expense.id || canonicalJson(withoutAcceptedAllocation(evidence.beforeImage)) !== canonicalJson(withoutAcceptedAllocation(expense))) {
    throw new Error('Allocation entry requires a verified restoration.');
  }
  const saved = await readAllocationRevision(pointer, content);
  // While clients still recompute, refuse an Undo when they would see a
  // different liability. Record the proven vector verbatim for safe restores.
  if (saved.status !== 'recorded' || !(authoritative ? matchesRecordedInputs(saved.record, expense, trip) : matchesAcceptedAllocation(saved.record, expense, trip))) {
    throw new Error('Restoring the expense would change its accepted allocation.');
  }
  const revision = tombstone.revision + 1;
  return encodeRevision(trip.id, expense.id, revision, JSON.stringify({
    ...saved.record, revision, restoration: {
      actorId: provenance.actorId, recordedAt: provenance.recordedAt,
      operationCommit: provenance.calculationCommit, sourceTripRevision: provenance.sourceTripRevision,
      restoredFromRevision: pointer.revision, restoredFromSha256: pointer.sha256,
    },
  }));
}

/** Build sidecar changes from a validated, server-owned trip and its CAS
 * preimage. Called only in the opt-in recording stage. Historical rows without
 * snapshots stay empty during a non-financial edit.
 */
export async function planAllocationDualWrite(previous: Trip | null, next: Trip, latest: ReadonlyMap<string, AllocationRevisionRow>,
  provenance: SaveProvenance, trustedRestores: ReadonlyMap<string, RestoreEvidence> = new Map(), authoritative = false): Promise<AllocationRevisionRow[]> {
  if (previous && previous.id !== next.id) throw new Error('Allocation trip identity changed.');
  const oldEntries = new Map(previous?.expenses.map(expense => [expense.id, expense]));
  const newIds = new Set(next.expenses.map(expense => expense.id));
  const rows: AllocationRevisionRow[] = [];
  const rosterChanged = !!previous && JSON.stringify(roster(previous)) !== JSON.stringify(roster(next));
  for (const expense of next.expenses) {
    const old = oldEntries.get(expense.id);
    const recorded = latest.get(expense.id);
    if (recorded && (recorded.tripId !== next.id || recorded.expenseId !== expense.id)) {
      throw new Error('Allocation entry requires a verified restoration.');
    }
    if (!old && recorded && recorded.content === null) {
      const evidence = trustedRestores.get(expense.id);
      if (!evidence) throw new Error('Allocation entry requires a verified restoration.');
      rows.push(await restoredRevision(expense, next, recorded, evidence, provenance, authoritative));
      continue;
    }
    if (recorded) {
      if (!old || !previous) throw new Error('Allocation entry requires a verified restoration.');
      await requireAcceptedRevision(recorded, old, previous, authoritative);
    }
    const currentIntent = intent(expense);
    if (old && previous?.currency === next.currency && comparableIntent(intent(old)) === comparableIntent(currentIntent)) {
      if ((rosterChanged || JSON.stringify(intent(old)) !== JSON.stringify(currentIntent))
        && nonzeroShares(expenseVector(old, previous)) !== nonzeroShares(expenseVector(expense, next))) {
        throw new Error('Equivalent inputs would change an accepted allocation.');
      }
      continue;
    }
    rows.push(await newRevision(expense, next, (recorded?.revision ?? 0) + 1, provenance));
  }
  if (previous) for (const [id, old] of oldEntries) {
    const recorded = latest.get(id);
    if (newIds.has(id) || !recorded) continue;
    await requireAcceptedRevision(recorded, old, previous, authoritative);
    rows.push({ tripId: next.id, expenseId: id, revision: recorded.revision + 1, content: null, sha256: null });
  }
  return rows;
}

/** Place these statements consecutively immediately after the one-row trip CAS
 * in the same D1 batch. The first observes the CAS via changes(), even if its
 * triggers ran. Each later statement requires the preceding chunk's full
 * count. An insert failure aborts the batch, including all earlier chunks.
 */
export function allocationAppendsAfterTripCas(database: D1Database, rows: readonly AllocationRevisionRow[]): D1PreparedStatement[] {
  const encoder = new TextEncoder();
  const statements: D1PreparedStatement[] = [];
  let chunk: string[] = [], chunkBytes = 2, requiredChanges = 1;
  const append = () => {
    statements.push(database.prepare(`
      INSERT INTO allocation_revision_events (trip_id, expense_id, revision, sha256, content)
      SELECT json_extract(value, '$.tripId'), json_extract(value, '$.expenseId'),
        json_extract(value, '$.revision'), json_extract(value, '$.sha256'), json_extract(value, '$.content')
      FROM json_each(?) WHERE changes() = ?
    `).bind(`[${chunk.join(',')}]`, requiredChanges));
    requiredChanges = chunk.length;
    chunk = [];
    chunkBytes = 2;
  };
  for (const row of rows) {
    const json = JSON.stringify(row);
    const bytes = encoder.encode(json).byteLength;
    if (bytes + 2 > MAX_APPEND_BIND_BYTES) throw new Error('Allocation revision exceeds the storage value limit.');
    if (chunkBytes + bytes + (chunk.length ? 1 : 0) > MAX_APPEND_BIND_BYTES) append();
    chunkBytes += bytes + (chunk.length ? 1 : 0);
    chunk.push(json);
  }
  if (chunk.length) append();
  return statements;
}

// The preimage is pinned by the ledger CAS. Only request IDs in this write,
// including removals. Unrelated old tombstones must not grow the read forever.
export async function allocationStatements(database: D1Database, previous: Trip | null, next: Trip,
  history: Trip | undefined, provenance: SaveProvenance, authoritative = false) {
  const ids = new Set([...previous?.expenses ?? [], ...next.expenses].map(entry => entry.id));
  if (!ids.size) return [];
  const { results } = await database.prepare(`
    SELECT e.trip_id AS tripId, e.expense_id AS expenseId, e.revision, e.sha256, e.content
    FROM latest_allocation_revision e
    WHERE e.trip_id=? AND e.expense_id IN (SELECT value FROM json_each(?))
  `).bind(next.id, JSON.stringify([...ids])).all<AllocationRevisionRow>();
  const latest = new Map(results.map(row => [row.expenseId, row]));
  const restores = new Map<string, RestoreEvidence>();
  for (const row of results) {
    if (row.content !== null) continue;
    // Only the store adds verified delete before-images to validation history.
    const beforeImage = history?.expenses.find(entry => entry.id === row.expenseId);
    if (!beforeImage || previous?.expenses.some(entry => entry.id === row.expenseId)) continue;
    const original = await database.prepare(`
      SELECT trip_id AS tripId, expense_id AS expenseId, revision, sha256, content
      FROM allocation_revision_events WHERE trip_id=? AND expense_id=? AND revision=? AND content IS NOT NULL
    `).bind(next.id, row.expenseId, row.revision - 1).first<RevisionRow>();
    if (original) restores.set(row.expenseId, { beforeImage, original });
  }
  return allocationAppendsAfterTripCas(database, await planAllocationDualWrite(previous, next, latest, provenance, restores, authoritative));
}

// Pin the trip row and active revisions to one storage snapshot.
export async function verifyTripAllocations(database: D1Database, trip: Trip, revision: number, complete: boolean, authoritative = false) {
  const [current, events] = await database.batch([
    database.prepare('SELECT revision FROM trips WHERE id=?').bind(trip.id),
    database.prepare(`SELECT trip_id AS tripId, expense_id AS expenseId, revision, sha256, content
      FROM latest_allocation_revision WHERE trip_id=? AND
      (content IS NOT NULL OR expense_id IN (SELECT value FROM json_each(?)))`)
      .bind(trip.id, JSON.stringify(trip.expenses.map(entry => entry.id))),
  ]);
  if ((current.results[0] as { revision: number } | undefined)?.revision !== revision) throw new Error('CONFLICT');
  await verifyAllocationRows(trip, events.results as AllocationRevisionRow[], complete, authoritative);
}

export async function verifyAllocationRows(trip: Trip, rows: readonly AllocationRevisionRow[], complete: boolean, authoritative: boolean) {
  const verified = new Map<string, AllocationRevision>();
  const remaining = new Map(trip.expenses.map(entry => [entry.id, entry]));
  if (remaining.size !== trip.expenses.length) throw new Error('Duplicate allocation identity.');
  for (const row of rows) {
    const entry = remaining.get(row.expenseId);
    if (!entry) throw new Error('Unmatched allocation revision.');
    const record = await requireAcceptedRevision(row, entry, trip, authoritative);
    if (authoritative) entry.acceptedAllocation = project(record);
    verified.set(entry.id, record);
    remaining.delete(row.expenseId);
  }
  if (complete && remaining.size) throw new Error('Missing allocation revision.');
  return verified;
}
