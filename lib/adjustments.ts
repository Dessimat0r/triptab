import { MAX_FINANCIAL_AMOUNT } from './financial-limits';
import { confirmedUsesSchema } from './confirmed-uses-schema';
import { previewConfirmedPortionUses } from './offer-evidence-candidate';
import { CURRENCIES, type Currency } from './currency-policy';
import { boundedArray, boundedRecord } from './bounded-validation';
import { z } from 'zod';
import { canonicalJson } from './data-utils';
import { offerRuleSchema, offerSaving } from './offer-rules';

/**
 * Discounts and charges as separate records (F-02, D01). Item prices stay as
 * printed; an item-scoped discount reduces only its qualifying lines, so its
 * saving only reaches the people sharing those lines. All amounts are integer
 * minor units.
 *
 * Order of application:
 * 1. Item-scoped adjustments, in list order. A fixed amount is spread over its
 *    lines in proportion to their printed prices (equal prices get equal
 *    parts; remainder pennies follow line order), unless a manual allocation
 *    names each line's part. A percentage applies to each line's current net
 *    price.
 * 2. Receipt-wide adjustments, in list order. A percentage applies to the net
 *    item subtotal. Their effect is shared like tax and tip: in proportion to
 *    each person's net items.
 */

const MAX_AMOUNT = MAX_FINANCIAL_AMOUNT;
const id = z.string().min(1).max(100);
const amounts = z.record(id, z.number().int().min(0).max(MAX_AMOUNT));
const maxScopedItems = 200;
const exactMemberAmounts = boundedRecord(amounts, 50, 'Choose no more than 50 people for this adjustment.');
const itemPortions = boundedRecord(
  z.record(id, z.number().int().min(1).max(200)), maxScopedItems, 'Choose portions for no more than 200 items.',
);
export const offerLetters = 'ABCDEFGHIJKLMNOPQRST'.split('');
export const nextOfferLetter = (adjustments: readonly Adjustment[]) => offerLetters.find(letter => !adjustments.some(value => value.group === letter));

const adjustmentFields = z.object({
  id,
  kind: z.enum(['discount', 'charge']),
  label: z.string().trim().max(80).optional(),
  /** Fixed amount in minor units. Exactly one of amount or percent. */
  amount: z.number().int().positive().max(MAX_AMOUNT).optional(),
  rule: offerRuleSchema.optional(),
  printedAmount: z.number().int().positive().max(MAX_AMOUNT).optional(),
  group: z.string().regex(/^[A-T]$/).optional(),
  stacking: z.boolean().optional(),
  rewardOnly: z.boolean().optional(),
  confirmedUses: confirmedUsesSchema.optional(),
  memberSplit: z.discriminatedUnion('mode', [
    z.object({ mode: z.literal('equal'), memberIds: boundedArray(id, 50, 1) }).strict(),
    z.object({ mode: z.literal('exact'), amounts: exactMemberAmounts }).strict(),
  ]).optional(),
  /** Percentage with at most two decimal places. */
  percent: z.number().positive().max(100).refine(value => Math.abs(Math.round(value * 100) - value * 100) < 1e-9, 'Use at most two decimal places').optional(),
  scope: z.discriminatedUnion('type', [
    z.object({ type: z.literal('receipt') }).strict(),
    z.object({ type: z.literal('items'), itemIds: boundedArray(id, maxScopedItems, 1), portions: itemPortions.optional() }).strict(),
  ]),
  /** Manual split of an item-scoped fixed amount: line ID → minor units. */
  allocation: amounts.optional(),
  /** Zero-based receipt line this adjustment came from. One line maps to one adjustment. */
  sourceLineIndex: z.number().int().min(0).max(999).optional(),
  /**
   * Who controls the record (R05). 'receipt': a reading's proposal that no
   * person has changed or confirmed; a later reading may replace it. Absent or
   * 'user': a person's record, which processing never replaces or rewrites.
   * The printed line it came from stays in sourceLineIndex either way.
   */
  source: z.enum(['user', 'receipt']).optional(),
}).strict();

