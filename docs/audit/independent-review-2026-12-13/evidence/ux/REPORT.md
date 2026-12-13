<!-- Specialist report for area `ux`, returned as text by a delegated reviewer and saved verbatim by the lead reviewer (subagents could not write report files). Its conclusions were reconciled independently in ASTRA_FINDING_VALIDATION.md; where the lead reviewer's severity differs, that document records the final view and the reason. -->

# UX, visual and accessibility area: independent second-pass report

Area `ux`. Commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2` (identical to the commit Astra audited). Date 2026-12-13.
All paths below are relative to `docs/audit/independent-review-2026-12-13/evidence/ux/`.

## 1. Environment and limitations

- **Browser.** Chromium only: Playwright 1.62.1 with `/opt/pw-browsers/chromium`. **WebKit is not installed in this container and was not installed.** Nothing here is a claim about Safari, WebKit or iPhone. Phone sizes use Chromium mobile emulation (`isMobile`, `hasTouch`, reduced motion). This is not a real device. There is no OS text scaling, software keyboard, notch or home-indicator, and no real Android hardware Back button (browser Back stands in for it).
- **Server and data.** I ran my own isolated local Worker on port 8789 with D1 state in `/tmp/claude-0/s/551615784971/scratchpad/state-ux`. All 21 migrations were applied. A container restart mid-run killed the Worker. I restarted it on the same state directory, and the state survived.
- **No mocked financial data.** All data is real and local, entered through the UI or through the public ledger API (`scripts/seed-big-trip.mjs`):
  - **Large trip:** "Kyoto, Osaka & Lake Como — Autumn Grand Tour 2026". GBP settlement, 8 travellers with long names, 47 expenses in GBP, JPY and EUR (manual rates, reference rates, bank charges, tip, discount, unit and percentage items), a 45-line itemised JPY receipt with 2 people per line, 8 payments and 3 drafts.
  - **Other holidays:** "Weekend in Porto" (EUR), "Hokkaido powder week" (JPY settlement), a near-cap stress holiday, and one bill.
  - **Journeys:** run on a 3-traveller holiday that I created through the UI (`scripts/j1-register-first-holiday.mjs`).
- **Simulated failures (labelled).** U5 (503 on the first ledger read) and A6 (account-activity 503 after 500 ms) use Playwright route interception. No AI provider was used.
- **Accessibility tooling.** axe-core 4.11.4, resolved from the repo's `node_modules` and injected at runtime. Nothing was installed. No screen reader was run. 200% text is simulated by setting the root `font-size` to 200%.
- **Not exercised.**
  - The reference FX rate. The provider host is unreachable from the sandbox, so the editor shows "Try the reference rate again". This is an environment limitation.
  - Receipt photo uploads and recognition.
  - Real clipboard and share sheets.
- **Screenshots.** 20 in `shots/`. Most use deviceScaleFactor 2. The U3, U5, U9 and C3/C5/C6 diagnostic captures use deviceScaleFactor 1.
- **Hard rules.** No application source, tests or config were changed. No commits. Only local hosts were contacted.

## 2. Astra findings assigned to this area

Summary (details follow):

| ID | Astra | Class | My severity |
|---|---|---|---|
| U1 | P1 | Confirmed; I also established the stale action Astra had not | **P1** |
| U3 | P2 | Confirmed | P2 |
| U4 | P2 | Confirmed but understated in scope: realistic totals, French at 390 px | P2 |
| U5 | P2 | Confirmed (simulated) but overstated | P3 |
| U6 | P2 | Confirmed but overstated | P3 |
| U7 | P2 | Confirmed but understated in scope: 38% of strings, headline cards | P2 |
| U8 | P3 | Confirmed | P3 |
| U9 | P2 | Confirmed but overstated | P3 |
| U11 | P3 | Confirmed | P3 |
| A1 | P2 | Confirmed but overstated: one label at 4.42:1; second instance UNVERIFIED | P3 |
| A2 | P2 | Confirmed but overstated | P3 |
| A3 | P2 | Confirmed (root font-size simulation) | P2 |
| A4 | P3 | Confirmed; worse with many holidays | P3 |
| A5 | P3 | Confirmed | P3 |
| A6 | P2 | Confirmed (simulated) but overstated | P3 |

### U1: Invitation forms accumulate and follow the owner across holidays. **Confirmed; P1**

- **Script:** `scripts/u1-invite-leak.mjs`, run as the 8-traveller owner at 390×844.
- **Log:** `logs/u1-invite-leak.log`.
- **Steps:** Expenses → Travellers → type an unsent address → Expenses, done three times. Then switch to "Weekend in Porto" through the holiday menu, without reloading.

**What I observed:**

- **Panels accumulate.** The count of `.sharing-panel` nodes on Expenses went 0 → 1 → 2 → 3. Each panel kept its typed address (`unsent-invitee-1..3@example.test`). The `main` height grew from 5,333 to 7,441 px. See `shots/u1-after-3-travellers-visits-expenses-390.png`.
- **They follow the owner to another holiday.** After the switch, all three panels still appeared under the "Weekend in Porto" heading, listing Kyoto travellers.
- **A stale panel performs a real action (new; Astra had not established this).** Under the Porto heading I pressed "Create invite link" in a stale panel. A real one-use invitation was created for the **Kyoto** holiday (traveller Bartholomew, email `unsent-invitee-1@example.test`). Porto's invitation count stayed at 0. See `shots/u1-stale-panel-under-porto-created-link-390.png`. Someone who accepts that link would see the Kyoto traveller's financial history and join Kyoto, although the owner was looking at Porto. The join step does name the holiday and asks for confirmation, which limits the harm.
- **Background polling.** I counted 20 `GET /api/invite?mode=list&tripId=<Kyoto>` requests during 31 s idle on Porto Expenses: three orphaned panels, each polling every 5 s or so. A reload cleared everything.
- **Cause:**
  - **In source:** `TripSharing key={`${trip.id}:${profile?.id || "anonymous"}`}` (`components/trip-app.tsx:2867`) and `TripDetails key={`${trip.id}:${profile?.id || ""}`}` (`:2869`) are siblings in the same fragment. With a signed-in profile both keys are `"<trip>:<profile>"`.
  - **In the DOM:** only `TripSharing`, the first holder of the duplicate key, leaks. `TripDetails` never does (`tripDetailsForms: 0`). This fits React's keyed reconciliation, where the second fiber overwrites the first in the remaining-children map, so the first is never deleted.
  - **What I could not see:** the production build strips React's duplicate-key warning, so the console showed 0 messages. I did not run a fix test, because changing the app is out of scope. The cause is therefore strongly supported but not proven by a fix.
- **Severity P1.**
  - *Likelihood:* high. It happens to every owner who visits Travellers, and it appears on the primary screen.
  - *Impact:* layout bloat, stale personal data, background load, and a working invitation for a holiday that is not on screen.
  - *Recoverability:* reload, or revoke the invitation.
- **Remedy:** agree with Astra (component-specific keys). Two additions:
  1. `createLink` should assert that the trip being invited to is the trip currently displayed (defence in depth).
  2. Add one deterministic regression test: after leaving Travellers there are zero `.sharing-panel` nodes and zero invite-list requests. Astra's 10× two-engine loop is not needed.

### U3: Small screens hide the selected task. **Confirmed; P2**

- **Script:** `scripts/partA.mjs` (block U3) and `scripts/sweep.mjs`.
- **Logs:** `logs/partA.log` and `logs/sweep-base-big.json`.

**Travellers section, 8 travellers:**

| Viewport | Page height | Your travellers | Invite a traveller | Holiday details | Download your data |
|---|---|---|---|---|---|
| 320×568 | 11,671 px (≈20.5 screens) | y=858 | y=5,524 | y=7,907 | y=10,856 |
| 390×844 | 9,807 px | — | y=4,370 | y=6,225 | y=9,067 |

At 320×568 the first viewport is the "Offline expense capture" opt-in plus the holiday hero (`shots/u3-travellers-first-viewport-320.png`).

**Every section, first viewport:**

- At 320×568 the heading of every section starts below the first viewport (y = 619–858).
- In 844×390 landscape the same is true (y = 530–727). See UX-NEW-1.
- At 390×844, right after saving the first expense, the saved row is below the fold (`shots/c2-02-after-save-390.png`): the saved banner, the 2–3 line holiday title, the action buttons, the stat cards and the breakdown card all come first.

**Severity P2:** measured friction on every mobile visit, no data risk. **Remedy:** agree with Astra. A simpler first step is to collapse the hero and stat cards into a one-line header on secondary sections, and to move offline capture out of the top of Travellers.

### U4: Headline totals break between digits. **Confirmed but understated (scope); P2**

- **Script:** `scripts/u4-amount-wrap.mjs`. It counts the rendered lines of each money text node, using Range `getClientRects`.
- **Logs:** `logs/u4-amount-wrap.json`, `logs/sweep-fr-big-*.json` and `logs/sweep2-compact.log`.

Astra used a near-cap £960,000. It also happens with **realistic** totals:

- **320 px, English, French and German:** £24,597.58 (a plausible total for 8 people over a fortnight) renders as "£24,597.5" with "8" on the next line (`shots/u4-320-realistic-total-splits-digit.png`).
- **French at 390 px (mainstream width):** "24 597,58 £G" / "B" (`shots/u4-390-fr-total-wraps.png`).
- **French at 320 px:** "7 917,48 £" / "GB".
- **200% text at 390 and 430 px:** both headline cards wrap.
- **No wrap:** JPY (JP¥1,670,447). The near-cap stress case wraps at 320 and 360 px.

**Cause:** `.stat { overflow-wrap: anywhere }` (`app/globals.css:415–417`), together with the two-column stat grid at phone widths (`:1022–1025`, `:1092–1095`). **Severity P2:** the figure displays wrongly in the most-read place, but the underlying numbers are correct.

**Remedy:**

- Use `white-space: nowrap` and `overflow-wrap: normal` on the amount itself.
- Stack the cards to one column below about 360 px or at large text sizes.
- Test with fr/de formatting, which adds length.

### U5: A failed initial load says "create first holiday". **Confirmed (SIMULATED 503) but overstated; P3**

- **Script:** `scripts/partA.mjs` (block U5).
- **Evidence:** `logs/partA.log` and `shots/u5-simulated-503-shows-create-first-holiday.png`.

**What I observed:**

- "Service unavailable · Retry updates" appeared together with "Create your first holiday / Split a bill".
- About 7 s later the automatic refresh loaded the trips on its own.
- **New detail:** the stale "Service unavailable · Retry updates" alert **stayed on screen above the loaded trip**, so the error state is not cleared after a successful background load.

**Severity P3.** The automatic recovery window is short, and a duplicate holiday can be deleted. The misleading empty state and the stale error are still worth fixing. **Remedy:** agree with Astra, and also clear the error after a successful background load.

### U6: Browser Back changes the section behind an open editor. **Confirmed but overstated; P3**

- **Script and log:** `scripts/partA.mjs` (block U6), `logs/partA.log`.
- **Steps:** Balances → Expenses → Add expense → type "Coach to Hakone" → Back.

**What I observed:**

- The URL became `/balances`, and the editor stayed open with the text intact.
- Escape then offered "Discard unsaved changes? … Keep editing / Discard changes", so the safeguard works.

**Severity P3:** no data loss and the dirty-close guard works. The real gap is that Back does not dismiss the editor, which Android users expect. **UNVERIFIED:** what happens when repeated Back leaves the app, and whether the "Unsaved expense … Resume" recovery banner then restores the entry.

### U7: French mixes languages and currency formats. **Confirmed but understated (scope); P2**

- **Scripts:** `scripts/partA.mjs` (block U7, French set through the same API the Profile control uses), `scripts/sweep.mjs fr`, and `scripts/i18n-static.mts`.
- **Logs:** `logs/partA.log` and `logs/i18n-static.json`.

**What I observed in French:**

- **Payment review** (`shots/u7-fr-payment-review-mixed-format.png`): the amount reads **"£2,153.76" (en-GB format)**, while the settlement list just before it shows "2 153,76 £GB". The date reads "2026-12-13 à 13:30" (ISO format).
- **Expense editor:** these lines stay in English: "Choose the currency", "Split equally between", "Discounts and charges", "Save expense". Other lines are half-translated: "Ajouter charge", and "Ajouter tax only if it isn't already in the item prices."
- **Headline cards on every screen:** "Total trip spend", "Still to settle", "47 dépenses recorded" and "7 suggested payments" are untranslated.
- **History:** the heading reads "Activity".

**Static coverage:**

- 414 of 1,098 distinct literal `uiText` keys (38%) have no es/fr/de entry.
- 23 JSX text literals bypass `uiText` entirely, for example the offer-rule labels in `components/adjustment-editor.tsx:241–316`.
- Strings are also built by concatenating English, for example `+ " original"` at `components/trip-app.tsx:2569`.

The in-app note only warns that "advanced help" may stay in English.

**Severity P2** for es/fr/de users: the formats change on the financial confirmation step. There is no effect on English. **Remedy:**

- Use `formatMoney` everywhere. `components/payment-editor.tsx:64` hard-codes `en-GB`.
- Add a CI catalogue-completeness check; `scripts/i18n-static.mts` is a working prototype.
- Either finish the core screens or label the languages "beta" in the picker.

### U8: Bill navigation uses 2 of 5 columns. **Confirmed; P3**

- **Evidence:** `scripts/partA.mjs` (block U8, bill created through the API) and `shots/u8-bill-nav-two-of-five-columns-390.png`.
- **At 390 px:** "Bill" occupies x=10–82 and "History" x=84–157. The grid has five tracks of 72 px each.
- **Severity P3:** cosmetic. **Remedy:** agree with Astra.

### U9: An unnamed holiday duplicates a raw error. **Confirmed but overstated; P3**

- **Evidence:** `scripts/partA.mjs` (block U9, fresh account) and `shots/u9-unnamed-holiday-raw-error-390.png`.
- **Steps:** name "   ", travellers "Sam Newcomer, Kit".

**What I observed:**

- Two alerts appeared: "trips → 1 → name: String must contain at least 1 character(s)Retry updates", and the same message without the Retry button.
- `aria-invalid` and `aria-describedby` were null, and focus fell to BODY.
- One ledger POST was sent, so there is no client-side validation.

**Severity P3:** a whitespace-only name is unlikely, and the error is recoverable by editing. **UNVERIFIED:** whether an empty (not whitespace) name is blocked by native `required`.

### U11: Invitation entry needs an extra switch. **Confirmed; P3**

- **Evidence:** `scripts/partA.mjs` (block U11, signed-out context with a real invitation).
- The landing page already shows the registration form, with a Display name field and "Create account".
- Pressing the prominent "Create an account or sign in" switches to "Sign in to TripTab". A new user then needs "Create an account", which is one extra action and a context switch.
- Using the visible form directly, the invitee needs 6 actions (journey C9). **Severity P3.**

### A1: Small secondary text misses AA contrast. **Confirmed but overstated; P3**

- **Evidence:** axe with WCAG 2.0/2.1/2.2 A/AA tags (`scripts/partA.mjs`, blocks A1/A2; `logs/partA.log`).
- **One failure found:** the Profile email-verification line measures **4.42:1** (#68718a on #f2f4fb, 12.8 px).
- **No contrast violations** on Balances, Travellers or the expense editor (light, 390 px), or on Expenses in dark mode.
- **UNVERIFIED:** Astra's second instance (4.45:1 in photo-draft receipt review). I did not upload a photo.
- **Severity P3:** a single secondary label, 0.08 below the threshold. It still blocks a formal AA statement.

### A2: aria-controls references a missing target. **Confirmed but overstated; P3**

- **What I found:** in an open expense editor, "Receipt history" has `aria-controls="receipt-history-view"` and no element has that ID. axe reports `aria-valid-attr-value` (`logs/partA.log`).
- **Second instance, not flagged by axe:** another control references `_r_5_-fields`, which does not exist. It is probably exempt because `aria-expanded` is false.
- **Severity P3:** most screen readers ignore `aria-controls`, and the fix is trivial.

### A3: 200% text makes bottom navigation labels collide. **Confirmed (root font-size simulation); P2**

- **Evidence:** `scripts/sweep2.mjs` (`logs/sweep2-compact.log`) and `shots/a3-200pct-text-bottom-nav-collides-390.png`.

**At 390 px with a 200% root font:**

- Adjacent labels overlap by 22–34 px.
- The "Expenses" label spans x = −11 to 103: off-screen, and outside its own 10–82 target.
- The Receipts badge covers its icon.
- The editor's sticky footer grows to 186 px, which is 22% of the viewport.

**Severity P2:** the primary navigation becomes unreadable for large-text users (WCAG 1.4.4). **UNVERIFIED:** OS-level text scaling on real devices.

### A4: No skip link past the sidebar. **Confirmed; P3**

- **Evidence:** `scripts/partA.mjs` (block A4).
- **At 1440×900:** 13 Tab stops come before any trip content: the brand, then 2 stops per holiday (open and actions), "New holiday", "Split a bill", "Activity and people". There is no skip link.
- The stop count grows by 2 per holiday, up to the 50-holiday cap.
- **Severity P3:** the `<main>` landmark exists, so this is not a definitive WCAG 2.4.1 failure.

### A5: The holiday-name error appears far from the field. **Confirmed; P3**

- **Evidence:** `scripts/partA.mjs` (block A5), Porto, Travellers → Holiday details, name "   ".
- The input sat at y = −176 (scrolled out of view) while the error showed at y = 400.
- There was no `aria-invalid` or `aria-describedby`, and focus stayed on "Save holiday details".

### A6: Background refresh removes the focused Retry. **Confirmed (SIMULATED 503) but overstated; P3**

- **Evidence:** `scripts/partA.mjs` (block A6, 390×580).
- With focus on "Retry account activity" and no key presses, focus moved Retry → BODY within the 12 s sample.
- Shift+Tab then went to "Sign out".
- **Severity P3:** it needs a failing endpoint plus keyboard focus on Retry. Sign out is not destructive, and the dialog stays open.

## 3. New findings (grouped by root cause)

### UX-NEW-1: Section navigation is not persistent outside portrait phones. P2

**Evidence:** `logs/sweep-base-big.json`, `logs/sweep2-compact.log` and `shots/b-landscape-844x390-first-viewport-no-nav.png`.

- **Landscape phone (844×390, touch).** The layout switches to the desktop static tab bar at y = 458. That is below the 390 px viewport, so the whole first screen is hero plus stats, with no section navigation and no section content.
- **Desktop (1280 and 1440 px).** The tab bar is also static, at y ≈ 502–506. After scrolling the 47-expense list (3,654 px), switching to Balances means scrolling back to the top.
- **Cause:** the breakpoint depends on width only. The fixed bottom bar applies to portrait phones only (`app/globals.css:453` and `:1034`).
- **Fix:** keep the section tabs sticky, or use the bottom bar on any coarse-pointer or short-height viewport.

### UX-NEW-2: Status vocabulary signals "settled" when debts remain. P3

- **"Paid" on every row.** Each same-currency expense row shows "· Paid" (`components/trip-app.tsx:2555–2559`). The slot actually reports the FX source (Bank charge, Manual rate, Reference estimate), not settlement. Example: "Dinner at Pontocho … · Paid" while £64 is still owed (`shots/c2-02-after-save-390.png`).
- **Green "Still to settle".** The card (`components/trip-app.tsx:3346`) uses the green success style while £7,917.48 is outstanding.
- **Severity P3:** the wording is ambiguous rather than false, and the real balance is shown above it.
- **Fix:** use "Paid by X" or an FX-only tag, and give the outstanding total neutral styling.

### UX-NEW-3: Zero-decimal currencies shown with fractional units. P3

- **Average per traveller.** In the JPY holiday it reads "JP¥278,407.83" (`components/trip-app.tsx:3340` rounds hundredths, not whole yen; logged in `logs/u4-amount-wrap.json`).
- **Payment editor.** It has its own formatter, fixed to 2 decimals (`components/payment-editor.tsx:64`), and seeds its amount with `toFixed(2)` (`:40`). **UNVERIFIED in the UI for JPY:** I did not open a JPY payment.
- **Fix:** shares the single-formatter root cause with U7.

### UX-NEW-4: Per-item people selection has no bulk shortcut. P2 (efficiency in the core itemised flow)

**Evidence:** `logs/journeys.log`, `logs/journeys2.log` and `shots/c3-itemised-5-lines-before-save-390.png`.

- Every new item starts with everyone selected, and chips toggle one at a time (`components/share-split.tsx`). There is no "only", "none" or "same as previous line".
- **Measured:** 24 actions for 5 lines with 2 of 3 people each.
- **Derived for 8 travellers:** 6 deselect taps per line, so **49 actions**. A 40-line receipt would need more than 300.
- See the proposal in section 4.

### UX-NEW-5: Minor visual polish. P3

- The search placeholder is clipped ("Search names, items or pl") at 390 px.
- In the Travellers section, one checkbox has an 18×18 target at widths of 768 px and above. I did not identify which control, and the WCAG 2.5.8 spacing exception may apply (UNVERIFIED).
- "Repeat expense" appends copies to the end of the list (`components/trip-app.tsx:3406`), while new expenses are prepended (`:1863`). So in "Recently added", repeated copies would sort last. This is source-derived and UNVERIFIED in the UI.

### Passed to other areas (not counted here)

- **Per-entry cap.** A JPY-settled holiday cannot hold one expense over ¥1,000,000, about £5,200. A realistic chalet booking of ¥1,284,500 was rejected by the API with "Converted amount is out of range (maximum 1,000,000 settlement currency units)". Observed through the API only; the UI wording is UNVERIFIED. This matches the reviewer's H3.

### Positive observations (checked and found sound)

- No horizontal page overflow at any of the 8 viewports × 5 sections, in English or French, at 100% or 200% text.
- Keyboard focus was never hidden under the editor's sticky footer (30 Tab stops checked per variant).
- No touch target under 24 px apart from UX-NEW-5.
- Payment review states the prior balance and warns explicitly about overpayment (`shots/c6-overpayment-review-390.png`).
- Editing and deleting show the settlement impact before committing, and delete offers Undo.
- Visual system: the cards, typography and primary/quiet buttons are consistent across sections. The exceptions are U4, UX-NEW-2 and the oversized phone hero (U3).

## 4. Journeys (Part C): interaction counts

An action is a tap, field fill, selection or key press; scrolling and reading are not counted. All journeys ran at 390×844 on real local accounts.

- **Measured** journeys are in `logs/c1-c2-register-first-holiday.log`, `logs/journeys.log` and `logs/journeys2.log`.
- **Derived** journeys are counted from the controls I observed in the live UI, but were not completed end-to-end.

| Journey | Current | Proposed | Change (safeguards kept) |
|---|---:|---:|---|
| Register → first holiday | 8 measured | 7 | Open the create-holiday form directly after registering. Pre-fill the account as a removable first traveller. |
| Add equal-split expense | 4 measured | 4 | Already optimal. Keep. |
| Itemised, 5 lines × 2 people | 24 measured (3 travellers); 49 derived (8 travellers) | 23 (3 travellers); 28 (8 travellers) | Show "By item" without the "Change" disclosure. Add "Only this person" (long-press or secondary action) and "Same people as line above" on new items. |
| Change one line to percentages | 8 derived | 7 | Auto-fill the last person's percentage as 100 − the others. Keep the "Change this expense?" impact confirmation. |
| Add a discount | 3 derived, plus save and confirm | 3 | "Add discount" is already visible. Keep. |
| FX expense, manual rate + bank charge | 8 derived | 6–7 | With a bank charge the rate is unused (`lib/model.ts` ≈989), so don't ask for both. Prefill the last manual rate for that currency in the holiday. |
| Partial payment | 4 measured | 4 | Keep the Review step (financial safeguard). |
| Overpayment | 4 measured | 4 | Keep; the review warns clearly. |
| Correct a mistaken expense | 4 measured | 4 | Keep the impact confirmation. |
| Delete + undo | 4 measured (prompted, because payments exist) | 4 | Keep. The prompt quantifies the settlement change, and Undo exists. |
| Invite a traveller | 2 owner + 6 invitee, measured | 2 + 6 (−1 on the button path) | Let "Create an account or sign in" lead straight to registration (U11). Offer a native share action. Keep the history acknowledgement (consent). |

## 5. Remediation notes (where Astra's fix is wrong, insufficient or overcomplex)

- **U1.** Unique keys are necessary but not sufficient. Also guard the invitation's trip ID at submit, and assert zero orphan panels and zero orphan polls in a single deterministic test.
- **U4.** "Let the grid stack" is right, but the immediate cause is `overflow-wrap: anywhere` on `.stat`. Fix the amount element first and include French and German in the test.
- **U5.** Also clear the stale error after a successful background load.
- **U7.** Do not rely on manual French testing. A static catalogue check catches all 414 missing keys and the 23 raw literals.
- **U3.** The full jump-list redesign is optional. Collapsing the hero and stat cards on secondary sections gives most of the benefit.
- **A1, A2, A6.** Valid AA gate items with low practical impact. Batch them as small fixes rather than release blockers.

Files are in `docs/audit/independent-review-2026-12-13/evidence/ux/`:
- `scripts/`: `lib.mjs`, `seed-big-trip.mjs`, `j1-register-first-holiday.mjs`, `sweep.mjs`, `sweep2.mjs`, `u1-invite-leak.mjs`, `u4-amount-wrap.mjs`, `partA.mjs`, `journeys.mjs`, `journeys2.mjs`, `i18n-static.mts`, `peek.mjs`
- `logs/`: `c1-c2-register-first-holiday.log`, `sweep-base-big.json`, `sweep-fr-big-320x568_390x844_844x390.json`, `u1-invite-leak.log`, `u4-amount-wrap.json`, `i18n-static.json`, `partA.log`, `journeys.log`, `journeys2.log`, `sweep2-compact.log`
- `shots/`: 20 screenshots
