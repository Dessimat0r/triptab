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
| 1.7 Import guards | Baseline quantises equal splits in hundredths; literal unknown traveller names can still become debtors | Draft [#121](https://github.com/Dessimat0r/triptab/pull/121) adds whole-unit guards, explicit disambiguation, traveller approval and per-expense previews. Stacked draft [#133](https://github.com/Dessimat0r/triptab/pull/133) adds reversible protected text and stable traveller IDs; 200-record route-to-preview round trip and 28 focused tests passed. Saved original item detail remains a JSON copy feature. |
| 1.8 Payment destinations and invitations | [#108](https://github.com/Dessimat0r/triptab/pull/108) merged and adds mailbox verification; [#106](https://github.com/Dessimat0r/triptab/pull/106) retains private ChatGPT sign-in | Hosted identity provenance, both existing accounts' continuity, and acceptance checks not established |
| 1.9 Request bounds and errors | [#117](https://github.com/Dessimat0r/triptab/pull/117) merged: bounds parsing and classifies stored-record failures separately | Current bundle/reachability and advisory disposition belong to L2 |

## Financial critical path

| Package | Baseline and next boundary |
| --- | --- |
| 2.1 Independent oracle | [#112](https://github.com/Dessimat0r/triptab/pull/112) merged. Frozen legacy/eight named rules, independent per-entry and per-member vectors, generated corpus and CI. Historical F2 cases are captured, not fixed. |
| 2.2 Immutable allocations | Draft [#132](https://github.com/Dessimat0r/triptab/pull/132) adds a dormant, bounded revision reader that verifies the exact stored per-person shares against a trusted pointer. Old application readers are unchanged. Still open: compatible readers actually shipped, atomic writes, authorised capture/restore, backfill, every-consumer reconciliation and the writer fence before authoritative reads. |
| 2.3 Baseline/reconciliation | Capture tooling starts in [#119](https://github.com/Dessimat0r/triptab/pull/119) on an isolated copy; no customer data used. The draft also flags nonrecordable whole-unit participant shares. The same draft now compares private captures per expense and per traveller, rejecting penny shifts even when totals match. Stacked draft [#139](https://github.com/Dessimat0r/triptab/pull/139) identifies fixed receipt-level F2 share deviations against the independent oracle; it reproduced 36 domestic and 191 foreign archived fixture cases, not live counts. Other semantics/classifiers, real authorised comparison, and signed reconciliation remain open. |
| 2.4 Currency limits | Interim cap guard and existing format checks are not the new currency model. Settlement policy and compatible readers/writers needed before raising limits. |
| 3.1 Allocation contract | Open. The approved exact remainder order applies to a new version only. Existing FX rules do not fix both named-adjustment scopes. Protect historical allocations via 2.2 first. |
| 3.2 Offer contract | Open. Interim containment/copy is not per-use pricing under the new rule. Confirm grouping and precedence. |
| 3.3 Authorised correction | Existing FX review is a starting point, not general correction. Requires 3.1/3.2, named authority, explicit before/after and stale-review refusal; no implicit historical recalculation. |

## Recovery, UX and release

| Package | Baseline and next boundary |
| --- | --- |
| 4.1 Recovery store | Partial. #116 protects manual draft recovery; [#140](https://github.com/Dessimat0r/triptab/pull/140) defines the editor-only payment resume contract with fresh Review. [#142](https://github.com/Dessimat0r/triptab/pull/142), stacked on #140, adds the dormant browser-local payment checkpoint store, isolated from legacy expenses and scoped by account/trip/kind/entity. Chromium verified native storage, close/reopen, account/trip/entity separation, and stale concurrent changes; [full exact-head CI](https://github.com/Dessimat0r/triptab/actions/runs/50337295517) passed. The payment editor does not yet write or resume these records. Exact server acknowledgement, sign-out cleanup, and wider draft kinds remain open. |
| 4.2 Write outcomes / device data | Partial. [#123](https://github.com/Dessimat0r/triptab/pull/123) handles ambiguous online writes; [#124](https://github.com/Dessimat0r/triptab/pull/124) requests persistent storage only on opt-in. Draft [#134](https://github.com/Dessimat0r/triptab/pull/134) keeps offline entries and photos after a malformed save acknowledgement; tested retry with the same IDs in Chromium. Durable upload idempotency and mobile sign-out/disposal acceptance remain. |
| 4.3 Receipt follow-ups | [#122](https://github.com/Dessimat0r/triptab/pull/122) unavailable photos; [#129](https://github.com/Dessimat0r/triptab/pull/129) separates an added tip from printed service; [#130](https://github.com/Dessimat0r/triptab/pull/130) opens the first manual row after a scan failure. Stacked draft [#135](https://github.com/Dessimat0r/triptab/pull/135) shows linked adjustment provenance without rewriting historical scan fields, and alerts when an AI discount affects different buyers (145 focused tests passed). Verify the combined browser candidate and other receipt acceptance cases. |
| 4.4 Redaction | Blocked by L3. Existing account deletion is not read/export-time redaction of historical identifiers. |
| 5.1 Money and status wording | Partial: draft [#127](https://github.com/Dessimat0r/triptab/pull/127) corrects currency and locale formatting in payment review and averages. Wrapped digits and other estimate/status cases remain. |
| 5.2 Wayfinding and large text | Partial: [#120](https://github.com/Dessimat0r/triptab/pull/120) adds a skip link, full-width phone bill nav and a compact secondary overview. At head `1a75adb3`, four focused Chromium tests passed, including all four secondary headings and section navigation on the first screen at 320×568 and 844×390. Existing Expenses overview and availability notices remain visible. [Exact-head CI, including WebKit](https://github.com/Dessimat0r/triptab/actions/runs/50322290061), passed. 200% text, desktop sticky and physical-device acceptance remain. |
| 5.3 Itemised allocation controls | Draft [#136](https://github.com/Dessimat0r/triptab/pull/136) adds named buyer summaries, sole-person and copy-above actions. Stacked draft [#141](https://github.com/Dessimat0r/triptab/pull/141) adds explicit assignment of selected line ranges without editing their prices or quantities. Chromium measured 12 post-recognition actions on the 45-line audit fixture (previously 93 post-recognition); exact shares £77.70 / £79.95 / £82.20. Scan/upload was not remeasured. Invalid ranges and cancelled replacement were tested. The prior browser tests passed, but TypeScript found an overly narrow fixture type. At `eb982680`, the fixture also requires an HTTP 200 via ledger validation, consumption of the draft and a closed editor, not just a captured request. [Exact-head CI](https://github.com/Dessimat0r/triptab/actions/runs/50328625827) passed; device checks pending. |
| 5.4 Errors, focus and screen state | Draft [#126](https://github.com/Dessimat0r/triptab/pull/126) separates initial ledger failures from onboarding. Draft [#138](https://github.com/Dessimat0r/triptab/pull/138) associates invalid names with their fields, restores focus and prevents a write; two Chromium tests passed. Other error, stale-state, invite and accessibility acceptance remain. |
| 5.5 Localisation | Draft [#137](https://github.com/Dessimat0r/triptab/pull/137) makes beta labels visible before selection and prevents new untranslated strings on seven core screens via a catalogue check. Existing translations and uncovered dynamic copy remain; beta languages are not fully translated. |
| 6.1 Test/CI matrix | Draft [#131](https://github.com/Dessimat0r/triptab/pull/131) requires the browser and service-worker case floors and all four named old-client cases. Four local gate tests passed. Full axe/theme, positive safe roster change and other matrix coverage remain. |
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

### Draft order

[#133](https://github.com/Dessimat0r/triptab/pull/133) stacks on [#121](https://github.com/Dessimat0r/triptab/pull/121), [#135](https://github.com/Dessimat0r/triptab/pull/135) stacks on [#128](https://github.com/Dessimat0r/triptab/pull/128), and [#139](https://github.com/Dessimat0r/triptab/pull/139) stacks on [#119](https://github.com/Dessimat0r/triptab/pull/119). [#141](https://github.com/Dessimat0r/triptab/pull/141) stacks on [#136](https://github.com/Dessimat0r/triptab/pull/136). Review the parent first, then rebase, retest and review the combined candidate. Coordinate the shared `trip-app.tsx` and offline-capture patches rather than merging the drafts in parallel. No draft changes the financial authority or proves release readiness.

### 18 December follow-up: exact draft checks

GitHub CI passed on the listed draft commits. Results include Chromium and WebKit and do not establish combined-candidate, physical-device or hosted acceptance.

| Draft | Checked head | Passing workflow |
| --- | --- | --- |
| [#119](https://github.com/Dessimat0r/triptab/pull/119) | `a50d5221` | [50315358638](https://github.com/Dessimat0r/triptab/actions/runs/50315358638) |
| [#126](https://github.com/Dessimat0r/triptab/pull/126) | `834ad076` | [50315362797](https://github.com/Dessimat0r/triptab/actions/runs/50315362797) |
| [#128](https://github.com/Dessimat0r/triptab/pull/128) | `26afe40c` | [50315586299](https://github.com/Dessimat0r/triptab/actions/runs/50315586299) |
| [#131](https://github.com/Dessimat0r/triptab/pull/131) | `46e2e742` | [50315595512](https://github.com/Dessimat0r/triptab/actions/runs/50315595512) |
| [#132](https://github.com/Dessimat0r/triptab/pull/132) | `dbbde141` | [50315597308](https://github.com/Dessimat0r/triptab/actions/runs/50315597308) |
| [#133](https://github.com/Dessimat0r/triptab/pull/133) | `675a0ea1` | [50315779778](https://github.com/Dessimat0r/triptab/actions/runs/50315779778) |
| [#134](https://github.com/Dessimat0r/triptab/pull/134) | `723da019` | [50315909043](https://github.com/Dessimat0r/triptab/actions/runs/50315909043) |
| [#137](https://github.com/Dessimat0r/triptab/pull/137) | `133b3d45` | [50316164889](https://github.com/Dessimat0r/triptab/actions/runs/50316164889) |
| [#138](https://github.com/Dessimat0r/triptab/pull/138) | `236b9679` | [50316213534](https://github.com/Dessimat0r/triptab/actions/runs/50316213534) |
| [#139](https://github.com/Dessimat0r/triptab/pull/139) | `d8bcba24` | [50316261815](https://github.com/Dessimat0r/triptab/actions/runs/50316261815) |

- [#135](https://github.com/Dessimat0r/triptab/pull/135), `bb24a69f`: corrected the browser fixture to persist the receipt proposal using the real rule-stamping validator. Nothing changed in runtime validation. Four Chromium cases passed, including no POST on first confirmation, HTTP 200 on the second, consumption of the draft and exactly €2.00 each. Independently reviewed. [Exact-head CI, including both browsers](https://github.com/Dessimat0r/triptab/actions/runs/50321672230), passed.
- [#136](https://github.com/Dessimat0r/triptab/pull/136), `25b9ff58`: buyer names remain visible; shortcut controls open on demand. The unchanged 120px compact-row ceiling, keyboard/focus and exact save checks passed in local Chromium. Both browsers passed at `25b9ff58`, but the quality job found a DOM typing mismatch. Updated to `9992cb78` using a typed disclosure ref; [exact-head CI](https://github.com/Dessimat0r/triptab/actions/runs/50328532121) passed.

After individual checks, test a combined candidate for `trip-app.tsx`, and the receipt validation overlap (#128/#129/#135). Preserve the draft dependency order above.

**Combined offline rehearsal (local only):** On main `102e756`, [#124](https://github.com/Dessimat0r/triptab/pull/124) at `443e579c` and [#134](https://github.com/Dessimat0r/triptab/pull/134) at `723da019` applied together cleanly. Production-style build, 48 targeted unit/route cases and four installed-worker Chromium cases passed (persistence grant/refusal, malformed acknowledgement retry, and 503 with retained photo). Combined WebKit and physical-device acceptance remain open. The combined checkout was not merged, published or deployed.

### Combined receipt and UI rehearsal (18 December, local only)

Combined 11 exact draft heads against `main` at `102e756bae63a300e295203939cc149a050514ef`: #120 `1a75adb3`, #123 `9e0a0c00`, #126 `834ad076`, #127 `dfad0ac5`, #128 `26afe40c`, #129 `fe6d9d95`, #130 `41f3b873`, #135 `bb24a69f`, #136 `9992cb78`, #138 `236b9679`, and #141 `eb982680`. Composition kept both mobile heading styles and retry focus behaviour, all new browser assertions and all old translation keys/values; it added all 18 new translation rows. Git tree: `b3e309249e748a557de9437f163f5208e0e264bc` (local).

TypeScript and production-style build passed, as did 195 targeted tests and 11 combined Chromium browser cases. The 45-line receipt received HTTP 200 from a synthetic route applying the real ledger validator; the receipt draft was removed, the editor closed, and the three shares remained exactly £77.70, £79.95 and £82.20. This verifies composition on the synthetic ledger, not the hosted database, all browser/device cases, or payment-draft persistence. Combined WebKit and physical-device acceptance remain open. No combined branch was published, merged or deployed. Later exact-head CI passed all six jobs for #136 (`9992cb78`) and #141 (`eb982680`), including both browser suites. #140 at `f4b29347` completed green after rerunning the unchanged WebKit job that initially stopped with a closed Service Worker context.

### Payment checkpoint storage (18 December)

[#142](https://github.com/Dessimat0r/triptab/pull/142) at `2f02f193` reuses the existing IndexedDB object store and schema. The new namespace uses an exact tuple and never imports the old expense keys. In a native transaction only the observed revision may be replaced or explicitly discarded; discard writes a vacancy revision to stop a stale tab with an earlier empty-slot snapshot. Native Chromium tests exercised close/reopen within the browser profile and a two-page race. Nine focused recovery unit tests passed. After explicitly typing the result and browser globals, final strict TypeScript and both Chromium cases passed. This is not persistence of forms in the running app. Before wiring: checkpoint only an authenticated active dirty editor, use a same-account logout epoch, reload authorised current trip data and the exact selected generation before offering fresh Review, clear only upon exact authoritative acknowledgement or an explicit discard of that generation, and clear personal checkpoints on sign-out. Check stale/conflicting saves, false acknowledgement, same/different account, reload and full browser-session restart before live acceptance. No sign-in or ledger behaviour changed.

### Payment save acknowledgement (18 December)

Draft [#143](https://github.com/Dessimat0r/triptab/pull/143) at `5fc980ec` is stacked on #142. Previously the editor could close on a successful HTTP response even without the exact reviewed payment in its ledger data. Now it requires exact current account, trip, currency, ID and reviewed fields. A lost/unrecognisable response causes one fresh GET, not a repeat POST. A conflict that already has the exact payment is confirmed without another write. The route refuses an expected-account mismatch before writing. Local production-style build, strict TypeScript, 19 unit/native route checks and eight Chromium payment editor checks passed. A ninth Chromium check used the real isolated Worker and confirmed the saved payment, exact shares, cleared settlement and one POST. [Full CI](https://github.com/Dessimat0r/triptab/actions/runs/50339864385) and independent review pending. This improves save confirmation but does not connect the payment form to the checkpoint store, change sign-in methods, activate financial changes, or prove a hosted release.
