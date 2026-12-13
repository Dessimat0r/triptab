// Authorisation matrix against the LOCAL Worker with synthetic accounts.
// Roles: A owner of T1; B member of T1; R member who later LEAVES T1; X outsider (owns T2).
import { writeFileSync } from 'node:fs';
import { register, api, BASE, email, uid, ledger, trip, saveTrip, createTrip, editTrip, invite, accept, expense, log } from './sec-helpers.mjs';
const out = []; const L = (...p) => log(out, ...p);
const rows = [];
const check = (who, what, r, expectDeny = true) => {
  const denied = typeof r.status === 'number' ? r.status >= 400 : true;
  const verdict = expectDeny ? (denied ? 'DENIED (ok)' : '*** ALLOWED ***') : (denied ? '*** UNEXPECTED DENY ***' : 'allowed (ok)');
  const body = typeof r.body === 'string' ? r.body.slice(0, 90) : JSON.stringify(r.body ?? null).slice(0, 110);
  rows.push(`${who.padEnd(3)} ${what.padEnd(64)} ${String(r.status).padEnd(4)} ${verdict.padEnd(22)} ${body}`);
};
const PNG = Uint8Array.from(Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a5d9a8b60000000049454e44ae426082', 'hex'));
const upload = (s, tripId) => fetch(`${BASE}/api/receipt?tripId=${encodeURIComponent(tripId)}`, { method: 'POST', headers: { cookie: s.cookie, origin: BASE, 'content-type': 'image/png' }, body: PNG })
  .then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
const raw = (s, path, init = {}) => fetch(BASE + path, { ...init, headers: { 'X-TripTab-Financial-Format': '5', cookie: s.cookie, origin: BASE, ...(init.headers || {}) } })
  .then(async r => ({ status: r.status, body: (await r.text()).slice(0, 200), headers: r.headers }));

const A = await register('Ava Owner', email('ava')), B = await register('Ben Member', email('ben')),
  R = await register('Rae Leaver', email('rae')), X = await register('Xan Outsider', email('xan'));
const id = { a: uid(), b: uid(), r: uid(), u: uid() };
const T1 = await createTrip(A, { name: 'Authz T1', members: [{ id: id.a, name: 'Ava Owner' }, { id: id.b, name: 'Ben Member' }, { id: id.r, name: 'Rae Leaver' }, { id: id.u, name: 'Una Unlinked' }] });
const invB = await invite(A, T1, id.b), invR = await invite(A, T1, id.r);
L('B joins', (await accept(B, invB.token)).accept.status, 'R joins', (await accept(R, invR.token)).accept.status);
const RA = (await upload(A, T1)).body.receiptId;
const E1 = expense(id.a, [id.a, id.b, id.r, id.u], 40000, 'Villa'); E1.receiptId = RA;
const E2 = expense(id.r, [id.a, id.b, id.r], 9000, 'Taxi paid by Rae');
L('A saves E1 with receipt', (await editTrip(A, T1, t => { t.expenses.unshift(E1, E2); })).status);
L('R saves own payTo', (await editTrip(R, T1, t => { t.members.find(m => m.id === id.r).payTo = { monzo: 'raereal', bank: 'Rae real account 99999999' }; })).status);
const xid = uid();
const T2 = await createTrip(X, { name: 'Authz T2', members: [{ id: xid, name: 'Xan Outsider' }] });
const RX = (await upload(X, T2)).body.receiptId;
const EX = expense(xid, [xid], 500, 'X lunch'); EX.receiptId = RX;
L('X saves EX with receipt', (await editTrip(X, T2, t => { t.expenses.unshift(EX); })).status);
const t1 = (await trip(A, T1));
const anyEvent = (await api(A, `/api/activity?tripId=${T1}&limit=1`)).body.events[0].id;
const stolen = structuredClone(t1.trip);

// ---- Outsider X against T1
check('X', 'GET /api/ledger includes T1?', { status: (await ledger(X)).data.trips.some(t => t.id === T1) ? 200 : 403, body: 'trip visible?' });
check('X', 'POST /api/ledger overwrite T1 (as known trip)', await saveTrip(X, { ...stolen, name: 'pwned' }, t1.revisions[T1]));
check('X', 'POST /api/ledger overwrite T1 (as new trip, no revision)', await saveTrip(X, { ...stolen, name: 'pwned' }));
check('X', 'POST /api/ledger whole-ledger form with T1', await api(X, '/api/ledger', { method: 'POST', body: { data: { trips: [...(await ledger(X)).data.trips, { ...stolen, name: 'pwned' }] }, revision: (await ledger(X)).revision } }));
check('X', 'GET /api/activity T1', await api(X, `/api/activity?tripId=${T1}`));
check('X', 'GET /api/activity-entry T1 event', await raw(X, `/api/activity-entry?tripId=${T1}&eventId=${anyEvent}`));
check('X', 'GET /api/export scope=trip T1 (json)', await raw(X, `/api/export?scope=trip&tripId=${T1}`));
check('X', 'GET /api/export scope=trip T1 (csv)', await raw(X, `/api/export?scope=trip&tripId=${T1}&format=csv`));
check('X', 'GET /api/export scope=activity T1', await raw(X, `/api/export?scope=activity&tripId=${T1}`));
check('X', 'GET /api/export trip T1 receipts=1', await raw(X, `/api/export?scope=trip&tripId=${T1}&receipts=1`));
check('X', 'GET /api/receipt?id=<T1 receipt>', await raw(X, `/api/receipt?id=${RA}`));
check('X', 'POST /api/receipt?tripId=T1 (upload into T1)', await upload(X, T1));
check('X', 'DELETE /api/receipt?id=<T1 receipt>', await raw(X, `/api/receipt?id=${RA}`, { method: 'DELETE' }));
check('X', 'POST /api/ledger attach T1 receipt to own T2 expense', await editTrip(X, T2, t => { t.expenses[0].receiptId = RA; }));
check('X', 'GET /api/receipt/audit?tripId=T1', await api(X, `/api/receipt/audit?tripId=${T1}`));
check('X', 'POST /api/receipt/process T1 (fake draft)', await api(X, '/api/receipt/process', { method: 'POST', body: { tripId: T1, draftId: 'd', draftHash: 'a'.repeat(64) } }));
check('X', 'POST /api/receipt/translate T1', await api(X, '/api/receipt/translate', { method: 'POST', body: { accountId: X.profile.id, tripId: T1, purpose: 'items', rows: [{ id: 'i', sourceText: 'x', sourceLanguage: 'en', targetLanguage: 'en' }] } }));
check('X', 'GET /api/expense-creator T1/E1', await api(X, `/api/expense-creator?tripId=${T1}&expenseId=${E1.id}`));
check('X', 'GET /api/invite?mode=list&tripId=T1', await api(X, `/api/invite?mode=list&tripId=${T1}`));
check('X', 'POST /api/invite create for Una on T1', await api(X, '/api/invite', { method: 'POST', body: { mode: 'create', tripId: T1, memberId: id.u } }));
check('X', 'POST /api/remind on T1', await api(X, '/api/remind', { method: 'POST', body: { tripId: T1, from: id.b, to: id.a, amount: 1 } }));
check('X', 'POST /api/offline-expenses into T1', await api(X, '/api/offline-expenses', { method: 'POST', body: { accountId: X.profile.id, tripId: T1, expense: expense(id.a, [id.a], 100, 'inject') } }));
check('X', 'POST /api/import reusing T1 id', await api(X, '/api/import', { method: 'POST', body: { accountId: X.profile.id, memberId: 'mx', trip: { id: T1, name: 'Imported', currency: 'GBP', members: [{ id: 'mx', name: 'Xan Outsider' }], expenses: [], drafts: [], payments: [] } } }));
for (const action of ['archive', 'leave', 'transfer', 'delete', 'restore-deleted', 'purge-deleted', 'discard'])
  check('X', `POST /api/trip action=${action} on T1`, await api(X, '/api/trip', { method: 'POST', body: { action, tripId: T1, memberId: id.b, confirmName: 'Authz T1' } }));
check('X', 'GET /api/trip-language?tripId=T1', await api(X, `/api/trip-language?tripId=${T1}`));
check('X', 'POST /api/trip-language T1', await api(X, '/api/trip-language', { method: 'POST', body: { accountId: X.profile.id, tripId: T1, readingLanguage: 'en' } }));

// ---- Member B (legitimate) controls and cross-trip attempts
check('B', 'GET /api/activity T1 (member, control)', await api(B, `/api/activity?tripId=${T1}&limit=1`), false);
check('B', 'GET /api/receipt?id=<T1 receipt> (member, control)', await raw(B, `/api/receipt?id=${RA}`), false);
check('B', 'GET /api/receipt?id=<T2 receipt> (other trip)', await raw(B, `/api/receipt?id=${RX}`));
check('B', 'POST /api/ledger attach T2 receipt into T1 expense', await editTrip(B, T1, t => { t.expenses[0].receiptId = RX; }));
check('B', 'GET /api/invite?mode=list&tripId=T1 (non-owner)', await api(B, `/api/invite?mode=list&tripId=${T1}`));
check('B', 'POST /api/invite create on T1 (non-owner)', await api(B, '/api/invite', { method: 'POST', body: { mode: 'create', tripId: T1, memberId: id.u } }));
check('B', 'POST /api/trip delete T1 (non-owner)', await api(B, '/api/trip', { method: 'POST', body: { action: 'delete', tripId: T1, confirmName: 'Authz T1' } }));
check('B', 'POST /api/trip transfer T1 to self (non-owner)', await api(B, '/api/trip', { method: 'POST', body: { action: 'transfer', tripId: T1, memberId: id.b } }));
check('B', 'POST /api/ledger remove linked member R', await editTrip(B, T1, t => { t.members = t.members.filter(m => m.id !== id.r); }));
check('B', 'POST /api/ledger change linked R payTo', await editTrip(B, T1, t => { t.members.find(m => m.id === id.r).payTo = { monzo: 'benben' }; }));
const forged = await editTrip(B, T1, t => { t.ownerId = B.profile.id; t.members.find(m => m.id === id.u).userId = B.profile.id; t.members.find(m => m.id === id.u).email = 'forged@example.test'; });
const after = (await trip(A, T1)).trip;
check('B', 'POST /api/ledger forge ownerId/userId/email (ignored?)', { status: forged.status === 200 && after.ownerId === A.profile.id && !after.members.find(m => m.id === id.u).userId && !after.members.find(m => m.id === id.u).email ? 403 : 200, body: { saveStatus: forged.status, ownerId: after.ownerId === A.profile.id ? 'unchanged' : 'CHANGED', unlinkedUserId: after.members.find(m => m.id === id.u).userId ?? null, unlinkedEmail: after.members.find(m => m.id === id.u).email ?? null } });

// ---- R leaves T1: is access really gone? What happens to R's payment details?
L('R leaves T1', (await api(R, '/api/trip', { method: 'POST', body: { action: 'leave', tripId: T1 } })).status);
check('R', 'GET /api/ledger includes T1 after leaving?', { status: (await ledger(R)).data.trips.some(t => t.id === T1) ? 200 : 403, body: '' });
check('R', 'GET /api/activity T1 after leaving', await api(R, `/api/activity?tripId=${T1}`));
check('R', 'GET /api/receipt T1 receipt after leaving', await raw(R, `/api/receipt?id=${RA}`));
check('R', 'GET /api/export trip T1 after leaving', await raw(R, `/api/export?scope=trip&tripId=${T1}`));
check('R', 'POST /api/ledger write T1 after leaving', await saveTrip(R, { ...(await trip(A, T1)).trip, name: 'after leaving' }));
check('R', 'GET /api/invite?token=<R used token> after leaving', await api(R, `/api/invite?token=${invR.token}`));
check('R', 'POST /api/invite accept <R used token> again', await api(R, '/api/invite', { method: 'POST', body: { mode: 'accept', token: invR.token, acceptHistory: true, historySnapshot: 'x' } }));
const rAfter = (await trip(A, T1)).trip.members.find(m => m.id === id.r);
L('R traveller after leaving (still owed money; payTo kept, now UNLINKED) ->', rAfter);
check('B', 'POST /api/ledger change departed R payTo (now unlinked)', await editTrip(B, T1, t => { t.members.find(m => m.id === id.r).payTo = { monzo: 'benben', bank: 'Rae NEW account 11112222' }; }), true);

// ---- Invitation lifecycle and identity binding
const i1 = await invite(A, T1, id.u), i2 = await invite(A, T1, id.u);
check('X', 'GET invite preview with REPLACED token', await api(X, `/api/invite?token=${i1.token}`));
await api(A, '/api/invite', { method: 'POST', body: { mode: 'revoke', tripId: T1, invitationId: i2.invitationId } });
check('X', 'GET invite preview with REVOKED token', await api(X, `/api/invite?token=${i2.token}`));
check('X', 'GET invite preview with USED token (B\'s)', await api(X, `/api/invite?token=${invB.token}`));
check('X', 'POST accept USED token (B\'s)', await api(X, '/api/invite', { method: 'POST', body: { mode: 'accept', token: invB.token, acceptHistory: true, historySnapshot: 'x' } }));
const target = email('una.target');
const i3 = await invite(A, T1, id.u, target);
check('X', 'GET address-restricted invite (different email)', await api(X, `/api/invite?token=${i3.token}`));
const squatter = await register('Not Una', target);   // nobody verifies this address
const sq = await accept(squatter, i3.token);
check('S', 'restricted invite accepted by UNVERIFIED same-address acct', sq.accept ?? sq.preview, true);
check('X', 'GET malformed token', await api(X, '/api/invite?token=abc'));
const i4 = await invite(A, T1, id.b);
check('A', 'create invite for already-linked traveller B', i4.error ?? { status: 200, body: i4.body }, true);
writeFileSync(new URL('../logs/authz-matrix.log', import.meta.url), out.join('\n') + '\n\n' + rows.join('\n') + '\n');
console.log(rows.join('\n'));
