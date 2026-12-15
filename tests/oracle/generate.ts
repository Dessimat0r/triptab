/**
 * Seeded fixture generator for the financial oracle (package 2.1).
 *
 * Uses no TripTab code. Every class is generated from its own seed, so adding
 * a class never changes another class's fixtures. People sets follow
 * trip-member order, as TripTab's editor produces them; permutation tests
 * reorder them afterwards.
 *
 * Changing this file changes the corpus. The committed corpus digests
 * (tests/fixtures/corpus/MANIFEST.json) make that a deliberate, reviewed act:
 * see tests/oracle/README.md.
 */
import { Rng } from './prng';
import { PolicyUndefined, quantumOf, receiptEntitlement } from './policy';
import type { Adjustment, Expense, Fixture, Item, Member, OfferRule, Trip } from './types';

export const FIXTURES_PER_CLASS = 1000;

/** Each class and its seed. Seeds are arbitrary but fixed. */
export const CLASS_SEEDS = {
  equal: 210101,
  weighted: 210102,
  item_pct: 210103,
  receipt_pct: 210104,
  units: 210105,
  scalars: 210106,
  fx: 210107,
  discounts: 210108,
  named: 210109,
  offers: 210110,
  trips: 210111,
  cancel: 210112,
} as const;
export type GeneratedClass = keyof typeof CLASS_SEEDS;
export const GENERATED_CLASSES = Object.keys(CLASS_SEEDS) as GeneratedClass[];

const WHOLE_UNIT = new Set(['JPY', 'KRW', 'VND', 'ISK', 'CLP']);

/** Realistic mid rates, settlement units per receipt unit. Fixtures perturb them by up to ±10%. */
const MID: Record<string, number> = {
  'EUR>GBP': 0.85, 'USD>GBP': 0.78, 'CHF>GBP': 0.9, 'JPY>GBP': 0.0052, 'KRW>GBP': 0.00058,
  'GBP>EUR': 1.17, 'USD>EUR': 0.92, 'JPY>EUR': 0.0062,
  'GBP>JPY': 190, 'EUR>JPY': 160, 'USD>JPY': 150, 'EUR>KRW': 1450, 'USD>KRW': 1350,
  'EUR>VND': 27500, 'GBP>VND': 32000,
};
const FOREIGN: Record<string, string[]> = {
  GBP: ['EUR', 'USD', 'CHF', 'JPY', 'KRW'], EUR: ['GBP', 'USD', 'JPY'], JPY: ['GBP', 'EUR', 'USD'],
  KRW: ['EUR', 'USD'], VND: ['EUR', 'GBP'],
};

type Ctx = { rng: Rng; cls: string; index: number };

function members(rng: Rng, n: number, weighted = false): Member[] {
  return Array.from({ length: n }, (_, i) => {
    const member: Member = { id: `m${String(i).padStart(2, '0')}-${rng.hex(6)}`, name: `P${i}` };
    if (weighted && rng.bool(1, 2)) member.weight = rng.int(2, 4);
    return member;
  });
}

/** An amount in hundredths; whole units for whole-unit currencies. */
function amount(rng: Rng, currency: string, scale: 'item' | 'small' = 'item'): number {
  if (WHOLE_UNIT.has(currency)) {
    const max = currency === 'VND' ? (scale === 'item' ? 600_000 : 60_000) : currency === 'KRW' ? 150_000 : 40_000;
    return rng.logInt(1, max) * 100;
  }
  return rng.logInt(1, scale === 'item' ? 300_000 : 3_000);
}

function rate(rng: Rng, from: string, to: string): number {
  const mid = MID[`${from}>${to}`];
  if (mid === undefined) throw new Error(`No rate for ${from}>${to}`);
  // An integer mantissa with 2-6 significant decimals, as a person or provider would write it.
  const decimals = mid < 0.1 ? rng.int(4, 7) : mid < 10 ? rng.int(2, 6) : rng.int(0, 3);
  const scale = 10 ** decimals;
  const perturbed = Math.max(1, Math.round(mid * scale * (900 + rng.int(0, 200)) / 1000));
  return Number(`${Math.floor(perturbed / scale)}.${String(perturbed % scale).padStart(decimals, '0')}`);
}

