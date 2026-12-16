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

1. The calculator reports each use as it formed it: portions, rewarded portions and saving. This is an opt-in, reporting-only hook: `applyAdjustments(..., trace)` asks a sink per offer, and `offerSaving(..., onUse)` calls it once per use with its own arrays. Ordinary calculations pass nothing and build nothing. No amount changes, and all nine historical modes' frozen observed vectors are byte-identical. (Reworked for B2; see "Final implementation corrections" below.)
2. The policy rebuilds the allocation the stored choice **means**:
   * **"Give saving to discounted portions"**: each use's saving goes on that use's rewarded portions, by price.
   * **Default**: each use's saving stays inside that use, by price.
   * **D01 sharing**: the total goes over all the promotion's items, by price. This applies only to an **uncustomised** "Buy one, get one free" or "Buy one, get one for a set price" preset: buy 2, cheapest 1, set price (its own price may be chosen), no maximum, no use limit, no other field. The tag alone is never enough. The editor now names this option "Share across all the offer’s items" and states its meaning under the select.
3. TripTab's line parts must match that allocation (largest remainder in the calculator's minor units). An exact tie for the last unit may go either way within a use, but the parts must be **jointly admissible**: the exact sum of one admissible split per use, chosen together. Otherwise a new or financially changed offer is refused. (Corrected after review; see "Joint admissibility correction" below.)
4. Two further conditions are checked separately (B1): the offer's own saving after its maximum must equal the sum of its uses' savings (no binding maximum), and the saving applied must equal the offer's own saving (no differing printed amount). Either failure refuses the offer, and the message names every condition that failed.

Unchanged from 1.6: one policy at every write boundary, single-use offers unaffected, and an offer whose record, qualifying lines and result are exactly as stored on the previous version of the same entry keeps its calculation.

### Product direction, point by point

| Direction | How it holds |
|---|---|
| Each use's saving stays within that use by default | The default meaning, checked per line |
| Saving allocated to discounted portions stays accurate | Checked per use on rewarded portions; the exact pair branch passes the same check |
| Deliberate proportional sharing permitted where explicit and correct | Only the uncustomised pair presets, with the option named and explained in the editor, and the line parts verified |
| Pairing metadata alone never establishes safety | A tagged rule with any other benefit, a limit or a maximum is checked per use and refused when pooled (`offer-containment-pairing.test.ts`) |
| Ambiguous or unsupported allocations refused with a useful alternative | The message names the reason (split, printed saving, maximum, or both). Guidance is optional and budgeted: it names a remedy only where the whole changed receipt is shown to work, and otherwise states the reason alone (final B2/B3 corrections). |

### Refusal message

Every variant contains "TripTab can’t yet keep each use’s saving with its own items". It names the reason, and a remedy only where one was shown to work on the whole receipt (see "Final B2/B3 corrections" below). For example:

> “Half price” is used 2 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items. Choose Give saving to discounted portions, or add each use as its own offer on just its items.

> “2 for £5” is used 2 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items. Add each use as its own offer on just its items.

> “10p off every two” is used 2 times on this receipt and its printed saving differs from the offer’s own calculation, so TripTab can’t yet keep each use’s saving with its own items.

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

## Final implementation corrections (review of `6795505`)

The review requested changes for B1–B3. The joint-allocation mathematics, oracle reconciliation and historical preservation passed review and are unchanged. No calculation-rule version, stored liability or schema changed.

### B1: a printed saving no longer hides a binding maximum

**Before.** `misallocation()` compared the applied saving with the uses' *uncapped* total, and nothing else. A printed saving equal to that total therefore passed while a maximum bound. Reproduction: four £1 items, 10p off every two, maximum 15p, printed 20p. `/api/ledger` returned **200**.

**After.** Three conditions are checked independently in `verdict()`:
1. the offer's calculated saving after its maximum (reported by the calculator) against the uses' uncapped total;
2. the applied saving against that calculated saving;
3. the joint admissibility of the line parts.

The reason is `cap`, `printed`, `printed-and-cap` or `shared`. Now `/api/ledger`, offline sync and import each refuse the reproduction. The trip, history and sync revision are unchanged.

