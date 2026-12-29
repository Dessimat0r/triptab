# TripTab operations

This is an operator procedure, not a record of a production backup or restore. No scheduled backup, automated monitoring, restore drill, email delivery service or production gateway verification is introduced by this change. Complete and record those actions separately with access to the actual Sites resources.

## Release and migration records

**[F-05 release hold](f05-chatgpt.md)** — do not merge or publish this candidate. GitHub CI checks the mirror. Sites owns production source, environment and deployment. Treat a merge into `main` as a potential production release because the documented hourly publisher can pick it up. Verify its live configuration and all manual paths before approval.

Receipt releases additionally use the [receipt release and recognition evaluation runbook](receipt-release-runbook.md) and [71-point receipt review checklist](receipt-review-checklist.md). The public site's shared API reader and an external ChatGPT/Codex MCP client have separate acceptance gates. A deployed `/mcp` endpoint or successful local fixture does not prove that a fresh hosted conversation exposes its tools. Deterministic CI must not make paid model requests.

For each release, record the GitHub commit, Sites source commit/version, deployment ID, environment revision, release time in UTC, migration filenames and hashes, backup location and recovery bookmark. Keep the record outside application data so it remains available during an incident. Compare these commits before publishing to detect source drift.

1. Run `npm run install:ci`, `npm test`, `npx --no-install tsc --noEmit`, `npm run lint` and `npm run build` from a clean checkout.
2. Test new migrations against both an empty database and a copy of the previous schema/data. Check that financial totals, account ownership, memberships and receipt links survive.
3. Inspect the current production migration state through the authorized Sites deployment tooling. The Drizzle journal lists generated migrations; it does not prove they were applied to a particular database. Never replay an already-applied file. If an applied-migration record cannot be obtained, establish it before proceeding rather than guessing.
4. Take a recoverable D1/R2 backup before any production schema change. Record a D1 Time Travel bookmark when the hosting operator exposes that facility. When provider export/Time Travel access is unavailable, the verified manual recovery procedure below is an alternative; record the provider bookmark as unavailable, never substitute a D1 session bookmark. Pause writes and cleanup for a consistent database/object snapshot.
5. Publish through the Sites build/version/deploy workflow, allowing its migration lifecycle to manage the target database. Do not run local Wrangler commands against production as an additional migration path.
6. After the deployment succeeds, verify the approved release's essential journeys with test accounts: login, existing trip read, expense save, shared-trip access, receipt upload/retrieval and balances. Record the result and keep the previous Sites version available.

This application version requires the recorded migration sequence through `0024_calculation_approvals.sql` before it serves traffic. The readiness probe checks the live receipt replay and correction-consent schema from 0022 and 0024, including the receipt-attempt expiry index. It does not prove production migration history, enable financial recording, or complete acceptance.

- `0022_receipt_upload_attempts.sql` adds bounded durable upload replay records, so a lost response can be resolved even after image cleanup. The new table and expiry index must exist before receipt upload/replay/maintenance is ready.
- `0023_allocation_revision_events.sql` is additive and installs the immutable sidecar, triggers and latest-event view. Do not set `TRIPTAB_ALLOCATION_RECORDING_COMMIT` or `TRIPTAB_ALLOCATION_READ_CHECK` in production just because the schema exists. The [allocation rollout procedure](remediation/allocation-revision-reader.md) and [read-only reconciliation and isolated restore procedure](remediation/reconciliation-baseline.md) remain the gates. Preserve all sidecar records during rollback.
- `0024_calculation_approvals.sql` adds the affected-traveller consent table. Approval binds to the exact proposal and trip revision; every affected linked account must approve before a correction can commit. Nothing recalculates history on migration. Retain this table and its records when moving between compatible releases; never bypass the quorum or silently discard recorded liabilities.

Verify applied migration filenames and hashes with the hosting operator and rehearse against the fresh and preceding schemas. Do not activate a financial rule or run a production migration from this checklist alone.

 Migration `0021` (package 1.8) adds one nullable column, `auth_credentials.mailbox_verified_at`, with no backfill; `/healthz` reports unavailable until it is applied, and older code ignores it. A failing health check does not by itself order a release, so before releasing a candidate that requires `0021`, confirm that the hourly main deployment task publishes through the Sites release path that applies migrations before uploading the Worker (see step 5 above). This repository does not contain that task's configuration. Migration `0017` (R07) adds nullable job columns and a resume index to `receipt_operations` (the stored request's identifiers, the execution grant's kind, reference and expiry, the credential kind, and a bounded resume count); it changes no existing row, and rows written before it are never resumed. `/healthz` reports unavailable until it is applied. Rolling the code back past `0017` is schema-safe (older code ignores the columns), but readings cut off after a disconnect then wait for a person's retry again; see "Background receipt completion" below. Migration `0015` (R11) replaces `0014`'s membership UPDATE trigger with one that ignores updates that change nothing; it touches no data. Migration `0016` (R06/R07) adds `receipt_operations`, the durable claim each paid receipt reading takes before any provider call; it starts empty and holds only identifiers, status and timestamps (settled rows are removed after a week, an account's rows on account deletion). `/healthz` reports unavailable until both are applied. Rolling back the app code past them is safe for the schema: the old code ignores the table and the guarded trigger behaves like 0014's for real changes. See `docs/remediation/CORRECTIONS.md` for the release order. Migration `0014` (F-16) adds `trips.revision`, which starts at 0, plus triggers that advance it on any change to a trip's data or owner, or to its memberships, so every writer keeps it current. Saves from the app then conflict only with changes to the same trip. Older cached clients keep the whole-ledger save, which is unchanged. Take the D1 backup first. The migration leaves existing data unchanged: it adds one column and four triggers, with no backfill. `/healthz` reports unavailable until it is applied. Rolling back the app code is safe; the column and triggers can stay. Migration `0005` adds invitation/image audit metadata and browser-subscription generations; `0006` gives active historical images with unknown dates a fixed 24-hour cleanup grace without inventing an upload date. Migration `0007` backfills an immutable receipt-message lookup from historical and live conversations, then updates it atomically as new activity is recorded. Measure this one-time backfill on a production-sized copy before release; ordinary new questions use bounded indexed lookups. The registry trigger uses `iif` expressions tested with Wrangler’s statement splitter before native D1 application. Migration `0008` adds receipt-family entity/expression indexes; test index-build duration on that copy as well. Migration `0009` adds indexed current and historical receipt-link metadata, maintained atomically by trip/activity triggers, and a per-trip receipt-link version. Its one-time backfill extracts link IDs and leaves financial documents and immutable event snapshots unchanged. Measure that backfill and its additional write cost on the same production-sized copy. Scoped pages resolve bounded typed IDs through indexed reads instead of reparsing the whole current trip or historical receipt contents. A captured version guards discovery, candidates and snapshot fetch; concurrent changes retry at most three times before returning a refresh error. Conservative legacy photo matching requires an unlinked draft throughout its history and unambiguous ownership. Receipt-family compounds stay within D1’s five-SELECT limit; test with the actual Wrangler statement splitter and native Miniflare D1, including trigger rollback and interrupted reads. A local migration or a generated SQL journal does not establish production readiness. Apply the migrations through Sites' release path and retain its applied-migration evidence.

