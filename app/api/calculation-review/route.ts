import { financialFormatRefusal, reviewedFinancialFormat } from '@/lib/financial-format';
import { db, ensureProfile, failure, readLedger, RequestError } from '@/lib/store';

export async function GET(request: Request) {
  const refused = financialFormatRefusal(request);
  if (refused) return refused;
  try {
    if (!reviewedFinancialFormat) throw new RequestError('Calculation review is unavailable.', 404);
    const profile = await ensureProfile(request);
    const params = new URL(request.url).searchParams;
    const tripId = params.get('tripId');
    const expenseId = params.get('expenseId');
    if (!tripId || !expenseId || tripId.length > 100 || expenseId.length > 100) throw new RequestError('Choose a saved expense.');
    const { data, revisions } = await readLedger(profile.id);
    if (!data.trips.some(trip => trip.id === tripId && trip.expenses.some(expense => expense.id === expenseId))) {
      throw new RequestError('This expense is unavailable.', 404);
    }
    const revision = revisions[tripId];
    const pending = await db().prepare(`SELECT a.review_data AS data, a.proposal FROM calculation_approvals a
      JOIN trips t ON t.id=a.trip_id AND t.revision=a.trip_revision
      JOIN memberships m ON m.trip_id=a.trip_id AND m.user_id=?
      WHERE a.trip_id=? AND a.trip_revision=? AND a.expense_id=? AND a.review_data IS NOT NULL
      AND a.approved_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')
      ORDER BY a.approved_at DESC, a.proposal LIMIT 1`).bind(profile.id, tripId, revision, expenseId)
      .first<{ data: string; proposal: string }>();
    return Response.json(pending ? { revision, fields: JSON.parse(pending.data), fingerprint: pending.proposal } : null,
      { headers: { 'Cache-Control': 'private, no-store', 'X-TripTab-Account': profile.id } });
  } catch (error) { return failure(error); }
}
