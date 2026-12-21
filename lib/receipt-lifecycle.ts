import { sha256Hex } from './data-utils';
import { activityStatements, type ActivityChange, type ActivitySource } from './audit';
import { AuthError, requestWriteAuthorizationSql, requestWriteAuthorized, type RequestWriteAuthorization } from './auth';

/** D1 owns receipt lifecycle; R2 object deletion is idempotent and retriable. */
export class ReceiptLifecycleError extends Error {
  constructor(message: string, public readonly status = 400) { super(message); }
}

export const RECEIPT_LIMITS = { perUser: 500, perTrip: 200, sweepBatch: 20, orphanAgeMs: 24 * 60 * 60 * 1000 } as const;
type ReceiptRow = { id: string; owner: string; trip_id: string; created_at: string; state: 'pending' | 'active' | 'deleting'; content_type: string; size_bytes: number; sha256: string; legacy_cleanup_after: string };
type AuditActor = { id: string; displayName: string };
type ImageMetadata = { contentType: string; sizeBytes: number; sha256: string };
type ReceiptReason = 'upload-started' | 'upload-complete' | 'receipt-detached' | 'image-deletion' | 'orphan-expired' | 'upload-expired' | 'upload-failed' | 'cleanup-retry' | 'image-deleted';
type ReceiptMutation = { statement: D1PreparedStatement; change: ActivityChange; afterAudit?: D1PreparedStatement };
const UPLOAD_REPLAY_MS = 7 * 24 * 60 * 60 * 1000;
const DB_NOW_MS = "CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)";
type UploadAttempt = { key: string; expiresAt: number };
type UploadReplay = { receipt_id: string; trip_id: string; size_bytes: number; content_type: string; sha256: string; state: ReceiptRow['state'] | null };
function uploadAttempt(key: string): UploadAttempt {
  const match = /^([1-9][0-9]{12})\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.exec(key);
  const started = Number(match?.[1]), now = Date.now();
  if (!match || started > now + 10 * 60 * 1000) throw new ReceiptLifecycleError('Invalid receipt upload reference. Check this device’s clock.');
  const expiresAt = started + UPLOAD_REPLAY_MS;
  if (expiresAt <= now) throw new ReceiptLifecycleError('This receipt upload reference has expired. Review the pending expense before continuing.', 410);
  return { key, expiresAt };
}

async function findUploadReplay(database: D1Database, user: string, tripId: string, attempt: UploadAttempt, image: ImageMetadata, authorization?: RequestWriteAuthorization) {
  const fence = requestFence(authorization, user);
  const row = await database.prepare(`SELECT a.receipt_id, a.trip_id, a.size_bytes, a.content_type, a.sha256, r.state
    FROM receipt_upload_attempts a JOIN trips t ON t.id = ?
    LEFT JOIN receipts r ON r.id = a.receipt_id AND r.owner = a.owner AND r.trip_id = a.trip_id
      AND r.size_bytes = a.size_bytes AND r.content_type = a.content_type AND r.sha256 = a.sha256
    WHERE a.owner = ? AND a.attempt_key = ?
      AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
      AND ${identity} AND a.expires_at > ${DB_NOW_MS}${fence.sql}`)
    .bind(tripId, user, attempt.key, user, user, user, user, ...fence.bindings).first<UploadReplay>();
  if (!row) return null;
  if (row.trip_id !== tripId || row.size_bytes !== image.sizeBytes || row.content_type !== image.contentType || row.sha256 !== image.sha256)
    throw new ReceiptLifecycleError('This receipt upload reference belongs to a different photo or holiday.', 409);
  if (row.state === 'active') return row.receipt_id;
  if (row.state === 'pending') throw new ReceiptLifecycleError('This receipt is still uploading. Try syncing again shortly.', 409);
  throw new ReceiptLifecycleError('The earlier upload is no longer available. Review the pending expense before continuing.', 410);
}

async function pruneUploadAttempts(database: D1Database, limit: number) {
  await database.prepare(`DELETE FROM receipt_upload_attempts WHERE rowid IN (
    SELECT rowid FROM receipt_upload_attempts WHERE expires_at <= ${DB_NOW_MS} ORDER BY expires_at LIMIT ?)`).bind(limit).run();
}
/**
 * F2: a person's own upload or deletion also carries the credential that admitted
 * the request into the statement that admits the write (database time), so a
 * request still in flight when they sign out, expire or are deleted writes nothing.
 * Maintenance and system sweeps pass no authorization and are unaffected.
 */
