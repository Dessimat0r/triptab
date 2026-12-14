// Promotion semantics cross-check. Expected values are derived by hand from the rule as a shopper
// would state it (rationale in each case) and are NOT computed by TripTab code.
// The actual values go through the same validation and share functions as a saved expense.
// Usage (repo root): node --import tsx docs/audit/independent-review-2026-12-13/evidence/finance/promos-crosscheck.mts
import { validateLedger, expenseShares } from '../../../../../lib/model.ts';
import { applyAdjustments } from '../../../../../lib/adjustments.ts';
import { builtInOffers } from '../../../../../lib/offer-rules.ts';
import { previewAdjustment } from '../../../../../lib/adjustment-preview.ts';

const people = ['Ada', 'Ben', 'Cam', 'Dan', 'Eve', 'Fay'];
const members = people.map(name => ({ id: name, name }));
const trip = { id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses: [] as any[] };
type Line = [number, string[]];
const receipt = (lines: Line[], adjustments: any[] = [], extra: Record<string, unknown> = {}) => ({
  id: 'receipt', title: 'Shop', date: '2026-10-01', currency: 'GBP', payer: 'Ada', tax: 0, tip: 0, discount: 0,
  items: lines.map(([amount, who], i) => ({ id: 'i' + i, name: 'Line ' + i, amount, members: who })), adjustments, ...extra });
const on = (lines: number[], opts: Record<string, unknown>) => ({ id: 'offer', kind: 'discount', scope: { type: 'items', itemIds: lines.map(i => 'i' + i) }, ...opts });
const basket = (opts: Record<string, unknown>) => ({ id: 'basket', kind: 'discount', scope: { type: 'receipt' }, ...opts });

function actual(entry: any) {
  const saved = validateLedger({ trips: [{ ...trip, expenses: [entry] }] }, { source: 'web', previous: { trips: [trip] } }).trips[0].expenses[0];
  return { shares: expenseShares(saved, members, 'GBP'), net: applyAdjustments(saved.items, saved.adjustments, 'GBP').net, rule: saved.adjustmentAllocation };
}
const fmt = (v: number[]) => v.map(x => (x / 100).toFixed(2)).join(' / ');
let differ = 0;
function check(id: string, kind: string, entry: any, expected: number[] | null, why: string) {
  let out: any;
  try { out = actual(entry); } catch (error: any) { console.log(`REFUSED  ${id}: ${error.message.split('\n')[0].slice(0, 160)}`); return; }
  const shares = out.shares.slice(0, Math.max(...entry.items.flatMap((i: any) => i.members.map((m: string) => people.indexOf(m)))) + 1);
  const ok = expected === null || JSON.stringify(shares) === JSON.stringify(expected);
  if (!ok) differ++;
  console.log(`${ok ? (expected === null ? 'INFO    ' : 'MATCH   ') : 'DIFFERS '} ${id} [${kind}]\n   actual   ${fmt(shares)}${expected ? `\n   expected ${fmt(expected)}` : ''}\n   why: ${why}`);
}

// 1. Presets (tagged, highest-lowest pairing)
check('BOGOF preset, mixed prices, reward to free items', 'preset',
  receipt([[1000, ['Ada']], [800, ['Ben']], [600, ['Cam']], [50, ['Dan']]], [on([0, 1, 2, 3], { rule: builtInOffers.bogof.rule, rewardOnly: true })]),
  [1000, 800, 0, 0], 'Two uses; pairs (10, 0.50) and (8, 6). The free item in each pair is the cheaper one, so 0.50 and 6 are free.');
check('Second for £1 preset, reward to discounted items', 'preset',
  receipt([[1000, ['Ada']], [800, ['Ben']], [600, ['Cam']], [200, ['Dan']]], [on([0, 1, 2, 3], { rule: builtInOffers.secondPrice.rule, rewardOnly: true })]),
  [1000, 800, 100, 100], 'Pairs (10, 2) and (8, 6). Each cheaper item costs £1.');
// 2. Custom per-use rules (untagged): the saving is per use
check('Custom: cheapest of 2 at £1, reward to discounted portions (Astra D1)', 'misimplemented rule',
  receipt([[1000, ['Ada']], [800, ['Ben']], [600, ['Cam']], [50, ['Dan']]], [on([0, 1, 2, 3], { rule: { version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 100 }, rewardOnly: true })]),
  [1000, 100, 600, 50], 'Descending sets (10, 8) and (6, 0.50). 8 drops to £1 and saves 7. 0.50 is already below £1 and saves nothing, so it must not receive part of the 7.');
check('Custom: £1 off the cheaper of each 2, reward to discounted portions', 'misimplemented rule',
  receipt([[1000, ['Ada']], [800, ['Ben']], [600, ['Cam']], [200, ['Dan']]], [on([0, 1, 2, 3], { rule: { version: 1, buy: 2, cheapest: 1, benefit: 'amount', value: 100 }, rewardOnly: true })]),
  [1000, 700, 600, 100], 'Every use saves exactly £1 on its cheaper portion: 8→7 and 2→1. Pooling £2 by price gives 8 more and 2 less.');
