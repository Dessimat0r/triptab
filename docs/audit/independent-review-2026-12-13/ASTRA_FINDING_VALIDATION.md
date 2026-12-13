# Validation of Astra's 45 findings

Independent second-pass review of TripTab at commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`, the same commit Astra audited (still `main` on 13 December 2026). Every finding in Astra's register (`FINDINGS.md`: 1 P0, 16 P1, 23 P2, 5 P3) was re-examined independently. Astra's proposed causes and fixes were treated as hypotheses.

**Revised on 13 December 2026** after a maintainer review on PR #102. Four statements are corrected: O1's WCAG claim, F3's severity, F4's frequency and the C05 memory figure. Each section says what changed.

**Amended on 13 December 2026 (F2).** F2's mechanism and fix are corrected: the premature rounding also affects same-currency receipts, which `exact-fx-v1` cannot reach. Its classification and severity are unchanged.

## How to read this document

**Classifications** (as required by the brief):

| Classification | Meaning here |
|---|---|
| Confirmed | Reproduced. Astra's description and severity both hold. |
| Confirmed but understated | Reproduced, and the real impact or scope is larger than Astra states. |
| Confirmed but overstated | Reproduced, but the real impact is smaller than Astra's severity implies. |
| Partially confirmed | Part of the claim reproduces; part does not, or applies more narrowly. |
| Incorrect or false positive | Does not reproduce, or the behaviour is correct. |
| No longer reproducible on current main | Fixed since the audit. Not applicable here: main has not moved. |
| Unable to verify | Not reproduced in this environment. The reason is given. |

**Revised severity** uses the scale defined in [NEW_FINDINGS.md](NEW_FINDINGS.md#severity-scale). In short:
- P0 means systemic silent loss or a cross-account breach.
- P1 is a release blocker.
- P2 should be fixed before broad rollout.
- P3 is polish or hardening.

One refinement came out of this review, to separate the offline findings consistently:
- Losing data the app has told the person is **saved** (including "saved on this device") through an ordinary action or a plausible mis-tap is **P1**.
- Losing **unsaved form input** that the person can see has gone is **P2**.

**Nature** answers the brief's request to separate user-facing defects from API-only cases, theoretical risks, policy decisions and unsupported features:

| Code | Meaning |
|---|---|
| UF-O | User-facing, ordinary path: reachable through the normal UI in common use |
| UF-N | User-facing, narrow path: needs an uncommon state or combination |
| API | Only reachable through the API, MCP, an import or a non-UI client |
| TH | Theoretical, or depends on conditions not demonstrated |
| POL | Policy decision: the behaviour is a choice the owner must make explicitly |
| DOC | Documentation or operations |
| DEP | Dependency or supply chain |

**How verified:**

| Code | Method |
|---|---|
| E2E | Synthetic accounts on an isolated local Worker and D1 database, through the real HTTP routes, read back from storage |
| BR | Chromium (Playwright) against the local Worker. No WebKit was available, so there are no Safari or iPhone claims. |
| MOD | The production model functions, called directly |
| FIX | Generated fixtures judged by the independent rational oracle ([FINANCIAL_CROSSCHECK.md](FINANCIAL_CROSSCHECK.md)) |
| CODE | Code reading at the audited commit |
| SPEC | Reproduced by a delegated specialist and reconciled by the lead reviewer. Specialist reports are saved verbatim in `evidence/<area>/REPORT.md`. Their key claims were re-checked in code before being accepted. |

## Summary

**Bottom line.** Of Astra's 45 findings, **42 are confirmed**: 8 confirmed as stated, 7 understated and 27 overstated. **2 are partially confirmed** (C05, U10) and **1 could not be verified** (R02; code supports it). **None was a false positive.** Astra's register is accurate about *what* happens. It is much less reliable about *how much it matters*: 27 findings are overstated and 7 understated, and several understated ones are among the most consequential (F4, F5/OPUS-01, D1, U1).

| | P0 | P1 | P2 | P3 | Total |
|---|---|---|---|---|---|
| Astra | 1 | 16 | 23 | 5 | 45 |
| This review | 0 | 6 | 15 | 24 | 45 |
| This review, reconciled (F3 → P2) | 0 | 6 | 16 | 23 | 45 |

C05 is counted at its highest part (P2, zod). Its other packages are P3.

| Classification | Count |
|---|---|
| Confirmed | 8 |
| Confirmed but understated | 7 |
| Confirmed but overstated | 27 |
| Partially confirmed | 2 |
| Incorrect or false positive | 0 |
| No longer reproducible on current main | 0 (main has not moved since the audit) |
| Unable to verify | 1 |

**The revised release blockers among Astra's findings (P1):** O1, F4, F5, F6, D1, U1.
* Astra rated F4 P2. It is upgraded.
* O1 is downgraded from P0.
* Twelve of Astra's sixteen P1s are downgraded: F1, F2, F3, F7, D2, D4, R01, O2, O5, O7, C01 and C05. F2 and C01 drop to P3. F3 dropped to P3 in the first version and is P2 after reconciliation. The other four (F5, F6, D1, U1) stay at P1.

**Nature of the 45.**
* **User-facing on an ordinary path: 13.** F1, F4, F5, F6, R01, O5, O7, U1, C03, U3, U4, U7, A3.
* **User-facing on a narrow path: 28.**
* **API-only: 1** (F3).
* **Documentation: 2** (C02, C06).
* **Dependency: 1** (C05).
* **Policy decisions** embedded in findings:
  * D2: precedence of named credits against whole-bill percentages;
  * D5: whether two vouchers are intended;
  * C03: retention after deletion;
  * F2: rounding policy for named adjustments, on same-currency and foreign receipts (approved on 13 December 2026; plan §2.5).
* **Theoretical parts:**
  * C01: misdirection to a *real* payee;
  * C05: the production effect on Cloudflare;
  * R02: not reproduced.
* **Unsupported features:** none. Every finding concerns a feature the app offers. The es/fr/de interfaces are offered as full choices.

## Master table

In Astra's order: P0, then P1, P2 and P3 as listed in the register.

| ID | Astra's title | Astra | Classification | Revised | Nature | Verified by | Key evidence |
|---|---|---|---|---|---|---|---|
| O1 | Offline queue: one tap permanently discards a pending expense | P0 | Confirmed but overstated | **P1** | UF-N | SPEC (BR), CODE | [capture.log](evidence/offline/capture.log) |
| F1 | Whole-bill “Split equally” overcharges one traveller | P1 | Confirmed but overstated | P2 | UF-O | E2E, FIX | [f1-scale.log](evidence/finance/f1-scale.log) |
| F2 | A shared fee can disappear from one person’s converted balance | P1 | Confirmed but overstated | P3 | UF-N | FIX | [oracle-summary.log](evidence/finance/oracle-summary.log), [f2-named-rounding.log](evidence/finance/f2-named-rounding.log) |
| F3 | Renaming a settled expense with reordered percentages reopens a debt | P1 | Confirmed but overstated | P3 → **P2** (reconciled) | API | E2E, FIX, CODE | [e2e-counterexamples.log](evidence/finance/e2e-counterexamples.log) |
| F5 | Suggested transfers can exceed the maximum recordable payment | P1 | Confirmed but understated | **P1** | UF-O | E2E, BR | [e2e-counterexamples.log](evidence/finance/e2e-counterexamples.log) |
| F6 | Switching split scope selects people absent on the purchase date | P1 | Confirmed | **P1** | UF-O | MOD, CODE | [f6-absent-whole-bill.log](evidence/finance/f6-absent-whole-bill.log) |
| F7 | Ambiguous CSV participant list creates a new debtor | P1 | Confirmed but overstated | P2 | UF-N | E2E | [e2e-counterexamples.log](evidence/finance/e2e-counterexamples.log) |
| D1 | Custom repeated promotions move savings between buyers | P1 | Confirmed but understated | **P1** | UF-N | MOD, SPEC (BR) | [promos-crosscheck.log](evidence/finance/promos-crosscheck.log) |
| D2 | Whole-bill percentages promise a split the saved ledger does not honour | P1 | Confirmed but overstated | P2 | UF-N, POL | MOD, SPEC (BR) | [D2-whole-bill.png](evidence/receipt/shots/D2-whole-bill.png) |
| D4 | Editing one grouped offer discards another’s manual allocation | P1 | Confirmed but overstated | P2 | UF-N | MOD, SPEC (BR) | [discounts-D4.log](evidence/receipt/logs/discounts-D4.log) |
| R01 | Receipt review can mark unseen warnings resolved | P1 | Confirmed but overstated (consequence understated) | P2 | UF-O | SPEC (BR), CODE | [r01-B.log](evidence/receipt/logs/r01-B.log) |
| O2 | Offline capture: retry and pending editor lose unfinished changes | P1 | Confirmed but overstated | P2 | UF-N | SPEC (BR) | [capture.log](evidence/offline/capture.log) |
| O5 | Payments: unsaved changes disappear on reload and session interruption | P1 | Confirmed but overstated (scope broader) | P2 | UF-O | SPEC (BR) | [payments.log](evidence/offline/payments.log) |
| O7 | Manual expenses: an unrelated empty form deletes a recoverable draft | P1 | Confirmed but overstated | P2 | UF-O | SPEC (BR), CODE | [recovery.log](evidence/offline/recovery.log) |
| C01 | A pasted payment link can change the requested payee | P1 | Confirmed but overstated | P3 | UF-N | SPEC (MOD), CODE | [c01-matrix.log](evidence/security/logs/c01-matrix.log) |
| C05 | High and critical dependency advisories require a release decision | P1 | Partially confirmed | P2 (zod) · P3 (rest) | DEP | SPEC, CODE | [zod-live-worker.log](evidence/security/logs/zod-live-worker.log) |
| U1 | Invitation forms accumulate and follow the owner across holidays | P1 | Confirmed but understated | **P1** | UF-O | SPEC (BR), CODE | [u1-invite-leak.log](evidence/ux/logs/u1-invite-leak.log) |
| F4 | A past odd split can prevent adding an unrelated traveller | P2 | Confirmed but understated | **P1** | UF-O | E2E, BR, FIX | [f4-late-joiner.log](evidence/finance/f4-late-joiner.log) |
| D3 | Edited item can invalidate an exact discount without a checklist warning | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR), CODE | [discounts-all.log](evidence/receipt/logs/discounts-all.log) |
| D5 | Two discount controls can count one manual voucher twice | P2 | Confirmed but overstated | P3 | UF-N, POL | MOD, SPEC (BR) | [discounts-D5.log](evidence/receipt/logs/discounts-D5.log) |
| R02 | New receipt allocations have no local recovery after refresh | P2 | Unable to verify (mechanism confirmed by code) | P2 (provisional) | UF-N | CODE | `lib/unsaved-entry.ts:83-88` |
| R04 | Corrected BOGOF still asks to apply the same discount | P2 | Confirmed but overstated (cause broader) | P3 | UF-N | SPEC (BR), CODE | [r04-nowarn.log](evidence/receipt/logs/r04-nowarn.log) |
| R05 | Add item disappears during manual receipt recovery | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR) | [r05-failed-read.log](evidence/receipt/logs/r05-failed-read.log) |
| O3 | Offline capture: confirmation outside the viewport, conversion stays checked | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR) | [capture.log](evidence/offline/capture.log) |
| O6 | Receipts: interruption recovery excludes photo-linked expense edits | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR), CODE | [recovery.log](evidence/offline/recovery.log) |
| C02 | Fresh install instructions leave the database unready | P2 | Confirmed but overstated | P3 | DOC | SPEC, CODE | `README.md:46` |
| C03 | Deletion leaves bank and email fields in shared history | P2 | Confirmed but understated | P2 | UF-O, POL | SPEC (E2E), CODE | [c03-retention.log](evidence/security/logs/c03-retention.log) |
| C04 | Storage failures look like invalid user input | P2 | Confirmed but overstated | P3 | UF-N | SPEC (MOD), CODE | [c04-failure.log](evidence/security/logs/c04-failure.log) |
| U2 | Missing photo still opens a zoom viewer | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR) | [U2-missing-photo-dialog.png](evidence/receipt/shots/U2-missing-photo-dialog.png) |
| U3 | Small screens hide the selected task under repeated trip information | P2 | Confirmed | P2 | UF-O | SPEC (BR) | [u3-travellers-first-viewport-320.png](evidence/ux/shots/u3-travellers-first-viewport-320.png) |
| U4 | Headline financial totals break between decimal digits | P2 | Confirmed but understated (scope) | P2 | UF-O | SPEC (BR), CODE | [u4-390-fr-total-wraps.png](evidence/ux/shots/u4-390-fr-total-wraps.png) |
| U5 | A failed initial load says to create a first holiday | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR, simulated) | [u5-simulated-503-shows-create-first-holiday.png](evidence/ux/shots/u5-simulated-503-shows-create-first-holiday.png) |
| U6 | Browser Back changes the section behind an open editor | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR) | [partA.log](evidence/ux/logs/partA.log) |
| U7 | French screens mix languages and switch currency formats during payment | P2 | Confirmed but understated (scope) | P2 | UF-O | SPEC (BR, static), CODE | [u7-fr-payment-review-mixed-format.png](evidence/ux/shots/u7-fr-payment-review-mixed-format.png) |
| U9 | Creating an unnamed holiday duplicates a raw error | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR) | [u9-unnamed-holiday-raw-error-390.png](evidence/ux/shots/u9-unnamed-holiday-raw-error-390.png) |
| U10 | One edit prompts for two conflict decisions and a second discard | P2 | Partially confirmed | P3 | UF-N | SPEC (BR) | [u10-signout.log](evidence/offline/u10-signout.log) |
| A1 | Small secondary text misses AA contrast | P2 | Confirmed but overstated | P3 | UF-N | SPEC (axe) | [partA.log](evidence/ux/logs/partA.log) |
| A2 | Receipt history button references a missing target | P2 | Confirmed but overstated | P3 | UF-N | SPEC (axe), CODE | [partA.log](evidence/ux/logs/partA.log) |
| A3 | 200% text makes bottom navigation labels collide | P2 | Confirmed | P2 | UF-O | SPEC (BR, simulated) | [a3-200pct-text-bottom-nav-collides-390.png](evidence/ux/shots/a3-200pct-text-bottom-nav-collides-390.png) |
| A6 | A background refresh removes the focused Retry button | P2 | Confirmed but overstated | P3 | UF-N | SPEC (BR, simulated) | [partA.log](evidence/ux/logs/partA.log) |
| C06 | Two incompatible descriptions of app updates | P3 | Confirmed | P3 | DOC | CODE | `README.md:25, :148` |
| U8 | Two bill destinations use only the first two of five columns | P3 | Confirmed | P3 | UF-N | SPEC (BR), CODE | [u8-bill-nav-two-of-five-columns-390.png](evidence/ux/shots/u8-bill-nav-two-of-five-columns-390.png) |
| U11 | Invitation entry requires an extra switch for new users | P3 | Confirmed | P3 | UF-N | SPEC (BR) | [partA.log](evidence/ux/logs/partA.log) |
| A4 | No quick keyboard path past the sidebar | P3 | Confirmed | P3 | UF-N | SPEC (BR) | [partA.log](evidence/ux/logs/partA.log) |
| A5 | Invalid holiday name is reported far from the field | P3 | Confirmed | P3 | UF-N | SPEC (BR) | [partA.log](evidence/ux/logs/partA.log) |

## The three challenges in the brief

### 1. Is P0 proportionate for O1 (one tap on Discard deletes a pending offline expense)?

**No. P1 is proportionate.** The behaviour itself is exactly as Astra describes:
- One tap on Discard deleted the IndexedDB row and its photo bytes.
- There was no dialog and no Undo.
- The entry stayed gone after a reload, and nothing about it reached the server or History.

Evidence: `evidence/offline/capture.log`, `o1-pending-before-discard.png`, `o1-pending-after-discard.png`, and the code at `components/offline-capture.tsx:346-361`.

What P0 requires (systemic, silent loss) is absent:

* **Not systemic.** Discard is reachable only while a queued entry has failed to sync, or while the app is open with no connection: a 503, an archived holiday, or a 409 for an entry saved with different details. It also sits inside a collapsed "Review pending entries" disclosure. A normal reconnect syncs automatically ("1 expense synced").
* **Not silent in the P0 sense.** The control is labelled "Discard", and the row and the pending count visibly change.

Why it is still a release blocker:

* **It deletes something the app told the person was saved** ("Save on this device"), possibly the only copy of a receipt photo. Whether the camera image is also in the photo library depends on the device; that is unverified and on the device checklist.
* **The deletion is irreversible.** The main app offers Undo for posted expenses (`o1-compare-main-app-delete-undo.png`). The queue does not.
* **A mis-tap is plausible.** "Edit pending | Review holiday | Discard" are three borderless text buttons in the same link colour with **0 px between them**, and they read as one run of text.
* **No confirmation of what happened.** After a mis-tap the person gets only the shrunken list, and with several entries the wrong row can vanish unnoticed.
* **It fails WCAG 3.3.4**, Error Prevention (Legal, Financial, Data): deletion of user data must be reversible, checked or confirmed.
* **Correction.** The first version also claimed a failure of 2.5.8, Target Size (Minimum). That was wrong. The three targets measure 85×44, 101×44 and 52×44 CSS px ([capture.log](evidence/offline/capture.log), line 33), above the 24×24 minimum, and zero spacing alone does not fail 2.5.8. The mis-tap risk remains a usability concern, and the irreversible deletion is the reason for P1.

The delegated offline specialist rated it P2 because the path is narrow. The lead reviewer keeps it at P1 for the reasons above, accepting that the true exposure is far below P0. The fix is small (S): separate the buttons, style Discard as destructive, and add a short Undo window or a confirmation that names the title, amount and photo.

### 2. Can ordinary client operations produce F3 (reordered percentage keys reopen a settled debt)?

**Not through the web UI, as far as this review could find.** The mechanism is real and was reproduced end to end (`evidence/finance/e2e-counterexamples.log`):
1. Settle a £10.01 50/50 expense.
2. Rename it and post the same percentages with the keys reversed.
3. The server accepts with HTTP 200 and keeps the calculation rule, because `sameStoredValue` compares financial values without regard to key order.
4. The allocation iterates `Object.keys` order, so the 1p tie moves and a 1p debt reappears.
5. History shows only an "update", because its diff sorts keys.

However:

* The editor builds percentage maps from `trip.members` order (`equalPercentages(trip.members.map(...))`, `ShareSplit`), and every UI edit path writes keys in trip-member order. The fixture run confirms it: reversing keys changed shares in 0 of 335 whole-receipt percentage cases and 0 of 426 item-percentage cases. This was measured on fixtures generated in member order, as the UI produces.
* **But equal-intent maps are sensitive.** The whole-bill "Split equally" maps that the UI also creates changed shares in 252 of 450 fixtures when their keys were reversed (`evidence/finance/oracle-summary.log`, `receipt_pct_equal_intent`). Any non-UI writer that reorders such a map moves shares.
* **Plausible non-UI origins:** MCP drafts or tools that update an existing expense with a map built in another order; imports; old or third-party clients.
* **Maximum effect:** one settlement unit per tied person per expense.

**Classification: confirmed but overstated (API path). Severity P3 in the first version; P2 after reconciliation.** A non-financial edit that reopens a settled debt breaks history integrity, so it needs an integrity regression test. It belongs with F4 under one root cause: results are not persisted and depend on inputs outside the expense's financial identity. The allocation snapshot proposed in [FINANCIAL_CROSSCHECK.md §7](FINANCIAL_CROSSCHECK.md#7-historical-integrity-and-safe-correction) removes it at no extra cost. So does iterating in a canonical order (trip-member order) under a new contract version, with the reconciliation report listing any stored maps that are not in member order before the switch.

### 3. C05: are the dependency advisories actually applicable to the Vinext/Cloudflare Worker at runtime?

**Only one is. It is exploitable, but at P2, not P1.** The delegated security specialist inventoried the built `dist/server` and `dist/client` (`evidence/security/logs/c05-bundle-inventory.log`). The lead reviewer re-checked the lockfile and the key code paths.

| Package (Astra's list) | In the shipped Worker or client? | Runtime applicability | Verdict |
|---|---|---|---|
| next 16.3.4 (critical and others) | No Next.js server code. Vinext 1.0.0-beta.5 aliases `next/*` to its own shims. The app imports only `next/headers`, `next/navigation` and types, and has no `'use server'` or `'use cache'`. | Vinext's own image endpoint refuses remote and `//host` URLs, and only redirects same-origin paths. Its action dispatch returns 404: no actions exist. | Not reachable. Upgrade on the normal cadence and record the exclusion. |
| sharp, source-map-js, baseline-browser-mapping | No | Build and development only | Not reachable |
| fast-uri (through @hookform/resolvers → ajv) | No (tree-shaken) | None | Not reachable |
| **zod 3.25.76** (GHSA-mrhx-c7xc-m3w5, memory exhaustion on oversized constrained collections) | **Yes.** Every API body schema. | **Reachable by any signed-in account.** Registration is open. | **Exploitable. See SEC-NEW-1 (P2).** |

The zod mechanism was reproduced. One 1,999,999-byte `POST /api/ledger` whose `trips` array exceeds the 200-element maximum:
- took 1.77 s;
- raised the local Worker process's peak memory from 105 MB to 828 MB. That is a local high-water mark, not a Cloudflare measurement.

Two causes combine:
- zod 3 records `too_big` but still parses every element;
- TripTab's `failure()` reads `ZodError.message` (`lib/store.ts:888`), which serialises every issue.

On Cloudflare's 128 MB isolate limit, that request would very likely fail its isolate. The platform behaviour was not verified. Nothing is written, because the request is rejected first.

React and react-server-dom-webpack are 19.2.6. That is later than the fixed versions of the December 2025 React Server Components advisories known to the reviewer. This was not re-checked against a live advisory database: the GitHub advisory API was not available from this session.

**Classification: partially confirmed.** The inventory is accurate. "High and critical advisories" overstates five of the six packages, and understates zod by not showing that it is applicable. The zod part is P2 (SEC-NEW-1). It shares its remediation with OPUS-05 (package 1.9). The rest is P3 hygiene. The five exclusions are evidence-based dispositions, to be recorded under L2. L2 must still re-check current advisories, including the React Server Components ones, against a live database and the candidate bundle.

## Per-finding notes

### Money: splits, currencies, imports (F1–F7)

Full method and evidence: [FINANCIAL_CROSSCHECK.md](FINANCIAL_CROSSCHECK.md).

**F1 · Whole-bill "Split equally" overcharges one traveller · Astra P1 → P2 · Confirmed but overstated · UF-O · E2E, FIX**

- **Reproduced.** A £600 bill for 3 is stored as `{33.34, 33.33, 33.33}` and charged £200.04 / £199.98 / £199.98.
- **Fixtures.** 393 of 450 whole-bill fixtures matched the equal intent. The largest deviation was 20 units on very large bills.
- **Scale.** About 0.007–0.009% of the bill, always against the first-listed people:
  - £0.04 on £600;
  - £0.40 on £6,000;
  - £64 only at £960,000.
  
  The stored amounts are shown in the editor.
- **Why not P1.** It is a bounded, rounding-class error in a stored representation, not money moved contrary to an instruction by more than rounding.
- **Why fix early anyway.** It is the default way to split a whole bill equally. It is cheap to fix for new entries: store equal intent under a new contract version. Existing entries keep their stored percentages.

**F2 · A shared fee can disappear from one person's converted balance · Astra P1 → P3 · Confirmed but overstated · UF-N · FIX**

- **Mechanism (amended).** Each person's share of a named adjustment is rounded on its own and added to their separately rounded item share. On a same-currency receipt that is the only rounding; on a foreign receipt the sum is rounded again when the converted total is apportioned. Both were reproduced at scale:
  - same-currency GBP named adjustments: 414 of 450 admissible, worst 1.46 units;
  - foreign receipts settled in GBP: 423 of 450, worst 1.72;
  - EUR receipts in a VND trip: 38 of 202, worst 445 đồng (about £0.013).

  The first version described only the foreign mechanism, although the GBP row was already counted under F2.
- **Bound.** About two receipt minor units per person per entry. Every result conserves its total.
- **Mitigation already present.** An opt-in exact path (`exact-fx-v1`, "Review FX rounding") exists for foreign receipts. It resolves all 191 foreign exceptions and refuses same-currency receipts ([f2-named-rounding.log](evidence/finance/f2-named-rounding.log)).
- **Fix (amended).** Single rounding in both scopes, under the product owner's approved policy, in the new rule version (plan 3.1, required at Gate B). Stamping `exact-fx-v1` by default would leave the 36 same-currency exceptions. Accepted entries stay as they are unless corrected through the authorised workflow.

**F3 · Reordered equivalent percentages reopen a settled debt · Astra P1 → P2 (reconciled; first version P3) · Confirmed but overstated · API · E2E, FIX, CODE**

See challenge 2 above.

**F4 · A past odd split can prevent adding an unrelated traveller · Astra P2 → P1 · Confirmed but understated · UF-O · E2E, BR, FIX**

- **Reproduced.** HTTP 400 "Changing travellers would redistribute 'Meal 1'…" on the API, and the same refusal in the browser. There, "Retry updates" only repeats it (`evidence/finance/screens/f4-add-traveller-refused.png`).
- **Frequency.** In simulated equal-split trips, appending one unrelated traveller is refused in **73.3–99.5% of trips after five expenses and 95.3–100% after ten**, 400 trials per cell (`evidence/finance/f4-late-joiner.log`).
- **No workaround.** Editing the named expense in a separate save does not help. Removing a mistakenly added traveller who has no shares is blocked the same way.
- **The guard is right.** Tie rotation uses the whole roster length (`remainderOffset(id, members.length)`), so a roster change really does move pennies on old receipts. What is wrong is the dependency on roster length.
- **The tests protect the block.** `tests/roster-allocation.test.ts` asserts the refusal as the expected outcome.
- **Fix.** It needs the historical-integrity foundation: the allocation snapshot, which stores each entry's shares and so its tie winners. The first version also offered a narrower frozen tie basis; the plan no longer does. See [package 2.2](FINAL_REMEDIATION_PLAN.md#22--allocation-snapshots--f4-history-f3--l) of the remediation plan.

**F5 · Suggested transfers can exceed the maximum recordable payment · Astra P1 → P1 · Confirmed but understated (scope) · UF-O · E2E**

- **Reproduced.** The suggested 1,200,000 đồng payment is refused with HTTP 400.
- **Same cause blocks ordinary expenses.** The currency-agnostic `MAX_AMOUNT` (1,000,000 major units) also refuses everyday expenses in VND, IDR, COP, KRW, ARS and CLP, and foreign receipts in those currencies. Examples:
  - a 1,500,000 đồng dinner;
  - an Rp 2,000,000 receipt in a GBP trip.
- **New finding.** This is recorded separately as **OPUS-01 (P1)**. Astra saw the root cause only at settlement.

**F6 · Switching split scope selects people absent on the purchase date · Astra P1 → P1 · Confirmed · UF-O · MOD, CODE**

- **Cause.** The "Whole bill" button sets `equalPercentages(trip.members.map(...))` (`components/trip-app.tsx:3756`): every member, including people who have left and retired placeholders. Item-level defaults correctly use `defaultParticipants(members, date)`.
- **Reproduced at model level** (`evidence/finance/f6-absent-whole-bill.log`). Cara left on 2 August. A £90 dinner on 5 August is shared £45 / £45 / £0 by default, but **£30 / £30 / £30 after pressing Whole bill**. The server accepts it: no validation compares shares with presence dates.
- **The UI does not flag it.** The split control shows the departed traveller ticked like everyone else, with no "left on" marker.
- **Severity.** This moves a full share contrary to the trip's own recorded presence data, without a signal. That meets P1.
- **Fix (S).** Preselect `defaultParticipants` for the purchase date, and mark absent people.

**F7 · An ambiguous CSV participant list creates a new debtor · Astra P1 → P2 · Confirmed but overstated · UF-N · E2E**

- **Reproduced.** A "Shared by" cell `"Alice,Bob"` creates a third traveller called "Alice,Bob" who owes £10, while Bob owes £5.
- **The preview hides the allocation**, which is the real defect.
- **Why P2, not P1.** The phantom traveller is visible in the travellers list and balances immediately after import, and an import can be redone.
- **Fix.** Import preview with inferred people, per-row shares and explicit mapping of ambiguous names (Astra's 09b). Pair it with OPUS-02 and OPUS-03.

### Discounts and promotions (D1–D5)

Method: hand-derived expectations ([FINANCIAL_CROSSCHECK.md §6](FINANCIAL_CROSSCHECK.md#6-promotion-semantics)). The UI was reproduced by the receipt specialist (`evidence/receipt/REPORT.md` §2.5–2.9).

**D1 · Custom repeated promotions move savings between buyers · Astra P1 → P1 · Confirmed but understated (scope) · UF-N · MOD, SPEC (BR)**

- **Reproduced.** "Cheapest of 2 at £1, saving to discounted portions" on £10, £8, £6 and £0.50 gives **£10 / £1.41 / £6 / £0.09**. The expected result is £10 / £1 / £6 / £0.50.
- **Broader than Astra states.** Untagged multi-use rules pool all savings and redistribute them by reward price. Any custom multi-use offer whose saving is not proportional to price is affected: set price or fixed amount per use. Two examples:
  - "£1 off the cheaper of each 2" gives £10 / £6.40 / £6 / £1.60 (expected £10 / £7 / £6 / £1);
  - a plain **"2 for £5" meal deal for two people splits £5.51 / £4.49 instead of £5 / £5**.
  
  Presets and percentage rules are correct.
- **More reachable than it looks.** The "Offer rule" select **defaults to "Custom rule…"** (`components/adjustment-editor.tsx:107`).
- **What the person sees.** The preview shows per-person totals only. Per-item results appear after Add ("Meal 0.50 £0.50 → £0.09"), and nothing says that savings were pooled.
- **Severity.** It distributes savings differently from the stated rule, without disclosure. That is exactly what the brief says the application must not do, so it is P1.
- **Containment.** Until a per-use offer contract version ships, refuse or warn on custom multi-use rules with set-price or fixed-amount benefits.

**D2 · Whole-bill percentages promise a split the saved ledger does not honour · Astra P1 → P2 · Confirmed but overstated · UF-N · MOD, SPEC (BR)**

- **Reproduced.** A named £4 coupon for Alice, then Whole bill 50/50 on £16, saves **£6 / £10**.
- **The money follows a defensible precedence:** named credits first.
- **The real defect is the text.** The editor shows "Alice £6.00 · Bob £10.00" directly above the sentence "These shares apply to the whole receipt, including tax, tip, discounts and any bank charge" (`components/trip-app.tsx:3785`).
- **Severity.** Contradictory explanation on a money screen, so above polish (P2). It is not P1, because the true amounts are displayed.
- **Fix.** Decide the precedence rule (recommended: named credits survive and are disclosed by name), then correct the copy.

**D3 · An edited item can invalidate an exact discount without a checklist warning · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR), CODE**

- **Reproduced.** There is no checklist entry and Save stays enabled. The server then refuses with "A discount exceeds someone's share", so **no wrong money is posted** and the edit survives.
- **The reason is badly presented:**
  - the share summary shows a misleading generic message;
  - the error renders under the pinned footer at 390×844.
- **Cross-cutting (hypothesis).** The editor's server-error block (`components/trip-app.tsx:3981-3985`) sits above the sticky footer, and the reveal helper reveals only focused controls. Other server-rejected saves may therefore also land behind the footer. This was seen only in the D3 case.

**D4 · Editing one grouped offer discards another's manual allocation · Astra P1 → P2 · Confirmed but overstated · UF-N · MOD, SPEC (BR)**

- **Reproduced.** A sibling's manual £3 / £0 allocation is silently cleared, so £5.50 / £8.50 / £10 becomes £8 / £8 / £8.
- **The preview misleads.** It says +£1 / −£2 / −£2, but the real change is +£2.50 / −£0.50 / −£2.00. It is computed against the receipt without the edited adjustment (`lib/adjustment-preview.ts:51-68`).
- **Severity.** The path is rare (grouped offers with a manual allocation), but the preview misstates other people's changes. P2.

**D5 · Two discount controls can count one manual voucher twice · Astra P2 → P3 · Confirmed but overstated · UF-N · MOD, SPEC (BR)**

- **Reproduced.** The same £2 voucher entered as a Discount field and as a coupon row gives £6 instead of £8.
- **Why P3.** The doubled saving shows in the total and is editable. Two distinct vouchers are also legitimate.
- **Fix.** Remove the legacy Discount field from new entries, and show any non-zero legacy value as a row in the one adjustments list.

### Receipts (R01, R02, R04, R05, U2)

Specialist report: [`evidence/receipt/REPORT.md`](evidence/receipt/REPORT.md). No provider key was available and no paid calls were made: recognition output was simulated with the repository's own provider shim.

**R01 · Receipt review can mark unseen warnings resolved · Astra P1 → P2 · Confirmed but overstated (with an understated consequence) · UF-O · SPEC (BR), CODE**

- **Reproduced at 390×844.** One tap on the sticky "Confirm & save expense" posted while the "Confirm when saving" list was off-screen (y = 1242 against a footer at y = 755).
- **Stored as resolved.** `image-may-be-incomplete` and a printed **"RETURN MILK −2.00"** line were both stored as `resolved: true`, **with no adjustment applied**. Bob owes £3.50 instead of £2.50.
- **Code confirms it.** `acknowledgeReceiptReview` (`lib/receipt-scan.ts:411-425`) resolves every confirmable point in one step, and the list is rendered last (`components/receipt-scan-review.tsx:148-158`).
- **Why not P1.**
  - The first viewport says "Receipt needs review" and "Printed receipt total: Not verified".
  - Printed-total and subtotal mismatches still hard-block (7 of 7 cases).
  - The expense stays editable.
- **What is understated.** A known printed credit can be accepted without being applied, and the stored record claims informed consent.
- **Fix (Phase 1).** When there are points to confirm, the first press reveals and focuses the list. An unmapped printed money line needs Apply, or "Not part of this bill". Record the acknowledgement as "confirmed from the list shown".

**R02 · New receipt allocations have no local recovery after refresh · Astra P2 → P2 · Unable to verify (mechanism confirmed by code) · UF-N · CODE**

- **Not reproduced.** The specialist ran out of budget.
- **Code agrees with the cause.** Receipt drafts are excluded from both recovery stores (`components/trip-app.tsx:2091`, `lib/unsaved-entry.ts:83-88`).
- **What is at stake.** Allocating a 45-line receipt for three people takes about 95 actions (`evidence/receipt/logs/journeys.log`), so losing it after an OS kill is significant rework. A desktop reload is guarded by `beforeunload`.
- **Severity.** P2 is kept provisionally.

**R04 · A corrected BOGOF still asks to apply the same discount · Astra P2 → P3 · Confirmed but overstated (cause broader) · UF-N · SPEC (BR), CODE**

- **Reproduced.** After "Apply as discount", the stale prompt remains. Following it again is refused ("A receipt line can only be applied once").
- **The money posted is right.**
- **The cause is broader.**
  - TripTab itself raises `unmapped-adjustment` for every unapplied adjustment line (`lib/receipt-ai.ts:553-556`).
  - A stored warning is dropped only when the line's `mappedTo` changes (`lib/receipt-scan.ts:194-197`).
  - The editor's Apply never changes `mappedTo`.
  - So every manually applied printed discount line leaves a stale prompt, and the record says `mappedTo: "unmapped"`.

**R05 · Add item disappears during manual receipt recovery · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR)**

- **Reproduced.** After a failed read, Add item collapses into the single-amount layout and focus is lost.
- **Recoverable without restarting.** The posted expense was correct.
- **Cost.** Two extra actions (12 at best, against a proposed 10).

**U2 · A missing photo still opens a zoom viewer · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR)**

- **Reproduced** with the image GET forced to 404. The result is a broken thumbnail and a zoom dialog showing alt text.
- **No money or data impact.**
- **Fix.** On `onError`, show "Photo unavailable" and do not open the dialog.

### Offline, recovery and concurrency (O1–O7, U10)

Specialist report: [`evidence/offline/REPORT.md`](evidence/offline/REPORT.md). The lead reviewer re-checked the code paths for O1 (`components/offline-capture.tsx:315-365`) and O7 (`lib/unsaved-entry.ts:13-30`, `closeReceiptEditor` at `components/trip-app.tsx:1329-1333`), and that `persist()` is never called.

**O1 · One tap permanently discards a pending expense · Astra P0 → P1 · Confirmed but overstated · UF-N · SPEC (BR), CODE**

See challenge 1 above.

**O2 · Offline retry and the pending editor lose unfinished changes · Astra P1 → P2 · Confirmed but overstated · UF-N · SPEC (BR)**

- **Reproduced.**
  - "Try again" is the most prominent control on the offline page. Pressed while still offline, it reloads a blank form with no prompt.
  - Escape closes a dirty pending-entry editor without asking, and the old version syncs.
- **Why P2.** These are unsaved fields, and the loss is visible.

**O3 · Offline confirmation is outside the viewport, and conversion stays checked · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR)**

- **Reproduced.** The status sits above the viewport after Save.
- **Not a money risk.** The FX checkbox stays checked, but typing a new amount unchecks it and recalculates, and a stale approval cannot be submitted. This is feedback clarity only.

**O5 · Payment edits are lost on reload or session interruption · Astra P1 → P2 · Confirmed but overstated · UF-O · SPEC (BR)**

- **Reproduced.**
  - No `beforeunload` guard for payments.
  - Edits are lost after a reload or a failed confirm.
  - After a real session revocation the editor disappears and the app shows "Create your TripTab account".
- **What does not happen.** The saved payment is never corrupted, and failures are reported honestly.
- **Why P2.** A short form is lost.

**O6 · Interruption recovery excludes photo-linked expense edits · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR), CODE**

- **Reproduced.** A receipt-linked edit gets no recovery key. The exclusion is deliberate (`lib/unsaved-entry.ts:83-88`).
- **Why P3.** The browser `beforeunload` warning still fires. Behaviour after a mobile OS kill is unverified and is on the device checklist.

**O7 · An unrelated empty form deletes a recoverable manual draft · Astra P1 → P2 · Confirmed but overstated · UF-O · SPEC (BR), CODE**

- **Reproduced in two sequences.**
  - Opening and closing an untouched new expense clears the stored draft.
  - "Resume", then Escape, closes without a prompt and clears it.
- **Cause.** There is one recovery slot per account and trip, and any new-entry close clears it.
- **Why P2.** The loss is of a recovery copy of unsaved input; no posted data is damaged.
- **Recommended fix.** The specialist's is better than Astra's. Key records by account, trip, kind and entity, and clear a record only on an equal server acknowledgement, an explicit discard of that record, or sign-out. An editor-instance key cannot survive the reload it exists for.

**U10 · One edit prompts for two conflict decisions and a second discard · Astra P2 → P3 · Partially confirmed · UF-N · SPEC (BR)**

- **Reproduced.** The second, misleading discard prompt.
- **Not reproduced.** The double conflict decision did not occur in the refresh-first variant. Astra's save-first variant (409) was not run.
- **Severity.** One extra prompt with misleading copy, and no data loss.

### Security, privacy, operations (C01–C06)

Specialist report: [`evidence/security/REPORT.md`](evidence/security/REPORT.md). The lead reviewer re-checked these in code:
- `normalisePaymentHandle`;
- `failure()`;
- `canEditPaymentDetails`;
- the linked-payTo guard (`lib/store.ts:652-661`);
- invite acceptance (`app/api/invite/route.ts:318-324`);
- `leaveTrip` (`lib/trip-lifecycle.ts:182-185`).

**C01 · A pasted payment link can change the requested payee · Astra P1 → P3 · Confirmed but overstated · UF-N · SPEC (MOD), CODE**

- **Reproduced.** A URL for another provider becomes its hostname as the handle. For example, a Revolut link pasted into the Monzo field gives `monzo.me/revolut.me`. The server schema accepts it.
- **Likely outcome: a dead link.** It points at a non-existent handle, so the payment fails and no money moves. Misdirection would need a real provider account named like a hostname, which was not verified.
- **No open redirect.** Generated links always use the field's own provider domain.
- **The real payment-destination risk is deliberate,** not accidental: **SEC-NEW-3 (P2)**. That is where effort should go. Show the handle and who set it in Settle up; that fixes the visibility gap for both.

**C02 · Fresh install instructions leave the database unready · Astra P2 → P3 · Confirmed but overstated · DOC · SPEC, CODE**

- **Confirmed.** `README.md:46` says to apply 0000–0011, but the app needs 0020.
- **Why P3.** The effect is local or self-hosted setup only, and the failure is loud (health 503).
- **Fix.** Write "apply every file in `drizzle/` in order", so the count cannot drift.

**C03 · Deletion leaves bank and email fields in shared history · Astra P2 → P2 · Confirmed but understated · UF-O, POL · SPEC (E2E), CODE**

- **Reproduced.** After account deletion, `/api/activity` still returns the deleted person's email, bank text, PayPal handle, old name and note text to every member.
- **Understated by Astra.** The deletion event itself **writes a fresh copy**: `before = { ...target }` at `lib/account-security.ts:196`.
- **Exports.** The activity export strips emails but keeps bank text.
- **Severity.** How much financial audit retention justifies is a policy decision. Bank details and email are not needed for the arithmetic.
- **Fix.**
  - Make the deletion snapshot minimal.
  - Redact deleted accounts at read and export time. Append-only triggers make rewriting history the wrong tool.
  - Correct the deletion copy and `docs/operations.md`.

**C04 · Storage failures look like invalid user input · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (MOD), CODE**

- **Reproduced.** Unknown, D1, R2 and missing-binding errors all return HTTP 400 "Check your entries" (`lib/store.ts:904`).
- **Why P3.**
  - The message misleads.
  - 5xx-based monitoring is blind to these errors.
  - The offline queue keeps entries on any non-OK response, so no loss was observed.
- **Fix.** Map unknown errors to 500 or 503 with "try again later".

**C05 · Dependency advisories require a release decision · Astra P1 → P2 (zod) / P3 (rest) · Partially confirmed · DEP · SPEC, CODE**

See challenge 3 above.

**C06 · Two incompatible descriptions of app updates · Astra P3 → P3 · Confirmed · DOC · CODE**

- **Confirmed.** `README.md:25` promises an update prompt. `README.md:148` and `public/sw.js` (`skipWaiting`) update silently.
- **No form loss.** There is no forced reload.

### UX and visual (U1, U3–U9, U11)

Specialist report: [`evidence/ux/REPORT.md`](evidence/ux/REPORT.md). It ran in Chromium only, at phone sizes with mobile emulation. 200% text was simulated with the root font size, and there was no screen reader. The lead reviewer re-checked these in code:
- the U1 keys (`components/trip-app.tsx:2867, 2869`);
- U4 `.stat { overflow-wrap: anywhere }` (`app/globals.css:415-417`);
- U7's hard-coded `en-GB` payment formatter (`components/payment-editor.tsx:64`);
- U8's five-column grid.

**U1 · Invitation forms accumulate and follow the owner across holidays · Astra P1 → P1 · Confirmed but understated · UF-O · SPEC (BR), CODE**

- **Cause.** `TripSharing` and `TripDetails` are siblings keyed `${trip.id}:${profile.id}`. With a signed-in profile the two keys are identical, so React never removes the first.
- **Reproduced.**
  - One extra sharing panel per Travellers visit: 0 → 1 → 2 → 3. Each keeps its typed address.
  - The panels follow the owner to another holiday.
  - Three orphaned panels made **20 invite-list requests in 31 s** of idle time.
- **New: a stale panel shown under "Weekend in Porto" created a working invitation for the Kyoto holiday.** That exposes Kyoto's traveller history to whoever accepts it. The join step names the holiday, which limits the harm.
- **Severity.** P1: a privacy-relevant action reached through ordinary navigation.

**U3 · Small screens hide the selected task under repeated trip information · Astra P2 → P2 · Confirmed · UF-O · SPEC (BR)**

- **Reproduced.**
  - At 320×568, every section heading starts below the first viewport. The Travellers page is about 20 screens tall.
  - At 390×844, a newly saved expense is below the fold.
- **Remedy.** Collapsing the hero and stat cards on secondary sections gets most of the benefit. Astra's jump-list redesign is optional.

**U4 · Headline totals break between digits · Astra P2 → P2 · Confirmed but understated (scope) · UF-O · SPEC (BR), CODE**

- **Happens with realistic totals, not just near-cap ones.** At 320 px, "£24,597.5 / 8". In French at **390 px**, "24 597,58 £G / B".
- **Cause.** `overflow-wrap: anywhere` on `.stat`.
- **Severity.** P2: the most-read figure is mis-rendered, though the numbers are correct.

**U5 · A failed initial load says "create your first holiday" · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR, simulated 503)**

- **Reproduced.**
- **Why P3.** The automatic refresh recovers in about 7 s, and a duplicate holiday can be deleted.
- **New detail.** The "Service unavailable" alert stays above the loaded trip after recovery.

**U6 · Browser Back changes the section behind an open editor · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR)**

- **Reproduced.** The URL changes and the editor stays open with its text.
- **Why P3.** The dirty-close guard works, so nothing is lost.
- **The real gap.** Back does not dismiss the editor, which Android users expect.

**U7 · French screens mix languages and switch currency formats during payment · Astra P2 → P2 · Confirmed but understated (scope) · UF-O for es/fr/de users · SPEC (BR, static), CODE**

- **Payment review uses en-GB formatting.** It shows "£2,153.76", where the list just before it shows "2 153,76 £GB".
- **Coverage is wide-ranging.**
  - **38%** of literal UI keys (414 of 1,098) have no es/fr/de entry.
  - 23 JSX literals bypass translation.
  - Headline cards are untranslated.
- **Not an unsupported feature.** The languages are offered as full choices, with only a note that "advanced help" may stay in English.

**U8 · Two bill destinations use only two of five columns · Astra P3 → P3 · Confirmed · UF-N · SPEC (BR), CODE**

- **Confirmed.** Cosmetic.

**U9 · Creating an unnamed holiday duplicates a raw error · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR)**

- **Reproduced** with a whitespace-only name. The result is two alerts, a raw zod path, no field association and one server round trip.
- **Why P3.** The case is unlikely and recoverable.

**U11 · Invitation entry needs an extra switch for new users · Astra P3 → P3 · Confirmed · UF-N · SPEC (BR)**

- **Confirmed.** One extra action.
- **Overlaps O5's new detail.** After a session expiry, the landing page also defaults to account creation.

### Accessibility (A1–A6)

The AA target here is Astra's release gate; TripTab's documentation states no conformance level. The specialist ran axe-core 4.11.4 with WCAG 2.0, 2.1 and 2.2 A/AA tags, in light and dark themes.

**A1 · Small secondary text misses AA contrast · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (axe)**

- **One failure found.** The profile email-verification line is 4.42:1.
- **Astra's second instance** (photo-draft review) was not checked.
- **Why P3.** It still blocks a formal AA claim, but the practical impact is low.

**A2 · Receipt history button references a missing target · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (axe), CODE**

- **Confirmed.** `aria-controls="receipt-history-view"` points at an element that is mounted only when open. A second dangling reference was also found.
- **Why P3.** Screen readers make little use of `aria-controls`, and the fix is trivial.

**A3 · 200% text makes bottom-navigation labels collide · Astra P2 → P2 · Confirmed · UF-O · SPEC (BR, simulated text size)**

- **Reproduced.**
  - Labels overlap by 22–34 px.
  - "Expenses" extends off-screen.
  - The editor footer takes 22% of the viewport.
- **Severity.** P2: the primary navigation becomes unreadable (WCAG 1.4.4).
- **Not tested.** OS-level text scaling on real devices.

**A4 · No quick keyboard path past the sidebar · Astra P3 → P3 · Confirmed · UF-N · SPEC (BR)**

- **Confirmed.** 13 Tab stops before trip content, plus 2 per holiday. A `<main>` landmark exists.

**A5 · An invalid holiday name is reported far from the field · Astra P3 → P3 · Confirmed · UF-N · SPEC (BR)**

- **Confirmed.** The input was scrolled out of view while the error appeared elsewhere, with no `aria-invalid` and no `aria-describedby`.

**A6 · A background refresh removes the focused Retry button · Astra P2 → P3 · Confirmed but overstated · UF-N · SPEC (BR, simulated 503)**

- **Reproduced.** Focus moved from Retry to the page body.
- **Why P3.** It needs a failing endpoint plus keyboard focus on Retry. The dialog stays open, and the next control (Sign out) is not destructive.
