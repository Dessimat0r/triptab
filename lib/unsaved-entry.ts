import { z } from 'zod';
import { adjustmentSchema } from './adjustments';
import { equalSavedValue } from './client-ledger';
import { expenseIconSchema } from './expense-icons';
import { CURRENCIES, MAX_AMOUNT, draftUnitsSchema, type Currency, type Expense, type Trip } from './model';
import type { ReceiptEditor } from './receipt-processing';

/**
 * Recovery of an unsaved manual expense after the app was closed or killed
 * (F-18). Stored per account and trip in this browser only; reading or
 * writing never throws, and a saved entry is never resumed as a second copy.
 */
const PREFIX = 'triptab:unsaved-entry:v1:';
/**
 * `amountDrafts` holds amount text that is above the limit, keyed by field. It
 * exists only so recovery can show what was typed instead of the earlier valid
 * number; it is never part of the entry, the ledger or the offline queue.
 */
export type AmountDrafts = Record<string, string>;
type Stored<T> = { savedAt: string; entry: T; amountDrafts?: AmountDrafts; ownership: UnsavedEntryOwnership };
export type UnsavedEntryOwnership = {
  accountId: string;
  tripId: string;
  entryId: string;
  revision: string | null;
  lost?: boolean;
};
// Bounds cover every field an editor can hold (200 items of up to 105-character keys, plus tax, tip, discount and bank charge).
// A longer pasted text is kept as its first 400 characters, never dropped: the field stays unresolved and Save stays refused.
const DRAFT_KEY_MAX = 120, DRAFT_TEXT_MAX = 400, DRAFT_FIELDS_MAX = 210;
export function cleanAmountDrafts(value: unknown): AmountDrafts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([field, text]) => field.length <= DRAFT_KEY_MAX && typeof text === 'string')
    .map(([field, text]) => [field, (text as string).slice(0, DRAFT_TEXT_MAX)]).slice(0, DRAFT_FIELDS_MAX)) as AmountDrafts;
}
const key = (accountId: string, tripId: string) => `${PREFIX}${accountId}:${tripId}`;

function parseUnsavedEntry<T extends { id: string }>(raw: string | null, accountId: string, tripId: string): Stored<T> | null {
  if (raw === null) return null;
  const value = JSON.parse(raw) as {
    savedAt?: unknown; entry?: T; amountDrafts?: unknown; generation?: unknown; accountId?: unknown; tripId?: unknown;
  } | null;
  if (!value || typeof value.savedAt !== 'string' || !Number.isFinite(Date.parse(value.savedAt))
    || typeof value.entry?.id !== 'string' || !value.entry.id) return null;
  if (value.generation !== undefined && (typeof value.generation !== 'string' || !value.generation
    || value.accountId !== accountId || value.tripId !== tripId)) return null;
  // A legacy draft has no generation. The exact stored bytes identify the
  // version adopted by this editor until its first versioned write.
  const revision = value.generation === undefined ? `legacy:${raw}` : `generation:${value.generation}`;
  const amountDrafts = cleanAmountDrafts(value.amountDrafts);
  return { savedAt: value.savedAt, entry: value.entry, ownership: { accountId, tripId, entryId: value.entry.id, revision },
    ...(Object.keys(amountDrafts).length ? { amountDrafts } : {}) };
}
export function readUnsavedEntry<T extends { id: string }>(storage: Storage | undefined, accountId?: string, tripId?: string): Stored<T> | null {
  if (!storage || !accountId || !tripId) return null;
  try { return parseUnsavedEntry<T>(storage.getItem(key(accountId, tripId)), accountId, tripId); }
  catch { return null; }
}

