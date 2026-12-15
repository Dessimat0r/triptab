/**
 * Package 1.8 reproduction (OPUS-06, C01, OPUS-07). Synthetic accounts on an
 * isolated Miniflare D1 database with every migration, through the production
 * route handlers. It prints one line per scenario and asserts nothing, so the
 * same script runs before and after the change:
 *
 *   npx tsx docs/remediation/package-1.8-evidence/reproduce.mts
 */
import { createReceiptOperationWorker } from '../../../tests/helpers/receipt-operation-worker';

const f = await createReceiptOperationWorker();
type Identity = { sessionToken?: string; provider?: { id: string; email?: string } };
const owner: Identity = { sessionToken: f.sessionToken };
const out: string[] = [];
const log = (scenario: string, value: unknown) => out.push(`${scenario.padEnd(78)} ${typeof value === 'string' ? value : JSON.stringify(value)}`);
try {
  const read = async (who: Identity) => (await f.requestAs(who, '/api/ledger')).json() as Promise<{ data: { trips: { id: string; members: Record<string, unknown>[] }[] }; revision: number }>;
  const setPayTo = async (who: Identity, memberId: string, payTo: unknown) => {
    const ledger = await read(who);
    const member = ledger.data.trips.find(trip => trip.id === f.tripId)!.members.find(value => value.id === memberId)!;
    if (payTo) member.payTo = payTo; else delete member.payTo;
    return (await f.requestAs(who, '/api/ledger', { method: 'POST', body: JSON.stringify(ledger) })).status;
  };
  const stored = async (memberId: string) => (JSON.parse((await f.tripRow()).data).members as Record<string, unknown>[]).find(member => member.id === memberId)!;
  const invite = async (memberId: string, email?: string) => new URL((await (await f.request('/api/invite', { method: 'POST',
    body: JSON.stringify({ mode: 'create', tripId: f.tripId, memberId, email }) })).json() as { url: string }).url).searchParams.get('invite')!;
  const preview = (who: Identity, token: string) => f.requestAs(who, `/api/invite?token=${token}`);
  const accept = (who: Identity, token: string, historySnapshot: string, paymentDetails?: string) => f.requestAs(who, '/api/invite', { method: 'POST',
    body: JSON.stringify({ mode: 'accept', token, acceptHistory: true, historySnapshot, paymentDetails }) });
  const join = async (who: Identity, memberId: string, paymentDetails?: string) => {
    const token = await invite(memberId);
    const info = await (await preview(who, token)).json() as { historySnapshot: string };
    return { token, status: (await accept(who, token, info.historySnapshot, paymentDetails)).status };
  };
  const account = async (id: string, name: string, password = false) => f.createAccount({ id, name, email: `${id}@example.test`, session: true, password }) as Promise<Identity>;

  const seed = await read(owner);
  seed.data.trips.find(trip => trip.id === f.tripId)!.members.push({ id: 'mallory', name: 'Mallory' }, { id: 'carol', name: 'Carol' }, { id: 'rae', name: 'Rae' });
  await f.requestAs(owner, '/api/ledger', { method: 'POST', body: JSON.stringify(seed) });
  const mallory = await account('acct-mallory', 'Mallory');
  await join(mallory, 'mallory');

  log('OPUS-06 member adds unlinked Carol\'s Monzo (initial)', await setPayTo(mallory, 'carol', { monzo: 'carolm' }));
  log('  stored provenance', (await stored('carol')).payToSource ?? 'none recorded');
  log('OPUS-06 organiser replaces it (Alice)', await setPayTo(owner, 'carol', { monzo: 'carol2' }));
  log('OPUS-06 member Mallory replaces it with her own', await setPayTo(mallory, 'carol', { monzo: 'mallorym' }));
  log('  Carol\'s stored Monzo afterwards', (await stored('carol')).payTo);
  log('C01 Revolut address saved in Monzo field (server)', await setPayTo(mallory, 'bob', { monzo: 'revolut.me' }));
  log('C01 right-to-left override in bank text (server)', await setPayTo(mallory, 'bob', { bank: 'Sort 00‮00' }));
  const rae = await account('acct-rae', 'Rae');
  const raeJoin = await join(rae, 'rae');
  await setPayTo(rae, 'rae', { monzo: 'raem' });
  await f.requestAs(rae, '/api/trip', { method: 'POST', body: JSON.stringify({ action: 'leave', tripId: f.tripId }) });
  log('OPUS-06 Mallory replaces departed Rae\'s own Monzo', await setPayTo(mallory, 'rae', { monzo: 'mallory2' }));
  log('OPUS-06 organiser replaces departed Rae\'s own Monzo', await setPayTo(owner, 'rae', { monzo: 'alice2' }));
  const formerPreview = await preview(rae, raeJoin.token);
  const formerBody = await formerPreview.json() as Record<string, unknown>;
  log('OPUS-07 former member Rae previews her used invitation', `${formerPreview.status} ${formerBody.tripName ? `tripName=${formerBody.tripName} ` : ''}${formerBody.history ? 'history=' + JSON.stringify(formerBody.history) : formerBody.error ?? ''}`);
  const carolAccount = await account('acct-carol', 'Carol');
  const carolToken = await invite('carol');
  const carolInfo = await (await preview(carolAccount, carolToken)).json() as { historySnapshot: string; paymentDetails?: unknown };
  log('OPUS-06 joiner sees inherited details in the preview', carolInfo.paymentDetails ?? 'not shown');
  log('OPUS-06 joiner accepts without choosing about inherited details', (await accept(carolAccount, carolToken, carolInfo.historySnapshot)).status);
  log('  Carol after joining: payTo / provenance', [(await stored('carol')).payTo, (await stored('carol')).payToSource ?? null]);
  const bob = await account('acct-bob', 'Bob');
  const bobJoin = await join(bob, 'bob');
  await f.database.prepare('UPDATE invites SET expires_at = ? WHERE used_by = ?').bind('2020-01-01T00:00:00.000Z', 'acct-bob').run();
  log('OPUS-07 used invitation after expiry (current member Bob)', (await preview(bob, bobJoin.token)).status);
  const restricted = await invite('rae', 'rae@example.test');
  const gateway: Identity = { provider: { id: 'gateway-rae', email: 'rae@example.test' } };
  const gatewayPreview = await preview(gateway, restricted);
  log('OPUS-07 address-restricted link, ChatGPT-header email only', gatewayPreview.status);
  const gatewayInfo = gatewayPreview.ok ? await gatewayPreview.json() as { historySnapshot: string } : { historySnapshot: '0'.repeat(64) };
  log('  accept from that unconfirmed identity', (await accept(gateway, restricted, gatewayInfo.historySnapshot, 'clear')).status);
} finally {
  await f.dispose();
  console.log(out.join('\n'));
}
