import { applyAdjustments, type Adjustment } from './adjustments';
import { equalSavedValue } from './client-ledger';
import type { Draft, DraftItem, Expense, Trip } from './model';
import { defaultParticipantIds, defaultSplit, knownPurchaseDate } from './default-split';

export type ReceiptEditor = Omit<Expense, 'items' | 'currency'> & { items: DraftItem[]; currency: Draft['currency']; draftId?: string; expenseId?: string };
export type InitialReceiptReview = {
  accountId: string;
  tripId: string;
  editorId: string;
  draftId: string;
  receiptId: string;
  financial: ReturnType<typeof receiptEditableValue>;
  pendingFinancial?: ReturnType<typeof receiptEditableValue>;
};

// Compare what the traveller can edit, independently of conversation, memory
// and draft bookkeeping. Cosmetic icon choices are merged separately so they
// do not prevent initial itemisation. An incoming proposal must not erase them.
// Discount and charge records are money the person can edit (R04): an edit
// to them alone must stop an automatic fill and lose a late-proposal race.
// No records and an empty list are the same work.
export function receiptEditableValue(entry: ReceiptEditor) {
  const { title, date, time, timezone, currency, payer, items, tax, tip, discount, percentages, equalReceiptSplit, splitMembers, fx, bankAmount, receiptScan, fieldSources, receiptLanguage, detectedLanguage, location, locationHint } = entry;
  const adjustments = entry.adjustments?.length ? entry.adjustments : undefined;
  return { title, date, time, timezone, currency, payer, items, tax, tip, discount, adjustments, percentages, equalReceiptSplit, splitMembers, fx, bankAmount, receiptScan, fieldSources, receiptLanguage, detectedLanguage, location, locationHint };
}

export function isBlankReceipt(entry: ReceiptEditor) {
  return !entry.expenseId && !entry.title.trim() && !entry.tax && !entry.tip && !entry.discount && !entry.adjustments?.length
    && entry.percentages === undefined && entry.fx === undefined && entry.bankAmount === undefined
    && entry.items.every(item => !item.name.trim() && !Object.values(item.translations ?? {}).some(value=>value?.text.trim()) && !item.amount && item.quantity === undefined && item.units === undefined && item.percentages === undefined);
}

export function matchingReceiptProposal(trip: Trip, editor: ReceiptEditor) {
  if (!editor.draftId) return null;
  return trip.drafts.find(draft => draft.id === editor.draftId && draft.status === 'review'
    && draft.receiptId === editor.receiptId && draft.expenseId === editor.expenseId) || null;
}

/**
 * Descriptive details a person may type before or while a receipt is read
 * (F-07). They stay theirs: receiptProposalEditor keeps every user-sourced
 * value, so typing them does not stop the receipt filling in.
 */
const PERSONAL_DETAILS = ['title', 'date', 'time', 'timezone', 'payer', 'location'] as const;
function withoutPersonalDetails(value: ReturnType<typeof receiptEditableValue>, editor: ReceiptEditor) {
  const typed = PERSONAL_DETAILS.filter(field => editor.fieldSources?.[field] === 'user');
  if (!typed.length) return value;
  const sources = { ...value.fieldSources };
  for (const field of typed) delete sources[field];
  return { ...value, ...Object.fromEntries(typed.map(field => [field, undefined])), fieldSources: Object.keys(sources).length ? sources : undefined };
}

/** A new expense's first line follows a typed name; that copy is not receipt content. */
export function withoutTypedName<T extends ReceiptEditor>(entry: T): T {
  if (entry.fieldSources?.title !== 'user') return entry;
  return { ...entry, title: '', items: entry.items.map((item, index) => {
    if (index || item.name !== entry.title || item.fieldSources?.name !== 'user') return item;
    const sources = { ...item.fieldSources }; delete sources.name;
    const { fieldSources: dropped, ...rest } = item; void dropped;
    return { ...rest, name: '', ...(Object.keys(sources).length ? { fieldSources: sources } : {}) };
  }) };
}