/** n positive two-decimal percentages summing to exactly 100. */
function percentSplit(rng: Rng, n: number): number[] {
  const cuts = new Set<number>();
  while (cuts.size < n - 1) cuts.add(rng.int(1, 9999));
  const sorted = [...cuts].sort((a, b) => a - b);
  const bounds = [0, ...sorted, 10000];
  return bounds.slice(1).map((b, i) => (b - bounds[i]) / 100);
}

/** What the editor stores for "Split equally" on the whole bill (F1): first people get the extra basis points. */
export function equalPercentages(ids: string[]): Record<string, number> {
  const base = Math.floor(10000 / ids.length);
  const extra = 10000 - base * ids.length;
  return Object.fromEntries(ids.map((id, i) => [id, (base + (i < extra ? 1 : 0)) / 100]));
}

function unitSplit(rng: Rng, n: number): { total: number; parts: number[] } {
  const totalMicro = rng.int(n, 12) * 1_000_000 + rng.pick([0, 500_000, 250_000, 333_333, 1]);
  const cuts = new Set<number>();
  while (cuts.size < n - 1) cuts.add(rng.int(1, totalMicro - 1));
  const sorted = [...cuts].sort((a, b) => a - b);
  const bounds = [0, ...sorted, totalMicro];
  return { total: totalMicro / 1_000_000, parts: bounds.slice(1).map((b, i) => (b - bounds[i]) / 1_000_000) };
}

function people(rng: Rng, ids: string[], min = 1): string[] {
  return rng.subset(ids, rng.int(Math.min(min, ids.length), ids.length));
}

type Split = 'equal' | 'item_pct' | 'units';

function items(ctx: Ctx, eid: string, ids: string[], currency: string, count: number, split: Split, everyone = false): Item[] {
  const { rng } = ctx;
  return Array.from({ length: count }, (_, j) => {
    const who = everyone ? [...ids] : people(rng, ids);
    const item: Item = { id: `${eid}-i${j}`, name: `item${j}`, amount: amount(rng, currency), members: who };
    if (split === 'item_pct') {
      const values = percentSplit(rng, who.length);
      item.percentages = Object.fromEntries(who.map((id, k) => [id, values[k]]));
    }
    if (split === 'units') {
      const { total, parts } = unitSplit(rng, who.length);
      item.units = { total, allocations: Object.fromEntries(who.map((id, k) => [id, parts[k]])) };
    }
    return item;
  });
}

type Currencies = { trip: string; receipt: string };

function currencies(ctx: Ctx, foreign: boolean, wholeUnitShare = 4): Currencies {
  const { rng } = ctx;
  const trip = rng.int(1, 10) <= wholeUnitShare / 2 ? rng.pick(['JPY', 'KRW', 'VND']) : rng.bool(4, 5) ? 'GBP' : 'EUR';
  if (!foreign) return { trip, receipt: trip };
  return { trip, receipt: rng.pick(FOREIGN[trip]) };
}

function expense(ctx: Ctx, trip: Trip, cur: Currencies, body: Partial<Expense> & { items: Item[] }): Expense {
  const { rng } = ctx;
  const id = body.id ?? `e${String(ctx.index).padStart(6, '0')}-${rng.hex(8)}`;
  const e: Expense = {
    id, title: `E${id.slice(-4)}`, date: '2026-10-01', currency: cur.receipt, payer: rng.pick(trip.members).id,
    tax: 0, tip: 0, discount: 0, ...body,
  };
  const weights = Object.fromEntries(trip.members.filter(m => (m.weight ?? 1) > 1).map(m => [m.id, m.weight!]));
  if (Object.keys(weights).length) e.memberWeights = weights;
  if (cur.receipt !== cur.trip) {
    if (rng.bool(1, 4)) {
      const bank = rng.logInt(1, WHOLE_UNIT.has(cur.trip) ? 200_000 : 400_000);
      e.bankAmount = WHOLE_UNIT.has(cur.trip) ? bank * 100 : bank;
    } else {
      e.fx = { rate: rate(rng, cur.receipt, cur.trip), asOf: '2026-10-01', source: 'manual' };
    }
  }
  return e;
}

