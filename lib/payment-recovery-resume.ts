import { financialFormatHeaders } from './financial-format';
import { tripSchema } from './model';
import { reviewRecoveredPayment, type PaymentRecoveryResume } from './payment-recovery';
import { readPaymentDraft } from './payment-recovery-storage';

const recoveryTrip = tripSchema.pick({ id: true, currency: true, members: true, payments: true });
type Scope = Parameters<typeof readPaymentDraft>[0];
type Result = PaymentRecoveryResume | { status: 'unavailable' };

type ResumeRequest = {
  scope: Scope;
  revision: string;
  /** Capture the authenticated app session and the selected account, trip and editor. */
  isCurrent: () => boolean;
  /** Most recent revision observed by this app session (may advance during the read). */
  minimumLedgerRevision: () => number;
  matchesLedgerRevision?: (revision: number) => boolean;
};

const notCurrent = { status: 'blocked', reason: 'not-current' } as const;
const unavailable = { status: 'unavailable' } as const;

/** Prepare a blank Review, never save or clear a draft. No cached ledger fallback. */
export async function preparePaymentDraftResume(
  request: ResumeRequest,
  deps: { fetchLedger?: typeof fetch; readDraft?: typeof readPaymentDraft } = {},
): Promise<Result> {
  const { revision, isCurrent, minimumLedgerRevision } = request;
  const scope = { ...request.scope };
  if (!scope.accountId || !scope.tripId || !scope.entryId || !revision.startsWith('generation:') || !isCurrent()) return notCurrent;
  try {
    const response = await (deps.fetchLedger ?? fetch)('/api/ledger', {
      method: 'GET', cache: 'no-store', headers: financialFormatHeaders(), redirect: 'error',
    });
    if (!isCurrent()) return notCurrent;
    if (response.status !== 200) return unavailable;
    if (response.headers.get('X-TripTab-Account') !== scope.accountId) return notCurrent;
    const body: unknown = await response.json();
    if (!isCurrent()) return notCurrent;
    const ledgerRevision = body && typeof body === 'object' && 'revision' in body ? body.revision : undefined;
    const revisionIsCurrent = () => isCurrent() && typeof ledgerRevision === 'number'
      && Number.isSafeInteger(ledgerRevision) && ledgerRevision >= 0 && ledgerRevision >= minimumLedgerRevision()
      && (request.matchesLedgerRevision?.(ledgerRevision) ?? true);
    if (!revisionIsCurrent()) return notCurrent;
    const data = body && typeof body === 'object' && 'data' in body ? body.data : undefined;
    const trips = data && typeof data === 'object' && 'trips' in data ? data.trips : undefined;
    if (!Array.isArray(trips)) return unavailable;
    const matches = trips.filter(trip => trip?.id === scope.tripId);
    if (matches.length !== 1) return notCurrent;
    const parsed = recoveryTrip.safeParse(matches[0]);
    if (!parsed.success) return unavailable;
    if (parsed.data.payments.filter(payment => payment.id === scope.entryId).length > 1) return unavailable;
    const readSelected = () => (deps.readDraft ?? readPaymentDraft)(scope, revisionIsCurrent);
    const first = await readSelected();
    if (first.status === 'unavailable') return unavailable;
    if (first.status !== 'current' || !first.value.draft || first.value.revision !== revision || !revisionIsCurrent()) return notCurrent;
    const reviewed = await reviewRecoveredPayment(first.value.draft, {
      trip: parsed.data, accountId: scope.accountId, expectedGeneration: revision, isCurrent: revisionIsCurrent,
    });
    if (reviewed.status !== 'fresh-entry') return reviewed;
    // Reopen the slot after the async original digest: a parallel checkpoint,
    // discard or explicit sign-out can have won while eligibility was checked.
    const latest = await readSelected();
    if (latest.status === 'unavailable') return unavailable;
    if (!revisionIsCurrent() || latest.status !== 'current' || !latest.value.draft || latest.value.revision !== revision) return notCurrent;
    return reviewed;
  } catch { return isCurrent() ? unavailable : notCurrent; }
}
