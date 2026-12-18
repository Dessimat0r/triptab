# December audit implementation status

Baseline: main at [102e756](https://github.com/Dessimat0r/triptab/commit/102e756bae63a300e295203939cc149a050514ef), assessed 18 December 2026. The [plan](FINAL_REMEDIATION_PLAN.md) and [acceptance matrix](RELEASE_ACCEPTANCE_MATRIX.md) remain the requirements. This status document does not amend them. A merged change is not evidence of deployment or acceptance on a real device.

## Phase 1: immediate protection

Seven of nine packages have merged implementation. That count includes their explicitly interim measures, not closure of the related whole findings.

| Package | Baseline evidence | Remaining |
| --- | --- | --- |
| 1.1 Offline queues and drafts | [#116](https://github.com/Dessimat0r/triptab/pull/116): protects pending entries, photos and manual drafts; transactional recovery and contention tests | Full recovery/lifecycle in 4.1–4.2; signed physical-device checklist |
| 1.2 Invitation panel identity | [#104](https://github.com/Dessimat0r/triptab/pull/104): panel bound to dispatch-time account/trip | Do not conflate this with account sign-in or invitation authorisation |
| 1.3 Whole-bill presence | [#107](https://github.com/Dessimat0r/triptab/pull/107): default based on travellers present on purchase date, override retained | Later server warning and attendance policy |
| 1.4 Informed receipt confirmation | First footer submission on baseline still acknowledges review points while saving | Draft [#128](https://github.com/Dessimat0r/triptab/pull/128) adds a review step before saving; verify scope and browser acceptance. |
| 1.5 Honest cap entry | [#109](https://github.com/Dessimat0r/triptab/pull/109): no silent truncation | Full currency limits and recordable settlement policy in 2.4 |
| 1.6 Offer containment | [#110](https://github.com/Dessimat0r/triptab/pull/110) and [#113](https://github.com/Dessimat0r/triptab/pull/113): interim per-use admissibility and honest copy | New versioned offer contract in 3.2 |
| 1.7 Import guards | Baseline quantises equal splits in hundredths; literal unknown traveller names can still become debtors | Draft [#121](https://github.com/Dessimat0r/triptab/pull/121) adds whole-unit guards, explicit disambiguation, traveller creation approval and per-expense previews. Reversible protected text and stable-ID CSV round trips remain. |
| 1.8 Payment destinations and invitations | [#108](https://github.com/Dessimat0r/triptab/pull/108) merged and adds mailbox verification; [#106](https://github.com/Dessimat0r/triptab/pull/106) retains private ChatGPT sign-in | Hosted identity provenance, both existing accounts' continuity, and acceptance checks not established |
| 1.9 Request bounds and errors | [#117](https://github.com/Dessimat0r/triptab/pull/117) merged: bounds parsing and classifies stored-record failures separately | Current bundle/reachability and advisory disposition belong to L2 |

## Financial critical path

| Package | Baseline and next boundary |
| --- | --- |
| 2.1 Independent oracle | [#112](https://github.com/Dessimat0r/triptab/pull/112) merged. Frozen legacy/eight named rules, independent per-entry and per-member vectors, generated corpus and CI. Historical F2 cases are captured, not fixed. |
| 2.2 Immutable allocations | Open. Existing CAS is not an allocation revision. Ship compatible readers, build atomic allocation revision writes, capture baseline, verify restore, backfill without changing liabilities, reconcile every surface, then enforce the writer fence before authoritative reads. |
| 2.3 Baseline/reconciliation | Capture tooling starts in [#119](https://github.com/Dessimat0r/triptab/pull/119) on an isolated copy; no customer data used. The draft also flags nonrecordable whole-unit participant shares. The same draft now compares private captures per expense and per traveller, rejecting penny shifts even when totals match. Other defect classifiers, real authorised comparison, and signed baseline/reconciliation reports are not complete. |
| 2.4 Currency limits | Interim cap guard and existing format checks are not the new currency model. Settlement policy and compatible readers/writers needed before raising limits. |
| 3.1 Allocation contract | Open. The approved exact remainder order applies to a new version only. Existing FX rules do not fix both named-adjustment scopes. Protect historical allocations via 2.2 first. |
| 3.2 Offer contract | Open. Interim containment/copy is not per-use pricing under the new rule. Confirm grouping and precedence. |
| 3.3 Authorised correction | Existing FX review is a starting point, not general correction. Requires 3.1/3.2, named authority, explicit before/after and stale-review refusal; no implicit historical recalculation. |

## Recovery, UX and release

| Package | Baseline and next boundary |
| --- | --- |
| 4.1 Recovery store | Partial. #116 protects manual draft recovery; payment and saved receipt recovery are not a unified lifecycle. |
| 4.2 Write outcomes / device data | Partial. Draft [#123](https://github.com/Dessimat0r/triptab/pull/123) handles ambiguous online ledger writes; draft [#124](https://github.com/Dessimat0r/triptab/pull/124) requests persistent storage only on offline opt-in. Durable upload idempotency and mobile sign-out/disposal acceptance remain. |
| 4.3 Receipt follow-ups | Partial. Draft [#122](https://github.com/Dessimat0r/triptab/pull/122) renders an unavailable-photo state. Draft [#129](https://github.com/Dessimat0r/triptab/pull/129) separates an added tip from printed service. Draft [#130](https://github.com/Dessimat0r/triptab/pull/130) fixes the first manual row after a scan failure. Stored applied-line metadata and OPUS-11 still need work. |
| 4.4 Redaction | Blocked by L3. Existing account deletion is not read/export-time redaction of historical identifiers. |
| 5.1 Money and status wording | Partial: draft [#127](https://github.com/Dessimat0r/triptab/pull/127) corrects currency and locale formatting in payment review and averages. Wrapped digits and other estimate/status cases remain. |
| 5.2 Wayfinding and large text | Partial: [#120](https://github.com/Dessimat0r/triptab/pull/120) adds a skip link and full-width phone bill nav in draft. Landscape, large-text and primary action acceptance remain. |
| 5.3 Itemised allocation controls | Partial: per-line controls exist; bulk/aggregate actions and a measured long-receipt journey are not established. |
| 5.4 Errors, focus and screen state | Partial: draft [#126](https://github.com/Dessimat0r/triptab/pull/126) separates initial ledger failures from first-run onboarding. Verify other error, stale-state and focus behaviours. |
| 5.5 Localisation | Partial: locale catalogues and fallback disclosure exist; verify complete high-impact vocabulary and catalogue coverage. |
| 6.1 Test/CI matrix | Partial: Chromium, WebKit, service-worker tests, historical builds and oracle CI are present. Required case counts, accessibility/localisation and positive safe roster-change acceptance remain. |
| 6.2 Runbooks | Partial: [#118](https://github.com/Dessimat0r/triptab/pull/118) corrects migration, PWA, deletion and release docs in draft. A runbook is not evidence of a restore rehearsal. |
| 6.3 Release candidate | Open. Requires exact-candidate reconciliation, restore/rollback, device and hosted identity evidence; CI alone is not sign-off. |

## Long-lead acceptance

- **L1:** Keep ChatGPT sign-in enabled for both existing accounts. Verify the hosted identity boundary in authorised staging and confirm current account continuity on the actual host. No production probing, sign-in changes or account relinking are part of this assessment.
- **L2:** #117 mitigates validation risks. Fresh advisory-to-candidate-bundle evidence is still needed.
- **L3:** Approve the retention policy before redaction changes.
- **L4:** Run the signed core checklist on real iPhone Safari/installed PWA and Android Chrome/installed PWA.
- **L5:** Agree consented receipt corpus and cost budget before paid recognition evaluation; synthetic fixtures alone do not measure accuracy.

Continue in separate PRs. Do not deploy from this tracker, convert draft status into release approval, change data, or raise currency limits ahead of compatible readers and an enforced writer fence.

## Maintaining this tracker

Review each draft's current checks before relying on CI from an earlier commit. The original implementation batch exposed four follow-up test failures; fixes were pushed to the existing drafts: [lost save responses #123](https://github.com/Dessimat0r/triptab/pull/123), [offline opt-in #124](https://github.com/Dessimat0r/triptab/pull/124), [first-load retry #126](https://github.com/Dessimat0r/triptab/pull/126), and [receipt review #128](https://github.com/Dessimat0r/triptab/pull/128). Pending checks and draft code are not merge or deployment evidence.
