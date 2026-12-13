# Release acceptance matrix

Commit audited: `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`. This matrix turns [FINAL_REMEDIATION_PLAN.md](FINAL_REMEDIATION_PLAN.md) into checkable release criteria.

## Legend

**Gates:**

* **A**: invited beta.
* **B**: public release.

**Requirement codes:**

* **R**: required.
* **R\***: required, but a containment named in the plan is acceptable at this gate.
* **D**: a decision is required: fix it, or accept it in writing with an owner, rationale and date.
* **—**: not required at this gate.

**Status at the audited commit:**

* **FAIL**: the defect is present.
* **PASS**: verified to hold.
* **UNVERIFIED**: not established by this review.
* **OPEN**: work not yet done.

Every FAIL row names the evidence that will show it fixed. Where a test is named, it should run in CI on the candidate SHA. "Real API" means the browser test reaches the production API code through an in-process Worker, not a hand-written fixture.

## 1. Financial correctness

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| F4 | After 10 ordinary two-person meals, adding an unrelated traveller succeeds and no accepted share moves | Real-API journey test; 2.2's backfill shows zero difference | R\* (2.2, or documented limitation) | R | FAIL |
| F6 | "Whole bill" selects only travellers present on the purchase date; absent people are marked | Unit test (the F6 case) and one browser assertion | R | R | FAIL |
| D1 | No custom multi-use offer can pool savings across uses: refused until per-use savings ship, then correct per line | Per-line vectors for the three D1 cases | R (refusal) | R | FAIL |
| OPUS-01 | An amount is never silently truncated; over-limit input stays visible with a message | Browser test (VND 1500000) | R | R | FAIL |
| OPUS-01 / F5 | ₫1,500,000 dinner, Rp 2,000,000 receipt in a GBP trip, EUR receipts up to €200 in a VND trip and a ₫1,200,000 repayment all post | Currency-matrix boundary test across every writer; E2E for the 4 cases | R\* (2.4, or creation limited to currencies where the cap does not bind) | R | FAIL |
| F1 | An equal whole-bill split charges equal money (£600 ÷ 3 = £200 each) on new entries | Oracle vectors for the new rule version | — | D (recommended: fix) | FAIL |
| F2 | Named adjustments on new foreign receipts use exact FX | Oracle vectors | — | D | FAIL |
| F3 | A rename plus reordered percentage keys never reopens a settled debt | Real-API test; property test (key permutation) | — | R (closed by 2.2) | FAIL |
| F7 | An ambiguous "Shared by" cell never creates a traveller without confirmation; the preview shows per-person shares | Import test with the F7 sample | R | R | FAIL |
| OPUS-02 | Sub-unit amounts in whole-unit currencies are refused at import, with the row number | Import test (JPY) | R | R | FAIL |
| OPUS-03 | Exporting and re-importing a 200-entry trip reproduces names, notes and shares exactly | Round-trip test | — | R | FAIL |
| D2 | Wherever named credits and whole-bill percentages coexist, the editor states the precedence and names the credits | Browser assertion | R (copy) | R | FAIL |
| D4 | Editing one grouped offer keeps or asks about a sibling's manual allocation; preview deltas equal the saved result | Unit and browser test | — | D (recommended: fix) | FAIL |
| D3 | An edit that would make a share negative appears in the checklist before Save | Unit test of `expenseSaveBlockers` | — | D | FAIL |
| D5 | New entries have one adjustments list; identical savings from two controls produce a warning | Unit test | — | D | FAIL |
| ORACLE | Independent oracle job: at least 1,000 seeded fixtures per class; frozen per-person vectors for every rule version | CI job (2.1) | R | R | OPEN |
| RECON | The read-only reconciliation report runs on a copy of production data with zero unexplained differences; affected-entry counts are recorded | Report output (2.3) | — | R | OPEN |
| HIST | No accepted liability changes without an explicit per-entry review ("Review calculation") | Snapshot zero-diff test; code review of 3.3 | R | R | PASS today (no correction path exists). Must stay true. |
| FENCE | Stale bundles are refused with HTTP 426 after every format bump | Existing fence tests, plus one per bump | R | R | PASS |
| CONS | Shares always sum exactly to the expense total | Oracle job (no counterexample found in this review) | R | R | PASS |

