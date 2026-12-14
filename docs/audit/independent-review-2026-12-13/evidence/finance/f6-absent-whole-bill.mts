// F6 check at model level: does the server path accept a whole-bill split that includes a traveller who left before the purchase date,
// and does that traveller then owe a share? Mirrors what the editor's "Whole bill" button produces: equalPercentages(all trip members).
import { validateLedger, expenseShares, defaultParticipants } from '../../../../../lib/model.ts';
import { allocate } from '../../../../../lib/model.ts';
// Same body as equalPercentages in components/share-split.tsx (that module imports CSS, so it cannot load under tsx).
const equalPercentages = (ids: string[]) => { const values = allocate(10000, ids.map(() => 1)); return Object.fromEntries(ids.map((id, i) => [id, values[i] / 100])); };
const members = [
  { id: 'ana', name: 'Ana' }, { id: 'ben', name: 'Ben' },
  { id: 'cara', name: 'Cara', leftOn: '2026-08-02' },   // left the trip on 2 August
];
const base = (percentages?: Record<string, number>) => ({ trips: [{ id: 't1', ownerId: 'owner', name: 'F6', currency: 'GBP', members,
  expenses: [{ id: 'e1', title: 'Dinner 5 Aug', date: '2026-08-05', payer: 'ana', currency: 'GBP', tax: 0, tip: 0, discount: 0,
    items: [{ id: 'i1', name: 'Dinner', amount: 9000, members: defaultParticipants(members, '2026-08-05') }],
    ...(percentages ? { percentages } : {}) }], payments: [], drafts: [] }] });
console.log('default item participants on 5 Aug:', defaultParticipants(members, '2026-08-05'));
for (const [label, pct] of [['item default (no whole-bill split)', undefined], ['after pressing Whole bill (all members)', equalPercentages(members.map(m => m.id))]] as const) {
  try {
    const ledger = validateLedger(base(pct as never), { previous: { trips: [] }, source: 'web' } as never) as never as { trips: { expenses: unknown[] }[] };
    const t = (ledger as never as { trips: { members: { id: string }[]; currency: string; expenses: unknown[] }[] }).trips[0];
    const shares = Object.fromEntries(expenseShares(t.expenses[0] as never, t.members, t.currency as never).map((v, i) => [t.members[i].id, v]));
    console.log(label, '| percentages', JSON.stringify(pct ?? null), '| accepted; shares (pence)', JSON.stringify(shares));
  } catch (e) { console.log(label, '| refused:', (e as Error).message); }
}
