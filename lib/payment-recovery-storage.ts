import { openRecovery, RECOVERY_STORE } from './browser-draft-db';
import { parsePaymentRecoveryDraft, type PaymentRecoveryDraft } from './payment-recovery';
import type { UnsavedEntryOwnership } from './unsaved-entry';

type Identity = Readonly<{ accountId: string; tripId: string; entryId: string }>;
type Epoch = string | null;
type Scope = Identity & Readonly<{ accountEpoch: Epoch }>;
type RecordValue<E = PaymentRecoveryDraft> = { savedAt: string; entry: E; ownership: UnsavedEntryOwnership };
type Slot<E = PaymentRecoveryDraft> = { revision: string | null; draft: RecordValue<E> | null };
type Result<T> = { status: 'current'; value: T } | { status: 'stale' | 'unavailable' };
const empty = { revision: null, draft: null };

// Use the existing object store without a schema upgrade. This namespace
// cannot match the old expense key, even with identical account/trip/ID.
const slotNamespace = 'triptab:unsaved-entry:typed:v1:';
const slotKey = ({ accountId, tripId, entryId }: Identity, kind = 'payment') =>
  slotNamespace + JSON.stringify([accountId, tripId, kind, entryId]);
const epochKey = (accountId: string) => 'triptab:payment-draft-account-epoch:v1:' + JSON.stringify(accountId);
const accountSlotRange = (accountId: string) => {
  const start = slotNamespace + JSON.stringify([accountId]).slice(0, -1);
  return IDBKeyRange.bound(start + ',', start + '-', false, true);
};
const manualSlotPrefix = (accountId: string) => 'triptab:unsaved-entry:v2:' + encodeURIComponent(accountId) + ':';
const manualSlotRange = (accountId: string) => IDBKeyRange.bound(manualSlotPrefix(accountId), manualSlotPrefix(accountId) + '\uffff');
function exactManualGeneration(accountId: string, key: IDBValidKey, value: unknown): string | null {
  if (typeof key !== 'string' || !key.startsWith(manualSlotPrefix(accountId))) return null;
  const slot = value as {record?: { accountId?: string; tripId?: string; generation?: string }} | undefined;
  const row = slot?.record;
  return row?.accountId === accountId && typeof row.tripId === 'string' && manualSlotPrefix(accountId) + encodeURIComponent(row.tripId) === key
    && typeof row.generation === 'string' && row.generation ? row.generation : null;
}
type SignOutSnapshot = Readonly<{ epoch: Epoch; revisions: ReadonlyMap<string, string>; manualRevisions: ReadonlyMap<string, string> }>;
/** Observe only exact slot generations before asking the person to sign out.
 * Never copy recovery content or delete a draft changed while the logout is in flight. */
