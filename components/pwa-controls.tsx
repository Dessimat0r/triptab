"use client";
import { t as uiText } from "@/lib/ui-language";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bell, Download, Check } from "lucide-react";
import { useLiveRefresh } from "@/components/use-live-refresh";
type InstallEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
};
function keyBytes(v: string) {
  const raw = atob(
    v.replace(/-/g, "+").replace(/_/g, "/") +
      "=".repeat((4 - (v.length % 4)) % 4),
  );
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

type CapturedNotificationSubscription = { registration: ServiceWorkerRegistration; subscription: PushSubscription };
const accountHeader = "X-TripTab-Account";
class NotificationAccountMismatch extends Error {
  constructor() { super("Your account changed. Reopen settings and try again."); }
}
function assertNotificationActor(response: Response, accountId: string) {
  if (response.status === 401 || response.status === 409
    || (response.ok && response.headers.get(accountHeader) !== accountId)) throw new NotificationAccountMismatch();
}
export type NotificationLogoutCapture = CapturedNotificationSubscription & { account: string; epoch: number };
type NotificationRequestGuard = {
  accountId: string;
  signal?: AbortSignal;
  isCurrent?: () => boolean;
  onOwnership?: (capture: CapturedNotificationSubscription | null) => void;
};
function assertNotificationRequest(guard: Pick<NotificationRequestGuard, "signal" | "isCurrent">) {
  if (guard.signal?.aborted || guard.isCurrent?.() === false) throw new DOMException("Notification settings request superseded.", "AbortError");
}

// Browser operations cannot all be aborted. Stop waiting, and use the request
// guard to prevent any late completion from changing another account's device.
async function boundedNotificationRequest<T>(operation: (signal: AbortSignal) => Promise<T>, controller: AbortController) {
  assertNotificationRequest({ signal: controller.signal });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(new DOMException("Notification settings request superseded.", "AbortError"));
    controller.signal.addEventListener("abort", abort, { once: true });
    timeout = setTimeout(() => { controller.abort(); }, 8_000);
  });
  try { return await Promise.race([operation(controller.signal), interrupted]); }
  finally { clearTimeout(timeout); if (abort) controller.signal.removeEventListener("abort", abort); }
}

// A push subscription capable of delivering visible notifications requires
// granted notification permission. In particular, do not probe the native
// subscription service merely to render settings on an unapproved device.
function hasNotificationPermission() {
  return typeof Notification !== "undefined" && Notification.permission === "granted";
}

export async function clearBrowserNotifications(registration?: ServiceWorkerRegistration, capturedSubscription?: PushSubscription, isCurrent: () => boolean = () => true) {
  if (!("serviceWorker" in navigator)) return;
  const reg = registration || await navigator.serviceWorker.getRegistration("/");
  if (!reg || !isCurrent()) return;
  const notifications = await reg.getNotifications?.();
  if (!isCurrent()) return;
  for (const notification of notifications || []) notification.close();
  const subscription = capturedSubscription || (hasNotificationPermission()
    ? await reg.pushManager?.getSubscription() : undefined);
  if (subscription && isCurrent()) await subscription.unsubscribe();
}

/** Logout must never discover a new browser subscription after its actor has signed out. */
export async function clearConfirmedLogoutNotifications(
  response: Response, accountId: string, captured: NotificationLogoutCapture | null,
  isCurrent: () => boolean,
) {
  if (!response.ok || response.headers.get(accountHeader) !== accountId
    || captured?.account !== accountId || !isCurrent()) return;
  await clearBrowserNotifications(captured.registration, captured.subscription, isCurrent);
}