const requestFence = (authorization: RequestWriteAuthorization | undefined, user: string) => authorization
  ? (() => { const guard = requestWriteAuthorizationSql(authorization, user); return { sql: ` AND ${guard.condition}`, bindings: guard.bindings as (string | number)[] }; })()
  : { sql: '', bindings: [] as (string | number)[] };
async function refuseIfSignedOut(database: D1Database, authorization: RequestWriteAuthorization | undefined, user: string) {
  if (authorization && !await requestWriteAuthorized(database, authorization, user)) {
    throw new AuthError('Your sign-in changed before this finished. Sign in again and try once more.', 401);
  }
}
const systemActor: AuditActor = { id: 'system', displayName: 'TripTab' };
const key = (owner: string, id: string) => `${encodeURIComponent(owner)}/${id}`;
const access = `(r.owner = ? OR t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))`;
const identity = `NOT EXISTS (SELECT 1 FROM auth_links WHERE oai_user_id = ? AND user_id <> ?)`;
const unreferenced = `NOT EXISTS (SELECT 1 FROM json_each(t.data, '$.expenses') e WHERE json_extract(e.value, '$.receiptId') = r.id)
  AND NOT EXISTS (SELECT 1 FROM json_each(t.data, '$.drafts') d WHERE json_extract(d.value, '$.receiptId') = r.id)
  AND json_extract(t.data, '$.billPhotoId') IS NOT r.id`;
const expired = `((r.created_at <> '' AND r.created_at <= ?) OR
  (r.created_at = '' AND r.legacy_cleanup_after <> '' AND r.legacy_cleanup_after <= ?))`;
// Exact metadata guards keep the before snapshot truthful across competing calls.
const baseline = `r.id = ? AND r.owner = ? AND r.trip_id = ? AND r.created_at = ? AND r.state = ?
  AND r.content_type = ? AND r.size_bytes = ? AND r.sha256 = ? AND r.legacy_cleanup_after = ?`;
const baselineValues = (row: ReceiptRow) => [row.id, row.owner, row.trip_id, row.created_at, row.state, row.content_type, row.size_bytes, row.sha256, row.legacy_cleanup_after];

function snapshot(row: ReceiptRow, reason: ReceiptReason, initiator?: AuditActor) {
  return { id: row.id, uploaderId: row.owner, state: row.state, contentType: row.content_type, sizeBytes: row.size_bytes,
    sha256: row.sha256, createdAt: row.created_at, reason,
    ...(row.legacy_cleanup_after ? { legacyCleanupAfter: row.legacy_cleanup_after } : {}),
    ...(initiator ? { initiatorId: initiator.id, initiatorName: initiator.displayName.slice(0, 80) } : {}) };
}
function change(row: ReceiptRow, action: ActivityChange['action'], before: Record<string, unknown> | null, after: Record<string, unknown> | null): ActivityChange {
  return { tripId: row.trip_id, entityType: 'receipt', entityId: row.id, action, before, after };
}
async function auditContext(database: D1Database, user?: string) {
  const [profile, state] = await Promise.all([
    user ? database.prepare('SELECT display_name FROM profiles WHERE id = ?').bind(user).first<{ display_name: string }>() : null,
    database.prepare('SELECT COALESCE((SELECT revision FROM sync_state WHERE id = 1), 0) AS revision').first<{ revision: number }>(),
  ]);
  return { actor: user ? { id: user, displayName: profile?.display_name || 'Traveller' } : systemActor, revision: state?.revision || 0 };
}

/** Every guarded mutation is immediately followed by its one bounded audit row. */
async function commitReceiptChanges(database: D1Database, mutations: ReceiptMutation[], actor: AuditActor, revision: number, source: ActivitySource) {
  let changed = 0;
  for (let offset = 0; offset < mutations.length; offset += RECEIPT_LIMITS.sweepBatch) {
    const statements: D1PreparedStatement[] = [];
    const indexes: number[] = [];
    for (const mutation of mutations.slice(offset, offset + RECEIPT_LIMITS.sweepBatch)) {
      const events = activityStatements(database, [mutation.change], actor, '', revision, source, { sql: 'changes() > 0', bindings: [] });
      if (events.length !== 1) throw new Error('Receipt audit metadata exceeded its bound.');
      indexes.push(statements.length); statements.push(mutation.statement, events[0]);
      if (mutation.afterAudit) statements.push(mutation.afterAudit);
    }
    const results = await database.batch(statements);
    // Each guarded statement targets one receipt ID. D1 counts trigger and
    // cascade writes in meta.changes; count the logical mutation only once.
    changed += indexes.reduce((sum, index) => sum + Number(results[index].meta.changes > 0), 0);
  }
  return changed;
}

