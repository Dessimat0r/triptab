"use client";
import { t as uiText } from "@/lib/ui-language";


import { useLayoutEffect, useId, useRef, useState } from "react";
import PagedList from "./paged-list";
import { Check, Plus } from "lucide-react";
import { validCalendarDate } from "@/lib/dates";
import { TripReceiptLanguage } from "@/components/receipt-language-select";
import { receiptLanguageSchema } from "@/lib/receipt-languages";
import { isBill, type Trip } from "@/lib/model";
import { currencyAmountLimit } from "@/lib/currency-policy";
import { amountTextProblem } from "@/lib/amount-text";
import { amountLimitMessage } from "@/lib/amount-limit";

export type TripDetailsProps = {
  trip: Trip;
  showPeople?: boolean;
  paging: { shown: number; step: number; onMore: () => void };
  accountId?: string;
  busy: boolean;
  error?: string;
  onSave: (next: Trip) => Promise<boolean>;
};

type Member = Trip["members"][number];

/** Budget text in hundredths; undefined when empty and null when unreadable. */
export function parseBudget(text: string, currency?: string): number | undefined | null {
  const value = text.trim().replace(",", ".");
  if (!value) return undefined;
  if (!/^\d+(\.\d{0,2})?$/.test(value)) return null;
  const hundredths = Math.round(Number(value) * 100);
  return Number.isSafeInteger(hundredths) && hundredths > 0 && hundredths <= currencyAmountLimit(currency) ? hundredths : null;
}

const travellerNameMessage = "Enter a traveller name between 1 and 50 characters.";

