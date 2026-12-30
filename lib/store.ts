import { currencyAmountLimit } from './currency-policy';
import { withoutAcceptedAllocation, withoutAcceptedAllocations } from './accepted-allocation';
import { sitePolicy } from './site-access';
import { billReceiptCurrencyChange } from './bills';
import { correctionFields, withCorrection } from './calculation-consent';
import { canonicalJson as canonical } from './data-utils';
import { env } from 'cloudflare:workers';
import { ZodError } from 'zod';
import { isBill, financialValue, LedgerValidationError, total, parseLedgerStructure, decodeStoredTrip, validateLedger, type Ledger, type Expense, type Draft, type Payment, type ReceiptMessage, type Trip } from './model';
import type { LedgerFreshness } from './ledger-freshness';
import { activityNotification, notifyMembers } from './notifications';
import { AuthError, resolveIdentity, readAuthContext, identityWriteAuthorization, requestWriteAuthorizationSql, requestWriteAuthorized, type RequestWriteAuthorization } from './auth';
import { ReceiptLifecycleError } from './receipt-lifecycle';
import { sharedSnapshot } from './history-privacy';
import { activityStatements, type ActivityEntity, type ActivitySource, type ActivityChange, type ActivityEvent } from './audit';
import { assertReceiptActivityVersion, receiptActivityScope, resolveReceiptActivityFamily, validateReceiptActivityScope, ReceiptScopeChangedError, ReceiptScopeSizeError, type ReceiptActivityScope } from './activity-scope';
export { activityStatements, type ActivityEntity, type ActivitySource, type ActivityChange, type ActivityEvent } from './audit';
import { receiptMemorySchema, type ReceiptMemory } from './receipt-context';
import { receiptAliasIdentity, ReceiptMemoryOwnershipError, validateReceiptMemoryOwnership } from './receipt-memory-ownership';
import { OPEN_TRIP_IDS, openTripBindings, TripLifecycleError } from './trip-lifecycle';
import { hasPaymentDetails, paymentDetailsLeftByTraveller, payToProblem, type PayToEndorsement, type PayToSource } from './payment-links';
import { holdsOperation, isOperationFence, operationAuthorized, operationCommitSql, type OperationFence } from './receipt-operations';

import { RequestError } from './request-body';
import { FINANCIAL_FORMAT, reviewedFinancialFormat, wideFinancialFormat, FINANCIAL_FORMAT_REFUSAL, FINANCIAL_FORMAT_REQUIRED_HEADER, FINANCIAL_FORMAT_STATUS } from './financial-format';
import { validationIssues } from './bounded-validation';
export { RequestError, readBoundedBody } from './request-body';

/** R12: this reading no longer owns its operation, so its result was not saved. */
export class OperationSupersededError extends RequestError {
  constructor() { super('Another reading of this receipt took over. Refresh to see its result.', 409); }
}
/** R07: the person's sign-in that authorized this reading ended, so its result was not saved. */
export class OperationUnauthorizedError extends RequestError {
  constructor() { super('Your sign-in changed before this reading finished, so nothing was saved. Open the receipt and read it again.', 409); }
}

class FinancialBuildMismatch extends RequestError {
  constructor(readonly required: string) {
    super(FINANCIAL_FORMAT_REFUSAL, FINANCIAL_FORMAT_STATUS);
  }
}

// Independent of any declaration in the request. A stale worker must not
// authorise a write just because the client also uses its older format.
export function financialBuildError() {
  const settings = env as unknown as Record<string, unknown>;
  const required = settings.TRIPTAB_REQUIRED_FINANCIAL_FORMAT;
  if (wideFinancialFormat && (settings.TRIPTAB_ALLOCATION_READ_CHECK !== 'authoritative'
    || typeof settings.TRIPTAB_ALLOCATION_RECORDING_COMMIT !== 'string'
    || !/^[a-f0-9]{40}$/.test(settings.TRIPTAB_ALLOCATION_RECORDING_COMMIT))) {
    return new RequestError('Financial services are paused.', 503);
  }
  if (required === String(FINANCIAL_FORMAT) || (required === undefined && !reviewedFinancialFormat)) return null;
  if (required === undefined) return new RequestError('Financial services are paused.', 503);
  if (typeof required !== 'string' || !/^[1-9]\d{0,3}$/.test(required)) return new RequestError('Financial services are paused.', 503);
  return new FinancialBuildMismatch(required);
}

function checkFinancialBuild() {
  const error = financialBuildError();
  if (error) throw error;
}

export async function owner(request: Request) {
  checkFinancialBuild();
  return (await resolveIdentity(request, { ...sitePolicy, allowSession: true }, db())).id;
}

export function receiptKey(user: string, id: string) {
  return `${encodeURIComponent(user)}/${id}`;
}

export function db() {
  const e = env as unknown as { DB: D1Database };
  if (!e.DB) throw new Error('Storage unavailable');
  return e.DB;
}

export function bucket() {
  const e = env as unknown as { RECEIPTS: R2Bucket };
  if (!e.RECEIPTS) throw new Error('Receipt storage unavailable');
  return e.RECEIPTS;
}

type ProfileRow = { id: string; email: string; display_name: string; created_at: string };
export type Profile = { id: string; email: string; displayName: string; createdAt: string; authMethod: 'password' | 'chatgpt'; hasPassword: boolean; chatgptConnected: boolean; chatgptAvailable: boolean; emailVerified: boolean; mailboxConfirmed?: boolean; uiLanguage?: "en"|"es"|"fr"|"de" };
type StoredTrip = { id: string; owner: string; data: string };

type MembershipRow = { trip_id: string; user_id: string; member_id: string; email: string | null };

// Both History and restoration use the same immutable evidence. Ledger commits
// increment sync_state once, even if audit rows span multiple insert statements.
// Look outside the requested page and support older same-ID saves without a source.
const pairedExpenseSql = `x.trip_id=e.trip_id AND x.entity_type='expense'
  AND x.revision=e.revision AND x.actor_id=e.actor_id AND x.source=e.source
  AND (json_extract(e.before_data,'$.expenseId') IS NULL OR json_extract(e.before_data,'$.expenseId')=x.entity_id)`;
// Separate probes allow SQLite to use the source-draft and entity indexes.
const draftConsumedSql = `CASE WHEN e.entity_type='draft' AND e.action='delete' THEN EXISTS (
  SELECT 1 FROM activity_events x WHERE ${pairedExpenseSql}
    AND x.action IN ('create','update') AND json_extract(x.after_data,'$.sourceDraftId')=e.entity_id
  UNION ALL
  SELECT 1 FROM activity_events x WHERE ${pairedExpenseSql}
    AND x.action='create' AND x.entity_id=e.entity_id AND json_extract(x.after_data,'$.sourceDraftId') IS NULL
) END`;

type ActivityRow = {
  draft_consumed: number | null;
  sequence: number; id: string; trip_id: string; actor_id: string; actor_name: string;
  created_at: string; entity_type: ActivityEntity; entity_id: string;
  action: ActivityChange['action']; before_data: string | null; after_data: string | null;
  revision: number; source: ActivitySource;
};

function tripMetadata(trip: Trip): Record<string, unknown> {
  const metadata: Record<string, unknown> = { ...trip };
  for (const key of ['members', 'expenses', 'payments', 'drafts']) delete metadata[key];
  // Record every collection's placement, including order-only edits. Member
  // order also affects deterministic remainder pennies.
  return { ...metadata,
    memberOrder: trip.members.map(member => member.id),
    expenseOrder: trip.expenses.map(expense => expense.id),
    paymentOrder: trip.payments.map(payment => payment.id),
    draftOrder: trip.drafts.map(draft => draft.id),
  };
}

/** Legacy assistant attribution is a display repair, not a participant edit. */
function meaningfulEntry(entry: Record<string, unknown> | undefined) {
  if (!entry || !Array.isArray(entry.conversation)) return entry;
  return clearAssistantAuthors({ ...entry, conversation: entry.conversation.map(message => ({ ...message })) });
}

function tripChanges(previous: Trip | undefined, next: Trip): ActivityChange[] {
  const changes: ActivityChange[] = [];
  const before = previous ? tripMetadata(previous) : null;
  const after = tripMetadata(next);
  const comparedBefore = before && { ...before }, comparedAfter = { ...after };
  if (comparedBefore) for (const key of ['expenseOrder', 'paymentOrder', 'draftOrder']) {
    const oldOrder = comparedBefore[key] as string[], newOrder = comparedAfter[key] as string[];
    const oldIds = new Set(oldOrder), newIds = new Set(newOrder);
    if (canonical(oldOrder.filter(id => newIds.has(id))) === canonical(newOrder.filter(id => oldIds.has(id)))) {
      // Entry create/delete events explain insertion/removal. Keep true relative
      // reorders, and all member placement changes that can affect remainder pennies.
      delete comparedBefore[key]; delete comparedAfter[key];
    }
  }
  if (canonical(comparedBefore) !== canonical(comparedAfter)) changes.push({ tripId: next.id, entityType: 'trip', entityId: next.id, action: before ? 'update' : 'create', before, after });
  for (const [entityType, oldEntries, entries] of [
    ['member', previous?.members || [], next.members],
    ['expense', previous?.expenses || [], next.expenses],
    ['payment', previous?.payments || [], next.payments],
    ['draft', previous?.drafts || [], next.drafts],
  ] as const) {
    const old = new Map(oldEntries.map(entry => [entry.id, entry]));
    const current = new Map(entries.map(entry => [entry.id, entry]));
    for (const entry of entries) {
      const prior = old.get(entry.id) as Record<string, unknown> | undefined;
      if (canonical(meaningfulEntry(prior) ?? null) !== canonical(meaningfulEntry(entry))) changes.push({ tripId: next.id, entityType, entityId: entry.id, action: prior ? 'update' : 'create', before: prior ?? null, after: entry });
    }
    for (const entry of oldEntries) {
      if (!current.has(entry.id)) changes.push({ tripId: next.id, entityType, entityId: entry.id, action: 'delete', before: entry, after: null });
    }
  }
  return changes;
}

