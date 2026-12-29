import type { Expense, Trip } from './model';

export type OfflineExpense = {
  id: string;
  accountId: string;
  tripId: string;
  expense: Expense;
  photo?: Blob;
  receiptId?: string;
  receiptAttempt?: string;
  receiptUploadPhoto?: Blob;
  createdAt: number;
  revision?: string;
};
export type OfflineContext = {
  accountId: string;
  name: string;
  trips: Pick<Trip, 'id' | 'name' | 'kind' | 'currency' | 'members'>[];
  currencies: readonly { code: string; name: string; limit?: number }[];
};
type CaptureApproval = { revision?: string; entries: OfflineExpense[]; photos: string[] };
type Store = {
  receiptReplay?: true;
  clearCapture?: (accountId: string, approved?: CaptureApproval) => Promise<void>;
  operation: <T>(
    store: string,
    method: 'get' | 'getAll' | 'put' | 'delete',
    value?: unknown,
  ) => Promise<T>;
  enqueue: (entry: OfflineExpense, sharedId?: string) => Promise<OfflineExpense>;
  replace: (expected: OfflineExpense, entry: OfflineExpense) => Promise<OfflineExpense>;
  remove: (expected: OfflineExpense) => Promise<void>;
  isCurrent: (expected: OfflineExpense) => Promise<boolean>;
  receivePhoto: (file: Blob) => Promise<string>;
};
declare global {
  interface Window {
    TripTabOffline?: Store;
  }
}
let pending: Promise<Store> | undefined;
export function offlineStore(): Promise<Store> {
  if (window.TripTabOffline) return Promise.resolve(window.TripTabOffline);
  if (!pending)
    pending = new Promise<Store>((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/offline-store.js';
      script.onload = () =>
        window.TripTabOffline
          ? resolve(window.TripTabOffline)
          : reject(Error('Offline capture is unavailable.'));
      script.onerror = () => {
        pending = undefined;
        reject(Error('Offline capture is unavailable.'));
      };
      document.head.appendChild(script);
    });
  return pending;
}
export async function inspectOfflineWork(accountId: string) {
  const store = await offlineStore();
  const slot = await store.operation<{ draft?: unknown; revision?: string } | undefined>('settings', 'get', 'capture:' + accountId);
  const entries = (await store.operation<OfflineExpense[]>('queue', 'getAll')).filter(entry => entry.accountId === accountId);
  const photos = (await store.operation<{ id: string }[]>('shared', 'getAll')).map(row => row.id);
  const count = entries.length + Number(!!slot?.draft) + photos.length;
  return { count, revision: slot?.revision, entries, photos };
}

export async function clearOfflineContext(accountId: string, approved?: CaptureApproval) {
  const store = await offlineStore();
  if (store.clearCapture) return store.clearCapture(accountId, approved);
  // An older bundle cannot atomically compare revisions. Retain unsynced work.
  if (!approved) await store.operation('settings', 'delete', 'capture:' + accountId);
  await store.operation('contexts', 'delete', accountId);
  const active = await store.operation<{ accountId: string } | undefined>(
    'settings',
    'get',
    'active',
  );
  await store.operation('contexts', 'delete', accountId);
  if (active && active.accountId !== accountId) return;
  await store.operation('settings', 'delete', 'active');
  if (approved) return;
  const photos = await store.operation<{ id: string }[]>('shared', 'getAll');
  for (const photo of photos)
    await store.operation('shared', 'delete', photo.id);
}

export async function eraseAccountCapture(accountId: string) {
  const store = await offlineStore();
  if (store.clearCapture) return store.clearCapture(accountId);
  const entries = await store.operation<OfflineExpense[]>('queue', 'getAll');
  for (const entry of entries.filter((entry) => entry.accountId === accountId))
    await store.operation('queue', 'delete', entry.id);
  await clearOfflineContext(accountId);
}
