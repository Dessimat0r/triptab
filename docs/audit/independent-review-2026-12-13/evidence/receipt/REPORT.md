<!-- Specialist report for area `receipt`, returned as text by a delegated reviewer and saved verbatim by the lead reviewer (subagents could not write report files). Its conclusions were reconciled independently in ASTRA_FINDING_VALIDATION.md; where the lead reviewer's severity differs, that document records the final view and the reason. -->

# Receipt workflow: independent second-pass review (area `receipt`)

Scope: capture, recognition, review, correction and posting. The commit is `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`, the same one Astra audited. Paths are relative to `docs/audit/independent-review-2026-12-13/evidence/receipt/` unless they start with `lib/`, `components/` or `app/`.

## 1. Environment and limitations

- **No AI provider key exists.**
  - Live recognition quality was not measured, and no paid provider calls were made.
  - Every recognition output here is **SIMULATED**: a hand-written structured transcription returned by the repository's own test shim (`tests/helpers/workers-shim.ts` via `/__test/provider`).
  - The findings describe what TripTab does with a given output. They say nothing about how well a real model reads receipts.
- **Server.**
  - API routes ran in the repository helper `tests/helpers/receipt-operation-worker.ts`: Miniflare with real D1 and R2 and every migration, imported read-only.
  - A local proxy (`harness.mts`) sends `/api/*` there and every other path to the built UI.
  - The built UI is served by a local Worker on 127.0.0.1:8791, using `wrangler dev --local` with an isolated `--persist-to` state directory.
  - A container restart killed that Worker once. I restarted it with the same state directory and stopped it at the end. Every script builds a fresh fixture, so no result depends on earlier state.
- **Browser.**
  - Chromium only (`/opt/pw-browsers/chromium`), 390×844, deviceScaleFactor 2, touch, en-GB.
  - **WebKit is not available here, so there are no Safari or iPhone results.**
- **Data.** Synthetic only.
  - Seeded trip `op-trip`.
  - Accounts: Alice (owner) and `browser-bob@example.test`.
  - Cara and Dan are member records without accounts.
- **Model level.** `model-matrix.mts` and `model-tip.mts` call the production functions directly: `applyReceiptTranscription`, `reconcileReceiptScan`, `expenseSaveBlockers`, `pendingReviewActions` and `acknowledgeReceiptReview`.
- **Counting.** One action is one tap or one fill. File choice is counted separately and scrolling is not counted. The steps are listed in each log's `interactions` line.
- **No changes.** No application source, tests or config were changed, and nothing was committed.
- Anything not reproduced is marked **UNVERIFIED** (section 6).

## 2. Astra findings

| ID | Astra | Classification | Recommended | One-line rationale |
|---|---|---|---|---|
| R01 | P1 | Confirmed but overstated (the consequence is understated) | **P2** | One footer tap accepts points the person never saw, including a known printed credit. Printed-total mismatches still hard-block, and the expense stays editable. |
| R04 | P2 | Confirmed, with a broader cause | **P3** | A second application is blocked and the money posted is right. What remains is a misleading prompt and a misleading stored record. |
| R05 | P2 | Confirmed | **P3** | A recoverable detour of about 2 extra actions with focus lost. Nothing is lost and no money is wrong. |
| U2 | P2 | Confirmed (browser) | **P3** | Only when the stored image is missing. Confusing, but no effect on money or data. |
| D3 | P2 | Confirmed | **P3** | Rare path. The server rejects the save and the edit survives, but the reason is hidden and misdescribed. |
| D5 | P2 | Confirmed | **P3** | The double count shows in the footer total and can be edited. |
| D2 (UI only) | P1 (whole finding) | Confirmed: the wording contradicts the amounts | **P3 (UI)** | The amounts shown are the true ledger amounts. The sentence under them contradicts them. |
| D1 (presentation only) | P1 (whole finding) | Confirmed (presentation) | **P3 (presentation)** | "Custom rule…" is the default path. The preview shows only totals and per-person changes; the per-item effect and grouping appear only after Add. |
| D4 (presentation only) | P1 (whole finding) | Confirmed (presentation) | **P2 (presentation)** | The only preview shown before applying misstates other people's changes. The removal of a sibling allocation is never disclosed. |

### 2.1 R01: receipt review can mark unseen warnings resolved (Astra P1)

