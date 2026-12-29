import { monetarySchemaLimit } from './currency-policy';
import { boundedArray, boundedRecord } from './bounded-validation';
import { openRecovery, RECOVERY_STORE } from './browser-draft-db';
import { z } from 'zod';
import { adjustmentSchema } from './adjustments';
import { equalSavedValue } from './client-ledger';
import { canonicalJson, sha256Hex } from './data-utils';
import { expenseIconSchema } from './expense-icons';
import { CURRENCIES, draftUnitsSchema, type Currency, type Expense, type Trip } from './model';
import type { ReceiptEditor } from './receipt-processing';
import { adjustmentFormCheckpointSchema, type AdjustmentFormCheckpoint } from './adjustment-form-recovery';

/**
 * Recovery of an unsaved manual expense after the app was closed or killed
 * (F-18). Stored per account and trip in this browser only; reading or
 * writing never throws. Resuming a draft for a recorded expense is explicit.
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
export type UnsavedEntry<T> = { savedAt: string; entry: T; amountDrafts?: AmountDrafts; adjustmentForm?: AdjustmentFormCheckpoint | null; ownership: UnsavedEntryOwnership; publication?: Publication; migratedFrom?: string; checkpointToken?: string };
export type PendingUnsavedEntry<T> = UnsavedEntry<T> & { token: string };
export type UnsavedEntryOwnership = {
  accountId: string;
  tripId: string;
  entryId: string;
  revision: string | null;
  lost?: boolean;
  unclaimed?: boolean;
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

type Publication = { editor: string; version: number };
type RecordValue<T> = {
  savedAt: string; entry: T; amountDrafts?: AmountDrafts; adjustmentForm?: AdjustmentFormCheckpoint;
  generation?: string; accountId?: string; tripId?: string; migratedFrom?: string; publication?: Publication; checkpointToken?: string;
};
type DraftSlot = {
  record: RecordValue<{ id: string }> | null;
  vacancy: string | null;
  dismissed: string[];
};

function readRecord<T extends { id: string }>(raw: string | null): RecordValue<T> | null {
  try {
    const value = JSON.parse(raw ?? 'null') as RecordValue<T> | null;
    return value && typeof value.savedAt === 'string' && Number.isFinite(Date.parse(value.savedAt))
      && typeof value.entry?.id === 'string' && value.entry.id ? value : null;
  } catch { return null; }
}

function storedAdjustmentForm(value: unknown): AdjustmentFormCheckpoint | null | undefined {
  if (value === undefined) return undefined;
  const parsed = adjustmentFormCheckpointSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function recovered<T extends { id: string }>(value: RecordValue<T>, accountId: string, tripId: string, revision: string): UnsavedEntry<T> {
  return {
    savedAt: value.savedAt, entry: value.entry, ownership: { accountId, tripId, entryId: value.entry.id, revision },
    amountDrafts: cleanAmountDrafts(value.amountDrafts), ...(value.adjustmentForm === undefined ? {} : { adjustmentForm: storedAdjustmentForm(value.adjustmentForm) }), publication: value.publication, migratedFrom: value.migratedFrom, checkpointToken: value.checkpointToken,
  };
}

function importSlot(storage: Storage | undefined, accountId: string, tripId: string): DraftSlot {
  const slot = key(accountId, tripId);
  const value = readRecord(storage?.getItem(slot) ?? null);
  const record = typeof value?.generation === 'string' && value.generation && value.accountId === accountId && value.tripId === tripId ? value : null;
  const fingerprint = storage?.getItem(markerKey(slot));
  return { record, vacancy: null, dismissed: [...new Set([fingerprint, record?.migratedFrom].filter((id): id is string => !!id))] };
}

async function readLegacyEntry<T extends { id: string }>(storage: Storage | undefined, accountId: string, tripId: string) {
  if (!storage) return null;
  const legacyKey = `${LEGACY_PREFIX}${accountId}:${tripId}`;
  const raw = storage.getItem(legacyKey);
  const value = readRecord<T>(raw);
  if (!value || (value.generation !== undefined && (value.accountId !== accountId || value.tripId !== tripId))) return null;
  const revision = `legacy:${await sha256Hex(canonicalJson([value.entry, cleanAmountDrafts(value.amountDrafts), ...(value.adjustmentForm === undefined ? [] : [value.adjustmentForm])]))}`;
  // Earlier bundles still own this key. Dismissing a fingerprint leaves
  // subsequent changes to the contents available as a separate draft.
  return storage.getItem(legacyKey) === raw ? recovered(value, accountId, tripId, revision) : null;
}

const RECOVERY_CHANNEL = 'triptab-manual-recovery';

/** Perform the read and conditional mutation in the same native transaction. */
async function transact<T>(storage: Storage | undefined, scope: Pick<UnsavedEntryOwnership, 'accountId' | 'tripId'>,
  change: (state: DraftSlot, put: (next: DraftSlot) => void, imported: boolean) => T, write = false): Promise<T> {
  const db = await openRecovery();
  try {
    return await new Promise((resolve, reject) => {
      const tx = write ? db.transaction(RECOVERY_STORE, 'readwrite', { durability: 'strict' }) : db.transaction(RECOVERY_STORE);
      const store = tx.objectStore(RECOVERY_STORE);
      const slot = key(scope.accountId, scope.tripId);
      const request = store.get(slot);
      let result: T;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error ?? new Error('Recovery transaction aborted'));
      request.onsuccess = () => {
        try {
          const state = request.result as DraftSlot | undefined;
          result = change(state ?? importSlot(storage, scope.accountId, scope.tripId), next => { store.put(next, slot); }, state === undefined);
        } catch (cause) {
          reject(cause);
          tx.abort();
        }
      };
    });
  } finally { db.close(); }
}

