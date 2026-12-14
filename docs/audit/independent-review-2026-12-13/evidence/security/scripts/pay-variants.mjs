// H5 / SEC-NEW payment-destination variants. Local Worker, synthetic accounts only. No payment link is ever followed.
import { writeFileSync } from 'node:fs';
import { register, api, email, uid, ledger, trip, saveTrip, createTrip, editTrip, invite, accept, expense, log } from './sec-helpers.mjs';
const out = [];
const L = (...p) => log(out, ...p);
const olivia = await register('Olivia Owner', email('olivia'));
const mallory = await register('Mallory Member', email('mallory'));
const carol = await register('Carol Creditor', email('carol'));
const ids = { olivia: uid(), mallory: uid(), carol: uid(), dan: uid() };

// V3: the creator of a brand-new trip pre-sets payment details for travellers who have no account yet.
const tripId = await createTrip(olivia, { name: 'Payee test', members: [
  { id: ids.olivia, name: 'Olivia Owner' },
  { id: ids.mallory, name: 'Mallory Member' },
  { id: ids.carol, name: 'Carol Creditor', payTo: { paypal: 'oliviasidepot', bank: 'Olivia side pot 00-00-00 11111111' } },
  { id: ids.dan, name: 'Dan Debtor' },
] });
let t = (await trip(olivia, tripId)).trip;
L('V3 creator pre-set Carol payTo on creation ->', t.members.find(m => m.id === ids.carol).payTo);

const inv = await invite(olivia, tripId, ids.mallory);
const joined = await accept(mallory, inv.token);
L('Mallory joins via invite ->', joined.accept.status, joined.accept.body);

// V1: an ordinary member (not owner) overwrites an UNLINKED traveller's payment destination.
const r1 = await editTrip(mallory, tripId, next => {
  next.members.find(m => m.id === ids.carol).payTo = { monzo: 'mallory99', revolut: 'mallory99',
    bank: 'NEW ACCOUNT - Carol asked us to use this one: C Example, sort 00-00-00, acct 22222222' };
});
L('V1 Mallory edits unlinked Carol payTo ->', r1.status, r1.body?.error ?? 'saved');

// Carol paid for everyone, so Olivia, Mallory and Dan owe Carol.
const r2 = await editTrip(olivia, tripId, next => { next.expenses.unshift(expense(ids.carol, [ids.olivia, ids.mallory, ids.carol, ids.dan], 30000, 'Villa deposit')); });
L('Olivia records expense paid by Carol ->', r2.status);
t = (await trip(olivia, tripId)).trip;
L('What Olivia\'s client receives for Carol (payee) ->', t.members.find(m => m.id === ids.carol));

// What provenance does a payer get? Notifications and shared history.
const notes = await api(olivia, '/api/notifications');
L('Olivia notifications ->', (notes.body.notifications || []).map(n => ({ title: n.title, body: n.body })).slice(0, 5));
const act = await api(olivia, `/api/activity?tripId=${tripId}&limit=50`);
const memberEvents = act.body.events.filter(e => e.entityType === 'member' && e.entityId === ids.carol);
L('History entries for Carol (actor, action, before.payTo -> after.payTo) ->', memberEvents.map(e => ({ actor: e.actorName, action: e.action, before: e.before?.payTo ?? null, after: e.after?.payTo ?? null })));

// V4: free-text bank details accept bidi/zero-width controls (visual spoofing) and long instructions.
const spoof = 'Acct 3333‮4444‬ ​sort 00-00-00';
const r3 = await editTrip(mallory, tripId, next => { next.members.find(m => m.id === ids.carol).payTo.bank = spoof; });
t = (await trip(olivia, tripId)).trip;
L('V4 bank text with U+202E/U+200B accepted? ->', r3.status, JSON.stringify(t.members.find(m => m.id === ids.carol).payTo.bank));
const r3b = await editTrip(mallory, tripId, next => { next.members.find(m => m.id === ids.carol).name = 'Carol‮tidere'; });
L('V4b traveller name with U+202E accepted? ->', r3b.status, r3b.body?.error ?? 'saved');
await editTrip(mallory, tripId, next => { const c = next.members.find(m => m.id === ids.carol); c.name = 'Carol Creditor'; c.payTo.bank = 'NEW ACCOUNT - Carol asked us to use this one: C Example, sort 00-00-00, acct 22222222'; });

// V2: Carol later accepts an invitation. Does the preview show the payment details someone else set? Do they survive linking?
const invC = await invite(olivia, tripId, ids.carol);
const cj = await accept(carol, invC.token);
L('V2 Carol invitation preview keys ->', Object.keys(cj.preview.body), 'contains payTo?', JSON.stringify(cj.preview.body).includes('mallory99'));
L('V2 Carol accepts ->', cj.accept.status);
const asCarol = (await trip(carol, tripId)).trip.members.find(m => m.id === ids.carol);
L('V2 Carol\'s own linked traveller after joining (userId set, payTo inherited) ->', { linked: !!asCarol.userId, payTo: asCarol.payTo });
// Now the inherited destination is locked against everyone but Carol.
const r4 = await editTrip(mallory, tripId, next => { next.members.find(m => m.id === ids.carol).payTo = { paypal: 'carolreal' }; });
L('V2 after link: Mallory edits Carol payTo ->', r4.status, r4.body?.error);
const r5 = await editTrip(olivia, tripId, next => { next.members.find(m => m.id === ids.carol).payTo = { paypal: 'carolreal' }; });
L('V2 after link: owner Olivia edits Carol payTo ->', r5.status, r5.body?.error);
const linkEvent = (await api(olivia, `/api/activity?tripId=${tripId}&limit=50`)).body.events.find(e => e.entityType === 'member' && e.entityId === ids.carol && e.after?.userId);
L('V2 join history entry shows payTo carried across? ->', { before: linkEvent?.before?.payTo, after: linkEvent?.after?.payTo });

// V5: unlinked Dan (who never joined) can also be given someone else's destination; so can a retired traveller.
const r6 = await editTrip(mallory, tripId, next => { const d = next.members.find(m => m.id === ids.dan); d.payTo = { paypal: 'mallory99' }; d.retired = true; });
L('V5 Mallory sets payTo on unlinked + retired Dan ->', r6.status, r6.body?.error ?? 'saved');
writeFileSync(new URL('../logs/pay-variants.log', import.meta.url), out.join('\n') + '\n');