**Reproduction.** `r01-blind-confirm.mts`, variants A and B. Simulated output:

- **A:** Bread £5.00 and Milk £2.00, no printed total, and a provider warning `image-may-be-incomplete` ("Bottom of receipt cut off").
- **B:** A plus a printed source line "RETURN MILK -2.00" (kind adjustment, −200, `mappedTo: unmapped`).

**Observations.** Evidence: `logs/r01-A.log`, `logs/r01-B.log`, `shots/R01-A-first-viewport.png`. The B screenshot was byte-identical to A and was removed.

- **The first viewport** shows "Receipt needs review", "Printed receipt total: Not verified" and "Itemised total £7.00". The sticky footer starts at y=755 and reads **"Confirm & save expense"**.
- **The list of points is out of view.** "Confirm when saving" sits at y=1242–1408 in A and y=1242–1566 in B, below the fold and behind the footer. Neither the image warning nor the RETURN line is visible.
- **One tap posts.** It made exactly one ledger write, posting an expense of £7.00:
  - `image-may-be-incomplete` is stored `resolved:true`;
  - `missing-printed-total` is stored with `missingTotalAcknowledgement:true`;
  - in B, `unmapped-adjustment` "RETURN MILK -2.00" is also stored `resolved:true`, with **no adjustment**.
  - As a result Bob owes £3.50. With the return applied, an equal split would make it £2.50.
- **Interactions:** 3 plus file (Expenses "Scan receipt", editor "Scan receipt", file, "Confirm & save expense").

**Cause (confirmed).**

- `components/receipt-scan-review.tsx:65` leaves confirmable warnings out of the top list.
- `components/receipt-scan-review.tsx:148–158` renders them separately at the end.
- `components/trip-app.tsx:1786–1803` (`submitExpense`) calls `acknowledgeReceiptReview`.
- `lib/receipt-scan.ts:411–425` resolves every resolvable point in one step.
- The footer label is set at `components/trip-app.tsx:4077`.

**Disagreement.**

- **Severity.**
  - The first viewport does say "needs review" and "Not verified".
  - Printed-total and subtotal mismatches stay hard blocks: 7 of 7 such cases in section 3.1 need a correction or a written reason.
  - The blind surface is therefore receipts without a readable total, or receipts whose totals already reconcile, and the expense stays editable. That makes it P2.
  - P1 is defensible only if the `resolved` record is treated as consent evidence.
- **Consequence understated.** Variant B shows that a known printed credit or return can be accepted without being applied. The root cause is the same, so it is folded in here.

**Remedy.**

- Astra's direction is right:
  - a clean scan keeps a single Save;
  - when the list is off-screen, the first press reveals and focuses it without posting.
- It is insufficient on its own. Also:
  - **(a)** An unmapped printed money line should need Apply, or a per-line "Not part of this bill". It is a known amount, not an uncertainty, so it should not be bulk-confirmable.
  - **(b)** De-duplicate points (RCPT-NEW-2).
  - **(c)** Record the acknowledgement as "confirmed from the list shown" rather than as each warning resolved.
- **Counts:** clean receipts stay at 3 plus file. Receipts with points become 4 plus file (one reveal tap). A confirmation sheet listing the points and the amount payable gives the same count.

### 2.2 R04: a corrected BOGOF still asks to apply the same discount (Astra P2)

**Reproduction.** `r04-missed-bogof.mts nowarn`. Simulated output: Crisps A £3.00, Crisps B £3.00, Milk £1.50, printed total £4.50. The printed line "BOGOF CRISPS -3.00" is unmapped, and **the provider emits no warnings.**

**Observations.** Evidence: `logs/r04-nowarn.log`, `shots/R04-before-apply.png`, `shots/R04-nowarn-after-apply.png`, `shots/R04-nowarn-second-apply.png`.

- **TripTab creates the warnings.** The stored draft warnings are `unmapped-adjustment` for line 3 and `total-mismatch` +300.
- **The first Save is blocked** by the mismatch.
- **Apply works.** "Apply as discount", then ticking both crisps, then Add shows the preview "New total £4.50 · Alice −£1.50 · Bob −£1.50". The difference box goes and the footer becomes "Confirm & save expense".
- **The stale prompt remains.** "Confirm when saving" **still offers "Apply as discount"** for that same line.
- **Following it again is blocked.** Add is disabled with "A receipt line can only be applied once" (`lib/adjustments.ts:162`).
- **The money posted is right:** one £3.00 adjustment over 2 items with `sourceLineIndex` 3, and shares of 225/225.
- **The stored record is misleading:** the warning is `resolved:true` and the source line still reads `mappedTo:"unmapped"`.
- **Journey:** 8 plus file.