function signalRecoveryChange() {
  try {
    const channel = new BroadcastChannel(RECOVERY_CHANNEL);
    try { channel.postMessage(null); } finally { channel.close(); }
  } catch { /* Resume and discard read the database even without notifications. */ }
}

export function subscribeToUnsavedEntries(onChange: () => void) {
  try {
    const channel = new BroadcastChannel(RECOVERY_CHANNEL);
    channel.addEventListener('message', onChange);
    return () => channel.close();
  } catch { return () => {}; }
}

function generation(record: RecordValue<{ id: string }>) { return `generation:${record.generation}`; }

export async function readUnsavedEntries<T extends { id: string }>(storage: Storage | undefined, accountId: string, tripId: string, isCurrent = () => true) {
  const drafts: UnsavedEntry<T>[] = [];
  let vacancy: string | null = null;
  let available = !!storage;
  try {
    if (!isCurrent()) return { drafts, vacancy, available: false };
    const scope = { accountId, tripId };
    const snapshot = await transact(storage, scope, (state, _, imported) => ({ state, imported }));
    if (!isCurrent()) return { drafts, vacancy, available: false };
    let state = snapshot.state;
    // Pin a v2 draft before offering it for recovery. Another client may have
    // published or cleared the slot while we waited, so re-read under the lock.
    if (snapshot.imported && state.record && canMutateUnsavedEntries()) {
      const owner = { ...scope, entryId: state.record.entry.id, revision: generation(state.record) };
      const result = await withDraftLock(owner, isCurrent, async () => {
        const adopted = await transact(storage, scope, (current, put, imported) => {
          if (!isCurrent()) return { current, wrote: false };
          if (imported && current.record) put(current);
          return { current, wrote: imported && !!current.record };
        }, true);
        state = adopted.current;
        return adopted.wrote ? 'committed' : 'changed';
      });
      if (!isCurrent()) return { drafts, vacancy, available: false };
      if (result === 'unavailable') available = false;
    }
    const current = state.record as RecordValue<T> | null;
    vacancy = state.vacancy;
    if (current) drafts.push(recovered(current, accountId, tripId, generation(current)));
    try {
      const legacy = await readLegacyEntry<T>(storage, accountId, tripId);
      if (!isCurrent()) return { drafts: [], vacancy: null, available: false };
      if (legacy && !state.dismissed.includes(legacy.ownership.revision!)) drafts.push(legacy);
    } catch { available = false; }
  } catch { available = false; }
  return { drafts, vacancy, available };
}

