/**
 * Package 1.8 independent review: reproduction of findings 1, 2, 4, 5 and 6
 * (findings 3 and 7 are screens; see the screenshots). Synthetic accounts on
 * an isolated Miniflare D1 database with every migration, through the
 * production route handlers. It prints observations and asserts nothing, so
 * the same file runs on the reviewed head (3e54db6) and on the corrected one:
 *
 *   npx tsx docs/remediation/package-1.8-evidence/reproduce-review.mts
 */
import { createReceiptOperationWorker } from '../../../tests/helpers/receipt-operation-worker';
import * as links from '../../../lib/payment-links';

type Identity = { sessionToken?: string; provider?: { id: string; email?: string } };
type MemberRecord = Record<string, unknown> & { id: string; name: string; userId?: string; payTo?: Record<string, string> };
const out: string[] = [];
const log = (scenario: string, value: unknown) => out.push(`${scenario.padEnd(84)} ${typeof value === 'string' ? value : JSON.stringify(value)}`);
// Either tree's notion of "these details are the linked traveller's own choice".
const helpers = links as unknown as Record<string, (member: MemberRecord, ...rest: unknown[]) => unknown>;
const presentedAsOwn = (member: MemberRecord) => helpers.paymentDetailsEndorsed ? helpers.paymentDetailsEndorsed(member) : helpers.paymentDetailsOwnChoice(member);
const sourceText = (member: MemberRecord, members: MemberRecord[]) => helpers.paymentSourceText.length >= 2 && !helpers.paymentDetailsEndorsed
  ? helpers.paymentSourceText(member, members) : helpers.paymentSourceText(member);

