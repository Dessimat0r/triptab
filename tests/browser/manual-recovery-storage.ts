import type { Page } from '@playwright/test';

export function sharedRecoveryRecord(page: Page, key: string): Promise<string | null> {
  return page.evaluate(key => new Promise<string | null>((resolve, reject) => {
    const open = indexedDB.open('triptab-manual-recovery', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('drafts');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction('drafts');
      const get = tx.objectStore('drafts').get(key);
      tx.oncomplete = () => {
        db.close();
        resolve(get.result?.record ? JSON.stringify(get.result.record) : null);
      };
      tx.onabort = () => { db.close(); reject(tx.error); };
    };
  }), key);
}