export const MAX_ACTIVITY_BYTES = 4 * 1024 * 1024;

/** Assistant identity comes from its role; historical human stamps were erroneous. */
function clearAssistantAuthors<Entry extends object>(entry: Entry): Entry {
  const conversation = (entry as { conversation?: unknown }).conversation;
  if (Array.isArray(conversation)) for (const message of conversation) {
    if (message && typeof message === 'object' && message.role === 'assistant') {
      delete message.authorMemberId; delete message.authorName;
    }
  }
  return entry;
}

export async function readActivity(user: string, tripId: string, options: { before?: number; limit?: number } & ReceiptActivityScope = {}): Promise<{ events: ActivityEvent[]; nextCursor: number | null }> {
  // Link changes during bounded discovery restart from the new transaction,
  // rather than returning a mixed family or a misleading empty page.
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await readActivityPage(user, tripId, options); }
    catch (error) {
      if (error instanceof ReceiptScopeSizeError) throw new RequestError('This receipt has too many history links to load safely.', 413);
      if (!(error instanceof ReceiptScopeChangedError)) throw error;
      if (!await tripAccess(user, tripId)) throw new RequestError('Your access to this trip changed. Refresh before viewing its history.', 403);
      if (attempt === 2) throw new RequestError('This receipt history changed while loading. Refresh to try again.', 409);
    }
  }
  throw new RequestError('This receipt history changed while loading. Refresh to try again.', 409);
}

async function readActivityPage(user: string, tripId: string, options: { before?: number; limit?: number } & ReceiptActivityScope): Promise<{ events: ActivityEvent[]; nextCursor: number | null }> {
  if (!tripId || tripId.length > 100) throw new RequestError('Choose a valid trip.');
  const limit = options.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new RequestError('Choose an activity page size between 1 and 50.');
  if (options.before !== undefined && (!Number.isSafeInteger(options.before) || options.before < 1)) throw new RequestError('Choose a valid activity cursor.');
  try { validateReceiptActivityScope(tripId, options); }
  catch { throw new RequestError('Choose a valid receipt history.'); }
  if (!await tripAccess(user, tripId)) throw new RequestError('You do not have access to this trip.', 403);
  const family = await resolveReceiptActivityFamily(db(), tripId, options);
  const scope = receiptActivityScope(tripId, options, family);
  // Select only identifiers and encoded lengths first. Particularly large
  // immutable snapshots must not materialize as an unbounded activity page.
  const candidates = await db().prepare(`
    ${scope.prefix}
    SELECT e.id, e.sequence,
      length(CAST(json_object('id', e.id, 'sequence', e.sequence, 'tripId', e.trip_id,
        'actorId', e.actor_id, 'actorName', e.actor_name, 'createdAt', e.created_at,
        'entityType', e.entity_type, 'entityId', e.entity_id, 'action', e.action,
        'before', NULL, 'after', NULL, 'revision', e.revision, 'source', e.source) AS BLOB)) AS metadataBytes,
      length(CAST(json_object('id', e.id, 'sequence', e.sequence, 'tripId', e.trip_id,
        'actorId', e.actor_id, 'actorName', e.actor_name, 'createdAt', e.created_at,
        'entityType', e.entity_type, 'entityId', e.entity_id, 'action', e.action,
        'before', NULL, 'after', NULL, 'revision', e.revision, 'source', e.source) AS BLOB))
      + length(CAST(COALESCE(e.before_data, '') AS BLOB))
      + length(CAST(COALESCE(e.after_data, '') AS BLOB)) AS bytes
    FROM activity_events e JOIN trips t ON t.id = e.trip_id
    WHERE e.trip_id = ? AND e.sequence < ?
      AND ${scope.condition}
      AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
    ORDER BY e.sequence DESC LIMIT ?
  `).bind(...scope.bindings, tripId, options.before ?? Number.MAX_SAFE_INTEGER, user, user, limit + 1).all<{ id: string; sequence: number; bytes: number; metadataBytes: number }>();
  if (family) {
    if (!await tripAccess(user, tripId)) throw new RequestError('Your access to this trip changed. Refresh before viewing its history.', 403);
    await assertReceiptActivityVersion(db(), tripId, family.version);
  }
  const selected: { id: string; sequence: number; omit: boolean }[] = [];
  let bytes = 128; // Envelope, commas and the bounded sequence cursor.
  for (const candidate of candidates.results.slice(0, limit)) {
    const omit = candidate.bytes + 128 > MAX_ACTIVITY_BYTES;
    const size = omit ? candidate.metadataBytes + 512 : candidate.bytes;
    if (bytes + size + 1 > MAX_ACTIVITY_BYTES) break;
    selected.push({ ...candidate, omit });
    bytes += size + 1;
  }
  if (!selected.length) {
    if (candidates.results.length) throw new RequestError('This history entry metadata is too large to load safely.', 413);
    return { events: [], nextCursor: null };
  }
  // Recheck access while fetching only the chosen immutable IDs, so membership
  // loss between metadata and snapshot reads cannot expose history or cursors.
  const completeIds = selected.filter(event => !event.omit).map(event => event.id);
  const omittedIds = selected.filter(event => event.omit).map(event => event.id);
  const rows = completeIds.length ? await db().prepare(`
    SELECT e.sequence, e.id, e.trip_id, e.actor_id, e.actor_name, e.created_at,
      e.entity_type, e.entity_id, e.action, e.revision, e.source,
      ${draftConsumedSql} AS draft_consumed,
      ${sharedSnapshot('before_data')} AS before_data, ${sharedSnapshot('after_data')} AS after_data
    FROM activity_events e JOIN trips t ON t.id = e.trip_id
    WHERE e.trip_id = ? AND e.id IN (SELECT value FROM json_each(?))
      ${family ? 'AND t.receipt_link_version = ?' : ''}
      AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
    ORDER BY e.sequence DESC
  `).bind(tripId, JSON.stringify(completeIds), ...(family ? [family.version] : []), user, user).all<ActivityRow>() : { results: [] as ActivityRow[] };
  if (omittedIds.length) {
    const metadata = await db().prepare(`
      SELECT e.id, e.sequence, e.trip_id, e.actor_id, e.actor_name, e.created_at,
        e.entity_type, e.entity_id, e.action, NULL AS before_data, NULL AS after_data, e.revision, e.source, ${draftConsumedSql} AS draft_consumed
      FROM activity_events e JOIN trips t ON t.id = e.trip_id
      WHERE e.trip_id = ? AND e.id IN (SELECT value FROM json_each(?))
        ${family ? 'AND t.receipt_link_version = ?' : ''}
        AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
      ORDER BY e.sequence DESC
    `).bind(tripId, JSON.stringify(omittedIds), ...(family ? [family.version] : []), user, user).all<ActivityRow>();
    rows.results.push(...metadata.results);
    rows.results.sort((left, right) => right.sequence - left.sequence);
  }
  if (family) await assertReceiptActivityVersion(db(), tripId, family.version);
  if (rows.results.length !== selected.length) throw new RequestError('Your access to this trip changed. Refresh before viewing its history.', 403);
  const summary = (event: ActivityEvent): ActivityEvent => ({ ...event, before: null, after: null, snapshotOmitted: true,
    snapshotDownload: `/api/activity-entry?${new URLSearchParams({ tripId, eventId: event.id })}` });
  let responseBytes = 128;
  const result = {
    // Audit evidence is immutable. Role-first UI labels handle legacy mistaken
    // assistant attribution without rewriting either historical snapshot.
    events: rows.results.map(row => {
      let event: ActivityEvent = { id: row.id, sequence: row.sequence, tripId: row.trip_id, actorId: row.actor_id, actorName: row.actor_name, createdAt: row.created_at, entityType: row.entity_type, entityId: row.entity_id, action: row.action, before: row.before_data ? JSON.parse(row.before_data) : null, after: row.after_data ? JSON.parse(row.after_data) : null, revision: row.revision, source: row.source };
      if (row.draft_consumed) event.draftConsumed = true;
      if (omittedIds.includes(event.id) || responseBytes + new TextEncoder().encode(JSON.stringify(event)).byteLength + 1 > MAX_ACTIVITY_BYTES) event = summary(event);
      responseBytes += new TextEncoder().encode(JSON.stringify(event)).byteLength + 1;
      return event;
    }),
    nextCursor: candidates.results.length > selected.length ? selected[selected.length - 1].sequence : null,
  };
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength > MAX_ACTIVITY_BYTES) {
    throw new RequestError('This history entry is too large to load as a page.', 413);
  }
  return result;
}

export async function ensureProfile(request: Request, options: { allowSession?: boolean } = { allowSession: true }): Promise<Profile> {
  checkFinancialBuild();
  const { state, identity } = await readAuthContext(request, db(), { ...options, ...sitePolicy, requireIdentityEmail: true });
  if (!state.authenticated || !state.profile) throw new Error('UNAUTHORIZED');
  // Identity, profile and access flags come from one coherent indexed read.
  // Multi-step bootstrap still rechecks the snapshot after its guarded write.
  if (!identity || identity.id !== state.profile.id) throw new Error('UNAUTHORIZED');
  const profile = state.profile;
  const result: Profile = { id: profile.id, email: profile.email, displayName: profile.displayName, createdAt: profile.createdAt,
    authMethod: identity.kind === 'session' ? 'password' : 'chatgpt', hasPassword: state.hasPassword,
    chatgptConnected: state.chatgptLinked, chatgptAvailable: state.chatgptAvailable,
    emailVerified: state.emailVerified, mailboxConfirmed: !!profile.mailboxConfirmed, uiLanguage:profile.uiLanguage };
  profileWriteAuthorizations.set(result, identityWriteAuthorization(identity));
  return result;
}

const profileWriteAuthorizations = new WeakMap<Profile, RequestWriteAuthorization>();
/** Kept outside the public profile so token hashes never enter API responses. */
export function profileWriteAuthorization(profile: Profile): RequestWriteAuthorization {
  const authorization = profileWriteAuthorizations.get(profile);
  if (!authorization) throw new Error('UNAUTHORIZED');
  return authorization;
}