/** A browser subscription alone never means this account opted into updates. */
export async function reconcileBrowserNotifications(guard: NotificationRequestGuard) {
  if (!("serviceWorker" in navigator)) return { owned: false, publicKey: "", reset: false };
  // Still retrieve the server configuration before explicit opt-in, but
  // GET configuration cannot establish ownership of a device subscription.
  const reg = hasNotificationPermission()
    ? await navigator.serviceWorker.getRegistration("/")
      || await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
    : undefined;
  assertNotificationRequest(guard);
  let nativeChecked = Boolean(reg?.pushManager && hasNotificationPermission());
  let subscription = nativeChecked ? await reg?.pushManager?.getSubscription() : undefined;
  assertNotificationRequest(guard);
  // Permission can change while the native read is in flight. In that case,
  // do not send a status POST based on the old permission observation.
  if (!hasNotificationPermission()) {
    subscription = undefined;
    nativeChecked = false;
  }
  const response = await fetch("/api/push", subscription ? {
    method: "POST", headers: { "Content-Type": "application/json", [accountHeader]: guard.accountId }, cache: "no-store", signal: guard.signal,
    body: JSON.stringify({ mode: "status", endpoint: subscription.endpoint }),
  } : { headers: { [accountHeader]: guard.accountId }, cache: "no-store", signal: guard.signal });
  assertNotificationRequest(guard);
  assertNotificationActor(response, guard.accountId);
  if (!response.ok) throw Error("Unable to check notification settings. Try again.");
  const data = await response.json() as { ownsSubscription?: boolean; publicKey?: string };
  if (subscription && typeof data.ownsSubscription !== "boolean") throw Error("Unable to check notification ownership.");
  assertNotificationRequest(guard);
  const serverOwned = Boolean(subscription && data.ownsSubscription === true);
  const reset = Boolean(subscription && !serverOwned && hasNotificationPermission());
  if (reset && subscription) await clearBrowserNotifications(reg, subscription, () => !guard.signal?.aborted && guard.isCurrent?.() !== false);
  assertNotificationRequest(guard);
  // Keep the exact current actor's server-confirmed subscription even if
  // permission was revoked while status was in flight. A configuration-only
  // read cannot prove either ownership or its absence.
  if (serverOwned && reg && subscription) guard.onOwnership?.({ registration: reg, subscription });
  else if (nativeChecked && hasNotificationPermission()) guard.onOwnership?.(null);
  return { owned: serverOwned && hasNotificationPermission(), publicKey: data.publicKey || "", reset };
}

// The worker caches only public icons and the offline screen. Replacing it is
// safe without replacing the running page or discarding an open form.
export function PwaUpdates() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    let live = true;
    let registration: ServiceWorkerRegistration | undefined;
    const activated = new WeakSet<ServiceWorker>();
    const activateWaiting = () => {
      const waiting = registration?.waiting;
      if (!live || !waiting || waiting.state !== "installed" || activated.has(waiting)) return;
      try {
        // Also release an older worker left waiting by the previous prompt.
        waiting.postMessage({ type: "SKIP_WAITING" });
        activated.add(waiting);
      } catch {
        // Another tab may have made this worker redundant in the meantime.
      }
    };
    const check = () => {
      if (!live) return;
      if (navigator.onLine) registration?.update().then(activateWaiting).catch(() => {});
      activateWaiting();
    };
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then(reg => {
        if (!live) return;
        registration = reg;
        activateWaiting();
      }).catch(() => {});
    return () => {
      live = false;
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
    };
  }, []);
  return null;
}