**Cause.** Broader than Astra states.

- `lib/receipt-ai.ts:555` itself pushes `unmapped-adjustment` for every unapplied negative or adjustment line, and stores it in the draft.
- The first pass of `reconcileReceiptScan` (`lib/receipt-scan.ts:188–206`, check at :197) drops a stored warning only when the line's `mappedTo` changes.
- The editor's Apply never changes `mappedTo`. Only the proposal path does (`lib/receipt-offer-proposals.ts:131`).
- Only the second pass (`lib/receipt-scan.ts:257–268`) looks at the applied `sourceLineIndex`.
- So **every** manually applied printed discount line triggers this.

**Remedy.** Astra's remedy is right. Simplest form:

- Skip warnings whose `lineIndex` is in the applied set already computed at :257.
- Make the editor's Apply set `mappedTo:'adjustment'` through the proposal path's helper, so the stored record is truthful.

### 2.3 R05: Add item disappears during manual receipt recovery (Astra P2)

**Reproduction.** `r05-failed-read-manual.mts`. The simulated provider fails once: HTTP 500, which TripTab reports as 503.

**Observations.** Evidence: `logs/r05-failed-read.log`, `shots/R05-failed-read.png`, `shots/R05-after-add-item.png`, `shots/R05-manual-filled.png`, `shots/R05-save-blocked.png`.

- **Error state.** The editor shows "OpenAI is temporarily unavailable. Your receipt is saved; try again later." The draft is `waiting` with 0 items, and "Retry reading receipt" and "Add item" are both shown.
- **Add item collapses the layout.** The button vanishes, focus goes to `BODY`, 0 item rows remain and the single-amount layout appears. "By item" is only reachable through "Split equally: Change".
- **Manual entry of two items** took 14 plus file, including one blocked Save that revealed "Add an expense name". The optimal path is 12.
- **The posted expense is correct:** Bread 500 and Milk 200, `receiptId` kept, shares 350/350, 0 drafts left.
- **The failure created no duplicates.** The provider was called once, the process route returned 503 once, and no extra draft or image appeared.

**Cause.** `components/trip-app.tsx:3867–3890` renders Add item only when `!quickMode`. A one-line photo draft qualifies for quick mode (`lib/quick-expense.ts`; `components/trip-app.tsx:2240–2270`).

**Severity.** P3: recoverable without restarting, and nothing is lost.

**Remedy.** Keep item mode after Add item on an empty receipt and focus the new row's name. Count goes from 12 to 10.

### 2.4 U2: a missing photo still opens a zoom viewer (Astra P2)

**Reproduction.** `journeys.mts` (J1). A Playwright route answers every `GET /api/receipt?id=…` with 404 "Not found", to simulate a missing object. Uploads are unaffected.

**Observations.** Evidence: `logs/journeys.log`, `shots/U2-missing-photo-thumbnail.png`, `shots/U2-missing-photo-dialog.png`.

- Both photo GETs returned 404.
- The visible 64×84 thumbnail is a broken image (naturalWidth 0) with no "unavailable" text.
- Tapping "View receipt photo" opens the "Receipt photo" dialog with zoom controls (−, 100%, +, Fit width) and a broken image that shows only its alt text, "Stored receipt evidence".
- The expense then saved normally.

**Cause.**

- `components/receipt-photo-viewer.tsx:21–29` renders the button and `<img>` with no `onError` or load state.
- `components/receipt-photo-viewer.tsx:30–45` opens the dialog unconditionally.
- The inbox thumbnail has the same gap (`components/trip-app.tsx:2595–2603`).

**Severity.** P3: it happens only when the image is missing, and has no money or data impact.

**Remedy.** Agree with Astra. Minimal version: on `onError`, show "Photo unavailable" and do not open the zoom dialog.

### 2.5 D3: an edited item invalidates an exact discount without a checklist warning (Astra P2)

