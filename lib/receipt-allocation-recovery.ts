import { onlineReceiptBasisValue } from './online-receipt-upload';
import { z } from 'zod';
import { canonicalJson, sha256Hex } from './data-utils';
import { draftSchema, draftUnitsSchema, MAX_AMOUNT, CURRENCIES, type Currency, type Trip } from './model';
import { receiptEditableValue, receiptProposalEditor, userReceiptField, type ReceiptEditor } from './receipt-processing';
import { amountTextProblem, parseAmountText } from './amount-text';
import { parseExchangeRateText } from './exchange-rate-text';
import { boundedArray, boundedRecord } from './bounded-validation';
import { editReadingName, languageSchema, type ReceiptLanguage } from './receipt-languages';
import { pairEditSchema, projectReceiptPair, restoreReceiptPair, type PairEdit } from './receipt-pair-recovery';
import { cleanAmountDrafts } from './unsaved-entry';
import { adjustmentIntents, adjustmentRecoverySchema, applyAdjustmentRecovery, projectAdjustmentRecovery, recordAdjustmentIntents, type AdjustmentIntents } from './receipt-adjustment-recovery';
import { capturePaymentDraftEpoch, receiptSlot as draftSlot, savedReceiptSlot } from './payment-recovery-storage';
import { adjustmentFormCheckpointSchema, restoreAdjustmentForm, type AdjustmentFormCheckpoint } from './adjustment-form-recovery';

const id = z.string().min(1).max(100);
const percentages = boundedRecord(z.record(id, z.number().finite().min(0).max(100)), 50, 'Too many percentage entries.').optional();
const fields = z.object({
  payer: id, percentages, equalReceiptSplit: z.literal(true).optional(), splitMembers: boundedArray(id, 50).optional(),
  items: boundedArray(z.object({ id, members: boundedArray(id, 50), percentages,
    splitMode: z.enum(['default', 'custom']).optional(), units: draftUnitsSchema.optional() }).strict(), 200),
}).strict();
const textEdits = z.object({
  title: z.string().max(200).optional(),
  names: boundedArray(z.object({ id, name: z.string().max(200) }).strict(), 200).optional(),
}).strict();
const editableFields = fields.extend({ text: textEdits.optional() }).strict();
const purchaseKeys = ['date', 'time', 'timezone'] as const;
const purchase = draftSchema.pick({ date: true, time: true, timezone: true }).strict().extend({
  date: draftSchema.shape.date.or(z.literal('')),
  time: draftSchema.shape.time.or(z.literal('')),
});
const purchaseFields = editableFields.extend({ purchase: purchase.optional() }).strict();
const moneyKeys = ['tax', 'tip', 'discount'] as const;
const moneyValue = z.number().int().min(0).max(MAX_AMOUNT);
const moneyFields = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).nullable(),
  items: boundedArray(z.object({ id, amount: moneyValue.nullable() }).strict(), 200).optional(),
  tax: moneyValue.optional(), tip: moneyValue.optional(), discount: moneyValue.optional(),
  unfinished: boundedRecord(z.record(z.string().max(120), z.string().max(400)), 210, 'Too many unfinished amounts.').optional(),
}).strict();
const recoveredFields = purchaseFields.extend({ money: moneyFields.optional() }).strict();
const translatedName = z.object({ id, language: languageSchema, text: z.string().max(200), source: z.enum(['original', 'edited']) }).strict();
const translatedFields = recoveredFields.extend({ translated: boundedArray(translatedName, 200).optional() }).strict();
const bankEdit = z.object({ settlementCurrency: z.string().regex(/^[A-Z]{3}$/), amount: moneyValue.nullable() }).strict();
const bankFields = translatedFields.extend({ money: moneyFields.extend({ bank: bankEdit.optional() }).strict().optional() }).strict();
type BankIntent = z.infer<typeof bankEdit> & { receiptCurrency: ReceiptEditor['currency'] };
const fxEdit = draftSchema.pick({ date: true, time: true, timezone: true }).required().strict().extend({
  settlementCurrency: z.string().regex(/^[A-Z]{3}$/),
  rate: z.number().finite().positive().nullable(),
});
const fxFields = bankFields.extend({ money: moneyFields.extend({ bank: bankEdit.optional(), fx: fxEdit.optional() }).strict().optional() }).strict();
type FxIntent = z.infer<typeof fxEdit> & { receiptCurrency: ReceiptEditor['currency'] };
const currencyCode = z.enum(CURRENCIES.map(value => value.code) as [Currency, ...Currency[]]);
const currencyFields = fxFields.extend({ currencyChange: currencyCode.optional() }).strict();
const lineChangeSchema = z.object({ added: boundedArray(id, 200), removed: boundedArray(id, 200) }).strict();
type LineChange = z.infer<typeof lineChangeSchema>;
const lineFields = currencyFields.extend({ lineChange: lineChangeSchema.optional() }).strict();
const printedKeys = ['printedSubtotal', 'printedTotal', 'printedCurrency'] as const;
const printedFields = z.object({
  printedSubtotal: moneyValue.nullable().optional(),
  printedTotal: moneyValue.nullable().optional(),
  printedCurrency: currencyCode.nullable().optional(),
}).strict();
const evidenceFields = lineFields.extend({ printed: printedFields.optional() }).strict();
const adjustmentFields = evidenceFields.extend({ adjustments: adjustmentRecoverySchema.optional() }).strict();
const formFields = adjustmentFields.extend({ adjustmentForm: adjustmentFormCheckpointSchema.optional() }).strict();
const placeEdit = z.object({ label: z.string().min(1).max(300).refine(value => !!value.trim()).nullable().optional(), removeHint: z.literal(true).optional() }).strict().refine(value => value.label !== undefined || value.removeHint === true);
type PlaceIntent = z.infer<typeof placeEdit>;
const placeFields = formFields.extend({ place: placeEdit.optional() }).strict();
const pairFields = placeFields.extend({ pairs: boundedArray(pairEditSchema, 200).optional() }).strict();
// A blank waiting draft has no provider lines to retain, and its manually
// entered values must not be mapped onto new recognised line IDs. Keep a
// bounded projection of ordinary line, allocation, purchase and money edits.
// v18 remains readable. v19 adds explicit person-controlled adjustment and
// name projections, but never printed evidence, automatic OCR or confirmation.
const waitingManualV18 = z.object({currency:currencyCode.nullable(),fields:pairFields.omit({printed:true,adjustments:true,adjustmentForm:true,translated:true,pairs:true}).strict()}).strict();
const waitingManual = z.object({currency:currencyCode.nullable(),fields:pairFields.omit({printed:true}).strict()}).strict();
export type WaitingManualRecovery = z.infer<typeof waitingManual>;
function waitingManualVersion(value:WaitingManualRecovery) {
  return value.fields.adjustments||value.fields.adjustmentForm||value.fields.translated||value.fields.pairs?19:18;
}
function isManualCheckpoint(value:z.infer<typeof checkpoint>):value is Extract<z.infer<typeof checkpoint>,{version:18|19}> {
  return value.version===18||value.version===19;
}
/** A stale waiting checkpoint is display-only, never a source of recognised
 * line IDs or a write. Validate its complete local projection before showing
 * it, and ensure every reference remains in the freshly authorised roster. */
