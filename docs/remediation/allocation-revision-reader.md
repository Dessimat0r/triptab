# Package 2.2 · Allocation recording

Migration 0023 installs the append-only event table, triggers and latest-event view. Applying the migration alone leaves recording off. Reads and balances use the existing format-5 projection throughout this stage. No API accepts allocation events or an activation flag.

For isolated staging with the migration installed, bind TRIPTAB_ALLOCATION_RECORDING_COMMIT to the exact deployed 40-character lowercase Git commit. An invalid binding blocks ledger writes. Each validated trip upsert is followed immediately by its gated appends. New or changed allocations create revisions. Deletion appends a tombstone and exact Undo requires both the stored deletion history and the preceding verified revision. No backfill occurs during metadata-only saves.

Before any live recording, verify hosted batch size, latency and query budgets, all writer paths, previous deployed clients and the approved retention policy. A missing binding skips recording, so never mix recording and non-recording writers after starting a live capture. Quiesce writes on a configuration error or divergence. Preserve the database and receipt objects together, including the event table, triggers, view and activity history. Restore to isolation and compare per-person shares, revisions and tombstones before resuming. Do not truncate, rewrite or drop events during rollback.

Removing a trip does not cascade into immutable history. Trip IDs cannot be reused. The reader requires a live authorised trip and must never expose orphaned history. Any future retention purge needs a separate policy and implementation. No authority cutover, format bump or roster-guard relaxation is included.

## Candidate storage contract

Store an allocation revision as a server-owned sidecar, separate from the trip payload. A future server-owned active pointer identifies the trip, expense, monotonically increasing expense revision and lower-case SHA-256 of the exact stored UTF-8 JSON bytes. It must be read from the same coherent storage snapshot as the record. The digest is an integrity check, **not** authentication; no request or import supplies the trusted pointer or record.

Version 1 records identify both currencies and totals, the payer, the calculation rule (null for legacy), and exact integer currency hundredths assigned to each member of the recorded roster. They carry the roster order and weights and replay inputs as unnormalised JSON text. Writers must project only financial inputs such as line/selection order, split maps and FX context, without names, receipt text or banking destinations. Replay data is never used to determine authority. A version-1 record preserves a historical sub-unit allocation rather than rejecting or rounding it. Reconstructed provenance records when the amounts were current and cannot imply earlier acceptance.

Missing pointers, missing records, wrong version/identity/digest, invalid provenance, mismatched roster and non-reconciling shares are unavailable. There is no fallback inside the reader. A later application integration must distinguish pre-activation verified legacy trips from an unavailable active revision. The latter must never silently recompute.

## Remaining release steps

1. Review the contract across the browser, exports, invitations, settlements, offline sync, MCP and restore/backup. Prove previous and immediately preceding bundles read the unchanged projection first.
2. Introduce additive revision storage and dual writes with tests that trip compare-and-set failures, including zero affected rows, leave both immutable record and active pointer unchanged. Expand operator backup, restore, and removal semantics for the new records before activation.
3. After an authorised baseline and restore rehearsal, run resumable backfill and prove zero unexplained per-entry and per-person differences.
4. Prove the 426 write fence across every writer and old-client draft recovery, then activate revision reads. Only then relax the roster guard. Do not treat this codec or a passing test as release approval.

## Isolated dual-write rehearsal

`lib/allocation-dual-write.ts` prepares immutable save records after validation and rule stamping. It stores input JSON in calculator order. Equivalent edits keep their current revision. Before retaining, replacing or removing an active revision, the planner binds it to its trip and expense, verifies its stored contents and checks the payer, currencies, rule, totals and every nonzero member share against the CAS preimage. Invalid or divergent evidence stops the write rather than repairing it implicitly. The planner refuses an equivalent reordering if the legacy calculator would move a share. New or financially changed expenses can append a revision using the existing calculation.

The D1 test installs an append-only event table in an isolated previous-schema Worker fixture. The latest event supplies the pointer. A deletion appends a tombstone, so the previous revision stays available as evidence but stops being active. Undo requires the server's exact deletion before-image and last verified allocation. Undo reuses the stored vector and refuses it if the current legacy read would differ. The original calculation provenance stays intact; a separate restoration event identifies the prior revision and digest, restoring actor, time, source trip revision and operation commit. Ordinary reuse of a deleted ID is refused by the prototype. The append statements run consecutively after the trip compare-and-set in its D1 batch. The first requires one changed trip row, and subsequent statements require the expected count from the preceding append. Each bound JSON value stays under the existing storage budget. A 1,000-expense, 50-traveller fixture proves that a stale CAS writes nothing, that a failure in the last chunk rolls back earlier chunks, and that a successful batch records all revisions.

The original fixture is superseded by migration 0023. Before integrating the planner or reader into runtime routes, verify hosted D1 batch limits on the candidate, repeat compatibility with the actual prior rollout bundles, and define backup, restore, removal and retention handling. Integrate with each existing write shape in its CAS batch and verify runtime consistency while reads still recompute. Backfill, reconciliation, the writer fence, authoritative reads and F4 guard relaxation each require their own evidence in sequence.

