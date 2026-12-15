import { encodeBase64url, sha256Hex } from '@/lib/data-utils';
import { activityStatements, db, ensureProfile, profileWriteAuthorization, failure, MAX_STORED_TRIP_BYTES, readBoundedBody, RequestError, sameOrigin } from '@/lib/store';
import { AuthError, requestWriteAuthorizationSql, requestWriteAuthorized } from '@/lib/auth';
import { DB_NOW_ISO } from '@/lib/receipt-operations';
import { joinedNotification, notifyMembers } from '@/lib/notifications';
import { isBill, parseStoredTrip, travellerFinancialPreview, type Trip } from '@/lib/model';
import { openListGate } from '@/lib/trip-lifecycle';
import { financialFormatRefusal } from '@/lib/financial-format';
import { hasPaymentDetails, payToProblem, type PayTo, type PayToSource } from '@/lib/payment-links';

export const dynamic = 'force-dynamic';
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };
const INVITE_LIFETIME = 7 * 24 * 60 * 60 * 1000;

type Profile = Awaited<ReturnType<typeof ensureProfile>>;
async function explainAuthorizationRefusal(profile: Profile) {
  if (!await requestWriteAuthorized(db(), profileWriteAuthorization(profile), profile.id)) {
    throw new AuthError('Your sign-in changed before this invitation action finished. Sign in again and review the invitation.', 401);
  }
}
type Member = Trip['members'][number];
type Invite = {
  token_hash: string; audit_id: string; trip_id: string; member_id: string; email: string | null;
  expires_at: string; used_by: string | null; created_by: string;
  owner: string; data: string;
};

function identifier(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value || value.length > 100) {
    throw new RequestError(`Choose a valid ${label}.`);
  }
  return value;
}

function tokenValue(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)) {
    throw new RequestError('This invitation link is invalid.', 404);
  }
  return value;
}

function targetEmail(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new RequestError('Enter a valid invitee email address.');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || /[\u0000-\u001f\u007f]/.test(email)) {
    throw new RequestError('Enter a valid invitee email address.');
  }
  return email;
}

async function getInvite(hash: string): Promise<Invite> {
  const invite = await db().prepare(
    'SELECT i.*, t.owner, t.data FROM invites i JOIN trips t ON t.id = i.trip_id WHERE i.token_hash = ?',
  ).bind(hash).first<Invite>();
  if (!invite || invite.owner !== invite.created_by) {
    throw new RequestError('This invitation is no longer available. Ask the trip owner for a new link.', 404);
  }
  return invite;
}

const RESTRICTED_INVITE_MESSAGE = 'This invitation is for a specific email address. Join from a TripTab account that has confirmed that address by opening a link TripTab emailed to it, or ask the organiser for a new link without an email address.';

/**
 * OPUS-07 / package 1.8 review finding 1: the SQL that proves the account owns
 * the mailbox an invitation names. Only auth_credentials.mailbox_verified_at
 * counts: it is set solely when the holder opens a link TripTab emailed to that
 * exact address (confirmation or password reset), for the profile's current
 * address. email_verified_at does not count, because setPassword also fills it
 * from the ChatGPT gateway's claim, and older timestamps have no recorded
 * provenance. A password alone proves nothing either. The gateway address is
 * identity metadata, not mailbox ownership (F-05 is unresolved), so accounts
 * without a confirmed mailbox fail closed and need an unrestricted link.
 */
const VERIFIED_INVITE_EMAIL = `EXISTS (SELECT 1 FROM auth_credentials verified JOIN profiles verified_profile
  ON verified_profile.id = verified.user_id AND verified_profile.email = verified.email
  WHERE verified.user_id = ? AND verified.mailbox_verified_at IS NOT NULL AND lower(verified.email) = lower(?))`;
async function verifiedInviteEmail(email: string, userId: string) {
  return !!await db().prepare(`SELECT ${VERIFIED_INVITE_EMAIL} AS ok`).bind(userId, email).first<{ ok: number }>().then(row => row?.ok);
}

