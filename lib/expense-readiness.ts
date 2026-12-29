import { currencyQuantum, expenseSchema, expenseShares, shares, EXACT_FX_RULE, prepareCalculationRules, type Expense, type Draft, itemSplitError, receiptSplitError, total, type ReceiptMessage, type Trip } from './model';
import type { ReceiptEditor } from './receipt-processing';
import { reviewedFinancialFormat } from './financial-format';
import { offerContainmentError } from './offer-containment';
import { acknowledgeReceiptReview, carryReviewAcknowledgements, RECEIPT_ADJUSTMENT_REVIEW_ERROR, RECEIPT_DIFFERENCE_ERROR, reconcileReceiptScan, receiptScanSaveError } from './receipt-scan';

/** Stable element IDs the save checklist can move focus to. */
export const EXPENSE_TARGETS = {
  title: 'expense-name-field',
  details: 'expense-purchase-details',
  currency: 'expense-currency-field',
  review: 'expense-receipt-review',
  difference: 'expense-receipt-difference',
  items: 'expense-items',
  split: 'expense-split-method',
  fx: 'expense-fx-panel',
  amount: 'expense-quick-amount',
  capture: 'expense-receipt-capture',
  conflict: 'expense-conflict-review',
  shared: 'expense-quick-shared',
  splitStep: 'expense-split-step',
  summary: 'expense-check-summary',
  adjustment: 'expense-adjustment-draft',
  discounts: 'expense-discounts',
} as const;

/** The element that holds one receipt line's controls. */
export const expenseItemTarget = (itemId: string) => `expense-item-${itemId}`;

/**
 * `target` is the element to scroll to; `focus` optionally selects the
 * control inside it that fixes the problem (otherwise its first control).
 */
export type SaveBlocker = { key: string; message: string; target?: string; focus?: string };

export function unassignedItemIds(entry: Pick<ReceiptEditor, 'items' | 'percentages'>): string[] {
  return entry.percentages === undefined ? entry.items.filter(item => !item.members.length).map(item => item.id) : [];
}

/**
 * Share every unassigned item equally between the chosen travellers. This is
 * an explicit human choice: assigned items and their existing splits stay as
 * they are, and printed quantities remain evidence on the item.
 */
export function assignUnassignedItems(entry: ReceiptEditor, memberIds: string[]): ReceiptEditor {
  const ids = [...new Set(memberIds)];
  if (!ids.length || entry.percentages !== undefined || !entry.items.some(item => !item.members.length)) return entry;
  const items = entry.items.map(item => item.members.length ? item : { ...item, members: ids, percentages: undefined, units: undefined });
  return carryReviewAcknowledgements(entry, { ...entry, items });
}

const plural = (count: number, one: string, many = one + 's') => `${count} ${count === 1 ? one : many}`;

/**
 * The shared posting gate, in the order a person can fix each problem.
 * Confirmation is projected here for readiness, and created only on submit.
 */
export type ExpenseSaveState = {
  uploading?: boolean; processing?: boolean; conflict?: boolean; offline?: boolean; fxLookupPending?: boolean;
  pendingAdjustment?: 'discount' | 'charge';
  /** The saved version of this entry, so an unchanged historical offer is not blocked (package 1.6). */
  previous?: { items: ReceiptEditor['items']; adjustments?: ReceiptEditor['adjustments']; currency?: string | null };
  /** Amounts typed above the limit; the stored value is the earlier one and must not be saved. */
  amountLimits?: { message: string; target: string; focus?: string }[];
};

