/**
 * Maximum-size containment workload, run in its own Node process by
 * tests/offer-containment-resources.test.ts (with a 128 MiB old-space limit) and by hand to measure:
 *
 *   node --max-old-space-size=128 --import tsx tests/helpers/offer-containment-stress.ts <variant> [mode]
 *
 * Every variant is a receipt at the limits: 200 lines of 200 units and 20 stacked item offers. Modes:
 *  - `validate` (default): written through validateLedger as a new expense, the production path;
 *  - `check`: the mandatory containment check alone (offerContainmentRefusals), no guidance;
 *  - `guided`: the same check with its optional guidance and message (offerContainmentError).
 * `check` and `guided` run the same check on the same receipt, so their difference is what guidance
 * costs. It prints one JSON line: the outcome, wall and CPU time, and the process's peak RSS. Local
 * measurements only; they say nothing about a hosted Worker's limits.
 */
import { validateLedger } from '../../lib/model';
import { offerContainmentError, offerContainmentRefusals } from '../../lib/offer-containment';

export const STRESS_VARIANTS = {
  /** The review's reproduction: 20 stacked 1% offers, buy 1, prices differing by line: 800,000 uses. */
  reported: { quantity: 200, unit: (k: number) => 100 + (k % 7), rule: { buy: 1, benefit: 'percent', value: 1 } },
  /** The same with equal unit prices: every use's saving stays on its line, so it is accepted. */
  accepted: { quantity: 200, unit: () => 100, rule: { buy: 1, benefit: 'percent', value: 1 } },
  /** 199 units per line and "1p off every two": every other use spans two lines, an exact tie. */
  ties: { quantity: 199, unit: () => 100, rule: { buy: 2, benefit: 'amount', value: 1 } },
  /** Pair presets with discounted portions: each use pairs a high and a low unit across lines. */
  pairs: { quantity: 200, unit: (k: number) => 100 + k, rule: { buy: 2, cheapest: 1, benefit: 'percent', value: 33.33, pairing: 'highest-lowest' }, rewardOnly: true },
  /** The final review's combined case at the limits: "10p off every two", a binding £50 maximum and a printed £40, on every offer. */
  printedCap: { quantity: 200, unit: (k: number) => 100 + (k % 7), rule: { buy: 2, benefit: 'amount', value: 10, cap: 5000 }, printedAmount: 4000 },
} as const;
export type StressVariant = keyof typeof STRESS_VARIANTS;

export function stressExpense(variant: StressVariant) {
  const shape = STRESS_VARIANTS[variant];
  const items = Array.from({ length: 200 }, (_, k) => ({ id: `l${k}`, name: `Line ${k}`, amount: shape.quantity * shape.unit(k), members: [k % 2 ? 'ben' : 'ada'], quantity: { total: shape.quantity } }));
  const adjustments = Array.from({ length: 20 }, (_, k) => ({ id: `o${k}`, kind: 'discount', label: `Offer ${k}`, stacking: true,
    ...('rewardOnly' in shape ? { rewardOnly: true } : {}), ...('printedAmount' in shape ? { printedAmount: shape.printedAmount } : {}), scope: { type: 'items', itemIds: items.map(item => item.id) }, rule: { version: 1, ...shape.rule } }));
  return { id: 'big', title: 'Big', date: '2026-10-01', currency: 'GBP', payer: 'ada', tax: 0, tip: 0, discount: 0, items, adjustments };
}

const [variant, mode = 'validate'] = process.argv.slice(2) as [StressVariant | undefined, string | undefined];
if (variant) {
  if (!(variant in STRESS_VARIANTS)) throw new Error(`Unknown variant ${variant}`);
  if (!['validate', 'check', 'guided'].includes(mode)) throw new Error(`Unknown mode ${mode}`);
  const members = [{ id: 'ada', name: 'Ada' }, { id: 'ben', name: 'Ben' }];
  const trip = (expenses: unknown[]) => ({ id: 'trip', name: 'Shop', currency: 'GBP', members, drafts: [], payments: [], expenses });
  const expense = stressExpense(variant);
  const cpu = process.cpuUsage();
  const start = performance.now();
  let outcome = 'accepted', message: string | undefined;
  if (mode === 'validate') {
    try { validateLedger({ trips: [trip([expense])] } as never, { source: 'web', previous: { trips: [trip([])] } as never }); }
    catch (error) { outcome = 'refused'; message = (error as Error).message; }
  } else if (mode === 'check') {
    const refusals = offerContainmentRefusals(expense as never);
    if (refusals.length) { outcome = 'refused'; message = refusals.map(value => `${value.id}:${value.reason}`).join(','); }
  } else {
    message = offerContainmentError(expense as never);
    if (message) outcome = 'refused';
  }
  const ms = Math.round(performance.now() - start);
  const used = process.cpuUsage(cpu);
  process.stdout.write(`${JSON.stringify({ variant, mode, outcome, message, ms, cpuMs: Math.round((used.user + used.system) / 1000), maxRssMiB: Math.round(process.resourceUsage().maxRSS / 1024), node: process.version })}\n`);
}
