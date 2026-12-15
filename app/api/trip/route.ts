import { bucket, db, ensureProfile, profileWriteAuthorization, failure, readBoundedBody, RequestError, sameOrigin } from '@/lib/store';
import { notifyMember, notifyMembers } from '@/lib/notifications';
import { purgeDeletedTripReceipts } from '@/lib/receipt-lifecycle';
import { financialFormatRefusal } from '@/lib/financial-format';
import { addConnectedMember, confirmPaymentDetails, discardEmptyBill, deleteTrip, leaveTrip, listArchivedTripData, listArchivedTrips, listConnections, listDeletedBills, purgeDeletedBill, restoreDeletedBill, setTripArchived, transferTripOwnership } from '@/lib/trip-lifecycle';

export const dynamic = 'force-dynamic';
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };

export async function GET(request: Request) {
  try {
    const refused = new URL(request.url).searchParams.get('mode') === 'archived-data' ? financialFormatRefusal(request) : null;
    if (refused) return refused;
    const profile = await ensureProfile(request);
    const params = new URL(request.url).searchParams;
    if (![...params.keys()].every(key => key === 'mode') || [...params.keys()].length !== 1) throw new RequestError('Choose a valid holiday list.');
    // R02: name the account each private list was read for, so a client whose
    // session changed in another tab can discard it.
    const headers = { ...PRIVATE_HEADERS, 'X-TripTab-Account': profile.id };
    // F-04: people the account already shares a holiday or bill with (names only).
    if (params.get('mode') === 'connections') return Response.json({ people: await listConnections(db(), profile.id) }, { headers });
    // F-05: read-only archived holidays and bills for Activity and People.
    if (params.get('mode') === 'archived-data') return Response.json({ trips: await listArchivedTripData(db(), profile.id) }, { headers });
    // F-14: the account's own deleted bills that can still be restored.
    if (params.get('mode') === 'deleted') return Response.json({ bills: await listDeletedBills(db(), profile.id) }, { headers });
    if (params.get('mode') !== 'archived') throw new RequestError('Choose a valid holiday list.');
    return Response.json({ trips: await listArchivedTrips(db(), profile.id) }, { headers });
  } catch (error) {
    return failure(error);
  }
}

export async function POST(request: Request) {
  try {
    try { sameOrigin(request); }
    catch { throw new RequestError('Holiday requests must come from TripTab.', 403); }
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') throw new RequestError('Send valid holiday details.', 415);
    const profile = await ensureProfile(request);
    let body: unknown;
    try { body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 4096))); }
    catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError('Send valid holiday details.');
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new RequestError('Send valid holiday details.');
    const details = body as Record<string, unknown>;
    const actor = { id: profile.id, displayName: profile.displayName, authorization: profileWriteAuthorization(profile) };
    const respond = (value: Record<string, unknown>) => Response.json(value, { headers: PRIVATE_HEADERS });
    switch (details.action) {
      case 'archive':
      case 'restore':
        return respond(await setTripArchived(db(), actor, details.tripId, details.action === 'archive'));
      case 'leave': {
        const result = await leaveTrip(db(), actor, details.tripId);
        await notifyMembers(String(details.tripId), profile.id, result.tripName,
          `${profile.displayName} left the ${result.kind === 'bill' ? 'bill' : 'holiday'}. ${result.memberName}’s expenses and balance stay on it.`).catch(() => {
          console.warn('TripTab could not queue a holiday update notification.');
        });
        return respond({ left: true });
      }
      case 'add-connected': {
        const result = await addConnectedMember(db(), actor, details.tripId, details.memberId, details.accountId);
        await notifyMember(String(details.tripId), profile.id, result.memberId, result.tripName,
          `${profile.displayName} added you to the bill “${result.tripName}”. Open it to see your share; you can leave it from its options.`).catch(() => {
          console.warn('TripTab could not queue a bill notification.');
        });
        return respond({ added: true, memberId: result.memberId });
      }
      case 'confirm-payment-details':
        return respond(await confirmPaymentDetails(db(), actor, details.tripId, details.payTo));
      case 'transfer': {
        const result = await transferTripOwnership(db(), actor, details.tripId, details.memberId);
        await notifyMembers(String(details.tripId), profile.id, result.tripName,
          `${profile.displayName} made ${result.memberName} the ${result.kind === 'bill' ? 'bill' : 'holiday'} owner.`).catch(() => {
          console.warn('TripTab could not queue a holiday update notification.');
        });
        return respond({ ownerId: result.ownerId });
      }
      case 'restore-deleted':
        return respond(await restoreDeletedBill(db(), actor, details.tripId));
      case 'purge-deleted': {
        await purgeDeletedBill(db(), actor, details.tripId);
        await Promise.resolve().then(() => purgeDeletedTripReceipts(db(), bucket(), { limit: 200 })).catch(() => {
          console.warn('TripTab removed the bill; receipt image cleanup will retry.');
        });
        return respond({ deleted: true });
      }
      case 'discard':
      case 'delete': {
        const result = details.action === 'discard' ? await discardEmptyBill(db(), actor, details.tripId)
          : await deleteTrip(db(), actor, details.tripId, details.confirmName);
        // A deleted bill keeps its photos until it is removed for good.
        if (result.restorable) return respond({ deleted: true, restorable: true });
        // The deletion is committed; image cleanup that fails here is retried
        // by scheduled maintenance from the durable purge records.
        await Promise.resolve().then(() => purgeDeletedTripReceipts(db(), bucket(), { limit: 200 })).catch(() => {
          console.warn('TripTab deleted the holiday; receipt image cleanup will retry.');
        });
        return respond({ deleted: true });
      }
      default: throw new RequestError('Choose a valid holiday action.');
    }
  } catch (error) {
    return failure(error);
  }
}
