"use client";
import { t as uiText } from "@/lib/ui-language";

import { formatInstant } from "@/lib/dates";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLiveRefresh } from "./use-live-refresh";
import { Link, Copy, Users, Check } from "lucide-react";
import { isBill, type Trip, type TravellerFinancialPreview } from "@/lib/model";
import type { Profile } from "./account-panel";
import { useConfirmation } from "./confirmation-dialog";
import { financialFormatHeaders } from "@/lib/financial-format";
import { formatInstant as formatSourceTime } from "@/lib/dates";
import { paymentSourceText, type PayTo, type PayToSource } from "@/lib/payment-links";
import { PaymentDestinationList } from "./payment-details";

type Invitation = {
  id: string; memberId: string; memberName: string; email: string | null; expiresAt: string;
};
type InvitationList = { invitations: Invitation[]; hasMore: boolean; error?: string };

/** The trip on screen and the signed-in account, read at the moment of use. */
export type SharingScope = { tripId: string; accountId: string };

export function TripSharing({ trip, profile, currentScope, onChanged }: {
  trip: Trip; profile: Profile | null;
  /**
   * Reports the trip and account that are active right now. Props alone cannot
   * answer this for a panel left over from an earlier render, so a write asks
   * here, and a panel whose own trip or account differs refuses to write.
   */
  currentScope: () => SharingScope;
  onChanged?: () => void | Promise<unknown>;
}) {
  const [memberId, setMemberId] = useState(""),
    [email, setEmail] = useState(""),
    [link, setLink] = useState(""),
    [linkId, setLinkId] = useState(""),
    [linkKey, setLinkKey] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [copied, setCopied] = useState(false),
    [invitations, setInvitations] = useState<InvitationList & { key: string }>({ key: "", invitations: [], hasMore: false });
  const available = trip.members.filter(member => !member.userId);
  // Labels may change while a newly generated, one-use URL is still on screen.
  // Only traveller availability or the account/trip identity resets that URL.
  const availableKey = JSON.stringify(available.map(member => member.id));
  const owner = trip.ownerId === profile?.id;
  const memberName = (invitation: { memberId: string; memberName: string }) => trip.members.find(member => member.id === invitation.memberId)?.name ?? invitation.memberName;
  const invitationKey = `${trip.id}:${profile?.id || ""}`;
  // A one-use URL is only ever shown in the trip and account that created it.
  const shownLink = linkKey === invitationKey ? link : "";
  const { confirm, dialog: confirmationDialog, confirming } = useConfirmation(invitationKey);
  const listed = invitations.key === invitationKey ? invitations : { invitations: [], hasMore: false, error: undefined };
  const activeScope = useRef(invitationKey), listRequest = useRef<AbortController | null>(null);
  const latestLink = useRef({ id: linkId, busy });
  useLayoutEffect(() => { latestLink.current = { id: linkId, busy }; }, [linkId, busy]);
  // The scope is cleared on unmount, so a request that finishes after the panel
  // has gone neither updates it nor starts another invitation-list read.
  useLayoutEffect(() => {
    activeScope.current = invitationKey;
    return () => { activeScope.current = ""; };
  }, [invitationKey]);
  const refreshInvitations = useCallback(async () => {
    if (!owner || activeScope.current !== invitationKey || listRequest.current) return;
    const controller = new AbortController();
    listRequest.current = controller;
    try {
      const response = await fetch(`/api/invite?mode=list&tripId=${encodeURIComponent(trip.id)}`, { cache: "no-store", headers: financialFormatHeaders(), signal: controller.signal });
      const body = await response.json() as InvitationList;
      if (controller.signal.aborted || activeScope.current !== invitationKey) return;
      if (!response.ok) {
        if ([401, 403].includes(response.status)) { setInvitations({ key: invitationKey, invitations: [], hasMore: false }); setLink(""); setLinkId(""); }
        throw Error(body.error || "Unable to load invitations.");
      }
      setInvitations({ ...body, key: invitationKey });
      // Preserve a newly generated one-use URL during ordinary live checks;
      // clear it only when its invitation is known to be gone.
      if (latestLink.current.id && !body.hasMore && !body.invitations.some(invitation => invitation.id === latestLink.current.id)) { setLink(""); setLinkId(""); }
    } catch (cause) {
      if (!controller.signal.aborted && activeScope.current === invitationKey) setInvitations(previous => ({
        ...(previous.key === invitationKey ? previous : { invitations: [], hasMore: false }), key: invitationKey,
        error: cause instanceof Error ? cause.message : "Unable to load invitations.",
      }));
    } finally { if (listRequest.current === controller) listRequest.current = null; }
  }, [invitationKey, owner, trip.id]);
  useEffect(() => () => { listRequest.current?.abort(); listRequest.current = null; }, [invitationKey]);
  useLiveRefresh(() => { if (!latestLink.current.busy) return refreshInvitations(); }, { accountId: profile?.id, enabled: owner });
  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active || activeScope.current !== invitationKey) return;
      const ids = JSON.parse(availableKey) as string[];
      setMemberId(previous => ids.includes(previous) ? previous : ids[0] || "");
      setLink(""); setLinkId(""); setError("");
      void refreshInvitations();
    });
    return () => { active = false; };
  }, [trip.id, availableKey, invitationKey, refreshInvitations]);

  async function createLink(target: string, inviteeEmail: string) {
    if (busy) return;
    // The trip and account this panel was opened for must still be the active
    // ones when the request is dispatched. Being a member of the trip is not enough.
    const accountId = profile?.id || "";
    const isCurrent = () => {
      const active = currentScope();
      return activeScope.current === invitationKey && active.tripId === trip.id && active.accountId === accountId;
    };
    if (!isCurrent()) { setError("This invitation panel is out of date. Open Travellers again and retry."); return; }
    listRequest.current?.abort(); listRequest.current = null;
    setBusy(true); setError(""); setCopied(false);
    try {
      const response = await fetch("/api/invite", {
        method: "POST", headers: financialFormatHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ mode: "create", tripId: trip.id, memberId: target, email: inviteeEmail.trim() || undefined }),
      });
      const body = await response.json() as { url: string; invitationId: string; error?: string };
      // The trip or account changed while the request was in flight. The
      // invitation exists for the trip it was requested for and is listed there,
      // but its one-use URL must not appear anywhere else.
      if (!isCurrent()) { void onChanged?.(); return; }
      if (!response.ok) throw Error(body.error || "Unable to create an invitation.");
      setMemberId(target); setEmail(inviteeEmail); setLink(body.url); setLinkId(body.invitationId); setLinkKey(invitationKey);
      await refreshInvitations();
      await onChanged?.();
    } catch (cause) {
      if (isCurrent()) setError(cause instanceof Error ? cause.message : "Unable to create an invitation.");
    } finally { setBusy(false); }
  }

  if (!owner) return <p className="footnote">{uiText(isBill(trip) ? "The bill owner can invite people to join this bill." : "The holiday organiser can invite people to join this trip.")}</p>;
  return <div className="panel sharing-panel">
    <h3>{uiText(isBill(trip) ? "Invite someone" : "Invite a traveller")}</h3>
    <p className="footnote">{uiText("Share a one-use link. They create a TripTab account with their email or sign in, then review the traveller’s saved expenses and payments before joining. ChatGPT is optional.")}</p>
    <p className="footnote">{uiText("Creating a new link replaces earlier unused links for the same traveller.")}</p>
    {available.length ? <form onSubmit={event => { event.preventDefault(); void createLink(memberId || available[0].id, email); }}>
      <label>{uiText("Invite as")}<select value={memberId || available[0].id} disabled={busy} onChange={event => { setMemberId(event.target.value); setLink(""); setLinkId(""); }}>
          {available.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}
        </select>
      </label>
      <label>{uiText("Invitee email ")}<span className="muted">{uiText("optional")}</span>
        <input type="email" value={email} disabled={busy} onChange={event => setEmail(event.target.value)} placeholder={uiText("traveller@example.com")} autoComplete="off" />
        <small>{uiText("If supplied, only an account that has confirmed this exact address in TripTab can join. Accounts that sign in only with ChatGPT can’t confirm an address yet, so leave this blank for them and share the link only with the intended traveller.")}</small>
      </label>
      <button className="quiet phone-wide" disabled={busy}><Link size={16} aria-hidden="true" />{busy ? uiText("Creating…") : uiText("Create invite link")}</button>
    </form> : <p className="footnote">{uiText("All travellers are linked to an account. Add another traveller to invite someone new.")}</p>}
    {shownLink && <div className="invite-link">
      <input readOnly value={shownLink} aria-label={uiText("Invitation link")} onFocus={event => event.currentTarget.select()} />
      <button className="quiet" onClick={async () => {
        try { await navigator.clipboard.writeText(shownLink); setCopied(true); }
        catch { setError("Select and copy the invitation link above."); }
      }}>{copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}{copied ? uiText("Copied") : uiText("Copy")}</button>
      <small>{uiText("Expires in 7 days · One use · Only this newly created link can be copied here")}</small>
    </div>}
    <section className="invite-management" aria-labelledby={`invite-list-${trip.id}`}>
      <h3 id={`invite-list-${trip.id}`}>{uiText("Active invitations")}</h3>
      {listed.error && <p className="error" role="alert">{listed.error}</p>}
      {listed.invitations.length ? <ul className="invite-management-list">
        {listed.invitations.map(invitation => <li className="invite-management-entry" key={invitation.id}>
          <div className="invite-management-details">
            <strong>{memberName(invitation)}</strong>
            {invitation.email && <small>{invitation.email}</small>}
            <small>{uiText("Expires ")}<time dateTime={invitation.expiresAt}>{formatInstant(invitation.expiresAt)}</time></small>
          </div>
          <div className="invite-management-actions button-row">
            <button type="button" className="quiet" disabled={busy || confirming} onClick={() => void createLink(invitation.memberId, invitation.email || "")}>{uiText("Replace link")}</button>
            <button type="button" className="danger quiet" disabled={busy || confirming} onClick={async () => {
              if (busy || !await confirm({ title: "Revoke invitation?", message: `Revoke the invitation for ${memberName(invitation)}? Its link will stop working.`, confirmLabel: "Revoke invitation", destructive: true })) return;
              listRequest.current?.abort(); listRequest.current = null;
              setBusy(true); setError("");
              try {
                const response = await fetch("/api/invite", { method: "POST", headers: financialFormatHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ mode: "revoke", tripId: trip.id, invitationId: invitation.id }) });
                const body = await response.json() as { error?: string };
                if (!response.ok) throw Error(body.error || "Unable to revoke this invitation.");
                if (linkId === invitation.id) { setLink(""); setLinkId(""); }
                await onChanged?.();
              } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to revoke this invitation."); }
              finally { await refreshInvitations(); setBusy(false); }
            }}>{uiText("Revoke")}</button>
          </div>
        </li>)}
      </ul> : <p className="footnote">{uiText("No active invitations.")}</p>}
      {listed.hasMore && <p className="footnote">{uiText("More older invitations exist. Replace a traveller’s link to invalidate all their earlier unused links.")}</p>}
      {listed.error ? <button type="button" className="textbutton" disabled={busy} onClick={() => void refreshInvitations()}>{uiText("Retry invitations")}</button> : <p className="footnote">{uiText("Invitations update automatically.")}</p>}
    </section>
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    {confirmationDialog}
  </div>;
}

