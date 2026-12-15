# Oracle expected-failure register (package 2.1)

The independent financial oracle (`tests/oracle/`, see its [README](../../tests/oracle/README.md)) compares TripTab with the approved policy for 13,350 fixtures. It does this under today's write path (`stamped`) and under each of the eight named calculation rules and the unnamed legacy mode.

Every difference from the policy is listed explicitly as an expected failure, per fixture and per issue. Each mode has two files in `tests/fixtures/expected/<mode>/`:

* `cases.jsonl.gz`: one line per failing fixture, `{ "f": <fixture ID>, "i": { <issue key>: [<register entries>] } }`. This is what the oracle job enforces.
* `register.json`: a readable summary. For each register entry it gives the finding, the remediation package that will turn it into a blocking assertion, and how many fixtures and fixture–issue pairs it explains, by invariant. It also holds the SHA-256 of `cases.jsonl.gz`; the job rejects a cases file that does not match its summary.

### Issue identity

An issue key names the invariant and everything it applies to, so a failure cannot move without the job noticing:

```
<invariant>|<expense ID>|<member ID>                     share:inadmissible|e001193-647c7374|m00-f0ced5
<invariant>|<expense ID>|<adjustment ID>|<item ID>       line:part|e000007-…|e000007-…-a0|e000007-…-i2
<invariant>|<expense ID>|<item ID>                       line:net|e000007-…|e000007-…-i2
<invariant>|<member ID>                                  ledger:balance|m01-…
<invariant>                                              cancelling-errors
```

The oracle job prints each one with its mode and fixture: `stamped › review-f2/1001/1193 › share:inadmissible|e001193-647c7374|m00-f0ced5`. The comparator collects every violation it can check independently, not just the first: each member's share, each line part, each item's net price, each offer use, each balance, each transfer, and each member moved by each re-serialisation.

| Invariant | Meaning |
|---|---|
| `share:inadmissible`, `share:order`, `share:quantum` | An untied member's share is not the policy's, and is outside floor/ceiling, or the wrong side of it, or not a whole settlement unit. A tied member is checked for admissibility only. |
| `entry:total`, `entry:conservation`, `entry:tie-count`, `entry:refused` | The settlement total differs; shares do not add up to it; a tie group got the wrong number of extra units; TripTab refused an entry the policy defines. |
| `intent:…` | The same checks against stated intent ("Split equally", F1). |
| `line:amount`, `line:part`, `line:part-inadmissible`, `line:part-missing`, `line:part-unexpected`, `line:part-tie-count`, `line:net`, `line:missing`, `line:refused` | Receipt lines, by adjustment ID and item ID: an adjustment's printed amount; its part on each item; a tied part outside its admissible range; each item's net price after item adjustments. |
| `offer:grouping`, `offer:use-saving`, `offer:uses-missing` | Where the fixture states its offer grouping: TripTab's uses, and each use's saving. |
| `ledger:balance`, `ledger:not-zero-sum`, `settlement:*`, `settled:*`, `cancelling-errors` | Balances, suggested transfers and already-settled trips, by member. |
| `variant:<kind>[:untied | :failing-entry]` | A financially equivalent re-serialisation moved this member's share on this expense. |
| `trip-refused`, `append-refused` | TripTab refused the trip, or refused appending an unrelated traveller. |

### Strict in both directions

The job diffs each fixture's keys with its registered keys:

* **Unregistered differences fail.** A key not registered for that fixture fails the job, even if the same invariant is registered on another expense, member, item or adjustment of the fixture.
* **Resolved issues fail.** A registered key that no longer reproduces fails the job, even if the fixture still shows other registered keys. Remove the resolved pairs, and only those.

Refreshing the observed vectors does not refresh the register: `layer-b.test.ts` proves each case on real fixtures (see "Mutation evidence" below).

### Receipt lines

Each entry with adjustments is also compared line by line: every adjustment's amount by adjustment ID, its parts by item ID, the net price of each item, and, where the fixture states its offer grouping, the uses and each use's saving. This catches a changed allocation that leaves the receipt total, every share and every balance unchanged.

