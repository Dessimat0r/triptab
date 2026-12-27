"use client";
import { t as uiText } from "@/lib/ui-language";


import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { balances, currencyQuantum, paymentSchema, type Payment, type Trip } from "@/lib/model";
import { formatMoney } from "@/lib/money-format";
import { localDate } from "@/lib/dates";
import type { PaymentRecoveryFields } from "@/lib/payment-recovery";
import { amountTextProblem } from "@/lib/amount-text";
import { amountLimitMessage } from "@/lib/amount-limit";
import { useBeforeUnload } from "@/hooks/use-before-unload";
import { useStickyFooterReveal } from "./editor-footer-reveal";
import ModalA11y from "./modal-accessibility";
import { useConfirmation } from "./confirmation-dialog";
import RestorationNotice, { type RestorationInfo } from "./restoration-notice";

export type PaymentEditorProps = {
  trip: Trip;
  initial: Payment;
  busy: boolean;
  checkingSave?: boolean;
  error?: string;
  restoredFrom?: RestorationInfo;
  restoreOpener?: () => HTMLElement | null;
  onClose: () => void;
  recovery?: {
    /** Only passed for a checkpoint that has been authorised and revalidated. */
    initialFields?: PaymentRecoveryFields;
    onChange: (fields: PaymentRecoveryFields) => void | Promise<boolean>;
    /** Close only after this editor's exact checkpoint was discarded. */
    onDiscard: () => Promise<boolean>;
  };
  onSave: (payment: Payment) => Promise<boolean>;
};

function amountInMinorUnits(value: string, currency: string): number {
  if (amountTextProblem(value) === "limit") throw new Error(amountLimitMessage(currency));
  const normalized = value.trim().replace(",", ".");
  if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(normalized)) {
    throw new Error("Enter a positive amount with at most two decimal places.");
  }
  const [whole, fraction = ""] = normalized.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