**Reproduction.** `discounts-ui.mts`. Seeded two £10 items and a £4 receipt-wide discount allocated exactly to Alice, giving shares of 600/1000. Then item 1 was edited to £1.00.

**Observations.** Evidence: `logs/discounts-all.log`, `shots/D3-before-save.png`, `shots/D3-after-save.png`.

- No checklist entry appears and Save stays enabled.
- The share summary says "Shares appear once every line has a price and people." (`components/trip-app.tsx:2885`), which is false here.
- **Save fails.** The ledger POST returns 400 with "A discount exceeds someone's share. Choose a different split."
- **The error is hidden.** It renders at y=736–809, under the pinned footer that starts at y=724. The error paragraph is `components/trip-app.tsx:4105`; the footer is `components/trip-app.tsx:4040–4078`.
- The stored item is unchanged and the editor keeps the edit.

**Cause.**

- Confirmed: `lib/expense-readiness.ts:60–110` never runs the share allocation. The negative-share check exists only at `lib/model.ts:925`, reached from :737–738.
- New detail: the generic message at :2885 hides the real reason.

**Hypothesis (UNVERIFIED).** Every server-rejected save uses the same paragraph, so other save errors may also be covered by the footer.

**Remedy.** As Astra says: run the same allocation check in `expenseSaveBlockers`, show the real reason, and render save errors above the footer.

### 2.6 D5: two discount controls can count one voucher twice (Astra P2)

**Observations.** Evidence: `logs/discounts-D5.log`, `shots/D5-two-discounts.png`.

- After "Tip, tax or discount" the visible controls are Add discount, Add charge, Added tax, Tip / service and **Discount**.
- Entering 2.00 in the Discount field and also adding a £2.00 whole-receipt discount gives a preview of "New total £6.00" and a footer of "Total £6.00", with no warning.
- Both are stored: `discount:200` plus a receipt adjustment of 200. Shares are 150 × 4.
- This took 9 actions.

**Severity.** P3: the double count is visible in the total and can be edited.

**Remedy.**

- Astra's "label cumulative impact and offer undo" is more than needed.
- Remove the legacy Discount field from new entries.
- Show any non-zero legacy value as a row in the single adjustments list.

### 2.7 D2, UI aspect only

**Observation.** Evidence: `shots/D2-whole-bill.png`, `logs/discounts-all.log`.

- The screen shows "Alice £6.00 · Bob £10.00" directly above "These shares apply to the whole receipt, including tax, tip, discounts and any bank charge." (`components/trip-app.tsx:3785`) and "Whole bill shared by … Split equally".
- The ledger stores 600/1000.

**Classification.** The amounts are true but the wording contradicts them. P3 for the UI aspect; the policy and arithmetic are for the reviewer.

**Remedy.** Decide the precedence policy first, then fix one sentence (for example, "Shares after Alice's −£4.00 coupon").

### 2.8 D1, presentation only

**Observations.** Evidence: `logs/discounts-D1.log`, `shots/D1-offer-rule-default.png`, `shots/D1-preview.png`, `shots/D1-applied.png`.

- **The Offer rule select defaults to "Custom rule…"** (`components/adjustment-editor.tsx:107,255`). That is the ordinary path.
- **Custom rule tested:** 2 portions, cheapest 1, set price £1, on meals of £10, £8, £6 and £0.50.
  - The default "Follow item shares" previews "New total £17.50 · Alice −£2.86 · Bob −£2.29 · Cara −£1.71 · Dan −£0.14".
  - "Give saving to discounted portions" previews "£17.50 · Bob −£6.59 · Dan −£0.41".
- **No per-item result before Add** (:333–339). The per-item lines appear only after Add: "Meal 8 £8.00 → £1.41 · Meal 0.50 £0.50 → £0.09".
- **The preset gives a different total for the same terms.** "Buy one, get one for a set price" on the same items previews "£19.50 · 2 pairs · Cara −£5.00" (Meal 6 → £1.00). The UI never explains the £17.50 versus £19.50 difference: the custom rule groups in descending chunks, while the preset pairs from the outside in (`components/adjustment-editor.tsx:167`, `lib/offer-rules.ts`).
- Configuring and applying took 13 actions.

**Severity.** P3 for presentation. The preview matches what is applied, and the effect is visible and removable after Add.

**Remedy.** Show the per-item before-and-after lines inside the preview, and switch to the matching preset when the terms equal one.