export function canMutateUnsavedEntries(): boolean {
  return typeof globalThis.navigator?.locks?.request === 'function';
}

export function isLegacyUnsavedEntry(owner: UnsavedEntryOwnership) {
  return !!owner.revision?.startsWith('legacy:');
}

type Mutation = 'committed' | 'changed' | 'unavailable' | 'cancelled';
async function withDraftLock(owner: UnsavedEntryOwnership, isCurrent: () => boolean, change: () => Promise<Mutation>): Promise<Mutation> {
  if (!owner.accountId || !owner.tripId || !owner.entryId || !canMutateUnsavedEntries()) return 'unavailable';
  try {
    const result = await navigator.locks.request(key(owner.accountId, owner.tripId), () => isCurrent() ? change() : 'cancelled');
    if (result === 'committed') signalRecoveryChange();
    return result;
  } catch { return 'unavailable'; }
}

function matchesDraft(current: RecordValue<{ id: string }>, owner: UnsavedEntryOwnership) {
  return owner.revision === generation(current) && owner.entryId === current.entry.id;
}

function publishedBefore(current: Publication | undefined, checkpoint: Publication | undefined) {
  return !!current && !!checkpoint && current.editor === checkpoint.editor && current.version < checkpoint.version;
}

export function checkpointRelation<T>(shared: UnsavedEntry<T>, checkpoint: PendingUnsavedEntry<T>) {
  const current = shared.publication, pending = checkpoint.publication;
  if (shared.checkpointToken === checkpoint.token || (current && pending && current.editor === pending.editor && current.version >= pending.version))
    return 'published';
  if (publishedBefore(current, pending) || (shared.ownership.revision === checkpoint.ownership.revision
    && shared.ownership.entryId === checkpoint.ownership.entryId)) return 'predecessor';
  return 'competing';
}

function publish<T extends { id: string }>(owner: UnsavedEntryOwnership, entry: T, amountDrafts: AmountDrafts,
  now: Date, publication?: Publication, migratedFrom?: string, checkpointToken?: string, adjustmentForm?: AdjustmentFormCheckpoint): RecordValue<T> {
  return { generation: crypto.randomUUID(), accountId: owner.accountId, tripId: owner.tripId, entry, savedAt: now.toISOString(),
    amountDrafts: cleanAmountDrafts(amountDrafts), ...(adjustmentForm ? { adjustmentForm } : {}), publication, migratedFrom, checkpointToken };
}

export function adoptLegacyUnsavedEntry<T extends { id: string }>(storage: Storage | undefined, draft: UnsavedEntry<T>, isCurrent: () => boolean) {
  const owner = draft.ownership;
  return withDraftLock(owner, isCurrent, async () => {
    const legacy = await readLegacyEntry<T>(storage, owner.accountId, owner.tripId);
    let next: RecordValue<T> | undefined;
    const result = await transact<Mutation>(storage, owner, (state, put) => {
      if (!isCurrent()) return 'cancelled';
      if (!legacy || legacy.ownership.revision !== owner.revision || state.record || state.dismissed.includes(owner.revision!)) return 'changed';
      if (legacy.adjustmentForm === null) return 'unavailable';
      next = publish(owner, legacy.entry, legacy.amountDrafts ?? {}, new Date(legacy.savedAt), undefined, owner.revision!, undefined, legacy.adjustmentForm);
      put({ ...state, record: next, dismissed: [...state.dismissed, owner.revision!] });
      return 'committed';
    }, true);
    if (next) owner.revision = generation(next);
    return result;
  });
}

