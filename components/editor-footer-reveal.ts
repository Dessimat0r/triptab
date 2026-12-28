"use client";

import { useCallback, useRef } from "react";
import { VISUAL_VIEWPORT_LAYOUT_EVENT } from "./visual-viewport";

/**
 * A callback ref for a dialog's sticky footer. It publishes the footer's
 * current height as `--editor-footer-height` on the scrolling dialog (used by
 * its scroll padding) and, whenever focus moves to a control the footer would
 * cover, scrolls that control back into view. The checklist can change the
 * footer's height at any time, so a fixed allowance is not enough.
 *
 * A phone keyboard shrinks the dialog to the area above it after focus has
 * already moved, so a focused field is revealed again after viewport, dialog
 * footer or content layout changes.
 */
export function useStickyFooterReveal(scroller = ".editor") {
  const cleanup = useRef<(() => void) | null>(null);
  return useCallback((footer: HTMLElement | null) => {
    cleanup.current?.();
    cleanup.current = null;
    const dialog = footer?.closest<HTMLElement>(scroller);
    if (!footer || !dialog) return;
    const update = () => dialog.style.setProperty("--editor-footer-height", `${Math.ceil(footer.getBoundingClientRect().height)}px`);
    update();
    const revealable = (target: EventTarget | null): target is HTMLElement =>
      target instanceof HTMLElement && target !== dialog && !footer.contains(target) && dialog.contains(target);
    const reveal = (target: HTMLElement) => {
      const rect = target.getBoundingClientRect();
      if (!rect.height) return;
      const top = dialog.getBoundingClientRect().top;
      const limit = footer.getBoundingClientRect().top - 12;
      // A keyboard pan or backward keyboard navigation can hide a focused
      // control above the dialog as well as beneath its sticky footer.
      // A focusable nested scrollbox can be taller than the entire visible
      // area. Do not jump between its edges when it is already partly visible.
      if (rect.height > limit - top && rect.bottom > top && rect.top < limit) return;
      if (rect.top < top) dialog.scrollBy({ top: rect.top - top - 12, behavior: "instant" });
      else if (rect.bottom > limit) dialog.scrollBy({ top: rect.bottom - limit, behavior: "instant" });
    };
    let frame = 0;
    let pending: HTMLElement | null = null;
    const pointers = new Set<number>();
    const scheduleReveal = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (pointers.size) return;
        const target = pending;
        pending = null;
        if (target?.isConnected && document.activeElement === target) reveal(target);
      });
    };
    const revealFocused = (event: FocusEvent) => {
      const target = event.target;
      if (!revealable(target)) return;
      pending = target;
      // Measure after the browser's own focus scrolling has finished.
      if (!pointers.size) scheduleReveal();
    };
    const pointerStarted = (event: PointerEvent) => {
      pointers.add(event.pointerId);
      cancelAnimationFrame(frame);
      pending = null;
    };
    const pointerEnded = (event: PointerEvent) => {
      if (!pointers.delete(event.pointerId)) return;
      // Focus can change during pointer-down. Moving the field before the
      // matching up/click makes Safari activate a different row (or nothing).
      if (!pointers.size && pending) scheduleReveal();
    };
    dialog.addEventListener("pointerdown", pointerStarted, true);
    document.addEventListener("pointerup", pointerEnded, true);
    document.addEventListener("pointercancel", pointerEnded, true);
    dialog.addEventListener("focusin", revealFocused);
    const revealAfterLayout = () => {
      const active = document.activeElement;
      if (revealable(active) && active.matches("input, textarea, select, [contenteditable='true']")) {
        pending = active;
        if (!pointers.size) {
          reveal(active);
          // WebKit may perform native focus scrolling after the viewport
          // callback. Re-measure once on the next frame, not on every scroll.
          scheduleReveal();
        }
      }
    };
    const overlay = dialog.closest<HTMLElement>(".overlay");
    overlay?.addEventListener(VISUAL_VIEWPORT_LAYOUT_EVENT, revealAfterLayout);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      update();
      revealAfterLayout();
    }) : null;
    observer?.observe(footer);
    let height = dialog.clientHeight;
    const resized = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      if (dialog.clientHeight === height) return;
      height = dialog.clientHeight;
      revealAfterLayout();
    }) : null;
    resized?.observe(dialog);
    // A delayed rate or validation response can expand the receipt/share
    // content without changing either the dialog or its sticky footer. The
    // focused field can then slide under the footer even though the keyboard
    // geometry is unchanged. Observe the scrolling content, not scroll
    // events (which would fight intentional scrolling).
    const body = dialog.querySelector<HTMLElement>(".editor-body");
    let bodyHeight = body?.getBoundingClientRect().height;
    const contentResized = body && typeof ResizeObserver === "function" ? new ResizeObserver(() => {
      const nextHeight = body.getBoundingClientRect().height;
      if (nextHeight === bodyHeight) return;
      bodyHeight = nextHeight;
      revealAfterLayout();
    }) : null;
    if (body) contentResized?.observe(body);
    cleanup.current = () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      resized?.disconnect();
      contentResized?.disconnect();
      overlay?.removeEventListener(VISUAL_VIEWPORT_LAYOUT_EVENT, revealAfterLayout);
      dialog.removeEventListener("pointerdown", pointerStarted, true);
      document.removeEventListener("pointerup", pointerEnded, true);
      document.removeEventListener("pointercancel", pointerEnded, true);
      dialog.removeEventListener("focusin", revealFocused);
    };
  }, [scroller]);
}
