'use client';
import { t as uiText } from '@/lib/ui-language';

import { useCallback, useEffect, useRef, useState } from 'react';
import { currencyAmountLimit } from '@/lib/currency-policy';
import { CURRENCIES, type Ledger } from '@/lib/model';
import {
  offlineStore,
  type OfflineContext,
  type OfflineExpense,
} from '@/lib/offline-store';
import OfflineEntryEditor from './offline-entry-editor';
import { useConfirmation } from './confirmation-dialog';
import { prepareReceiptImage } from './receipt-capture';
import { financialFormatHeaders, refusedFinancialFormat } from '@/lib/financial-format';
import { formatMoney } from '@/lib/money-format';
import { requestOfflinePersistence } from '@/lib/offline-persistence';

export default function OfflineCapture({
  accountId,
  name,
  ledger,
  onSynced,
  showControls,
  onReview,
}: {
  accountId: string;
  name: string;
  ledger: Ledger;
  onSynced: () => Promise<void>;
  showControls: boolean;
  onReview: (tripId: string) => void;
}) {
  const [editing, setEditing] = useState<OfflineExpense | null>(null);
  const { confirm, confirming, dialog } = useConfirmation(accountId);
  const editingId = useRef<string | null>(null);
  const toggling = useRef(false);
  const [enabled, setEnabled] = useState(false),
    [entries, setEntries] = useState<OfflineExpense[]>([]),
    [busy, setBusy] = useState(false),
    [changingOffline, setChangingOffline] = useState(false),
    [message, setMessage] = useState('');
  const syncedCallback = useRef(onSynced);
  useEffect(() => {
    syncedCallback.current = onSynced;
  }, [onSynced]);
  const running = useRef(false),
    current = useRef(accountId);
  useEffect(() => {
    current.current = accountId;
    return () => {
      current.current = '';
    };
  }, [accountId]);
  const refresh = useCallback(async () => {
    const store = await offlineStore(),
      active = await store.operation<{ accountId: string } | undefined>(
        'settings',
        'get',
        'active',
      );
    if (active && active.accountId !== accountId) {
      await store.operation('contexts', 'delete', active.accountId);
      await store.operation('settings', 'delete', 'active');
    }
    const rows = await store.operation<OfflineExpense[]>('queue', 'getAll');
    if (current.current === accountId) {
      setEnabled(active?.accountId === accountId);
      setEntries(rows.filter((entry) => entry.accountId === accountId));
    }
  }, [accountId]);
  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    void offlineStore()
      .then((store) =>
        store.operation('contexts', 'put', {
          accountId,
          name,
          trips: ledger.trips.map(({ id, name, kind, currency, members }) => ({
            id,
            name,
            kind,
            currency,
            members: members.map(
              ({ id, name, userId, weight, joinedOn, leftOn, retired }) => ({
                id,
                name,
                userId,
                weight,
                joinedOn,
                leftOn,
                retired,
              }),
            ),
          })),
          currencies: CURRENCIES.map(currency => ({ ...currency, limit: currencyAmountLimit(currency.code) })),
        } satisfies OfflineContext),
      )
      .catch(() =>
        setMessage('Offline holiday details could not be refreshed.'),
      );
  }, [enabled, accountId, name, ledger]);
  // R01: once the server has refused this bundle's money format (426), the bundle is out of date. Queued entries
  // stay on this device and are not retried automatically (window focus and reconnect would only be refused again)
  // until the page is reloaded, which brings the current bundle. A person pressing Sync still gets the explanation.
  const stale = useRef(false);
  const sync = useCallback(async (manual = false) => {
    if (running.current || !navigator.onLine) return;
    if (stale.current && !manual) return;
    running.current = true;
    setBusy(true);
    const run = async () => {
      const store = await offlineStore(),
        rows = await store.operation<OfflineExpense[]>('queue', 'getAll');
      if (!store.isCurrent) throw Error('Reload TripTab before syncing pending entries.');
      const pending = rows.filter(entry => entry.accountId === accountId);
      if (!pending.length || current.current !== accountId) return;
      setMessage('');
      let saved = 0;
      let blocked = '';
      try {
        for (let queued of pending) {
          if (current.current !== accountId) return;
          if (editingId.current === queued.id || !await store.isCurrent(queued)) continue;
          if (queued.photo && queued.receiptId) {
            const check = await fetch(
              `/api/receipt?id=${encodeURIComponent(queued.receiptId)}`,
              { headers: { 'X-TripTab-Account': accountId } },
            );
            await check.body?.cancel();
            if (check.status === 404 && queued.receiptAttempt) {
              throw Error('The saved receipt photo is no longer available. Review the pending expense before continuing.');
            }
            if (check.status === 404) {
              queued = await store.replace(queued, { ...queued, receiptId: undefined });
            } else if (!check.ok)
              throw Error('Sign in again to check the queued receipt photo.');
          }
          if (queued.photo && !queued.receiptId) {
            if (!store.receiptReplay) throw Error('Reload TripTab before syncing receipt photos.');
            if (!queued.receiptAttempt) {
              const image = await prepareReceiptImage(
                new File([queued.photo], 'Offline receipt', { type: queued.photo.type }),
              );
              if (current.current !== accountId || editingId.current === queued.id) continue;
              // Commit the actual upload bytes and reference before any network write.
              // Only one tab can checkpoint this revision; later tabs replay it unchanged.
              queued = await store.replace(queued, {
                ...queued, receiptUploadPhoto: image, receiptAttempt: `${Date.now()}.${crypto.randomUUID()}`,
              });
            }
            if (!queued.receiptUploadPhoto || !queued.receiptAttempt || !await store.isCurrent(queued)
              || current.current !== accountId || editingId.current === queued.id) continue;
            const response = await fetch(
              `/api/receipt?tripId=${encodeURIComponent(queued.tripId)}`,
              {
                method: 'PUT',
                headers: {
                  'Content-Type': queued.receiptUploadPhoto.type,
                  'X-TripTab-Account': accountId,
                  'X-TripTab-Receipt-Attempt': queued.receiptAttempt,
                },
                body: queued.receiptUploadPhoto,
              },
            );
            if (response.status === 405) throw Error('Receipt sync needs a newer server. Your pending expense is still on this device.');
            const body = (await response.json()) as {
              receiptId?: string;
              error?: string;
            };
            if (!response.ok || typeof body.receiptId !== 'string' || !body.receiptId)
              throw Error(
                body.error || 'The queued receipt photo could not be uploaded.',
              );
            queued = await store.replace(queued, { ...queued, receiptId: body.receiptId });
          }
          if (editingId.current === queued.id || !await store.isCurrent(queued)) continue;
          if (current.current !== accountId) return;
          const response = await fetch('/api/offline-expenses', {
            method: 'POST',
            headers: financialFormatHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({
              accountId,
              tripId: queued.tripId,
              expense: {
                ...queued.expense,
                ...(queued.receiptId ? { receiptId: queued.receiptId } : {}),
              },
            }),
          });
          const body = (await response.json().catch(() => null)) as {
            error?: unknown;
            saved?: unknown;
            receiptId?: unknown;
          } | null;
          const error = typeof body?.error === 'string' ? body.error : undefined;
          const receiptId = body?.receiptId;
          if (refusedFinancialFormat(response)) stale.current = true;
          // Any refusal, a 426 included, leaves this entry queued: it is deleted only after the server saved it.
          if (response.status === 409 && (error === 'This holiday is unavailable or archived. Restore it before syncing.'
            || error === 'This queued entry was already saved with different details. Review it before discarding the pending copy.')) {
            blocked ||= error;
            continue;
          }
          if (!response.ok)
            throw Error(error || 'The queued expense could not be synced.');
          // A proxy or interrupted response can return 2xx without confirming
          // the write. Retain the entry and photo until the server acknowledges
          // the stable expense ID's save and any expected receipt attachment.
          if (body?.saved !== true
            || (receiptId !== undefined && (typeof receiptId !== 'string' || !receiptId.trim()))
            || (queued.receiptId && receiptId === undefined)) {
            throw Error('TripTab didn’t confirm this expense synced. It’s still on this device.');
          }
          saved++;
          // The server may have saved an older version while another tab edited
          // this row. Never delete a newer local edit with that acknowledgement.
          await store.remove(queued);
          if (queued.receiptId && receiptId !== queued.receiptId)
            await fetch(
              `/api/receipt?id=${encodeURIComponent(queued.receiptId)}`,
              { method: 'DELETE', headers: { 'X-TripTab-Account': accountId } },
            ).catch(() => {});
        }
      } finally {
        if (current.current === accountId && saved) await syncedCallback.current();
      }
      if (current.current === accountId && blocked) setMessage(blocked);
      else if (current.current === accountId && saved) {
        setMessage(saved === 1 ? '1 expense synced.' : uiText('{count} expenses synced.', { count: saved }));
      }
    };
    try {
      if (navigator.locks)
        await navigator.locks.request(`triptab-offline-sync:${accountId}`, run);
      else await run();
    } catch (cause) {
      if (current.current === accountId)
        setMessage(
          cause instanceof Error
            ? cause.message
            : 'Sync did not finish. Pending entries remain on this device.',
        );
    } finally {
      running.current = false;
      if (current.current === accountId) {
        setBusy(false);
        await refresh().catch(() => {});
      }
    }
  }, [accountId, refresh]);
  useEffect(() => {
    const online = () => void sync();
    window.addEventListener('online', online);
    window.addEventListener('focus', online);
    void sync();
    return () => {
      window.removeEventListener('online', online);
      window.removeEventListener('focus', online);
    };
  }, [sync]);
  async function discardPending(entry: OfflineExpense) {
    const amount = formatMoney(entry.expense.items[0].amount, entry.expense.currency);
    if (!await confirm({
      title: 'Discard pending expense?',
      message: uiText('“{title}” · {amount} · {photo}. This removes the pending copy from this device.', {
        title: entry.expense.title, amount, photo: entry.photo ? uiText('Photo attached') : uiText('No photo attached'),
      }),
      confirmLabel: 'Discard expense',
      destructive: true,
    })) return;
    try {
      const store = await offlineStore();
      const remove = async () => {
        if (current.current !== entry.accountId) return;
        if (!store.remove) throw Error('Reload TripTab before discarding pending entries.');
        // Use the version shown in the confirmation, even if sync has since
        // uploaded its photo, edited the checkpoint or removed the row.
        await store.remove(entry);
        if (current.current === accountId) setMessage('Pending expense discarded.');
      };
      if (navigator.locks) await navigator.locks.request(`triptab-offline-sync:${entry.accountId}`, remove);
      else if (!running.current) await remove();
      else throw Error('Sync is still running. Review pending entries before discarding.');
    } catch (error) {
      if (current.current === accountId)
        setMessage(error instanceof Error ? error.message : 'Could not discard this expense.');
    } finally {
      if (current.current === accountId) await refresh().catch(() => {});
    }
  }
  if (!showControls && !entries.length && !editing && !confirming)
    return message ? <p role="status" className="saved-banner">{uiText(message)}</p> : null;
  return (
    <section className="panel offline-capture">
      <h3>{uiText('Offline expense capture')}</h3>
      <p className="footnote">
        {uiText(
          'Keep holiday names and travellers on this device. New expenses and receipt photos wait here until you open TripTab while connected.',
        )}
      </p>
      <button
        className="quiet"
        disabled={busy || changingOffline}
        onClick={async () => {
          if (toggling.current) return;
          toggling.current = true;
          setChangingOffline(true);
          // Call during the opt-in gesture, before opening IndexedDB. Browsers
          // may require activation. Denial must not prevent local capture.
          const persistence = enabled ? undefined : requestOfflinePersistence(navigator.storage);
          try {
            const store = await offlineStore();
            if (enabled) {
              await store.operation('settings', 'delete', 'active');
              await store.operation('contexts', 'delete', accountId);
              setEnabled(false);
            } else {
              await store.operation('contexts', 'put', {
                accountId,
                name,
                trips: ledger.trips.map(({ id, name, kind, currency, members }) => ({
                  id,
                  name,
                  kind,
                  currency,
                  members: members.map(
                    ({
                      id,
                      name,
                      userId,
                      weight,
                      joinedOn,
                      leftOn,
                      retired,
                    }) => ({
                      id,
                      name,
                      userId,
                      weight,
                      joinedOn,
                      leftOn,
                      retired,
                    }),
                  ),
                })),
                currencies: CURRENCIES.map(currency => ({ ...currency, limit: currencyAmountLimit(currency.code) })),
              });
              await store.operation('settings', 'put', {
                key: 'active',
                session: crypto.randomUUID(),
                accountId,
              });
              setEnabled(true);
            }
            const storage = await persistence;
            if (current.current !== accountId) return;
            setMessage(enabled
              ? 'Offline capture disabled. Pending expenses are retained.'
              : storage === 'granted'
                ? 'Offline capture enabled. The browser granted persistent storage. Clearing site data still removes unsynced entries.'
                : storage === 'not-granted'
                  ? 'Offline capture enabled. The browser did not grant persistent storage. Sync pending entries before relying on them.'
                  : 'Offline capture enabled. Persistent storage is unavailable in this browser. Sync pending entries before relying on them.');
          } catch {
            if (current.current === accountId) setMessage('This browser could not change offline capture.');
          } finally {
            toggling.current = false;
            if (current.current === accountId) setChangingOffline(false);
          }
        }}
      >
        {enabled ? uiText('Disable on this device') : uiText('Enable on this device')}
      </button>
      {enabled && (
        // eslint-disable-next-line @next/next/no-html-link-for-pages -- The static offline shell must use a full service-worker navigation, not Next routing.
        <a className="quiet" href="/offline">
          {uiText('Open capture form')}
        </a>
      )}
      {entries.length > 0 && (
        <>
          <p role="status">
            {entries.length}
            {uiText(' pending expenses for this account.')}
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => void sync(true)}
          >
            {busy ? uiText('Syncing…') : uiText('Sync pending expenses')}
          </button>
          <details>
            <summary>{uiText('Review pending entries')}</summary>
            <ul>
              {entries.map((entry) => (
                <li key={entry.id}>
                  {entry.expense.title} · {entry.expense.date} ·{' '}
                  {(entry.expense.items[0].amount / 100).toFixed(2)}{' '}
                  {entry.expense.currency}
                  <div className="offline-entry-actions">
                    <button
                      type="button"
                      className="quiet"
                      disabled={busy}
                      onClick={() => {
                        editingId.current = entry.id;
                        setEditing(entry);
                      }}
                    >
                      {uiText('Edit pending')}
                    </button>
                    <button
                      type="button"
                      className="quiet"
                      onClick={() => onReview(entry.tripId)}
                    >
                      {uiText('Review holiday')}
                    </button>
                    <button
                      type="button"
                      className="danger quiet"
                      disabled={busy}
                      onClick={() => void discardPending(entry)}
                    >
                      {uiText('Discard')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </details>
        </>
      )}
      {message && (
        <p role="status" className="footnote">
          {uiText(message)}
        </p>
      )}
      {editing && (
        <OfflineEntryEditor
          entry={editing}
          trip={ledger.trips.find((trip) => trip.id === editing.tripId)}
          onClose={() => {
            editingId.current = null;
            setEditing(null);
          }}
          onSaved={refresh}
        />
      )}
      {dialog}
    </section>
  );
}