async function tripAllowed(database: D1Database, user: string, tripId: string) {
  return !!await database.prepare(`SELECT 1 FROM trips t WHERE t.id = ?
    AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
    AND ${identity}`).bind(tripId, user, user, user, user).first();
}

/** Reserve a quota slot and its audit trail before writing image bytes. */
export async function reserveReceipt(database: D1Database, user: string, tripId: string, id: string, now = new Date().toISOString(), image: ImageMetadata = { contentType: '', sizeBytes: 0, sha256: '' }, authorization?: RequestWriteAuthorization, attempt?: UploadAttempt) {
  const fence = requestFence(authorization, user);
  const { actor, revision } = await auditContext(database, user);
  const row: ReceiptRow = { id, owner: user, trip_id: tripId, created_at: now, state: 'pending', content_type: image.contentType, size_bytes: image.sizeBytes, sha256: image.sha256, legacy_cleanup_after: '' };
  const attemptGuard = attempt ? ` AND ? > ${DB_NOW_MS}
    AND NOT EXISTS (SELECT 1 FROM receipt_upload_attempts WHERE owner = ? AND attempt_key = ?)` : '';
  const statement = database.prepare(`
    INSERT INTO receipts (id, owner, trip_id, created_at, state, content_type, size_bytes, sha256)
    SELECT ?, ?, t.id, ?, 'pending', ?, ?, ? FROM trips t WHERE t.id = ?
      AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))
      AND ${identity}
      AND (SELECT COUNT(*) FROM receipts WHERE owner = ?) < ?
      AND (SELECT COUNT(*) FROM receipts WHERE trip_id = t.id) < ?${fence.sql}${attemptGuard}
  `).bind(id, user, now, image.contentType, image.sizeBytes, image.sha256, tripId, user, user, user, user, user, RECEIPT_LIMITS.perUser, RECEIPT_LIMITS.perTrip, ...fence.bindings,
    ...(attempt ? [attempt.expiresAt, user, attempt.key] : []));
  // Receipt, audit event and attempt commit together, before any R2 request.
  const afterAudit = attempt && database.prepare(`INSERT INTO receipt_upload_attempts
    (owner, attempt_key, receipt_id, trip_id, content_type, size_bytes, sha256, expires_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0`)
    .bind(user, attempt.key, id, tripId, image.contentType, image.sizeBytes, image.sha256, attempt.expiresAt);
  if (!await commitReceiptChanges(database, [{ statement, afterAudit, change: change(row, 'create', null, snapshot(row, 'upload-started', actor)) }], actor, revision, 'web')) {
    await refuseIfSignedOut(database, authorization, user);
    if (!await tripAllowed(database, user, tripId)) throw new ReceiptLifecycleError('You no longer have access to this trip.', 403);
    if (attempt) {
      if (attempt.expiresAt <= Date.now()) throw new ReceiptLifecycleError('This receipt upload reference has expired. Review the pending expense before continuing.', 410);
      const replay = await findUploadReplay(database, user, tripId, attempt, image, authorization);
      if (replay) return replay;
    }
    throw new ReceiptLifecycleError(`Receipt storage limit reached (${RECEIPT_LIMITS.perUser} per account, ${RECEIPT_LIMITS.perTrip} per holiday). Remove unused receipts and try again.`, 409);
  }
}

export async function activateReceipt(database: D1Database, user: string, tripId: string, id: string, authorization?: RequestWriteAuthorization) {
  const fence = requestFence(authorization, user);
  const row = await database.prepare("SELECT * FROM receipts WHERE id = ? AND owner = ? AND trip_id = ? AND state = 'pending'").bind(id, user, tripId).first<ReceiptRow>();
  if (!row) throw new ReceiptLifecycleError('The upload or your trip access changed. Try uploading again.', 409);
  const { actor, revision } = await auditContext(database, user);
  const next = { ...row, state: 'active' as const, created_at: new Date().toISOString() };
  const statement = database.prepare(`UPDATE receipts AS r SET state = 'active', created_at = ? WHERE ${baseline}
    AND EXISTS (SELECT 1 FROM trips t WHERE t.id = r.trip_id
      AND (t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?)))
    AND ${identity}${fence.sql}`).bind(next.created_at, ...baselineValues(row), user, user, user, user, ...fence.bindings);
  if (!await commitReceiptChanges(database, [{ statement, change: change(row, 'update', snapshot(row, 'upload-started', actor), snapshot(next, 'upload-complete', actor)) }], actor, revision, 'web')) {
    await refuseIfSignedOut(database, authorization, user);
    throw new ReceiptLifecycleError('The upload or your trip access changed. Try uploading again.', 409);
  }
}

