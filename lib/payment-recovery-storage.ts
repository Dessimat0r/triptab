import { openRecovery, RECOVERY_STORE } from './browser-draft-db';
import { parsePaymentRecoveryDraft, type PaymentRecoveryDraft } from './payment-recovery';
import type { UnsavedEntryOwnership } from './unsaved-entry';

type Scope = Readonly<{ accountId: string; tripId: string; entryId: string }>;
type RecordValue = { savedAt: string; entry: PaymentRecoveryDraft; ownership: UnsavedEntryOwnership };
type Slot = { revision: string | null; draft: RecordValue | null };
type Result<T> = { status: 'current'; value: T } | { status: 'stale' | 'unavailable' };
const empty: Slot = { revision: null, draft: null };

// Use the existing object store without a schema upgrade. This namespace
// cannot match the old expense key, even with identical account/trip/ID.
const slotKey = ({ accountId, tripId, entryId }: Scope) =>
  'triptab:unsaved-entry:typed:v1:' + JSON.stringify([accountId, tripId, 'payment', entryId]);

async function access<T>(
  scope: Scope, isCurrent: () => boolean, write: boolean,
  action: (slot: Slot, put: (slot: Slot) => void, scope: Scope) => Result<T>,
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
        const key = slotKey(keyScope);
        const read = store.get(key);
        let value: Result<T> = { status: 'unavailable' };
        transaction.oncomplete = () => resolve(value);
        transaction.onabort = () => resolve({ status: 'unavailable' });
        read.onsuccess = () => {
          try {
            if (!isCurrent()) {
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

export function checkpointPaymentDraft(scope: Scope, expectedRevision: string | null, draft: unknown, isCurrent: () => boolean): Promise<Result<string>> {
  const entry = parsePaymentRecoveryDraft(draft);
  if (!entry || entry.id !== scope.entryId) return Promise.resolve({ status: 'stale' });
  return access<string>(scope, isCurrent, true, (slot, put, captured) => {
    if (slot.revision !== expectedRevision) return { status: 'stale' };
    const revision = 'generation:' + crypto.randomUUID();
    put({ revision, draft: { savedAt: new Date().toISOString(), entry, ownership: { ...captured, revision } } });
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