Migration `0018` (N05) adds one column, `notification_preferences.receipt_ready` (default 0, checked to 0 or 1). It is off for every existing and new account and a missing preferences row also means off; no existing row is rewritten. `/healthz` reports unavailable until it is applied. Rolling the code back past `0018` is schema-safe (older code ignores the column; the optional receipt-ready notice then simply does not exist).

Installations that applied the standalone `0007` receipt-message registry backport must still apply `0005` and `0006` by their explicit filenames through the recorded migration lifecycle. A timestamp-only migrator can skip these earlier entries; do not replay the already applied `0007` SQL.

Shared API receipt reading additionally requires `0010_receipt_ai_access.sql` for encrypted provider settings and access state. Keep the existing encryption secret stable across deployments. Receipt evidence and source provenance stored as optional ledger JSON fields do not require a relational backfill; never reconstruct historical printed totals or warnings from old financial rows. Confirm migration application from the actual release record instead of this document.

Redeploying a previous Sites version rolls back code, not necessarily D1 data or schema. Confirm that the previous code is compatible with the current schema before using it. A financial-data problem may require a data restore and reconciliation as well as a code rollback.

**Money format (R01).** Once any entry with discount or charge records (`scoped-adjustments`) exists, never redeploy a version older than the financial-format boundary (`lib/financial-format.ts`, format 2). Main `01be219` and earlier serve those entries to their own bundle, which settles them at gross prices (the BOGOF receipt suggests 6.75 instead of 3.75). A rollback target must be this release or later. The boundary also requires the deployment to switch all traffic at once: during a gradual or percentage rollout an old Worker could serve new records to an old bundle. The server accepts only the exact format it implements (a request declaring a newer one is refused as well), and the boundary covers `/api/ledger`, `/api/activity`, `/api/receipt/process`, archived-trip data, `/api/export`, `/api/receipt/audit`, `/api/import`, `/api/offline-expenses` and `/api/invite` (preview and writes). A browser tab running an older bundle sees the reload message on those actions until it reloads; entries it queued for offline sync stay on the device and sync after the reload.

Migration `0019_receipt_offer_rules.sql` adds an initially empty, account-owned offer library. Existing expenses keep their saved calculation rules. New grouped offers record a rule snapshot under financial format 3 (`receipt-offers`). Check the backup and applied-migration record before production rollout. Once an offer has been saved, a rollback bundle must also support format 3.

**Financial format 4.** This release adds the native-settlement-v2 receipt rule for new or financially changed entries in whole-unit settlement currencies. It rounds once using the persisted decimal exchange rate and allocates explicit adjustment shares in whole units. There is no database migration, backfill or change to recorded payments; descriptive edits preserve historically saved rules and weights. Once the first v2 record has been saved, any rollback must support format 4 and understand that rule. Deploy the compatible Worker, client bundle and offline capture assets together in one traffic switch, not a gradual rollout. Older open bundles get 426 and must reload; already queued entries remain on the device and sync idempotently with their saved rules, rather than being silently recalculated. New offline captures adopt v2 after the new capture assets load. Historical fractional balances remain visible and unrounded; their fractional transfers cannot be recorded as a payment. Review affected entries and recorded transfers before making any explicit correction.

**Financial format 5: opting in to exact FX rounding.** Nothing automatically updates an existing bill. For a supported foreign-currency expense, open its actions menu and choose **Review FX rounding**. Compare the existing and proposed settlement amounts and any change to transfers before applying. The calculation uses the saved bank charge or exchange rate; this action does not fetch a new rate or edit recorded payments. Review again if another person changes the bill while the preview is open. Qualification must show an unchanged legacy bill before opt-in, a confirmed correction, refusal of a stale preview, and a still-intact unrelated bill. Verify that an old open browser gets 426 and can still synchronise queued work after reload. Once a format 5 correction is saved, do not roll back to a Worker or browser bundle that cannot read it; a recovery restore has to retain the saved rule and all corresponding audit history.

## Audit release evidence