function validateAdjustment(value: z.infer<typeof adjustmentFields>, context: z.RefinementCtx) {
  if ([value.amount, value.percent, value.rule].filter(option => option !== undefined).length !== 1) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['amount'], message: 'Enter either an amount or a percentage, or choose an offer rule' });
  }
  if (value.scope.type === 'items' && new Set(value.scope.itemIds).size !== value.scope.itemIds.length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['scope', 'itemIds'], message: 'Choose each item once' });
  }
  if (value.allocation && (value.scope.type !== 'items' || value.percent !== undefined)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['allocation'], message: 'Only a fixed amount on chosen items can be split manually' });
  }
  const scope = value.scope;
  if (scope.type === 'items' && Object.keys(scope.portions ?? {}).some(key => !scope.itemIds.includes(key))) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['scope'], message: 'Portions must belong to the chosen items' });
  }
  if ((value.group || value.rule?.buy || value.rewardOnly) && value.scope.type !== 'items' || value.rule && value.kind !== 'discount' || value.printedAmount !== undefined && !value.rule) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['scope'], message: 'Choose the items for this offer and use its printed amount only with a rule' });
  }
  if (value.memberSplit?.mode === 'equal' && new Set(value.memberSplit.memberIds).size !== value.memberSplit.memberIds.length || value.memberSplit?.mode === 'exact' && !Object.keys(value.memberSplit.amounts).length) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['memberSplit'], message: 'Choose who shares this adjustment once each' });
  }
  if (value.confirmedUses && (!value.rule?.buy || value.rule.pairing || value.allocation || value.memberSplit || value.scope.type !== 'items')) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['confirmedUses'], message: 'Confirm uses for a custom item offer.' });
  }
  if (value.rewardOnly && !value.rule?.cheapest) context.addIssue({ code: z.ZodIssueCode.custom, path: ['rewardOnly'], message: 'Choose an offer that discounts the cheapest portions' });
}

export const adjustmentSchema = adjustmentFields.superRefine(validateAdjustment);
// Posting already requires one allocation per selected line. Keep the
// structural schema for saved records and drafts awaiting financial review.
const postedAdjustmentSchema = adjustmentFields.extend({
  allocation: boundedRecord(amounts, maxScopedItems, 'Allocate the adjustment across no more than 200 items.').optional(),
}).superRefine(validateAdjustment);

// Local recovery stores only fields explicitly changed by the form, and
// reconstructs the complete record against the authorised opening receipt.
export const adjustmentRecoveryPatch = adjustmentFields.omit({ id: true, source: true, sourceLineIndex: true }).extend({
  allocation: boundedRecord(amounts, maxScopedItems, 'Allocate the adjustment across no more than 200 items.').optional(),
}).partial().strict();
export type Adjustment = z.infer<typeof adjustmentSchema>;
/** Most adjustments one receipt can hold. */
export const MAX_ADJUSTMENTS = 20;
export const adjustmentsSchema = boundedArray(adjustmentSchema, MAX_ADJUSTMENTS);
export const postedAdjustmentsSchema = boundedArray(postedAdjustmentSchema, MAX_ADJUSTMENTS);

/** Whether a person controls this record, so processing must keep it exactly (R05). */
export const personControlled = (adjustment: Pick<Adjustment, 'source'>) => adjustment.source !== 'receipt';

function sameRecord(left: Adjustment, right: Adjustment) {
  return canonicalJson({ ...left, source: undefined }) === canonicalJson({ ...right, source: undefined });
}

/**
 * A person's write that changes a reading's proposal takes control of it
 * (R05): amount, percentage, scope, allocation or label edited by a person is
 * theirs, with its printed-line evidence kept, and a record already theirs
 * stays theirs. Records with no earlier version
 * are left exactly as sent, so restoring or posting a saved draft is exact.
 */
export function claimEditedProposals(adjustments: readonly Adjustment[], earlier: ReadonlyMap<string, Adjustment>): Adjustment[] {
  return adjustments.map(adjustment => {
    if (adjustment.source !== 'receipt') return adjustment;
    const previous = earlier.get(adjustment.id);
    // A person's record also stays theirs if a stale copy sends it back as a proposal.
    return previous && (personControlled(previous) || !sameRecord(previous, adjustment)) ? { ...adjustment, source: 'user' as const } : adjustment;
  });
}

