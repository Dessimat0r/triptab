// Minimal client for the LOCAL TripTab Worker (synthetic accounts only).
// Usage: import { register, getLedger, postLedger, BASE } from './api.mjs'
export const BASE = process.env.TRIPTAB_URL || 'http://127.0.0.1:8787';
const FORMAT = { 'X-TripTab-Financial-Format': '5' };
export async function register(name, email, password = 'synthetic passphrase 42') {
  const res = await fetch(BASE + '/api/auth', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ action: 'register', displayName: name, email, password }) });
  const cookies = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const body = await res.json();
  if (!res.ok) throw new Error('register ' + res.status + ' ' + JSON.stringify(body));
  return { cookie: cookies, profile: body.profile, name, email };
}
export async function login(email, password = 'synthetic passphrase 42') {
  const res = await fetch(BASE + '/api/auth', { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE },
    body: JSON.stringify({ action: 'login', email, password }) });
  const cookies = res.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const body = await res.json();
  if (!res.ok) throw new Error('login ' + res.status + ' ' + JSON.stringify(body));
  return { cookie: cookies, profile: body.profile, email };
}
export async function api(session, path, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(BASE + path, { method, headers: { ...FORMAT, cookie: session.cookie, origin: BASE, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, headers: res.headers };
}
export const getLedger = (s) => api(s, '/api/ledger');
export const postLedger = (s, data, revision) => api(s, '/api/ledger', { method: 'POST', body: { data, revision } });
export const postTrips = (s, data, tripRevisions) => api(s, '/api/ledger', { method: 'POST', body: { data, tripRevisions } });
export const uid = () => crypto.randomUUID();