### 2.9 D4, presentation only

**Setup.** Coupon and Loyalty are both in group A. Loyalty has a manual allocation {g1:300, g2:0}.

**Observations.** Evidence: `logs/discounts-D4.log`, `shots/D4-preview.png`.

- Adding Line 3 to Coupon previews "New total £24.00 · Alice +£1.00 · Bob −£2.00 · Cara −£2.00".
- The real change, from [550, 850, 1000] to [800, 800, 800], is Alice +£2.50, Bob −£0.50, Cara −£2.00.
- The form never mentions Loyalty. After saving, Loyalty's allocation is silently gone.

**Cause.**

- `lib/adjustment-preview.ts:19–24` clears sibling allocations.
- `lib/adjustment-preview.ts:51–68` compares against the entry without this adjustment, not against the current state.

**Severity.** P2 for presentation: the money preview misleads about other people's shares, and nothing flags it later. The path is rare.

**Remedy.** Preview against the current entry, and keep sibling allocations or name the removal.

## 3. Part B (all provider output SIMULATED)

### 3.1 Model matrix: 23 cases

Script: `model-matrix.mts`. Output: `logs/model-matrix.txt` and `.json`.

**Hard-blocked by a printed total or subtotal mismatch:**

- missing item (600 vs 800);
- wrong price (1100 vs 600);
- duplicate line (750 vs 450);
- unmapped refund with a printed total;
- VAT added twice (3500 vs 3000);
- 45-line receipt with one line missed;
- subtotal-only mismatch.

**Blocked by other checks:**

- unreadable price;
- ambiguous currency.

**No printed total, so one tap posts wrong amounts:**

- missing item (1 point);
- low-confidence wrong price (1100 posted, 3 points);
- duplicate line (750 posted, 3 points);
- unmapped refund (2000 posted, the −500 ignored).

**Totals reconcile but an unmapped "REFUND" line remains:** marked needs-review, and one tap posts.

**Marked "matched" while money moves between people** (RCPT-NEW-3):

- BOGOF scope wrongly including milk (£3.00 spread over 3 items);
- coupon applied receipt-wide.

**Marked "matched" and correct:**

- clean receipt;
- wrong quantity (kept as evidence only);
- recognised BOGOF;
- coupon in both the discount field and a line;
- service charge recorded as a charge;
- service charge read into the tip field;
- 45-line receipt (£212.85).

### 3.2 Restaurant bill with a service charge and a tip

Script: `model-tip.mts`. Output: `logs/model-tip.txt`.

- **Service charge recorded as a charge, plus a £2.00 tip the person adds:** separate tip of 200, matched, no blockers.
- **Service charge read into the tip field, with the person's £2.00 added to that same field (375 → 575):**
  - separate tip 0, needs-review, mismatch +200, blocker "scan";
  - the difference box offers "Add or correct a discount", prefilled with £2.00 (RCPT-NEW-1).
- The browser rendering of this case is UNVERIFIED.

### 3.3 Browser journeys and counts

Evidence: `logs/journeys.log` plus the logs named in the table. "File" means one file choice.

| Journey | Current (measured) | Evidence | Proposed | Change |
|---|---|---|---|---|
| Clean receipt | **3** + file (status matched; posted 334/333/333) | J1 | 2 + file | Expenses "Scan receipt" opens the camera directly; the second "Scan receipt" tap in the editor goes |
| One wrong price, printed total present | **6** + file: Scan, Scan, Save (blocked), open item 2, type 3.50, Save | J2, `shots/J2-wrong-price-fixed.png` | 5 + file | Direct camera. The hard block stays. |
| Missed BOGOF | **8** + file | `logs/r04-nowarn.log` | 6 + file | Direct camera, and Apply shown beside the mismatch so no blocked Save is needed. The item ticks stay, because they decide who benefits. |
| 45 lines, 3 people with 15 different lines each | **95** + file: 2 scan, 2 to make the bill default "Alice only", 3 per reassigned line × 30, 1 Save. The naive path is 138. | J3, `shots/J3-long-receipt-assigned.png` | about 35 + file | A one-tap "who" choice on each collapsed row (2 + 2 + 30 + 1) |
| Failed read, then manual entry of 2 items | **14** measured, **12** optimal + file | `logs/r05-failed-read.log` | 10 + file (9 with direct camera) | Item mode kept after Add item |
| R01 receipt with points to confirm | 3 + file, accepted blind | `logs/r01-A.log` | 4 + file | One reveal tap, which buys a safeguard |

