// End-to-end reproductions against the LOCAL Worker only (synthetic accounts, isolated D1).
// Each case posts through the real HTTP routes, reads the stored ledger back and computes balances
// and suggested transfers from the stored data, with the same model functions the app uses.
// The "Expected" values come from first principles (stated in each case), not from TripTab.
// Usage (repo root, local Worker on :8787):
//   node --import tsx docs/audit/independent-review-2026-12-13/evidence/finance/e2e-counterexamples.mts
import { register, api, getLedger, postLedger, uid } from '../scripts/api.mjs';
import { balances, settlements, expenseShares } from '../../../../../lib/model.ts';
import { previewImport } from '../../../../../lib/import-ledger.ts';
import { readFileSync } from 'node:fs';

const log = (...args: unknown[]) => console.log(...args);
const money = (hundredths: number, ccy = 'GBP') => `${ccy} ${(hundredths / 100).toFixed(2)}`;
const today = '2026-10-01';
let n = 0;
async function account(label: string) {
  n++;
  return register(`${label} ${n}`, `opus-${label.toLowerCase()}-${Date.now()}-${n}@example.test`);
}
function trip(name: string, currency: string, members: { id: string; name: string; [k: string]: unknown }[], expenses: unknown[] = [], payments: unknown[] = []) {
  return { id: uid(), name, currency, members, expenses, drafts: [], payments };
}
function expense(id: string, title: string, currency: string, payer: string, items: unknown[], extra: Record<string, unknown> = {}) {
  return { id, title, date: today, currency, payer, tax: 0, tip: 0, discount: 0, items, ...extra };
}
async function save(session: any, data: any, revision: number, label: string) {
  const res = await postLedger(session, data, revision);
  log(`  POST ${label}: HTTP ${res.status}${res.status !== 200 ? ' ' + JSON.stringify(res.body).slice(0, 220) : ''}`);
  return res;
}
async function readback(session: any) {
  const res = await getLedger(session);
  return res.body as { data: { trips: any[] }; revision: number };
}
function show(t: any, ccy = t.currency) {
  const b = balances(t);
  log('  balances (positive = owed):', t.members.map((m: any, i: number) => `${m.name} ${money(b[i], ccy)}`).join(', '));
  const s = settlements(t);
  log('  suggested transfers:', s.length ? s.map((x: any) => `${t.members.find((m: any) => m.id === x.from).name}→${t.members.find((m: any) => m.id === x.to).name} ${money(x.amount, ccy)}`).join(', ') : 'none');
  return s;
}

// ---------------------------------------------------------------- F1
async function f1() {
  log('\nF1  whole-bill "Split equally" stored as 33.34/33.33/33.33 (expected £200.00 each of £600)');
  const s = await account('F1');
  const [a, b, c] = [uid(), uid(), uid()];
  const members = [{ id: a, name: 'Ana' }, { id: b, name: 'Ben' }, { id: c, name: 'Cara' }];
  const lines = [{ id: uid(), name: 'Room 1', amount: 30000, members: [a, b, c] }, { id: uid(), name: 'Room 2', amount: 30000, members: [a, b, c] }];
  // components/share-split.tsx equalPercentages(): what the Whole bill → Equally control saves
  const t = trip('F1', 'GBP', members, [expense(uid(), 'Villa', 'GBP', a, lines, { percentages: { [a]: 33.34, [b]: 33.33, [c]: 33.33 } })]);
  const r0 = await readback(s);
  await save(s, { trips: [...r0.data.trips, t] }, r0.revision, 'expense');
  const stored = (await readback(s)).data.trips.find(x => x.id === t.id);
  const e = stored.expenses[0];
  log('  stored percentages:', JSON.stringify(e.percentages), 'rule:', e.adjustmentAllocation);
  log('  shares:', expenseShares(e, stored.members, 'GBP').map(v => money(v)).join(' / '));
  show(stored);
}

