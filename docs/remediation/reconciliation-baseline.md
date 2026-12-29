# Read-only allocation baseline (package 2.3a, capture)

Use an isolated, authorised SQLite restore, not an active database or a raw copy of one with a live WAL. This script does not contact TripTab, an external service, D1, or R2. It opens SQLite read-only and captures a consistent view of the trips in a read transaction. Don't use an import/export round trip instead of the stored rows: import can change allocation inputs.

From a clean checkout of the calculation revision being baselined, using the repository's Node 24 toolchain:

```sh
umask 077
node --import tsx scripts/reconcile.ts \
  /path/to/isolated-copy.sqlite /private/path/new-baseline.jsonl \
  2026-12-18T12:00:00.000Z "$(git rev-parse HEAD)"
```

Replace the example timestamp with the actual UTC snapshot timestamp (millisecond ISO format). Record the restore's snapshot ID and manifest alongside the output. Use a private directory. The baseline includes trip, expense and member IDs, allocation inputs and amounts and must not go in GitHub, logs, chat, or shared storage. The script prints only aggregate counts and a digest. The detailed output excludes profile/contact fields, names, notes, bank destination text and receipt images/text. The numeric actual bank charge is retained as a calculation input.

The versioned JSONL header identifies the calculation revision and the date the stored data was current. Each trip row retains storage revision, roster order, and the financial inputs and result keyed by member ID. No prior accepted result is assumed; every entry is listed under `previousAcceptanceUnknown`. A null `current` is a separate warning: the current result could not be calculated or did not reconcile exactly. Exit code 2 means the baseline has such rows; exit code 1 means capture failed. Verify that the last line is a completion record and that its SHA-256 matches every preceding byte before using a baseline. Do not use a partial baseline.

The OPUS-02 precision detector checks each expense result against the settlement currency's recorded-payment quantum before trip balances can hide opposing discrepancies. It lists sub-unit totals and affected member IDs in the private report, with trip, entry and distinct member-within-trip counts in stdout. A result that could not be calculated is counted separately and is not classified. A precision finding neither proves CSV import provenance nor specifies a correction.

The F2 detector compares current shares against the independent package 2.1 rational reference. It flags members outside the floor or ceiling of exact combined entitlement and reports their distance to the nearest admissible amount. It scores fixed receipt-level adjustments, including receipts with fixed item adjustments that already carry an explicit allocation. Cases with unsupported adjustment semantics, missing current results, different totals, or sub-unit values are explicitly unscored. Same-currency and foreign counts are separate. The archived synthetic F2 corpus reproduces 36 same-currency and 191 foreign findings by fixture ID.

The baseline also reports these observations.

- F1 compares rounded equal-looking percentage maps to independent equal entitlements. The result is a candidate for review because stored percentages cannot establish intent.
- F3 reverses stored whole-bill percentage keys in memory and measures changes by member ID. The original stored input and current result stay in the baseline.
- F6 flags a positive whole-bill share outside the traveller's recorded attendance dates. A person can deliberately pay for an absent traveller. Default or unavailable dates or results are counted as unscored.
- D1 reports multi-use offers the containment check would refuse. For a single custom offer with one portion per line, the independent oracle uses the groups that the current engine formed to measure per-person distances. Other offer cases retain the flag without an inferred monetary difference.
- R01 lists entries with resolved warnings for printed money lines that lack a matching applied adjustment. It records only the expense identity and a reason code because historical evidence can include explicit exclusion.
- OPUS-02 also flags sub-unit recorded payments and lists member IDs whose names contain common CSV separators. For both expenses and payments, the report gives affected people’s distances to the nearest recordable unit, grouped by settlement currency in the summary. A transfer contributes once for the sender and once for the recipient; the sum measures person-level impact, not money moved or a proposed correction. This does not establish how a historical row was imported.

The completion record reports entries, trips, member counts within each trip, and unscored entries by finding. Where a difference can be measured, the largest per-person amount and the sum of absolute amounts are in currency hundredths, separately per currency. Only the private report has affected member and entry IDs. An authorised operator capture, rehearsed restore, revision coverage and every-consumer reconciliation are still required before activation.

## Compare expense shares from the same restored copy

Record the snapshot ID separately and use the same read-only SQLite copy and
`asOf` for both captures. Compare a known baseline against the candidate
calculation commit, not against a new snapshot whose rows might have changed.
Keep both JSONL files private.