export default function PwaControls({ accountId, onChanged, onLogoutCapture }: { accountId?: string | null; onChanged?: () => void; onLogoutCapture?: (capture: NotificationLogoutCapture | null) => void } = {}) {
  const [install, setInstall] = useState<InstallEvent | null>(null),
    [installed, setInstalled] = useState(false),
    [supported, setSupported] = useState(false),
    [enabled, setEnabled] = useState(false),
    [busy, setBusy] = useState(false),
    [status, setStatus] = useState(""),
    [publicKey, setPublicKey] = useState(""),
    [cleanupAvailable, setCleanupAvailable] = useState(false);
  const scope = useRef(accountId), live = useRef(true), generation = useRef(0), toggling = useRef(false), ownership = useRef(false);
  // Request generations advance for every refresh/toggle. The separate account
  // epoch survives those operations but invalidates every capture on transition.
  const accountEpoch = useRef(0);
  const captured = useRef<NotificationLogoutCapture | null>(null);
  const publishCapture = useCallback((capture: NotificationLogoutCapture | null) => {
    captured.current = capture;
    onLogoutCapture?.(capture);
  }, [onLogoutCapture]);
  const checking = useRef<{ token: number; controller: AbortController; promise: Promise<void> } | null>(null);
  const toggleController = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    scope.current = accountId; live.current = true; generation.current++; ownership.current = false;
    accountEpoch.current++; publishCapture(null);
    checking.current?.controller.abort(); checking.current = null;
    toggleController.current?.abort(); toggleController.current = null; toggling.current = false;
    return () => {
      // A cleaned-up layout is never current. The next layout advances
      // both counters before restoring liveness (including Strict Mode).
      live.current = false; publishCapture(null);
      checking.current?.controller.abort(); checking.current = null;
      toggleController.current?.abort(); toggleController.current = null;
    };
  }, [accountId, publishCapture]);
  const refreshNotifications = useCallback(async () => {
    if (!accountId || !("serviceWorker" in navigator) || toggling.current || !live.current || scope.current !== accountId) return;
    if (checking.current) return checking.current.promise;
    const token = ++generation.current, epoch = accountEpoch.current, controller = new AbortController();
    const isCurrent = () => live.current && scope.current === accountId && accountEpoch.current === epoch && generation.current === token && !toggling.current;
    const promise = (async () => {
      try {
        const result = await boundedNotificationRequest(signal => reconcileBrowserNotifications({
          signal, isCurrent, accountId,
          onOwnership: capture => {
            if (!isCurrent() || signal.aborted) return;
            publishCapture(capture ? { ...capture, account: accountId, epoch } : null);
            setCleanupAvailable(Boolean(capture));
          },
        }), controller);
        if (!isCurrent()) return;
        const previouslyOwned = ownership.current, permitted = hasNotificationPermission();
        const enabledNow = result.owned && permitted;
        const hasCapture = Boolean(captured.current);
        ownership.current = enabledNow;
        setEnabled(enabledNow); setPublicKey(result.publicKey);
        setStatus(previous => result.reset ? "Notifications are off for this account. Enable them here if you want trip updates."
          : !permitted && (previous.startsWith("Unable to turn off") || previous === "Notifications turned off on this device.") ? previous
          : !permitted && hasCapture
            ? "Notification permission is not granted. Turn off notifications here to remove this device registration."
          : previouslyOwned && !enabledNow ? "Notifications are off on this device."
          : typeof Notification !== "undefined" && Notification.permission === "denied"
            ? "Allow notifications in your browser settings to receive trip updates."
          : previous === "Notification settings are unavailable. Checking again automatically."
            || (enabledNow && previous.startsWith("Notifications are off")) ? "" : previous);
      } catch (error) {
        if (isCurrent()) {
          if (error instanceof NotificationAccountMismatch) {
            publishCapture(null); ownership.current = false;
            setEnabled(false); setCleanupAvailable(false); setPublicKey("");
          }
          setStatus("Notification settings are unavailable. Checking again automatically.");
        }
      } finally { if (checking.current?.token === token) checking.current = null; }
    })();
    checking.current = { token, controller, promise };
    return promise;
  }, [accountId, publishCapture]);
  useLiveRefresh(refreshNotifications, { accountId: accountId || undefined, enabled: !!accountId });
  useEffect(() => {
    let active = true;
    const resetGeneration = generation.current;
    void Promise.resolve().then(() => {
      // A user action or live check may have superseded this account's initial
      // paint before the microtask runs; do not erase its current outcome.
      if (!active || generation.current !== resetGeneration) return;
      setEnabled(false); setCleanupAvailable(Boolean(captured.current)); setPublicKey(""); setBusy(false); setStatus("");
      return refreshNotifications();
    });
    return () => { active = false; };
  }, [refreshNotifications]);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => {
      if (live) {
        setInstalled(matchMedia("(display-mode: standalone)").matches);
        setSupported(
          "serviceWorker" in navigator &&
            "PushManager" in window &&
            "Notification" in window,
        );
      }
    });
    const listener = (e: Event) => {
      e.preventDefault();
      setInstall(e as InstallEvent);
    };
    const appInstalled = () => {
      setInstalled(true);
      setInstall(null);
    };
    window.addEventListener("beforeinstallprompt", listener);
    window.addEventListener("appinstalled", appInstalled);
    return () => {
      live = false;
      window.removeEventListener("beforeinstallprompt", listener);
      window.removeEventListener("appinstalled", appInstalled);
    };
  }, []);
  async function toggle() {
    if (toggling.current || !accountId || scope.current !== accountId || !live.current) return;
    toggling.current = true;
    checking.current?.controller.abort(); checking.current = null;
    const token = ++generation.current, epoch = accountEpoch.current, controller = new AbortController();
    toggleController.current = controller;
    const isCurrent = () => live.current && scope.current === accountId && accountEpoch.current === epoch && generation.current === token;
    const guard = () => assertNotificationRequest({ signal: controller.signal, isCurrent });
    setBusy(true);
    setStatus("");
    try {
      const known = captured.current;
      if (enabled || cleanupAvailable || known) {
        if (!hasNotificationPermission()) { ownership.current = false; setEnabled(false); }
        // Never discover a fresh endpoint to satisfy an explicit removal. Only
        // the proven current account/epoch capture may be removed.
        if (!known || known.account !== accountId || known.epoch !== epoch) {
          ownership.current = false; setEnabled(false); setCleanupAvailable(false);
          throw Error("Unable to turn off notifications because this account’s device registration could not be confirmed.");
        }
        const r = await boundedNotificationRequest(signal => fetch("/api/push", {
          method: "POST",
          headers: { "Content-Type": "application/json", [accountHeader]: accountId },
          signal,
          body: JSON.stringify({ mode: "unsubscribe", endpoint: known.subscription.endpoint }),
        }), controller);
        guard();
        assertNotificationActor(r, accountId);
        if (!r.ok) throw Error("Unable to turn off notifications. Try again.");
        onChanged?.();
        guard();
        await boundedNotificationRequest(signal => clearBrowserNotifications(known.registration, known.subscription,
          () => isCurrent() && !signal.aborted), controller);
        guard();
        publishCapture(null); setCleanupAvailable(false); ownership.current = false; setEnabled(false);
        setStatus("Notifications turned off on this device.");
      } else {
        const reg = await boundedNotificationRequest(async () => await navigator.serviceWorker.getRegistration("/")
          || await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }), controller);
        guard();
        if (!reg.active) throw Error("Notifications are getting ready. Try again shortly.");
        if (!publicKey)
          throw Error(
            "Notifications are not available yet. Settings will update automatically.",
          );
        const permission = await Notification.requestPermission();
        guard();
        if (permission !== "granted" || !hasNotificationPermission())
          throw Error(
            "Allow notifications in your browser settings to receive trip updates.",
          );
        const sub = await boundedNotificationRequest(() => reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(publicKey),
        }), controller);
        guard();
        if (!hasNotificationPermission())
          throw Error("Notification permission changed before this device could be registered. Try again.");
        const r = await boundedNotificationRequest(signal => fetch("/api/push", {
          method: "POST",
          headers: { "Content-Type": "application/json", [accountHeader]: accountId },
          signal,
          body: JSON.stringify({ mode: "subscribe", endpoint: sub.endpoint }),
        }), controller);
        guard();
        assertNotificationActor(r, accountId);
        if (!r.ok) {
          const b = (await r.json()) as { error?: string };
          guard();
          // The returned native subscription may have existed before this action.
          // Failed server registration is not proof that this account owns it.
          // Let the guarded reconciliation determine current ownership.
          throw Error(b.error || "Unable to register this device.");
        }
        // The successful exact-endpoint request proves this actor's registration,
        // even if permission changed before the response reached us.
        publishCapture({ registration: reg, subscription: sub, account: accountId, epoch });
        setCleanupAvailable(true);
        onChanged?.();
        guard();
        const enabledNow = hasNotificationPermission();
        ownership.current = enabledNow; setEnabled(enabledNow);
        setStatus(enabledNow
          ? "You’ll receive updates when another traveller changes a shared trip."
          : "Notification permission is not granted. Turn off notifications here to remove this device registration.");
      }
    } catch (e) {
      if (isCurrent()) {
        if (e instanceof NotificationAccountMismatch) {
          publishCapture(null); ownership.current = false;
          setEnabled(false); setCleanupAvailable(false); setPublicKey("");
        }
        setStatus(e instanceof Error && e.name !== "AbortError" ? e.message : "Unable to change notifications. Try again shortly.");
      }
    } finally {
      if (isCurrent()) {
        toggling.current = false; toggleController.current = null; setBusy(false);
        // A change in another tab may have arrived during the explicit action.
        // Reconcile once afterwards; never overlap it with permission/subscription.
        void refreshNotifications();
      }
    }
  }
  return (
    <div className="pwa-settings">
      <h3>{uiText("TripTab on your phone")}</h3>
      {installed ? (
        <p className="installed">
          <Check size={16} />{uiText(" Installed on this device")}</p>
      ) : install ? (
        <button
          className="quiet wide"
          onClick={async () => {
            await install.prompt();
            const c = await install.userChoice;
            if (c.outcome === "accepted") setInstalled(true);
            setInstall(null);
          }}
        >
          <Download size={17} />{uiText(" Install TripTab")}</button>
      ) : (
        <p className="footnote">{uiText("Use your browser’s menu to install TripTab or choose “Add to Home Screen”.")}</p>
      )}
      <button
        className="quiet wide"
        disabled={busy || !supported || !accountId}
        onClick={toggle}
      >
        <Bell size={17} />
        {busy
          ? uiText("Updating…")
          : enabled || cleanupAvailable
            ? uiText("Turn off notifications")
            : uiText("Enable trip notifications")}
      </button>
      <p className="footnote">{uiText("On iPhone, add TripTab to your Home Screen before enabling notifications. Support depends on your browser.")}</p>
      {status && (
        <p className="notification-status" role="status">
          {uiText(status)}
        </p>
      )}
    </div>
  );
}
