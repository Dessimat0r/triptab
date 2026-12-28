// Read-only rehearsal. This module has no server route or database writer.
// The caller supplies one authorised, consistent snapshot, its active
// allocation pointer and current membership links. Never take these from a client.
import { namedCandidateShares } from './allocation-candidate';
import { readAllocationRevision, type AllocationRevisionPointer } from './allocation-revision';
import { canonicalJson, sha256Hex } from './data-utils';
import { balances, expenseShares, expenseTotal, financialValue, total, type Trip } from './model';

type Link = { memberId: string; accountId: string };
type Decision = Link & { fingerprint: string; approvedAt: number };
type Evidence = { trip: Trip; tripRevision: number; pointer: AllocationRevisionPointer; content: string; links: Link[] };

export async function rehearseNamedCorrection(evidence: Evidence, decisions: Decision[], now: number) {
  const { trip, tripRevision, pointer, content, links } = structuredClone(evidence);
  const votes = structuredClone(decisions);
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(tripRevision) || tripRevision < 0)
    throw Error('Invalid review context.');
  const read = await readAllocationRevision(pointer, content);
  if (read.status !== 'recorded' || pointer.tripId !== trip.id || read.record.provenance.origin !== 'save'
    || read.record.provenance.sourceTripRevision > tripRevision) throw Error('An accepted allocation is required.');
  const saved = read.record;
  const matching = trip.expenses.filter(row => row.id === pointer.expenseId);
  if (matching.length !== 1) throw Error('Expected one saved expense.');
  const [entry] = matching;
  const previous = expenseShares(entry, trip.members, trip.currency);
  const inputs = JSON.stringify({ ...financialValue(entry), rule: entry.adjustmentAllocation ?? null,
    memberWeights: entry.memberWeights, fx: entry.fx });
  const shares = new Map(saved.shares.map(row => [row.memberId, row.amount]));
  if (saved.entryCurrency !== entry.currency || saved.settlementCurrency !== trip.currency || saved.payer !== entry.payer
    || saved.rule !== (entry.adjustmentAllocation ?? null) || saved.entryTotal !== total(entry)
    || saved.settlementTotal !== expenseTotal(entry, trip.currency) || saved.replay.inputJson !== inputs
    || shares.size !== trip.members.length || trip.members.some((member, i) => previous[i] !== shares.get(member.id)))
    throw Error('Reconcile the saved allocation before review.');

  const candidate = await namedCandidateShares(entry, trip.members, trip.currency);
  const before = balances(trip);
  const rows = trip.members.map(({ id }, i) => {
    const delta = previous[i] - candidate[i];
    const after = before[i] + delta;
    if (![delta, after].every(Number.isSafeInteger)) throw Error('Balance outside the safe range.');
    return { memberId: id, previous: previous[i], proposed: candidate[i], before: before[i], after, delta };
  });
  if (rows.reduce((sum, row) => sum + BigInt(row.delta), BigInt(0))) throw Error('Unbalanced correction.');
  const changed = rows.filter(row => row.delta !== 0);
  const voters = changed.map(({ memberId }) => {
    const accounts = links.filter(link => link.memberId === memberId);
    if (accounts.length !== 1 || !accounts[0].accountId.trim()
      || links.filter(link => link.accountId === accounts[0].accountId).length !== 1
      || trip.members.find(member => member.id === memberId)?.retired) return null;
    return { memberId, accountId: accounts[0].accountId };
  });
  const proposal = {
    tripId: trip.id, tripRevision, pointer, currency: trip.currency, total: saved.settlementTotal,
    previousRule: saved.rule, candidate: 'named-single-rounding-rehearsal-v1', rows,
    paymentCount: trip.payments.length, paymentDigest: await sha256Hex(canonicalJson(trip.payments)),
    wasSettled: before.every(value => !value),
  };
  const fingerprint = await sha256Hex(canonicalJson({ proposal, voters }));
  // Match the existing 24-hour expiry. Decisions represent trusted server
  // records only. The result cannot grant write authority or reopen a debt.
  const missing = changed.filter((_, i) => {
    const voter = voters[i];
    return !voter || !votes.some(vote => vote.memberId === voter.memberId && vote.accountId === voter.accountId
      && vote.fingerprint === fingerprint && Number.isSafeInteger(vote.approvedAt) && vote.approvedAt >= 0
      && vote.approvedAt <= now && vote.approvedAt > now - 86400000);
  }).map(row => row.memberId);
  return { ...proposal, fingerprint, missing, defaultAction: 'keep' as const,
    consent: !changed.length ? 'unchanged' : voters.includes(null) ? 'blocked' : missing.length ? 'waiting' : 'unanimous' };
}