- **Identity:** Follow [L1 / F-05](f05-chatgpt.md) for authorised staging and dated gateway evidence. Keep both existing ChatGPT sign-ins working. A local fixture or GitHub CI cannot establish hosted identity provenance or continuity for the two accounts. Do not probe production ingress.
- **Reconciliation:** Package 2.3 requires a pinned, read-only baseline before backfill and zero unexplained per-entry, per-person differences before authoritative reads. Use the [acceptance matrix](audit/independent-review-2026-12-13/RELEASE_ACCEPTANCE_MATRIX.md) for the required surfaces and evidence. Net balances alone do not prove this.
- **Snapshot activation:** The [package 2.2 plan](audit/independent-review-2026-12-13/FINAL_REMEDIATION_PLAN.md) is a proposed sequence, not an operator switch available here. Before enabling snapshot-dependent writes, require compatible readers, a write fence for incompatible clients, a rehearsed restore and the baseline/reconciliation evidence above. A flag can be switched back off only before data depends on it. After that point, use a compatible application and roll forward; do not revert to readers or writers that ignore recorded allocations.
- **Restore:** Keep the exact candidate SHA and a dated, exercised D1 and R2 restoration record. Follow the [restore drill](#restore-drill-and-incident-recovery). A backup-tool test does not stand in for that rehearsal.

## Embedded preview release check

The Worker's current `frame-ancestors` policy allows `'self'`, `https://chatgpt.com`, `https://*.chatgpt.com`, `https://chatgpt-team.site` and `https://*.chatgpt-team.site`. The published child app's `*.chatgpt.site` address does not imply that this domain is also a parent frame; every ancestor origin must independently match the policy.

For the approved release, exercise the actual Sites preview and ChatGPT embed through their supported platform interface. Record the ancestor origins and sandbox configuration, effective CSP headers, successful hydration/interactions, and any browser framing violations. Standalone navigation and simulated local frames cannot establish hosted compatibility. If an ancestor is blocked, confirm its platform ownership and necessity before adding that specific origin; do not add a broad `*.chatgpt.site` wildcard based only on the app's address. This hosted check remains unperformed for the current changes.

## User data downloads

The account's **Download your data** panel provides account JSON, holiday JSON, a financial CSV and paginated history downloads. Private account history is available separately in JSON/CSV and never includes another account's events. This is a user download, not an operator backup or recovery mechanism.

Account JSON includes the caller's own profile and current trips they own or belong to; holiday JSON includes the selected authorized trip, item splits, drafts and receipt conversations. It contains shared financial records, not only entries created by the caller. JSON and history JSON/CSV omit structured contact emails linked to other accounts, including historical snapshots; the organiser can retain typed contacts for unlinked travellers; this does not scrub email-like text authored in names, notes or messages and does not alter live history. Optional receipt metadata describes attached receipt IDs and trip IDs; it does not contain image bytes, unreferenced stored images or R2 recovery material. Downloads exclude credentials, sessions, invitation secrets and provider account links.

Financial CSV contains posted expenses and payments, with transaction date/time/timezone retained as entered and money explicitly labelled in stored hundredths (`amountScale: 100` in JSON). History pages contain up to 50 events, may be smaller for large snapshots, and use UTC event/export timestamps. Use **Older history CSV** until no older page is offered to collect earlier shared history. Private account history offers independent **Older account history JSON** and **Older account history CSV** cursors, reset on account changes. Spreadsheet-dangerous text is prefixed with an apostrophe and CSV quoting preserves commas, quotes and multiline notes.

A shared history event whose snapshots exceed the page budget remains in the page with `snapshotOmitted: true`, `before: null`, `after: null` and an explicit `snapshotDownload` link; those nulls mean omitted evidence, not an absent original snapshot. CSV uses `snapshots_omitted` and `shared_entry_download` columns. The History view offers **Download full shared history entry**. `/api/activity-entry?tripId=…&eventId=…` streams privacy-filtered immutable JSON snapshots in bounded chunks, rechecking the current session, membership and redaction decision during the download, with a 64 MiB maximum per entry. This explicit shared-history download includes only the structured traveller contacts visible in History; it is separate from the contact-filtered account/holiday export. Normal exports retain the caller's own linked contact and, for the holiday organiser only, typed contacts for unlinked travellers; contacts linked to other accounts remain redacted. No source history is rewritten or silently skipped. New account-deletion audit entries omit the deleted traveller’s contact and payment destination fields in the before and after snapshots while preserving the stable member ID and authoritative account linkage. Older audit rows remain immutable and may contain these fields in restricted storage. The shared-history projection omits deleted members’ structured contact and payment fields, including older snapshots; see the approved policy below.

Exports check current owner/membership access. Leaving or losing access to a shared trip means its data cannot be downloaded subsequently; data already downloaded is outside TripTab's control. A size limit may require exporting holidays individually. Downloaded JSON/CSV does not include all database tables, all historical versions or receipt binaries, does not create a consistent D1/R2 restore point, and is not an operator restore point. A reviewed financial-copy import can create a new holiday; see [import scope and deployment requirements](audit/CLAUDE-CONTINUATION.md). Continue using the separate operator backup procedure below.

**Payment destinations and invitations (package 1.8).** Every change to a traveller's payment details is stamped by the server with who supplied them, under the name they had at the time (`payToSource` on the member, inside the trip JSON). Separately, `payToEndorsement` records the account that supplied or confirmed exactly those details; it counts only while that account is linked to the traveller and is reset when a different account is connected. Details saved before this release carry no stamp and are shown as "Added before TripTab recorded who sets payment details".

Who may change details:
* Any member may add details for a traveller without an account who has none.
* Once saved, only the organiser may replace or remove them.
* A linked traveller's details are theirs alone.
* Details a traveller's own account supplied or confirmed stay as they left them after leaving.

A joiner, or a newly connected account, keeps or removes inherited details after seeing every destination in full. Bank text containing hidden or direction-changing characters is kept as stored but is never shown in Settle up, copied, kept or confirmed until it is replaced.

An invitation expires for everyone after 7 days, used or not, and a used invitation shows nothing to anyone but the current member it linked. An address-restricted invitation can be accepted only by an account that has opened a confirmation or reset link TripTab emailed to that address (`auth_credentials.mailbox_verified_at`, migration 0021, never backfilled). `email_verified_at` and the ChatGPT gateway email are not treated as mailbox ownership. Accounts that sign in only with ChatGPT therefore cannot accept an address-restricted link: create a new invitation with the email left blank (Replace link keeps the address). Apply migration 0021 before deploying this code. See [package 1.8](remediation/package-1.8.md).

## D1 backup

### Manual recovery through Sites bindings

Run the operator backup and verification clients on a POSIX host with Python 3 and Node.js 24. They enforce owner-only directories and `0600` key files and reject native Windows, whose Python permission bits do not provide the same guarantee. The archive packaging check can run on Windows, but it is not the key-handling backup client. WSL has not been verified for this procedure.

Sites may expose deployed D1/R2 bindings without exposing Cloudflare operator credentials or export/Time Travel tools. In that environment, use the explicit `TRIPTAB_RELEASE_PROFILE=backup` build from the same reviewed GitHub `main` source. This is a temporary maintenance deployment, not a normal application release. Its separate Worker entrypoint imports neither the application nor scheduled cleanup. It returns503 for normal requests and exposes only a read-only operator export protocol guarded by a high-entropy runtime secret and a short expiration. The normal `app` build has no operator export route. No arbitrary SQL, restore, ownership-transfer or write operation is exposed.

The backup artifact records its profile in `dist/.openai/release-profile.json` and deliberately contains no `dist/.openai/drizzle` directory. Existing migration files remain unchanged in source; this bootstrap must not apply the queued migrations before the backup. Sites' source packager appends source migrations independently of the Vite build: after the source workflow packages an export-only archive, run `python3 scripts/package-backup-release.py /absolute/path/to/backup.tar` before saving it. This checked step refuses normal app archives, verifies the independent Worker and inactive Cron configuration, and removes only the injected artifact migration subtree. Never run it on a normal release. Verify the finalized archive and live export metadata before downloading. Keep production Site identity, DB/R2 bindings and public audience unchanged.

1. Run the exporter and its exact-value/restore tests, type check, lint and build checks. Build the backup profile, save its source/archive and deployment records, and configure a random secret, snapshot identifier and issued/expiry timestamps as Sites runtime entries. Never put the secret in Git, shell arguments, URLs, logs or release records.
2. Deploy the backup profile. All application requests and scheduled tasks must be inert. Wait for pre-existing requests/background work to drain, then require two complete exports to match in database and receipt-object hashes. A changed snapshot is incomplete: retry before proceeding. The multi-request export relies on this maintenance freeze; it does not claim a transaction spanning all requests.
3. Download discovered SQL schema, exact typed rows, migration tables and sequence state; list and download every R2 object, including unreferenced objects, with original keys, bytes and metadata. Preserve SQLite integers as text in SQL, and TEXT/BLOB bytes via hex. Record any platform-owned metadata excluded from portable restoration. A row-limited or truncated Sites table view is not a backup.
4. Store the export outside the repository in a restricted directory, encrypt it, and keep its recovery key separately. Record checksums, sizes, snapshot time, source/version IDs and verification results without financial contents or credentials. Retain the encryption secret already used by the application's receipt AI settings; a database backup does not recreate runtime secrets.
5. Decrypt and restore a copy into an isolated database/object directory with no normal users, notifications, cleanup or paid model calls. Check schema and row counts, `integrity_check`, `foreign_key_check`, image bytes/references, financial JSON, balances and membership ownership. Apply the pending migrations to a second isolated copy and repeat checks. The client must reject truncated streams and missing/mismatched images. Record this as a logical restore drill, with its scope; it does not establish access to Cloudflare Time Travel or a production in-place restore.
6. Remove the temporary runtime backup secret and build/publish the normal `app` profile from current `main` through Sites, allowing its migration lifecycle to apply pending files. Verify login/trip/image/balance paths and ensure the operator export path is unavailable. If any export or restore check fails, return to the previous compatible app version, record failure and do not proceed with schema changes.

This fallback supplies a verified logical recovery copy, not a provider rollback button. Production recovery still needs an authorized operator path to isolate writes and import the verified SQL/images into the target bindings. Keep the previous compatible Site version and encrypted backup available. Do not claim a Time Travel bookmark, automated backup schedule or successful remote restore that has not happened.

Obtain the real production database identifier, authorized operator credentials and supported maintenance path from Sites. The generated local `dist/server/wrangler.json` uses placeholder bindings and is not a production configuration. If Sites does not grant direct Cloudflare access, perform these operations through Sites support/tooling instead.

Where direct access is authorized, the installed Wrangler supports the following reference commands. Substitute a separately secured configuration with the actual database; do not use the local placeholder configuration:

```sh
npx --no-install wrangler d1 time-travel info DB --config /secure/path/production.wrangler.json --json
npx --no-install wrangler d1 export DB --remote --config /secure/path/production.wrangler.json --output /secure/path/triptab-backup.sql
```

Record the returned bookmark and timestamp, database identifier, schema/migration state, export checksum and file size. Confirm that Time Travel is available and determine its retention window for the actual account; an old bookmark outside that window is not a backup. Keep encrypted SQL exports in restricted storage separate from the production account and test that they can be decrypted. Exports contain profiles, financial details, password hashes, session hashes and invitation data, so do not commit them or attach them to public issues.

Choose a backup interval and retention policy appropriate to the acceptable amount of lost work, and assign an operator to check success and expiration. This repository does not schedule or upload backups.

## R2 receipt backup

D1 Time Travel does not restore R2 objects. Back up the stored images as well as the D1 receipt metadata. New browser uploads are prepared JPEGs; an old object's bytes may still be its original upload.

1. Through an authorized R2 API or S3-compatible tool, enumerate the actual receipt bucket and copy its objects to a separate restricted backup location. Preserve each exact object key, content type and bytes; receipt keys include the original owner and receipt ID.
2. Store a manifest with object keys, sizes, checksums, copy time and the matching D1 snapshot/bookmark. Verify copied bytes rather than treating a listing or ETag alone as proof of a complete copy.
3. Reconcile the D1 `receipts` records and receipt references in trip data against the manifest. Identify missing referenced images and unreferenced objects. Report them for review; do not delete objects as part of a backup or restore.
4. Protect backups from the same accidental deletion or credential compromise as the live bucket. Confirm the retention policy and available provider recovery facilities rather than assuming R2 has usable historical object versions.

Do not put bucket credentials in this repository or shell command arguments. Use the operator's protected credential store/environment and the provider's documented access controls.

## Receipt cleanup and recovery

The receipt table reserves quota before upload, then changes `pending` to `active` after R2 succeeds. Limits are 500 images per uploader account and 200 per holiday; pending/deleting rows retain their quota slots until cleanup succeeds. A saved expense or draft can reference only an active image. Direct deletion of a still-referenced image returns 409; detach it from the saved receipt entry first.

Removing the last saved expense/draft reference marks the image `deleting`. R2 deletion is idempotent and failures retain the D1 cleanup record for a later retry. Opportunistic maintenance remains bounded. A global Worker task can also mark up to 20 active, unreferenced images and retry up to 20 deletions per run without a participant request. Known upload dates must be at least 24 hours old; unknown dates require the fixed migration `0006` grace to have elapsed. Pending uploads with a live reservation and current expense, draft, or bill-photo references remain protected. Exact-state checks and system audit events preserve the initiating participant.

The Cloudflare-compatible build declares `*/15 * * * *` (maintenance) and `* * * * *` (R07: resume interrupted receipt readings only) in UTC and exports a `scheduled` handler that dispatches on the trigger. Maintenance runs also resume readings, so they still finish, more slowly, if only the 15-minute trigger is active. Confirm timer registration and successful executions in the actual Sites release environment: the available Sites API exposes cloud updater tasks but does not verify Worker Cron activation. Do not claim cleanup is autonomous in production until this is established. No public maintenance endpoint or unauthenticated cleanup action is exposed. Failed cleanup keeps durable records for later retry.

**Abandoned uploads (migration `0020_receipt_upload_leases.sql`).** Use isolated previous-schema D1/R2 copies to verify migration, a live reservation surviving cleanup, an expired reservation freeing quota, and an object arriving after interruption being found on a later inventory pass. Verify that the release environment exposes R2 listing and that scheduled runs advance through the inventory; one successful invocation is not proof that a full pass can finish. Back up the matching database and object store, including the append-only audit history used to identify upload attempts. Do not resume maintenance against partially restored state or an unrelated object bucket. Release only after verifying the applied migration and Cron execution on the target.

For a cleanup incident, preserve a D1/R2 recovery point and compare the image record, current trip references and object key before taking action. Use the scheduled cleanup path for expired, verified upload attempts. Never remove a pending reservation or an object directly merely because its upload looks old. Legacy records without trustworthy attempt evidence need operator review; do not substitute a guessed age. Retain a `deleting` row until object deletion has succeeded, and inspect repeated failures rather than discarding the retry record.

History restoration recreates the financial entry after user review; it does not recover a purged image. Recovering historical image bytes requires the matching operator R2 backup. A full account-erasure/retention policy remains outstanding.

## Background receipt completion (R07)

A paid receipt reading started from the app is one durable operation in `receipt_operations`. The browser request does the work while it is connected. After the phone locks or the app is left, the platform keeps it running only for its post-disconnect grace period: Cloudflare's current Workers contract allows `waitUntil` at most 30 seconds after the response is sent or the client disconnects, and a Cron Trigger invocation up to 15 minutes. Sites' hosting manifest exposes D1, R2 and MCP only, so no Queue, Workflow or Durable Object is available; the scheduled handler is the background runner.

**Receipt-ready notice (N05).** An optional setting, *Receipt ready notifications*, off by default. When it is on, the person who started a reading gets one generic inbox notice (and the usual content-free push) when the operation is stored, whether that happened in their browser request or in the background runner. It is decided from the operation's persisted `stored` state and the person's current account, trip access and preferences, never from the browser connection or `request.signal`, and it names no receipt, merchant, holiday or amount. One operation gives at most one notice (the id is derived from the operation row), and a failure to write it never affects the saved result. Everyone who has switched the setting on gets the inbox notice, including people on a daily summary or in-app-only delivery; the push wake-up is sent only to people whose browser delivery is immediate.

**How it runs.** An attempt cut off by the platform records no outcome, and its 120-second lease runs out. The next per-minute invocation (`lib/receipt-background.ts`) takes the operation over once and runs the same work as the request (`lib/receipt-operation-work.ts`), with a 5-minute limit and a 6-minute lease. The app's normal 5-second refresh, and its refresh on focus or wake, picks up the stored proposal. A person reopening the receipt meanwhile is told it is being read (202) and spends nothing.

**Authorization and credentials.** The claim stores an execution grant: the server-side session ID of the request's TripTab session (`auth_sessions.session_id`), or its trusted ChatGPT identity when no TripTab session is used. Never a cookie, token or token hash. The grant expires 30 minutes after the claim and is rechecked before spending and inside the commit transaction, together with operation ownership (R12), against the database's own clock (R16). A ChatGPT grant is valid only while the identity would still sign in as that account under normal authentication (R15): unlinking ChatGPT, remapping the identity to another account, or the legacy rule (a password and no link means disconnected) all end it. It cannot observe the platform's own ChatGPT sign-in. The runner reads credentials from server storage only: the shared API key (decrypted with `RECEIPT_AI_TOKEN_KEY`) or the person's own stored ChatGPT plan connection. No new secret or configuration is needed. No HTTP route or MCP tool can start, claim or commit a background attempt.

| Event | Before the background attempt starts | While it is reading |
| --- | --- | --- |
| Sign-out, session expiry or revocation, account deletion | Fails (`authorization-ended`), nothing spent | Result not saved (`authorization-ended`) |
| Grant older than 30 minutes | Fails (`authorization-expired`), nothing spent | Result not saved |
| Holiday archived or deleted, bill deleted, membership removed | Fails (`source-unavailable`), nothing spent | Result not saved (`ledger-changed`) |
| Draft edited, photo replaced | Fails, nothing spent | Result not saved (`ledger-changed`) |
| Shared key removed, plan disabled or disconnected | Fails (`not_connected`, `siwc_disabled`), nothing spent | The call already made completes; its result is saved if the source and grant are unchanged |
| Processing switched to a different credential kind | Fails (`credentials_changed`), nothing spent | As above |
| The resumed attempt is itself cut off | Not resumed again; ends as `interrupted` | — |
| Duplicate or overlapping invocations, a person's concurrent retry | One owner; the others do nothing | — |

Failed operations are never resumed automatically, and nothing is retried because of a persistence conflict; the receipt shows "Reading didn't finish" and the person can read it again.

**Spending.** Provider requests are not stored (`store: false`), so a call that was accepted for an attempt that was then cut off cannot be retrieved; the resume calls the provider once more (at most once per operation, `MAX_AUTO_RESUMES`). Each attempt also counts against the processing budget. Removing that extra call would need a provider-side stored or background response (for example the Responses API's background mode, which requires storing the request and image with the provider, and whose SIWC support is unverified) — a privacy and retention decision for the owner, not made here.

**Kill switch.** Set `RECEIPT_BACKGROUND_RESUME=off` in the Site's runtime environment to stop all background resumes; unset, empty or `on` keeps them on, and any other value (`false`, `0`, a typo) also turns them off. A build made with the variable set passes it into the Worker's vars (`dist/server/wrangler.json`). Whether Sites applies a runtime variable change without a new deployment is unverified; if it does not, redeploy the same reviewed build with the variable set. While it is off, the runner reads, writes and spends nothing and logs `native-background-disabled` each minute; interrupted readings behave as before R07 (they wait for the person to read again, which takes the operation over as one new attempt). Turning it back on resumes interrupted operations whose 30-minute grant has not expired. R12's commit fencing is unaffected either way. Turn it off if, after release, the logs show `native-processing-resumed` without a matching `native-proposal-stored` or a `native-processing-failed` with a category other than the revocation ones above, provider usage rises beyond the readings people started, or any background write looks wrong.

**Hosted test procedure (not run: the owner accepted R07 without it on 7 November 2026, see `docs/remediation/CORRECTIONS.md`; still recommended as a post-release check).** On a staging Site with both Cron triggers confirmed active, the shared key configured and a test account:
1. Confirm in Workers logs that `* * * * *` and `*/15 * * * *` invocations run.
2. Long disconnect: start a reading of a large receipt from a desktop browser, then kill the browser process within 5 seconds. Expect the operation to stay `running` for about 2 minutes, then a `native-processing-resumed` and a `native-proposal-stored` log for the same draft, without any request from the account. Reopen: the proposal is shown.
3. Reconnect: repeat, but reopen the receipt within 2 minutes. Expect "This receipt is already being read" and no extra provider call in the logs.
4. iPhone Safari and installed PWA: start a reading, lock the phone at once, wait 5 minutes, unlock. Expect the items to appear without tapping Read receipt. Repeat with the PWA sent to the background instead of locked.
5. Revocation: start a reading, kill the browser, sign the account out on another device within a minute. Expect `authorization-ended` and no proposal.
6. Record each run's operation row (status, attempts, auto_resumes, error_code; identifiers only) and the provider usage for the test key.

## Health checks

`GET /healthz` returns uncached `{"status":"ready"}` or a generic 503 `{"status":"unavailable"}`. It compiles a read-only query against the activity, receipt-lifecycle and message-registry columns, including migration `0005`'s private account history table, invitation audit IDs, push generations and receipt content type/size/checksum. It requires the account-history indexes and append-only triggers, registry lookup index and receipt-family indexes, and checks that the R2 binding exposes `get`, `put` and `delete`. This also detects partially applied earlier migrations even when later journal entries exist. It does not read/write a bucket object, prove R2 network availability, check email delivery or establish the production gateway's identity protections.

Use this endpoint as one signal when configuring an external monitor through the hosting operator. Also verify authorized application journeys after a release. No external uptime monitor, alert recipient or production probe is configured by this repository change.

## History privacy and retention design

Shared holiday and private account histories are append-only: SQLite triggers reject event UPDATE/DELETE and replacement of existing events. Financial snapshots can contain actor display names and member emails; private account events use state flags and safe descriptions without authentication secrets. Purging a receipt image does not erase these snapshots. The authenticated [account deletion action](../app/api/account/route.ts) removes private account state and anonymises current traveller records where applicable while preserving shared financial records. Shared activity pages, new activity exports and individual history downloads omit structured contact and payment fields for deleted members. The reader checks profile tombstones and deletion events within the same trip and member ID, including for older snapshots without an account stamp. Keep the tombstones available on restore. Verify all three routes with a synthetic deleted traveller before release. Rolling back the reader exposes those fields again. Treat such exposure as a privacy incident and roll forward.

**Approved private-app retention policy (29 December 2026; owner decision).** Preserve shared financial history, recorded amounts and allocations, display names, notes and receipt evidence under the existing receipt lifecycle. Hide deleted members' structured private contact and payment details (email, bank text, payment handles and associated account/destination metadata) in shared activity, individual history downloads and new activity exports. Keep append-only event rows and authoritative linkage intact; never automatically purge or recalculate historical records. This protects both existing travellers' financial records and the ability to reconcile or restore them.

- The existing deletion confirmation accurately describes read-time redaction and warns about earlier downloads and backups. Shared free-text notes and receipt images may themselves contain personal information; they are not automatically searched, edited or erased. Previously downloaded files and backup copies cannot be recalled by this feature. Restrict operator access to raw history and backups, and keep deletion tombstones on restore so current projections remain effective.
- Do not disable append-only triggers or run an ad hoc historical deletion, migration or automatic retention purge. Any later request for irreversible removal, unstructured-note redaction, receipt deletion beyond the existing lifecycle, backup expiry or legal erasure needs separate explicit scope, authorisation and verified financial/restore safeguards.
- Evidence: [#176](https://github.com/Dessimat0r/triptab/pull/176) minimises new deletion snapshots; [#184](https://github.com/Dessimat0r/triptab/pull/184) verifies the shared privacy projection across paged activity, streamed entries and JSON/CSV activity exports on synthetic native D1, including older snapshots without an account stamp and large Unicode entries, while preserving the original stored evidence. Hosted release checks remain separate. Revisit this policy before changing access scope or by 29 December 2027, whichever comes first.

Expense/payment/draft additions and removals produce their entity events without a redundant full collection-order holiday event. Deliberate relative reorders still record before/after order, and traveller placement remains recorded for deterministic penny allocation.

Monitor history growth using aggregate event counts, snapshot bytes per trip, growth per successful mutation, write-batch cost and bounded-page latency. For example, an authorized read-only operator query can establish a baseline without dumping receipt contents:

```sql
SELECT trip_id, COUNT(*) AS events,
       SUM(length(CAST(coalesce(before_data, '') AS BLOB))
         + length(CAST(coalesce(after_data, '') AS BLOB))) AS snapshot_bytes
FROM activity_events
GROUP BY trip_id;
```

Apply the same aggregate count/byte monitoring to `account_activity_events`, grouped by `user_id`, without exposing private snapshots. Treat trip/account identifiers and the resulting metrics as private operator data. Choose alert thresholds and capacity headroom from the actual D1 plan, normal trip sizes and measured write behavior; indexed 50-event reads alone do not establish safe write/storage scale. Record an approved archive/redaction migration before applying retention: the current triggers intentionally block deletion, and no automatic pruning or compaction is implemented. Production growth monitoring and real-D1 load measurements remain outstanding.

## Restore drill and incident recovery

First run the following procedure on isolated resources. Record the recovery point, duration, missing changes and validation results. Until that drill succeeds, restore capability remains unverified.

1. Stop or isolate writes using the hosting/operator mechanism. Record the incident time, active Sites version, affected resources and the last known good backup. Preserve a fresh snapshot of the damaged state for investigation.
2. Create an isolated D1 database and R2 bucket with no access from normal users. Restore the SQL export into the empty database using the authorized provider import tooling. Copy the matching R2 objects under their original keys. Use the migration state from that snapshot; do not blindly apply every migration again.
3. Run SQLite integrity/foreign-key checks, parse stored trip data with the application validator, and recompute shares and balances. Check that each expense's shares sum to its converted total, each trip's balances sum to zero, and payments reference valid participants. Compare counts and representative amounts to the backup record.
4. Verify profile ownership, memberships, auth links and image references. Exercise login, a shared invite, receipt viewing and an expense update against the isolated restore. Include a trip with a bank-converted foreign-currency charge and item/receipt percentage splits.
5. Choose the production recovery point only after those checks. For an in-place D1 Time Travel restore, the installed CLI uses the command below; it overwrites the remote database and requires an operator-approved recovery window:

   ```sh
   npx --no-install wrangler d1 time-travel restore DB --bookmark RECORDED_BOOKMARK --config /secure/path/production.wrangler.json
   ```

   Restore the matching R2 snapshot separately through the authorized object-storage path. If moving to replacement resources, update bindings only through Sites environment/deployment management.
6. Restore compatible application code through Sites. Review sessions and invitations restored from the earlier snapshot: previously revoked tokens may become valid again. Revoke affected sessions and live invitation tokens through an authorized maintenance operation before reopening, and provide users with a new login/invite path.
7. Repeat the integrity checks and user journeys against the recovered resources before resuming writes. Record any transactions created after the recovery point that must be reconciled with participants; never silently invent or discard replacement financial entries.

## Outstanding operational work

- Confirm with Sites that the production gateway strips user-supplied `oai-authenticated-*` headers and that the Worker cannot be reached through a route bypassing that gateway. Local tests cannot establish this production trust boundary.
- Configure and exercise encrypted D1/R2 backups and a restore drill; choose retention and incident ownership.
- Configure production monitoring, broader structured request/error correlation and scheduled financial/receipt reconciliation. Receipt API/MCP stage logs already record bounded safe operation IDs/categories without receipt text, images or credentials; they are diagnostics, not a configured uptime monitor or a real visual-model benchmark. CI regression tests do not monitor live data.
- The private candidate requires two pre-existing ChatGPT mappings. No email recovery, password setup or account linking is available.
- Decide the migration tracking and promotion policy with Sites. Historical generated SQL files and build artifacts alone are not a production migration ledger.

## Signout and notification delivery

The private Site requires two valid subject and profile pairs in `TRIPTAB_PRIVATE_ACCOUNTS`. A missing or malformed value blocks authentication and notification delivery, including inbox writes, daily summaries and push. Check the binding before investigating a stalled queue. The scheduler selects only permitted canonical recipients before taking the oldest 20 due digests. It leaves excluded digests and preferences intact. Do not clear the queue to unblock delivery.

Signout revokes the exact browser token even if its profile cannot be resolved. The normal trusted signout and account audit commit together. If audit storage fails, TripTab independently revokes the token and retries the trusted audit once; an ongoing audit outage returns a generic failure with cleared browser cookies. This narrow security exception prevents a copied token from remaining usable and does not claim that unavailable audit storage recorded the event.

Push delivery is best effort. Every intended traveller receives their stored inbox entry; at most 40 device sends are attempted per event with bounded concurrency and a 24-second dispatch budget. Selection rotates travellers and devices rather than repeatedly starving older subscriptions. The legacy `push_subscriptions.created_at` field now tracks registration or dispatch recency, while immutable account audit events retain the actual preference-change history. Re-enabling an unchanged subscription refreshes recency without manufacturing a new preference-change event.

## Receipt AI owner configuration and transfer

The F-05 candidate requires an existing owner pin and disables first setup and email-based bootstrap. Do not transfer the pin for this change.

Set `RECEIPT_AI_OWNER_EMAIL` explicitly in the build/preview environment to the intended verified bootstrap owner's email. For local builds, export it before `npm run build`, as shown in the [README](../README.md#local-development), and keep it available for preview startup. For hosted releases, configure it in the Sites build environment before building the version and retain it in the preview/runtime configuration; a local shell export does not configure Sites. Missing, empty or malformed values fail startup; CI uses an explicit synthetic address. There is no personal-address fallback. The selected email does not merge accounts and cannot claim an existing canonical owner pin. If a runtime variable is absent or malformed, existing participant access and pinned-owner management continue; initial setup remains unavailable.

Changing this email alone deliberately does not transfer an existing key. The old pinned owner can still replace/remove it, and participants retain access. An intentional transfer uses `npm run receipt-owner`, the sole runnable operator command, which invokes `scripts/transfer-receipt-ai-owner.ts` and the guarded `migrateReceiptAIOwner` helper. It has no public HTTP or MCP endpoint. The commands below are templates for a separately authorized operator transfer; deploying this code or documenting the procedure does not authorize a production transfer.

First verify the target account through its trusted provider: it must already have a matching canonical TripTab profile and provider link. Obtain the actual Cloudflare account and D1 database identifiers through the authorized operator/Sites resource records, and the current `receipt_ai_settings.user_id` and positive integer `version` through an authorized database read. Read only the owner/version fields when identifying the pin; do not export key material. Use approved Wrangler authentication, such as `wrangler login` on the operator's machine, with read access for inspection and D1 write permissions for applying the transfer. Sites-managed databases may require an operator-provided configuration or supported Sites maintenance path before direct access is possible. Do not guess identifiers or use generated local placeholder bindings for production.

Create a separate, minimal JSON Wrangler configuration at an absolute path, for example `/secure/path/receipt-owner-transfer.json`. Place it in a dedicated directory containing no `.env*` or `.dev.vars*` files; the CLI rejects those adjacent files to prevent loading application credentials. Replace every example identifier and database name below with the actual target resource. The CLI accepts only `name`, `compatibility_date`, optional `compatibility_flags`/`account_id`, and a single `d1_databases` entry bound as `DB`. Do not include `vars`, `env`, `main`, secrets or other bindings. A deployment-generated configuration with additional bindings is not an input to this operator command.

```json
{
  "name": "triptab-owner-transfer",
  "compatibility_date": "2026-10-01",
  "compatibility_flags": ["nodejs_compat"],
  "account_id": "00000000000000000000000000000000",
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "OPERATOR_PROVIDED_DATABASE_NAME",
      "database_id": "00000000-0000-4000-8000-000000000000",
      "remote": true
    }
  ]
}
```

Inspect the current pin's metadata using that explicit remote configuration:

```sh
node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB \
  --remote --config /secure/path/receipt-owner-transfer.json \
  --command "SELECT user_id,version,provider,api_key_encrypted IS NOT NULL AS key_configured FROM receipt_ai_settings WHERE id='shared';"
```

This query returns the owner/version, selected provider and whether a key is configured, never the ciphertext. Record the owner/version as the expected values for the transfer.

Run the dry-run from the repository checkout after installing its locked dependencies. Use exactly one of `--remote` or `--local`. Remote execution requires the 32-hex-digit `--account-id` to match the configuration's `account_id`, the UUID `--database-id` to match its D1 entry, and that entry's `remote` value to be `true`. Replace the expected/current and new owner IDs with their canonical profile IDs, and replace `7` with the current positive settings version:

```sh
npm run receipt-owner -- \
  --config /secure/path/receipt-owner-transfer.json \
  --remote \
  --account-id 00000000000000000000000000000000 \
  --database-id 00000000-0000-4000-8000-000000000000 \
  --expected-owner OLD_CANONICAL_PROFILE_ID \
  --expected-version 7 \
  --new-owner NEW_CANONICAL_PROFILE_ID \
  --owner-email 'new-owner@example.test'
```

Without `--apply`, the CLI verifies the selected database, existing owner/version and canonical target without changing settings. For local state, use an equivalent minimal configuration for the actual local database with `remote: false`; replace `--remote --account-id …` with `--local --persist-to /absolute/path/to/.wrangler/state`. Local execution requires `--persist-to`; remote execution must not use it.

After reviewing a successful dry-run and authorizing the key-replacement interruption, rerun the same command with `--apply` appended. The helper performs a version-guarded D1 transaction: it switches the pin, clears the old ciphertext (its encryption binds the old account), selects API mode, advances the settings version and appends a private system audit event. A changed pin/version, unlinked target, email mismatch or audit failure leaves settings unchanged. After transfer, the new owner must save a fresh API key; participant reading is unavailable during this explicit key replacement. Do not copy or expose the old key. Record the operation and the new settings version in the release record, and update the Sites build/preview/runtime configuration to the intended email through its environment workflow.