/**
 * Returns 'linked' when the caller is the current member this used invitation
 * linked, or 'open' for an unused invitation the caller may review. Expiry
 * applies to used and unused invitations alike, and a used invitation never
 * reveals anything to anyone else, including the person who used it and has
 * since left (OPUS-07).
 */
async function checkInvite(invite: Invite, profile: Profile): Promise<'linked' | 'open'> {
  if (invite.expires_at <= new Date().toISOString()) {
    throw new RequestError('This invitation has expired. Ask the trip owner for a new link.', 410);
  }
  if (invite.used_by) {
    if (invite.used_by === profile.id && (await membership(invite.trip_id, profile.id))?.member_id === invite.member_id) return 'linked';
    throw new RequestError('This invitation has already been used. Ask the trip owner for a new link.', 409);
  }
  if (invite.email && !await verifiedInviteEmail(invite.email, profile.id)) throw new RequestError(RESTRICTED_INVITE_MESSAGE, 403);
  return 'open';
}

async function membership(tripId: string, userId: string) {
  return db().prepare('SELECT member_id FROM memberships WHERE trip_id = ? AND user_id = ?')
    .bind(tripId, userId).first<{ member_id: string }>();
}

function inviteMember(invite: Invite): { trip: Trip; member: Member } {
  const trip = parseStoredTrip(JSON.parse(invite.data));
  const member = trip.members.find(value => value.id === invite.member_id);
  if (!member) throw new RequestError('This traveller is no longer on the trip. Ask for a new invitation.', 409);
  return { trip, member };
}

/**
 * What the joiner reviews: every saved destination, exactly as stored, with the
 * supplier attribution as recorded (review finding 5: never the supplier's
 * current name) and any reason the details can't be kept as they are (finding 6).
 */
function inheritedPaymentDetails(member: Member): { payTo: PayTo; source: PayToSource | null; problem: string | null } {
  return { payTo: member.payTo!, source: member.payToSource ?? null, problem: payToProblem(member.payTo) };
}

async function managementId(hash: string) {
  // The management reference is a separate digest. It cannot redeem the link
  // and never exposes the raw invitation token or its stored authentication hash.
  return `invite_${await sha256Hex(`triptab-invite-management:${hash}`)}`;
}

async function historySnapshot(invite: Invite) {
  return sha256Hex(`triptab-invite-history:${JSON.stringify([invite.token_hash, invite.trip_id, invite.member_id, invite.data])}`);
}

async function checkTripOwner(tripId: string, profile: Profile) {
  const row = await db().prepare('SELECT owner FROM trips WHERE id = ?')
    .bind(tripId).first<{ owner: string }>();
  if (!row || row.owner !== profile.id) throw new RequestError('Only the trip owner can manage invitations.', 403);
}

type TravellerSnapshot = { id: string; name: string; email: string | null };
function travellerSnapshot(id: string, name: unknown, email: unknown): TravellerSnapshot {
  // Invitation gates bind only this small identity, never the receipt/chat JSON.
  if (typeof name !== 'string' || !name || name.length > 50
    || (email !== null && (typeof email !== 'string' || email.length > 320))) {
    throw new RequestError('This traveller’s profile needs updating before managing invitations.', 409);
  }
  return { id, name, email: email as string | null };
}

async function ownerTraveller(tripId: string, memberId: string, profile: Profile) {
  const row = await db().prepare(`
    SELECT t.owner, json_extract(j.value, '$.id') AS member_id,
      json_extract(j.value, '$.name') AS member_name, json_extract(j.value, '$.email') AS member_email,
      json_extract(j.value, '$.userId') AS member_user_id
    FROM trips t LEFT JOIN json_each(t.data, '$.members') j ON json_extract(j.value, '$.id') = ?
    WHERE t.id = ?
  `).bind(memberId, tripId).first<{ owner: string; member_id: string | null; member_name: unknown; member_email: unknown; member_user_id: string | null }>();
  if (!row || row.owner !== profile.id) throw new RequestError('Only the trip owner can manage invitations.', 403);
  if (!row.member_id) throw new RequestError('Choose a traveller who is already on this trip.');
  if (row.member_user_id !== null) throw new RequestError('This traveller is already linked to an account.', 409);
  return travellerSnapshot(row.member_id, row.member_name, row.member_email);
}

