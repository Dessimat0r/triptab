import { allocateExact } from './exact-allocation';
export { allocateExact } from './exact-allocation';
import { CURRENCIES, currencyQuantum, currencyPolicy, currencyAmountLimit, checkCandidateAmount, type Currency } from './currency-policy';
export { CURRENCIES, currencyQuantum, type Currency };
import { boundedArray, boundedRecord, decodeStoredRecord, parseWithIssueLimit } from './bounded-validation';
import { z } from 'zod';
import { LEGACY_AMOUNT_LIMIT, MAX_FINANCIAL_AMOUNT } from './financial-limits';
import { wideFinancialFormat } from './financial-format';
import { offerContainmentError } from './offer-containment';
import { adjustmentsSchema, postedAdjustmentsSchema, applyAdjustments, claimEditedProposals, enhancedAdjustment, type Adjustment } from './adjustments';
import { acceptedAllocationSchema } from './accepted-allocation';
import { REVIEWED_ALLOCATION_RULE, reviewedAllocationSchema } from './reviewed-allocation-schema';
import { validCalendarDate } from './dates';
import { receiptMemorySchema } from './receipt-context';
import { receiptLocationSchema, receiptLocationHintSchema } from './receipt-location';
import { expenseIconSchema } from './expense-icons';
import { accountIdSchema, payToEndorsementSchema, payToSchema, payToSourceSchema } from './payment-links';
import { languageSchema, receiptLanguageSchema, itemTranslationsSchema } from './receipt-languages';
import { fieldSourcesSchema, itemFieldSourcesSchema, scanSourceSchema, receiptScanSchema,
  reconcileReceiptScan, receiptScanSaveError, receiptScanHumanReviewChanged } from './receipt-scan';

/** Deliberate, safe-to-show business-rule failures. Unexpected errors stay private. */
export class LedgerValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LedgerValidationError';
  }
}

/** Currencies with a daily reference rate from the provider (ECB data via Frankfurter). Others need a manual rate or the bank charge. */
export const REFERENCE_RATE_CURRENCIES: ReadonlySet<string> = new Set([
  'AUD', 'BGN', 'BRL', 'CAD', 'CHF', 'CNY', 'CZK', 'DKK', 'EUR', 'GBP', 'HKD', 'HUF', 'IDR', 'ILS', 'INR',
  'ISK', 'JPY', 'KRW', 'MXN', 'MYR', 'NOK', 'NZD', 'PHP', 'PLN', 'RON', 'SEK', 'SGD', 'THB', 'TRY', 'USD', 'ZAR',
]);

const currencySchema = z.enum(CURRENCIES.map(currency => currency.code) as [Currency, ...Currency[]]);
const id = z.string().min(1).max(100);
const accountId = accountIdSchema;
// Amounts stored in hundredths of a major currency unit for consistent receipt entry.
export const MAX_AMOUNT = MAX_FINANCIAL_AMOUNT;
const cents = z.number().int().min(0).max(MAX_AMOUNT);
const bankAmountSchema = cents.positive('The actual bank charge must be greater than zero');
const dateSchema = z.string().refine(validCalendarDate, 'Enter a valid calendar date');
const timeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time as HH:mm');
// Constructing Intl.DateTimeFormat dominates validation of large ledgers, so
// remember accepted zones. Names are case-insensitive, so the cache is capped.
const MAX_CACHED_TIMEZONES = 1000;
const validTimezones = new Set<string>();
const timezoneSchema = z.string().min(1).max(100).refine(value => {
  if (validTimezones.has(value)) return true;
  if (/^[+-]/.test(value)) return false;
  try { new Intl.DateTimeFormat('en', { timeZone: value }); }
  catch { return false; }
  if (validTimezones.size < MAX_CACHED_TIMEZONES) validTimezones.add(value);
  return true;
}, 'Choose a valid timezone');
export function validExchangeRate(rate: unknown): rate is number {
  return typeof rate === 'number' && Number.isFinite(rate) && rate > 0;
}
const fxSchema = z.object({
  rate: z.number().refine(validExchangeRate, 'Enter a positive, finite exchange rate'),
  asOf: dateSchema,
  source: z.enum(['reference', 'manual']),
});

function percentageError(percentages: Record<string, number>, label: string): string | null {
  const keys = Object.keys(percentages);
  if (!keys.length || keys.length > 50) return 'Choose between 1 and 50 people for the percentage split';
  if (keys.some(key => !key || key.length > 100)) return 'Check percentage assignments';
  let basisPoints = 0;
  for (const key of keys) {
    const value = percentages[key];
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      return 'Percentages must be between 0 and 100';
    }
    const scaled = value * 100;
    const rounded = Math.round(scaled);
    if (Math.abs(scaled - rounded) > 1e-6) return 'Use at most two decimal places for percentages';
    basisPoints += rounded;
  }
  return basisPoints === 10000 ? null : `${label} percentages must add up to 100%`;
}

const percentageValues = z.record(id, z.number().finite().min(0).max(100));
const percentagesSchema = boundedRecord(percentageValues, 50, 'Choose between 1 and 50 people for the percentage split').superRefine((percentages, context) => {
  const message = percentageError(percentages, 'Receipt');
  if (message) context.addIssue({ code: z.ZodIssueCode.custom, message });
});

export const UNIT_SCALE = 1_000_000;
export const MAX_UNITS = 1_000_000;

/** Parse decimal quantities as integer millionths without floating tolerances. */
export function unitsScale(value: unknown): number | null {
  let whole: string;
  let fraction: string;
  let exponent = 0;
  if (typeof value === 'string') {
    const decimal = value.trim();
    if (decimal.length > 64 || !/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(decimal)) return null;
    [whole, fraction = ''] = decimal.split('.');
    whole ||= '0';
  } else if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= MAX_UNITS) {
    const [mantissa, exponentText = '0'] = value.toString().toLowerCase().split('e');
    [whole, fraction = ''] = mantissa.split('.');
    exponent = Number(exponentText);
  } else return null;
  const precision = fraction.length - exponent;
  if (precision > 6) return null;
  const scaled = BigInt(whole + fraction) * (BigInt(10) ** BigInt(6 - precision));
  if (scaled > BigInt(MAX_UNITS) * BigInt(UNIT_SCALE)) return null;
  return Number(scaled);
}

const quantitySchema = z.number().refine(value => unitsScale(value) !== null,
  'Use a quantity between 0 and 1,000,000 with at most six decimal places');
// Purchased quantity is receipt evidence, independent of who owes its cost.
export const receiptQuantitySchema = z.object({
  total: quantitySchema.refine(value => value > 0, 'Receipt quantity must be greater than zero'),
  label: z.string().trim().min(1).max(40).optional(),
  sourceText: z.string().trim().min(1).max(200).optional(),
}).strict();
export type ItemQuantity = z.infer<typeof receiptQuantitySchema>;
const rawUnitsSchema = z.object({
  total: quantitySchema.refine(value => value > 0, 'Total units must be greater than zero'),
  allocations: boundedRecord(z.record(id, quantitySchema), 50, 'Choose no more than 50 people for the unit split'),
  label: z.string().trim().min(1).max(40).optional(),
}).strict();
export type ItemUnits = z.infer<typeof rawUnitsSchema>;
// A scan can know the purchased quantity before any traveller has claimed it.
// Draft allocations may therefore be pending; the posted item schema stays strict.
export const draftUnitsSchema = rawUnitsSchema;

function unitAllocationError(units: ItemUnits): string | null {
  if (!units || typeof units !== 'object' || Array.isArray(units)
    || !units.allocations || typeof units.allocations !== 'object' || Array.isArray(units.allocations)) {
    return 'Set the total units and each person’s allocated units';
  }
  const total = typeof units.total === 'number' ? unitsScale(units.total) : null;
  if (total === null || total <= 0) return 'Total units must be greater than zero, no more than 1,000,000, and use at most six decimal places';
  if (units.label !== undefined && (typeof units.label !== 'string' || !units.label.trim() || units.label.trim().length > 40)) {
    return 'Use a unit name between 1 and 40 characters';
  }
  const quantities = Object.values(units.allocations);
  if (!quantities.length || quantities.length > 50) return 'Choose between 1 and 50 people for the unit split';
  let assigned = BigInt(0);
  for (const quantity of quantities) {
    const scaled = typeof quantity === 'number' ? unitsScale(quantity) : null;
    if (scaled === null) return 'Allocated units must be between 0 and 1,000,000 with at most six decimal places';
    assigned += BigInt(scaled);
  }
  if (!assigned) return 'Assign some units to at least one selected person';
  return assigned === BigInt(total) ? null : `Assigned units must add up to the item’s total (${units.total})`;
}

export const unitsSchema = rawUnitsSchema.superRefine((units, context) => {
  const message = unitAllocationError(units);
  if (message) context.addIssue({ code: z.ZodIssueCode.custom, path: ['allocations'], message });
});

const receiptMessageSchema = z.object({
  id,
  role: z.enum(['user', 'assistant']),
  text: z.string().trim().min(1).max(4000),
  createdAt: z.string().datetime({ offset: true }),
  replyTo: id.optional(),
  itemId: id.optional(),
  authorMemberId: id.optional(),
  authorName: z.string().trim().max(80).optional(),
});
export type ReceiptMessage = z.infer<typeof receiptMessageSchema>;
const conversationSchema = boundedArray(receiptMessageSchema, 100).superRefine((messages, context) => {
  const seen = new Set<string>();
  const questions = new Set(messages.filter(message => message.role === 'user').map(message => message.id));
  messages.forEach((message, index) => {
    if (seen.has(message.id)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'id'], message: 'Duplicate receipt message IDs' });
    }
    seen.add(message.id);
    if (message.role === 'assistant' && message.replyTo !== undefined && !questions.has(message.replyTo)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'replyTo'], message: 'Receipt replies must refer to a question in this conversation' });
    }
  });
});