/** Mark only live, unreferenced rows; the financial CAS also checks this state. */
export async function markRemovedReceipts(database: D1Database, user: string, ids: string[], options: { reason?: ReceiptReason; source?: ActivitySource; authorization?: RequestWriteAuthorization } = {}) {
  if (!ids.length) return 0;
  const fence = requestFence(options.authorization, user);
  const rows = await database.prepare(`SELECT r.* FROM receipts r JOIN trips t ON t.id = r.trip_id
    WHERE r.state = 'active' AND r.id IN (SELECT value FROM json_each(?)) AND ${access} AND ${unreferenced} AND ${identity}`)
    .bind(JSON.stringify([...new Set(ids)]), user, user, user, user, user).all<ReceiptRow>();
  if (!rows.results.length) return 0;
  const { actor, revision } = await auditContext(database, user);
  const reason = options.reason || 'receipt-detached';
  return commitReceiptChanges(database, rows.results.map(row => ({
    statement: database.prepare(`UPDATE receipts AS r SET state = 'deleting' WHERE ${baseline}
      AND EXISTS (SELECT 1 FROM trips t WHERE t.id = r.trip_id AND ${access} AND ${unreferenced}) AND ${identity}${fence.sql}`)
      .bind(...baselineValues(row), user, user, user, user, user, ...fence.bindings),
    change: change(row, 'update', snapshot(row, 'upload-complete'), snapshot({ ...row, state: 'deleting' }, reason, actor)),
  })), actor, revision, options.source || 'web');
}

/** Sweep confirmed uploads only; an in-flight R2 put must retain its reservation. */
export async function sweepReceiptOrphans(database: D1Database, user: string, now = Date.now()) {
  const cutoff = new Date(now - RECEIPT_LIMITS.orphanAgeMs).toISOString();
  const rows = await database.prepare(`SELECT r.* FROM receipts r JOIN trips t ON t.id = r.trip_id
    WHERE r.state = 'active' AND ${expired} AND NOT EXISTS(SELECT 1 FROM receipt_restore_holds h WHERE h.receipt_id=r.id AND h.until>?) AND ${access} AND ${unreferenced} AND ${identity}
    ORDER BY r.created_at, r.id LIMIT ?`).bind(cutoff, new Date(now).toISOString(), new Date(now).toISOString(), user, user, user, user, user, RECEIPT_LIMITS.sweepBatch).all<ReceiptRow>();
  if (!rows.results.length) return 0;
  const { revision } = await auditContext(database);
  return commitReceiptChanges(database, rows.results.map(row => ({
    statement: database.prepare(`UPDATE receipts AS r SET state = 'deleting' WHERE ${baseline}
      AND EXISTS (SELECT 1 FROM trips t WHERE t.id = r.trip_id AND ${access} AND ${unreferenced}) AND ${identity} AND NOT EXISTS(SELECT 1 FROM receipt_restore_holds h WHERE h.receipt_id=r.id AND h.until>?)`)
      .bind(...baselineValues(row), user, user, user, user, user, new Date(now).toISOString()),
    change: change(row, 'update', snapshot(row, 'upload-complete'), snapshot({ ...row, state: 'deleting' }, 'orphan-expired', systemActor)),
  })), systemActor, revision, 'system');
}

async function deletionIntent(database: D1Database, row: ReceiptRow) {
  const event = await database.prepare(`SELECT actor_id, actor_name, after_data FROM activity_events
    WHERE trip_id = ? AND entity_type = 'receipt' AND entity_id = ? AND json_extract(after_data, '$.state') = 'deleting'
    ORDER BY sequence DESC LIMIT 1`).bind(row.trip_id, row.id).first<{ actor_id: string; actor_name: string; after_data: string }>();
  if (!event) return { reason: 'cleanup-retry' as ReceiptReason, initiator: undefined };
  const data = JSON.parse(event.after_data) as { reason: ReceiptReason; initiatorId?: string; initiatorName?: string };
  return { reason: data.reason, initiator: { id: data.initiatorId || event.actor_id, displayName: data.initiatorName || event.actor_name } };
}

