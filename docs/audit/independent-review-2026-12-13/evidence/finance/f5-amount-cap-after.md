# OPUS-01 / F5 · Honest amount entry at the cap (package 1.5, interim)

Reproduction: `evidence/finance/f5-amount-trace.mts` (types `1500000` into a VND amount field, one keystroke at a time).

## Units and the actual limit

Every stored amount is in hundredths of a currency unit, including whole-unit currencies (VND, JPY, KRW, ISK, CLP), which
are stored as whole multiples of 100. The one limit is `100000000` hundredths = **1,000,000 whole units**, so for VND it is
**₫1,000,000**, for GBP £1,000,000.00. The limit is unchanged by this package. It now has a single TypeScript definition,
`MAX_AMOUNT_HUNDREDTHS` in `lib/amount-text.ts` (`MAX_AMOUNT` in `lib/model.ts` is that value). The files that cannot import it
(`lib/adjustments.ts`, `lib/offer-rules.ts`, `app/mcp/route.ts`, `public/offline-capture.js`, `components/trip-details.tsx`,
`components/receipt-scan-review.tsx`) are pinned to it by `tests/amount-limit.test.ts`, which fails if any copy drifts.

## Root cause

`Amount` (`components/trip-app.tsx`) ran every keystroke through `parseAmountText`, which returned `null` both for text that is not a
number and for a number above the limit. On `null` the handler returned without updating the field, so **the digit that crossed the
limit was dropped** and the earlier valid prefix remained as the stored amount:

```
BEFORE (main @ 8fe2bd3)
typed 150000   -> field shows "150000"   stored amount 15000000 hundredths
typed 1500000  -> field shows "150000"   stored amount 15000000 hundredths     <- last digit silently discarded
after blur     -> field shows "150000.00" (₫150,000)                           <- ten times smaller than intended

AFTER
typed 1500000  -> field shows "1500000"  (marked invalid, limit named, Save disabled, footer total "Incomplete")
```

The same collapse of "unreadable" and "too large" appeared in the other entry points:

| Entry point | Before | After |
| --- | --- | --- |
| Expense `Amount` (quick form, item line, tax, tip, discount, bank charge) | last digit dropped silently | text kept, field invalid, limit named, Save disabled, submit refused |
| Payment editor | `maxLength=16` cut long pastes; over-limit gave the schema's generic range error | text kept, limit named, Review disabled, submit refused |
| Offline capture | generic "Enter a positive amount and choose who shares it." | specific message with the currency's maximum, button disabled, submit refused, nothing queued |
| Discount / charge editor | over-limit keystrokes silently ignored | text kept, limit named, Apply disabled |
| Receipt printed subtotal/total | over-limit text silently became "unreadable" | message says it is not used as the printed total |
| Trip budget | generic "Enter the budget as an amount…" | limit named |
| Suggested transfer above the limit | **"Record paid" opened a payment editor with an over-limit amount** that could not be saved | button disabled, reason shown beside the transfer |

## What changed

* `lib/amount-text.ts`: `amountTextProblem` returns `limit` or `format`. The limit comparison is exact (BigInt on the typed digits), so a
  400-digit paste cannot overflow into a smaller number. `parseAmountText` keeps its contract.
* `lib/amount-limit.ts`: the one wording, written in the field's currency (`₫1,000,000`, `£1,000,000.00`).
* `Amount` keeps the typed text, sets `aria-invalid`/`aria-describedby`, shows the message, and reports to the editor. The editor adds a
  save blocker, disables Save, and `submitExpense` refuses with the same blockers (Enter in any field reaches it). Because the stored value
  is still the earlier valid one, the footer total, share summary and conversion line read "Incomplete" rather than showing that stale figure.
* Settlement suggestions (`trip-app.tsx`, `bill-view.tsx`, `trip-summary.tsx`): a transfer above the limit is shown in full, its button is
  disabled and a note says it cannot yet be recorded as a single payment. `openPayment` refuses the same case. No amount is reduced, split
  or recorded as a partial payment (package 2.4).
