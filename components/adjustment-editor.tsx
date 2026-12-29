"use client";
import { t as uiText } from "@/lib/ui-language";
import { useEffect, useId, useLayoutEffect, useMemo, useState } from "react";
import { Minus, Pencil, Plus } from "lucide-react";
import { adjustmentSchema, applyAdjustments, nextOfferLetter, offerLetters, type Adjustment } from "@/lib/adjustments";
import { builtInOffers, offerRuleSchema, type OfferRule, type SavedOffer } from "@/lib/offer-rules";
import { amountTextProblem, parseAmountText } from "@/lib/amount-text";
import { amountLimitMessage, amountUnfinishedMessage } from "@/lib/amount-limit";
import { explicitAdjustmentAmounts, parseOfferPortionCount } from "@/lib/adjustment-form-input";
import { adjustmentOpeningMatches, initialAdjustmentFormValues, projectAdjustmentForm, type AdjustmentDraft, type AdjustmentFormCheckpoint } from "@/lib/adjustment-form-recovery";
import { canonicalJson } from "@/lib/data-utils";
import { formatMoney, formatMoneyInput } from "@/lib/money-format";
import { reviewOfferGroups } from "@/lib/offer-review";
import { previewAdjustment } from "@/lib/adjustment-preview";
import { offerContainmentError, promotionSharing } from "@/lib/offer-containment";
import { reviewedFinancialFormat } from '@/lib/financial-format';
import type { ConfirmedUses } from '@/lib/confirmed-uses-schema';
import { ConfirmedUseFields } from './confirmed-use-fields';
import { EXPENSE_TARGETS } from "@/lib/expense-readiness";
import type { ReceiptEditor } from "@/lib/receipt-processing";
import type { Currency, Draft, Expense } from "@/lib/model";

/** Values for opening the form, e.g. from an unmapped receipt line or a reconciliation difference. */
export type { AdjustmentDraft } from "@/lib/adjustment-form-recovery";
export type AdjustmentDraftStatus = { draft: AdjustmentDraft; changed: boolean; kind: Adjustment["kind"]; previewTotal: number | null; checkpoint?: AdjustmentFormCheckpoint | null };

const money = (amount: number, currency: string | null | undefined) => currency ? formatMoney(amount, currency) : formatMoneyInput(amount, currency);
const newId = () => typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `adjustment-${Date.now()}-${Math.random().toString(16).slice(2)}`;

export function OfferBadge({ letter, onClick, active }: { letter: string; onClick?: () => void; active?: boolean }) {
  const style = `offer-badge offer-badge--${offerLetters.indexOf(letter) % 5}`;
  return onClick ? <button type="button" className={style} aria-label={active === undefined ? uiText("Edit group {value0}", { value0: letter }) : uiText("Group {value0}", { value0: letter })} aria-pressed={active} onClick={event => { event.preventDefault(); onClick(); }}>{letter}</button>
    : <span className={style} aria-label={uiText("Group {value0}", { value0: letter })}>{letter}</span>;
}

function describeScope(adjustment: Adjustment, entry: ReceiptEditor) {
  if (adjustment.scope.type === "receipt") return uiText("Whole receipt");
  const count = adjustment.scope.itemIds.length;
  if (adjustment.rule?.pairing) return uiText("{value0} eligible items", { value0: count });
  return count === 1 ? entry.items.find(item => item.id === (adjustment.scope as { itemIds: string[] }).itemIds[0])?.name || uiText("1 item")
    : uiText("{value0} items", { value0: count });
}

/**
 * Discounts and charges as their own rows (F-02). Printed item prices never
 * change; each row shows what it takes off which lines, and the form shows
 * every person's resulting change before it is added.
 */
type Member = { id: string; name: string; weight?: number };

