import { PAYMENT_LOGOUT_ACCOUNT_HEADER } from './payment-logout-account';
import { capturePaymentDraftEpoch, clearSignedOutPaymentDrafts } from './payment-recovery-storage';

async function withinStorageBudget<T>(work: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<undefined>(resolve => {
        timer = setTimeout(() => { controller.abort(); resolve(undefined); }, 750);
      }),
      work(controller.signal),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

/** Arm one cleanup for this browser session. Neither opening the panel nor
 * an expired session authorises deleting recovery data. */
export async function preparePaymentDraftSignOut(accountId: string, isCurrent: () => boolean) {
  const epoch = await withinStorageBudget(signal =>
    capturePaymentDraftEpoch(accountId, () => !signal.aborted && isCurrent()));
  if (epoch?.status !== 'current' || !isCurrent()) return null;

  let used = false;
  return async (response: Pick<Response, 'ok' | 'headers'>) => {
    if (used) return;
    used = true;
    if (!response.ok || response.headers.get(PAYMENT_LOGOUT_ACCOUNT_HEADER) !== accountId || !isCurrent()) return;
    await withinStorageBudget(signal => clearSignedOutPaymentDrafts(accountId, epoch.value, signal));
  };
}