type Line = { id?: string; amount: number | null; quantity?: { total: number } };
export const enhancedAdjustment = (value: Adjustment) => Boolean(value.rule || value.group || value.memberSplit || value.scope.type === 'items' && value.scope.portions);
export type AppliedAdjustment = { id: string; amount: number; expected?: number; pairCount?: number; /** Times an item offer's rule is used on this receipt. */ uses?: number; /** True when each use's own saving was kept inside that use (the exact pair branch), not pooled. */ perUse?: boolean; allocation?: Record<string, number>; members?: Record<string, number> };
export type AdjustmentResult = {
  /** Net price of each line, in input order. Unreadable lines stay null. */
  net: (number | null)[];
  /** Combined signed effect of receipt-wide adjustments. */
  receiptDelta: number;
  /** Resolved amount (and line parts) of every adjustment. */
  applied: AppliedAdjustment[];
  /** Problems that make the adjustments unusable for a saved expense. */
  errors: string[];
  /** Undo explicit allocations in the proportional base before debiting named people. */
  explicitItems: number[];
  explicitReceipt: number;
  explicitMembers: Map<string, number>;
};

/** Largest remainder in integers; ties follow input order. */
function split(amount: number, weights: number[]): number[] {
  const sum = weights.reduce((total, weight) => total + weight, 0);
  if (!sum) return weights.map(() => 0);
  const exact = weights.map(weight => BigInt(amount) * BigInt(weight));
  const output = exact.map(value => Number(value / BigInt(sum)));
  let remaining = amount - output.reduce((total, value) => total + value, 0);
  const order = exact.map((value, index) => ({ index, remainder: value % BigInt(sum) }))
    .sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
  for (const { index } of order) { if (!remaining) break; output[index]++; remaining--; }
  return output;
}

/** Percent of a base, rounded half up, in integers. */
export function percentOf(base: number, percent: number): number {
  const basisPoints = BigInt(Math.round(percent * 100));
  return Number((BigInt(base) * basisPoints + BigInt(5000)) / BigInt(10000));
}

/** One portion of an offer use as the calculator formed it: its line index and its price at that point. */
export type TracedPortion = { readonly line: number; readonly price: number };
/**
 * Optional, opt-in observer of an item offer's uses (package 1.6 follow-up: containment). For each
 * item offer with a rule, `offerUses` is asked once; it returns a sink for the offers it wants and
 * undefined for the rest, so nothing is traced, built or kept for an offer nobody asked about.
 * `use` is called once per use, in order, with the calculator's own arrays: it must neither change
 * nor keep them. `done` follows the last use with the offer's own calculated saving (after any
 * maximum). Ordinary calculations pass no trace and do no extra work.
 */
export type OfferUseSink = { use(portions: readonly TracedPortion[], reward: readonly TracedPortion[], saving: number): void; done(calculated: number): void };
export type AdjustmentTrace = { offerUses?: (adjustmentId: string) => OfferUseSink | undefined };

const PRESET_KEYS = new Set(['version', 'buy', 'cheapest', 'benefit', 'value', 'pairing', 'currency']);

/**
 * An uncustomised pair preset ("Buy one, get one free" or "… for a set price") whose saving the
 * person chose to share across the promotion's items (D01). No maximum, use limit or other change.
 */
export function promotionSharing(adjustment: Pick<Adjustment, 'rule' | 'rewardOnly' | 'allocation'>): boolean {
  const rule = adjustment.rule;
  return !!rule && !adjustment.rewardOnly && !adjustment.allocation && rule.pairing === 'highest-lowest'
    && rule.buy === 2 && rule.cheapest === 1 && rule.benefit === 'price'
    && Object.entries(rule).every(([key, value]) => value === undefined || PRESET_KEYS.has(key));
}

// Candidate only. The format-5 reader below always replays its original rule.
export function applyPerUseAdjustments(items: readonly Line[], adjustments: readonly Adjustment[], currency?: string | null) {
  return calculateAdjustments(items, adjustments, currency, undefined, true);
}

export function applyAdjustments(items: readonly Line[], adjustments: readonly Adjustment[] | undefined, currency?: string | null, trace?: AdjustmentTrace): AdjustmentResult {
  return calculateAdjustments(items, adjustments, currency, trace, false);
}

