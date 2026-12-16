import { z } from 'zod';
import { adjustmentSchema } from './adjustments';
import { equalSavedValue } from './client-ledger';
import { canonicalJson, sha256Hex } from './data-utils';
import { expenseIconSchema } from './expense-icons';
import { CURRENCIES, MAX_AMOUNT, draftUnitsSchema, type Currency, type Expense, type Trip } from './model';
import type { ReceiptEditor } from './receipt-processing';

/**
 * Recovery of an unsaved manual expense after the app was closed or killed
 * (F-18). Stored per account and trip in this browser only; reading or
 * writing never throws, and a saved entry is never resumed as a second copy.
 */
const LEGACY_PREFIX = 'triptab:unsaved-entry:v1:';
const PREFIX = 'triptab:unsaved-entry:v2:';
const CHECKPOINT_PREFIX = 'triptab:unsaved-entry:checkpoint:';
/**
 * `amountDrafts` holds amount text that is above the limit, keyed by field. It
 * exists only so recovery can show what was typed instead of the earlier valid
 * number; it is never part of the entry, the ledger or the offline queue.
 */
export type AmountDrafts = Record<string, string>;
export type UnsavedEntry<T> = { savedAt: string; entry: T; amountDrafts?: AmountDrafts; ownership: UnsavedEntryOwnership };
export type PendingUnsavedEntry<T> = UnsavedEntry<T> & { token: string };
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
const scopeKey = (accountId: string, tripId: string) => `${encodeURIComponent(accountId)}:${encodeURIComponent(tripId)}`;
const key = (accountId: string, tripId: string) => PREFIX + scopeKey(accountId, tripId);
const markerKey = (slot: string) => `${slot}:legacy`;
const checkpointKey = (accountId: string, tripId: string) => CHECKPOINT_PREFIX + scopeKey(accountId, tripId);

type RecordValue<T> = { savedAt: string; entry: T; amountDrafts?: AmountDrafts;
  generation?: string; accountId?: string; tripId?: string; migratedFrom?: string };
function readRecord<T extends { id: string }>(raw: string | null): RecordValue<T> | null {
  try {
    const value = JSON.parse(raw ?? 'null') as RecordValue<T> | null;
    return value && typeof value.savedAt === 'string' && Number.isFinite(Date.parse(value.savedAt))
      && typeof value.entry?.id === 'string' && value.entry.id ? value : null;
  } catch { return null; }
}
function recovered<T extends { id: string }>(value: RecordValue<T>, accountId: string, tripId: string, revision: string): UnsavedEntry<T> {
  const amountDrafts = cleanAmountDrafts(value.amountDrafts);
  return { savedAt: value.savedAt, entry: value.entry, ownership: { accountId, tripId, entryId: value.entry.id, revision },
    ...(Object.keys(amountDrafts).length ? { amountDrafts } : {}) };
}
function modernRecord<T extends { id: string }>(raw: string | null, accountId: string, tripId: string) {
  const value = readRecord<T>(raw);
  return value && typeof value.generation === 'string' && value.generation
    && value.accountId === accountId && value.tripId === tripId ? value : null;
}
export function readUnsavedEntry<T extends { id: string }>(storage: Storage | undefined, accountId?: string, tripId?: string): UnsavedEntry<T> | null {
  if (!storage || !accountId || !tripId) return null;
  try {
    const value = modernRecord<T>(storage.getItem(key(accountId, tripId)), accountId, tripId);
    return value ? recovered(value, accountId, tripId, `generation:${value.generation}`) : null;
  } catch { return null; }
}
async function readLegacyEntry<T extends { id: string }>(storage: Storage, accountId: string, tripId: string) {
  const legacyKey = `${LEGACY_PREFIX}${accountId}:${tripId}`;
  const raw = storage.getItem(legacyKey);
  if (raw === null) return null;
  const value = readRecord<T>(raw);
  if (!value || (value.generation !== undefined && (value.accountId !== accountId || value.tripId !== tripId))) return null;
  // Old bundles can refresh savedAt when their form is unchanged. Dismiss
  // the exact recoverable content so another timestamp does not restore it.
  const revision = `legacy:${await sha256Hex(canonicalJson([value.entry, cleanAmountDrafts(value.amountDrafts)]))}`;
  // Old bundles do not use our lock. Verify the snapshot after hashing. We
  // never write their storage key, so a later old write remains separate.
  return storage.getItem(legacyKey) === raw ? recovered(value, accountId, tripId, revision) : null;
}
export async function readUnsavedEntries<T extends { id: string }>(storage: Storage | undefined, accountId: string, tripId: string) {
  if (!storage || !accountId || !tripId) return [];
  const slot = key(accountId, tripId);
  try {
    const legacy = await readLegacyEntry<T>(storage, accountId, tripId);
    const current = modernRecord<T>(storage.getItem(slot), accountId, tripId);
    const protectedDraft = current ? recovered(current, accountId, tripId, `generation:${current.generation}`) : null;
    const hidden = legacy && (legacy.ownership.revision === storage.getItem(markerKey(slot)) || legacy.ownership.revision === current?.migratedFrom);
    return [...(protectedDraft ? [protectedDraft] : []), ...(legacy && !hidden ? [legacy] : [])];
  } catch { return []; }
}