export async function captureSignOutDrafts(accountId: string, isCurrent: () => boolean, signal?: AbortSignal): Promise<Result<SignOutSnapshot>> {
  if (!accountId || !isCurrent() || signal?.aborted) return { status: 'stale' };
  try {
    const db = await openRecovery();
    try {
      if (signal?.aborted || !isCurrent()) return { status: 'stale' };
      return await new Promise<Result<SignOutSnapshot>>(resolve => {
        const tx = db.transaction(RECOVERY_STORE);
        const store = tx.objectStore(RECOVERY_STORE);
        const epoch = store.get(epochKey(accountId));
        const revisions = new Map<string, string>(), manualRevisions = new Map<string, string>();
        let value: Result<SignOutSnapshot> = { status: 'unavailable' };
        let count = 0;
        const abort = () => { try { tx.abort(); } catch { /* Finished. */ } };
        signal?.addEventListener('abort', abort, { once: true });
        tx.oncomplete = () => { signal?.removeEventListener('abort', abort); resolve(isCurrent() && !signal?.aborted ? value : { status: 'stale' }); };
        tx.onabort = () => { signal?.removeEventListener('abort', abort); resolve({ status: 'unavailable' }); };
        const request = store.openCursor(accountSlotRange(accountId));
        request.onsuccess = () => {
          try {
            if (!isCurrent() || signal?.aborted) { abort(); return; }
            const cursor = request.result;
            if (!cursor) {
              const manual = store.openCursor(manualSlotRange(accountId));
              manual.onsuccess = () => {
                try {
                  if (!isCurrent() || signal?.aborted) { abort(); return; }
                  const row = manual.result;
                  if (!row) { value = { status: 'current', value: { epoch: readEpoch(epoch.result), revisions, manualRevisions } }; return; }
                  if (++count > 1000) { abort(); return; }
                  const generation = exactManualGeneration(accountId,row.key,row.value);
                  if (generation) manualRevisions.set(String(row.key),generation);
                  row.continue();
                } catch { abort(); }
              };
              return;
            }
            // Refuse an unbounded snapshot; a failed inspection never authorises deletion.
            if (++count > 1000 || typeof cursor.key !== 'string') { abort(); return; }
            const key = JSON.parse(cursor.key.slice(slotNamespace.length));
            const slot: Slot<unknown> = cursor.value;
            if (!Array.isArray(key) || key.length !== 4 || key[0] !== accountId || typeof key[1] !== 'string'
                || !['payment','receipt','receipt-upload','saved-receipt'].includes(key[2]) || typeof key[3] !== 'string'
                || slotKey({ accountId, tripId: key[1], entryId: key[3] }, key[2]) !== cursor.key
                || typeof slot?.revision !== 'string' || !slot.revision
                || (slot.draft && (slot.draft.ownership?.accountId !== accountId || slot.draft.ownership?.tripId !== key[1]
                  || slot.draft.ownership?.entryId !== key[3] || slot.draft.ownership?.revision !== slot.revision))) { abort(); return; }
            revisions.set(cursor.key, slot.revision);
            cursor.continue();
          } catch { abort(); }
        };
      });
    } finally { db.close(); }
  } catch { return { status: 'unavailable' }; }
}


function readEpoch(value: unknown): Epoch {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^epoch:[0-9a-f-]{36}$/.test(value)) throw Error('Invalid payment draft epoch');
  return value;
}

/** Capture once per editor/session, under its own signed-in account guard. */
export async function capturePaymentDraftEpoch(accountId: string, isCurrent: () => boolean): Promise<Result<Epoch>> {
  if (!accountId || !isCurrent()) return { status: 'stale' };
  try {
    const db = await openRecovery();
    try {
      const result = await new Promise<Result<Epoch>>(resolve => {
        const tx = db.transaction(RECOVERY_STORE);
        const request = tx.objectStore(RECOVERY_STORE).get(epochKey(accountId));
        tx.oncomplete = () => {
          try { resolve({ status: 'current', value: readEpoch(request.result) }); }
          catch { resolve({ status: 'unavailable' }); }
        };
        tx.onabort = () => resolve({ status: 'unavailable' });
      });
      return isCurrent() ? result : { status: 'stale' };
    } finally { db.close(); }
  } catch { return { status: 'unavailable' }; }
}

/**
 * For an explicit successful sign-out only, not expiry. Rotate the epoch and
 * delete only that account's payment slots in one transaction: even a tab
 * that observed an unused slot before logout cannot republish after it.
 * Caller must await success, then obtain a fresh epoch on the next sign-in.
 */