export function AddTraveller({ disabled, onAdd }: {
  disabled: boolean; onAdd: (name: string) => Promise<boolean>;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState(false);
  return <>
    <form className="add-member" onSubmit={async event => {
      event.preventDefault();
      if (disabled) return;
      const form = event.currentTarget;
      const name = input.current?.value.trim();
      if (!name) {
        setError(true);
        input.current?.focus();
        return;
      }
      if (await onAdd(name)) form.reset();
    }}>
      <input ref={input} name="name" placeholder={uiText("Traveller’s name")} aria-required="true"
        maxLength={50} aria-label={uiText("New traveller name")} aria-invalid={error || undefined}
        aria-describedby={error ? id : undefined} onChange={() => setError(false)} />
      <button type="submit" className="quiet" disabled={disabled}><Plus size={17} />{uiText(" Add")}</button>
    </form>
    {error && <p id={id} className="trip-details-error" role="alert">{uiText(travellerNameMessage)}</p>}
  </>;
}

export function TravellerName({ trip, member, index, busy, onSave }: {
  trip: Trip; member: Member; index: number; busy: boolean; onSave: TripDetailsProps["onSave"];
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [invalidName, setInvalidName] = useState(false);
  const [saved, setSaved] = useState(false);
  const value = draft ?? member.name;
  const locked = busy || submitting;
  const form = useRef<HTMLFormElement>(null), input = useRef<HTMLInputElement>(null);
  // Saving disables the row and a saved name removes Save, so focus would fall to
  // <body>. Return it to the name field once the row is editable again.
  const refocus = useRef(false);
  // A passive effect from an earlier edit can run after submit sets this ref,
  // but before the locked render commits. It would consume the request too
  // early, then disabling the input loses focus. Run with the committed DOM.
  useLayoutEffect(() => { if (refocus.current && !locked) { refocus.current = false; input.current?.focus(); } });
  return <form ref={form} className="traveller-name-form" data-entry-id={member.id} tabIndex={-1} onSubmit={async event => {
    event.preventDefault();
    if (locked) return;
    refocus.current = !!form.current?.contains(document.activeElement);
    setError("");
    setInvalidName(false);
    setSaved(false);
    const name = value.trim();
    if (!name || name.length > 50) { setInvalidName(true); setError(travellerNameMessage); input.current?.focus(); return; }
    if (trip.members.some(person => person.id !== member.id && person.name.trim().toLowerCase() === name.toLowerCase())) {
      setInvalidName(true); setError("Each traveller needs a different name. Add a surname or nickname."); input.current?.focus(); return;
    }
    if (name === member.name) { setDraft(null); setSaved(true); return; }
    setSubmitting(true);
    try {
      const next = { ...trip, members: trip.members.map(person => person.id === member.id ? { ...person, name } : person) };
      if (await onSave(next)) { setDraft(null); setSaved(true); }
      else setError("Unable to save this traveller name. Your edit is still here; try again.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save this traveller name. Your edit is still here.");
    } finally { setSubmitting(false); }
  }}>
    <span className={`avatar color${index % 5}`} aria-hidden="true">{member.name.slice(0, 1).toUpperCase()}</span>
    <div className="traveller-name-fields">
      <label htmlFor={`${id}-name`}>{uiText("Traveller ")}{index + 1}{uiText(" name")}<input ref={input} id={`${id}-name`} value={value} aria-required="true" aria-invalid={invalidName || undefined} maxLength={50} disabled={locked} autoComplete="off" aria-describedby={`${id}-account${error ? " " + id + "-error" : ""}`} onChange={event => {
          setDraft(event.target.value); setError(""); setInvalidName(false); setSaved(false);
        }} />
      </label>
      <p id={`${id}-account`} className="traveller-account-note">{member.userId ? uiText("Account connected") : uiText("Not linked to an account")}{member.email ? ` · ${member.email}` : ""}</p>
      {error && <p id={`${id}-error`} className="trip-details-error" role="alert">{uiText(error)}</p>}
      {saved && <p className="trip-details-success" role="status"><Check size={15} aria-hidden="true" />{uiText(" Traveller name saved.")}</p>}
    </div>
    {(value.trim() !== member.name || submitting || error) && <button type="submit" className="quiet" disabled={locked || value.trim() === member.name} aria-label={uiText("Save traveller {value0} name", { value0: index + 1 })}>{submitting ? uiText("Saving…") : uiText("Save")}</button>}
  </form>;
}

function TripDetailsForm({ trip, showPeople = true, paging, accountId, busy, error: externalError, onSave }: TripDetailsProps) {
  const id = useId();
  const [draft, setDraft] = useState<Partial<{ name: string; startDate: string; endDate: string; receiptLanguage: string; budget: string }>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [nameError, setNameError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const locked = busy || submitting;
  const values = { name: draft.name ?? trip.name, startDate: draft.startDate ?? trip.startDate ?? "", endDate: draft.endDate ?? trip.endDate ?? "", receiptLanguage: draft.receiptLanguage ?? trip.receiptLanguage ?? "auto",
    budget: draft.budget ?? (trip.budget ? (trip.budget / 100).toFixed(2) : "") };
  const parsedBudget = parseBudget(values.budget, trip.currency);
  const changed = values.name.trim() !== trip.name || values.startDate !== (trip.startDate || "") || values.endDate !== (trip.endDate || "") || values.receiptLanguage !== (trip.receiptLanguage || "auto") || parsedBudget !== (trip.budget ?? undefined);
  function change(field: keyof typeof values, value: string) {
    setDraft(previous => ({ ...previous, [field]: value })); setError(""); setSaved(false);
    if (field === "name") setNameError("");
  }
  return <section className="panel trip-details-panel" aria-labelledby={`${id}-heading`}>
    <h3 id={`${id}-heading`}>{uiText(isBill(trip) ? "Bill details" : "Holiday details")}</h3>
    {!isBill(trip) && <p className="footnote">{uiText("Travellers in this holiday can update its name, dates, budget and display names.")}</p>}
    <form className="holiday-details-form" onSubmit={async event => {
      event.preventDefault();
      if (locked) return;
      setError(""); setSaved(false);
      const name = values.name.trim();
      if (!name || name.length > 100) {
        setNameError(isBill(trip) ? "Enter a bill name between 1 and 100 characters." : "Enter a holiday name between 1 and 100 characters.");
        nameInput.current?.focus();
        return;
      }
      setNameError("");
      if (values.startDate && !validCalendarDate(values.startDate)) { setError("Enter a valid holiday start date."); return; }
      if (values.endDate && !validCalendarDate(values.endDate)) { setError("Enter a valid holiday end date."); return; }
      if (values.startDate && values.endDate && values.endDate < values.startDate) { setError("The end date must be on or after the start date."); return; }
      const next: Trip = { ...trip, name };
      if (values.receiptLanguage !== (trip.receiptLanguage || "auto")) next.receiptLanguage = receiptLanguageSchema.parse(values.receiptLanguage);
      if (values.startDate) next.startDate = values.startDate; else delete next.startDate;
      if (values.endDate) next.endDate = values.endDate; else delete next.endDate;
      if (parsedBudget === null && amountTextProblem(values.budget, trip.currency) === "limit") { setError(amountLimitMessage(trip.currency)); return; }
      if (parsedBudget === null) { setError("Enter the budget as an amount such as 1500 or 1500.00, or leave it empty."); return; }
      if (parsedBudget) next.budget = parsedBudget; else delete next.budget;
      setSubmitting(true);
      try {
        if (await onSave(next)) { setDraft({}); setSaved(true); }
        else setError(isBill(trip) ? "Unable to save the bill details. Your edits are still here; try again." : "Unable to save the holiday details. Your edits are still here; try again.");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : isBill(trip) ? "Unable to save the bill details. Your edits are still here." : "Unable to save the holiday details. Your edits are still here.");
      } finally { setSubmitting(false); }
    }}>
      <label htmlFor={`${id}-name`}>{uiText(isBill(trip) ? "Bill name" : "Holiday name")}<input ref={nameInput} id={`${id}-name`} value={values.name} aria-required="true" maxLength={100}
        aria-invalid={!!nameError || undefined} aria-describedby={nameError ? `${id}-name-error` : undefined}
        disabled={locked} onChange={event => change("name", event.target.value)} />
      </label>
      {nameError && <p id={`${id}-name-error`} className="trip-details-error" role="alert">{uiText(nameError)}</p>}
      {!isBill(trip) && <><div className="fieldpair holiday-dates">
        <label htmlFor={`${id}-start`}>{uiText("Start date (optional)")}<input id={`${id}-start`} type="date" value={values.startDate} max={values.endDate || undefined} disabled={locked} onChange={event => change("startDate", event.target.value)} />
        </label>
        <label htmlFor={`${id}-end`}>{uiText("End date (optional)")}<input id={`${id}-end`} type="date" value={values.endDate} min={values.startDate || undefined} disabled={locked} onChange={event => change("endDate", event.target.value)} />
        </label>
      </div>
      <label htmlFor={`${id}-budget`}>{uiText("Group budget in ")}{trip.currency}{uiText(" (optional)")}<input id={`${id}-budget`} inputMode="decimal" autoComplete="off" value={values.budget} disabled={locked} placeholder={uiText("e.g. 2000")} onChange={event => change("budget", event.target.value)} />
      </label>
      <TripReceiptLanguage value={receiptLanguageSchema.parse(values.receiptLanguage)} onChange={value=>change("receiptLanguage",value)} destination={()=>values.name} busy={locked} accountId={accountId} tripId={trip.id} /></>}
      {(error || externalError) && <p className="error" role="alert">{externalError || uiText(error)}</p>}
      <div className="holiday-details-actions">
        <button type="submit" className="primary phone-wide" disabled={locked || !changed}>{submitting ? uiText("Saving…") : uiText(isBill(trip) ? "Save bill details" : "Save holiday details")}</button>
        {saved && <p className="trip-details-success" role="status"><Check size={15} aria-hidden="true" />{uiText(isBill(trip) ? "Bill details saved." : " Holiday details saved.")}</p>}
      </div>
    </form>
    <p className="footnote">{uiText("Settle in ")}{trip.currency}{uiText(". Each expense keeps its original currency and transaction time. Saved expenses and payments keep the same traveller assignments when a display name changes.")}</p>
    {showPeople && <div className="trip-traveller-names">
      <h3>{uiText("Traveller display names")}</h3>
      <p className="footnote">{uiText("These labels belong to this holiday. Connected accounts and personal profiles keep their identities.")}</p>
      <PagedList {...paging} noun={uiText("traveller names")} items={trip.members} itemKey={member => member.id}
        renderItem={(member, index) => <TravellerName key={member.id} trip={trip} member={member} index={index} busy={locked} onSave={onSave} />} />
    </div>}
  </section>;
}

export default function TripDetails(props: TripDetailsProps) {
  return <TripDetailsForm key={props.trip.id} {...props} />;
}
