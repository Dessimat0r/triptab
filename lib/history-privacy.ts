/**
 * Activity member snapshots predate authoritative membership and may omit a
 * userId. Follow the account-deletion event for the same trip and member too.
 * Its actor ID is authenticated and the profile tombstone survives deletion.
 * SQL aliases are fixed, never taken from a request.
 */
export const deletedMemberHistory = `CASE WHEN e.entity_type='member' THEN (
  EXISTS (SELECT 1 FROM profiles p WHERE p.deleted_at<>''
    AND p.id IN (json_extract(NULLIF(e.before_data,''),'$.userId'), json_extract(NULLIF(e.after_data,''),'$.userId')))
  OR EXISTS (
    SELECT 1 FROM activity_events h JOIN profiles p ON p.id=h.actor_id
    WHERE h.trip_id=e.trip_id AND h.entity_type='member' AND h.entity_id=e.entity_id
      AND h.actor_name='Deleted traveller' AND p.deleted_at<>''
      AND json_extract(NULLIF(h.after_data,''),'$.retired')=1
  )
) ELSE 0 END`;

// Keep member IDs, dates, weights and attribution for reconciliation. This
// projection is shared by paged activity, exports and streamed downloads.
export function sharedSnapshot(column: 'before_data' | 'after_data') {
  return `CASE WHEN ${deletedMemberHistory}
    THEN json_remove(NULLIF(e.${column},''),'$.email','$.payTo','$.payToSource','$.payToEndorsement','$.userId')
    ELSE e.${column} END`;
}
