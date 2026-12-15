"use client";
import { t as uiText } from "@/lib/ui-language";


import { useEffect, useId, useState } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import PagedList from "./paged-list";
import { formatMoney as money } from "@/lib/money-format";
import { formatInstant } from "@/lib/dates";
import { hasPaymentDetails, MAX_BANK_DETAILS, normalisePaymentHandle, PAYMENT_METHODS, paymentDetailsOwnChoice, paymentLinks, paymentSourceText, payToProblem, type PayTo, type PaymentMethodKey } from "@/lib/payment-links";
import type { Currency, Trip } from "@/lib/model";
import "./payment-details.css";

type Member = Trip["members"][number];

/**
 * Mirrors the server's rule (lib/store.ts, OPUS-06), which is what actually
 * decides: a linked traveller's details are theirs alone; anyone on the trip
 * may add details for an unlinked traveller who has none; once saved, only the
 * organiser may replace or remove them, and details a traveller saved with
 * their own account before leaving stay as they left them.
 */
export function canEditPaymentDetails(member: Member, accountId?: string, ownerId?: string): boolean {
  if (!accountId) return false;
  if (member.userId) return member.userId === accountId;
  if (!hasPaymentDetails(member.payTo)) return true;
  if (paymentDetailsOwnChoice(member)) return false;
  return accountId === ownerId;
}

function lockedReason(member: Member): string {
  if (member.userId) return uiText("Only {value0} can change these.", { value0: member.name });
  if (paymentDetailsOwnChoice(member)) return uiText("{value0} saved these with their own account before leaving, so they stay as {value0} left them.", { value0: member.name });
  return uiText("Only the organiser can replace or remove saved payment details.");
}

/** Who entered these details and when, in the viewer's language. */
export function paymentSource(member: Member, members: readonly Member[] = []): string {
  return paymentSourceText(member, members, iso => formatInstant(iso), (text, values) => uiText(text, values));
}

async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; }
  catch { return false; }
}

/** One-tap ways to pay a settlement. Opening a link never records a payment. */
export function SettlementPayActions({ payee, amount, currency, reference, members }: {
  payee: Member; amount: number; currency: Currency; reference: string; members?: readonly Member[];
}) {
  const [status, setStatus] = useState("");
  useEffect(() => {
    if (!status) return;
    const timer = setTimeout(() => setStatus(""), 4000);
    return () => clearTimeout(timer);
  }, [status]);
  if (!hasPaymentDetails(payee.payTo)) return null;
  const links = paymentLinks(payee.payTo, amount, currency, reference);
  const formatted = money(amount, currency);
  const copy = async (text: string, label: string) => setStatus(await copyText(text) ? `${label} copied.` : `Copy is unavailable here. Select the ${label.toLowerCase()} to copy it.`);
  const manual = links.filter(link => !link.withAmount).map(link => link.label);
  return <div className="settlement-pay" role="group" aria-label={uiText("Ways to pay {value0}", { value0: payee.name })}>
    <div className="settlement-pay-actions">
      {links.map(link => <a key={link.key} className="quiet" href={link.href} target="_blank" rel="noopener noreferrer"
        aria-label={link.withAmount ? uiText("Pay {value0} {value1} with {value2} (opens {value3})", { value0: payee.name, value1: formatted, value2: link.label, value3: link.label }) : uiText("Open {value0}’s {value1} page (opens {value2}; enter {value3})", { value0: payee.name, value1: link.label, value2: link.label, value3: formatted })}>
        {link.label}<span className="settlement-pay-handle">{payee.payTo![link.key]}</span><ExternalLink size={14} aria-hidden="true" />
      </a>)}
      <button type="button" className="quiet" onClick={() => void copy((amount / 100).toFixed(2), "Amount")}><Copy size={14} aria-hidden="true" />{uiText("Copy amount")}</button>
      {payee.payTo.bank && <button type="button" className="quiet" onClick={() => void copy(payee.payTo!.bank!, "Bank details")}><Copy size={14} aria-hidden="true" />{uiText("Copy bank details")}</button>}
    </div>
    {payee.payTo.bank && <small className="settlement-bank">{uiText("Bank details: ")}<span>{payee.payTo.bank}</span></small>}
    <small className="settlement-pay-source">{paymentSource(payee, members)}</small>
    {manual.length > 0 && <small className="settlement-pay-note">{manual.join(" and ")} {manual.length === 1 ? uiText("opens") : uiText("open")} {payee.name}{uiText("’s page; enter ")}{formatted}{uiText(" there.")}</small>}
    <small className="settlement-pay-status" role="status">{uiText(status)}</small>
  </div>;
}