function newTrip(ctx: Ctx, currency: string, n: number, weighted = false): Trip {
  return { id: `t-${ctx.cls}-${String(ctx.index).padStart(6, '0')}`, name: `Trip ${ctx.index}`, currency,
    members: members(ctx.rng, n, weighted), expenses: [], drafts: [], payments: [] };
}

const tagsFor = (trip: Trip) => {
  const tags = new Set<string>();
  for (const e of trip.expenses) {
    tags.add(e.currency === trip.currency ? 'domestic' : 'foreign');
    if (WHOLE_UNIT.has(trip.currency)) tags.add('whole-unit-settlement');
    if (WHOLE_UNIT.has(e.currency)) tags.add('whole-unit-receipt');
    if (e.adjustments?.some(a => a.memberSplit)) tags.add('named');
    if (e.adjustments?.some(a => a.rule)) tags.add('offer');
  }
  return [...tags].sort();
};

// ---- Expense makers -------------------------------------------------------

function simpleExpense(ctx: Ctx, trip: Trip, cur: Currencies, split: Split, extras: { scalars?: boolean } = {}): Expense {
  const { rng } = ctx;
  const ids = trip.members.map(m => m.id);
  const eid = `e${String(ctx.index).padStart(6, '0')}-${rng.hex(8)}`;
  const list = items(ctx, eid, ids, cur.receipt, rng.int(1, 6), split);
  const body: Partial<Expense> & { items: Item[] } = { id: eid, items: list };
  if (extras.scalars) {
    const q = quantumOf(cur.receipt);
    // Whole minor units of the receipt currency: up to 30.00 of tax and tip, a discount up to a third of the items.
    const minor = (max: number) => (q === 1 ? rng.int(0, max) : rng.int(0, Math.floor(max / q)) * q);
    body.tax = minor(3000);
    body.tip = minor(3000);
    body.discount = minor(Math.floor(list.reduce((s, i) => s + i.amount, 0) / 3));
  }
  return expense(ctx, trip, cur, body);
}

function receiptPctExpense(ctx: Ctx, trip: Trip, cur: Currencies, equalIntent: boolean): { e: Expense; equal?: string[] } {
  const { rng } = ctx;
  const ids = trip.members.map(m => m.id);
  const eid = `e${String(ctx.index).padStart(6, '0')}-${rng.hex(8)}`;
  const who = equalIntent ? (rng.bool(2, 3) ? [...ids] : people(rng, ids, 2)) : people(rng, ids);
  const list = items(ctx, eid, ids, cur.receipt, rng.int(1, 4), 'equal').map(item => ({ ...item, members: [...who] }));
  const values = percentSplit(rng, who.length);
  const percentages = equalIntent ? equalPercentages(who) : Object.fromEntries(who.map((id, k) => [id, values[k]]));
  return { e: expense(ctx, trip, cur, { id: eid, items: list, percentages }), equal: equalIntent ? who : undefined };
}