## 2. Data integrity, recovery and offline

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| O1 | Discard of a pending offline entry is a separate, destructive-styled target of at least 24×24 px, with a confirmation or an in-memory Undo that restores the row and photo | Browser test in an offline project with service workers allowed | R | R | FAIL |
| O2 | "Try again" while offline and Escape on a dirty pending editor never discard input without asking | Browser test | R | R | FAIL |
| O7 | Closing an untouched editor never clears a stored draft | Unit and browser test | R (interim) | R | FAIL |
| O5 | Payment edits survive reload and same-account re-authentication | Browser test (4.1) | R\* (`beforeunload` only) | R | FAIL |
| R02 / O6 / U10 | Receipt allocations and photo-linked edits are recoverable; one edit gives one decision | Parameterised recovery test (4.1) | — | R | FAIL (R02 not reproduced; code supports it) |
| OPUS-08 | A lost response after commit is never reported as "hasn't been saved"; a replay creates exactly one expense and one image | Lost-response and replay tests | — | R | FAIL |
| OPUS-09 | The offline opt-in requests persistent storage; sign-out warns about unsynced entries and removes the account's local data | Browser test; device checklist item 3 | — | R | FAIL |
| O3 | The offline save status is in view and announced | Browser assertion | — | D | FAIL |
| MIG | Every migration applies on a fresh and on the previous schema; health returns 200 | Migration rehearsal (6.3) | R | R | PASS locally (21 migrations, isolated D1). Needs rehearsal on the candidate. |
| BACKUP | An encrypted backup restores with D1 and R2 consistent | Restore drill | — | R | PASS for the repository's backup tests (26/26, security specialist). Production drill UNVERIFIED. |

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
| F-05 | The gateway strips or overwrites `oai-authenticated-user-*` on every inbound route, and the Worker is not reachable otherwise. If not guaranteed, the Worker requires a platform-verified signal. | Written platform confirmation plus a staging test that sends forged headers | **R** | **R** | UNVERIFIED (P0 if headers pass through) |
| OPUS-05 | An oversized body is rejected quickly with bounded memory; `/mcp` refuses oversized bodies without buffering them | API test; local memory measurement | R | R | FAIL (1.77 s; 105 → 828 MB locally) |
| C05 | Dependency disposition recorded; zod mitigated or upgraded; React advisories re-checked against a live database | Disposition record (L2) | R | R | OPEN |
| OPUS-06 | Non-owners cannot replace an unlinked traveller's payment details; provenance is shown where links are shown; joiners confirm inherited details | Authorisation tests; browser assertion | R | R | FAIL |
| C01 | A URL for another provider is refused in a handle field | Unit test | R | R | FAIL |
| OPUS-07 | A used invitation shows nothing after its member leaves; address-restricted invitations need a verified matching email | API tests | — | R | FAIL |
| C03 | After deletion, others' activity and exports contain no email, bank text or handles of the deleted account | API test after the L3 decision | — | R | FAIL |
| C04 | Storage and unknown failures return 5xx with a retry message | Unit tests of `failure()` | R | R | FAIL |
| AUTHZ | Outsiders are denied on every trip resource | Existing matrix | R | R | PASS (32 of 32 checks) |
| SESSION | Session revocation, expiry and cookie flags behave as documented | Existing tests | R | R | PASS (security specialist §5) |