type LedgerSnapshot = { data: Ledger; revision: number; revisions: Record<string, number>; freshness: LedgerFreshness };
/** The exact visible snapshot, without parsing or rewriting historical data. */
function visibleStoredTrip(row: StoredTrip, links?: ReadonlyMap<string, MembershipRow>): Trip {
  const trip = { ...JSON.parse(row.data), ownerId: row.owner } as Trip;
  for (const member of trip.members) {
    const link = links?.get(member.id);
    if (link) { member.userId = link.user_id; member.email = link.email || member.email; }
  }
  for (const entry of [...trip.expenses, ...trip.drafts]) clearAssistantAuthors(entry);
  return trip;
}

export function allocationReadMode() {
  const mode = (env as unknown as Record<string, unknown>).TRIPTAB_ALLOCATION_READ_CHECK;
  if (mode !== undefined && mode !== 'recorded' && mode !== 'complete' && !(mode === 'authoritative' && reviewedFinancialFormat)) throw new Error('Invalid allocation read configuration.');
  return mode;
}

export async function checkAllocationRead(trip: Trip, revision: number) {
  const mode = allocationReadMode();
  if (trip.allocationAuthority && mode !== 'authoritative') throw new RequestError('This holiday requires its recorded shares.', 503);
  if (!mode) return;
  const { verifyTripAllocations } = await import('./allocation-dual-write');
  try {
    await verifyTripAllocations(db(), trip, revision, mode !== 'recorded', mode === 'authoritative');
  } catch (error) {
    if (error instanceof Error && error.message === 'CONFLICT') throw error;
    throw new RequestError('The saved shares could not be verified. This holiday needs review.', 503);
  }
}

/** Body, revision and optional freshness metadata from the same D1 transaction. */
export async function readLedgerSnapshot(id: string): Promise<LedgerSnapshot>;
export async function readLedgerSnapshot(id: string, options: { includeFreshness: false }): Promise<{ data: Ledger; revision: number; revisions: Record<string, number> }>;
export async function readLedgerSnapshot(id: string, options: { includeFreshness?: boolean } = {}) {
  checkFinancialBuild();
  // Drive these reads from the indexed owner/member ID sets rather than scanning
  // every trip (or every membership) in the database. Archived holidays stay
  // accessible but are not part of the editable ledger or its 50-holiday limit.
  const visibleIds = OPEN_TRIP_IDS;
  const results = await db().batch([
    db().prepare(`SELECT t.id, t.owner, t.data, t.revision AS tripRevision${options.includeFreshness === false ? '' : `, t.receipt_link_version AS dataVersion,
      COALESCE((SELECT e.sequence FROM activity_events e WHERE e.trip_id = t.id ORDER BY e.sequence DESC LIMIT 1), 0) AS latest`}
      FROM trips t WHERE t.id IN (${visibleIds}) ORDER BY t.id`).bind(...openTripBindings(id)),
    db().prepare('SELECT COALESCE((SELECT revision FROM sync_state WHERE id = 1), 0) AS revision'),
    db().prepare(`SELECT m.trip_id, m.user_id, m.member_id, p.email FROM memberships m JOIN trips t ON t.id = m.trip_id
      LEFT JOIN profiles p ON p.id = m.user_id WHERE m.trip_id IN (${visibleIds})
      ORDER BY m.trip_id, m.member_id, m.user_id`).bind(...openTripBindings(id)),
  ]);
  const links = results[2].results as MembershipRow[];
  const linksByTrip = new Map<string, Map<string, MembershipRow>>();
  for (const link of links) {
    const members = linksByTrip.get(link.trip_id) || new Map<string, MembershipRow>();
    members.set(link.member_id, link); linksByTrip.set(link.trip_id, members);
  }
  const rows = results[0].results as (StoredTrip & { latest: number; dataVersion: number; tripRevision: number })[];
  const trips = rows.map(row => visibleStoredTrip(row, linksByTrip.get(row.id)));
  const revision = (results[1].results as { revision: number }[])[0]?.revision || 0;
  // F-16: each trip's own revision, so a client can save one trip without
  // conflicting with other people's changes to other trips.
  const revisions = Object.fromEntries(rows.map(row => [row.id, Number(row.tripRevision) || 0]));
  for (const [index, trip] of trips.entries()) await checkAllocationRead(trip, rows[index].tripRevision);
  const result = { data: { trips }, revision, revisions };
  return options.includeFreshness === false ? result : { ...result,
    freshness: { versions: rows.map(row => ({ id: row.id, latest: row.latest, dataVersion: row.dataVersion })), links } };
}

export async function readLedger(id: string): Promise<{ data: Ledger; revision: number; revisions: Record<string, number> }> {
  const { data, revision, revisions } = await readLedgerSnapshot(id, { includeFreshness: false });
  return { data, revision, revisions };
}

export async function tripAccess(user: string, tripId: string): Promise<boolean> {
  const row = await db().prepare('SELECT 1 AS allowed FROM trips t WHERE t.id = ? AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))').bind(tripId, user, user).first();
  return !!row;
}

/** Read-only, paged source for discrepancy inspection, including archived trips.
 * SQL restricts every row before its financial JSON is decoded. */
export async function readReceiptAuditTrips(user: string, options: { after?: string; tripId?: string; limit?: number } = {}) {
  const limit = options.limit ?? 25;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50 || [options.after, options.tripId].some(value => value !== undefined && (!value || value.length > 100))) throw new RequestError('Choose a valid receipt audit page.');
  if (options.tripId && !await tripAccess(user, options.tripId)) throw new RequestError('Receipt audit not found.', 404);
  const result = await db().prepare(`SELECT t.id, t.data, t.revision FROM trips t WHERE t.id > ?
    AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
    AND (? IS NULL OR t.id = ?) ORDER BY t.id LIMIT ?`)
    .bind(options.after ?? '', user, user, options.tripId ?? null, options.tripId ?? null, limit + 1).all<{ id: string; data: string; revision: number }>();
  const rows = result.results.slice(0, limit);
  return { trips: await Promise.all(rows.map(async row => {
    const trip = decodeStoredTrip(row.data);
    await checkAllocationRead(trip, row.revision);
    return trip;
  })),
    nextCursor: result.results.length > limit ? rows.at(-1)!.id : null };
}

export async function receiptAccess(user: string, id: string): Promise<{ owner: string; tripId: string } | null> {
  const row = await db().prepare("SELECT r.owner, r.trip_id FROM receipts r JOIN trips t ON t.id = r.trip_id WHERE r.id = ? AND r.state = 'active' AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))").bind(id, user, user).first<{ owner: string; trip_id: string }>();
  return row ? { owner: row.owner, tripId: row.trip_id } : null;
}

function receiptMessageBody(message: ReceiptMessage) {
  return { role: message.role, text: message.text, createdAt: message.createdAt, replyTo: message.replyTo, itemId: message.itemId };
}

/** Saved IDs identify immutable words and authors, including draft/expense copies. */
async function stampReceiptAuthors(trip: Trip, previous: Trip | undefined, actorMemberId: string | undefined, actorName: string) {
  const known = new Map<string, ReceiptMessage[]>();
  for (const entry of [...(previous?.expenses || []), ...(previous?.drafts || [])]) {
    for (const message of entry.conversation || []) known.set(message.id, [...(known.get(message.id) || []), message]);
  }
  const unfamiliar = [...new Set([...trip.expenses, ...trip.drafts].flatMap(entry => (entry.conversation || [])
    .filter(message => !known.has(message.id))
    .map(message => message.id)))];
  if (previous && unfamiliar.length) {
    if (unfamiliar.length > 100) throw new RequestError('Add or restore no more than 100 receipt messages at a time. Save one receipt at a time.');
    // Indexed same-trip IDs distinguish genuinely new messages from restoration.
    // Timestamps and caller-supplied author claims never bypass this lookup.
    const history = await db().prepare(`
      SELECT message_data AS message FROM receipt_messages
      WHERE trip_id = ? AND message_id IN (SELECT value FROM json_each(?)) LIMIT 100
    `).bind(trip.id, JSON.stringify(unfamiliar)).all<{ message: string }>();
    for (const row of history.results) {
      const message = JSON.parse(row.message) as ReceiptMessage;
      known.set(message.id, [message]);
    }
  }
  let added = false;
  for (const entry of [...trip.expenses, ...trip.drafts]) for (const message of entry.conversation || []) {
    const saved = known.get(message.id);
    if (saved) {
      const original = saved.find(candidate => canonical(receiptMessageBody(candidate)) === canonical(receiptMessageBody(message)));
      if (!original) throw new RequestError('Saved receipt messages cannot be edited. Add a new message instead.');
      if (message.role === 'assistant' || original.authorMemberId === undefined) delete message.authorMemberId;
      else message.authorMemberId = original.authorMemberId;
      if (message.role === 'assistant' || original.authorName === undefined) delete message.authorName;
      else message.authorName = original.authorName;
    } else {
      added = true;
      if (message.role === 'assistant' || actorMemberId === undefined) delete message.authorMemberId;
      else message.authorMemberId = actorMemberId;
      if (message.role === 'assistant') delete message.authorName;
      else message.authorName = actorName;
      known.set(message.id, [{ ...message }]);
    }
  }
  return added;
}

export const MAX_LEDGER_CONTENT_BYTES = 1_500_000;
export const MAX_STORED_LEDGER_BYTES = 1_900_000;
export const MAX_STORED_TRIP_BYTES = 1_900_000;
const jsonBytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;