```sh
node --import tsx scripts/compare-reconciliation.ts BASELINE.jsonl CANDIDATE.jsonl
```

The command prints aggregate counts only. It rejects incomplete or corrupt
captures, and checks each expense total **and each traveller's individual share**
before declaring a match. Updated captures also include the financial payment
inputs, so a change in a recorded payment prevents a match. It leaves changed input, missing allocations and
empty comparisons unverified. Exit 0 means the comparable expense vectors
match with full coverage; exit 2 means a mismatch or incomplete coverage;
exit 1 means invalid evidence. Input files are read-only and limited to 32 MiB
each. This is not an attestation of historical acceptance, an export/import
comparison, a payment or settlement proof, or a replacement for staging/restore
acceptance.

## Revision coverage on a private restore

Run with Node 24 on an isolated, quiescent SQLite restore and its own pinned JSONL capture. The source opens read-only. The verification command requires migration 0023 on the restore.

```sh
node --import tsx scripts/verify-allocations.ts copy.sqlite baseline.jsonl
node --import tsx scripts/verify-allocations.ts copy.sqlite baseline.jsonl --rehearse scratch-events.sqlite operator-id
```

The second command simulates reconstruction in a separate private event database. Use a fresh output path in a private directory. Repeating the command resumes the same capture by digest and validates existing events. It reconstructs from scratch, ignoring source events. The rehearsal output contains sensitive replay data and is never a production import. Protect it like the baseline. Use the actual calculation build pinned by the baseline and a real operator ID. The recorded time is distinct from the as-of timestamp.

Both commands check trip coverage, revisions, ordered financial inputs, roster and payments. Each active record must pass the digest and schema checks and agree on payer, rule, currencies, totals and per-person amounts. A zero-share roster change may omit a zero. A match requires at least one comparable entry. Exit 2 means discrepancies, 1 means the check could not complete. A rehearsal match does not establish source coverage. Neither command verifies hosted API consumers or authorises cutover.

## Rehearse on a clone with existing allocation history

Use the same isolated source, private baseline and clean calculation checkout as above. Choose a local private temporary directory with space for a complete database copy. Keep it outside synced storage and source control.

```sh
umask 077
TMPDIR=/private/temp node --import tsx scripts/rehearse-restore.ts \
  /path/to/isolated-copy.sqlite /private/path/new-baseline.jsonl \
  operator-id "$(git rev-parse HEAD)"
```

The operator supplies the real actor ID and calculation commit. The script checks the commit against the capture. It opens the source read-only and uses SQLite backup to create a private disposable clone. It checks integrity and foreign keys, applies 0023 only if absent and freezes trip writes on the clone. Existing active allocations must match. The rehearsal fills only missing records, guarded by trip revision, in a single transaction. An active expense with a removal record stops the run. The final check reopens the clone and verifies the original baseline. The temporary directory is removed on normal exit and handled errors. After an interruption securely remove any residual private copies before retrying.

Before reconstructing allocations, the clone rehearsal verifies that the installed 0023 schema rejects skipped revisions and updates or deletions of recorded rows. It appends a synthetic removal and checks that the latest-event view returns the tombstone while the original revision remains available. The script rolls back the probe before checking financial results. A failed probe leaves the restore unqualified even if every traveller balance matches.

Both verification commands now independently accumulate the recorded shares, payer totals and sent and received payments for every traveller. They check the ledger balance and invitation breakdown and apply proposed settlements in memory to confirm each balance clears. A zero difference means compatibility with the captured result. It does not resolve known rounding findings or establish that all historical transfers are recordable. A successful clone rehearsal can include reconstructed records. Check the retained and reconstructed counts separately and verify the actual restored source before any cutover.

The fixture test recreates all 1,102 scored review cases with 6,026 traveller balances, including 36 same-currency and 191 foreign rounding findings. It checks the source bytes are unchanged. Actual database and receipt-object restore evidence, capacity tests and hosted-client comparisons remain separate requirements.

## Restore after authoritative allocation cutover

Run capture and verification with the recorded compatible build. For a restore containing wider amounts, set `NEXT_PUBLIC_TRIPTAB_FINANCIAL_FORMAT=7` for these commands. Trips marked for authoritative reads must have their original sidecar history. Capture verifies those records and uses their settlement vectors, including shares recorded before a roster change. The clone rehearsal retains their revisions and stops if any required record is missing or inconsistent. Do not use `--rehearse` to reconstruct an authoritative trip from scratch.
