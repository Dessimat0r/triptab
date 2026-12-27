import { correctionReview } from './calculation-consent';
import { RequestError } from './request-body';
import type { Trip } from './model';
import type { requestWriteAuthorizationSql } from './auth';

type Auth = ReturnType<typeof requestWriteAuthorizationSql>;
type Link = { member_id: string; user_id: string };

// Only web writes carrying an explicit correction review can register a
// decision. Missing or unlinked travellers cannot be represented by the owner.
export async function approveCorrection(database: D1Database, before: Trip, after: Trip,
  entryId: string, revision: number, links: Link[], actor: string, auth?: Auth, reviewed?: string) {
  const { fingerprint, affected } = await correctionReview(before, after, entryId, revision);
  if (!affected.length) return;
  if (!auth || reviewed !== fingerprint) throw new RequestError('Review the current calculation before approving a balance change.', 412);
  const voters = affected.map(member => {
    const account = links.find(l => l.member_id === member)?.user_id;
    if (!account) throw new RequestError('Every affected traveller must join this trip and approve the correction. Balances are unchanged.', 412);
    return { member, account };
  });
  const voter = voters.find(v => v.account === actor);
  if (!voter || new Set(voters.map(v => v.account)).size !== voters.length) {
    throw new RequestError('Only an affected traveller can approve this correction for their own account.', 403);
  }
  const ids = [before.id, revision, entryId, fingerprint];
  const participants = JSON.stringify(voters);
  const linked = `EXISTS (SELECT 1 FROM trips WHERE id=? AND revision=?)
    AND NOT EXISTS (SELECT 1 FROM json_each(?) v WHERE NOT EXISTS (
      SELECT 1 FROM memberships m JOIN profiles p ON p.id=m.user_id AND p.deleted_at=''
      WHERE m.trip_id=? AND m.member_id=json_extract(v.value,'$.member') AND m.user_id=json_extract(v.value,'$.account')))`;
  const bindings = [before.id, revision, participants, before.id];
  const approved = `NOT EXISTS (SELECT 1 FROM json_each(?) v WHERE NOT EXISTS (
    SELECT 1 FROM calculation_approvals a WHERE a.trip_id=? AND a.trip_revision=? AND a.expense_id=? AND a.proposal=?
    AND a.member_id=json_extract(v.value,'$.member') AND a.account_id=json_extract(v.value,'$.account')
    AND a.approved_at > strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 day')))`;
  const [vote, check] = await database.batch([
    database.prepare(`INSERT INTO calculation_approvals
      (trip_id, trip_revision, expense_id, proposal, member_id, account_id, approved_at)
      SELECT ?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE ${linked} AND ${auth.condition}
      ON CONFLICT DO UPDATE SET approved_at=excluded.approved_at`)
      .bind(...ids, voter.member, actor, ...bindings, ...auth.bindings),
    database.prepare(`SELECT ${approved} AS ready`).bind(participants, ...ids),
  ]);
  if (!vote.meta.changes) throw new RequestError('The trip or sign-in changed. Review again.', 412);
  if (!(check.results[0] as { ready: number }).ready) {
    throw new RequestError('Your approval was recorded for 24 hours. Balances are unchanged. Each affected traveller must open this expense and approve the same FX review.', 412);
  }
  // Recheck the entire quorum inside the ledger compare-and-set transaction.
  return { condition: `(${linked}) AND (${approved})`, bindings: [...bindings, participants, ...ids] };
}