// ---------------------------------------------------------------- F3
async function f3() {
  log('\nF3  equivalent percentages with reordered keys after settlement (expected: nothing reopens)');
  const s = await account('F3');
  const [a, b] = [uid(), uid()];
  const members = [{ id: a, name: 'Ana' }, { id: b, name: 'Ben' }];
  const eid = uid();
  const base = (title: string, pct: Record<string, number>) => expense(eid, title, 'GBP', a, [{ id: 'line', name: 'Food', amount: 1001, members: [a, b] }], { percentages: pct });
  let t = trip('F3', 'GBP', members, [base('Food', { [a]: 50, [b]: 50 })]);
  let r = await readback(s);
  await save(s, { trips: [...r.data.trips, t] }, r.revision, 'expense');
  r = await readback(s); let stored = r.data.trips.find(x => x.id === t.id);
  const owed = settlements(stored)[0];
  log('  before settlement:'); show(stored);
  stored.payments.push({ id: uid(), from: owed.from, to: owed.to, amount: owed.amount, date: today });
  await save(s, r.data, r.revision, 'record suggested payment');
  r = await readback(s); stored = r.data.trips.find(x => x.id === t.id);
  log('  after recording it:'); show(stored);
  // A client that serialises the same map in another order (UI path not found; MCP drafts, imports, old/third-party clients).
  stored.expenses[0] = { ...stored.expenses[0], title: 'Lunch', percentages: { [b]: 50, [a]: 50 } };
  await save(s, r.data, r.revision, 'rename + reordered keys');
  r = await readback(s); stored = r.data.trips.find(x => x.id === t.id);
  log('  stored key order now:', Object.keys(stored.expenses[0].percentages).map(k => k === a ? 'Ana' : 'Ben').join(','), 'rule kept:', stored.expenses[0].adjustmentAllocation);
  show(stored);
  const activity = await api(s, `/api/activity?tripId=${encodeURIComponent(t.id)}`);
  const events = (activity.body.events ?? activity.body.items ?? activity.body.entries ?? []);
  log('  activity events recorded:', Array.isArray(events) ? events.length : JSON.stringify(activity.body).slice(0, 200));
  if (Array.isArray(events)) for (const ev of events.slice(0, 6)) log('   -', JSON.stringify({ action: ev.action ?? ev.kind ?? ev.type, summary: ev.summary ?? ev.title ?? ev.description }).slice(0, 160));
}

// ---------------------------------------------------------------- F4
async function f4() {
  log('\nF4  appending an unrelated traveller after ordinary odd-penny expenses (expected: allowed, nothing moves)');
  const s = await account('F4');
  const [a, b] = [uid(), uid()];
  const members = [{ id: a, name: 'Ana' }, { id: b, name: 'Ben' }];
  const amounts = [1001, 2345, 999, 1503, 4567, 3333, 1257, 899, 6001, 1111];
  const t = trip('F4', 'GBP', members, amounts.map((amount, i) => expense(uid(), `Meal ${i + 1}`, 'GBP', i % 2 ? b : a, [{ id: uid(), name: 'Food', amount, members: [a, b] }])));
  let r = await readback(s);
  await save(s, { trips: [...r.data.trips, t] }, r.revision, `${amounts.length} two-person expenses with odd totals`);
  r = await readback(s); const stored = r.data.trips.find(x => x.id === t.id);
  stored.members.push({ id: uid(), name: 'Cara (joins on day 3)', joinedOn: '2026-10-03' });
  const res = await save(s, r.data, r.revision, 'append Cara');
  if (res.status !== 200) log('  → a traveller joining mid-trip cannot be added; the message asks the user to edit an old, correct expense.');
}

// ---------------------------------------------------------------- F5 / OPUS-01
async function f5() {
  log('\nF5/OPUS-01  per-amount cap of 1,000,000 units in every currency');
  const s = await account('F5');
  const [a, b] = [uid(), uid()];
  const members = [{ id: a, name: 'An' }, { id: b, name: 'Binh' }];
  const vnd = (dong: number) => dong * 100;
  let t = trip('Hanoi', 'VND', members, [expense(uid(), 'Group dinner', 'VND', a, [{ id: uid(), name: 'Dinner', amount: vnd(1_500_000), members: [a, b] }])]);
  let r = await readback(s);
  await save(s, { trips: [...r.data.trips, t] }, r.revision, 'VND trip, one 1,500,000 VND dinner (≈ GBP 45)');
  t = trip('Hanoi', 'VND', members, [
    expense(uid(), 'Hotel night 1', 'VND', a, [{ id: uid(), name: 'Room', amount: vnd(600_000), members: [b] }]),
    expense(uid(), 'Hotel night 2', 'VND', a, [{ id: uid(), name: 'Room', amount: vnd(600_000), members: [b] }])]);
  r = await readback(s);
  await save(s, { trips: [...r.data.trips, t] }, r.revision, 'VND trip, two 600,000 VND nights for Binh');
  r = await readback(s); const stored = r.data.trips.find(x => x.id === t.id);
  const [due] = show(stored, 'VND');
  stored.payments.push({ id: uid(), from: due.from, to: due.to, amount: due.amount, date: today });
  await save(s, r.data, r.revision, 'record the suggested transfer as one payment');
  const g = trip('Bali', 'GBP', members, [expense(uid(), 'Villa deposit', 'IDR', a, [{ id: uid(), name: 'Villa', amount: 2_000_000 * 100, members: [a, b] }], { fx: { rate: 0.000048, asOf: today, source: 'manual' } })]);
  r = await readback(s);
  await save(s, { trips: [...r.data.trips, g] }, r.revision, 'GBP trip, one Rp 2,000,000 receipt (≈ GBP 96)');
}