/** Count editable content; trusted ownership, speakers and rule versions have reserved space. */
export function ledgerContentBytes(ledger: Ledger): number {
  const receiptContent = <Entry extends Trip['expenses'][number] | Trip['drafts'][number]>(entry: Entry): Entry => {
    const content = { ...entry };
    delete content.adjustmentAllocation;
    if (content.conversation) content.conversation = content.conversation.map(message => {
      const contentMessage = { ...message };
      delete contentMessage.authorMemberId; delete contentMessage.authorName;
      return contentMessage;
    });
    return content;
  };
  return jsonBytes({ trips: ledger.trips.map(trip => {
    const content = { ...trip };
    delete content.ownerId;
    content.members = content.members.map(member => {
      const contentMember = { ...member };
      delete contentMember.userId; delete contentMember.email; delete contentMember.payToSource; delete contentMember.payToEndorsement;
      return contentMember;
    });
    content.expenses = content.expenses.map(receiptContent);
    content.drafts = content.drafts.map(receiptContent);
    return content;
  }) });
}

function checkLedgerSize(ledger: Ledger) {
  if (ledgerContentBytes(ledger) > MAX_LEDGER_CONTENT_BYTES) {
    throw new RequestError('Your ledger has too much receipt or payment content. Remove some entries before saving.', 413);
  }
  // Bound the entire normalized ledger and every stored JSON value below D1's
  // 2 MB cell/binding limit. Server metadata never bypasses this hard ceiling.
  if (ledger.trips.some(trip => jsonBytes(trip) > MAX_STORED_TRIP_BYTES) || jsonBytes(ledger) > MAX_STORED_LEDGER_BYTES) {
    throw new RequestError('Your ledger has exhausted its storage space for receipt metadata. Remove some entries before saving.', 413);
  }
}

/** A proposal may carry saved aliases from its posted target and vice versa. */
function mergedReceiptMemory(entries: { memory?: ReceiptMemory }[], corrections: { memory?: ReceiptMemory }[]): ReceiptMemory | undefined {
  if (!entries.some(entry => entry.memory)) return undefined;
  const corrected = new Map<string, Set<string>>();
  for (const entry of corrections) for (const alias of entry.memory?.aliases || []) {
    const identity = receiptAliasIdentity(alias);
    const variants = corrected.get(identity) || new Set<string>();
    variants.add(canonical(alias)); corrected.set(identity, variants);
  }
  const aliases = new Map<string, { alias: ReceiptMemory['aliases'][number]; count: number }>();
  for (const entry of entries) {
    const frequencies = new Map<string, { alias: ReceiptMemory['aliases'][number]; count: number }>();
    for (const alias of entry.memory?.aliases || []) {
      const key = canonical(alias);
      // Only an already linked, trusted proposal can supersede a target alias.
      // Missing identities still survive; copied photos/chat cannot authorize it.
      const variants = corrected.get(receiptAliasIdentity(alias));
      if (variants && !variants.has(key)) continue;
      const saved = frequencies.get(key);
      frequencies.set(key, { alias, count: (saved?.count || 0) + 1 });
    }
    for (const [key, value] of frequencies) if (value.count > (aliases.get(key)?.count || 0)) aliases.set(key, value);
  }
  return { notes: '', aliases: [...aliases.values()].flatMap(({ alias, count }) => Array.from({ length: count }, () => alias)) };
}

/** Enforce ownership for every writer, using only stored receipt/history provenance. */
async function validateTripReceiptMemory(trip: Trip, previous: Trip | undefined, actorMemberId: string | undefined) {
  const savedEntries = [...(previous?.expenses || []), ...(previous?.drafts || [])];
  const incomingEntries = [...trip.expenses, ...trip.drafts];
  const sources = new Map<string, { memory?: ReceiptMemory }[]>();
  const corrections = new Map<string, { memory?: ReceiptMemory }[]>();
  for (const entry of incomingEntries) {
    const saved = savedEntries.find(candidate => candidate.id === entry.id);
    const matching = saved ? [saved] : [];
    // An untouched copy does not consume another receipt's newer proposal.
    if (!saved || canonical(saved.memory) !== canonical(entry.memory)) {
      if ('expenseId' in entry && entry.expenseId) {
        const target = previous?.expenses.find(candidate => candidate.id === entry.expenseId);
        if (target && !matching.includes(target)) matching.push(target);
      }
      for (const draft of previous?.drafts || []) {
        const retained = trip.drafts.find(candidate => candidate.id === draft.id);
        const transfer = draft.expenseId === entry.id && (!retained || canonical(retained.memory) === canonical(entry.memory));
        const newTarget = retained?.expenseId === entry.id && canonical(retained.memory) === canonical(entry.memory);
        if ((transfer || newTarget) && !matching.includes(draft)) matching.push(draft);
        if (transfer && !('status' in entry)) corrections.set(entry.id, [...(corrections.get(entry.id) || []), draft]);
      }
      if (!saved) for (const candidate of savedEntries) {
        const sameImage = !!entry.receiptId && entry.receiptId === candidate.receiptId;
        const sameConversation = entry.conversation?.some(message => candidate.conversation?.some(original => original.id === message.id
          && canonical(receiptMessageBody(original)) === canonical(receiptMessageBody(message))));
        if ((sameImage || sameConversation) && !matching.includes(candidate)) matching.push(candidate);
      }
    }
    sources.set(entry.id, matching);
  }

  // Deleted receipts retain their original alias ownership when restored under
  // their stable ID. Filter metadata first and extract only the latest matching
  // aliases, never materializing unrelated financial snapshots or chat history.
  const restored = previous ? incomingEntries.filter(entry => !savedEntries.some(saved => saved.id === entry.id)).map(entry => entry.id) : [];
  for (let offset = 0; offset < restored.length; offset += 100) {
    const history = await db().prepare(`WITH latest AS (
      SELECT entity_id, MAX(sequence) AS sequence
      FROM activity_events WHERE trip_id = ? AND entity_type IN ('expense', 'draft')
        AND entity_id IN (SELECT value FROM json_each(?))
      GROUP BY entity_id
    ) SELECT latest.entity_id, json_extract(COALESCE(e.after_data, e.before_data), '$.memory.aliases') AS aliases
      FROM latest JOIN activity_events e ON e.sequence = latest.sequence`)
      .bind(trip.id, JSON.stringify(restored.slice(offset, offset + 100))).all<{ entity_id: string; aliases: string | null }>();
    for (const row of history.results) if (row.aliases !== null) {
      sources.set(row.entity_id, [...(sources.get(row.entity_id) || []), { memory: receiptMemorySchema.parse({ aliases: JSON.parse(row.aliases) }) }]);
    }
  }

  const activeMemberIds = new Set(trip.members.filter(member => !member.retired).map(member => member.id));
  let changed = false;
  for (const entry of incomingEntries) {
    const saved = savedEntries.find(candidate => candidate.id === entry.id);
    if (canonical(saved?.memory) !== canonical(entry.memory)) changed = true;
    try {
      validateReceiptMemoryOwnership(mergedReceiptMemory(sources.get(entry.id) || [], corrections.get(entry.id) || []), entry.memory, actorMemberId, activeMemberIds);
    } catch (error) {
      if (error instanceof ReceiptMemoryOwnershipError) throw new RequestError(error.message);
      throw error;
    }
  }
  return changed;
}

/**
 * D05: who added each expense. Any member may edit or delete an expense, so
 * TripTab names who added it: the actor of its earliest "create" event in the
 * trip's append-only history, which no client can set or change. An exactly
 * restored expense keeps its original creator. Expenses older than history
 * have none. Bounded and indexed (activity_events_trip_entity_idx).
 */
export async function expenseCreators(tripId: string, expenseIds: string[]): Promise<Map<string, { actorId: string; actorName: string }>> {
  if (!expenseIds.length) return new Map();
  const rows = await db().prepare(`SELECT e.entity_id, e.actor_id, e.actor_name FROM activity_events e
    WHERE e.trip_id = ? AND e.entity_type = 'expense' AND e.action = 'create' AND e.entity_id IN (SELECT value FROM json_each(?))
      AND NOT EXISTS (SELECT 1 FROM activity_events older WHERE older.trip_id = e.trip_id AND older.entity_type = 'expense'
        AND older.entity_id = e.entity_id AND older.action = 'create' AND older.sequence < e.sequence)`)
    .bind(tripId, JSON.stringify(expenseIds.slice(0, 200))).all<{ entity_id: string; actor_id: string; actor_name: string }>();
  return new Map((rows.results ?? []).map(row => [row.entity_id, { actorId: row.actor_id, actorName: row.actor_name }]));
}
/** The current traveller IDs, on this trip, of the accounts that added these expenses. */
async function expenseCreatorMembers(tripId: string, expenseIds: string[]) {
  const accounts = [...new Set([...(await expenseCreators(tripId, expenseIds)).values()].map(creator => creator.actorId))];
  if (!accounts.length) return [];
  const rows = await db().prepare('SELECT member_id FROM memberships WHERE trip_id = ? AND user_id IN (SELECT value FROM json_each(?))')
    .bind(tripId, JSON.stringify(accounts)).all<{ member_id: string }>();
  return (rows.results ?? []).map(row => row.member_id);
}

type TripMember = Trip['members'][number];

/** Whether this traveller was ever linked to an account, from append-only history and used invitations. */
async function everLinked(tripId: string, memberId: string) {
  return !!await db().prepare(`SELECT 1 AS linked FROM activity_events WHERE trip_id = ? AND entity_type = 'member' AND entity_id = ?
      AND (json_extract(before_data, '$.userId') IS NOT NULL OR json_extract(after_data, '$.userId') IS NOT NULL)
    UNION ALL SELECT 1 FROM invites WHERE trip_id = ? AND member_id = ? AND used_by IS NOT NULL LIMIT 1`)
    .bind(tripId, memberId, tripId, memberId).first();
}

/**
 * OPUS-06: who may change a traveller's payment details. Checked on the
 * baseline snapshot; the commit's revision, owner and membership fences make
 * the decision hold until the write commits (any change in between conflicts).
 * - A linked traveller: only their own account (unchanged; the owner has no override).
 * - An unlinked traveller with no details: any current member may add them.
 * - An unlinked traveller with details: only the trip owner may replace or clear them,
 *   unless the traveller's own account supplied or confirmed them before leaving
 *   (payToEndorsement), or they predate provenance on a traveller who was once
 *   linked: then no one can, until that traveller joins again.
 */