function discountExpense(ctx: Ctx, trip: Trip, cur: Currencies): Expense {
  const { rng } = ctx;
  const ids = trip.members.map(m => m.id);
  const eid = `e${String(ctx.index).padStart(6, '0')}-${rng.hex(8)}`;
  const list = items(ctx, eid, ids, cur.receipt, rng.int(1, 6), rng.pick(['equal', 'equal', 'item_pct', 'units'] as Split[]));
  const q = quantumOf(cur.receipt);
  const adjustments: Adjustment[] = [];
  const scope = list.filter(() => rng.bool(7, 10)).map(i => i.id);
  if (!scope.length) scope.push(list[0].id);
  const scoped = list.filter(i => scope.includes(i.id));
  const base = scoped.reduce((s, i) => s + i.amount, 0);
  const minLine = Math.min(...scoped.map(i => i.amount));
  const whole = WHOLE_UNIT.has(cur.receipt);
  // Printed percentages on whole-unit receipts are rarer: most such receipts print fixed amounts.
  const style = rng.pick(whole ? ['fixed', 'fixed', 'manual', 'charge', 'fixed', 'manual', 'charge', 'percent'] : ['fixed', 'fixed', 'percent', 'manual', 'charge']);
  if (style === 'fixed' && base >= q) {
    const value = Math.max(q, Math.floor(base / rng.int(3, 10) / q) * q);
    adjustments.push({ id: `${eid}-a0`, kind: 'discount', amount: value, scope: { type: 'items', itemIds: scope } });
  } else if (style === 'percent') {
    adjustments.push({ id: `${eid}-a0`, kind: 'discount', percent: rng.pick([5, 10, 12.5, 15, 33.33]), scope: { type: 'items', itemIds: scope } });
  } else if (style === 'manual' && minLine >= q) {
    const allocation = Object.fromEntries(scoped.map(i => [i.id, Math.floor(rng.int(0, Math.floor(i.amount / 2)) / q) * q]));
    const total = Object.values(allocation).reduce((s, v) => s + v, 0);
    if (total > 0) adjustments.push({ id: `${eid}-a0`, kind: 'discount', amount: total, allocation, scope: { type: 'items', itemIds: scope } });
  } else {
    adjustments.push({ id: `${eid}-a0`, kind: 'charge', amount: Math.max(q, Math.floor(rng.int(1, 2000) / q) * q), scope: { type: 'items', itemIds: scope } });
  }
  if (rng.bool(1, whole ? 6 : 2)) adjustments.push({ id: `${eid}-a1`, kind: 'discount', percent: rng.pick([5, 10, 12.5, 15]), scope: { type: 'receipt' } });
  if (rng.bool(1, 2)) adjustments.push({ id: `${eid}-a2`, kind: 'charge', amount: Math.max(q, Math.floor(rng.int(1, 2500) / q) * q), scope: { type: 'receipt' } });
  if (rng.bool(1, whole ? 12 : 4)) adjustments.push({ id: `${eid}-a3`, kind: 'charge', percent: rng.pick([10, 12.5, 15]), scope: { type: 'receipt' } });
  if (!adjustments.length) adjustments.push({ id: `${eid}-a9`, kind: 'charge', amount: q * 2, scope: { type: 'receipt' } });
  return expense(ctx, trip, cur, { id: eid, items: list, adjustments });
}