function calculateAdjustments(items: readonly Line[], adjustments: readonly Adjustment[] | undefined, currency: string | null | undefined, trace: AdjustmentTrace | undefined, candidate: boolean): AdjustmentResult {
  const net = items.map(item => item.amount);
  const applied: AppliedAdjustment[] = [];
  const errors: string[] = [];
  let receiptDelta = 0;
  const explicitItems = items.map(() => 0);
  let explicitReceipt = 0;
  const explicitMembers = new Map<string, number>();
  const result = () => ({ net, receiptDelta, applied, errors, explicitItems, explicitReceipt, explicitMembers });
  if (!adjustments?.length) return result();
  const seenLines = new Set<number>();
  const seenIds = new Set<string>();
  const groups = new Map<string, string>();
  for (const adjustment of adjustments) {
    if (seenIds.has(adjustment.id)) errors.push('An adjustment can only be applied once');
    seenIds.add(adjustment.id);
    if (adjustment.sourceLineIndex !== undefined) {
      if (seenLines.has(adjustment.sourceLineIndex)) errors.push('A receipt line can only be applied once');
      seenLines.add(adjustment.sourceLineIndex);
    }
    if (adjustment.rule?.currency && currency && adjustment.rule.currency !== currency) errors.push('This saved offer uses a different currency');
    if (adjustment.group && adjustment.scope.type === 'items') {
      const scope = adjustment.scope;
      const key = canonicalJson(Object.fromEntries(scope.itemIds.map(id => [id, scope.portions?.[id] ?? null])));
      if (groups.has(adjustment.group) && groups.get(adjustment.group) !== key) errors.push(`Group ${adjustment.group} must cover the same portions on each discount`);
      groups.set(adjustment.group, key);
    }
  }
  const sign = (adjustment: Adjustment) => adjustment.kind === 'discount' ? -1 : 1;
  const label = (adjustment: Adjustment) => adjustment.label || (adjustment.kind === 'discount' ? 'Discount' : 'Charge');
  const memberParts = (adjustment: Adjustment, amount: number) => {
    const sharing = adjustment.memberSplit;
    if (!sharing) return undefined;
    const ids = sharing.mode === 'equal' ? sharing.memberIds : Object.keys(sharing.amounts);
    const values = sharing.mode === 'equal' ? split(amount, ids.map(() => 1)) : ids.map(key => sharing.amounts[key]);
    if (values.reduce((total, part) => total + part, 0) !== amount) {
      errors.push(`The people's shares of ${label(adjustment)} must add up to its amount`);
      return undefined;
    }
    return Object.fromEntries(ids.map((id, index) => [id, values[index]]));
  };
  const recordMembers = (adjustment: Adjustment, members: Record<string, number>) => {
    for (const [id, part] of Object.entries(members)) explicitMembers.set(id, (explicitMembers.get(id) ?? 0) + sign(adjustment) * part);
  };
  // An outer pair can consume the first and last units, leaving a hole.
  // Keep exact unit identities, or a sentinel for whole-line discounts.
  const usedPortions = new Map<number, Set<number> | 'all'>();
  const enhancedLines = new Set<number>();
  const unitPrices = new Map<number, number[]>();
  const confirmedUnitPrices = new Set<number>();
  for (const adjustment of adjustments.filter(value => value.scope.type === 'items')) {
    if (adjustment.scope.type !== 'items') continue;
    const scope = adjustment.scope;
    const indexes = scope.itemIds.map(itemId => items.findIndex(item => item.id === itemId));
    if (indexes.some(index => index < 0)) { errors.push(`${label(adjustment)} applies to an item that is not on this receipt`); continue; }
    if (indexes.some(index => net[index] === null)) { applied.push({ id: adjustment.id, amount: 0 }); continue; }
    let parts: number[];
    let expected: number | undefined;
    let pairCount: number | undefined;
    let uses: number | undefined;
    let perUse = false;
    let exactRewards: Map<number, Map<number, number>> | undefined;
    const selectedUnits = new Map<number, number[]>();
    if (adjustment.allocation) {
      const keys = Object.keys(adjustment.allocation);
      if (keys.length !== scope.itemIds.length || keys.some(key => !scope.itemIds.includes(key))) {
        errors.push(`Give each chosen item a part of ${label(adjustment)}`); continue;
      }
      if (Object.values(adjustment.allocation).reduce((sum, part) => sum + part, 0) !== adjustment.amount) {
        errors.push(`The parts of ${label(adjustment)} must add up to its amount`); continue;
      }
    }
    if (adjustment.confirmedUses) {
      const known = CURRENCIES.some(value => value.code === currency);
      if (!known) { errors.push('Choose a currency to review the offer.'); continue; }
      const { prices, groups } = adjustment.confirmedUses;
      try {
        const positions = new Map(scope.itemIds.map((id, position) => [id, indexes[position]]));
        const preview = previewConfirmedPortionUses([...indexes].sort((a, b) => a - b).map(index => ({ id: items[index].id!, amount: net[index]!, quantity: items[index].quantity })),
          { ...adjustment, stacking: undefined, confirmedUses: undefined }, currency as Currency, prices, groups);
        if (preview.total <= 0) throw Error('Confirm an offer with a positive saving.');
        for (const group of groups) for (const { itemId, unit } of group.portions) {
          const index = positions.get(itemId)!;
          const prior = usedPortions.get(index);
          if (!adjustment.stacking && (prior === 'all' || prior?.has(unit)
            || prior?.size && !confirmedUnitPrices.has(index) && (items[index].quantity?.total ?? 1) > 1)) {
            throw Error('Confirm that the offers stack, or choose portions that are still available.');
          }
          selectedUnits.set(index, [...(selectedUnits.get(index) ?? []), unit]);
        }
        const reviewedPrices = new Map<number, number[]>();
        for (const { itemId, unit, amount } of prices) {
          const index = positions.get(itemId)!;
          const row = reviewedPrices.get(index) ?? [];
          row[unit] = amount;
          reviewedPrices.set(index, row);
        }
        for (const [index, row] of reviewedPrices) {
          const prior = unitPrices.get(index);
          // An earlier inferred split cannot certify the actual identity or
          // remaining price of a purchased unit. Explicit net prices can.
          // If earlier reviewed units exist, enforce their exact carry-forward.
          if (confirmedUnitPrices.has(index) && prior?.some((value, unit) => value !== row[unit])) {
            throw Error('Review the remaining portion prices after the earlier offer.');
          }
        }
        for (const [index, row] of reviewedPrices) {
          unitPrices.set(index, row);
          confirmedUnitPrices.add(index);
        }
        exactRewards = new Map();
        for (const { itemId, unit, amount } of preview.portionSavings) {
          const index = positions.get(itemId)!;
          const row = exactRewards.get(index) ?? new Map<number, number>();
          row.set(unit, amount);
          exactRewards.set(index, row);
        }
        expected = preview.total;
        uses = preview.uses.length;
        perUse = true;
        parts = scope.itemIds.map(id => preview.allocation[id]);
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'Review this offer again.');
        continue;
      }
    } else if (adjustment.rule || scope.portions) {
      const priorErrors = errors.length;
      const portions: { line: number; price: number; unit: number }[] = [];
      for (const index of indexes) {
        const line = items[index];
        const explicit = scope.portions?.[line.id!];
        const purchased = line.quantity?.total ?? 1;
        const count = Number.isSafeInteger(purchased) && purchased <= 1000000 ? purchased : 1;
        const selections = explicit ?? (adjustment.rule?.buy ? count : 1);
        const previous = adjustment.kind === 'discount' && !adjustment.stacking ? usedPortions.get(index) : undefined;
        const realUnits = explicit !== undefined || Boolean(adjustment.rule?.buy);
        if (confirmedUnitPrices.has(index) && (count > 1 || adjustment.rule) && !candidate) {
          errors.push('Confirm the portions and prices for every offer on this item.'); continue;
        }
        if (explicit !== undefined && (!Number.isSafeInteger(purchased) || explicit > purchased || explicit > count) || realUnits && count > 200) {
          errors.push('Choose a valid number of qualifying portions'); continue;
        }
        const units = realUnits ? Array.from({ length: count }, (_, unit) => unit)
          .filter(unit => !previous || previous !== 'all' && !previous.has(unit)).slice(0, selections) : [0];
        if (units.length !== selections || !realUnits && previous) {
          errors.push(`Confirm that ${label(adjustment)} can overlap another offer, or choose different portions`); continue;
        }
        const price = net[index]!;
        if (realUnits && !unitPrices.has(index)) unitPrices.set(index, split(price, Array(count).fill(1)));
        if (realUnits) selectedUnits.set(index, units);
        for (const unit of units) {
          portions.push({ line: index, price: realUnits ? unitPrices.get(index)![unit] : price, unit });
        }
      }
      if (!portions.length || errors.length !== priorErrors) continue;
      const sink = adjustment.rule ? trace?.offerUses?.(adjustment.id) : undefined;
      const distribute = candidate && adjustment.rule?.buy && !adjustment.allocation && !promotionSharing(adjustment);
      let distributed = 0;
      const offer = adjustment.rule ? offerSaving(adjustment.rule, portions, percentOf, sink || distribute ? (set, reward, saving) => {
        sink?.use(set, reward, saving);
        if (!distribute || !saving) return;
        const targets = adjustment.rewardOnly ? reward : set;
        const amounts = split(saving, targets.map(target => target.price));
        exactRewards ??= new Map();
        targets.forEach(({ line, unit }, i) => {
          const units = exactRewards!.get(line) ?? new Map<number, number>();
          units.set(unit, amounts[i]);
          exactRewards!.set(line, units);
          distributed += amounts[i];
        });
      } : undefined) : undefined;
      if (offer && sink) sink.done(offer.amount);
      if (offer && !offer.uses) { errors.push(`${label(adjustment)} needs more qualifying portions`); continue; }
      if (offer && adjustment.rule?.buy && !adjustment.rule.pairing && (portions.length % adjustment.rule.buy !== 0 || adjustment.rule.limit && portions.length > adjustment.rule.limit * adjustment.rule.buy)) {
        errors.push(`${label(adjustment)} has extra portions. Choose only those used by the offer`); continue;
      }
      if (distribute && offer?.uses === 1) exactRewards = undefined;
      const prices = new Map<number, number>();
      const paired = adjustment.rule?.pairing ? offer?.selected : undefined;
      if (paired) pairCount = offer?.uses;
      for (const { line, price } of paired ?? portions) prices.set(line, (prices.get(line) ?? 0) + price);
      if (paired) {
        selectedUnits.clear();
        for (const { line, unit } of paired) selectedUnits.set(line, [...(selectedUnits.get(line) ?? []), unit]);
      }
      expected = offer?.amount;
      uses = offer?.uses;
      const reward = adjustment.rewardOnly && offer ? offer.rewards : prices;
      const weights = indexes.map(index => reward.get(index) ?? 0);
      const amount = adjustment.printedAmount ?? expected ?? adjustment.amount ?? percentOf([...prices.values()].reduce((sum, price) => sum + price, 0), adjustment.percent!);
      if (amount && (amount > weights.reduce((sum, weight) => sum + weight, 0)) && adjustment.kind === 'discount') {
        errors.push(`${label(adjustment)} is more than the qualifying portions`); continue;
      }
      if (adjustment.allocation) {
        parts = scope.itemIds.map(id => adjustment.allocation![id]);
        if (adjustment.kind === 'discount' && parts.some((part, i) => part > weights[i])) {
          errors.push(`${label(adjustment)} is more than the qualifying portions`); continue;
        }
      } else if (distribute && offer && offer.uses > 1) {
        if (distributed !== amount || amount !== offer.amount) {
          errors.push('Choose each use separately to allocate a capped or printed saving'); continue;
        }
        perUse = true;
        parts = indexes.map(index => [...(exactRewards?.get(index)?.values() ?? [])].reduce((sum, saving) => sum + saving, 0));
      } else if (adjustment.rewardOnly && offer?.pairSavings.size && amount === offer.amount
          && [...offer.pairSavings.values()].reduce((sum, value) => sum + value, 0) === amount) {
        // Only exact pair totals have a known per-unit saving. Printed
        // overrides and binding caps retain their existing prorated split.
        exactRewards = new Map();
        perUse = true;
        for (const [{ line, unit }, saving] of offer.pairSavings) {
          const rewards = exactRewards.get(line) ?? new Map<number, number>();
          rewards.set(unit, saving);
          exactRewards.set(line, rewards);
        }
        parts = indexes.map(index => [...(exactRewards?.get(index)?.values() ?? [])].reduce((sum, saving) => sum + saving, 0));
      } else {
        parts = split(amount, weights.some(Boolean) ? weights : weights.map(() => 1));
      }
    } else if (adjustment.percent !== undefined) {
      parts = indexes.map(index => percentOf(net[index]!, adjustment.percent!));
    } else if (adjustment.allocation) {
      parts = scope.itemIds.map(itemId => adjustment.allocation![itemId]);
    } else {
      // D01: in proportion to printed prices; equal prices share equally.
      const weights = indexes.map(index => items[index].amount!);
      if (!weights.some(Boolean)) { errors.push(`${label(adjustment)} applies only to free items`); continue; }
      parts = split(adjustment.amount!, weights);
    }
    if (sign(adjustment) < 0 && indexes.some((index, position) => parts[position] > net[index]!)) {
      errors.push(`${label(adjustment)} is more than the items it applies to`); continue;
    }
    if (adjustment.kind === 'discount') for (const index of indexes) {
      const units = selectedUnits.get(index);
      if (adjustment.rule?.pairing && !units) continue;
      const previous = usedPortions.get(index);
      if (!adjustment.rule && !scope.portions && previous && (adjustment.group || enhancedLines.has(index)) && !adjustment.stacking) {
        errors.push(`Confirm that ${label(adjustment)} can overlap another offer, or choose different portions`);
      }
      usedPortions.set(index, !units || previous === 'all' ? 'all' : new Set([...(previous ?? []), ...units]));
      if (enhancedAdjustment(adjustment)) enhancedLines.add(index);
    }
    const amount = parts.reduce((sum, part) => sum + part, 0);
    const members = memberParts(adjustment, amount);
    if (members) {
      indexes.forEach((index, position) => { explicitItems[index] += sign(adjustment) * parts[position]; });
      recordMembers(adjustment, members);
    }
    indexes.forEach((index, position) => {
      const delta = sign(adjustment) * parts[position];
      const prices = unitPrices.get(index);
      if (prices && delta) {
        const selected = selectedUnits.get(index) ?? prices.map((_, unit) => unit);
        const weights = selected.map(unit => prices[unit]);
        const rewards = exactRewards?.get(index);
        const units = rewards ? selected.map(unit => rewards.get(unit) ?? 0)
          : split(Math.abs(delta), weights.some(Boolean) ? weights : weights.map(() => 1));
        selected.forEach((unit, part) => { prices[unit] += Math.sign(delta) * units[part]; });
      }
      net[index] = net[index]! + delta;
    });
    applied.push({ id: adjustment.id, amount, ...(expected === undefined ? {} : { expected }), ...(pairCount === undefined ? {} : { pairCount }), ...(uses === undefined ? {} : { uses }), ...(perUse ? { perUse } : {}), ...(members ? { members } : {}),
      allocation: Object.fromEntries(scope.itemIds.map((itemId, position) => [itemId, parts[position]])) });
  }
  const subtotal = () => net.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  for (const adjustment of adjustments.filter(value => value.scope.type === 'receipt')) {
    const base = subtotal() + receiptDelta;
    const expected = adjustment.rule ? offerSaving(adjustment.rule, [{ line: 0, price: Math.max(base, 0) }], percentOf).amount : undefined;
    const amount = adjustment.printedAmount ?? expected ?? (adjustment.percent !== undefined ? percentOf(Math.max(base, 0), adjustment.percent) : adjustment.amount!);
    if (sign(adjustment) < 0 && amount > base) { errors.push(`${label(adjustment)} is more than the receipt total`); continue; }
    receiptDelta += sign(adjustment) * amount;
    const members = memberParts(adjustment, amount);
    if (members) { explicitReceipt += sign(adjustment) * amount; recordMembers(adjustment, members); }
    applied.push({ id: adjustment.id, amount, ...(expected === undefined ? {} : { expected }), ...(members ? { members } : {}) });
  }
  return result();
}