Line parts that tie exactly for the last unit (31 adjustments in the corpus) have no approved rule: package 3.1 ranks settlement shares, not receipt lines. For those the oracle accepts any admissible resolution (each tied part is its floor or one unit more, with the right number of extra units) and then checks everything downstream exactly against the resolution TripTab printed. It is never treated as the future policy.

Known incorrect historical results are recorded here as failures. They are never the expected policy.

Results were generated on 15 December 2026 with Node 24.22.3 on Linux, on this branch after merging `main` at `737667f` (packages 1.3, 1.5, 1.8 and 1.6). Only the `stamped` register changed in that merge, and only through package 1.6: see [Package 1.6: offer containment](#package-16-offer-containment).

## Today's write path (`stamped`)

`stamped` is what a new entry gets today: `validateLedger` stamps the current rule. Entries here are open defects. When each remediation lands, its fixtures must move to passing and leave the register.

| Entry | Fixtures | Finding | Converts to blocking with | What the oracle sees |
|---|---|---|---|---|
| F1 | 168 | F1 | 3.1 | "Split equally" on the whole bill is stored as two-decimal percentages, so shares differ from equal membership. For example, £600 between three gives £200.04, £199.98 and £199.98. |
| F2 | 1,887 | F2 | 3.1 | Named adjustments are rounded per person before they are combined, on same-currency and foreign receipts alike. This gives inadmissible shares and untied units out of remainder order. It also causes cancelling errors across entries and residuals after settling, and reordering moves the errors. Includes all 227 review exceptions and fixture 1193 (£286.71 / £286.69, policy £286.70 each). |
| F3 | 2,636 | F3 | 2.2 (history), 3.1 (new entries) | Exact-tie winners follow percentage key order, the order people are listed on items and adjustments, or trip-member order. Only tie winners move: both results meet the policy. |
| F4 | 2,161 | F4 | 2.2 (guard), 3.1 | Tie rotation depends on roster length, so appending an unrelated traveller moves a tied unit. The roster guard then refuses the traveller ("Changing travellers would redistribute …"). |
| D1 | 107 | D1 | 1.6 (refusal), 3.2 | A custom multi-use offer pools savings across uses. For example, "2 for £5" between Ada and Ben gives £5.51 / £4.49 instead of £5 / £5. The line parts are wrong too: £0.53, £0.46, £0.43, £0.38 instead of £0.81, £0.69, £0.16, £0.14. Since package 1.6, 90 of these fixtures (set price or amount off) are refused as new entries and registered as that refusal (`trip-refused`). The other 17 (a percentage off the cheapest item of each use) are still accepted with D1's pooled result: package 1.6 does not contain them. |
| OPUS-01 | 437 | OPUS-01 | 2.4 | Ordinary foreign receipts are refused because the converted total exceeds the single 1,000,000-unit cap. |
| OBS-2.1-1 | 323 | New observation, **unreviewed** | Triage needed | On whole-unit receipts (JPY, KRW, VND), printed adjustment amounts are computed in hundredths. A percentage gives a sub-yen amount and the entry is refused ("receipt totals must be whole currency units"). A fixed item discount is divided into sub-yen line parts. For example, ¥10 over ¥5 + ¥71 lines becomes ¥0.66 + ¥9.34; the oracle's printed-line policy gives ¥1 + ¥9. The same happens to offer line parts and per-use savings. Needs a product decision on printed amounts in zero-decimal currencies. |
| OBS-2.1-3 | 44 | New observation, **unreviewed** | Owner decision on D01; 3.2 | Package 1.6 refuses a new "second item at a set price" preset whose saving is spread over every item (not only the discounted ones) when it is used more than once. The oracle reads owner decision D01 as spreading such a preset's saving over all the promotion's items, and TripTab's result met that policy: 31 of these fixtures had no difference at all before 1.6. Nothing is miscalculated; a correct entry is refused. Package 1.6's message recommends "Buy one, get one for a set price", which is the preset it refuses here. |

### Package 1.6: offer containment

Package 1.6 (`lib/offer-containment.ts`) intentionally refuses a new or financially changed offer that uses a set price or a fixed amount off, is used more than once on its receipt, and that the calculator does not allocate per use. Stored entries keep their calculation. Under `stamped` this is the only change the merge of `main` at `737667f` made to any observed result. The oracle accounts for it as follows:

* **Observed vectors.** 134 fixtures, all in `offers`, changed from an accepted entry to `refused` with package 1.6's message. Every other `stamped` class, and every class under all nine historical modes, is byte-identical after refreezing (checked by SHA-256 of every committed fixture file). Historical rules therefore keep their frozen results, including D1 under `receipt-offers` and earlier rules.
* **Register.** The rebuilt `stamped` register adds exactly 134 pairs and removes 1,181, all on those 134 fixtures. No other fixture's keys changed, and no historical register changed (+0 −0 in every mode).
  * Each refused fixture now has a single `trip-refused` key. A refused trip yields no lines or shares to check, so it is registered at fixture level. The key carries the refusal's text with labels and counts normalised.
  * 90 refusals are custom multi-use offers that showed D1 before. They stay attributed to D1, the interim outcome of package 1.6. Package 3.2 turns them into blocking assertions on the per-use result.
  * 44 refusals are tagged presets ("second item at a set price", spread over every item) that met the oracle's policy, by owner decision D01. They are attributed to a new, unreviewed observation, **OBS-2.1-3**, not to D1. Of these, 31 fixtures had no difference at all before 1.6.
  * The 1,181 removed pairs:
    * 1,065 attributed to D1: `line:part`, `line:net`, `share:*` and the variants of failing entries;
    * 312 attributed to OBS-2.1-1 (whole-unit receipts), many also attributed to D1;
    * 40 attributed to F4 and 10 to F3.
    
    These defects are not fixed. They are no longer reachable through these 134 new entries because the entry is refused. They remain registered wherever else they occur, and under every historical mode.
* **Not contained.** 17 fixtures with registered D1 keys are still accepted with the pooled result. All 17 are a percentage off the cheapest item(s) of each use. Package 1.6 treats percentage offers as proportional to price, but such a saving is proportional to the cheapest item only. `offer-lines.test.ts` shows this by hand: two uses of "buy 2, 50% off the cheaper", with Ada's 9.50 + 7.00 and Ben's 5.20 + 3.10. Ada is credited 3.36 instead of 3.50, and Ben 1.69 instead of 1.55. The test asserts that the write path accepts it today. These fixtures' D1 keys are unchanged.
* **Pinned cases.** The three known D1 cases now assert two things: the write path refuses each case, and the stamped register holds only that `trip-refused` key. The cases still assert TripTab's exact wrong shares and line parts on an entry stored under `receipt-offers`, the rule the write path stamped on them before 1.6.
* **Mutation evidence.** Three Layer B tests cover a lifted refusal, a refusal spreading to an offer that meets the policy, and a refusal changing reason (see below).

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

"Judged" and "Meet policy" count fixtures; "Registered" counts fixtures with at least one key, and "Pairs" the fixture–issue keys. Each later column counts the fixtures with at least one key explained by that register entry. A key can have more than one explanation, so a fixture can appear under more than one entry.

| Mode | Judged | Meet policy | Registered | Pairs | F1 | F2 | F3 | F4 | D1 | OPUS-01 | OBS-2.1-1 | OBS-2.1-3 | HIST-ITEM-ROUNDING | HIST-SUBUNIT | HIST-FX | HIST-ALL-MEMBERS | OBS-2.1-2 | HIST-NAMED-SUBUNIT | HIST-NOT-APPLICABLE |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| `stamped` | 13,350 | 8,147 | 5,203 | 27,570 | 168 | 1,887 | 2,636 | 2,161 | 107 | 437 | 323 | 44 | – | – | – | – | – | – | – |
| `legacy` | 13,350 | 3,906 | 9,444 | 64,891 | 238 | 2,529 | 1,980 | – | 128 | 443 | 386 | – | 7,325 | 1,388 | 1,651 | 2 | 266 | – | – |
| `selected-participants` | 13,350 | 3,906 | 9,444 | 64,867 | 238 | 2,529 | 1,981 | – | 128 | 443 | 386 | – | 7,323 | 1,388 | 1,651 | – | 266 | – | – |
| `receipt-total` | 13,350 | 7,457 | 5,893 | 35,967 | 238 | 1,927 | 2,550 | – | 119 | 443 | 385 | – | – | 1,384 | 804 | – | 266 | – | – |
| `rotating-remainder` | 13,350 | 7,351 | 5,999 | 39,966 | 238 | 2,067 | 2,287 | 1,100 | 119 | 443 | 385 | – | – | 1,384 | 811 | – | 266 | – | – |
| `native-minor-units` | 13,350 | 8,070 | 5,280 | 29,842 | 177 | 2,264 | 2,507 | 1,237 | 118 | 443 | 362 | – | – | – | – | – | – | 372 | – |
| `scoped-adjustments` | 13,350 | 8,070 | 5,280 | 29,842 | 177 | 2,264 | 2,507 | 1,237 | 118 | 443 | 362 | – | – | – | – | – | – | 372 | – |
| `receipt-offers` | 13,350 | 8,070 | 5,280 | 29,842 | 177 | 2,264 | 2,507 | 1,237 | 118 | 443 | 362 | – | – | – | – | – | – | 372 | – |
| `native-settlement-v2` | 13,350 | 8,166 | 5,184 | 27,888 | 177 | 1,917 | 2,698 | 1,354 | 118 | 443 | 362 | – | – | – | – | – | – | – | – |
| `exact-fx-v1` | 13,350 | 8,041 | 5,309 | 16,964 | 177 | – | 1,802 | 1,058 | 118 | 443 | 362 | – | – | – | – | – | – | – | 2,695 |

Compared with the previous register (head `4c20978`), no TripTab result changed: the refreshed observed vectors differ only by the added receipt lines. The differences are:

* About 125 more failing fixtures per mode, all from the new line checks, explained by OBS-2.1-1 (whole-unit receipts) and D1 (pooled custom offers). No new mechanism appeared.
* More F3 fixtures. The old register kept one key per re-serialisation per fixture, so a tie winner moving on a clean entry was hidden behind a failing entry's key in the same fixture. Each moved member now has its own key.
* Fewer F2 and HIST-FX fixtures in the historical modes, and none for F2 under `exact-fx-v1`. The old register explained every key in a fixture with every mechanism of any failing entry in it. Each key is now explained by its own expense only.

Under the historical modes, F1, F2, F3 and the other findings describe the same mechanisms in older rules. Those entries stay, because accepted entries change only through 3.3.

## Today's write path by fixture class

| Class | Fixtures | Entries | Entries with receipt lines | Entries meeting policy (shares only) | Fixtures with no difference | Settled trips | Cancelling errors | Policy residual after settling |
|---|---|---|---|---|---|---|---|---|
| `equal` | 1,000 | 1,000 | 0 | 1,000 (1,000) | 525 | – | – | – |
| `weighted` | 1,000 | 1,000 | 0 | 1,000 (1,000) | 807 | – | – | – |
| `item_pct` | 1,000 | 1,000 | 0 | 999 (999) | 999 | – | – | – |
| `receipt_pct` | 1,000 | 1,000 | 0 | 896 (1,000) | 712 | – | – | – |
| `units` | 1,000 | 1,000 | 0 | 998 (998) | 998 | – | – | – |
| `scalars` | 1,000 | 1,000 | 0 | 1,000 (1,000) | 769 | – | – | – |
| `fx` | 1,000 | 1,000 | 0 | 916 (916) | 834 | – | – | – |
| `discounts` | 1,000 | 1,000 | 999 | 867 (919) | 715 | – | – | – |
| `named` | 1,000 | 1,000 | 990 | 642 (642) | 488 | – | – | – |
| `offers` | 1,000 | 1,000 | 1,000 | 735 (800) | 574 | – | – | – |
| `trips` | 1,000 | 6,022 | 2,280 | 4,821 (4,934) | 258 | 367 | 3 | 48 |
| `cancel` | 1,000 | 3,102 | 3,102 | 2,277 (2,277) | 85 | 485 | 43 | 75 |
| `review-f2` | 1,350 | 1,350 | 1,350 | 643 (643) | 383 | – | – | – |

"Entries meeting policy" counts entries with no issue at all: shares (every untied share exact, every tied share admissible), stated intent and receipt lines. The figure in brackets checks shares only. A fixture "with no difference" also passes every ledger, settlement and permutation check.

In `equal`, `weighted` and `scalars`, every entry meets the policy. Their fixtures with differences fail only the permutation checks: F3 and F4, where tie winners move. In `receipt_pct` the bracketed difference is F1 (stated "Split equally" intent).

Across the corpus, the expected vectors hold 20,474 entries. Of these:

* 4,480 contain an exact tie between members;
* 28 are undefined by the recorded policy and expected to be refused;
* 14,804 adjustments are checked line by line: 30,854 item net prices and 1,384 stated offer uses. 31 adjustments have an exact tie between line parts.

## Mutation evidence

`tests/oracle/layer-b.test.ts` takes real fixtures and TripTab's fresh results, and changes the results the way a changed calculation would: consistently, with balances and transfers restated where liabilities move. For each mutation it shows that:

1. the committed observed vector would catch the change (Layer A), and that after refreshing the vector from the mutated result Layer A passes;
2. Layer B, with the committed register unrefreshed, still fails, with exactly these keys:

| Mutation | Fixture | Layer B result |
|---|---|---|
| F2 error moved from one expense to another; every member's balance unchanged | `cancel/210112/7` | 6 keys on expense `e000702` resolved; `share:inadmissible` on `e000705` for both members unexpected |
| Extra unit moved to a third member of the same expense | `review-f2/1001/1050` | the gainer's key resolved (the loser's remains); the third member's key unexpected |
| One unit of an item discount moved between two lines; receipt total, shares and balances unchanged | `discounts/210108/0` | `line:part` and `line:net` for both items unexpected |
| Offer item swapped between uses; then, separately, one unit of saving moved between uses | `offers/210110/19` | `offer:grouping`; then `offer:use-saving` for both uses |
| Package 1.6's refusal lifted: the new entry is accepted with the pooled calculation | `offers/210110/43` | its `trip-refused` key resolved; D1's line parts and shares unexpected |
| Package 1.6's refusal spread to an offer that meets the policy | `offers/210110/0` | exactly one `trip-refused` key unexpected; nothing resolved |
| A contained preset refused for another reason | `offers/210110/7` | its containment key resolved; the new refusal key unexpected |
| New failure on a clean expense of a fixture with registered failures | `trips/210111/0` | exactly the new expense's two member keys unexpected; nothing resolved |
| One of two failing expenses fixed | `cancel/210112/4` | that expense's 4 keys resolved; the other expense's keys still reproduce; nothing unexpected |
| Opposite errors in two entries; every balance unchanged | `cancel/210112/16` | `share:inadmissible` for both members on both expenses, and `cancelling-errors`, unexpected |

`ledger.test.ts`, `register.test.ts` and `pinned.test.ts` add unit-level mutations: moved, lost and sub-unit shares; transfers that do not clear; a key moved to another member or expense; and TripTab's current wrong D1 line parts.

## How an entry is converted to a blocking assertion

1. The remediation lands, for example package 3.1.
2. The oracle job fails with "fixture(s) no longer show every registered issue" and lists each resolved issue as `mode › fixture › key`.
3. The remediation's pull request removes exactly those keys from `tests/fixtures/expected/stamped/cases.jsonl.gz` and updates `register.json`, with `npm run oracle:freeze -- --phase register`. The command prints every added and removed fixture–issue pair; review that list.
4. It also removes the `known` field from any matching case in `tests/oracle/pinned.test.ts`, for example fixture 1193 for F2.

From then on, those fixtures must meet the policy, and any regression fails the job as an unregistered difference.

A remediation that introduces a new calculation rule adds a new mode, with its own frozen vectors and an empty register.

Historical registers are not converted. A historical rule's results are frozen, and package 3.3 is the only way to correct accepted entries.
