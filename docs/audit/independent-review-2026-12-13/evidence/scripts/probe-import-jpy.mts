// OPUS probe: CSV import into a zero-decimal settlement currency (JPY). Production import + model, no network.
import { previewImport } from '../../../../../lib/import-ledger.ts';
import { balances, settlements, expenseShares, validateLedger } from '../../../../../lib/model.ts';
const csv = ['Date,Description,Amount,Currency,Paid by,Shared by',
  '2026-10-01,Ramen,1000,JPY,Aki,Aki;Ben;Cho',
  '2026-10-02,Taxi,1000.50,JPY,Ben,Aki;Ben;Cho'].join('\n');
const preview = previewImport(csv, 'tokyo.csv');
const trip = preview.trips[0];
console.log('rules:', trip.expenses.map(e => e.adjustmentAllocation));
for (const e of trip.expenses) console.log(e.title, 'total(hundredths)=', e.items[0].amount, 'shares(hundredths)=', JSON.stringify(expenseShares(e, trip.members, trip.currency)));
const bal = balances(trip);
console.log('balances (hundredths of yen):', JSON.stringify(Object.fromEntries(trip.members.map((m, i) => [m.name, bal[i]]))));
const due = settlements(trip);
console.log('suggested transfers:', JSON.stringify(due.map(d => ({ ...d, from: trip.members.find(m => m.id === d.from)!.name, to: trip.members.find(m => m.id === d.to)!.name }))));
for (const d of due) {
  try { validateLedger({ trips: [{ ...structuredClone(trip), payments: [{ id: crypto.randomUUID(), from: d.from, to: d.to, amount: d.amount, date: '2026-10-03' }] }] }, { previous: { trips: [structuredClone(trip)] }, source: 'web' }); console.log('record', d.amount, '→ accepted'); }
  catch (e: any) { console.log('record', d.amount, '→ REJECTED:', e.message.slice(0, 100)); }
}

// Rounded to whole yen (what a person would actually pay/record):
for (const d of due) {
  const whole = Math.round(d.amount / 100) * 100;
  try { const t = validateLedger({ trips: [{ ...structuredClone(trip), payments: [{ id: crypto.randomUUID(), from: d.from, to: d.to, amount: whole, date: '2026-10-03' }] }] }, { previous: { trips: [structuredClone(trip)] }, source: 'web' }).trips[0];
    console.log('record whole-yen', whole, '→ accepted; residual balances', JSON.stringify(balances(t))); }
  catch (e: any) { console.log('record whole-yen', whole, '→ REJECTED:', e.message.slice(0, 100)); }
}