## Compatible-reader evidence

The internal D1 reader obtains the latest event and its digest in one query. A tombstone makes the result unavailable. The original record remains immutable. The app still serves its existing format-5 projection, including after an older editor saves a title change.

An isolated browser fixture stores a real sidecar for the BOGOF receipt with 375 and 75 hundredths assigned to the two member IDs. It verifies the exact £3.75 settlement, a metadata-only save through the standard ledger route, unchanged sidecar record, and the same per-member amounts through the export and MCP routes. Native D1 coverage also exercises invitation preview and acceptance, and idempotent offline sync with an existing revision.

Chromium and WebKit CI run the browser fixture against the current bundle and two pinned format-5 builds, main `102e756` and its first parent `26ff67c`. The browser acceptance verifier requires a passing result for each of the three cases on each engine. The separate format-4 client exercises the established HTTP 426 fence. To reproduce all three sidecar cases locally, serve the pinned builds on the ports below and provide both URLs.

```sh
TRIPTAB_ALLOCATION_PREVIOUS_URL=http://127.0.0.1:8881 \
TRIPTAB_ALLOCATION_EARLIER_URL=http://127.0.0.1:8882 \
  npm run test:layout -- --project=chromium --project=webkit cached-client.spec.ts --grep 'format-5 client'
```

Record the actual prior rollout bundles again when staging has a deployment candidate. The fixture covers the existing projection with a populated sidecar. It leaves reader rollout, authoritative reads, D1/R2 restore rehearsal and physical-device acceptance open.

## Staging comparison

Leave TRIPTAB_ALLOCATION_READ_CHECK unset outside an isolated rehearsal. With migration 0023 and recording enabled, use `recorded` for partial coverage and `complete` for reconciled copies. The former tolerates entries without any history. Both reject live entries with a tombstone, orphaned active records, invalid digests or different accepted shares. A concurrent trip revision change requires a fresh snapshot. An unverified projection returns 503. Conditional ledger requests also go through this check. Never send raw revision evidence to browsers or exports.

The checks add a D1 batch per trip and replay each recorded expense. Measure latency and D1 limits on the restored copy before rollout. Compare invitation history, offline retry, browser balances, reminders, MCP and export against the same accepted shares. Check both previous deployed bundles. Keep the roster guard and format 5 in place.

## Separate calculation rehearsals

The proposed limits are one billion major units for VND, IDR, KRW, COP, CLP and ARS per entry or payment. Other currencies retain one million. The candidate checks receipt and converted totals independently. Existing writers and schemas retain the old cap. Test every input path and prove the future format fence before accepting a larger amount.

The per-use calculator assumes the proposed price ordering has been confirmed. It preserves shared pair presets and rejects multi-use overrides or caps without an exact breakdown. Keep containment enabled until the editor can show inferred groups and let the traveller select a proportional split or confirm each use. Never reinterpret a historical offer.

## Worker compatibility rehearsal

TRIPTAB_REQUIRED_FINANCIAL_FORMAT is a server binding independent of browser declarations. Leave it unset by default. A value of `5` matches this build. In isolation, `6` simulates a newer required build. A mismatch pauses routes using the shared profile and owner checks, ledger reads and writes, MCP tool execution and scheduled receipt processing. A malformed binding fails closed. Check for HTTP 426 on stale clients and workers, an unchanged ledger and no provider or MCP budget spend. The binding does not switch on any new calculation.

A worker that predates the binding cannot enforce it. The disposable clone uses scripts/freeze-trips.sql to reject trip inserts, replacements, updates and deletes even from those writers. The D1 test verifies the preceding batch statements roll back. These triggers belong only to rehearsal databases. They do not pause external services, protect receipt objects or distinguish current writers from old ones. Discard the clone after testing. Keep production unchanged until old deployments are drained and every hosted writer and recovery path has been verified.

## Authoritative reader implementation

In an isolated format-6 build, `TRIPTAB_ALLOCATION_READ_CHECK=authoritative` verifies the active sidecar for every expense. It binds the record to the saved financial inputs and returns the recorded settlement vector to the ledger, export, archived activity, invitation and reminder readers. It rejects missing records, mismatched inputs and shares for removed travellers. The writer ignores projections sent with ordinary saves and uses the server's active sidecar inside the existing revision gate. A JSON financial copy to a new trip explicitly carries the exact shares into that trip's new sidecar records.

Once an authoritative writer changes a trip, a server-owned marker requires the authoritative reader for that trip. Keep this reader and pause financial writes if a post-cutover problem makes recording unsafe. The verified private restore, coverage reconciliation, freeze, prior-client refusal and rollback checks still govern an actual cutover. A test in disposable D1 verifies the ten-expense late-join case and checks the vector after export and metadata edits.
