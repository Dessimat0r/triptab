# Final remediation plan

Commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`. This plan covers the 59 findings in [CONSOLIDATED_FINDINGS.md](CONSOLIDATED_FINDINGS.md) and the F-05 verification gate. Release criteria are in [RELEASE_ACCEPTANCE_MATRIX.md](RELEASE_ACCEPTANCE_MATRIX.md).

**This is a plan, not an implementation.** No application code was changed by this review. File paths and line numbers come from code reading at the audited commit and are starting points, not exhaustive lists.

## Principles

1. **Contain before correcting.** Phase 1 changes inputs, defaults, prompts and guards only. Nothing in it changes how an accepted entry is calculated.
2. **Never recalculate accepted liabilities silently.** Keep three things apart:
   * Future fixes ship as a new calculation-rule version. It is stamped only on new or financially edited entries.
   * Detection is read-only (package 2.3).
   * Correction of an accepted entry happens only through an explicit, recorded, per-entry review by an authorised member (package 3.3).
3. **Expand before use.** Older code may not be able to read a change, such as a new rule version or amounts above today's limit. For those changes:
   * ship the reader or the wider validation first;
   * enable writing later, by flag;
   * roll back by turning the flag off.

   Rolling back the reader after data exists is unsafe, and the plan says so wherever it applies.
4. **Keep the safeguards that work:**
   * payment Review;
   * change-impact confirmation;
   * delete with Undo;
   * the dirty-close guard;
   * the printed-total hard block;
   * the roster guard;
   * the money-format fence (HTTP 426);
   * the invitee's history acknowledgement.

   See [UX_SECOND_PASS.md §2.1](UX_SECOND_PASS.md#21-what-is-sound-and-should-be-kept).
5. **One fix per root cause:**
   * one currency table;
   * one recovery store;
   * one money formatter;
   * one new calculation-rule version for the allocation changes, not five.
6. **Tests carry independent expectations.** Prefer one deterministic test per behaviour, plus one oracle property job, over repetition loops that add run time without adding detection.
7. **New fields in the trip document need a survival check.** Before adding one, confirm how it survives a save from an older open tab:
   * the server schema is a Zod `z.object` (`lib/model.ts:406-424`), which drops unknown keys wherever its parsed output is used;
   * the trip itself is persisted by compare-and-set.

   Prefer fields stamped by the server and carried forward, as calculation rules already are (`prepareCalculationRules`), or ride a format bump.

## 1. Critique of Astra's REMEDIATION_PLAN.md

### What to keep

* Independently reviewable PRs, with complexity bands rather than date commitments.
* Reference cases first (Astra's 01), with previous-format fixtures frozen before any algorithm changes.
* The stated principle that "the highest risk is changing old liabilities while repairing new ones". Implementation is kept separate from data correction, and corrections are opt-in (08: "keep previously accepted balances until an explicit, explained correction").
* A release gate with:
  * shadow calculations;
  * a migration rehearsal;
  * a tested restore point;
  * client fencing;
  * one candidate SHA;
  * physical-device checks.
* Retention after deletion treated as an explicit policy decision (12).

### What to change

1. **The persistence foundation is missing.** Astra freezes results only for ties (07, "freeze prior winners"), and mentions "historical snapshots" only in the release gate. No package creates allocation snapshots or a read-only reconciliation report. Without them:
   * each contract change can only be argued, not shown, to leave history alone;
   * F4 has no fix for existing trips, because there is no "immutable allocation context" to read for legacy entries.

   Here, snapshots (2.2) and the report (2.3) come before any change to allocation code.
2. **The order does not follow severity.**
   * R01, an Astra P1, sits in 11, behind 05 and 10b (each M–L).
   * F6 (P1) waits for 01 inside 06, although its fix is a change to a default that touches no stored entry.
   * D1 (P1) waits in 10a with no interim containment.

   Here, all three are in Phase 1.
3. **F4 is underrated and needlessly coupled.** Astra rates it P2 and makes 07 depend on 06 (split semantics). F4 blocks adding a traveller in 95–100% of trips once there are 5–10 ordinary expenses. Its fix depends on persistence (2.2), not on split semantics.
4. **F5 is treated as a payment problem.** Astra's 09 suggests instalments. That would leave OPUS-01 untouched: the same cap refuses or truncates ordinary expenses. The fix is one currency-aware limit enforced by every writer, plus a format bump (2.4). The cap is currently duplicated in:
   * `lib/model.ts:85`;
   * `lib/adjustments.ts:22`;
   * `lib/amount-text.ts:13`;
   * `public/offline-capture.js:27,170`;
   * `app/mcp/route.ts:22,235`;
   * the provider schema in `lib/receipt-ai.ts:87,131`.
5. **Five contract versions where one or two would do.** 06, 07, 08, 10a and 10b each "version new entries". Every version means:
   * a format bump that forces open tabs to reload;
   * a fixture set;
   * a reader to keep for ever.

   Here, the allocation changes share one new rule version, assembled behind a flag (3.1 and 3.2).
6. **08 (F2) is overestimated at L.** The exact path, `exact-fx-v1`, already exists as an opt-in. Making it the default for new eligible entries is part of 3.1.
7. **The recovery key in 05 is fragile.**
   * An editor-instance key cannot survive the reload it exists for.
   * Baseline-revision keys multiply with every refresh.

   Generalise the existing TT-07 store instead, keyed by (account, trip, kind, entity). See [evidence/offline/REPORT.md §4](evidence/offline/REPORT.md).
8. **Some proofs are padded.** These raise cost without adding detection:
   * "ten switches … in both engines" (04);
   * "all 5,000 cases" (10a);
   * replaying every path "in two browsers" (11).

   One deterministic test per behaviour, plus the oracle job, is enough.
9. **The merge hotspot is not planned for.** `components/trip-app.tsx` is 284 KB and 4,128 lines, and more than ten packages touch it. "Keep overlapping changes narrow" is not a plan. See section 2.4.
10. **The release gate targets the wrong items.**
    * It requires closing D3, D5 and U4 before public financial use. In this review D3 and D5 are P3: the server already refuses D3, and D5 is visible and editable. U4 (P2) is rightly included.
    * The gate omits F4 and the currency cap.
    * It treats F-05 identity-header trust as a control note rather than a gate.
11. **Gaps caused by the missing findings:**
    * import of whole-unit currencies (OPUS-02);
    * export round trip (OPUS-03);
    * ownership of payment destinations (OPUS-06);
    * request bounding (OPUS-05);
    * C03's understated part: the deletion event writes a fresh copy of the data.
12. **C05 should start from the bundle inventory.** "Pin supported releases" across six packages is less useful than recording that only zod is shipped and reachable, mitigating it, and documenting the exclusions.

## 2. Phases, gates and order

### 2.1 Why the suggested phase order changes

The brief suggests: 1 immediate protection, 2 financial foundations, 3 financial correctness, 4 reliability and receipts, 5 UX polish, 6 release hardening. This plan keeps the six phases with five changes:

* **Phase 1 is broader.** It covers every P1 that can be contained without touching history (O1, U1, F6, D1, the cap's silent truncation), plus the cheap P2 guards:
  * R01;
  * O2, O5 and O7 interim fixes;
  * imports;
  * payment destinations;
  * request bounding.
* **Phase 2 fixes F4 and the currency cap.** These are P1s whose fixes are foundations: snapshots and the currency table.
* **Phase 3 is smaller.** It contains only the rule-version changes and the authorised-correction flow.
* **"UX polish" becomes "UX and accessibility for broad release".** U3, U4, A3, U7 and OPUS-13 are P2s on ordinary paths, not polish. U1 (P1) moves to Phase 1.
* **Release hardening starts on day one** as long-lead tracks (section 3). The F-05 verification, dependency disposition, retention decision, device lab and provider evaluation all have external dependencies.

Phases 4 and 5 can run in parallel with Phases 2 and 3: they touch different modules, apart from the `trip-app.tsx` hotspot.

### 2.2 Release gates

| Gate | Meaning | Requires |
|---|---|---|
| **A · Invited beta** | Named groups, beta label, export available | All Phase 1 packages; 2.1; 2.4, or trip creation limited to currencies where the cap does not bind; 2.2, or F4 documented as a known limitation with a clearer refusal message; L1 (F-05) verified; L2 recorded; the device checklist core items on one iPhone and one Android phone |
| **B · Public release** | Anyone can register | Every P1 fixed, not just contained; every P2 fixed or accepted in writing with owner, rationale and date; 6.3 passed. Details are in [RELEASE_ACCEPTANCE_MATRIX.md](RELEASE_ACCEPTANCE_MATRIX.md). |

### 2.3 Critical path

```
Phase 1 (parallel): 1.2 → 1.3 → 1.5 → 1.6 → 1.1 → 1.4   (trip-app.tsx merge order)
                    1.7, 1.8, 1.9                        (no trip-app.tsx overlap)
                    2.1 oracle (test-only), L1–L5 start