function validWaitingManual(value:WaitingManualRecovery,trip:Trip,entry:ReceiptEditor){
  const {fields,currency}=value, ids=fields.items.map(item=>item.id), known=new Set(ids);
  if(known.size!==ids.length || canonicalJson(fields.lineChange?.added??[])!==canonicalJson(ids)
    || fields.lineChange?.removed.length || fields.currencyChange&&fields.currencyChange!==currency
    || fields.money&&fields.money.currency!==currency
    || fields.money?.bank&&fields.money.bank.settlementCurrency!==trip.currency
    || fields.money?.fx&&fields.money.fx.settlementCurrency!==trip.currency) return false;
  const members=new Set(trip.members.map(member=>member.id));
  const participants=[fields.payer,...fields.splitMembers??[],...Object.keys(fields.percentages??{}),...fields.items.flatMap(item=>
    [...item.members,...Object.keys(item.percentages??{}),...Object.keys(item.units?.allocations??{})])];
  if(participants.some(member=>!members.has(member)))return false;
  for(const rows of [fields.text?.names??[],fields.money?.items??[]]){
    const refs=rows.map(row=>row.id);
    if(new Set(refs).size!==refs.length||refs.some(key=>!known.has(key)))return false;
  }
  if(!Object.keys(fields.money?.unfinished??{}).every(key=>key.startsWith('item:')?known.has(key.slice(5)):
    key==='bank'?!!fields.money?.bank&&fields.money.bank.amount!==null:
    key==='fx'?!!fields.money?.fx&&fields.money.fx.rate===null:moneyKeys.some(value=>value===key)))return false;
  if(waitingManualVersion(value)===19){
    // A prior waiting editor had no recognised lines or applied adjustments.
    // Rebuild only its local line IDs in a clean comparison basis; no provider
    // evidence from the current receipt is available to this validation.
    if(fields.adjustments?.added.some(row=>row.evidence)||fields.adjustments?.edited.length||fields.adjustments?.removed.length
      ||fields.pairs?.some(pair=>pair.output.kind!=='new')||fields.adjustmentForm&&
      (fields.adjustmentForm.origin.type==='linked'||fields.adjustmentForm.origin.type==='difference'))return false;
    const blank:ReceiptEditor={id:entry.id,draftId:entry.draftId,title:'',date:entry.date,time:entry.time,timezone:entry.timezone,
      currency,payer:fields.payer,items:[],tax:0,tip:0,discount:0};
    const projection={...fields,money:undefined,currencyChange:undefined,place:undefined,purchase:undefined};
    if(!applyAllocations(blank,projection,trip))return false;
  }
  return true;
}

// Before a receipt is read, only explicitly typed personal details may
// follow a changed proposal. No prices, OCR, shares, evidence or confirmation.
const waitingPersonal = z.object({
  title: z.string().max(200).optional(), purchase: purchase.optional(), payer: id.optional(),
  place: z.object({ label: z.string().min(1).max(300).refine(value=>!!value.trim()).nullable() }).strict().optional(),
}).strict();
type WaitingPersonal = z.infer<typeof waitingPersonal>;
export function isWaitingPersonalDraft(draft: Trip['drafts'][number] | undefined) {
  return !!draft && draft.status==='waiting' && !!draft.receiptId && !draft.expenseId && !draft.items.length
    && !draft.tax && !draft.tip && !draft.discount && !draft.adjustments?.length && !draft.receiptScan
    && !draft.bankAmount && !draft.fx && !draft.percentages;
}
function waitingProjection(initial:ReceiptEditor,entry:ReceiptEditor):WaitingPersonal|null {
  const changed=(key:'title'|'date'|'time'|'timezone'|'payer'|'location')=>entry.fieldSources?.[key]==='user'
    && canonicalJson([entry[key],entry.fieldSources?.[key]])!==canonicalJson([initial[key],initial.fieldSources?.[key]]);
  const dates=Object.fromEntries(purchaseKeys.filter(changed).map(key=>[key,entry[key]]));
  const result=waitingPersonal.safeParse({
    ...(changed('title')?{title:entry.title}:{}),...(Object.keys(dates).length?{purchase:dates}:{}),
    ...(changed('payer')?{payer:entry.payer}:{}),
    ...(changed('location')&&(!entry.location||entry.location.source==='user')?{place:{label:entry.location?.label??null}}:{}),
  });
  return result.success?result.data:null;
}
function waitingFields(initial:ReceiptEditor,personal:WaitingPersonal) {
  const parsed=pairFields.safeParse({...allocations(initial),payer:personal.payer??initial.payer,
    ...(personal.title!==undefined?{text:{title:personal.title}}:{}),...(personal.purchase?{purchase:personal.purchase}:{}),
    ...(personal.place?{place:personal.place}:{})});
  return parsed.success?parsed.data:null;
}
const checkpoint = z.discriminatedUnion('version', [
  z.object({ version: z.literal(1), digest: z.string(), fields }).strict(),
  z.object({ version: z.literal(2), digest: z.string(), fields: editableFields }).strict(),
  z.object({ version: z.literal(3), digest: z.string(), fields: purchaseFields }).strict(),
  z.object({ version: z.literal(4), digest: z.string(), fields: recoveredFields }).strict(),
  z.object({ version: z.literal(5), digest: z.string(), fields: translatedFields }).strict(),
  z.object({ version: z.literal(6), digest: z.string(), fields: bankFields }).strict(),
  z.object({ version: z.literal(7), digest: z.string(), fields: fxFields }).strict(),
  z.object({ version: z.literal(8), digest: z.string(), fields: currencyFields }).strict(),
  z.object({ version: z.literal(9), digest: z.string(), fields: lineFields }).strict(),
  z.object({ version: z.literal(10), digest: z.string(), fields: evidenceFields }).strict(),
  z.object({ version: z.literal(11), digest: z.string(), fields: evidenceFields }).strict(),
  z.object({ version: z.literal(12), digest: z.string(), fields: adjustmentFields }).strict(),
  z.object({ version: z.literal(13), digest: z.string(), fields: adjustmentFields }).strict(),
  z.object({ version: z.literal(14), digest: z.string(), fields: formFields }).strict(),
  z.object({ version: z.literal(15), digest: z.string(), fields: placeFields }).strict(),
  z.object({ version: z.literal(16), digest: z.string(), fields: pairFields }).strict(),
  z.object({ version: z.literal(17), digest: z.string().regex(/^[a-f0-9]{64}$/), binding: z.string().regex(/^[a-f0-9]{64}$/), personal: waitingPersonal }).strict(),
  z.object({ version: z.literal(18), digest: z.string().regex(/^[a-f0-9]{64}$/), binding: z.string().regex(/^[a-f0-9]{64}$/), manual: waitingManualV18 }).strict(),
  z.object({ version: z.literal(19), digest: z.string().regex(/^[a-f0-9]{64}$/), binding: z.string().regex(/^[a-f0-9]{64}$/), manual: waitingManual }).strict(),
]);

