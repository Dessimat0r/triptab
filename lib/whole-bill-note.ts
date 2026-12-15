import { applyAdjustments, type Adjustment } from './adjustments';

type Entry = { items: Parameters<typeof applyAdjustments>[0]; adjustments?: readonly Adjustment[]; currency?: string | null };
export type NamedAdjustment = { label: string; kind: Adjustment['kind']; amount: number; people: { id: string; name: string; amount: number }[] };

/**
 * D2 (package 1.6): adjustments that name the people they affect take precedence over a
 * whole-bill percentage split. Each comes off (or onto) only its named people's shares;
 * the percentages are worked out before them (`shares` in model.ts, `explicitMembers`).
 * This only describes that rule, in the calculator's own resolved amounts, and changes no money.
 */
export function namedAdjustments(entry: Entry, members: readonly { id: string; name: string }[]): NamedAdjustment[] {
  if (!entry.adjustments?.some(adjustment => adjustment.memberSplit)) return [];
  const { applied } = applyAdjustments(entry.items, entry.adjustments, entry.currency);
  return entry.adjustments.flatMap(adjustment => {
    const resolved = applied.find(value => value.id === adjustment.id);
    if (!adjustment.memberSplit || !resolved?.members) return [];
    return [{ label: adjustment.label?.trim() || (adjustment.kind === 'discount' ? 'Discount' : 'Charge'), kind: adjustment.kind, amount: resolved.amount,
      people: Object.entries(resolved.members).map(([id, amount]) => ({ id, name: members.find(member => member.id === id)?.name ?? id, amount })) }];
  });
}

/** "Named credits", "Named charges" or "Named credits and charges". */
export function namedAdjustmentHeading(named: readonly NamedAdjustment[]): string {
  const credits = named.some(value => value.kind === 'discount'), charges = named.some(value => value.kind === 'charge');
  return credits && charges ? 'Named credits and charges' : charges ? 'Named charges' : 'Named credits';
}