// ---------------------------------------------------------------- F7
async function f7() {
  log('\nF7  CSV participant field "Alice,Bob" (expected: ask, or two people; observed: a new person)');
  const csv = ['Date,Description,Amount,Currency,Paid by,Shared by',
    '2026-10-01,Train,10,GBP,Alice,Alice;Bob',
    '2026-10-01,Lunch,10,GBP,Alice,"Alice,Bob"'].join('\n');
  const p = previewImport(csv, 'islands.csv').trips[0];
  log('  preview members:', p.members.map((m: any) => JSON.stringify(m.name)).join(', '));
  const s = await account('F7');
  const me = p.members.find((m: any) => m.name === 'Alice');
  const res = await api(s, '/api/import', { method: 'POST', body: { accountId: s.profile.id, trip: p, memberId: me.id } });
  log(`  POST /api/import: HTTP ${res.status}`);
  const stored = (await readback(s)).data.trips.find(x => x.id === res.body.tripId);
  show(stored);
}

// ---------------------------------------------------------------- OPUS-02
async function opus02() {
  log('\nOPUS-02  CSV import into a JPY holiday accepts fractional yen (expected: refuse or round to whole yen)');
  const csv = ['Date,Description,Amount,Currency,Paid by,Shared by',
    '2026-10-01,Ramen,1000,JPY,Aki,Aki;Ben;Cho',
    '2026-10-02,Taxi,1000.50,JPY,Ben,Aki;Ben;Cho'].join('\n');
  const p = previewImport(csv, 'tokyo.csv').trips[0];
  const s = await account('OPUS02');
  const me = p.members.find((m: any) => m.name === 'Aki');
  const res = await api(s, '/api/import', { method: 'POST', body: { accountId: s.profile.id, trip: p, memberId: me.id } });
  log(`  POST /api/import: HTTP ${res.status}`);
  let r = await readback(s); let stored = r.data.trips.find(x => x.id === res.body.tripId);
  log('  stored rules:', stored.expenses.map((e: any) => e.adjustmentAllocation).join(', '), '; item amounts (hundredths of yen):', stored.expenses.map((e: any) => e.items[0].amount).join(', '));
  const due = show(stored, 'JPY');
  for (const d of due) {
    r = await readback(s); stored = r.data.trips.find(x => x.id === res.body.tripId);
    stored.payments.push({ id: uid(), from: d.from, to: d.to, amount: d.amount, date: today });
    await save(s, r.data, r.revision, `record suggested ${money(d.amount, 'JPY')}`);
  }
  for (const d of due) {
    r = await readback(s); stored = r.data.trips.find(x => x.id === res.body.tripId);
    stored.payments.push({ id: uid(), from: d.from, to: d.to, amount: Math.round(d.amount / 100) * 100, date: today });
    await save(s, r.data, r.revision, `record whole-yen ${money(Math.round(d.amount / 100) * 100, 'JPY')}`);
  }
  r = await readback(s); stored = r.data.trips.find(x => x.id === res.body.tripId);
  log('  after paying in whole yen:'); show(stored, 'JPY');
}

const only = process.argv.slice(2);
for (const [name, run] of Object.entries({ f1, f3, f4, f5, f7, opus02 })) {
  if (!only.length || only.includes(name)) await run();
}
