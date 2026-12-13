# UX, visual and accessibility second pass (mobile-first)

Commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2` (the commit Astra audited, still `main`). Review date 2026-12-13.

This document merges three investigations: the UX specialist's sweep and journeys ([report](evidence/ux/REPORT.md)), the receipt specialist's journeys ([report](evidence/receipt/REPORT.md)), and the lead reviewer's browser checks of money entry ([FINANCIAL_CROSSCHECK.md §4](FINANCIAL_CROSSCHECK.md)). Final classifications and severities are in [ASTRA_FINDING_VALIDATION.md](ASTRA_FINDING_VALIDATION.md) and [NEW_FINDINGS.md](NEW_FINDINGS.md). Where this document and a specialist report differ, those two documents hold the final view.

## 1. Method and limitations (read first)

**Browser.** Every observation here comes from **Chromium** (build 1243, Playwright 1.62.1). This container has no WebKit, and installing browsers was out of bounds for this review.

- **This review made no Chromium-versus-WebKit comparison.** The brief asked for one; it could not be done here.
- The only WebKit data is Astra's desktop WebKit run: 319 of 320 passed. The single failure was a Shift+Tab focus check at 390 × 580 with a 24 px root (Astra's A6).
- A6 is **not WebKit-only**. With a simulated failing endpoint, Chromium also moved focus from "Retry account activity" to `BODY`.
- Even a desktop WebKit pass would say nothing reliable about **iPhone Safari**. Nothing in this document is a claim about iOS.

**Emulation, not devices.**

- Phone sizes use Chromium mobile emulation: `isMobile`, `hasTouch`, reduced motion.
- There is no software keyboard, notch or safe-area inset, and no hardware Back button (browser Back stands in).
- "200% text" means the root `font-size` was set to 200%. That approximates, but is not the same as, iOS Dynamic Type or Android font scaling.
- Accessibility checks used axe-core 4.11.4 from the repository's `node_modules`, injected at runtime. **No screen reader was run.**

**Data.**

- Everything ran on isolated local Workers (`wrangler dev --local`, D1 with all 21 migrations) with synthetic accounts.
- The main stress trip has 8 travellers with long names, 47 expenses in GBP, JPY and EUR, a 45-line itemised receipt, 8 payments and 3 drafts.
- The journey trips were created through the UI.
- Simulated failures are labelled where used: U5, A6 and U2 use route interception.
- All receipt recognition output is **simulated**: no provider key, and no paid calls.

**Coverage.**

| Dimension | Covered |
|---|---|
| Viewports (English) | 320×568, 360×740, 390×844, 430×932, 768×1024, 844×390 (landscape phone), 1280×800, 1440×900 |
| Sections per viewport | Expenses, Balances, Receipts, History, Travellers/Settings (40 captures) |
| Locales | English; French at 320, 390 and 844×390 (15 captures); French and German for the amount-wrap check (U4) |
| Large text | 200% root font at 390 px (all sections, plus both editor variants), and at 430 px for U4 |
| Keyboard | 30 Tab stops in two editor variants (quick JPY, itemised) at 320, 390, 768, 1440 and landscape, all at 100% text, and at 390 with 200% text; sidebar tab order at 1440×900 |
| Journeys | 11 everyday journeys at 390×844 (UX), 6 receipt journeys at 390×844 (receipts) |

## 2. What a person on a phone actually experiences

### 2.1 What is sound and should be kept

These held up under the same tests that found the defects. They are **safeguards or strengths that no remediation should remove**:

- **No horizontal page overflow** at any of 8 viewports × 5 sections, in English or French, at 100% or 200% text ([sweep2-compact.log](evidence/ux/logs/sweep2-compact.log)).
- **Keyboard focus is never hidden under the sticky editor footer.** 30 Tab stops were checked per editor variant and viewport, with zero occluded.
- **Payment review** states the prior balance and warns explicitly about overpayment before anything is recorded ([c6-overpayment-review-390.png](evidence/ux/shots/c6-overpayment-review-390.png)).
- **Edits and deletions show their settlement impact before committing.** Delete offers Undo ([o1-compare-main-app-delete-undo.png](evidence/offline/o1-compare-main-app-delete-undo.png)).
- **Dirty-close guard.** Escape on a changed editor asks "Discard unsaved changes?" with "Keep editing" as an option.
- **Printed-total mismatches hard-block a receipt save** until the person corrects the receipt or gives a written reason.
- **Roster changes that would move existing shares are refused** (`checkRosterAllocation`). This guard causes F4, but it is the reason F4 corrupts nothing. The fix for F4 is to stop the refusal from being necessary, not to delete the guard.
- **Visual system.** Cards, typography and primary and quiet buttons are consistent across sections.

### 2.2 What goes wrong, ordered by user impact

| # | Problem | IDs | Final severity | Seen at |
|---|---|---|---|---|
| 1 | **Invitation panels leak across screens and holidays.** A stale panel shown under another holiday's heading created a working one-use invitation for the **previous** holiday. Twenty background polls in 31 s. | U1 | **P1** | 390×844, every owner who visits Travellers |
| 2 | **Large amounts are refused or silently truncated in whole-unit currencies.** In a VND holiday, typing 1500000 leaves **150000** in the field, Save stays enabled, and ₫150,000 is stored. | OPUS-01 | **P1** | 390×844 ([before save](evidence/finance/screens/opus01-vnd-dinner-before-save.png), [after save](evidence/finance/screens/opus01-vnd-dinner-after-save.png)) |
| 3 | **Adding a late traveller is refused** after a handful of ordinary splits; the only action offered, "Retry updates", repeats the refusal | F4 | **P1** | 390×844 ([screenshot](evidence/finance/screens/f4-add-traveller-refused.png)) |
| 4 | **Headline totals break between digits.** "£24,597.5" / "8" at 320 px in English; "24 597,58 £G" / "B" at 390 px in French. | U4 | P2 | [320 px](evidence/ux/shots/u4-320-realistic-total-splits-digit.png), [390 px French](evidence/ux/shots/u4-390-fr-total-wraps.png) |
| 5 | **The selected task starts below the fold.** At 320×568 every section heading is below the first screen. Travellers with 8 people is about 20 screens tall. The saved row after a first expense is off-screen. | U3 | P2 | [u3 320](evidence/ux/shots/u3-travellers-first-viewport-320.png), [after save](evidence/ux/shots/c2-02-after-save-390.png) |
| 6 | **Section navigation disappears** in landscape (the tab bar sits at y = 458 on a 390 px-tall screen) and scrolls away on desktop | OPUS-13 | P2 | [landscape](evidence/ux/shots/b-landscape-844x390-first-viewport-no-nav.png) |
| 7 | **Bottom navigation labels collide at 200% text** (22–34 px overlaps). The editor footer grows to 186 px, 22% of the screen. | A3 | P2 | [a3 200%](evidence/ux/shots/a3-200pct-text-bottom-nav-collides-390.png) |
| 8 | **French switches money format on the payment confirmation step** ("£2,153.76" after "2 153,76 £GB"). 38% of `uiText` keys lack a translation. | U7 | P2 | [u7](evidence/ux/shots/u7-fr-payment-review-mixed-format.png) |
| 9 | **Itemised allocation is slow.** No "only this person" or "same as above". Collapsed lines always say "Equal split". 49 actions for 5 lines with 8 travellers; 95 for a 45-line receipt. | OPUS-12 | P2 | [c3](evidence/ux/shots/c3-itemised-5-lines-before-save-390.png), [J3](evidence/receipt/shots/J3-long-receipt-assigned.png) |
| 10 | **Receipt review accepts unseen points with one tap.** The points list sits behind the sticky footer, and one tap stored a printed "RETURN MILK −2.00" as resolved without applying it. | R01 | P2 | [R01 first viewport](evidence/receipt/shots/R01-A-first-viewport.png) |
| 11 | **Offline pending-entry actions run together.** "Edit pendingReview holidayDiscard" with 0 px gaps; Discard deletes on one tap with no Undo. | O1 | **P1** | [before](evidence/offline/o1-pending-before-discard.png), [after](evidence/offline/o1-pending-after-discard.png) |
| 12 | **Status words suggest "settled" when money is owed.** "· Paid" on every same-currency row; a green "Still to settle" card while £7,917.48 is outstanding. | OPUS-14 | P3 | [c2-02](evidence/ux/shots/c2-02-after-save-390.png) |
| 13 | **Whole-unit currencies are shown with fractions** (average "JP¥278,407.83" seen; the payment editor's fixed 2-decimal format found by code reading) | OPUS-04 | P3 | [u4-amount-wrap.json](evidence/ux/logs/u4-amount-wrap.json) |
| 14 | **Errors appear away from the field, or behind the footer.** Holiday name (A5, U9: raw Zod text, focus to `BODY`); the server-rejected discount save lands under the sticky footer (D3). | A5, U9, D3 | P3 | [u9](evidence/ux/shots/u9-unnamed-holiday-raw-error-390.png), [D3 after save](evidence/receipt/shots/D3-after-save.png) |
| 15 | Bill navigation uses 2 of 5 columns; failed first load says "Create your first holiday"; Back changes the section behind an open editor; missing photo opens a zoom viewer | U8, U5, U6, U2 | P3 | [u8](evidence/ux/shots/u8-bill-nav-two-of-five-columns-390.png), [u5](evidence/ux/shots/u5-simulated-503-shows-create-first-holiday.png), [U2](evidence/receipt/shots/U2-missing-photo-dialog.png) |

Rows 2, 3, 10 and 11 are mainly financial or recovery defects. They are listed here because their cause, or a large part of their harm, is in the interface:

- **OPUS-01:** the amount field truncates instead of refusing.
- **F4:** a refusal with no forward path.
- **R01:** the list is hidden behind the footer.
- **O1:** the controls run together.

### 2.3 Narrow, landscape, enlarged text, keyboard and locale results

| Condition | Result |
|---|---|
| **320×568** | No overflow. Every section heading starts below the first screen (y = 619–858). "£24,597.58" wraps to 2 lines in the stat card (U4). |
| **360×740, 390×844, 430×932** | No overflow, and no amount wraps in English from 360 px up. The saved row after a first expense is below the fold at 390×844 (U3). The search placeholder is clipped at 390 px ("Search names, items or pl"). From 430 px up, an 18×18 px checkbox appears in Travellers (both UX-NEW-5, below). |
| **844×390 landscape (touch)** | No overflow. **No section navigation on the first screen:** the desktop tab bar starts at y = 458, below the 390 px viewport (OPUS-13). Section headings start at y = 530–727. The editor footer is 79 px, 20% of the height. |
| **768, 1280, 1440** | No overflow. The tab bar is static, so after a long list the person scrolls back to the top to change section (OPUS-13). The 18×18 px Travellers checkbox is present (UX-NEW-5; the WCAG 2.5.8 spacing exception may apply, unverified). At 1440, 13 Tab stops come before trip content with the sidebar's holidays, and there is no skip link (A4). |
| **200% text, 390** | No overflow. Bottom navigation labels overlap by 22–34 px; "Expenses" extends to x = −11 (A3). The Receipts badge covers its icon. The editor footer is 186 px. Focus is still never occluded. |
| **Keyboard** | 30 Tab stops in each editor variant: none hidden. Escape on a dirty editor gives the discard guard. A focused Retry is removed by a background refresh (A6, simulated failure). |
| **French** | U4 wraps at 390 px. U7: untranslated headline cards ("Total trip spend", "Still to settle"), editor labels, mixed formats on payment review, an ISO date ("2026-12-13 à 13:30"). 414 of 1,098 literal `uiText` keys (38%) have no es/fr/de entry, and 23 JSX literals bypass `uiText` ([i18n-static.json](evidence/ux/logs/i18n-static.json)). |
| **Contrast (axe, light and dark)** | One failure: a Profile verification line at 4.42:1 (A1). Astra's second instance, in photo-draft review, was not reproduced, because no photo draft was opened. |
| **ARIA** | "Receipt history" references a missing `receipt-history-view` (A2). A second dangling `aria-controls` is exempt from axe while collapsed. |

## 3. Journeys: interaction counts, current and proposed

An action is a tap, a fill, a selection or a key press. Scrolling and reading are not counted, and a file choice is counted separately ("+ file"). "Measured" means completed end-to-end in the browser and counted from the log. "Derived" means counted from the live controls without completing the whole journey. **Every "proposed" figure is a design estimate, not a measurement.**

| Journey | Current | Proposed | What changes | Safeguard kept or added |
|---|---:|---:|---|---|
| Register → first holiday | 8 (measured) | 7 | Open the create-holiday form straight after registering. Prefill the account holder as a removable first traveller. | — |
| Equal-split expense | 4 (measured) | 4 | None: already minimal | Change-impact confirmation on later edits |
| Itemised, 5 lines × 2 of 3 people | 24 (measured) | 23 | Show "By item" without the "Change" disclosure | — |
| Itemised, 5 lines × 2 of 8 people | 49 (derived) | 28 | "Only this person" and "Same people as line above" on each item | Every line still shows who shares it |
| Receipt, 45 lines × 3 buyers | 95 + file (measured; naive path 138) | about 35 + file | A one-tap "who" control on each collapsed row, which also names the people (OPUS-12) | Lines stay individually editable |
| Change one line to percentages | 8 (derived) | 7 | Fill the last person's share as 100 minus the others | "Change this expense?" impact step |
| FX expense, manual rate + bank charge | 8 (derived) | 6–7 | Don't ask for a rate when a bank charge replaces it; prefill the last manual rate for that currency | — |
| Partial payment / overpayment | 4 / 4 (measured) | 4 / 4 | None | Payment Review step with the overpayment warning |
| Correct a mistaken expense | 4 (measured) | 4 | None | Impact confirmation |
| Delete + undo | 4 (measured) | 4 | None | Confirmation when payments exist, then Undo |
| Invite a traveller | 2 owner + 6 invitee on the visible form (measured); 7 via the prominent button | 2 + 6 on either path | "Create an account or sign in" leads straight to registration (U11) | History acknowledgement for the invitee (consent) |
| Clean receipt | 3 + file (measured) | 2 + file | "Scan receipt" on Expenses opens the camera directly | — |
| Receipt with one wrong price | 6 + file (measured) | 5 + file | Direct camera | Printed-total hard block stays |
| Missed BOGOF | 8 + file (measured) | 6 + file | Direct camera; show Apply beside the mismatch | Item ticks stay: they decide who benefits |
| Failed read → manual entry of 2 items | 14 measured, 12 optimal + file | 10 + file | Keep item mode after "Add item" (R05) | — |
| Receipt with points to confirm | 3 + file (accepted blind) | **4** + file | **One reveal tap before confirming** (R01) | **Adds** an informed-acknowledgement safeguard |
| Discard a pending offline entry | 1 tap, irreversible | **2** (confirm) or 1 + Undo window | Separate, destructive-styled Discard (O1) | **Adds** confirmation or Undo, matching the main app |

The proposals cut about 60 actions on long receipts and about 20 on itemised splits with large groups. They add exactly two actions, both deliberately: R01 and O1, where the current single tap loses information. No proposal removes a financial, consent or recovery safeguard.

## 4. Remediation notes specific to the interface

Each item was checked against Astra's proposal:

- **U1.** Give `TripSharing` and `TripDetails` distinct keys. They share `${trip.id}:${profile.id}` at `components/trip-app.tsx:2867,2869`.
  - Also make invitation creation assert that its trip is the one on screen.
  - One deterministic test suffices: after leaving Travellers there are zero `.sharing-panel` nodes and zero invite-list polls. Astra's ten-iteration, two-engine loop adds run time without adding detection.
- **U4.** Fix the amount element first: `white-space: nowrap` with `overflow-wrap: normal`, replacing `.stat { overflow-wrap: anywhere }` at `app/globals.css:415-417`. Then let stat cards stack below about 360 px or at large text. Test with fr and de formatting, which is longer.
- **U3 and OPUS-13.** Collapse the hero and stat cards to a one-line header on secondary sections; that recovers most of a screen. Use the bottom bar (or a sticky tab bar) for any coarse-pointer or short viewport, not only portrait phones. Astra's full "jump list" redesign is optional.
- **A3.** Let bottom navigation drop to icons with accessible names, or wrap to two rows, at large text. Cap the editor footer's height.
- **U7 and OPUS-04.** Make one formatter authoritative (`formatMoney`). `components/payment-editor.tsx:64` hard-codes en-GB with two decimals; `components/trip-app.tsx:3340` rounds the average to hundredths, not to the currency quantum. Add a catalogue-completeness check in CI; `evidence/ux/scripts/i18n-static.mts` is a working prototype. Until the core screens are complete, label es, fr and de as "beta" in the picker.
- **OPUS-01 (interface part).** The amount field must never truncate. A digit typed beyond the cap must leave the text visible and show an inline error naming the limit in the trip's currency. The cap itself must become currency-aware: see packages [1.5 and 2.4](FINAL_REMEDIATION_PLAN.md#24--currency-model-and-limits--opus-01-f5--m) of the remediation plan.
- **R01.** Reveal the points list (scroll it into view or open it) on the first tap of "Confirm & save expense" when points exist; confirm on the second tap. Show unmapped printed credits as actions, not acknowledgements.
- **O1.** Space the three actions, style Discard as destructive, and either confirm (naming the title, amount and photo) or hold the row for an Undo window, matching the main app.
- **OPUS-14.** Replace "· Paid" with the FX source ("Bank charge", "Manual rate") or "Paid by Ana". Give the outstanding total neutral styling.
- **A5, U9 and D3.** Put errors next to the field with `aria-invalid` and `aria-describedby`, and move focus to the first invalid field. Never render a save error under the sticky footer. Validate whitespace-only names on the client.

## 5. Uncounted polish (UX-NEW-5)

Recorded so they are not lost, but not counted as findings:

- The search placeholder is clipped at 390 px.
- The 18×18 Travellers checkbox at 430 px and wider ([sweep-base-big.json](evidence/ux/logs/sweep-base-big.json)).
- "Repeat expense" appends copies at the end of the list, while new expenses are prepended (`components/trip-app.tsx:3406` vs `:1863`). Source-derived, not seen in the UI.

## 6. Not verified, and how to close the gap

| Gap | Why | How to close it |
|---|---|---|
| WebKit and iPhone Safari behaviour | No WebKit in this container; desktop WebKit would not establish iOS behaviour anyway | Run the browser suite's WebKit project in CI, **and** the [physical-device checklist](evidence/offline/REPORT.md) (15 items) on an iPhone (standalone Home Screen app) and an Android phone |
| OS text scaling and Dynamic Type | Only a root `font-size` simulation | Device checklist item 13; check A3 and the footer height at the largest standard setting |
| Screen readers | None run | VoiceOver (iOS) and TalkBack (Android) pass over: the bottom navigation, the editor footer, the O1 pending actions, receipt review points and the payment Review step |
| Software keyboard and safe areas | Not emulated | Device checklist item 13 (keyboard open, portrait and landscape, 200%) |
| Real recognition quality | No provider key; no paid calls | An authorised, budgeted provider run on a fixed receipt corpus (see [RELEASE_ACCEPTANCE_MATRIX.md](RELEASE_ACCEPTANCE_MATRIX.md)) |
| Astra's A1 second instance (photo-draft review, 4.45:1) | No photo draft opened | Upload one photo in a seeded trip and run axe on the review screen |

## 7. Screenshot index

All from Chromium, mostly at deviceScaleFactor 2. A few diagnostic captures are at 1, as noted in each specialist report.

- **Invitations (U1):**
  - [three stale panels under Expenses](evidence/ux/shots/u1-after-3-travellers-visits-expenses-390.png)
  - [stale panel under Porto that created a Kyoto link](evidence/ux/shots/u1-stale-panel-under-porto-created-link-390.png)
- **Money display:**
  - [U4 320 px](evidence/ux/shots/u4-320-realistic-total-splits-digit.png)
  - [U4 French at 390 px](evidence/ux/shots/u4-390-fr-total-wraps.png)
  - [U7 French payment review](evidence/ux/shots/u7-fr-payment-review-mixed-format.png)
  - [OPUS-01 VND, before save](evidence/finance/screens/opus01-vnd-dinner-before-save.png)
  - [OPUS-01 VND, after save](evidence/finance/screens/opus01-vnd-dinner-after-save.png)
  - [OPUS-02 JPY import balances](evidence/finance/screens/opus02-jpy-import-balances.png)
- **Wayfinding:**
  - [U3 Travellers first screen at 320](evidence/ux/shots/u3-travellers-first-viewport-320.png)
  - [saved row below the fold](evidence/ux/shots/c2-02-after-save-390.png)
  - [landscape, no navigation](evidence/ux/shots/b-landscape-844x390-first-viewport-no-nav.png)
  - [U8 bill navigation](evidence/ux/shots/u8-bill-nav-two-of-five-columns-390.png)
- **Large text:** [A3 200% navigation](evidence/ux/shots/a3-200pct-text-bottom-nav-collides-390.png)
- **Journeys:**
  - [landing](evidence/ux/shots/c1-01-landing-390.png)
  - [create holiday](evidence/ux/shots/c1-02-create-holiday-dialog-390.png)
  - [new holiday](evidence/ux/shots/c1-03-new-holiday-390.png)
  - [quick expense](evidence/ux/shots/c2-01-quick-expense-filled-390.png)
  - [itemised 5 lines](evidence/ux/shots/c3-itemised-5-lines-before-save-390.png)
  - [FX section](evidence/ux/shots/c5-fx-section-jpy-390.png)
  - [overpayment review](evidence/ux/shots/c6-overpayment-review-390.png)
  - [editor at 320](evidence/ux/shots/b-editor-quick-jpy-320.png)
- **Errors:**
  - [U9 unnamed holiday](evidence/ux/shots/u9-unnamed-holiday-raw-error-390.png)
  - [U5 simulated failed load](evidence/ux/shots/u5-simulated-503-shows-create-first-holiday.png)
  - [D3 before save](evidence/receipt/shots/D3-before-save.png)
  - [D3 after save](evidence/receipt/shots/D3-after-save.png)
- **Receipts:**
  - [R01 first viewport](evidence/receipt/shots/R01-A-first-viewport.png)
  - [J2 wrong price fixed](evidence/receipt/shots/J2-wrong-price-fixed.png)
  - [J3 45 lines](evidence/receipt/shots/J3-long-receipt-assigned.png)
  - [R04 before apply](evidence/receipt/shots/R04-before-apply.png)
  - [R05 failed read](evidence/receipt/shots/R05-failed-read.png)
  - [R05 after Add item](evidence/receipt/shots/R05-after-add-item.png)
  - [U2 missing photo](evidence/receipt/shots/U2-missing-photo-dialog.png)
- **Discounts:**
  - [D1 default "Custom rule…"](evidence/receipt/shots/D1-offer-rule-default.png)
  - [D1 preview](evidence/receipt/shots/D1-preview.png)
  - [D2 whole bill](evidence/receipt/shots/D2-whole-bill.png)
  - [D4 preview](evidence/receipt/shots/D4-preview.png)
  - [D5 two discounts](evidence/receipt/shots/D5-two-discounts.png)
- **Offline and recovery:**
  - [O1 before Discard](evidence/offline/o1-pending-before-discard.png)
  - [O1 after Discard](evidence/offline/o1-pending-after-discard.png)
  - [main-app delete with Undo](evidence/offline/o1-compare-main-app-delete-undo.png)
  - [O2](evidence/offline/o2-save-and-try-again.png)
  - [O3](evidence/offline/o3-fx-after-save.png)
  - [O5 after 401](evidence/offline/o5-after-401.png)
  - [O7 draft gone](evidence/offline/o7-draft-gone.png)
  - [lost response](evidence/offline/lr1-lost-response-error.png)
  - [U10 conflict](evidence/offline/u10-tab2-conflict.png)
- **F4:** [late traveller refused](evidence/finance/screens/f4-add-traveller-refused.png)
