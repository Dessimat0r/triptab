# Independent financial oracle (package 2.1)

This directory holds an independent check of TripTab's money calculations. It covers [FINAL_REMEDIATION_PLAN.md](../../docs/audit/independent-review-2026-12-13/FINAL_REMEDIATION_PLAN.md) §2.1 and the approved policy in §2.5. It is test infrastructure only: no application code changes, and no stored balance changes.

The oracle keeps two layers apart:

* **Observed (Layer A).** Under every calculation rule, TripTab's results for 13,350 fixtures are frozen by member ID. Any change to an existing rule's output fails the job.
* **Expected (Layer B).** The oracle works out independently what each person should owe, using exact rational arithmetic. Every difference between TripTab and that policy must be listed as an exact fixture–issue pair with its finding and remediation package. Groups collect fixtures with identical issues; an issue on one fixture cannot excuse a different fixture. Known incorrect historical results are never treated as the expected policy.

The register is described in [docs/remediation/oracle-expected-failures.md](../../docs/remediation/oracle-expected-failures.md).

## Running it

```sh
npm run install:ci
npm run test:oracle          # the CI "oracle" job: about 2 minutes on 4 cores
```

Node 24 is required, as in CI. Python 3 is used by one test, which regenerates the December review's corpus with its own generator.

Single parts:

```sh
npx tsx --test tests/oracle/oracle.test.ts       # the oracle's own arithmetic, hand-derived values
npx tsx --test tests/oracle/pinned.test.ts       # pinned cases, including seed 1001 fixture 1193
npx tsx --test tests/oracle/mode-stamped.test.ts # one calculation mode (about 30 s)
npx tsx --test tests/oracle/review-f2.test.ts    # cross-check with the review's 227 F2 exceptions
```

## Layout

| Path | Contents |
|---|---|
| `rational.ts` | Exact rationals: BigInt numerator and denominator. Decimal parsing is exact. |
| `prng.ts` | A seeded generator (SplitMix32 seeding SFC32), so fixtures are reproducible. |
| `types.ts` | The oracle's own description of the stored trip format, plus `Intent`: what the person meant where the stored inputs cannot say it. |
| `policy.ts` | **The expected policy** (rules 1–9 in its header): entitlements, settlement totals, whole-unit allocation and ledger. |
| `offers.ts` | Offer and promotion semantics: per-use savings, D01 for presets, and printed lines. |
| `generate.ts` | The seeded fixture generator: 12 classes × 1,000 fixtures. |
| `review-corpus.ts` | Imports the December review's named-adjustment corpus, keeping its fixture indexes. |
| `permute.ts` | Financially equivalent re-serialisations: member order, key order, list order, and an appended unrelated traveller. |
| `triptab.ts` | **The driver.** The only module that imports TripTab (`lib/model.ts`). It runs a fixture under a calculation mode and records per-member results. |
| `records.ts`, `store.ts`, `corpus.ts` | Record formats, gzipped JSON Lines files with SHA-256 manifests, and corpus loading. |
| `compare.ts` | The comparator. It judges one observed record against the policy, by member ID. A tie group's count is judged from its own members; offer uses are compared as multisets of item sets. |
| `attribution.ts` | The freeze command uses it to attribute each difference to a known mechanism. CI does not use it, but `attribution.test.ts` checks the committed D1 attributions against their evidence. |
| `freeze.ts` | The maintainer command that writes the corpus, observed vectors, expected vectors and registers. |
| `mode-check.ts`, `mode-*.test.ts` | The per-mode frozen-vector and register checks. There are 10 files so the runner can run them in parallel. |
| `*.test.ts` | The rest of the oracle job: see below. |

Committed data lives in `tests/fixtures/`:

| Path | Contents |
|---|---|
| `corpus/` | 13 classes and `MANIFEST.json`. |
| `observed/<mode>/` | Frozen TripTab results per mode and class, with a manifest: shares, totals, balances, transfers, settled balances, variant digests, and receipt lines (adjustment amounts and parts by item, item net prices, offer uses with their savings). |
| `expected/policy/` | The oracle's expected vectors per fixture and entry: total, pinned shares, any tie group, and the expected receipt lines. |
| `expected/<mode>/cases.jsonl.gz` | The expected-failure register for each mode: every failing fixture's exact issue keys and the findings that explain them. |
| `expected/<mode>/register.json` | A readable summary of the register, with the cases file's digest. |
| `expected/review-f2/python-oracle-verdicts.json` | The review's Python oracle verdicts: 1,102 scored and 227 inadmissible, by fixture ID. |

## Independence

`independence.test.ts` enforces two things:

* Only `triptab.ts` imports application code.
* `policy.ts`, `offers.ts` and `rational.ts` use no floating-point rounding.

The policy was written from the approved decisions (§2.5), D01 in [PROGRAMME.md](../../docs/remediation/PROGRAMME.md), the review's stated-intent model, and the hand-checked cases in [FINANCIAL_CROSSCHECK.md](../../docs/audit/independent-review-2026-12-13/FINANCIAL_CROSSCHECK.md). It was not written from TripTab's code.

