// Persistence is origin-wide and does not survive an explicit site-data
// clear. Ask only from the action that opts in to offline capture.
export async function requestOfflinePersistence(storage?: Pick<StorageManager, 'persist'>) {
  try {
    if (typeof storage?.persist !== 'function') return 'unavailable' as const;
    return await storage.persist() ? 'granted' as const : 'not-granted' as const;
  } catch {
    return 'unavailable' as const;
  }
}