export function writeUnsavedEntry<T extends { id: string }>(storage: Storage | undefined, owner: UnsavedEntryOwnership, entry: T,
  { amountDrafts = {}, now, isCurrent = () => true, rekey = false, publication, checkpointToken, adjustmentForm }:
  { amountDrafts?: AmountDrafts; now?: Date; isCurrent?: () => boolean; rekey?: boolean; publication?: Publication; checkpointToken?: string; adjustmentForm?: AdjustmentFormCheckpoint | null } = {}): Promise<Mutation> {
  if (adjustmentForm !== undefined && (!adjustmentForm || adjustmentForm.entryId !== entry.id || !adjustmentFormCheckpointSchema.safeParse(adjustmentForm).success)) return Promise.resolve('unavailable');
  if ((!rekey && entry.id !== owner.entryId) || isLegacyUnsavedEntry(owner)) return Promise.resolve('changed');
  return withDraftLock(owner, isCurrent, async () => {
    let next: RecordValue<T> | undefined;
    const result = await transact<Mutation>(storage, owner, (state, put) => {
      if (!isCurrent()) return 'cancelled';
      const matches = state.record ? matchesDraft(state.record, owner) : owner.unclaimed || owner.revision === state.vacancy;
      if (owner.lost || !matches) return 'changed';
      next = publish(owner, entry, amountDrafts, now ?? new Date(), publication, state.record?.migratedFrom, checkpointToken ?? state.record?.checkpointToken, adjustmentForm ?? undefined);
      put({ ...state, record: next });
      return 'committed';
    }, true);
    if (next) {
      owner.revision = generation(next);
      owner.entryId = entry.id;
      owner.unclaimed = false;
    }
    if (result === 'changed') owner.lost = true;
    return result;
  });
}

export function clearUnsavedEntry(storage: Storage | undefined, owner: UnsavedEntryOwnership, isCurrent = () => true,
  publication?: Publication): Promise<Mutation> {
  return withDraftLock(owner, isCurrent, async () => {
    const isLegacy = isLegacyUnsavedEntry(owner);
    const legacy = isLegacy ? await readLegacyEntry(storage, owner.accountId, owner.tripId) : null;
    return transact<Mutation>(storage, owner, (state, put) => {
      if (!isCurrent()) return 'cancelled';
      if (isLegacy) {
        if (legacy?.ownership.revision !== owner.revision || legacy?.entry.id !== owner.entryId) return 'changed';
        if (!state.dismissed.includes(owner.revision!)) put({ ...state, dismissed: [...state.dismissed, owner.revision!] });
      } else {
        if (!state.record) return 'committed';
        const published = state.record.publication, pending = publication;
        const isOwnPublication = !!published && !!pending && published.editor === pending.editor && published.version <= pending.version;
        if (!matchesDraft(state.record, owner) && !isOwnPublication) return 'changed';
        put({ ...state, record: null, vacancy: `vacant:${crypto.randomUUID()}` });
      }
      return 'committed';
    }, true);
  });
}

export function isUnsavedEntryStorageKey(key: string) {
  return key.startsWith(PREFIX) || key.startsWith(LEGACY_PREFIX) || key.startsWith('triptab:expense-edit-logout:v1:');
}

// This synchronous write can survive a reload while the shared write is
// still queued. A token is valid only after the current setItem succeeds.
// Preserve the original key for existing tabs. When an independent draft
// already occupies it, only its own token may replace that snapshot.
function checkpointKeys(accountId: string, tripId: string) {
  const base = checkpointKey(accountId, tripId);
  return [base, ...Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index))
    .filter((key): key is string => !!key && key.startsWith(base + ':'))];
}

function parseCheckpoint<T extends { id: string }>(raw: string) {
  try { return JSON.parse(raw) as PendingUnsavedEntry<T> | null; }
  catch { return null; }
}

function checkpointSlot(owner: UnsavedEntryOwnership, token: string) {
  return checkpointKeys(owner.accountId, owner.tripId).find(key => {
    const raw = sessionStorage.getItem(key);
    return raw !== null && parseCheckpoint(raw)?.token === token;
  });
}

