"use client";
import { t as uiText } from "@/lib/ui-language";


import { useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { focusExpenseTarget } from "@/components/expense-quick-review";
import { CURRENCIES } from "@/lib/model";
import type { ReceiptEditor } from "@/lib/receipt-processing";
import { receiptEditorTotal } from "@/lib/receipt-processing";
import { acknowledgeReceiptDifference, canConfirmReceiptWarning, excludeReceiptAdjustment, linkedPrintedAdjustments, requiresPrintedAdjustmentLink, receiptOfferReviewScopes, receiptReviewPoints, receiptAmountBreakdown, reconcileReceiptScan, receiptScanFingerprint, receiptWarningLabel, RESOLVABLE_SCAN_WARNINGS as resolvable } from "@/lib/receipt-scan";
import { formatMoney, formatMoneyInput } from "@/lib/money-format";
import { amountTextProblem, parseAmountText } from "@/lib/amount-text";
import { amountLimitMessage, amountUnfinishedMessage } from "@/lib/amount-limit";

export function receiptMoney(amount: number, currency: string | null | undefined) {
  return currency ? formatMoney(amount, currency) : uiText("{value0} · currency needed", { value0: (amount / 100).toFixed(2) });
}
const warningNames: Record<string, string> = {
  "unreadable-amount": "Item price is unreadable. Enter the full line price after checking the image.",
  "uncertain-description": "Item description needs checking against the image.",
  "currency-mismatch": "The selected currency differs from the printed currency. Check both before saving.",
  "ambiguous-currency": "The receipt currency needs your confirmation.",
  "subtotal-mismatch": "The item prices differ from the printed subtotal.",
  "total-mismatch": "The item prices and adjustments differ from the printed total.",
  "possible-duplicate": "These lines may be duplicates. Check the image before removing anything.",
  "unmapped-adjustment": "A discount, refund or charge needs checking. Review its scope and add the appropriate adjustment; keep original item prices.",
  "included-tax-ambiguous": "Check whether this tax is already included. Only extra tax should be added.",
  "image-may-be-incomplete": "The image may not contain the whole receipt. Check every line and the printed total.",
  "low-confidence": "This receipt detail is uncertain. Check it against the image.",
  "missing-printed-total": "The printed total is unavailable. Enter it only if you can read it, or explicitly review the itemised prices below.",
  "unassigned-item": "Choose who owes this item's cost.",
};

function PrintedAmount({ field, label, value, currency, held, onDraft, onChange }: {
  field: "printedSubtotal" | "printedTotal"; label: string; value?: number | null; currency?: string | null;
  held?: string; onDraft: (field: string, text: string | null) => void; onChange: (value: number | null) => void;
}) {
  const [text, setText] = useState(value === null || value === undefined ? "" : formatMoneyInput(value, currency));
  useEffect(() => {
    if (held !== undefined) return;
    let active = true;
    Promise.resolve().then(() => {
      if (active) setText(previous => (!previous && (value === null || value === undefined)) || parseAmountText(previous, currency)?.hundredths === value ? previous : value === null || value === undefined ? "" : formatMoneyInput(value, currency));
    });
    return () => { active = false; };
  }, [value, currency, held]);
  // The earlier numeric evidence remains intact until a complete correction.
  // Raw unfinished text belongs to the editor and its recovery checkpoint.
  const shown = held ?? text;
  const overLimit = amountTextProblem(shown, currency) === "limit";
  const unresolved = held !== undefined;
  const id = `expense-${field}-amount`;
  return <label>{label}<input id={id} aria-label={label} inputMode="decimal" placeholder={uiText("Not readable yet")} value={shown}
    aria-invalid={unresolved || undefined} aria-describedby={unresolved ? id + "-error" : undefined} className={unresolved ? "amount-invalid" : undefined} onChange={event => {
      const next = event.target.value;
      const parsed = parseAmountText(next, currency);
      if (!parsed && amountTextProblem(next, currency) !== "limit") return;
      setText(next);
      if (!parsed || (parsed.hundredths === undefined && parsed.text)) {
        onDraft(field, next);
        return;
      }
      onDraft(field, null);
      const amount = parsed.hundredths ?? null;
      if (amount !== (value ?? null)) onChange(amount);
    }} />{unresolved && <span id={id + "-error"} className="amount-limit-error" role="alert">{overLimit ? amountLimitMessage(currency ?? "") : amountUnfinishedMessage()}</span>}</label>;
}

/**
 * What the receipt says, at the top of Purchase: the photo, the printed and
 * itemised totals, and anything only a correction can resolve. Points that
 * Save confirms are listed once, under Check & save; who shares each line is
 * shown by the lines themselves.
 */
export default function ReceiptScanReview({ entry, onChange, photo, children, compact = false, amountDrafts, onAmountDraft }: { entry: ReceiptEditor; onChange: (entry: ReceiptEditor) => void; photo?: ReactNode; children?: ReactNode; compact?: boolean; amountDrafts: Record<string, string>; onAmountDraft: (field: string, text: string | null) => void }) {
  const titleId = useId();
  const scan = useMemo(() => entry.receiptScan && reconcileReceiptScan(entry), [entry]);
  if (!entry.receiptId && !entry.receiptScan) return null;
  const linkedAdjustments = linkedPrintedAdjustments(entry);
  const calculated = receiptEditorTotal(entry);
  const separateTip = scan && calculated !== null ? receiptAmountBreakdown(entry).separateTip : 0;
  const unknown = entry.items.filter(item => item.amount === null).length;
  // A printed-total difference is explained and resolved once, under Check & save.
  const warnings = scan?.warnings.filter(warning => !warning.resolved && warning.code !== "unassigned-item" && !isDifference(warning.code) && !canConfirmReceiptWarning(entry, warning)) || [];
  const name = (itemId?: string) => entry.items.find(item => item.id === itemId)?.name || uiText("Item needing review");
  const body = <div className="receipt-scan-review-body">
      <h4 id={titleId}>{!scan ? uiText("Receipt not processed yet") : scan.status === "matched" ? uiText("Receipt totals match exactly") : uiText("Receipt needs review")}</h4>
      {!scan && <p>{uiText("Your photo is stored. Uploading a photo or copying a prompt does not mean its items have been read.")}</p>}
      <dl className="receipt-scan-totals">
        <div><dt>{uiText("Printed receipt total")}</dt><dd>{scan?.printedTotal === null || scan?.printedTotal === undefined ? uiText("Not verified") : receiptMoney(scan.printedTotal, scan.printedCurrency || entry.currency)}</dd></div>
        <div><dt>{uiText("Itemised total")}</dt><dd>{!entry.items.length ? uiText("Not processed") : calculated === null ? uiText("Incomplete prices") : receiptMoney(calculated - separateTip, entry.currency)}</dd></div>
        {separateTip > 0 && calculated !== null && <>
          <div><dt>{uiText("Tip added separately")}</dt><dd>{receiptMoney(separateTip, entry.currency)}</dd></div>
          <div><dt>{uiText("Expense total including tip")}</dt><dd>{receiptMoney(calculated, entry.currency)}</dd></div>
        </>}
        {scan?.printedSubtotal !== undefined && scan.printedSubtotal !== null && <div><dt>{uiText("Printed subtotal")}</dt><dd>{receiptMoney(scan.printedSubtotal, scan.printedCurrency || entry.currency)}</dd></div>}
      </dl>
      {(!entry.items.length || unknown > 0 || !entry.currency) && <p className="receipt-review-counts">{entry.items.length} {entry.items.length === 1 ? uiText("line") : uiText("lines")}{unknown ? uiText(unknown === 1 ? " · {value0} missing price" : " · {value0} missing prices", { value0: unknown }) : ""}{!entry.currency ? uiText(" · currency needs review") : ""}</p>}
      {!!warnings.length && <ul className="receipt-scan-warnings">{warnings.map((warning, index) => <li key={`${warning.code}:${warning.itemId || index}`}>
        <strong>{warning.itemId ? `${name(warning.itemId)}: ` : ""}{uiText(warningNames[warning.code] || "Check this receipt detail.")}</strong>
        {"difference" in warning && typeof warning.difference === "number" && <span>{uiText("Difference: ")}{receiptMoney(warning.difference, entry.currency)}</span>}
        {warning.observedText && <span>{uiText("Printed: ")}{warning.observedText}</span>}
      </li>)}</ul>}
      {children}
      {scan && <details className="receipt-printed-evidence"><summary>{uiText("Check or correct printed totals")}</summary>
        <p>{uiText("Enter only amounts you can read on the receipt. These are evidence from the image, separate from the itemised calculation.")}</p>
        {!!linkedAdjustments.length && <ul aria-label={uiText("Applied printed adjustments")}>{linkedAdjustments.map(({ line, adjustment }) =>
          <li key={adjustment.id}>{line.observedText || uiText("Receipt line {value0}", { value0: (line.lineIndex ?? 0) + 1 })}
            {" · "}{uiText("Linked to adjustment")}{adjustment.label && `: ${adjustment.label}`}</li>)}</ul>}
        <label>{uiText("Printed currency")}<select aria-label={uiText("Printed currency")} value={scan.printedCurrency || ""} onChange={event => onChange({ ...entry, receiptScan: { ...scan, printedCurrency: event.target.value || null, fieldSources: { ...scan.fieldSources, printedCurrency: "user" }, acknowledgement: undefined } })}><option value="">{uiText("Not readable")}</option>{CURRENCIES.map(currency => <option key={currency.code} value={currency.code}>{currency.code} · {currency.name}</option>)}</select></label>
        <div className="fieldpair">{(["printedSubtotal", "printedTotal"] as const).map(field => <PrintedAmount key={field} field={field} held={amountDrafts[field]} onDraft={onAmountDraft} currency={scan.printedCurrency || entry.currency} label={field === "printedTotal" ? uiText("Printed grand total") : uiText("Printed subtotal (optional)")} value={scan[field]} onChange={value => {
          onChange({ ...entry, receiptScan: { ...scan, [field]: value, fieldSources: { ...scan.fieldSources, [field]: "user" }, acknowledgement: undefined } });
        }} />)}</div>
      </details>}
    </div>;
  if (compact && scan?.status === 'matched' && calculated !== null) return <section className="receipt-scan-review receipt-scan-review--compact">
    {photo}{separateTip > 0 && <p>{uiText("Tip added separately")}: {receiptMoney(separateTip, entry.currency)}</p>}<details><summary><strong>{uiText('Receipt totals match exactly')}</strong><b>{receiptMoney(calculated - separateTip, entry.currency)}</b></summary>{body}</details>
  </section>;
  return <section className="receipt-scan-review" aria-labelledby={titleId}>{photo}{body}</section>;
}

const isDifference = (code: string) => code === "total-mismatch" || code === "subtotal-mismatch";

/**
 * Nothing is acknowledged in the editor. The footer confirms this current
 * evidence on submit. A printed-total difference is never part of that
 * confirmation: it is reconciled, or saved only with a written exception.
 */
export function ReceiptReviewSummary({ entry, fxWarning, onChange, onAdjustment, onApplyLine }: {
  entry: ReceiptEditor; fxWarning?: string; onChange?: (entry: ReceiptEditor) => void;
  /** Open the discount form, prefilled with the unexplained difference. */
  onAdjustment?: (kind: "discount" | "charge", amount?: number) => void;
  /** Open the adjustment form for an unmapped printed money line. */
  onApplyLine?: (line: { lineIndex: number; observedText?: string; amount?: number }) => void;
}) {
  const [reason, setReason] = useState("");
  const scan = entry.receiptScan && reconcileReceiptScan(entry);
  const mismatch = scan?.warnings.find(warning => warning.code === "total-mismatch")
    ?? scan?.warnings.find(warning => warning.code === "subtotal-mismatch");
  const accepted = !!scan?.acknowledgement?.reason && scan.acknowledgement.fingerprint === receiptScanFingerprint(entry);
  const warnings = receiptReviewPoints(entry);
  const offers = receiptOfferReviewScopes(entry);
  const amount = receiptEditorTotal(entry);
  const points = warnings.flatMap((warning, index) => {
    const ids = warning.itemId ? [warning.itemId] : warning.itemIds || [];
    // Missing financial values and empty names require correction, never acceptance.
    if (warning.code === 'uncertain-description' && ids.some(id => !entry.items.find(item => item.id === id)?.name.trim())) return [];
    let message: string;
    if (warning.code === 'ambiguous-currency' && entry.currency) message = uiText("Currency read as {value0}", { value0: entry.currency });
    else if (warning.code === 'missing-printed-total') message = amount === null ? uiText('Printed total not readable — saving the itemised amount once prices are complete') : uiText('Printed total not readable — saving the itemised {value0}', { value0: receiptMoney(amount, entry.currency) });
    else if (resolvable.has(warning.code)) message = uiText(warning.code === "unmapped-adjustment" ? warningNames[warning.code] : receiptWarningLabel(warning.code));
    else return [];
    const names = ids.map(id => entry.items.find(item => item.id === id)?.name).filter(Boolean).join(', ');
    const printedLine = scan?.sourceLines?.find(line => line.lineIndex === warning.lineIndex
      && (warning.observedText === undefined || line.observedText === warning.observedText));
    const competingLines = scan?.sourceLines?.filter(line => line.lineIndex === warning.lineIndex && requiresPrintedAdjustmentLink(line)) ?? [];
    return [{ printedLine, canLink: competingLines.length === 1, key: `${warning.code}:${index}`, code: warning.code, message: `${message}${names ? `: ${names}` : ''}`, ids, warning, observedText: warning.observedText, lineIndex: warning.lineIndex }];
  });
  if (!points.length && !offers.length && !fxWarning && !mismatch) return null;
  return <>{mismatch && <div className="receipt-difference" id="expense-receipt-difference" role="status">
    <strong>{receiptMoney(Math.abs(mismatch.difference || 0), entry.currency)} {uiText("difference to explain")}</strong>
    <p>{uiText(mismatch.code === "total-mismatch" ? "The itemised total differs from the printed total. Saving is blocked until you reconcile the difference or record an exception." : "The item prices differ from the printed subtotal. Saving is blocked until you reconcile the difference or record an exception.")}</p>
    <div className="action-row">
      <button type="button" className="quiet" onClick={() => focusExpenseTarget("expense-items")}>{uiText("Review extracted items")}</button>
      {onAdjustment && <><button type="button" className="quiet" onClick={() => onAdjustment("discount", (mismatch.difference ?? 0) > 0 ? mismatch.difference : undefined)}>{uiText("Add or correct a discount")}</button><button type="button" className="quiet" onClick={() => onAdjustment("charge", (mismatch.difference ?? 0) < 0 ? -mismatch.difference! : undefined)}>{uiText("Add a missing charge")}</button></>}
    </div>
    {accepted ? <p>{uiText("Exception recorded for saving. This receipt remains unreconciled. Reason: ")}{scan!.acknowledgement!.reason}</p> : onChange && <details>
      <summary>{uiText("Save anyway with a written reason")}</summary>
      <p>{uiText("Your reason and this evidence will be saved in the receipt history; the difference will remain visible.")}</p>
      <label>{uiText("Reason for the receipt difference")}<textarea aria-label={uiText("Reason for the receipt difference")} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} /></label>
      <button type="button" className="quiet" disabled={!reason.trim()} onClick={() => onChange(acknowledgeReceiptDifference(entry, reason))}>{uiText("Accept this difference with my reason")}</button>
    </details>}
  </div>}
  {(!!points.length || !!offers.length || !!fxWarning) && <section id="expense-receipt-review-points" className="receipt-review-summary" aria-label={uiText("Confirm when saving")}>
    <h4 id="expense-receipt-confirmation" tabIndex={-1}>{uiText("Confirm when saving")}</h4>
    <p>{uiText("Check these details against the receipt before confirming the itemised amount.")}{points.some(point => point.code === "unmapped-adjustment") && <> {uiText("Printed adjustments need their own decision.")}</>}</p>
    <ul>{points.map(point => <li key={point.key}>
      <span>{point.message}</span>
      {point.observedText && <small>{uiText("Printed: ")}{point.observedText}</small>}
      {point.ids.map(id => <button key={id} type="button" className="quiet" onClick={() => focusExpenseTarget(`expense-item-${id}`, "input[required]")}>{uiText("Check ")}{entry.items.find(item => item.id === id)?.name || uiText('item')}</button>)}
      {point.lineIndex !== undefined && <small>{uiText("Receipt line ")}{point.lineIndex + 1}</small>}
      {onApplyLine && point.canLink && point.code === "unmapped-adjustment" && point.lineIndex !== undefined && <button type="button" className="quiet"
        onClick={() => onApplyLine({ lineIndex: point.lineIndex!, observedText: point.observedText, amount: point.printedLine?.amount ?? undefined })}>
        {uiText((point.printedLine?.amount ?? 0) > 0 ? "Apply as charge" : "Apply as discount")}</button>}
      {onChange && point.code === "unmapped-adjustment" && <button type="button" className="quiet"
        onClick={() => onChange(excludeReceiptAdjustment(entry, point.warning))}>{uiText("Not part of this bill")}</button>}
    </li>)}{offers.map(({ adjustment, items }) => <li key={`offer:${adjustment.id}`}>
      <span>{uiText("Check this suggested discount against the receipt:")} {adjustment.label || uiText("Discount")}</span>
      <small>{items.map(item => item.name).join(", ")}</small>
      <button type="button" className="quiet" onClick={() => focusExpenseTarget("expense-discounts")}>{uiText("Check discount items")}</button>
    </li>)}{fxWarning && <li><span>{fxWarning}</span><button type="button" className="quiet" onClick={() => focusExpenseTarget("expense-fx-panel", "#expense-fx-rate")}>{uiText("Check rate")}</button></li>}</ul>
  </section>}</>;
}
