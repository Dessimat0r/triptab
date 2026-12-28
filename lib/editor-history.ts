// Keep a single same-document history entry above the committed section while
// an expense/payment editor is open. Back uses the same close handler as X or
// Escape, including its dirty and in-flight guards. No editor or account data
// is stored in history, and Forward never reopens an old editor.
import { isTripSectionPathname } from './trip-routes';

const markerKey = '__triptabEditorBack';
// A previous document's marker may survive a reload. Do not traverse back
// into that previous document when closing a newly opened/recovered editor.
const documentId = Date.now().toString(36) + ':' + Math.random().toString(36).slice(2);
type Marker = { url: string; id: string; documentId: string; closed?: true };
let active: { marker: Marker; close: () => void } | null = null;
let counter = 0;
let clearInactiveGuard: (() => void) | undefined;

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

function write(current: Marker, replace = false) {
  const state = withoutEditorHistoryMarker(window.history.state);
  window.history[replace ? 'replaceState' : 'pushState']({ ...(state && typeof state === 'object' ? state : {}), [markerKey]: current }, '', current.url);
}

// A committed navigation replaces the guard and cancels its skipped-entry
// listener. In particular, a later Back into that section must not skip it.
export function consumeEditorHistoryEntry(): boolean {
  const current = currentEditorHistoryEntry();
  if (current) clearInactiveGuard?.();
  return current;
}

function armClosedGuard(entry: Marker) {
  clearInactiveGuard?.();
  const clear = () => {
    window.removeEventListener('popstate', onPopState);
    if (clearInactiveGuard === clear) clearInactiveGuard = undefined;
  };
  const onPopState = () => {
    clear();
    // This was an intentional Back from the closed guard. Skip the duplicate
    // committed section, not a different destination or a Forward entry.
    if (currentUrl() === entry.url && !marker(window.history.state)) window.history.back();
  };
  clearInactiveGuard = clear;
  window.addEventListener('popstate', onPopState);
}

export function watchEditorBack(close: () => void) {
  if (!isTripSectionPathname(window.location.pathname)) return () => {};
  clearInactiveGuard?.();
  const url = currentUrl();
  let existing = marker(window.history.state);
  if (existing && existing.documentId !== documentId) {
    try { window.history.replaceState(withoutEditorHistoryMarker(window.history.state), '', url); }
    catch { return () => {}; }
    existing = undefined;
  }
  // A reload or Forward to an old entry must not restore an editor. If the
  // person explicitly opens a new one there, reuse the existing entry.
  const entry: Marker = existing?.url === url ? { url, id: existing.id, documentId } : { url, id: String(++counter), documentId };
  // Some embedded contexts disallow history mutation. The normal X/Escape
  // close paths must remain usable even when Back cannot be enhanced.
  try { if (!sameMarker(existing, entry)) write(entry); else if (existing?.closed) write(entry, true); } catch { return () => {}; }
  const registration = { marker: entry, close };
  active = registration;

  function onPopState() {
    if (active !== registration || currentUrl() !== entry.url || sameMarker(marker(window.history.state), entry)) return;
    // The previous entry is the same committed section. Restore one guard
    // before offering Close; Keep editing must not consume the next Back.
    try { write(entry); } catch { /* still offer the ordinary guarded close */ }
    registration.close();
  }
  window.addEventListener('popstate', onPopState);
  return () => {
    window.removeEventListener('popstate', onPopState);
    if (active !== registration) return;
    active = null;
    // Closing must not initiate a browser traversal. A receipt save or the
    // next explicit navigation may occur immediately after this cleanup; an
    // asynchronous history.back() here can cancel that navigation.
    if (currentUrl() !== entry.url || !sameMarker(marker(window.history.state), entry)) return;
    try {
      write({ ...entry, closed: true }, true);
      armClosedGuard(entry);
    } catch { /* no asynchronous navigation, even if mutation is refused */ }
  };
}