export function readPendingUnsavedEntries<T extends { id: string }>(accountId: string, tripId: string) {
  const entries: PendingUnsavedEntry<T>[] = [];
  let available = true;
  try {
    for (const key of checkpointKeys(accountId, tripId)) {
      const raw = sessionStorage.getItem(key);
      if (!raw) continue;
      const value = parseCheckpoint<T>(raw);
      if (value && typeof value.token === 'string' && typeof value.entry?.id === 'string'
        && Number.isFinite(Date.parse(value.savedAt)) && value.ownership?.accountId === accountId && value.ownership.tripId === tripId)
        entries.push({ ...value, amountDrafts: cleanAmountDrafts(value.amountDrafts), ...(value.adjustmentForm === undefined ? {} : { adjustmentForm: storedAdjustmentForm(value.adjustmentForm) }) });
      else available = false;
    }
    return { entries, available };
  } catch { return { entries, available: false }; }
}

export function writePendingUnsavedEntry<T extends { id: string }>(owner: UnsavedEntryOwnership, entry: T, amountDrafts: AmountDrafts,
  publication: Publication, previousToken?: string, adjustmentForm?: AdjustmentFormCheckpoint | null) {
  if (adjustmentForm !== undefined && (!adjustmentForm || adjustmentForm.entryId !== entry.id || !adjustmentFormCheckpointSchema.safeParse(adjustmentForm).success)) return { token: previousToken, stored: false } as const;
  try {
    const token = crypto.randomUUID();
    const base = checkpointKey(owner.accountId, owner.tripId);
    const existing = previousToken ? checkpointSlot(owner, previousToken) : undefined;
    const slot = existing ?? (sessionStorage.getItem(base) === null ? base : base + ':' + token);
    sessionStorage.setItem(slot, JSON.stringify({
      token, entry, ownership: { ...owner, unclaimed: undefined }, publication, savedAt: new Date().toISOString(), amountDrafts: cleanAmountDrafts(amountDrafts), ...(adjustmentForm ? { adjustmentForm } : {}),
    }));
    return { token, stored: true } as const;
  } catch {
    // Replacement refusal is not an explicit discard. Keep the exact
    // earlier bytes, even without an adjustment form. All resumed manual
    // editors already require a new amount review, so the prior amount can
    // never be silently treated as the failed newer edit.
    return { token: previousToken, stored: false } as const;
  }
}

export function clearPendingUnsavedEntry(owner: UnsavedEntryOwnership, token: string) {
  try {
    const key = checkpointSlot(owner, token);
    if (key) sessionStorage.removeItem(key);
    return true;
  } catch { return false; }
}

/** A photo upload must not outlive the only copy of a new manual form.
 * Force the existing recovery mechanism to publish even a blank editor,
 * verify the exact shared generation, and never overwrite a competing draft.
 * The synchronous checkpoint remains useful if publishing is interrupted,
 * but it alone is not proof that a photo can safely be dispatched. */
