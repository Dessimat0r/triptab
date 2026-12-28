'use client';

import { useEffect, useRef, type ReactNode, type RefObject } from 'react';
import { useVisualViewportBounds } from '@/components/visual-viewport';
import { watchEditorBack } from '@/lib/editor-history';

type ModalLayer = { root: HTMLElement; revealKeyboardFocus: boolean; close: () => void };

const openModals: ModalLayer[] = [];
let originalOverflow: { body: string; document: string } | null = null;

const focusableSelector = [
  'a[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea',
  'summary', '[tabindex]', '[contenteditable="true"]',
].join(',');

function insideCollapsedDetails(element: HTMLElement) {
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (!ancestor.matches('details:not([open])')) continue;
    const summary = Array.from(ancestor.children).find(child => child.tagName === 'SUMMARY');
    if (!summary?.contains(element)) return true;
  }
  return false;
}

function availableElements(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>(focusableSelector)).filter(
    element => element.tabIndex >= 0 && !element.matches(':disabled') &&
      !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
      !insideCollapsedDetails(element) &&
      element.getClientRects().length > 0 &&
      getComputedStyle(element).visibility !== 'hidden',
  );
}

function revealFocusedControl(root: HTMLElement, target: HTMLElement) {
  if (!root.contains(target) || root === target) return;
  // Reveal the target from the inside out: an inner scrollbox can expose
  // the control but still be clipped by the enclosing dialog. Re-measure
  // after each scroll, and stop at this layer so the page stays put.
  for (let scroller = target.parentElement; scroller; scroller = scroller.parentElement) {
    if (scroller.scrollHeight > scroller.clientHeight &&
        /^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY)) {
      const bounds = target.getBoundingClientRect();
      const top = scroller.getBoundingClientRect().top + scroller.clientTop;
      let bottom = top + scroller.clientHeight;
      let gap = 6;
      // The editors' sticky actions obscure part of the scroll viewport, but
      // must not obscure themselves when one of their own controls has focus.
      const footer = scroller.querySelector<HTMLElement>('.editor-footer, .payment-actions');
      if (footer && !footer.contains(target) && getComputedStyle(footer).position === 'sticky') {
        const footerTop = footer.getBoundingClientRect().top;
        if (footerTop > top && footerTop < bottom) {
          bottom = footerTop;
          gap = 12;
        }
      }
      if (bounds.top < top || (bounds.bottom > bottom && bounds.height > bottom - top)) {
        scroller.scrollTop += bounds.top - top - gap;
      } else if (bounds.bottom > bottom) {
        scroller.scrollTop += bounds.bottom - bottom + gap;
      }
    }
    if (scroller === root) return;
  }
}

function focusControl(target: HTMLElement, layer?: ModalLayer) {
  target.focus({ preventScroll: true });
  if (layer?.revealKeyboardFocus && document.activeElement === target) {
    revealFocusedControl(layer.root, target);
  }
}

function focusFirst(layer: ModalLayer, preferInput = false) {
  const { root } = layer;
  const elements = availableElements(root);
  const preferred = elements.find(element => element.matches('[autofocus], [data-autofocus]')) ||
    (preferInput ? elements.find(element => element.matches('input, textarea, select')) : undefined);
  focusControl(preferred || elements[0] || root.querySelector<HTMLElement>('[role="dialog"]') || root, layer);
}