export async function clearSignedOutPaymentDrafts(accountId: string, expectedEpoch: Epoch, signal?: AbortSignal, approved?: ReadonlyMap<string, string>, approvedManual?: ReadonlyMap<string, string>): Promise<Result<void>> {
  if (!accountId || signal?.aborted) return { status: 'stale' };
  try {
    const db = await openRecovery();
    try {
      if (signal?.aborted) return { status: 'unavailable' };
      return await new Promise<Result<void>>(resolve => {
        const tx = db.transaction(RECOVERY_STORE, 'readwrite', { durability: 'strict' });
        const store = tx.objectStore(RECOVERY_STORE);
        const read = store.get(epochKey(accountId));
        let result: Result<void> = { status: 'stale' };
        const abort = () => { try { tx.abort(); } catch { /* Already finished. */ } };
        signal?.addEventListener('abort', abort, { once: true });
        tx.oncomplete = () => { signal?.removeEventListener('abort', abort); resolve(result); };
        tx.onabort = () => { signal?.removeEventListener('abort', abort); resolve({ status: 'unavailable' }); };
        read.onsuccess = () => {
          try {
            if (readEpoch(read.result) !== expectedEpoch) return;
            // The production sign-out path supplies the observed generations.
            // An unapproved or changed record remains recoverable after a fresh
            // sign-in, but old tabs cannot publish under the retired epoch.
            if (approved) {
              const cursor = store.openCursor(accountSlotRange(accountId));
              cursor.onsuccess = () => {
                try {
                  const row = cursor.result;
                  if (!row) return;
                  if (typeof row.key === 'string' && approved.has(row.key) && approved.get(row.key) === row.value?.revision) row.delete();
                  row.continue();
                } catch { tx.abort(); }
              };
            } else store.delete(accountSlotRange(accountId));
            if (approvedManual) {
              const request = store.openCursor(manualSlotRange(accountId));
              request.onsuccess = () => {
                try {
                  const row = request.result;
                  if (!row) return;
                  const generation = exactManualGeneration(accountId,row.key,row.value);
                  if (generation && approvedManual.get(String(row.key)) === generation) {
                    // Keep a vacant slot rather than deleting it: an older
                    // localStorage migration copy cannot be imported again.
                    const dismissed=[...new Set([...(Array.isArray(row.value.dismissed)?row.value.dismissed:[]),row.value.record?.migratedFrom].filter((key:unknown)=>typeof key==='string'&&/^legacy:[0-9a-f]{64}$/.test(key)))];
                    row.update({record:null,vacancy:'vacant:'+crypto.randomUUID(),dismissed});
                  }
                  row.continue();
                } catch { tx.abort(); }
              };
            }
            store.put('epoch:' + crypto.randomUUID(), epochKey(accountId));
            result = { status: 'current', value: undefined };
          } catch { tx.abort(); }
        };
      });
    } finally { db.close(); }
  } catch { return { status: 'unavailable' }; }
}

async function access<T, E = PaymentRecoveryDraft>(
  scope: Scope, isCurrent: () => boolean, write: boolean,
  action: (slot: Slot<E>, put: (slot: Slot<E>) => void, scope: Scope) => Result<T>,
  kind: 'payment' | 'receipt' | 'receipt-upload' | 'saved-receipt' = 'payment',
): Promise<Result<T>> {
  const keyScope = { ...scope };
  if ([keyScope.accountId, keyScope.tripId, keyScope.entryId].some(id => !id)) return { status: 'stale' };
  try {
    if (!isCurrent()) return { status: 'stale' };
    const db = await openRecovery();
    try {
      const result = await new Promise<Result<T>>((resolve) => {
        const transaction = write
          ? db.transaction(RECOVERY_STORE, 'readwrite', { durability: 'strict' })
          : db.transaction(RECOVERY_STORE);
        const store = transaction.objectStore(RECOVERY_STORE);
        const key = slotKey(keyScope, kind);
        const epoch = store.get(epochKey(keyScope.accountId));
        const read = store.get(key);
        let value: Result<T> = { status: 'unavailable' };
        transaction.oncomplete = () => resolve(value);
        transaction.onabort = () => resolve({ status: 'unavailable' });
        read.onsuccess = () => {
          try {
            if (!isCurrent() || readEpoch(epoch.result) !== keyScope.accountEpoch) {
              value = { status: 'stale' };
              return;
            }
            value = action(read.result ?? empty, next => { store.put(next, key); }, keyScope);
          } catch { transaction.abort(); }
        };
      });
      return isCurrent() ? result : { status: 'stale' };
    } finally { db.close(); }
  } catch { return { status: 'unavailable' }; }
}

