import { decodeJsonBody, jsonObject } from '@/lib/request-body';
import {
  ensureProfile,
  profileWriteAuthorization,
  failure,
  readBoundedBody,
  readLedger,
  RequestError,
  sameOrigin,
  writeLedger,
} from '@/lib/store';
import { prepareImportedTrip } from '@/lib/import-ledger';
import { financialFormatRefusal } from '@/lib/financial-format';
import { isBill, MAX_OPEN_BILLS, MAX_OPEN_HOLIDAYS } from '@/lib/model';
import { TRIPTAB_IMPORT_REQUEST_BYTES } from '@/lib/import-export-limits';
export async function POST(request: Request) {
  // R01: an import writes ledger money, so an undeclared or other-format bundle is refused before parsing or writing.
  const refused = financialFormatRefusal(request);
  if (refused) return refused;
  try {
    sameOrigin(request);
    const actor = await ensureProfile(request);
    const body = jsonObject(decodeJsonBody(await readBoundedBody(request, TRIPTAB_IMPORT_REQUEST_BYTES)));
    if (body.accountId !== actor.id)
      throw new RequestError('Sign in again before importing.', 409);
    const { memberId } = body;
    if (typeof memberId !== 'string') throw new RequestError('Choose your traveller in the imported holiday.');
    const trip = prepareImportedTrip(body.trip, memberId);
    for (let attempt = 0; attempt < 3; attempt++) {
      const fresh = await readLedger(actor.id);
      if (fresh.data.trips.some((value) => value.id === trip.id))
        return Response.json(
          { tripId: trip.id },
          { headers: { 'Cache-Control': 'private, no-store' } },
        );
      const bill = isBill(trip);
      const limit = bill ? MAX_OPEN_BILLS : MAX_OPEN_HOLIDAYS;
      if (fresh.data.trips.filter(value => isBill(value) === bill).length >= limit)
        throw new RequestError(bill
          ? `You already have ${MAX_OPEN_BILLS} open bills. Remove one from your list before importing another.`
          : `You already have ${MAX_OPEN_HOLIDAYS} open holidays. Archive one before importing another.`);
      try {
        await writeLedger(
          actor.id,
          { trips: [...fresh.data.trips, trip] },
          fresh.revision,
          {
            authorization: profileWriteAuthorization(actor),
            preserveCalculationRules: true,
            ownerMemberIds: { [trip.id]: memberId },
          },
        );
        return Response.json(
          { tripId: trip.id },
          { headers: { 'Cache-Control': 'private, no-store' } },
        );
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error.message !== 'CONFLICT' ||
          attempt === 2
        )
          throw error;
      }
    }
    throw new RequestError(
      'Your holidays keep changing. Retry import shortly.',
      409,
    );
  } catch (error) {
    return failure(error);
  }
}
