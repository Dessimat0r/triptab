/**
 * Maximum-size containment workload, run in its own Node process by
 * tests/offer-containment-resources.test.ts (with a 128 MiB old-space limit) and by hand to measure:
 *
 *   node --max-old-space-size=128 --import tsx tests/helpers/offer-containment-stress.ts <variant>
 *
 * Every variant is a receipt at the limits: 200 lines of 200 units and 20 stacked item offers,
 * written through validateLedger as a new expense. It prints one JSON line: the outcome, the time and
 * the process's peak RSS. Local measurements only; they say nothing about a hosted Worker's limits.
 */
import { validateLedger } from '../../lib/model';

export const STRESS_VARIANTS = {
  /** The review's reproduction: 20 stacked 1% offers, buy 1, prices differing by line: 800,000 uses. */
  reported: { quantity: 200, unit: (k: number) => 100 + (k % 7), rule: { buy: 1, benefit: 'percent', value: 1 } },
  /** The same with equal unit prices: every use's saving stays on its line, so it is accepted. */
  accepted: { quantity: 200, unit: () => 100, rule: { buy: 1, benefit: 'percent', value: 1 } },
  /** 199 units per line and "1p off every two": every other use spans two lines, an exact tie. */
  ties: { quantity: 199, unit: () => 100, rule: { buy: 2, benefit: 'amount', value: 1 } },
  /** Pair presets with discounted portions: each use pairs a high and a low unit across lines. */
  pairs: { quantity: 200, unit: (k: number) => 100 + k, rule: { buy: 2, cheapest: 1, benefit: 'percent', value: 33.33, pairing: 'highest-lowest' }, rewardOnly: true },
} as const;
export type StressVariant = keyof typeof STRESS_VARIANTS;

export function stressExpense(variant: StressVariant) {
  const shape = STRESS_VARIANTS[variant];
  const items = Array.from({ length: 200 }, (_, k) => ({ id: `l${k}`, name: `Line ${k}`, amount: shape.quantity * shape.unit(k), members: [k % 2 ? 'ben' : 'ada'], quantity: { total: shape.quantity } }));
  const adjustments = Array.from({ length: 20 }, (_, k) => ({ id: `o${k}`, kind: 'discount', label: `Offer ${k}`, stacking: true,
    ...('rewardOnly' in shape ? { rewardOnly: true } : {}), scope: { type: 'items', itemIds: items.map(item => item.id) }, rule: { version: 1, ...shape.rule } }));
  return { id: 'big', title: 'Big', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items, adjustments };
}

const variant = process.argv[2] as StressVariant | undefined;
if (variant) {
  if (!(variant in STRESS_VARIANTS)) throw new Error(`Unknown variant ${variant}`);
  const members = [{ id: 'ada', name: 'Ada' }, { id: 'ben', name: 'Ben' }];
  const trip = (expenses: unknown[]) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses });
  const start = performance.now();
  let outcome = 'accepted', message: string | undefined;
  try { validateLedger({ trips: [trip([stressExpense(variant)])] } as never, { source: 'web', previous: { trips: [trip([])] } as never }); }
  catch (error) { outcome = 'refused'; message = (error as Error).message; }
  process.stdout.write(`${JSON.stringify({ variant, outcome, message, ms: Math.round(performance.now() - start), maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), node: process.version })}\n`);
}