export function expenseSaveBlockers(entry: ReceiptEditor, trip: Pick<Trip, 'currency'> & Partial<Pick<Trip, 'members'>>, state: ExpenseSaveState = {}): SaveBlocker[] {
  const blockers: SaveBlocker[] = [];
  const add = (key: string, message: string, target?: string, focus?: string) => blockers.push({ key, message, ...(target ? { target } : {}), ...(focus ? { focus } : {}) });
  const firstItem = (match: (item: ReceiptEditor['items'][number]) => boolean) => {
    const item = entry.items.find(match);
    return item ? expenseItemTarget(item.id) : EXPENSE_TARGETS.items;
  };
  if (state.processing) add('processing', 'Reading the receipt…', EXPENSE_TARGETS.review);
  else if (state.uploading) add('uploading', 'Uploading photo…', EXPENSE_TARGETS.capture);
  if (state.conflict) add('conflict', 'Resolve the edit conflict above', EXPENSE_TARGETS.conflict);
  if (state.offline) add('offline', 'You’re offline. Reconnect to save');
  // The proposal will supply these values; wait for it before requesting edits.
  if (state.processing || state.uploading) return blockers;
  if (state.pendingAdjustment) add('adjustment', state.pendingAdjustment === 'discount'
    ? 'Apply or cancel the discount before saving'
    : 'Apply or cancel the charge before saving', EXPENSE_TARGETS.adjustment, '[data-apply-adjustment]:not(:disabled)');
  const containment = offerContainmentError(entry, state.previous);
  if (containment) add('offer-containment', containment, EXPENSE_TARGETS.discounts, '[aria-label^="Edit "]');
  state.amountLimits?.forEach((problem, index) => add(`amount-limit-${index}`, problem.message, problem.target, problem.focus));
  if (entry.bankAmount !== undefined && entry.currency === trip.currency) {
    add('bank-currency', 'Remove the conversion bank charge for an expense in the holiday currency', EXPENSE_TARGETS.fx);
  }
  if (!entry.title.trim()) add('title', 'Add an expense name', EXPENSE_TARGETS.title);
  if (!entry.currency) add('currency', 'Choose the receipt currency', EXPENSE_TARGETS.currency);
  const unreadable = entry.items.filter(item => item.amount === null).length;
  if (unreadable) add('prices', `Enter ${plural(unreadable, 'unreadable price')}`, firstItem(item => item.amount === null), '.moneyinput input');
  const unnamed = entry.items.filter(item => !item.name.trim()).length;
  // The receipt-original name is the required one; a translation is optional.
  if (unnamed) add('names', `Name ${plural(unnamed, 'item')}`, firstItem(item => !item.name.trim()), 'input[required]');
  const scan = entry.receiptScan && reconcileReceiptScan(entry);
  if (scan && entry.currency && scan.warnings.some(warning => !warning.resolved && warning.code === 'currency-mismatch')) {
    add('scan-currency', 'Match the currency to the printed currency', EXPENSE_TARGETS.currency);
  }
  const unassigned = unassignedItemIds(entry).length;
  if (unassigned) add('unassigned', `Choose who shares ${plural(unassigned, 'item')}`, firstItem(item => !item.members.length), '.share-split button[aria-pressed]');
  const splitError = receiptSplitError(entry);
  if (splitError) add('receipt-split', splitError, EXPENSE_TARGETS.split, '.share-split input[aria-invalid="true"], .share-split button[aria-pressed="true"]');
  else if (entry.percentages === undefined) {
    const index = entry.items.findIndex(item => item.members.length && itemSplitError(item));
    if (index >= 0) add('item-split', `Finish the split for item ${index + 1}`, expenseItemTarget(entry.items[index].id), '.share-split input[aria-invalid="true"], .share-split button[aria-pressed="true"]');
  }
  if (entry.currency && entry.currency !== trip.currency) {
    if (entry.bankAmount !== undefined && entry.bankAmount <= 0) add('bank', 'Enter the amount your bank charged', EXPENSE_TARGETS.fx, '#expense-bank-amount');
    else if (entry.bankAmount !== undefined && entry.bankAmount % currencyQuantum(trip.currency) && (!state.previous
      || !('bankAmount' in state.previous) || state.previous.bankAmount !== entry.bankAmount)) {
      add('bank-unit', `${trip.currency} bank charges must be whole currency units`, EXPENSE_TARGETS.fx, '#expense-bank-amount');
    }
    else if (!entry.bankAmount && !entry.fx?.rate) add('fx', state.fxLookupPending ? 'Finding an exchange rate…' : 'Add an exchange rate or the bank charge', EXPENSE_TARGETS.fx);
  }
  if (!unreadable && entry.items.length && total(entry) <= 0) add('total', 'The total must be more than zero', EXPENSE_TARGETS.items);
  if (!entry.items.length) add('items', 'Add at least one item', EXPENSE_TARGETS.items);
  if (!blockers.length) {
    const scanError = receiptScanSaveError(acknowledgeReceiptReview(entry), { allowAcknowledgement: true });
    if (scanError === RECEIPT_ADJUSTMENT_REVIEW_ERROR)
      add('scan', scanError, 'expense-receipt-review-points', '#expense-receipt-confirmation');
    else if (scanError) add('scan', scanError, scanError === RECEIPT_DIFFERENCE_ERROR ? EXPENSE_TARGETS.difference : EXPENSE_TARGETS.review);
  }
  if (!blockers.length && !expenseSchema.safeParse(entry).success) add('values', 'Complete the purchase details and valid amounts before saving', EXPENSE_TARGETS.details);
  if (!blockers.length && trip.members && entry.adjustments?.some(value => value.memberSplit)
    && !(reviewedFinancialFormat && (!state.previous || !('id' in state.previous) || 'status' in state.previous))) {
    try {
      const previous = state.previous && 'id' in state.previous ? state.previous as Expense | Draft : undefined;
      const proposed = prepareCalculationRules({ ...entry, status: 'review' as const }, trip.members, trip.currency, { previous });
      if (proposed.adjustmentAllocation === EXACT_FX_RULE) expenseShares(proposed, trip.members, trip.currency);
      else shares(proposed, trip.members);
    } catch (error) {
      add('adjustment-shares', error instanceof Error ? error.message : 'Check the adjustment splits.', EXPENSE_TARGETS.discounts, '.adjustment-row button');
    }
  }
  return blockers;
}

/**
 * Whether the receipt conversation holds a real discussion: a traveller has
 * written about the receipt (an upload note or a question), so they see the
 * reply to it. A scan adds a summary every time; on its own that is routine.
 * Item discussions are shown with their items.
 */
export function hasReceiptDiscussion(messages: ReceiptMessage[] = []): boolean {
  return messages.some(message => message.role === 'user' && !message.itemId);
}

/**
 * The single-amount layout shows one amount and one sharing control instead
 * of item rows. A manual line takes the expense name, so its name is never a
 * separate correction; a receipt line keeps its own name field beside the
 * amount, so that blocker still leads there.
 */
export function visibleExpenseBlockers(blockers: SaveBlocker[], quickMode: boolean | 'manual' | 'receipt'): SaveBlocker[] {
  if (!quickMode) return blockers;
  return blockers.flatMap(blocker => blocker.key === 'names' && quickMode !== 'receipt' ? []
    : blocker.key === 'total' || blocker.key === 'items' ? [{ ...blocker, message: 'Enter the amount', target: EXPENSE_TARGETS.amount, focus: undefined }]
    : blocker.key === 'prices' ? [{ ...blocker, target: EXPENSE_TARGETS.amount, focus: undefined }]
    : blocker.key === 'unassigned' || blocker.key === 'item-split' ? [{ ...blocker, target: EXPENSE_TARGETS.shared, focus: blocker.key === 'item-split' ? blocker.focus : undefined }]
    : [blocker]);
}
