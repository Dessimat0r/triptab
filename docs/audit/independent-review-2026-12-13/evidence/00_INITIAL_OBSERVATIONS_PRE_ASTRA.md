# Initial independent observations — recorded BEFORE reading Astra's findings

Recorded: 2026-12-13T07:21Z. At this point I had read only the bundle's file list and
checksums, `evidence/checkout.txt` and `evidence/environment.txt` (to confirm the audited
commit). I had not opened AUDIT.md, FINDINGS.md or any other Astra conclusion.
This file has not been edited since, apart from this header. Later
confirmations or rejections are in the main deliverables, not here.

## Baseline

- `origin/main` = `0db766c974211c3edc4d5c40cf28ffa14f2f95d2` = Astra's audited commit. There are 0 commits
  between them, so every finding is assessed against identical code. "No longer reproducible on
  current main" cannot apply to any finding unless the original evidence was wrong.
- All 401 entries in the bundle's `SHA256SUMS` verify.
- The toolchain needs Node 24. The container ships Node 22, so I installed Node v24.24.0 from
  nodejs.org and checked its SHA-256.

## Architecture (as read)

- Vinext (Next.js App Router on Vite) builds a Cloudflare Worker. Storage is D1 (SQLite) and R2
  holds the receipt images.
- **Each trip is stored as a single JSON blob** (`trips.data`). Writes are optimistic: the client
  sends a whole-ledger or per-trip revision, and one D1 batch compare-and-sets the revision and
  writes every affected trip row. The final write is
  `INSERT … ON CONFLICT DO UPDATE SET data = excluded.data WHERE trips.data <> excluded.data`.
- Activity history is append-only and stores before/after snapshots per entity
  (`activityStatements`). Change detection uses `canonicalJson`, which **sorts object keys**.
- The client is one very large component, `components/trip-app.tsx` (284 KB, about 4,100
  lines), plus a set of satellite components. The model and validation code lives in
  `lib/model.ts` (72 KB).
- Financial versioning **already exists**. Each saved expense carries an `adjustmentAllocation`
  "calculation rule" stamp. The values are `selected-participants`, `receipt-total`,
  `rotating-remainder`, `native-minor-units`, `scoped-adjustments`, `receipt-offers`,
  `native-settlement-v2` and `exact-fx-v1`. An absent stamp means the oldest legacy rule.
  `prepareCalculationRules` keeps the previous stamp when an edit is "financially unchanged"
  (`sameStoredValue` over `financialValue`). Otherwise it restamps with the current rule.
- **Results are not stored.** Balances, shares and settlements are recomputed from the inputs on
  every read, under whichever rule is stamped on each entry.

## Financial model (first reading)

1. Money is integer hundredths of the major unit (`MAX_AMOUNT` = 100,000,000, i.e. 1,000,000.00
   units). Zero-decimal settlement uses a `currencyQuantum` of 100 for ISK, JPY, KRW, VND and CLP.
2. Allocation is largest-remainder in BigInt (`allocateExact`), with explicit tie orders. The
   tie order depends on:
   - item member array order (receipt-total rules);
   - **the insertion order of the `percentages` object's keys** (whole-bill percentage splits,
     via `Object.keys(percentages)`);
   - trip member order (fallbacks);
   - an FNV-1a rotation derived from the entry ID (`rotating-remainder` and later rules).
3. **Hypothesis H1 (key order):** the equality used for "unchanged", rule preservation,
   history diffs and rebase is key-order-insensitive (`canonicalJson` and `sameStoredValue`).
   Allocation, however, is key-order-sensitive for percentage ties. The server persists the
   posted object verbatim. So a reordered `percentages` object could change a remainder unit
   with no validation, no restamp and no history event. To check: can any ordinary client path
   emit a reordered object? The UI `ShareSplit` rebuilds keys in trip-member order when people
   are toggled. Other routes to check are MCP/LLM writes, import and draft→expense posting.
4. FX: `convertAmount` parses the rate's decimal string into a rational and rounds half-up. This
   is good. Legacy whole-unit rules divided the rate as a float first; the code says so and keeps
   that behaviour for history.
5. `settlements()` is greedy: exact matches first, then largest-first. It has no awareness of
   `MAX_AMOUNT` or whole-unit payment rules. **Hypothesis H2:** with large balances, especially in
   zero-decimal settlement currencies, a suggested transfer could exceed what a single recorded
   payment may hold.
6. **Hypothesis H3 (currency-agnostic caps):** `MAX_AMOUNT` is 1,000,000 major units for every
   currency, so one item or payment is capped at ₫1,000,000 (about £30), Rp1,000,000 (about £48)
   or ₩1,000,000 (about £550). A VND/IDR/KRW receipt or settlement could hit this cap in normal
   use.
