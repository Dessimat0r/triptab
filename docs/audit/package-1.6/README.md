# Package 1.6 — offer containment and honest copy (D1 containment, D2 copy)

> **Follow-up:** the independent oracle found that percentage offers could still move saving between uses (17 fixtures) and that correct D01 preset sharing was refused (44 fixtures). The containment policy below is superseded by [`follow-up/README.md`](follow-up/README.md): every repeated offer's line parts are now checked against what it means, whatever its benefit or tag.

## Root cause
`offerSaving` keeps per-use savings only for the tagged `highest-lowest` pair presets. Every other multi-use rule
adds its per-use savings together and `applyAdjustments` redistributes the total by price. Where per-use savings are
not proportional to price (set price, fixed amount), one use's saving lands on another use's items. Aggregate tests
could not see it: the total is the same, only the lines differ.

## Shared containment policy — `lib/offer-containment.ts`
* Affected shape: a rule with `buy` and benefit `amount`, or `price` with value > 0. **A `pairing` tag does not exempt it** (see review follow-up).
* Uses are taken from the calculator for the actual receipt (`AppliedAdjustment.uses`): quantity, selected portions and `limit` all count.
* A new or changed offer with more than one use is refused (never just warned).
* An existing offer passes only when, against the previous version of the *same entry*: the adjustment record is identical, its
  qualifying lines' price/quantity are identical, and its amount, per-line parts and uses are identical. Retaining the ID does not
  carry a change through; a copy, or a record moved to another entry, has no previous version and is refused.
* Not restricted: percentages, cheapest-free (price 0 / 100%), single-use offers, and any rule the calculator allocates per use (`AppliedAdjustment.perUse`).

## Write-boundary matrix
| Boundary | Enforcement | Test |
|---|---|---|
| Web editor | live refusal in the form (Add disabled) + save-checklist blocker | `browser/offer-containment.spec.ts`, `offer-containment-policy.test.ts` |
| `/api/ledger` (and anything through `writeLedger`) | `validateLedger` | `offer-containment-routes.test.ts` (400, DB/history/sync revision unchanged) |
| MCP drafts | early check in `app/mcp/route.ts`, then `validateLedger` | routes test (isError with reason, nothing persisted) |
| Receipt chat / scan / reconciliation | `applyOfferProposals` (chat throws; a scan leaves the printed line unmapped) | `offer-containment.test.ts` |
| Import | `validateLedger` (new trip, no previous) | routes test |
| Offline sync | `validateLedger` | routes test |
| Restore of a deleted entry | exact restoration is "previous" ⇒ unchanged ⇒ allowed | existing history tests |

## D1 vectors (per line; retained for package 3.2)
| Case | Stored today (still pinned) | Expected after 3.2 |
|---|---|---|
| A custom cheapest-of-2 at £1 (10/8/6/0.50) | 10 / 1.41 / 6 / 0.09 | 10 / 1 / 6 / 0.50 |
| B £1 off cheaper of each 2 (10/8/6/**2**) | 10 / 6.40 / 6 / 1.60 | 10 / 7 / 6 / 1 |
| C two for £5, Ada 3.50+3.00, Ben 2.80+2.50 | Ada 5.51 / Ben 4.49 | 5 / 5 |

Note: the brief gives Case B the same prices as A (fourth item £0.50). The audit's own case (`promos-crosscheck.mts`) and its
expected 10/7/6/1 and current 10/6.40/6/1.60 only hold with a fourth item of **£2**, so the £2 case is used.
`tests/offer-containment.test.ts` exports `d1` holding both vectors; 3.2 replaces the refusal assertions with `expected`.

## Before / after
* `containment-before.log`, `containment-routes-before.log`: on main, 16/21 and 4/5 fail (refusal tests); pinned vectors, historical edits and supported promotions pass.
* `containment-after.log`: 31/31 pass.

## Historical compatibility
No stored entry is touched; no migration, no format version. Existing affected entries stay readable and calculable; renaming or
re-dating them keeps adjustments, saved calculation rule and shares (asserted: £5.51/£4.49 survives). Item names/people are not offer inputs.

## D2
Named adjustments (those with a person split) take precedence over whole-bill percentages. With a £20 meal, a named £4 coupon and
50/50 the shares remain £6 / £10 (unchanged). The sentence becomes “Named credits apply first and affect only the people named:
Coupon −£4.00 for Alice. …”; without named credits the original sentence is unchanged. `lib/whole-bill-note.ts` derives it from the calculator.
UI: the "Offer rule" select now starts at “Choose an offer…”, presets first, “Custom rule…” last. Screenshots: `screens/`.

## CI
* Unit/integration: 1784 pass, 5 fail — all 5 (`operator-backup-sql`, 4× `pwa-live-refresh`) also fail on untouched main.
* `tsc --noEmit` clean; `eslint` 0 errors (5 pre-existing warnings); `npm run build` passes.
* Playwright Chromium: 357 passed, 3 skipped. **WebKit not run**: no WebKit browser in this environment (not installable here).

## Limitations
* Re-importing an export containing a historical affected offer is refused (an import is a new trip with no previous version).
* The editor's client check uses the last saved entry; a draft posted to an expense has a different id, so the server stays authoritative.
* Package 2.3 still has to list existing affected entries; saved reusable rules of an affected shape can still be stored but cannot be applied.

## Review follow-up (PR #110, pairing exemption)
The first version exempted every `pairing`-tagged rule. The calculator keeps each pair's own saving only in its exact
branch (`rewardOnly`, no printed override, no binding cap, pair savings sum to the amount). Reproduced on the reviewed head
(prices £10/£8/£6/£2, pairs (10,2) and (8,6), tagged `highest-lowest`):

| Tagged rule | Net per line | Allocation |
|---|---|---|
| £1 off each pair, saving on discounted portions | 10 / 8 / 5 / 1 | exact per pair (correct) |
| £1 off each pair, follow item shares | 9.23 / 7.38 / 5.54 / 1.85 | pooled |
| set price £1, follow item shares | 7.69 / 6.15 / 4.62 / 1.54 | pooled |
| £1 off each pair, printed saving £2.50 | 10 / 8 / 4.12 / 1.38 | pooled |
| £1.50 off each pair, binding £1 cap | 10 / 8 / 5.25 / 1.75 | pooled |

Correction: the calculator now reports `perUse` when it used the exact branch, and the policy trusts that, not the tag. Tagged
rules outside it (customised preset, client-supplied rule, direct API) are refused like untagged ones. Presets still work with the
saving on the discounted portions (the default for new pair presets and AI proposals).
Deliberate sharing policy kept: a free item (price 0, BOGOF) saves its full price in every use, so "follow item shares" is presentation only. This holds only while the calculated saving stands: a printed saving that differs from the rule's calculation (a printed override), or a binding cap, changes the amount saved, and such offers are refused when they span more than one use (see Limitation below).
Limitation: a pair preset whose printed saving differs from the rule's calculation, or with a binding cap, is now refused; so is the
set-price preset with "Follow item shares" over several pairs (use "discounted portions" or a manual split).
Evidence: `pairing-before.log` (11 of 13 fail on the reviewed head), tests in `tests/offer-containment-pairing.test.ts`,
the direct-API test in the routes file and a browser test for customising a preset.
Case C now asserts per line: stored 2.97 / 2.54 / 2.37 / 2.12 versus the 3.2 target 2.69 / 2.31 / 2.64 / 2.36 (neutral within-deal proportional default;
the audit leaves the within-deal choice to 3.2), so redistribution between one person's two items is visible.