export function readPaymentDraft(scope: Scope, isCurrent: () => boolean) {
  return access<Slot>(scope, isCurrent, false, (slot, _put, captured) => {
    if (slot.draft) {
      const { ownership, entry } = slot.draft;
      if (ownership.accountId !== captured.accountId || ownership.tripId !== captured.tripId
        || ownership.entryId !== captured.entryId || ownership.revision !== slot.revision
        || parsePaymentRecoveryDraft(entry)?.id !== captured.entryId) return { status: 'unavailable' };
    }
    return { status: 'current', value: slot };
  });
}

type TripScope = Omit<Scope, 'entryId'>;
type DraftSummary = Readonly<{ entryId: string; savedAt: string; revision: string }>;
type DraftPage = Readonly<{ drafts: readonly DraftSummary[]; afterEntryId: string | null }>;
const discoveryPageSize = 25;

/**
 * Read one bounded page for an authenticated account and trip. Return only
 * chooser metadata; restoring still requires reading and validating the exact
 * selected revision separately. An empty page can have more keys (vacancies).
 */
async function listTypedDrafts(scope: TripScope, afterEntryId: string | null, isCurrent: () => boolean,
  kind: 'payment' | 'receipt-upload', validEntry: (entry: unknown, id: string) => boolean): Promise<Result<DraftPage>> {
  const captured = { ...scope };
  if (!captured.accountId || !captured.tripId || !isCurrent()) return { status: 'stale' };
  const tuple = [captured.accountId, captured.tripId, kind];
  const start = slotNamespace + JSON.stringify(tuple).slice(0, -1);
  try {
    const db = await openRecovery();
    try {
      const result = await new Promise<Result<DraftPage>>(resolve => {
        const tx = db.transaction(RECOVERY_STORE);
        const store = tx.objectStore(RECOVERY_STORE);
        const epoch = store.get(epochKey(captured.accountId));
        const drafts: DraftSummary[] = [];
        let value: Result<DraftPage> = { status: 'stale' };
        tx.oncomplete = () => resolve(value);
        tx.onabort = () => resolve({ status: 'unavailable' });
        epoch.onsuccess = () => {
          try {
            if (!isCurrent() || readEpoch(epoch.result) !== captured.accountEpoch) return;
            const lower = afterEntryId === null ? start + ',' : slotKey({ ...captured, entryId: afterEntryId }, kind);
            const request = store.openCursor(IDBKeyRange.bound(lower, start + '-', afterEntryId !== null, true));
            let count = 0;
            let last: string | null = null;
            request.onsuccess = () => {
              try {
                if (!isCurrent()) return;
                const cursor = request.result;
                if (!cursor) { value = { status: 'current', value: { drafts, afterEntryId: null } }; return; }
                if (count === discoveryPageSize) {
                  value = { status: 'current', value: { drafts, afterEntryId: last } };
                  return;
                }
                if (typeof cursor.key !== 'string') throw Error('Invalid draft key');
                const key = JSON.parse(cursor.key.slice(slotNamespace.length));
                const entryId: unknown = Array.isArray(key) ? key[3] : undefined;
                if (typeof entryId !== 'string' || !entryId
                  || slotKey({ ...captured, entryId }, kind) !== cursor.key) throw Error('Invalid draft key');
                count++;
                last = entryId;
                const slot: Slot = cursor.value;
                const draft = slot?.draft;
                if (draft && typeof slot.revision === 'string' && slot.revision
                  && draft.ownership?.accountId === captured.accountId && draft.ownership.tripId === captured.tripId
                  && draft.ownership.entryId === entryId && draft.ownership.revision === slot.revision
                  && validEntry(draft.entry, entryId)
                  && typeof draft.savedAt === 'string' && Number.isFinite(Date.parse(draft.savedAt))) {
                  drafts.push({ entryId, savedAt: draft.savedAt, revision: slot.revision });
                }
                cursor.continue();
              } catch { tx.abort(); }
            };
          } catch { tx.abort(); }
        };
      });
      return isCurrent() ? result : { status: 'stale' };
    } finally { db.close(); }
  } catch { return { status: 'unavailable' }; }
}