export default function AdjustmentEditor({ entry, members, settlementCurrency, recoverySettlementCurrency = settlementCurrency, previous, onChange, draft, onDraft, onDraftStatus, highlightedGroup }: {
  entry: ReceiptEditor;
  settlementCurrency: Currency;
  recoverySettlementCurrency?: Currency;
  previous?: Expense | Draft;
  members: Member[];
  onChange: (entry: ReceiptEditor) => void;
  /** The open form, or null. Owned by the parent so other controls can open it. */
  draft: AdjustmentDraft | null;
  onDraft: (draft: AdjustmentDraft | null) => void;
  onDraftStatus: (status: AdjustmentDraftStatus) => void;
  highlightedGroup?: string;
}) {
  const adjustments = entry.adjustments ?? [];
  const result = applyAdjustments(entry.items, adjustments, entry.currency);
  const savings = adjustments.flatMap(value => value.kind === 'discount'
    ? result.applied.find(effect => effect.id === value.id)?.amount || [] : []);
  if (entry.discount) savings.push(entry.discount);
  const remove = (id: string) => onChange({ ...entry, adjustments: adjustments.filter(value => value.id !== id) });
  return <section className="adjustment-list" id="expense-discounts" aria-labelledby="expense-discounts-title">
    <h4 id="expense-discounts-title">{uiText("Discounts and charges")}</h4>
    {new Set(savings).size < savings.length && <p role="status">{uiText("Two discounts have the same amount. Check that you meant to apply both.")}</p>}
    {(!!adjustments.length || !!entry.discount) && <ul>
      {!!entry.discount && <li><div className="adjustment-row">
        <strong>{uiText("Discount")}</strong><b>−{money(entry.discount, entry.currency)}</b>
        <button type="button" className="iconbutton" aria-label={uiText("Edit {value0}", { value0: uiText("discount") })}
          onClick={() => document.getElementById("expense-discount-amount")?.focus()}><Pencil size={16} aria-hidden="true" /></button>
      </div></li>}
      {adjustments.map(adjustment => {
        const applied = result.applied.find(value => value.id === adjustment.id);
        const sign = adjustment.kind === "discount" ? "−" : "+";
        return <li key={adjustment.id} className={adjustment.group && adjustment.group === highlightedGroup ? "offer-highlight" : undefined} data-adjustment-id={adjustment.id}>
          <div className="adjustment-row">
            <span>
              <strong>{adjustment.group && <OfferBadge letter={adjustment.group} onClick={() => onDraft({ ...adjustment, editing: adjustment.id })} />}{adjustment.label || (adjustment.kind === "discount" ? uiText("Discount") : uiText("Charge"))}</strong>
              <small>{describeScope(adjustment, entry)}{adjustment.percent !== undefined ? ` · ${adjustment.percent}%` : ""}{applied?.pairCount ? ` · ${applied.pairCount === 1 ? uiText("1 pair") : uiText("{value0} pairs", { value0: applied.pairCount })}` : ""}</small>
            </span>
            <b>{applied ? `${sign}${money(applied.amount, entry.currency)}` : uiText("Check")}</b>
            <button type="button" className="iconbutton" aria-label={uiText("Edit {value0}", { value0: adjustment.label || (adjustment.kind === "charge" ? uiText("charge") : uiText("discount")) })}
              onClick={() => onDraft({ ...adjustment, editing: adjustment.id })}><Pencil size={16} aria-hidden="true" /></button>
            <button type="button" className="iconbutton" aria-label={uiText("Remove {value0}", { value0: adjustment.label || (adjustment.kind === "charge" ? uiText("charge") : uiText("discount")) })}
              disabled={draft?.editing === adjustment.id} onClick={() => remove(adjustment.id)}><Minus size={16} aria-hidden="true" /></button>
          </div>
          {applied?.expected !== undefined && applied.expected !== applied.amount && <small className="adjustment-lines">{uiText("Receipt {actual} · Rule calculates {expected}", { actual: money(applied.amount, entry.currency), expected: money(applied.expected, entry.currency) })}</small>}
          {applied?.members && entry.percentages && <small>{uiText("Applied only to the people below, after calculating their whole-bill percentage shares.")}</small>}
          {applied?.members && <small className="adjustment-lines">{Object.entries(applied.members).map(([id, amount]) => `${members.find(member => member.id === id)?.name ?? id} ${sign}${money(amount, entry.currency)}`).join(" · ")}</small>}
          {applied?.allocation && <small className="adjustment-lines">{Object.entries(applied.allocation).filter(([, amount]) => !adjustment.rule?.pairing || amount > 0).map(([itemId]) => {
            const item = entry.items.find(value => value.id === itemId);
            const index = entry.items.findIndex(value => value.id === itemId);
            return item && item.amount !== null ? `${item.name || uiText("Item")} ${money(item.amount, entry.currency)} → ${money(result.net[index] ?? 0, entry.currency)}` : "";
          }).filter(Boolean).join(" · ")}</small>}
        </li>;
      })}
    </ul>}
    {!!result.errors.length && <p className="error" role="alert">{uiText(result.errors[0])}</p>}
    {draft ? <AdjustmentForm key={draft.editing || draft.id || "new"} entry={entry} members={members} settlementCurrency={settlementCurrency} recoverySettlementCurrency={recoverySettlementCurrency} previous={previous} draft={draft}
      onDraftStatus={onDraftStatus} onCancel={() => onDraft(null)}
      onSave={(next, items) => { onChange({ ...entry, adjustments: next, items }); onDraft(null); }} />
      : <div className="action-row">
        <button type="button" className="quiet" onClick={() => onDraft({ kind: "discount" })}><Plus size={16} aria-hidden="true" />{uiText(" Add discount")}</button>
        <button type="button" className="quiet" onClick={() => onDraft({ kind: "charge" })}><Plus size={16} aria-hidden="true" />{uiText(" Add charge")}</button>
      </div>}
  </section>;
}

