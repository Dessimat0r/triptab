import { sqliteTable, text, integer, uniqueIndex, index, check, primaryKey } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

// Keep the original table so existing migration history remains intact.
export const ledgers = sqliteTable('ledgers', {
  owner: text('owner').primaryKey(), revision: integer('revision').notNull().default(0), data: text('data').notNull(),
});

export const profiles = sqliteTable('profiles', {
  deletedAt: text('deleted_at').notNull().default(''), uiLanguage: text('ui_language').notNull().default('en'),
  id: text('id').primaryKey(), email: text('email').notNull(), displayName: text('display_name').notNull(), createdAt: text('created_at').notNull(),
});

export const receiptOfferRules = sqliteTable('receipt_offer_rules', {
  userId: text('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  key: text('rule_key').notNull(),
  data: text('data').notNull(),
}, table => [primaryKey({ columns: [table.userId, table.key] })]);

export const authCredentials = sqliteTable('auth_credentials', {
  userId: text('user_id').primaryKey().references(() => profiles.id, { onDelete: 'cascade' }),
  email: text('email').notNull(),
  passwordHash: text('password_hash').notNull(),
  passwordSalt: text('password_salt').notNull(),
  iterations: integer('iterations').notNull(),
  createdAt: text('created_at').notNull(),
  // Null until the holder opens a link sent to this exact address. An
  // unverified address does not permanently reserve the email (see S-06).
  emailVerifiedAt: text('email_verified_at'),
  // Package 1.8: set only when the holder opened a link TripTab emailed to this
  // exact address (confirmation or password reset). email_verified_at can also
  // come from a provider's claim, so it never proves mailbox ownership alone.
  mailboxVerifiedAt: text('mailbox_verified_at'),
}, table => [uniqueIndex('auth_credentials_email_idx').on(table.email)]);

// One-use email links. Only a hash is stored; the raw token exists only in the
// message sent to `email`, which must still match the credential when used.
export const authEmailTokens = sqliteTable('auth_email_tokens', {
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  purpose: text('purpose', { enum: ['verify', 'reset'] }).notNull(),
  email: text('email').notNull(),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
}, table => [
  index('auth_email_tokens_user_idx').on(table.userId, table.purpose),
  index('auth_email_tokens_expiry_idx').on(table.expiresAt),
  check('auth_email_tokens_purpose_check', sql`${table.purpose} IN ('verify','reset')`),
]);

export const authSessions = sqliteTable('auth_sessions', {
  sessionId: text('session_id').notNull().default(''), userAgent: text('user_agent').notNull().default(''),
  tokenHash: text('token_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  expiresAt: text('expires_at').notNull(),
  createdAt: text('created_at').notNull(),
}, table => [
  uniqueIndex('auth_sessions_id_idx').on(table.sessionId).where(sql`${table.sessionId} <> ''`),
  index('auth_sessions_user_idx').on(table.userId),
  index('auth_sessions_expiry_idx').on(table.expiresAt),
]);

export const authLinks = sqliteTable('auth_links', {
  oaiUserId: text('oai_user_id').primaryKey(),
  userId: text('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  createdAt: text('created_at').notNull(),
}, table => [index('auth_links_user_idx').on(table.userId)]);

// Plan-usage credentials are AES-GCM encrypted with per-account associated data.
// They are distinct from the dispatch-owned ChatGPT identity/MCP connection.
export const chatgptPlanConnections = sqliteTable('chatgpt_plan_connections', {
  userId: text('user_id').primaryKey().references(() => profiles.id, { onDelete: 'cascade' }),
  credentials: text('credentials').notNull(), version: integer('version').notNull().default(1),
  refreshUntil: integer('refresh_until').notNull().default(0),
});
export const chatgptPlanTransactions = sqliteTable('chatgpt_plan_transactions', {
  stateHash: text('state_hash').primaryKey(),
  userId: text('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  transactionData: text('transaction_data').notNull(), expiresAt: integer('expires_at').notNull(),
}, table => [index('chatgpt_plan_transactions_user_idx').on(table.userId), index('chatgpt_plan_transactions_expiry_idx').on(table.expiresAt)]);
export const receiptAISettings = sqliteTable('receipt_ai_settings', {
  id: text('id').primaryKey().default('shared'),
  userId: text('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  apiKeyEncrypted: text('api_key_encrypted'), provider: text('provider', { enum: ['api', 'siwc'] }).notNull().default('api'),
  version: integer('version').notNull().default(1),
}, table => [check('receipt_ai_settings_id_check', sql`${table.id} = 'shared'`),
  check('receipt_ai_settings_provider_check', sql`${table.provider} IN ('api','siwc')`)]);

export const authRateLimits = sqliteTable('auth_rate_limits', {
  keyHash: text('key_hash').primaryKey(),
  windowStart: integer('window_start').notNull(),
  attempts: integer('attempts').notNull(),
});

export const trips = sqliteTable('trips', {
  id: text('id').primaryKey(), owner: text('owner').notNull(), data: text('data').notNull(),
  receiptLinkVersion: integer('receipt_link_version').notNull().default(0),
  // F-16 (migration 0014): advanced by triggers on data, owner and membership changes.
  revision: integer('revision').notNull().default(0),
}, table => [index('trips_owner_idx').on(table.owner)]);

export const memberships = sqliteTable('memberships', {
  tripId: text('trip_id').notNull().references(() => trips.id, { onDelete: 'cascade' }),
  userId: text('user_id').notNull(), memberId: text('member_id').notNull(),
}, table => [
  uniqueIndex('memberships_trip_user_idx').on(table.tripId, table.userId),
  uniqueIndex('memberships_trip_member_idx').on(table.tripId, table.memberId),
  index('memberships_user_idx').on(table.userId),
]);

// Archiving is personal: it hides a holiday from one account's open list (and
// its 50-holiday limit) without changing what other travellers see.
export const tripArchives = sqliteTable('trip_archives', {
  userId: text('user_id').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  tripId: text('trip_id').notNull().references(() => trips.id, { onDelete: 'cascade' }),
  archivedAt: text('archived_at').notNull(),
}, table => [primaryKey({ columns: [table.userId, table.tripId] }), index('trip_archives_trip_idx').on(table.tripId)]);

export const invites = sqliteTable('invites', {
  tokenHash: text('token_hash').primaryKey(),
  auditId: text('audit_id').notNull().default(''),
  tripId: text('trip_id').notNull().references(() => trips.id, { onDelete: 'cascade' }),
  memberId: text('member_id').notNull(), email: text('email'), expiresAt: text('expires_at').notNull(), usedBy: text('used_by'), createdBy: text('created_by').notNull(),
});

// Personal views do not belong to the shared holiday ledger.
export const tripLanguagePreferences = sqliteTable('trip_language_preferences', {
  userId:text('user_id').notNull().references(()=>profiles.id,{onDelete:'cascade'}),
  tripId:text('trip_id').notNull().references(()=>trips.id,{onDelete:'cascade'}),
  data:text('data').notNull(), revision:integer('revision').notNull().default(1),
}, table=>[primaryKey({columns:[table.userId,table.tripId]}),index('trip_language_preferences_trip_idx').on(table.tripId)]);

export const receipts = sqliteTable('receipts', {
  id: text('id').primaryKey(), owner: text('owner').notNull(),
  tripId: text('trip_id').notNull().references(() => trips.id, { onDelete: 'cascade' }),
  // Empty dates on historical uploads mean "unknown", not a fabricated age.
  createdAt: text('created_at').notNull().default(''),
  state: text('state', { enum: ['pending', 'active', 'deleting'] }).notNull().default('active'),
  contentType: text('content_type').notNull().default(''),
  sizeBytes: integer('size_bytes').notNull().default(0),
  sha256: text('sha256').notNull().default(''),
  // Migration grants unknown-age historical images a fresh cleanup grace.
  legacyCleanupAfter: text('legacy_cleanup_after').notNull().default(''),
}, table => [
  index('receipts_trip_idx').on(table.tripId),
  index('receipts_owner_idx').on(table.owner),
  index('receipts_cleanup_idx').on(table.state, table.createdAt),
  index('receipts_legacy_cleanup_idx').on(table.state, table.legacyCleanupAfter),
]);

// Bounded replay record: receipt or trip cleanup must not make an old key reusable.
export const receiptUploadAttempts = sqliteTable('receipt_upload_attempts', {
  owner: text('owner').notNull().references(() => profiles.id, { onDelete: 'cascade' }),
  attemptKey: text('attempt_key').notNull(),
  receiptId: text('receipt_id').notNull(),
  tripId: text('trip_id').notNull(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  expiresAt: integer('expires_at').notNull(),
}, table => [
  primaryKey({ columns: [table.owner, table.attemptKey] }),
  index('receipt_upload_attempts_expiry_idx').on(table.expiresAt),
]);

// Image objects whose holiday was deleted. The row outlives the receipt record
// so R2 deletion can be retried; it is removed only after a later successful pass.
export const receiptObjectPurges = sqliteTable('receipt_object_purges', {
  receiptId: text('receipt_id').primaryKey(), owner: text('owner').notNull(), createdAt: text('created_at').notNull(),
}, table => [index('receipt_object_purges_created_idx').on(table.createdAt)]);

export const syncState = sqliteTable('sync_state', {
  id: integer('id').primaryKey(), revision: integer('revision').notNull().default(0), lastWrite: text('last_write').notNull().default(''),
});

// History deliberately has no cascading trip/account foreign keys: deleting a
// live record must never silently erase the record of who changed it.
export const activityEvents = sqliteTable('activity_events', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  id: text('id').notNull(), tripId: text('trip_id').notNull(),
  actorId: text('actor_id').notNull(), actorName: text('actor_name').notNull(),
  createdAt: text('created_at').notNull(),
  entityType: text('entity_type', { enum: ['trip', 'member', 'expense', 'payment', 'draft', 'invite', 'receipt'] }).notNull(),
  entityId: text('entity_id').notNull(),
  action: text('action', { enum: ['create', 'update', 'delete'] }).notNull(),
  before: text('before_data'), after: text('after_data'),
  revision: integer('revision').notNull(),
  source: text('source', { enum: ['web', 'chatgpt', 'system'] }).notNull(),
}, table => [
  uniqueIndex('activity_events_id_idx').on(table.id),
  index('activity_events_trip_sequence_idx').on(table.tripId, table.sequence),
  index('activity_events_trip_entity_idx').on(table.tripId, table.entityType, table.entityId, table.sequence),
  index('activity_events_draft_before_expense_idx').on(table.tripId, sql`json_extract(before_data, '$.expenseId')`, table.entityId).where(sql`entity_type = 'draft'`),
  index('activity_events_draft_after_expense_idx').on(table.tripId, sql`json_extract(after_data, '$.expenseId')`, table.entityId).where(sql`entity_type = 'draft'`),
  index('activity_events_expense_before_source_draft_idx').on(table.tripId, sql`json_extract(before_data, '$.sourceDraftId')`, table.entityId).where(sql`entity_type = 'expense'`),
  index('activity_events_expense_after_source_draft_idx').on(table.tripId, sql`json_extract(after_data, '$.sourceDraftId')`, table.entityId).where(sql`entity_type = 'expense'`),
]);

// Rebuilt transactionally from each accepted trip snapshot. Scoped history
// reads metadata indexes rather than parsing the live ledger on every page.
export const currentReceiptLinks = sqliteTable('current_receipt_links', {
  tripId: text('trip_id').notNull().references(() => trips.id, { onDelete: 'cascade' }),
  entityType: text('entity_type', { enum: ['expense', 'draft'] }).notNull(),
  entityId: text('entity_id').notNull(), expenseId: text('expense_id'),
  sourceDraftId: text('source_draft_id'), receiptId: text('receipt_id'),
  hasExpenseLink: integer('has_expense_link').notNull().default(0),
}, table => [
  uniqueIndex('current_receipt_links_entity_idx').on(table.tripId, table.entityType, table.entityId),
  index('current_receipt_links_expense_idx').on(table.tripId, table.entityType, table.expenseId, table.entityId),
  index('current_receipt_links_source_idx').on(table.tripId, table.entityType, table.sourceDraftId, table.entityId),
  index('current_receipt_links_receipt_idx').on(table.tripId, table.entityType, table.receiptId, table.entityId),
]);

// Indexed historical link facts are append-only alongside their source event.
export const receiptHistoryLinks = sqliteTable('receipt_history_links', {
  tripId: text('trip_id').notNull(), entityType: text('entity_type', { enum: ['expense', 'draft'] }).notNull(),
  entityId: text('entity_id').notNull(), sequence: integer('sequence').notNull(),
  snapshotOrder: integer('snapshot_order').notNull(), expenseId: text('expense_id'),
  sourceDraftId: text('source_draft_id'), receiptId: text('receipt_id'),
  hasExpenseLink: integer('has_expense_link').notNull().default(0),
}, table => [
  uniqueIndex('receipt_history_links_snapshot_idx').on(table.sequence, table.snapshotOrder),
  index('receipt_history_links_entity_idx').on(table.tripId, table.entityType, table.entityId, table.sequence),
  index('receipt_history_links_expense_idx').on(table.tripId, table.entityType, table.expenseId, table.entityId),
  index('receipt_history_links_source_idx').on(table.tripId, table.entityType, table.sourceDraftId, table.entityId),
  index('receipt_history_links_receipt_idx').on(table.tripId, table.entityType, table.receiptId, table.entityId),
]);

// Immutable identity lookup survives deletion of every live receipt container.
export const receiptMessages = sqliteTable('receipt_messages', {
  tripId: text('trip_id').notNull(), messageId: text('message_id').notNull(), messageData: text('message_data').notNull(),
}, table => [uniqueIndex('receipt_messages_trip_message_idx').on(table.tripId, table.messageId)]);

// Account changes stay private; operational cleanup cannot erase their history.
export const accountActivityEvents = sqliteTable('account_activity_events', {
  sequence: integer('sequence').primaryKey({ autoIncrement: true }),
  id: text('id').notNull(), userId: text('user_id').notNull(),
  actorName: text('actor_name').notNull(), createdAt: text('created_at').notNull(),
  entityType: text('entity_type', { enum: ['profile', 'password', 'session', 'chatgpt', 'notifications', 'language', 'email', 'trip'] }).notNull(),
  entityId: text('entity_id').notNull(), action: text('action', { enum: ['create', 'update', 'delete'] }).notNull(),
  before: text('before_data'), after: text('after_data'),
  source: text('source', { enum: ['web', 'chatgpt', 'system'] }).notNull(),
}, table => [
  uniqueIndex('account_activity_events_id_idx').on(table.id),
  index('account_activity_events_user_sequence_idx').on(table.userId, table.sequence),
]);

export const notifications = sqliteTable('notifications', {
  id: text('id').primaryKey(), userId: text('user_id').notNull(), title: text('title').notNull(), body: text('body').notNull(), url: text('url').notNull().default('/'), createdAt: text('created_at').notNull(),
}, table => [index('notifications_user_created_idx').on(table.userId, table.createdAt)]);

export const pushSubscriptions = sqliteTable('push_subscriptions', {
  endpoint: text('endpoint').primaryKey(), userId: text('user_id').notNull(), createdAt: text('created_at').notNull(),
  generation: text('generation').notNull().default(''),
}, table => [index('push_subscriptions_user_idx').on(table.userId)]);

export const notificationPreferences = sqliteTable('notification_preferences', {
  userId:text('user_id').primaryKey().references(()=>profiles.id,{onDelete:'cascade'}),
  scope:text('scope',{enum:['all','involved','none']}).notNull().default('all'),
  delivery:text('delivery',{enum:['immediate','daily','none']}).notNull().default('immediate'), reminders:integer('reminders').notNull().default(1),
}, table => [check('notification_preferences_scope_check',sql`${table.scope} IN ('all','involved','none')`),check('notification_preferences_delivery_check',sql`${table.delivery} IN ('immediate','daily','none')`),check('notification_preferences_reminders_check',sql`${table.reminders} IN (0,1)`)]);
export const notificationDigests = sqliteTable('notification_digests', {
  userId:text('user_id').notNull().references(()=>profiles.id,{onDelete:'cascade'}), tripId:text('trip_id').notNull().references(()=>trips.id,{onDelete:'cascade'}),
  updates:integer('updates').notNull().default(1),createdAt:text('created_at').notNull(),
},table=>[primaryKey({columns:[table.userId,table.tripId]})]);
export const settlementReminders = sqliteTable('settlement_reminders', {
  tripId:text('trip_id').notNull().references(()=>trips.id,{onDelete:'cascade'}),fromMember:text('from_member').notNull(),toMember:text('to_member').notNull(),sentAt:text('sent_at').notNull(),marker:text('marker').notNull(),
},table=>[primaryKey({columns:[table.tripId,table.fromMember,table.toMember]})]);
export const receiptRestoreHolds = sqliteTable('receipt_restore_holds', {
  receiptId:text('receipt_id').primaryKey().references(()=>receipts.id,{onDelete:'cascade'}),until:text('until').notNull(),
},table=>[index('receipt_restore_holds_until_idx').on(table.until)]);

// A fresh server UUID is allocated for each upload, never reused. No image bytes,
// account IDs or trip names are copied into the expiry/reconciliation tables.
export const receiptUploadLeases = sqliteTable('receipt_upload_leases', {
  receiptId: text('receipt_id').primaryKey().references(() => receipts.id, { onDelete: 'cascade' }),
  until: text('until').notNull(),
}, table => [index('receipt_upload_leases_due_idx').on(table.until, table.receiptId)]);

export const receiptUploadRetirements = sqliteTable('receipt_upload_retirements', {
  receiptId: text('receipt_id').primaryKey(),
  startSequence: integer('start_sequence').notNull(),
});

export const receiptInventory = sqliteTable('receipt_inventory', {
  id: integer('id').primaryKey(),
  cursor: text('cursor').notNull(),
  generation: integer('generation').notNull(),
});

// Kept independently of live trips, like activity history. Trip IDs cannot be reused.
export const allocationRevisionEvents = sqliteTable('allocation_revision_events', {
  tripId: text('trip_id').notNull(), expenseId: text('expense_id').notNull(),
  revision: integer('revision').notNull(), sha256: text('sha256'), content: text('content'),
}, table => [
  primaryKey({ columns: [table.tripId, table.expenseId, table.revision] }),
  check('allocation_revision_positive', sql`revision > 0`),
  check('allocation_revision_identity', sql`(sha256 IS NULL AND content IS NULL) OR
    (sha256 IS NOT NULL AND content IS NOT NULL AND length(sha256) = 64
      AND json_extract(content, '$.tripId') IS trip_id
      AND json_extract(content, '$.expenseId') IS expense_id
      AND json_extract(content, '$.revision') IS revision)`),
]);

export const calculationApprovals = sqliteTable('calculation_approvals', {
  tripId: text('trip_id').notNull(), tripRevision: integer('trip_revision').notNull(),
  expenseId: text('expense_id').notNull(), proposal: text('proposal').notNull(),
  memberId: text('member_id').notNull(), accountId: text('account_id').notNull(),
  approvedAt: text('approved_at').notNull(),
  reviewData: text('review_data'),
}, table => [primaryKey({ columns: [table.tripId, table.tripRevision, table.expenseId, table.proposal, table.memberId, table.accountId] }),
  index('calculation_reviews_expiry_idx').on(table.approvedAt).where(sql`review_data IS NOT NULL`)]);
