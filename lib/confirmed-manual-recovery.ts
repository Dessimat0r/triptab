import { equalSavedValue } from './client-ledger';
import { expenseSchema, stampCalculationRules, type Trip } from './model';
import type { ReceiptEditor } from './receipt-processing';
import type { UnsavedEntry, UnsavedEntryOwnership } from './unsaved-entry';

type CleanupRecovery = {
  owner: UnsavedEntryOwnership; writer:string; version:number; latestValue?:string;
  checkpoint?:string; timer?:ReturnType<typeof setTimeout>;
};
type ClearRecovery = (owner:UnsavedEntryOwnership,token:string|undefined,publication:{editor:string;version:number})=>Promise<void>;

/** Give the exact confirmed local write a bounded opportunity to settle
 * before closing. The owner is mutable during a queued transaction, so pin
 * its generation and publication by value. Never clear a newer edit. */
export async function settleConfirmedManualRecovery(recovery:CleanupRecovery,submittedValue:string|undefined,clear:ClearRecovery) {
  if(recovery.latestValue!==submittedValue)return;
  const owner={...recovery.owner},token=recovery.checkpoint;
  const publication={editor:recovery.writer,version:recovery.version};
  clearTimeout(recovery.timer);
  recovery.version++;
  const cleanup=clear(owner,token,publication);
  let timer:ReturnType<typeof setTimeout>|undefined;
  try { await Promise.race([cleanup,new Promise<void>(resolve=>{timer=setTimeout(resolve,750);})]); }
  finally {clearTimeout(timer);}
}

/** A device may have closed after the server committed but before local
 * cleanup. Match the exact modern manual record to its stable saved ID and
 * every accepted expense value; never clear based on a similar payment,
 * amount, title, or ID alone. No ledger mutation or historical calculation. */
export function manualRecoveryAcknowledged(record:UnsavedEntry<ReceiptEditor>,trip:Trip,accountId:string):boolean {
  if(record.ownership.accountId!==accountId||record.ownership.tripId!==trip.id||record.ownership.entryId!==record.entry.id||!record.publication
    ||!record.ownership.revision||record.ownership.revision.startsWith('legacy:')
    ||Object.keys(record.amountDrafts??{}).length||record.adjustmentForm!==undefined)return false;
  const entry=record.entry;
  if(entry.receiptId||entry.receiptScan||entry.draftId||entry.expenseId||entry.sourceDraftId)return false;
  const matches=trip.expenses.filter(expense=>expense.id===entry.id);
  if(matches.length!==1||matches[0].receiptId||matches[0].sourceDraftId)return false;
  const parsed=expenseSchema.safeParse(entry);
  if(!parsed.success)return false;
  try {
    const expected=stampCalculationRules(parsed.data,trip.members,trip.currency);
    expected.languageViewId=entry.languageViewId||entry.id;
    return equalSavedValue(expected,matches[0]);
  } catch {return false;}
}
