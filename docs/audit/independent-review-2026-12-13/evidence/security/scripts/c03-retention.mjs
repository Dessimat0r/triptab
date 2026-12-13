// C03 + privacy: what personal data of a deleted account remains visible to remaining members (UI API, history, exports).
import { writeFileSync } from 'node:fs';
import { register, api, email, uid, trip, createTrip, editTrip, invite, accept, log } from './sec-helpers.mjs';
const out = []; const L = (...p) => log(out, ...p);
const olivia = await register('Olivia Owner', email('olivia'));
const danEmail = email('dan.private');
const dan = await register('Dan Departing', danEmail);
const ids = { olivia: uid(), dan: uid() };
const tripId = await createTrip(olivia, { name: 'Retention test', members: [{ id: ids.olivia, name: 'Olivia Owner' }, { id: ids.dan, name: 'Dan Departing' }] });
const j = await accept(dan, (await invite(olivia, tripId, ids.dan)).token);
L('Dan joins ->', j.accept.status);
// Live API: does a co-traveller receive Dan's account email?
let t = (await trip(olivia, tripId)).trip;
L('Before deletion, Olivia\'s ledger shows Dan as ->', t.members.find(m => m.id === ids.dan));
const BANK = 'Dan Departing IBAN GB00TEST00000000000001';
const r = await editTrip(dan, tripId, next => {
  next.members.find(m => m.id === ids.dan).payTo = { paypal: 'dandeparting', bank: BANK };
  next.payments.unshift({ id: uid(), from: ids.olivia, to: ids.dan, amount: 1000, date: '2026-06-02', note: 'Dan said text him on 07700 900123' });
});
L('Dan saves own payment details + a payment note ->', r.status);
const del = await api(dan, '/api/account', { method: 'POST', body: { action: 'delete', confirmation: danEmail, password: 'synthetic passphrase 42' } });
L('Dan deletes account ->', del.status, del.body?.error ?? 'deleted');
t = (await trip(olivia, tripId)).trip;
L('After deletion, current member record ->', t.members.find(m => m.id === ids.dan));
const scan = (label, text) => L(label, { danEmail: text.includes(danEmail), bank: text.includes(BANK), paypalHandle: text.includes('dandeparting'), displayName: text.includes('Dan Departing'), phoneInNote: text.includes('07700 900123') });
const act = await api(olivia, `/api/activity?tripId=${tripId}&limit=50`);
scan('UI history API (/api/activity) still contains ->', JSON.stringify(act.body));
const delEvent = act.body.events.find(e => e.entityType === 'member' && e.entityId === ids.dan && e.after?.retired);
L('The deletion event itself (written at deletion time) ->', { actor: delEvent?.actorName, beforeHasEmail: !!delEvent?.before?.email, beforeHasBank: !!delEvent?.before?.payTo?.bank });
for (const [label, q] of [['activity JSON export', `scope=activity&tripId=${tripId}`], ['activity CSV export', `scope=activity&tripId=${tripId}&format=csv`], ['trip JSON export', `scope=trip&tripId=${tripId}`], ['trip CSV export', `scope=trip&tripId=${tripId}&format=csv`], ['account JSON export', 'scope=account']]) {
  const e = await api(olivia, `/api/export?${q}`);
  scan(`${label} (${e.status}) contains ->`, typeof e.body === 'string' ? e.body : JSON.stringify(e.body));
}
const notes = await api(olivia, '/api/notifications');
scan('Olivia inbox notifications contain ->', JSON.stringify(notes.body));
writeFileSync(new URL('../logs/c03-retention.log', import.meta.url), out.join('\n') + '\n');
