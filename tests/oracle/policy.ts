/**
 * Independent expected financial policy (package 2.1).
 *
 * This module states, in exact rational arithmetic, what each traveller
 * should owe for an entry and what each balance should be. It shares no code
 * with TripTab: it reads the stored trip format (types.ts) and applies the
 * rules below, which are the approved policy (plan §2.5) and the stated-intent
 * model of the December review's oracle (FINANCIAL_CROSSCHECK.md §1):
 *
 * Receipt entitlement (receipt-currency minor units, exact):
 *  1. Item-scoped adjustments apply first, in list order, to the lines'
 *     current prices. Their line parts are printed, whole minor units of the
 *     receipt currency, as on the receipt (the printed-line policy; ISO 4217
 *     minor units, so whole yen on a JPY receipt): a fixed amount is divided
 *     in proportion to the lines' printed prices, largest remainder; a
 *     percentage is printed per line, half up; a manual allocation is used
 *     as given; an offer follows offers.ts (uses formed from eligible lines,
 *     dearest first; each use's saving is printed, then divided over that
 *     use's lines the same way).
 *     Where lines' exact parts tie for the last unit, no approved rule says
 *     which printed line carries it (package 3.1 ranks settlement shares,
 *     not receipt lines). The policy records the tie group (lines, units to
 *     give, floors). If TripTab's printed parts are an admissible resolution
 *     of every tie, the expectation adopts them, so net prices and shares
 *     downstream are still checked exactly; otherwise it resolves by line
 *     order and the tied parts are judged inadmissible.
 *     The expected receipt lines (ExpectedLines) are: each adjustment's
 *     amount, its parts by item ID, an offer's uses with their savings, and
 *     each item's net price after this step.
 *  2. Receipt-scoped adjustments apply next, in list order. A percentage is a
 *     printed amount: running receipt base x percent, half up to a whole
 *     minor unit. A discount larger than what it applies to (its lines, or
 *     the running receipt) has no defined meaning, so the policy expects a
 *     refusal.
 *  3. Unnamed receipt amounts (receipt-scoped adjustments, tax, tip, the
 *     discount field) are shared in proportion to each person's exact item
 *     subtotal. A whole-receipt percentage split divides the proportional
 *     total by its percentages instead. With no item subtotal at all, the
 *     people on the receipt share by their "counts as" weight.
 *  4. Item weights are unit allocations if given, else item percentages, else
 *     each person's "counts as" weight (default 1).
 *  5. A named adjustment belongs only to the named people: equal means
 *     amount / k each, exactly; exact means the stated amounts. Named amounts
 *     are combined with the rest of the entitlement before any rounding
 *     (approved F2 policy, points 1-2).
 *  6. Where the person chose "Split equally" on the whole bill (F1), the
 *     intent is equal membership, not the stored two-decimal percentages.
 *
 * Settlement (approved policy, plan §2.5):
 *  7. The settlement total C is the receipt total in the same currency; the
 *     bank charge when given; otherwise the receipt total x the stored decimal
 *     rate, rounded half up once to the settlement currency's whole minor
 *     unit (ISO 4217: whole yen, won, dong, krona and peso).
 *  8. Each person's exact entitlement is C x (their receipt entitlement /
 *     the receipt total). Allocate whole settlement units: everyone gets the
 *     floor; the remaining units go in descending order of exact fractional
 *     remainder. Where remainders are identical, the approved expense-specific
 *     ranking decides; package 3.1 defines it, so until then a tie is
 *     reported as a tie group (who may receive how many units), and the
 *     comparator checks admissibility, conservation and determinism only.
 *
 * Ledger:
 *  9. The payer is credited C for each entry; each person is debited their
 *     share; a payment credits its sender and debits its recipient. Balances
 *     are per member ID and sum to zero.
 */
import { offerDetail, printedPercent, printedSplit, receiptOfferSaving, type ItemTie, type Line } from './offers';
import { Q, big, sum } from './rational';
import type { Expense, Fixture, Member, Trip } from './types';