function namedExpense(ctx: Ctx, trip: Trip, cur: Currencies, opts: { halves?: boolean } = {}): Expense {
  const { rng } = ctx;
  const ids = trip.members.map(m => m.id);
  const eid = `e${String(ctx.index).padStart(6, '0')}-${rng.hex(8)}`;
  const q = quantumOf(cur.receipt);
  let list: Item[];
  if (opts.halves) {
    // Odd amounts shared by everyone: each item half and each named half has a remainder of exactly 1/2.
    list = Array.from({ length: rng.int(1, 3) }, (_, j) => ({
      id: `${eid}-i${j}`, name: `item${j}`, amount: (rng.int(10, 50_000) * 2 + 1) * q, members: rng.shuffle(ids),
    }));
  } else {
    list = items(ctx, eid, ids, cur.receipt, rng.int(1, 6), rng.pick(['equal', 'equal', 'item_pct', 'units'] as Split[]));
    }
  const adjustments: Adjustment[] = [];
  if (!opts.halves && rng.bool(1, 4)) {
    adjustments.push({ id: `${eid}-r0`, kind: rng.pick(['charge', 'discount']) as Adjustment['kind'], amount: Math.max(q, Math.floor(rng.int(1, 800) / q) * q), scope: { type: 'receipt' } });
  }
  const count = opts.halves ? 1 : rng.int(1, 3);
  for (let k = 0; k < count; k++) {
    const who = opts.halves ? rng.shuffle(ids) : people(rng, ids);
    const value = opts.halves ? (rng.int(1, 999) * 2 + 1) * q : rng.logInt(1, WHOLE_UNIT.has(cur.receipt) ? 30 : 3000) * q;
    let kind: Adjustment['kind'] = opts.halves ? 'charge' : rng.pick(['charge', 'charge', 'discount']);
    let memberSplit: Adjustment['memberSplit'];
    if (opts.halves || rng.bool(3, 5)) {
      memberSplit = { mode: 'equal', memberIds: who };
    } else {
      const units = value / q;
      const cuts = Array.from({ length: who.length - 1 }, () => rng.int(0, units)).sort((a, b) => a - b);
      const bounds = [0, ...cuts, units];
      const parts = bounds.slice(1).map((b, i) => (b - bounds[i]) * q);
      memberSplit = parts.some(Boolean) ? { mode: 'exact', amounts: Object.fromEntries(who.map((id, i) => [id, parts[i]])) }
        : { mode: 'equal', memberIds: who };
    }
    if (kind === 'discount') {
      // A named discount must not exceed any named person's entitlement: check with the oracle.
      const probe = { ...expenseShell(eid, cur, list), adjustments: [...adjustments] };
      try {
        const before = receiptEntitlement(probe as Expense, trip.members);
        const shares = memberSplit.mode === 'equal' ? Object.fromEntries(who.map(id => [id, value / who.length])) : memberSplit.amounts;
        if (Object.entries(shares).some(([id, part]) => before.byMember.get(id)!.n < BigInt(Math.ceil(part)) * before.byMember.get(id)!.d)) kind = 'charge';
      } catch (error) {
        if (!(error instanceof PolicyUndefined)) throw error;
        kind = 'charge';
      }
    }
    adjustments.push({ id: `${eid}-n${k}`, kind, amount: value, scope: { type: 'receipt' }, memberSplit });
  }
  return expense(ctx, trip, cur, { id: eid, items: list, adjustments });
}

const expenseShell = (id: string, cur: Currencies, list: Item[]): Expense =>
  ({ id, title: 'probe', date: '2026-10-01', currency: cur.receipt, payer: '', tax: 0, tip: 0, discount: 0, items: list });

const PRESETS: Record<string, OfferRule> = {
  bogof: { version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 0, pairing: 'highest-lowest' },
  secondPrice: { version: 1, buy: 2, cheapest: 1, benefit: 'price', value: 100, pairing: 'highest-lowest' },
};