const rawItemSchema = z.object({
  id, name: z.string().min(1).max(200), amount: cents, members: boundedArray(id, 50, 1),
  // Explicit members remain the financial truth. Only new default rows follow
  // participant changes; absent provenance protects historical/custom shares.
  splitMode: z.enum(['default', 'custom']).optional(),
  nameLanguage:languageSchema.optional(), translations:itemTranslationsSchema.optional(),
  quantity: receiptQuantitySchema.optional(),
  percentages: boundedRecord(percentageValues, 50, 'Choose no more than 50 people for the item percentage split').optional(),
  units: unitsSchema.optional(),
  scanSource: scanSourceSchema.optional(),
  fieldSources: itemFieldSourcesSchema.optional(),
});
export type Item = z.infer<typeof rawItemSchema>;
export const draftItemSchema = rawItemSchema.extend({
  name: z.string().max(200), amount: cents.nullable(), members: boundedArray(id, 50),
  units: draftUnitsSchema.optional(),
}).superRefine((item, context) => {
  const message = item.members.length ? itemSplitError(item)
    : item.units && Object.keys(item.units.allocations).length ? 'Choose people before assigning units'
      : item.percentages && Object.keys(item.percentages).length ? 'Choose people before assigning percentages' : null;
  if (message) context.addIssue({ code: z.ZodIssueCode.custom, path: ['members'], message });
});
export type DraftItem = z.infer<typeof draftItemSchema>;

export function itemUnitsError(item: Pick<Item, 'members' | 'units' | 'percentages'>): string | null {
  if (item.units === undefined) return null;
  if (item.percentages !== undefined) return 'Choose either percentages or units for this item';
  const message = unitAllocationError(item.units);
  if (message) return message;
  const keys = Object.keys(item.units.allocations);
  if (keys.length !== item.members.length || keys.some(key => !item.members.includes(key))) {
    return 'Set a unit allocation for each selected person only';
  }
  return null;
}

/** A receipt item's split describes who owes its cost, independently of the payer. */
export function itemSplitError<T extends Pick<Item, 'members' | 'units' | 'percentages'>>(item: T): string | null {
  if (!item.members.length) return 'Choose at least one person for each item';
  if (new Set(item.members).size !== item.members.length || item.members.some(member => !member)) {
    return 'Check item assignments';
  }
  if (item.units !== undefined) return itemUnitsError(item);
  if (item.percentages === undefined) return null;
  const keys = Object.keys(item.percentages);
  if (keys.length !== item.members.length || keys.some(key => !item.members.includes(key))) {
    return 'Set a percentage for each selected person only';
  }
  return percentageError(item.percentages, 'Item');
}

export const itemSchema = rawItemSchema.superRefine((item, context) => {
  const message = itemSplitError(item);
  if (message) context.addIssue({ code: z.ZodIssueCode.custom, path: [item.units === undefined ? 'percentages' : 'units'], message });
});
const expenseItemSchema = rawItemSchema.extend({
  members: boundedArray(id, 50), units: draftUnitsSchema.optional(),
});
// The calculation rule a saved receipt follows. Absent: adjustments on zero-priced
// items include every traveller. 'selected-participants': only people selected on
// items, with each item rounded to whole cents separately. 'receipt-total': as
// before, but the receipt total is rounded once against everyone's exact share.
// 'rotating-remainder': as 'receipt-total', but exact remainder ties start at a
// person chosen from the entry ID, so the same traveller does not always get
// the leftover penny (F-21). Older rules keep their historical tie order.
// 'scoped-adjustments': as 'native-minor-units', plus separate discount and
// charge records (F-02). Only entries that have adjustments use it, so every
// other entry, and every earlier one, keeps its rule and result.
const calculationRuleSchema = z.enum(['selected-participants', 'receipt-total', 'rotating-remainder', 'native-minor-units', 'scoped-adjustments', 'receipt-offers', 'native-settlement-v2', 'exact-fx-v1', REVIEWED_ALLOCATION_RULE]);
export type CalculationRule = z.infer<typeof calculationRuleSchema>;
/** Rule stamped on every new or changed entry. Earlier entries keep the rule they were saved with. */
export const CURRENT_CALCULATION_RULE: CalculationRule = 'native-minor-units';
/** Rule for a new or changed entry with discount or charge records. */
export const SCOPED_ADJUSTMENTS_RULE: CalculationRule = 'scoped-adjustments';
const RECEIPT_OFFERS_RULE: CalculationRule = 'receipt-offers';
/** Whole settlement units from one exact conversion or explicit-member split. */
export const NATIVE_SETTLEMENT_RULE: CalculationRule = 'native-settlement-v2';
// Opt-in only: unlike prior versions, equal adjustment shares and base
// shares do not independently lose their fractional receipt cents before FX.
export const EXACT_FX_RULE: CalculationRule = 'exact-fx-v1';
const ruleForAdjustments = (adjustments: Adjustment[] | undefined) => adjustments?.some(enhancedAdjustment) ? RECEIPT_OFFERS_RULE : SCOPED_ADJUSTMENTS_RULE;
/**
 * A reader must refuse to calculate an entry whose rule it does not know: a
 * later money format would otherwise fall through to the oldest rule and show
 * gross prices as settled amounts (R01). Callers report the entry as needing
 * attention and suppress totals and settlements that depend on it.
 */