async function authorisePaymentDetailsChange(tripId: string, member: TripMember, old: TripMember | undefined, link: MembershipRow | undefined,
  context: { actor: string; owner: string }) {
  const who = old?.name || member.name;
  if (link) {
    if (link.user_id !== context.actor) throw new RequestError(`Only ${who} can change their own payment details.`, 403);
    return;
  }
  if (!old || !hasPaymentDetails(old.payTo)) return;
  // Compatibility: an earlier draft of this package recorded the traveller's own
  // choice as a self/confirmed source on the traveller ID, without an endorsement.
  const draftOwnChoice = !old.payToEndorsement && old.payToSource?.by === old.id && (old.payToSource.role === 'self' || old.payToSource.role === 'confirmed');
  if (paymentDetailsLeftByTraveller(old) || draftOwnChoice || (!old.payToSource && !old.payToEndorsement && await everLinked(tripId, member.id))) {
    throw new RequestError(`${who} saved these payment details with their own account before leaving, so they stay as ${who} left them. ${who} can change them after joining again.`, 403);
  }
  if (context.owner !== context.actor) {
    throw new RequestError(`Payment details for ${who} are already saved. Only the organiser can replace or remove them.`, 403);
  }
}

/**
 * Server-controlled provenance, never taken from the client:
 * - payToSource (historical attribution) is kept while the details are
 *   unchanged and stamped with the supplier's name as it is now when they change;
 * - payToEndorsement (current endorsement) belongs to the account that supplied
 *   or confirmed exactly these details. A change by anyone else removes it, and
 *   it never survives on a traveller now linked to a different account.
 */
function stampPaymentDetails(trip: Trip, previous: Trip | undefined, actor: { id: string; memberId?: string; isOwner: boolean; displayName?: string }, at: string) {
  const actorName = (actor.memberId && trip.members.find(member => member.id === actor.memberId)?.name) || actor.displayName?.trim() || 'Traveller';
  for (const member of trip.members) {
    const old = previous?.members.find(value => value.id === member.id);
    const changed = canonical(member.payTo ?? null) !== canonical(old?.payTo ?? null);
    if (changed) {
      const problem = payToProblem(member.payTo);
      if (problem) throw new RequestError(`${member.name}: ${problem}`);
    }
    if (!hasPaymentDetails(member.payTo)) { delete member.payToSource; delete member.payToEndorsement; continue; }
    if (!changed) {
      if (old?.payToSource) member.payToSource = old.payToSource; else delete member.payToSource;
      const endorsement = old?.payToEndorsement;
      if (endorsement && (!member.userId || endorsement.account === member.userId)) member.payToEndorsement = endorsement;
      else delete member.payToEndorsement;
      continue;
    }
    const self = actor.memberId === member.id;
    const source: PayToSource = { name: actorName.slice(0, 80), at, role: self ? 'self' : actor.isOwner ? 'owner' : 'member' };
    if (actor.memberId) source.by = actor.memberId;
    member.payToSource = source;
    if (self) member.payToEndorsement = { account: member.userId || actor.id, name: member.name.slice(0, 80), at } satisfies PayToEndorsement;
    else delete member.payToEndorsement;
  }
}