type InvitationRow = { token_hash: string; audit_id: string; member_id: string; email: string | null; expires_at: string; member_name: string; member_email: string | null };
async function activeInvitations(tripId: string, profile: Profile) {
  const now = new Date().toISOString();
  return (await db().prepare(`
    SELECT i.token_hash, i.audit_id, i.member_id, i.email, i.expires_at,
      json_extract(j.value, '$.name') AS member_name, json_extract(j.value, '$.email') AS member_email
    FROM invites i JOIN trips t ON t.id = i.trip_id JOIN json_each(t.data, '$.members') j
    WHERE i.trip_id = ? AND t.owner = ? AND i.created_by = t.owner
      AND i.used_by IS NULL AND i.expires_at > ?
      AND json_extract(j.value, '$.id') = i.member_id AND json_extract(j.value, '$.userId') IS NULL
      AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.member_id = i.member_id)
    ORDER BY i.expires_at DESC, i.token_hash LIMIT 201
  `).bind(tripId, profile.id, now).all<InvitationRow>()).results;
}

async function listInvitations(tripId: string, profile: Profile) {
  await checkTripOwner(tripId, profile);
  const rows = await activeInvitations(tripId, profile);
  const invitations = await Promise.all(rows.slice(0, 200).map(async row => ({
    id: await managementId(row.token_hash), memberId: row.member_id, memberName: row.member_name,
    email: row.email, expiresAt: row.expires_at,
  })));
  return Response.json({ invitations, hasMore: rows.length > 200 }, { headers: PRIVATE_HEADERS });
}

export async function GET(request: Request) {
  // R01: the invitation preview carries the traveller's cost shares, payments and net balances. The invitation
  // list (mode=list) carries no money and is not gated.
  if (!new URL(request.url).searchParams.has('mode')) {
    const refused = financialFormatRefusal(request);
    if (refused) return refused;
  }
  try {
    const profile = await ensureProfile(request);
    const params = new URL(request.url).searchParams;
    if (params.has('mode')) {
      if (params.getAll('mode').length !== 1 || params.get('mode') !== 'list' || params.getAll('tripId').length !== 1 || params.has('token')) {
        throw new RequestError('Choose a valid invitation list.');
      }
      return await listInvitations(identifier(params.get('tripId'), 'trip'), profile);
    }
    if (params.getAll('token').length !== 1) throw new RequestError('This invitation link is invalid.', 404);
    const invite = await getInvite(await sha256Hex(tokenValue(params.get('token'))));
    const state = await checkInvite(invite, profile);
    const { trip, member } = inviteMember(invite);
    if (state === 'linked') {
      // The current member this link joined: a way back to the trip, never a financial preview.
      return Response.json({ tripId: invite.trip_id, tripName: trip.name, memberName: member.name,
        ...(trip.kind === 'bill' ? { kind: trip.kind } : {}), alreadyMember: true, expiresAt: invite.expires_at }, { headers: PRIVATE_HEADERS });
    }
    if (member.userId && member.userId !== profile.id) {
      throw new RequestError('This traveller has already joined. Ask the trip owner for a new invitation.', 409);
    }
    const linked = await membership(invite.trip_id, profile.id);
    return Response.json({
      tripId: invite.trip_id, tripName: trip.name, memberName: member.name,
      ...(trip.kind === 'bill' ? { kind: trip.kind } : {}),
      alreadyMember: invite.owner === profile.id || Boolean(linked), expiresAt: invite.expires_at,
      history: travellerFinancialPreview(trip, member.id), historySnapshot: await historySnapshot(invite),
      // OPUS-06: details already recorded for this traveller, and who entered them,
      // so the joiner keeps or removes them knowingly. The history snapshot pins them.
      ...(hasPaymentDetails(member.payTo) ? { paymentDetails: inheritedPaymentDetails(member) } : {}),
    }, { headers: PRIVATE_HEADERS });
  } catch (error) {
    return failure(error);
  }
}

