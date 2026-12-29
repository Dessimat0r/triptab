import { z } from 'zod';
import { boundedArray } from './bounded-validation';
import type { Expense, Trip } from './model';

export const acceptedAllocationSchema = z.object({
  version: z.literal(1),
  currency: z.string().length(3),
  total: z.number().int().positive(),
  shares: boundedArray(z.object({ memberId: z.string().min(1).max(100), amount: z.number().int() }).strict(), 50, 1),
}).strict();

export function withoutAcceptedAllocation<T extends Expense>(entry: T): T {
  if (!entry.acceptedAllocation) return entry;
  const copy = { ...entry };
  delete copy.acceptedAllocation;
  return copy;
}

export function withoutAcceptedAllocations(trip: Trip): Trip {
  return { ...trip, expenses: trip.expenses.map(withoutAcceptedAllocation) };
}