export async function writeLedger(id: string, data: unknown, revision: unknown, options: { authorization?: RequestWriteAuthorization; correction?: string; source?: ActivitySource; includeFreshness: true; tripSnapshot?: Trip; preserveCalculationRules?: boolean; operation?: OperationFence; ownerMemberIds?: Record<string,string>; tripRevisions?: Record<string, number> }): Promise<LedgerSnapshot>;
export async function writeLedger(id: string, data: unknown, revision: unknown, options?: { authorization?: RequestWriteAuthorization; correction?: string; source?: ActivitySource; includeFreshness?: false; tripSnapshot?: Trip; preserveCalculationRules?: boolean; operation?: OperationFence; ownerMemberIds?: Record<string,string>; tripRevisions?: Record<string, number> }): Promise<{ data: Ledger; revision: number; revisions: Record<string, number> }>;
export async function writeLedger(id: string, data: unknown, revision: unknown, options: { authorization?: RequestWriteAuthorization; correction?: string; source?: ActivitySource; includeFreshness?: boolean; tripSnapshot?: Trip; preserveCalculationRules?: boolean; operation?: OperationFence; ownerMemberIds?: Record<string,string>; tripRevisions?: Record<string, number> } = {}) {
  checkFinancialBuild();
  // Parse bounded structure first. New financial rules are applied after access
  // checks, with trusted stored snapshots allowing unchanged legacy entries to
  // remain available until their owner explicitly repairs them.
  let ledger = parseLedgerStructure(data);
  const authoritative = allocationReadMode() === 'authoritative';
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) throw new RequestError('Send a valid ledger revision.');
  checkLedgerSize(ledger);
  const scoped = options.tripSnapshot;
  if (scoped && (ledger.trips.length !== 1 || ledger.trips[0].id !== scoped.id)) throw new Error('Invalid scoped receipt save');
  // R12: a reading's own write carries its trusted operation fence (never a
  // client value), is always a scoped receipt save, and commits only while
  // that attempt still owns the operation.
  if (options.operation !== undefined && (!isOperationFence(options.operation) || !scoped)) throw new Error('Invalid receipt operation save');
  const operationCommit = options.operation ? operationCommitSql(options.operation, id) : undefined;
  const requestCommit = options.authorization ? requestWriteAuthorizationSql(options.authorization, id) : undefined;
  // Request/operation fences capture the actual authentication method. A
  // password session remains valid when an old provider ID is remapped; only
  // provider-authenticated writes should follow that provider mapping.
  const legacyIdentity = requestCommit || operationCommit ? { condition: '1', bindings: [] }
    : { condition: 'NOT EXISTS (SELECT 1 FROM auth_links WHERE oai_user_id = ? AND user_id <> ?)', bindings: [id, id] };
  const tripIds = ledger.trips.map(trip => trip.id);
  const tripIdsJson = JSON.stringify(tripIds);
  // D1 batches read one transactional snapshot. Reject future as well as stale
  // tokens before diffing, so every before-image belongs to that exact revision.
  const baseline = await db().batch([
    db().prepare('SELECT id, owner, data, receipt_link_version, revision FROM trips WHERE id IN (SELECT value FROM json_each(?))').bind(tripIdsJson),
    db().prepare('SELECT m.trip_id, m.user_id, m.member_id, p.email FROM memberships m LEFT JOIN profiles p ON p.id = m.user_id WHERE m.trip_id IN (SELECT value FROM json_each(?))').bind(tripIdsJson),
    db().prepare("SELECT * FROM receipts WHERE state = 'active' AND trip_id IN (SELECT value FROM json_each(?))").bind(tripIdsJson),
    db().prepare('SELECT id, email, display_name, created_at FROM profiles WHERE id = ?').bind(id),
    db().prepare('SELECT COALESCE((SELECT revision FROM sync_state WHERE id = 1), 0) AS revision'),
    // A deleted holiday keeps its append-only history under the same ID. A stale
    // copy must never recreate it and expose that history to a new owner.
    db().prepare(`SELECT ids.value AS id FROM json_each(?) ids WHERE NOT EXISTS (SELECT 1 FROM trips WHERE id = ids.value)
      AND EXISTS (SELECT 1 FROM activity_events e WHERE e.trip_id = ids.value)`).bind(tripIdsJson),
  ]);
  const deletedTripIds = new Set((baseline[5].results as { id: string }[]).map(row => row.id));
  const baselineRevision = (baseline[4].results as { revision: number }[])[0].revision;
  if (!scoped && baselineRevision !== revision) throw new Error('CONFLICT');
  const existingRows = { results: baseline[0].results as (StoredTrip & { receipt_link_version: number; revision: number })[] };
  const linkedRows = { results: baseline[1].results as MembershipRow[] };
  const receiptRows = { results: baseline[2].results as { id: string; trip_id: string; owner:string; created_at:string; content_type:string; size_bytes:number; sha256:string }[] };
  const profile = (baseline[3].results as ProfileRow[])[0];
  const existing = new Map(existingRows.results.map(row => [row.id, row]));
  const ownerMembers = new Map<string,string>();
  const newTrips: Trip[] = [];
  const changedTrips: Trip[] = [];
  const changes: ActivityChange[] = [];
  const previousTrips = new Map<string, Trip>();
  const conversationAuthors: { tripId: string; memberId?: string }[] = [];

  const stampedAt = new Date().toISOString();
  for (const trip of ledger.trips) {
    const stored = existing.get(trip.id);
    const links = linkedRows.results.filter(row => row.trip_id === trip.id);
    if (stored) {
      // A stale copy of a bill deleted on another device must not overwrite it.
      if (stored.owner.startsWith('deleted:')) throw new RequestError(`“${trip.name}” was deleted. Refresh to continue.`, 409);
      if (stored.owner !== id && !links.some(link => link.user_id === id)) throw new RequestError('You do not have access to this trip.', 403);
      // The receipt worker captured readLedger's visible raw representation.
      // Its snapshot must be compared in that same representation, before Zod
      // trims legacy text or audit validation repairs stale account metadata.
      if (scoped && canonical(visibleStoredTrip(stored, new Map(links.map(link => [link.member_id, link])))) !== canonical(withoutAcceptedAllocations(scoped))) {
        throw new Error('CONFLICT');
      }
      const previous = withoutAcceptedAllocations(decodeStoredTrip(stored.data));
      if (authoritative || previous.allocationAuthority) await checkAllocationRead(previous, stored.revision);
      if (previous.allocationAuthority) trip.allocationAuthority = previous.allocationAuthority;
      else delete trip.allocationAuthority;
      if ((trip.kind ?? 'holiday') !== (previous.kind ?? 'holiday')) throw new RequestError('A bill can’t become a holiday, or the reverse.');
      if (trip.currency !== previous.currency && !(isBill(previous) && !previous.expenses.length && !previous.payments.length && !previous.drafts.length) && !billReceiptCurrencyChange(previous, trip)) throw new RequestError('A saved trip’s settlement currency cannot be changed.');
      if (links.some(link => !trip.members.some(member => member.id === link.member_id))) throw new RequestError('An account-linked traveller cannot be removed.');
      trip.ownerId = stored.owner;
      // Removing a traveller removes their saved details too, under the same rule as replacing them.
      for (const old of previous.members) {
        if (!trip.members.some(member => member.id === old.id) && hasPaymentDetails(old.payTo)) {
          const removed = { ...old }; delete removed.payTo;
          await authorisePaymentDetailsChange(trip.id, removed, old, links.find(value => value.member_id === old.id), { actor: id, owner: stored.owner });
        }
      }
      for (const member of trip.members) {
        const old = previous.members.find(value => value.id === member.id);
        const link = links.find(value => value.member_id === member.id);
        if (canonical(member.payTo ?? null) !== canonical(old?.payTo ?? null)) {
          await authorisePaymentDetailsChange(trip.id, member, old, link, { actor: id, owner: stored.owner });
        }
        if (link) {
          member.userId = link.user_id;
          member.email = link.email || old?.email;
        } else {
          delete member.userId;
          member.email = old?.email;
        }
      }
      const prior = { ...previous, ownerId: stored.owner };
      // Membership metadata is authoritative; overlay it on both snapshots so
      // a routine save cannot log a fake account change from stale trip JSON.
      for (const member of prior.members) {
        const link = links.find(value => value.member_id === member.id);
        if (link) { member.userId = link.user_id; member.email = link.email || member.email; }
        else delete member.userId;
      }
      previousTrips.set(trip.id, prior);
    } else {
      if (scoped) throw new Error('CONFLICT');
      if (deletedTripIds.has(trip.id)) throw new RequestError(`“${trip.name}” was deleted. Refresh to continue.`, 409);
      delete trip.allocationAuthority;
      trip.ownerId = id;
      for (const member of trip.members) { delete member.userId; delete member.email; }
      const chosen = options.ownerMemberIds?.[trip.id];
      const firstMember = chosen ? trip.members.find(member=>member.id===chosen) : trip.members[0];
      if (!firstMember) throw new RequestError('Choose which imported traveller represents you.');
      ownerMembers.set(trip.id,firstMember.id);
      firstMember.userId = id;
      if (profile) {
        firstMember.email = profile.email;
        // An import already has deliberate trip-local names. Account linking
        // should not rename the selected traveller or any other source row.
        if (!chosen) {
          firstMember.name = profile.display_name.slice(0, 50);
          for (const other of trip.members) {
            if (other.id !== firstMember.id && other.name.trim().toLowerCase() === firstMember.name.trim().toLowerCase()) {
              other.name = `${other.name.slice(0,44)} (${trip.members.indexOf(other)+1})`;
            }
          }
        }
      }
    }
    stampPaymentDetails(trip, previousTrips.get(trip.id), { id, memberId: stored ? links.find(link => link.user_id === id)?.member_id : ownerMembers.get(trip.id),
      isOwner: !stored || stored.owner === id, displayName: profile?.display_name }, stampedAt);
    // Bill photos use the existing authenticated image store, but never become receipt drafts.
    if (trip.billPhotoId && !receiptRows.results.some(receipt => receipt.id === trip.billPhotoId && receipt.trip_id === trip.id)) {
      throw new RequestError('This bill photo is unavailable or belongs to another bill. Upload it again before saving.');
    }
    for (const entry of [...trip.expenses, ...trip.drafts]) {
      if (entry.receiptId && !receiptRows.results.some(receipt => receipt.id === entry.receiptId && receipt.trip_id === trip.id)) {
        throw new RequestError('This receipt was removed or does not belong to the trip. Upload it again before saving.');
      }
    }
    const actorMemberId = stored ? links.find(link => link.user_id === id)?.member_id : ownerMembers.get(trip.id);
    const memoryChanged = await validateTripReceiptMemory(trip, previousTrips.get(trip.id), actorMemberId);
    if ((await stampReceiptAuthors(trip, previousTrips.get(trip.id), actorMemberId, profile?.display_name.trim().slice(0, 80) || 'Traveller') || memoryChanged) && stored) {
      conversationAuthors.push({ tripId: trip.id, memberId: actorMemberId });
    }
  }

  // Repair only the old assistant attribution, preserving compatibility for
  // unchanged historical money. Audit before-images still retain the raw stamps.
  const validationPrevious = [...previousTrips.values()].map(trip => ({ ...trip,
    expenses: trip.expenses.map(entry => clearAssistantAuthors({ ...entry, conversation: entry.conversation?.map(message => ({ ...message })) })),
    drafts: trip.drafts.map(entry => clearAssistantAuthors({ ...entry, conversation: entry.conversation?.map(message => ({ ...message })) })),
  }));
  // An exact restoration from trusted deletion history keeps its saved rounding
  // and weights. A changed restoration is validated as a new financial entry.
  for (const trip of ledger.trips) {
    const prior = validationPrevious.find(value => value.id === trip.id);
    if (!prior) continue;
    for (const kind of ['expenses', 'drafts', 'payments'] as const) {
      const missing = trip[kind].filter(entry => !prior[kind].some(old => old.id === entry.id));
      if (!missing.length) continue;
      const history = await db().prepare(`SELECT e.entity_id, ${draftConsumedSql} AS draft_consumed,
        CASE WHEN length(CAST(e.before_data AS BLOB))<=json_extract(requested.value,'$.maxBytes') THEN e.before_data END AS before_data
        FROM activity_events e
        JOIN json_each(?) requested ON e.entity_id=json_extract(requested.value,'$.id')
        WHERE e.trip_id=? AND e.entity_type=?
          AND action='delete' AND NOT EXISTS(SELECT 1 FROM activity_events newer
            WHERE newer.trip_id=e.trip_id AND newer.entity_type=e.entity_type AND newer.entity_id=e.entity_id AND newer.sequence>e.sequence)`)
        .bind(JSON.stringify(missing.map(entry=>({id:entry.id,maxBytes:new TextEncoder().encode(canonical(entry)).byteLength+500}))),trip.id,kind==='expenses'?'expense':kind==='drafts'?'draft':'payment').all<{entity_id:string;before_data:string|null;draft_consumed:number|null}>();
      // Check identity independently of snapshot size/content. The trip revision
      // gate below rejects a conversion racing this read. A retained draft is
      // already in prior and a later genuine discard has its own deletion row.
      if (kind === 'drafts') {
        const deletions = new Map(history.results.map(row => [row.entity_id, row]));
        for (const entry of missing) {
          const deletion = deletions.get(entry.id);
          if (deletion ? deletion.draft_consumed : prior.expenses.some(expense => expense.id === entry.id || expense.sourceDraftId === entry.id)) {
            throw new RequestError('This receipt draft was already converted to an expense.', 409);
          }
        }
      }
      for (const row of history.results) {
        if (!row.before_data) continue;
        const incoming=missing.find(entry=>entry.id===row.entity_id);
        const original=clearAssistantAuthors(JSON.parse(row.before_data));
        if (kind!=='payments' && (!incoming || !('receiptId' in incoming) || !incoming.receiptId)) delete original.receiptId;
        const before = kind === 'expenses' ? withoutAcceptedAllocation(original) : original;
        const proposed = kind === 'expenses' && incoming ? withoutAcceptedAllocation(incoming as Expense) : incoming;
        if (proposed && canonical(proposed) === canonical(before)) (prior[kind] as (Expense|Draft|Payment)[]).push(original);
      }
    }
  }
  // R05: a person's write takes control of a discount proposal they changed;
  // a reading's own write (processing) and assistant writes never do.
  const personWrite = (!options.source || options.source === 'web') && !options.operation;
  for (const trip of ledger.trips) {
    const prior = validationPrevious.find(value => value.id === trip.id);
    for (const expense of trip.expenses) {
      const imported = options.preserveCalculationRules && !prior && expense.acceptedAllocation;
      if (imported) {
        if (!authoritative) throw new RequestError('Import accepted shares using the authoritative allocation reader.');
        const limit = currencyAmountLimit(trip.currency);
        if (imported.total > limit || imported.shares.some(share => Math.abs(share.amount) > limit)
          || (expense.currency === trip.currency && imported.total !== total(expense))) {
          throw new RequestError('The imported shares do not match a supported settlement amount.');
        }
        continue;
      }
      delete expense.acceptedAllocation;
      if (!authoritative || !prior) continue;
      const old = prior.expenses.find(value => value.id === expense.id);
      if (old?.acceptedAllocation && canonical(financialValue(old)) === canonical(financialValue(expense))
        && (expense.adjustmentAllocation !== 'exact-fx-v1' || old.adjustmentAllocation === 'exact-fx-v1')
        && canonical(old.reviewedAllocation) === canonical(expense.reviewedAllocation)) {
        expense.acceptedAllocation = old.acceptedAllocation;
      }
    }
  }
  const reviewedCorrections: { tripId: string; entryId: string }[] = [];
  if (reviewedFinancialFormat) {
    const { reviewedInputs, verifyReviewedAllocation } = await import('./reviewed-allocation');
    for (const trip of ledger.trips) {
      const previous = validationPrevious.find(value => value.id === trip.id);
      for (const expense of trip.expenses) {
        const old = previous?.expenses.find(value => value.id === expense.id);
        if (!old?.reviewedAllocation && !expense.reviewedAllocation) {
          if (old && previous && expense.adjustmentAllocation !== 'exact-fx-v1'
            && canonical(financialValue(old)) !== canonical(financialValue(expense))) {
            throw new RequestError('Review the financial change before changing the accepted allocation.', 412);
          }
          continue;
        }
        if (old && previous && old.reviewedAllocation && expense.reviewedAllocation
          && reviewedInputs(old, previous.currency) === reviewedInputs(expense, trip.currency)
          && canonical(old.reviewedAllocation) === canonical(expense.reviewedAllocation)) continue;
        if (old && previous) {
          const single = withCorrection(previous, { ...old, ...correctionFields(expense) });
          if (!personWrite || !requestCommit || !options.correction || !expense.reviewedAllocation
            || canonical(withoutAcceptedAllocations(trip)) !== canonical(withoutAcceptedAllocations(single))) {
            throw new RequestError('Review one saved calculation at a time. The accepted shares are kept.', 412);
          }
          reviewedCorrections.push({ tripId: trip.id, entryId: expense.id });
        }
        if (!personWrite && !options.preserveCalculationRules) throw new RequestError('Review the allocation in TripTab before saving.', 412);
        if (!await verifyReviewedAllocation(expense, trip).catch(() => false)) {
          throw new RequestError('The allocation changed. Review the current shares before saving.', 412);
        }
      }
    }
  }
  ledger = validateLedger(ledger, { previous: { trips: validationPrevious }, source: !options.source || options.source === 'web' ? 'web' : 'mcp',
    preserveCalculationRules: options.preserveCalculationRules, claimEditedProposals: personWrite, allowReviewedAllocation: reviewedFinancialFormat });
  checkLedgerSize(ledger);
  // Diff the final validated representation, so accepted normalization of new
  // fields and every explicit legacy repair have accurate history snapshots.
  for (const trip of ledger.trips) {
    const previous = previousTrips.get(trip.id);
    const tripDiff = tripChanges(previous, trip);
    if (authoritative && tripDiff.length) trip.allocationAuthority = 1;
    changes.push(...tripDiff);
    if (!previous) newTrips.push(trip);
    else if (changes.some(change => change.tripId === trip.id)) changedTrips.push(trip);
  }
  // Both financial receipt evidence and independent bill photos must be pinned
  // to their own trip before the CAS; detaching either retains the normal undo hold.
  const receiptReferences = ledger.trips.flatMap(trip => [
    ...(trip.billPhotoId ? [{ id: trip.billPhotoId, tripId: trip.id }] : []),
    ...[...trip.expenses, ...trip.drafts].flatMap(entry => entry.receiptId ? [{ id: entry.receiptId, tripId: trip.id }] : []),
  ]);
  const retainedReceiptIds = new Set(receiptReferences.map(reference => reference.id));
  const removedReceiptIds = [...new Set([...previousTrips.values()].flatMap(trip => [
    ...(trip.billPhotoId && !retainedReceiptIds.has(trip.billPhotoId) ? [trip.billPhotoId] : []),
    ...[...trip.expenses, ...trip.drafts].flatMap(entry => entry.receiptId && !retainedReceiptIds.has(entry.receiptId) ? [entry.receiptId] : []),
  ]))];
  // Corrections use the stored trip and verified memberships. Neither user
  // IDs in an incoming trip nor author/organiser status constitute consent.
  const corrections = ledger.trips.flatMap(trip => {
    const previous = previousTrips.get(trip.id);
    if (!previous) return [];
    const rules = new Map(previous.expenses.map(entry => [entry.id, entry.adjustmentAllocation]));
    return trip.expenses.filter(entry => entry.adjustmentAllocation === 'exact-fx-v1'
      && rules.has(entry.id) && rules.get(entry.id) !== entry.adjustmentAllocation)
      .map(entry => ({ previous, trip, entry }));
  });
  if (reviewedCorrections.length) {
    if (reviewedCorrections.length > 1 || changes.some(change => change.tripId !== reviewedCorrections[0].tripId)) {
      throw new RequestError('Review one calculation at a time.');
    }
    const { tripId, entryId } = reviewedCorrections[0];
    const trip = ledger.trips.find(value => value.id === tripId)!;
    corrections.push({ previous: previousTrips.get(tripId)!, trip, entry: trip.expenses.find(value => value.id === entryId)! });
  }
  if (corrections.length > 1) throw new RequestError('Review one calculation at a time.');
  let consent: { condition: string; bindings: (string | number)[] } | undefined;
  if (corrections.length) {
    const { previous, trip, entry } = corrections[0];
    const { approveCorrection } = await import('./calculation-approval-store');
    consent = await approveCorrection(db(), previous, trip, entry.id, existing.get(trip.id)!.revision,
      linkedRows.results.filter(l => l.trip_id === trip.id), id, requestCommit, options.correction, reviewedCorrections.length > 0);
  }
  const preimages = tripIds.map(tripId => ({ id: tripId, owner: existing.get(tripId)?.owner ?? null }));
  // Every production trip writer (ledger save and invitation acceptance) advances
  // the same transactional revision. CAS pins their data without rebinding JSON;
  // compact owner/existence, access, receipt and actor checks cover other state.
  const marker = crypto.randomUUID();
  // A receipt proposal writes only its one trip. Its existing projection version
  // advances for every data change, including non-ledger writers. Keep global
  // revision for notifications/history, without making other trips a conflict.
  const expectedLinks = JSON.stringify(linkedRows.results.map(link => ({ userId: link.user_id, memberId: link.member_id, email: link.email })));
  const scopeGate = scoped ? `EXISTS (SELECT 1 FROM trips WHERE id=? AND receipt_link_version=?)
    AND NOT EXISTS (SELECT 1 FROM memberships m LEFT JOIN profiles p ON p.id=m.user_id WHERE m.trip_id=?
      AND NOT EXISTS (SELECT 1 FROM json_each(?) expected WHERE json_extract(expected.value,'$.userId')=m.user_id
        AND json_extract(expected.value,'$.memberId')=m.member_id AND json_extract(expected.value,'$.email') IS p.email))
    AND NOT EXISTS (SELECT 1 FROM json_each(?) expected WHERE NOT EXISTS (SELECT 1 FROM memberships m
      LEFT JOIN profiles p ON p.id=m.user_id WHERE m.trip_id=? AND m.user_id=json_extract(expected.value,'$.userId')
        AND m.member_id=json_extract(expected.value,'$.memberId') AND p.email IS json_extract(expected.value,'$.email')))` : 'revision = ?';
  const scopeBindings = scoped ? [scoped.id, existingRows.results[0].receipt_link_version, scoped.id, expectedLinks, expectedLinks, scoped.id] : [revision];
  const statements: D1PreparedStatement[] = [
    db().prepare("INSERT OR IGNORE INTO sync_state (id, revision, last_write) VALUES (1, 0, '')"),
    db().prepare(`UPDATE sync_state SET revision = revision + 1, last_write = ?
      WHERE id = 1 AND (${scopeGate})
        AND ${legacyIdentity.condition}
        AND NOT EXISTS (SELECT 1 FROM json_each(?) ids JOIN trips t ON t.id = ids.value
          WHERE t.owner <> ? AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) ref LEFT JOIN receipts r ON r.id = json_extract(ref.value, '$.id')
          WHERE r.id IS NULL OR r.state <> 'active' OR r.trip_id <> json_extract(ref.value, '$.tripId'))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) author LEFT JOIN memberships m
          ON m.trip_id = json_extract(author.value, '$.tripId') AND m.user_id = ?
          WHERE m.member_id IS NOT json_extract(author.value, '$.memberId'))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) prior LEFT JOIN trips t ON t.id = json_extract(prior.value, '$.id')
          WHERE (json_extract(prior.value, '$.owner') IS NULL AND t.id IS NOT NULL)
            OR (json_extract(prior.value, '$.owner') IS NOT NULL
              AND (t.id IS NULL OR t.owner IS NOT json_extract(prior.value, '$.owner'))))
        AND NOT EXISTS (SELECT 1 FROM json_each(?) expected JOIN trips t ON t.id = expected.key
          WHERE t.revision <> expected.value)
        ${operationCommit ? `AND ${operationCommit.gate}` : ''}
        ${requestCommit ? `AND ${requestCommit.condition}` : ''}
        ${consent ? `AND ${consent.condition}` : ''}
    `).bind(marker, ...scopeBindings, ...legacyIdentity.bindings, tripIdsJson, id, id, JSON.stringify(receiptReferences), JSON.stringify(conversationAuthors), id,
      JSON.stringify(preimages), JSON.stringify(options.tripRevisions ?? {}), ...(operationCommit?.gateBindings ?? []), ...(requestCommit?.bindings ?? []), ...(consent?.bindings ?? [])),
  ];
  // R12: the operation's completion commits with the proposal, or not at all.
  if (operationCommit) statements.push(db().prepare(operationCommit.complete).bind(...operationCommit.completeBindings(marker)));
  // A server-only binding opts a migrated environment into recording.
  // Never read a commit, pointer or prior allocation from the request.
  const calculationCommit = (env as unknown as Record<string, unknown>).TRIPTAB_ALLOCATION_RECORDING_COMMIT;
  if (allocationReadMode()) {
    if (!calculationCommit) throw new RequestError('Allocation recording is required to save changes.', 503);
    if (!authoritative) for (const prior of previousTrips.values()) await checkAllocationRead(prior, existing.get(prior.id)!.revision);
  }
  if (calculationCommit !== undefined && (typeof calculationCommit !== 'string' || !/^[a-f0-9]{40}$/.test(calculationCommit))) {
    throw new Error('Invalid allocation recording configuration.');
  }
  for (const trip of ledger.trips) {
    statements.push(db().prepare('INSERT INTO trips (id, owner, data) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND last_write = ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data WHERE trips.data <> excluded.data AND EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND last_write = ?) AND (trips.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = trips.id AND m.user_id = ?))').bind(trip.id, trip.ownerId!, JSON.stringify(withoutAcceptedAllocations(trip)), marker, marker, id, id));
    if (calculationCommit) {
      const { allocationStatements } = await import('./allocation-dual-write');
      // Must immediately follow this exact trip upsert: changes() gates the first append.
      statements.push(...await allocationStatements(db(), previousTrips.get(trip.id) ?? null, trip,
        validationPrevious.find(value => value.id === trip.id), {
          actorId: id, recordedAt: stampedAt, calculationCommit, sourceTripRevision: existing.get(trip.id)?.revision ?? 0,
        }, authoritative));
    }
  }
  for (const trip of newTrips) {
    statements.push(db().prepare('INSERT INTO memberships (trip_id, user_id, member_id) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND last_write = ?)').bind(trip.id, id, ownerMembers.get(trip.id)!, marker));
  }
  const restoreUntil = new Date(Date.now()+60_000).toISOString();
  for (const receipt of receiptRows.results.filter(row=>removedReceiptIds.includes(row.id))) {
    const snapshot={id:receipt.id,uploaderId:receipt.owner,state:'active',contentType:receipt.content_type,sizeBytes:receipt.size_bytes,sha256:receipt.sha256,createdAt:receipt.created_at};
    changes.push({tripId:receipt.trip_id,entityType:'receipt',entityId:receipt.id,action:'update',before:snapshot,after:{...snapshot,reason:'receipt-detached',restoreUntil,initiatorId:id,initiatorName:profile?.display_name||'Traveller'}});
  }
  if (removedReceiptIds.length) statements.push(db().prepare(`INSERT INTO receipt_restore_holds(receipt_id,until)
    SELECT r.id,? FROM receipts r WHERE r.state='active' AND r.id IN(SELECT value FROM json_each(?))
      AND EXISTS(SELECT 1 FROM sync_state WHERE id=1 AND last_write=?)
    ON CONFLICT(receipt_id) DO UPDATE SET until=excluded.until`)
    .bind(restoreUntil,JSON.stringify(removedReceiptIds),marker));
  statements.push(...activityStatements(db(), changes, { id, displayName: profile?.display_name || 'Traveller' }, marker, scoped ? 'current' : revision + 1, options.source));
  const results = await db().batch(statements);
  if (!results[1].meta.changes) {
    if (options.authorization && !await requestWriteAuthorized(db(), options.authorization, id)) {
      throw new AuthError('Your sign-in changed before this save finished. Sign in again and review your changes.', 401);
    }
    // Name a lost operation separately: retrying it can never succeed.
    if (options.operation && !await holdsOperation(db(), options.operation.key, options.operation.attemptId)) throw new OperationSupersededError();
    if (options.operation && !await operationAuthorized(db(), options.operation, id)) throw new OperationUnauthorizedError();
    throw new Error('CONFLICT');
  }
  // The one-minute photo hold commits with the deletion. Undo can reattach an
  // active image before bounded scheduled maintenance removes its last copy.
  for (const trip of changedTrips) {
    const tripChangeList = changes.filter(change => change.tripId === trip.id);
    const notification = activityNotification(profile?.display_name || 'A traveller', tripChangeList, { tripName: trip.name, kind: trip.kind });
    if (!notification) continue;
    const everyone = tripChangeList.some(change=>['trip','member','invite'].includes(change.entityType));
    const involved = everyone ? undefined : [...new Set(tripChangeList.flatMap(change=>[change.before,change.after].flatMap(value=>value ? [value.payer,value.from,value.to,...Object.keys(value.percentages as object || {}),...(Array.isArray(value.items)?value.items.flatMap((item:{members?:string[]})=>item.members||[]):[])] : [])).filter((value):value is string=>typeof value==='string'))];
    // D05: whoever added a changed or deleted expense is involved in it too,
    // even if they neither paid nor share it. Taken from history, not the JSON.
    if (involved) {
      const expenseIds = [...new Set(tripChangeList.filter(change => change.entityType === 'expense').map(change => change.entityId))];
      if (expenseIds.length) involved.push(...await expenseCreatorMembers(trip.id, expenseIds).catch(() => []));
    }
    await notifyMembers(trip.id, id, notification.title, notification.body, involved).catch(() => {
      console.warn('TripTab could not queue a holiday update notification.');
    });
  }
  // Omitted trips remain available: ledger saves never delete shared records.
  return options.includeFreshness ? readLedgerSnapshot(id) : readLedger(id);
}

