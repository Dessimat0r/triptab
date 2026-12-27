// Package 3.1 candidate only. No saved rule, API or client selects this path.
import { sha256Hex } from './data-utils';
import { allocateExact, currencyQuantum, expenseTotal, namedEntitlements, type Currency, type Expense } from './model';

export async function allocateStableUnits(expenseId: string, units: number, ids: string[], weights: bigint[]) {
  if (!expenseId || !Number.isSafeInteger(units) || units <= 0 || ids.length !== weights.length
    || new Set(ids).size !== ids.length || ids.some(id => !id) || weights.some(w => w < BigInt(0))
    || !weights.some(Boolean)) throw Error('Invalid allocation inputs.');
  const keys = await Promise.all(ids.map(async id => ({
    id, key: await sha256Hex(JSON.stringify(['triptab-tie-v1', expenseId, id])),
  })));
  keys.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ranks = new Map(keys.map(({ id }, i) => [id, i]));
  return allocateExact(units, weights, ids.map(id => ranks.get(id)!));
}

export async function equalMembershipShares(expenseId: string, amount: number, currency: Currency, selected: string[]) {
  const quantum = currencyQuantum(currency);
  const units = await allocateStableUnits(expenseId, amount / quantum, selected, selected.map(() => BigInt(1)));
  return new Map(selected.map((id, i) => [id, units[i] * quantum]));
}

// Limit this rehearsal to the fixed printed adjustments covered by the
// independent oracle. Never infer an offer policy from a stored discount.
export async function namedCandidateShares(entry: Expense, members: { id: string }[], currency: Currency) {
  if (!entry.adjustments?.some(a => a.memberSplit) || !entry.adjustments.every(a =>
    a.amount !== undefined && a.rule === undefined && a.percent === undefined
    && (a.scope.type === 'receipt' || (!a.memberSplit && a.allocation !== undefined)))) {
    throw Error('Outside the fixed adjustment contract.');
  }
  const quantum = currencyQuantum(currency);
  const amount = expenseTotal(entry, currency);
  const units = await allocateStableUnits(entry.id, amount / quantum, members.map(m => m.id), namedEntitlements(entry, members));
  return units.map(value => value * quantum);
}
