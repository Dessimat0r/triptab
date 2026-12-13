# New findings (not in Astra's register)

Commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`. Each finding was reproduced on an isolated local Worker with synthetic accounts, unless it is marked **TH** (theoretical: mechanism confirmed in code, harm not demonstrated).

**How this list was built.** The four delegated specialists (security, offline, receipts, UX) proposed 19 candidate findings. The lead reviewer's own testing added three (OPUS-01 to OPUS-03), and every candidate's key claim was re-checked in code. Candidates were then folded:

* into an existing Astra ID where the behaviour belongs there. OFF-NEW-1 went to O5 and U11. RCPT-NEW-2 went to R01.
* into one finding per root cause where several candidates share a fix. SEC-NEW-1 and SEC-NEW-2 became OPUS-05. SEC-NEW-4 and SEC-NEW-5 became OPUS-07. OFF-NEW-2 and OFF-NEW-4 became OPUS-08. OFF-NEW-3 and OFF-NEW-5 became OPUS-09. UX-NEW-4 and RCPT-NEW-4 became OPUS-12.
* out of the count where they were minor and partly unverified. UX-NEW-5 is listed only in [UX_SECOND_PASS.md](UX_SECOND_PASS.md).

The specialists' original IDs are kept in brackets so their reports in `evidence/<area>/REPORT.md` can be traced.

**Not counted as new.** The built Worker trusts client-supplied `oai-authenticated-user-*` identity headers (security specialist SEC-NEW-6). The repository's own earlier audit already records this as **F-05, "P1 until verified"** (`docs/audit/TRIPTAB_AUDIT.md:169`, `docs/audit/SECOND_PASS_REVIEW.md:130-141`), and `docs/operations.md:197` lists the gateway confirmation as an outstanding step. It is still open. Astra's register mentions it only as a control note. It is carried into the release gate as **an unrated verification item**:

* it is **P0** if inbound headers reach the Worker unmodified, or the Worker is reachable through any route that bypasses the gateway;
* it is informational if the platform strips them.

No production probing was done or authorised.

**Revised on 13 December 2026** after a maintainer review on PR #102. OPUS-06 and OPUS-07 are reconciled to P1, and OPUS-08 to P2. The first-version rating is shown alongside each.

## Index

| ID | Sev. | Root cause | Title | Specialist ID |
|---|---|---|---|---|
| OPUS-01 | **P1** | A · Currency scale | The 1,000,000-unit cap refuses or silently truncates ordinary amounts in low-value currencies | (lead) |
| OPUS-02 | P2 | A · Currency scale | CSV import into a whole-unit currency creates fractional debts that can never be recorded | (lead) |
| OPUS-04 | P3 | A · Currency scale | Whole-unit currencies are displayed and edited with two decimals | UX-NEW-3 |
| OPUS-03 | P3 | B · Import/export symmetry | A CSV round trip adds an apostrophe to names and notes | (lead) |
| OPUS-05 | P2 | C · Unbounded validation cost | One request can drive a local Worker process to about 0.8 GB | SEC-NEW-1, SEC-NEW-2 |
| OPUS-06 | **P1** (was P2) | D · Payment destinations without an owner | Any member can set or replace the payment details of travellers without an account, and a joiner inherits them | SEC-NEW-3 |
| OPUS-07 | **P1** (was P3) | E · Invitation binding | A used invitation still reveals trip data after leaving; an unverified account can claim an address-restricted invitation | SEC-NEW-4, SEC-NEW-5 |
| OPUS-08 | P2 (was P3) | F · Binary write outcomes | A save whose response is lost is reported as failed ("Failed to fetch", "hasn't been saved"); offline sync re-uploads and orphans photos | OFF-NEW-2, OFF-NEW-4 |
| OPUS-09 | P3 | G · Device data lifecycle | The offline queue is in best-effort storage (TH), and sign-out leaves drafts and queued entries on the device | OFF-NEW-3, OFF-NEW-5 |
| OPUS-10 | P3 | H · Receipt reconciliation | A tip added on top of printed service blocks saving and suggests a discount | RCPT-NEW-1 |
| OPUS-11 | P3 | H · Receipt reconciliation | AI-applied offer scopes are posted as "matched" with no point to confirm (TH) | RCPT-NEW-3 |
| OPUS-12 | P2 | I · Itemised allocation controls | No bulk people selection, and collapsed lines never say who shares them | UX-NEW-4, RCPT-NEW-4 |
| OPUS-13 | P2 | J · Responsive navigation | Section navigation scrolls away on landscape phones and desktop | UX-NEW-1 |
| OPUS-14 | P3 | K · Status semantics | "Paid" on every row and a green "Still to settle" card suggest money is settled | UX-NEW-2 |

**Totals: 14 new findings.** First version: 1 P1, 5 P2, 8 P3. Reconciled: 3 P1, 5 P2, 6 P3. Two are theoretical (OPUS-09 durability, OPUS-11).

## Severity scale

This scale is used throughout this review.

* **P0**: stop the release. Systemic, silent loss or corruption of money or data, or a cross-account security breach.
* **P1**: release blocker. Any of:
  * money allocated contrary to an explicit instruction in a plausible workflow, by more than rounding and without a clear signal;
  * a core workflow blocked for a supported configuration with no reasonable workaround;
  * loss of data the app has told the person is saved (including "saved on this device") through an ordinary action or a plausible mis-tap;
  * a security or privacy issue reachable by a normal user.
* **P2**: fix before broad rollout. Any of:
  * bounded money effects, or ones that are visible and correctable;
  * narrow paths;
  * loss of unsaved form input that the person can see has gone;
  * significant friction with workarounds;
  * accessibility failures with real impact against the AA target.
* **P3**: polish, hardening, documentation, or low-impact conformance gaps.

"Theoretical" (TH) findings are rated by consequence × demonstrated likelihood. Each states what evidence would raise or lower it.

## Root cause A: currency scale is modelled only inside the allocation engine

The allocation engine knows that yen, won and đồng have no minor unit (`currencyQuantum`). The limits, the import parser and the formatters do not: they treat every currency as having two decimals and the same 1,000,000-unit range. Astra's F5 is one symptom.

### OPUS-01 · P1 · The 1,000,000-unit cap refuses or silently truncates ordinary amounts in low-value currencies

*Groups with Astra F5, which is the same root cause seen only at settlement.*

**Observed (end to end, local Worker).**

| Attempt | Result |
|---|---|
| VND holiday, one 1,500,000 đồng group dinner (about £45) | HTTP 400 `items → 1 → amount: Number must be less than or equal to 100000000` |
| GBP holiday, one Rp 2,000,000 receipt (about £96) | HTTP 400, same message |
| Generated EUR receipts (€1–€200) in a VND holiday | 248 of 450 refused: "Converted amount is out of range (maximum 1,000,000 settlement currency units)" |
| Suggested 1,200,000 đồng repayment (Astra F5) | HTTP 400 |

Evidence: [e2e-counterexamples.log](evidence/finance/e2e-counterexamples.log), [oracle-summary.log](evidence/finance/oracle-summary.log), [probe-caps.mts](evidence/scripts/probe-caps.mts).

**Observed in the browser: the web editor truncates the amount without telling the person why.** Chromium at 390×844 on the local Worker, VND holiday:

1. Type `1500000` into Amount for a ₫1,500,000 group dinner.
2. The field shows **`150000`**: the seventh keystroke is rejected.
3. A validation hint says "Use digits with one decimal point or comma, such as 12.50 or 12,50." That is the wrong reason; the real one is the cap.
4. The footer shows **Total ₫150,000**, and Save expense stays enabled.
5. Save stores **₫150,000**, one tenth of the bill. There is no error.

Screenshots: [before save](evidence/finance/screens/opus01-vnd-dinner-before-save.png), [after save](evidence/finance/screens/opus01-vnd-dinner-after-save.png). Log: [ui-opus01-vnd-cap.log](evidence/finance/ui-opus01-vnd-cap.log).

The rejection comes from `parseAmountText` (`lib/amount-text.ts`), which returns "rejected" above 100,000,000 hundredths. The editor's input then keeps the previous text and reports that generic message (`components/trip-app.tsx:216-223`). Whether iOS Safari displays the hint at all is unverified.

The offline capture page handles the same cap differently: it refuses on submit, but its message ("Enter a positive amount and choose who shares it", `public/offline-capture.js:167-172`) is also wrong for this case. This was established by code reading only.

**Cause.** `MAX_AMOUNT = 100000000` hundredths (`lib/model.ts:85`) is the same number of major units in every currency. The editor's amount parser hard-codes the same limit (`lib/amount-text.ts`). It is reused for:

* item amounts, converted totals, bank charges and payments (`lib/model.ts`);
* budgets (`cents.positive()`);
* adjustment amounts (`lib/adjustments.ts:22`);
* offer-rule money (`lib/offer-rules.ts:3`);
* recovery storage (`lib/unsaved-entry.ts`).

1,000,000 units is roughly £30 in VND, £48 in IDR, £190 in COP, £540 in KRW, £600 in ARS and £800 in CLP. These are approximate rates, for scale only. All of these currencies are offered.

**Impact.**

* In the web editor, the likeliest outcome is a **silently under-recorded expense**. The person types the real amount, a digit is dropped, the hint blames the formatting, and Save records a tenth of the bill.
* A VND or IDR holiday cannot record a hotel night or a group dinner correctly. A GBP holiday cannot record a Bali villa receipt in rupiah.
* The only work-around is to split one real receipt into several fake ones. That falsifies the record and breaks receipt reconciliation.

**Recommendation.** One safe-integer analysis covering every writer. For example, 10¹² hundredths keeps 1,000 maximal amounts per trip below 2⁵³; allocation and conversion already use `BigInt`. Apply it to every schema above, MCP tool schemas, import parsers and UI inputs in one change, with a per-currency boundary test for entry, conversion, payment and import. Until then, warn in the currency picker for the affected currencies.

**Historical compatibility.** Raising a limit changes no stored amount. Rollback is safe as long as no stored amount exceeds the old cap. Keep the money-format fence so that older clients cannot write after the cap is raised.

### OPUS-02 · P2 · CSV import into a JPY, KRW, VND, ISK or CLP holiday creates fractional-unit debts that can never be recorded

**Observed (end to end and in the browser).**

* Importing the generic "Paid by / Shared by" CSV `Ramen,1000,JPY,Aki,Aki;Ben;Cho` and `Taxi,2000,JPY,Ben,Aki;Ben;Cho` (whole yen only) gives balances of "Aki owes JP¥0.01" and "Cho pays Ben JP¥999.99", with disabled "Record paid" buttons ([screenshot](evidence/finance/screens/opus02-jpy-import-balances.png)).
* With `1000.50` yen in the file, the import is also accepted.
* Recording either suggested transfer is refused ("JPY payments must be whole currency units"). Paying whole yen leaves residuals of ¥0.16 and ¥0.17 that are again unrecordable ([log](evidence/finance/e2e-counterexamples.log)).
* The balances screen explains this as "historical amounts", but the amounts were created by the import moments earlier.

**Cause.** In `lib/import-ledger.ts`:

* The generic path divides in hundredths (`Math.floor(amount / ids.length)` plus a remainder) regardless of currency.
* `hundredths()` accepts two decimals for every currency.
* `exactExpense` stamps the legacy `receipt-total` rule, which skips the whole-unit checks applied to every new web entry (`nativeMinorRule` in `expenseTotal`).
* The import route writes with `preserveCalculationRules: true`.

Astra's validation table states that a fractional JPY total is "rejected". That holds for web entry only.

**Impact.** Trivial money (under one unit per person per row), but an imported holiday in these currencies can never reach "settled", and the suggested transfers cannot be recorded as shown.

**Recommendation.**

* Parse amounts by currency precision: refuse decimals in whole-unit currencies, or round them with an explicit preview.
* Allocate CSV splits in settlement units.
* Stamp imported zero-decimal entries with `native-settlement-v2`.
* Keep `receipt-total` for TripTab's own CSV round trip, where the exported shares are already whole units.
* Add one import test per whole-unit currency.

**Historical compatibility.** Holidays already imported keep their rule. The reconciliation report proposed in [FINANCIAL_CROSSCHECK.md §7](FINANCIAL_CROSSCHECK.md#7-historical-integrity-and-safe-correction) should list them, and an authorised "review calculation" action can restamp each entry.

### OPUS-04 · P3 · Whole-unit currencies are displayed and edited with two decimals [UX-NEW-3]

**Observed.**
* In a JPY-settled holiday the "average per traveller" card reads "JP¥278,407.83". `components/trip-app.tsx:3340` rounds hundredths, not whole yen.
* The payment editor has its own formatter, fixed to two decimals and `en-GB` (`components/payment-editor.tsx:64`), and seeds amounts with `toFixed(2)` (`:40`).
* The expense editor's amount placeholder is "0.00" in a VND holiday ([screenshot](evidence/finance/screens/opus01-vnd-dinner-after-save.png)).

The JPY payment editor was not opened in the UI.

**Impact.** Confusing, not wrong: stored amounts are whole units. Together with OPUS-02, it makes whole-unit holidays look as though they carry sub-unit debts.

**Recommendation.** One formatter, `formatMoney(amount, currency, locale)`, used everywhere, including the payment editor and the stat cards. Derive placeholders and decimal input from `currencyQuantum`. This shares its fix with U7.

**Historical compatibility.** Display only.


## Root cause B: import is not the exact inverse of export

### OPUS-03 · P3 · A CSV round trip permanently adds an apostrophe to names and notes that start with `=`, `+`, `-` or `@`

**Observed.** A 200-entry holiday exported as TripTab CSV and re-imported keeps every balance exactly (0 hundredths difference), but:

* traveller "=Dee" becomes "'=Dee";
* payment note "=SUM(A1)" becomes "'=SUM(A1)".

JSON round trips are exact ([log](evidence/finance/roundtrip.log)).

**Cause.** The export's spreadsheet-formula protection (`csvCell` in `app/api/export/route.ts`) prefixes an apostrophe, and the TripTab CSV importer does not remove it. A note such as "+£5 for drinks" would be altered after a round trip.

**Recommendation.** When importing TripTab's own CSV format, strip exactly one leading apostrophe before `=`, `+`, `-` or `@`, and test the round trip.

## Root cause C: request validation does work proportional to the attacker's input

### OPUS-05 · P2 · One request can drive a Worker isolate to about 0.8 GB [SEC-NEW-1, SEC-NEW-2]

This is the runtime-applicable part of Astra's C05.

**Observed** (security specialist; local built Worker and plain Node; `evidence/security/REPORT.md` §3, logs `zod-*.log` and `mcp-and-headers.log`).

* **Authenticated route.** One 1,999,999-byte `POST /api/ledger` from a synthetic account, with a `trips` array far beyond its 200-element maximum:
  * returned 400 after **1.77 s**;
  * raised the local Worker process's peak memory from **105 MB to 828 MB**. That is a local high-water mark, not a Cloudflare measurement.
  
  In Node with a 128 MB heap, each of the four 2 MB shapes tested aborted with "heap exhausted".
* **Unauthenticated route.** `POST /mcp` with a 60 MiB body returned 413 only after reading it all, adding 141 MB to peak memory.

**Cause** (re-checked in code by the lead reviewer).
1. zod 3.25.76 records `too_big` for an over-long array but still parses every element (GHSA-mrhx-c7xc-m3w5). A two-byte `0,` costs one issue, so the 2 MB body bound does not bound the work.
2. `failure()` reads `e.message` for every error (`lib/store.ts:888`). For a `ZodError` that is `JSON.stringify` of every issue, which roughly doubles the memory.
3. `app/mcp/route.ts:535-536` calls `request.text()` before its 1.5 MB size check. Other routes use the streaming `readBoundedBody`.

**Impact (hypothesis for production).** On Cloudflare's 128 MB isolate limit, one such request would very likely fail its isolate, and other requests in flight on it. Repeating it degrades availability. Nothing is written. Registration is open, so "authenticated" is no real barrier.

**Recommendation (in order).**
1. Reject over-long arrays with an early exit, by walking the parsed JSON against the schema maxima before zod runs.
2. In `failure()`, build the message from `issues[0]` and never touch `ZodError.message`.
3. Bound `/mcp` with `Content-Length` and `readBoundedBody`.
4. Migrate to zod ≥ 4.6.6 behind schema regression tests.

Acceptance: each shape returns 400 in under 50 ms with under 20 MB of heap growth.

*Disclosure note:* the payload generators for this finding are withheld from the public branch. See the evidence README.

## Root cause D: payment destinations of travellers without an account have no owner

### OPUS-06 · P1 (reconciled; first version P2) · Any member can set or replace the payment details of travellers without an account, and a joiner inherits them [SEC-NEW-3]

**Reconciled to P1 (PR #102 review).** The harm is direct financial loss through an ordinary member's action. The inherited details are then shown as the joiner's own and locked, which makes the redirection look trustworthy.

*Groups with Astra C01, the accidental form of the same risk.*

**Observed** (security specialist, E2E; `evidence/security/logs/pay-variants.log` and `authz-matrix.log`).
* Member Mallory replaced unlinked creditor Carol's Monzo and Revolut handles with her own, and set the bank text to "NEW ACCOUNT - Carol asked us to use this one…". The save returned 200, and the payer's client received the new details.
* The same worked for a retired traveller, and for a member **who had left**: `leaveTrip` keeps the leaver's payment details but drops the link that protected them (`lib/trip-lifecycle.ts:182-185`).
* When Carol later joined, she **inherited Mallory's destination**. Acceptance spreads the existing traveller (`app/api/invite/route.ts:318-324`). The destination was then locked and shown as Carol's own ("Only Carol can change these"), and Carol was never asked to review it.
* Payers see only "Mallory updated a traveller". Settle up shows provider names without handles or "set by". Shared history does record the before and after values.
* Bank text and names accept right-to-left override and zero-width characters.

**Cause.**
* `canEditPaymentDetails` lets anyone edit an unlinked traveller (`components/payment-details.tsx:16`). This is documented as a design choice.
* The server checks authorship only for linked members (`lib/store.ts:652-661`).

**Impact.** One dishonest member can redirect money owed to a traveller who has not joined, or who has left. Bank transfers are hard to reverse. Likelihood is limited by needing an insider, and the change is in history.

**Recommendation.**
* Show the handle and "set by {name}, {date}" next to every destination and in Settle up.
* Notify the payers affected when a destination changes.
* Keep a departed member's details protected.
* Ask a joiner to confirm or clear inherited details.
* Reject bidirectional and zero-width control characters.
* Owner decision: should non-owners be able to edit unlinked travellers' details at all?

**Historical compatibility.** No money changes. Existing destinations stay, with provenance derived from history.

## Root cause E: invitation tokens are bound weakly

### OPUS-07 · P1 (reconciled; first version P3) · A used invitation still reveals trip data after leaving, and an unverified account can claim an address-restricted invitation [SEC-NEW-4, SEC-NEW-5]

**Reconciled to P1 (PR #102 review).** A former member keeps live financial preview access through their own used invitation, using only a link they already have. That alone justifies P1, independently of the restricted-email part (item 2), which needs a leaked link.

**Observed** (security specialist, E2E; `evidence/security/logs/authz-matrix.log`).
1. After Rae left a trip, every route was denied **except** `GET /api/invite?token=<her used token>`. That still returned the trip name, her traveller's live financial preview and the history snapshot. The cause is an early return for `used_by === profile.id` before the expiry check (`app/api/invite/route.ts:62-66`). This contradicts `docs/operations.md:54`.
2. An address-restricted invitation was accepted by an account that registered that address **without verifying it** (`app/api/invite/route.ts:69-70`). It needs the link to leak. The account would then take the traveller slot, including any inherited payment details (OPUS-06).

**Recommendation.**
* Return 404 or 410 for a used token unless the caller is a current member, and apply expiry to used tokens.
* Require `email_verified_at` for address-restricted acceptance. The flow already exists.

## Root cause F: write outcomes are reported as binary when the network makes them uncertain

### OPUS-08 · P2 (reconciled; first version P3) · A save whose response is lost is reported as failed, and offline sync re-uploads and orphans photos [OFF-NEW-2, OFF-NEW-4]

**Reconciled to P2 (PR #102 review).** A lost acknowledgement can leave a corrected entry stranded in the offline queue indefinitely. No duplicate ledger posting was demonstrated.

**Observed** (offline specialist, browser, with a simulated lost response after a real commit; `evidence/offline/lost-response.log` and `replay.log`).

**What works.** No path created a duplicate expense or payment. The 409/rebase path, the duplicate warnings and id-idempotent offline replay all held.

**What goes wrong.**
* The raw browser text **"Failed to fetch"** is shown.
* The close prompt then says the expense "hasn't been saved" when it was.
* Retrying a committed payment edit asks the person to replace a "changed" payment that is identical to their own.
* An offline correction to an entry the server already saved is refused on every sync, and stays stranded.
* Sync uploads the photo before checking that the trip accepts the entry. After a lost upload response it uploads the photo again, and Discard leaves the uploaded image on the server. Orphans are purged after 24 h but count towards the per-user and per-trip caps until then.

**Recommendation.**
* Treat a network error as "outcome unknown". Re-read, then report "Saved" or "Not saved".
* Skip the compare dialog when the values are equal.
* Offer "apply my correction as an edit".
* Check the trip before uploading, and delete the image on Discard.

## Root cause G: device-held money data has no managed lifecycle

### OPUS-09 · P3 · The offline queue sits in best-effort storage (TH), and sign-out leaves drafts and queued entries on the device [OFF-NEW-3, OFF-NEW-5]

**Observed.**
* `navigator.storage.persisted()` is false, and the code never calls `navigator.storage.persist()`. Confirmed by the lead reviewer with a repository-wide search.
* The queue holds up to 50 entries and 50 MB of photos, and is the only copy until sync. No sentinel would reveal a silent eviction.
* Browser-verified: after an explicit sign-out, the account's unsaved new-expense draft (`triptab:unsaved-entry:v1:<account>:<trip>`) remains in `localStorage`, and queued entries stay by design (`components/account-panel.tsx:320-323`).
* No cross-account restore or sync was possible: rows are bound to the account, and the server refuses a mismatch.

**Severity.** P3 is the theoretical rating for durability. It rises to P1 if physical-device testing shows queued entries being evicted (device checklist item 3). The shared-device hygiene part is P3.

**Recommendation.**
* Request persistent storage when capture is enabled.
* Show "Saved on this device only (N pending)" next to Save.
* Keep a pending-count sentinel, so that a loss can be explained.
* On explicit sign-out, purge drafts and ask what to do with queued entries.

## Root cause H: receipt reconciliation checks totals, not what the person meant

### OPUS-10 · P3 · A tip added on top of printed service blocks saving and points the wrong way [RCPT-NEW-1]

**Observed** at model level (receipt specialist; `evidence/receipt/logs/model-tip.txt`; browser rendering unverified).
* The printed service was read into the tip field, and the person added their own £2 tip to that field (375 → 575).
* A reconciled bill turns into a hard mismatch.
* The suggested fix is "Add or correct a discount", prefilled with +£2.00, which is the wrong direction.

**Cause.**
* `lib/receipt-scan.ts:158-169` treats a tip as separate only when no source line is mapped to tip.
* `components/receipt-scan-review.tsx:139` always offers a discount for a positive difference.

**Recommendation.**
* Keep a person-entered tip separate (`fieldSources.tip === 'user'`).
* Offer "Add a charge or tip" for a positive difference.
* Keep the block.

### OPUS-11 · P3 (TH) · AI-applied offer scopes are posted as "matched" with no point to confirm [RCPT-NEW-3]

**Observed** with simulated provider output (`evidence/receipt/logs/model-matrix.txt`). Two cases were reported as matched, with nothing to confirm:
* a BOGOF scoped over crisps, crisps and milk, giving £3.00 spread over 3 items;
* a coupon applied receipt-wide.

Where different people bought those items, part of the saving moves to the wrong buyer.

**Cause.** Reconciliation checks totals only. The scope of an applied AI offer is never shown for confirmation.

**Severity.** Theoretical: the rate of mis-scoped AI offers is unmeasurable without a provider key. It is listed because it bypasses the consent principle for exactly the money D1 concerns.

**Recommendation.** When an AI-proposed offer spans items with different buyers, list it once under "Confirm when saving" with its item scope. Add no new blocker.

## Root cause I: itemised allocation has no bulk or summary controls

### OPUS-12 · P2 · No bulk people selection, and collapsed lines never say who shares them [UX-NEW-4, RCPT-NEW-4]

**Observed** (UX and receipt specialists, browser; `evidence/ux/logs/journeys.log`, `evidence/receipt/logs/journeys.log`).
* Every new item starts with everyone selected, and people are toggled one at a time.
* Measured: 24 actions for 5 lines × 2 people with 3 travellers. Derived: 49 actions for 8 travellers.
* A 45-line receipt for 3 people took **95 actions**. The editor grows to **22 screens**, because opened lines stay open.
* Collapsed lines always say "Equal split", even when only one person shares them.

**Impact.** This is the core itemised workflow. The money is correct, but checking it on a long receipt costs one tap per line, and mistakes are easy to miss.

**Recommendation.** Add a one-tap "who" control on each collapsed row that also shows the names, plus "Only this person" and "Same people as the line above". This takes the 45-line case from 95 actions to about 35 and the 8-traveller case from 49 to 28, with no safeguard removed.

## Root cause J: navigation responds to width only

### OPUS-13 · P2 · Section navigation scrolls away on landscape phones and desktop [UX-NEW-1]

**Observed** (UX specialist, Chromium; `evidence/ux/shots/b-landscape-844x390-first-viewport-no-nav.png`).
* At 844×390 (landscape phone) the static tab bar sits at y = 458, below the viewport, so the first screen has no section navigation.
* On desktop, after scrolling a 47-expense list, reaching Balances means scrolling back to the top.

**Cause.** The fixed bottom bar applies only to portrait phone widths (`app/globals.css:453, 1034`).

**Recommendation.** Make the tab bar sticky, or use the bottom bar for coarse-pointer or short viewports.

## Root cause K: status wording and colour imply settlement

### OPUS-14 · P3 · "Paid" on every row and a green "Still to settle" card suggest that money is settled [UX-NEW-2]

**Observed.**
* Same-currency rows read "· Paid" (`components/trip-app.tsx:2559`). The slot really names the FX source.
* "Still to settle" uses the green success style while thousands are outstanding.

**Recommendation.** Write "Paid by X", or show the FX tag only when there is one. Give outstanding amounts neutral styling.

## Severity changes to existing IDs that amount to new information

These are recorded here because they change release decisions. Detail is in [ASTRA_FINDING_VALIDATION.md](ASTRA_FINDING_VALIDATION.md).

* **F4 is a P1, not a P2.**
  * In simulated equal-split trips, appending one unrelated traveller is refused in 73.3–99.5% of trips after five expenses and 95.3–100% after ten, 400 trials per cell ([table](evidence/finance/f4-late-joiner.log)), and in the browser the only offered action repeats the refusal ([screenshot](evidence/finance/screens/f4-add-traveller-refused.png)).
  * Editing the named expense in a separate save does not help.
  * Removing an accidentally added traveller who has no shares is blocked by the same guard.
* **D1 is broader than reported.** It is not limited to "give saving to discounted portions". Any custom multi-use offer with a set-price or fixed-amount benefit pools its savings across uses. For example, a plain "2 for £5" deal for two people splits £5.51/£4.49 instead of £5/£5 ([log](evidence/finance/promos-crosscheck.log)).
* **F6 stays P1, and the effect is now quantified.** A traveller who left on 2 August is charged a full third of a £90 dinner on 5 August (£30), once "Whole bill" is pressed. The server accepts it, and the split control shows no "left" marker ([log](evidence/finance/f6-absent-whole-bill.log)).
* **U1 is worse than shown.** A stale invitation panel displayed under one holiday created a **working invitation for a different holiday** ([UX report](evidence/ux/REPORT.md)). Three orphaned panels also polled the invitation list 20 times in 31 seconds of idle time.
* **R01's consequence is understated.** A known printed credit ("RETURN MILK −2.00") is stored as `resolved` **without being applied**, so Bob owes £3.50 instead of £2.50 ([receipt report](evidence/receipt/REPORT.md)). The severity still drops to P2, because the first viewport says "needs review" and printed-total mismatches still block.
* **C03 is understated.** The account-deletion event writes a **new** copy of the deleted person's email and bank details into shared history (`lib/account-security.ts:196`).
* **O5 covers more than payments** (offline specialist's OFF-NEW-1). After a session expiry, signing back in as the **same** account also discards open expense editors. The landing page then offers "Create your TripTab account" rather than "Sign in". That part joins U11.
* **O1 is P1, not P0.** See [ASTRA_FINDING_VALIDATION.md](ASTRA_FINDING_VALIDATION.md#1-is-p0-proportionate-for-o1-one-tap-on-discard-deletes-a-pending-offline-expense).