/**
 * F-16: save only the trips a person changed, checked against each trip's own
 * revision. Other people's saves to other trips no longer make this one
 * conflict: the server takes the latest copy of every untouched trip and runs
 * the same whole-ledger validation, history and notifications as writeLedger.
 * A real conflict (the same trip changed) still returns CONFLICT, which the
 * client resolves with its three-way merge (#63).
 */
export async function writeTrips(id: string, data: unknown, tripRevisions: unknown, options: { authorization?: RequestWriteAuthorization; correction?: string; source?: ActivitySource } = {}): Promise<LedgerSnapshot> {
  const posted = parseLedgerStructure(data).trips;
  if (!tripRevisions || typeof tripRevisions !== 'object' || Array.isArray(tripRevisions)) throw new RequestError('Send each trip’s revision.');
  const expected = tripRevisions as Record<string, unknown>;
  if (Object.keys(expected).length > posted.length || Object.values(expected).some(value => typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    || Object.keys(expected).some(tripId => !posted.some(trip => trip.id === tripId))) throw new RequestError('Send each trip’s revision.');
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readLedgerSnapshot(id, { includeFreshness: false });
    const byId = new Map(posted.map(trip => [trip.id, trip]));
    for (const trip of posted) {
      const open = current.data.trips.some(value => value.id === trip.id);
      if (open && expected[trip.id] === undefined) throw new RequestError('Send each trip’s revision.');
      if (open && current.revisions[trip.id] !== expected[trip.id]) throw new Error('CONFLICT');
    }
    const merged = { trips: [...current.data.trips.map(trip => byId.get(trip.id) ?? trip), ...posted.filter(trip => !current.data.trips.some(value => value.id === trip.id))] };
    const gate = Object.fromEntries(posted.flatMap(trip => expected[trip.id] === undefined ? [] : [[trip.id, expected[trip.id] as number]]));
    try {
      return await writeLedger(id, merged, current.revision, { source: options.source, authorization: options.authorization, correction: options.correction, includeFreshness: true, tripRevisions: gate });
    } catch (error) {
      // Another trip changed between the read and the commit: take its new copy and try again.
      if (!(error instanceof Error) || error.message !== 'CONFLICT') throw error;
    }
  }
  throw new Error('CONFLICT');
}

