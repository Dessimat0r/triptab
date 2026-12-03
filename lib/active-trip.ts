/** Store only an opaque selection; access always comes from the current ledger. */
type SelectionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const storageKey = (accountId: string) => `triptab:selected:${accountId}`;

export function readActiveTrip(storage: SelectionStorage | undefined, accountId: string): string {
  if (!accountId) return '';
  try { return storage?.getItem(storageKey(accountId)) ?? ''; } catch { return ''; }
}

export function rememberActiveTrip(storage: SelectionStorage | undefined, accountId: string, tripId: string): void {
  if (!accountId) return;
  try {
    if (tripId) storage?.setItem(storageKey(accountId), tripId);
    else storage?.removeItem(storageKey(accountId));
  } catch { /* Selection still works for this tab when storage is unavailable. */ }
}
