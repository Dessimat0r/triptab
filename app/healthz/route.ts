import { bucket, db } from '@/lib/store';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    // Compilation of this read-only query also detects missing migrations.
    await db().prepare(`SELECT r.state, r.created_at, r.legacy_cleanup_after, r.content_type, r.size_bytes, r.sha256,
      i.audit_id, p.generation, a.sequence, a.id, a.user_id, a.actor_name, a.created_at, a.entity_type,
      a.entity_id, a.action, a.before_data, a.after_data, a.source,
      e.sequence, m.message_data, t.receipt_link_version, t.revision,
      ai.id, ai.user_id, ai.provider, ai.api_key_encrypted, pc.credentials, pt.transaction_data, lp.user_id, lp.trip_id, lp.data, lp.revision
      ,ac.email_verified_at,ac.mailbox_verified_at,et.purpose,ta.archived_at,rh.until,os.session_id,os.user_agent,
      pr.deleted_at,pr.ui_language,np.scope,np.delivery,np.reminders,np.receipt_ready,nd.updates,sr.sent_at,rp.receipt_id,
      ro.operation_key,ro.status,ro.attempt_id,ro.lease_until,
      ro.request_json,ro.grant_kind,ro.grant_ref,ro.grant_expires_at,ro.provider,ro.provider_started_at,ro.auto_resumes
      ,ofr.user_id,ofr.rule_key,ofr.data,ul.receipt_id,ul.until,ur.receipt_id,ur.start_sequence
      FROM auth_credentials ac CROSS JOIN auth_email_tokens et CROSS JOIN trip_archives ta
      CROSS JOIN receipt_restore_holds rh CROSS JOIN auth_sessions os CROSS JOIN profiles pr
      CROSS JOIN notification_preferences np CROSS JOIN notification_digests nd
      CROSS JOIN settlement_reminders sr CROSS JOIN receipt_object_purges rp CROSS JOIN receipt_operations ro
      CROSS JOIN receipts r CROSS JOIN activity_events e CROSS JOIN trips t
      CROSS JOIN invites i CROSS JOIN push_subscriptions p
      CROSS JOIN account_activity_events a INDEXED BY account_activity_events_user_sequence_idx
      CROSS JOIN receipt_messages m INDEXED BY receipt_messages_trip_message_idx
      CROSS JOIN current_receipt_links l INDEXED BY current_receipt_links_entity_idx
      CROSS JOIN receipt_history_links h INDEXED BY receipt_history_links_snapshot_idx
      CROSS JOIN trip_language_preferences lp INDEXED BY trip_language_preferences_trip_idx
      CROSS JOIN receipt_offer_rules ofr
      CROSS JOIN receipt_upload_leases ul INDEXED BY receipt_upload_leases_due_idx
      CROSS JOIN receipt_upload_retirements ur
      CROSS JOIN receipt_ai_settings ai CROSS JOIN chatgpt_plan_connections pc
      CROSS JOIN chatgpt_plan_transactions pt INDEXED BY chatgpt_plan_transactions_user_idx LIMIT 0`).all();
    // 0022 is used for replay/cleanup; 0024 is used for affected-member
    // correction consent; 0025 adds its pending-payload retention boundary.
    // All three must be present before the live paths are ready.
    // This is read-only schema compilation, not allocation recording or activation.
    await db().prepare(`SELECT a.owner, a.attempt_key, a.receipt_id, a.trip_id, a.content_type,
      a.size_bytes, a.sha256, a.expires_at,
      c.trip_id, c.trip_revision, c.expense_id, c.proposal, c.member_id, c.account_id, c.approved_at, c.review_data
      FROM receipt_upload_attempts a INDEXED BY receipt_upload_attempts_expiry_idx
      CROSS JOIN calculation_approvals c LIMIT 0`).all();
    const receiptHistoryIndexes = ['account_activity_events_id_idx', 'account_activity_events_user_sequence_idx',
      'activity_events_trip_entity_idx', 'activity_events_draft_before_expense_idx',
      'activity_events_draft_after_expense_idx', 'activity_events_expense_before_source_draft_idx',
      'activity_events_expense_after_source_draft_idx', 'current_receipt_links_expense_idx',
      'current_receipt_links_source_idx', 'current_receipt_links_receipt_idx',
      'receipt_history_links_entity_idx', 'receipt_history_links_expense_idx',
      'receipt_history_links_source_idx', 'receipt_history_links_receipt_idx',
      // R07 (0017): the background runner's scan of interrupted readings.
      'receipt_operations_resume_idx', 'calculation_reviews_expiry_idx'];
    const indexes = await db().prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (${receiptHistoryIndexes.map(() => '?').join(',')})`)
      .bind(...receiptHistoryIndexes).all<{ name: string }>();
    if (indexes.results.length !== receiptHistoryIndexes.length) throw Error('Missing receipt history migration');
    const inventory = await db().prepare('SELECT 1 FROM receipt_inventory WHERE id=1 AND cursor IS NOT NULL AND generation>=0').all();
    if (!inventory.results.length) throw Error('Missing receipt inventory');
    const receiptLinkTriggers = ['receipt_upload_start', 'receipt_upload_finish', 'receipt_upload_retire', 'receipt_upload_no_reuse',
      'current_receipt_links_insert', 'current_receipt_links_update', 'current_receipt_links_delete',
      'receipt_history_links_insert', 'receipt_history_links_no_update', 'receipt_history_links_no_delete', 'receipt_history_links_no_replace',
      // F-16 (0014): per-trip revisions must be maintained for every writer.
      'trips_revision_update', 'memberships_revision_insert', 'memberships_revision_delete', 'memberships_revision_update', 'calculation_reviews_stale', 'calculation_reviews_delete'];
    const triggers = await db().prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (${receiptLinkTriggers.map(() => '?').join(',')})`)
      .bind(...receiptLinkTriggers).all<{ name: string }>();
    if (triggers.results.length !== receiptLinkTriggers.length) throw Error('Missing receipt link maintenance');
    // R11 (0015): the membership trigger ignores updates that change nothing.
    const membershipTrigger = await db().prepare(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'memberships_revision_update'`).all<{ sql: string }>();
    if (!membershipTrigger.results[0]?.sql.includes('OLD.member_id IS NOT NEW.member_id')) throw Error('Missing membership revision guard');
    const receiptMessageTriggers = ['activity_events_no_replace', 'account_activity_events_no_update',
      'account_activity_events_no_delete', 'account_activity_events_no_replace',
      'receipt_messages_from_activity', 'receipt_messages_no_update', 'receipt_messages_no_delete', 'receipt_messages_no_replace'];
    const messageTriggers = await db().prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name IN (${receiptMessageTriggers.map(() => '?').join(',')})`)
      .bind(...receiptMessageTriggers).all<{ name: string }>();
    if (messageTriggers.results.length !== receiptMessageTriggers.length) throw Error('Missing receipt message maintenance');
    const storage = bucket();
    if (typeof storage.get !== 'function' || typeof storage.put !== 'function' || typeof storage.delete !== 'function' || typeof storage.list !== 'function') throw Error('Missing receipt binding');
    return Response.json({ status: 'ready' }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