/** A receipt is still blank when the only changes are personal details typed before the photo (F-07). */
export function isBlankApartFromPersonalDetails(entry: ReceiptEditor, blank?: ReturnType<typeof receiptEditableValue>) {
  const plain = withoutTypedName(entry);
  return isBlankReceipt(plain) && (!blank || equalSavedValue(withoutPersonalDetails(blank, entry), withoutPersonalDetails(receiptEditableValue(plain), entry)));
}

export function isUnchangedInitialReceipt(initial: InitialReceiptReview | null, accountId: string, trip: Trip, editor: ReceiptEditor, draft: Draft) {
  return !!initial && initial.accountId === accountId && initial.tripId === trip.id
    && initial.editorId === editor.id && initial.draftId === draft.id && initial.receiptId === draft.receiptId
    && editor.draftId === draft.id && editor.receiptId === draft.receiptId
    && !editor.expenseId && !draft.expenseId && !trip.expenses.some(expense => expense.id === editor.id)
    && equalSavedValue(withoutPersonalDetails(initial.financial, editor), withoutPersonalDetails(receiptEditableValue(editor), editor));
}

export function mayFillInitialReceipt(initial: InitialReceiptReview | null, accountId: string, trip: Trip, editor: ReceiptEditor, draft: Draft) {
  return draft.items.length > 0 && isUnchangedInitialReceipt(initial, accountId, trip, editor, draft);
}

export function receiptProposalEditor(editor: ReceiptEditor, draft: Draft, trip?: Pick<Trip, 'members'>): ReceiptEditor {
  const next = { ...editor, ...draft, equalReceiptSplit: draft.equalReceiptSplit, id: editor.id, draftId: draft.id, expenseId: draft.expenseId,
    icon: editor.icon, suggestedIcon: draft.suggestedIcon, receiptLanguage: editor.receiptLanguage, languageViewId: editor.languageViewId || editor.expenseId || editor.id,
    date: draft.date || editor.date, time: draft.time || editor.time, timezone: draft.timezone || editor.timezone };
  // A proposal may replace defaults, but user-confirmed purchase details stay
  // authoritative even when a later external client carries older metadata.
  for (const field of ['title', 'currency', 'date', 'time', 'timezone', 'payer', 'tax', 'tip', 'discount', 'location'] as const) {
    if (editor.fieldSources?.[field] !== 'user') continue;
    Object.assign(next, { [field]: editor[field], fieldSources: { ...next.fieldSources, [field]: 'user' } });
  }
  if (next.currency !== editor.currency) { next.fx = undefined; next.bankAmount = undefined; }
  if (draft.expenseId) return next;
  // A fresh scan can establish a purchase date different from the editor's
  // placeholder. Use the confirmed selection or the roster for that date.
  const ids = next.splitMembers ?? (trip && defaultParticipantIds(trip, knownPurchaseDate(next)));
  return ids ? defaultSplit(next, ids, true) : next;
}

export function receiptEditorTotal(entry: Pick<ReceiptEditor, 'items' | 'tax' | 'tip' | 'discount'> & { adjustments?: Adjustment[]; currency?: ReceiptEditor['currency'] }): number | null {
  if (entry.items.some(item => item.amount === null || !Number.isSafeInteger(item.amount))) return null;
  const adjusted = applyAdjustments(entry.items, entry.adjustments, entry.currency);
  if (adjusted.errors.length && entry.adjustments?.some(row => row.confirmedUses)) return null;
  const amount = adjusted.net.reduce<number>((sum, value) => sum + value!, 0) + adjusted.receiptDelta + entry.tax + entry.tip - entry.discount;
  return Number.isSafeInteger(amount) ? amount : null;
}

export function userReceiptField<T extends ReceiptEditor>(entry: T, field: keyof NonNullable<T['fieldSources']>, value: unknown): T {
  return { ...entry, [field]: value, fieldSources: { ...entry.fieldSources, [field]: 'user' } };
}