// Keep only editable sharing details. Never persist OCR, messages, the image,
// a confirmation or unchanged financial values of the scanned lines.
export function allocations(entry: ReceiptEditor) {
  const { payer, percentages, equalReceiptSplit, splitMembers } = entry;
  return { payer, percentages, equalReceiptSplit, splitMembers, items: entry.items.map(({ id, members, percentages, splitMode, units }) =>
    ({ id, members, percentages, splitMode, units })) };
}

/**
 * Preserve only explicitly entered text which differs from the authorised
 * opening value. Do not duplicate scanned OCR or translation evidence, nor
 * capture a name whose original language or translation set changed.
 */
function unfinishedAmounts(entry: ReceiptEditor, values: Record<string, string>, settlementCurrency?: Currency) {
  return Object.fromEntries(Object.entries(cleanAmountDrafts(values)).filter(([key, text]) => {
    if (key === 'fx') return !!entry.currency && entry.bankAmount === undefined && parseExchangeRateText(text) === undefined;
    const known = key.startsWith('item:') ? entry.items.some(item => key === 'item:' + item.id)
      : key === 'bank' ? entry.bankAmount !== undefined
      : key === 'printedSubtotal' || key === 'printedTotal' ? !!entry.receiptScan : moneyKeys.some(value => key === value);
    const currency = key === 'bank' ? settlementCurrency
      : key === 'printedSubtotal' || key === 'printedTotal' ? entry.receiptScan?.printedCurrency ?? entry.currency : entry.currency;
    const parsed = parseAmountText(text, currency);
    return known && (amountTextProblem(text, currency) === 'limit' || !!parsed?.text && parsed.hundredths === undefined);
  }));
}

function receiptLineBasis(entry: ReceiptEditor, change?: LineChange): ReceiptEditor | null {
  if (!change) return entry;
  const known = new Set(entry.items.map(item => item.id)), removed = new Set(change.removed), added = new Set(change.added);
  if (known.size !== entry.items.length || removed.size !== change.removed.length || added.size !== change.added.length
    || (!removed.size && !added.size) || [...removed].some(value => !known.has(value))
    || [...added].some(value => known.has(value))) return null;
  const items: ReceiptEditor['items'] = [
    ...entry.items.filter(item => !removed.has(item.id)),
    ...change.added.map(id => ({ id, name: '', amount: 0, members: [], splitMode: 'default' as const })),
  ];
  return items.length && items.length <= 200 ? { ...entry, items } : null;
}

function matchingLineIds(entry: ReceiptEditor, basis: ReceiptEditor) {
  return entry.items.length === basis.items.length && entry.items.every((item, index) => item.id === basis.items[index].id);
}

export function receiptEdits(entry: ReceiptEditor, initial: ReceiptEditor, raw: Record<string, string> = {}, bankIntent?: BankIntent, fxIntent?: FxIntent, currencyIntent?: Currency, lineIntent?: LineChange, adjustmentIntent?: AdjustmentIntents, placeIntent?: PlaceIntent, settlementCurrency?: Currency) {
  const lineBasis = lineIntent && receiptLineBasis(initial, lineIntent);
  const lineChange = lineBasis && matchingLineIds(entry, lineBasis) ? lineIntent : undefined;
  if (lineChange && lineBasis) initial = lineBasis;
  const adjustmentChange = projectAdjustmentRecovery(entry, initial, adjustmentIntent).data;
  // Only the typed place or explicit removal is recoverable. The device
  // coordinates, accuracy and timestamp are never copied into this slot.
  const place = {
    ...(placeIntent?.label !== undefined && entry.fieldSources?.location === 'user'
      && canonicalJson(entry.location) === canonicalJson(placeIntent.label === null ? undefined : { label: placeIntent.label, source: 'user' })
      && canonicalJson(entry.location) !== canonicalJson(initial.location) ? { label: placeIntent.label } : {}),
    ...(placeIntent?.removeHint && initial.locationHint && entry.locationHint === undefined ? { removeHint: true as const } : {}),
  };

  const currencyChange = currencyIntent === entry.currency && entry.fieldSources?.currency === 'user' ? currencyIntent : undefined;
  const title = entry.fieldSources?.title === 'user' && entry.title !== initial.title ? entry.title : undefined;
  const names: { id: string; name: string }[] = [];
  const translated: z.infer<typeof translatedName>[] = [];
  const pairs: PairEdit[] = [];
  for (const [index, item] of entry.items.entries()) {
    const before = initial.items[index];
    if (before?.id !== item.id) continue;
    const changedName = item.fieldSources?.name === 'user' && item.name !== before.name;
    const edited = changedName ? { ...before, name: item.name } : before;
    const itemTranslations: z.infer<typeof translatedName>[] = [];
    const itemPairs: PairEdit[] = [];
    let complete = true;
    const languages = new Set([...Object.keys(before.translations ?? {}), ...Object.keys(item.translations ?? {})]);
    for (const language of languages) {
      const parsed = languageSchema.safeParse(language);
      if (!parsed.success) { complete = false; continue; }
      const key = parsed.data;
      const previous = before.translations?.[key], next = item.translations?.[key];
      if (canonicalJson(previous) === canonicalJson(next)) continue;
      if (!next || next.provenance !== 'user') { complete = false; continue; }
      // Reconstruct only exact typed edits from the authorized pair. A new
      // translated string may have been typed before or after the original
      // name changed. Never copy source text or AI pairing into the checkpoint.
      const fromOriginal = editReadingName(before, key, next.text).translations?.[key];
      const fromEdited = editReadingName(edited, key, next.text).translations?.[key];
      const source = item.nameLanguage===before.nameLanguage && canonicalJson(next) === canonicalJson(fromOriginal) ? 'original'
        : item.nameLanguage===before.nameLanguage && changedName && canonicalJson(next) === canonicalJson(fromEdited) ? 'edited' : null;
      if (source) { itemTranslations.push({ id: item.id, language: key, text: next.text, source }); continue; }
      const pair=projectReceiptPair(before,item,key);
      if (!pair) { complete = false; continue; }
      itemPairs.push(pair);
    }
    // Preserve a changed original name only if its dependent user-selected
    // pairs can also be rebuilt. An unexplained original-language change is
    // not a typed edit and cannot silently change the recovery baseline.
    if (item.nameLanguage!==before.nameLanguage&&!itemPairs.some(pair=>pair.establishLanguage))complete=false;
    if (changedName && complete) names.push({ id: item.id, name: item.name });
    translated.push(...itemTranslations.filter(edit => edit.source === 'original' || complete));
    pairs.push(...itemPairs.filter(edit=>complete||edit.source==='original'&&!edit.establishLanguage));
  }
  const printed = Object.fromEntries(printedKeys.flatMap(key =>
    entry.receiptScan && initial.receiptScan && entry.receiptScan.fieldSources?.[key] === 'user'
      && entry.receiptScan[key] !== initial.receiptScan[key] ? [[key, entry.receiptScan[key] ?? null]] : []));
  const changes = Object.fromEntries(purchaseKeys.flatMap(key =>
    entry.fieldSources?.[key] === 'user' && entry[key] !== initial[key] ? [[key, entry[key]]] : []));
  const items = entry.items.flatMap((item, index) => {
    const before = initial.items[index];
    return before?.id === item.id && item.fieldSources?.amount === 'user' && item.amount !== before.amount
      ? [{ id: item.id, amount: item.amount }] : [];
  });
  const charges = Object.fromEntries(moneyKeys.flatMap(key =>
    entry.fieldSources?.[key] === 'user' && entry[key] !== initial[key] ? [[key, entry[key]]] : []));
  const bankChanged = entry.bankAmount !== (currencyChange ? undefined : initial.bankAmount);
  const bank = bankChanged && bankIntent && entry.currency === bankIntent.receiptCurrency
    && !!entry.currency && entry.currency !== bankIntent.settlementCurrency
    && (entry.bankAmount ?? null) === bankIntent.amount
    ? { settlementCurrency: bankIntent.settlementCurrency, amount: bankIntent.amount } : undefined;
  // Only an actual control edit may authorise a recovered manual rate or
  // a request to discard the old rate. Never store a provider-derived rate.
  const fxMatches = fxIntent && entry.currency === fxIntent.receiptCurrency && !!entry.currency
    && entry.currency !== fxIntent.settlementCurrency
    && entry.date === fxIntent.date && entry.time === fxIntent.time && entry.timezone === fxIntent.timezone
    && (fxIntent.rate === null ? entry.fx?.source !== 'manual'
      : entry.fx?.source === 'manual' && entry.fx.rate === fxIntent.rate && entry.fx.asOf === entry.date);
  const fx = fxMatches && (canonicalJson(entry.fx) !== canonicalJson(currencyChange ? undefined : initial.fx) || Object.hasOwn(raw, 'fx'))
    ? { date: fxIntent.date, time: fxIntent.time, timezone: fxIntent.timezone,
        settlementCurrency: fxIntent.settlementCurrency, rate: fxIntent.rate } : undefined;
  const unfinished = unfinishedAmounts(entry, raw, settlementCurrency);
  if (bankChanged && !bank) delete unfinished.bank;
  if (!fx || fx.rate !== null) delete unfinished.fx;
  const money = (entry.currency === initial.currency || !!currencyChange) && (items.length || Object.keys(charges).length || Object.keys(unfinished).length || bank || fx)
    ? { currency: entry.currency, items: items.length ? items : undefined, ...charges,
        ...(bank ? { bank } : {}), ...(fx ? { fx } : {}), unfinished: Object.keys(unfinished).length ? unfinished : undefined } : undefined;
  return { ...allocations(entry), ...(Object.keys(place).length ? { place } : {}), ...(adjustmentChange ? { adjustments: adjustmentChange } : {}), ...(Object.keys(printed).length ? { printed } : {}), ...(lineChange ? { lineChange } : {}), ...(currencyChange ? { currencyChange } : {}), ...(translated.length ? { translated } : {}), ...(pairs.length ? { pairs } : {}), ...(money ? { money } : {}), ...(Object.keys(changes).length ? { purchase: changes } : {}), ...(title !== undefined || names.length ? { text: { title, names: names.length ? names : undefined } } : {}) };
}

