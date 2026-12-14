# TripTab: independent adversarial review of Astra's audit

* **Commit:** `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`. This is the commit Astra audited, and it is still `main`.
* **Date:** 2026-12-13.
* **Scope:** an independent second pass over Astra's 45 findings, its scores and its remediation plan, followed by a consolidated plan. Nothing was implemented, merged or deployed.

All testing used isolated local Workers with synthetic accounts. No production system was contacted and no paid AI provider was called. The full list of limitations is in section 9, and it matters: it bounds what this review can claim.

**Revised on 13 December 2026** after a maintainer review on PR #102. Four statements are corrected: the oracle results (section 1), O1's WCAG claim, F3's severity and F4's frequency. Four priorities are reconciled, which adds OPUS-06 and OPUS-07 to the P1s. The gates, the order of work and two scores change to match. Where a value changed, the first version's value is given alongside it.

**Amended on 13 December 2026 (F2).** F2 now covers same-currency and foreign receipts, follows the product owner's approved single-rounding policy, and is required at Gate B in both scopes. It stays P3. See [FINANCIAL_CROSSCHECK.md](FINANCIAL_CROSSCHECK.md#f2-in-both-scopes).

## Documents

| Document | Contents |
|---|---|
| [ASTRA_FINDING_VALIDATION.md](ASTRA_FINDING_VALIDATION.md) | All 45 findings: classification, revised severity, nature and evidence, plus the answers to the brief's three questions |
| [NEW_FINDINGS.md](NEW_FINDINGS.md) | 14 new findings (OPUS-01 to OPUS-14), grouped by root cause, and the severity scale used throughout |
| [FINANCIAL_CROSSCHECK.md](FINANCIAL_CROSSCHECK.md) | Independent oracle; reproduction of Astra's counterexamples; promotion semantics; historical integrity, migration and rollback |
| [UX_SECOND_PASS.md](UX_SECOND_PASS.md) | Mobile-first UX, visual and accessibility pass, with screenshots, viewport and locale results and journey counts |
| [CONSOLIDATED_FINDINGS.md](CONSOLIDATED_FINDINGS.md) | All 59 findings grouped by 15 root causes and mapped to work packages, with the reconciled priorities |
| [FINAL_REMEDIATION_PLAN.md](FINAL_REMEDIATION_PLAN.md) | Critique of Astra's plan; phases, gates and work packages |
| [RELEASE_ACCEPTANCE_MATRIX.md](RELEASE_ACCEPTANCE_MATRIX.md) | Checkable criteria for an invited beta and for public release |
| [evidence/](evidence/README.md) | Scripts, logs, screenshots, specialist reports and rerun instructions |
| [TripTab-independent-review-2026-12-13.zip](TripTab-independent-review-2026-12-13.zip) and [SHA256SUMS](SHA256SUMS) | This whole folder as one archive, and a checksum for every file. The withheld scripts are excluded from both. |

## 1. Verdict

**"Not ready for public release" remains justified, but for narrower and different reasons than Astra gives.**

There is **no confirmed P0**. F-05 is an unresolved gate (below). The allocation arithmetic is largely sound:

* **6,300 fixtures** were generated independently. TripTab refused 253 of them as inputs: 249 at the amount cap and 4 with a zero total. An exact rational oracle that shares no code with TripTab scored the other **6,047**:
  * all 6,047 conserved their totals, and settlements cleared the trip;
  * **5,820 were admissible** under the oracle's printed-line policy. All 227 exceptions are in the three named-adjustment classes and come from F2, premature rounding of named adjustments: 36 on same-currency GBP receipts, 27 on foreign receipts settled in GBP, and 164 on EUR receipts settled in VND. The existing `exact-fx-v1` rule resolves the 191 foreign cases; the 36 same-currency cases are out of its reach;
  * 386 remainder-order flags overlap those results;
  * separately, 393 of 450 whole-bill "Split equally" fixtures matched equal intent (F1).
* A maintainer re-ran the same seeds on PR #102 and checked 33,166 member balance positions against payer credit minus returned shares. That establishes posting consistency. Neither run independently proves every liability or every tie winner.
* Accepted entries are mostly well guarded: the roster guard, the money-format fence, compare-and-set revisions and append-only history held. **History is not fully protected, though.** Through the API, a non-financial edit reopened a settled debt (F3).

