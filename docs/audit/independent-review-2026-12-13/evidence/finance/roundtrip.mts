// Export → import round trips through the LOCAL Worker (synthetic accounts).
// A composite GBP holiday is assembled from the independent fixtures (every non-weighted GBP class,
// including FX, bank charges, named and item adjustments). It is posted, exported as CSV and JSON,
// re-imported through /api/import, and each person's balance is compared by name.
// Usage (repo root): node --import tsx .../roundtrip.mts <fixtures.jsonl> [count]
import { readFileSync } from 'node:fs';
import { register, api, getLedger, postLedger, uid } from '../scripts/api.mjs';
import { balances, validateLedger } from '../../../../../lib/model.ts';
import { previewImport } from '../../../../../lib/import-ledger.ts';

const all = readFileSync(process.argv[2], 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
// interleave the classes so the composite really mixes them
const kinds = [...new Set(all.map((f: any) => f.kind))];
const queues = kinds.map(kind => all.filter((f: any) => f.kind === kind));
const fixtures: any[] = [];
for (let i = 0; queues.some(q => i < q.length); i++) for (const q of queues) if (i < q.length) fixtures.push(q[i]);
const count = Number(process.argv[3] ?? 120);
const names = ['Ana', 'Ben', 'Cara', '=Dee', 'Eli, Jr', 'Fay "F"', 'Gus', 'Hal', 'Ivy'];
const common = names.map(name => ({ id: uid(), name }));
const remap = (trip: any) => new Map(trip.members.map((m: any, i: number) => [m.id, common[i].id]));
function moved(expense: any, map: Map<string, string>) {
  const swap = (id: string) => map.get(id) ?? id;
  const rekey = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).map(([k, v]) => [swap(k), v]));
  const e = structuredClone(expense);
  e.id = uid(); e.payer = swap(e.payer);
  if (e.percentages) e.percentages = rekey(e.percentages);
  for (const item of e.items) {
    item.members = item.members.map(swap);
    if (item.percentages) item.percentages = rekey(item.percentages);
    if (item.units) item.units.allocations = rekey(item.units.allocations);
  }
  for (const a of e.adjustments ?? []) {
    if (a.memberSplit?.mode === 'equal') a.memberSplit.memberIds = a.memberSplit.memberIds.map(swap);
    if (a.memberSplit?.mode === 'exact') a.memberSplit.amounts = rekey(a.memberSplit.amounts);
  }
  return e;
}
const expenses: any[] = [];
for (const f of fixtures) {
  if (expenses.length >= count) break;
  if (f.trip.currency !== 'GBP' || f.kind === 'weighted') continue;
  const candidate = moved(f.trip.expenses[0], remap(f.trip));
  try { validateLedger({ trips: [{ id: 't', name: 't', currency: 'GBP', members: common, expenses: [...expenses, candidate], drafts: [], payments: [] }] }, { previous: { trips: [] }, source: 'web' }); expenses.push(candidate); } catch { /* skip fixtures TripTab refuses */ }
}
const trip = { id: uid(), name: 'Round trip', currency: 'GBP', members: common, expenses, drafts: [], payments: [
  { id: uid(), from: common[1].id, to: common[0].id, amount: 1234, date: '2026-10-05', method: 'Bank', note: '=SUM(A1)' },
  { id: uid(), from: common[4].id, to: common[2].id, amount: 99, date: '2026-10-05' }] };

const s = await register('Ana', `opus-roundtrip-${Date.now()}@example.test`);
let r = (await getLedger(s)).body;
const posted = await postLedger(s, { trips: [...r.data.trips, trip] }, r.revision);
console.log(`posted composite holiday: HTTP ${posted.status}, ${expenses.length} expenses; rules ${JSON.stringify(Object.entries(expenses.reduce((m: any, e: any) => (m[e.adjustments?.length ? 'with adjustments' : e.currency !== 'GBP' ? 'foreign' : e.percentages ? 'whole-bill %' : 'items'] = (m[e.adjustments?.length ? 'with adjustments' : e.currency !== 'GBP' ? 'foreign' : e.percentages ? 'whole-bill %' : 'items'] ?? 0) + 1, m), {})))}`);
r = (await getLedger(s)).body;
const source = r.data.trips.find((t: any) => t.id === trip.id);
const byName = (t: any) => Object.fromEntries(t.members.map((m: any, i: number) => [m.name, balances(t)[i]]));
const before = byName(source);

for (const format of ['csv', 'json']) {
  const exported = await api(s, `/api/export?scope=trip&format=${format}&tripId=${encodeURIComponent(trip.id)}`);
  const text = typeof exported.body === 'string' ? exported.body : JSON.stringify(exported.body);
  const preview = previewImport(text, `round-trip.${format}`).trips[0];
  const me = preview.members.find((m: any) => m.name === 'Ana' || m.name === source.members[0].name) ?? preview.members[0];
  const imported = await api(s, '/api/import', { method: 'POST', body: { accountId: s.profile.id, trip: preview, memberId: me.id } });
  const stored = (await getLedger(s)).body.data.trips.find((t: any) => t.id === imported.body.tripId);
  if (!stored) { console.log(`${format}: import HTTP ${imported.status} ${JSON.stringify(imported.body).slice(0, 200)}`); continue; }
  const after = byName(stored);
  const names2 = Object.keys(after);
  const missing = Object.keys(before).filter(n => !(n in after));
  const diffs = Object.keys(before).filter(n => n in after && after[n] !== before[n]);
  console.log(`${format}: export HTTP ${exported.status}, import HTTP ${imported.status}; members after import: ${JSON.stringify(names2)}`);
  console.log(`  names not preserved: ${JSON.stringify(missing)}; balances changed for: ${JSON.stringify(diffs)}`);
  const sumAbs = Object.keys(before).reduce((s2, n) => s2 + Math.abs((after[n] ?? after["'" + n] ?? 0) - before[n]), 0);
  console.log(`  total absolute balance difference (matching apostrophe-prefixed names): ${sumAbs} hundredths`);
  console.log(`  rules after import: ${JSON.stringify([...new Set(stored.expenses.map((e: any) => e.adjustmentAllocation))])}; payments ${stored.payments.length}, notes ${JSON.stringify(stored.payments.map((p: any) => p.note ?? null))}`);
}
