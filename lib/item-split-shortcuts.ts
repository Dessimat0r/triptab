import { itemSplitError, type DraftItem, type Trip } from "./model";

type Allocation = Pick<DraftItem, "members" | "percentages" | "units" | "splitMode">;
type Member = Pick<Trip["members"][number], "id" | "name">;

export function canCopyItemSplit(prior: DraftItem | undefined, target: DraftItem, roster: ReadonlySet<string>): prior is DraftItem {
  return !!prior && !itemSplitError(prior) && prior.members.every(id => roster.has(id))
    && (!prior.units || prior.quantity?.total === target.quantity?.total);
}

/** Apply only explicit allocation changes. Prices, quantities and identifiers stay on the target. */
export function itemSplitShortcut<T extends DraftItem>(
  items: T[], itemId: string, scope: readonly Member[], action: { only: string } | { previous: true }
): T[] {
  const index = items.findIndex(item => item.id === itemId);
  if (index < 0) return items;
  const target = items[index];
  const roster = new Set(scope.map(member => member.id));
  const prior = items[index - 1];
  let allocation: Allocation;
  if ("only" in action) {
    if (!roster.has(action.only)) return items;
    allocation = { members: [action.only], percentages: undefined, units: undefined, splitMode: "custom" };
  } else {
    if (!canCopyItemSplit(prior, target, roster)) return items;
    allocation = {
      members: [...prior.members],
      percentages: prior.percentages && { ...prior.percentages },
      units: prior.units && { ...prior.units, allocations: { ...prior.units.allocations } },
      splitMode: "custom",
    };
  }
  return items.map((item, position) => position === index ? { ...item, ...allocation } : item);
}

export type ItemRange = { start: number; ids: string[] };

export function itemRange(items: readonly Pick<DraftItem, "id">[], first: string, last: string): ItemRange | null {
  if (!/^[1-9]\d{0,3}$/.test(first) || !/^[1-9]\d{0,3}$/.test(last)) return null;
  const start = Number(first) - 1, end = Number(last) - 1;
  if (start > end || end >= items.length) return null;
  return { start, ids: items.slice(start, end + 1).map(item => item.id) };
}

/** One atomic edit; fail closed if the receipt order changed since the range was chosen. */
export function assignItemRange<T extends DraftItem>(items: T[], range: ItemRange, scope: readonly Member[], buyer: string): T[] {
  if (!scope.some(member => member.id === buyer) || !range.ids.length || range.start < 0
    || range.ids.some((id, offset) => items[range.start + offset]?.id !== id)) return items;
  return items.map((item, index) => index >= range.start && index < range.start + range.ids.length ? {
    ...item, members: [buyer], percentages: undefined, units: undefined, splitMode: "custom",
  } : item);
}