check('Custom: 2 for £5 meal deal, saving shared within each deal', 'ambiguous',
  receipt([[350, ['Ada']], [300, ['Ada']], [280, ['Ben']], [250, ['Ben']]], [on([0, 1, 2, 3], { rule: { version: 1, buy: 2, benefit: 'price', value: 500 } })]),
  [500, 500], 'Two deals of 2 for £5: Ada bought 3.50 + 3.00 and Ben bought 2.80 + 2.50. Each pays £5 for their own deal. Descending grouping happens to match the owners here.');
check('Custom: 2 for £5, owners interleaved by price', 'ambiguous',
  receipt([[350, ['Ada']], [300, ['Ben']], [280, ['Ada']], [250, ['Ben']]], [on([0, 1, 2, 3], { rule: { version: 1, buy: 2, benefit: 'price', value: 500 } })]),
  null, 'No single right answer: which items formed each deal is unknown. Total saving is 1.80. A proportional spread or an explicit question both beat a silent grouping.');
// 3. Basket voucher + item coupon, order, and duplicates
check('Item coupon £3 on lines 0-1, then 10% basket voucher', 'policy (documented order)',
  receipt([[600, ['Ada']], [300, ['Ben']], [900, ['Cam']]], [on([0, 1], { amount: 300 }), basket({ percent: 10 })]),
  [360, 180, 810], 'Coupon reduces 6 and 3 in proportion to 4 and 2. The 10% voucher applies to the remaining 15, shared by net items.');
check('Same £2 coupon typed as a discount field AND as a coupon row', 'duplicate',
  receipt([[1000, ['Ada', 'Ben']]], [basket({ amount: 200 })], { discount: 200 }),
  [400, 400], 'TripTab accepts both and saves £6 instead of £8 with no duplicate warning (expected: warn or refuse a second identical saving).');
// 4. Named discounts versus whole-bill percentages (Astra D2)
check('Named £4 coupon for Ada, then whole bill 50/50', 'precedence conflict (misleading UI)',
  receipt([[1000, ['Ada']], [1000, ['Ben']]], [basket({ amount: 400, memberSplit: { mode: 'exact', amounts: { Ada: 400 } } })], { percentages: { Ada: 50, Ben: 50 } }),
  null, 'Either result is defensible: named first gives 6/10, the editor text promises 8/8. The defect is that the screen promises one and the ledger saves the other.');
// 5. Cheapest-item rule across quantities on one line
const multi = receipt([[600, ['Ada', 'Ben']], [300, ['Cam']]], [on([0, 1], { rule: builtInOffers.bogof.rule, rewardOnly: true, scope: { type: 'items', itemIds: ['i0', 'i1'], portions: { i0: 2, i1: 1 } } })]);
multi.items[0].quantity = { total: 2 };
check('BOGOF over 2 x £3 (one line, two people) + 1 x £3 (Cam)', 'preset with portions',
  multi, null, 'Three £3 portions qualify; one use frees one £3 portion. Which person gets it is a tie and should be stated, not silent.');

// 6. Astra D4: editing one grouped offer clears a sibling's manual allocation
const loyalty = { id: 'loyalty', kind: 'discount', amount: 300, group: 'A', stacking: true, scope: { type: 'items', itemIds: ['i0', 'i1'] }, allocation: { i0: 300, i1: 0 } };
const coupon = { id: 'coupon', kind: 'discount', amount: 300, group: 'A', scope: { type: 'items', itemIds: ['i0', 'i1'] } };
const d4 = receipt([[1000, ['Ada']], [1000, ['Ben']], [1000, ['Cam']]], [coupon, loyalty]);
const before = actual(d4).shares.slice(0, 3);
const grown = { ...coupon, scope: { type: 'items', itemIds: ['i0', 'i1', 'i2'] } };
const preview = previewAdjustment(d4 as any, members, grown as any, 'coupon', 'GBP');
const saved = preview.list!.find((a: any) => a.id === 'loyalty');
const after = actual({ ...d4, adjustments: preview.list }).shares.slice(0, 3);
console.log(`DIFFERS  D4 grouped offer edit [misimplemented rule + misleading preview]
   before edit           ${fmt(before)}
   after edit (saved)    ${fmt(after)}
   loyalty allocation    ${JSON.stringify(loyalty.allocation)} -> ${JSON.stringify(saved?.allocation ?? null)} (silently cleared)
   preview says changes  ${JSON.stringify(preview.outcome?.changes)} (relative to the receipt WITHOUT the coupon, not to the saved receipt)
   actual change         ${JSON.stringify(after.map((v, i) => v - before[i]))}
   expected              keep loyalty £3/£0 (Ada 6.00 / Ben 9.00 / Cam 9.00) or ask before discarding it`);
console.log(`\n${differ} hand-checked case(s) differ from the stated rule.`);