async function invitationRevision(database: D1Database) {
  await database.prepare("INSERT OR IGNORE INTO sync_state (id, revision, last_write) VALUES (1, 0, '')").run();
  const state = await database.prepare('SELECT revision FROM sync_state WHERE id = 1').first<{ revision: number }>();
  if (!state) throw new RequestError('Trip storage is temporarily unavailable.', 503);
  return state;
}

async function invitationSnapshot(invite: Pick<Invite, 'audit_id' | 'token_hash' | 'member_id' | 'email' | 'expires_at'>, memberName: string, status: 'pending' | 'accepted' | 'expired') {
  // Old rows written during rollout may retain the migration's empty default.
  // The fallback is a separate, non-redeemable digest, never a token/hash.
  return {
    id: invite.audit_id || await managementId(invite.token_hash),
    memberId: invite.member_id, memberName, expiresAt: invite.expires_at,
    emailRestricted: Boolean(invite.email), status,
  };
}

async function createInvite(request: Request, profile: Profile, body: Record<string, unknown>) {
  const authorization = requestWriteAuthorizationSql(profileWriteAuthorization(profile), profile.id);
  const tripId = identifier(body.tripId, 'trip');
  const memberId = identifier(body.memberId, 'traveller');
  const email = targetEmail(body.email);
  const database = db();
  const member = await ownerTraveller(tripId, memberId, profile);
  const token = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
  const hash = await sha256Hex(token);
  const auditId = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + INVITE_LIFETIME).toISOString();
  const previous = (await database.prepare(`
    SELECT token_hash, audit_id, member_id, email, expires_at, created_by FROM invites
    WHERE trip_id = ? AND member_id = ? AND used_by IS NULL ORDER BY token_hash
  `).bind(tripId, memberId).all<InvitationRow & { created_by: string }>()).results;
  const changes = await Promise.all(previous.map(async row => {
    const before = await invitationSnapshot(row, member.name, row.expires_at > new Date().toISOString() ? 'pending' : 'expired');
    return { tripId, entityType: 'invite' as const, entityId: before.id, action: 'update' as const, before, after: { ...before, status: 'revoked', reason: 'replaced' } };
  }));
  const after = { id: auditId, memberId, memberName: member.name, expiresAt, emailRestricted: Boolean(email), status: 'pending' };
  // Issuing a link does not change the financial ledger. Its own snapshots
  // guard the write, so unrelated expenses or chat cannot invalidate this action.
  const createdGate = { sql: 'EXISTS (SELECT 1 FROM invites WHERE token_hash = ? AND audit_id = ?)', bindings: [hash, auditId] };
  const results = await database.batch([
    database.prepare(`
      INSERT INTO invites (token_hash, audit_id, trip_id, member_id, email, expires_at, used_by, created_by)
      SELECT ?, ?, ?, ?, ?, ?, NULL, ? WHERE
        ${authorization.condition}
        AND EXISTS (SELECT 1 FROM trips t WHERE t.id = ? AND t.owner = ?
          AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.member_id = ?)
          AND EXISTS (SELECT 1 FROM json_each(t.data, '$.members') j
            WHERE json_extract(j.value, '$.id') = ? AND json_extract(j.value, '$.userId') IS NULL
              AND json_extract(j.value, '$.name') = ? AND json_extract(j.value, '$.email') IS ?))
        AND (SELECT json_group_array(json_array(i.token_hash, i.audit_id, i.email, i.expires_at, i.created_by))
          FROM (SELECT token_hash, audit_id, email, expires_at, created_by FROM invites
            WHERE trip_id = ? AND member_id = ? AND used_by IS NULL ORDER BY token_hash) i) = ?
    `).bind(hash, auditId, tripId, memberId, email, expiresAt, profile.id, ...authorization.bindings, tripId, profile.id, memberId, memberId, member.name, member.email, tripId, memberId,
      JSON.stringify(previous.map(row => [row.token_hash, row.audit_id, row.email, row.expires_at, row.created_by]))),
    database.prepare(`
      DELETE FROM invites WHERE trip_id = ? AND member_id = ? AND used_by IS NULL AND token_hash <> ?
        AND ${createdGate.sql}
    `).bind(tripId, memberId, hash, ...createdGate.bindings),
    ...activityStatements(database, [...changes, { tripId, entityType: 'invite', entityId: auditId, action: 'create', before: null, after }],
      { id: profile.id, displayName: profile.displayName }, '', 'current', 'web', createdGate),
    database.prepare('SELECT COALESCE((SELECT revision FROM sync_state WHERE id = 1), 0) AS revision'),
  ]);
  if (!results[0].meta.changes) {
    await explainAuthorizationRefusal(profile);
    throw new RequestError('This traveller changed or has already joined. Refresh the trip.', 409);
  }
  const url = new URL('/', request.url);
  url.searchParams.set('invite', token);
  const revision = (results.at(-1)!.results[0] as { revision: number }).revision;
  return Response.json({ url: url.toString(), expiresAt, invitationId: await managementId(hash), revision }, { headers: PRIVATE_HEADERS });
}