export function useModalLayer(rootRef: RefObject<HTMLElement | null>, { active, onClose, initialFocus, restoreFocus, revealKeyboardFocus = false, editorHistory = false }: {
  active: boolean;
  onClose: () => void;
  /** Where focus starts; by default the first field, then the first focusable element. */
  initialFocus?: (root: HTMLElement) => HTMLElement | null;
  /** Where focus returns on close; by default the element focused when the layer opened. */
  restoreFocus?: () => HTMLElement | null;
  /** Scroll the nearest in-layer overflow area when moving keyboard focus. */
  revealKeyboardFocus?: boolean;
  /** Back closes this editor through the same guarded close path. */
  editorHistory?: boolean;
}) {
  const closeRef = useRef(onClose);
  const focusTargets = useRef({ initialFocus, restoreFocus });
  // Capture before React applies autofocus to a child during the commit.
  const previousFocusRef = useRef<HTMLElement | null>(
    active && typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
      ? document.activeElement : null,
  );

  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => { focusTargets.current = { initialFocus, restoreFocus }; }, [initialFocus, restoreFocus]);

  useEffect(() => {
    const root = rootRef.current;
    if (!active || !root) return;
    const previousFocus = previousFocusRef.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const dialog = root.querySelector<HTMLElement>('[role="dialog"]');
    const dialogTabIndex = dialog?.getAttribute('tabindex');
    if (dialog && dialogTabIndex === null) dialog.tabIndex = -1;

    if (!openModals.length) {
      originalOverflow = { body: document.body.style.overflow, document: document.documentElement.style.overflow };
      document.body.style.overflow = 'hidden';
      document.documentElement.style.overflow = 'hidden';
    }
    const layer = { root, revealKeyboardFocus, close: () => closeRef.current() };
    openModals.push(layer);
    const isTopModal = () => openModals[openModals.length - 1] === layer;
    const stopWatchingBack = editorHistory ? watchEditorBack(() => openModals.at(-1)?.close()) : undefined;

    function onKeyDown(event: KeyboardEvent) {
      if (!isTopModal() || event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
      } else if (event.key === 'Tab') {
        const elements = availableElements(root!);
        event.preventDefault();
        if (!elements.length) focusFirst(layer);
        else {
          // Safari's keyboard-navigation setting can skip buttons/links and
          // move focus to browser chrome without a DOM focusin event. Advance
          // within the visible modal explicitly instead of relying on that hop.
          const index = elements.indexOf(document.activeElement as HTMLElement);
          const next = index < 0 ? (event.shiftKey ? elements.length - 1 : 0)
            : (index + (event.shiftKey ? -1 : 1) + elements.length) % elements.length;
          focusControl(elements[next], layer);
        }
      }
    }

    function onFocusIn(event: FocusEvent) {
      if (isTopModal() && event.target instanceof Node && !root!.contains(event.target)) focusFirst(layer);
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    // A WebKit input may already have received the person's click before
    // this passive effect runs (especially when opening a recovered draft).
    // Do not redirect typing into the title or another initial target.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && availableElements(root).includes(focused)) {
      if (revealKeyboardFocus) revealFocusedControl(root, focused);
    } else {
      const initial = focusTargets.current.initialFocus?.(root);
      if (initial) focusControl(initial, layer);
      else focusFirst(layer, true);
    }

    return () => {
      stopWatchingBack?.();
      previousFocusRef.current = null;
      const wasTop = isTopModal();
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      const index = openModals.indexOf(layer);
      if (index !== -1) openModals.splice(index, 1);
      if (dialog && dialogTabIndex === null) dialog.removeAttribute('tabindex');
      if (!openModals.length && originalOverflow) {
        document.body.style.overflow = originalOverflow.body;
        document.documentElement.style.overflow = originalOverflow.document;
        originalOverflow = null;
      }
      if (wasTop) {
        const remaining = openModals[openModals.length - 1];
        const target = focusTargets.current.restoreFocus?.() ?? previousFocus;
        if (target?.isConnected && (!remaining || remaining.root.contains(target))) focusControl(target, remaining);
        else if (remaining) focusFirst(remaining);
      }
    };
  }, [active, rootRef, revealKeyboardFocus, editorHistory]);

}

export default function ModalA11y({ children, onClose, className, initialFocus, restoreFocus, editorHistory = false }: {
  children: ReactNode;
  onClose: () => void;
  className: string;
  initialFocus?: (root: HTMLElement) => HTMLElement | null;
  restoreFocus?: () => HTMLElement | null;
  editorHistory?: boolean;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  // Declared first so that on close its cleanup clears data-keyboard-open, which
  // hides the page, before the layer restores focus to an element on that page.
  useVisualViewportBounds(rootRef);
  useModalLayer(rootRef, { active: true, onClose, initialFocus, restoreFocus, revealKeyboardFocus: true, editorHistory });

  return <div ref={rootRef} className={className} role="none" tabIndex={-1}>{children}</div>;
}