/** ISO 4217 minor-unit exponents used by the corpus; every other currency has two decimals. */
const ISO_EXPONENT: Record<string, number> = { JPY: 0, KRW: 0, VND: 0, ISK: 0, CLP: 0 };
/** One whole settlement unit, in the stored hundredths. */
export const quantumOf = (currency: string) => 10 ** (2 - (ISO_EXPONENT[currency] ?? 2));

export class PolicyUndefined extends Error {}

/** The expected receipt lines of one entry, in receipt-currency hundredths. */
export type ExpectedLines = {
  /** The receipt currency's minor unit, in hundredths (100 for whole yen): the step of a printed part. */
  minor: bigint;
  /** Net price of each item after item-scoped adjustments, by item ID. */
  net: Map<string, bigint>;
  /** Every adjustment, by adjustment ID: its unsigned amount and, when item-scoped, its part on each item. */
  adjustments: Map<string, {
    amount: bigint;
    parts?: Map<string, bigint>;
    /** Exact ties in a printed split: not approved policy, so any admissible resolution is accepted. */
    ties: (ItemTie & { resolved: 'line-order' | 'observed' })[];
    /** Offer uses as the fixture states them, with each use's saving. */
    uses?: { items: string[]; saving: bigint }[];
  }>;
};

export type ReceiptEntitlement = {
  /** Exact receipt-currency entitlement per member ID (all trip members, zero if not involved). */
  byMember: Map<string, Q>;
  /** Exact receipt total, named adjustments included. */
  total: Q;
  lines: ExpectedLines;
};

/** Line parts TripTab printed, by adjustment ID and item ID: used only to pick among the admissible resolutions of an exact tie. */
export type PrintedChoice = Record<string, Record<string, number> | undefined>;

/** Whether `observed` is an admissible resolution of `tie` given the untied `parts`. */
function admissibleResolution(ids: string[], parts: bigint[], ties: ItemTie[], observed: Record<string, number> | undefined, quantum: bigint): bigint[] | null {
  if (!observed || ties.length === 0) return null;
  const tied = new Map<string, ItemTie>();
  for (const tie of ties) for (const id of tie.items) tied.set(id, tie);
  const chosen: bigint[] = [];
  for (const [k, id] of ids.entries()) {
    if (observed[id] === undefined) return null;
    const value = big(observed[id]);
    const tie = tied.get(id);
    if (!tie) { if (value !== parts[k]) return null; }
    else if (value !== tie.floor.get(id)! && value !== tie.floor.get(id)! + quantum) return null;
    chosen.push(value);
  }
  for (const tie of ties) {
    const extra = tie.items.filter(id => big(observed[id]) === tie.floor.get(id)! + quantum).length;
    if (extra !== tie.extra) return null;
  }
  return chosen;
}

const weightOf = (expense: Expense, member: Member | undefined, id: string) =>
  Q.of(expense.memberWeights?.[id] ?? member?.weight ?? 1);