const knownCalculationRules: ReadonlySet<unknown> = new Set(calculationRuleSchema.options);
export const NEWER_FORMAT_MESSAGE = 'This entry was saved by a newer version of TripTab. Reload TripTab to see its amounts.';
function assertReadableEntry(entry: { adjustmentAllocation?: unknown; adjustments?: unknown }) {
  if (entry.adjustmentAllocation !== undefined && !knownCalculationRules.has(entry.adjustmentAllocation)) throw new LedgerValidationError(NEWER_FORMAT_MESSAGE);
  if (entry.adjustments !== undefined && !Array.isArray(entry.adjustments)) throw new LedgerValidationError(NEWER_FORMAT_MESSAGE);
}
/** Rules that round on the receipt total in native minor units with rotating ties. */
const nativeMinorRule = (rule: CalculationRule | undefined) => rule === 'native-minor-units' || rule === SCOPED_ADJUSTMENTS_RULE || rule === RECEIPT_OFFERS_RULE || rule === NATIVE_SETTLEMENT_RULE || rule === EXACT_FX_RULE;
export type { Adjustment };
/** Weighted equal shares in force when an entry was saved (only people counting as more than one). */
const MAX_MEMBER_WEIGHT = 20;
const memberWeightsSchema = z.record(id, z.number().int().min(2).max(MAX_MEMBER_WEIGHT));
const expenseBaseSchema = z.object({
  reviewedAllocation: reviewedAllocationSchema.optional(),
  acceptedAllocation: acceptedAllocationSchema.optional(),
  location: receiptLocationSchema.optional(), locationHint: receiptLocationHintSchema.optional(),
  id, title: z.string().min(1).max(200), date: dateSchema,
  icon: expenseIconSchema.optional(),
  suggestedIcon: expenseIconSchema.optional(),
  receiptLanguage:receiptLanguageSchema.optional(), detectedLanguage:languageSchema.optional(),
  languageViewId:id.optional(),
  // Provenance may reference a consumed or deleted draft retained in history.
  sourceDraftId: id.optional(),
  time: timeSchema.default('12:00'), timezone: timezoneSchema.default('Europe/London'),
  currency: currencySchema.default('EUR'), fx: fxSchema.optional(), bankAmount: bankAmountSchema.optional(),
  payer: id, items: boundedArray(expenseItemSchema, 200, 1),
  splitMembers: boundedArray(id, 50, 1).optional(),
  percentages: percentagesSchema.optional(),
  equalReceiptSplit: z.literal(true).optional(),
  adjustmentAllocation: calculationRuleSchema.optional(),
  memberWeights: memberWeightsSchema.optional(),
  source: z.enum(['manual', 'ai']).optional(),
  receiptScan: receiptScanSchema.optional(), fieldSources: fieldSourcesSchema.optional(),
  conversation: conversationSchema.optional(),
  memory: receiptMemorySchema.optional(),
  tax: cents, tip: cents, discount: cents, receiptId: id.optional(),
  adjustments: adjustmentsSchema.optional(),
});
function expenseItemAllocationValidation(expense: { items: Item[]; percentages?: Record<string, number> }, context: z.RefinementCtx) {
  // A valid receipt-wide percentage split is itself the cost allocation. Keep
  // any unclaimed item quantities as evidence instead of inventing eaters.
  expense.items.forEach((item, index) => {
    if (expense.percentages !== undefined && !item.members.length
      && !Object.keys(item.percentages || {}).length && !Object.keys(item.units?.allocations || {}).length) return;
    const message = itemSplitError(item);
    if (message) context.addIssue({ code: z.ZodIssueCode.custom,
      path: ['items', index, item.units === undefined ? 'percentages' : 'units'], message });
  });
}
function adjustmentValidation(expense: Pick<Draft, 'items' | 'adjustments' | 'currency'>, context: z.RefinementCtx) {
  if (!expense.adjustments?.length) return;
  for (const message of applyAdjustments(expense.items, expense.adjustments, expense.currency).errors) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['adjustments'], message });
  }
}
function currencyAmountsValidation(expense: Pick<Draft, 'currency' | 'items' | 'tax' | 'tip' | 'discount' | 'adjustments' | 'receiptScan'>, context: z.RefinementCtx) {
  if (!wideFinancialFormat || !expense.currency) return;
  const limit = currencyAmountLimit(expense.currency);
  const values = [expense.tax, expense.tip, expense.discount, ...expense.items.map(item => item.amount ?? 0)];
  for (const row of expense.adjustments ?? []) {
    values.push(row.amount ?? 0, row.printedAmount ?? 0, row.rule?.cap ?? 0,
      row.rule && row.rule.benefit !== 'percent' ? row.rule.value : 0, ...Object.values(row.allocation ?? {}),
      ...Object.values(row.memberSplit?.mode === 'exact' ? row.memberSplit.amounts : {}),
      ...(row.confirmedUses?.prices.map(price => price.amount) ?? []),
      ...(row.confirmedUses?.groups.map(group => group.saving ?? 0) ?? []));
  }
  if (values.some(value => value > limit) || total(expense) > limit) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['items'], message: 'Receipt amounts exceed this currency’s limit.' });
  }
  const scan = expense.receiptScan;
  const scanLimit = currencyAmountLimit(scan?.printedCurrency ?? expense.currency);
  if (scan && [scan.printedSubtotal, scan.printedTotal, ...(scan.sourceLines ?? []).map(line => line.amount)]
    .some(value => Math.abs(value ?? 0) > scanLimit)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['receiptScan'], message: 'Printed amounts exceed this currency’s limit.' });
  }
}
export const expenseSchema = expenseBaseSchema.extend({
  adjustments: postedAdjustmentsSchema.optional(),
}).superRefine(expenseItemAllocationValidation).superRefine(adjustmentValidation).superRefine(currencyAmountsValidation);
export const draftSchema = z.object({
  location: receiptLocationSchema.optional(), locationHint: receiptLocationHintSchema.optional(),
  id, title: z.string().max(200), receiptId: id.optional(), expenseId: id.optional(),
  icon: expenseIconSchema.optional(),
  suggestedIcon: expenseIconSchema.optional(),
  receiptLanguage:receiptLanguageSchema.optional(), detectedLanguage:languageSchema.optional(),
  languageViewId:id.optional(),
  currency: currencySchema.nullable().default('EUR'),
  date: dateSchema.optional(), time: timeSchema.optional(), timezone: timezoneSchema.optional(),
  fx: fxSchema.optional(), bankAmount: bankAmountSchema.optional(),
  percentages: percentagesSchema.optional(),
  equalReceiptSplit: z.literal(true).optional(),
  adjustmentAllocation: calculationRuleSchema.optional(),
  memberWeights: memberWeightsSchema.optional(),
  source: z.enum(['manual', 'ai']).optional(),
  receiptScan: receiptScanSchema.optional(), fieldSources: fieldSourcesSchema.optional(),
  conversation: conversationSchema.optional(),
  memory: receiptMemorySchema.optional(),
  items: boundedArray(draftItemSchema, 200), tax: cents, tip: cents, discount: cents,
  adjustments: adjustmentsSchema.optional(),
  payer: id, status: z.enum(['waiting', 'review']),
  splitMembers: boundedArray(id, 50, 1).optional(),
});
export const paymentSchema = z.object({
  id, from: id, to: id, amount: cents, date: dateSchema,
  time: timeSchema.optional(), timezone: timezoneSchema.optional(),
  method: z.string().trim().max(80).optional(),
  note: z.string().trim().max(500).optional(),
});
const memberSchema = z.object({ id, name: z.string().trim().min(1).max(50), userId: accountId.optional(), email: z.string().email().optional(),
  payTo: payToSchema.optional(), retired: z.boolean().optional(),
  // Server-stamped provenance of payTo (OPUS-06). Clients cannot set it; see lib/store.ts.
  payToSource: payToSourceSchema.optional(),
  // The account that supplied or confirmed exactly these details (package 1.8 review finding 2). Server-stamped too.
  payToEndorsement: payToEndorsementSchema.optional(),
  // How many people this traveller stands for in equal splits (a couple or family). Absent means 1.
  weight: z.number().int().min(1).max(MAX_MEMBER_WEIGHT).optional(),
  // Days this traveller was on the holiday. They only guide new-expense defaults; existing splits are unchanged.
  joinedOn: dateSchema.optional(), leftOn: dateSchema.optional(),
});
export const MAX_TRIP_PAYMENTS = 1000;
export const tripSchema = z.object({
  kind: z.enum(['holiday', 'bill']).optional(),
  allocationAuthority: z.literal(1).optional(),
  id, ownerId: accountId.optional(), name: z.string().min(1).max(100), currency: currencySchema,
  receiptLanguage:receiptLanguageSchema.optional(),
  // A bill-only photo is independent of receipt drafts, scans and money.
  billPhotoId: id.optional(),
  startDate: dateSchema.optional(), endDate: dateSchema.optional(),
  // Optional group budget in settlement-currency hundredths.
  budget: cents.positive().optional(),
  members: boundedArray(memberSchema, 50, 1),
  expenses: boundedArray(expenseSchema, 1000), drafts: boundedArray(draftSchema, 100),
  payments: boundedArray(paymentSchema, MAX_TRIP_PAYMENTS),
});
/** Separate open-list limits (F-17, D07). Nothing is archived automatically. */
export const MAX_OPEN_HOLIDAYS = 50;
export const MAX_OPEN_BILLS = 100;
// The array cap is only a size guard; the per-kind limits give the message people see.
const MAX_LEDGER_TRIPS = 200;
export const ledgerSchema = z.object({ trips: boundedArray(tripSchema, MAX_LEDGER_TRIPS) });
export type Expense = z.infer<typeof expenseSchema>;
export type Draft = z.infer<typeof draftSchema>;
export type Payment = z.infer<typeof paymentSchema>;
export type Trip = z.infer<typeof tripSchema>;
export type Ledger = z.infer<typeof ledgerSchema>;

export const isBill = (trip?: Pick<Trip, 'kind'>) => trip?.kind === 'bill';

// Stored ledgers may contain fields that were valid before stronger economic
// rules were added. Parsing must keep their values so users can review and fix
// them; only a trusted prior database snapshot may exempt an unchanged record
// during a write. This schema must never be used as final mutation validation.
const storedTripSchema = tripSchema.extend({
  members: boundedArray(memberSchema.extend({ name: z.string().min(1).max(50) }), 50, 1),
  expenses: boundedArray(expenseBaseSchema.extend({ bankAmount: cents.optional() }).superRefine(expenseItemAllocationValidation), 1000),
  drafts: boundedArray(draftSchema.extend({ bankAmount: cents.optional() }), 100),
});
const storedLedgerSchema = z.object({ trips: boundedArray(storedTripSchema, MAX_LEDGER_TRIPS) });

export function parseStoredTrip(data: unknown): Trip {
  return storedTripSchema.parse(data);
}

export function decodeStoredTrip(data: string): Trip {
  return decodeStoredRecord(storedTripSchema, data);
}

export function parseLedgerStructure(data: unknown): Ledger {
  return parseWithIssueLimit(storedLedgerSchema, data);
}

function sameStoredValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length
      && left.every((value, index) => sameStoredValue(value, right[index]));
  }
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord).filter(key => leftRecord[key] !== undefined);
  const otherKeys = Object.keys(rightRecord).filter(key => rightRecord[key] !== undefined);
  return keys.length === otherKeys.length && keys.every(key => otherKeys.includes(key) && sameStoredValue(leftRecord[key], rightRecord[key]));
}

/** Weights of travellers counting as more than one person, or undefined when everyone counts once. */
export function tripMemberWeights(members: readonly { id: string; weight?: number }[]): Record<string, number> | undefined {
  const weights = Object.fromEntries(members.filter(member => (member.weight ?? 1) > 1).map(member => [member.id, member.weight!]));
  return Object.keys(weights).length ? weights : undefined;
}

/** Apply the current calculation rule and traveller weights to an entry being saved or previewed. */
export function stampCalculationRules<Entry extends { adjustmentAllocation?: CalculationRule; memberWeights?: Record<string, number>; adjustments?: Adjustment[] }>(entry: Entry, members: readonly { id: string; weight?: number }[], settlementCurrency?: Currency): Entry {
  entry.adjustmentAllocation = settlementCurrency && currencyQuantum(settlementCurrency) > 1 ? NATIVE_SETTLEMENT_RULE
    : entry.adjustments?.length ? ruleForAdjustments(entry.adjustments) : CURRENT_CALCULATION_RULE;
  const weights = tripMemberWeights(members);
  if (weights) entry.memberWeights = weights;
  else delete entry.memberWeights;
  return entry;
}

/** Whether a traveller was on the holiday on a date, from their optional joining and leaving dates. */
export function memberPresent(member: { joinedOn?: string; leftOn?: string; retired?: boolean }, date: string | undefined): boolean {
  if (member.retired) return false;
  if (!date) return true;
  return (!member.joinedOn || member.joinedOn <= date) && (!member.leftOn || date <= member.leftOn);
}

/** Travellers to select by default for a new expense on this date. Leave the split open if nobody attended. */
export function defaultParticipants(members: readonly { id: string; joinedOn?: string; leftOn?: string; retired?: boolean }[], date: string | undefined): string[] {
  return members.filter(member => memberPresent(member, date)).map(member => member.id);
}

