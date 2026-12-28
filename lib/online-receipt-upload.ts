import { z } from 'zod';
import { canonicalJson, sha256Hex } from './data-utils';
import type { Trip } from './model';
import { receiptEditableValue, type ReceiptEditor } from './receipt-processing';
import { capturePaymentDraftEpoch, listReceiptUploadDrafts, receiptUploadSlot } from './payment-recovery-storage';

const id = z.string().min(1).max(100);
const receiptId = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
const attempt = z.string().regex(/^[1-9][0-9]{12}\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
const replayWindow = 7 * 24 * 60 * 60 * 1000;
const photo = z.custom<Blob>(value => typeof Blob !== 'undefined' && value instanceof Blob
  && value.size > 0 && value.size <= 5 * 1024 * 1024 && ['image/jpeg','image/png','image/webp'].includes(value.type));
export const pendingOnlineReceiptSchema = z.object({
  version: z.literal(1), entryId:id, draftId:id, expenseId:id.optional(), priorReceiptId:id.optional(),
  basisDigest: z.string().regex(/^[0-9a-f]{64}$/), targetDigest: z.string().regex(/^[0-9a-f]{64}$/),
  attempt, photo, uploadedReceiptId:receiptId.optional(),
  capture: z.object({ blank: z.boolean(), note: z.object({ id, text: z.string().min(1).max(4000), createdAt: z.string().datetime({offset:true}) }).strict().optional() }).strict().optional(),
}).strict();
export type PendingOnlineReceipt = z.infer<typeof pendingOnlineReceiptSchema>;
export type UploadIdentity = {accountId:string;tripId:string;entryId:string};
type UploadScope = UploadIdentity & {accountEpoch:string|null};
export type OwnedOnlineReceipt = {scope:UploadScope;revision:string;entry:PendingOnlineReceipt};
type Result = {status:'ready'|'available';value:OwnedOnlineReceipt} | {status:'stale'|'unavailable'|'empty'};

/** Only a digest of the authorised editor basis is stored. A reference rate
 * fetched while a form opens is not a user edit nor a reason to duplicate a photo. */
export function onlineReceiptBasis(entry: ReceiptEditor) {
  const {fx,...rest}=receiptEditableValue(entry);
  return sha256Hex(canonicalJson([entry.id,entry.draftId,entry.expenseId,entry.receiptId,rest,fx?.source==='manual'?fx:undefined]));
}
/** Bind the operation to the exact authorised target at the moment the photo
 * is selected. An unrelated ledger write need not invalidate the upload, but
 * an edited/deleted/consumed target or newly attached draft must. */
async function onlineReceiptTargetDigest(trip:Trip, entry:Pick<PendingOnlineReceipt,'entryId'|'draftId'|'expenseId'|'priorReceiptId'>){
  const expense=entry.expenseId?trip.expenses.find(value=>value.id===entry.expenseId):undefined;
  const target=trip.drafts.find(value=>value.id===entry.draftId);
  if(entry.expenseId && (!expense || expense.id!==entry.entryId))return null;
  if(!entry.expenseId && trip.expenses.some(value=>value.id===entry.entryId||value.sourceDraftId===entry.draftId))return null;
  if(target && (target.expenseId!==entry.expenseId || target.receiptId!==entry.priorReceiptId))return null;
  if(entry.expenseId && trip.drafts.some(value=>value.expenseId===entry.expenseId&&value.id!==entry.draftId))return null;
  return sha256Hex(canonicalJson([trip.currency,trip.members.map(value=>value.id).sort(),expense,target]));
}

/** Call only with a fresh, authorised ledger and the currently opened editor
 * restored by the existing financial recovery path. The photo checkpoint is
 * never itself permission to reconstruct financial content or save a draft. */
export async function reviewOnlineReceiptTarget(owned:OwnedOnlineReceipt,trip:Trip,editor:ReceiptEditor,current:()=>boolean){
  if(!current()||trip.id!==owned.scope.tripId)return 'stale' as const;
  const fresh=await read(owned.scope,current);
  if(fresh.status!=='available'||fresh.value.revision!==owned.revision||fresh.value.entry.attempt!==owned.entry.attempt)return 'stale' as const;
  const entry=fresh.value.entry;
  if(onlineReceiptLinked(entry,trip))return 'linked' as const;
  if(editor.id!==entry.entryId||editor.expenseId!==entry.expenseId||editor.receiptId!==entry.priorReceiptId
    || await onlineReceiptBasis(editor)!==entry.basisDigest||await onlineReceiptTargetDigest(trip,entry)!==entry.targetDigest)return 'conflict' as const;
  return current()?'ready' as const:'stale' as const;
}
function valid(value:unknown,entryId:string) {
  const result=pendingOnlineReceiptSchema.safeParse(value);
  return result.success && result.data.entryId===entryId ? result.data : null;
}

async function read(scope:UploadScope,current:()=>boolean):Promise<Result> {
  const slot=await receiptUploadSlot(scope,current);
  if(slot.status!=='current')return slot;
  if(!slot.value.draft)return {status:'empty'};
  if(!slot.value.revision)return {status:'unavailable'};
  const entry=valid(slot.value.draft.entry,scope.entryId);
  return entry?{status:'available',value:{scope,revision:slot.value.revision,entry}}:{status:'unavailable'};
}
export async function readOnlineReceipt(identity:UploadIdentity,current:()=>boolean):Promise<Result>{
  const epoch=await capturePaymentDraftEpoch(identity.accountId,current);
  if(epoch.status!=='current')return epoch;
  return read({...identity,accountEpoch:epoch.value},current);
}

/** One explicit prepared image per exact editor slot. Never overwrite a
 * competing attempt, including another tab opening an older draft. */
export async function startOnlineReceipt(identity:UploadIdentity,editor:ReceiptEditor,trip:Trip,draftId:string,prepared:Blob,current:()=>boolean,capture?:PendingOnlineReceipt['capture']):Promise<Result>{
  if(identity.tripId!==trip.id||identity.entryId!==editor.id||editor.draftId!==undefined&&editor.draftId!==draftId||!current())return {status:'stale'};
  const epoch=await capturePaymentDraftEpoch(identity.accountId,current);
  if(epoch.status!=='current')return epoch;
  const scope={...identity,accountEpoch:epoch.value};
  const slot=await receiptUploadSlot(scope,current);
  if(slot.status!=='current')return slot;
  if(slot.value.draft)return read(scope,current);
  // For a new receipt the chosen target must be vacant. If the editor
  // references a draft already, require that same authorised row to exist.
  if(trip.drafts.some(row=>row.id===draftId)!==(editor.draftId===draftId))return {status:'stale'};
  const target={entryId:editor.id,draftId,expenseId:editor.expenseId,priorReceiptId:editor.receiptId};
  const targetDigest=await onlineReceiptTargetDigest(trip,target);
  if(!targetDigest)return {status:'stale'};
  const entry=valid({version:1,...target,targetDigest,
    basisDigest:await onlineReceiptBasis(editor),attempt:`${Date.now()}.${crypto.randomUUID()}`,photo:prepared,capture},editor.id);
  if(!entry||!current())return {status:'unavailable'};
  const stored=await receiptUploadSlot(scope,current,{expected:slot.value.revision,entry});
  if(stored.status!=='current')return stored;
  return {status:'ready',value:{scope,revision:stored.value.revision!,entry}};
}

/** Chooser metadata only; no images or financial values in a listing. */
export async function listOnlineReceiptUploads(identity:Omit<UploadIdentity,'entryId'>,afterEntryId:string|null,current:()=>boolean){
  const epoch=await capturePaymentDraftEpoch(identity.accountId,current);
  if(epoch.status!=='current')return epoch;
  return listReceiptUploadDrafts({...identity,accountEpoch:epoch.value},afterEntryId,current,(value,id)=>!!valid(value,id));
}

export async function uploadPreparedOnlineReceipt(owned:OwnedOnlineReceipt,current:()=>boolean,fetcher:typeof fetch=fetch,signal?:AbortSignal):Promise<Result>{
  const {scope,entry,revision}=owned;
  if(!current()||signal?.aborted)return {status:'stale'};
  // Before sending even an idempotent request, re-read the exact owned slot
  // and epoch. No stale tab can upload another user's prepared capture.
  const fresh=await read(scope,current);
  if(fresh.status!=='available'||fresh.value.revision!==revision||fresh.value.entry.attempt!==entry.attempt)return {status:'stale'};
  const prepared=fresh.value.entry;
  if(prepared.uploadedReceiptId)return {status:'ready',value:fresh.value};
  if(Number(prepared.attempt.split('.')[0])+replayWindow<=Date.now())throw Error('This receipt upload reference has expired. Review the pending expense before continuing.');
  const response=await fetcher('/api/receipt?tripId='+encodeURIComponent(scope.tripId),{
    method:'PUT',headers:{'Content-Type':prepared.photo.type,'X-TripTab-Account':scope.accountId,'X-TripTab-Receipt-Attempt':prepared.attempt},body:prepared.photo,signal,
  });
  if(response.status===405)throw Error('Receipt sync needs a newer server. Your pending expense is still on this device.');
  const result=await response.json() as {receiptId?:unknown;error?:string};
  const id=receiptId.safeParse(result.receiptId);
  if(!response.ok||!id.success)throw Error(result.error||'Unable to store the receipt image.');
  if(!current()||signal?.aborted)return {status:'stale'};
  const next={...prepared,uploadedReceiptId:id.data};
  const written=await receiptUploadSlot(scope,current,{expected:revision,entry:next});
  if(written.status!=='current')return written;
  return {status:'ready',value:{scope,revision:written.value.revision!,entry:next}};
}

/** A confirmed fresh authorised ledger must contain the exact target, not
 * simply any expense using the photo, before its local bytes can be cleared. */
export function onlineReceiptLinked(entry:PendingOnlineReceipt,trip:Trip){
  const receipt=entry.uploadedReceiptId;
  if(!receipt)return false;
  return trip.drafts.some(row=>row.id===entry.draftId&&row.receiptId===receipt&&row.expenseId===entry.expenseId)
    || trip.expenses.some(row=>row.receiptId===receipt&&row.sourceDraftId===entry.draftId&&(!entry.expenseId||row.id===entry.expenseId));
}
export async function clearOnlineReceipt(owned:OwnedOnlineReceipt,current:()=>boolean,confirmation:{discard:true}|{ledger:Trip}){
  const fresh=await read(owned.scope,current);
  if(fresh.status!=='available'||fresh.value.revision!==owned.revision||fresh.value.entry.attempt!==owned.entry.attempt)return {status:'stale'} as const;
  if('ledger' in confirmation&&(confirmation.ledger.id!==owned.scope.tripId||!onlineReceiptLinked(fresh.value.entry,confirmation.ledger)))return {status:'stale'} as const;
  // Explicit discard or a matching acknowledged ledger only. No server
  // deletion here; server orphan retention remains governed by its own policy.
  return receiptUploadSlot(owned.scope,current,{expected:owned.revision,entry:null});
}
