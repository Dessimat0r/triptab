import { FINANCIAL_COPY_COLUMN, spreadsheetCell, type FinancialCsvCopy } from '@/lib/financial-csv-copy';
import { checkAllocationRead, db, failure, owner, readActivity, RequestError } from '@/lib/store';
import { expenseShares, expenseTotal, decodeStoredTrip, total, type Trip } from '@/lib/model';
import { decodeStoredTripLanguagePreferences, type TripLanguagePreferences } from '@/lib/receipt-languages';
import { financialFormatRefusal } from '@/lib/financial-format';
import { readAccountActivity } from '@/lib/audit';
import { readSavedOffers } from '@/lib/saved-offer-rules';
import { TRIPTAB_EXPORT_FILE_BYTES } from '@/lib/import-export-limits';

export const dynamic = 'force-dynamic';

const MAX_SNAPSHOT_BYTES = 4 * 1024 * 1024;
const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff' };
const ACCESS = '(t.owner = ? OR EXISTS (SELECT 1 FROM memberships m WHERE m.trip_id = t.id AND m.user_id = ?))';
type ProfileRow = { id: string; email: string; display_name: string; created_at: string };
type TripRow = { revision: number; id: string; owner: string; data: string };

function csvCell(value: unknown, reversible: boolean): string {
  let text = value === null || value === undefined ? '' : String(value);
  // Quoting handles CSV structure; a leading apostrophe separately prevents
  // spreadsheet formula execution, including formulas hidden behind whitespace.
  if (typeof value !== 'number') text = spreadsheetCell(text, reversible);
  return `"${text.replaceAll('"', '""')}"`;
}
function csv(rows: unknown[][], reversible = false): string { return rows.map(row => row.map(value => csvCell(value, reversible)).join(',')).join('\r\n') + '\r\n'; }
function decimal(amount: number | undefined): string | undefined { return amount === undefined ? undefined : (amount / 100).toFixed(2); }
function utc(value: string): string { return new Date(value).toISOString(); }

// Downloads may be forwarded outside a holiday. Copy structured contact
// fields only for the account explicitly linked in that particular snapshot,
// plus unlinked traveller contacts entered on the organiser's own holiday;
// historical names, current membership and matching email text cannot prove
// ownership. Ordinary strings (including notes and receipt chat) stay intact.
function exportContacts<T>(value: T, actor: string, organiser = false): T {
  if (Array.isArray(value)) return value.map(entry => exportContacts(entry, actor, organiser)) as T;
  if (!value || typeof value !== 'object') return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.entries(record)
    .filter(([key]) => key !== 'email' || record.userId === actor || (organiser && !record.userId && typeof record.id === 'string' && typeof record.name === 'string'))
    .map(([key, entry]) => [key, exportContacts(entry, actor, organiser)])) as T;
}

