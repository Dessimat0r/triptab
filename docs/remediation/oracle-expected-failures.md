# Oracle expected-failure register (package 2.1)

The independent financial oracle (`tests/oracle/`, see its [README](../../tests/oracle/README.md)) compares TripTab with the approved policy for 13,350 fixtures. It does this under today's write path (`stamped`) and under each of the eight named calculation rules and the unnamed legacy mode.

Every difference from the policy is listed explicitly as an expected failure in `tests/fixtures/expected/<mode>/register.json`. Each entry gives:

* the finding;
* the remediation package that will turn it into a blocking assertion;
* groups of fixture IDs, each with the exact issue keys observed on those fixtures.

The oracle job is strict in both directions:

* **Unregistered differences fail.** A difference not in the register fails the job.
* **Stale entries fail.** A missing registered issue fails the job even if the fixture still exhibits a different issue. Remove the resolved fixture–issue pair, not any remaining failures.

Known incorrect historical results are recorded here as failures. They are never the expected policy.

Results were generated on 14 December 2026 with Node 24.22.3 on Linux, at base commit `18d29e2`.

## Today's write path (`stamped`)

`stamped` is what a new entry gets today: `validateLedger` stamps the current rule. Entries here are open defects. When each remediation lands, its fixtures must move to passing and leave the register.

| Entry | Fixtures | Finding | Converts to blocking with | What the oracle sees |
|---|---|---|---|---|
| F1 | 168 | F1 | 3.1 | "Split equally" on the whole bill is stored as two-decimal percentages, so shares differ from equal membership. For example, £600 between three gives £200.04, £199.98 and £199.98. |
| F2 | 1,887 | F2 | 3.1 | Named adjustments are rounded per person before they are combined, on same-currency and foreign receipts alike. This gives inadmissible shares and untied units out of remainder order. It also causes cancelling errors across entries and residuals after settling, and reordering moves the errors. Includes all 227 review exceptions and fixture 1193 (£286.71 / £286.69, policy £286.70 each). |
| F3 | 2,218 | F3 | 2.2 (history), 3.1 (new entries) | Exact-tie winners follow percentage key order, the order people are listed on items and adjustments, or trip-member order. Only tie winners move: both results meet the policy. |
| F4 | 2,185 | F4 | 2.2 (guard), 3.1 | Tie rotation depends on roster length, so appending an unrelated traveller moves a tied unit. The roster guard then refuses the traveller ("Changing travellers would redistribute …"). |
| D1 | 99 | D1 | 1.6 (refusal), 3.2 | A custom multi-use offer pools savings across uses. For example, "2 for £5" between Ada and Ben gives £5.51 / £4.49 instead of £5 / £5. |
| OPUS-01 | 437 | OPUS-01 | 2.4 | Ordinary foreign receipts are refused because the converted total exceeds the single 1,000,000-unit cap. |
| OBS-2.1-1 | 188 | New observation, **unreviewed** | Triage needed | On whole-unit receipts (JPY, KRW, VND), printed adjustment amounts are computed in hundredths. A percentage gives a sub-yen amount and the entry is refused ("receipt totals must be whole currency units"). A fixed item discount is divided into sub-yen line parts. For example, ¥10 over ¥5 + ¥71 lines becomes ¥0.66 + ¥9.34; the oracle's printed-line policy gives ¥1 + ¥9. Needs a product decision on printed amounts in zero-decimal currencies. |

## Historical rules

TripTab reads stored entries under the rule they were saved with. These registers are permanent: older rules keep their results, and accepted entries change only through package 3.3. The frozen observed vectors guarantee that none of these results moves.

Beyond the findings above, the historical registers use these entries:

| Entry | Applies to | What the oracle sees |
|---|---|---|
| HIST-ITEM-ROUNDING | legacy, `selected-participants` | Each item is rounded separately and the results are added, so remainders can pile on one person beyond floor or ceiling. `receipt-total` superseded this. |
| HIST-SUBUNIT | the four rules before `native-minor-units` | Allocation is in hundredths, so whole-unit settlement currencies get sub-unit shares and transfers. |
| HIST-FX | the rules before `native-minor-units`; `native-minor-units` for whole-unit settlement | A converted total is apportioned by already rounded receipt shares (double rounding), or rounded through a floating-point division. |
| HIST-NAMED-SUBUNIT | `native-minor-units`, `scoped-adjustments`, `receipt-offers` | Named per-person amounts are kept in hundredths, so a named split in yen can leave ¥0.50. `native-settlement-v2` fixed this. |
| HIST-ALL-MEMBERS | legacy | Receipt amounts with no priced item fall back to every traveller, so an appended unrelated traveller is charged. |
| OBS-2.1-2 | the four rules before `scoped-adjustments` | **New observation, unreviewed.** A stored entry with named adjustments on a whole-unit settlement currency throws an uncaught `RangeError` ("cannot be converted to a BigInt") instead of a validation message. TripTab never writes this combination; only altered or imported data can reach it. |
| HIST-NOT-APPLICABLE | `exact-fx-v1` | The rule refuses entries outside its scope: same-currency entries, and entries without named adjustments. |

## Fixtures per register entry

