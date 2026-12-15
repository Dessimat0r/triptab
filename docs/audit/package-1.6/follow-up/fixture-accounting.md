# Package 1.6 follow-up: per-fixture accounting

Generated from the committed corpus (`tests/fixtures/corpus/offers.jsonl.gz`), the observed `stamped/offers` vectors before package 1.6 (`16cdb89`), at package 1.6 (`bf1e906`) and now, and the `stamped` registers at those points.

## The 44 set-price presets shared across the offer (former OBS-2.1-3)

"Same as pre-1.6" compares the whole observed record; the bracket after the keys compares the register keys and their attribution.

| Fixture | Receipt | Set price | Pairs | Pre-1.6 | 1.6 | Now | Same as pre-1.6 | Register keys now (same as pre-1.6) |
|---|---|---|---|---|---|---|---|---|
| 7 | GBP | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 16 | JPY | 10 | 3 | accepted | refused | accepted | yes | OBS-2.1-1 ×14 (yes) |
| 17 | GBP | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 33 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 49 | GBP | 1.00 | 4 | accepted | refused | accepted | yes | F4 ×3, F3 ×2 (yes) |
| 56 | EUR | 1.00 | 4 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 78 | GBP | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 144 | GBP | 1.00 | 3 | accepted | refused | accepted | yes | F4 ×3 (yes) |
| 146 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 171 | GBP | 1.00 | 4 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 176 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 214 | GBP | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 239 | KRW | 10 | 4 | accepted | refused | accepted | yes | OBS-2.1-1 ×16 (yes) |
| 251 | GBP | 1.00 | 2 | accepted | refused | accepted | yes | F4 ×3 (yes) |
| 263 | GBP | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 290 | CHF | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 387 | GBP | 1.00 | 2 | accepted | refused | accepted | yes | F3 ×2 (yes) |
| 395 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 399 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 410 | EUR | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 414 | JPY | 10 | 2 | accepted | refused | accepted | yes | OBS-2.1-1 ×8 (yes) |
| 513 | EUR | 1.00 | 4 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 529 | JPY | 10 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 538 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 551 | CHF | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 558 | GBP | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 570 | GBP | 1.00 | 4 | accepted | refused | accepted | yes | F4 ×3 (yes) |
| 623 | GBP | 1.00 | 4 | accepted | refused | accepted | yes | F3 ×2 (yes) |
| 625 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 647 | USD | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 693 | USD | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 737 | VND | 10 | 3 | accepted | refused | accepted | yes | OBS-2.1-1 ×12 (yes) |
| 750 | GBP | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 765 | KRW | 10 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 786 | GBP | 1.00 | 3 | accepted | refused | accepted | yes | F4 ×3 (yes) |
| 793 | EUR | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 820 | USD | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 838 | CHF | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 859 | EUR | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 892 | CHF | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 937 | GBP | 1.00 | 4 | accepted | refused | accepted | yes | F4 ×3 (yes) |
| 970 | KRW | 10 | 4 | accepted | refused | accepted | yes | OBS-2.1-1 ×16 (yes) |
| 976 | USD | 1.00 | 3 | accepted | refused | accepted | yes | none (meets policy) (yes) |
| 985 | GBP | 1.00 | 2 | accepted | refused | accepted | yes | none (meets policy) (yes) |

## The 17 percentage fixtures that package 1.6 did not contain

Fixture 87 is explained in the README: no saving crosses uses; its keys are whole-yen printing (OBS-2.1-1). Before the consolidation with `main` they were also co-attributed to D1 by shape; with #112's evidence-based attribution they are OBS-2.1-1 only.

| Fixture | Receipt | Rule | Split | Uses | 1.6 | Now | Now registered as |
|---|---|---|---|---|---|---|---|
| 39 | CHF | buy 2, 10% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 87 | JPY | buy 3, 25% off the cheapest | discounted portions | 2 | accepted | accepted | D1 ×6, OBS-2.1-1 ×6 |
| 98 | USD | buy 2, 25% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 124 | GBP | buy 3, 33.33% off the 2 cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 132 | GBP | buy 2, 50% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 139 | GBP | buy 2, 33.33% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 312 | GBP | buy 3, 50% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 353 | EUR | buy 2, 25% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 425 | GBP | buy 3, 25% off the 2 cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 484 | USD | buy 2, 33.33% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 586 | EUR | buy 3, 50% off the 2 cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 616 | GBP | buy 2, 33.33% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 718 | GBP | buy 3, 25% off the 2 cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 738 | EUR | buy 2, 25% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 801 | GBP | buy 2, 33.33% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 827 | USD | buy 3, 10% off the 2 cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
| 836 | GBP | buy 3, 33.33% off the cheapest | follow item shares | 2 | accepted | refused | D1 ×1 |