// A storage event cannot make localStorage compare-and-set atomic. Hold an
// exclusive Web Lock on the slot through the comparison and every mutation,
// including quota cleanup. If locking is unavailable, keep storage read-only.
async function changeUnsavedEntry(storage: Storage | undefined, owner: UnsavedEntryOwnership,
  isCurrent: () => boolean, change: (storage: Storage, slot: string, raw: string | null) => boolean): Promise<boolean> {
  const { accountId, tripId, entryId } = owner;
  if (!storage || !accountId || !tripId || !entryId || !globalThis.navigator?.locks) return false;
  const slot = key(accountId, tripId);
  try {
    return await navigator.locks.request(slot, () => {
      if (!isCurrent() || owner.lost) return false;
      try {
        const raw = storage.getItem(slot);
        const stored = parseUnsavedEntry(raw, accountId, tripId);
        if (raw === null ? owner.revision !== null
          : !stored || stored.ownership.revision !== owner.revision || stored.entry.id !== entryId) {
          owner.lost = true;
          return false;
        }
        return change(storage, slot, raw);
      } catch { return false; }
    });
  } catch { return false; }
}
export function writeUnsavedEntry<T extends { id: string }>(storage: Storage | undefined, owner: UnsavedEntryOwnership, entry: T,
  { amountDrafts = {}, now, isCurrent = () => true }: { amountDrafts?: AmountDrafts; now?: Date; isCurrent?: () => boolean } = {}) {
  if (entry.id !== owner.entryId) return Promise.resolve(false);
  return changeUnsavedEntry(storage, owner, isCurrent, (storage, slot, raw) => {
    const generation = crypto.randomUUID();
    const drafts = cleanAmountDrafts(amountDrafts);
    try {
      storage.setItem(slot, JSON.stringify({ generation, accountId: owner.accountId, tripId: owner.tripId,
        savedAt: (now ?? new Date()).toISOString(), entry, ...(Object.keys(drafts).length ? { amountDrafts: drafts } : {}) }));
      owner.revision = `generation:${generation}`;
      return true;
    } catch {
      // The previous valid amount must not stand in for an unstored
      // unresolved amount. Remove only this editor's exact previous version.
      if (Object.keys(drafts).length && raw !== null && storage.getItem(slot) === raw) {
        storage.removeItem(slot);
        owner.revision = null;
      }
      return false;
    }
  });
}
export function clearUnsavedEntry(storage: Storage | undefined, owner: UnsavedEntryOwnership, isCurrent = () => true) {
  if (owner.revision === null) return Promise.resolve(false);
  return changeUnsavedEntry(storage, owner, isCurrent, (storage, slot) => {
    storage.removeItem(slot);
    owner.lost = true;
    return true;
  });
}
export function isUnsavedEntryStorageKey(key: string) {
  return key.startsWith(PREFIX);
}

// TT-07 (manual saved expense slice). Keep only the explicit editable values
// and a projected baseline, never account data, scans, attachments or raw
// receipt payloads. This is local recovery, not a second financial ledger.
const EDIT_PREFIX = 'triptab:expense-edit:v1:';
const EDIT_TTL = 7 * 24 * 60 * 60 * 1000;
const EDIT_LIMIT = 256 * 1024;
const part = encodeURIComponent;
const accountPrefix = (accountId: string) => EDIT_PREFIX + part(accountId) + ':';
const logoutEpochKey = (accountId: string) => 'triptab:expense-edit-logout:v1:' + part(accountId);
export function savedExpenseLogoutEpoch(storage: Storage | undefined, accountId: string): string {
  try { return storage?.getItem(logoutEpochKey(accountId)) ?? ''; } catch { return ''; }
}
export type SavedExpenseDraftSession = { accountId: string; logoutEpoch: string };

/** Bind on authentication or account change, never when an editor opens or the same profile refreshes. */
export function bindSavedExpenseDraftSession(storage: Storage | undefined,
  active: SavedExpenseDraftSession | null, accountId: string): SavedExpenseDraftSession {
  return active?.accountId === accountId ? active : { accountId, logoutEpoch: savedExpenseLogoutEpoch(storage, accountId) };
}
export function savedExpenseDraftSessionIsCurrent(storage: Storage | undefined,
  active: SavedExpenseDraftSession | null, accountId: string): boolean {
  return active?.accountId === accountId && active.logoutEpoch === savedExpenseLogoutEpoch(storage, accountId);
}
const tripPrefix = (accountId: string, tripId: string) => accountPrefix(accountId) + part(tripId) + ':';
const editKey = (accountId: string, tripId: string, expenseId: string) => tripPrefix(accountId, tripId) + part(expenseId);