/** A changed explicit pair that cannot be reconstructed must not silently
 * replace an earlier useful checkpoint or claim the current text is durable. */
export function receiptTextRecoveryComplete(entry: ReceiptEditor, initial: ReceiptEditor, data: ReturnType<typeof receiptEdits>) {
  const added = new Set(data.lineChange?.added ?? []);
  const basis = receiptLineBasis(initial, data.lineChange);
  if (!basis || !matchingLineIds(entry, basis)) return false;
  initial = basis;
  const names = new Set((data.text?.names ?? []).map(item => item.id));
  const translations = new Set([...(data.translated ?? []),...(data.pairs??[])].map(item => JSON.stringify([item.id,item.language])));
  const languageChanges = new Set((data.pairs??[]).filter(pair=>pair.establishLanguage).map(pair=>pair.id));
  return entry.items.every((item,index) => {
    const before = initial.items[index];
    if (!before || before.id !== item.id) return false;
    // New lines represent deliberate blank-row additions, not new OCR or
    // provider output. Keep only their typed values and chosen allocations.
    if (added.has(item.id) && (item.scanSource || item.quantity && !data.adjustments?.quantities.some(value => value.id === item.id && value.total === item.quantity?.total) || item.nameLanguage
      || item.name !== '' && item.fieldSources?.name !== 'user'
      || item.amount !== 0 && item.fieldSources?.amount !== 'user'
      || Object.values(item.translations ?? {}).some(next => next?.provenance !== 'user'))) return false;
    if (item.fieldSources?.name === 'user' && item.name !== before.name && !names.has(item.id)) return false;
    if (item.nameLanguage !== before.nameLanguage && !languageChanges.has(item.id)) return false;
    return Object.entries(item.translations ?? {}).every(([language,next]) =>
      next?.provenance !== 'user' || canonicalJson(next) === canonicalJson(before.translations?.[language as ReceiptLanguage])
      || translations.has(JSON.stringify([item.id,language])));
  });
}

/** Do not replace an earlier useful checkpoint with a projection which
 * omits a newer edit. These fields still require a dedicated scoped format.
 * Acknowledgement and derived reconciliation status are deliberately excluded:
 * all resumed money/evidence edits require a fresh review.
 */
export function receiptEvidenceRecoveryComplete(entry: ReceiptEditor, initial: ReceiptEditor, data: ReturnType<typeof receiptEdits>) {
  const basis = receiptLineBasis(initial, data.lineChange);
  if (!basis) return false;
  const members = new Set((entry.adjustments ?? []).flatMap(row => row.memberSplit?.mode === 'equal' ? row.memberSplit.memberIds : row.memberSplit?.mode === 'exact' ? Object.keys(row.memberSplit.amounts) : []));
  const knownItems = new Set([...initial.items, ...basis.items].map(item => item.id));
  const reconstructed = data.adjustments ? applyAdjustmentRecovery(basis, data.adjustments, members, knownItems) : basis;
  const restoredPlace = data.place?.label !== undefined ? (data.place.label === null ? undefined : { label: data.place.label, source: 'user' }) : initial.location;
  const restoredHint = data.place?.removeHint ? undefined : initial.locationHint;
  if (!reconstructed || canonicalJson(entry.adjustments ?? []) !== canonicalJson(reconstructed.adjustments ?? [])
    || canonicalJson(entry.items.map(item => item.quantity)) !== canonicalJson(reconstructed.items.map(item => item.quantity))
    || canonicalJson([entry.location, entry.locationHint]) !== canonicalJson([restoredPlace, restoredHint])) return false;
  if (!!entry.receiptScan !== !!initial.receiptScan
    || canonicalJson(entry.receiptScan?.sourceLines ?? []) !== canonicalJson(initial.receiptScan?.sourceLines ?? [])) return false;
  return printedKeys.every(key => entry.receiptScan?.[key] === initial.receiptScan?.[key]
    || (data.printed && Object.hasOwn(data.printed, key) && data.printed[key] === (entry.receiptScan?.[key] ?? null)));
}