> “10p off every two” is used 2 times on this receipt, its printed saving differs from the offer’s own calculation and its maximum saving applies, so TripTab can’t yet keep each use’s saving with its own items. Remove the maximum saving, or add each use as its own offer on just its items.

**Tests.**
* `offer-containment-printed-cap.test.ts`: the full matrix, 4 printed cases × 4 maximum cases. Printed: none, matching, equal to the maximum, differing. Maximum: none, non-binding, equal to the total, binding.
  * It covers custom rules (every item, and cheapest item), the tagged set-price preset, and the uncustomised preset shared across the offer, under both allocation choices.
  * Expected outcomes are worked out by hand. Every suggested alternative is applied and must be accepted.
  * Historical printed or capped offers keep their calculation; a changed or copied one is refused.
* `offer-containment-routes.test.ts`: the reproduction on every write route.

### B2: calculation and containment memory

**Before.** `offerSaving()` built a `sets` array for every calculation, traced or not. The trace copied every portion. Containment kept every use of every offer for the whole receipt, then recalculated the receipt twice more, plus once per refused offer. The review's receipt (200 lines × 200 units, 20 stacked 1% offers, `buy: 1`, 800,000 uses) exhausted a 128 MiB heap.

**After.**
* `offerSaving(rule, portions, round, onUse?)` calls an optional observer per use with the arrays it already builds. Nothing is built when there is no observer.
* `applyAdjustments(..., { offerUses })` asks for a sink per offer, so only the offers containment checks are traced.
* Each sink (`OfferEvidence`) keeps only aggregated fixed parts per line and the distinct unresolved ties, with identical ties merged under a count.
  * A use on a single line is added directly, without building a map.
  * Merged ties are exact: `count` identical "choose `picks` of `tied`" constraints are one flow node of capacity `picks × count`, sending at most `count` to a line. Any such flow splits back into `count` choices of distinct lines.
  * Joint admissibility is decided by an iterative Dinic maximum flow over source → tie groups → lines → sink. Shared quantity lines remain exact.
* The receipt is calculated **once** for the check; its result is reused for the history comparison. The previous entry is calculated only when a refused offer could be its unchanged historical self.
* Guidance is worked out for the **first** refused offer only (the one the message names), with at most seven further calculations.

**Measurements.** Local only, Node 24.22.3, this container. Peak RSS was sampled from `/proc` (`VmHWM`) by a parent process, and includes the `tsx` loader. Each run writes the receipt through `validateLedger` as a new expense. Run with `node --max-old-space-size=128 --import tsx tests/helpers/offer-containment-stress.ts <variant>`.

| Variant (200 × 200 units, 20 stacked offers) | `main` `12af275` | Rejected `6795505` | Corrected |
|---|---|---|---|
| `reported`: 1%, buy 1, prices differ by line (800,000 uses) | accepted · 1.6 s · 295 MiB | **out of memory** at 128 MiB (default heap: refused · 2.6 s · 777 MiB) | refused · 1.8 s · 283 MiB |
| `accepted`: same, equal unit prices | accepted · 1.3 s · 269 MiB | **out of memory** (default: accepted · 3.2 s · 714 MiB) | accepted · 2.3 s · 270 MiB |
| `ties`: 199 units, 1p off every two (every other use an exact tie) | refused · 1.3 s · 278 MiB | **out of memory** (default: refused · 2.7 s · 582 MiB) | refused · 1.4 s · 279 MiB |
| `pairs`: pair presets, discounted portions, 33.33% | accepted · 2.0 s · 284 MiB | **out of memory** (default: accepted · 4.0 s · 723 MiB) | accepted · 2.8 s · 286 MiB |

* Times are `validateLedger` alone, with a 128 MiB heap except where marked. Raw rows are in [`resources.tsv`](resources.tsv), measured with `tests/helpers/measure-peak-rss.mjs`.
* `main` accepts the `reported` receipt only because package 1.6 exempted percentages. Pooling it moves saving between lines of different prices, which the follow-up refuses.
* Times vary by roughly ±0.5 s between runs here. The corrected implementation's extra work is linear in uses. Memory is at `main`'s level.
* **This is not hosted Worker assurance.** A Worker's memory and CPU limits, isolate reuse and runtime differ. These figures show only that the regression is gone locally.