export function receiptEntitlement(expense: Expense, members: Member[], intentEqual?: string[], offerUses?: Record<string, string[][]>, printed?: PrintedChoice): ReceiptEntitlement {
  const memberById = new Map(members.map(m => [m.id, m]));
  const net = new Map(expense.items.map(item => [item.id, big(item.amount)]));
  const position = new Map(expense.items.map((item, i) => [item.id, i]));
  const adjustments = expense.adjustments ?? [];
  const sign = (kind: string) => (kind === 'discount' ? BigInt(-1) : BigInt(1));
  // Printed amounts are whole minor units of the receipt currency (whole yen for a JPY receipt).
  const minor = big(quantumOf(expense.currency));

  const expectedAdjustments: ExpectedLines['adjustments'] = new Map();

  // 1. Item-scoped adjustments, list order, printed whole-unit line parts.
  for (const adjustment of adjustments) {
    if (adjustment.scope.type !== 'items') continue;
    if (adjustment.memberSplit) throw new PolicyUndefined('Named item-scoped adjustments are outside the stated policy');
    const ids = adjustment.scope.itemIds;
    let parts: bigint[];
    let ties: ItemTie[] = [];
    let uses: { items: string[]; saving: bigint }[] | undefined;
    if (adjustment.rule) {
      const stated = offerUses?.[adjustment.id];
      if (!stated) throw new PolicyUndefined('Offer uses are not stated');
      const lines = new Map<string, Line>(ids.map(id => [id, { id, position: position.get(id)!, price: net.get(id)! }]));
      const detail = offerDetail(adjustment, lines, stated, minor);
      parts = ids.map(id => detail.parts.get(id) ?? BigInt(0));
      ties = detail.ties;
      uses = detail.uses;
    } else if (adjustment.allocation) {
      parts = ids.map(id => big(adjustment.allocation![id]));
    } else if (adjustment.percent !== undefined) {
      parts = ids.map(id => printedPercent(net.get(id)!, adjustment.percent!, minor));
    } else {
      const printedPrices = ids.map(id => big(expense.items.find(item => item.id === id)!.amount));
      const split = printedSplit(big(adjustment.amount!), ids.map((id, k) => ({ position: position.get(id)!, weight: printedPrices[k] })), minor);
      parts = split.parts;
      if (split.tie) ties = [{ items: split.tie.indexes.map(k => ids[k]), extra: split.tie.extra, floor: new Map(split.tie.indexes.map((k, n) => [ids[k], split.tie!.floor[n]])) }];
    }
    // An exact tie is not decided by policy: if TripTab printed an admissible resolution, everything after follows it.
    const chosen = admissibleResolution(ids, parts, ties, printed?.[adjustment.id], minor);
    if (chosen) parts = chosen;
    if (adjustment.kind === 'discount' && ids.some((id, k) => parts[k] > net.get(id)!)) throw new PolicyUndefined('A discount exceeds the lines it applies to');
    ids.forEach((id, k) => net.set(id, net.get(id)! + sign(adjustment.kind) * parts[k]));
    expectedAdjustments.set(adjustment.id, {
      amount: parts.reduce((s, part) => s + part, BigInt(0)),
      parts: new Map(ids.map((id, k) => [id, parts[k]])),
      ties: ties.map(tie => ({ ...tie, resolved: chosen ? 'observed' as const : 'line-order' as const })),
      ...(uses ? { uses } : {}),
    });
  }
  const netAfterItems = new Map(net);

  // 2. Receipt-scoped adjustments, list order.
  const lineTotal = () => [...net.values()].reduce((s, v) => s + v, BigInt(0));
  let receiptDelta = BigInt(0);
  let runningDelta = BigInt(0);
  const named = new Map<string, Q>();
  let namedTotal = Q.zero;
  for (const adjustment of adjustments) {
    if (adjustment.scope.type !== 'receipt') continue;
    const base = lineTotal() + runningDelta;
    const amount = adjustment.rule ? receiptOfferSaving(adjustment.rule, base, minor)
      : adjustment.percent !== undefined ? printedPercent(base > BigInt(0) ? base : BigInt(0), adjustment.percent, minor)
        : big(adjustment.amount!);
    if (adjustment.kind === 'discount' && amount > base) throw new PolicyUndefined('A discount exceeds the receipt it applies to');
    expectedAdjustments.set(adjustment.id, { amount, ties: [] });
    const signed = sign(adjustment.kind) * amount;
    runningDelta += signed;
    const split = adjustment.memberSplit;
    if (!split) { receiptDelta += signed; continue; }
    namedTotal = namedTotal.add(Q.of(signed));
    if (split.mode === 'equal') {
      const each = Q.of(signed, split.memberIds.length);
      for (const id of split.memberIds) named.set(id, (named.get(id) ?? Q.zero).add(each));
    } else {
      for (const [id, part] of Object.entries(split.amounts)) named.set(id, (named.get(id) ?? Q.zero).add(Q.of(sign(adjustment.kind) * big(part))));
    }
  }

  // 3-4. Proportional entitlement.
  const proportional = Q.of(lineTotal() + receiptDelta + big(expense.tax) + big(expense.tip) - big(expense.discount));
  const subtotal = new Map<string, Q>();
  for (const item of expense.items) {
    const amount = Q.of(net.get(item.id)!);
    const weights = item.members.map(id => item.units ? Q.decimal(item.units.allocations[id])
      : item.percentages ? Q.decimal(item.percentages[id]) : weightOf(expense, memberById.get(id), id));
    const W = sum(weights);
    if (W.isZero()) continue;
    item.members.forEach((id, k) => subtotal.set(id, (subtotal.get(id) ?? Q.zero).add(amount.mul(weights[k]).div(W))));
  }
  const byMember = new Map<string, Q>(members.map(m => [m.id, Q.zero]));
  const add = (id: string, value: Q) => {
    if (!byMember.has(id)) throw new PolicyUndefined(`Entitlement for a non-member ${id}`);
    byMember.set(id, byMember.get(id)!.add(value));
  };
  if (intentEqual) {
    // F1: "Split equally" means equal membership of the whole bill.
    for (const id of intentEqual) add(id, proportional.div(Q.of(intentEqual.length)));
  } else if (expense.percentages) {
    for (const [id, p] of Object.entries(expense.percentages)) add(id, proportional.mul(Q.decimal(p)).div(Q.of(100)));
  } else {
    let S = sum(subtotal.values());
    let basis = subtotal;
    if (S.isZero()) {
      const on = new Set(expense.items.flatMap(item => item.members));
      basis = new Map(members.filter(m => on.has(m.id)).map(m => [m.id, weightOf(expense, m, m.id)]));
      S = sum(basis.values());
      if (S.isZero()) throw new PolicyUndefined('Nobody to share the receipt');
    }
    for (const [id, value] of basis) add(id, proportional.mul(value).div(S));
  }

  // 5. Named amounts, combined before any rounding.
  for (const [id, value] of named) add(id, value);
  return { byMember, total: proportional.add(namedTotal), lines: { minor, net: netAfterItems, adjustments: expectedAdjustments } };
}

