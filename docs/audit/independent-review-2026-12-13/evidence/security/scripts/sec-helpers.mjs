// Helpers for the security area's API reproductions. LOCAL Worker only, synthetic accounts only.
import { register, login, api, BASE } from '../../scripts/api.mjs';
export { register, login, api, BASE };
export const uid = () => crypto.randomUUID();
export const stamp = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
export const email = (who) => `${who}-${stamp()}@example.test`;
export async function ledger(s) { const r = await api(s, '/api/ledger'); if (r.status !== 200) throw new Error('ledger ' + r.status + JSON.stringify(r.body)); return r.body; }
export async function trip(s, tripId) { const l = await ledger(s); return { trip: l.data.trips.find(t => t.id === tripId), revisions: l.revisions, revision: l.revision }; }
/** Save one trip through the per-trip path the app uses (F-16 writeTrips). */
export async function saveTrip(s, next, revision) {
  return api(s, '/api/ledger', { method: 'POST', body: { data: { trips: [next] }, tripRevisions: revision === undefined ? {} : { [next.id]: revision } } });
}
export async function createTrip(s, { name = 'Synthetic trip', members, currency = 'GBP', extra = {} }) {
  const id = uid();
  const t = { id, name, currency, members, expenses: [], drafts: [], payments: [], ...extra };
  const r = await saveTrip(s, t);
  if (r.status !== 200) throw new Error('createTrip ' + r.status + JSON.stringify(r.body));
  return id;
}
/** Read-modify-write one trip; returns the API response. */
export async function editTrip(s, tripId, mutate) {
  const { trip: current, revisions } = await trip(s, tripId);
  if (!current) return { status: 'no-access-in-ledger', body: null };
  const next = structuredClone(current);
  mutate(next);
  return saveTrip(s, next, revisions[tripId]);
}
export async function invite(owner, tripId, memberId, emailRestriction) {
  const r = await api(owner, '/api/invite', { method: 'POST', body: { mode: 'create', tripId, memberId, ...(emailRestriction ? { email: emailRestriction } : {}) } });
  if (r.status !== 200) return { error: r };
  return { token: new URL(r.body.url).searchParams.get('invite'), invitationId: r.body.invitationId, body: r.body };
}
export async function accept(s, token) {
  const preview = await api(s, '/api/invite?token=' + encodeURIComponent(token));
  if (preview.status !== 200) return { preview, accept: null };
  const acc = await api(s, '/api/invite', { method: 'POST', body: { mode: 'accept', token, acceptHistory: true, historySnapshot: preview.body.historySnapshot } });
  return { preview, accept: acc };
}
export const expense = (payer, members, amount, title = 'Dinner') => ({ id: uid(), title, date: '2026-06-01', currency: 'GBP', payer,
  items: [{ id: uid(), name: title, amount, members }], tax: 0, tip: 0, discount: 0 });
export function log(stream, ...parts) {
  const line = parts.map(p => typeof p === 'string' ? p : JSON.stringify(p)).join(' ');
  console.log(line); stream?.push(line);
}