function AdjustmentForm({ entry, members, settlementCurrency, recoverySettlementCurrency, previous, draft, onDraftStatus, onSave, onCancel }: {
  entry: ReceiptEditor; members: Member[]; settlementCurrency: Currency; recoverySettlementCurrency: Currency; previous?: Expense | Draft; draft: AdjustmentDraft;
  onDraftStatus: (status: AdjustmentDraftStatus) => void;
  /** Receives the complete ordered list that was previewed (R03). */
  onSave: (adjustments: Adjustment[], items: ReceiptEditor['items']) => void; onCancel: () => void;
}) {
  const formId = useId();
  const opened = draft.resume ?? initialAdjustmentFormValues(draft, entry.currency);
  const [openingBasis] = useState(() => canonicalJson([entry.id, entry.currency, recoverySettlementCurrency, settlementCurrency]));
  const openingCurrent = useMemo(() => adjustmentOpeningMatches(draft, entry), [draft, entry]);
  const basisChanged = openingBasis !== canonicalJson([entry.id, entry.currency, recoverySettlementCurrency, settlementCurrency]) || !openingCurrent;
  const [changed, setChanged] = useState(!!draft.recovery);
  const [kind, setKind] = useState(opened.kind);
  const [label, setLabel] = useState(opened.label);
  const [mode, setMode] = useState(opened.mode);
  // Never default to a rule: the person chooses one. An existing custom rule being edited opens as custom.
  const [ruleMode, setRuleMode] = useState(opened.ruleMode);
  const [benefit, setBenefit] = useState(opened.benefit);
  const [ruleValue, setRuleValue] = useState(opened.ruleValue);
  const [buy, setBuy] = useState(opened.buy);
  const [cheapest, setCheapest] = useState(opened.cheapest);
  const [cap, setCap] = useState(opened.cap);
  const [limit, setLimit] = useState(opened.limit);
  const [pairing, setPairing] = useState<OfferRule["pairing"]>(opened.pairing ?? undefined);
  const [ruleCurrency, setRuleCurrency] = useState<string | undefined>(opened.ruleCurrency ?? undefined);
  const [savedOffers, setSavedOffers] = useState<SavedOffer[]>([]);
  const [savedName, setSavedName] = useState(opened.savedName);
  const [saveMessage, setSaveMessage] = useState("");
  const [savingRule, setSavingRule] = useState(false);
  const [printedText, setPrintedText] = useState(opened.printedText);
  const [stacking, setStacking] = useState(opened.stacking);
  const [group, setGroup] = useState(opened.group);
  const [portions, setPortions] = useState(opened.portions);
  const [purchased, setPurchased] = useState(opened.purchased);
  const [sharing, setSharing] = useState(opened.sharing);
  const [people, setPeople] = useState(opened.people);
  const [memberAmounts, setMemberAmounts] = useState(opened.memberAmounts);
  useEffect(() => {
    if (mode !== "rule") return;
    const controller = new AbortController();
    void fetch("/api/receipt/offer-rules", { signal: controller.signal }).then(async response => {
      if (!response.ok) return;
      const rules: unknown = await response.json();
      if (Array.isArray(rules)) setSavedOffers(rules as SavedOffer[]);
    }).catch(() => {});
    return () => controller.abort();
  }, [mode]);
  const [amountText, setAmountText] = useState(opened.amountText);
  const [percentText, setPercentText] = useState(opened.percentText);
  const [scopeType, setScopeType] = useState(opened.scopeType);
  const [itemIds, setItemIds] = useState(opened.itemIds);
  const [manual, setManual] = useState(opened.manual);
  const [parts, setParts] = useState(opened.parts);

  const prefilled = !draft.editing && (draft.amount !== undefined || draft.percent !== undefined || !!draft.rule
    || draft.sourceLineIndex !== undefined || !!draft.label);
  const checkpoint = changed || prefilled ? basisChanged ? null : projectAdjustmentForm(draft, {
    kind, label, mode, ruleMode, benefit, ruleValue, buy, cheapest, cap, limit,
    pairing: pairing ?? null, ruleCurrency: ruleCurrency ?? null, savedName, printedText, stacking, group, portions,
    purchased, sharing, people, memberAmounts, amountText, percentText, scopeType, itemIds, manual, parts,
  }, entry, members, recoverySettlementCurrency) : undefined;

  const amount = parseAmountText(amountText, entry.currency)?.hundredths;
  const percent = /^\d{1,3}([.,]\d{1,2})?$/.test(percentText.trim()) ? Number(percentText.trim().replace(",", ".")) : undefined;
  const chosen = entry.items.filter(item => itemIds.includes(item.id)).map(item => item.id);
  const itemSplit = manual && mode === "amount" && scopeType === "items" && chosen.length > 1
    ? explicitAdjustmentAmounts(chosen, parts, entry.currency) : undefined;
  const allocation = itemSplit?.amounts;
  const selectRule = (offer: SavedOffer, preset: typeof ruleMode) => {
    const { rule, name } = offer;
    setRuleMode(preset); setLabel(name); setBenefit(rule.benefit);
    setRuleValue(String(rule.benefit === "percent" ? rule.value : rule.value / 100));
    setBuy(rule.buy?.toString() ?? ""); setCheapest(rule.cheapest?.toString() ?? "");
    setCap(rule.cap === undefined ? "" : String(rule.cap / 100)); setLimit(rule.limit?.toString() ?? "");
    setPairing(rule.pairing);
    if (rule.pairing && !draft.editing && sharing === "items") setSharing("cheapest");
    else if (!rule.cheapest && sharing === "cheapest") setSharing("items");
    setRuleCurrency(rule.currency);
    if (rule.buy) setScopeType("items");
  };
  const optionalCount = (text: string) => text.trim() ? parseOfferPortionCount(text) ?? NaN : undefined;
  const ruleResult = offerRuleSchema.safeParse({
    version: 1, benefit, value: benefit === "percent" ? (ruleValue.trim() ? Number(ruleValue.replace(",", ".")) : NaN) : parseAmountText(ruleValue, entry.currency)?.hundredths,
    buy: optionalCount(buy), cheapest: optionalCount(cheapest),
    cap: cap ? parseAmountText(cap, entry.currency)?.hundredths ?? NaN : undefined, limit: optionalCount(limit), currency: ruleCurrency,
    pairing: optionalCount(buy) === 2 && optionalCount(cheapest) === 1 ? pairing : undefined,
  });
  const printed = parseAmountText(printedText, entry.currency)?.hundredths;
  const invalidPrinted = mode === "rule" && printedText.trim() !== "" && !printed;
  const fromEvidence = draft.sourceLineIndex === undefined ? undefined : entry.receiptScan?.sourceLines?.find(line => line.lineIndex === draft.sourceLineIndex)?.amount;
  const printedAmount = invalidPrinted ? undefined : printed ?? (fromEvidence && fromEvidence < 0 ? -fromEvidence : undefined);
  const rule = kind === "discount" && mode === "rule" && ruleResult.success ? ruleResult.data : undefined;
  const items = entry.items.map(item => {
    const total = parseOfferPortionCount(purchased[item.id] ?? "");
    return rule?.buy && chosen.includes(item.id) && !item.quantity && total !== undefined && total > 1
      ? { ...item, quantity: { total }, fieldSources: { ...item.fieldSources, quantity: "user" as const } } : item;
  });
  const portionProblem = scopeType === "items" && chosen.some(id => {
    const item = items.find(value => value.id === id)!;
    return (rule?.buy && !entry.items.find(value=>value.id===id)?.quantity && !!purchased[id]?.trim() && parseOfferPortionCount(purchased[id]) === undefined)
      || (portions[id] !== undefined && parseOfferPortionCount(portions[id], Math.min(item.quantity?.total ?? 1, 200)) === undefined);
  });
  const qualifyingCount = items.filter(item => chosen.includes(item.id)).reduce((sum, item) => sum + (parseOfferPortionCount(portions[item.id] ?? "") ?? item.quantity?.total ?? 1), 0);
  const chosenPortions = Object.fromEntries(chosen.flatMap(id => {
    const value = parseOfferPortionCount(portions[id] ?? "");
    return value === undefined ? [] : [[id,value]];
  }));
  const participantIds = [...new Set(entry.items.filter(item => scopeType === "receipt" || chosen.includes(item.id)).flatMap(item => item.members))];
  const selectedPeople = people ?? participantIds;
  const exactSplit = sharing === "exact" ? explicitAdjustmentAmounts(selectedPeople, memberAmounts, entry.currency) : undefined;
  const memberSplit = sharing === "equal" ? { mode: "equal", memberIds: selectedPeople }
    : sharing === "exact" ? { mode: "exact", amounts: exactSplit?.amounts } : undefined;
  const splitTextProblem = itemSplit?.problem === "limit" || exactSplit?.problem === "limit" ? "limit"
    : itemSplit?.problem || exactSplit?.problem;
  const labelValue = label.trim().slice(0, 80);
  const useItems = items.filter(item => chosen.includes(item.id!));
  const purchasedCount = useItems.reduce((sum, item) => sum + (item.quantity?.total ?? 1), 0);
  const uses = rule?.buy ? qualifyingCount / rule.buy : 0;
  const confirmUses = reviewedFinancialFormat && scopeType === 'items' && !rule?.pairing && Number.isInteger(uses)
    && uses >= 2 && qualifyingCount <= 200 && purchasedCount <= 1000 && useItems.every(item => (item.quantity?.total ?? 1) <= 200);
  const useBasis = canonicalJson([rule, printedAmount, stacking, sharing, chosenPortions,
    useItems.map(item => [item.id, item.amount, item.quantity?.total])]);
  const [initialUseBasis] = useState(useBasis);
  const [useReview, setUseReview] = useState<{ basis: string; evidence?: ConfirmedUses }>();
  const confirmedUses = !confirmUses ? undefined : useReview ? (useReview.basis === useBasis ? useReview.evidence : undefined)
    : useBasis === initialUseBasis ? draft.confirmedUses : undefined;
  const parsed = adjustmentSchema.safeParse({
    id: draft.editing ?? draft.id ?? newId(), kind, ...(labelValue ? { label: labelValue } : {}),
    ...(rule ? { rule, printedAmount, confirmedUses } : mode === "percent" ? { percent } : mode === "amount" ? { amount } : {}),
    scope: scopeType === "receipt" ? { type: "receipt" } : { type: "items", itemIds: chosen, ...(Object.keys(chosenPortions).length ? { portions: chosenPortions } : {}) },
    group: scopeType === "items" && kind === "discount" ? group || nextOfferLetter(entry.adjustments ?? []) : undefined,
    stacking: stacking || undefined, rewardOnly: sharing === "cheapest" && !!rule?.cheapest || undefined, memberSplit,
    ...(allocation && !rule ? { allocation } : {}),
    sourceLineIndex: draft.sourceLineIndex, source: "user",
  });
  const candidate = parsed.success && !invalidPrinted && !splitTextProblem && !basisChanged && !portionProblem && checkpoint !== null ? parsed.data : null;
  // D01: an uncustomised pair preset may share its saving across all the promotion's items. Say so where it is chosen.
  const sharesPromotion = !!rule && promotionSharing({ rule, rewardOnly: undefined, allocation: undefined });
  const existingGroups = [...new Map((entry.adjustments ?? []).flatMap(value => value.group && value.scope.type === "items" ? [[value.group, value.scope] as const] : [])).entries()].sort();
  async function saveRule(replace: boolean) {
    if (!rule || !savedName.trim() || savingRule) return;
    setSavingRule(true); setSaveMessage("");
    const currency = rule.benefit === "percent" && !rule.cap ? undefined : entry.currency ?? undefined;
    try {
      const response = await fetch(`/api/receipt/offer-rules${replace ? "?replace=true" : ""}`, { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: savedName, rule: { ...rule, currency } }) });
      const result = await response.json() as SavedOffer & { error?: string };
      if (!response.ok) throw Error(result.error ?? "Could not save the rule.");
      setSavedOffers(previous => [...previous.filter(offer => offer.name.normalize("NFKC").toLowerCase() !== result.name.normalize("NFKC").toLowerCase()), result]);
      setSaveMessage("Rule saved");
    } catch (error) { setSaveMessage(error instanceof Error ? error.message : "Could not save the rule."); }
    finally { setSavingRule(false); }
  }
  // R03: one ordered list, with an edited row kept in place, for the
  // preview, its validation and Save. Shares use the rule Save stamps.
  const { list, before, after: applied, outcome } = previewAdjustment({ ...entry, items }, members, candidate, draft.editing, settlementCurrency, previous);
  const after = candidate ? applied : null;
  const overLimit = mode === "amount" && amountTextProblem(amountText, entry.currency) === "limit";
  const ruleUnchosen = mode === "rule" && kind === "discount" && !ruleMode;
  // D1 containment (package 1.6): the same policy the server and the other writers enforce.
  const containment = candidate && list ? offerContainmentError({ items, adjustments: list, currency: entry.currency }, previous) : undefined;
  // A temporary portion count entered in the rule form would disappear
  // when changing to a fixed discount. Never offer a preview that loses it.
  const review = !confirmUses && !ruleUnchosen && candidate?.rule?.buy && list && !applied.errors.length
    && items.every((item, index) => item.quantity?.total === entry.items[index].quantity?.total)
    ? reviewOfferGroups(entry, candidate) : undefined;
  function reviewFixed(byGroup: boolean) {
    if (!review) return;
    setAmountText(formatMoneyInput(review.amount, entry.currency));
    setManual(byGroup);
    setParts(byGroup ? Object.fromEntries(Object.entries(review.allocation).map(([id, part]) => [id, formatMoneyInput(part, entry.currency)])) : {});
    setSharing("items");
    setChanged(true);
    setMode("amount");
    requestAnimationFrame(() => document.getElementById(formId + "-amount")?.focus());
  }
  const problem = basisChanged || checkpoint === null ? uiText("This adjustment is no longer available. Cancel and review the receipt.")
    : overLimit || splitTextProblem === "limit" ? amountLimitMessage(entry.currency ?? "")
    : splitTextProblem ? amountUnfinishedMessage()
    : portionProblem ? uiText("Choose a valid number of qualifying portions")
    : ruleUnchosen ? uiText("Choose an offer to continue")
    : invalidPrinted ? uiText("Enter a positive printed saving with up to two decimal places, or clear it.")
    : candidate && !list && draft.editing && entry.adjustments?.some(value => value.id === draft.editing)
      ? uiText("This group has a manual split. Edit that split first or choose a different group.")
    : candidate && !list ? uiText("This adjustment is no longer available. Cancel and review the receipt.")
    : !candidate ? (scopeType === "items" && !chosen.length ? uiText("Choose the items it applies to") : parsed.error?.issues[0]?.message ?? "Check the offer")
    : confirmUses && !confirmedUses ? uiText("Confirm the portions in each offer use.")
    : after?.errors[0] ?? containment ?? (memberSplit && !outcome && !entry.items.some(item => item.amount === null) ? "Check that the saving does not exceed anyone’s share." : null);
  const preview = !problem && outcome ? { total: outcome.total,
    changes: outcome.changes.map(value => ({ id: value.id, name: members.find(member => member.id === value.id)?.name ?? "", change: value.change })) } : null;
  const previewedAdjustment = after?.applied.find(value => value.id === candidate?.id);
  const defaultParts = previewedAdjustment?.allocation;
  const pairCount = previewedAdjustment?.pairCount;

  const previewTotal = preview?.total ?? null;
  // Stable per-value signature avoids a parent render for each preview render.
  // A null checkpoint means a pending form cannot be represented safely.
  const checkpointSignature = checkpoint === undefined ? "" : canonicalJson(checkpoint);
  useLayoutEffect(() => {
    onDraftStatus({ draft, changed, kind, previewTotal,
      checkpoint: checkpointSignature ? JSON.parse(checkpointSignature) as AdjustmentFormCheckpoint | null : undefined });
  }, [draft, changed, kind, previewTotal, onDraftStatus, checkpointSignature]);

  return <fieldset id={EXPENSE_TARGETS.adjustment} className="adjustment-form" aria-labelledby={`${formId}-legend`} onChangeCapture={() => setChanged(true)}>
    <legend id={`${formId}-legend`}>{draft.editing ? uiText("Edit discount or charge") : kind === "discount" ? uiText("Add discount") : uiText("Add charge")}</legend>
    <div className="segmented" role="radiogroup" aria-label={uiText("Type")}>
      {(["discount", "charge"] as const).map(value => <label key={value}><input type="radio" name={`${formId}-kind`} checked={kind === value} onChange={() => { setKind(value); if (value === "charge" && mode === "rule") setMode("amount"); }} />{value === "discount" ? uiText("Discount") : uiText("Charge")}</label>)}
    </div>
    <label>{uiText("Label (optional)")}<input value={label} maxLength={80} placeholder={kind === "discount" ? uiText("BOGOF, coupon, loyalty…") : uiText("Service, deposit…")} onChange={event => setLabel(event.target.value)} /></label>
    <div className="segmented" role="radiogroup" aria-label={uiText("Amount or percentage")}>
      <label><input type="radio" name={`${formId}-mode`} checked={mode === "amount"} onChange={() => setMode("amount")} />{uiText("Amount")}</label>
      <label><input type="radio" name={`${formId}-mode`} checked={mode === "percent"} onChange={() => { setMode("percent"); setManual(false); }} />{uiText("Percent")}</label>
      {kind === "discount" && <label><input type="radio" name={`${formId}-mode`} checked={mode === "rule"} onChange={() => { setMode("rule"); setManual(false); }} />{uiText("Offer rule")}</label>}
    </div>
    {mode === "amount" ? <label>{uiText("Amount")}<input id={formId + "-amount"} aria-label={kind === "charge" ? uiText("Charge amount") : uiText("Discount amount")} inputMode="decimal" maxLength={400} autoComplete="off" placeholder={formatMoneyInput(0, entry.currency)} value={amountText}
      onChange={event => setAmountText(event.target.value)} /></label>
      : mode === "percent" ? <label>{uiText("Percent")}<input aria-label={kind === "charge" ? uiText("Charge percent") : uiText("Discount percent")} inputMode="decimal" maxLength={400} autoComplete="off" placeholder="10" value={percentText}
        onChange={event => setPercentText(event.target.value)} /></label> : <div className="offer-rule-fields">
        <label>{uiText("Offer rule")}<select value={ruleMode} onChange={event => {
          const key = event.target.value;
          if (key === "custom" || key === "") setRuleMode(key);
          else if (key.startsWith("saved:")) {
            const selected = savedOffers.find(offer => offer.name === key.slice(6));
            if (selected) { selectRule(selected, "custom"); setSavedName(selected.name); }
          } else selectRule(builtInOffers[key as keyof typeof builtInOffers], key as keyof typeof builtInOffers);
        }}>
          <option value="">{uiText("Choose an offer…")}</option>
          {Object.entries(builtInOffers).map(([key, offer]) => <option value={key} key={key}>{uiText(offer.name)}</option>)}
          {savedOffers.filter(offer => !offer.rule.currency || offer.rule.currency === entry.currency).map(offer => <option key={offer.name} value={`saved:${offer.name}`}>{offer.name}</option>)}
          <option value="custom">{uiText("Custom rule…")}</option>
        </select></label>
        {ruleMode === "" && <p className="footnote offer-rule-hint">{uiText("Start with a preset such as Buy one, get one free. Choose Custom rule for your own terms.")}</p>}
        {ruleMode === "custom" && <div className="offer-fields-row">
          <label>{uiText("Portions per offer")}<input type="text" inputMode="numeric" maxLength={400} placeholder={uiText("All selected")} aria-invalid={!!buy.trim() && parseOfferPortionCount(buy) === undefined} value={buy} onChange={event => { setBuy(event.target.value); if (event.target.value) setScopeType("items"); }} /></label>
          <label>{uiText("Cheapest portions discounted")}<input type="text" inputMode="numeric" maxLength={400} placeholder={uiText("All qualifying")} aria-invalid={!!cheapest.trim() && parseOfferPortionCount(cheapest) === undefined} value={cheapest} onChange={event => setCheapest(event.target.value)} /></label>
          <label>{uiText("Saving type")}<select aria-label={uiText("Saving type")} value={benefit} onChange={event => setBenefit(event.target.value as OfferRule["benefit"])}><option value="percent">{uiText("Percentage off")}</option><option value="amount">{uiText("Amount off")}</option><option value="price">{uiText("Set price")}</option></select></label>
        </div>}
        {ruleMode !== "bogof" && ruleMode !== "" && <label>{benefit === "percent" ? uiText("Percentage off") : benefit === "amount" ? uiText("Amount off") : uiText("Offer price")}<input inputMode="decimal" maxLength={400} value={ruleValue} onChange={event => setRuleValue(event.target.value)} /></label>}
        {ruleMode === "custom" && <div className="offer-fields-row">
          <label>{uiText("Maximum saving (optional)")}<input inputMode="decimal" maxLength={400} value={cap} onChange={event => setCap(event.target.value)} /></label>
        </div>}
        {ruleMode === "custom" && !containment && <p className="footnote offer-rule-hint">{uiText("A custom rule used more than once must keep each use’s saving with that use’s own items. TripTab checks this before you add it.")}</p>}
        {buy && <details>
          <summary>{limit ? uiText("Offer limit · up to {value0}", { value0: limit }) : uiText("Offer limit · all complete groups")}</summary>
          <label>{uiText("Maximum uses (optional)")}<input type="text" inputMode="numeric" maxLength={400} aria-invalid={!!limit.trim() && parseOfferPortionCount(limit) === undefined} value={limit} onChange={event => setLimit(event.target.value)} /></label>
        </details>}
        {ruleMode !== "" && <label>{uiText("Printed saving (optional)")}<input inputMode="decimal" maxLength={400} aria-invalid={invalidPrinted} aria-describedby={invalidPrinted ? `${formId}-error` : undefined} placeholder={printedAmount === undefined ? "" : formatMoneyInput(printedAmount, entry.currency)} value={printedText} onChange={event => setPrintedText(event.target.value)} /></label>}
        {rule && <details><summary>{uiText("Save this rule for future receipts")}</summary>
          <label>{uiText("Rule name")}<input value={savedName} maxLength={80} onChange={event => { setSavedName(event.target.value); setSaveMessage(""); }} /></label>
          <button type="button" className="quiet" disabled={savingRule || !savedName.trim()} onClick={() => void saveRule(false)}>{uiText("Save rule")}</button>
          {savedOffers.some(offer => offer.name.normalize("NFKC").toLowerCase() === savedName.trim().normalize("NFKC").toLowerCase()) && <>
            <button type="button" className="quiet" disabled={savingRule} onClick={() => void saveRule(true)}>{uiText("Update saved rule")}</button>
          </>}
          {saveMessage && <p className="footnote" role="status">{uiText(saveMessage)}</p>}
        </details>}
      </div>}
    <div className="segmented" role="radiogroup" aria-label={uiText("Applies to")}>
      <label><input type="radio" name={`${formId}-scope`} checked={scopeType === "items"} onChange={() => setScopeType("items")} />{uiText("Chosen items")}</label>
      <label><input type="radio" name={`${formId}-scope`} checked={scopeType === "receipt"} onChange={() => { setScopeType("receipt"); setManual(false); }} />{uiText("Whole receipt")}</label>
    </div>
    {scopeType === "items" && <fieldset className="adjustment-items">
      <legend>{uiText("Applies to these items")}</legend>
      {kind === "discount" && existingGroups.length > 0 && <label>{uiText("Group")}<select value={group} onChange={event => {
        const letter = event.target.value;
        const existing = existingGroups.find(([key]) => key === letter)?.[1];
        setGroup(letter);
        setItemIds(existing?.itemIds ?? []);
        setPortions(Object.fromEntries(Object.entries(existing?.portions ?? {}).map(([key,value])=>[key,String(value)])));
      }}><option value="">{uiText("New group")}</option>{existingGroups.map(([letter]) => <option value={letter} key={letter}>{uiText("Group {value0}", { value0: letter })}</option>)}</select></label>}
      {items.map((item, index) => <div key={item.id}>
        <label><input type="checkbox" checked={itemIds.includes(item.id)} onChange={event => setItemIds(previous => event.target.checked ? [...previous, item.id] : previous.filter(value => value !== item.id))} />
          <span>{item.name || uiText("Item {value0}", { value0: index + 1 })}</span>
          <small>{item.amount === null ? uiText("Unreadable") : money(item.amount, entry.currency)}</small></label>
        {itemIds.includes(item.id) && rule?.buy && !entry.items[index].quantity && (qualifyingCount < rule.buy || purchased[item.id]) && <label className="offer-portions">
          <span>{uiText("Purchased portions")}</span><input aria-label={uiText("Purchased portions for {value0}", { value0: item.name || index + 1 })} type="text" inputMode="numeric" maxLength={400} placeholder="1" aria-invalid={!!purchased[item.id]?.trim() && parseOfferPortionCount(purchased[item.id]) === undefined} value={purchased[item.id] ?? ""} onChange={event => setPurchased(previous => ({ ...previous, [item.id]: event.target.value }))} />
        </label>}
        {itemIds.includes(item.id) && Number.isSafeInteger(item.quantity?.total) && item.quantity!.total > 1 && <label className="offer-portions">
          <span>{uiText("Qualifying portions")}</span><input aria-label={uiText("Qualifying portions for {value0}", { value0: item.name || index + 1 })} type="text" inputMode="numeric" maxLength={400} aria-invalid={portions[item.id] !== undefined && parseOfferPortionCount(portions[item.id], Math.min(item.quantity!.total, 200)) === undefined} value={portions[item.id] ?? String(item.quantity!.total)} onChange={event => {
            const value = event.target.value;
            setPortions(previous => { const next = { ...previous }; if (value === String(item.quantity!.total)) delete next[item.id]; else next[item.id] = value; return next; });
          }} />
        </label>}
      </div>)}
      {(stacking || after?.errors.some(error => error.includes("overlap"))) && <label><input type="checkbox" checked={stacking} onChange={event => setStacking(event.target.checked)} />{uiText("This offer stacks with the other discount")}</label>}
    </fieldset>}
    <details open={sharing === "equal" || sharing === "exact" ? true : undefined}><summary>{kind === "discount" ? uiText("Change split") : uiText("Change who pays the charge")}</summary>
      <label>{uiText("Split method")}<select value={sharing} onChange={event => setSharing(event.target.value as typeof sharing)}>
        <option value="items">{sharesPromotion ? uiText("Share across all the offer’s items") : uiText("Follow item shares")}</option>
        {rule?.cheapest && <option value="cheapest">{uiText("Give saving to discounted portions")}</option>}
        <option value="equal">{uiText("Split equally between selected people")}</option>
        <option value="exact">{uiText("Set amounts per person")}</option>
      </select></label>
      {sharesPromotion && sharing === "items" && <p className="footnote offer-sharing-hint">{uiText("The saving from every pair is shared across all the offer’s items in proportion to price, so the full-price items share it too.")}</p>}
      {(sharing === "equal" || sharing === "exact") && members.map(member => <div className="offer-person" key={member.id}>
        <label><input type="checkbox" checked={selectedPeople.includes(member.id)} onChange={event => setPeople(event.target.checked ? [...selectedPeople, member.id] : selectedPeople.filter(id => id !== member.id))} />{member.name}</label>
        {sharing === "exact" && selectedPeople.includes(member.id) && <input aria-label={uiText("Amount for {value0}", { value0: member.name })} inputMode="decimal" value={memberAmounts[member.id] ?? ""} maxLength={400} aria-invalid={parseAmountText(memberAmounts[member.id] ?? "", entry.currency)?.hundredths === undefined} aria-describedby={parseAmountText(memberAmounts[member.id] ?? "", entry.currency)?.hundredths === undefined ? `${formId}-error` : undefined} onChange={event => setMemberAmounts(previous => ({ ...previous, [member.id]: event.target.value }))} />}
      </div>)}
    </details>
    {scopeType === "items" && mode === "amount" && chosen.length > 1 && <div className="adjustment-split">
      <label><input type="checkbox" checked={manual} onChange={event => {
        setManual(event.target.checked);
        if (event.target.checked && defaultParts) setParts(Object.fromEntries(Object.entries(defaultParts).map(([itemId, part]) => [itemId, formatMoneyInput(part, entry.currency)])));
      }} />{uiText("Split between items manually")}</label>
      {manual ? chosen.map(itemId => <label key={itemId}>{entry.items.find(item => item.id === itemId)?.name || uiText("Item")}
        <input inputMode="decimal" autoComplete="off" aria-label={uiText("Part for {value0}", { value0: entry.items.find(item => item.id === itemId)?.name || uiText("item") })}
          value={parts[itemId] ?? ""} maxLength={400} aria-invalid={parseAmountText(parts[itemId] ?? "", entry.currency)?.hundredths === undefined} aria-describedby={parseAmountText(parts[itemId] ?? "", entry.currency)?.hundredths === undefined ? `${formId}-error` : undefined} onChange={event => setParts(previous => ({ ...previous, [itemId]: event.target.value }))} />
      </label>) : defaultParts && <small>{uiText("Shared in proportion to the printed prices: ")}{Object.entries(defaultParts).map(([itemId, part]) => `${entry.items.find(item => item.id === itemId)?.name || uiText("item")} ${money(part, entry.currency)}`).join(", ")}</small>}
    </div>}
    {problem ? <p id={`${formId}-error`} className="footnote" role="status">{uiText(problem)}</p> : preview && <p className="adjustment-preview" role="status">
      {uiText("Preview only · New total {value0}", { value0: money(preview.total, entry.currency) })}
      {pairCount ? ` · ${pairCount === 1 ? uiText("1 pair") : uiText("{value0} pairs", { value0: pairCount })}` : ""}
      {preview.changes.map(value => <span className="adjustment-preview-share" key={value.id}>
        {` · ${value.name} ${value.change < 0 ? "−" : "+"}${money(Math.abs(value.change), entry.currency)}`}
      </span>)}
    </p>}
    {review && <div className="offer-review">
      <p>{uiText("TripTab grouped these items by price. Check the groups against your receipt.")}</p>
      <ol>{review.groups.map(({ lines, saving }, index) => <li key={index}>
        {lines.map(line => items[line].name || uiText("Item {value0}", { value0: line + 1 })).join(" + ")} · {money(saving, entry.currency)}
      </li>)}</ol>
      <p>{uiText("Review a fixed discount before adding it. If the groups are uncertain, spread the saving by price.")}</p>
      <button type="button" className="quiet" onClick={() => reviewFixed(false)}>{uiText("Spread by item price")}</button>
      <button type="button" className="quiet" onClick={() => reviewFixed(true)}>{uiText("Use these groups")}</button>
    </div>}
    {confirmUses && <ConfirmedUseFields key={useBasis} items={useItems} uses={uses} rewardOnly={sharing === 'cheapest'} initial={confirmedUses} currency={entry.currency}
      onConfirm={evidence => setUseReview({ basis: useBasis, evidence })} />}
    {before.errors.length > 0 && <p className="footnote">{uiText(before.errors[0])}</p>}
    <div className="action-row">
      <button type="button" className="primary" data-apply-adjustment disabled={!candidate || !!problem} onClick={() => list && !problem && onSave(list, items)}>{draft.editing ? uiText("Save changes") : uiText("Add")}</button>
      <button type="button" className="quiet" onClick={onCancel}>{uiText("Cancel")}</button>
    </div>
  </fieldset>;
}