const knownFields = new Set(['trips', 'id', 'ownerId', 'name', 'currency', 'startDate', 'endDate', 'members', 'userId', 'email', 'expenses', 'drafts', 'payments', 'title', 'date', 'time', 'timezone', 'fx', 'rate', 'asOf', 'source', 'bankAmount', 'payer', 'items', 'amount', 'percentages', 'quantity', 'sourceText', 'units', 'total', 'allocations', 'label', 'conversation', 'role', 'text', 'createdAt', 'replyTo', 'itemId', 'authorMemberId', 'authorName', 'memory', 'notes', 'aliases', 'memberId', 'scopeMemberId', 'tax', 'tip', 'discount', 'receiptId', 'sourceDraftId', 'expenseId', 'status', 'from', 'to', 'note', 'method', 'payTo', 'paypal', 'monzo', 'revolut', 'wise', 'bank', 'payToSource', 'by', 'at', 'role', 'payToEndorsement', 'account']);
for (const field of ['receiptScan', 'version', 'printedSubtotal', 'printedTotal', 'printedCurrency', 'calculatedSubtotal', 'calculatedTotal', 'warnings', 'code', 'itemIds', 'lineIndex', 'observedText', 'difference', 'resolved', 'sourceLines', 'kind', 'mappedTo', 'processedAt', 'processor', 'attemptId', 'imageIds', 'acknowledgement', 'missingTotalAcknowledgement', 'fingerprint', 'scanSource', 'confidence', 'fieldSources']) knownFields.add(field);
for (const field of ['memberWeights', 'weight', 'joinedOn', 'leftOn', 'budget', 'billPhotoId']) knownFields.add(field);
for (const field of ['icon', 'suggestedIcon', 'symbol', 'background', 'receiptLanguage', 'detectedLanguage', 'nameLanguage', 'translations', 'pairedText', 'sourceLanguage', 'provenance', 'languageViewId', 'readingLanguage', 'primaryVersion', 'itemVersions', 'itemKey', 'itemVersion']) knownFields.add(field);
for (const field of ['kind', 'payment', 'splitMembers', 'adjustments', 'scope', 'memberIds', 'memberSplit', 'allocation', 'portions', 'rows', 'purpose', 'targetLanguage', 'displayName', 'language', 'revision', 'tripId', 'draftId', 'accountId']) knownFields.add(field);

export function failure(e: unknown) {
  const headers = { 'Cache-Control': 'private, no-store' };
  if (e instanceof FinancialBuildMismatch) {
    return Response.json({ error: e.message }, { status: e.status, headers: { ...headers, [FINANCIAL_FORMAT_REQUIRED_HEADER]: e.required } });
  }
  if (e instanceof ZodError) {
    const issues = validationIssues(e, knownFields);
    const first = issues[0];
    return Response.json({ error: first ? `${first.path}: ${first.message}` : 'Check your entries.', issues }, { status: 400, headers });
  }
  if (e instanceof LedgerValidationError) return Response.json({ error: e.message }, { status: 400, headers });
  if (e instanceof RequestError || e instanceof AuthError || e instanceof ReceiptLifecycleError || e instanceof TripLifecycleError) {
    return Response.json({ error: e.message }, { status: e.status, headers });
  }
  if (e instanceof Error && e.message === 'UNAUTHORIZED') {
    return Response.json({ error: 'Sign in to TripTab to open your ledger.' }, { status: 401, headers });
  }
  if (e instanceof Error && e.message === 'CONFLICT') {
    return Response.json({ error: 'Your ledger changed in another tab or in ChatGPT. Refresh before saving again.' }, { status: 409, headers });
  }
  console.error('TripTab request failed', { kind: e instanceof Error ? e.name : 'UnknownError' });
  return Response.json({ error: 'Unable to complete this request right now. Try again shortly.' }, { status: 500, headers });
}

export function sameOrigin(r: Request) {
  if (r.headers.get('origin') !== new URL(r.url).origin) throw new RequestError('This request must come from TripTab.', 403);
}
