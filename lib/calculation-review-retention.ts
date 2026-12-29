/** Review fields are a short-lived proposal, never a second financial history. */
export async function expireCalculationReviews(database: D1Database, now = Date.now()) {
  const cutoff = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  // Bound each maintenance invocation, use the partial pending-payload index,
  // and perform selection + erasure in one statement so a fresh vote cannot be
  // erased by a stale read. The revision/delete triggers cover normal writes;
  // the orphan/stale check also repairs any pre-existing inconsistent rows.
  const result = await database.prepare(`UPDATE calculation_approvals SET review_data = NULL
    WHERE rowid IN (SELECT a.rowid FROM calculation_approvals a INDEXED BY calculation_reviews_expiry_idx
      WHERE a.review_data IS NOT NULL AND (a.approved_at <= ? OR NOT EXISTS (
        SELECT 1 FROM trips t WHERE t.id = a.trip_id AND t.revision = a.trip_revision))
      ORDER BY a.approved_at, a.rowid LIMIT 100)`).bind(cutoff).run();
  return result.meta.changes;
}