type Draft = Record<PaymentMethodKey | "bank", string>;
const emptyDraft = (payTo?: PayTo): Draft => ({ paypal: payTo?.paypal ?? "", monzo: payTo?.monzo ?? "", revolut: payTo?.revolut ?? "", wise: payTo?.wise ?? "", bank: payTo?.bank ?? "" });

function PaymentDetailsRow({ trip, member, index, accountId, busy, onSave }: {
  trip: Trip; member: Member; index: number; accountId?: string; busy: boolean; onSave: (next: Trip) => Promise<boolean>;
}) {
  const id = useId();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof Draft, string>>>({});
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const editable = canEditPaymentDetails(member, accountId, trip.ownerId);
  const own = !!accountId && member.userId === accountId;
  const locked = busy || submitting;
  const methods = PAYMENT_METHODS.filter(method => member.payTo?.[method.key]);
  // OPUS-06: details someone else entered (or that predate provenance) become
  // this traveller's own choice only when they keep them explicitly.
  const unconfirmed = own && hasPaymentDetails(member.payTo) && !paymentDetailsOwnChoice(member);
  async function keepDetails() {
    setSubmitting(true); setError(""); setSaved(false);
    try {
      const response = await fetch("/api/trip", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "confirm-payment-details", tripId: trip.id, payTo: member.payTo }) });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw Error(body.error || "Unable to keep these payment details.");
      setSaved(true);
      // The trip view refreshes its saved data on focus; ask for that now.
      window.dispatchEvent(new Event("focus"));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to keep these payment details.");
    } finally { setSubmitting(false); }
  }
  async function removeDetails() {
    setSubmitting(true); setError(""); setSaved(false);
    try {
      const next: Trip = { ...trip, members: trip.members.map(person => {
        if (person.id !== member.id) return person;
        const updated = { ...person }; delete updated.payTo; delete updated.payToSource; return updated;
      }) };
      if (await onSave(next)) setSaved(true);
      else setError("Unable to remove these payment details. Try again.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to remove these payment details.");
    } finally { setSubmitting(false); }
  }
  async function save() {
    if (!draft) return;
    const nextErrors: typeof errors = {}, payTo: PayTo = {};
    for (const method of PAYMENT_METHODS) {
      const value = normalisePaymentHandle(method.key, draft[method.key]);
      if (value === null) nextErrors[method.key] = `Enter only a ${method.label} username or a ${method.host.replace(/\/$/, "")} link, such as ${method.example}. Links for other services or websites can’t be used.`;
      else if (value) payTo[method.key] = value;
    }
    const bank = draft.bank.trim();
    if (bank.length > MAX_BANK_DETAILS) nextErrors.bank = `Use at most ${MAX_BANK_DETAILS} characters.`;
    else if (bank && payToProblem({ bank })) nextErrors.bank = payToProblem({ bank })!;
    else if (bank) payTo.bank = bank;
    setErrors(nextErrors); setError(""); setSaved(false);
    if (Object.keys(nextErrors).length) return;
    const next: Trip = { ...trip, members: trip.members.map(person => {
      if (person.id !== member.id) return person;
      const updated = { ...person };
      if (hasPaymentDetails(payTo)) updated.payTo = payTo; else delete updated.payTo;
      return updated;
    }) };
    setSubmitting(true);
    try {
      if (await onSave(next)) { setDraft(null); setSaved(true); }
      else setError("Unable to save these payment details. Your edits are still here; try again.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save these payment details.");
    } finally { setSubmitting(false); }
  }
  return <div className="payment-details-row" data-entry-id={member.id} tabIndex={-1}>
    <div className="payment-details-heading">
      <span className={`avatar color${index % 5}`} aria-hidden="true">{member.name.slice(0, 1).toUpperCase()}</span>
      <div className="payment-details-identity">
        <b>{member.name}{own ? uiText(" (you)") : ""}</b>
        <small>{hasPaymentDetails(member.payTo)
          ? [...methods.map(method => `${method.label} ${member.payTo![method.key]}`), ...(member.payTo.bank ? ["Bank details"] : [])].join(" · ")
          : uiText("No payment details yet")}</small>
        {hasPaymentDetails(member.payTo) && <small className="payment-details-source">{paymentSource(member, trip.members)}</small>}
        {!editable && hasPaymentDetails(member.payTo) && <small>{lockedReason(member)}</small>}
        {!editable && !hasPaymentDetails(member.payTo) && member.userId && <small>{lockedReason(member)}</small>}
      </div>
      {editable && !draft && <button type="button" className="quiet" disabled={locked} aria-label={uiText("{value0} payment details for {value1}", { value0: hasPaymentDetails(member.payTo) ? "Edit" : "Add", value1: member.name })}
        onClick={() => { setDraft(emptyDraft(member.payTo)); setErrors({}); setError(""); setSaved(false); }}>
        {hasPaymentDetails(member.payTo) ? uiText("Edit") : uiText("Add")}
      </button>}
    </div>
    {unconfirmed && !draft && <div className="payment-details-confirm" role="group" aria-label={uiText("Review payment details entered for you")}>
      <p>{uiText("Someone else entered these payment details for you, or they were saved before TripTab recorded who added them. Others will pay you using them, so keep them only if they are yours.")}</p>
      <div className="payment-details-actions">
        <button type="button" className="primary" disabled={locked} onClick={() => void keepDetails()}>{uiText("Keep as mine")}</button>
        <button type="button" className="quiet" disabled={locked} onClick={() => void removeDetails()}>{uiText("Remove them")}</button>
      </div>
    </div>}
    {!draft && error && <p className="error" role="alert">{uiText(error)}</p>}
    {saved && <p className="trip-details-success" role="status"><Check size={15} aria-hidden="true" />{uiText(" Payment details saved.")}</p>}
    {draft && <form className="payment-details-form" onSubmit={event => { event.preventDefault(); if (!locked) void save(); }}>
      <div className="payment-details-fields">
        {PAYMENT_METHODS.map(method => <label key={method.key} htmlFor={`${id}-${method.key}`}>{method.label}{uiText(" username")}<input id={`${id}-${method.key}`} value={draft[method.key]} maxLength={80} autoComplete="off" autoCapitalize="none" spellCheck={false}
            placeholder={method.example} disabled={locked} aria-invalid={!!errors[method.key]} aria-describedby={errors[method.key] ? `${id}-${method.key}-error` : undefined}
            onChange={event => { setDraft({ ...draft, [method.key]: event.target.value }); setErrors({ ...errors, [method.key]: undefined }); }} />
          {errors[method.key] && <span id={`${id}-${method.key}-error`} className="trip-details-error">{errors[method.key]}</span>}
        </label>)}
      </div>
      <label htmlFor={`${id}-bank`}>{uiText("Bank details (optional)")}<textarea id={`${id}-bank`} rows={2} value={draft.bank} maxLength={MAX_BANK_DETAILS} disabled={locked} placeholder={uiText("Name, IBAN or sort code and account number")}
          aria-invalid={!!errors.bank} onChange={event => { setDraft({ ...draft, bank: event.target.value }); setErrors({ ...errors, bank: undefined }); }} />
        {errors.bank && <span className="trip-details-error">{errors.bank}</span>}
      </label>
      {error && <p className="error" role="alert">{uiText(error)}</p>}
      <div className="payment-details-actions">
        <button type="submit" className="primary" disabled={locked}>{submitting ? uiText("Saving…") : uiText("Save payment details")}</button>
        <button type="button" className="quiet" disabled={submitting} onClick={() => { setDraft(null); setErrors({}); setError(""); }}>{uiText("Cancel")}</button>
      </div>
    </form>}
  </div>;
}

export default function PaymentDetailsPanel({ trip, accountId, busy, paging, onSave }: {
  trip: Trip; accountId?: string; busy: boolean;
  paging: { shown: number; step: number; onMore: () => void };
  onSave: (next: Trip) => Promise<boolean>;
}) {
  const id = useId();
  return <section id="payment-details" className="panel payment-details-panel" aria-labelledby={`${id}-heading`} tabIndex={-1}>
    <h3 id={`${id}-heading`}>{uiText("How to pay each traveller")}</h3>
    <p className="footnote">{uiText("Add a PayPal, Monzo, Revolut or Wise username, or bank details, so others can pay you from Settle up. Everyone on this holiday can see them, who added them and when, and changes stay in its history. A traveller connected to an account can only be changed by that account. Anyone can add details for a traveller without an account; once saved, only the organiser can replace them.")}</p>
    <PagedList {...paging} noun={uiText("payment details")} items={trip.members} itemKey={member => member.id}
      renderItem={(member, index) => <PaymentDetailsRow key={member.id} trip={trip} member={member} index={index} accountId={accountId} busy={busy} onSave={onSave} />} />
  </section>;
}
