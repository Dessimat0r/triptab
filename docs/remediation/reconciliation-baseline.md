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

The F2 detector compares current shares against the independent package 2.1 rational reference. It flags members outside the floor/ceiling of exact combined entitlement and reports their distance to the nearest admissible amount, not a replacement allocation. It scores fixed receipt-level adjustments only, with recorded expense weights. Cases with unsupported adjustment semantics, missing current results, different totals, or sub-unit values are explicitly unscored. Same-currency and foreign counts are separate. The archived synthetic F2 corpus reproduces 36 same-currency and 191 foreign fixtures by ID; those are validation figures, not data from an actual deployment.

This implements capture and two detectors, not broader F2 coverage, the other defect classifiers, official operator baseline, revision verification/backfill, or read-path activation. Use only synthetic fixtures before an operator approves the isolated-copy exercise.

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
before declaring a match. It leaves changed input, missing allocations and
empty comparisons unverified. Exit 0 means the comparable expense vectors
match with full coverage; exit 2 means a mismatch or incomplete coverage;
exit 1 means invalid evidence. Input files are read-only and limited to 32 MiB
each. This is not an attestation of historical acceptance, an export/import
comparison, a payment or settlement proof, or a replacement for staging/restore
acceptance.