function offerExpense(ctx: Ctx, trip: Trip, cur: Currencies): { e: Expense; uses: Record<string, string[][]> } {
  const { rng } = ctx;
  const ids = trip.members.map(m => m.id);
  const eid = `e${String(ctx.index).padStart(6, '0')}-${rng.hex(8)}`;
  const q = quantumOf(cur.receipt);
  const style = rng.pick(['bogof', 'secondPrice', 'custom', 'custom', 'bundle', 'receipt']);
  // Distinct prices, so the cheapest portion of every use is unambiguous.
  const lineCount = style === 'receipt' ? rng.int(1, 5) : rng.int(2, 8);
  const prices = new Set<number>();
  while (prices.size < lineCount) prices.add(WHOLE_UNIT.has(cur.receipt) ? rng.logInt(1, 3000) * 100 : rng.logInt(50, 3000));
  const list: Item[] = [...prices].map((price, j) => ({ id: `${eid}-i${j}`, name: `item${j}`, amount: price, members: rng.subset(ids, rng.int(1, Math.min(2, ids.length))) }));
  const descending = [...list].sort((a, b) => b.amount - a.amount);
  const adjustments: Adjustment[] = [];
  const uses: Record<string, string[][]> = {};
  const aid = `${eid}-o0`;
  if (style === 'bogof' || style === 'secondPrice') {
    const rule = { ...PRESETS[style] };
    if (style === 'secondPrice' && WHOLE_UNIT.has(cur.receipt)) rule.value = 1000;
    const pairs = Math.floor(descending.length / 2);
    uses[aid] = Array.from({ length: pairs }, (_, i) => [descending[i].id, descending[descending.length - 1 - i].id]);
    adjustments.push({ id: aid, kind: 'discount', rule, rewardOnly: rng.bool(1, 2), scope: { type: 'items', itemIds: list.map(i => i.id) } });
  } else if (style === 'custom') {
    const buy = Math.min(rng.int(2, 3), list.length);
    const useCount = Math.max(1, Math.min(Math.floor(list.length / buy), rng.int(1, 3)));
    const chosen = descending.slice(0, useCount * buy);
    const scopeIds = list.filter(i => chosen.includes(i)).map(i => i.id);
    const benefit = rng.pick(['price', 'amount', 'percent'] as OfferRule['benefit'][]);
    const cheapest = rng.bool(3, 4) ? rng.int(1, buy - 1) : undefined;
    const rewardOnly = cheapest !== undefined && rng.bool(1, 2);
    const value = benefit === 'percent' ? rng.pick([10, 25, 33.33, 50]) : rng.int(1, 6) * (WHOLE_UNIT.has(cur.receipt) ? 10 * q : 50);
    const rule: OfferRule = { version: 1, buy, benefit, value, ...(cheapest !== undefined ? { cheapest } : {}) };
    uses[aid] = Array.from({ length: useCount }, (_, u) => chosen.slice(u * buy, (u + 1) * buy).map(i => i.id));
    adjustments.push({ id: aid, kind: 'discount', rule, ...(rewardOnly ? { rewardOnly } : {}), scope: { type: 'items', itemIds: scopeIds } });
  } else if (style === 'bundle') {
    const chosen = list.filter(() => rng.bool(3, 4));
    if (chosen.length < 2) chosen.splice(0, chosen.length, ...list.slice(0, 2));
    const total = chosen.reduce((s, i) => s + i.amount, 0);
    const benefit = rng.pick(['price', 'amount', 'percent'] as OfferRule['benefit'][]);
    const value = benefit === 'percent' ? rng.pick([10, 15, 20, 12.5]) : Math.max(q, Math.floor(total * rng.int(30, 95) / 100 / q) * q);
    uses[aid] = [chosen.map(i => i.id)];
    adjustments.push({ id: aid, kind: 'discount', rule: { version: 1, benefit, value }, scope: { type: 'items', itemIds: chosen.map(i => i.id) } });
  } else {
    const total = list.reduce((s, i) => s + i.amount, 0);
    const benefit = rng.pick(['amount', 'percent'] as OfferRule['benefit'][]);
    const value = benefit === 'percent' ? rng.pick([5, 10, 20]) : Math.max(q, Math.floor(total * rng.int(5, 40) / 100 / q) * q);
    adjustments.push({ id: aid, kind: 'discount', rule: { version: 1, benefit, value }, scope: { type: 'receipt' } });
  }
  return { e: expense(ctx, trip, cur, { id: eid, items: list, adjustments }), uses };
}

// ---- Classes --------------------------------------------------------------

