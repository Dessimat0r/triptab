# F6 · Whole bill before and after (package 1.3)

Reproduction: `evidence/finance/f6-absent-whole-bill.mts` (Cara left 2 Aug; £90 dinner on 5 Aug).

## Before (main at 22a8814)

```
default item participants on 5 Aug: [ 'ana', 'ben' ]
item default (no whole-bill split) | accepted; shares (pence) {"ana":4500,"ben":4500,"cara":0}
after pressing Whole bill (all members) | percentages {"ana":33.34,"ben":33.33,"cara":33.33} | accepted; shares (pence) {"ana":3000,"ben":3000,"cara":3000}
```

The editor's "Whole bill" button seeded `equalPercentages(trip.members.map(m => m.id))`: every member, present or not.
Cara was charged £30 for a dinner she did not attend.

## After

The button seeds `wholeBillParticipantIds(trip, knownPurchaseDate(entry))` (`lib/default-split.ts`):

| Case | Selection | Saved shares (pence) |
| --- | --- | --- |
| Cara left 2 Aug, dinner 5 Aug, Whole bill | Alice, Bob | 4500 / 4500 / 0 |
| Same, Cara ticked deliberately | Alice, Bob, Cara | 3000 / 3000 / 3000 |
| Nobody present on the date | nobody; editor asks who shared the bill | cannot save until someone is chosen |

Asserted on the saved ledger (`expenseShares` of the stored expense) by `tests/whole-bill-presence.test.ts` and
`tests/browser/whole-bill-presence.spec.ts`, not on checkbox state.