**Tests.** `offer-containment-resources.test.ts` runs all four variants, each in its own Node 24 process with `--max-old-space-size=128`. It asserts a clean exit and the expected outcome. All four fail on `6795505`.

### B3: refusal guidance that is known to work

*Superseded in part by the final B2/B3 corrections below: the manual-split suggestion and the "would need N adjustments" sentence were removed, separate uses are offered only for a split refusal, and each remedy is now checked against the whole changed receipt within a fixed budget.*

**Before.** "Add each use as its own offer" was always suggested, even when the uses could not fit. With 42 items and 21 uses that would need 21 adjustments; the limit is 20. "Clear the printed saving" was suggested even when a binding maximum would still refuse the offer.

**After.** For the refused offer the message names, each alternative is applied to the receipt and the changed receipt is calculated. It is suggested only if:
* the records are valid and within the 20-adjustment limit, counting the receipt's other adjustments;
* no new calculation error appears;
* every new offer is applied, and passes containment if it is used more than once;
* when splitting, each new offer is used exactly once.

Separate uses are built per use, on just that use's lines, with portion counts for shared quantity lines. A manual split is built from an admissible per-use allocation, and is offered only for a `shared` refusal when nothing that keeps the offer works. The message gives at most one alternative that keeps the offer, separate uses, and otherwise the manual split. Where nothing works, it explains why and promises nothing:

> “2 for £1.50” is used 21 times on this receipt and its printed saving differs from the offer’s own calculation, so TripTab can’t yet keep each use’s saving with its own items. Adding each use as its own offer would need 21 adjustments, more than the 20 a receipt can hold, so there’s no supported way to record it on this receipt yet.

The printed saving and maximum are never changed by TripTab; they are only named as things the person may change.

**Tests.** `offer-containment-guidance.test.ts` applies each suggestion by hand, and it must be accepted. It covers:
* the review's 42-item, 21-use reproduction;
* the same receipt with a differing printed saving (no alternative);
* other adjustments using the capacity (18 others fit; 19 do not);
* a shared quantity line (separate uses need portion counts);
* an overlap group: the editor gives every offer a letter, so each separate use gets its own, and one shared letter is refused;
* a binding maximum matched by the printed saving;
* message length.

### Oracle and approved behaviour

* `oracle:freeze --phase observed`: all 130 observed files are byte-identical, `stamped` included. Observed records hold the full refusal text, so no fixture's financial outcome **or** refusal wording changed.
* No register, expected vector, comparator or attribution file changed.
* Preserved: 112 stamped D1 fixtures refused, 44 presets with their legitimate outcomes, `offers/210110/87` accepted with OBS-2.1-1 keys only, and the nine historical registers and 126 historical observed files.

## Final B2/B3 corrections (review of `f2633a5`)

The review accepted B1, the joint-allocation mathematics, the compressed flow, memory containment and oracle preservation, and requested changes only to refusal guidance. Package 1.6 is an interim containment measure, so guidance is now deliberately small: a concise, accurate refusal is preferred to an expensive or uncertain workaround. No calculation rule, rule version, stored liability or schema changed, and nothing about which offers are refused changed.

### Mandatory validation and optional guidance are separate