export type ExpectedEntry = {
  expenseId: string;
  currency: string;
  quantum: number;
  /** Settlement total C, in hundredths (a multiple of the quantum). */
  total: number;
  /** Exact entitlement per member ID, in settlement hundredths. */
  exact: Map<string, Q>;
  /** Floor of each member's entitlement, in settlement units of `quantum`. */
  floor: Map<string, bigint>;
  /** Every member's allocation when it does not depend on a tie, in hundredths. */
  pinned: Map<string, number>;
  /** Members whose allocation is decided by an exact remainder tie, and how many of them get one more unit. */
  tie: { members: string[]; extraUnits: number; floor: Map<string, number> } | null;
  /** The expected receipt lines (receipt currency). */
  lines: ExpectedLines;
};

/** The settlement total C for an entry (rule 7). */
export function settlementTotal(expense: Expense, tripCurrency: string, receiptTotal: Q): bigint {
  const quantum = big(quantumOf(tripCurrency));
  if (expense.currency === tripCurrency) {
    if (!receiptTotal.isInteger()) throw new PolicyUndefined('Receipt total is not a whole minor unit');
    return receiptTotal.n;
  }
  if (expense.bankAmount !== undefined) return big(expense.bankAmount);
  if (!expense.fx) throw new PolicyUndefined('Foreign receipt without a rate or bank charge');
  return receiptTotal.mul(Q.decimal(expense.fx.rate)).div(Q.of(quantum)).roundHalfUp() * quantum;
}