function financialCsv(trip: Trip): string {
  const name = (id: string) => trip.members.find(member => member.id === id)?.name || id;
  const rows: unknown[][] = [[
    'record_type', 'record_id', 'title', 'transaction_date_local', 'transaction_time_local', 'transaction_timezone',
    'receipt_currency', 'receipt_amount_hundredths', 'receipt_amount', 'settlement_currency', 'settlement_amount_hundredths', 'settlement_amount',
    'paid_by', 'from', 'to', 'payment_method', 'note', 'tax_hundredths', 'tip_hundredths', 'discount_hundredths',
    'bank_charge_hundredths', 'fx_rate', 'fx_as_of', 'fx_source', 'receipt_id', 'entry_source', 'calculation_error',
    ...trip.members.map(member => `${member.name}_cost_share_hundredths`),
    'item_details_json', 'receipt_scan_json', 'field_sources_json',
    'receipt_location', 'receipt_location_source', 'receipt_location_hint_json',
    'kind',
    // Appended so earlier columns keep their positions (F-02).
    'adjustments_json', 'calculation_rule', FINANCIAL_COPY_COLUMN,
  ]];
  const copyRoster = () => rows.length === 1 ? { members: trip.members.map(({ id, name }) => ({ id, name })) } : {};
  for (const expense of trip.expenses) {
    let original: number | undefined;
    let converted: number | undefined;
    let shares: number[] = [];
    let calculationError = '';
    // Export legacy records even when their financial validation now fails.
    // Never invent a converted amount or silently repair someone's saved data.
    try { original = total(expense); converted = expenseTotal(expense, trip.currency); shares = expenseShares(expense, trip.members, trip.currency); }
    catch (cause) { calculationError = cause instanceof Error ? cause.message : 'This receipt needs review'; }
    rows.push([
      'expense', expense.id, expense.title, expense.date, expense.time, expense.timezone,
      expense.currency, original, decimal(original), trip.currency, converted, decimal(converted),
      name(expense.payer), '', '', '', '', expense.tax, expense.tip, expense.discount,
      expense.bankAmount, expense.fx?.rate, expense.fx?.asOf, expense.fx?.source, expense.receiptId, expense.source || 'manual', calculationError,
      ...trip.members.map((_, index) => shares[index]),
      JSON.stringify(expense.items.map(({ id, name, nameLanguage, translations, amount, members, percentages, units, quantity, scanSource, fieldSources }) => ({ id, name, nameLanguage, translations, amount, members, percentages, units, quantity, scanSource, fieldSources }))),
      expense.receiptScan ? JSON.stringify(expense.receiptScan) : '', expense.fieldSources ? JSON.stringify(expense.fieldSources) : '',
      expense.location?.label, expense.location?.source, expense.locationHint ? JSON.stringify(expense.locationHint) : '',
      trip.kind ?? 'holiday',
      expense.adjustments?.length ? JSON.stringify(expense.adjustments) : '', expense.adjustmentAllocation ?? '',
      JSON.stringify({ ...copyRoster(), type: 'expense', payer: expense.payer, shares } satisfies FinancialCsvCopy),
    ]);
  }
  for (const payment of trip.payments) {
    rows.push([
      'payment', payment.id, '', payment.date, payment.time, payment.timezone,
      '', '', '', trip.currency, payment.amount, decimal(payment.amount), '', name(payment.from), name(payment.to), payment.method, payment.note,
      '', '', '', '', '', '', '', '', '', '', ...trip.members.map(() => ''), '', '', '', '', '', '',
      trip.kind ?? 'holiday', '', '',
      JSON.stringify({ ...copyRoster(), type: 'payment', from: payment.from, to: payment.to } satisfies FinancialCsvCopy),
    ]);
  }
  return csv(rows, true);
}

async function snapshots(actor: string, tripId?: string): Promise<Trip[]> {
  const database = db();
  const filter = tripId === undefined ? '' : ' AND t.id = ?';
  const values = [actor, actor, ...(tripId === undefined ? [] : [tripId])];
  const aggregate = `SELECT COALESCE(SUM(length(CAST(t.data AS BLOB))), 0) FROM trips t WHERE ${ACCESS}${filter}`;
  const [sizes, rows] = await database.batch([
    database.prepare(`SELECT COUNT(*) AS count, (${aggregate}) AS bytes FROM trips t WHERE ${ACCESS}${filter}`).bind(...values, ...values),
    // Enforce the byte budget inside the data query as well: a concurrent save
    // cannot enlarge the result between the size check and the authorized read.
    database.prepare(`SELECT t.id, t.owner, t.data, t.revision FROM trips t WHERE ${ACCESS}${filter} AND (${aggregate}) <= ? ORDER BY t.id`).bind(...values, ...values, MAX_SNAPSHOT_BYTES),
  ]);
  const size = sizes.results[0] as { count: number; bytes: number } | undefined;
  if (!size || size.bytes > MAX_SNAPSHOT_BYTES) throw new RequestError('This account export is too large. Download one holiday at a time.', 413);
  if (tripId !== undefined && !size.count) throw new RequestError('You do not have access to this holiday.', 403);
  const trips = [];
  for (const row of rows.results as TripRow[]) {
    const trip = decodeStoredTrip(row.data);
    await checkAllocationRead(trip, row.revision);
    trips.push(exportContacts({ ...trip, ownerId: row.owner }, actor, row.owner === actor));
  }
  return trips;
}

