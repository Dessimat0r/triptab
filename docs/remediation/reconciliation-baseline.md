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

This implements capture and one detector, not the other defect classifiers, official operator baseline, revision verification/backfill, or read-path activation. Use only synthetic fixtures before an operator approves the isolated-copy exercise.
