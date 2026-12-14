# Financial cross-check

Independent second-pass review of TripTab at commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`, which is still `main`. Review date: 13 December 2026.

This is the highest-priority part of the review. It answers three questions:

1. Is TripTab's money arithmetic correct, judged against exact rational expectations and not against its own logic?
2. Which of Astra's financial counterexamples reproduce through the real HTTP routes and stored data, and how serious are they?
3. How can these defects be fixed without silently changing liabilities people have already accepted?

**Revised on 13 December 2026** after a maintainer review on PR #102. Three things are corrected: the summary's admissibility claim, the F3 and F4 judgements, and section 7's rollback design. The first version allowed snapshot reads to be switched off at any time; that was unsafe and has been withdrawn.

**Amended on 13 December 2026 (F2).** A final re-review showed that 36 of the 227 exceptions are on same-currency receipts, which the existing `exact-fx-v1` calculation cannot reach. F2 now covers both scopes. [F2 in both scopes](#f2-in-both-scopes) documents both mechanisms, section 7 detects both, and the fix follows the product owner's approved single-rounding policy ([plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval)) instead of making exact FX the default.

**Amended on 14 December 2026.** The summary records the remainder order the product owner confirmed for the new rule ([plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval)).

## Summary

* **The core allocation classes are sound, and every exception is a known finding.** 6,300 fixtures were generated across 14 classes and three seeds (1001, 2002 and 3003). TripTab refused 253 of them as inputs: 249 because of the amount cap (248 VND and 1 JPY), and 4 with a zero total. An exact rational oracle that shares no code with TripTab judged the remaining 6,047:
  * **All 6,047 conserved their totals**, and every suggested transfer cleared the trip in no more than n−1 payments.
  * **5,820 of 6,047 were admissible** under the printed-line policy: every share was the floor or ceiling of its exact entitlement, in settlement units. All 227 exceptions are in the named-adjustment classes and come from F2, premature rounding of named adjustments: 36 on same-currency GBP receipts, 27 on foreign receipts settled in GBP, and 164 on EUR receipts settled in VND. TripTab's existing `exact-fx-v1` calculation resolves the 191 foreign cases; the 36 same-currency cases are outside its reach. All 227 conserve their totals, so conservation alone does not show that each person's liability is right.
  * The oracle also flagged 386 departures from largest-remainder order, all in those same three classes. They overlap the admissibility results. Where a share is still admissible, the order decides only who receives a remainder unit. For the new rule, the product owner confirmed on 14 December 2026 that remaining units go in descending order of exact fractional remainder, with the approved ranking deciding only between identical remainders ([plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval)).
  * Whole-bill "Split equally" matched equal intent in 393 of 450 cases (F1).

  This establishes conservation, posting consistency and bounded rounding in the core classes, for the four rules the run exercised. It does not independently prove every liability or every tie winner. A maintainer re-run on PR #102 reproduced these counts and checked 33,166 member balance positions against payer credit minus returned shares.
* **The financial defects sit at the edges of the engine, not in its arithmetic.** In order of real-world consequence:
  1. **A single, currency-agnostic amount cap** (F5 plus new finding **OPUS-01**). It blocks ordinary expenses, not only large transfers, in VND, IDR, COP, KRW, ARS and CLP. In the web editor it silently truncates: a ₫1,500,000 dinner is saved as ₫150,000.
  2. **Roster-dependent remainder ties** (F4). In simulated equal-split trips, adding a mid-trip traveller is refused in 73.3–99.5% of trips after five expenses and 95.3–100% after ten (400 trials per cell).
  3. **Custom multi-use offers pool their savings** (D1). This is broader than reported: a plain "2 for £5" deal between two people splits £5.51/£4.49 instead of £5/£5.
  4. **"Whole bill" includes travellers who were not there** (F6). Someone who left before the purchase is charged a full share (£30 of a £90 dinner), and nothing marks them as absent.
  5. **"Split equally" on the whole bill stores 2-dp percentages** (F1). The first listed people always pay about 0.007–0.009% more.
  6. **CSV import into whole-unit currencies** (new finding **OPUS-02**) creates fractional yen or won shares that can never be recorded.
  7. **Premature rounding of named adjustments** (F2), on same-currency and foreign receipts alike: at most about 2 receipt minor units per person per entry, with every total conserved.
  8. **Key-order dependence** (F3). It is small in money, at most one unit per tied person, but it breaks history. Through the API, a non-financial edit reopened a settled debt, and reversing keys moved shares in 252 of 450 equal-intent fixtures. P2 after reconciliation.
* **Historical integrity.** TripTab already versions calculation rules per expense (eight versions), but it stores no results. Every balance is recomputed on each read, so liabilities depend on code that will keep changing, and F3 shows that they can already change without a financial edit. The safest foundation for every fix above is to persist each expense's accepted allocation and add a read-only reconciliation report. Corrections to accepted entries should then happen only by explicit, authorised review. See [section 7](#7-historical-integrity-and-safe-correction).

## 1. Method and independence

| Layer | What was done | Evidence |
|---|---|---|
| Fixtures | `gen_fixtures.py` (Python, no TripTab code) generates trips in 14 classes. People sets follow trip-member order, as the UI produces. Seeds 1001, 2002 and 3003, 150 fixtures per class per seed. | [gen_fixtures.py](evidence/finance/gen_fixtures.py) |
| TripTab results | `run_triptab.mts` posts each fixture through `validateLedger(..., { previous, source: 'web' })`, the server's stamping and validation path for `POST /api/ledger`. It then reads `expenseTotal`, `expenseShares`, `balances` and `settlements`. It also replays each fixture with percentage keys reversed (F3) and with one unrelated traveller appended (F4). | [run_triptab.mts](evidence/finance/run_triptab.mts) |
| Oracle | `oracle.py` derives each person's exact entitlement with Python `fractions` from the stated inputs, under explicit policy assumptions (below). It then judges TripTab's integers. | [oracle.py](evidence/finance/oracle.py), [oracle-summary.log](evidence/finance/oracle-summary.log) |
| F2 run | `f2-named-rounding.mts` posts the three named-adjustment classes as `run_triptab.mts` does. It then applies TripTab's existing `exact-fx-v1` rule through the real opt-in write and by direct calculation. The oracle judges the saved and the opt-in results. | [f2-named-rounding.mts](evidence/finance/f2-named-rounding.mts), [log](evidence/finance/f2-named-rounding.log) |
| End to end | Synthetic accounts on an isolated local Worker and D1 database. Cases are posted through `/api/ledger` and `/api/import`, read back, then balanced and settled from the stored data. Suggested transfers are recorded as real payments. | [e2e-counterexamples.mts](evidence/finance/e2e-counterexamples.mts), [log](evidence/finance/e2e-counterexamples.log) |
| Browser | Chromium at 390 × 844 against the same local Worker, for F4 and OPUS-02. | [screens/](evidence/finance/screens/) |
| Promotions | Hand-derived expectations, each with its rationale, for 11 promotion cases, compared with saved-entry shares. | [promos-crosscheck.mts](evidence/finance/promos-crosscheck.mts), [log](evidence/finance/promos-crosscheck.log) |
| Round trips | A 200-expense mixed holiday exported as CSV and JSON, re-imported through `/api/import`, and compared person by person. | [roundtrip.mts](evidence/finance/roundtrip.mts), [log](evidence/finance/roundtrip.log) |

**Oracle policy assumptions.** These are stated so a reader can disagree with them. Each is the plain reading of the control a person uses.

* Item weights are unit allocations if given, else item percentages, else each person's "counts as" weight (default 1).
* A fixed item-scoped discount reduces its lines in proportion to price. Whole-penny line parts are rounded by largest remainder, with ties going to line order. A receipt prints whole-penny line discounts, so this is legitimate. A sensitivity run with exact, unrounded spreading is reported too.
* A receipt-wide percentage discount or charge is a printed amount: base × percent, rounded half up.
* Tax, tip and receipt-wide amounts are shared in proportion to each person's item subtotal. A whole-receipt percentage split divides the final total instead.
* A named (person-specific) adjustment belongs only to the named people: equal means amount ÷ k exactly; exact means the stated amounts.
* FX: the settlement total is the bank charge, or the receipt total × the decimal rate rounded to the settlement unit. Each person's entitlement is that total × their share of the receipt.
* **Admissible** means every share is the floor or ceiling of its exact entitlement in settlement units (whole yen, whole dong and so on for JPY, KRW, VND, ISK and CLP), and the shares sum to the total. Anything else moves money between people beyond unavoidable rounding.

## 2. Generated-fixture results

The full table is in [oracle-summary.log](evidence/finance/oracle-summary.log). Each row covers 450 fixtures, except where TripTab refused the input; refusals are listed separately.

| Class | Rule stamped | Admissible | Largest deviation | Notes |
|---|---|---|---|---|
| Equal split (2–9 people, subsets) | native-minor-units | 450/450 | 0.89 unit | Correct. |
| Family weights | native-minor-units | 450/450 | 0.83 | Correct. |
| Item percentages | native-minor-units | 450/450 | 0.70 | Correct. Key reversal changed 0/426. |
| Whole-receipt percentages | native-minor-units | 450/450 | 0.78 | Correct for the stored percentages. Key reversal changed 0/335. |
| Fractional units | native-minor-units | 450/450 | 0.73 | Correct. |
| Tax, tip, discount fields | native-minor-units | 450/450 | 0.89 | Correct. |
| Item + receipt adjustments | scoped-adjustments | 448/448 | 0.86 | Correct under printed-line rounding. The exact-spread sensitivity is discussed below. |
| Named adjustments, same currency | receipt-offers | **414/450** | **1.46** | F2, same-currency mechanism: item and named-adjustment shares rounded separately, then added. Out of reach of `exact-fx-v1`. |
| FX (manual rates) | native-minor-units | 448/448 | 0.88 | Converted totals within half a unit in 448/448. |
| FX with bank charge | native-minor-units | 450/450 | 0.88 | Correct. |
| FX + named adjustments | receipt-offers | **423/450** | **1.72** | F2, foreign mechanism: the same early rounding, then a second one on conversion. `exact-fx-v1` makes all 450 admissible. |
| JPY settlement | native-settlement-v2 | 449/449 | 0.88 | Every share is whole yen; every transfer is recordable. |
| VND settlement, EUR receipts, named | native-settlement-v2 | **38/202** | **445 đồng** | F2, foreign mechanism, at whole-đồng scale (about 1.6 euro-cents). `exact-fx-v1` makes all 202 admissible. **248 more inputs were refused by the cap (OPUS-01).** |
| Whole bill "Split equally" | native-minor-units | 450/450 vs stored %, **393/450 vs equal intent** | **20 units** | F1. Key reversal changed shares in **252/450** (F3 mechanism). |

Other results:

* **Settlement, every class.** Balances summed to zero, the suggested transfers cleared every trip exactly, and no more than n−1 transfers were suggested. All transfers were recordable except where the cap or fractional units intervene (sections 4 and 5).
* **Late joiner** (one unrelated traveller appended). Even in these one-expense trips, refusals were frequent: 134/450 equal-split trips and 132/450 named-adjustment trips (see F4).
* **Exact-spread sensitivity.** Spreading item discounts exactly instead of in whole pennies makes 6 of 448 adjustment fixtures inadmissible, with deviations up to 109 pence. Every case is a degenerate tiny line (for example two 1p items with a 1p discount and a £6.52 charge). Whole-penny line rounding decides whether a line reaches exactly £0. A zero line then drops out of the base for receipt-wide charges. This is a design property, not an ordinary-use defect: **a fully discounted (free) item exempts its eater from receipt-wide charges such as service.** It is a policy question for the product owner (section 6).

### F2 in both scopes

A final re-review on PR #102 reproduced the 1,102 scored named-adjustment fixtures. This review re-ran them under the saved rule and under TripTab's existing `exact-fx-v1` rule ([f2-named-rounding.mts](evidence/finance/f2-named-rounding.mts), [log](evidence/finance/f2-named-rounding.log)).

| Class | Scored | Inadmissible under the saved rule | Existing `exact-fx-v1` |
|---|---:|---:|---|
| Same-currency GBP | 450 | 36 | Ineligible: the opt-in write and the calculation both refuse a receipt in the settlement currency |
| Foreign receipt settled in GBP | 450 | 27 | All 450 admissible, so all 27 resolved |
| EUR receipt settled in VND | 202 | 164 | All 202 admissible, so all 164 resolved |

A reference table supplied with the re-review matched this run for all 227 cases: the same fixtures, the same saved shares and the same `exact-fx-v1` shares. It is not committed; the generator, the oracle and the F2 script reproduce it.

**Two mechanisms, one cause.**

* **Same currency.** `applyAdjustments` divides a named amount into whole units per person (`lib/adjustments.ts:178–179`). `shares()` adds those to each person's separately rounded item share (`lib/model.ts:924`), and `expenseShares()` returns the sum unchanged for a receipt in the settlement currency (`lib/model.ts:1069–1070`). Two roundings, each defensible alone, can push one person a whole unit past their combined entitlement.
* **Foreign currency.** The same early-rounded receipt-currency shares then become the weights for apportioning the converted total (`allocateExact`, `lib/model.ts:1072`), which rounds a second time.

`exact-fx-v1` combines the exact item and named-adjustment parts in integer arithmetic and rounds once, on the converted total (`exactFxShares`, `lib/model.ts:1010–1059`). It refuses a receipt in the settlement currency (`lib/model.ts:529`, `:683–685` and `:1014`), so it cannot fix the same-currency mechanism. Making it the default would resolve 191 of the 227 results.

**A domestic regression case.** Seed 1001, fixture 1193 (receipt `e001193-647c7374`): two people share £566.91 of items and a £6.49 charge named equally to both. Each person's combined entitlement is (£566.91 + £6.49) ÷ 2 = £286.70. TripTab rounds the item half (£283.455) and the charge half (£3.245) separately and gives both extra pennies to the first person: £286.71 and £286.69. The combined entitlements are whole pennies, so no tie rule is involved: any implementation of the approved policy must give £286.70 each.

**Conservation is not correct liability.** All 227 results sum exactly to their totals, balance to zero and settle, so a conservation check, such as those in the repository's tests, cannot detect them. Only a per-person comparison with an independent exact entitlement shows that one person pays a unit that belongs to another. Detection and regression criteria must make that comparison (section 7, and plan packages 2.1 and 2.3).

**The approved policy.** On 13 December 2026 the product owner approved single rounding for both scopes ([plan §2.5](FINAL_REMEDIATION_PLAN.md#25-product-decisions-that-need-approval)): combine exact individual entitlements before rounding; round once, at the final allocation; preserve the exact total; distribute unavoidable remainder units deterministically; and give equivalent inputs equivalent outcomes, whatever the serialization or participant order. It applies to new or explicitly financially edited entries under a new rule version. Accepted liabilities stay as they are unless corrected through the authorised correction workflow. The verification judged the policy under the printed-line policy: amounts printed on the receipt, such as whole-penny line discounts, are inputs, and only the division between people is rounded once.

**Limits of this check.** It covers the three named-adjustment classes, one expense per trip. The re-review's reference table ranks ties by a legacy order, for diagnosis only; that ranking does not define the new rule's tie rule. `exact-fx-v1` shows that combining before rounding works for foreign receipts. Whether its tie order meets the policy's ordering requirement was not tested.

## 3. Reproduction of Astra's counterexamples

"E2E" means the case was posted through the real routes on the local Worker and read back, and the balances were computed from the stored record.

| Astra case | Reproduced? | How | What happens | Independent judgement |
|---|---|---|---|---|
| **F1** Whole bill → Equally on £600 for 3 | Yes, E2E | Stored `{33.34, 33.33, 33.33}`, rule native-minor-units | Ana £200.04, Ben £199.98, Cara £199.98; payer owed £399.96 not £400 | Real ordinary path. Error ≈ 0.007–0.009% of the bill, always against the first-listed people, and visible in the editor's preview. **Confirmed but overstated: P2**, with a trust gate (see scale table below). |
| **F2** VND fee | Yes, at scale | 202 EUR→VND fixtures with named adjustments | 164/202 inadmissible; worst 445 đồng ≈ £0.013 | Bounded by about 2 receipt minor units per person per entry. An opt-in exact review already exists for foreign receipts. The same early rounding also affects same-currency receipts (36 of 450 GBP fixtures), which that review cannot reach; see [F2 in both scopes](#f2-in-both-scopes). **Confirmed but overstated: P3**, required at Gate B in both scopes. |
| **F3** Reordered equal percentages after settlement | Yes, E2E | Settle £10.01 50/50, then rename and post `{b:50, a:50}` | HTTP 200; rule kept; a 1p debt reappears. The activity shows only an "update", because the history diff sorts keys. | Mechanism real. No ordinary UI path found: the editor writes keys in trip-member order. Possible origins are MCP drafts updating an existing expense, imports, and old or third-party clients. At most 1 unit per tied person. But the whole-bill "Split equally" maps that the UI creates are exactly the ones affected: reversing their keys moved shares in 252 of 450 fixtures. A non-financial edit that reopens a settled debt breaks history integrity. **Confirmed but overstated: P3 in the first version; P2 after reconciliation**, with an integrity regression test. Fixed by the allocation snapshot (section 7). |
| **F4** Late joiner | Yes, E2E and in the browser | 10 ordinary 2-person meals, then append Cara | HTTP 400 "Changing travellers would redistribute 'Meal 1'…". In the browser, "Retry updates" repeats the refusal. | **Confirmed but understated: P1.** See the frequency table below. |
| **F5** Suggested 1,200,000 VND transfer | Yes, E2E | Two 600,000 VND nights | The suggested payment is refused with HTTP 400 | **Confirmed but understated: P1.** The same cap refuses ordinary expenses (OPUS-01). |
| **F6** Absent traveller added by Whole bill | Yes, model and code | `trip-app.tsx` Whole bill button: `equalPercentages(trip.members.map(...))`. Model check: [f6-absent-whole-bill.log](evidence/finance/f6-absent-whole-bill.log) | Every member is preselected, including people who have left and retired placeholders. Cara left on 2 August. A £90 dinner on 5 August goes from £45/£45/£0 to **£30/£30/£30**. The server accepts it, and the split control shows no "left" marker. | A full share moves contrary to the trip's own presence dates, with no signal. **Confirmed: P1.** The fix is small. |
| **F7** CSV `"Alice,Bob"` | Yes, E2E | `previewImport` then `/api/import` | A third person "Alice,Bob" owes £10; Bob owes £5 | Visible after import, but the preview hides the allocation. **Confirmed but overstated: P2.** |
| **D1** Custom "cheapest of 2 at £1" | Yes | Saved-entry shares | £10 / £1.41 / £6 / £0.09 (expected £10 / £1 / £6 / £0.50) | **Confirmed; scope broader than reported: P1.** See section 6. |
| **D2** Named £4 coupon, then Whole bill 50/50 | Yes | Saved-entry shares | £6 / £10. The screen says the percentages include discounts, and Astra's capture shows "£6.00 · £10.00" beside "Split equally". | The money follows a defensible precedence and the amounts are visible. The explanatory text is wrong. **Confirmed but overstated: P2.** |
| **D4** Editing one grouped offer | Yes | `previewAdjustment` + validation | Sibling's manual £3/£0 allocation silently cleared; £5.50/£8.50/£10 becomes £8/£8/£8. The preview shows +£1/−£2/−£2 (vs. no coupon) when the real change is +£2.50/−£0.50/−£2. | Narrow path, but the preview misleads. **Confirmed but overstated: P2.** |

**F1 scale** ([f1-scale.log](evidence/finance/f1-scale.log)):

| People | Bill | First person overpays | Most underpaid |
|---|---|---|---|
| 3 | £600 | £0.04 | −£0.02 |
| 3 | £6,000 | £0.40 | −£0.20 |
| 7 | £6,000 | £0.26 | −£0.34 |
| 9 | £6,000 | £0.53 | −£0.07 |
| 3 | £960,000 | £64.00 | −£32.00 |

**F4 frequency** ([f4-late-joiner.log](evidence/finance/f4-late-joiner.log)). This is the share of trips in which appending one unrelated traveller is refused. Each trip has ordinary expenses with random amounts, split equally among everyone; 400 trials per cell.

| Travellers before | 1 expense | 3 | 5 | 10 | 20 |
|---|---|---|---|---|---|
| 2 | 24.8% | 52.5% | 73.3% | 95.3% | 99.5% |
| 3 | 43.3% | 82.3% | 95.5% | 99.8% | 100% |
| 4 | 57.0% | 90.0% | 99.3% | 100% | 100% |
| 6 | 69.8% | 97.0% | 99.5% | 100% | 100% |

Astra wrote that "one problematic receipt can obstruct a long trip". In these simulated equal-split trips, most trips in progress are obstructed: 73.3–99.5% after five expenses and 95.3–100% after ten. Trips with other split types were not simulated.

The guard itself is correct. Ties rotate over the whole roster (`remainderOffset(id, members.length)`), so appending anyone moves pennies on old receipts, and the guard rightly refuses that. The user, however, has no way forward:

* Editing the named expense in a separate save does not help. The next roster change re-checks it, because its ties still depend on roster size.
* Only changing an amount, or deleting and re-entering expenses, unblocks it. That falsifies a correct record.
* The product explicitly supports mid-trip joiners (`joinedOn`). Removing an accidentally added traveller who has no shares is blocked the same way.

`tests/roster-allocation.test.ts` asserts the refusal as the expected outcome, so the suite protects the block.

## 4. Amount cap (F5 + OPUS-01): one root cause

`MAX_AMOUNT = 100,000,000` hundredths (1,000,000 major units) applies in every currency to item amounts, converted expense totals, bank charges, payments and offer values. The E2E results ([log](evidence/finance/e2e-counterexamples.log)):

* VND holiday, a 1,500,000 đồng dinner (about £45): **refused, HTTP 400**.
* VND holiday, the suggested 1,200,000 đồng repayment: **refused**.
* GBP holiday, an Rp 2,000,000 receipt (about £96): **refused**.
* In the generated set, **248 of 450 VND fixtures** (EUR receipts between €1 and €200) were refused.
* **In the web editor the amount is truncated, not refused** ([log](evidence/finance/ui-opus01-vnd-cap.log), [screenshot](evidence/finance/screens/opus01-vnd-dinner-before-save.png)). Typing `1500000` for the ₫1,500,000 dinner leaves `150000` in the field. The seventh keystroke is rejected by `parseAmountText`, and the hint blames the formatting ("Use digits with one decimal point or comma…"). Save stays enabled and **stores ₫150,000**. This is the most likely real-world outcome of the cap: an under-recorded expense, not a visible refusal.

Approximate value of 1,000,000 units, using rough 2026 rates (illustrative only):

| Currency | Approx. value | Consequence |
|---|---|---|
| VND | ~£30 | Dinners and hotel nights refused; holiday unusable as a settlement currency |
| IDR | ~£48 | Same |
| COP | ~£190 | Group meals and hotels refused |
| KRW | ~£540 | Hotels and tours refused |
| ARS | ~£600 (volatile) | Hotels and tours refused |
| CLP | ~£800 | Hotels and tours refused |
| HUF, AMD, LKR | ~£2,000–2,500 | Villas and group bookings refused |

All are offered in the currency picker.

The fix is a single safe-integer analysis, not a per-feature patch. A cap of 10¹² hundredths keeps 1,000 such amounts below 2⁵³, and allocation already uses `BigInt`. The new cap must reach the expense and payment schemas, MCP tool schemas, offer-rule `money`, import parsers and UI inputs together.

## 5. CSV import into whole-unit currencies (OPUS-02, new)

* The generic "Paid by / Shared by" CSV splits each amount in **hundredths** regardless of currency: `floor(amount / n)` plus a remainder. It also stamps the legacy `receipt-total` rule, which skips the whole-unit checks that new entries get.
* `hundredths()` accepts two decimals for every currency, so `1000.50` yen is imported as given.
* The result, E2E: a holiday imported from **whole-yen** amounts (¥1,000 and ¥2,000, split three ways) shows **"Aki owes JP¥0.01"** and **"Cho pays Ben JP¥999.99"**, with disabled "Record paid" buttons ([screenshot](evidence/finance/screens/opus02-jpy-import-balances.png)).
* Recording the suggested amounts is refused ("JPY payments must be whole currency units"). Paying whole yen leaves permanent sub-yen residuals ([log](evidence/finance/e2e-counterexamples.log)).
* The app's own banner calls these "historical amounts", but they were created by today's import.
* Astra's table states that a fractional JPY total is "rejected". That is true for web entries but not for CSV import.
* Severity **P2**: the money involved is trivial, but an imported holiday can never show as settled.

## 6. Promotion semantics

Each case is classed as a maths defect, a misimplemented rule, an ambiguous rule, misleading UI or a legitimate alternative policy. Expected values were derived by hand ([log](evidence/finance/promos-crosscheck.log)).

| Case | TripTab | Expected | Class |
|---|---|---|---|
| BOGOF preset, £10/£8/£6/£0.50, saving to free items | 10/8/0/0 | 10/8/0/0 | Correct |
| Second-for-£1 preset | 10/8/1/1 | 10/8/1/1 | Correct |
| Custom cheapest-of-2 at £1, reward to discounted portions (D1) | 10/1.41/6/0.09 | 10/1/6/0.50 | **Misimplemented rule**: savings pooled across uses |
| Custom £1 off the cheaper of each 2 | 10/6.40/6/1.60 | 10/7/6/1 | **Misimplemented rule**: same cause, even when every use saves |
| Custom "2 for £5": Ada 3.50+3.00, Ben 2.80+2.50 | 5.51/4.49 | 5/5 | **Misimplemented rule**: TripTab forms the deals itself, then ignores them |
| "2 for £5" with owners interleaved by price | 5.34/4.66 | (unknowable) | **Ambiguous**: which items formed each deal is not on the receipt |
| £3 item coupon, then 10% basket voucher | 3.60/1.80/8.10 | same | Correct (documented order) |
| Same £2 voucher in the Discount field and as a coupon row (D5) | 3/3 | 4/4 if one voucher was meant | Duplicate-entry hazard; both could be intentional |
| Named £4 coupon, then whole bill 50/50 (D2) | 6/10 | 6/10 or 8/8 | **Misleading UI**: precedence is defensible, the text promises the other |
| BOGOF over 2 × £3 (shared line) + 1 × £3 | 3/3/0 | tie | Legitimate policy, but the tie winner is silent |
| D4 sibling allocation | cleared | kept or asked | **Misimplemented rule + misleading preview** |

The root cause of D1 is in `lib/offer-rules.ts` and `lib/adjustments.ts`:

* Only `pairing: 'highest-lowest'` presets keep per-use savings (`pairSavings`).
* Untagged multi-use rules add the savings together and redistribute the total by reward price.
* So it applies to every custom rule with `buy` and more than one use, wherever savings are not proportional to price: set price ("2 for £5", "3 for £10") and fixed amount per use ("£1 off each pair"). Percentage and cheapest-free rules are unaffected, because their savings are proportional.
* Unit tests check the aggregate saving amount only (`receipt-offer-rules.test.ts:70`), never the per-line result.

**Recommended rules.** These are product decisions to record and test:

1. A per-use offer keeps each use's saving inside that use. Within a use, the saving follows the user's choice: the discounted portions, or proportionally across the use.
2. When TripTab must guess which items formed each use, it says so in the review and offers "spread the total saving proportionally" as the neutral default.
3. A named or person-specific adjustment always wins over whole-bill percentages. The editor says so wherever both exist and shows the resulting amounts beside the percentages.
4. Editing one offer never silently changes another's manual allocation. Ask, or keep it, extending it with zero parts.
5. Preview deltas are always "compared with the saved receipt".
6. Free items and service charge: decide whether receipt-wide charges such as service apply to the gross or the net of each person's items, and say so. Today a fully discounted item exempts its eater.
7. Two identical savings from different controls on one receipt produce a warning, not a refusal.

## 7. Historical integrity and safe correction

### What exists today

* Every expense carries `adjustmentAllocation`, a calculation-rule version. There are eight, plus the legacy absence.
* An unchanged expense keeps its rule even when re-saved (`prepareCalculationRules` and `sameStoredValue`).
* A roster guard refuses changes that would move posted shares.
* A money-format fence refuses old bundles (HTTP 426).
* The opt-in "Review FX rounding" flow already shows the right *shape* of an authorised correction: old against new, explicit choice, a recorded event.

### What is missing

* **Results are not stored.** Balances are recomputed from inputs on every read. Two kinds of change in rule code can therefore alter accepted liabilities:
  * an edit to a historical rule's implementation;
  * a change in an input the rule depends on but that is not part of its financial identity, such as roster size (F4) or JSON key order (F3).
* There is no independent reference oracle in the tests (section 8). There is also no read-only way to measure how many saved entries a proposed fix would touch.

### Evaluation of Astra's "versioned allocation contract"

The direction is right, but Astra places it late (10b, after 06–08). It should come **first** in the financial phase: every correctness fix (F1, D1, F2 in both scopes, F4 ties, OPUS-02) is a new rule, and each must provably leave every existing entry untouched. Four parts:

1. **Allocation revisions.** The server keeps each accepted allocation as an immutable revision, in its own table rather than inside the trip JSON, so that older code ignores it and cannot strip it. A revision holds:
   * the trip, the entry, a revision number and the entry's active pointer;
   * the payer, the currencies and the totals;
   * the rule, and the per-person shares keyed by member ID;
   * the replay context: input order, roster, weights and FX;
   * a digest, and provenance, including whether it was recorded at save or reconstructed by a backfill.

   Writes to revisions commit atomically with the trip's compare-and-set. A failed trip write, including one that updates zero rows, changes no revision.
2. **Read path.** Once activated, balances use the stored revisions, and recomputation becomes a verification step. This removes the F3 and F4 mechanisms for history: a roster append or a key reorder cannot change a stored result. After activation, a missing, stale or conflicting revision leads to protected legacy handling or a read-only review, never to a silent recalculation.
3. **Rule registry and reference fixtures.** Observed behaviour is frozen for all eight named rules and for the absent-rule legacy mode, separately from independently derived expected policy (package 2.1). This review's harness is a starting point. It exercised only four named rules, and its round trip compares balances by name.
4. **Read-only baseline and reconciliation.**
   * Before any backfill, a pinned baseline on an authorised copy records each entry's inputs, context and current result, labelled current-as-of. Unknowns are reported separately (2.3a).
   * Before activation, a second pass verifies completeness and zero unexplained per-entry, per-person differences across every consumer (2.3b).
   * The report also computes what the newest rule would give, for information only.
   * It flags the known classes:
     * whole-bill percentages equal to the rounded equal split (F1 candidates);
     * custom multi-use offers with price or amount benefits (D1);
     * named adjustments whose saved per-person shares are not admissible against the exact combined entitlement, on same-currency and on foreign receipts, reported separately (F2). Conservation is not the test: all 227 F2 results in this review's corpus conserve their totals;
     * imported sub-unit shares in whole-unit currencies (OPUS-02);
     * percentage keys not in trip-member order (F3).
   * It writes nothing, and gives totals by trip and by person.

### Correcting accepted entries

Separate three things:

* **Future fixes.** These apply to new and financially edited entries only, through one new immutable rule shared by packages 3.1 and 3.2.
* **Detection.** The reconciliation report, run by operators and shown to owners as "N entries were calculated with an older rule". It changes nothing.
* **Authorised correction.** Each entry gets a "Review calculation" action, modelled on the existing FX review:
  * approval is bound to the actor, their authority, the entry revision, the target rule and the exact before and after per-person vectors, and a stale review is rejected;
  * it shows old and new amounts per person, and the effect on balances and on payments already recorded, which are kept;
  * it defaults to "Keep as is" and records a history event with both versions;
  * the existing FX review follows the same rules;
  * there are no implicit upgrades and no bulk corrections.
* **Settled holidays.** These show the residual a correction would create (for example "Ben would owe Ana £0.04") and default to leaving the entry unchanged.

### Migration and rollback

1. **Compatible readers** ship first, so that every client, including the previous and the immediately preceding bundles, can read trips that carry revisions.
2. **Dual writes.** New and financially edited entries get revisions. Reads still recompute.
3. **Baseline (2.3a)** on an authorised copy, and a **rehearsed restore**.
4. **Backfill** existing entries from what they resolve to today. It is resumable and checks each trip's revision. Backfilled revisions are labelled "current as of <date>": prior acceptance cannot always be recovered, so the backfill freezes the current result rather than proving it was the accepted one. Entries that cannot be computed are listed for review, never guessed.
5. **Verify (2.3b).** Every entry has a revision, and there are zero unexplained per-entry, per-person differences across the browser, exports, invitations, settlements, offline sync and MCP.
6. **Fence.** Every writer that would recompute, including older clients and non-UI writers, is refused with HTTP 426 before any mutation. A UI flag alone cannot contain writes.
7. **Authoritative reads**, then the **F4 guard change**, then amounts above the old cap (package 2.4).
8. Only then ship the new rule (F1 equal intent, D1 per-use savings, involved-member ties keyed to stable member identity, and single rounding of named adjustments in both scopes under the approved policy), stamped only on new or financially edited entries. Accepted entries change only through the authorised correction.

**Rollback.** Authoritative reads may be turned off only before any divergence, and only with a verified zero-difference report. Once data diverges, for example after Cara has joined a trip whose earlier ties are stored, older code would recompute those ties against the larger roster and could reopen settled debts. From then on, keep compatible readers, stop the affected writes if needed, and roll forward.

## 8. Why the existing tests did not catch these

| Gap | Example |
|---|---|
| Conservation-only properties | `adjustments.test.ts` checks that shares sum to the total, which D1 and F2 satisfy while moving money between people. |
| Aggregate-only offer assertions | `receipt-offer-rules.test.ts:70` checks the untagged saving amount, never per-line nets. |
| Guards tested as outcomes, not user journeys | `roster-allocation.test.ts` asserts the refusal. No test asks whether a mid-trip traveller can ever be added. |
| Single-currency boundaries | The `MAX_AMOUNT` boundary is tested in GBP only. No VND, IDR or KRW entry or payment test exists. |
| No whole-unit import tests | `import-ledger.test.ts` has no JPY, KRW or VND case. |
| No independent oracle | Expected values come from the same model functions or hand-picked constants. There is no rational reference and no key-permutation test (only member-order reversal for settlements). |
| UI helpers not tested against intent | `equalPercentages` is not asserted to produce equal money. `share-split.test.ts` never references it. |

The browser suite (two projects) mostly serves fixture API responses: there are 168 `route`/`fulfill` calls, and the config states "API responses are fixtures". Service workers are blocked, and "WebKit" is desktop WebKit, so browser passes do not establish financial results end to end, offline behaviour, or iPhone behaviour.

**Recommendation.** Avoid inflating the test count. Add about 15 high-value tests:

* the oracle harness as a property test on 1,000 seeded fixtures per class, with permuted keys and appended travellers;
* one E2E route test per counterexample above;
* a currency-matrix boundary test (amount, conversion and payment at the cap, per whole-unit currency);
* a whole-unit import test;
* per-line offer assertions for each benefit type;
* round-trip checks that compare per entry and per member ID. This review's own round-trip script compares balances by name.

## 9. Limitations

* Generated fixtures have one expense per trip, apart from the late-joiner simulation and the 200-entry round trip. Multi-entry interactions beyond those were not exhaustively generated.
* The F2 run ([log](evidence/finance/f2-named-rounding.log)) also exercised `exact-fx-v1` on the 652 scored foreign named-adjustment fixtures, one expense per trip. It did not test whether any rule's tie order meets the approved policy's ordering requirement; package 2.1's permutation tests do that for the new rule.
* The generated run exercised four of the eight named rules (native-minor-units, scoped-adjustments, receipt-offers and native-settlement-v2). There was no generated corpus for the absent-rule legacy mode.
* The oracle establishes conservation and admissibility. It does not determine exact tie winners, which depend on policy, so it does not independently prove every liability.
* The F4 frequencies come from simulated equal-split trips ([f4-late-joiner.mts](evidence/finance/f4-late-joiner.mts)), 400 trials per cell. Trips with other split types were not simulated.
* The round-trip script compares balances by name. It matched the one renamed traveller explicitly, but a by-name comparison can hide a mismatch. Package 2.1 compares by member ID.
* The oracle's policy assumptions are stated above. Where TripTab follows a different but legitimate policy (whole-penny line discounts, charges shared by net items), the oracle was aligned with it and the difference is reported, not counted as a defect.
* Exchange-rate values in section 4 are approximate, for scale only. No external rate service was called.
* Legacy rule versions (undefined, `selected-participants`, `receipt-total`, `rotating-remainder`) were exercised through imports and the existing test fixtures, not through a generated legacy corpus.
* No production data or system was accessed. All accounts were synthetic, on an isolated local Worker and D1 database.