7. **Hypothesis H4 (CSV import into zero-decimal currencies):** `hundredths()` accepts two
   decimals for every currency. `exactExpense` splits in hundredths with floor-and-remainder and
   stamps `receipt-total` (not a native whole-unit rule). A JPY CSV could therefore create
   fractional-yen shares. Payments must be whole yen, so those shares could never be settled
   exactly.
8. Roster changes: `checkRosterAllocation` refuses a roster edit that would redistribute a posted
   expense (compared per entry). Default-split following (`updateDefaultParticipants`) applies
   only to drafts and to unpaid bills. This looks deliberately conservative.
9. Discount engine (`lib/adjustments.ts`, `lib/offer-rules.ts`): item-scoped then receipt-scoped,
   applied in list order. Pair offers have two behaviours. Tagged (`pairing: highest-lowest`)
   pairs the highest item with the lowest. Untagged offers use a "descending chunks" grouping.
   Rewards are prorated by weight unless exact pair savings are known. This is a lot of semantic
   surface. Which item a retailer actually discounts is ambiguous, so this needs policy review
   and not only arithmetic checks.

## Persistence / offline (first reading)

- Offline capture queues complete `Expense` objects in IndexedDB (`public/offline-store.js`).
  Each entry is bound to an `accountId` and `tripId`. Sync goes to `/api/offline-expenses`, which
  refuses a different signed-in account (409) and treats a replay with the same ID and canonical
  content as already saved (idempotent). That covers the "lost acknowledgement" case for the
  same content.
- The offline route writes with `preserveCalculationRules: true`. The client stamps
  `native-settlement-v2` or `native-minor-units`, and the server does not restamp. Hypothesis to
  check: is a stamp chosen by the client trusted too much?
- The offline UI has an explicit **Discard** button for a pending entry. Severity depends on
  whether it confirms the action and whether discarding can be undone.

## Security (first reading)

- **Payment destinations.** `store.ts` blocks changes to a *linked* traveller's `payTo` unless the
  writer is that traveller's account. An *unlinked* traveller's `payTo` can be set by **any trip
  member**, and a brand-new trip's members are all unlinked. **Hypothesis H5:** a co-traveller
  could point an unlinked traveller's PayPal/Monzo/Revolut/Wise handle or free-text bank details
  at their own account. To check:
  - is the change visible enough to the payer?
  - does `payTo` survive invitation acceptance, so that a newly linked person inherits details
    someone else set?
  - can the free-text bank field carry misleading instructions?
- CSRF: ledger POST uses `sameOrigin`; auth POST checks the Origin header and the content type.
- Imports drop `payTo`, account links, photos and drafts.

## UX (first reading, from code/README only; not yet hands-on)

- The README describes a quick form, a receipt review that leads with assignment choices,
  "Before saving" blockers, and acknowledgements for remaining differences. The editor has many
  modes (quick, itemised, whole-bill percentages, units, discounts/offers, FX, bank charge,
  review), so there is a high risk of control density on mobile.

## Hands-on first pass (07:22–07:25Z, Chromium 390×844 touch, local Worker, isolated D1)

- Test baseline reproduced: `npm test` → **1,729 / 1,729 pass** (Node 24.24.0; Astra ran 24.22.3).
- The production build succeeds with a synthetic `RECEIPT_AI_OWNER_EMAIL`. All 21 migrations apply to a fresh
  local D1 database.
- Journey: register (3 fields + 1 tap) → "Create your first holiday" → name and comma-separated travellers →
  Create (2 taps) → **Add expense → title and amount → Save expense (2 taps + 2 fields)**. A £600 equal
  split across three people correctly gives £200.00 each. The quick form is efficient, with sensible
  defaults (everyone selected, split equally, payer = me).
- First visual impressions: the design is clean and cohesive. Problems seen so far:
  - The currency select is clipped ("GBP · British p…") at 390 px.
  - The expense row says "· Paid" while £400 remains to settle. The wording is ambiguous: it seems to
    mean "a payer is recorded", not "settled".
  - The README says "25 currencies", but the picker offers 51.
- **Hypothesis H6:** the quick form's "Split equally" uses equal weights and gives exact thirds. The
  whole-bill and custom-percentage modes are seeded with `equalPercentages()` = 33.34/33.33/33.33, so
  switching modes without editing anything should turn £200/£200/£200 into £200.04/£199.98/£199.98. That
  would be a preview/saved-liability disagreement if any preview assumes equal thirds.
