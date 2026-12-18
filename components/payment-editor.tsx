"use client";
import { t as uiText } from "@/lib/ui-language";


import { useEffect, useId, useState } from "react";
import { X } from "lucide-react";
import { balances, paymentSchema, type Payment, type Trip } from "@/lib/model";
import { localDate } from "@/lib/dates";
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

export default function PaymentEditor({ trip, initial, busy, checkingSave, error, restoredFrom, restoreOpener, onClose, onSave }: PaymentEditorProps) {
  const id = useId();
  const footerRef = useStickyFooterReveal(".payment-editor");
  const [paymentId] = useState(initial.id);
  const [from, setFrom] = useState(initial.from);
  const [to, setTo] = useState(initial.to);
  const [amount, setAmount] = useState(initial.amount ? (initial.amount / 100).toFixed(2) : "");
  const [date, setDate] = useState(() => initial.date || localDate());
  const [time, setTime] = useState(initial.time || "");
  const [timezone, setTimezone] = useState(() => initial.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/London");
  const [method, setMethod] = useState(initial.method || "");
  const [note, setNote] = useState(initial.note || "");
  // Compare the raw fields (including invalid input) with the form as opened.
  // Review stores a validated snapshot but doesn't save or reset these fields.
  const fields = [from, to, amount, date, time, timezone, method, note];
  const [openedFields] = useState(fields);
  const dirty = fields.some((value, index) => value !== openedFields[index]);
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
  const locked = busy || submitting;
  // The typed text stays as typed; Review is refused while it is above the limit.
  const amountOverLimit = amountTextProblem(amount) === "limit";
  const existing = trip.payments.some(payment => payment.id === paymentId);
  const name = (memberId: string) => trip.members.find(member => member.id === memberId)?.name || "Traveller";
  const money = (value: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: trip.currency, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value / 100);

  async function requestClose() {
    if (locked) return;
    if (!dirty) { onClose(); return; }
    if (await confirm({
      title: "Discard unsaved changes?",
      message: "These payment changes haven’t been saved. Closing now loses what you entered.",
      confirmLabel: "Discard changes", cancelLabel: "Keep editing", destructive: true,
    })) setDiscardApproved(true);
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
    <ModalA11y className="overlay" onClose={() => void requestClose()}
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
                <label htmlFor={`${id}-from`}>{uiText("Paid by")}<select id={`${id}-from`} value={from} disabled={locked} onChange={event => setFrom(event.target.value)} required>
                    <option value="">{uiText("Choose a traveller")}</option>
                    {trip.members.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}
                  </select>
                </label>
                <label htmlFor={`${id}-to`}>{uiText("Paid to")}<select id={`${id}-to`} value={to} disabled={locked} onChange={event => setTo(event.target.value)} required>
                    <option value="">{uiText("Choose a traveller")}</option>
                    {trip.members.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}
                  </select>
                </label>
              </div>
              <label htmlFor={`${id}-amount`}>{uiText("Amount (")}{trip.currency})
                <input id={`${id}-amount`} value={amount} disabled={locked} required inputMode="decimal" placeholder="0.00" aria-invalid={amountOverLimit || undefined} aria-describedby={amountOverLimit ? `${id}-amount-limit` : undefined} className={amountOverLimit ? "amount-invalid" : undefined} onChange={event => setAmount(event.target.value)} />
              </label>
              {amountOverLimit && <span id={`${id}-amount-limit`} className="amount-limit-error" role="alert">{amountLimitMessage(trip.currency)}</span>}
              <div className="fieldpair fieldpair--keep">
                <label htmlFor={`${id}-date`}>{uiText("Date")}<input id={`${id}-date`} type="date" value={date} disabled={locked} required onChange={event => setDate(event.target.value)} />
                </label>
                <label htmlFor={`${id}-time`}>{uiText("Time (optional)")}<input id={`${id}-time`} type="time" value={time} disabled={locked} onChange={event => setTime(event.target.value)} />
                </label>
              </div>
              <label htmlFor={`${id}-timezone`}>{uiText("Timezone")}<input id={`${id}-timezone`} value={timezone} disabled={locked} maxLength={100} placeholder={uiText("Europe/London")} required={!!time} onChange={event => setTimezone(event.target.value)} />
              </label>
              <label htmlFor={`${id}-method`}>{uiText("Payment method (optional)")}<input id={`${id}-method`} value={method} disabled={locked} maxLength={80} placeholder={uiText("Bank transfer, cash…")} onChange={event => setMethod(event.target.value)} />
              </label>
              <label htmlFor={`${id}-note`}>{uiText("Note (optional)")}<textarea id={`${id}-note`} autoComplete="off" value={note} disabled={locked} maxLength={500} rows={3} placeholder={uiText("Add any useful details")} onChange={event => setNote(event.target.value)} />
              </label>
            </>
          )}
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
