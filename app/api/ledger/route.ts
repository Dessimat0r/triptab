import { decodeJsonBody, jsonObject, RequestError } from '@/lib/request-body';
import { allocationReadMode, db, readLedgerSnapshot, writeLedger, writeTrips, sameOrigin, failure, readBoundedBody, ensureProfile, profileWriteAuthorization } from '@/lib/store';
import { ledgerEtagForSnapshot, ledgerTagMatches, readLedgerFreshness } from '@/lib/ledger-freshness';
import { financialFormatRefusal, reviewedFinancialFormat } from '@/lib/financial-format';

export const dynamic = 'force-dynamic';

export async function GET(r: Request) {
  // R01: a bundle that cannot read scoped discounts never receives the ledger.
  const refused = financialFormatRefusal(r);
  if (refused) return refused;
  try {
    const profile = await ensureProfile(r);
    const condition = r.headers.get('if-none-match');
    if (condition && !reviewedFinancialFormat && !allocationReadMode()) {
      const current = await readLedgerFreshness(db(), profile.id);
      if (ledgerTagMatches(condition, current.etag)) return new Response(null, { status: 304,
        headers: { 'Cache-Control': 'private, no-store', ETag: current.etag, 'X-Ledger-Revision': String(current.revision), 'X-TripTab-Account': profile.id } });
    }
    // A changed conditional request takes a new complete snapshot: never attach
    // an earlier metadata tag to data that another writer changed in between.
    const { data, revision, revisions, freshness } = await readLedgerSnapshot(profile.id);
    const tag = await ledgerEtagForSnapshot(freshness);
    return Response.json({ data, revision, revisions }, { headers: { 'Cache-Control': 'private, no-store', ETag: tag, 'X-Ledger-Revision': String(revision), 'X-TripTab-Account': profile.id } });
  } catch (e) {
    return failure(e);
  }
}

export async function HEAD(request: Request) {
  const refused = financialFormatRefusal(request);
  if (refused) return refused;
  try {
    const profile = await ensureProfile(request);
    const checked = reviewedFinancialFormat || allocationReadMode() ? await readLedgerSnapshot(profile.id) : null;
    const current = checked ? { revision: checked.revision, etag: await ledgerEtagForSnapshot(checked.freshness) }
      : await readLedgerFreshness(db(), profile.id);
    return new Response(null, { status: ledgerTagMatches(request.headers.get('if-none-match'), current.etag) ? 304 : 200,
      headers: { 'Cache-Control': 'private, no-store', ETag: current.etag, 'X-Ledger-Revision': String(current.revision), 'X-TripTab-Account': profile.id } });
  } catch (error) {
    const result = failure(error);
    return new Response(null, { status: result.status, headers: result.headers });
  }
}

export async function POST(r: Request) {
  // R01: nor can it write, so a gross-price suggestion is never committed.
  const refused = financialFormatRefusal(r);
  if (refused) return refused;
  try {
    sameOrigin(r);
    const profile = await ensureProfile(r);
    const expectedAccount = r.headers.get('X-TripTab-Account');
    if (expectedAccount !== null && expectedAccount !== profile.id) {
      throw new RequestError('Sign in to the account that opened this payment.', 403);
    }
    const fields = jsonObject(decodeJsonBody(await readBoundedBody(r, 2_000_000), 'Send valid ledger details.', true));
    // Use the write's one coherent response snapshot: a later independent tag
    // read could label this body with another participant's newer changes.
    // F-16: a save that names its trips' revisions conflicts only on those trips.
    // Older clients still send the whole ledger against the global revision.
    const approval = r.headers.get('X-TripTab-Correction');
    const correction = approval && expectedAccount === profile.id ? { correction: approval } : {};
    const { data, revision, revisions, freshness } = fields.tripRevisions !== undefined
      ? await writeTrips(profile.id, fields.data, fields.tripRevisions, { ...correction, authorization: profileWriteAuthorization(profile) })
      : await writeLedger(profile.id, fields.data, fields.revision, { includeFreshness: true, authorization: profileWriteAuthorization(profile) });
    const etag = await ledgerEtagForSnapshot(freshness);
    return Response.json({ data, revision, revisions }, { headers: { 'Cache-Control': 'private, no-store', ETag: etag,
      'X-Ledger-Revision': String(revision), 'X-TripTab-Account': profile.id } });
  } catch (e) {
    return failure(e);
  }
}
