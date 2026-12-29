# Release acceptance matrix

The results below describe the audited revision. See the [current engineering matrix](ENGINEERING_MATRIX.md) for merged implementation, remaining checks and live release blockers. A change in implementation status does not certify either release gate.

Commit audited: `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`. This matrix turns [FINAL_REMEDIATION_PLAN.md](FINAL_REMEDIATION_PLAN.md) into checkable release criteria.

**Revised on 13 December 2026** after a maintainer review on PR #102. The matrix now follows the [reconciled priorities](CONSOLIDATED_FINDINGS.md#reconciled-priorities) and the plan's revised [release gates](FINAL_REMEDIATION_PLAN.md#22-release-gates):

* F4 and the amount cap no longer accept fallbacks at Gate A.
* Gate A requires every Phase 1 package, including O3, OPUS-03, OPUS-06 and OPUS-07, and package 4.2.
* Gate B requires the packages listed in [plan §6](FINAL_REMEDIATION_PLAN.md#6-minimum-changes-for-release-in-order), including 3.1, 3.2, 5.1 and 5.2. Rows they close are now R.
* HIST and AUTHZ are corrected to FAIL.
* The reconciliation row is split into the baseline (2.3a) and the verification (2.3b). New rows cover snapshot writes, fencing, rollback, the shared new rule, authorised correction, the withheld diagnostics and product decisions.
* The CI rows use [CI run 49157890190](evidence/tests/ci-run-49157890190.log).

**Amended on 13 December 2026 (F2).** F2 is required at Gate B in both scopes, same-currency and foreign, under the rounding policy approved in [plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval). It was previously a decision (D). The RULE, ORACLE, CONS and DECISIONS rows are aligned with that decision. The historical safeguards (HIST, CORRECTION and ROLLBACK) are unchanged.

**Amended on 13 December 2026 (ties).** The product owner approved deterministic, expense-specific remainder tie-breaking based on immutable member identities ([plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval)). A new TIES row holds its release criteria, and the RULE and DECISIONS rows are aligned.

**Amended on 14 December 2026 (allocation order).** The product owner confirmed that remaining units go in descending order of exact fractional remainder and that the ranking decides only between identical remainders. Both approved decisions have a review date of 13 December 2027 and must be reviewed before Gate B approval if that comes first. The TIES and DECISIONS rows are aligned.

## Legend

**Gates:**

* **A**: invited beta.
* **B**: public release.

**Requirement codes:**

* **R**: required.
* **R\***: required in the limited form named in the cell. The full criterion applies at the next gate.
* **D**: a decision is required: fix it, or accept it in writing with an owner, rationale, compensating control and review date.
* **—**: not required at this gate.

**Status at the audited commit:**

* **FAIL**: the defect is present.
* **PASS**: verified to hold.
* **UNVERIFIED**: not established by this review.
* **OPEN**: work not yet done.

Every FAIL row names the evidence that will show it fixed. Where a test is named, it should run in CI on the candidate SHA. "Real API" means the browser test reaches the production API code through an in-process Worker, not a hand-written fixture.

Each PASS names its source: this review's local runs, the specialists' tests, or CI run 49157890190 on PR #102, which tested the audited application code. None of these is physical-device evidence.

## 1. Financial correctness

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| F4 | After 10 ordinary two-person meals, adding an unrelated traveller succeeds and no accepted share moves | Real-API journey test; RECON shows zero unexplained per-entry, per-person differences | R (2.2's full sequence) | R | FAIL |
| F6 | "Whole bill" selects only travellers present on the purchase date; absent people are marked. With nobody present, no one is preselected and the editor asks. | Unit test (the F6 case); browser tests for the marker, a multi-item bill, join and departure dates, a retired traveller, the nobody-present case and a deliberate override | R | R | FAIL |
| D1 | No custom multi-use offer can pool savings across uses. Until per-use savings ship, such offers are refused at every write boundary (web editor, server validation, MCP, import), and unrelated edits to existing entries still save. Then each line is correct. | Per-line vectors for the three D1 cases | R\* (refusal, package 1.6) | R (3.2) | FAIL |
| OPUS-01 | An amount is never silently truncated; over-limit input stays visible with a message | Browser test (VND 1500000) | R | R | FAIL |
| OPUS-01 / F5 | ₫1,500,000 dinner, Rp 2,000,000 receipt in a GBP trip, EUR receipts up to €200 in a VND trip and a ₫1,200,000 repayment all post. Suggested transfers stay recordable, including for aggregate debts above one payment's limit or the payer's remaining capacity. | Currency-matrix boundary test across every writer; FENCE-COMPAT; E2E for the 4 cases | R (2.4 behind 2.2's fence; a currency restriction is not a substitute) | R | FAIL |
| F1 | An equal whole-bill split charges equal money (£600 ÷ 3 = £200 each) on new entries | Oracle vectors for the new rule version | — | R (3.1) | FAIL |
| F2 | Named adjustments on same-currency and on foreign receipts follow the approved rounding policy (plan §2.5): exact individual entitlements are combined before one final rounding, the exact total is preserved, remainder units are distributed deterministically, and no share depends on serialization or participant order. It applies to new or financially edited entries under the new rule; accepted entries change only through CORRECTION. | Oracle vectors for the new rule in both scopes: all 1,102 named-adjustment fixtures of this review's corpus admissible, including the 36 same-currency and 191 foreign cases; seed 1001's fixture 1193 gives £286.70 each; permutation tests by stable member identity; the 2.3 report flags existing entries in both scopes, judged per person rather than by conservation | — | R (3.1, both scopes) | FAIL. 227 of 1,102 scored fixtures are inadmissible: 36 same-currency and 191 foreign ([f2-named-rounding.log](evidence/finance/f2-named-rounding.log)). The existing `exact-fx-v1` resolves the 191 foreign cases and cannot reach the 36. |
| F3 | A rename plus reordered percentage keys never reopens a settled debt; a non-financial edit never moves a posted share | Real-API test; key-permutation property test; integrity regression | R (closed by 2.2) | R | FAIL |
| F7 | An ambiguous "Shared by" cell never creates a traveller without confirmation; the preview shows per-person shares | Import test with the F7 sample | R | R | FAIL |
| OPUS-02 | Imports into whole-unit currencies refuse sub-unit amounts, with the row number, and split shares in whole units (¥1,000 shared by three: ¥334, ¥333, ¥333) | Import tests (JPY sub-unit; ¥1,000 ÷ 3) | R | R | FAIL |
| OPUS-03 | Exporting and re-importing a 200-entry trip reproduces names, notes, per-entry shares and settlements exactly; CSV escaping is reversible | Round-trip test, compared per entry and per member ID | R | R | FAIL |
| D2 | Wherever named credits and whole-bill percentages coexist, the editor states the precedence and names the credits | Browser assertion | R\* (copy, package 1.6) | R (3.2) | FAIL |
| D4 | Editing one grouped offer keeps or asks about a sibling's manual allocation; preview deltas equal the saved result | Unit and browser test | — | R (3.2) | FAIL |
| D3 | An edit that would make a share negative appears in the checklist before Save | Unit test of `expenseSaveBlockers` | — | R (3.2) | FAIL |
| D5 | New entries have one adjustments list; identical savings from two controls produce a warning | Unit test | — | R (3.2) | FAIL |
| ORACLE | Observed behaviour is frozen for all eight named rules and for the legacy (no-rule) mode, separately from independently derived expected policy. Vectors are compared per entry and per member ID. At least 1,000 seeded fixtures per class, including cancelling errors and settled multi-entry trips. Named adjustments are covered in both scopes, same-currency and foreign, with independent single-rounding references and permutation tests by stable member identity. | CI job (2.1) | R | R | OPEN. This review's generated run exercised four named rules; a separate F2 run exercised `exact-fx-v1` on named adjustments. |
| BASELINE | Before any backfill, a pinned read-only baseline on an authorised copy records each entry's input order, roster, weights, FX, rule context and current per-person result, labelled "current as of". Entries whose earlier result is unknown are listed separately. | Baseline report (2.3a) | R | R | OPEN |
| RECON | Before authoritative reads, every entry has a revision and there are zero unexplained per-entry, per-person differences, checked across the browser, exports, invitations, settlements, offline sync and MCP | Verification report (2.3b) | R | R | OPEN |
| SNAPSHOT-WRITES | Allocation revisions are immutable and server-owned. A write that creates a revision or moves the active pointer commits atomically with the trip's compare-and-set; a failed compare-and-set, including one that updates zero rows, leaves revisions unchanged. | 2.2 regression tests: concurrent writers, older open tabs, undo, reuse of an entry ID, restore from backup, metadata-only edits | R | R | OPEN |
| RULE | 3.1 and 3.2 define one immutable new rule and one format bump. The new rule applies the approved rounding policy (plan §2.5) to named adjustments in both scopes, and breaks remainder ties by the approved ranking of immutable expense and member IDs (TIES). Every older rule, including `exact-fx-v1`, reproduces its frozen fixtures, and the new rule is stamped only on new or explicitly financially edited entries. Accepted liabilities change only through CORRECTION. | Oracle job (2.1) with the new rule's vectors and permutation tests | — | R | OPEN |
| TIES | Under the new rule, remaining units go in descending order of fractional remainder, compared in exact arithmetic, never floating point. Only identical remainders follow the approved ranking (plan §2.5): a versioned, deterministic, expense-specific order derived from the immutable expense ID and member ID, defined precisely in the financial contract. The same expense gives identical per-member shares on every client and server, through MCP and offline sync, after export and re-import, and after a restore. Retries and financially equivalent edits keep the expense ID. Adding an unrelated participant changes no existing allocation. No member, including the lowest member ID, is systematically favoured. | Package 3.1's independent tests for unequal remainders, exact ties, permutation, reproducibility, distribution and historical compatibility; a reference written from the contract's text, sharing no code with TripTab, agrees on every remainder unit, tied or not | — | R (3.1) | OPEN. Approved on 13 December 2026, with the allocation order confirmed on 14 December 2026; the contract and tests are not written. Today's tie orders depend on roster length and list order (F4, F3). |
| CORRECTION | "Review calculation" approval is bound to the actor, their authority, the entry revision, the target rule and the exact before and after vectors. Stale reviews are rejected, recorded payments are kept, settled residuals are shown, both versions are recorded, and the default is "Keep as is". The existing FX review follows the same rules. No implicit upgrades or bulk corrections. | 3.3 tests; code review | — | R | OPEN |
| HIST | No accepted liability changes without an explicit per-entry review ("Review calculation") | F3 integrity regression; RECON; code review of 3.3 | R | R | FAIL. Through the API, a non-financial edit reopened a settled debt (F3; [e2e-counterexamples.log](evidence/finance/e2e-counterexamples.log)). No correction path exists yet; 3.3 must be the only one. |
| FENCE | Stale bundles are refused with HTTP 426 after every format bump | Existing fence tests, plus one per bump | R | R | PASS (existing fence tests; the previous-bundle cases ran in CI run 49157890190) |
| FENCE-COMPAT | Before snapshot-dependent roster changes or amounts above the old cap: compatible readers have shipped, and every writer that would recompute is refused with HTTP 426 before any mutation | Tests with the previous and the immediately preceding clients, stale tabs, draft recovery after a 426, MCP, import and offline sync (2.2 step 5, 2.4) | R | R | OPEN |
| ROLLBACK | Authoritative reads are turned off only before divergence, with a verified zero-difference report. After divergence, compatible readers stay and fixes roll forward. After activation, a missing, stale or conflicting revision triggers protected legacy handling or a read-only review, never a silent recalculation. | Runbook review; activation test with a missing and a stale revision | R | R | OPEN |
| CONS | Shares always sum exactly to the expense total | Oracle job | R | R | PASS on this review's fixtures (6,047 of 6,047 scored fixtures conserved). Conservation does not establish correct per-person liability: the 227 F2 results conserve their totals and are still inadmissible (F2). |

## 2. Data integrity, recovery and offline

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| O1 | Discard of a pending offline entry is a separate, destructive-styled target of at least 24×24 px, with visible spacing, and a confirmation or an in-memory Undo that restores the row and photo | Browser test in an offline project with service workers allowed | R | R | FAIL |
| O2 | "Try again" while offline and Escape on a dirty pending editor never discard input without asking | Browser test | R | R | FAIL |
| O7 | Closing an untouched editor never clears a stored draft | Unit and browser test | R\* (interim fix, package 1.1) | R | FAIL |
| O5 | Payment edits survive reload and same-account re-authentication | Browser test (4.1) | R\* (`beforeunload` only) | R | FAIL |
| R02 / O6 / U10 | Receipt allocations and photo-linked edits are recoverable; one edit gives one decision | Parameterised recovery test (4.1) | — | R | FAIL (R02 not reproduced; code supports it) |
| OPUS-08 | A lost response after commit is never reported as "hasn't been saved"; a corrected entry is never stranded; a replay creates exactly one expense and one image | Lost-response and replay tests (4.2); device checklist item 5 | R | R | FAIL |
| OPUS-09 | The offline opt-in requests persistent storage; sign-out warns about unsynced entries and removes the account's local data | Browser test (4.2); device checklist item 11 | R | R | FAIL |
| O3 | The offline save status is in view and announced | Browser assertion | R | R | FAIL |
| MIG | Every migration applies on a fresh and on the previous schema; health returns 200 | Migration rehearsal (6.3) | R | R | PASS locally (21 migrations, isolated D1). Needs rehearsal on the candidate. |
| BACKUP | A restore is actually rehearsed on the candidate, with D1 and R2 consistent | Restore rehearsal record | R | R | UNVERIFIED. No restore was rehearsed. The repository's backup tests pass (26 of 26, security specialist), but they are not a rehearsal. |

## 3. Receipts

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| R01 | With points to confirm, the first press reveals them and writes nothing; unmapped printed money lines need Apply or "Not part of this bill" | Browser test (variants A and B) | R | R | FAIL |
| R04 | Apply clears the stale prompt and updates `mappedTo` | Unit test | — | D | FAIL |
| R05 | "Add item" keeps item mode and focus during manual recovery | Browser test | — | D | FAIL |
| U2 | A missing photo shows "Photo unavailable" and opens no viewer | Browser test | — | D | FAIL |
| OPUS-10 | A user tip on top of printed service stays separate; a positive difference offers "Add a charge or tip" | Model test | — | D | FAIL (model level) |
| OPUS-11 | An AI-applied offer spanning different buyers is listed once with its scope | Model test | — | D | UNVERIFIED (theoretical) |
| HARDBLOCK | A printed-total mismatch still blocks saving | Existing tests | R | R | PASS (7 of 7 cases) |
| L5 | Recognition quality measured on a consented corpus of at least 50 receipts, with no paid calls outside the agreed budget | Evaluation report | — | R if receipt AI is advertised | UNVERIFIED (no provider key; no paid calls were made) |

## 4. Security and privacy

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| F-05 | The gateway strips or overwrites `oai-authenticated-user-*` on every inbound route, and the Worker is not reachable otherwise. If not guaranteed, the Worker requires a platform-verified signal. | Dated platform evidence, plus authorised staging results across every ingress class, the API, linking, receipt-owner checks and MCP. No production probing. | **R** | **R** | UNVERIFIED. Unknown keeps both gates blocked; confirmed impersonation is P0. |
| OPUS-05 | An oversized body is rejected quickly with bounded memory; `/mcp` refuses oversized bodies without buffering them | API test; local memory measurement | R | R | FAIL (1.77 s; 105 → 828 MB, a local process high-water mark) |
| C05 | Zod mitigated or upgraded (shared with OPUS-05, package 1.9). The five other runtime exclusions recorded as evidence-based dispositions. Current advisories, including React Server Components, re-checked against a live database and the candidate bundle. | Disposition record (L2) | R | R | OPEN |
| OPUS-06 | Non-owners cannot replace an unlinked or departed traveller's payment details; provenance is shown where links are shown; joiners confirm or clear inherited details; the checks hold through commit | Authorisation tests; browser assertion | R | R | FAIL |
| C01 | A URL for another provider is refused in a handle field | Unit test | R | R | FAIL |
| OPUS-07 | A used invitation shows nothing to a former member, and expiry applies to used invitations; address-restricted invitations need a verified matching email; the checks hold through commit | API tests | R | R | FAIL |
| C03 | After deletion, others' shared activity, entry downloads and exports omit the deleted member's structured email, bank text and handles; retain financial history under the 29 December owner policy | Native D1 API regression (4.4); [retention policy](../../operations.md#history-privacy-and-retention-design) | — | R | PASS in synthetic native D1 (#176/#184; [exact CI](https://github.com/Dessimat0r/triptab/actions/runs/52220611216)). Immutable evidence retained; hosted candidate acceptance separate. Free text, earlier downloads and backups are not erased. |
| C04 | Storage and unknown failures return 5xx with a retry message | Unit tests of `failure()` | R | R | FAIL |
| AUTHZ | Outsiders and former members are denied on every trip resource | Existing matrix plus the former-member invitation case | R | R | FAIL for former members: a used invitation still returns the live preview ([authz-matrix.log](evidence/security/logs/authz-matrix.log), line 58; OPUS-07). Outsiders: PASS (32 of 32 checks). |
| SESSION | Session revocation, expiry and cookie flags behave as documented | Existing tests | R | R | PASS (security specialist §5) |
| DIAG | The withheld diagnostic scripts stay private with a named custodian and recorded SHA-256 hashes. Public regression tests use safe inputs: a plainly oversized array without amplification payloads, and F-05 tests only in authorised staging. | Custodian record in [evidence/README.md](evidence/README.md#withheld-from-the-public-repository) | R | R | Custody: PASS. ConForza is the named custodian, the hashes are recorded and the scripts are not in the repository. Safe-input tests: OPEN (packages 1.9 and L1). |

## 5. UX and accessibility

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| U1 | Leaving Travellers leaves zero sharing panels and zero invite polls; a panel cannot invite to another trip. Switching trips during a list or create request never produces a link to another trip, and late responses are ignored. | Browser tests in both engines, asserting the created link's actual target | R | R | FAIL |
| U4 | No amount wraps inside a number at 320–430 px in en, fr or de, at 100% or 200% text | Parameterised layout test | — | R | FAIL |
| A3 | At 200% text, navigation labels do not overlap, and the editor footer is at most 25% of the viewport | Layout test; device checklist item 13 | R\* (device item 13: the offline Save button, its status and the payment Confirm button stay reachable at 200% text) | R | FAIL |
| U3 / OPUS-13 | The selected section is on the first screen at 320×568 and 844×390; navigation is reachable on landscape and desktop | Layout test | — | R | FAIL |
| U8 / A4 | Bill navigation fills its width; a skip link is the first Tab stop | Layout and keyboard specs (5.2) | — | R | FAIL |
| U7 | Payment review uses the settlement list's format in every locale; core screens are fully translated, or es, fr and de are labelled beta | Formatter test; CI catalogue check | — | R | FAIL |
| OPUS-04 / OPUS-14 | Whole-unit currencies are shown and edited in whole units; rows and the outstanding total do not suggest money is settled | Formatter tests; layout test (5.1) | — | R | FAIL |
| OPUS-12 | Collapsed item rows name the people, with "Only this person" and "Same as above" | Browser assertion | — | D | FAIL |
| A1 / A2 / A5 / A6 | axe clean on 5 screens × 2 themes; errors associated with fields; focus kept on refresh | axe CI job; keyboard specs | — | R if an AA claim is made, otherwise D | FAIL |
| U5 / U6 / U9 / U11 | As listed in plan package 5.4 | Layout and keyboard specs | — | D | FAIL |
| SAFEGUARDS | Payment Review, delete with Undo, change-impact confirmation, dirty-close guard and invitee history acknowledgement still present | Existing specs | R | R | PASS |
| OVERFLOW | No horizontal overflow at 8 viewports × 5 sections, at 100% and 200% text, in English and French | Layout sweep | R | R | PASS (Chromium) |

## 6. Platforms and devices

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| WEBKIT-CI | The browser suite's WebKit project runs green in CI, with mobile emulation profiles added | CI run on the candidate | R\* (desktop WebKit green; mobile emulation profiles at Gate B) | R | Desktop WebKit: PASS in CI run 49157890190 (320 of 320). Astra reported 319 of 320; its one failure did not recur there. This review did not run WebKit locally. Mobile emulation profiles: OPEN. |
| CHROMIUM-CI | The Chromium project is green | CI run | R | R | PASS in CI run 49157890190 (320 of 320). This review's local run: 317 passed and 3 skipped, because the previous-bundle URL was not set ([log](evidence/tests/browser-chromium.log)). |
| UNIT | The Node suite is green | CI run | R | R | PASS (1,729 of 1,729, locally ([summary](evidence/tests/unit-summary.log)) and in CI run 49157890190) |
| PREV-BUNDLE | Previous-bundle compatibility cases run with `TRIPTAB_PREVIOUS_URL` set; the required case count is enforced | CI configuration | R\* (the cases run; count enforcement at Gate B, package 6.1) | R | The cases run in CI, with none skipped in run 49157890190. Count enforcement: OPEN; the workflow does not check it. Skipped in this review's local run. |
| DEVICE-CORE | Physical-device checklist items 1, 2, 5, 6, 7, 11 and 13 ([checklist](evidence/offline/REPORT.md)) on a current iPhone (Safari, standalone Home Screen app) and an Android phone (Chrome, installed PWA), with OS and browser versions recorded. Items 5 and 11 need package 4.2. | Signed checklist | R | R | UNVERIFIED |
| DEVICE-FULL | All 15 checklist items, including 8-day storage survival, OS kill during each form, an update while editing, two windows and notification taps | Signed checklist | — | R | UNVERIFIED |
| SR | VoiceOver and TalkBack pass over navigation, the editor footer, the O1 actions, receipt review points and the payment Review | Signed checklist | — | R if an AA claim is made, otherwise D | UNVERIFIED |

Desktop WebKit results and CI runs never satisfy a device row.

## 7. Operations and documentation

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| C02 | The README says to apply every migration in `drizzle/` in order | Documentation review | R | R | FAIL |
| C06 | One accurate description of app updates | Documentation review | — | R | FAIL |
| RUNBOOK | `docs/operations.md` covers F-05 verification, the snapshot activation sequence and each flag's rollback limit, the reconciliation report, the restore rehearsal and retention | Documentation review | R (everything Gate A activates) | R | OPEN |
| DECISIONS | Each product decision in [plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval) has an owner and a recorded decision with rationale, compensating control and review date: offer grouping and precedence, attendance, rounding of named adjustments, remainder tie-breaking, FX bank charges, settlement limits, correction authority, destination ownership, retention, device disposal and release scope | Decision record | R (those a Gate A package depends on) | R | OPEN. Approved by the product owner on 13 December 2026 and recorded in plan §2.5 with their rationale and a review date of 13 December 2027, or before Gate B approval if that comes first: rounding of named adjustments, and remainder tie-breaking. Retention was approved by the owner on 29 December 2026 (preserve history, redact structured private details, no automatic purge); see [policy](../../operations.md#history-privacy-and-retention-design). Other decisions are tracked separately in [implementation status](IMPLEMENTATION_STATUS.md). |
| ALERTS | Alerts for failed sync, validation conflicts, duplicate postings and stuck receipt queues, without private content in logs | Staging test | — | R | UNVERIFIED |
| SHA | All criteria above verified on one candidate SHA | Release record | R | R | OPEN |