/** Deletion completes only with an atomic metadata delete and audit record. */
async function purgeReceiptRows(database: D1Database, bucket: R2Bucket, rows: ReceiptRow[]) {
  const { revision } = await auditContext(database);
  let deleted = 0, failed = 0;
  for (let offset = 0; offset < rows.length; offset += 4) {
    await Promise.all(rows.slice(offset, offset + 4).map(async row => {
      try {
        const intent = await deletionIntent(database, row);
        await bucket.delete(key(row.owner, row.id));
        const before = { ...snapshot(row, 'image-deleted', intent.initiator), deletionReason: intent.reason };
        const removed = await commitReceiptChanges(database, [{
          statement: database.prepare(`DELETE FROM receipts AS r WHERE ${baseline}`).bind(...baselineValues(row)),
          change: change(row, 'delete', before, null),
        }], systemActor, revision, 'system');
        deleted += removed;
      } catch { failed++; }
    }));
  }
  return { deleted, failed };
}

export async function purgeDeletingReceipts(database: D1Database, bucket: R2Bucket, user: string, limit: number = RECEIPT_LIMITS.sweepBatch) {
  const boundedLimit = Math.max(1, Math.min(RECEIPT_LIMITS.sweepBatch, Math.floor(limit)));
  const rows = await database.prepare(`SELECT r.* FROM receipts r JOIN trips t ON t.id = r.trip_id
    WHERE r.state = 'deleting' AND ${access} AND ${identity}
    ORDER BY r.created_at, r.id LIMIT ?`).bind(user, user, user, user, user, boundedLimit).all<ReceiptRow>();
  return purgeReceiptRows(database, bucket, rows.results);
}

export async function maintainReceipts(database: D1Database, bucket: R2Bucket, user: string) {
  const marked = await sweepReceiptOrphans(database, user);
  return { marked, ...await purgeDeletingReceipts(database, bucket, user) };
}

export type SystemReceiptMaintenanceOptions = { now?: number; sweepLimit?: number; purgeLimit?: number };
function maintenanceLimit(value: number | undefined) {
  const limit = value ?? RECEIPT_LIMITS.sweepBatch;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > RECEIPT_LIMITS.sweepBatch) throw new Error('Invalid receipt maintenance limit.');
  return limit;
}

/** Server scheduling only: bounded maintenance does not depend on participant visits. */
export async function maintainSystemReceipts(database: D1Database, bucket: R2Bucket, options: SystemReceiptMaintenanceOptions = {}) {
  const now = options.now ?? Date.now(), sweepLimit = maintenanceLimit(options.sweepLimit), purgeLimit = maintenanceLimit(options.purgeLimit);
  if (!Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000) throw new Error('Invalid receipt maintenance time.');
  await pruneUploadAttempts(database, sweepLimit);
  const cutoff = new Date(now - RECEIPT_LIMITS.orphanAgeMs).toISOString(), current = new Date(now).toISOString();
  const rows = await database.prepare(`SELECT r.* FROM receipts r JOIN trips t ON t.id = r.trip_id
    WHERE r.state = 'active' AND (${expired} OR EXISTS(SELECT 1 FROM receipt_restore_holds h WHERE h.receipt_id=r.id AND h.until<=?)) AND NOT EXISTS(SELECT 1 FROM receipt_restore_holds h WHERE h.receipt_id=r.id AND h.until>?) AND ${unreferenced}
    ORDER BY r.created_at, r.id LIMIT ?`).bind(cutoff, current, current, current, sweepLimit).all<ReceiptRow>();
  const { revision } = await auditContext(database);
  const marked = await commitReceiptChanges(database, rows.results.map(row => ({
    statement: database.prepare(`UPDATE receipts AS r SET state = 'deleting' WHERE ${baseline}
      AND EXISTS (SELECT 1 FROM trips t WHERE t.id = r.trip_id AND ${unreferenced}) AND NOT EXISTS(SELECT 1 FROM receipt_restore_holds h WHERE h.receipt_id=r.id AND h.until>?)`).bind(...baselineValues(row),current),
    change: change(row, 'update', snapshot(row, 'upload-complete'), snapshot({ ...row, state: 'deleting' }, 'orphan-expired', systemActor)),
  })), systemActor, revision, 'system');
  const deleting = await database.prepare(`SELECT * FROM receipts WHERE state = 'deleting' ORDER BY created_at, id LIMIT ?`)
    .bind(purgeLimit).all<ReceiptRow>();
  return { marked, ...await purgeReceiptRows(database, bucket, deleting.results) };
}