/** A stable starting position in [0, count) derived from an entry ID (FNV-1a). */
export function remainderOffset(entryId: string | undefined, count: number): number {
  if (!entryId || count < 2) return 0;
  let hash = 0x811c9dc5;
  for (let index = 0; index < entryId.length; index++) {
    hash ^= entryId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % count;
}

/** Rotate a tie ranking (a permutation of 0..n-1) so ties start at the entry's offset. */
function rotatedTieOrder(order: number[], entryId: string | undefined): number[] {
  const offset = remainderOffset(entryId, order.length);
  return offset ? order.map(rank => (rank - offset + order.length) % order.length) : order;
}

export function receiptSplitError(expense: Pick<Expense, 'percentages'>): string | null {
  return expense.percentages === undefined ? null : percentageError(expense.percentages, 'Receipt');
}

export function financialValue(entry:Expense|Draft) {
  return {currency:entry.currency,payer:entry.payer,bankAmount:entry.bankAmount,rate:entry.fx?.rate,percentages:entry.percentages,equalReceiptSplit:entry.equalReceiptSplit,
    tax:entry.tax,tip:entry.tip,discount:entry.discount,adjustments:entry.adjustments?.length ? entry.adjustments.map(adjustment => {
      // Wording and receipt provenance do not affect allocation (the strict
      // schema still validates source-line uniqueness before this comparison).
      const financial = { ...adjustment };
      delete financial.label;
      delete financial.source;
      delete financial.sourceLineIndex;
      return financial;
    }) : undefined,items:entry.items.map(item=>({id:item.id,amount:item.amount,members:item.members,percentages:item.percentages,units:item.units?{total:item.units.total,allocations:item.units.allocations}:undefined,quantity:entry.adjustments?.some(enhancedAdjustment)?item.quantity?.total:undefined}))};
}
export function canReviewExactFx(entry: Expense, base: Currency) {
  if (entry.currency === base || entry.adjustmentAllocation === EXACT_FX_RULE
    || !nativeMinorRule(entry.adjustmentAllocation) || (entry.bankAmount === undefined && !entry.fx)) return false;
  if (entry.adjustments?.some(value => value.memberSplit)) return true;
  // Native whole-unit receipts before v2 sometimes rounded a decimal half
  // down by first dividing the rate as a floating-point number.
  if (currencyQuantum(base) === 1 || entry.bankAmount !== undefined || entry.adjustmentAllocation === NATIVE_SETTLEMENT_RULE) return false;
  try {
    return expenseTotal(entry, base) !== expenseTotal({ ...entry, adjustmentAllocation: EXACT_FX_RULE }, base);
  } catch { return false; }
}

/** Apply the same saved-rule decision before writes, comparisons and editor previews. */
export function prepareCalculationRules<Entry extends Expense | Draft>(
  entry: Entry,
  members: readonly { id: string; weight?: number }[],
  settlementCurrency: Currency,
  options: { previous?: Expense | Draft; preserveCalculationRules?: boolean } = {},
): Entry {
  const previous = options.previous;
  if (!('status' in entry) && entry.acceptedAllocation && previous && !sameStoredValue(financialValue(entry), financialValue(previous))) {
    delete entry.acceptedAllocation;
  }
  if (!('status' in entry) && entry.reviewedAllocation && entry.adjustmentAllocation === REVIEWED_ALLOCATION_RULE) return entry;
  if (previous?.id === entry.id && sameStoredValue(financialValue(entry), financialValue(previous))) {
    if (previous.adjustmentAllocation === undefined) delete entry.adjustmentAllocation;
    else if (!(entry.adjustmentAllocation === EXACT_FX_RULE && !('status' in previous) && canReviewExactFx(previous, settlementCurrency))) {
      entry.adjustmentAllocation = previous.adjustmentAllocation;
    }
    if (previous.memberWeights === undefined) delete entry.memberWeights;
    else entry.memberWeights = previous.memberWeights;
  } else if (!options.preserveCalculationRules) {
    stampCalculationRules(entry, members, settlementCurrency);
    // A financial edit does not undo a reviewed choice while it still applies.
    if (previous?.id === entry.id && previous.adjustmentAllocation === EXACT_FX_RULE
        && entry.currency && entry.currency !== settlementCurrency && entry.adjustments?.some(value => value.memberSplit)) {
      entry.adjustmentAllocation = EXACT_FX_RULE;
    }
  }
  return entry;
}

/**
 * The legacy all-traveller adjustment and rotating penny rules depend on
 * roster membership/order. Do not let a roster edit silently redistribute
 * a posted expense. Compare each entry, not net balances: opposing changes
 * can cancel. An absent traveller and a zero share are equivalent.
 */
function checkRosterAllocation(previous: Expense, prior: Trip, expense: Expense, trip: Trip) {
  const before = expenseShares(previous, prior.members, prior.currency);
  const after = expenseShares(expense, trip.members, trip.currency);
  const old = new Map(prior.members.map((member, index) => [member.id, before[index]]));
  for (const [index, member] of trip.members.entries()) {
    if (after[index] !== (old.get(member.id) ?? 0)) {
      throw new LedgerValidationError(`Changing travellers would redistribute “${previous.title}”. Review and update its split before changing travellers. Nothing was saved.`);
    }
    old.delete(member.id);
  }
  if ([...old.values()].some(Boolean)) {
    throw new LedgerValidationError(`A removed traveller still has a share of “${previous.title}”. Review its split first. Nothing was saved.`);
  }
}

/**
 * `claimEditedProposals`: this write is a person's (the web ledger route), so a
 * reading's discount proposal they changed becomes theirs (R05). Processing
 * writes, imports and MCP never set it.
 */
export function validateLedger(data: unknown, options: { previous?: Ledger; source?: 'web' | 'mcp'; preserveCalculationRules?: boolean; claimEditedProposals?: boolean; allowReviewedAllocation?: boolean } = {}): Ledger {
  // `previous` is a server-side compatibility boundary, never request input.
  // New records and every changed record still use the strict schemas/rules.
  const previous = options.previous && parseLedgerStructure(options.previous);
  const ledger = previous ? parseLedgerStructure(data) : parseWithIssueLimit(ledgerSchema, data);
  const unique = (values: string[]) => new Set(values).size === values.length;
  if (!unique(ledger.trips.map(trip => trip.id))) throw new LedgerValidationError('Duplicate trips');
  const openBills = ledger.trips.filter(isBill).length, openHolidays = ledger.trips.length - openBills;
  if (openBills > MAX_OPEN_BILLS) throw new LedgerValidationError(`You have ${MAX_OPEN_BILLS} open bills, the most TripTab keeps in your list. Remove a settled bill from your list (bill options → Remove from my list) before starting another.`);
  if (openHolidays > MAX_OPEN_HOLIDAYS) throw new LedgerValidationError(`You have ${MAX_OPEN_HOLIDAYS} open holidays, the most TripTab keeps in your list. Archive one you have finished before adding another.`);
  for (const trip of ledger.trips) {
    const prior = previous?.trips.find(value => value.id === trip.id);
    if (!isBill(trip) && trip.billPhotoId) throw new LedgerValidationError('Only bills can have a bill photo.');
    if (isBill(trip) && (!prior || !sameStoredValue(trip, prior))) {
      if (trip.startDate !== undefined || trip.endDate !== undefined || trip.budget !== undefined) throw new LedgerValidationError('Bills don’t have dates or a budget.');
      if (trip.members.some(member => member.joinedOn !== undefined || member.leftOn !== undefined || member.weight !== undefined)) throw new LedgerValidationError('Bills don’t track traveller dates or family weights.');
      if (trip.members.length > 20) throw new LedgerValidationError('A bill can be split between up to 20 people.');
    }
    if (trip.startDate && trip.endDate && trip.endDate < trip.startDate) {
      throw new LedgerValidationError('Holiday end date must be on or after its start date');
    }
    const memberIds = new Set(trip.members.map(member => member.id));
    const namesUnchanged = !!prior && prior.members.length === trip.members.length
      && trip.members.every(member => prior.members.some(old => old.id === member.id && old.name === member.name));
    const memberNames = new Set<string>();
    for (const member of trip.members) {
      if (member.joinedOn && member.leftOn && member.leftOn < member.joinedOn) {
        throw new LedgerValidationError(`${member.name}’s leaving date must be on or after their joining date`);
      }
      const old = prior?.members.find(value => value.id === member.id);
      if (!old || old.name !== member.name) member.name = memberSchema.shape.name.parse(member.name);
      const name = member.name.trim().toLowerCase();
      if (!namesUnchanged && memberNames.has(name)) throw new LedgerValidationError(`Traveller names must be unique. “${member.name}” is repeated; add a surname or nickname.`);
      memberNames.add(name);
    }
    if (memberIds.size !== trip.members.length
      || !unique([...trip.expenses, ...trip.drafts].map(expense => expense.id))
      || !unique(trip.payments.map(payment => payment.id))) throw new LedgerValidationError('Duplicate IDs');
    const expenseIds = new Set(trip.expenses.map(expense => expense.id));
    const draftTargets = trip.drafts.flatMap(draft => draft.expenseId === undefined ? [] : [draft.expenseId]);
    if (draftTargets.some(expenseId => !expenseIds.has(expenseId))) {
      throw new LedgerValidationError('Receipt draft targets an expense that is not in this trip');
    }
    if (!unique(draftTargets)) throw new LedgerValidationError('An expense can only have one pending receipt draft');
    const rosterChanged = prior && prior.currency === trip.currency && (prior.members.length !== trip.members.length
      || prior.members.some((member, index) => trip.members[index].id !== member.id));
    const unchanged = new Set<Expense | Draft>();
    if (options.claimEditedProposals && prior) {
      const earlier = new Map([...prior.expenses, ...prior.drafts].flatMap(entry => entry.adjustments ?? []).map(adjustment => [adjustment.id, adjustment]));
      for (const entry of [...trip.expenses, ...trip.drafts]) if (entry.adjustments?.length) entry.adjustments = claimEditedProposals(entry.adjustments, earlier);
    }
    if (wideFinancialFormat && trip.budget && trip.budget > currencyAmountLimit(trip.currency)) {
      throw new LedgerValidationError('The budget exceeds this currency’s limit.');
    }
    if (prior?.currency === trip.currency) {
      for (const entry of trip.expenses) {
        const saved = prior.expenses.find(old => old.id === entry.id);
        // Legacy ties follow insertion order. A JSON object reordering is not
        // consent to move a penny, even if the title changed in the same save.
        if (saved && sameStoredValue(financialValue(entry), financialValue(saved))) {
          if (saved.percentages) entry.percentages = { ...saved.percentages };
          entry.items.forEach((item, index) => {
            const old = saved.items[index];
            if (old.percentages) item.percentages = { ...old.percentages };
            if (old.units && item.units) item.units.allocations = { ...old.units.allocations };
          });
        }
        if (sameStoredValue(entry, saved)) unchanged.add(entry);
      }
      for (const entry of trip.drafts) if (sameStoredValue(entry, prior.drafts.find(old => old.id === entry.id))) unchanged.add(entry);
    }
    for (const expense of [...trip.expenses, ...trip.drafts]) {
      if (wideFinancialFormat && expense.bankAmount !== undefined && expense.bankAmount > currencyAmountLimit(trip.currency)) {
        throw new LedgerValidationError('The actual bank charge exceeds this currency’s limit.');
      }
      if (expense.equalReceiptSplit && (!options.allowReviewedAllocation || !expense.percentages
        || (!('status' in expense) && (!expense.reviewedAllocation || expense.adjustmentAllocation !== REVIEWED_ALLOCATION_RULE)))) {
        throw new LedgerValidationError('Review the equal whole-bill allocation before saving.');
      }
      if (expense.adjustments?.some(row => row.confirmedUses) && (!options.allowReviewedAllocation
        || (!('status' in expense) && expense.reviewedAllocation?.intent !== 'confirmed-offers'))) {
        throw new LedgerValidationError('Review the confirmed offers before saving.');
      }
      if (!('status' in expense) && (expense.reviewedAllocation || expense.adjustmentAllocation === REVIEWED_ALLOCATION_RULE)) {
        if (!options.allowReviewedAllocation || !expense.reviewedAllocation || expense.adjustmentAllocation !== REVIEWED_ALLOCATION_RULE) {
          throw new LedgerValidationError('This entry needs the reviewed allocation format.');
        }
      } else if (expense.adjustmentAllocation === REVIEWED_ALLOCATION_RULE) {
        throw new LedgerValidationError('A draft cannot carry posted shares.');
      }
      if (!unchanged.has(expense)) {
        if ('status' in expense) draftSchema.superRefine(currencyAmountsValidation).parse(expense);
        else expenseSchema.parse(expense);
        // Keep the old absence on untouched historical records. An explicitly
        // saved new/modified record adopts the current calculation rule and
        // the traveller weights in force now.
        const old = [...(prior?.expenses || []), ...(prior?.drafts || [])].find(value => value.id === expense.id);
        const scannedSource = old ?? prior?.drafts.find(value => value.id === ('sourceDraftId' in expense ? expense.sourceDraftId : undefined))
          ?? (expense.receiptId ? [...(prior?.expenses ?? []), ...(prior?.drafts ?? [])].find(value => value.receiptId === expense.receiptId) : undefined);
        if (scannedSource?.receiptScan && !expense.receiptScan) {
          throw new LedgerValidationError('Keep the saved receipt evidence when editing or posting a scanned receipt.');
        }
        // An older app version drops discount records it does not know. Removing
        // them is an explicit empty list, never a missing field (F-02).
        if (old?.adjustments?.length && expense.adjustments === undefined) {
          throw new LedgerValidationError('This entry has discounts that this version of TripTab cannot edit. Refresh TripTab and try again.');
        }
        // D1 containment (package 1.6): a new or financially changed multi-use offer that pools
        // its savings is refused on every path, including import and offline sync. An unchanged
        // historical offer, with the same record and result, keeps its stored calculation.
        const containment = offerContainmentError(expense, old);
        if (containment) throw new LedgerValidationError(`${containment} Nothing was saved.`);
        if (expense.adjustmentAllocation === EXACT_FX_RULE && old?.adjustmentAllocation !== EXACT_FX_RULE
          && !options.preserveCalculationRules) {
          // An ordinary ledger write can opt in only for a saved expense, as
          // the sole financial change to this trip, never a new row or draft.
          if (!prior || !old || 'status' in old || 'status' in expense || options.source !== 'web'
            || !canReviewExactFx(old, trip.currency) || prior.currency !== trip.currency
            || !sameStoredValue(prior.members.map(m => m.id), trip.members.map(m => m.id))
            || !sameStoredValue(prior.payments, trip.payments)
            || !sameStoredValue(prior.expenses, trip.expenses.map(value => value === expense
              ? { ...value, adjustmentAllocation: old.adjustmentAllocation } : value))) {
            throw new LedgerValidationError('Review FX rounding on the saved expense before applying it.');
          }
        }
        // Descriptive changes keep the saved rule and weights, even if the
        // bundle that submitted the edit already uses a newer calculation.
        prepareCalculationRules(expense, trip.members, trip.currency, {
          previous: old, preserveCalculationRules: options.preserveCalculationRules,
        });
        if (expense.adjustmentAllocation === EXACT_FX_RULE && (expense.currency === trip.currency
          || !expense.currency || (!expense.adjustments?.some(value => value.memberSplit) && currencyQuantum(trip.currency) === 1))) {
          throw new LedgerValidationError('Exact FX rounding requires an eligible foreign receipt.');
        }
        if (expense.adjustments?.length && expense.adjustmentAllocation !== NATIVE_SETTLEMENT_RULE
          && expense.adjustmentAllocation !== EXACT_FX_RULE
          && expense.adjustmentAllocation !== REVIEWED_ALLOCATION_RULE
          && expense.adjustmentAllocation !== ruleForAdjustments(expense.adjustments)) {
          throw new LedgerValidationError('Discount records need the current calculation rule. Refresh TripTab and try again.');
        }
        if (options.source === 'mcp' && receiptScanHumanReviewChanged(expense, old)) {
          throw new LedgerValidationError('Receipt scan warnings and differences must be reviewed in TripTab by a person.');
        }
        if (expense.receiptScan) expense.receiptScan = reconcileReceiptScan(expense);
        if (!('status' in expense)) {
          const scanError = receiptScanSaveError(expense, { allowAcknowledgement: options.source !== 'mcp', previous: old });
          if (scanError) throw new LedgerValidationError(scanError);
        }
      }
      if (!unchanged.has(expense) && expense.currency === trip.currency && expense.bankAmount !== undefined) {
        throw new LedgerValidationError('Remove the bank charge when the receipt and settlement currencies are the same');
      }
      if (!memberIds.has(expense.payer)) throw new LedgerValidationError('Choose a trip member as payer');
      if (expense.splitMembers && (!unique(expense.splitMembers) || expense.splitMembers.some(member => !memberIds.has(member)))) {
        throw new LedgerValidationError('Choose current bill participants for the default split');
      }
      if (expense.percentages && Object.keys(expense.percentages).some(member => !memberIds.has(member))) {
        throw new LedgerValidationError('Check receipt percentage assignments');
      }
      for (const { memberSplit } of expense.adjustments ?? []) {
        const names = memberSplit?.mode === 'equal' ? memberSplit.memberIds : Object.keys(memberSplit?.amounts ?? {});
        if (names.some(member => !memberIds.has(member))) throw new LedgerValidationError('Choose current bill participants for this adjustment');
      }
      if (!unique(expense.items.map(item => item.id))) throw new LedgerValidationError('Duplicate item IDs');
      for (const item of expense.items) {
        if (!unique(item.members) || item.members.some(member => !memberIds.has(member))) {
          throw new LedgerValidationError('Check item assignments');
        }
      }
      if (total(expense) < 0) {
        throw new LedgerValidationError('Discount exceeds total');
      }
    }
    for (const expense of trip.expenses) {
      if (rosterChanged && prior) {
        const saved = prior.expenses.find(value => value.id === expense.id);
        if (saved && (unchanged.has(expense) || sameStoredValue(financialValue(expense), financialValue(saved)))) {
          checkRosterAllocation(saved, prior, expense, trip);
        }
      }
      if (unchanged.has(expense)) continue;
      if (expense.currency !== trip.currency && expense.bankAmount === undefined && !expense.fx) {
        throw new LedgerValidationError('Add an exchange rate or the actual bank charge for this currency');
      }
      expenseTotal(expense, trip.currency);
      if (expense.acceptedAllocation || expense.adjustmentAllocation === EXACT_FX_RULE || expense.adjustmentAllocation === REVIEWED_ALLOCATION_RULE) expenseShares(expense, trip.members, trip.currency);
      else if (expense.adjustments?.some(adjustment => adjustment.memberSplit)) shares(expense, trip.members);
    }
    for (const payment of trip.payments) {
      if (wideFinancialFormat && payment.amount > currencyAmountLimit(trip.currency, 'payment')) {
        throw new LedgerValidationError('The payment exceeds this currency’s limit.');
      }
      if (!options.preserveCalculationRules && !sameStoredValue(payment,prior?.payments.find(old=>old.id===payment.id)) && payment.amount%currencyQuantum(trip.currency)) throw new LedgerValidationError(`${trip.currency} payments must be whole currency units`);
      if (!memberIds.has(payment.from) || !memberIds.has(payment.to)
        || payment.from === payment.to || !payment.amount) throw new LedgerValidationError('Invalid payment');
    }
  }
  return ledger;
}

/**
 * Largest-remainder allocation keeps every penny and resolves exact ties by
 * input order. Items use their selected-person order; receipt percentages use
 * their stored key order; adjustments/conversion use trip-member order. The
 * receipt-total rule rounds once per receipt, with ties following the order
 * people were first selected on its items.
 * Changing the tie policy needs a versioned calculation rule, because applying
 * a rotation to old receipts would change historical balances on the next read.
 */
export function allocate(amount: number, weights: number[]): number[] {
  if (!Number.isSafeInteger(amount) || amount < 0 || weights.some(weight => !Number.isFinite(weight) || weight < 0)) {
    throw new Error('Allocation needs a non-negative whole amount and finite weights');
  }
  const sum = weights.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(sum)) throw new Error('Allocation weights are out of range');
  if (!sum) return weights.map(() => 0);
  // Receipt shares are integer weights. Exact remainders avoid floating-point ties
  // and preserve cents even for unusually large currency conversions.
  if (weights.every(Number.isSafeInteger)) return allocateExact(amount, weights.map(weight => BigInt(weight)));
  const raw = weights.map(weight => amount * (weight / sum));
  const output = raw.map(Math.floor);
  const remaining = amount - output.reduce((a, b) => a + b, 0);
  const order = raw.map((value, index) => ({ index, remainder: value - output[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (let index = 0; index < remaining; index++) output[order[index % order.length].index]++;
  return output;
}

type OriginalAmounts = Pick<Expense, 'tax' | 'tip' | 'discount' | 'percentages' | 'adjustmentAllocation' | 'adjustments'> & {
  currency?: Currency | null;
  items: { id?: string; amount: number | null; members: string[]; quantity?: { total: number } }[];
};
type AllocatedAmounts = Pick<Expense, 'tax' | 'tip' | 'discount' | 'percentages' | 'adjustmentAllocation' | 'memberWeights' | 'adjustments'> & { items: DraftItem[]; id?: string; currency?: Currency | null };
function addAmount(left: number, right: number): number {
  const result = left + right;
  if (!Number.isSafeInteger(left) || !Number.isSafeInteger(right) || !Number.isSafeInteger(result)) {
    throw new LedgerValidationError('Amount is out of range');
  }
  return result;
}

export function total(expense: OriginalAmounts): number {
  assertReadableEntry(expense);
  const adjusted = applyAdjustments(expense.items, expense.adjustments, expense.currency);
  const subtotal = adjusted.net.reduce<number>((sum, amount) => amount === null ? sum : addAmount(sum, amount), 0);
  return addAmount(addAmount(addAmount(addAmount(subtotal, adjusted.receiptDelta), expense.tax), expense.tip), -expense.discount);
}

/**
 * The same receipt with each line at its net price and receipt-wide
 * adjustments folded into tax/discount, so the existing share rules apply:
 * an item discount only reduces the weights of people on that item.
 */
function netAdjusted<Entry extends AllocatedAmounts>(expense: Entry, forExplicitSplit = false): Entry {
  assertReadableEntry(expense);
  if (!expense.adjustments?.length) return expense;
  const adjusted = applyAdjustments(expense.items, expense.adjustments, expense.currency);
  if (adjusted.errors.length) throw new LedgerValidationError(adjusted.errors[0]);
  const delta = adjusted.receiptDelta - (forExplicitSplit ? adjusted.explicitReceipt : 0);
  return { ...expense, adjustments: undefined,
    items: expense.items.map((item, index) => ({ ...item, amount: adjusted.net[index] === null ? null : adjusted.net[index]! - (forExplicitSplit ? adjusted.explicitItems[index] : 0) })),
    tax: addAmount(expense.tax, Math.max(delta, 0)),
    discount: addAmount(expense.discount, Math.max(-delta, 0)) };
}

function itemWeights(item: DraftItem, members: { id: string }[], memberWeights?: Record<string, number>): { memberIndexes: number[]; weights: number[] } {
  const error = itemSplitError(item);
  if (error) throw new Error(error);
  const memberIndexes = item.members.map(id => {
    const index = members.findIndex(member => member.id === id);
    if (index < 0) throw new Error('Unknown member');
    return index;
  });
  const weights = item.members.map(id => item.units !== undefined ? unitsScale(item.units.allocations[id])!
    : item.percentages === undefined ? memberWeights?.[id] ?? 1 : Math.round(item.percentages[id] * 100));
  return { memberIndexes, weights };
}

/** Allocate an item's whole cents, with remainder ties following its selected-person order. */
export function itemShares(item: DraftItem, members: { id: string }[], memberWeights?: Record<string, number>): number[] {
  if (item.amount === null) throw new LedgerValidationError('Enter a readable item amount before calculating shares');
  const { memberIndexes, weights } = itemWeights(item, members, memberWeights);
  const amounts = allocate(item.amount, weights);
  const output = members.map(() => 0);
  memberIndexes.forEach((memberIndex, index) => { output[memberIndex] = amounts[index]; });
  return output;
}

function percentageShares(amount: number, percentages: Record<string, number>, members: { id: string }[], rotateFor?: string): number[] {
  const error = receiptSplitError({ percentages });
  if (error) throw new Error(error);
  const selected = Object.keys(percentages);
  const indexes = selected.map(id => {
    const index = members.findIndex(member => member.id === id);
    if (index < 0) throw new Error('Unknown member');
    return index;
  });
  const basisPoints = selected.map(id => Math.round(percentages[id] * 100));
  const amounts = rotateFor === undefined ? allocate(amount, basisPoints)
    : allocateExact(amount, basisPoints.map(value => BigInt(value)), rotatedTieOrder(selected.map((_, index) => index), rotateFor));
  const output = members.map(() => 0);
  indexes.forEach((memberIndex, index) => { output[memberIndex] = amounts[index]; });
  return output;
}

function gcd(left: bigint, right: bigint): bigint {
  while (right) [left, right] = [right, left % right];
  return left;
}

/**
 * Each person's exact, unrounded item subtotal, as numerators over a shared
 * denominator. Rounding the receipt total once against these weights means
 * per-item remainders can't pile onto the same person: €0.35 + €1.29 split
 * equally is €0.82 each, not €0.83 and €0.81.
 */
function exactItemWeights(expense: AllocatedAmounts, members: { id: string }[]): bigint[] {
  let denominator = BigInt(1);
  let numerators = members.map(() => BigInt(0));
  for (const item of expense.items) {
    const { memberIndexes, weights } = itemWeights(item, members, expense.memberWeights);
    const sum = weights.reduce((value, weight) => value + BigInt(weight), BigInt(0));
    if (!sum || !item.amount) continue;
    const common = denominator / gcd(denominator, sum) * sum;
    numerators = numerators.map(value => value * (common / denominator));
    memberIndexes.forEach((memberIndex, index) => {
      numerators[memberIndex] += BigInt(item.amount!) * BigInt(weights[index]) * (common / sum);
    });
    const divisor = numerators.reduce(gcd, common);
    numerators = numerators.map(value => value / divisor);
    denominator = common / divisor;
  }
  return numerators;
}

/** Receipt-total ties follow the order people were first selected on items, then trip-member order. */
function receiptTieOrder(expense: AllocatedAmounts, members: { id: string }[]): number[] {
  const ids = [...new Set([...expense.items.flatMap(item => item.members), ...members.map(member => member.id)])];
  const order = members.map(member => ids.indexOf(member.id));
  return (expense.adjustmentAllocation === 'rotating-remainder' || nativeMinorRule(expense.adjustmentAllocation)) ? rotatedTieOrder(order, expense.id) : order;
}

const roundsOnReceiptTotal = (expense: Pick<Expense, 'adjustmentAllocation'>) =>
  expense.adjustmentAllocation === 'receipt-total' || (expense.adjustmentAllocation === 'rotating-remainder' || nativeMinorRule(expense.adjustmentAllocation));
const rotationKey = (expense: Pick<AllocatedAmounts, 'adjustmentAllocation' | 'id'>) =>
  (expense.adjustmentAllocation === 'rotating-remainder' || nativeMinorRule(expense.adjustmentAllocation)) ? expense.id ?? '' : undefined;

/** Weights for rounding the whole receipt once, including tax, tip and discount. */
function receiptWeights(expense: AllocatedAmounts, members: { id: string }[]): bigint[] {
  const weights = exactItemWeights(expense, members);
  if (weights.some(Boolean)) return weights;
  const selected = new Set(expense.items.flatMap(item => item.members));
  const fallback = members.map(member => BigInt(selected.has(member.id) ? expense.memberWeights?.[member.id] ?? 1 : 0));
  if (total(expense) && !fallback.some(Boolean)) throw new Error('Choose at least one person for receipt adjustments');
  return fallback;
}

/** Isolated future-rule rehearsal: exact proportional weights for an already
 * reconciled, fixed-price projection without named adjustments. No saved-rule
 * reader or writer selects this helper. */
function reviewedReceiptWeights(entry: Pick<Expense, 'percentages' | 'equalReceiptSplit'>, members: { id: string }[]) {
  const percentages = entry.percentages!;
  if (!entry.equalReceiptSplit) return members.map(member => BigInt(Math.round((percentages[member.id] ?? 0) * 100)));
  // Percentages are only the existing display representation of the explicitly selected members.
  // An arbitrary custom share map cannot be relabelled equal.
  const selected = Object.keys(percentages);
  const low = Math.floor(10000 / selected.length), high = Math.ceil(10000 / selected.length);
  if (!selected.length || selected.some(id => ![low, high].includes(Math.round(percentages[id] * 100)))) {
    throw new LedgerValidationError('Review the equal whole-bill allocation before saving.');
  }
  return members.map(member => selected.includes(member.id) ? BigInt(1) : BigInt(0));
}

export function candidateProportionalWeights(entry: Expense, members: { id: string }[]) {
  if (entry.adjustments?.some(adjustment => adjustment.memberSplit)
      || entry.items.some(item => item.amount === null)) {
    throw new LedgerValidationError('Review this receipt and its adjustment splits.');
  }
  const adjusted = netAdjusted(entry);
  if (total(adjusted) <= 0) throw new LedgerValidationError('Receipt total must be positive.');
  if (adjusted.percentages !== undefined) {
    const error = receiptSplitError(adjusted);
    if (error || Object.keys(adjusted.percentages).some(id => !members.some(member => member.id === id))) {
      throw new LedgerValidationError(error || 'Check receipt percentage assignments');
    }
    return reviewedReceiptWeights(adjusted, members);
  }
  return receiptWeights(adjusted, members);
}

/** Item assignments and proportional adjustments are always calculated in receipt currency first. */
export function shares(entry: AllocatedAmounts, members: { id: string }[]): number[] {
  if (entry.items.some(item => item.amount === null)) throw new LedgerValidationError('Enter every item amount before calculating shares');
  if (entry.adjustments?.some(adjustment => adjustment.memberSplit)) {
    const { explicitMembers } = applyAdjustments(entry.items, entry.adjustments, entry.currency);
    if ([...explicitMembers.keys()].some(id => !members.some(member => member.id === id))) throw new LedgerValidationError('Choose current bill participants for this adjustment');
    const result = shares(netAdjusted(entry, true), members).map((value, index) => addAmount(value, explicitMembers.get(members[index].id) ?? 0));
    if (result.some(value => value < 0)) throw new LedgerValidationError('A discount exceeds someone’s share. Choose a different split.');
    return result;
  }
  const expense = netAdjusted(entry);
  if (expense.percentages !== undefined) return percentageShares(total(expense), expense.percentages, members, rotationKey(expense));
  if (roundsOnReceiptTotal(expense)) {
    const amount = total(expense);
    if (amount < 0) throw new LedgerValidationError('Discount exceeds total');
    return allocateExact(amount, receiptWeights(expense, members), receiptTieOrder(expense, members));
  }
  const sums = members.map(() => 0);
  for (const item of expense.items) {
    itemShares(item, members, expense.memberWeights).forEach((amount, index) => { sums[index] = addAmount(sums[index], amount); });
  }
  const adjustment = addAmount(addAmount(expense.tax, expense.tip), -expense.discount);
  // The corrected rule counts the selected-person union once each. Historical
  // receipts without a version retain their old shares until explicitly saved.
  const selected = new Set(expense.items.flatMap(item => item.members));
  const weights = sums.some(Boolean) ? sums : expense.adjustmentAllocation === 'selected-participants'
    ? members.map(member => selected.has(member.id) ? 1 : 0) : members.map(() => 1);
  if (adjustment && !weights.some(Boolean)) throw new Error('Choose at least one person for receipt adjustments');
  const amounts = allocate(Math.abs(adjustment), weights);
  return sums.map((sum, index) => addAmount(sum, adjustment < 0 ? -amounts[index] : amounts[index]));
}

/** Rates are units of settlement currency per one unit of receipt currency. */
export function convertAmount(original: number, rate: number, quantum = 1): number {
  if (!Number.isSafeInteger(original) || original < 0 || !validExchangeRate(rate)
    || !Number.isSafeInteger(quantum) || quantum < 1) {
    throw new LedgerValidationError('Conversion needs a non-negative whole amount and a positive finite rate');
  }
  // Parse the persisted decimal rate as a rational number, including scientific
  // notation. Rounding the rational avoids half-cent errors such as 50 * 0.29.
  const [mantissa, exponentText = '0'] = rate.toString().toLowerCase().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const scale = fraction.length - Number(exponentText);
  const power = BigInt(10) ** BigInt(Math.abs(scale));
  const numerator = BigInt(original) * BigInt(whole + fraction) * (scale < 0 ? power : BigInt(1));
  const unit = BigInt(quantum);
  const denominator = (scale > 0 ? power : BigInt(1)) * unit;
  const rounded = numerator / denominator + (numerator % denominator * BigInt(2) >= denominator ? BigInt(1) : BigInt(0));
  const converted = Number(rounded * unit);
  if (!Number.isSafeInteger(converted)) throw new LedgerValidationError('Converted amount is out of range. Check the exchange rate and receipt amounts.');
  return converted;
}

export function expenseTotal(expense: Expense | Draft, baseCurrency: Currency): number {
  const accepted = 'acceptedAllocation' in expense ? expense.acceptedAllocation : undefined;
  if (accepted) {
    if (accepted.currency !== baseCurrency || !Number.isSafeInteger(accepted.total) || accepted.total <= 0) {
      throw new LedgerValidationError('The accepted allocation is unavailable.');
    }
    return accepted.total;
  }
  const amount = checkedExpenseTotal(expense, baseCurrency, currencyAmountLimit(baseCurrency));
  if (expense.adjustmentAllocation === REVIEWED_ALLOCATION_RULE && (!('reviewedAllocation' in expense)
    || expense.reviewedAllocation?.currency !== baseCurrency || expense.reviewedAllocation?.total !== amount)) {
    throw new LedgerValidationError('The reviewed allocation is unavailable.');
  }
  return amount;
}

/** Read-only rehearsal on a structurally validated entry. No writer calls this. */
export function candidateExpenseTotal(expense: Expense, baseCurrency: Currency): number {
  const source = expense.currency;
  const limit = currencyPolicy(source).entry;
  const amounts = [expense.tax, expense.tip, expense.discount, ...expense.items.map(item => item.amount)];
  for (const row of expense.adjustments ?? []) {
    amounts.push(row.amount ?? 0, row.printedAmount ?? 0, row.rule?.cap ?? 0,
      row.rule && row.rule.benefit !== 'percent' ? row.rule.value : 0, ...Object.values(row.allocation ?? {}),
      ...Object.values(row.memberSplit?.mode === 'exact' ? row.memberSplit.amounts : {}));
  }
  if (amounts.some(value => !Number.isSafeInteger(value) || value < 0 || value > limit)) throw new LedgerValidationError('Receipt amount is out of range');
  checkCandidateAmount(source, 'entry', total(expense));
  return checkCandidateAmount(baseCurrency, 'entry', checkedExpenseTotal(expense, baseCurrency, currencyPolicy(baseCurrency).entry));
}

function checkedExpenseTotal(expense: Expense | Draft, baseCurrency: Currency, limit: number): number {
  if (!expense.currency || expense.items.some(item => item.amount === null)) {
    throw new LedgerValidationError('Confirm the receipt currency and every item amount before calculating its cost');
  }
  const original = total(expense);
  if (original <= 0) throw new LedgerValidationError('Receipt total must be greater than zero');
  if (expense.bankAmount !== undefined) {
    if (expense.currency === baseCurrency) {
      throw new LedgerValidationError('Remove the bank charge when the receipt and settlement currencies are the same');
    }
    if (!Number.isSafeInteger(expense.bankAmount) || expense.bankAmount <= 0) {
      throw new LedgerValidationError('The actual bank charge must be greater than zero');
    }
  }
  const quantum = currencyQuantum(baseCurrency);
  const exactSettlement = expense.adjustmentAllocation === NATIVE_SETTLEMENT_RULE || expense.adjustmentAllocation === EXACT_FX_RULE
    || expense.adjustmentAllocation === REVIEWED_ALLOCATION_RULE;
  let converted = expense.bankAmount !== undefined ? expense.bankAmount
    : expense.currency === baseCurrency ? original
      : expense.fx ? convertAmount(original, expense.fx.rate, exactSettlement ? quantum : 1) : undefined;
  if (nativeMinorRule(expense.adjustmentAllocation) || expense.adjustmentAllocation === REVIEWED_ALLOCATION_RULE) {
    if (original % currencyQuantum(expense.currency)) throw new LedgerValidationError(`${expense.currency} receipt totals must be whole currency units`);
    if (expense.bankAmount!==undefined && expense.bankAmount%quantum) throw new LedgerValidationError(`${baseCurrency} bank charges must be whole currency units`);
    // Preserve how legacy records rounded the converted amount.
    if (!exactSettlement && converted!==undefined && quantum>1) converted=expense.bankAmount!==undefined || expense.currency===baseCurrency ? converted : convertAmount(original,expense.fx!.rate/quantum)*quantum;
  }
  if (converted === undefined) throw new LedgerValidationError('Add an exchange rate or the actual bank charge for this currency');
  if (!Number.isSafeInteger(converted) || converted > limit) throw new LedgerValidationError(
    limit === LEGACY_AMOUNT_LIMIT ? 'Converted amount is out of range (maximum 1,000,000 settlement currency units)' : 'Converted amount is out of range');
  if (converted <= 0) throw new LedgerValidationError('Converted receipt total must be greater than zero');
  return converted;
}

/**
 * The proportional base and each named adjustment share a rational denominator.
 * Use the saved applied amount (including any printed override), not a new
 * interpretation of the offer. Explicit exact amounts are already integers;
 * equal amounts must be divided here, before rounding, not via explicitMembers.
 */
export function namedEntitlements(entry: Expense | Draft, members: { id: string }[], foreignOnlyBase?: Currency) {
  const base = netAdjusted(entry, true);
  const original = total(base);
  if (!entry.currency || entry.currency === foreignOnlyBase || original < 0 || !entry.adjustments?.some(value => value.memberSplit)) {
    throw new LedgerValidationError('Review this foreign receipt and its adjustment splits.');
  }
  if (base.percentages !== undefined) {
    const error = receiptSplitError(base);
    if (error || Object.keys(base.percentages).some(id => !members.some(m => m.id === id))) {
      throw new LedgerValidationError(error || 'Check receipt percentage assignments');
    }
  }
  const weights = base.percentages !== undefined
    ? reviewedReceiptWeights(base, members)
    : receiptWeights(base, members);
  let denominator = weights.reduce((sum, weight) => sum + weight, BigInt(0)) || BigInt(1);
  let parts = weights.map(weight => weight * BigInt(original));
  const { applied } = applyAdjustments(entry.items, entry.adjustments, entry.currency);
  for (const adjustment of entry.adjustments) {
    const split = adjustment.memberSplit;
    if (!split) continue;
    const amount = applied.find(value => value.id === adjustment.id)?.amount;
    const ids = split.mode === 'equal' ? split.memberIds : Object.keys(split.amounts);
    if (amount === undefined || !ids.length || ids.some(id => !members.some(member => member.id === id))) {
      throw new LedgerValidationError('Check who shares this adjustment.');
    }
    const divisor = BigInt(split.mode === 'equal' ? ids.length : 1);
    const factor = divisor / gcd(denominator, divisor);
    denominator *= factor;
    const scale = (adjustment.kind === 'discount' ? -denominator : denominator) / divisor;
    parts = parts.map((part, index) => {
      const id = members[index].id;
      const share = !ids.includes(id) ? 0 : split.mode === 'equal' ? amount : split.amounts[id];
      return part * factor + BigInt(share) * scale;
    });
  }
  if (parts.some(part => part < BigInt(0)) || parts.reduce((sum, part) => sum + part, BigInt(0)) !== BigInt(total(entry)) * denominator) {
    throw new LedgerValidationError('Check the adjustment splits. Each share must be non-negative and add up to the receipt.');
  }
  return parts;
}

function exactFxShares(entry: Expense | Draft, members: { id: string }[], baseCurrency: Currency) {
  const converted = expenseTotal(entry, baseCurrency);
  const parts = namedEntitlements(entry, members, baseCurrency);
  const quantum = currencyQuantum(baseCurrency);
  // Rotate ties over financially involved travellers only. Appending an
  // unrelated person must not change who receives the final settlement unit.
  const selected = members.filter((_, index) => parts[index] > BigInt(0));
  const ordered = [...new Set([...entry.items.flatMap(item => item.members), ...selected.map(m => m.id)])]
    .filter(id => selected.some(member => member.id === id));
  const ranks = rotatedTieOrder(ordered.map((_, index) => index), entry.id);
  return allocateExact(converted / quantum, parts, members.map(member => ranks[ordered.indexOf(member.id)] ?? members.length))
    .map(value => value * quantum);
}

export function expenseShares(entry: Expense | Draft, members: { id: string }[], baseCurrency: Currency): number[] {
  const accepted = 'acceptedAllocation' in entry ? entry.acceptedAllocation : undefined;
  if (accepted || entry.adjustmentAllocation === REVIEWED_ALLOCATION_RULE) {
    const reviewed = 'reviewedAllocation' in entry ? entry.reviewedAllocation : undefined;
    const vector = accepted ?? reviewed;
    const amount = expenseTotal(entry, baseCurrency);
    const ids = new Set(members.map(member => member.id));
    const byMember = new Map(vector?.shares.map(share => [share.memberId, share.amount]));
    const quantum = currencyQuantum(baseCurrency);
    if (!vector || byMember.size !== vector.shares.length || ids.size !== members.length
      || vector.shares.some(share => !ids.has(share.memberId) && share.amount !== 0
        || !Number.isSafeInteger(share.amount) || (!accepted && (share.amount < 0 || share.amount % quantum || share.amount > amount)))
      || vector.shares.reduce((sum, share) => sum + BigInt(share.amount), BigInt(0)) !== BigInt(amount)) {
      throw new LedgerValidationError('The accepted allocation is unavailable.');
    }
    return members.map(member => byMember.get(member.id) ?? 0);
  }
  if (entry.adjustmentAllocation === EXACT_FX_RULE && entry.adjustments?.some(value => value.memberSplit)) {
    return exactFxShares(entry, members, baseCurrency);
  }
  if (entry.adjustments?.some(adjustment => adjustment.memberSplit)) {
    const original = shares(entry, members);
    const amount = expenseTotal(entry, baseCurrency);
    const quantum = currencyQuantum(baseCurrency);
    if (entry.currency === baseCurrency && (entry.adjustmentAllocation !== NATIVE_SETTLEMENT_RULE
      || original.every(value => value % quantum === 0))) return original;
    // Preserve prior versions’ receipt-cent rounding on unchanged entries.
    return allocateExact(amount / quantum, original.map(value => BigInt(value)), receiptTieOrder(entry, members)).map(value => value * quantum);
  }
  const expense = netAdjusted(entry);
  const quantum=nativeMinorRule(expense.adjustmentAllocation) ? currencyQuantum(baseCurrency) : 1;
  if (expense.percentages !== undefined) return percentageShares(expenseTotal(expense, baseCurrency)/quantum, expense.percentages, members, rotationKey(expense)).map(value=>value*quantum);
  if (roundsOnReceiptTotal(expense)) {
    if (expense.items.some(item => item.amount === null)) throw new LedgerValidationError('Enter every item amount before calculating shares');
    const weights = receiptWeights(expense, members);
    return allocateExact(expenseTotal(expense, baseCurrency)/quantum, weights.some(Boolean) ? weights : members.map(member => BigInt(expense.memberWeights?.[member.id] ?? 1)), receiptTieOrder(expense, members)).map(value=>value*quantum);
  }
  const originalShares = shares(expense, members);
  const convertedTotal = expenseTotal(expense, baseCurrency);
  return allocate(convertedTotal, originalShares.some(Boolean) ? originalShares : members.map(() => 1));
}

/**
 * Why a stored payment cannot be counted, or null (R08). Every reader that
 * settles a trip uses this one rule, so an invalid payment makes the trip's
 * balances unavailable instead of being counted in one view and not another.
 */
export function paymentError(payment: Payment, members: readonly { id: string }[], currency?: Currency): string | null {
  if (!Number.isSafeInteger(payment.amount) || payment.amount <= 0 || payment.amount > currencyAmountLimit(currency, 'payment')
    || payment.from === payment.to || !members.some(member => member.id === payment.from)
    || !members.some(member => member.id === payment.to)) return 'Review an invalid recorded payment';
  return null;
}

export function balances(trip: Trip): number[] {
  const result = trip.members.map(() => 0);
  for (const expense of trip.expenses) {
    const split = expenseShares(expense, trip.members, trip.currency);
    split.forEach((value, index) => { result[index] = addAmount(result[index], -value); });
    const payerIndex = trip.members.findIndex(member => member.id === expense.payer);
    if (payerIndex < 0) throw new Error('Unknown payer');
    result[payerIndex] = addAmount(result[payerIndex], expenseTotal(expense, trip.currency));
  }
  for (const payment of trip.payments) {
    const invalid = paymentError(payment, trip.members, trip.currency);
    if (invalid) throw new LedgerValidationError(invalid);
    const fromIndex = trip.members.findIndex(member => member.id === payment.from);
    const toIndex = trip.members.findIndex(member => member.id === payment.to);
    result[fromIndex] = addAmount(result[fromIndex], payment.amount);
    result[toIndex] = addAmount(result[toIndex], -payment.amount);
  }
  return result;
}

export type TravellerFinancialPreview = {
  available: true;
  currency: Currency;
  expenseCount: number;
  paymentCount: number;
  costShare: number;
  paidUpfront: number;
  paymentsSent: number;
  paymentsReceived: number;
  netBalance: number;
} | {
  available: false;
  currency: Currency;
  expenseCount: number;
  paymentCount: number;
  message: string;
};

/** Aggregates for confirming an invitation's existing traveller identity. */
export function travellerFinancialPreview(trip: Trip, memberId: string): TravellerFinancialPreview {
  const index = trip.members.findIndex(member => member.id === memberId);
  const expenseCount = trip.expenses.filter(expense => expense.payer === memberId
    || expense.adjustments?.some(({ memberSplit }) => memberSplit?.mode === 'equal'
      ? memberSplit.memberIds.includes(memberId) : memberSplit?.mode === 'exact' && Object.hasOwn(memberSplit.amounts, memberId))
    || (expense.percentages !== undefined
    ? Object.hasOwn(expense.percentages, memberId)
    : expense.items.some(item => item.members.includes(memberId)))).length;
  const paymentCount = trip.payments.filter(payment => payment.from === memberId || payment.to === memberId).length;
  const metadata = { currency: trip.currency, expenseCount, paymentCount };
  try {
    if (index < 0) throw new Error('This traveller is no longer in the holiday');
    let costShare = 0;
    let paidUpfront = 0;
    let paymentsSent = 0;
    let paymentsReceived = 0;
    for (const expense of trip.expenses) {
      costShare = addAmount(costShare, expenseShares(expense, trip.members, trip.currency)[index]);
      if (expense.payer === memberId) paidUpfront = addAmount(paidUpfront, expenseTotal(expense, trip.currency));
    }
    for (const payment of trip.payments) {
      const invalid = paymentError(payment, trip.members, trip.currency);
      if (invalid) throw new Error(invalid);
      if (payment.from === memberId) paymentsSent = addAmount(paymentsSent, payment.amount);
      if (payment.to === memberId) paymentsReceived = addAmount(paymentsReceived, payment.amount);
    }
    const netBalance = addAmount(addAmount(addAmount(paidUpfront, -costShare), paymentsSent), -paymentsReceived);
    return { available: true, ...metadata, costShare, paidUpfront, paymentsSent, paymentsReceived, netBalance };
  } catch (error) {
    return { available: false, ...metadata, message: error instanceof Error ? error.message : 'Review the holiday’s recorded amounts before relying on this balance' };
  }
}

export function settlements(trip: Trip): { from: string; to: string; amount: number }[] {
  const balance = balances(trip);
  const debt = trip.members.map((member, index) => ({ id: member.id, amount: -balance[index] })).filter(value => value.amount > 0);
  const credit = trip.members.map((member, index) => ({ id: member.id, amount: balance[index] })).filter(value => value.amount > 0);
  const byId = (left: { id: string }, right: { id: string }) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
  debt.sort(byId);
  credit.sort(byId);
  const output: { from: string; to: string; amount: number }[] = [];
  // Matching equal and opposite balances first avoids splitting a couple's
  // existing debt across unrelated people. This is an improvement, not a claim
  // that greedy settlement minimises transfers for every possible ledger.
  for (const debtor of debt) {
    const creditor = credit.find(value => value.amount === debtor.amount);
    if (!creditor) continue;
    output.push({ from: debtor.id, to: creditor.id, amount: debtor.amount });
    debtor.amount = 0;
    creditor.amount = 0;
  }
  const byAmount = (left: { id: string; amount: number }, right: { id: string; amount: number }) => right.amount - left.amount || byId(left, right);
  while (true) {
    debt.sort(byAmount);
    credit.sort(byAmount);
    const debtor = debt[0];
    const creditor = credit[0];
    if (!debtor?.amount || !creditor?.amount) break;
    const amount = Math.min(debtor.amount, creditor.amount);
    output.push({ from: debtor.id, to: creditor.id, amount });
    debtor.amount -= amount;
    creditor.amount -= amount;
  }
  return output;
}