async function activity(actor: string, tripId: string, before = Number.MAX_SAFE_INTEGER) {
  const page = await readActivity(actor, tripId, { before, limit: 50 });
  const trip = await db().prepare(`SELECT t.owner FROM trips t WHERE t.id = ? AND ${ACCESS}`).bind(tripId, actor, actor).first<{ owner: string }>();
  if (!trip) throw new RequestError('You do not have access to this holiday.', 403);
  return {
    events: page.events.map(event => ({ ...event, createdAt: utc(event.createdAt),
      before: event.before ? exportContacts(event.before, actor, trip.owner === actor) : null,
      after: event.after ? exportContacts(event.after, actor, trip.owner === actor) : null,
    })),
    nextCursor: page.nextCursor,
  };
}

export async function GET(request: Request) {
  // R01: an export carries ledger money, so a bundle that cannot read it receives nothing.
  const refused = financialFormatRefusal(request);
  if (refused) return refused;
  try {
    const url = new URL(request.url);
    const origin = request.headers.get('origin');
    if ((origin !== null && origin !== url.origin) || request.headers.get('sec-fetch-site')?.toLowerCase() === 'cross-site') {
      throw new RequestError('Download your data from within TripTab.', 403);
    }
    const actor = await owner(request);
    const profile = await db().prepare('SELECT id, email, display_name, created_at FROM profiles WHERE id = ?').bind(actor).first<ProfileRow>();
    if (!profile) throw new RequestError('Open your TripTab profile before exporting.', 404);
    const params = url.searchParams;
    const allowed = new Set(['scope', 'format', 'tripId', 'before', 'receipts']);
    for (const key of params.keys()) if (!allowed.has(key) || params.getAll(key).length !== 1) throw new RequestError('Choose one value for each export option.');
    for (const key of ['scope', 'format', 'tripId']) if (params.has(key) && !params.get(key)) throw new RequestError('Choose a value for each export option.');
    const scope = params.get('scope') || 'account';
    const format = params.get('format') || 'json';
    const tripId = params.get('tripId') || undefined;
    const cursor = params.get('before');
    const includeReceipts = params.get('receipts');
    if (!['account', 'trip', 'activity', 'account-activity'].includes(scope) || !['json', 'csv'].includes(format)) throw new RequestError('Choose an account, holiday or history export in JSON or CSV.');
    if (scope === 'account' && (tripId !== undefined || format !== 'json')) throw new RequestError('Account exports use JSON. Choose a holiday for CSV.');
    if (scope === 'account-activity' && tripId !== undefined) throw new RequestError('Account history is private to your account.');
    if (['trip', 'activity'].includes(scope) && (!tripId || tripId.length > 100)) throw new RequestError('Choose a holiday to export.');
    if (cursor !== null && (!['activity', 'account-activity'].includes(scope) || !/^[1-9]\d*$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))) throw new RequestError('Choose a valid history cursor.');
    if (includeReceipts !== null && (!['0', '1'].includes(includeReceipts) || scope !== 'trip' || format !== 'json')) throw new RequestError('Receipt metadata is an option for holiday JSON exports.');
    const exportedAt = new Date().toISOString();
    const ownProfile = { id: profile.id, email: profile.email, displayName: profile.display_name, createdAt: utc(profile.created_at) };
    let body: string;
    let nextCursor: number | null = null;
    if (scope === 'account-activity') {
      const page = await readAccountActivity(db(), actor, { before: cursor === null ? undefined : Number(cursor), limit: 50 });
      page.events = page.events.map(event => ({ ...event, createdAt: utc(event.createdAt) }));
      nextCursor = page.nextCursor;
      body = format === 'json' ? JSON.stringify({ schemaVersion: 1, exportedAt, ...page }) : csv([
        ['event_id', 'sequence', 'account_id', 'actor_name', 'created_at_utc', 'entity_type', 'entity_id', 'action', 'source', 'before_json', 'after_json'],
        ...page.events.map(event => [event.id, event.sequence, event.userId, event.actorName, utc(event.createdAt), event.entityType, event.entityId, event.action, event.source, event.before ? JSON.stringify(event.before) : '', event.after ? JSON.stringify(event.after) : '']),
      ]);
    } else if (scope === 'activity') {
      const page = await activity(actor, tripId!, cursor === null ? undefined : Number(cursor));
      nextCursor = page.nextCursor;
      body = format === 'json' ? JSON.stringify({ schemaVersion: 1, exportedAt, tripId, ...page }) : csv([
        ['event_id', 'sequence', 'trip_id', 'actor_id', 'actor_name', 'created_at_utc', 'entity_type', 'entity_id', 'action', 'revision', 'source', 'before_json', 'after_json', 'snapshots_omitted', 'shared_entry_download'],
        ...page.events.map(event => [event.id, event.sequence, event.tripId, event.actorId, event.actorName, event.createdAt, event.entityType, event.entityId, event.action, event.revision, event.source, event.before ? JSON.stringify(event.before) : '', event.after ? JSON.stringify(event.after) : '', event.snapshotOmitted ? 'true' : '', event.snapshotDownload || '']),
      ]);
    } else {
      const trips = await snapshots(actor, tripId);
      if (scope === 'trip' && !trips.length) throw new RequestError('You do not have access to this holiday.', 403);
      const receiptMetadata = includeReceipts === '1' ? (await db().prepare(`
        SELECT r.id, r.trip_id FROM receipts r JOIN trips t ON t.id = r.trip_id
        WHERE r.trip_id = ? AND r.state = 'active' AND ${ACCESS} AND r.id IN (
          SELECT json_extract(j.value, '$.receiptId') FROM json_each(t.data, '$.expenses') j
          UNION SELECT json_extract(j.value, '$.receiptId') FROM json_each(t.data, '$.drafts') j
          UNION SELECT json_extract(t.data, '$.billPhotoId')
        ) ORDER BY r.id LIMIT 1100
      `).bind(tripId!, actor, actor).all<{ id: string; trip_id: string }>()).results.map(row => ({ id: row.id, tripId: row.trip_id })) : undefined;
      let languagePreferences: {tripId:string;preferences:TripLanguagePreferences}[]|undefined;
      if(scope==='account'){
        const preferenceAccess=`p.user_id=? AND ${ACCESS}`;
        const preferenceBytes=`SELECT COALESCE(SUM(length(CAST(p.data AS BLOB))),0) FROM trip_language_preferences p JOIN trips t ON t.id=p.trip_id WHERE ${preferenceAccess}`;
        const [size,rows]=await db().batch([
          db().prepare(`SELECT (${preferenceBytes}) AS bytes`).bind(actor,actor,actor),
          db().prepare(`SELECT p.trip_id,p.data FROM trip_language_preferences p JOIN trips t ON t.id=p.trip_id WHERE ${preferenceAccess} AND (${preferenceBytes})<=? ORDER BY p.trip_id`).bind(actor,actor,actor,actor,actor,actor,MAX_SNAPSHOT_BYTES),
        ]);
        if(Number((size.results[0] as {bytes:number}).bytes)>MAX_SNAPSHOT_BYTES)throw new RequestError('Your language preference export is too large.',413);
        languagePreferences=(rows.results as {trip_id:string;data:string}[]).map(row=>({tripId:row.trip_id,preferences:decodeStoredTripLanguagePreferences(row.data)}));
      }
      const savedOfferRules = scope === 'account' ? await readSavedOffers(db(), actor) : undefined;
      body = format === 'json' ? JSON.stringify({ schemaVersion: 1, exportedAt, amountScale: 100,...(languagePreferences?{languagePreferences}:{}), ...(savedOfferRules?.length ? { savedOfferRules } : {}), profile: ownProfile, data: { trips }, ...(receiptMetadata ? { receiptMetadata } : {}) }) : financialCsv(trips[0]);
    }
    if (new TextEncoder().encode(body).byteLength > TRIPTAB_EXPORT_FILE_BYTES) throw new RequestError('This export is too large. Choose a smaller holiday or history page.', 413);
    const safeId = tripId?.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 60);
    const filename = `triptab-${scope}${safeId ? `-${safeId}` : ''}-${exportedAt.slice(0, 10)}.${format}`;
    return new Response(body, { headers: {
      ...PRIVATE_HEADERS, 'Content-Type': format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`, 'X-Exported-At': exportedAt,
      ...(nextCursor === null ? {} : { 'X-Export-Next-Cursor': String(nextCursor) }),
    } });
  } catch (cause) {
    const response = failure(cause);
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(PRIVATE_HEADERS)) headers.set(key, value);
    return new Response(response.body, { status: response.status, headers });
  }
}
