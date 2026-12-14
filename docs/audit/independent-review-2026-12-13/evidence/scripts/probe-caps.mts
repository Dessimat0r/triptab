// OPUS probe: currency-agnostic MAX_AMOUNT. Runs the production model directly (no network).
import { validateLedger, balances, settlements, expenseTotal, MAX_AMOUNT } from '../../../../../lib/model.ts';
const members = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
function trip(currency: string, expenses: any[], payments: any[] = []) {
  return { id: 't1', name: 'T', currency, members, expenses, drafts: [], payments };
}
const exp = (id: string, currency: string, amount: number, extra: any = {}) => ({ id, title: 'Hotel', date: '2026-10-01', currency, payer: 'a', tax: 0, tip: 0, discount: 0,
  items: [{ id: id + 'i', name: 'Hotel', amount, members: ['a', 'b'] }], ...extra });
const tryIt = (label: string, fn: () => unknown) => { try { const r = fn(); console.log('OK  ', label, JSON.stringify(r)); } catch (e: any) { console.log('FAIL', label, '→', (e.message || String(e)).slice(0, 160)); } };
console.log('MAX_AMOUNT hundredths =', MAX_AMOUNT, '→ max major units', MAX_AMOUNT / 100);
// A VND-settled trip: one ordinary hotel night 1,500,000 VND (~£45) as a single line.
tryIt('VND trip, single 1,500,000 VND item', () => validateLedger({ trips: [trip('VND', [exp('e1', 'VND', 150_000_000)])] }).trips[0].expenses.length);
// Same hotel split across two lines (workaround) — total 1,500,000 VND converted = same currency.
tryIt('VND trip, two lines 750k+750k (total 1.5M)', () => { const t = validateLedger({ trips: [trip('VND', [{ ...exp('e2', 'VND', 75_000_000), items: [{ id: 'x1', name: 'n1', amount: 75_000_000, members: ['a','b'] }, { id: 'x2', name: 'n2', amount: 75_000_000, members: ['a','b'] }] }])] }).trips[0]; return { total: expenseTotal(t.expenses[0], 'VND'), bal: balances(t) }; });
// GBP trip with an IDR receipt of Rp 2,000,000 (~£96) at a manual rate.
tryIt('GBP trip, single Rp2,000,000 IDR item, manual rate', () => validateLedger({ trips: [trip('GBP', [exp('e3', 'IDR', 200_000_000, { fx: { rate: 0.000048, asOf: '2026-10-01', source: 'manual' } })])] }).trips[0].expenses.length);
// KRW-settled trip: ₩1,200,000 (~£650) dinner single line
tryIt('KRW trip, single ₩1,200,000 item', () => validateLedger({ trips: [trip('KRW', [exp('e4', 'KRW', 120_000_000)])] }).trips[0].expenses.length);
// Payment cap: VND trip where B owes A 1,200,000 VND across two lines
const t5 = validateLedger({ trips: [trip('VND', [exp('e5', 'VND', 60_000_000, { items: [{ id: 'y', name: 'n', amount: 60_000_000, members: ['b'] }] }), exp('e6', 'VND', 60_000_000, { items: [{ id: 'z', name: 'n', amount: 60_000_000, members: ['b'] }] })])] }).trips[0];
console.log('settlements VND:', JSON.stringify(settlements(t5)));
tryIt('record suggested 1,200,000 VND payment', () => validateLedger({ trips: [{ ...t5, payments: [{ id: 'p1', from: 'b', to: 'a', amount: settlements(t5)[0].amount, date: '2026-10-02' }] }] }).trips[0].payments.length);