## 5. UX and accessibility

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| U1 | Leaving Travellers leaves zero sharing panels and zero invite polls; a panel cannot invite to another trip | Browser test in both engines | R | R | FAIL |
| U4 | No amount wraps inside a number at 320–430 px in en, fr or de, at 100% or 200% text | Parameterised layout test | — | R | FAIL |
| A3 | At 200% text, navigation labels do not overlap, and the editor footer is at most 25% of the viewport | Layout test; device checklist item 13 | — | R | FAIL |
| U3 / OPUS-13 | The selected section is on the first screen at 320×568 and 844×390; navigation is reachable on landscape and desktop | Layout test | — | R | FAIL |
| U7 | Payment review uses the settlement list's format in every locale; core screens are fully translated, or es, fr and de are labelled beta | Formatter test; CI catalogue check | — | R | FAIL |
| OPUS-12 | Collapsed item rows name the people, with "Only this person" and "Same as above" | Browser assertion | — | D | FAIL |
| A1 / A2 / A4 / A5 / A6 | axe clean on 5 screens × 2 themes; skip link; errors associated with fields; focus kept on refresh | axe CI job; keyboard specs | — | R if an AA claim is made, otherwise D | FAIL |
| U5 / U6 / U8 / U9 / U11 / OPUS-04 / OPUS-14 | As listed in plan packages 5.1 and 5.4 | Layout and keyboard specs | — | D | FAIL |
| SAFEGUARDS | Payment Review, delete with Undo, change-impact confirmation, dirty-close guard and invitee history acknowledgement still present | Existing specs | R | R | PASS |
| OVERFLOW | No horizontal overflow at 8 viewports × 5 sections, at 100% and 200% text, in English and French | Layout sweep | R | R | PASS (Chromium) |

## 6. Platforms and devices

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| WEBKIT-CI | The browser suite's WebKit project runs green in CI, with mobile emulation profiles added | CI run on the candidate | R | R | UNVERIFIED by this review (Astra: 319/320 desktop WebKit; the A6 failure) |
| CHROMIUM-CI | The Chromium project is green | CI run | R | R | PASS (317 passed, 3 skipped for the previous-bundle URL; [log](evidence/tests/browser-chromium.log)) |
| UNIT | The Node suite is green | CI run | R | R | PASS (1,729 of 1,729; [summary](evidence/tests/unit-summary.log)) |
| PREV-BUNDLE | Previous-bundle compatibility cases run with `TRIPTAB_PREVIOUS_URL` set; the required case count is enforced | CI configuration | R | R | OPEN (skipped locally) |
| DEVICE-CORE | Physical-device checklist items 1, 2, 5, 6, 7, 11 and 13 ([checklist](evidence/offline/REPORT.md)) on a current iPhone (Safari, standalone Home Screen app) and an Android phone (Chrome, installed PWA), with OS and browser versions recorded | Signed checklist | R | R | UNVERIFIED |
| DEVICE-FULL | All 15 checklist items, including 8-day storage survival, OS kill during each form, an update while editing, two windows and notification taps | Signed checklist | — | R | UNVERIFIED |
| SR | VoiceOver and TalkBack pass over navigation, the editor footer, the O1 actions, receipt review points and the payment Review | Signed checklist | — | R if an AA claim is made, otherwise D | UNVERIFIED |

Desktop WebKit results never satisfy a device row.

## 7. Operations and documentation

| ID | Criterion | Evidence of done | A | B | Status |
|---|---|---|---|---|---|
| C02 | The README says to apply every migration in `drizzle/` in order | Documentation review | R | R | FAIL |
| C06 | One accurate description of app updates | Documentation review | — | R | FAIL |
| RUNBOOK | `docs/operations.md` covers F-05 verification, snapshot flags, the reconciliation report, retention and rollback steps | Documentation review | R (F-05 part) | R | OPEN |
| ALERTS | Alerts for failed sync, validation conflicts, duplicate postings and stuck receipt queues, without private content in logs | Staging test | — | R | UNVERIFIED |
| SHA | All criteria above verified on one candidate SHA | Release record | R | R | OPEN |