export default function PaymentEditor({ trip, initial, busy, checkingSave, error, restoredFrom, restoreOpener, onClose, recovery, onSave }: PaymentEditorProps) {
  const id = useId();
  const footerRef = useStickyFooterReveal(".payment-editor");
  const [paymentId] = useState(initial.id);
  const wholeUnit = currencyQuantum(trip.currency) === 100;
  const [fields, setFields] = useState<PaymentRecoveryFields>(() => recovery?.initialFields ?? {
    from: initial.from, to: initial.to, amountText: initial.amount ? (initial.amount / 100).toFixed(wholeUnit && initial.amount % 100 === 0 ? 0 : 2) : "",
    date: initial.date || localDate(), time: initial.time || "",
    timezone: initial.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London",
    method: initial.method || "", note: initial.note || "",
  });
  const { from, to, amountText: amount, date, time, timezone, method, note } = fields;
  const [openedFields] = useState(fields);
  const [resumed] = useState(() => !!recovery?.initialFields);
  // A recovered form is still unsaved even before the first additional edit.
  // Only raw field changes may checkpoint; Review never does.
  const dirty = resumed || (Object.keys(fields) as (keyof PaymentRecoveryFields)[])
    .some(key => fields[key] !== openedFields[key]);
  // Consecutive inputs can arrive before React renders the first edit.
  // Checkpoint from the latest event, including edits still waiting to render.
  const latestFields = useRef(fields);
  const writeRequest = useRef(0);
  const [checkpointWarning, setCheckpointWarning] = useState(false);
  function change(key: keyof PaymentRecoveryFields, value: string) {
    if (latestFields.current[key] === value) return;
    const next = { ...latestFields.current, [key]: value };
    latestFields.current = next;
    setFields(next);
    const request = ++writeRequest.current;
    void Promise.resolve(recovery?.onChange(next)).then(result => {
      if (request === writeRequest.current) setCheckpointWarning(result === false);
    }, () => {
      if (request === writeRequest.current) setCheckpointWarning(true);
    });
  }
  useBeforeUnload(dirty);
  const { confirm, confirming, dialog: discardDialog } = useConfirmation(paymentId);
  const [discardApproved, setDiscardApproved] = useState(false);
  // First commit the disappearance of the nested confirmation. Its focus
  // trap can then release before the payment editor itself restores focus.
  useEffect(() => {
    if (discardApproved && !confirming) onClose();
  }, [discardApproved, confirming, onClose]);
  const [review, setReview] = useState<Payment | null>(null);
  const [localError, setLocalError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const locked = busy || submitting || discarding;
  // The typed text stays as typed; Review is refused while it is above the limit.
  const amountOverLimit = amountTextProblem(amount) === "limit";
  const existing = trip.payments.some(payment => payment.id === paymentId);
  const name = (memberId: string) => trip.members.find(member => member.id === memberId)?.name || "Traveller";
  const money = (value: number) => formatMoney(value, trip.currency);

  async function requestClose() {
    if (locked) return;
    if (!dirty && !recovery) { onClose(); return; }
    if (dirty && !await confirm({
      title: "Discard unsaved changes?",
      message: "These payment changes haven’t been saved. Closing now loses what you entered.",
      confirmLabel: "Discard changes", cancelLabel: "Keep editing", destructive: true,
    })) return;
    if (recovery) {
      setDiscarding(true);
      try {
        if (!await recovery.onDiscard()) throw Error("TripTab could not discard this payment draft. Your details are still here.");
      } catch {
        setLocalError(uiText("TripTab could not discard this payment draft. Your details are still here."));
        return;
      } finally { setDiscarding(false); }
    }
    setDiscardApproved(true);
  }

  function validate(payment: Payment): Payment {
    const parsed = paymentSchema.safeParse(payment);
    if (!parsed.success) throw new Error(parsed.error.issues[0]?.message || "Check the payment details.");
    if (!trip.members.some(member => member.id === payment.from) || !trip.members.some(member => member.id === payment.to)) {
      throw new Error("Choose two travellers from this holiday.");
    }
    if (payment.from === payment.to) throw new Error("Choose a different recipient.");
    if (payment.amount <= 0) throw new Error("The payment must be greater than zero.");
    return parsed.data;
  }

  let warning = "";
  let before: number[] = [];
  try {
    before = balances({ ...trip, payments: trip.payments.filter(payment => payment.id !== paymentId) });
    if (review) {
      const sender = before[trip.members.findIndex(member => member.id === review.from)];
      const recipient = before[trip.members.findIndex(member => member.id === review.to)];
      if (sender >= 0 || recipient <= 0) {
        warning = "This transfer goes against the current balances. Confirm it only if this money was actually transferred.";
      } else if (review.amount > Math.min(-sender, recipient)) {
        warning = "This amount is larger than the current balance between these travellers and will create an overpayment. Confirm it only if this money was actually transferred.";
      }
    }
  } catch {
    warning = "Current balances could not be checked. Review the holiday expenses before confirming this payment.";
  }
  if (review) {
    const matches = trip.payments.filter(payment => payment.id !== paymentId &&
      payment.from === review.from && payment.to === review.to &&
      payment.amount === review.amount && payment.date === review.date);
    if (matches.length) {
      const details = [...new Set(matches.slice(0, 3).map(payment =>
        [payment.time ? `at ${payment.time}${payment.timezone ? ` (${payment.timezone})` : ""}` : "", payment.method ? `by ${payment.method}` : ""].filter(Boolean).join(" "),
      ).filter(Boolean))].join("; ");
      warning += `${warning ? " " : ""}${matches.length === 1 ? "Another recorded payment has" : `${matches.length} recorded payments have`} the same sender, recipient, amount and date${details ? `: ${details}` : "."}${details ? "." : ""} Confirm only if this was a separate transfer.`;
    }
  }

  return (<>
    <ModalA11y className="overlay" editorHistory onClose={() => void requestClose()}
      restoreFocus={() => {
        const opener = restoreOpener?.();
        return opener?.isConnected && !opener.matches(":disabled") &&
          !opener.closest('[inert], [aria-hidden="true"]') && opener.getClientRects().length > 0 &&
          getComputedStyle(opener).visibility === "visible" ? opener : null;
      }}>
      <section className="modal small payment-editor" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`}>
        <div className="modalheading">
          <div>
            <span className="eyebrow">{uiText("MONEY ALREADY TRANSFERRED")}</span>
            <h2 id={`${id}-title`}>{review ? uiText("Review payment") : existing ? uiText("Edit payment") : uiText("Record a payment")}</h2>
          </div>
          <button type="button" className="iconbutton" aria-label={uiText("Close payment editor")} disabled={locked} onClick={() => void requestClose()}><X /></button>
        </div>
        {restoredFrom && <RestorationNotice info={restoredFrom} />}
        {resumed && <p className="footnote" role="status">{uiText("Payment draft recovered. Review the details before recording it.")}</p>}
        <form onSubmit={async event => {
          event.preventDefault();
          if (locked) return;
          setLocalError("");
          try {
            if (!review) {
              setReview(validate({
                id: paymentId, from, to, amount: amountInMinorUnits(amount, trip.currency), date,
                ...(time ? { time } : {}),
                ...(timezone.trim() ? { timezone: timezone.trim() } : {}),
                ...(method.trim() ? { method: method.trim() } : {}),
                ...(note.trim() ? { note: note.trim() } : {}),
              }));
              return;
            }
            const payment = validate(review);
            setSubmitting(true);
            if (await onSave(payment)) onClose();
          } catch (cause) {
            setLocalError(cause instanceof Error ? cause.message : "Unable to record this payment. Your details are still here.");
          } finally {
            setSubmitting(false);
          }
        }}>
          {review ? (
            <div className="payment-review">
              <p><strong>{name(review.from)}</strong>{uiText(" paid ")}<strong>{name(review.to)}</strong></p>
              <h3>{money(review.amount)}</h3>
              <dl>
                <dt>{uiText("Date")}</dt><dd>{review.date}{review.time ? uiText(" at {value0}", { value0: review.time }) : ""}</dd>
                {review.timezone && <><dt>{uiText("Timezone")}</dt><dd>{review.timezone}</dd></>}
                {review.method && <><dt>{uiText("Method")}</dt><dd>{review.method}</dd></>}
                {review.note && <><dt>{uiText("Note")}</dt><dd>{review.note}</dd></>}
              </dl>
              {before.length === trip.members.length && (
                <p className="footnote">{uiText("Before this payment: ")}{name(review.from)} {before[trip.members.findIndex(member => member.id === review.from)] < 0 ? uiText("owes") : uiText("is owed")} {money(Math.abs(before[trip.members.findIndex(member => member.id === review.from)] || 0))}; {name(review.to)} {before[trip.members.findIndex(member => member.id === review.to)] < 0 ? uiText("owes") : uiText("is owed")} {money(Math.abs(before[trip.members.findIndex(member => member.id === review.to)] || 0))}.
                </p>
              )}
              {warning && <p className="payment-warning" role="status">{warning}</p>}
              <p className="footnote">{uiText("Confirming records the transfer in TripTab. It does not send money.")}</p>
            </div>
          ) : (
            <>
              <div className="fieldpair">
                <label htmlFor={`${id}-from`}>{uiText("Paid by")}<select id={`${id}-from`} value={from} disabled={locked} onChange={event => change("from", event.target.value)} required>
                    <option value="">{uiText("Choose a traveller")}</option>
                    {trip.members.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}
                  </select>
                </label>
                <label htmlFor={`${id}-to`}>{uiText("Paid to")}<select id={`${id}-to`} value={to} disabled={locked} onChange={event => change("to", event.target.value)} required>
                    <option value="">{uiText("Choose a traveller")}</option>
                    {trip.members.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}
                  </select>
                </label>
              </div>
              <label htmlFor={`${id}-amount`}>{uiText("Amount (")}{trip.currency})
                <input id={`${id}-amount`} value={amount} disabled={locked} required inputMode="decimal" placeholder={wholeUnit ? "0" : "0.00"} aria-invalid={amountOverLimit || undefined} aria-describedby={amountOverLimit ? `${id}-amount-limit` : undefined} className={amountOverLimit ? "amount-invalid" : undefined} onChange={event => change("amountText", event.target.value)} />
              </label>
              {amountOverLimit && <span id={`${id}-amount-limit`} className="amount-limit-error" role="alert">{amountLimitMessage(trip.currency)}</span>}
              <div className="fieldpair fieldpair--keep">
                <label htmlFor={`${id}-date`}>{uiText("Date")}<input id={`${id}-date`} type="date" value={date} disabled={locked} required onChange={event => change("date", event.target.value)} />
                </label>
                <label htmlFor={`${id}-time`}>{uiText("Time (optional)")}<input id={`${id}-time`} type="time" value={time} disabled={locked} onChange={event => change("time", event.target.value)} />
                </label>
              </div>
              <label htmlFor={`${id}-timezone`}>{uiText("Timezone")}<input id={`${id}-timezone`} value={timezone} disabled={locked} maxLength={100} placeholder={uiText("Europe/London")} required={!!time} onChange={event => change("timezone", event.target.value)} />
              </label>
              <label htmlFor={`${id}-method`}>{uiText("Payment method (optional)")}<input id={`${id}-method`} value={method} disabled={locked} maxLength={80} placeholder={uiText("Bank transfer, cash…")} onChange={event => change("method", event.target.value)} />
              </label>
              <label htmlFor={`${id}-note`}>{uiText("Note (optional)")}<textarea id={`${id}-note`} autoComplete="off" value={note} disabled={locked} maxLength={500} rows={3} placeholder={uiText("Add any useful details")} onChange={event => change("note", event.target.value)} />
              </label>
            </>
          )}
          {checkpointWarning && <p className="payment-warning" role="status">{uiText("This payment draft could not be backed up on this device. Your changes are still in this form.")}</p>}
          {checkingSave && <p className="connection-banner" role="status">{uiText("Checking whether it saved…")}</p>}
          {(localError || error) && <p className="error" role="alert">{localError || error}</p>}
          <div className="payment-actions" ref={footerRef}>
            {review && <button type="button" className="quiet" disabled={locked} onClick={() => { setReview(null); setLocalError(""); }}>{uiText("Edit details")}</button>}
            <button className="primary" disabled={locked || (!review && amountOverLimit)}>{locked ? uiText("Saving…") : review ? uiText("Confirm payment") : uiText("Review payment")}</button>
          </div>
        </form>
      </section>
    </ModalA11y>
    {discardDialog}
  </>);
}