* **Mandatory:** `offerContainmentRefusals(entry, previous)` makes one calculation of the receipt (plus the previous version's, only when a refused offer could be its unchanged historical self). This decides every write, and it never computes guidance.
* **Optional:** `offerContainmentError` adds guidance for the **first** refusal only, under a fixed budget, `GUIDANCE_WORK_LIMIT`:
  * Guidance runs only when `calculationSize(entry)` (every line's portions × the number of adjustments, an upper bound on one calculation's work) is at most **5,000**. A receipt may hold up to 40,000 portions × 20 adjustments = 800,000.
  * Within the budget, guidance makes at most three further calculations.
  * Above it, or when no remedy is shown to work, the message states the reason and suggests nothing. Containment and resource limits are unchanged, and no receipt that was accepted is now refused.
* **No search:** at most two remedies are tried, each built directly from the refusal.
  * **The direct change for its reason:**
    * printed → clear the printed saving;
    * maximum → remove it;
    * printed saving and maximum → remove the maximum if the printed saving equals the uses' total, otherwise clear both;
    * split → "Give saving to discounted portions", where the offer discounts its cheapest portions.
  * **Separate uses:** each use as its own offer, only for a split refusal, where the offer's own saving stands, and only if the uses fit the 20-adjustment limit. Separate uses cannot keep a printed saving or a maximum, so they are not offered for those refusals.
* **Removed:**
  * the alternative-configuration loop (up to four variants, then a manual split: up to seven calculations at any size);
  * the manual-split suggestion. TripTab cannot check the split a person would then type, and a manual split is not containment-checked;
  * the sentence "would need N adjustments … no supported way to record it", which claimed more than was established.

### Each remedy is judged on the whole changed receipt

`works()` applies the remedy and recalculates the whole receipt, tracing every repeatable offer, then applies the write path's own historical safeguards (`refusable`, shared with the mandatory check). A remedy is named only if:
* the records are valid, within the 20-adjustment limit, with unique IDs and portion counts;
* no calculation error appears that was not already there (as a multiset);
* every replacement is applied, and each separate use is used exactly once;
* the targeted offer (or each replacement) passes containment;
* **no other offer is newly refused.** This covers a later or overlapping offer whose result the change moves. It also covers a historical offer, which was kept only while exactly as stored: if the remedy would change it financially, it would be refused, so the remedy is not offered.

An offer that the write already refuses for its own reasons is not counted against the remedy. Its failure is existing, not introduced.

### The review's overlapping-offer case, before and after

Four £1 items. "10p off every two" with 40p printed, then "10% off every two" with 36p printed (10% of what the first's 40p leaves). Only the first fails containment.

| | `f2633a5` | Now |
|---|---|---|
| Message | “10p off every two” is used 2 times … printed saving differs … **Clear the printed saving, or add each use as its own offer on just its items.** | “10p off every two” is used 2 times on this receipt and its printed saving differs from the offer’s own calculation, so TripTab can’t yet keep each use’s saving with its own items. |
| Clearing it, applied by hand | refused: “10% off every two” … printed saving differs (38p vs 36p) | not suggested |
| Separating the uses, applied by hand | refused: the same | not suggested |

Further cases, each applied by hand in the tests:
* **Split refusal.** "2 for £5" pooled, then "10% off the cheaper of every two" printed at 46p. Separate uses are suggested alone, but here they move the second offer to 48p, so they are not suggested.
* **Historical offer.** A historical "10% off every two" printed at 60p over six lines, kept as stored. Clearing the edited first offer's printed saving would move its stored parts, so that remedy is not suggested. `f2633a5` suggested it.
* **Unrelated failure.** With an unrelated pooled offer already refused, "Clear the printed saving" is still suggested for the first. Once applied, only the unrelated offer remains refused, as before.

**Tests:**
* `offer-containment-routes.test.ts`, through `/api/ledger`: both invalid recommendations are reproduced. Each applied remedy is refused for the second offer, and the trip, history and sync revision are unchanged. Both tests fail on `f2633a5` and pass now.
* `offer-containment-guidance.test.ts`: 13 tests. They cover the overlap, historical, unrelated-failure and budget cases, and keep the earlier capacity, quantity-line, overlap-letter and printed/maximum cases.

### Resources: the maximum-size combined printed/maximum receipt

200 lines × 200 units, 20 stacked "10p off every two" offers, each with a binding £50 maximum and £40 printed (`printedCap` in `tests/helpers/offer-containment-stress.ts`). Every offer is refused `printed-and-cap`. Each figure is the median of 5 runs, one isolated Node 24.24.0 process per run, sequential, `--max-old-space-size=128`. Peak RSS is `VmHWM`, sampled by `tests/helpers/measure-peak-rss.mjs`, and includes the `tsx` loader. The modes run the same receipt:
* `check`: the mandatory check alone. On `f2633a5` this is `misallocatedOffers`, its guidance-free check.
* `guided`: the check plus guidance and message.
* `validate`: the full `validateLedger` write path.

| Mode | `f2633a5` CPU · wall · peak RSS | Now CPU · wall · peak RSS |
|---|---|---|
| `check` | 997 ms · 576 ms · 264 MiB | 1,129 ms · 641 ms · 261 MiB |
| `guided` | **2,771 ms · 1,879 ms** · 277 MiB | **1,028 ms · 605 ms** · 261 MiB |
| `validate` | 3,428 ms · 2,371 ms · 283 MiB | 1,649 ms · 1,050 ms · 277 MiB |

* Before, guidance multiplied the check's CPU by **2.8×**, more than the "approximately doubles" the review measured.
* Now `guided` and `check` are equal within run-to-run noise: this receipt is far above the budget, so guidance makes no calculation.
* `validate` CPU falls from 3.4 s to 1.6 s.

**Inside the budget,** guidance does cost something. At its worst there, a split refusal at exactly 5,000 (25 lines × 200 units, one offer used 20 times, both remedies tried), it adds about 8 ms CPU to a 5 ms check (40 calls, one process). That is bounded in absolute terms, but proportionally large on such a small receipt.

**The four retained constrained-memory variants** (`validate`, 128 MiB, median of 3; all complete without running out of memory):

| Variant | `f2633a5` CPU · peak RSS | Now CPU · peak RSS |
|---|---|---|
| `reported` (refused) | 2,600 ms · 281 MiB | 1,954 ms · 277 MiB |
| `accepted` | 2,891 ms · 280 MiB | 3,229 ms · 278 MiB |
| `ties` (refused) | 2,411 ms · 285 MiB | 1,957 ms · 275 MiB |
| `pairs` | 5,102 ms · 285 MiB | 5,405 ms · 284 MiB |

* The refused variants are faster because guidance no longer recalculates them.
* The accepted ones are unchanged within noise, since guidance is not involved.
* Raw rows: [`guidance-cpu.tsv`](guidance-cpu.tsv).
* `offer-containment-resources.test.ts` now runs five isolated 128 MiB processes: the four variants plus `printedCap`. Each refused one must state its reason without a remedy.
* The joint-admissibility tests (`offer-containment-joint.test.ts`) are unchanged.

**These are local Node measurements in this container. They are not hosted Worker assurance.** A Worker's CPU and memory limits, isolate reuse and runtime differ.

### Stamped observations reconciled

`oracle:freeze --phase observed`:
* 129 of 130 observed files are byte-identical, including all 126 of the nine historical modes.
* `stamped/offers.jsonl.gz` changes in **91 of 1,000 records**. Each is a D1 fixture refused before and after with the same statement and reason ("and with this split"). The only difference is the dropped manual-split suggestion: `… on just its items, or enter the saving as a` (cut at 200 characters) becomes `… on just its items. Nothing was saved.`
* The other 21 D1 refusals ("Choose Give saving to discounted portions, or add each use …") are byte-identical.
* All 848 accepted records are byte-identical, including the 44 presets and `offers/210110/87`.
* No register, expected-policy vector, corpus file, comparator or attribution changed.
* 112 D1 fixtures remain containment refusals. `offers/210110/87` stays OBS-2.1-1 only.
* `tests/oracle/layer-b.test.ts` builds a synthetic refusal to test the comparator; its sample text is updated to the current wording.

## Guidance budget correction (review of `7bfd696`)

**Finding.** The budget was checked against the receipt as entered, not against the receipt a remedy would calculate. A replacement holds more adjustments than the original. The review's case: 40 qualifying items, 24 unrelated lines of 200 units, and one "2 for £5" used 20 times. As entered it is 4,840 work units, inside the 5,000 limit. Adding each use as its own offer makes 20 adjustments: **96,800**. `7bfd696` calculated that replacement and suggested it.

**Correction.** Every optional calculation guidance makes now goes through one gate, `GuidanceBudget.run(entry, calculation)`. The gate takes the receipt the calculation would work on, with the adjustments it would actually hold, and runs the calculation only if `calculationSize` of that receipt is within the limit. Otherwise nothing runs and the remedy is not offered. The gate covers:
* the replacement assessment in `works()`, sized on the changed receipt;
* the uses' lines for separate uses, sized on the projected replacement (the other adjustments plus one per use) before anything is calculated;
* the historical safeguard's calculation of the stored version, when guidance needs it. If that calculation cannot be afforded, the remedy is withheld.

The mandatory check is not budgeted and is unchanged. No future remedy can calculate a receipt except through the gate.

**Result.** The review's case is now refused with its reason only:

> “2 for £5” is used 20 times on this receipt, and with this split TripTab can’t yet keep each use’s saving with its own items.

**Tests** (`offer-containment-guidance-budget.test.ts`). An injected, recording budget wraps the production gate:
* **The exact 96,800 case:** the only calculation guidance asks for is `{ size: 96,800, ran: false }`. Neither the uses nor the replacement assessment run.
* **Boundary:** replacement sizes 4,980, 5,000 and 5,020. The first two are calculated, suggested, and accepted when applied by hand; 5,020 is never calculated or suggested.
* **An affordable direct remedy** (4,840) is still offered and accepted, while the 96,800 separate uses are not run.
* **A stored version over the limit** (8,008) is not calculated by guidance.
* **Mandatory validation:** the same offers are refused, for the same reasons, with limits 0, 5,000 and 1,000,000, and `validateLedger` refuses each receipt the same way.

**Preservation.** `oracle:freeze --phase observed`: 130 of 130 files byte-identical, including stamped. No register, expected vector, calculation rule, liability or schema changed. B3 and the earlier findings are unchanged.

## Before / after

| Suite | Before (`bf1e906`) | After |
|---|---|---|
| Containment tests (new and updated) | 12 of 50 fail on substance, with both messages accepted ([log](containment-before.log)) | 59 / 59 ([log](containment-after.log)) |
| Oracle (`npm run test:oracle`) | 268 / 268 ([log](oracle-before.log)) | 269 / 269 ([log](oracle-after.log)) |

## CI (local)

After the guidance budget correction (Node 24.24.0): regression 1,909 / 1,909; oracle 299 / 299; observed 130 / 130 unchanged; `tsc` clean; eslint 0 errors.

After the final B2/B3 corrections (Node 24.24.0):
* Regression `npm test`: 1,902 / 1,902.
* Oracle: 299 / 299. `oracle:freeze --phase observed`: 129 of 130 unchanged; stamped offers reconciled above. `--phase register`: every register +0 −0.
* Quality: `tsc --noEmit` clean; `eslint` 0 errors (4 warnings, none in changed files).
* `npm run build` passes.
* Chromium, `offer-containment.spec.ts` and `discounts.spec.ts`: 16 / 16. The full browser matrix, WebKit included, is CI's.

After the earlier corrections of `f2633a5` (Node 24.22.3; earlier figures for `fdf4e62` were on 24.24.0):
* Regression `npm test`: 1,893 / 1,893.
* Oracle: 299 / 299. `oracle:freeze --phase observed` gives 130 of 130 unchanged.
* Quality: `tsc --noEmit` clean; `eslint` 0 errors (4 warnings, none in changed files).
* `npm run build` passes.
* Chromium (installed browser through `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH`): 367 passed, 3 skipped. The skipped three need `TRIPTAB_PREVIOUS_URL`, as in package 1.6.
* **WebKit was not run locally**: no WebKit browser in this environment. The CI `browser` matrix runs WebKit, and its result on the PR is the WebKit evidence.

## Scope and limitations

* Nothing in the calculation changed. Accepted entries, including stored pooled offers of every shape now refused, keep their stored allocation and stay editable for unrelated changes.
* Re-importing an export that holds a historical offer of a refused shape is still refused (an import has no previous version), as in 1.6.
* Saved reusable rules of a refused shape can still be stored; they are checked when applied.
* Package 3.2 replaces this with a per-use calculation. The randomised test in `offer-containment.test.ts` builds the per-use allocation independently, and is a starting point for 3.2's assertions.
