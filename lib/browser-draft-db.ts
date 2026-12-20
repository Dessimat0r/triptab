const RECOVERY_DB = 'triptab-manual-recovery';
export const RECOVERY_STORE = 'drafts';

export function openRecovery(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(RECOVERY_DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(RECOVERY_STORE);
    open.onerror = () => reject(open.error);
    let blocked = false;
    open.onblocked = () => { blocked = true; reject(new Error('Recovery database is blocked')); };
    open.onsuccess = () => { if (blocked) open.result.close(); else resolve(open.result); };
  });
}