// A generated receipt UUID is the attempt ID (route.POST never accepts one
// from the client). 0020 gives every writer, including old builds, a day.
// A live request renews independently of R2; DB time, not a client-supplied
// timestamp, determines whether a lease can expire. No running timer is
// required for correctness: a lost lease can never resurrect a retired key.
async function renewUpload(database: D1Database, user: string, tripId: string, id: string, authorization?: RequestWriteAuthorization) {
  const fence = requestFence(authorization, user);
  await database.prepare(`UPDATE receipt_upload_leases SET until=strftime('%Y-%m-%dT%H:%M:%fZ','now','+24 hours')
    WHERE receipt_id=? AND EXISTS(SELECT 1 FROM receipts r WHERE r.id=? AND r.owner=? AND r.trip_id=?
    AND r.state='pending')${fence.sql}`).bind(id, id, user, tripId, ...fence.bindings).run();
}

// Do not remove unaudited legacy entries or ambiguous history. Keep the exact
// same eligibility checks for discovery and the write, including undo holds.
const reclaimable = `r.state='pending'
  AND EXISTS (SELECT 1 FROM trips t WHERE t.id=r.trip_id AND ${unreferenced})
  AND NOT EXISTS (SELECT 1 FROM receipt_restore_holds h WHERE h.receipt_id=r.id AND h.until>?)
  AND EXISTS (SELECT 1 FROM activity_events e WHERE e.trip_id=r.trip_id AND e.entity_type='receipt' AND e.entity_id=r.id
    AND e.action='create' AND json_extract(e.after_data,'$.state')='pending'
    AND json_extract(e.after_data,'$.reason')='upload-started' AND json_extract(e.after_data,'$.uploaderId')=r.owner)
  AND NOT EXISTS (SELECT 1 FROM activity_events e WHERE e.trip_id=r.trip_id AND e.entity_type='receipt' AND e.entity_id=r.id
    AND json_extract(e.after_data,'$.state')='active')`;