The release is blocked by **nine P1 findings (eight distinct fixes)** and **one unverified deployment question**. The first version listed seven P1s. The reconciliation added OPUS-06 and OPUS-07 ([reconciled priorities](CONSOLIDATED_FINDINGS.md#reconciled-priorities)).

| ID | Why it blocks | Fix size |
|---|---|---|
| O1 | One tap on an unspaced "Discard" permanently deletes a pending offline expense and its photo, with no Undo | S |
| U1 | Invitation panels leak across screens and holidays. A stale panel shown under one holiday's heading created a working invitation to another. | S |
| F6 | "Whole bill" charges travellers who were absent that day a full share (£30/£30/£30 instead of £45/£45/£0), with no marker | S |
| D1 | Custom repeated offers move savings between buyers ("2 for £5" splits £5.51/£4.49), and "Custom rule…" is the default | S (containment); L (full fix) |
| OPUS-01 and F5 | A currency-agnostic 1,000,000-unit cap refuses ordinary amounts in VND, IDR, KRW and similar currencies, and the web editor **silently truncates** ₫1,500,000 to ₫150,000. Recommended repayments cannot be recorded. | S (no truncation); M (fix) |
| F4 | In simulated equal-split trips, adding a traveller mid-trip is refused in 73.3–99.5% of trips after five expenses and 95.3–100% after ten | L (snapshots, package 2.2) |
| OPUS-06 | An ordinary member can redirect the payment details of a traveller who has no account or has left. A joiner then inherits them as their own, locked, without being asked. | M (package 1.8) |
| OPUS-07 | A former member keeps live financial preview access through their own used invitation | S (within package 1.8) |
| **F-05 (gate)** | The built Worker trusts `oai-authenticated-user-*` identity headers. It is safe only if the production gateway strips them. Unverified, and **P0 if it does not**. While it is unknown, both gates stay blocked. | Verification |

Six of the eight fixes belong to Phase 1 and change no accepted liability. D1 is contained there and fully fixed in package 3.2. The other two, F4 and the cap, need the foundation packages 2.2 and 2.4. The app is therefore **closer to release than Astra's register implies, but an invited beta still needs the foundations**.

Gate A in the [plan](FINAL_REMEDIATION_PLAN.md#22-release-gates) requires:

* all of Phase 1;
* 2.1 in CI, and the 2.3a baseline;
* 2.2 through its full sequence;
* 2.4 behind the same fence;
* 4.2;
* a rehearsed restore, and migrations rehearsed on the candidate;
* the runbook;
* CI green on the candidate;
* L1 (F-05) verified and L2 recorded;
* the core device checks.

**There are no fallbacks.** Restricting trip currencies would miss foreign receipts, imports, existing trips and aggregate debts. Documenting F4 as a limitation would leave late travellers blocked.

**There is no evidence that would justify a rewrite.** The defects are local to defaults, input limits, offer semantics, device-only data and presentation, plus one structural gap: results are recomputed rather than stored.

## 2. The brief's three questions

1. **Is P0 proportionate for O1? No; P1.** The deletion is real, irreversible and reachable by a plausible mis-tap: three borderless text buttons with 0 px between them. It fails WCAG 3.3.4, because the deletion is neither reversible nor confirmed. The first version also claimed a 2.5.8 failure. That was wrong: the targets measure 85×44, 101×44 and 52×44 CSS px ([capture.log](evidence/offline/capture.log), line 33). But it is not systemic or silent:
   * Discard appears only after a failed sync, inside a collapsed "Review pending entries" panel.
   * It is labelled, and the list visibly changes.

   It is still a release blocker, because it destroys data the app told the person was saved. [Details](ASTRA_FINDING_VALIDATION.md#1-is-p0-proportionate-for-o1-one-tap-on-discard-deletes-a-pending-offline-expense).
2. **Can ordinary client operations produce F3? Not through the web UI.** The mechanism was reproduced end to end: HTTP 200, the rule kept, and a 1p debt reopened, with History showing only an "update". Every UI path writes percentage keys in trip-member order. Reversing keys changed nothing in 761 fixtures with generated percentages. But it moved shares in 252 of 450 whole-bill "Split equally" fixtures, a kind of map the UI does create, so any writer that reorders such a map moves money. Plausible origins are MCP drafts, imports, and old or third-party clients. The effect is at most one unit per tied person, but a non-financial edit that reopens a settled debt breaks history. **P3 in the first version; P2 after reconciliation**, with an integrity regression test. Allocation snapshots close it at no extra cost. [Details](ASTRA_FINDING_VALIDATION.md#2-can-ordinary-client-operations-produce-f3-reordered-percentage-keys-reopen-a-settled-debt).
3. **For C05, is advisory presence the same as runtime applicability on the Vinext/Cloudflare Worker? No.** Of the six packages:
   * Next.js server code is not shipped. Vinext shims `next/*`, and there are no server actions.
   * sharp, source-map-js and baseline-browser-mapping are build-time only.
   * fast-uri is tree-shaken out.
   * **zod is shipped and reachable by any signed-in account.** One 2 MB request raised a local Worker process's peak memory from 105 MB to 828 MB (OPUS-05, P2). That is a local high-water mark, not a Cloudflare measurement.

   So C05 is **partially confirmed: P2 for zod and P3 for the rest**. The zod part shares its fix with OPUS-05 (package 1.9). The five exclusions above are evidence-based dispositions, to be recorded under L2. React 19.2.6 is later than the known fixes for the December 2025 React Server Components advisories, but this was not re-checked against a live advisory database. L2 must re-check current advisories, including these, against a live database and the candidate bundle. [Details](ASTRA_FINDING_VALIDATION.md#3-c05-are-the-dependency-advisories-actually-applicable-to-the-vinextcloudflare-worker-at-runtime).

## 3. Totals

### Astra's 45 findings

| Classification | Count | Findings |
|---|---:|---|
| Confirmed | 8 | F6, U3, A3, C06, U8, U11, A4, A5 |
| Confirmed but understated | 7 | F4, F5, D1, U1, C03, U4, U7 |
| Confirmed but overstated | 27 | O1, F1, F2, F3, F7, D2, D4, R01, O2, O5, O7, C01, D3, D5, R04, R05, O3, O6, C02, C04, U2, U5, U6, U9, A1, A2, A6 |
| Partially confirmed | 2 | C05, U10 |
| Unable to verify | 1 | R02: the mechanism is confirmed in code, but it was not reproduced |
| Incorrect or false positive | **0** | |
| No longer reproducible on current main | 0 | `main` has not moved since the audit |

**Rejected: none.** Astra's register is accurate about *what happens*. It is much less reliable about *how much it matters*.

**Severity revised: 30 of 45.**

* 29 were lowered, including O1 from P0 and twelve of the sixteen P1s.
* 1 was raised: F4, from P2 to P1.

| | P0 | P1 | P2 | P3 | Total |
|---|---:|---:|---:|---:|---:|
| Astra | 1 | 16 | 23 | 5 | 45 |
| This review (Astra's findings) | 0 | 6 | 15 | 24 | 45 |
| New findings (OPUS-01 to 14) | 0 | 1 | 5 | 8 | 14 |
| **Consolidated (first version)** | **0** | **7** | **20** | **32** | **59** |
| **Reconciled (PR #102)** | **0** | **9** | **21** | **29** | **59** |

The reconciliation raised OPUS-06 and OPUS-07 to P1, and F3 and OPUS-08 to P2. Astra's findings become 0 / 6 / 16 / 23 and the new findings 0 / 3 / 5 / 6. The comparison with Astra above is unchanged: F3 at P2 is still below Astra's P1. Details are in [CONSOLIDATED_FINDINGS.md](CONSOLIDATED_FINDINGS.md#reconciled-priorities).

**Nature of Astra's 45** (from [the validation](ASTRA_FINDING_VALIDATION.md#summary)):

* user-facing on an ordinary path: 13;
* user-facing on a narrow path: 28;
* API-only: 1 (F3);
* documentation: 2 (C02, C06);
* dependency: 1 (C05).

Policy decisions are embedded in D2, D5, C03 and F2. C01, C05 and R02 have theoretical parts. No finding concerns an unsupported feature.

**New findings:** 14, two of them theoretical. First version: 1 P1, 5 P2, 8 P3. Reconciled: 3 P1, 5 P2, 6 P3. They were folded from 22 candidates: 19 from the specialists and 3 from the lead reviewer. **F-05** is carried over from the repository's earlier audit as an unrated verification gate and is not counted.

## 4. Scorecard

Each category is scored for public use, on Astra's own definitions. A score reflects strengths, the severity of the defects found and the weight of missing evidence. The verdict is gated by failure modes, not by the average. Astra's scores average 5.27. This review's scores average 5.20. The first version's averaged 5.33, before two scores were corrected.

| Category | Astra | This review | Basis for the difference |
|---|---:|---:|---|
| Financial accuracy | 4 | **5** | The engine is largely sound: all 6,047 scored fixtures conserved and settled, and 5,820 were admissible. Every exception is F2's bounded premature rounding of named adjustments, on same-currency and foreign receipts alike. Held down by three P1 accuracy defects at the input edge (D1, F6, OPUS-01's truncation) and the cap (F5). F1 and F2 are bounded, rounding-class errors. F3 is API-only, but it breaks history (P2). |
| Receipt processing | 5 | **6** | Corrections persist after saving. Recovery without restarting worked in every case tried. Printed-total mismatches hard-block (7 of 7 cases). R01's blind acknowledgement is real and its consequence is worse than stated (an unapplied credit), but it is a P2 with a Phase 1 fix. **Recognition quality was measured by neither review.** |
| Workflow efficiency | 6 | 6 | The most frequent journeys are already minimal: an equal split takes 4 actions, a payment 4 with Review, delete and Undo 4. Itemised allocation is costly (49 actions for 5 lines across 8 people; 95 for a 45-line receipt; OPUS-12) and fixable without removing safeguards. |
| Ease of use | 5 | 5 | Agreed. Confirmations are clear, but three defaults mislead: "Custom rule…" (D1), "Whole bill" including absent people (F6), and "Paid" on every row (OPUS-14). |
| Visual design | 7 | 7 | Agreed. The system is coherent; U4's digit breaks and the green "Still to settle" card detract. |
| Mobile experience | 5 | 5 | Agreed. No horizontal overflow anywhere, and focus is never hidden. But tasks start below the fold (U3), landscape has no navigation (OPUS-13) and 200% text collides (A3). No physical device was tested. |
| Accessibility | 5 | 5 | Agreed overall, with a different distribution. Individual items are mostly P3 (one label at 4.42:1, one dangling `aria-controls`), but several AA criteria fail (1.4.3 for that label, 1.4.4, 3.3.1 and 3.3.4). The first version also listed 2.5.8 for O1. That was wrong and is withdrawn. Neither review ran a screen reader. |
| Data integrity | 4 | 4 | Agreed, after correction. The first version scored 5 on the claim that posted data held under every test. It did not: through the API, a non-financial edit reopened a settled debt (F3). Guards, the fence, compare-and-set, append-only history and conservation held otherwise. The other weaknesses are device-only and unsaved data (O1, O5, O7, R02), results recomputed rather than stored (F4, F3), input stored wrongly (OPUS-01's truncation, F7 via import), and a corrected entry stranded by a lost acknowledgement (OPUS-08). |
| Security and privacy | 5 | **4** | The first version scored 5. Outsiders were denied on all 32 authorisation checks, and session handling and backup tests passed. But two P1s are open. A former member keeps live financial preview access through their own used invitation (OPUS-07), and an ordinary member can redirect an unlinked or departed traveller's payment details (OPUS-06). Also open: OPUS-05 (memory exhaustion by any account) and C03 (retention, understated by Astra). **If F-05 fails verification, this score falls to 2 or below.** |
| Reliability | 5 | 5 | Agreed. The offline queue keeps entries on every failed sync, and a normal reconnect syncs automatically. Recovery is per form, and a lost response is reported as a failure (OPUS-08). |
| Performance | 6 | 6 | Not independently profiled. Observations: the 45-line editor reaches 18,646 px and 3,131 DOM nodes; U1's leak polls 20 times in 31 s; OPUS-05 is listed under security. |
| Code quality | 6 | 6 | Agreed. Strong schemas, versioned rules and well-reasoned comments. Against that: `trip-app.tsx` is 284 KB; the cap is redefined in four files besides `lib/model.ts`; and duplicate React keys caused U1. |
| Automated test coverage | 7 | **5** | Large and green: 1,729 Node tests; 317 passed and 3 skipped in this review's Chromium run; Astra reported 320/320 Chromium and 319/320 desktop WebKit. CI run 49157890190, on the audited application code, passed 1,729 Node, 320 Chromium and 320 desktop WebKit tests. But detection power is low for the defect classes found, and several tests treat defects as correct behaviour. See section 7. |
| Deployment readiness | 4 | 4 | Agreed. The README migration steps are stale (C02). The dependency disposition and a staging restore are outstanding. **F-05 is unverified.** |
| Overall product polish | 5 | 5 | Agreed. es, fr and de are about 38% untranslated, payment review switches format, and raw Zod text appears in one error. |

## 5. What matters most

In priority order. Each item links to its evidence.

1. **Currency scale (OPUS-01, F5).** Ordinary group expenses in whole-unit, low-value currencies cannot be recorded, and the web editor silently drops a digit ([before save](evidence/finance/screens/opus01-vnd-dinner-before-save.png)). One currency table used by every writer fixes it (package 2.4).
2. **Late travellers (F4).** The roster guard is correct. Tie rotation over the roster length makes most trips in progress refuse a new traveller: in simulated equal-split trips, 73.3–99.5% after five expenses and 95.3–100% after ten ([frequency table](FINANCIAL_CROSSCHECK.md#3-reproduction-of-astras-counterexamples)). Storing accepted results fixes it, and keeps later financial fixes from moving accepted shares (package 2.2).
3. **Savings follow the stated rule (D1).** Refuse the affected custom rule shapes now (package 1.6). Implement per-use savings in the next rule version (package 3.2).
4. **Presence-aware "Whole bill" (F6).** A small default change, plus an explicit case for a date when nobody is present, because the existing default falls back to every active member (package 1.3).
5. **Device-only data (O1, O2, O5, O7).** Confirmation or Undo, then one recovery store (packages 1.1 and 4.1).
6. **Invitation isolation (U1).** Distinct React keys, plus a check at dispatch that the trip and account are still the active ones, ignoring late responses (package 1.2).
7. **Payment destinations and invitations (OPUS-06, OPUS-07, C01).** Who set a destination, who may change it and what a joiner inherits; a used invitation shows nothing to a former member; the checks hold through commit (package 1.8). OPUS-06 and OPUS-07 are P1 after reconciliation.
8. **Request bounding (OPUS-05).** Bound validation before parsing (package 1.9).
9. **Informed receipt confirmation (R01).** Reveal the points before confirming; an unmapped printed credit needs a decision (package 1.4).
10. **Large text, small screens, landscape and money display (A3, U3, U4, OPUS-13, U7).** These are P2s on ordinary paths, not polish (packages 5.1 and 5.2).

## 6. Financial integrity in brief

* **Counterexamples.** All of Astra's financial cases (F1–F7, D1, D2, D4) were reproduced. Most were reproduced end to end on the local Worker, and the rest at model level with code confirmation. The judgements are in [FINANCIAL_CROSSCHECK.md §3](FINANCIAL_CROSSCHECK.md#3-reproduction-of-astras-counterexamples).
* **Promotions.** Eleven cases were classified as maths defect, misimplemented rule, ambiguous rule, misleading UI or legitimate policy. The **application currently distributes savings differently from the user's stated rule, without disclosure, for custom multi-use offers whose savings are not proportional to price**, which the brief's principle forbids. Seven product rules are proposed for recording and testing ([§6](FINANCIAL_CROSSCHECK.md#6-promotion-semantics)).
* **History.** Balances are recomputed on every read, so accepted liabilities depend on roster length, key order and the current rule code. The plan separates three things:
  * **future fixes:** a new rule version, stamped only on new or financially edited entries;
  * **detection:** a read-only reconciliation report;
  * **authorised correction:** an explicit, recorded, per-entry "Review calculation", modelled on the existing FX review.

  **Under the plan, nothing is recalculated silently.** Today, F3 shows that a non-financial API edit can already move a settled share.

  Migration is additive and sequenced:
  * A read-only baseline records what each entry resolves to today.
  * Immutable allocation revisions are written atomically with the trip's compare-and-set, then backfilled and labelled "current as of".
  * A verification step must show zero unexplained per-entry, per-person differences.
  * Every writer that would recompute is fenced before reads switch.

  Rollback to recomputation is allowed only before data diverges. Once a late traveller has been admitted on stored ties, older code would recompute those ties against the larger roster and could reopen settled debts, so fixes roll forward. After activation, a missing or conflicting revision leads to protected legacy handling or a read-only review, never a silent recalculation ([§7](FINANCIAL_CROSSCHECK.md#7-historical-integrity-and-safe-correction), [plan principles](FINAL_REMEDIATION_PLAN.md#principles), [package 2.2](FINAL_REMEDIATION_PLAN.md#22--allocation-snapshots--f4-history-f3--l)).

## 7. Why 1,729 Node tests, 320 Chromium tests and 319/320 WebKit tests missed these defects

The suite is large, and it is green. This review re-ran it locally: 1,729 of 1,729 Node tests passed, and 317 Chromium tests passed with 3 skipped because they need a previous-bundle URL. CI run 49157890190 on the same application code passed 1,729 Node, 320 Chromium and 320 desktop WebKit tests ([summary](evidence/tests/ci-run-49157890190.log)). Neither run is device evidence. The suite missed every P1 for identifiable reasons.

| P1 | Why the tests did not catch it |
|---|---|
| O1 | No test exercises Discard on a pending offline entry. Service workers are blocked by default in the browser config. Only `offline-cold-start.spec.ts` allows them, and it covers cold start. |
| U1 | `trip-sharing.test.ts` is unit-only. No test navigates away from Travellers and counts panels or polls. React's duplicate-key warning is stripped from the production build the browser tests run against. |
| F6 | No test compares "Whole bill" with `defaultParticipants`. `share-split.test.ts` never references `equalPercentages`. |
| D1 | `receipt-offer-rules.test.ts:70` asserts the aggregate saving only. `adjustments.test.ts`'s property test checks conservation, which D1 satisfies while moving money between buyers. |
| OPUS-01 / F5 | The `MAX_AMOUNT` boundary is tested in GBP only (`tests/model.test.ts:87-92`). `tests/receipt-amount-input.test.ts:37-41` asserts that over-cap input leaves the value unchanged. That treats the silent rejection behind the truncation as correct behaviour. |
| F4 | `tests/roster-allocation.test.ts:26-40` asserts the refusal as the expected outcome. No test asks whether a mid-trip traveller can ever be added after ordinary expenses. |
| OPUS-06 | `tests/store.test.ts:2151` protects only linked travellers, and its title records the open edit as intended ("unlinked travellers stay shared"). No test covers a departed member's details or what a joiner inherits. |
| OPUS-07 | The invitation tests check expiry with an unused link (`tests/invite.test.ts:728`). None reads a used invitation after its holder has left. |

**Structural causes:**

1. **Expectations come from the implementation, not from intent.** There is no independent oracle. Expected values are computed by the model functions under test, or are hand-picked constants. Nothing permutes keys or appends travellers.
2. **Conservation is not correctness.** "Shares sum to the total" holds for D1, F1 and F6 while money goes to the wrong person.
3. **Guards are tested as outcomes, not as journeys.** Refusals (F4) and rejections (OPUS-01) are asserted as success. Nobody asserts that the user can finish the task.
4. **Single-currency, single-locale, default-text bias.**
   * The cap is tested in GBP only.
   * No import test uses JPY, KRW or VND.
   * Browser viewports are mostly 390 px wide (49 occurrences), against 11 at 320, 8 at landscape 844 and 8 at 1280.
   * Only 4 of 36 specs set a larger font size.
   * Locale tests check `formatMoney` and that the es, fr and de catalogues share the same keys. They do not check that screens use `formatMoney` (the payment editor has its own en-GB formatter), or that every key the code uses has a translation. Unknown text falls back to English by design.
5. **The browser suite is mainly a layout suite.**
   * It is run as `test:layout`.
   * 31 of 36 specs serve hand-written API fixtures, with 168 `route`/`fulfill` calls in total, and the config says "API responses are fixtures".
   * Only 4 specs (about 15 tests) route requests into an in-process Worker running the production API code, and 1 runs the served app with service workers allowed.
   * Server refusals such as F4 and OPUS-01's HTTP 400 are therefore mostly invisible to it.
6. **Engines are not devices.** "WebKit" is desktop WebKit: no touch, no standalone home-screen app, no iOS storage policy. A green WebKit run says little about iPhone behaviour.
7. **Count is not detection power.** More than 2,000 green tests coexisted with nine P1s. Adding tests to raise the count would not change that.

**What to add.** About 20 targeted tests and four CI changes. This deliberately avoids inflating the count; see [plan package 6.1](FINAL_REMEDIATION_PLAN.md#61--test-and-ci-matrix--m) and [FINANCIAL_CROSSCHECK §8](FINANCIAL_CROSSCHECK.md#8-why-the-existing-tests-did-not-catch-these).

* **Tests:**
  * the oracle property job;
  * one currency-matrix boundary test across all writers;
  * whole-unit import;
  * per-line offer vectors;
  * one journey test per P1;
  * the bounded-parse test;
  * payment-destination authorisation;
  * redaction after deletion;
  * an i18n catalogue check;
  * 200% text and landscape layout assertions.
* **CI changes:**
  * WebKit with mobile emulation profiles;
  * a real-API browser project for the money journeys;
  * a project with service workers allowed;
  * an enforced case count, including the previous-bundle cases.
* **Rewrite the two tests that pin defects.**

## 8. Minimum changes for release, and order

Full detail is in [FINAL_REMEDIATION_PLAN.md §6](FINAL_REMEDIATION_PLAN.md#6-minimum-changes-for-release-in-order) and the [acceptance matrix](RELEASE_ACCEPTANCE_MATRIX.md).

1. **Day one, in parallel.**
   * **L1 (F-05) first:** dated platform evidence and authorised staging results. No production probing.
   * The other long-lead tracks: L2 (dependency disposition), L3 (retention decision), L4 (device lab) and L5 (recognition evaluation).
   * 2.1, the oracle and frozen fixtures, and the set-up of 6.1 and 6.2.
2. **Phase 1.**
   * Through a single merge queue for `trip-app.tsx`, smallest first:
     * 1.2 (U1);
     * 1.3 (F6);
     * 1.5 (no truncation);
     * 1.6 (D1 refusal and D2 copy);
     * 1.1 (O1, O2, O3 and the draft guards);
     * 1.4 (R01).
   * A server lane alongside: 1.8 (OPUS-06, OPUS-07 and C01), then 1.9 (request bounding), then 1.7 (imports).
3. **Then, in parallel:** 4.1 → 4.2; L3 → 4.4; 2.1 → 2.3a, the read-only baseline.
4. **Foundations.**
   * Rehearse a restore.
   * Then 2.2 in sequence: compatible readers, dual writes, backfill, 2.3b verification, fence, authoritative reads, and only then the F4 guard change.
   * Then 2.4's larger amounts, behind the same fence. This fixes OPUS-01 and F5.
5. **Gate A (invited beta)** requires all of Phase 1, 2.1 in CI, 2.3a, 2.2 through the F4 guard change (2.3b included), 2.4, 4.2 and the rehearsed restore. It also requires migrations rehearsed on the candidate, the runbook for what Gate A activates, CI green on the candidate including the previous-bundle cases, L1 verified, L2 recorded, and the core device checks on one iPhone and one Android phone. There are no fallbacks for F4 or the cap.
6. **Correctness.** 3.1 and 3.2 as one immutable new rule version: equal intent, ties keyed to stable member identity rather than roster or order, single rounding of named adjustments in both scopes (the approved policy in plan §2.5), and per-use offer savings. 3.2 cannot be deferred while D1 is P1. Then 3.3, the authorised correction flow. None of these changes an accepted liability without consent.
7. **Then:** 4.3 → 5.1 → 5.2 → 5.3 → 5.4 → 5.5 → 6.1–6.3. Independent work runs in parallel, and every `trip-app.tsx` integration is serialised.
8. **Gate B (public release).** 6.1–6.3 on one SHA, with:
   * every P1 fixed, not just contained;
   * every P2 fixed, or accepted in writing with an owner, rationale, compensating control and review date;
   * F2 fixed in both scopes, same-currency and foreign, although it is P3;
   * product approval for each decision in [plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval);
   * the full physical-device checklist on an iPhone and an Android phone;
   * F-05 signed off.

## 9. Uncertainties and testing limitations

These are disclosed so the conclusions above are read within their limits.

* **F-05 is unverified.** Whether the production gateway strips client-supplied identity headers cannot be observed from a local build. It is either P0 or informational. Until it is known, both gates stay blocked.
* **No local WebKit and no devices.** The container had Chromium only, so this review made **no Chromium-versus-WebKit comparison of its own**. CI run 49157890190 later passed 320 of 320 desktop WebKit tests on the audited application code; that is CI evidence, not device evidence. No iPhone, Android device, screen reader, OS text scaling, software keyboard or safe-area testing took place. Desktop WebKit would not have established iPhone Safari behaviour in any case. A 15-item physical-device checklist is provided ([evidence/offline/REPORT.md §6](evidence/offline/REPORT.md)).
* **Receipt recognition quality is unknown.** No provider key was available and no paid calls were made. All recognition output was simulated with the repository's own shim, so the findings describe what TripTab does with a given output, not how well a model reads receipts. A budgeted, consented evaluation is part of the release gate (L5).
* **OPUS-05 on Cloudflare.** The memory figures are a local process high-water mark. That the 128 MB isolate limit would be hit is a strong inference, not an observation.
* **Advisory currency.** The live advisory database was unreachable. The React Server Components conclusion rests on version comparison with the reviewer's knowledge.
* **Not reproduced:** R02 (the mechanism was confirmed in code), and U10's save-first variant.
* **Theoretical items.** OPUS-09's storage eviction and OPUS-11's misapplied AI offer scopes have confirmed mechanisms but undemonstrated harm. C01's misdirection to a *real* payee was not shown.
* **Fixture shape.** Generated financial fixtures are mostly one expense per trip, plus the late-joiner simulation and a 200-entry round trip. Multi-entry interactions beyond those were not generated exhaustively.
* **Oracle scope.** The generated run exercised four of the eight named calculation rules, and no entries in the legacy mode used when an entry has no rule. A separate F2 run exercised `exact-fx-v1` on the 652 scored foreign named-adjustment fixtures. Admissibility is judged against this review's printed-line policy. The oracle does not determine exact tie winners, so it does not independently prove every liability.
* **F4 frequency is simulated.** The figures come from simulated equal-split trips, 400 trials per cell, not from production data.
* **The round trip compares by name.** `evidence/finance/roundtrip.mts` compares balances by traveller name, which can hide a mismatch. Packages 1.7 and 2.1 compare by member ID.
* **No restore was rehearsed.** The repository's backup tests passed (26 of 26), but they are not a restore rehearsal.
* **Production data distribution is unknown.** How many existing entries each defect class touches can only be measured by the reconciliation report (package 2.3) against real data.
* **Delegation.** Four specialist investigations (offline, receipts, security, UX) ran on separate local Workers with a common brief ([AGENT_BRIEF.md](evidence/AGENT_BRIEF.md)). Their reports are saved verbatim. The lead reviewer re-checked their key claims in code or by re-running them, and reconciled the severities. One disagreement is recorded: O1 is P2 in the specialist's view and P1 here. Four severities were later reconciled with a maintainer on PR #102.
* **Withheld material.** The request-amplification payload scripts and the header probe are not committed, because the repository is public and the issues are unfixed. Their logs are committed. The scripts are identified by SHA-256 and held by a named custodian ([evidence/README.md](evidence/README.md#withheld-from-the-public-repository)).

## 10. Method

1. **First impressions before reading Astra.** The lead reviewer recorded an independent first pass before opening Astra's audit ([00_INITIAL_OBSERVATIONS_PRE_ASTRA.md](evidence/00_INITIAL_OBSERVATIONS_PRE_ASTRA.md)).
2. **Baseline.** The audited commit was built with Node 24.24.0, and all 21 migrations were applied to a fresh local D1. The repository's own suites were re-run: 1,729 of 1,729 Node tests passed, and Chromium passed 317 tests with 3 skipped.
3. **Financial cross-check.** An independent fixture generator and an exact rational oracle were written in Python, and TripTab's own model was run over the same fixtures. Counterexamples were reproduced end to end on the local Worker and in Chromium at 390 × 844.
4. **Specialist investigations.** Offline and recovery, receipts, security and privacy, and UX each produced a report, scripts, logs and screenshots. The lead reviewer reconciled them; see section 9.
5. **Classification.** Each of Astra's 45 findings was classified on the brief's seven-way scale, given a nature code and a verification code, and re-rated on one explicit severity scale ([NEW_FINDINGS.md](NEW_FINDINGS.md#severity-scale)).
6. **Constraints observed.** No application code was changed. Nothing was merged or deployed. No production data or systems were touched, and no paid provider calls were made. Accounts were synthetic and databases isolated. Astra's original bundle was kept unmodified outside the repository: the zip's SHA-256 is `ca64447a29575b881be79780440f95e471d38a1c9df5714a42c526d31fa3bab1`, and all 401 extracted files verify against the bundle's own `SHA256SUMS`. It is not committed. The person who commissioned this review supplied it with the brief and holds it. The hash is its durable reference: any copy can be checked against it and the 401-file check re-run. Whether to publish it, or give it to other maintainers, is the repository owner's decision.