export async function persistManualPhotoBasis(storage: Storage|undefined, owner: UnsavedEntryOwnership,
  entry: ReceiptEditor, publication: Publication, previousToken: string|undefined,
  current:()=>boolean, onCheckpoint:(token:string|undefined)=>void) {
  if (!current() || entry.receiptId || entry.receiptScan || entry.draftId || entry.expenseId || entry.sourceDraftId)
    return false;
  const pending=writePendingUnsavedEntry(owner,entry,{},publication,previousToken);
  onCheckpoint(pending.token);
  const result=await writeUnsavedEntry(storage,owner,entry,{isCurrent:current,rekey:owner.entryId!==entry.id,publication,checkpointToken:pending.token});
  if(result!=='committed') return false;
  if(pending.token && clearPendingUnsavedEntry(owner,pending.token) && current()) onCheckpoint(undefined);
  if(!current())return false;
  const shared=await readUnsavedEntries<ReceiptEditor>(storage,owner.accountId,owner.tripId);
  return current() && shared.available && shared.drafts.some(value=>value.ownership.revision===owner.revision
    && value.entry.id===entry.id && canonicalJson(value.entry)===canonicalJson(entry)
    && !Object.keys(value.amountDrafts??{}).length && value.adjustmentForm===undefined);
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
const amount = z.number().int().min(0).max(monetarySchemaLimit);
const shares = boundedRecord(z.record(id, z.number().finite().min(0).max(100)), 50, 'Too many percentage entries.').optional();
const itemEdit = z.object({
  id, name: z.string().max(200), amount: amount.nullable(), members: boundedArray(id, 50),
  splitMode: z.enum(['default', 'custom']).optional(), percentages: shares,
  units: draftUnitsSchema.optional(),
  quantity: z.object({ total: z.number().finite().positive(), label: z.string().max(40).optional() }).optional(),
});
const expenseEdit = z.object({
  id, title: z.string().max(200), date: z.string().max(10), time: z.string().max(5), timezone: z.string().max(100),
  currency: z.enum(CURRENCIES.map(value => value.code) as [Currency, ...Currency[]]).nullable(),
  payer: id, items: boundedArray(itemEdit, 200), tax: amount, tip: amount, discount: amount,
  icon: expenseIconSchema.optional(), splitMembers: boundedArray(id, 50).optional(),
  percentages: shares, equalReceiptSplit: z.literal(true).optional(), fx: z.object({ rate: z.number().finite().positive(), asOf: z.string().max(10), source: z.enum(['manual', 'reference']) }).optional(),
  bankAmount: amount.optional(), adjustments: boundedArray(adjustmentSchema, 40).optional(),
});
type ExpenseEdit = z.infer<typeof expenseEdit>;
const storedEdit = z.object({
  accountId: z.string().min(1).max(512), tripId: id, expenseId: id, savedAt: z.string().datetime(),
  // Attachment identity is a guard only. The editor always takes the photo
  // from the freshly authorised record, never from the local projection.
  attachment: id.optional(),
  generation: z.string().uuid(), revision: z.number().int().nonnegative(), base: expenseEdit, changes: expenseEdit,
  amountDrafts: boundedRecord(z.record(z.string().max(DRAFT_KEY_MAX), z.string().max(DRAFT_TEXT_MAX)), DRAFT_FIELDS_MAX, 'Too many unfinished amounts.').optional(),
  adjustmentForm: z.unknown().optional(),
});
export type SavedExpenseEdit = Omit<z.infer<typeof storedEdit>, "adjustmentForm"> & { adjustmentForm?: AdjustmentFormCheckpoint | null };
export type SavedExpenseEditOwnership = Pick<SavedExpenseEdit, 'accountId' | 'tripId' | 'expenseId' | 'generation'>;

export function supportsSavedExpenseEdit(entry: Expense | ReceiptEditor): boolean {
  return !('draftId' in entry && entry.draftId) && !entry.sourceDraftId && !entry.receiptScan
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
      if (value.accountId === accountId && value.tripId === tripId
        && value.expenseId === expenseId && value.base.id === expenseId && value.changes.id === expenseId) {
        if (age >= EDIT_TTL && storage?.getItem(key) === raw) storage.removeItem(key);
        if (age < 0 || age >= EDIT_TTL) return null;
        // An unreadable new form is a recovery blocker, not a reason to
        // silently erase the prior supported expense edit or adopt it alone.
        const { adjustmentForm, ...rest } = value;
        return { ...rest, ...(adjustmentForm === undefined ? {} : { adjustmentForm: storedAdjustmentForm(adjustmentForm) }) };
      }
    }
  } catch { /* A refused read never establishes ownership or expiry. */ }
  return null;
}
export function writeSavedExpenseEdit(storage: Storage | undefined, accountId: string, tripId: string,
  original: Expense, edited: ReceiptEditor, revision: number, now = new Date(), expectedGeneration?: string, amountDrafts: AmountDrafts = {}, adjustmentForm?: AdjustmentFormCheckpoint | null): SavedExpenseEditOwnership | null {
  if (adjustmentForm !== undefined && (!adjustmentForm || adjustmentForm.entryId !== edited.id || !adjustmentFormCheckpointSchema.safeParse(adjustmentForm).success)) return null;
  if (!storage || edited.id !== original.id || original.receiptId !== edited.receiptId || !supportsSavedExpenseEdit(original) || !supportsSavedExpenseEdit(edited)) return null;
  const key = editKey(accountId, tripId, original.id);
  try {
    const previous = storage.getItem(key);
    const current = readSavedExpenseEdit(storage, accountId, tripId, original.id, now.getTime());
    // An unreadable or newer checkpoint is occupied, even when parsing returned null.
    if (previous !== null && !current) return null;
    // A clean original editor did not adopt a pending draft. An old editor
    // must not overwrite a generation written by another tab.
    if (current?.generation !== expectedGeneration || (current && current.attachment !== original.receiptId)) return null;
    const ownership = { accountId, tripId, expenseId: original.id, generation: crypto.randomUUID() };
    const drafts = Object.keys(amountDrafts).length ? cleanAmountDrafts(amountDrafts) : undefined;
    const parsed = storedEdit.safeParse({ ...ownership, attachment: original.receiptId, revision, savedAt: now.toISOString(), base: original, changes: edited, ...(drafts ? { amountDrafts: drafts } : {}), ...(adjustmentForm ? { adjustmentForm } : {}) });
    if (!parsed.success || (!drafts && !adjustmentForm && equalSavedValue(parsed.data.base, parsed.data.changes))) return null;
    if (current && equalSavedValue(current.base, parsed.data.base) && equalSavedValue(current.changes, parsed.data.changes)
      && JSON.stringify(current.amountDrafts ?? {}) === JSON.stringify(drafts ?? {})
      && canonicalJson(current.adjustmentForm) === canonicalJson(adjustmentForm)) {
      return { ...ownership, generation: current.generation };
    }
    const raw = JSON.stringify(parsed.data);
    if (raw.length > EDIT_LIMIT || storage.getItem(key) !== previous) return null;
    storage.setItem(key, raw);
    return ownership;
  } catch { return null; }
}