const id = z.string().min(1).max(100);
const amount = z.number().int().min(0).max(MAX_AMOUNT);
const shares = z.record(id, z.number().finite().min(0).max(100)).optional();
const itemEdit = z.object({
  id, name: z.string().max(200), amount: amount.nullable(), members: z.array(id).max(50),
  splitMode: z.enum(['default', 'custom']).optional(), percentages: shares,
  units: draftUnitsSchema.optional(),
  quantity: z.object({ total: z.number().finite().positive(), label: z.string().max(40).optional() }).optional(),
});
const expenseEdit = z.object({
  id, title: z.string().max(200), date: z.string().max(10), time: z.string().max(5), timezone: z.string().max(100),
  currency: z.enum(CURRENCIES.map(value => value.code) as [Currency, ...Currency[]]).nullable(),
  payer: id, items: z.array(itemEdit).max(200), tax: amount, tip: amount, discount: amount,
  icon: expenseIconSchema.optional(), splitMembers: z.array(id).max(50).optional(),
  percentages: shares, fx: z.object({ rate: z.number().finite().positive(), asOf: z.string().max(10), source: z.enum(['manual', 'reference']) }).optional(),
  bankAmount: amount.optional(), adjustments: z.array(adjustmentSchema).max(40).optional(),
});
type ExpenseEdit = z.infer<typeof expenseEdit>;
const storedEdit = z.object({
  accountId: z.string().min(1).max(512), tripId: id, expenseId: id, savedAt: z.string().datetime(),
  generation: z.string().uuid(), revision: z.number().int().nonnegative(), base: expenseEdit, changes: expenseEdit,
  amountDrafts: z.record(z.string().max(DRAFT_KEY_MAX), z.string().max(DRAFT_TEXT_MAX)).optional(),
});
export type SavedExpenseEdit = z.infer<typeof storedEdit>;
export type SavedExpenseEditOwnership = Pick<SavedExpenseEdit, 'accountId' | 'tripId' | 'expenseId' | 'generation'>;

export function supportsSavedExpenseEdit(entry: Expense | ReceiptEditor): boolean {
  return !('draftId' in entry && entry.draftId) && !entry.receiptId && !entry.sourceDraftId && !entry.receiptScan
    && entry.source !== 'ai' && !Object.values(entry.fieldSources || {}).some(source => source === 'receipt' || source === 'ai')
    && !entry.items.some(item => item.scanSource || Object.values(item.fieldSources || {}).some(source => source === 'receipt' || source === 'ai'))
    && !entry.adjustments?.some(adjustment => adjustment.source === 'receipt' || adjustment.sourceLineIndex !== undefined);
}

function forKeys<T>(schema: z.ZodRawShape, projection: T) {
  return Object.fromEntries(Object.keys(schema).map(field => [field, (projection as Record<string, unknown>)[field]]));
}

/** Rehydrate from trusted, freshly loaded server metadata plus only projected fields. */
export function applySavedExpenseEdit(latest: Expense, projection: ExpenseEdit): ReceiptEditor {
  const currentItems = new Map(latest.items.map(item => [item.id, item]));
  return {
    ...latest, ...forKeys(expenseEdit.shape, projection), currency: projection.currency,
    items: projection.items.map(item => ({
      ...currentItems.get(item.id), ...forKeys(itemEdit.shape, item), ...item,
    })),
    expenseId: latest.id,
  };
}

export function readSavedExpenseEdit(storage: Storage | undefined, accountId: string, tripId: string, expenseId: string,
  now = Date.now()): SavedExpenseEdit | null {
  const key = editKey(accountId, tripId, expenseId);
  try {
    const raw = storage?.getItem(key);
    if (!raw) return null;
    const parsed = raw.length <= EDIT_LIMIT ? storedEdit.safeParse(JSON.parse(raw)) : null;
    if (parsed?.success) {
      const value = parsed.data, age = now - Date.parse(value.savedAt);
      if (age >= 0 && age < EDIT_TTL && value.accountId === accountId && value.tripId === tripId
        && value.expenseId === expenseId && value.base.id === expenseId && value.changes.id === expenseId) return value;
    }
    storage?.removeItem(key);
  } catch { try { storage?.removeItem(key); } catch { /* Private mode or corrupt storage. */ } }
  return null;
}
export function writeSavedExpenseEdit(storage: Storage | undefined, accountId: string, tripId: string,
  original: Expense, edited: ReceiptEditor, revision: number, now = new Date(), expectedGeneration?: string, amountDrafts: AmountDrafts = {}): SavedExpenseEditOwnership | null {
  if (!storage || edited.id !== original.id || !supportsSavedExpenseEdit(original) || !supportsSavedExpenseEdit(edited)) return null;
  const key = editKey(accountId, tripId, original.id);
  try {
    const current = readSavedExpenseEdit(storage, accountId, tripId, original.id, now.getTime());
    // A clean original editor did not adopt a pending draft. An old editor
    // must not overwrite a generation written by another tab.
    if (current?.generation !== expectedGeneration) return null;
    const ownership = { accountId, tripId, expenseId: original.id, generation: crypto.randomUUID() };
    const drafts = Object.keys(amountDrafts).length ? cleanAmountDrafts(amountDrafts) : undefined;
    const parsed = storedEdit.safeParse({ ...ownership, revision, savedAt: now.toISOString(), base: original, changes: edited, ...(drafts ? { amountDrafts: drafts } : {}) });
    if (!parsed.success || (!drafts && equalSavedValue(parsed.data.base, parsed.data.changes))) return null;
    if (current && equalSavedValue(current.base, parsed.data.base) && equalSavedValue(current.changes, parsed.data.changes)
      && JSON.stringify(current.amountDrafts ?? {}) === JSON.stringify(drafts ?? {})) {
      return { ...ownership, generation: current.generation };
    }
    const raw = JSON.stringify(parsed.data);
    if (raw.length > EDIT_LIMIT) return null;
    storage.setItem(key, raw);
    return ownership;
  } catch { return null; }
}