async function retireUploads(database: D1Database, current: string, limit: number) {
  const due = `l.until<=? AND l.until<=strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
  const rows = await database.prepare(`SELECT r.*,l.until FROM receipt_upload_leases l INDEXED BY receipt_upload_leases_due_idx
    JOIN receipts r ON r.id=l.receipt_id WHERE ${due} AND ${reclaimable}
    ORDER BY l.until,l.receipt_id LIMIT ?`).bind(current, current, limit).all<ReceiptRow & { until: string }>();
  if (!rows.results.length) return 0;
  const { revision } = await auditContext(database);
  // The trigger persists an immutable proof of retirement in this same
  // transaction. Audit only the reservation deletion, not an R2 completion.
  return commitReceiptChanges(database, rows.results.map(row => ({
    statement: database.prepare(`DELETE FROM receipts AS r WHERE ${baseline}
      AND EXISTS (SELECT 1 FROM receipt_upload_leases l WHERE l.receipt_id=r.id AND l.until=? AND ${due})
      AND ${reclaimable}
      AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='receipt_upload_retire')`)
      .bind(...baselineValues(row), row.until, current, current),
    change: change(row, 'delete', snapshot(row, 'upload-expired', systemActor), null),
  })), systemActor, revision, 'system');
}

// A put can finish after its request has disappeared and after *any* earlier
// delete. Cycle over actual objects rather than polling every retired ID.
// Never infer abandonment from a missing row or an old object alone.
async function reconcileUploads(database: D1Database, bucket: R2Bucket) {
  const scan = await database.prepare(`SELECT cursor,generation FROM receipt_inventory WHERE id=1
    AND EXISTS (SELECT 1 FROM receipt_upload_retirements)`).first<{ cursor: string; generation: number }>();
  if (!scan) return 0;
  const advance = (cursor: string) => database.prepare(`UPDATE receipt_inventory SET cursor=?,generation=generation+1
    WHERE id=1 AND generation=?`).bind(cursor, scan.generation).run();
  let page: R2Objects;
  try {
    page = await bucket.list({ limit: 256, ...(scan.cursor ? { cursor: scan.cursor } : {}) });
    if (page.truncated && (!page.cursor || page.cursor === scan.cursor)) throw new Error('Receipt inventory stalled.');
  } catch (error) {
    // A restored archive can contain an obsolete provider cursor.
    if (scan.cursor) await advance('');
    throw error;
  }
  const objects = new Set(page.objects.map(object => object.key));
  const ids = [...objects].map(path => path.slice(path.lastIndexOf('/') + 1))
    .filter(id => /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(id));
  const matches = ids.length ? (await database.prepare(`SELECT retired.receipt_id, json_extract(e.after_data,'$.uploaderId') AS owner
    FROM json_each(?) ids JOIN receipt_upload_retirements retired ON retired.receipt_id=ids.value
    JOIN activity_events e ON e.sequence=retired.start_sequence
      AND e.entity_type='receipt' AND e.entity_id=retired.receipt_id AND e.action='create'
      AND json_extract(e.after_data,'$.state')='pending' AND json_extract(e.after_data,'$.reason')='upload-started'
    WHERE NOT EXISTS (SELECT 1 FROM receipts r WHERE r.id=retired.receipt_id)
      AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.id=e.trip_id AND (
        json_extract(t.data,'$.billPhotoId')=retired.receipt_id OR EXISTS (SELECT 1 FROM current_receipt_links c
          WHERE c.trip_id=t.id AND c.receipt_id=retired.receipt_id)))
      AND EXISTS (SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='receipt_upload_no_reuse')`)
    .bind(JSON.stringify(ids)).all<{ receipt_id: string; owner: string }>()).results : [];
  const keys = [...new Set(matches.map(row => key(row.owner, row.receipt_id)).filter(path => objects.has(path)))];
  try {
    if (keys.length) await bucket.delete(keys);
  } finally {
    // A failed page comes round again. No permanently failing object should
    // block the rest of the inventory, and competing scans cannot rewind it.
    await advance(page.truncated ? page.cursor : '');
  }
  return keys.length;
}

export async function maintainAbandonedUploads(database: D1Database, bucket: R2Bucket, options: Pick<SystemReceiptMaintenanceOptions, 'now' | 'sweepLimit'> = {}) {
  const current = new Date(options.now ?? Date.now()).toISOString();
  const limit = maintenanceLimit(options.sweepLimit);
  const retired = await retireUploads(database, current, limit);
  const removed = await reconcileUploads(database, bucket);
  return { retired, removed };
}

// A deleted holiday's objects are removed straight away, but each purge row is
// kept for an hour so a later pass also catches an upload still in flight.
const PURGE_RETENTION_MS = 60 * 60 * 1000;
/** Retriable R2 deletion for receipts whose holiday was deleted (no audit: the holiday is gone). */
export async function purgeDeletedTripReceipts(database: D1Database, bucket: R2Bucket, options: { now?: number; limit?: number } = {}) {
  const now = options.now ?? Date.now(), limit = options.limit ?? RECEIPT_LIMITS.sweepBatch;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > RECEIPT_LIMITS.perTrip) throw new Error('Invalid receipt purge limit.');
  const rows = await database.prepare('SELECT receipt_id, owner, created_at FROM receipt_object_purges ORDER BY created_at, receipt_id LIMIT ?')
    .bind(limit).all<{ receipt_id: string; owner: string; created_at: string }>();
  const cutoff = new Date(now - PURGE_RETENTION_MS).toISOString();
  let deleted = 0, failed = 0;
  for (let index = 0; index < rows.results.length; index += 6) {
    await Promise.all(rows.results.slice(index, index + 6).map(async row => {
      try {
        await bucket.delete(key(row.owner, row.receipt_id));
        deleted++;
        if (row.created_at <= cutoff) await database.prepare('DELETE FROM receipt_object_purges WHERE receipt_id = ? AND created_at = ?')
          .bind(row.receipt_id, row.created_at).run();
      } catch { failed++; }
    }));
  }
  return { deleted, failed };
}

/** Upload failure retains a tombstone if object cleanup or completion auditing fails. */
async function abandonUpload(database: D1Database, bucket: R2Bucket, user: string, tripId: string, id: string, now: string, image: ImageMetadata) {
  const existing = await database.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first<ReceiptRow>();
  const { actor: initiator, revision } = await auditContext(database, user);
  // Never undo an active commit after a lost response, recreate a retired
  // attempt or take over a newer reservation. Late bytes use inventory.
  if (existing && existing.owner === user && existing.trip_id === tripId && existing.state === 'pending'
      && existing.created_at === now && existing.sha256 === image.sha256 && existing.size_bytes === image.sizeBytes
      && existing.content_type === image.contentType) {
    await commitReceiptChanges(database, [{
      statement: database.prepare(`UPDATE receipts AS r SET state = 'deleting' WHERE ${baseline}
        AND EXISTS (SELECT 1 FROM trips t WHERE t.id = r.trip_id AND ${unreferenced})`).bind(...baselineValues(existing)),
      change: change(existing, 'update', snapshot(existing, 'upload-started'), snapshot({ ...existing, state: 'deleting' }, 'upload-failed', initiator)),
    }], systemActor, revision, 'system');
  }
  await purgeDeletingReceipts(database, bucket, user);
}

export async function storeReceipt(database: D1Database, bucket: R2Bucket, user: string, tripId: string, id: string, bytes: Uint8Array<ArrayBuffer>, contentType: string, authorization?: RequestWriteAuthorization, attemptKey?: string) {
  const now = new Date().toISOString();
  const image = { contentType, sizeBytes: bytes.byteLength, sha256: await sha256Hex(bytes) };
  const attempt = attemptKey === undefined ? undefined : uploadAttempt(attemptKey);
  if (attempt) {
    const replay = await findUploadReplay(database, user, tripId, attempt, image, authorization);
    if (replay) return replay;
  }
  const replay = await reserveReceipt(database, user, tripId, id, now, image, authorization, attempt);
  if (replay) return replay;
  const heartbeat = setInterval(() => {
    void renewUpload(database, user, tripId, id, authorization).catch(() => {
      console.warn('TripTab could not renew a pending receipt.');
    });
  }, 60 * 60 * 1000);
  try {
    await bucket.put(key(user, id), bytes, { httpMetadata: { contentType } });
    await activateReceipt(database, user, tripId, id, authorization);
  } catch (error) {
    await abandonUpload(database, bucket, user, tripId, id, now, image).catch(() => {
      console.warn('TripTab receipt cleanup needs a retry.');
    });
    // A withdrawn sign-in stays a 401; the abandoned upload above is cleaned up either way.
    if (error instanceof ReceiptLifecycleError || error instanceof AuthError) throw error;
    throw new ReceiptLifecycleError('Receipt storage is temporarily unavailable. Try again.', 503);
  } finally {
    clearInterval(heartbeat);
  }
  return id;
}

export async function deleteReceipt(database: D1Database, bucket: R2Bucket, user: string, id: string, authorization?: RequestWriteAuthorization) {
  const row = await database.prepare(`SELECT r.* FROM receipts r JOIN trips t ON t.id = r.trip_id
    WHERE r.id = ? AND ${access} AND ${identity}`).bind(id, user, user, user, user, user).first<ReceiptRow>();
  if (!row) throw new ReceiptLifecycleError('This receipt is unavailable.', 404);
  if (row.state === 'pending') throw new ReceiptLifecycleError('This receipt is still uploading. Try again shortly.', 409);
  if (row.state === 'active' && !await markRemovedReceipts(database, user, [id], { reason: 'image-deletion', authorization })) {
    await refuseIfSignedOut(database, authorization, user);
    throw new ReceiptLifecycleError('This receipt is still attached to an expense or draft. Remove it from the receipt entry before deleting the image.', 409);
  }
  // Report a failure for the image this request targets. Background cleanup
  // still retries all tombstones and preserves the original deletion intent.
  const target = await database.prepare(`SELECT r.* FROM receipts r JOIN trips t ON t.id = r.trip_id
    WHERE r.id = ? AND r.state = 'deleting' AND ${access} AND ${identity}`).bind(id, user, user, user, user, user).first<ReceiptRow>();
  if (target && (await purgeReceiptRows(database, bucket, [target])).failed) {
    throw new ReceiptLifecycleError('Receipt deletion could not finish. Try again shortly.', 503);
  }
  const remaining = await database.prepare('SELECT state FROM receipts WHERE id = ?').bind(id).first<{ state: string }>();
  return { receiptId: id, deleted: !remaining, pending: !!remaining };
}