export function listPaymentDrafts(scope: TripScope, afterEntryId: string | null, isCurrent: () => boolean) {
  return listTypedDrafts(scope, afterEntryId, isCurrent, 'payment', (entry, id) => parsePaymentRecoveryDraft(entry)?.id === id);
}

export function listReceiptUploadDrafts(scope: TripScope, afterEntryId: string | null, isCurrent: () => boolean, validEntry: (entry: unknown, id: string) => boolean) {
  return listTypedDrafts(scope, afterEntryId, isCurrent, 'receipt-upload', validEntry);
}

export function checkpointPaymentDraft(scope: Scope, expectedRevision: string | null, draft: unknown, isCurrent: () => boolean): Promise<Result<string>> {
  const entry = parsePaymentRecoveryDraft(draft);
  if (!entry || entry.id !== scope.entryId) return Promise.resolve({ status: 'stale' });
  return access<string>(scope, isCurrent, true, (slot, put, captured) => {
    if (slot.revision !== expectedRevision) return { status: 'stale' };
    const revision = 'generation:' + crypto.randomUUID();
    put({ revision, draft: { savedAt: new Date().toISOString(), entry, ownership: { accountId: captured.accountId, tripId: captured.tripId, entryId: captured.entryId, revision } } });
    return { status: 'current', value: revision };
  });
}

/**
 * Clear only the explicitly discarded version. Retain a vacancy revision so
 * a tab that read the never-used slot cannot republish after a discard.
 * Save acknowledgements and sign-out are deliberately not wired in this slice.
 */
export function discardPaymentDraft(scope: Scope, expectedRevision: string, isCurrent: () => boolean) {
  return access<string>(scope, isCurrent, true, (slot, put) => {
    if (!slot.draft || slot.revision !== expectedRevision) return { status: 'stale' };
    const revision = 'vacant:' + crypto.randomUUID();
    put({ revision, draft: null });
    return { status: 'current', value: revision };
  });
}

// Receipt recovery uses the same logout epoch and account-range deletion.
// A read is distinct from an explicit compare-and-swap to an empty slot.
function scopedReceiptSlot(kind: 'receipt' | 'receipt-upload' | 'saved-receipt', scope: Scope, isCurrent: () => boolean,
  change?: { expected: string | null; entry: unknown | null }) {
  return access<Slot<unknown>, unknown>(scope, isCurrent, !!change, (slot, put, captured) => {
    const owner = slot.draft?.ownership;
    if (slot.draft && (!owner || owner.accountId !== captured.accountId || owner.tripId !== captured.tripId ||
      owner.entryId !== captured.entryId || owner.revision !== slot.revision || !slot.revision)) return { status: 'unavailable' };
    if (!change) return { status: 'current', value: slot };
    if (change.expected !== slot.revision) return { status: 'stale' };
    const revision = (change.entry ? 'generation:' : 'vacant:') + crypto.randomUUID();
    const next = { revision, draft: change.entry ? { savedAt: new Date().toISOString(), entry: change.entry,
      ownership: { accountId: captured.accountId, tripId: captured.tripId, entryId: captured.entryId, revision } } : null };
    put(next);
    return { status: 'current', value: next };
  }, kind);
}

export function receiptSlot(scope: Scope, isCurrent: () => boolean, change?: { expected: string | null; entry: unknown | null }) {
  return scopedReceiptSlot('receipt', scope, isCurrent, change);
}

export function receiptUploadSlot(scope: Scope, isCurrent: () => boolean, change?: { expected: string | null; entry: unknown | null }) {
  return scopedReceiptSlot('receipt-upload', scope, isCurrent, change);
}

// A saved expense can have exactly the same ID as a draft whose scan it
// consumed. Keep their generations independent within the account epoch.
export function savedReceiptSlot(scope: Scope, isCurrent: () => boolean, change?: { expected: string | null; entry: unknown | null }) {
  return scopedReceiptSlot('saved-receipt', scope, isCurrent, change);
}
