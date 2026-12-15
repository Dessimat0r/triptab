# Package 1.6 follow-up: complete D1 containment

Containment and honest presentation only. No calculation, stored record, migration or financial rule version changes. Stacked on the package 2.1 oracle (PR #112), whose register this updates.

## What the oracle found

Reproduced from the `stamped` register at `bf1e906` (`docs/remediation/oracle-expected-failures.md`):

1. **17 D1 fixtures were still accepted.** Package 1.6 exempted every percentage benefit. But "buy 2, 50% off the cheaper" saves half of each use's *cheaper* item. That saving is proportional to the rewarded portion, not to the use. With the default split ("follow item shares"), the calculator pools the uses' savings and spreads the total over every line by price, so saving moves between uses.
2. **44 preset fixtures were refused although correct.** "Buy one, get one for a set price" with its saving shared across every item met owner decision D01 (PROGRAMME.md: spread over the promotion's items in proportion to price). Package 1.6 refused it whenever it was used more than once. Its message then recommended that same preset.

Hand-derived example (`tests/offer-containment.test.ts`, `tests/oracle/offer-lines.test.ts`). Ada buys £9.50 + £7.00 and Ben £5.20 + £3.10, as two uses of "buy 2, 50% off the cheaper":

| | Ada's saving | Ben's saving | Lines |
|---|---|---|---|
| Each use keeps its saving | £3.50 | £1.55 | 9.50 / 3.50 / 5.20 / 1.55 (discounted portions) |
| Pooled, "follow item shares" (what 1.6 accepted) | £3.36 | £1.69 | 1.93 / 1.43 / 1.06 / 0.63 off |

## The policy now (`lib/offer-containment.ts`)

Nothing is trusted from the rule's shape: not the benefit type, and not the pairing tag. For every item offer with a qualifying quantity used more than once on its receipt:

1. The calculator reports each use as it formed it: portions, rewarded portions and saving. This is a reporting-only hook (`applyAdjustments(..., trace)`, `offerSaving().sets`), and no amount changes. All nine historical modes' frozen observed vectors are byte-identical.
2. The policy rebuilds the allocation the stored choice **means**:
   * **"Give saving to discounted portions"**: each use's saving goes on that use's rewarded portions, by price.
   * **Default**: each use's saving stays inside that use, by price.
   * **D01 sharing**: the total goes over all the promotion's items, by price. This applies only to an **uncustomised** "Buy one, get one free" or "Buy one, get one for a set price" preset: buy 2, cheapest 1, set price (its own price may be chosen), no maximum, no use limit, no other field. The tag alone is never enough. The editor now names this option "Share across all the offer’s items" and states its meaning under the select.
3. TripTab's line parts must match that allocation (largest remainder in the calculator's minor units). An exact tie for the last unit may go either way within a use, but the parts must be **jointly admissible**: the exact sum of one admissible split per use, chosen together. Otherwise a new or financially changed offer is refused. (Corrected after review; see "Joint admissibility correction" below.)
4. If the amount is not the sum of the uses' savings, the offer cannot be checked and is refused. That happens with a printed saving that differs from the calculation, or a binding maximum.

Unchanged from 1.6: one policy at every write boundary, single-use offers unaffected, and an offer whose record, qualifying lines and result are exactly as stored on the previous version of the same entry keeps its calculation.

### Product direction, point by point

| Direction | How it holds |
|---|---|
| Each use's saving stays within that use by default | The default meaning, checked per line |
| Saving allocated to discounted portions stays accurate | Checked per use on rewarded portions; the exact pair branch passes the same check |
| Deliberate proportional sharing permitted where explicit and correct | Only the uncustomised pair presets, with the option named and explained in the editor, and the line parts verified |
| Pairing metadata alone never establishes safety | A tagged rule with any other benefit, a limit or a maximum is checked per use and refused when pooled (`offer-containment-pairing.test.ts`) |
| Ambiguous or unsupported allocations refused with a useful alternative | The message names the reason (split, printed saving, maximum) and suggests only alternatives that work. "Give saving to discounted portions" is suggested only when the policy, run on that variant, accepts it. Adding each use as its own offer always works. |

### Refusal message

Every variant contains "TripTab can’t yet keep each use’s saving with its own items". For example:

> “Half price” is used 2 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items. Choose Give saving to discounted portions, or add each use as its own offer on just its items.

> “2 for £5” is used 2 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items. Add each use as its own offer on just its items, or enter the saving as an amount and use Split between items manually.

The 1.6 message recommended "Buy one, get one for a set price", a configuration it refused. Tests assert that no message recommends a preset.

## Write boundaries

All writers call `offerContainmentError`, so the policy change reaches each one without per-boundary code:

| Boundary | Call site | Test |
|---|---|---|
| Web editor (live refusal, Add disabled) and save checklist | `components/adjustment-editor.tsx`, `lib/expense-readiness.ts` | `browser/offer-containment.spec.ts`, `offer-containment-policy.test.ts` |
| `/api/ledger`, import, offline sync | `validateLedger` (`lib/model.ts`) | `offer-containment-routes.test.ts`, `offer-containment.test.ts` (import with `preserveCalculationRules`) |
| MCP | `app/mcp/route.ts`, then `validateLedger` | routes test, `offer-containment.test.ts` (`source: 'mcp'`), pairing test |
| Receipt chat, scan and reconciliation proposals | `lib/receipt-offer-proposals.ts` | `offer-containment.test.ts`: a custom deal, and a BOGOF whose printed line differs, are refused; a matching printed line is proposed |

Bypass attempts covered by tests:
* printed overrides: preset shared across the offer, discounted portions, and free item;
* binding and non-binding maximums;
* use limits;
* quantity changes that add uses, and ones that keep every use on one line, which are still correct and accepted;
* a customised preset: another benefit, or customised in the editor's Custom rule fields;
* a client-supplied tag on `/api/ledger`;
* a retained adjustment ID with a financial change;
* copies and moved records.

## The 17 and the 44, each accounted for

Per-fixture tables: [`fixture-accounting.md`](fixture-accounting.md), generated from the committed fixtures and vectors.

* **44 presets: all accepted.** Each observed record is byte-identical to TripTab's result before package 1.6 (`16cdb89`), and its register keys are identical to that register. 31 meet the policy. 13 keep only pre-existing keys unrelated to containment: OBS-2.1-1 whole-unit printing (JPY, KRW, VND), or F3/F4 tie order. OBS-2.1-3 is resolved and removed from the register.
* **16 of the 17: refused.** Each is a percentage off the cheapest item(s) with "follow item shares", over two uses. Each is now one `trip-refused` key attributed to D1.
* **`offers/210110/87`: accepted, deliberately; registered as OBS-2.1-1 only since the consolidation with `main` (D1 + OBS-2.1-1 on this branch before it).** It is a JPY "buy 3, 25% off the cheapest" with "discounted portions", used twice. TripTab puts ¥9.75 on use 1's rewarded line and ¥378.25 on use 2's. That is exactly the oracle's own per-use policy computed in hundredths (`offerDetail`, quantum 1). The oracle's whole-yen policy gives ¥10 / ¥378. No saving crosses uses; the difference is OBS-2.1-1's sub-yen printing. `attribution.ts` co-attributes it to D1 by input shape. Refusing it would refuse a correctly allocated percentage offer. **Owner decision (confirmed):** it stays accepted, and its whole-yen discrepancy belongs under OBS-2.1-1. The unsupported D1 co-attribution is removed by #112's outstanding oracle correction, not here, so that this branch does not overwrite #112's comparator and attribution changes. #112 has since merged, and the consolidation below takes its attribution unchanged: fixture 87's six keys are OBS-2.1-1 only.

## Joint admissibility correction (review of `fdf4e62`)

**Defect.** `misallocation()` checked each line on its own against a lowest and highest part summed over every use's possible split. Per-line bounds are not a joint condition. Four £1 items with an untagged "1p off every two", shared proportionally: each use must get exactly 1p. The calculator's pooled split gives `[1, 1, 0, 0]`. Every line is within its bounds (0–1), so `fdf4e62` accepted it through `validateLedger`, although the first use gets 2p and the second none. The same happens when several quantities share one receipt line. A quantity of 3 at £1.50 each plus three £1.50 items forms uses {A, A}, {A, B} and {C, D}. The pooled `[2, 1, 0, 0]` leaves the third use with nothing.

**Correction (containment only).**
* `admissibleSplit()` describes each use's largest-remainder results exactly: the units every result gives, plus the one exact tie (the lines in it, and how many of them take a unit).
* `jointlyAdmissible()` accepts TripTab's parts only if one tie choice per use sums to them exactly. Each use gives its tie units to distinct lines, and each line takes exactly the units its part leaves. This is decided as a bipartite assignment (augmenting paths), so a line shared by several uses is handled.
* The parts must also add up to the offer's saving.
* D01 sharing is one group, as before.
* Nothing in the calculation changed. Where the parts are not jointly admissible, the new or changed offer is refused, with the existing message. Historical entries keep their stored calculation.

**Tests.**
* `tests/offer-containment-joint.test.ts`:
  * the reported case on the web, MCP and import paths;
  * the same tie accepted when it falls one unit per use;
  * a receipt line shared by two uses;
  * unchanged historical entries, and printed or capped refusals;
  * direct tests of `admissibleSplit` and `jointlyAdmissible`;
  * 3,000 random instances checked against brute-force enumeration.
* `tests/offer-containment-routes.test.ts`: the reported case through `/api/ledger`. It is refused, persists nothing and leaves the sync revision unchanged; the one-unit-per-use order is accepted.
* The randomised test in `offer-containment.test.ts` now enumerates every admissible split of every use and requires an exact match. The old per-line tolerance of one unit is gone. It covers 1,200 receipts with repeated prices, quantity lines and shuffled scope order, so exact ties are common. It asserts that ties are exercised both accepted and refused. On `fdf4e62` it fails on the first such receipt.

**Oracle.** No frozen observed vector changed in any mode (`oracle:freeze --phase observed`: 130 of 130 unchanged), so the 44 restored presets, the 16 refused percentage cases and every register are as on `fdf4e62`. No register entry is edited here.

## Oracle changes (each justified in `docs/remediation/oracle-expected-failures.md`, "Package 1.6 follow-up")

* Observed: only `stamped/offers` changed (156 of 1,000 fixtures): 44 refused → accepted, 16 accepted → refused, 96 refusal text only. The 96 are 90 existing D1 refusals plus 6 whole-unit percentages whose earlier sub-unit refusal is now reported as D1. Every other file is byte-identical ([`freeze-observed.log`](freeze-observed.log)).
* Expected vectors: unchanged. Historical registers: +0 −0 in all nine modes ([`freeze-expected.log`](freeze-expected.log)).
* `stamped` register: +202 −348 pairs. D1 had 113 fixtures and 118 pairs on this branch before the consolidation with `main`; it has 112 and 112 after it (see below). OBS-2.1-1 has 322; F3 2,639 and F4 2,165 (the 13 restored presets). OBS-2.1-3 is removed.
* Oracle tests: the refusal regex moved to the new stable phrase. `offer-lines.test.ts` now asserts that the percentage case is refused. A Layer B mutation test now catches containment returning to a D01 preset.

## Consolidation with `main` (PR #112 merged at `90d3ed9`)

This branch now includes PR #115 (`58cda8e`, joint per-use admissibility above) and is merged with `main` at `90d3ed9`, the squash of the approved oracle PR #112, whose tree equals its reviewed head `884e7bd`. The merge was made against `884e7bd` first, so that git saw the real common history and only genuine overlaps conflicted, then with `main` itself (no content change, the trees being identical). Conflicts were confined to oracle test code, documentation and the `stamped` register; no application file conflicted.

* **Kept from #112:** the comparator's tie-count and offer-use (multiset) corrections, granular failure detection, `compare.test.ts`, `attribution.test.ts`, the evidence-based D1 attribution, and every historical register byte for byte.
* **Kept from the follow-up and #115:** containment (`lib/offer-containment.ts`, joint admissibility across uses, shared quantity lines and exact rounding ties), the refusal text, which `attribution.ts` now matches, and the refreshed `stamped/offers` observed vectors.
* **Registers rebuilt** (`npm run oracle:freeze -- --phase register`, Node 24.24.0). Against `main`: `stamped` +202 −348 pairs (the same pair sets as the follow-up's change from `bf1e906`), every historical mode +0 −0. Against `58cda8e`: `stamped` +36 `entry:tie-count` (F2) and 6 re-attributed (fixture 87, D1 + OBS-2.1-1 → OBS-2.1-1); the historical modes gain exactly #112's corrections. Details: `docs/remediation/oracle-expected-failures.md`, "Consolidation of the follow-up with `main`".
* **Outcomes preserved:** the 16 contained percentages are refused and D1; the 44 presets are accepted, each with exactly its pre-1.6 (`16cdb89`) keys and attributions, 31 with none; `offers/210110/87` is accepted with OBS-2.1-1 keys only. Stamped D1: 112 fixtures, 112 pairs, all `trip-refused`.
* **Parallel merge `c4c461c`** (884e7bd merged into `fdf4e62` by another session, before #115) is merged too, so no pushed history is lost. Its registers and fixtures are byte-identical to this branch's.
* **Vectors:** no observed, expected-policy or corpus file differs from `58cda8e`; every observed file of the nine historical modes is identical to `main`.

## Before / after

| Suite | Before (`bf1e906`) | After |
|---|---|---|
| Containment tests (new and updated) | 12 of 50 fail on substance, with both messages accepted ([log](containment-before.log)) | 59 / 59 ([log](containment-after.log)) |
| Oracle (`npm run test:oracle`) | 268 / 268 ([log](oracle-before.log)) | 269 / 269 ([log](oracle-after.log)) |

## CI (local, Node 24.24.0)

* Regression `npm test`: 1,848 / 1,848.
* Oracle: 269 / 269.
* Quality: `tsc --noEmit` clean; `eslint` 0 errors (5 pre-existing warnings).
* `npm run build` passes.
* Chromium (Playwright 1.62.1): 367 passed, 3 skipped. The skipped three need `TRIPTAB_PREVIOUS_URL`, as in package 1.6 ([log](browser-chromium.log)).
* **WebKit was not run locally**: no WebKit browser in this environment. The CI `browser` matrix runs WebKit, and its result on the PR is the WebKit evidence.

## Scope and limitations

* Nothing in the calculation changed. Accepted entries, including stored pooled offers of every shape now refused, keep their stored allocation and stay editable for unrelated changes.
* Re-importing an export that holds a historical offer of a refused shape is still refused (an import has no previous version), as in 1.6.
* Saved reusable rules of a refused shape can still be stored; they are checked when applied.
* Package 3.2 replaces this with a per-use calculation. The randomised test in `offer-containment.test.ts` builds the per-use allocation independently, and is a starting point for 3.2's assertions.