export function applyAllocations(entry: ReceiptEditor, input: unknown, trip: Trip): ReceiptEditor | null {
  const parsed = pairFields.safeParse(input);
  if (!parsed.success) return null;
  const { items, payer, splitMembers, percentages, equalReceiptSplit, text, money, translated, pairs, currencyChange, lineChange, printed, adjustments } = parsed.data;
  const originalItemIds = entry.items.map(item => item.id);
  const lineBasis = receiptLineBasis(entry, lineChange);
  if (!lineBasis) return null;
  entry = lineBasis;
  // Selecting a new currency has the same semantics as its live control:
  // retain integer line values, invalidate old conversion inputs and review.
  if (currencyChange) entry = { ...userReceiptField(entry, 'currency', currencyChange), fx: undefined, bankAmount: undefined };
  const known = new Set(trip.members.map(member => member.id));
  const participants = [payer, ...splitMembers ?? [], ...Object.keys(percentages ?? {}),
    ...items.flatMap(item => [...item.members, ...Object.keys(item.percentages ?? {}), ...Object.keys(item.units?.allocations ?? {})])];
  if (participants.some(member => !known.has(member)) || items.length !== entry.items.length ||
      items.some((item, index) => item.id !== entry.items[index].id)) return null;
  const names = new Map((text?.names ?? []).map(item => [item.id, item.name]));
  if (names.size !== (text?.names?.length ?? 0) || [...names.keys()].some(key => !entry.items.some(item => item.id === key))) return null;
  const translationKeys = new Set<string>();
  for (const edit of translated ?? []) {
    const key = JSON.stringify([edit.id, edit.language]);
    if (translationKeys.has(key) || !entry.items.some(item => item.id === edit.id)
      || (edit.source === 'edited' && !names.has(edit.id))) return null;
    translationKeys.add(key);
  }
  const establishedLanguages=new Map<string,ReceiptLanguage>();
  for (const edit of pairs??[]) {
    const key=JSON.stringify([edit.id,edit.language]),before=entry.items.find(item=>item.id===edit.id);
    if(translationKeys.has(key)||!before||edit.source==='edited'&&!names.has(edit.id))return null;
    const renamed=names.has(edit.id)?{...before,name:names.get(edit.id)!}:before;
    if(!restoreReceiptPair(before,renamed,edit))return null;
    if(edit.establishLanguage&&edit.sourceLanguage){
      const existing=establishedLanguages.get(edit.id);
      if(existing&&existing!==edit.sourceLanguage)return null;
      establishedLanguages.set(edit.id,edit.sourceLanguage);
    }
    translationKeys.add(key);
  }
  const amounts = new Map((money?.items ?? []).map(item => [item.id, item.amount]));
  const bank = money?.bank;
  if (bank && (!entry.currency || entry.currency === trip.currency || bank.settlementCurrency !== trip.currency)) return null;
  const withBank = bank ? { ...entry, bankAmount: bank.amount ?? undefined } : entry;
  if (money && (money.currency !== entry.currency || amounts.size !== (money.items?.length ?? 0) ||
      [...amounts.keys()].some(key => !entry.items.some(item => item.id === key)) ||
      canonicalJson(unfinishedAmounts(withBank, money.unfinished ?? {}, trip.currency)) !== canonicalJson(money.unfinished ?? {}))) return null;
  // Match the live controls. A rate for the old purchase instant cannot
  // authorise the new one. Restore the checkpoint's dated allocations too.
  let updated = withBank;
  const place = parsed.data.place;
  if (place?.label !== undefined) updated = userReceiptField(updated, 'location', place.label === null ? undefined : { label: place.label, source: 'user' });
  if (place?.removeHint) {
    if (!entry.locationHint) return null;
    updated = { ...updated, locationHint: undefined };
  }
  for (const key of purchaseKeys) {
    const value = parsed.data.purchase?.[key];
    if (value !== undefined) updated = { ...userReceiptField(updated, key, value), fx: undefined };
  }
  const fx = money?.fx;
  if (money?.unfinished && Object.hasOwn(money.unfinished, 'fx') && (!fx || fx.rate !== null || updated.bankAmount !== undefined)) return null;
  if (fx) {
    if (!updated.currency || updated.currency === trip.currency || fx.settlementCurrency !== trip.currency
      || fx.date !== updated.date || fx.time !== updated.time || fx.timezone !== updated.timezone) return null;
    updated = { ...updated, fx: fx.rate === null ? undefined : { source: 'manual', rate: fx.rate, asOf: fx.date } };
  }
  if (payer !== entry.payer) updated = userReceiptField(updated, 'payer', payer);
  for (const key of moneyKeys) {
    const value = money?.[key];
    if (value !== undefined) updated = userReceiptField(updated, key, value);
  }
  if (printed) {
    if (!updated.receiptScan || !Object.keys(printed).length) return null;
    const scan = { ...updated.receiptScan, fieldSources: { ...updated.receiptScan.fieldSources } };
    for (const key of printedKeys) {
      const value = printed[key];
      if (value === undefined) continue;
      Object.assign(scan, { [key]: value });
      scan.fieldSources[key] = 'user';
    }
    updated = { ...updated, receiptScan: scan };
  }
  // An earlier confirmation must never authorise recovered financial edits.
  if ((money || currencyChange || lineChange || printed || adjustments || parsed.data.adjustmentForm) && updated.receiptScan) updated = { ...updated, receiptScan: { ...updated.receiptScan,
    acknowledgement: undefined, missingTotalAcknowledgement: undefined } };
  const restoredEntry = { ...updated, payer, splitMembers, percentages, equalReceiptSplit,
    ...(text?.title !== undefined ? { title: text.title, fieldSources: { ...updated.fieldSources, title: 'user' as const } } : {}),
    items: entry.items.map((item, i) => {
      let restored: ReceiptEditor['items'][number] = {
      ...item, members: items[i].members, splitMode: items[i].splitMode, percentages: items[i].percentages, units: items[i].units,
      ...(names.has(item.id) ? { name: names.get(item.id)! } : {}),
      ...(amounts.has(item.id) ? { amount: amounts.get(item.id)! } : {}),
      ...(names.has(item.id) || amounts.has(item.id) ? { fieldSources: { ...item.fieldSources,
        ...(names.has(item.id) ? { name: 'user' as const } : {}), ...(amounts.has(item.id) ? { amount: 'user' as const } : {}) } } : {}),
      };
      for (const edit of translated ?? []) {
        if (edit.id !== item.id) continue;
        const name = restored.name;
        restored = { ...editReadingName({ ...restored, name: edit.source === 'original' ? item.name : name }, edit.language, edit.text), name };
      }
      for (const edit of pairs??[]) {
        if(edit.id!==item.id)continue;
        // Prevalidated against this authoritative line and explicit edit name.
        restored=restoreReceiptPair(item,restored,edit)!;
      }
      return restored;
    }) };
  const restored = adjustments ? applyAdjustmentRecovery(restoredEntry, adjustments, known, new Set([...originalItemIds, ...restoredEntry.items.map(item => item.id)])) : restoredEntry;
  if (!restored || parsed.data.adjustmentForm && !restoreAdjustmentForm(parsed.data.adjustmentForm, restored, trip.members, trip.currency)) return null;
  return restored;
}

