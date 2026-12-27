// Keep a single same-document history entry above the committed section while
// an expense/payment editor is open. Back uses the same close handler as X or
// Escape, including its dirty and in-flight guards. No editor or account data
// is stored in history, and Forward never reopens an old editor.
import { isTripSectionPathname } from './trip-routes';

const markerKey = '__triptabEditorBack';
// A previous document's marker may survive a reload. Do not traverse back
// into that previous document when closing a newly opened/recovered editor.
const documentId = Date.now().toString(36) + ':' + Math.random().toString(36).slice(2);
type Marker = { url: string; id: string; documentId: string };
let active: { marker: Marker; close: () => void } | null = null;
let counter = 0;
let pendingCleanup: Marker | undefined;

function marker(state: unknown): Marker | undefined {
  if (!state || typeof state !== 'object') return;
  const value = (state as Record<string, unknown>)[markerKey];
  if (!value || typeof value !== 'object') return;
  const candidate = value as Partial<Marker>;
  if (typeof candidate.url === 'string' && typeof candidate.id === 'string' && typeof candidate.documentId === 'string') return candidate as Marker;
}

function currentUrl() {
  return window.location.pathname + window.location.search + window.location.hash;
}

export function withoutEditorHistoryMarker(state: unknown): unknown {
  if (!marker(state)) return state;
  const next = { ...(state as Record<string, unknown>) };
  delete next[markerKey];
  return next;
}

function sameMarker(left: Marker | undefined, right: Marker) {
  return left?.id === right.id && left.documentId === right.documentId;
}

export function currentEditorHistoryEntry(): boolean {
  const current = marker(window.history.state);
  return current?.documentId === documentId && current.url === currentUrl();
}

function push(current: Marker) {
  const state = withoutEditorHistoryMarker(window.history.state);
  window.history.pushState({ ...(state && typeof state === 'object' ? state : {}), [markerKey]: current }, '', current.url);
}

export function watchEditorBack(close: () => void) {
  if (!isTripSectionPathname(window.location.pathname)) return () => {};
  const url = currentUrl();
  let existing = marker(window.history.state);
  if (existing && existing.documentId !== documentId) {
    try { window.history.replaceState(withoutEditorHistoryMarker(window.history.state), '', url); }
    catch { return () => {}; }
    existing = undefined;
  }
  // A reload or Forward to an old entry must not restore an editor. If the
  // person explicitly opens a new one there, reuse the existing entry.
  const entry = existing?.url === url ? existing : { url, id: String(++counter), documentId };
  // Some embedded contexts disallow history mutation. The normal X/Escape
  // close paths must remain usable even when Back cannot be enhanced.
  try { if (existing !== entry) push(entry); } catch { return () => {}; }
  const registration = { marker: entry, close };
  // A previous editor may have requested its asynchronous history cleanup
  // just before this editor opened. That traversal is not another Back tap.
  let ignoreCleanupTraversal = sameMarker(pendingCleanup, entry);
  active = registration;

  function onPopState() {
    if (active !== registration || currentUrl() !== entry.url || sameMarker(marker(window.history.state), entry)) return;
    // The previous entry is the same committed section. Restore one guard
    // before offering Close; Keep editing must not consume the next Back.
    try { push(entry); } catch { /* still offer the ordinary guarded close */ }
    if (ignoreCleanupTraversal) { ignoreCleanupTraversal = false; return; }
    registration.close();
  }
  window.addEventListener('popstate', onPopState);
  return () => {
    window.removeEventListener('popstate', onPopState);
    if (active !== registration) return;
    active = null;
    // React can replace an editor in the same commit (or replay effects in
    // development). Let a new registration adopt the entry before removing it.
    queueMicrotask(() => {
      if (active || currentUrl() !== entry.url || !sameMarker(marker(window.history.state), entry)) return;
      pendingCleanup = entry;
      const finished = () => { if (sameMarker(pendingCleanup, entry)) pendingCleanup = undefined; };
      window.addEventListener('popstate', finished, { once: true });
      try { window.history.back(); } catch {
        window.removeEventListener('popstate', finished);
        finished(); // do not surface cleanup failure to the form
      }
    });
  };
}