* `public/offline-capture.js` and `offline.html`: the same message, `aria-invalid`, disabled button, refusal in the submit handler.
  `public/sw.js`'s cache name changes so installed copies fetch the new offline page.

## Before and after

`tests/receipt-amount-input.test.ts` previously asserted that, after over-limit input, `value`, `text` and `changes` were unchanged
(`assert.equal(amount.text, '12.00')`), which pinned the silent discard. It now requires the typed text, the invalid state, the message
naming the maximum, no `onChange`, and no reversion on blur.

Run against the original `Amount` (message helper copied in so the file loads), 6 tests fail:

```
not ok 4 - an amount above the limit keeps the typed text, is marked invalid and names the limit in its currency
not ok 5 - the limit is exact: the maximum is accepted and one hundredth above it is not
not ok 6 - large pasted values are kept whole and never wrap to a smaller amount
not ok 7 - correcting an over-limit entry restores a normal field and sends only the corrected amount
not ok 8 - editing a valid amount into an invalid one keeps what was typed rather than the stored value
not ok 9 - whole-unit and two-decimal currencies share one limit of 1,000,000 whole units
# pass 8   # fail 6
```

After the change all 14 pass. `tests/amount-limit.test.ts` (6 tests) and `tests/browser/amount-limit.spec.ts` (7 tests) are new.

The browser spec asserts the **requests**, not only the input: an over-limit expense, an over-limit payment and an over-limit
offline entry produce no ledger POST and an empty offline queue; the corrected amounts POST exactly `15000000`, `12000000` and
`100000000`; the pre-existing expense is byte-identical in the posted ledger.

## Acceptance cases

| Case | Result |
| --- | --- |
| VND `1500000` | text stays, field invalid, "…most TripTab can record in one amount is ₫1,000,000…", Save disabled, no write; correcting to `150000` re-enables Save and posts 15,000,000 hundredths |
| Exactly ₫1,000,000 / ₫1,000,001 | accepted, posted as 100,000,000 / refused |
| 60-digit paste | kept whole, refused |
| Editing a saved expense to `2500000` | refused; the stored amount is not re-saved |
| Payment `1500000` | message under the field, Review disabled, Enter does nothing, no write |
| Offline `1500000` | specific message (not "positive amount"), button disabled, forced submit refused, queue length 0 after reload |
| Synthetic VND trip: three ₫800,000 expenses | Ana → Binh ₫1,200,000 shown in full, "Record paid" disabled, explanation shown, no write |

(A single expense cannot exceed the limit, so a suggested repayment above it only arises from several expenses accumulating.)

Screenshots at a 360 px viewport (`f5-amount-cap-screenshots/`): `vnd-invalid-amount-chromium.png`, `vnd-invalid-payment-chromium.png`,
`vnd-settlement-over-limit-chromium.png`, `offline-over-limit-chromium.png`.

## Historical compatibility

* No stored value, schema, calculation, rounding rule, currency precision or allocation changes. No migration and no financial-format version change.
  The limit is the same number everywhere. Existing amounts are not rewritten, and the browser spec asserts an untouched expense is unchanged in the posted ledger.
* **Amounts that were truncated before this change cannot be found.** The dropped digit was never stored, and a stored `150000` is indistinguishable from a
  deliberate `150000`. Owners of trips in whole-unit currencies (VND, JPY, KRW, ISK, CLP) should check large historical entries, especially ones near or
  above 1,000,000 units, against receipts. Release notes should say so.
* A stored settlement balance above the limit still exists exactly as before; it is now explained instead of offering an unrecordable payment.

## Remaining limitations

* The over-limit text is a draft of the field only. It is not stored, so closing the editor, or restoring a local draft, shows the last valid amount, never the
  over-limit one. Nothing invalid can be saved or queued, but the typed text is not recoverable after the editor closes.
* A ₫1,200,000 debt still cannot be recorded in one payment. Splitting is package 2.4. The limits themselves are unchanged and are not raised here.
* WebKit could not be installed in the authoring sandbox (its download hosts are not allowed), so the WebKit run is the CI browser job.