**J2 detail.**

- The wrong line has no flag.
- The difference box ("£5.00 difference to explain", with "Review extracted items / Add or correct a discount / Add a missing charge / Save anyway with a written reason") sits at y=1242–1543, below the fold; the footer starts at y=676. The person learns of the block only by pressing Save.
- Posted result: Pastry 350 with `fieldSources.amount:'user'`, status matched.

**J3 detail.**

- Shares were exactly as expected: 7770 / 7995 / 8220.
- The editor is 5765 px tall (6.8 screens) with 2625 DOM nodes. Lines opened for editing stay open, so it grows to 18646 px (22 screens) and 3131 nodes.
- Collapsed lines only ever say "Equal split", including lines that only Alice shares (RCPT-NEW-4).

### 3.4 Recovery, persistence, repeat scans and failed uploads

- **Recovery without restarting works in every case tried:**
  - editing a line;
  - "Apply as discount";
  - "Retry reading receipt" or entering items manually;
  - "Save anyway with a written reason".
- **Corrections persist after saving.** The values read back from D1 were correct in J2 (Pastry 350, marked as a user edit), R04, R05 and D3–D5.
- **A rejected save keeps the edit** (D3).
- **Reloading before saving: UNVERIFIED** (this is Astra's R02 area, not assigned to me).
- **Repeat scan of the same receipt: UNVERIFIED.**
  - Code reading suggests `applyReceiptTranscription` (`lib/receipt-ai.ts:444–620`) updates lines by id and protects fields the person edited (`fieldSources` user).
  - A re-read returning new or null ids would append lines rather than replace them.
  - Lines the re-read omits would gain an `image-may-be-incomplete` point.
  - This is a hypothesis only.
- **Failed provider call: verified** (R05). No duplicate draft or image, and Retry stays available.
- **Lost upload or lost draft-save response: UNVERIFIED.**
  - `storeEditorReceipt` takes the draft id from `previous?.id || entry.draftId || uid()`, so a retry after a lost response could create a second draft for the same photo.
  - The message at `components/trip-app.tsx:1535` ("Retry preparing it before asking ChatGPT to read it") points to ChatGPT rather than the built-in reader.

### 3.5 Do warnings require informed acknowledgement?

**Partly.**

- **Hard mismatches need informed action.** A printed total or subtotal that disagrees, an unreadable price or an ambiguous currency blocks saving. The person must correct it or give a written reason.
- **Every other point can be accepted blind.** That covers possible duplicates, an incomplete image, low confidence, unmapped printed credits or refunds, and a missing printed total. One tap on the pinned footer accepts them all with the list off-screen, and the record says they were resolved (R01).

## 4. New findings

### RCPT-NEW-1 (P3; model-level; browser UNVERIFIED): a tip added on top of printed service blocks the save, with wrong-direction guidance

**Evidence.** `logs/model-tip.txt`.

**What happens.** When printed service was read into the tip field, a tip the person adds to that same field turns a reconciled bill into a hard mismatch. The suggested fix, "Add or correct a discount" prefilled with +£2.00, points the wrong way.

**Root cause.**

- `lib/receipt-scan.ts:158–169` treats a tip as separate only when no source line is mapped to `tip`.
- `components/receipt-scan-review.tsx:139` always offers a discount, prefilled with a positive difference.

**Impact.** A blocked save and misleading guidance. It is recoverable with a charge or a written reason, and no wrong money is posted.

**Remediation.**

- Keep a tip the person enters separate from the printed tip line (`fieldSources.tip === 'user'`).
- For a positive difference, offer "Add a charge or tip".
- Keep the block.

### RCPT-NEW-2 (P3; partly verified): duplicate review points

**Evidence.** `logs/model-matrix.txt` line 8: the low-confidence wrong-price case lists `[low-confidence, low-confidence, missing-printed-total]`. The simulated output flagged one line low-confidence and also sent a low-confidence warning for it, so the list shows 2 points for 1 issue. In the duplicate-line case, `[possible-duplicate, possible-duplicate, …]` may be one point per line, which would be legitimate.

**Root cause.** `reconcileReceiptScan` (`lib/receipt-scan.ts:175–278`) combines provider warnings and stored warnings (:188–206) with the ones it derives itself (:245–270), and never de-duplicates them. The exact line responsible is UNVERIFIED.

**Impact.** Noise in a list R01 already hides, which encourages blind confirmation.

**Remediation.** De-duplicate by (code, item or line).

### RCPT-NEW-3 (P3; policy and theoretical): AI-proposed offer scopes post as "matched" with no review point

**Evidence.** `logs/model-matrix.txt` lines 17–18.

- A simulated BOGOF scoped over crisps, crisps and milk became £3.00 spread over 3 items, reported as matched with no point to confirm.
- A coupon applied receipt-wide behaved the same way.
- Where different people bought those items, part of the saving moves to the wrong buyer.

**Root cause.** Reconciliation checks totals only (`lib/receipt-scan.ts:175–278`). The scope of an applied AI offer (`lib/receipt-offer-proposals.ts`) is never shown for checking.

**Impact.** Unmeasurable without a provider key.

**Remediation.** When an AI-proposed offer spans items with different buyers, list it once under "Confirm when saving" with its item scope. No new blocker.

### RCPT-NEW-4 (P3): collapsed receipt lines never say who shares them

**Evidence.** `logs/journeys.log` (J3).

- Before assignment, all 45 collapsed lines read "Equal split".
- After the bill default was set to Alice only, lines 1–15 (Alice alone) still read "Equal split".
- The only way to check who is on a line is to open it, and opened lines stay open: the 22-screen editor in J3.

**Root cause.** `components/trip-app.tsx:3807` prints "Equal split" for default-mode lines instead of the people.

**Impact.** Checking the allocation on a long receipt costs one tap per line, and mistakes are easy to miss. The money itself is correct.

**Remediation.** Show names or initials on collapsed rows ("Everyone", "Alice"), ideally as the one-tap "who" control proposed in section 5.

**Folded into existing findings, not reported as new:**

- R01: a credit or return accepted without being applied.
- R04: the misleading stored `mappedTo`.
- D3: the generic shares message and the error under the footer.
- U2: the inbox thumbnail.

## 5. Simplification proposals

None of these removes a safeguard needed for financial correctness or consent.

1. **Direct camera from Expenses.** One fewer tap on every scan. Clean receipt 3 → 2.
2. **Reveal before confirming (R01).** Adds one tap, only when there are points to confirm.
3. **Keep item mode after Add item (R05).** 12 → 10.
4. **Show Apply beside the mismatch.** Missed BOGOF 8 → 6, together with item 1.
5. **One list for all discounts.** Remove the legacy Discount field (D5).
6. **One-tap "who" control on collapsed rows.** It also shows the names. 45 lines for 3 people: 95 → about 35.

## 6. Not verified

- Reloading before saving (Astra's R02 area).
- Whether a repeat scan overwrites corrections or duplicates lines.
- Duplicate drafts after a lost upload or lost draft-save response.
- The restaurant tip case in the browser.
- WebKit and iPhone.
- Live recognition quality: no provider key, and no paid calls were made.

## Evidence inventory

All under `docs/audit/independent-review-2026-12-13/evidence/receipt/`.

- **Scripts (8):** harness.mts, r01-blind-confirm.mts, r04-missed-bogof.mts, r05-failed-read-manual.mts, discounts-ui.mts, model-matrix.mts, model-tip.mts, journeys.mts.
- **Logs (12):** r01-A, r01-B, r04-nowarn, r05-failed-read, discounts-all, discounts-D1, discounts-D4, discounts-D5, journeys (`.log`); model-matrix (`.txt` and `.json`); model-tip (`.txt`).
- **Screenshots (20):**
  - R01-A-first-viewport
  - R04-before-apply, R04-nowarn-after-apply, R04-nowarn-second-apply
  - R05-failed-read, R05-after-add-item, R05-manual-filled, R05-save-blocked
  - U2-missing-photo-thumbnail, U2-missing-photo-dialog
  - D3-before-save, D3-after-save
  - D2-whole-bill
  - D1-offer-rule-default, D1-preview, D1-applied
  - D4-preview
  - D5-two-discounts
  - J2-wrong-price-fixed
  - J3-long-receipt-assigned
