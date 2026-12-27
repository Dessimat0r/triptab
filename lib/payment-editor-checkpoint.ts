import { createPaymentRecoveryDraft, type PaymentRestoration, type PaymentRecoveryFields } from './payment-recovery';
import { capturePaymentDraftEpoch, checkpointPaymentDraft, discardPaymentDraft, readPaymentDraft } from './payment-recovery-storage';
import type { Payment } from './model';

type Identity = { accountId: string; tripId: string; entryId: string };
type Scope = Identity & { accountEpoch: string | null };

/** One mounted editor owns only the revisions it wrote (or explicitly resumed).
 * In particular, opening a normal edit does not adopt an earlier draft. */
export function paymentEditorCheckpoint(identity: Identity, currency: string, isCurrent: () => boolean,
  original?: Payment, resumed?: { accountEpoch: string | null; revision: string }, source?: PaymentRestoration) {
  let scope: Scope | undefined = resumed && { ...identity, accountEpoch: resumed.accountEpoch };
  let owned = resumed?.revision ?? null;
  let expected = owned;
  let fenced = false;
  let queue = Promise.resolve<unknown>(undefined);

  const serial = (action: () => Promise<boolean>) => {
    const next = queue.then(action).catch(() => false);
    queue = next;
    return next;
  };

  async function initialize() {
    if (scope) return true;
    const epoch = await capturePaymentDraftEpoch(identity.accountId, isCurrent);
    if (epoch.status !== 'current') return false;
    const captured = { ...identity, accountEpoch: epoch.value };
    const slot = await readPaymentDraft(captured, isCurrent);
    if (slot.status !== 'current') return false;
    if (slot.value.draft) { fenced = true; return false; }
    scope = captured;
    expected = slot.value.revision;
    return true;
  }

  return {
    write(fields: PaymentRecoveryFields) {
      const snapshot = { ...fields };
      return serial(async () => {
        if (fenced || !isCurrent()) return false;
        const draft = await createPaymentRecoveryDraft(identity.entryId, currency, snapshot, original, source);
        if (!draft || !await initialize() || !scope) return false;
        const result = await checkpointPaymentDraft(scope, expected, draft, isCurrent);
        if (result.status !== 'current') {
          if (result.status === 'stale') fenced = true;
          return false;
        }
        expected = owned = result.value;
        return true;
      });
    },
    /** Call only on explicit discard or an exact confirmed server save. */
    clear() {
      return serial(async () => {
        if (!owned) return true; // Nothing belongs to this editor.
        if (!scope || !isCurrent()) return false;
        const result = await discardPaymentDraft(scope, owned, isCurrent);
        if (result.status !== 'current') return false;
        expected = result.value;
        owned = null;
        fenced = true;
        return true;
      });
    },
  };
}