The first two columns count fixtures judged and fixtures that meet the policy. Each later column counts the fixtures listed under that register entry. A fixture can appear under more than one entry.

| Mode | Judged | Meet policy | F1 | F2 | F3 | F4 | D1 | OPUS-01 | OBS-2.1-1 | HIST-ITEM-ROUNDING | HIST-SUBUNIT | HIST-FX | HIST-ALL-MEMBERS | OBS-2.1-2 | HIST-NAMED-SUBUNIT | HIST-NOT-APPLICABLE |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `stamped` | 13,350 | 8,303 | 168 | 1,887 | 2,218 | 2,185 | 99 | 437 | 188 | – | – | – | – | – | – | – |
| `legacy` | 13,350 | 4,030 | 240 | 2,574 | 1,543 | – | 116 | 443 | 215 | 7,325 | 1,388 | 1,697 | 2 | 266 | – | – |
| `selected-participants` | 13,350 | 4,030 | 240 | 2,574 | 1,544 | – | 116 | 443 | 215 | 7,323 | 1,388 | 1,697 | – | 266 | – | – |
| `receipt-total` | 13,350 | 7,591 | 240 | 1,943 | 2,116 | – | 104 | 443 | 210 | – | 1,384 | 866 | – | 266 | – | – |
| `rotating-remainder` | 13,350 | 7,483 | 240 | 2,082 | 1,863 | 1,080 | 104 | 443 | 209 | – | 1,384 | 866 | – | 266 | – | – |
| `native-minor-units` | 13,350 | 8,191 | 179 | 2,264 | 2,060 | 1,211 | 99 | 443 | 198 | – | – | – | – | – | 372 | – |
| `scoped-adjustments` | 13,350 | 8,191 | 179 | 2,264 | 2,060 | 1,211 | 99 | 443 | 198 | – | – | – | – | – | 372 | – |
| `receipt-offers` | 13,350 | 8,191 | 179 | 2,264 | 2,060 | 1,211 | 99 | 443 | 198 | – | – | – | – | – | 372 | – |
| `native-settlement-v2` | 13,350 | 8,291 | 179 | 1,917 | 2,260 | 1,330 | 99 | 443 | 197 | – | – | – | – | – | – | – |
| `exact-fx-v1` | 13,350 | 8,162 | 179 | 7 | 1,802 | 1,058 | 99 | 443 | 196 | – | – | – | – | – | – | 2,695 |

Under the historical modes, F1, F2, F3 and the other findings describe the same mechanisms in older rules. Those entries stay, because accepted entries change only through 3.3.

## Today's write path by fixture class

| Class | Fixtures | Entries | Entries meeting policy | Fixtures with no difference | Settled trips | Cancelling errors | Policy residual after settling |
|---|---|---|---|---|---|---|---|
| `equal` | 1,000 | 1,000 | 1,000 | 525 | – | – | – |
| `weighted` | 1,000 | 1,000 | 1,000 | 807 | – | – | – |
| `item_pct` | 1,000 | 1,000 | 999 | 999 | – | – | – |
| `receipt_pct` | 1,000 | 1,000 | 1,000 | 712 | – | – | – |
| `units` | 1,000 | 1,000 | 998 | 998 | – | – | – |
| `scalars` | 1,000 | 1,000 | 1,000 | 769 | – | – | – |
| `fx` | 1,000 | 1,000 | 914 | 834 | – | – | – |
| `discounts` | 1,000 | 1,000 | 918 | 761 | – | – | – |
| `named` | 1,000 | 1,000 | 632 | 488 | – | – | – |
| `offers` | 1,000 | 1,000 | 850 | 676 | – | – | – |
| `trips` | 1,000 | 6,022 | 4,919 | 266 | 367 | 3 | 48 |
| `cancel` | 1,000 | 3,102 | 2,277 | 85 | 485 | 43 | 75 |
| `review-f2` | 1,350 | 1,350 | 643 | 383 | – | – | – |

"Entries meeting policy" counts entries where every untied share is exact and every tied share is admissible. A fixture "with no difference" also passes every ledger, settlement and permutation check.

In `equal`, `weighted` and `scalars`, every entry meets the policy. Their fixtures with differences fail only the permutation checks: F3 and F4, where tie winners move.

Across the corpus, the expected vectors hold 20,474 entries. Of these:

* 4,480 contain an exact tie;
* 28 are undefined by the recorded policy and expected to be refused.

## How an entry is converted to a blocking assertion

1. The remediation lands, for example package 3.1.
2. The oracle job fails with "fixture(s) no longer show every registered issue" and lists the fixtures and resolved issue keys.
3. The remediation's pull request removes them from `tests/fixtures/expected/stamped/register.json`. This can be done by hand or with `npm run oracle:freeze -- --phase register`, followed by a review of the diff.
4. It also removes the `known` field from any matching case in `tests/oracle/pinned.test.ts`, for example fixture 1193 for F2.

From then on, those fixtures must meet the policy, and any regression fails the job as an unregistered difference.

A remediation that introduces a new calculation rule adds a new mode, with its own frozen vectors and an empty register.

Historical registers are not converted. A historical rule's results are frozen, and package 3.3 is the only way to correct accepted entries.
