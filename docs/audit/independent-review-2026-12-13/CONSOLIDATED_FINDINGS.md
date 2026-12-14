# Consolidated findings register

Commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`. This register merges Astra's 45 findings, with the severities revised in [ASTRA_FINDING_VALIDATION.md](ASTRA_FINDING_VALIDATION.md), and the 14 new findings in [NEW_FINDINGS.md](NEW_FINDINGS.md). It groups them by root cause and maps each to a work package in [FINAL_REMEDIATION_PLAN.md](FINAL_REMEDIATION_PLAN.md).

**Revised on 13 December 2026** after a maintainer review on PR #102. The first-version severities and the comparison with Astra are kept below. Four priorities were reconciled; see [Reconciled priorities](#reconciled-priorities). The plan and the acceptance matrix use the reconciled priorities.

**Amended on 13 December 2026 (F2).** A final re-review of PR #102 reproduced all 1,102 scored named-adjustment fixtures. It showed that 36 of the 227 inadmissible results are on same-currency (domestic) GBP receipts, which the existing `exact-fx-v1` calculation cannot reach. F2 now covers premature rounding of named adjustments in both scopes, same-currency and foreign, and is required at Gate B in both. It stays P3, and the 59 findings and the reconciled totals are unchanged. See [F2 scope amendment](#f2-scope-amendment).

## Counting rules

* **59 findings:** 45 from Astra and 14 new (OPUS-01 to OPUS-14). Each finding appears once, under its main root cause. Secondary links are noted in the text.
* **F-05 is not counted.** It is the unverified trust of `oai-authenticated-user-*` headers, carried over from the repository's earlier audit. It is a release-gate verification item: P0 if headers can reach the Worker unmodified, informational if the platform strips them.
* **UX-NEW-5 is not counted.** It is minor polish, recorded in [UX_SECOND_PASS.md §5](UX_SECOND_PASS.md#5-uncounted-polish-ux-new-5).
* The severity scale is defined in [NEW_FINDINGS.md](NEW_FINDINGS.md#severity-scale).
* "Nature" codes are defined in [ASTRA_FINDING_VALIDATION.md](ASTRA_FINDING_VALIDATION.md#how-to-read-this-document):
  * UF-O: user-facing on an ordinary path;
  * UF-N: user-facing on a narrow path;
  * API: API-only;
  * TH: theoretical;
  * POL: contains a policy decision;
  * DOC: documentation;
  * DEP: dependency.

## Totals

| | P0 | P1 | P2 | P3 | Total |
|---|---:|---:|---:|---:|---:|
| Astra's register as filed | 1 | 16 | 23 | 5 | 45 |
| Astra's findings, revised | 0 | 6 | 15 | 24 | 45 |
| New findings | 0 | 1 | 5 | 8 | 14 |
| **Consolidated (first version)** | **0** | **7** | **20** | **32** | **59** |
| **Reconciled (used by the plan and matrix)** | **0** | **9** | **21** | **29** | **59** |
| Verification gate (unrated) | F-05 | | | | |

**Release blockers (P1, reconciled): O1, F4, F5, F6, D1, U1, OPUS-01, OPUS-06 and OPUS-07.** F5 and OPUS-01 share one fix, so there are eight distinct fixes. The first version listed seven P1s; the reconciliation added OPUS-06 and OPUS-07.

* O1, U1, F6, OPUS-06 and OPUS-07 can be fixed in Phase 1, and D1 contained there, without touching how accepted entries are calculated. D1's full fix is package 3.2.
* F5 and OPUS-01 need the currency-aware limits in package 2.4. Package 1.5 stops the silent truncation in the meantime.
* F4 needs the allocation snapshot in package 2.2.

## Reconciled priorities

A maintainer reviewed the first version of this register on PR #102 and proposed four changes. Each was checked against the evidence, and this review agrees with all four.

| ID | First version | Reconciled | Reason |
|---|---|---|---|
| OPUS-06 | P2 | **P1** | An ordinary member can redirect the payment details of a traveller who has no account or has left. A joiner then inherits them as their own, locked, and is never asked. This can move real money. |
| OPUS-07 | P3 | **P1** | A former member keeps live financial preview access through their own used invitation (`evidence/security/logs/authz-matrix.log`, line 58). This stands independently of the restricted-email part of the finding. |
| F3 | P3 | **P2** | There is no ordinary UI reproduction, but through the API a non-financial edit reopened a settled debt. Reversing the keys of equal-intent maps, which the UI does create, moved shares in 252 of 450 fixtures. It needs an integrity regression test. |
| OPUS-08 | P3 | **P2** | A lost acknowledgement can leave a corrected entry stranded in the offline queue indefinitely. No duplicate ledger posting was demonstrated. |

| | P0 | P1 | P2 | P3 | Total |
|---|---:|---:|---:|---:|---:|
| Astra's findings, reconciled | 0 | 6 | 16 | 23 | 45 |
| New findings, reconciled | 0 | 3 | 5 | 6 | 14 |
| **Reconciled total** | **0 confirmed** | **9** | **21** | **29** | **59** |
| Verification gate (unresolved) | F-05 | | | | |

The comparison with Astra is unchanged: 30 of Astra's 45 severities were revised, 29 down and 1 up (F4). F3 at P2 is still below Astra's P1.

## F2 scope amendment

The first version described F2 as double rounding on foreign receipts, to be fixed by making `exact-fx-v1` the default. The committed oracle run already counted 36 same-currency exceptions under F2, and that fix cannot reach them. A final re-review reproduced all 1,102 scored named-adjustment fixtures, and this review re-ran them ([f2-named-rounding.log](evidence/finance/f2-named-rounding.log)):

| Class | Scored | Inadmissible | Existing `exact-fx-v1` on the failing cases |
|---|---:|---:|---|
| Same-currency GBP | 450 | 36 | Ineligible: refused for a receipt in the settlement currency |
| Foreign receipt settled in GBP | 450 | 27 | 27 resolved |
| EUR receipt settled in VND | 202 | 164 | 164 resolved |
| **Total** | **1,102** | **227** | **191 resolved; 36 out of reach** |

* **One cause, two scopes.** Each person's share of a named adjustment is rounded on its own and added to their separately rounded item share. On a same-currency receipt that is the only rounding. On a foreign receipt the sum is rounded again when the converted total is apportioned. Seed 1001, fixture 1193 is a domestic regression case: two people share £566.91 of items and a £6.49 named charge equally. TripTab gives £286.71 and £286.69; each person's combined entitlement is £286.70.
* **Severity stays P3.** All 1,102 results conserve their totals and settle. The error is in who owes what: at most about 2 receipt minor units per person per entry (worst cases 1.46 pence, 1.72 pence and 445 đồng).
* **The fix changes.** The product owner approved a single-rounding policy for both scopes ([plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval)). The new rule in package 3.1 implements it, 2.1 verifies it with independent vectors and permutation tests, and 2.3 detects affected history. Making `exact-fx-v1` the default would leave the 36 same-currency cases unfixed.
* **History is unchanged.** Accepted entries keep their liabilities unless corrected through the authorised correction workflow (package 3.3).

## Root-cause summary

| # | Root cause | Findings | Highest | Main packages |
|---|---|---|---|---|
| RC-01 | Financial results are recomputed, not recorded | F4, F3 | P1 | 2.2, 3.1 |
| RC-02 | Currency scale and precision exist only inside the allocation engine | OPUS-01, F5, OPUS-02, F2, OPUS-04 | P1 | 1.5, 1.7, 2.4, 3.1, 5.1 |
| RC-03 | The stated split intention is approximated or widened when stored | F6, F1 | P1 | 1.3, 3.1 |
| RC-04 | Offers and discounts have no single declared semantics | D1, D2, D4, D3, D5 | P1 | 1.6, 3.2 |
| RC-05 | One confirmation stands for unseen or stale receipt information | R01, R04, R05, U2, OPUS-10, OPUS-11 | P2 | 1.4, 4.3 |
| RC-06 | Unsaved and device-only data has no single lifecycle | O1, O2, O5, O7, R02, O3, O6, U10, OPUS-08, OPUS-09 | P1 | 1.1, 4.1, 4.2 |
| RC-07 | Screen state is not bound to the trip and request it belongs to | U1, U5, U6, A6 | P1 | 1.2, 5.4 |
| RC-08 | Payment details and invitations lack ownership, provenance and retention rules | OPUS-06, C03, C01, OPUS-07 (+ F-05 gate) | **P1** (first version P2) | 1.8, 4.4, L1, L3 |
| RC-09 | Request validation cost is unbounded and failures are mislabelled | OPUS-05, C05, C04 | P2 | 1.9, L2 |
| RC-10 | Layout assumes a portrait phone at default text size | U3, U4, A3, OPUS-13, U8, A4 | P2 | 5.2, 5.1 |
| RC-11 | Formatting, language and status wording are not centralised | U7, OPUS-14 | P2 | 5.1, 5.5 |
| RC-12 | Validation errors and conformance details are handled per screen | U9, U11, A1, A2, A5 | P3 | 5.4 |
| RC-13 | Itemised allocation has no bulk controls | OPUS-12 | P2 | 5.3 |
| RC-14 | Documentation drifts from the code | C02, C06 | P3 | 6.2 |
| RC-15 | CSV import is not validated against the trip or symmetric with export | F7, OPUS-03 | P2 | 1.7 |

## Register by root cause

Columns:

* **Sev** is this review's first-version severity. Where the reconciliation changed it, the cell shows both, for example "P2 → **P1**".
* **Astra** is Astra's rating, or "new" for findings this review added.
* **Class** is the classification from [ASTRA_FINDING_VALIDATION.md](ASTRA_FINDING_VALIDATION.md):
  * C: confirmed;
  * C↑: confirmed but understated;
  * C↓: confirmed but overstated;
  * PC: partially confirmed;
  * UV: unable to verify.

### RC-01 · Financial results are recomputed, not recorded

Balances are recomputed from inputs on every read. Accepted shares therefore depend on things outside an expense's financial identity:

* roster length, through tie rotation (`remainderOffset(id, members.length)`);
* JSON key order (`Object.keys` iteration in `percentageShares`);
* the current implementation of each rule.

The roster guard correctly refuses changes that would move posted pennies. As a result, the defect usually surfaces as a blocked workflow (F4) rather than silent corruption. F3 is the exception: a reordered percentage map passes the guard, so a non-financial edit can move a posted share.

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| F4 | A past odd split prevents adding an unrelated traveller (73.3–99.5% of simulated equal-split trips after 5 expenses, 95.3–100% after 10) | **P1** | P2 | C↑ | UF-O | 2.2 (history), 3.1 (new entries) |
| F3 | Reordered equivalent percentage keys reopen a settled 1p debt (API only) | P3 → **P2** | P1 | C↓ | API | 2.2, 3.1 |

### RC-02 · Currency scale and precision exist only inside the allocation engine

`currencyQuantum` knows that yen, won and đồng have no minor unit. Other parts of the code do not:

* the 1,000,000-unit cap, held as `MAX_AMOUNT` and repeated as literals in `lib/amount-text.ts`, `public/offline-capture.js` and `app/mcp/route.ts`;
* the import parser;
* the formatters.

F2 is a precision gap inside the engine itself. Named adjustments are rounded per person before they are added to item shares, on same-currency and foreign receipts alike, and a foreign receipt is rounded again when its converted total is apportioned.

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| OPUS-01 | The cap refuses ordinary amounts in low-value currencies; the web editor silently truncates ₫1,500,000 to ₫150,000 | **P1** | new | — | UF-O | 1.5 (interim), 2.4 |
| F5 | Suggested transfers can exceed the maximum recordable payment | **P1** | P1 | C↑ | UF-O | 1.5 (interim), 2.4 |
| OPUS-02 | CSV import into a whole-unit currency creates fractional debts that can never be recorded | P2 | new | — | UF-N | 1.7 (guard), 2.3 (detection) |
| F2 | Named adjustments are rounded before they are combined with item shares, on same-currency and foreign receipts; foreign receipts are rounded again on conversion (bounded, about 2 receipt minor units per person) | P3 | P1 | C↓ | UF-N, POL | 3.1 (single rounding, both scopes), 2.1 (vectors), 2.3 (detection) |
| OPUS-04 | Whole-unit currencies are displayed and edited with two decimals | P3 | new | — | UF-N | 5.1 |

### RC-03 · The stated split intention is approximated or widened when stored

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| F6 | "Whole bill" selects travellers absent on the purchase date (£30/£30/£30 instead of £45/£45/£0), with no marker | **P1** | P1 | C | UF-O | 1.3, 3.1 (server-side warning) |
| F1 | An equal whole-bill split is stored as rounded percentages, overcharging the first-listed people by about 0.008% | P2 | P1 | C↓ | UF-O | 3.1, 2.3 (detection) |

### RC-04 · Offers and discounts have no single declared semantics

Only `highest-lowest` presets keep per-use savings. Custom multi-use rules pool savings, and the "Offer rule" select defaults to "Custom rule…". Precedence between named credits and whole-bill percentages is implemented, but nowhere stated. Editing one grouped offer rebuilds its siblings.

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| D1 | Custom repeated offers move savings between buyers ("2 for £5": £5.51/£4.49 instead of £5/£5) | **P1** | P1 | C↑ | UF-N | 1.6 (containment), 3.2 |
| D2 | Whole-bill percentages are shown with text that contradicts the saved amounts | P2 | P1 | C↓ | UF-N, POL | 1.6 (copy), 3.2 |
| D4 | Editing one grouped offer discards another's manual allocation; the preview misstates the change | P2 | P1 | C↓ | UF-N | 3.2 |
| D3 | An edited item invalidates an exact discount with no checklist warning (the server refuses; the error is hidden) | P3 | P2 | C↓ | UF-N | 3.2, 5.4 |
| D5 | Two discount controls can count one voucher twice | P3 | P2 | C↓ | UF-N, POL | 3.2 |

### RC-05 · One confirmation stands for unseen or stale receipt information

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| R01 | One footer tap marks unseen review points resolved, including an unapplied printed credit | P2 | P1 | C↓ | UF-O | 1.4 |
| R04 | An applied printed discount leaves a stale "apply" prompt and a misleading stored `mappedTo` | P3 | P2 | C↓ | UF-N | 4.3 |
| R05 | "Add item" collapses during manual recovery after a failed read | P3 | P2 | C↓ | UF-N | 4.3 |
| U2 | A missing photo still opens a zoom viewer | P3 | P2 | C↓ | UF-N | 4.3 |
| OPUS-10 | A tip added on top of printed service blocks saving and suggests a discount | P3 | new | — | UF-N | 4.3 |
| OPUS-11 | AI-applied offer scopes post as "matched" with no point to confirm | P3 | new | — | TH | 4.3 |

### RC-06 · Unsaved and device-only data has no single lifecycle

Each form has its own recovery rules:

* one slot per account and trip for new entries;
* nothing for payments, receipt drafts or photo-linked edits;
* an offline queue with no undo and best-effort storage.

Write outcomes are also binary: a save whose response is lost is reported as a failure.

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| O1 | One tap on Discard permanently deletes a pending offline entry and its photo; the three actions have 0 px gaps | **P1** | P0 | C↓ | UF-N | 1.1 |
| O2 | Offline "Try again" and the pending editor lose unfinished input | P2 | P1 | C↓ | UF-N | 1.1 |
| O5 | Payment edits are lost on reload or session interruption | P2 | P1 | C↓ | UF-O | 1.1 (interim), 4.1 |
| O7 | Closing an untouched form deletes a recoverable draft | P2 | P1 | C↓ | UF-O | 1.1 (interim), 4.1 |
| R02 | New receipt allocations have no local recovery after refresh | P2 (provisional) | P2 | UV | UF-N | 4.1 |
| O3 | The offline confirmation is outside the viewport | P3 | P2 | C↓ | UF-N | 1.1 |
| O6 | Photo-linked expense edits are excluded from recovery | P3 | P2 | C↓ | UF-N | 4.1 |
| U10 | One edit produces a second, misleading discard prompt | P3 | P2 | PC | UF-N | 4.1 |
| OPUS-08 | A save whose response is lost is reported as failed; offline sync re-uploads and orphans photos | P3 → **P2** | new | — | UF-N | 4.2 |
| OPUS-09 | The offline queue is in best-effort storage (TH); sign-out leaves drafts and queued entries | P3 | new | — | TH, UF-N | 4.2 |

### RC-07 · Screen state is not bound to the trip and request it belongs to

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| U1 | Invitation panels accumulate and follow the owner; a stale panel created a working invitation for the previous holiday | **P1** | P1 | C↑ | UF-O | 1.2 |
| U5 | A failed first load shows "Create your first holiday", and the stale error stays after recovery | P3 | P2 | C↓ | UF-N | 5.4 |
| U6 | Browser Back changes the section behind an open editor | P3 | P2 | C↓ | UF-N | 5.4 |
| A6 | A background refresh removes the focused Retry button | P3 | P2 | C↓ | UF-N | 5.4 |

### RC-08 · Payment details and invitations lack ownership, provenance and retention rules

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| OPUS-06 | Any member can set or replace payment details of travellers without an account (including those who left), and a joiner inherits them | P2 → **P1** | new | — | UF-N | 1.8 |
| C03 | Account deletion leaves email and bank details in shared history; the deletion event writes a fresh copy | P2 | P2 | C↑ | UF-O, POL | L3, 4.4 |
| C01 | A pasted link for another provider produces a dead or wrong handle | P3 | P1 | C↓ | UF-N, TH | 1.8 |
| OPUS-07 | A used invitation still shows trip data after the member leaves; an unverified account can claim an address-restricted invitation | P3 → **P1** | new | — | UF-N | 1.8 |
| *F-05 (gate)* | *The built Worker trusts client-supplied identity headers unless the gateway strips them* | *unrated* | — | — | *deployment* | *L1, 6.3* |

### RC-09 · Request validation cost is unbounded and failures are mislabelled

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| OPUS-05 | One 2 MB authenticated request drives a Worker isolate to about 0.8 GB (zod parses every element; `failure()` serialises every issue); `/mcp` reads its whole body before any size check | P2 | new | — | UF-N | 1.9 |
| C05 | Dependency advisories: only zod is shipped and reachable; the others are not shipped or not reachable | P2 (zod) / P3 | P1 | PC | DEP | 1.9, L2 |
| C04 | Storage and unknown failures return HTTP 400 "Check your entries" | P3 | P2 | C↓ | UF-N | 1.9 |

### RC-10 · Layout assumes a portrait phone at default text size

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| U3 | The selected task starts below the fold on small screens (Travellers is about 20 screens at 320×568) | P2 | P2 | C | UF-O | 5.2 |
| U4 | Headline totals break between digits (£24,597.58 at 320 px; French at 390 px) | P2 | P2 | C↑ | UF-O | 5.1 |
| A3 | At 200% text, bottom navigation labels collide and the editor footer takes 22% of the screen | P2 | P2 | C | UF-O | 5.2 |
| OPUS-13 | Section navigation is off the first screen on landscape phones and scrolls away on desktop | P2 | new | — | UF-O | 5.2 |
| U8 | Bill navigation uses 2 of 5 columns | P3 | P3 | C | UF-N | 5.2 |
| A4 | No skip link past the sidebar (13+ Tab stops) | P3 | P3 | C | UF-N | 5.2 |

### RC-11 · Formatting, language and status wording are not centralised

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| U7 | French mixes languages and switches money format on payment review; 38% of `uiText` keys lack es/fr/de | P2 | P2 | C↑ | UF-O | 5.1 (formats), 5.5 (strings) |
| OPUS-14 | "· Paid" on every row and a green "Still to settle" card suggest money is settled | P3 | new | — | UF-O | 5.1 |

### RC-12 · Validation errors and conformance details are handled per screen

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| U9 | An unnamed holiday shows a raw Zod error twice and moves focus to `BODY` | P3 | P2 | C↓ | UF-N | 5.4 |
| U11 | Invitation entry needs an extra switch for new users | P3 | P3 | C | UF-N | 5.4 |
| A1 | One secondary label at 4.42:1 (second instance unverified) | P3 | P2 | C↓ | UF-N | 5.4 |
| A2 | `aria-controls` references a missing element | P3 | P2 | C↓ | UF-N | 5.4 |
| A5 | The holiday-name error appears away from the field, without `aria-invalid` | P3 | P3 | C | UF-N | 5.4 |

### RC-13 · Itemised allocation has no bulk controls

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| OPUS-12 | No "only this person" or "same as above"; collapsed lines always say "Equal split" (95 actions for a 45-line receipt; about 35 proposed) | P2 | new | — | UF-O | 5.3 |

### RC-14 · Documentation drifts from the code

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| C02 | The README migration list stops at 0011; the app needs 0020 (health 503) | P3 | P2 | C↓ | DOC | 6.2 |
| C06 | The README describes updates in two incompatible ways | P3 | P3 | C | DOC | 6.2 |

### RC-15 · CSV import is not validated against the trip or symmetric with export

OPUS-02 belongs here as well, but is listed under RC-02.

| ID | Title | Sev | Astra | Class | Nature | Packages |
|---|---|---|---|---|---|---|
| F7 | A "Shared by" cell such as `Alice,Bob` creates a new debtor called "Alice,Bob"; the preview hides allocations | P2 | P1 | C↓ | UF-N | 1.7 |
| OPUS-03 | A CSV round trip adds an apostrophe to names and notes beginning with formula characters | P3 | new | — | UF-N | 1.7 |

## Where this register differs most from Astra's

* **Downgraded P0 to P1 (O1).** The loss is real and irreversible, but the path is narrow and visible. See [challenge 1](ASTRA_FINDING_VALIDATION.md#1-is-p0-proportionate-for-o1-one-tap-on-discard-deletes-a-pending-offline-expense).
* **Upgraded to P1 (F4).** A guard that is right blocks a core action in most trips. The cause, recomputation, is the deepest structural issue found.
* **New P1 (OPUS-01).** Astra saw the currency-cap root cause only at settlement (F5). It also blocks or silently truncates ordinary expenses.
* **Twelve P1s downgraded.** Most are real but bounded, visible or narrow. F2 and C01 fall to P3. F3 fell to P3 in the first version and is P2 after reconciliation.
* **Understated by Astra:**
  * D1: any custom multi-use rule with set-price or fixed benefits, reached through the default "Custom rule…";
  * U1: a stale panel creates real invitations;
  * C03: the deletion event re-copies the data;
  * R01: an unapplied printed credit is stored as resolved.
* **Reconciliation (PR #102).** OPUS-06 and OPUS-07 rose to P1, and F3 and OPUS-08 to P2. See [Reconciled priorities](#reconciled-priorities).
* **F2 amendment (PR #102).** F2 covers same-currency receipts as well as foreign ones and is required at Gate B in both scopes. Its severity is unchanged. See [F2 scope amendment](#f2-scope-amendment).
