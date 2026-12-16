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

Results were generated on 15 December 2026 with Node 24.22.3 on Linux, on this branch after merging `main` at `737667f` (packages 1.3, 1.5, 1.8 and 1.6). Only the `stamped` register changed in that merge, and only through package 1.6: see [Package 1.6: offer containment](#package-16-offer-containment). The `stamped` observed vectors and register were refreshed again on 15 December 2026 with Node 24.24.0 for the package 1.6 follow-up; again only `stamped` changed: see [Package 1.6 follow-up](#package-16-follow-up-percentages-and-d01-sharing).

The registers were then rebuilt once more, with Node 24.24.0, for the review corrections to the comparator and to D1's attribution (PR #112), and again when the follow-up was consolidated with `main` at `90d3ed9`. No observed or expected vector changed in either: see [Review corrections (PR #112)](#review-corrections-pr-112) and [Consolidation](#consolidation-of-the-follow-up-with-main-90d3ed9).

## Today's write path (`stamped`)

`stamped` is what a new entry gets today: `validateLedger` stamps the current rule. Entries here are open defects. When each remediation lands, its fixtures must move to passing and leave the register.

| Entry | Fixtures | Finding | Converts to blocking with | What the oracle sees |
|---|---|---|---|---|
| F1 | 168 | F1 | 3.1 | "Split equally" on the whole bill is stored as two-decimal percentages, so shares differ from equal membership. For example, £600 between three gives £200.04, £199.98 and £199.98. |
| F2 | 1,887 | F2 | 3.1 | Named adjustments are rounded per person before they are combined, on same-currency and foreign receipts alike. This gives inadmissible shares and untied units out of remainder order. It also causes cancelling errors across entries and residuals after settling, and reordering moves the errors. Includes all 227 review exceptions and fixture 1193 (£286.71 / £286.69, policy £286.70 each). |
| F3 | 2,639 | F3 | 2.2 (history), 3.1 (new entries) | Exact-tie winners follow percentage key order, the order people are listed on items and adjustments, or trip-member order. Only tie winners move: both results meet the policy. |
| F4 | 2,165 | F4 | 2.2 (guard), 3.1 | Tie rotation depends on roster length, so appending an unrelated traveller moves a tied unit. The roster guard then refuses the traveller ("Changing travellers would redistribute …"). |
| D1 | 112 | D1 | 1.6 (refusal), 3.2 | A custom multi-use offer pools savings across uses. For example, "2 for £5" between Ada and Ben gives £5.51 / £4.49 instead of £5 / £5. The line parts are wrong too: £0.53, £0.46, £0.43, £0.38 instead of £0.81, £0.69, £0.16, £0.14. Attributed only where TripTab's printed line parts move a saving between uses (for a refusal, the same receipt stored under `receipt-offers`). Since the package 1.6 follow-up, all 112 are refused as new entries and registered as that refusal (`trip-refused`): 90 set price or amount off, 16 a percentage off the cheapest item of each use, and 6 such percentages on whole-unit receipts that were refused before for their sub-unit total (OBS-2.1-1). `offers/210110/87` is accepted and is not D1: no saving crosses uses there, and its keys are OBS-2.1-1 only (see [Review corrections](#3-d1-is-attributed-only-where-a-saving-moves-between-uses)). |
| OPUS-01 | 437 | OPUS-01 | 2.4 | Ordinary foreign receipts are refused because the converted total exceeds the single 1,000,000-unit cap. |
| OBS-2.1-1 | 322 | New observation, **unreviewed** | Triage needed | On whole-unit receipts (JPY, KRW, VND), printed adjustment amounts are computed in hundredths. A percentage gives a sub-yen amount and the entry is refused ("receipt totals must be whole currency units"). A fixed item discount is divided into sub-yen line parts. For example, ¥10 over ¥5 + ¥71 lines becomes ¥0.66 + ¥9.34; the oracle's printed-line policy gives ¥1 + ¥9. The same happens to offer line parts and per-use savings. Needs a product decision on printed amounts in zero-decimal currencies. |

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
* **Not contained by package 1.6 (contained since its follow-up).** 16 fixtures with registered D1 keys were still accepted with the pooled result. All 16 are a percentage off the cheapest item(s) of each use, and in each one TripTab's line parts move a saving between uses. (A seventeenth, `offers/210110/87`, was attributed to D1 until the review corrections; it moves nothing and is OBS-2.1-1 only: see [Review corrections](#review-corrections-pr-112).) Package 1.6 treats percentage offers as proportional to price, but such a saving is proportional to the cheapest item only. `offer-lines.test.ts` shows this by hand: two uses of "buy 2, 50% off the cheaper", with Ada's 9.50 + 7.00 and Ben's 5.20 + 3.10. Ada is credited 3.36 instead of 3.50, and Ben 1.69 instead of 1.55. Package 1.6 left these fixtures' D1 keys unchanged; the follow-up below refuses all 16.
* **Pinned cases.** The three known D1 cases now assert two things: the write path refuses each case, and the stamped register holds only that `trip-refused` key. The cases still assert TripTab's exact wrong shares and line parts on an entry stored under `receipt-offers`, the rule the write path stamped on them before 1.6.
* **Mutation evidence.** Three Layer B tests cover a lifted refusal, a refusal spreading to an offer that meets the policy, and a refusal changing reason (see below).

### Package 1.6 follow-up: percentages and D01 sharing

The independent oracle found two shortcomings in package 1.6: the 16 fixtures above (17 as first reported, with `offers/210110/87`), and the 44 presets of the former OBS-2.1-3. The follow-up changes the containment policy, not the calculation (`lib/offer-containment.ts`; reporting only in `lib/adjustments.ts` and `lib/offer-rules.ts`):

* **Nothing is trusted from the rule's shape.** For every item offer used more than once, the calculator reports each use's portions, rewarded portions and saving. The policy rebuilds the allocation the offer's stored choice means, and TripTab's line parts must match it: "Give saving to discounted portions" means each use's saving on that use's rewarded portions; otherwise each use's saving stays inside that use. Both are in proportion to price, in the calculator's minor units, and an exact tie for the last unit may go either way. A percentage is checked like any other benefit.
* **Deliberate proportional sharing (D01).** An uncustomised "Buy one, get one free" or "Buy one, get one for a set price" preset, with the split left on its sharing option, means the total saving is shared across all the promotion's items in proportion to price. The editor now names that option "Share across all the offer’s items" and states the meaning beside it. The pairing tag alone does not qualify: the rule must be exactly the preset (its own price may be set; no other benefit, maximum or use limit), and the line parts must still match.
* **Unverifiable savings are refused when used more than once.** A printed saving that differs from the calculation, or a binding maximum, has no recorded division between uses.
* **The message** names the reason and suggests only alternatives that work. "Give saving to discounted portions" is suggested only when the policy, run on that variant, accepts it. It always offers adding each use as its own offer. It never suggests a preset. Every variant contains the phrase "TripTab can’t yet keep each use’s saving with its own items", which `attribution.ts` uses.

Effect on the oracle. Only `stamped/offers` observed vectors changed (156 of 1,000 fixtures). Every other `stamped` class, every historical mode's observed vectors and registers (+0 −0), and the expected vectors are byte-identical. The `stamped` register changed by +202 −348 pairs, each accounted for:

| Fixtures | Observed change | Register change | Justification |
|---|---|---|---|
| 44 presets (former OBS-2.1-3) | refused → accepted | −44 refusal keys; +90 keys restored | Each record is byte-identical to TripTab's observed result before package 1.6 (`16cdb89`), and each fixture's register keys are identical to that register: 31 meet the policy outright, 13 keep only their pre-existing OBS-2.1-1, F3 or F4 keys, unrelated to containment. OBS-2.1-3 is resolved and removed. |
| 16 percentage D1 fixtures | accepted → refused | −208 line, share and variant keys; +16 `trip-refused` (D1) | Contained: each pooled a percentage of the cheapest item across uses. |
| 6 whole-unit percentages (`offers/210110/47`, 299, 331, 347, 504, 876) | refusal reason changed | ±6: `trip-refused` OBS-2.1-1 → D1 | Already refused for a sub-unit total; containment now reports their cross-use misallocation first. Still refused. |
| 90 existing D1 refusals | refusal text changed | ±90 `trip-refused` keys, D1 both sides | The corrected message. |

**`offers/210110/87` is not refused, deliberately.** It is a JPY "buy 3, 25% off the cheapest" with "Give saving to discounted portions", used twice. TripTab puts each use's own saving on that use's rewarded line: ¥9.75 on ¥39 and ¥378.25 on ¥1,513. That is exactly the oracle's own per-use policy computed in hundredths (`offerDetail` with quantum 1). The oracle's whole-yen policy gives ¥10 and ¥378: the difference is OBS-2.1-1's sub-yen printing, not a saving moving between uses. On the follow-up's own branch, `attribution.ts` still co-attributed its keys to D1 by shape (a custom multi-use offer). Since the consolidation with `main`, which carries the evidence-based D1 attribution of [Review corrections](#3-d1-is-attributed-only-where-a-saving-moves-between-uses), its six keys are OBS-2.1-1 only, exactly as on `main`. Refusing it would refuse a correctly allocated percentage offer, which the follow-up's brief says to preserve. Whether whole-unit receipts need their own containment is the OBS-2.1-1 product decision.

Evidence: `tests/offer-containment.test.ts` (the hand-derived "buy two, 50% off the cheaper item" example, the suggested alternatives accepted, and 400 randomised receipts checked against a per-use allocation built independently in the test), `tests/offer-containment-pairing.test.ts` (D01 sharing accepted with hand-derived lines; customised, printed and capped forms refused), `tests/oracle/offer-lines.test.ts` (the percentage case now refused), `tests/oracle/layer-b.test.ts`, and `tests/browser/offer-containment.spec.ts`.

### Review corrections (PR #112)

These corrections were reviewed and merged into `main` with PR #112, before the package 1.6 follow-up; figures in this subsection are as of that merge (`90d3ed9`), where the 16 percentage offers were still accepted and the 44 presets still refused. The review of candidate `bf1e906` reproduced two comparator defects and one unsupported attribution. The corrections change the comparator (`compare.ts`) and the attribution rules (`attribution.ts`) only. They do not change any of these:

* application code;
* calculation rules;
* the policy (`policy.ts`, `offers.ts`);
* the corpus;
* the observed vectors;
* the expected vectors.

Every committed file under `tests/fixtures/observed/`, `tests/fixtures/expected/policy/` and `tests/fixtures/corpus/` is byte-identical to `bf1e906` (168 files, SHA-256). The registers were rebuilt with `npm run oracle:freeze -- --phase register`. Every pair added or re-attributed is listed, by mode, in [oracle-register-changes-pr112.txt](oracle-register-changes-pr112.txt). No pair was removed, no fixture joined or left any register, and the number of fixtures meeting the policy is unchanged in every mode.

#### 1. Tie counts are judged from the tie group's own members

Before the correction, any inadmissible or sub-unit share anywhere in an entry switched off the tie-count check. Now the check depends only on the members of the tie group. It is skipped only when one of those members is itself outside floor/ceiling or not a whole unit, and that member's own key reports it. Every individual share check is unchanged. Alternative exact-tie winners remain admissible: only the count is checked. Stored-input and stated-intent (`intent:`) judgements use the same function.

* **`named/210109/182`.** The tie group {m00, m01, m04} is entitled to one extra unit and gets three, beside an unrelated inadmissible share (m06). The key is now registered as `entry:tie-count|e000182-4c3cc90f` (F2).
* **`named/210109/0`.** The tie count is right today, so nothing is registered. Moving the tie winner's unit to m01, which is already inadmissible, leaves the group a unit short. That was invisible before the correction and is now reported.

The newly exposed violations are existing results, each registered as its own `entry:tie-count` key:

| Mode | Pairs added | Attribution |
|---|---|---|
| `stamped` | 36 | F2 36 |
| `legacy`, `selected-participants` | 170 each | HIST-ITEM-ROUNDING 120; with HIST-FX 8; F2 + HIST-ITEM-ROUNDING 34; F2 + HIST-ITEM-ROUNDING + HIST-FX 8 |
| `receipt-total` | 35 | F2 27; F2 + HIST-FX 8 |
| `rotating-remainder` | 36 | F2 30; F2 + HIST-FX 5; D1 1 |
| `native-minor-units`, `scoped-adjustments`, `receipt-offers`, `native-settlement-v2` | 37 each | F2 36; D1 1 |
| `exact-fx-v1` | 1 | D1 1 |

Every one is on an entry that already had a registered share key (the unrelated violation that used to hide it), so no fixture joined a register. The attributions were checked against the results:

* **HIST-ITEM-ROUNDING.** None of the 120 keys attributed to it alone recurs under `receipt-total`, the rule that replaced per-item rounding. For example, in `equal/210101/42` under `legacy`, per-item rounding gives m00 11,700 hundredths against an exact 11,698 13/14. The tie group then gets one extra unit instead of two. `receipt-total` gives m00 11,699 and the group its two units.
* **D1.** The one D1 key is on `offers/210110/398`. D1's pooling moves 33–34 hundredths from m00 to m03, and the tie group {m01, m02} gets two extra units for one. Its lines move a saving between uses.

#### 2. Promotion uses are compared with their multiplicity

Before the correction, uses were compared through maps keyed by their item set, so a use formed twice collapsed into one. They are now compared as multisets of item sets. The identity of a use is the JSON of its sorted item IDs, which is unambiguous whatever characters an ID contains. The key's printed subject (`items` joined by `+`) is unchanged.

A different count of any use, a missing use and an extra use are each `offer:grouping`. Every formed use whose item set is a stated use is then checked for its own saving, duplicates included. A grouping violation therefore never hides a wrong saving.

No committed result had a duplicated use, so this correction changed no register.

#### 3. D1 is attributed only where a saving moves between uses

The attribution rules assigned D1 to every failing entry with a custom multi-use offer. A custom multi-use offer is necessary for D1, but not sufficient. D1 is attributed now only where the receipt's own evidence shows it:

* **Accepted entries.** For some use TripTab formed, its printed line parts on that use's items do not add up to the saving TripTab states for that use.
* **Package 1.6's containment refusal.** A refused entry prints no lines, so the evidence is the same receipt stored under `receipt-offers`, the rule stamped before 1.6. Line allocation does not depend on the calculation rule.

`attribution.test.ts` checks every D1 key in every mode against the committed observed vectors.

* **`offers/210110/87`** is a percentage off the cheapest item of each use, credited to that item only (`rewardOnly`), on a yen receipt. TripTab credits each use its own exact saving, ¥378.25 and ¥9.75. Each use's parts add up to it, so nothing moves between uses. The differences are sub-yen printed amounts, which is OBS-2.1-1. Its keys keep OBS-2.1-1 and lose D1 in all ten modes.
* **The 16 other accepted percentage offers** under `stamped` each move a saving between uses, by one to several minor units. In `offers/210110/616`, for example, TripTab prints 232 + 95 against its own per-use savings of 233 + 94. They stay D1.
* **The 90 containment refusals** stay D1. Each one moves a saving between uses as a stored entry, including the 33 refused offers that credit a set price or amount off to the cheapest item. OBS-2.1-3's 44 refused presets are unchanged.

The same rule removes D1 from other fixtures under the historical modes. Their keys keep their other mechanisms: HIST-ITEM-ROUNDING, HIST-FX, HIST-SUBUNIT or OBS-2.1-1.

| Mode | Pairs re-attributed | Fixtures (all `offers/210110/…`) that no longer carry D1 | D1 fixtures |
|---|---|---|---|
| `stamped` | 6 | 87 | 107 → 106 |
| `legacy`, `selected-participants` | 88 each | 87, 238, 249, 262, 383, 437, 452, 564, 599, 640, 804, 813, 886, 923, 942, 994 | 128 → 112 |
| `receipt-total`, `rotating-remainder` | 45 each | 87, 383, 599, 813, 923, 942, 994 | 119 → 112 |
| `native-minor-units`, `scoped-adjustments`, `receipt-offers`, `native-settlement-v2`, `exact-fx-v1` | 40 each | 87, 383, 813, 923, 942, 994 | 118 → 112 |

Each re-attributed pair lost D1 and kept at least one other entry. No other register entry's fixture count changed.

### Consolidation of the follow-up with `main` (`90d3ed9`)

The package 1.6 follow-up (PR #113) and its joint-allocation correction (PR #115) were built on the oracle before the review corrections. They were merged with `main` at `90d3ed9` (PR #112, approved), whose tree is identical to the reviewed head `884e7bd`. Only the oracle's test code and these registers conflicted; the merge keeps both sides: the follow-up's refusal text in `attribution.ts`, and `main`'s comparator, evidence-based D1 attribution and their tests. The registers were rebuilt with `npm run oracle:freeze -- --phase register` (Node 24.24.0). No observed, expected-policy or corpus vector changed in the merge: every committed file under those directories equals the follow-up's (`stamped/offers` observed) or `main`'s (all others).

| Compared with | `stamped` | Every historical mode |
|---|---|---|
| `main` (`90d3ed9`) | +202 −348 pairs, 0 re-attributed; 5,203 → 5,172 registered fixtures (−31, the presets that now meet the policy). The same pair sets as the follow-up's own change from `bf1e906` (table above). | +0 −0, 0 re-attributed: byte-identical `cases.jsonl.gz` and `register.json` |
| PR #115 (`58cda8e`) | +36 `entry:tie-count` (F2, the review's tie-count correction); 6 re-attributed: the keys of `offers/210110/87`, D1 + OBS-2.1-1 → OBS-2.1-1 | `main`'s review corrections, unchanged (see the table under 1 and 3 above) |

A parallel resolution of the same merge, `c4c461c` (884e7bd merged into the follow-up, before #115), is also merged here. Its registers and every fixture file are byte-identical to this one; where its prose or tests differ, this branch keeps the version that also covers #115 and the stricter `stamped` D1 count test.

Every pair, against both, is listed in [oracle-register-changes-consolidation.txt](oracle-register-changes-consolidation.txt).

Under `stamped`, D1 is now 112 fixtures and 112 pairs, every one a `trip-refused` key: 90 set price or amount off, 16 contained percentages and 6 whole-unit percentages. `attribution.test.ts` checks that each of these refusals moves a saving between uses when the same receipt is stored under `receipt-offers`. `offers/210110/87` stays accepted, with six OBS-2.1-1 keys and no D1. Each of the 44 restored presets has exactly the register keys and attributions it had before package 1.6 (`16cdb89`).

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
| `stamped` | 13,350 | 8,178 | 5,172 | 27,460 | 168 | 1,887 | 2,639 | 2,165 | 112 | 437 | 322 | – | – | – | – | – | – | – | – |
| `legacy` | 13,350 | 3,906 | 9,444 | 65,061 | 238 | 2,529 | 1,980 | – | 112 | 443 | 386 | – | 7,325 | 1,388 | 1,651 | 2 | 266 | – | – |
| `selected-participants` | 13,350 | 3,906 | 9,444 | 65,037 | 238 | 2,529 | 1,981 | – | 112 | 443 | 386 | – | 7,323 | 1,388 | 1,651 | – | 266 | – | – |
| `receipt-total` | 13,350 | 7,457 | 5,893 | 36,002 | 238 | 1,927 | 2,550 | – | 112 | 443 | 385 | – | – | 1,384 | 804 | – | 266 | – | – |
| `rotating-remainder` | 13,350 | 7,351 | 5,999 | 40,002 | 238 | 2,067 | 2,287 | 1,100 | 112 | 443 | 385 | – | – | 1,384 | 811 | – | 266 | – | – |
| `native-minor-units` | 13,350 | 8,070 | 5,280 | 29,879 | 177 | 2,264 | 2,507 | 1,237 | 112 | 443 | 362 | – | – | – | – | – | – | 372 | – |
| `scoped-adjustments` | 13,350 | 8,070 | 5,280 | 29,879 | 177 | 2,264 | 2,507 | 1,237 | 112 | 443 | 362 | – | – | – | – | – | – | 372 | – |
| `receipt-offers` | 13,350 | 8,070 | 5,280 | 29,879 | 177 | 2,264 | 2,507 | 1,237 | 112 | 443 | 362 | – | – | – | – | – | – | 372 | – |
| `native-settlement-v2` | 13,350 | 8,166 | 5,184 | 27,925 | 177 | 1,917 | 2,698 | 1,354 | 112 | 443 | 362 | – | – | – | – | – | – | – | – |
| `exact-fx-v1` | 13,350 | 8,041 | 5,309 | 16,965 | 177 | – | 1,802 | 1,058 | 112 | 443 | 362 | – | – | – | – | – | – | – | 2,695 |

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
| `offers` | 1,000 | 1,000 | 1,000 | 774 (842) | 605 | – | – | – |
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
| Package 1.6's refusal lifted: the new entry is accepted with the pooled calculation | `offers/210110/39` | its `trip-refused` key resolved; D1's line parts and shares unexpected |
| Package 1.6's refusal spread to an offer that meets the policy | `offers/210110/0` | exactly one `trip-refused` key unexpected; nothing resolved |
| A contained offer refused for another reason | `offers/210110/39` | its containment key resolved; the new refusal key unexpected |
| Containment returning to a set-price preset shared across the offer (D01, accepted since the 1.6 follow-up) | first passing such fixture in `offers` | exactly one `trip-refused` key unexpected; nothing resolved |
| New failure on a clean expense of a fixture with registered failures | `trips/210111/0` | exactly the new expense's two member keys unexpected; nothing resolved |
| One of two failing expenses fixed | `cancel/210112/4` | that expense's 4 keys resolved; the other expense's keys still reproduce; nothing unexpected |
| Opposite errors in two entries; every balance unchanged | `cancel/210112/16` | `share:inadmissible` for both members on both expenses, and `cancelling-errors`, unexpected |
| The tie winner's unit moved to a member who is already inadmissible | `named/210109/0` | exactly `entry:tie-count` unexpected; the unrelated member's key unchanged |
| One of three surplus tie units given back to its untied owner | `named/210109/182` | the registered `entry:tie-count` still reproduces |
| Half a unit moved between two untied members on a whole-unit settlement, and a tie winner's unit to one of them | a clean yen-settled entry | `share:quantum` for both and `entry:tie-count` unexpected |
| The first promotion use and its saving of 270 duplicated; then duplicated with a saving of 300; a use missing beside a wrong saving; an extra use | `offers/210110/19` | `offer:grouping`; then `offer:grouping` and `offer:use-saving`; reordered uses pass |

`ledger.test.ts`, `register.test.ts` and `pinned.test.ts` add unit-level mutations: moved, lost and sub-unit shares; transfers that do not clear; a key moved to another member or expense; and TripTab's current wrong D1 line parts.

## How an entry is converted to a blocking assertion

1. The remediation lands, for example package 3.1.
2. The oracle job fails with "fixture(s) no longer show every registered issue" and lists each resolved issue as `mode › fixture › key`.
3. The remediation's pull request removes exactly those keys from `tests/fixtures/expected/stamped/cases.jsonl.gz` and updates `register.json`, with `npm run oracle:freeze -- --phase register`. The command prints every added and removed fixture–issue pair; review that list.
4. It also removes the `known` field from any matching case in `tests/oracle/pinned.test.ts`, for example fixture 1193 for F2.

From then on, those fixtures must meet the policy, and any regression fails the job as an unregistered difference.

A remediation that introduces a new calculation rule adds a new mode, with its own frozen vectors and an empty register.

Historical registers are not converted. A historical rule's results are frozen, and package 3.3 is the only way to correct accepted entries.
