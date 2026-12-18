# Package 2.2: dormant allocation revision reader

This is groundwork for step 1, not completion of the compatible-reader release. No runtime endpoint, migration, revision writer, active pointer, or authoritative reads ship with this patch. Trip JSON and its format header are unchanged; reading a sidecar cannot recompute or change accepted amounts.

## Candidate storage contract

Store an allocation revision as a server-owned sidecar, separate from the trip payload. A future server-owned active pointer identifies the trip, expense, monotonically increasing expense revision and lower-case SHA-256 of the exact stored UTF-8 JSON bytes. It must be read from the same coherent storage snapshot as the record. The digest is an integrity check, **not** authentication; no request or import supplies the trusted pointer or record.

Version 1 records identify both currencies and totals, the payer, the calculation rule (null for legacy), and exact integer currency hundredths assigned to each member of the recorded roster. They carry the roster order and weights and replay inputs as unnormalised JSON text. Writers must project only financial inputs such as line/selection order, split maps and FX context, without names, receipt text or banking destinations. Replay data is never used to determine authority. A version-1 record preserves a historical sub-unit allocation rather than rejecting or rounding it. Reconstructed provenance records when the amounts were current and cannot imply earlier acceptance.

Missing pointers, missing records, wrong version/identity/digest, invalid provenance, mismatched roster and non-reconciling shares are unavailable. There is no fallback inside the reader. A later application integration must distinguish pre-activation verified legacy trips from an unavailable active revision. The latter must never silently recompute.

## Remaining release steps

1. Review the contract across the browser, exports, invitations, settlements, offline sync, MCP and restore/backup. Prove previous and immediately preceding bundles read the unchanged projection first.
2. Introduce additive revision storage and dual writes with tests that trip compare-and-set failures, including zero affected rows, leave both immutable record and active pointer unchanged. Expand operator backup, restore, and removal semantics for the new records before activation.
3. After an authorised baseline and restore rehearsal, run resumable backfill and prove zero unexplained per-entry and per-person differences.
4. Prove the 426 write fence across every writer and old-client draft recovery, then activate revision reads. Only then relax the roster guard. Do not treat this codec or a passing test as release approval.