Phase 2:            1.5 → 2.4 currency limits            (fixes OPUS-01, F5)
                    2.1 → 2.2 snapshots (write, backfill, verify, read) → F4 fixed
                    2.1 → 2.3 reconciliation report (read-only)
Phase 3:            2.2 + 2.3 → 3.1 + 3.2 (one rule version, one format bump) → 3.3
Phases 4–5:         after Phase 1's trip-app.tsx changes; 4.4 after L3
Phase 6:            6.1 continuously; 6.2; 6.3 last
```

### 2.4 Merge policy for `components/trip-app.tsx`

The file is 284 KB and 4,128 lines. Packages 1.1–1.6, 3.2, 4.1, 4.3 and 5.1–5.4 all touch it.

* Use one merge queue for PRs that touch the file, and merge the smallest first.
* Keep formatting and refactor-only changes out of these PRs.
* Extract a component only when a package already rewrites that region, for example the `Amount` component in 1.5 or the item row in 5.3. No separate big-bang refactor: there is no evidence that would justify a rewrite.

## 3. Long-lead tracks (start immediately)

| ID | Objective | Owner | Output | Needed by |
|---|---|---|---|---|
| L1 | **F-05.** Confirm that the production gateway strips or overwrites inbound `oai-authenticated-user-*` headers on every route, and that the Worker cannot be reached except through it. If either cannot be guaranteed, require a platform-verified signal in `lib/auth.ts` (`trustedChatGPTIdentity`, line 83) and `build/sites-worker.ts`. | Platform / operations | A written confirmation, or a code change, plus a staging test | Gate A |
| L2 | **Dependency disposition (C05).** Record that next, sharp, source-map-js, baseline-browser-mapping and fast-uri are not shipped or not reachable, and that zod is mitigated in 1.9 and to be upgraded when a fixed release is available. Re-check the React Server Components advisories against a live advisory database; this review could not. | Engineering | A disposition record in the repository | Gate A |
| L3 | **Retention policy (C03).** Decide what shared history keeps after account deletion: amounts and the display name, but no email, bank text or payment handles is the recommended minimum. | Product and legal | A policy note, and updated deletion copy | 4.4 |
| L4 | **Device lab.** One current iPhone (Safari, installed to the Home Screen and run standalone) and one Android phone (Chrome, installed PWA). Run the [15-item checklist](evidence/offline/REPORT.md). | QA | A signed checklist with OS and browser versions | Gates A (core items) and B (all items) |
| L5 | **Recognition quality.** Agree a budget and a consented receipt corpus (at least 50 receipts across merchants, languages and layouts). Measure line accuracy, the printed-total match rate and warning precision. Log no private receipt content. | Product and engineering | An evaluation report | Gate B, if receipt AI is advertised |

## 4. Work packages

Complexity bands:

* **S:** a focused PR with a few tests.
* **M:** several files, new tests, possibly a flag.
* **L:** new storage or a new rule version, with a migration and a rehearsal.

These are relative bands, not time estimates.

### Phase 1 · Immediate protection

#### 1.1 · Offline queue and draft guards · O1, O2, O3, O7 (interim), O5 (interim) · S–M

* **Objective.** No single tap or ordinary navigation deletes data the app said was saved on the device. Unsaved offline input survives "Try again".
* **Files:**
  * `components/offline-capture.tsx` (pending actions, 315–365);
  * `app/globals.css` (243–250, 2648–2651);
  * `public/offline.html` and `public/offline-capture.js` ("Try again", status placement, FX checkbox);
  * `public/offline-store.js` (keep the revision check at 57–63 and 116);
  * `lib/unsaved-entry.ts`, and `closeReceiptEditor` in `components/trip-app.tsx` (1329–1333);
  * `components/payment-editor.tsx` (dirty state into `beforeunload`).
* **Depends on:** nothing.
* **Acceptance:**
  * "Edit pending", "Review holiday" and "Discard" are separate targets of at least 24 × 24 px, with visible spacing. Discard is styled as destructive.
  * Discard either asks for confirmation naming the title, amount and photo, or removes the row with an Undo window that restores both the IndexedDB row and the photo bytes. Implement the Undo window in memory: a persisted tombstone would be ignored by older code after a rollback, and the entry would sync again.
  * "Try again" while still offline keeps a dirty form, or asks first.
  * Escape on a dirty pending-entry editor asks before discarding.
  * The post-save status is in view and announced with `role="status"`.
  * Closing an untouched new-expense editor never clears a stored draft. Resume followed by Escape asks before discarding.
  * A dirty payment editor raises `beforeunload`.
* **Regression tests:**
  * One browser test in an offline project with service workers allowed: queue an entry with a photo, fail the sync with a simulated 503, mis-tap Discard and Undo, then discard explicitly and reload.
  * One unit test for the draft-clearing rule.
* **Historical compatibility:** no server data changes. The IndexedDB schema is unchanged.
* **Migration:** none.
* **Rollback:** revert.
* **Parallelisable:** yes. Its `trip-app.tsx` change is confined to `closeReceiptEditor`.

#### 1.2 · Invitation panel identity · U1 · S

* **Objective.** The sharing UI belongs to exactly one trip and unmounts with its section.
* **Files:**
  * `components/trip-app.tsx:2867,2869`: give `TripSharing` and `TripDetails` distinct keys, for example `sharing:${trip.id}:${profile.id}`;
  * `components/trip-sharing.tsx`: `createLink` (line 76) asserts that the target member belongs to the trip on screen, and polling stops on unmount.
* **Depends on:** nothing.
* **Acceptance:** after three visits to Travellers and back, there are zero `.sharing-panel` nodes and zero `GET /api/invite?mode=list` requests during 30 s idle, on another section and on another trip. A panel cannot create a link for a trip other than the one displayed.
* **Regression tests:** one deterministic browser test with request counting, run in both browser projects.
* **Historical compatibility:** none. Existing invitations are unaffected, and owners can already revoke them.
* **Migration and rollback:** none; revert.
* **Parallelisable:** yes. Merge it first in the `trip-app.tsx` queue.

#### 1.3 · Presence-aware "Whole bill" · F6 · S

* **Objective.** "Whole bill" selects the travellers present on the purchase date, as item defaults already do. Absent people are marked and can still be included deliberately.
* **Files:**
  * `components/trip-app.tsx:3756`: use `defaultParticipants(trip.members, date)` (`lib/model.ts:490`);
  * `components/share-split.tsx`: show "left 2 Aug" and "joins 9 Aug" markers.
* **Acceptance:**
  * Cara left on 2 August. A £90 dinner on 5 August splits £45 / £45 / £0 when "Whole bill" is pressed.
  * Ticking Cara deliberately gives £30 each and shows her marker.
  * An existing entry's stored percentages change only if the user changes the split.
* **Regression tests:** the model case from `evidence/finance/f6-absent-whole-bill.mts` as a unit test, plus one browser assertion for the marker.
* **Historical compatibility:** no stored entry changes. Package 2.3 reports whole-bill entries that include members absent on the date, for information only.
* **Migration and rollback:** none; revert.
* **Parallelisable:** yes.

#### 1.4 · Informed receipt confirmation · R01 (with duplicate-point removal) · S–M

* **Objective.** "Confirm & save" cannot accept points the person has not been shown. Printed money lines need an explicit choice.
* **Files:**
  * `components/receipt-scan-review.tsx` (148–158);
  * `lib/receipt-scan.ts`: `acknowledgeReceiptReview` (411–425), and de-duplication by (code, item or line) in 175–278;
  * the footer confirm handler in `components/trip-app.tsx`.
* **Acceptance:**
  * When there are points to confirm, the first press scrolls the list into view and focuses its heading. Nothing is written to the ledger until the second press.
  * An unmapped printed money line, such as "RETURN MILK −2.00", offers "Apply" or "Not part of this bill" and cannot be acknowledged blind.
  * The stored acknowledgement records which points were shown.
  * The printed-total hard block is unchanged.
* **Regression tests:** variants A and B of `evidence/receipt/r01-blind-confirm.mts` as one browser test with simulated output, plus a unit test for de-duplication.
* **Historical compatibility:** existing `resolved: true` flags stay. Package 2.3 lists receipts with resolved, unmapped money lines for owner review.
* **Migration:** an additive field. Check principle 7.
* **Rollback:** revert.
* **Parallelisable:** yes.

#### 1.5 · Honest amount entry at the cap (interim) · OPUS-01, F5 · S

* **Objective.** No amount is silently changed. When the cap blocks an entry or a suggested payment, the person is told why.
* **Files:**
  * the `Amount` component (`components/trip-app.tsx:185-245`);
  * `lib/amount-text.ts:13`;
  * `public/offline-capture.js:27,167-172`;
  * settlement suggestions in `components/trip-app.tsx` and `components/trip-summary.tsx`;
  * `components/payment-editor.tsx`.
* **Acceptance:**
  * Typing 1500000 in a VND amount field leaves "1500000" visible, marks the field invalid with a message naming the limit in the trip's currency, and disables Save.
  * The offline page names the limit instead of "Enter a positive amount…".
  * A suggested transfer above the limit explains the limit.
  * No stored data changes.
* **Regression tests:**
  * Rewrite `tests/receipt-amount-input.test.ts:37-41`. Today it asserts that the value is unchanged after over-cap input, which pins the silent rejection. It should assert the visible text and the message.
  * One browser test with VND.
* **Historical compatibility:** amounts already truncated cannot be detected afterwards, because only the truncated value was stored. Release notes should ask owners of trips in whole-unit currencies to check large entries.
* **Migration and rollback:** none; revert.
* **Parallelisable:** yes. It must merge before 2.4.

#### 1.6 · Offer containment and honest copy · D1, D2 (copy) · S

* **Objective.** Stop new entries from pooling savings across uses, and stop the whole-bill sentence from contradicting the amounts above it.
* **Files:**
  * `components/adjustment-editor.tsx` (the default at 107, labels at 241–316);
  * `lib/offer-rules.ts` and `lib/adjustments.ts` (to identify the affected rule shapes);
  * `components/trip-app.tsx:3785` (the copy).
* **Acceptance:**
  * The "Offer rule" select no longer defaults to "Custom rule…". It shows a neutral "Choose an offer…".
  * The affected shapes are custom rules with `buy` and more than one use whose benefit is a set price or a fixed amount. They are **refused**, offering a preset, a percentage or a manual allocation instead, until 3.2 ships. A warning alone would leave the wrong allocation possible.
  * When named credits coexist with whole-bill percentages, the sentence says that named credits apply first and names them.
* **Regression tests:** per-line assertions for the three D1 cases in [FINANCIAL_CROSSCHECK.md §6](FINANCIAL_CROSSCHECK.md#6-promotion-semantics). Each asserts the refusal now and flips to the expected vectors after 3.2.
* **Historical compatibility:** no stored entry changes. Package 2.3 lists existing affected entries.
* **Migration and rollback:** none; revert.
* **Parallelisable:** yes.

#### 1.7 · Import guards · F7, OPUS-02, OPUS-03 · S–M

* **Objective.** An import cannot create people, fractions or text the user did not intend, and TripTab's own export re-imports exactly.
* **Files:**
  * `lib/import-ledger.ts` and `lib/import-export-limits.ts`;
  * `components/import-holiday.tsx`;
  * `app/api/import/route.ts`;
  * the export (`components/data-export.tsx`, `app/api/export/route.ts`).
* **Acceptance:**
  * A participant cell that splits into existing names, or matches no traveller, is flagged with an explicit mapping choice.
  * No traveller is created without confirmation.
  * The preview shows per-row, per-person shares.
  * An amount with a fraction below the currency quantum, such as ¥1,234.56 in a JPY trip, is refused with its row number.
  * Exporting and re-importing a 200-entry trip reproduces names, notes and shares exactly. The leading apostrophe is removed only where it precedes a formula character, as TripTab's export adds it.
* **Regression tests:** the F7 sample, a JPY sub-unit import, and the round trip (port `evidence/finance/roundtrip.mts`).
* **Historical compatibility:** imported trips are unchanged. Package 2.3 reports sub-unit shares in whole-unit trips, and traveller names that contain a delimiter.
* **Migration and rollback:** none; revert.
* **Parallelisable:** yes. It does not touch `trip-app.tsx`.

#### 1.8 · Payment destinations and invitation binding · OPUS-06, C01, OPUS-07 · M

* **Objective.** Payers can see whose details they are paying and who set them. Details cannot be silently replaced or inherited.
* **Policy recommendation:**
  * Any member may add details for a traveller without an account only when none exist.
  * Only the owner, or the person once linked, may replace them.
  * The server stamps every change with who made it and when, and Settle up shows this.
  * A joiner confirms inherited details before they become "theirs".
* **Files:**
  * `lib/store.ts:652-661` (today only linked members' `payTo` is author-checked);
  * `components/payment-details.tsx:16` (`canEditPaymentDetails`);
  * `app/api/invite/route.ts:318-324` (acceptance spreads the member's existing fields);
  * `lib/trip-lifecycle.ts:182-185`;
  * `lib/payment-links.ts` (`normalisePaymentHandle`);
  * the Settle up display;
  * for OPUS-07, the invitation lookup and acceptance in `app/api/invite/route.ts`.
* **Acceptance:**
  * A non-owner cannot replace an unlinked traveller's existing details: the server returns 403.
  * Provenance is shown wherever payment links are shown.
  * Inherited details are flagged to the joiner.
  * A Revolut URL pasted into the Monzo field is refused.
  * A used invitation returns no trip data once its member has left.
  * An address-restricted invitation requires a verified matching email.
* **Regression tests:** 3–4 additions to the authorisation matrix, cross-provider URL unit tests and invitation tests.
* **Historical compatibility:** existing details stay. Their provenance shows "before <date>". Nothing is removed automatically.
* **Migration:** additive, server-stamped fields. See principle 7.
* **Rollback:** revert. Provenance data is additive and harmless.
* **Parallelisable:** yes.

#### 1.9 · Request bounding and error mapping · OPUS-05, C05 (zod), C04 · S–M

* **Objective.** No single request can exhaust an isolate, and storage failures are reported as server errors.
* **Files:**
  * `lib/store.ts:884-906`: `failure()` stops reading `ZodError.message` and returns a bounded list of issues;
  * routes that parse bodies with zod: check array lengths and body size before the full parse;
  * `app/mcp/route.ts:535-536`: check `content-length` and stream with a byte limit before `request.text()`;
  * `package.json`: the zod disposition (L2).
* **Acceptance:**
  * On the local Worker, a 2 MB ledger POST with an oversized `trips` array is rejected quickly, with peak memory growth under 50 MB. Today it takes 1.77 s and 105 → 828 MB.
  * `/mcp` refuses oversized bodies without buffering them.
  * D1, R2 and unknown errors return 500 or 503 with a retry message. HTTP 400 is used only for validation.
* **Regression tests:** one API test with an oversized array that asserts the status and a bounded error body, and one test per error class in `failure()`. The payload generators used by this review are withheld from the public repository and are available to maintainers on request.
* **Historical compatibility:** none.
* **Migration and rollback:** none; revert.
* **Parallelisable:** yes.

### Phase 2 · Financial foundations (no liability changes)

#### 2.1 · Independent oracle and frozen reference fixtures · supports F1–F7, D1–D5, OPUS-01, OPUS-02 · M

* **Objective.** Expected per-person results come from an independent implementation, for every calculation-rule version, before any allocation code changes.
* **Files:**
  * new `tests/oracle/`: port the rational-arithmetic logic of `evidence/finance/oracle.py`, or run it in CI;
  * new `tests/fixtures/contracts/<version>/`;
  * a CI job.
* **Acceptance:**
  * For each rule version, the frozen per-person vectors reproduce exactly on current main.
  * The oracle job runs at least 1,000 seeded fixtures per class (equal, percentages, units, named adjustments, FX, offers) and checks these properties:
    * conservation;
    * key-permutation invariance;
    * roster-append invariance (for stored results, once 2.2 exists);
    * per-line offer vectors.
  * Known defects are kept on an expected-failure list. Each entry flips to a blocking assertion when its fix lands.
* **Regression tests:** this package is tests.
* **Historical compatibility:** it freezes every existing version's behaviour, so CI fails any PR that changes an old version's output.
* **Migration and rollback:** none.
* **Parallelisable:** yes, from day one.

#### 2.2 · Allocation snapshots · F4 (history), F3 · L

* **Objective.** Store each accepted expense's per-person shares at save time and read them back. No later code, roster or key-order change can then move them.
* **Files:**
  * a new additive D1 migration, for example `drizzle/0021_allocation_snapshots.sql`;
  * `lib/store.ts`: write in the same D1 batch as the trip compare-and-set write;
  * `lib/model.ts`: balances read snapshots when present;
  * `lib/calculation-health.ts`;
  * the roster guard (`checkRosterAllocation`).
* **Acceptance:**
  1. Every posted or financially edited expense gets a snapshot: `{tripId, expenseId, revision, contract, settlementCurrency, total, sharesByMember, inputsDigest, appVersion}`.
  2. **Backfill.** Each existing expense's snapshot is its currently displayed shares, so no liability changes by construction. Entries that cannot be computed are listed as "needs review" with no snapshot.
  3. **Verification.** For every trip, balances from snapshots equal today's recomputed balances, with zero tolerance.
  4. **With reads switched to snapshots:**
     * adding Cara after ten ordinary two-person meals succeeds (F4);
     * renaming an entry and reversing its percentage keys leaves a settled debt at zero (F3).
  5. Non-financial edits keep the snapshot. Financial edits create a new one under the current rule, after the existing impact confirmation.
* **Regression tests:**
  * migration on a fresh and on the previous schema;
  * backfill zero-diff on the oracle corpus;
  * F4 and F3 journey tests (API, plus one browser test);
  * a test that turning the read flag off restores today's results exactly.
* **Historical compatibility:** none affected. Snapshots freeze what users already see.
* **Migration:**
  * the additive table;
  * an idempotent, resumable backfill;
  * flags `ALLOCATION_SNAPSHOT_WRITE` and `ALLOCATION_SNAPSHOT_READ`;
  * reads fall back to recomputation for any entry that has no snapshot.
* **Rollback:** turn `READ` off; the table stays. Keep `WRITE` on once enabled. If it is ever turned off, re-run the backfill before turning `READ` back on.
* **Narrower fallback.** If snapshots cannot ship within the release window, F4 alone can be fixed by freezing each expense's tie basis: its ordered member list, or its length if the roster is append-only. Backfill it from today's roster, which is zero-diff by construction, and have tie rotation use it. This is still a contract change: it needs 2.1's zero-diff proof. It does not fix F3 and does not protect against future rule edits.
* **Parallelisable:** the table, write path and backfill can proceed alongside Phase 1. The read switch changes the money path, so it goes through the merge queue alone.

#### 2.3 · Read-only reconciliation report · detection for F1, F2, F3, F6, D1, R01 and OPUS-02 · M

* **Objective.** Measure, without writing anything, how many accepted entries each known defect class touches, per trip and per person. Owners get a count, not a change.
* **Files:**
  * new `scripts/reconcile.mts`, run by operators against a backup copy or with a read-only binding;
  * checks shared with `lib/calculation-health.ts`;
  * optionally, an owner-visible notice: "N entries were calculated with an older rule".
* **Acceptance:**
  * For each class it reports entries, trips, people, the largest per-person difference and the total difference.
  * Read-only access guarantees it writes nothing.
  * It reproduces this review's fixture counts.
  * Once 2.2 exists, recomputation under each pinned rule equals the snapshots.
* **Regression tests:** a fixture database with known counts.
* **Historical compatibility:** read-only.
* **Migration and rollback:** none.
* **Parallelisable:** after 2.1.

#### 2.4 · Currency model and limits · OPUS-01, F5 · M

* **Objective.** One currency table holds the quantum, display decimals and per-entry and per-payment limits, and every writer, reader and formatter uses it. Ordinary amounts in VND, IDR, KRW, COP, CLP and ARS can be recorded and settled.
* **Files:**
  * `lib/model.ts:85,999,1093`;
  * `lib/adjustments.ts:22`;
  * `lib/amount-text.ts:13`;
  * `public/offline-capture.js:27,170`;
  * `app/mcp/route.ts:22,235`;
  * `lib/receipt-ai.ts:87,131` (the provider schema);
  * `lib/receipt-proposals.ts`, `lib/unsaved-entry.ts` and `lib/import-ledger.ts`;
  * `lib/money-format.ts`;
  * `lib/financial-format.ts`: bump the format to 6.
* **Acceptance:**
  * These four cases succeed end to end:
    * the ₫1,500,000 dinner;
    * the Rp 2,000,000 receipt in a GBP trip;
    * EUR receipts up to €200 in a VND trip;
    * the suggested ₫1,200,000 repayment.
  * Every writer enforces the same limit for the same currency. A parameterised boundary test (limit and limit + 1, per writer and per currency) proves it.
  * The limits keep every trip total within `Number.MAX_SAFE_INTEGER` in hundredths. With at most 1,000 expenses and 1,000 payments per trip (`lib/model.ts:416-417`), a per-entry limit up to about 4.5 × 10¹² hundredths is safe. Otherwise, move aggregation to BigInt.
* **Regression tests:** the currency-matrix boundary test, and E2E tests for the four cases.
* **Historical compatibility:** no stored amount changes. All existing amounts are within the old cap.
* **Migration:** expand before use, in two releases:
  1. The server and every writer accept the new limits, with the format bump.
  2. The UI allows entering amounts above the old cap.
* **Rollback:** rolling back step 2 is safe. Rolling back step 1 is unsafe once larger amounts exist, because the older server would reject those trips. Roll forward instead.
* **Parallelisable:** after 1.5.

### Phase 3 · Financial correctness (new rule version; new or financially edited entries only)

#### 3.1 · Allocation contract, next version · F1, F4 (new entries), F3, F2, F6 (server warning) · M–L

* **Objective.** One new calculation-rule version that:
  * stores equal intent as membership;
  * breaks ties over the people on the expense, in trip-member order;
  * applies exact FX to named adjustments by default;
  * flags, but does not refuse, shares for people absent on the date. People do sometimes pay for absent friends.
* **Files:**
  * `lib/model.ts`: `expenseShares`, `percentageShares`, `receiptTieOrder`, `remainderOffset` and the rule registry;
  * `lib/adjustments.ts`;
  * `components/share-split.tsx`;
  * `lib/expense-fx-review.ts`;
  * `lib/financial-format.ts`.
* **Depends on:** 2.1, 2.2, 2.3.
* **Acceptance:**
  * £600 split three ways gives £200 each, stored as equal membership.
  * The property tests show that ties never depend on roster length or key order.
  * Named adjustments on new foreign receipts follow `exact-fx-v1` semantics.
  * Absent-member shares show a warning.
  * Every older rule version reproduces its frozen fixtures exactly.
  * The new version is stamped only on new or financially edited entries.
* **Regression tests:** the oracle vectors for the new version. The F1, F2 and F3 expected-failure entries flip to passing.
* **Historical compatibility:** older entries keep their version and their snapshot. Re-saving an unchanged entry keeps its version.
* **Migration:** a new rule identifier and a format bump. Ship the reader one release before enabling stamping by flag.
* **Rollback:** turn the stamping flag off. Keep the reader.
* **Parallelisable:** with 3.2. They share one rule version and one format bump, so coordinate.

#### 3.2 · Offer and discount contract · D1, D4, D2, D3, D5 · L

* **Objective.** Implement the recorded rules in [FINANCIAL_CROSSCHECK.md §6](FINANCIAL_CROSSCHECK.md#6-promotion-semantics):
  * per-use savings stay inside each use;
  * a sibling's allocation is kept, or the person is asked;
  * named credits apply before whole-bill percentages and are disclosed by name;
  * the readiness check runs the same allocation as the server;
  * one adjustments list.
* **Files:**
  * `lib/offer-rules.ts` (`pairSavings` beyond `highest-lowest`);
  * `lib/adjustments.ts`;
  * `lib/adjustment-preview.ts:51-68` (the baseline becomes the saved receipt);
  * `lib/expense-readiness.ts:60-110`;
  * `components/adjustment-editor.tsx`;
  * `components/trip-app.tsx` (copy at 3785, and the legacy Discount field);
  * `lib/receipt-offer-proposals.ts`.
* **Acceptance:**
  * The eleven cases in §6 produce the "Expected" column, or the documented behaviour for the ambiguous case.
  * Preview deltas equal the saved result.
  * A negative share appears as a checklist item before Save.
  * A non-zero legacy Discount is shown as a row in the list.
  * Two identical savings produce a warning.
* **Regression tests:** per-line vectors from 2.1. The 1.6 refusals are replaced by passing vectors.
* **Historical compatibility:** older entries keep `scoped-adjustments` or `receipt-offers` and their snapshots. Package 2.3 lists affected entries for review through 3.3.
* **Migration and rollback:** as 3.1, sharing its version.
* **Parallelisable:** with 3.1. It touches different functions.

#### 3.3 · Authorised correction ("Review calculation") · flagged historical entries · M

* **Objective.** An authorised member can review an entry calculated under an older rule and explicitly accept a recalculation.
* **Model:** the existing "Review FX rounding" flow (`lib/expense-fx-review.ts`).
* **Acceptance:**
  * It shows old and new amounts per person, the effect on balances and on recorded payments, and, for settled holidays, the residual ("Ben would owe Ana £0.04").
  * It defaults to "Keep as is".
  * It records a history event containing both versions.
  * Nothing is ever applied in bulk without each entry being listed and chosen.
* **Historical compatibility:** this is the only path that changes an accepted liability, and only with explicit consent.
* **Migration:** a new history event type.
* **Rollback:** revert. Recorded corrections remain valid entries under the new version.
* **Parallelisable:** after 3.1 and 3.2.

### Phase 4 · Reliability, recovery and receipts

#### 4.1 · One recovery store · O5, O6, O7, R02, U10 · M–L

* **Objective.** Generalise TT-07 (`lib/unsaved-entry.ts:35-211`).
  * Records are keyed by (account, trip, kind, entity id). The kinds are new expense, expense, payment and receipt draft.
  * A record is cleared only on an equal server acknowledgement, an explicit discard of that record, or sign-out.
  * Resume re-reads and runs the existing three-way merge (`lib/expense-merge.ts`). A resumed payment needs a fresh Review.
* **Files:**
  * `lib/unsaved-entry.ts`;
  * `components/trip-app.tsx` (the exclusions at 2091, and the editors);
  * `components/payment-editor.tsx`;
  * the receipt editor;
  * `components/auth-recovery.tsx`: after a session revocation, offer Sign in for the same account and keep editors open.
* **Acceptance:** a reload, or a closed browser context standing in for an OS kill, during each kind of edit restores the fields. A record never restores into another account. U10's second discard prompt is gone.
* **Regression tests:** one browser test parameterised over the kinds, and unit tests for the clearing rules.
* **Historical compatibility:** no server data.
* **Migration:** convert existing TT-07 keys once, and keep the originals until a later release.
* **Rollback:** older code ignores the new keys.
* **Parallelisable:** after Phase 1's `trip-app.tsx` changes.

#### 4.2 · Unambiguous write outcomes and device data lifecycle · OPUS-08, OPUS-09 · M

* **Objective:**
  * A lost response reads as "Checking whether it saved…" and is resolved by a re-read.
  * Retries are idempotent.
  * Photos are neither orphaned nor uploaded twice.
  * Device data is protected while in use and removed on sign-out.
* **Files:**
  * `lib/client-ledger.ts` (an idempotency key per save);
  * `app/api/ledger/route.ts`, `app/api/offline-expenses/route.ts` and `app/api/receipt/route.ts`;
  * `lib/offline-store.ts` and `components/offline-capture.tsx`: call `navigator.storage.persist()` on opt-in and report the result;
  * the sign-out path.
* **Acceptance:**
  * After a simulated lost response, the UI never says "hasn't been saved" for a committed write.
  * A replay creates exactly one expense and one image.
  * Sign-out warns about unsynced entries ("3 entries haven't synced. Sign out anyway?"), then removes the account's local data.
* **Regression tests:** a lost-response browser test that aborts after the server commits, and an offline replay test in the service-worker project.
* **Historical compatibility:** none.
* **Migration:** additive idempotency storage.
* **Rollback:** revert.
* **Parallelisable:** yes.

#### 4.3 · Receipt reconciliation follow-ups · R04, R05, U2, OPUS-10, OPUS-11 · M

* **Files:**
  * `lib/receipt-scan.ts`: tip separation at 158–169, warning removal at 194–197, and updating `mappedTo` on Apply;
  * `lib/receipt-ai.ts:553-556`;
  * `components/receipt-scan-review.tsx:139`: a positive difference offers "Add a charge or tip";
  * `components/trip-app.tsx`: R05 keeps item mode after "Add item"; the wording at 1535;
  * `components/receipt-photo-viewer.tsx`: on `onError`, show "Photo unavailable" and open no dialog;
  * `lib/receipt-offer-proposals.ts`: list AI-applied offers that span different buyers under "Confirm when saving".
* **Acceptance:** the receipt specialist's 23-case model matrix, plus four new cases, pass with the behaviours above.
* **Regression tests:** port a subset of `evidence/receipt/model-matrix.mts` as unit tests.
* **Historical compatibility:** stored `mappedTo: "unmapped"` on lines already applied stays. "Applied" is derived at read time from the adjustment link.
* **Migration and rollback:** none; revert.
* **Parallelisable:** yes.

#### 4.4 · Retention and redaction · C03 · M (after L3)

* **Files:**
  * `lib/account-security.ts:196`: make the deletion snapshot minimal;
  * read-time redaction in the activity and export paths;
  * the deletion copy in `components/account-security.tsx`;
  * `docs/operations.md`.
* **Acceptance:** after deletion, other members' activity and exports show no email, bank text or payment handles of the deleted account. Existing deletion events are redacted at read time. The copy matches the behaviour.
* **Historical compatibility:** append-only history is not rewritten, because triggers make rewriting the wrong tool. Redaction happens at read and export time.
* **Migration:** none, or an additive redaction list.
* **Rollback:** a rollback would expose unredacted fields again, so treat it as a privacy incident and roll forward.
* **Parallelisable:** yes.

### Phase 5 · UX and accessibility for broad release

#### 5.1 · Money display and status wording · U4, OPUS-04, OPUS-14, U7 (formats) · S–M

* **Files:**
  * `app/globals.css:415-417` (`.stat` overflow), 1022–1025 and 1092–1095 (the grid);
  * `lib/money-format.ts`, a single formatter using 2.4's table;
  * `components/payment-editor.tsx:40,64`;
  * `components/trip-app.tsx:2559,3340,3346`.
* **Acceptance:**
  * No amount wraps inside a number at 320–430 px in en, fr or de, at 100% or 200% text.
  * Averages and the payment editor show whole yen.
  * Payment review uses the same format as the settlement list in each locale.
  * Rows show the FX source or "Paid by …".
  * The outstanding total has neutral styling.
* **Regression tests:** one layout test parameterised over locales and widths, and formatter unit tests.
* **Historical compatibility, migration and rollback:** display only; none; revert.
* **Depends on:** 2.4. It can start with `currencyQuantum`.

#### 5.2 · Wayfinding and large text · U3, OPUS-13, A3, U8, A4 · M

* **Files:**
  * `app/globals.css` (breakpoints at 453 and 1034);
  * `components/trip-summary.tsx`: collapse the hero and stat cards on secondary sections;
  * `components/trip-app.tsx`: Travellers grouping and a skip link;
  * `components/bill-view.tsx`.
* **Acceptance:**
  * At 320×568 and 844×390, the selected section's heading is on the first screen.
  * Section navigation is visible on the first landscape screen, and stays reachable on desktop after scrolling.
  * At 200% text, navigation labels do not overlap, and the editor footer takes no more than 25% of the viewport.
  * Bill navigation fills its width.
  * A skip link is the first Tab stop.
* **Regression tests:** extend `main-layout.spec.ts` and `expense-layout.spec.ts`; no new spec files.
* **Historical compatibility, migration and rollback:** none; revert.
* **Parallelisable:** coordinate with 5.1, which shares the CSS.

#### 5.3 · Itemised allocation controls · OPUS-12 · M

* **Files:** `components/share-split.tsx`, `components/trip-app.tsx:3807` and `components/expense-item-row.tsx`.
* **Acceptance:**
  * Collapsed rows name the people ("Everyone", "Alice", "Alice, Ben +1").
  * "Only this person" and "Same as line above" exist.
  * The 45-line, three-buyer journey takes 40 or fewer actions.
  * Allocation results are unchanged.
* **Regression tests:** assert the controls and the participants they produce. Do not assert exact tap counts.
* **Historical compatibility, migration and rollback:** none; revert.
* **Parallelisable:** in the hotspot queue.

#### 5.4 · Errors, focus and screen state · U9, A5, D3 (placement), U5, A6, U6, A1, A2, U11 · M

* **Files:**
  * the editor error block (`components/trip-app.tsx:3981-3985`) and `components/editor-footer-reveal.ts`;
  * `components/trip-details.tsx` and `components/trip-controls.tsx`;
  * `components/use-account-resource.ts` and `components/use-live-refresh.ts`;
  * `components/account-activity-panel.tsx`;
  * `components/auth-panel.tsx`;
  * contrast and `aria-controls` targets.
* **Acceptance:**
  * Whitespace-only names are refused on the client, with an associated error and focus on the field.
  * Server save errors appear in view and are announced.
  * A failed first load shows an error with Retry, never onboarding, and clears after a successful refresh.
  * A focused Retry keeps focus, or focus moves to a sensible target.
  * Back closes an open editor, with the dirty guard.
  * For invitations, "Create an account or sign in" leads to registration.
  * axe is clean on five screens in both themes.
* **Regression tests:** extend the existing keyboard and modal specs, and add an axe job.
* **Historical compatibility, migration and rollback:** none; revert.
* **Parallelisable:** in the hotspot queue.

#### 5.5 · Localisation completeness · U7 (strings) · M

* **Files:**
  * `lib/ui-french.ts`, `lib/ui-german.ts`, `lib/ui-spanish.ts` and `lib/ui-copy.json`;
  * JSX literals such as `components/adjustment-editor.tsx:241-316`;
  * concatenations such as `components/trip-app.tsx:2569`;
  * `components/interface-language.tsx`.
* **Acceptance:** a CI catalogue check, built from `evidence/ux/scripts/i18n-static.mts`, reports no missing keys and no raw JSX literals on the core screens. Until it does, es, fr and de are labelled "beta" in the picker.
* **Historical compatibility, migration and rollback:** none; revert.
* **Parallelisable:** yes.

### Phase 6 · Release hardening

#### 6.1 · Test and CI matrix · M

* Run the WebKit project in CI, with mobile emulation profiles as well as desktop.
* Add a real-API browser project for the money journeys, using the in-process Worker as `receipt-money.spec.ts` already does.
* Add an offline project with service workers allowed.
* Enforce the required case count, including the previous-bundle cases (`TRIPTAB_PREVIOUS_URL`).
* Run the oracle job (2.1), the axe job (5.4) and the i18n check (5.5).
* Rewrite the tests that pin defects:
  * `tests/receipt-amount-input.test.ts:37-41`;
  * `tests/roster-allocation.test.ts:26-40`, which gains the positive F4 case.

#### 6.2 · Documentation and runbooks · C02, C06 · S

* The README says to apply every file in `drizzle/` in order.
* Describe updates once and accurately: silent `skipWaiting`, or implement the prompt the README promises.
* `docs/operations.md` covers:
  * gateway header verification (F-05);
  * deletion and retention;
  * the reconciliation report;
  * the snapshot flags;
  * rollback steps for each flag.

#### 6.3 · Release-candidate gate · M

* One candidate SHA.
* Migrations rehearsed on a fresh schema and on the previous schema.
* Backup and restore tested, with D1 and R2 consistent.
* The reconciliation report shows zero unexplained differences.
* Device checklist signed (L4).
* F-05 signed off (L1).
* Dependency disposition recorded (L2).
* Alerts for:
  * failed sync;
  * validation conflicts;
  * duplicate postings;
  * stuck receipt queues.

  Alerts must not log private receipt content.

## 5. Finding → package index

| Package | Findings |
|---|---|
| 1.1 | O1, O2, O3, O5 (interim), O7 (interim) |
| 1.2 | U1 |
| 1.3 | F6 |
| 1.4 | R01 |
| 1.5 | OPUS-01, F5 (interim) |
| 1.6 | D1 (containment), D2 (copy) |
| 1.7 | F7, OPUS-02, OPUS-03 |
| 1.8 | OPUS-06, C01, OPUS-07 |
| 1.9 | OPUS-05, C05 (zod), C04 |
| 2.1 | Supports every F, D and OPUS-01/02 test |
| 2.2 | F4 (history), F3 |
| 2.3 | Detection for F1, F2, F3, F6, D1, R01, OPUS-02 |
| 2.4 | OPUS-01, F5 |
| 3.1 | F1, F4 (new entries), F3, F2, F6 (server warning) |
| 3.2 | D1, D2, D3, D4, D5 |
| 3.3 | Authorised correction of flagged entries |
| 4.1 | O5, O6, O7, R02, U10 |
| 4.2 | OPUS-08, OPUS-09 |
| 4.3 | R04, R05, U2, OPUS-10, OPUS-11 |
| 4.4 | C03 |
| 5.1 | U4, OPUS-04, OPUS-14, U7 (formats) |
| 5.2 | U3, OPUS-13, A3, U8, A4 |
| 5.3 | OPUS-12 |
| 5.4 | U9, A5, D3 (placement), U5, A6, U6, A1, A2, U11 |
| 5.5 | U7 (strings) |
| 6.2 | C02, C06 |
| L1, 6.3 | F-05 |
| L2 | C05 (rest) |

All 59 findings and the F-05 gate are covered.

## 6. Minimum changes for release, in order

**For an invited beta (Gate A):**

1. Phase 1 complete: 1.2, 1.3, 1.5, 1.6, 1.1 and 1.4 through the `trip-app.tsx` queue, with 1.7, 1.8 and 1.9 in parallel.
2. L1 (F-05) verified and L2 recorded.
3. 2.1 in CI.
4. 2.4, or trip creation limited to currencies where the cap does not bind.
5. 2.2, or F4 documented as a known limitation.
6. The core items of the device checklist.

**For public release (Gate B), additionally:**

1. 2.2 and 2.4, with no fallbacks.
2. 2.3 run with zero unexplained differences.
3. 4.1 and 4.4 (after L3).
4. 5.1 and 5.2, with A3 and U4 fixed. Then 5.5, or the beta label on es, fr and de.
5. A recorded decision on each remaining P2: 3.1 (F1), 3.2 (D2 and D4), 5.3 (OPUS-12), 4.2 and 4.3. Recommended: fix 3.1 and 3.2 before broad rollout, and accept 5.3 for a short period with an owner.
6. 6.1–6.3 passed on one SHA, including the full device checklist and WebKit CI.