## The policy, in brief

Full text is in the header of `policy.ts`.

* **Exact entitlements.** Each person's entitlement is computed exactly, as a rational number. Named adjustments are combined before any rounding (approved F2 policy).
* **Printed amounts stay printed.** Item discounts, percentage amounts and offer line parts are whole minor units of the receipt currency, as printed on the receipt. They are checked line by line, by adjustment ID and item ID, together with each item's net price and, where the fixture states its grouping, each offer use and its saving. Where line parts tie exactly for the last unit, no approved rule says which line carries it: any admissible resolution passes, and everything downstream is checked exactly against the one TripTab printed.
* **Foreign receipts are converted once.** The total is converted, half up, to the settlement currency's ISO 4217 minor unit: whole yen, won, dong, króna and peso.
* **Allocation.** Each person gets their floor in whole units. Remaining units go in descending order of exact fractional remainder.
* **Exact ties are not decided.** Package 3.1 defines the ranking, so until then the oracle reports the tie group. For tied members the comparator checks only:
  * admissibility: each share is the floor or the ceiling;
  * conservation: shares add up to the total;
  * the right number of extra units, judged whenever every member of the tie group is admissible, whatever other members of the entry show.

  Untied allocations are checked exactly.
* **Determinism.** Each variant in `permute.ts` must leave every member's share unchanged.

Inputs whose meaning the recorded policy does not settle are reported as "undefined", never guessed. There are 28 such entries, for example a discount larger than what it applies to. Fixtures state offer grouping (`intent.offerUses`) and "Split equally" intent (`intent.equalAmong`), because offer grouping is still an open product decision.

**Not generated, because no policy decides them yet:**

* quantities above one portion per line;
* equal prices in a rewarded offer position;
* offer caps and printed-amount overrides;
* grouped or stacked offers;
* attendance;
* drafts.

## What the job checks

| Test | Checks |
|---|---|
| `mode-<mode>.test.ts` (×10) | Every fixture's fresh TripTab result, receipt lines included, equals its frozen vector (Layer A). Each fixture shows exactly its registered issue keys, by expense, member, adjustment and item (Layer B), including when only one of multiple known issues is fixed. |
| `pinned.test.ts` | 19 hand-derived cases, worked in comments, including:<ul><li>seed 1001 fixture 1193 (£286.70 each);</li><li>domestic and foreign rounding: GBP, JPY, VND and EUR→GBP/JPY;</li><li>remainders 2×10⁻¹² apart;</li><li>the §6 offer cases, with hand-derived line parts, item net prices and offer uses;</li><li>an exact tie between line parts.</li></ul>Cases that meet the policy must show no issue at all, receipt lines included. Known defects assert TripTab's current wrong shares and line parts. The three D1 cases also assert that package 1.6 refuses them as new entries. Their wrong results are then asserted on an entry stored under `receipt-offers`. |
| `offer-lines.test.ts` | Hand-derived offer parts by receipt line, checked against the application; detects penny movement within one buyer’s unchanged total. It also checks package 1.6 and its follow-up: a new "2 for £5" used twice is refused, and so is a percentage off the cheaper item used twice, while stored entries keep D1. |
| `register.test.ts` | Register format: keys are exact per fixture, expense and member; partially resolved failures are detected; every committed register matches its digest and summary. |
| `layer-b.test.ts` | Mutation tests on real fixtures: a failure moving between expenses, members or items; an extra failure beside a registered one; one of two failures resolving; offer grouping and per-use savings; a duplicated promotion use (`offers/210110/19`); a tie count hidden behind an unrelated inadmissible or sub-unit share (`named/210109/0`, `named/210109/182`); discrepancies that leave every balance unchanged. It also checks package 1.6's refusals: one lifted, one spreading to another fixture, one returning to a preset shared across the offer (D01), or one changing reason. Each still fails Layer B after the observed vectors are refreshed, with the register unrefreshed. |
| `compare.test.ts` | The comparator's tie-count and offer-use rules on hand-built expectations: an unrelated inadmissible or sub-unit share cannot hide a tie count; every admissible tie resolution passes; a duplicated, missing or extra use is a grouping violation, and each use's saving is still checked. |
| `attribution.test.ts` | Every key attributed to D1, in every mode, rests on TripTab's printed lines moving a saving between uses (for a containment refusal, the same receipt stored under `receipt-offers`). Under `stamped` every D1 fixture is a containment refusal (90 set price or amount off, 22 percentages since the package 1.6 follow-up). `offers/210110/87` is OBS-2.1-1, not D1. |
| `oracle.test.ts` | The oracle's arithmetic against hand-derived values. |
| `review-f2.test.ts` | The inadmissible set equals the review's 227 exceptions exactly (36 same-currency, 191 foreign). Scored fixtures are 1,102 and refusals 248. `exact-fx-v1` makes all 652 scored foreign fixtures admissible and cannot reach the same-currency ones. |
| `ledger.test.ts` | Balances are payer credits minus shares plus payments, per member. Transfers clear in whole units. Already-settled trips are at zero. Cancelling errors are caught. Mutation tests show the comparator catches moved, lost and sub-unit shares and transfers that do not clear. Results are deterministic. |
| `corpus.test.ts` | Manifests match. Each generator reproduces its class from seed, and `gen_fixtures.py` regenerates the review corpus. At least 1,000 fixtures per class. Coverage counts per input kind. The expected vectors are frozen. |
| `independence.test.ts` | Import isolation and no floating-point rounding. |