/** Rule 8: whole settlement units, descending exact remainder, exact ties reported. */
export function allocateUnits(totalUnits: bigint, exactUnits: Map<string, Q>): { floor: Map<string, bigint>; pinnedExtra: Set<string>; tie: { members: string[]; extraUnits: number } | null } {
  const floor = new Map<string, bigint>();
  for (const [id, value] of exactUnits) floor.set(id, value.floor());
  let remaining = totalUnits - [...floor.values()].reduce((s, v) => s + v, BigInt(0));
  if (remaining < BigInt(0)) throw new Error('Allocation floors exceed the total');
  const groups = new Map<string, { frac: Q; members: string[] }>();
  for (const [id, value] of exactUnits) {
    const frac = value.frac();
    if (frac.isZero()) continue;
    const key = frac.toString();
    const group = groups.get(key) ?? { frac, members: [] };
    group.members.push(id);
    groups.set(key, group);
  }
  const ordered = [...groups.values()].sort((a, b) => b.frac.cmp(a.frac));
  const pinnedExtra = new Set<string>();
  let tie: { members: string[]; extraUnits: number } | null = null;
  for (const group of ordered) {
    if (remaining <= BigInt(0)) break;
    if (BigInt(group.members.length) <= remaining) {
      for (const id of group.members) pinnedExtra.add(id);
      remaining -= BigInt(group.members.length);
    } else {
      tie = { members: [...group.members].sort(), extraUnits: Number(remaining) };
      remaining = BigInt(0);
    }
  }
  if (remaining !== BigInt(0)) throw new Error('Remaining units could not be placed');
  return { floor, pinnedExtra, tie };
}

export function expectedEntry(expense: Expense, trip: Trip, fixture?: Pick<Fixture, 'intent'>, printed?: PrintedChoice): ExpectedEntry {
  const entitlement = receiptEntitlement(expense, trip.members, fixture?.intent.equalAmong?.[expense.id], fixture?.intent.offerUses, printed);
  if (entitlement.total.sign() <= 0) throw new PolicyUndefined('Receipt total must be positive');
  const C = settlementTotal(expense, trip.currency, entitlement.total);
  if (C <= BigInt(0)) throw new PolicyUndefined('Settlement total must be positive');
  for (const value of entitlement.byMember.values()) if (value.sign() < 0) throw new PolicyUndefined('A negative entitlement');
  const quantum = quantumOf(trip.currency);
  const exact = new Map<string, Q>();
  for (const [id, value] of entitlement.byMember) exact.set(id, Q.of(C).mul(value).div(entitlement.total));
  const units = new Map([...exact].map(([id, value]) => [id, value.div(Q.of(quantum))]));
  const { floor, pinnedExtra, tie } = allocateUnits(C / big(quantum), units);
  const pinned = new Map<string, number>();
  const tied = new Set(tie?.members ?? []);
  for (const [id, f] of floor) {
    if (tied.has(id)) continue;
    pinned.set(id, Number((f + (pinnedExtra.has(id) ? BigInt(1) : BigInt(0))) * big(quantum)));
  }
  return {
    expenseId: expense.id, currency: trip.currency, quantum, total: Number(C), exact, floor, pinned, lines: entitlement.lines,
    tie: tie ? { ...tie, floor: new Map(tie.members.map(id => [id, Number(floor.get(id)! * big(quantum))])) } : null,
  };
}

/** Rule 9: balances from per-entry shares, payer credits and payments, by member ID. */
export function ledgerBalances(trip: Trip, entries: { payer: string; total: number; shares: Map<string, number> }[]): Map<string, bigint> {
  const balance = new Map<string, bigint>(trip.members.map(m => [m.id, BigInt(0)]));
  const move = (id: string, delta: bigint) => {
    if (!balance.has(id)) throw new Error(`Ledger names a non-member ${id}`);
    balance.set(id, balance.get(id)! + delta);
  };
  for (const entry of entries) {
    move(entry.payer, big(entry.total));
    for (const [id, share] of entry.shares) move(id, -big(share));
  }
  for (const payment of trip.payments) {
    move(payment.from, big(payment.amount));
    move(payment.to, -big(payment.amount));
  }
  return balance;
}