/** Only discard a reverted edit if this editor still owns the stored write. */
export function clearRevertedSavedExpenseEdit(storage: Storage | undefined, accountId: string, tripId: string,
  original: Expense, edited: ReceiptEditor, generation: string, amountDrafts: AmountDrafts = {}, adjustmentForm?: AdjustmentFormCheckpoint | null): boolean {
  if (Object.keys(amountDrafts).length || adjustmentForm !== undefined) return false;
  if (original.receiptId !== edited.receiptId || !supportsSavedExpenseEdit(original) || !supportsSavedExpenseEdit(edited)) return false;
  const base = expenseEdit.safeParse(original), changes = expenseEdit.safeParse(edited);
  if (!base.success || !changes.success || !equalSavedValue(base.data, changes.data)) return false;
  // A reverted form with no owned copy is already clean, including a
  // stale editor whose newer competing generation is left alone.
  if (readSavedExpenseEdit(storage, accountId, tripId, original.id)?.generation !== generation) return true;
  return clearSavedExpenseEditIfCurrent(storage, { accountId, tripId, expenseId: original.id, generation });
}

/** Whether a supported existing-expense edit has checkpointable changes.
 * A failed storage write must not be confused with a clean form. */
export function savedExpenseEditDiffers(original: Expense, edited: ReceiptEditor) {
  if (original.receiptId !== edited.receiptId || !supportsSavedExpenseEdit(original) || !supportsSavedExpenseEdit(edited)) return false;
  const base = expenseEdit.safeParse(original), changes = expenseEdit.safeParse(edited);
  return !base.success || !changes.success || !equalSavedValue(base.data, changes.data);
}

export function savedExpenseStillNeedsRecovery(draft: SavedExpenseEdit, latest: Expense) {
  const current = expenseEdit.safeParse(latest);
  return latest.id === draft.expenseId && draft.attachment === latest.receiptId && supportsSavedExpenseEdit(latest)
    && current.success && (!equalSavedValue(current.data, draft.changes) || Object.keys(draft.amountDrafts ?? {}).length > 0 || draft.adjustmentForm !== undefined);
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
      if (draft && draft.attachment === expense.receiptId && !savedExpenseStillNeedsRecovery(draft, expense)) clearSavedExpenseEditIfCurrent(storage, draft);
    } catch { /* An unreadable key or storage refusal cannot prove a draft is obsolete. */ }
  }
}
type ManualSignOutCopies = Readonly<{ accountId: string; local: ReadonlyMap<string,string>; tab: ReadonlyMap<string,string> }>;
/** Only retire local manual copies whose stored ownership can be checked.
 * A legacy v1 key has no embedded owner: require an unambiguous account and
 * trip from the current ledger. Never guess an unknown key or another tab's
 * inaccessible sessionStorage. */
