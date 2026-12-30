"use client";
import { rememberActiveTrip } from "@/lib/active-trip";
import { t as uiText } from "@/lib/ui-language";

import { useCallback, useRef, useState } from "react";
import { X, UserRound, LogOut } from "lucide-react";
import ModalA11y from "./modal-accessibility";
import PwaControls, { clearConfirmedLogoutNotifications, type NotificationLogoutCapture } from "./pwa-controls";
import AccountSecurity from "./account-security";
import { clearOfflineContext, inspectOfflineWork } from "@/lib/offline-store";
import { PAYMENT_LOGOUT_ACCOUNT_HEADER } from "@/lib/payment-logout-account";
import { preparePaymentDraftSignOut } from "@/lib/payment-recovery-signout";
import { captureAccountManualRecoveryCopies, clearAccountManualRecoveryCopies, captureAccountSavedExpenseEdits, clearAccountSavedExpenseEdits } from "@/lib/unsaved-entry";
import DataExport from "./data-export";
import AccountActivityPanel from "./account-activity-panel";
import ReceiptAISettings from "./receipt-ai-settings";
import type { Trip } from "@/lib/model";
export type Profile = {
  id: string;
  email: string;
  displayName: string;
  authMethod?: "password" | "chatgpt";
  hasPassword?: boolean;
  chatgptConnected?: boolean;
  chatgptAvailable?: boolean;
  emailVerified?: boolean;
  mailboxConfirmed?: boolean;
  uiLanguage?: "en"|"es"|"fr"|"de";
};
export type AuthResponse = {
  profile?: Profile;
  authenticated?: boolean;
  hasPassword?: boolean;
  chatgptLinked?: boolean;
  chatgptAvailable?: boolean;
  emailVerified?: boolean;
  notice?: string;
  error?: string;
};
export function profileFromAuth(body: AuthResponse): Profile | null {
  if (!body.profile) return null;
  return {
    ...body.profile,
    hasPassword: body.hasPassword ?? body.profile.hasPassword,
    chatgptConnected: body.chatgptLinked ?? body.profile.chatgptConnected,
    chatgptAvailable: body.chatgptAvailable ?? body.profile.chatgptAvailable,
    emailVerified: body.emailVerified ?? body.profile.emailVerified,
    authMethod:
      body.profile.authMethod ||
      (body.hasPassword ?? body.profile.hasPassword ? "password" : "chatgpt"),
  };
}
export default function AccountPanel({
  profile,
  onClose,
  onSaved,
  trips = [],
  legacyRecoveryTripIds = [],
  capturePaymentDraftSessionGuard,
}: {
  profile: Profile | null;
  onClose: () => void;
  onSaved: (p: Profile) => void;
  trips?: Pick<Trip, "id" | "name">[];
  legacyRecoveryTripIds?: readonly string[];
  capturePaymentDraftSessionGuard: (accountId: string) => () => boolean;
}) {
  const chatgptLinkHref = "/signin-with-chatgpt?return_to=" + encodeURIComponent("/?connect=chatgpt");
  const logoutCapture = useRef<NotificationLogoutCapture | null>(null);
  const onLogoutCapture = useCallback((capture: NotificationLogoutCapture | null) => {
    logoutCapture.current = capture;
  }, []);
  const [activityRefresh, setActivityRefresh] = useState(0);
  const refreshActivity = () => setActivityRefresh(value => value + 1);
  const [nameDraft, setName] = useState<string | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [accountError, setAccountError] = useState(""),
    [accountBusy, setAccountBusy] = useState(false);
  const name = nameDraft ?? profile?.displayName ?? "";
  return (
    <ModalA11y className="overlay" onClose={onClose}>
      <section
        className="modal small"
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-title"
      >
        <div className="modalheading">
          <div>
            <span className="eyebrow">{uiText("YOUR ACCOUNT")}</span>
            <h2 id="profile-title">{uiText("Profile & app settings")}</h2>
          </div>
          <button
            className="iconbutton"
            onClick={onClose}
            aria-label={uiText("Close profile")}
          >
            <X />
          </button>
        </div>
        {profile ? (
          <>
            <div className="profile-email">
              <UserRound size={20} />
              <span>
                {profile.email}
                <small>
                  {profile.emailVerified
                    ? uiText("Verified email")
                    : uiText("Email not verified")}
                </small>
              </span>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError("");
                try {
                  const r = await fetch("/api/profile", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ displayName: name.trim() }),
                  });
                  const b = (await r.json()) as Profile & {
                    profile?: Profile;
                    error?: string;
                  };
                  if (!r.ok) throw Error(b.error || "Unable to save profile");
                  refreshActivity();
                  onSaved({ ...profile, ...(b.profile || b) });
                } catch (e) {
                  setError(e instanceof Error ? e.message : "Unable to save");
                } finally {
                  setBusy(false);
                }
              }}
            >
              <label>{uiText("Display name")}<input
                  required
                  maxLength={50}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="nickname"
                />
              </label>
              {error && (
                <p className="error" role="alert">
                  {uiText(error)}
                </p>
              )}
              <button className="quiet phone-wide" disabled={busy}>
                {busy ? uiText("Saving…") : uiText("Save profile")}
              </button>
            </form>
            <section className="account-section">
              <h3>{uiText("ChatGPT sign-in")}</h3>
              <p className="account-connection-status">{uiText("This private Site uses your existing ChatGPT account.")}</p>
              {accountError && (
                <p className="error" role="alert">
                  {uiText(accountError)}
                </p>
              )}
            </section>
            <ReceiptAISettings key={profile.id} accountId={profile.id} verificationHref={chatgptLinkHref} onChanged={refreshActivity} />
          </>
        ) : (
          <p className="footnote">{uiText("Sign in with ChatGPT to open your existing profile.")}</p>
        )}
        {profile && <AccountSecurity key={profile.id} profile={profile} onSaved={onSaved} />}
        {profile && <DataExport key={profile.id} trips={trips} />}
        {profile && <AccountActivityPanel key={profile.id} accountId={profile.id} refreshKey={activityRefresh} />}
        <PwaControls accountId={profile?.id} onChanged={refreshActivity} onLogoutCapture={onLogoutCapture} />
        {profile && (
          <div className="account-signout">
            <button
              className="quiet"
              disabled={accountBusy}
              onClick={async () => {
                setAccountBusy(true);
                setAccountError("");
                try {
                  const current = capturePaymentDraftSessionGuard(profile.id);
                  const offline = await inspectOfflineWork(profile.id).catch(() => undefined);
                  const cleanup = await preparePaymentDraftSignOut(profile.id, current);
                  const savedEdits = captureAccountSavedExpenseEdits(profile.id);
                  const manualCopies = captureAccountManualRecoveryCopies(profile.id, legacyRecoveryTripIds);
                  // This sign-out also retires the account's separate payment,
                  // receipt/upload and saved-expense recovery records. The
                  // offline queue count does not include those records.
                  const localDraftWarning = uiText("Signing out removes local payment and receipt drafts, pending receipt uploads, and edits to saved expenses for this account, including copies in other tabs. Save or sync anything you want to keep first.");
                  const offlineWarning = offline === undefined
                    ? uiText("Pending offline expenses and photos could not be checked. They may remain on this device.")
                    : offline.count ? uiText("Unsynced offline expenses, drafts or photos on this device: {count}.", { count: offline.count }) : "";
                  if (!current()) throw Error("Your account changed before signing out. Reopen settings and try again.");
                  const manualWarning = uiText("Verified unsaved manual expense drafts on this device will also be removed. Older or other-tab copies that cannot be verified may remain.");
                  if (!window.confirm([offlineWarning, localDraftWarning, manualWarning, cleanup && savedEdits && manualCopies ? "" : uiText("Some local recovery copies could not be checked and may remain on this device."), uiText("Continue signing out?")].filter(Boolean).join("\n\n"))) {
                    setAccountBusy(false);
                    return;
                  }
                  if (!current()) throw Error("Your account changed before signing out. Reopen settings and try again.");
                  const notificationCapture = logoutCapture.current;
                  const response = await fetch("/api/auth", {
                    method: "POST",
                    headers: {
                      "Content-Type": "application/json",
                      [PAYMENT_LOGOUT_ACCOUNT_HEADER]: profile.id,
                    },
                    body: JSON.stringify({ action: "logout" }),
                  });
                  if (response.status === 409) throw Error("Your account changed before signing out. Reopen settings and try again.");
                  if (!response.ok) throw Error("Unable to sign out.");
                  // Start exact-epoch cleanup before locally fencing the old editor session.
                  const paymentCleanup = cleanup?.(response);
                  try { rememberActiveTrip(window.localStorage, profile.id, ""); } catch { /* Storage is optional. */ }
                  const confirmed = current() && response.headers.get(PAYMENT_LOGOUT_ACCOUNT_HEADER) === profile.id;
                  if (confirmed) {
                    clearAccountSavedExpenseEdits(profile.id, savedEdits ?? new Map());
                    clearAccountManualRecoveryCopies(profile.id,manualCopies);
                  }
                  await paymentCleanup;
                  // The confirmed sign-out above intentionally advances the saved-edit
                  // epoch. The PWA capture has its own account/layout lifetime;
                  // do not mistake our own draft fence for an account switch.
                  await clearConfirmedLogoutNotifications(response, profile.id, notificationCapture,
                    () => confirmed && logoutCapture.current === notificationCapture).catch(() => {});
                  await clearOfflineContext(profile.id, confirmed && offline ? offline : { entries: [], photos: [] }).catch(() => {});
                  const destination =
                    profile.chatgptAvailable || profile.authMethod === "chatgpt"
                      ? "/signout-with-chatgpt?return_to=/"
                      : "/";
                  window.open(
                    new URL(destination, window.location.origin).href, "_top",
                  );
                } catch (cause) {
                  setAccountError(
                    cause instanceof Error ? cause.message : "Unable to sign out.",
                  );
                  setAccountBusy(false);
                }
              }}
            >
              <LogOut size={16} />{uiText(" Sign out")}</button>
          </div>
        )}
      </section>
    </ModalA11y>
  );
}