/** Only discard a reverted edit if this editor still owns the stored write. */
export function clearRevertedSavedExpenseEdit(storage: Storage | undefined, accountId: string, tripId: string,
  original: Expense, edited: ReceiptEditor, generation: string, amountDrafts: AmountDrafts = {}): boolean {
  if (Object.keys(amountDrafts).length) return false;
  if (!supportsSavedExpenseEdit(original) || !supportsSavedExpenseEdit(edited)) return false;
  const base = expenseEdit.safeParse(original), changes = expenseEdit.safeParse(edited);
  if (!base.success || !changes.success || !equalSavedValue(base.data, changes.data)) return false;
  clearSavedExpenseEditIfCurrent(storage, { accountId, tripId, expenseId: original.id, generation });
  return true;
}

export function savedExpenseStillNeedsRecovery(draft: SavedExpenseEdit, latest: Expense) {
  const current = expenseEdit.safeParse(latest);
  return latest.id === draft.expenseId && supportsSavedExpenseEdit(latest)
    && current.success && (!equalSavedValue(current.data, draft.changes) || Object.keys(draft.amountDrafts ?? {}).length > 0);
}

/** Only the generation displayed, adopted or committed by this editor can be removed. */
export function clearSavedExpenseEditIfCurrent(storage: Storage | undefined, ownership: SavedExpenseEditOwnership): boolean {
  const { accountId, tripId, expenseId, generation } = ownership;
  const current = readSavedExpenseEdit(storage, accountId, tripId, expenseId);
  if (current?.generation !== generation) return false;
  try {
    storage?.removeItem(editKey(accountId, tripId, expenseId));
    return true;
  } catch { return false; }
}
function matchingStorageKeys(storage: Storage | undefined, prefix: string): string[] {
  if (!storage) return [];
  try {
    return Array.from({ length: storage.length }, (_, i) => storage.key(i))
      .filter((value): value is string => !!value?.startsWith(prefix));
  } catch { return []; }
}
export function savedExpenseEdits(storage: Storage | undefined, accountId: string, tripId: string) {
  const prefix = tripPrefix(accountId, tripId);
  return matchingStorageKeys(storage, prefix).flatMap(key => {
    try {
      const draft = readSavedExpenseEdit(storage, accountId, tripId, decodeURIComponent(key.slice(prefix.length)));
      return draft ? [draft] : [];
    } catch { return []; }
  }).sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}
/** Call only for a freshly accepted ledger with a matching server account header. */
export function purgeUnavailableExpenseEdits(storage: Storage | undefined, accountId: string, trips: readonly Trip[]) {
  const prefix = accountPrefix(accountId);
  for (const key of matchingStorageKeys(storage, prefix)) {
    try {
      const [tripId, expenseId] = key.slice(prefix.length).split(':').map(decodeURIComponent);
      const trip = trips.find(value => value.id === tripId);
      const expense = trip?.expenses.find(value => value.id === expenseId);
      if (!trip || !expense || !supportsSavedExpenseEdit(expense) || trip.drafts.some(draft => draft.expenseId === expenseId)) {
        storage?.removeItem(key);
        continue;
      }
      const draft = readSavedExpenseEdit(storage, accountId, tripId, expenseId);
      if (draft && !savedExpenseStillNeedsRecovery(draft, expense)) clearSavedExpenseEditIfCurrent(storage, draft);
    } catch { try { storage?.removeItem(key); } catch { /* Corrupt keys or unavailable storage. */ } }
  }
}
/** Called only on an explicit successful sign-out, not automatic session expiry. */
export function clearAccountSavedExpenseEdits(accountId: string) {
  try {
    const storage = window.localStorage;
    // Existing editors in other tabs were opened under the old epoch.
    try { storage.setItem(logoutEpochKey(accountId), crypto.randomUUID()); } catch { /* Still try to clear the drafts. */ }
    for (const key of matchingStorageKeys(storage, accountPrefix(accountId))) storage.removeItem(key);
  } catch { /* Browser storage may be unavailable. */ }
}