/** A daily rate can arrive while the editor opens; other local edits must
 * never be silently combined with an earlier recovery choice. */
export function sameReceiptRecoveryBasis(entry: ReceiptEditor, initial: ReceiptEditor): boolean {
  const basis = (value: ReceiptEditor) => {
    const { fx, ...rest } = receiptEditableValue(value);
    // A user-entered rate is an edit, not a background reference result.
    return canonicalJson({ ...rest, fx: fx?.source === 'manual' ? fx : undefined });
  };
  return basis(entry) === basis(initial);
}

export type ReceiptRecoveryStatus = 'available' | 'prior-personal' | 'waiting-manual' | 'prior-manual' | 'unavailable' | 'clear';
export type WaitingRecoveryHandoff = { settled:Promise<string|null>; displayed:ReceiptEditor };
export function receiptAllocationRecovery(accountId: string, trip: Trip, initial: ReceiptEditor,
  current: () => boolean, mounted: () => boolean, notify: (status: ReceiptRecoveryStatus) => void, handoff?:WaitingRecoveryHandoff) {
  const saved = !initial.draftId && !!initial.expenseId && initial.expenseId === initial.id;
  const entryId = saved ? initial.id : initial.draftId!;
  const receiptSlot = saved ? savedReceiptSlot : draftSlot;
  const matchesEditor = (entry: ReceiptEditor) => saved
    ? !entry.draftId && entry.expenseId === entryId && entry.id === entryId && entry.receiptId === initial.receiptId
    : entry.draftId === entryId;
  const source = (value: Trip) => canonicalJson([value.currency, value.members,
    saved ? value.drafts.find(d => d.expenseId === entryId) : value.drafts.find(d => d.id === entryId),
    value.expenses.find(e => e.id === initial.expenseId)]);
  const original = source(trip);
  const draft = saved ? undefined : trip.drafts.find(value => value.id === entryId);
  const waiting=isWaitingPersonalDraft(draft);
  const bindingSource=canonicalJson([trip.id,trip.currency,trip.members,entryId,initial.receiptId,initial.expenseId]);
  const baseline = waiting?canonicalJson({}):canonicalJson(receiptEdits(initial, initial));
  let previous = baseline;
  let bankIntent: BankIntent | undefined;
  let fxIntent: FxIntent | undefined;
  let currencyIntent: Currency | undefined;
  let placeIntent: PlaceIntent | undefined;
  const appliedAdjustmentIntents = adjustmentIntents();
  let lineIntent: LineChange = { added: [], removed: [] };
  let revision: string | null = null;
  let owned = false, blocked = false, closed = false;
  let manualChoice: 'waiting-manual' | 'prior-manual' | undefined;
  let latestSupported = true, requested = 0;
  const alert = (status: ReceiptRecoveryStatus) => { if (mounted()) notify(status); };
  const fail = () => { blocked = true; alert(manualChoice ?? 'unavailable'); };
  function encodeCheckpoint(digest:string,data:ReturnType<typeof receiptEdits>&{adjustmentForm?:AdjustmentFormCheckpoint}) {
    return checkpoint.parse({ version: data.pairs ? 16 : data.place ? 15 : data.adjustmentForm ? 14 : data.money?.unfinished && Object.hasOwn(data.money.unfinished, 'fx') ? 13 : data.adjustments ? 12 : data.money?.unfinished && ('printedSubtotal' in data.money.unfinished || 'printedTotal' in data.money.unfinished) ? 11 : data.printed ? 10 : data.lineChange ? 9 : data.currencyChange ? 8 : data.money?.fx ? 7 : data.money?.bank ? 6 : data.translated ? 5 : data.money ? 4 : data.purchase ? 3 : data.text ? 2 : 1, digest: digest, fields: data });
  }

  const ready = (async () => {
    const epoch = await capturePaymentDraftEpoch(accountId, current);
    if (epoch.status !== 'current') return;
    const scope = { accountId, tripId: trip.id, entryId, accountEpoch: epoch.value };
    const digest = await sha256Hex(original), binding = await sha256Hex(bindingSource);
    const priorRevision=handoff?await handoff.settled:null;
    const read = await receiptSlot(scope, current);
    if (read.status !== 'current') return;
    revision = read.value.revision;
    if (read.value.draft) {
      const parsed=checkpoint.safeParse(read.value.draft.entry);
      const personal=parsed.success&&parsed.data.version===17&&parsed.data.binding===binding
        && !initial.expenseId && (waiting?parsed.data.digest===digest:draft?.status==='review')?parsed.data.personal:null;
      // Only a handoff from this same still-mounted waiting editor may adopt
      // its exact checkpoint automatically, and only when the accepted scan
      // rendered the identical personal edits. A reopened editor must Review.
      if(!waiting&&personal&&handoff&&priorRevision===revision){
        const fields=waitingFields(initial,personal),restored=fields&&applyAllocations(initial,fields,trip);
        if(restored&&(sameReceiptRecoveryBasis(restored,handoff.displayed)||draft&&sameReceiptRecoveryBasis(receiptProposalEditor(restored,draft,trip),handoff.displayed))){
          if(personal.place)placeIntent=personal.place;
          const data=receiptEdits(handoff.displayed,initial,{},undefined,undefined,undefined,undefined,undefined,placeIntent);
          const next=canonicalJson(data)===baseline?null:encodeCheckpoint(digest,data);
          const replaced=await receiptSlot(scope,current,{expected:revision,entry:next});
          if(replaced.status==='current'){
            revision=replaced.value.revision;owned=!!next;alert('clear');
            return {scope,digest,binding};
          }
        }
      }
      blocked = true;
      if (parsed.success && isManualCheckpoint(parsed.data) && parsed.data.binding===binding && !initial.expenseId) {
        if (waiting && parsed.data.digest===digest) manualChoice='waiting-manual';
        else if (draft?.status==='review' || waiting) manualChoice='prior-manual';
      }
      if(manualChoice)previous=baseline;
      alert(manualChoice ?? (personal&&!waiting?'prior-personal':'available'));
    }
    return { scope, digest, binding };
  })().catch(() => undefined);
  let queue = Promise.resolve();
  function write(data: (ReturnType<typeof receiptEdits> & { adjustmentForm?: AdjustmentFormCheckpoint }) | null) {
    queue = queue.then(async () => {
      const context = await ready;
      if (!context || blocked) { if (data) fail(); return; }
      if (!data && !owned) return;
      const entry = data && encodeCheckpoint(context.digest,data);
      const result = await receiptSlot(context.scope, current, { expected: revision, entry });
      if (result.status !== 'current') return fail();
      revision = result.value.revision;
      owned = !!entry;
    }).catch(fail);
  }
  function writeWaiting(personal:WaitingPersonal|null,manual?:WaitingManualRecovery) {
    queue=queue.then(async()=>{
      const context=await ready;
      if(!context||blocked){if(personal||manual)fail();return;}
      if(!personal&&!manual&&!owned)return;
      const entry=manual?checkpoint.parse({version:waitingManualVersion(manual),digest:context.digest,binding:context.binding,manual}):personal&&checkpoint.parse({version:17,digest:context.digest,binding:context.binding,personal});
      const result=await receiptSlot(context.scope,current,{expected:revision,entry});
      if(result.status!=='current')return fail();
      revision=result.value.revision;owned=!!entry;
      if(latestSupported)alert('clear');
    }).catch(fail);
  }
  return {
    entryId, waiting, saved, matchesEditor,
    finishWaiting(displayed:ReceiptEditor):WaitingRecoveryHandoff|undefined {
      if(!waiting)return;
      closed=true;
      return {displayed:structuredClone(displayed),settled:(async()=>{
        await ready;await queue;return owned&&!blocked?revision:null;
      })()};
    },
    matchesFresh(fresh:Trip) { return fresh.id===trip.id && source(fresh)===original; },
    canResume(entry: ReceiptEditor, raw: Record<string, string> = {}) {
      return !Object.keys(raw).length && sameReceiptRecoveryBasis(entry, initial);
    },
    recordPlaceEdit(entry: ReceiptEditor, value: Pick<ReceiptEditor, 'location' | 'locationHint'>) {
      if (!current() || !matchesEditor(entry)) return;
      if (canonicalJson(entry.location) !== canonicalJson(value.location) && (!value.location || value.location.source === 'user')) {
        placeIntent = { ...placeIntent, label: value.location?.label ?? null };
      }
      if (entry.locationHint && !value.locationHint) placeIntent = { ...placeIntent, removeHint: true };
    },
    recordAdjustmentChange(before: ReceiptEditor, after: ReceiptEditor) {
      if (!current() || !matchesEditor(before) || !matchesEditor(after) || before.id !== after.id) return;
      recordAdjustmentIntents(appliedAdjustmentIntents, before, after);
    },
    recordLineAdd(entry: ReceiptEditor, id: string) {
      if (!current() || !matchesEditor(entry) || entry.items.some(item => item.id === id)
        || initial.items.some(item => item.id === id) || lineIntent.added.includes(id)) return;
      lineIntent = { ...lineIntent, added: [...lineIntent.added, id] };
    },
    recordLineRemove(entry: ReceiptEditor, id: string) {
      if (!current() || !matchesEditor(entry) || !entry.items.some(item => item.id === id) || entry.items.length <= 1) return;
      if (lineIntent.added.includes(id)) lineIntent = { ...lineIntent, added: lineIntent.added.filter(value => value !== id) };
      else if (initial.items.some(item => item.id === id) && !lineIntent.removed.includes(id)) {
        lineIntent = { ...lineIntent, removed: [...lineIntent.removed, id] };
      }
    },
    recordCurrencyEdit(entry: ReceiptEditor, currency: Currency) {
      if (!current() || !matchesEditor(entry) || !currencyCode.safeParse(currency).success) return;
      currencyIntent = currency;
      bankIntent = undefined;
      fxIntent = undefined;
    },
    recordBankEdit(entry: ReceiptEditor, amount: number | undefined) {
      if (!current() || !matchesEditor(entry) || entry.currency !== (currencyIntent ?? initial.currency) || !entry.currency || entry.currency === trip.currency) return;
      bankIntent = { receiptCurrency: entry.currency, settlementCurrency: trip.currency, amount: amount ?? null };
    },
    recordFxEdit(entry: ReceiptEditor, rate: number | undefined) {
      if (!current() || !matchesEditor(entry) || entry.currency !== (currencyIntent ?? initial.currency) || !entry.currency || entry.currency === trip.currency) return;
      fxIntent = { receiptCurrency: entry.currency, settlementCurrency: trip.currency, rate: rate ?? null,
        date: entry.date, time: entry.time, timezone: entry.timezone };
    },
    update(entry: ReceiptEditor, raw: Record<string, string> = {}, adjustmentForm?: AdjustmentFormCheckpoint | null, requireExact = false) {
      if(closed||manualChoice||!matchesEditor(entry))return;
      requested++;
      latestSupported = false;
      if(waiting){
        const personal=waitingProjection(initial,entry);
        const fields=personal&&waitingFields(initial,personal);
        const rebuilt=fields&&applyAllocations(initial,fields,trip);
        // Keep the compact v17 personal-only format, which can explicitly
        // follow a recognised proposal. A financial edit uses v18 instead.
        if(personal&&!Object.keys(raw).length&&adjustmentForm===undefined&&((!!rebuilt&&sameReceiptRecoveryBasis(rebuilt,entry))
          || (!Object.keys(personal).length&&sameReceiptRecoveryBasis(initial,entry)))){
          latestSupported=true;
          const value=canonicalJson(personal);
          if(previous!==value){previous=value;writeWaiting(value===baseline?null:personal);}
          else if(!blocked&&(owned||value===baseline))alert('clear');
          return;
        }
        // Require an exact reconstruction and exact unresolved inputs. Never
        // fall back to personal-only after an unsupported change, which would
        // silently replace a previously recoverable manual amount.
        requireExact=true;
      }
      if (adjustmentForm === null || adjustmentForm && !restoreAdjustmentForm(adjustmentForm, entry, trip.members, trip.currency)) { alert('unavailable'); return; }
      const changes = lineIntent.added.length || lineIntent.removed.length ? lineIntent : undefined;
      const basis = receiptLineBasis(initial, changes);
      if (!basis || !matchingLineIds(entry, basis) || entry.currency !== (currencyIntent ?? initial.currency)) { alert('unavailable'); return; }
      const data = { ...receiptEdits(entry, initial, raw, bankIntent, fxIntent, currencyIntent, changes, appliedAdjustmentIntents, placeIntent, trip.currency), ...(adjustmentForm ? { adjustmentForm } : {}) };
      if (Object.hasOwn(raw, 'fx') && !Object.hasOwn(data.money?.unfinished ?? {}, 'fx')) { alert('unavailable'); return; }
      if (changes && !data.lineChange) { alert('unavailable'); return; }
      if (currencyIntent && !data.currencyChange) { alert('unavailable'); return; }
      const manualChanged = canonicalJson(entry.fx?.source === 'manual' ? entry.fx : undefined)
        !== canonicalJson(!data.currencyChange && initial.fx?.source === 'manual' ? initial.fx : undefined);
      // A purchase correction deliberately drops the previous purchase's
      // rate. Otherwise an unexplained manual-rate change must not overwrite
      // a durable checkpoint. A freshly fetched reference is not persisted.
      if (manualChanged && !data.money?.fx && (entry.fx?.source === 'manual' || !data.purchase)) { alert('unavailable'); return; }
      if (entry.bankAmount !== (data.currencyChange ? undefined : initial.bankAmount) && !data.money?.bank) { alert('unavailable'); return; }
      if (!receiptTextRecoveryComplete(entry, initial, data) || !receiptEvidenceRecoveryComplete(entry, initial, data)) { alert('unavailable'); return; }
      let manual:WaitingManualRecovery|undefined;
      if(waiting){
        const candidate=waitingManual.safeParse({currency:entry.currency,fields:data});
        if(!candidate.success || !validWaitingManual(candidate.data,trip,initial) || canonicalJson(cleanAmountDrafts(raw))!==canonicalJson(data.money?.unfinished??{})){
          alert('unavailable');return;
        }
        manual=candidate.data;
      }
      if (requireExact) {
        const reconstructed = applyAllocations(initial, data, trip);
        // Ordinary receipt recovery intentionally excludes unsupported
        // provider text and previous consent. A photo upload depends on a
        // reconstructible original, so refuse before overwriting that record.
        if (!reconstructed || onlineReceiptBasisValue(entry)!==onlineReceiptBasisValue(reconstructed)) { alert('unavailable'); return; }
      }
      latestSupported = true;
      const value = canonicalJson(data);
      if (previous === value) { if(waiting&&!blocked&&(owned||value===baseline))alert('clear');return; }
      previous = value;
      if(waiting)writeWaiting(null,manual);
      else write(value === baseline ? null : data);
    },
    /** A dependent network operation may proceed only after the exact
     * presently displayed recovery projection has reached durable storage.
     * Unsupported edits and a competing/failed generation never qualify. */
    async flush(entry: ReceiptEditor, raw: Record<string, string> = {}, adjustmentForm?: AdjustmentFormCheckpoint | null) {
      this.update(entry, raw, adjustmentForm, true);
      const generation = requested;
      const context = await ready;
      await queue;
      if (!context || !current() || !mounted() || !latestSupported || blocked
        || requested !== generation || (previous !== baseline && !owned)) return false;
      const persisted = await receiptSlot(context.scope, current);
      return persisted.status === 'current' && current() && mounted() && requested === generation
        && latestSupported && !blocked && persisted.value.revision === revision
        && !!persisted.value.draft === owned;
    },
    clear() { if(waiting)writeWaiting(null);else write(null); },
    async clearConfirmed() { if(waiting)writeWaiting(null);else write(null); await queue; },
    async unresolvedManual(){await ready;return !!manualChoice;},
    async inspectPriorManual(fresh:Trip,stillCurrent:()=>boolean):Promise<WaitingManualRecovery|undefined>{
      const context=await ready;
      if(!context||!mounted()||!current()||manualChoice!=='prior-manual'||!blocked||!revision||fresh.id!==trip.id||source(fresh)!==original)return;
      const valid=()=>mounted()&&current()&&stillCurrent()&&manualChoice==='prior-manual';
      const read=await receiptSlot(context.scope,valid);
      if(read.status!=='current'||!valid()||read.value.revision!==revision)return;
      const parsed=checkpoint.safeParse(read.value.draft?.entry);
      if(!parsed.success||!isManualCheckpoint(parsed.data)||parsed.data.binding!==context.binding||!validWaitingManual(parsed.data.manual,fresh,initial))return;
      return structuredClone(parsed.data.manual);
    },
    async choose(fresh: Trip, discard: boolean, stillCurrent: () => boolean) {
      const context = await ready;
      if (!context || !mounted() || !blocked || !revision || previous !== baseline || fresh.id !== trip.id) return;
      const valid = () => mounted() && stillCurrent() && previous === baseline;
      const read = await receiptSlot(context.scope, valid, discard ? { expected: revision, entry: null } : undefined);
      if (read.status !== 'current' || !valid()) return;
      if (discard) {
        revision = read.value.revision;
        manualChoice=undefined;
        blocked = false;
        alert('clear');
        return;
      }
      if (source(fresh) !== original || read.value.revision !== revision) return;
      const parsed = checkpoint.safeParse(read.value.draft?.entry);
      if (!parsed.success) return;
      if(parsed.data.version===17){
        const personal=parsed.data.personal;
        if(parsed.data.binding!==context.binding||initial.expenseId||(waiting?parsed.data.digest!==context.digest:draft?.status!=='review'))return;
        const fields=waitingFields(initial,personal),restored=fields&&applyAllocations(initial,fields,fresh);
        if(!fields||!restored)return;
        if(personal.place)placeIntent=personal.place;
        if(waiting)previous=canonicalJson(personal);
        else{
          const data=receiptEdits(restored,initial,{},undefined,undefined,undefined,undefined,undefined,placeIntent);
          const next=canonicalJson(data)===baseline?null:encodeCheckpoint(context.digest,data);
          const replaced=await receiptSlot(context.scope,valid,{expected:revision,entry:next});
          if(replaced.status!=='current'||!valid())return;
          revision=replaced.value.revision;previous=canonicalJson(data);owned=!!next;
        }
        if(waiting)owned=true;
        blocked=false;alert('clear');return fields;
      }
      if (parsed.data.digest !== context.digest) return;
      if(isManualCheckpoint(parsed.data)&&(!waiting||parsed.data.binding!==context.binding||!validWaitingManual(parsed.data.manual,fresh,initial)))return;
      const projection=isManualCheckpoint(parsed.data)?parsed.data.manual.fields:parsed.data.fields;
      const restored = applyAllocations(initial, projection, fresh);
      if (!restored || isManualCheckpoint(parsed.data)&&restored.currency!==parsed.data.manual.currency) return;
      const recoveredFields = pairFields.parse(projection);
      lineIntent = recoveredFields.lineChange ?? { added: [], removed: [] };
      const recoveredMoney = recoveredFields.money;
      currencyIntent = recoveredFields.currencyChange;
      placeIntent = recoveredFields.place;
      const raw = recoveredMoney?.unfinished ?? {};
      bankIntent = recoveredMoney?.bank ? { ...recoveredMoney.bank, receiptCurrency: restored.currency } : undefined;
      fxIntent = recoveredMoney?.fx ? { ...recoveredMoney.fx, receiptCurrency: restored.currency } : undefined;
      if (recoveredFields.adjustments) recordAdjustmentIntents(appliedAdjustmentIntents, receiptLineBasis(initial, recoveredFields.lineChange)!, restored);
      previous = canonicalJson({ ...receiptEdits(restored, initial, raw, bankIntent, fxIntent, currencyIntent, recoveredFields.lineChange, appliedAdjustmentIntents, placeIntent, trip.currency), ...(recoveredFields.adjustmentForm ? { adjustmentForm: recoveredFields.adjustmentForm } : {}) });
      owned = true;
      manualChoice=undefined;
      blocked = false;
      alert('clear');
      return recoveredFields;
    },
  };
}