async function revokeInvitation(profile: Profile, body: Record<string, unknown>) {
  const authorization = requestWriteAuthorizationSql(profileWriteAuthorization(profile), profile.id);
  const tripId = identifier(body.tripId, 'trip');
  const database = db();
  await checkTripOwner(tripId, profile);
  if (typeof body.invitationId !== 'string' || !/^invite_[a-f0-9]{64}$/.test(body.invitationId)) throw new RequestError('Choose a valid invitation.');
  const rows = await activeInvitations(tripId, profile);
  const references = await Promise.all(rows.map(async row => ({ row, id: await managementId(row.token_hash) })));
  const selected = references.find(value => value.id === body.invitationId)?.row;
  if (!selected) throw new RequestError('This invitation is no longer active. Refresh the invitations.', 409);
  const member = travellerSnapshot(selected.member_id, selected.member_name, selected.member_email);
  const before = await invitationSnapshot(selected, selected.member_name, 'pending');
  const results = await database.batch([
    database.prepare(`
      DELETE FROM invites WHERE token_hash = ? AND audit_id = ? AND trip_id = ? AND member_id = ? AND created_by = ?
        AND used_by IS NULL AND expires_at = ? AND expires_at > ${DB_NOW_ISO} AND email IS ?
        AND ${authorization.condition}
        AND EXISTS (SELECT 1 FROM trips t WHERE t.id = invites.trip_id AND t.owner = ?
          AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.member_id = invites.member_id)
          AND EXISTS (SELECT 1 FROM json_each(t.data, '$.members') j
            WHERE json_extract(j.value, '$.id') = invites.member_id AND json_extract(j.value, '$.userId') IS NULL
              AND json_extract(j.value, '$.name') = ? AND json_extract(j.value, '$.email') IS ?))
    `).bind(selected.token_hash, selected.audit_id, tripId, selected.member_id, profile.id, selected.expires_at, selected.email,
      ...authorization.bindings, profile.id, member.name, member.email),
    // This single lifecycle event immediately follows the conditional delete.
    // Both statements roll back together if audit storage fails.
    ...activityStatements(database, [{ tripId, entityType: 'invite', entityId: before.id, action: 'update', before,
      after: { ...before, status: 'revoked', reason: 'owner' } }], { id: profile.id, displayName: profile.displayName }, '', 'current', 'web', { sql: 'changes() > 0', bindings: [] }),
    database.prepare('SELECT COALESCE((SELECT revision FROM sync_state WHERE id = 1), 0) AS revision'),
  ]);
  if (!results[0].meta.changes) {
    await explainAuthorizationRefusal(profile);
    throw new RequestError('This invitation changed or was already used. Refresh the invitations.', 409);
  }
  const revision = (results.at(-1)!.results[0] as { revision: number }).revision;
  return Response.json({ revoked: true, revision }, { headers: PRIVATE_HEADERS });
}