const f = await createReceiptOperationWorker();
const owner: Identity = { sessionToken: f.sessionToken };
try {
  const read = async (who: Identity) => (await f.requestAs(who, '/api/ledger')).json() as Promise<{ data: { trips: { id: string; members: MemberRecord[] }[] }; revision: number }>;
  const setPayTo = async (who: Identity, tripId: string, memberId: string, payTo: unknown) => {
    const ledger = await read(who);
    const member = ledger.data.trips.find(trip => trip.id === tripId)!.members.find(value => value.id === memberId)!;
    if (payTo) member.payTo = payTo as Record<string, string>; else delete member.payTo;
    return (await f.requestAs(who, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) })).status;
  };
  const tripData = async (tripId: string) => JSON.parse((await f.database.prepare('SELECT data FROM trips WHERE id = ?').bind(tripId).first<{ data: string }>())!.data) as { members: MemberRecord[] };
  const stored = async (tripId: string, memberId: string) => (await tripData(tripId)).members.find(member => member.id === memberId)!;
  const invite = async (memberId: string, email?: string) => new URL((await (await f.request('/api/invite', { method: 'POST',
    body: JSON.stringify({ mode: 'create', tripId: f.tripId, memberId, email }) })).json() as { url: string }).url).searchParams.get('invite')!;
  const preview = (who: Identity, token: string) => f.requestAs(who, `/api/invite?token=${token}`);
  const accept = (who: Identity, token: string, historySnapshot: string, paymentDetails?: string) => f.requestAs(who, '/api/invite', { method: 'POST',
    body: JSON.stringify({ mode: 'accept', token, acceptHistory: true, historySnapshot, paymentDetails }) });
  const join = async (who: Identity, memberId: string, paymentDetails?: string) => {
    const token = await invite(memberId);
    const info = await (await preview(who, token)).json() as { historySnapshot: string };
    return (await accept(who, token, info.historySnapshot, paymentDetails)).status;
  };
  const account = async (id: string, name: string) => f.createAccount({ id, name, email: `${id}@example.test`, session: true }) as Promise<Identity>;
  const trip = (action: string, who: Identity, body: Record<string, unknown>) => f.requestAs(who, '/api/trip', { method: 'POST', body: JSON.stringify({ action, ...body }) });

  const seed = await read(owner);
  seed.data.trips.find(value => value.id === f.tripId)!.members.push({ id: 'mallory', name: 'Mallory' }, { id: 'carol', name: 'Carol' }, { id: 'dana', name: 'Dana' }, { id: 'erin', name: 'Erin' });
  await f.requestAs(owner, '/api/ledger', { method: 'POST', body: JSON.stringify(seed) });
  const mallory = await account('acct-mallory', 'Mallory');
  await join(mallory, 'mallory');
  const carol = await account('acct-carol', 'Carol');
  await join(carol, 'carol');

  // Finding 1: a ChatGPT identity adds a password; setPassword records email_verified_at from the gateway's claim.
  const gateway: Identity = { provider: { id: 'gw-dana', email: 'dana@example.test' } };
  const password = await f.requestAs(gateway, '/api/auth', { method: 'POST', body: JSON.stringify({ action: 'set_password', password: 'synthetic suitcase 2026' }) });
  log('F1 ChatGPT identity (gateway email dana@) adds a TripTab password', password.status);
  const credential = await f.database.prepare('SELECT * FROM auth_credentials WHERE email = ?').bind('dana@example.test').first<Record<string, unknown>>();
  log('  credential: email_verified_at set / mailbox_verified_at set', [!!credential?.email_verified_at, credential && 'mailbox_verified_at' in credential ? !!credential.mailbox_verified_at : 'no such column']);
  const restricted = await invite('dana', 'dana@example.test');
  const sessionDana: Identity = { provider: { id: 'gw-dana', email: 'dana@example.test' } };
  const danaPreview = await preview(sessionDana, restricted);
  log('F1 restricted invitation for dana@: preview by that account', danaPreview.status);
  const danaInfo = danaPreview.ok ? await danaPreview.json() as { historySnapshot: string } : { historySnapshot: '0'.repeat(64) };
  log('  accept by that account', (await accept(sessionDana, restricted, danaInfo.historySnapshot)).status);

  // Finding 2: a connected person's endorsement after a different account is connected.
  const ledger = await read(owner);
  ledger.data.trips.push({ id: 'bill', kind: 'bill', name: 'Taxi', currency: 'GBP', members: [{ id: 'b-alice', name: 'Alice' }, { id: 'b-pat', name: 'Pat' }], expenses: [], payments: [], drafts: [] } as never);
  await f.requestAs(owner, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) });
  log('F2 organiser enters Pat\'s Monzo on a bill', await setPayTo(owner, 'bill', 'b-pat', { monzo: 'patm' }));
  log('F2 organiser connects Mallory\'s account to Pat', (await trip('add-connected', owner, { tripId: 'bill', memberId: 'b-pat', accountId: 'acct-mallory' })).status);
  log('F2 Mallory keeps the details as hers', (await trip('confirm-payment-details', mallory, { tripId: 'bill', payTo: { monzo: 'patm' } })).status);
  log('F2 Mallory leaves the bill', (await trip('leave', mallory, { tripId: 'bill' })).status);
  log('F2 organiser connects a different account (Carol) to Pat', (await trip('add-connected', owner, { tripId: 'bill', memberId: 'b-pat', accountId: 'acct-carol' })).status);
  const pat = await stored('bill', 'b-pat');
  log('  Pat now: userId / payTo', [pat.userId, pat.payTo]);
  log('  Pat now: supplier attribution (payToSource)', pat.payToSource ?? null);
  log('  Pat now: endorsement (payToEndorsement)', pat.payToEndorsement ?? (helpers.paymentDetailsEndorsed ? 'none' : 'not recorded by this version'));
  log('  presented as the connected account\'s own choice?', presentedAsOwn(pat));
  log('  provenance text shown', sourceText(pat, (await tripData('bill')).members));

  // Finding 4: provider link parsing, server and client.
  for (const [key, input] of [['monzo', 'monzo.me/..'], ['monzo', 'monzo.me/alice/extra'], ['wise', 'wise.com/pay/me/alice/extra'], ['monzo', 'monzo.me/./alice'],
    ['revolut', 'carol.example.com'], ['monzo', '..']] as const) {
    log(`F4 normalisePaymentHandle(${key}, ${JSON.stringify(input)})`, links.normalisePaymentHandle(key, input));
  }
  log('F4 server saves Bob\'s Monzo as ".." (passes the stored schema)', await setPayTo(owner, f.tripId, 'bob', { monzo: '..' }));
  log('  link TripTab would build for it', links.paymentLinks({ monzo: '..' }, 1000, 'GBP', 'x').map(link => link.href));
  log('F4 server saves Bob\'s Revolut as "carol.example.com" (domain-like username)', await setPayTo(owner, f.tripId, 'bob', { revolut: 'carol.example.com' }));

  // Finding 5: the supplier is renamed after adding details for someone else.
  log('F5 Mallory adds unlinked Erin\'s Monzo', await setPayTo(mallory, f.tripId, 'erin', { monzo: 'erinm' }));
  const renamed = await read(owner);
  renamed.data.trips.find(value => value.id === f.tripId)!.members.find(value => value.id === 'mallory')!.name = 'Mallory (renamed)';
  await f.requestAs(owner, '/api/ledger', { method: 'POST', body: JSON.stringify(renamed) });
  log('  attribution shown for Erin after the rename', sourceText(await stored(f.tripId, 'erin'), (await tripData(f.tripId)).members));

  // Finding 6: legacy bank text with a right-to-left override, saved before validation.
  const unsafe = 'Sort code 12‮34 Account 5678';
  const legacy = await tripData(f.tripId);
  legacy.members.find(member => member.id === 'carol')!.payTo = { bank: unsafe };
  await f.database.prepare('UPDATE trips SET data = ? WHERE id = ?').bind(JSON.stringify(legacy), f.tripId).run();
  log('F6 Carol keeps legacy bank text containing U+202E', (await trip('confirm-payment-details', carol, { tripId: f.tripId, payTo: { bank: unsafe } })).status);
  log('  presented as Carol\'s own choice afterwards?', presentedAsOwn(await stored(f.tripId, 'carol')));
} finally {
  await f.dispose();
  console.log(out.join('\n'));
}
