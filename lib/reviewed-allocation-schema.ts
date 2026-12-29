import { z } from 'zod';
import { boundedArray } from './bounded-validation';

export const REVIEWED_ALLOCATION_RULE = 'single-rounding-sha256-v1';
const id = z.string().min(1).max(100);
export const reviewedAllocationSchema = z.object({
  version: z.literal(1),
  intent: z.enum(['equal-items', 'equal-receipt', 'exact-adjustments', 'confirmed-offers', 'exact-item-splits']),
  basis: z.string().regex(/^[a-f0-9]{64}$/),
  currency: z.string().length(3),
  receiptTotal: z.number().int().positive().optional(),
  total: z.number().int().positive(),
  shares: boundedArray(z.object({ memberId: id, amount: z.number().int().nonnegative() }).strict(), 50, 1),
}).strict();
export type ReviewedAllocation = z.infer<typeof reviewedAllocationSchema>;