async function acceptInvite(profile: Profile, body: Record<string, unknown>) {
  const authorization = requestWriteAuthorizationSql(profileWriteAuthorization(profile), profile.id);
  const hash = await sha256Hex(tokenValue(body.token));
  const invite = await getInvite(hash);
  const inviteState = await checkInvite(invite, profile);
  const { member } = inviteMember(invite);
  const linked = await membership(invite.trip_id, profile.id);
  if (inviteState === 'linked') {
    if (!linked || linked.member_id !== invite.member_id || member.userId !== profile.id) {
      throw new RequestError('Your access to this trip changed. Ask its owner for a new invitation.', 409);
    }
    return Response.json({ tripId: invite.trip_id, memberId: invite.member_id, alreadyMember: true }, { headers: PRIVATE_HEADERS });
  }
  if (linked || invite.owner === profile.id) {
    throw new RequestError('Your account is already linked to a traveller on this trip.', 409);
  }
  if (member.userId) throw new RequestError('This traveller has already joined. Ask for a new invitation.', 409);
  if (body.acceptHistory !== true || typeof body.historySnapshot !== 'string' || body.historySnapshot !== await historySnapshot(invite)) {
    throw new RequestError('Review and confirm this traveller’s current financial history before joining.', 409);
  }

  // OPUS-06: payment details recorded before this person joined become theirs
  // only by an explicit choice, made against the same snapshot the history
  // consent pins (the commit compares the whole stored trip, so nobody can
  // substitute other details between this review and the write).
  const inherited = hasPaymentDetails(member.payTo);
  if (inherited && body.paymentDetails !== 'keep' && body.paymentDetails !== 'clear') {
    throw new RequestError(`Choose whether to keep or remove the payment details already saved for ${member.name} before joining.`, 409);
  }
  const unsafe = inherited ? payToProblem(member.payTo) : null;
  if (unsafe && body.paymentDetails === 'keep') {
    throw new RequestError(`The payment details saved for ${member.name} can’t be kept as they are. ${unsafe} Remove them now and add your own after joining.`, 409);
  }

  const accountEmail = profile.email.trim().toLowerCase();
  // Preserve the stored financial representation; parsing for validation may
  // supply defaults that must not become an incidental invitation change.
  const nextTrip = JSON.parse(invite.data) as Trip;
  const joinedAt = new Date().toISOString();
  let joined: Member | undefined;
  nextTrip.members = nextTrip.members.map(value => {
    if (value.id !== invite.member_id) return value;
    const next: Member = { ...value, userId: profile.id, email: accountEmail };
    // Review finding 2: endorsement belongs to the joining account; who supplied
    // the details stays exactly as recorded. Clearing removes both.
    if (inherited && body.paymentDetails === 'clear') { delete next.payTo; delete next.payToSource; delete next.payToEndorsement; }
    else if (inherited) next.payToEndorsement = { account: profile.id, name: value.name.slice(0, 80), at: joinedAt };
    else { delete next.payToSource; delete next.payToEndorsement; }
    return joined = next;
  });
  if (!joined) throw new RequestError('This traveller is no longer on the trip. Ask for a new invitation.', 409);
  const nextData = JSON.stringify(nextTrip);
  if (new TextEncoder().encode(nextData).byteLength > MAX_STORED_TRIP_BYTES) {
    throw new RequestError('This holiday has too much stored receipt or payment content to link another account. Ask its owner to reduce that content before joining.', 413);
  }
  const database = db();
  const state = await invitationRevision(database);
  const marker = crypto.randomUUID();
  const before = await invitationSnapshot(invite, member.name, 'pending');
  // F1: joining adds this trip to the account's open list, so the per-kind limit
  // (50 holidays, 100 bills) is part of the admitting statement below.
  const openList = openListGate(profile.id, isBill(nextTrip));
  // A compare-and-swap protects the trip JSON and invalidates any ledger loaded
  // before this join. Every subsequent statement is guarded by this batch marker.
  const results = await database.batch([
    database.prepare(`
      UPDATE sync_state SET revision = revision + 1, last_write = ?
      WHERE id = 1 AND revision = ? AND ${authorization.condition} AND ${openList.condition} AND EXISTS (
        SELECT 1 FROM invites i JOIN trips t ON t.id = i.trip_id
        WHERE i.token_hash = ? AND i.audit_id = ? AND i.trip_id = ? AND i.member_id = ? AND i.created_by = ? AND i.email IS ?
          AND i.used_by IS NULL AND i.expires_at = ? AND i.expires_at > ${DB_NOW_ISO}
          AND (i.email IS NULL OR (lower(i.email) = ? AND ${VERIFIED_INVITE_EMAIL.replace('lower(?)', 'lower(i.email)')}))
          AND t.owner = i.created_by AND t.owner <> ?
          AND t.data = ?
          AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND (m.user_id = ? OR m.member_id = i.member_id))
          AND EXISTS (SELECT 1 FROM json_each(t.data, '$.members') j
            WHERE json_extract(j.value, '$.id') = i.member_id AND json_extract(j.value, '$.userId') IS NULL)
      )
    `).bind(marker, state.revision, ...authorization.bindings, ...openList.bindings, hash, invite.audit_id, invite.trip_id, invite.member_id, invite.created_by, invite.email,
      invite.expires_at, accountEmail, profile.id, profile.id, invite.data, profile.id),
    database.prepare(`
      UPDATE invites SET used_by = ? WHERE token_hash = ? AND used_by IS NULL
        AND EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND last_write = ?)
    `).bind(profile.id, hash, marker),
    database.prepare(`
      INSERT INTO memberships (trip_id, user_id, member_id)
      SELECT trip_id, ?, member_id FROM invites WHERE token_hash = ? AND used_by = ?
        AND EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND last_write = ?)
    `).bind(profile.id, hash, profile.id, marker),
    database.prepare(`
      UPDATE trips SET data = ?
      WHERE id = ? AND EXISTS (SELECT 1 FROM sync_state WHERE id = 1 AND last_write = ?)
        AND EXISTS (SELECT 1 FROM invites WHERE token_hash = ? AND used_by = ? AND trip_id = trips.id)
    `).bind(nextData, invite.trip_id, marker, hash, profile.id),
    ...activityStatements(database, [
      { tripId: invite.trip_id, entityType: 'invite', entityId: before.id, action: 'update', before, after: { ...before, status: 'accepted' } },
      { tripId: invite.trip_id, entityType: 'member', entityId: invite.member_id, action: 'update', before: { ...member }, after: { ...joined } },
    ], { id: profile.id, displayName: profile.displayName }, marker, state.revision + 1),
  ]);
  if (!results[0].meta.changes) {
    await explainAuthorizationRefusal(profile);
    // Simultaneous clicks from the same account can safely return the first claim.
    const latest = await getInvite(hash);
    const current = await membership(invite.trip_id, profile.id);
    if (latest.used_by === profile.id && current?.member_id === invite.member_id) {
      return Response.json({ tripId: invite.trip_id, memberId: invite.member_id, alreadyMember: true }, { headers: PRIVATE_HEADERS });
    }
    // Name the limit when it is why the join was refused; nothing was written.
    if (await openList.count(database) >= openList.limit) throw new RequestError(openList.message, 409);
    throw new RequestError('The trip or invitation changed. Refresh before joining again.', 409);
  }
  const notification = joinedNotification(profile.displayName, nextTrip.name, nextTrip.kind);
  await notifyMembers(invite.trip_id, profile.id, notification.title, notification.body).catch(() => {
    console.warn('The traveller joined but its notification could not be queued.');
  });
  return Response.json({
    tripId: invite.trip_id, memberId: invite.member_id, alreadyMember: false, revision: state.revision + 1,
  }, { headers: PRIVATE_HEADERS });
}

export async function POST(request: Request) {
  // R01: accepting reads and writes the invited trip's money (the traveller confirms its history), so every invitation
  // write is refused for a bundle that cannot read it, before authentication, reads or writes.
  const refused = financialFormatRefusal(request);
  if (refused) return refused;
  try {
    try { sameOrigin(request); }
    catch { throw new RequestError('Invitation requests must come from TripTab.', 403); }
    const profile = await ensureProfile(request);
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new RequestError('Send valid invitation details.', 415);
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 4096)));
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError('Enter valid invitation details.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError('Enter valid invitation details.');
    const details = body as Record<string, unknown>;
    if (details.mode === 'create') return await createInvite(request, profile, details);
    if (details.mode === 'accept') return await acceptInvite(profile, details);
    if (details.mode === 'revoke') return await revokeInvitation(profile, details);
    throw new RequestError('Choose a valid invitation action.');
  } catch (error) {
    return failure(error);
  }
}