function one(ctx: Ctx): Fixture {
  const { rng, cls } = ctx;
  const intent: Fixture['intent'] = {};
  let trip: Trip;
  const foreign = cls === 'fx' ? true : ['discounts', 'named', 'offers'].includes(cls) ? rng.bool(2, 5) : false;
  const cur = currencies(ctx, foreign, cls === 'equal' || cls === 'named' || cls === 'fx' ? 4 : 2);
  switch (cls) {
    case 'equal': case 'weighted': case 'item_pct': case 'units': case 'scalars': case 'fx': {
      trip = newTrip(ctx, cur.trip, rng.int(2, 9), cls === 'weighted' || (cls === 'scalars' && rng.bool(1, 3)));
      const split: Split = cls === 'item_pct' ? 'item_pct' : cls === 'units' ? 'units'
        : cls === 'fx' ? rng.pick(['equal', 'item_pct', 'units'] as Split[]) : 'equal';
      trip.expenses.push(simpleExpense(ctx, trip, cur, split, { scalars: cls === 'scalars' || (cls === 'fx' && rng.bool(1, 3)) }));
      break;
    }
    case 'receipt_pct': {
      trip = newTrip(ctx, cur.trip, rng.int(2, 9));
      const { e, equal } = receiptPctExpense(ctx, trip, cur, rng.bool(2, 5));
      trip.expenses.push(e);
      if (equal) intent.equalAmong = { [e.id]: equal };
      break;
    }
    case 'discounts':
      trip = newTrip(ctx, cur.trip, rng.int(2, 9));
      trip.expenses.push(discountExpense(ctx, trip, cur));
      break;
    case 'named':
      trip = newTrip(ctx, cur.trip, rng.int(2, 9));
      trip.expenses.push(namedExpense(ctx, trip, cur));
      break;
    case 'offers': {
      trip = newTrip(ctx, cur.trip, rng.int(2, 6));
      const { e, uses } = offerExpense(ctx, trip, cur);
      trip.expenses.push(e);
      if (Object.keys(uses).length) intent.offerUses = uses;
      break;
    }
    case 'trips': {
      const tripCurrency = rng.int(1, 10) <= 2 ? rng.pick(['JPY', 'KRW']) : rng.pick(['GBP', 'GBP', 'EUR']);
      trip = newTrip(ctx, tripCurrency, rng.int(2, 6), rng.bool(1, 4));
      const count = rng.int(2, 10);
      for (let k = 0; k < count; k++) {
        const sub: Ctx = { ...ctx, index: ctx.index * 100 + k };
        const c = rng.bool(1, 4) ? { trip: tripCurrency, receipt: rng.pick(FOREIGN[tripCurrency]) } : { trip: tripCurrency, receipt: tripCurrency };
        const kind = rng.pick(['equal', 'item_pct', 'units', 'scalars', 'receipt_pct', 'discounts', 'named', 'named']);
        if (kind === 'receipt_pct') {
          const { e, equal } = receiptPctExpense(sub, trip, c, rng.bool(1, 2));
          trip.expenses.push(e);
          if (equal) intent.equalAmong = { ...(intent.equalAmong ?? {}), [e.id]: equal };
        } else if (kind === 'discounts') trip.expenses.push(discountExpense(sub, trip, c));
        else if (kind === 'named') trip.expenses.push(namedExpense(sub, trip, c));
        else trip.expenses.push(simpleExpense(sub, trip, c, kind === 'scalars' ? 'equal' : kind as Split, { scalars: kind === 'scalars' }));
      }
      // Partial repayments already recorded, in whole settlement units.
      const q = quantumOf(tripCurrency);
      for (let p = 0; p < rng.int(0, 3); p++) {
        const [from, to] = rng.subset(trip.members, 2).map(m => m.id);
        trip.payments.push({ id: `p${p}-${rng.hex(6)}`, from, to, amount: rng.logInt(1, 5000) * q, date: '2026-10-02' });
      }
      if (rng.bool(2, 5)) intent.settleWithObservedPayments = true;
      break;
    }
    case 'cancel': {
      // Two or three people and several named entries whose shares each sit exactly on a half unit,
      // so that per-entry rounding errors can cancel across entries (plan 2.1: "cancelling errors").
      const tripCurrency = rng.bool(1, 4) ? 'JPY' : 'GBP';
      trip = newTrip(ctx, tripCurrency, 2);
      const count = rng.pick([2, 2, 2, 3, 4, 6]);
      for (let k = 0; k < count; k++) {
        const sub: Ctx = { ...ctx, index: ctx.index * 100 + k };
        trip.expenses.push(namedExpense(sub, trip, { trip: tripCurrency, receipt: tripCurrency }, { halves: true }));
      }
      intent.settleWithObservedPayments = rng.bool(1, 2);
      break;
    }
    default:
      throw new Error(`Unknown class ${cls}`);
  }
  return { id: `${cls}/${CLASS_SEEDS[cls as GeneratedClass]}/${ctx.index}`, class: cls, seed: CLASS_SEEDS[cls as GeneratedClass], index: ctx.index, tags: tagsFor(trip), trip, intent };
}

export function generateClass(cls: GeneratedClass, count = FIXTURES_PER_CLASS): Fixture[] {
  const rng = new Rng(CLASS_SEEDS[cls]);
  return Array.from({ length: count }, (_, index) => one({ rng, cls, index }));
}
