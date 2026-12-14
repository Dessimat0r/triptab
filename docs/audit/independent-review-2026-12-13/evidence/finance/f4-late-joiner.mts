// F4 severity: how often can a traveller who joins mid-trip be added at all?
// Trips of n travellers with k ordinary expenses (random pence amounts, equal split among everyone,
// random UUID ids, as the app creates). Append one traveller who is on no expense and
// run the same server validation as POST /api/ledger. Deterministic PRNG.
import { validateLedger } from '../../../../../lib/model.ts';

let seed = 20261213;
const rand = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 2 ** 32);
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = (rand() * 16) | 0; return (c === 'x' ? r : (r & 3) | 8).toString(16); });

const rows: string[] = ['| travellers before | expenses on the trip | trials | append refused |', '|---|---|---|---|'];
for (const n of [2, 3, 4, 6]) {
  for (const k of [1, 3, 5, 10, 20, 40]) {
    let refused = 0;
    const trials = 400;
    for (let t = 0; t < trials; t++) {
      const members = Array.from({ length: n }, (_, i) => ({ id: uuid(), name: `P${i}` }));
      const ids = members.map(m => m.id);
      const expenses = Array.from({ length: k }, (_, i) => ({ id: uuid(), title: `E${i}`, date: '2026-10-01', currency: 'GBP', payer: ids[i % n],
        tax: 0, tip: 0, discount: 0, items: [{ id: uuid(), name: 'x', amount: 100 + Math.floor(rand() * 19900), members: ids }] }));
      const trip = { id: uuid(), name: 'T', currency: 'GBP', members, expenses, drafts: [], payments: [] };
      const saved = validateLedger({ trips: [trip] }, { previous: { trips: [] }, source: 'web' });
      const next = structuredClone(saved);
      next.trips[0].members.push({ id: uuid(), name: 'Late joiner' });
      try { validateLedger(next, { previous: saved, source: 'web' }); } catch { refused++; }
    }
    rows.push(`| ${n} | ${k} | ${trials} | ${(100 * refused / trials).toFixed(1)}% |`);
  }
}
console.log(rows.join('\n'));