export function canMutateUnsavedEntries(): boolean {
  return typeof globalThis.navigator?.locks?.request === 'function';
}
export function isLegacyUnsavedEntry(owner: UnsavedEntryOwnership) {
  return !!owner.revision?.startsWith('legacy:');
}
async function withDraftLock<T>(storage: Storage | undefined, owner: UnsavedEntryOwnership,
  isCurrent: () => boolean, change: (storage: Storage, slot: string) => T | Promise<T>): Promise<T | undefined> {
  if (!storage || !owner.accountId || !owner.tripId || !owner.entryId || !canMutateUnsavedEntries()) return;
  const slot = key(owner.accountId, owner.tripId);
  try {
    return await navigator.locks.request(slot, async () => {
      try { if (isCurrent() && !owner.lost) return await change(storage, slot); }
      catch { /* Unavailable storage leaves the editor open. */ }
    });
  } catch { /* No unlocked fallback. */ }
}
function matchesDraft(current: RecordValue<{ id: string }> | null, owner: UnsavedEntryOwnership, raw: string | null) {
  return raw === null ? owner.revision === null
    : !!current && owner.revision === `generation:${current.generation}` && owner.entryId === current.entry.id;
}
function persistDraft<T extends { id: string }>(storage: Storage, slot: string, owner: UnsavedEntryOwnership,
  entry: T, amountDrafts: AmountDrafts, now: Date, migratedFrom?: string) {
  const generation = crypto.randomUUID();
  storage.setItem(slot, JSON.stringify({ generation, accountId: owner.accountId, tripId: owner.tripId, entry,
    savedAt: now.toISOString(), ...(Object.keys(amountDrafts).length ? { amountDrafts } : {}), ...(migratedFrom ? { migratedFrom } : {}) }));
  owner.revision = `generation:${generation}`;
  owner.entryId = entry.id;
}
function removeProtectedDraft(storage: Storage, slot: string, current: RecordValue<{ id: string }> | null) {
  // Retain the fingerprint, even after removing a migrated draft, so the
  // old copy cannot be offered again. It contains no draft fields.
  if (current?.migratedFrom && !storage.getItem(markerKey(slot)))
    storage.setItem(markerKey(slot), current.migratedFrom);
  storage.removeItem(slot);
}