## When the oracle job fails

* **"N fixture(s) changed under <mode>".** A calculation's output moved. For historical rules this must never happen: older rules keep their results, and only package 3.3 corrects accepted entries. For `stamped`, a change is expected only from a reviewed remediation. For example, package 1.6 changed 134 `offers` fixtures to a containment refusal, and its follow-up changed 156. Both changes are accounted for in [the register document](../../docs/remediation/oracle-expected-failures.md#package-16-offer-containment). The message lists, for each fixture, which member's share moved and from what to what.
* **"Unregistered difference from the policy".** TripTab now disagrees with the policy somewhere it did not before, listed as `mode › fixture › key` (key format in [the register document](../../docs/remediation/oracle-expected-failures.md#issue-identity)). Either a new defect, or a fix that moved a result to another expense, member, item or adjustment. Investigate before changing anything.
* **"Fixture(s) no longer show every registered issue".** A remediation has resolved at least one issue. Remove the resolved fixture–issue pairs; keep any pairs that still reproduce.
* **"Known defect … no longer reproduces"** in `pinned.test.ts`. The same thing for a pinned case. Remove its `known` field so it is a blocking assertion.
* **"The oracle's expected vectors changed".** Someone changed the policy code. The policy must not drift silently.

## Changing frozen vectors (maintainers only)

Run this only for a reviewed, intended change, never to turn a failing job green:

```sh
npm run oracle:freeze -- --phase observed   # re-record TripTab's results (about 3 minutes)
npm run oracle:freeze -- --phase expected   # expected vectors and proposed registers (about 5 minutes)
npm run oracle:freeze -- --phase register   # proposed registers only; no frozen vectors are written
```

`--phase expected` rebuilds every register from the attribution rules in `attribution.ts`, attributing each key by its own expense. It exits non-zero if any difference cannot be attributed. It prints every fixture–issue pair added (`+`) or removed (`−`): every removed pair is a newly blocking assertion, and every added pair needs a reason. Refreshing observed vectors never changes the register; Layer B keeps failing until the register is deliberately rebuilt and reviewed. `--phase corpus` regenerates the corpus. `--review-corpus <dir>` re-imports the review corpus from `gen_fixtures.py` output files `fx_<seed>.jsonl`.

## Reproducing the review's F2 figures

From `docs/audit/independent-review-2026-12-13/evidence/finance/`, with Node 24 and Python 3:

```sh
for s in 1001 2002 3003; do python3 gen_fixtures.py $s 150 > fx_$s.jsonl; done
node --import tsx f2-named-rounding.mts      # TripTab's shares for the named classes
python3 oracle.py                             # 1,102 scored, 227 inadmissible (36 / 27 / 164 by kind)
```

`review-f2.test.ts` checks the same 227 fixtures, by ID, with this oracle. The Python oracle's `lr_violation` count is 386. It counts every result where a rounded-up member has a smaller remainder than a rounded-down one, inadmissible results included. This oracle reports the 227 inadmissible results separately, plus 232 admissible results whose untied units are out of remainder order (`share:order`).

## Coverage evidence

Coverage was measured over `npm run test:oracle`, using Node 24's `--experimental-test-coverage` on `lib/model.ts`, `lib/adjustments.ts` and `lib/offer-rules.ts`.

**Line, branch and function coverage**

| File | Lines | Branches | Functions |
|---|---|---|---|
| `lib/model.ts` | 87.9% | 77.7% | 84.0% |
| `lib/adjustments.ts` | 90.5% | 79.3% | 80.6% |
| `lib/offer-rules.ts` | 98.5% | 76.5% | 85.7% |

**Every calculation function is exercised:**

* `expenseTotal`, `expenseShares`, `shares`, `percentageShares` and `exactFxShares`;
* `receiptWeights`, `netAdjusted`, `allocate`, `allocateExact`, `receiptTieOrder`, `rotatedTieOrder` and `remainderOffset`;
* `convertAmount`, `balances` and `settlements`;
* `validateLedger`, `parseStoredTrip` and `prepareCalculationRules`;
* `applyAdjustments`, `percentOf` and `offerSaving`.

The functions not called are UI and review helpers: `travellerFinancialPreview`, `canReviewExactFx`, `memberPresent`, `defaultParticipants` and `financialValue`.

To reproduce the coverage run:

```sh
node --import tsx --test --experimental-test-coverage \
  --test-coverage-include='lib/model.ts' --test-coverage-include='lib/adjustments.ts' \
  --test-coverage-include='lib/offer-rules.ts' tests/oracle/*.test.ts
```