type JoinInfo = {
  tripId: string; tripName: string; kind?: Trip["kind"]; memberName: string; alreadyMember?: boolean;
  history: TravellerFinancialPreview; historySnapshot: string; error?: string;
  /** OPUS-06: details already saved for this traveller; the joiner keeps or removes them. */
  paymentDetails?: { payTo: PayTo; source: PayToSource | null; problem?: string | null };
};
type PaymentChoice = { snapshot: string; value: "keep" | "clear" };

/** Inherited payment details, who entered them, and the required keep-or-remove choice. */
function InheritedPaymentDetails({ info, choice, busy, onChoose }: {
  info: JoinInfo & { paymentDetails: NonNullable<JoinInfo["paymentDetails"]> }; choice: PaymentChoice["value"] | null; busy: boolean; onChoose: (value: PaymentChoice["value"]) => void;
}) {
  const { payTo, source, problem } = info.paymentDetails;
  // Attribution as recorded (review finding 5); no account is linked yet, so no endorsement line.
  const provenance = paymentSourceText({ id: "", name: info.memberName, payTo, payToSource: source ?? undefined }, iso => formatSourceTime(iso), (text, values) => uiText(text, values));
  return <fieldset className="join-payment-details">
    <legend>{uiText("Payment details already saved for {value0}", { value0: info.memberName })}</legend>
    <PaymentDestinationList payTo={payTo} className="payment-destination-list join-payment-lines" />
    <p className="footnote">{provenance}</p>
    <p className="footnote">{problem ? uiText("These can’t be kept as they are. Remove them now and add your own after joining.") : uiText("Others will pay you using these. Keep them only if they are yours.")}</p>
    {!problem && <label className="join-profile-option"><input type="radio" name="join-payment-details" value="keep" required checked={choice === "keep"} disabled={busy} onChange={() => onChoose("keep")} /><span>{uiText("These are mine. Keep them.")}</span></label>}
    <label className="join-profile-option"><input type="radio" name="join-payment-details" value="clear" required checked={choice === "clear"} disabled={busy} onChange={() => onChoose("clear")} /><span>{uiText("These aren’t mine. Remove them.")}</span></label>
  </fieldset>;
}
export function JoinTrip({ token, accountId, revealAfterAuth, onRevealed, onJoined, onAuthenticate }: {
  token: string; accountId?: string; revealAfterAuth?: boolean; onRevealed?: () => void; onJoined: (id: string) => void; onAuthenticate?: (reportFailure: (message: string) => void) => Promise<void>;
}) {
  const [info, setInfo] = useState<JoinInfo | null>(null),
    [error, setError] = useState(""),
    [auth, setAuth] = useState(false),
    [busy, setBusy] = useState(false),
    [acceptedHistorySnapshot, setAcceptedHistorySnapshot] = useState<string | null>(null),
    [paymentChoice, setPaymentChoice] = useState<PaymentChoice | null>(null);
  const acceptedHistory = !!info && acceptedHistorySnapshot === info.historySnapshot;
  // A choice counts only for the exact snapshot it was made on; any change to the trip clears it.
  const chosenPayment = info && paymentChoice?.snapshot === info.historySnapshot ? paymentChoice.value : null;
  const paymentReady = !info?.paymentDetails || !!chosenPayment;
  const joinScope = useRef(token), infoRequest = useRef<AbortController | null>(null), joinBusy = useRef(busy);
  const [signingIn,setSigningIn]=useState(false), [signInError,setSignInError]=useState("");
  const signInPending=useRef(false);
  async function signIn(){
    if(!onAuthenticate||signInPending.current)return;
    signInPending.current=true;setSigningIn(true);setSignInError("");
    try { await onAuthenticate(setSignInError); }
    finally { signInPending.current=false;setSigningIn(false); }
  }
  useLayoutEffect(() => { joinScope.current = token; joinBusy.current = busy; }, [token, busy]);
  const refreshInfo = useCallback(async (signal?: AbortSignal) => {
    const response = await fetch("/api/invite?token=" + encodeURIComponent(token), { cache: "no-store", headers: financialFormatHeaders(), signal });
    const body = await response.json() as JoinInfo;
    if (signal?.aborted || joinScope.current !== token) return;
    if (!response.ok) {
      if ([401, 403, 404, 410].includes(response.status)) { setAuth(response.status === 401); setInfo(null); setAcceptedHistorySnapshot(null); }
      throw Error(body.error || "Invitation unavailable.");
    }
    setAuth(false); setInfo(body); setError("");
  }, [token]);
  const checkInvitation = useCallback(async () => {
    if (joinScope.current !== token || joinBusy.current || infoRequest.current) return;
    const controller = new AbortController(); infoRequest.current = controller;
    try { await refreshInfo(controller.signal); }
    catch (cause) { if (!controller.signal.aborted && joinScope.current === token) setError(cause instanceof Error ? cause.message : "Invitation unavailable."); }
    finally { if (infoRequest.current === controller) infoRequest.current = null; }
  }, [token, refreshInfo]);
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active || joinScope.current !== token) return;
      setInfo(null); setAcceptedHistorySnapshot(null); setError("");
      void checkInvitation();
    });
    // Invitation screens can precede sign-in, so they need their own light
    // read scheduler when the authenticated ledger scheduler is unavailable.
    const refresh = () => { if (document.visibilityState === "visible" && navigator.onLine) void checkInvitation(); };
    const timer = accountId ? undefined : window.setInterval(refresh, 5_000);
    window.addEventListener("focus", refresh); window.addEventListener("online", refresh); document.addEventListener("visibilitychange", refresh);
    return () => {
      active = false;
      infoRequest.current?.abort(); infoRequest.current = null;
      if (timer !== undefined) window.clearInterval(timer); window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh); document.removeEventListener("visibilitychange", refresh);
    };
  }, [token, accountId, checkInvitation]);
  useLiveRefresh(checkInvitation, { accountId });
  const headingRef = useRef<HTMLHeadingElement>(null);
  const revealed = useRef(false);
  useLayoutEffect(() => {
    const heading = headingRef.current;
    if (!revealAfterAuth || !info || !heading || revealed.current) return;
    revealed.current = true;
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    onRevealed?.();
  }, [info, revealAfterAuth, onRevealed]);
  const history = info?.history;
  const money = (value: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: history!.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100);
  return <div className="panel join-panel">
    <div className="large-icon"><Users size={30} aria-hidden="true" /></div>
    <h2 ref={headingRef} tabIndex={-1}>{info ? uiText("Join {value0}", { value0: info.tripName }) : uiText("Your holiday invitation")}</h2>
    <p>{info ? uiText(info.kind === "bill" ? "You’ve been invited as {value0}. Your account will take over this person’s recorded history and share access to this bill." : "You’ve been invited as {value0}. Your account will take over this traveller’s recorded history and share access to this holiday.", { value0: info.memberName }) : uiText("Sign in to view your invitation and join the holiday.")}</p>
    {error && <p className="error" role="alert">{uiText(error)}</p>}
    {auth && signInError && <p className="error" role="alert">{uiText(signInError)}</p>}
    {auth ? onAuthenticate ? <button className="primary" type="button" disabled={signingIn} aria-busy={signingIn} onClick={() => void signIn()}>{uiText(signingIn ? "Signing in…" : "Sign in to join")}</button>
      : <a className="primary" href={"/?account=login&invite=" + encodeURIComponent(token)}>{uiText("Sign in to join")}</a>
      : info?.alreadyMember ? <button className="primary" onClick={() => onJoined(info.tripId)}>{uiText(info?.kind === "bill" ? "Open bill" : "Open holiday")}</button>
      : info && history && <form onSubmit={async event => {
        event.preventDefault(); if (busy || !acceptedHistory || !paymentReady) return;
        infoRequest.current?.abort(); infoRequest.current = null;
        setBusy(true); setError("");
        try {
          const response = await fetch("/api/invite", { method: "POST", headers: financialFormatHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ mode: "accept", token, acceptHistory: true, historySnapshot: info.historySnapshot, ...(info.paymentDetails ? { paymentDetails: chosenPayment } : {}) }) });
          const body = await response.json() as { tripId?: string; error?: string };
          if (!response.ok) {
            if (response.status === 409) await refreshInfo();
            throw Error(body.error || "Unable to join.");
          }
          onJoined(body.tripId || info.tripId);
        } catch (cause) { setError(cause instanceof Error ? cause.message : "Unable to join."); }
        finally { setBusy(false); }
      }}>
        <section className="join-history" aria-labelledby="join-history-title">
          <h3 id="join-history-title">{info.memberName}{uiText("’s saved financial history")}</h3>
          <p className="join-history-counts">{history.expenseCount} {history.expenseCount === 1 ? uiText("expense") : uiText("expenses")}{uiText(" involving this traveller · ")}{history.paymentCount}{uiText(" recorded ")}{history.paymentCount === 1 ? uiText("payment") : uiText("payments")} · {history.currency}</p>
          {history.available ? <>
            <dl className="join-history-totals">
              <div><dt>{uiText("Cost share")}</dt><dd>{money(history.costShare)}</dd></div>
              <div><dt>{uiText("Paid upfront")}</dt><dd>{money(history.paidUpfront)}</dd></div>
              <div><dt>{uiText("Payments sent")}</dt><dd>{money(history.paymentsSent)}</dd></div>
              <div><dt>{uiText("Payments received")}</dt><dd>{money(history.paymentsReceived)}</dd></div>
              <div><dt>{history.netBalance < 0 ? uiText("Still owes") : history.netBalance > 0 ? uiText("Should receive") : uiText("Settled up")}</dt><dd>{money(Math.abs(history.netBalance))}</dd></div>
            </dl>
            <p className="footnote">{uiText("Paid upfront − cost share + payments sent − payments received = balance. These amounts use the saved item splits and currency conversions.")}</p>
          </> : <p className="error" role="alert">{history.message}{uiText(" Ask the organiser to review these expenses before relying on the totals.")}</p>}
          <p className="footnote">{uiText("Joining links these existing records to your account. It does not record a payment or transfer any money.")}</p>
        </section>
        {info.paymentDetails && <InheritedPaymentDetails info={info as JoinInfo & { paymentDetails: NonNullable<JoinInfo["paymentDetails"]> }} choice={chosenPayment} busy={busy}
          onChoose={value => setPaymentChoice({ snapshot: info.historySnapshot, value })} />}
        <label className="join-history-confirm">
          <input type="checkbox" required checked={acceptedHistory} disabled={busy} onChange={event => setAcceptedHistorySnapshot(event.target.checked ? info.historySnapshot : null)} />
          <span>{uiText("I have reviewed this history and agree to join as ")}{info.memberName}.</span>
        </label>
        <button className="primary" disabled={busy || !acceptedHistory || !paymentReady}>{busy ? uiText("Joining…") : uiText(info?.kind === "bill" ? "Confirm history & join bill" : "Confirm history & join holiday")}</button>
      </form>}
  </div>;
}