/** Adopt a legacy record on explicit Resume. An occupied protected slot stays intact. */
export async function adoptLegacyUnsavedEntry<T extends { id: string }>(storage: Storage | undefined, draft: UnsavedEntry<T>, isCurrent: () => boolean) {
  const owner = draft.ownership;
  return !!await withDraftLock(storage, owner, isCurrent, async (storage, slot) => {
    const legacy = await readLegacyEntry<T>(storage, owner.accountId, owner.tripId);
    if (!isCurrent() || legacy?.ownership.revision !== owner.revision || !legacy || storage.getItem(slot) !== null
      || storage.getItem(markerKey(slot)) === owner.revision) return false;
    const migratedFrom = owner.revision!;
    persistDraft(storage, slot, owner, legacy.entry, legacy.amountDrafts ?? {}, new Date(legacy.savedAt), migratedFrom);
    // The protected record itself carries this fingerprint if writing the
    // separate marker fails. Removal then retries preserving the marker.
    try { storage.setItem(markerKey(slot), migratedFrom); } catch { /* The draft is already protected. */ }
    return true;
  });
}
export async function writeUnsavedEntry<T extends { id: string }>(storage: Storage | undefined, owner: UnsavedEntryOwnership, entry: T,
  { amountDrafts = {}, now, isCurrent = () => true, rekey = false }: { amountDrafts?: AmountDrafts; now?: Date; isCurrent?: () => boolean; rekey?: boolean } = {}) {
  if ((!rekey && entry.id !== owner.entryId) || isLegacyUnsavedEntry(owner)) return false;
  return !!await withDraftLock(storage, owner, isCurrent, (storage, slot) => {
    const raw = storage.getItem(slot);
    const current = modernRecord(raw, owner.accountId, owner.tripId);
    if (!matchesDraft(current, owner, raw)) { owner.lost = true; return false; }
    const drafts = cleanAmountDrafts(amountDrafts);
    try {
      persistDraft(storage, slot, owner, entry, drafts, now ?? new Date(), current?.migratedFrom);
      return true;
    } catch {
      // Keep a previously valid amount from standing in for an unresolved
      // amount. The matching revision is still locked, including cleanup.
      if (Object.keys(drafts).length && raw !== null) {
        removeProtectedDraft(storage, slot, current);
        owner.revision = null;
      }
      return false;
    }
  });
}
export async function clearUnsavedEntry(storage: Storage | undefined, owner: UnsavedEntryOwnership, isCurrent = () => true) {
  if (owner.revision === null) return false;
  return !!await withDraftLock(storage, owner, isCurrent, async (storage, slot) => {
    if (isLegacyUnsavedEntry(owner)) {
      const legacy = await readLegacyEntry(storage, owner.accountId, owner.tripId);
      if (!isCurrent() || legacy?.ownership.revision !== owner.revision || legacy.entry.id !== owner.entryId) return false;
      storage.setItem(markerKey(slot), owner.revision!);
    } else {
      const raw = storage.getItem(slot);
      const current = modernRecord(raw, owner.accountId, owner.tripId);
      if (!matchesDraft(current, owner, raw)) return false;
      removeProtectedDraft(storage, slot, current);
    }
    owner.lost = true;
    return true;
  });
}
export function isUnsavedEntryStorageKey(key: string) {
  return key.startsWith(PREFIX) || key.startsWith(LEGACY_PREFIX);
}

// Keep an unresolved amount synchronously in this tab while its shared
// recovery write awaits the lock. V1 bundles cannot see either new key.
export function readPendingUnsavedEntry<T extends { id: string }>(accountId: string, tripId: string): PendingUnsavedEntry<T> | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(checkpointKey(accountId, tripId)) ?? 'null') as PendingUnsavedEntry<T> | null;
    return value && typeof value.token === 'string' && typeof value.entry?.id === 'string'
      && value.ownership?.accountId === accountId && value.ownership.tripId === tripId
      ? { ...value, amountDrafts: cleanAmountDrafts(value.amountDrafts) } : null;
  } catch { return null; }
}
export function writePendingUnsavedEntry<T extends { id: string }>(owner: UnsavedEntryOwnership, entry: T, amountDrafts: AmountDrafts) {
  try {
    const token = crypto.randomUUID();
    sessionStorage.setItem(checkpointKey(owner.accountId, owner.tripId), JSON.stringify({
      token, entry, ownership: owner, savedAt: new Date().toISOString(), amountDrafts: cleanAmountDrafts(amountDrafts),
    }));
    return token;
  } catch { return undefined; }
}
export function clearPendingUnsavedEntry(owner: UnsavedEntryOwnership, token: string) {
  try {
    if (readPendingUnsavedEntry(owner.accountId, owner.tripId)?.token === token)
      sessionStorage.removeItem(checkpointKey(owner.accountId, owner.tripId));
  } catch { /* Unavailable session storage. */ }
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
