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

* Over-limit text is recovered only by the two local, per-browser recovery stores that already exist (a new manual expense, and edits to a saved manual
  expense). Receipt drafts live in the ledger on the server, which must never hold invalid text, so for them the protection is the discard confirmation
  and the browser's leave-page warning, not recovery. Broader recovery is package 4.1 and is not started here.
* A ₫1,200,000 debt still cannot be recorded in one payment. Splitting is package 2.4. The limits themselves are unchanged and are not raised here.
* WebKit could not be installed in the authoring sandbox (its download hosts are not allowed), so the WebKit run is the CI browser job.

## Review correction: invalid text across editor transitions (reviewed head 7046b31)

The first version kept over-limit text inside the field. Switching between the quick form and By item unmounts the field, so the text was lost and the
earlier valid amount (₫150,000) was shown and could be saved. Recovery and the discard prompt knew only the valid number.

Reproduced on 7046b31 (`f5-lifecycle-before-7046b31.txt`): after typing `1500000`, By item showed `150000.00`, Use one amount showed `150000.00`, a reload
and Resume showed `150000.00` (and `250000.00` for a saved expense), and closing the editor asked nothing.

Correction (no limit, calculation, stored value or format change):

* The text is held at editor level (`AmountDrafts` in `components/trip-app.tsx`), keyed by field: `item:<id>`, `tax`, `tip`, `discount`, `bank`.
  The quick amount and item 1 share the key, so By item and Use one amount keep it. Save is blocked from the held text, not from whether a field is mounted, and the
  blocker focuses the field. The tip/tax/discount section opens if one of those holds text. A draft with no field left to correct it (a removed item, an unchecked bank charge) does not block.
* It counts as unsaved work: closing asks "Discard unsaved changes?", and leaving the page raises the browser warning. Discarding clears it.
* A change made elsewhere to the stored amount (a merge, a scan) replaces the text; remounting with held text does not.
* Recovery: the two existing local stores (`lib/unsaved-entry.ts`) gain an optional `amountDrafts` string map beside the entry, never inside it, so Resume shows
  the text and still blocks Save. It is bounded (at most 210 fields, 120-character keys, 400-character values), covering every field an editor can hold. Longer text is kept cut to 400 characters, so the field stays unresolved rather than being dropped; only non-text values and absurd keys are ignored. The ledger, the offline queue
  and every payload are unchanged; the browser spec asserts no posted ledger contains the typed amount.

Tests: `tests/browser/amount-limit-lifecycle.spec.ts` (8 tests: By item, Use one amount, refresh and Resume for a new and a saved expense, correction,
Keep editing then explicit discard, message after a switch, tax text across switches) and a recovery-store unit test in `tests/amount-limit.test.ts`.

## Second review correction (reviewed head 5a62415)

Reproduced on 5a62415 (`f5-lifecycle-before-5a62415.txt`; 7 new tests fail, the earlier 8 pass) and corrected:

1. **Recovery dropped unresolved amounts.** (a) The new-entry store wrote after a 400 ms delay, so an immediate refresh recovered only the earlier number; it now writes at once while any amount is unresolved.
   (b) Text over 400 characters, keys over 60 characters (a 56-character item ID) and more than 40 fields were silently omitted; the bounds now cover every possible field and long text is cut rather than dropped.
   (c) If unresolved amounts cannot be stored (quota, size), the older stored copy, which holds the earlier valid number, is removed instead of being left to be recovered in their place.
2. **Conflict resolution bypassed the gate.** "Save as a new expense" gives the entry a new ID, which disconnected it from the held text. The held text now moves with the new ID. A newer value from another traveller (merge, scan) no longer replaces unresolved input.
3. **Receipt attachment erased unresolved input.** An entry holding an unresolved amount is no longer classified as a blank manual expense, so attaching a receipt keeps the item, the blocker and the leave-page warning.
4. **A bare decimal point cleared the blocker.** Replacing over-limit text with `.` now keeps the field unresolved (with its own message), on blur as well; only a complete amount, or deliberately emptying the field, resolves it.

Also: removing the bank charge (unchecking it or changing currency) now ends its unresolved text, so re-adding it starts clean.
Tests: `tests/browser/amount-limit-lifecycle.spec.ts` tests 8 to 14, and the recovery-store unit tests for bounds and failed writes.
