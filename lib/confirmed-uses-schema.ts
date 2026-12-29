import { MAX_FINANCIAL_AMOUNT } from './financial-limits';
import { z } from 'zod';
import { boundedArray } from './bounded-validation';

const id = z.string().min(1).max(100);
const money = z.number().int().nonnegative().max(MAX_FINANCIAL_AMOUNT);
const portion = z.object({ itemId: id, unit: z.number().int().min(0).max(199) }).strict();
const group = z.object({
  portions: boundedArray(portion, 200, 1),
  rewardPortions: boundedArray(portion, 200, 1).optional(),
  saving: money.optional(),
}).strict();
export const confirmedUsesSchema = z.object({
  version: z.literal(1),
  prices: boundedArray(portion.extend({ amount: money }), 1000, 1),
  groups: boundedArray(group, 200, 2),
}).strict();
export type ConfirmedUses = z.infer<typeof confirmedUsesSchema>;