export function captureAccountManualRecoveryCopies(accountId: string, knownTripIds: readonly string[] = []): ManualSignOutCopies | null {
  try {
    const local=new Map<string,string>(), tab=new Map<string,string>();
    const persistent=window.localStorage, temporary=window.sessionStorage;
    // v1 used raw colon-separated IDs. A colon in either ID is ambiguous;
    // modern encoded/bound keys are checked independently below.
    const legacyKeys = new Set(accountId && !accountId.includes(':')
      ? knownTripIds.filter(id => id && !id.includes(':')).map(id => LEGACY_PREFIX + accountId + ':' + id)
      : []);
    for (let i=0;i<persistent.length;i++) {
      const storedKey=persistent.key(i);
      if (!storedKey || !(storedKey.startsWith(PREFIX+encodeURIComponent(accountId)+':') || storedKey.startsWith(LEGACY_PREFIX+accountId+':'))) continue;
      const raw=persistent.getItem(storedKey), value=readRecord(raw);
      const bound = value?.accountId===accountId && typeof value.tripId==='string'
        && (storedKey===key(accountId,value.tripId) || storedKey===LEGACY_PREFIX+accountId+':'+value.tripId);
      const ownedLegacy = !!value && legacyKeys.has(storedKey)
        && value.accountId===undefined && value.tripId===undefined && value.generation===undefined;
      if (raw!==null && (bound || ownedLegacy)) local.set(storedKey,raw);
    }
    for(let i=0;i<temporary.length;i++){
      const storedKey=temporary.key(i);
      if(!storedKey?.startsWith(CHECKPOINT_PREFIX+encodeURIComponent(accountId)+':'))continue;
      const raw=temporary.getItem(storedKey);
      const value=raw===null?null:parseCheckpoint(raw);
      if(raw!==null && value?.ownership?.accountId===accountId && typeof value.ownership.tripId==='string'
        && (storedKey===checkpointKey(accountId,value.ownership.tripId) || storedKey.startsWith(checkpointKey(accountId,value.ownership.tripId)+':'))) tab.set(storedKey,raw);
    }
    return {accountId,local,tab};
  }catch{return null;}
}
export function clearAccountManualRecoveryCopies(accountId:string,approved:ManualSignOutCopies|null) {
  if(!approved || approved.accountId!==accountId)return;
  for(const [kind,copies] of [['localStorage',approved.local],['sessionStorage',approved.tab]] as const){
    try{
      const storage=window[kind];
      for(const [storedKey,raw] of copies) if(storage.getItem(storedKey)===raw)storage.removeItem(storedKey);
    }catch{/* Refused or changed storage remains isolated by its account. */}
  }
}

/** Capture only this account's saved-expense draft bytes before confirmation.
 * A refusal or concurrent replacement is not permission to delete a newer copy. */
export function captureAccountSavedExpenseEdits(accountId: string): ReadonlyMap<string, string> | null {
  try {
    const storage = window.localStorage, prefix = accountPrefix(accountId);
    const captured = new Map<string, string>();
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const value = storage.getItem(key);
      if (value !== null) captured.set(key, value);
    }
    return captured;
  } catch { return null; }
}
/** Called only on an explicit successful sign-out, not automatic session expiry. */
export function clearAccountSavedExpenseEdits(accountId: string, approved?: ReadonlyMap<string, string>) {
  try {
    const storage = window.localStorage;
    // Existing editors in other tabs were opened under the old epoch.
    try { storage.setItem(logoutEpochKey(accountId), crypto.randomUUID()); } catch { /* Still try to clear the drafts. */ }
    for (const key of matchingStorageKeys(storage, accountPrefix(accountId))) {
      if (!approved || approved.has(key) && approved.get(key) === storage.getItem(key)) storage.removeItem(key);
    }
  } catch { /* Browser storage may be unavailable. */ }
}
