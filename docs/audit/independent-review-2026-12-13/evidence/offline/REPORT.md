<!-- Specialist report for area `offline`, returned as text by a delegated reviewer and saved verbatim by the lead reviewer (subagents could not write report files). Its conclusions were reconciled independently in ASTRA_FINDING_VALIDATION.md; where the lead reviewer's severity differs, that document records the final view and the reason. -->

# Offline capture, recovery and write durability: independent review (area `offline`)

Commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`, the same commit Astra audited. File references are `path:line` at that commit. Evidence is in `docs/audit/independent-review-2026-12-13/evidence/offline/`. Run each script from the repo root with the brief's Node 24 PATH, for example `node docs/audit/independent-review-2026-12-13/evidence/offline/capture.mjs`. Each script writes `<name>.log`.

## 1. Environment and limitations
- **Server and accounts.**
  - A real local Worker (`wrangler dev --local`) ran on 127.0.0.1:8790 with an isolated, freshly migrated D1/R2 state.
  - All accounts are synthetic `@example.test` accounts registered through the real `/api/auth`.
  - Nothing was mocked unless a step says **SIMULATED**.
- **Browser.**
  - Chromium 158.0.8127.88 (Chrome for Testing) at `/opt/pw-browsers/chromium`, headless, with Playwright 1.62.1 and Node 24.24.0.
  - Each run used a persistent profile at 390×844, DPR 2, touch and mobile.
  - The real service worker, Cache Storage, IndexedDB and localStorage were used, and they persisted across restarts.
- **How offline was simulated.**
  - `setOffline(true)` alone did not reliably fail the service worker's own `fetch()`. After an offline relaunch, one navigation still reached the network.
  - So `goOffline()` in `lib.mjs` does two things: a context route aborts every page **and** service-worker request with `internetdisconnected`, and `setOffline(true)` makes `navigator.onLine` false.
  - "Reconnect" means closing the browser and reopening the same profile online.
- **Simulated faults.**
  - A 503 on `/api/offline-expenses` and a 500 on `POST /api/ledger`, using `route.fulfill`.
  - A lost response after a real commit: `route.fetch()` forwards the request so the Worker commits, then `route.abort('connectionreset')` drops the response.
- **The 401 is real.** The browser's own session was revoked server-side with `POST /api/auth {action:'logout'}`, sent with the same cookie.
- **Not available or not tested.**
  - WebKit is not installed. **No iPhone or Safari behaviour is claimed**, and desktop Chromium does not establish installed-PWA behaviour on any device.
  - No real devices, OS kill, camera, share sheet, real two-release deploy or real storage eviction.
  - No AI provider key, so R02 was not run.

## 2. Assigned Astra findings

### O1 · Astra P0 · One tap on Discard permanently deletes a pending offline expense
**Reproduction:** `capture.mjs`.
1. Enable capture online, relaunch offline, and capture "Sled hire" £12.50 with a synthetic PNG (2,151 bytes in IndexedDB), plus "Lunch" EUR 10.
2. Reconnect. The holiday had been archived, so the real Worker answered 409. Restore it.
3. With a SIMULATED 503 on `/api/offline-expenses`, expand "Review pending entries" and tap Discard once.

**Observed** (`capture.log`, `o1-pending-before-discard.png`, `o1-pending-after-discard.png`, `o1-archived-pending.png`):
- The three buttons are `Edit pending | Review holiday | Discard`. They share one link colour, have no border and have **0 px horizontal gaps** (x 37–122, 122–223, 223–275). They read as one run of text: "Edit pendingReview holidayDiscard".
- One tap deleted the IndexedDB row and its photo bytes. There was no native dialog, no app confirmation and no Undo.
- The entry was still gone after a reload. The server never had it, and History has no trace of it.

**Comparison with the main app** (`payments.log` D, `o1-compare-main-app-delete-undo.png`). Deleting a posted expense showed a confirmation, because payments existed, then "Deleted … Undo". Undo restored the expense.

**Likelihood context.**
- Discard is reachable only after a sync has failed (server error, archived holiday, 409). A normal reconnect synced automatically ("1 expense synced").
- The control is explicitly labelled.
- The photo may also exist in the gallery. That depends on the device: the input has no `capture` attribute, and in-browser camera shots are usually not saved. UNVERIFIED.

**Classification:** Confirmed but overstated.
**Recommended severity: P2.** The deletion is irreversible and the controls are cramped, but the control is labelled and appears only after a failed sync, and the purchase can be re-entered. This is not silent loss. It is a cheap fix to gate before offline capture is promoted.

**Remedy.** Separate the buttons and style Discard as destructive. Then either confirm (naming the title, amount and photo) or, consistent with the main app (F-12), hold the row for an Undo window. Keep the revision check (`public/offline-store.js:57-63,116`).

**Source.** `components/offline-capture.tsx:325-363`; Discard at 346-361 calls `store.remove` directly. `app/globals.css:243-250,2648-2651`.

### O2 · Astra P1 · Offline retry and the pending editor lose unfinished changes
**Observed** (`capture.log`, `o2-save-and-try-again.png`, `o2-pending-edit-dirty.png`):
- "Try again" is a full-width, 48 px, brighter-purple link 16 px below the 44 px "Save on this device" button. It is the most prominent control on the screen.
- Tapping it while offline reloaded a blank form with no prompt. Nothing is saved before submit (`public/offline-capture.js:152-254`; `public/offline.html:47`).
- In the pending editor, Escape closed it with no prompt. Reopening showed the old name, so the correction was dropped silently and the old version still syncs (`components/offline-entry-editor.tsx:65,74`; `components/offline-capture.tsx:377-380`).

**Classification:** Confirmed but overstated.
**Recommended severity: P2.** A few fields are lost, and the loss is immediately visible.

**Remedy.**
- Make "Try again" secondary and move it to the top, or check reachability in place.
- Keep a draft of the offline form.
- Add a dirty guard to the pending editor.

### O3 · Astra P2 · Confirmation outside the viewport; conversion stays checked
**Observed** (`capture.log`, `o3-domestic-saved-viewport.png`, `o3-fx-after-save.png`):
- At 390×844 after a save, the status sits at y −144…−92 (domestic) and its top at −374 (FX). The Save button is at y 675–719.
- After an FX save, the checkbox stays checked and "8.45 GBP" stays visible while the title and amount are cleared.
- Typing a new amount unchecks the box and recalculates (16.90 GBP). A submit without re-checking is refused, so a stale approval cannot be submitted.

**Classification:** Confirmed but overstated.
**Recommended severity: P3.** This is feedback clarity only. The worst case is a duplicate re-entry that can be deleted with Undo.

**Remedy:** a live region beside Save, and reset the FX state on success (`public/offline-capture.js:89-105,241-244`).

### O5 · Astra P1 · Payment edits lost on reload or session interruption
**Observed** (`payments.mjs`, `payments.log`, `o5-failed-confirm.png`, `o5-after-401.png`):
- **(A)** Change the amount to 2.80 and the note, then reload before review. No `beforeunload` fired, and the payment reopened as £1.00 / "Original".
- **(B)** Review, then Confirm with a SIMULATED 500. The error was shown and the form kept, with no false success. After a reload with no prompt, the edits were lost.
- **(C)** The session was really revoked. The next 5 s refresh hid the editor. The app then showed **"Create your TripTab account"**, with "Sign in" as a secondary text button. Signing in as the same account restored neither the editor nor any recovery banner.

**Causes.**
- The guard covers expense work only (`components/trip-app.tsx:2205-2213`).
- Payment fields live in component state only (`components/payment-editor.tsx:37-50`).
- A 401 clears the ledger (`components/trip-app.tsx:568-580`).
- Re-authentication nulls editors even for the same account (`components/trip-app.tsx:747-759`).

**Classification:** Confirmed but overstated.
**Recommended severity: P2.** The saved payment is never corrupted and failures are honest. The loss is a short form.

**Remedy.**
- Include payment dirtiness in the `beforeunload` guard.
- Keep same-account editors open across re-authentication.
- Store a payment recovery record using the model in §4.

### O6 · Astra P2 · Edits to photo-linked expenses are not recoverable
**Setup** (`recovery.mjs`, `recovery.log`): a real `/api/receipt` upload of a synthetic PNG, linked to the "Lunch" expense.

**Observed.**
- Both the manual and the receipt-linked edit fired `beforeunload`.
- The manual edit ("Breakfast" → "Brunch") gained a recovery banner and an `expense-edit:v1` key.
- The receipt-linked edit ("Lunch" → "Photo changes") gained no banner and no key. The server is unchanged.
- The exclusion is deliberate (`lib/unsaved-entry.ts:83-88`).

**Classification:** Confirmed but overstated.
**Recommended severity: P3** for field edits, because the browser warns. It belongs to root cause A (§3). A mobile OS kill fires no warning (UNVERIFIED on devices).

### O7 · Astra P1 · An unrelated empty form deletes a recoverable manual draft
**Observed** (`recovery.log`, `o7-draft-banner.png`, `o7-draft-gone.png`):
- **Sequence 1.** "Car hire" 124.50, then reload: the banner and key were present. Add expense, leave it untouched, press Escape: the banner and key were gone, and still gone after another reload. No prompt.
- **Sequence 2.** "Bus pass", reload, Resume, then Escape immediately: no discard prompt, the editor closed, and the banner and key were gone.

**Cause** (as Astra says).
- There is one key per account and trip (`lib/unsaved-entry.ts:13-15`).
- `closeReceiptEditor` clears it for any new-entry editor (`components/trip-app.tsx:1330-1333`).
- Resume becomes the clean baseline (`components/trip-app.tsx:3213-3215`; dirty check at 2186-2204).

**Classification:** Confirmed but overstated.
**Recommended severity: P2.** It silently defeats app-kill recovery for one unsaved expense, with no damage to posted data. Cheap fix: clear only when the closing editor's id equals the stored id, and never on an untouched form.

### R02 · Astra P2 · New receipt allocations not recoverable after refresh
**Unable to verify.** It was not run: there is no AI provider and the budget ran out. Code review agrees with the cause: receipt drafts are excluded from both recovery stores (`components/trip-app.tsx:2091`, `lib/unsaved-entry.ts:83-88`). This is root cause A.

### U10 · Astra P2 · One edit leads to two conflict decisions and a second discard
**Setup** (`u10-signout.mjs`, `u10-signout.log`, `u10-tab2-conflict.png`, `u10-tab2-after-keep-theirs.png`): two tabs on the same session, real Worker. Tab 1 renames Coffee to "First tab" and saves. Tab 2 has typed "Second tab".

**Observed.**
- Tab 2's background refresh flagged the conflict before it saved, offering exactly **one** decision, "Keep their version".
- After that choice, the name field read "First tab". Escape still raised "Discard unsaved changes? This expense hasn’t been saved…". **The second discard is confirmed. The double decision was not reproduced** in this refresh-first variant. Astra's save-first variant, which leads to a 409, was not run.

**Classification:** Partially confirmed.
**Recommended severity: P3.** It costs one extra prompt and gives misleading copy, with no data loss.

## 3. New findings (grouped by root cause)

### A. Recovery coverage is per-form and ad hoc (also the root cause of O5, O6, O7 and R02)
**OFF-NEW-1 · P3 · Session expiry discards editors on a same-account re-sign-in, and the user is steered to "Create account".**
- **Evidence:** `payments.log` C, `o5-after-401.png`.
- After a real revocation, editors disappear: they render only with a `trip` (`components/trip-app.tsx:3397,3580`).
- The landing form is "Create your TripTab account".
- `accountAuthenticated` nulls `editing` and `paymentEditor` (`components/trip-app.tsx:747-759`).
- Only new manual expenses and manual edits come back, through localStorage.
- **Remedy:** if the account id is unchanged, keep the in-memory editors and rebase them with the existing three-way merge. Default the form to Sign in.

**Note (code review, UNVERIFIED in browser): service worker updates and stale bundles.**
- **Service worker swap: benign.** `public/sw.js:28,38` uses `skipWaiting` and `claim`. There is no `controllerchange` reload, and only public assets are cached, so open forms survive a service worker update.
- **Stale bundle after a format bump.** If a deploy raises `FINANCIAL_FORMAT` (`lib/financial-format.ts:23`), the old bundle's next request gets a 426. `refuseFinancialFormat` (`components/trip-app.tsx:460-471`) then empties the ledger, which hides open editors, and asks for a reload. After the reload, only the two localStorage-backed forms survive. This is the same root cause, so it gets no separate severity.
- **Offline queue on a 426: handled correctly.** Entries are kept and retries stop (`components/offline-capture.tsx:99-105,177`).

### B. An ambiguous write outcome is reported as a plain failure
**OFF-NEW-2 · P3 · A committed save whose response is lost shows "Failed to fetch" and misleading follow-up prompts. No duplicates.**

**Evidence:** `lost-response.mjs` and `replay.mjs`, both SIMULATED lost response after a real commit. Logs: `lost-response.log`, `replay.log`. Screenshots: `lr1-lost-response-error.png`, `lr2-payment-lost-response.png`, `replay-blocked-after-edit.png`.

**What works.** No path created a duplicate expense or payment.
- An immediate re-Save or re-Confirm went through 409, fresh read, `rebaseLedger` and success, with a single copy.
- After the 5 s refresh, re-Confirm said "This payment is already recorded…" (`components/trip-app.tsx:1983-1984`).
- Re-entering the expense triggered the F-09 "Possible duplicate" prompt.
- Re-recording the payment triggered the warning "Another recorded payment has the same sender, recipient, amount and date".
- The offline replay is id-idempotent. After a lost acknowledgement, the next sync de-queued the entry with one server copy.

**Problems.**
1. **Raw error text.** The browser's untranslated "Failed to fetch" is shown both in the editor (`components/trip-app.tsx:886-888`) and in the offline panel.
2. **False discard prompt.** After the lost response, closing the editor says "This expense hasn’t been saved. Closing now loses what you entered." The expense *was* saved.
3. **Own change shown as someone else's.** Retrying a committed payment *edit* asks "The saved payment changed to Alice paid Bob £6.00… Your version records Alice paid Bob £6.00… Replace saved payment?". The values are identical and the "other" change is the user's own (`components/trip-app.tsx:1986-1988`).
4. **Stranded offline correction.** If the user edits a pending entry the server already committed, every sync returns 409 "already saved with different details… Review it before discarding" (`app/api/offline-expenses/route.ts:44-59`). The correction never reaches the server and the stale amount stays. This is safe, but stranded.
5. **Editor left open (cause not diagnosed).** In LR1b, the editor stayed open after the re-Save even though the list already showed the expense.

**Remedy.**
- Treat a `TypeError` or network error as **outcome unknown**. Re-read the ledger. If the entity id exists and equals what was sent, show "Saved"; otherwise show "Not saved".
- Skip the "Compare changed payment" dialog when the saved and proposed values are equal.
- Offer "Apply my correction as an edit" for a pending entry that is already saved but now different.

### C. Durability of the device-only queue
**OFF-NEW-3 · P2 (theoretical; not reproduced) · The offline queue sits in best-effort storage, and `persist()` is never requested.**
- `navigator.storage.persisted()` returned false (`capture.log`). No call to `navigator.storage.persist()` was found under `components/`, `lib/` or `public/`.
- The queue holds up to 50 entries and 50 MB of photos (`public/offline-store.js:90-93`). It is the only copy until sync, so it is evictable under storage pressure or by platform policy.
- The user gets no warning and has no way to detect the loss.
- **Remedy:**
  - Call `persist()` when capture is enabled.
  - Show "Saved on this device only (N pending)" next to Save.
  - Keep a pending-count sentinel so a silent loss can be explained on the next open.

**OFF-NEW-4 · P3 · Receipt-image hygiene on failed syncs.**
- With the holiday archived, sync uploaded the photo (`POST /api/receipt` 200) before the expense POST was refused with 409 (`capture.log`).
- After a lost upload response, the next sync uploads the photo again, because no `receiptId` was stored (`components/offline-capture.tsx:132-158`).
- Discarding an entry leaves its uploaded image on the server.
- Orphans are removed after 24 h (`lib/receipt-lifecycle.ts:10`), but they count toward the 500-per-user and 200-per-trip caps until then.
- **Remedy:** check that the trip is available before uploading, and delete the image on Discard.

### D. Sign-out hygiene on shared devices
**OFF-NEW-5 · P3 · Explicit sign-out leaves the new-expense draft, and by design the queued entries, on the device.**
- **Browser-verified** in `u10-signout.log`. After an explicit sign-out through the account panel, `triptab:unsaved-entry:v1:<account>:<trip>` ("Private taxi") remained. Sign-out clears saved-expense edits and the offline context only (`components/account-panel.tsx:320-323`; `lib/unsaved-entry.ts:13-30`).
- **No cross-account restore was found.**
  - Keys and queue rows are bound to the account id.
  - The server refuses a mismatched `accountId` with 409 (`app/api/offline-expenses/route.ts:34-38`).
  - `refresh()` drops another account's active context (`components/offline-capture.tsx:55-58`).
- **Remedy:** purge the account's drafts on explicit sign-out, and ask before leaving queued entries on the device.

### Checked and not found to be defects
- **Double submit** (`double-tap.mjs`, `double-tap.log`, `payments.log` E–G).
  - Two taps on Save expense, 60, 150 or 300 ms apart, created one expense each time. Enter twice also created one.
  - Two taps on Review payment did not skip the review: the Confirm button moves up 42 px, so the second tap misses it.
  - A double-click on Confirm payment recorded one payment.
  - Guards: `components/trip-app.tsx:1789,1856` and `components/payment-editor.tsx:61,134`.
- **Wrong-account offline sync** is not possible. See OFF-NEW-5.

## 4. Remediation note: Astra's recovery-ownership model
**Why the proposed key is fragile.**
- An editor-instance key cannot survive the reload or OS kill it exists for, unless the instance id is itself persisted. Persisting it just recreates a per-entity key.
- A baseline-revision key multiplies records with every refresh, and Resume may look up the wrong one.

**Simpler and safer: generalise TT-07** (`lib/unsaved-entry.ts:35-211`), which already has an account and trip prefix, an entity id, a `generation` UUID for multi-tab ownership, a logout epoch, a TTL and a size cap.
1. **Key** records by (account, trip, kind ∈ {new-expense, expense, payment, receipt-draft}, entityId). New entries use their own pre-allocated id, so several drafts can coexist; this removes the O7 single-slot problem. Each record holds {projected baseline, projected changes, savedAt, generation}.
2. **Clear** a record only on an equal server acknowledgement (or a fresh read that shows one), an explicit discard of that record, or an explicit sign-out. Never clear it on closing another or an untouched editor. A resumed record stays dirty until it is cleared.
3. **On Resume**, re-read and run the existing three-way merge (`mergeExpenseEdits` and `rebaseLedger`). For payments, require a fresh Review. Never auto-submit.
4. **Receipt kinds** store only the user-editable projection. Never store images or provider payloads; key by `receiptId` and `draftId`.
5. **Same-account editors** stay open across re-authentication. Add payment dirtiness to `beforeunload`. On mobile, the stored record is the only real protection.

## 5. Classification table

| ID | Astra | Classification | Recommended |
|---|---|---|---|
| O1 | P0 | Confirmed but overstated | P2 |
| O2 | P1 | Confirmed but overstated | P2 |
| O3 | P2 | Confirmed but overstated | P3 |
| O5 | P1 | Confirmed but overstated | P2 |
| O6 | P2 | Confirmed but overstated | P3 (root cause A) |
| O7 | P1 | Confirmed but overstated | P2 |
| R02 | P2 | Unable to verify (code review agrees) | — |
| U10 | P2 | Partially confirmed | P3 |

New findings:
- **OFF-NEW-1** (P3): session expiry discards editors and lands on "Create account".
- **OFF-NEW-2** (P3): lost response is shown as "Failed to fetch", with a false "hasn't been saved" prompt and a stranded offline correction. No duplicates.
- **OFF-NEW-3** (P2, theoretical): the queue is in best-effort storage and `persist()` is never requested.
- **OFF-NEW-4** (P3): orphaned receipt uploads.
- **OFF-NEW-5** (P3, browser-verified): sign-out leaves drafts and queued entries on the device.

## 6. Physical-device acceptance checklist (all UNVERIFIED; run on an iPhone with Safari installed to the Home Screen and running standalone, and on Android Chrome with the PWA installed; record OS and browser versions; desktop results do not substitute)
1. **Offline cold start.** Enable capture, force-quit, turn on airplane mode, then launch from the icon. Also try after a phone restart.
   - Pass: the offline capture form appears, not a browser error page.
2. **Camera photo provenance.** Use "Take Photo" (iOS) or "Camera" (Android) from the offline form.
   - Record whether the photo is saved to Photos or Gallery. This decides whether O1 and O2 lose the only copy of the receipt.
3. **Queue durability.** Queue 3 entries with photos. Then (a) leave the app unused for 8 or more days (iOS storage policy; standalone apps have their own counter), and (b) fill the device storage nearly full (Android).
   - Pass: all entries survive.
   - Also record `navigator.storage.persisted()`.
4. **OS kill while forms are dirty.** Partly fill the offline form, a new expense, an existing-expense edit, a payment edit and a receipt allocation. Open heavy apps until TripTab is killed, then return.
   - Record what is recovered for each form. No `beforeunload` fires on a mobile kill.
5. **Poor signal and lost acknowledgement.** Toggle airplane mode during the photo upload and again during the expense POST.
   - Pass: exactly one expense and one image, no entry stuck in the queue, and wording that says whether the save happened.
6. **Touch targets.** At 320–390 px, with a thumb, try to hit Edit pending, Review holiday and Discard separately.
   - Pass: VoiceOver and TalkBack announce three separate buttons, and a mis-tap does not delete without confirmation or Undo.
7. **"Try again" with a half-filled offline form.**
   - Pass: no silent loss.
8. **Share target (Android only; iOS has no Web Share Target).** Share a photo to TripTab while offline.
   - Pass: the photo is attached once, and the shared row is cleared after save.
9. **New version while a form is dirty.** Deploy a new service worker and return to the app.
   - Pass: the form survives and there is no reload loop.
   - If the money format changed, record the 426 path and what is recoverable afterwards.
10. **Session revoked mid-edit** from another device.
    - Pass: Sign in, not "Create account", is offered, and the same-account edit is restored.
11. **Shared phone.** Account A has a pending entry and an unsaved draft. Sign out, then sign in as B.
    - Pass: B never sees, syncs or restores A's data.
    - Record what of A's data remains readable on the device.
12. **Two windows** (Android multi-window or iPad Split View). Edit the same expense, then the same payment, in both.
    - Pass: one conflict decision and no lost update.
13. **Keyboard and safe areas.** With the keyboard open, in portrait and landscape, and at 200% text, check the offline Save button and its status, and the payment Confirm button.
    - Pass: all are visible.
14. **No background sync on iOS.** Confirm that entries sync only when TripTab is opened, and that the copy says so.
15. **Notification tap while an editor is dirty.**
    - Pass: the form is preserved and the route is unchanged.

**Evidence files (all in `docs/audit/independent-review-2026-12-13/evidence/offline/`):**
- Shared helpers: `lib.mjs`, `png.mjs`.
- Scripts, each with a matching `.log`: `capture.mjs`, `payments.mjs`, `double-tap.mjs`, `lost-response.mjs`, `recovery.mjs`, `u10-signout.mjs`, `replay.mjs`.
- Screenshots:
  - O1: `o1-pending-before-discard.png`, `o1-pending-after-discard.png`, `o1-archived-pending.png`, `o1-compare-main-app-delete-undo.png`
  - O2: `o2-save-and-try-again.png`, `o2-pending-edit-dirty.png`
  - O3: `o3-domestic-saved-viewport.png`, `o3-fx-after-save.png`
  - O5: `o5-failed-confirm.png`, `o5-after-401.png`
  - O7: `o7-draft-banner.png`, `o7-draft-gone.png`
  - U10: `u10-tab2-conflict.png`, `u10-tab2-after-keep-theirs.png`
  - Lost response and replay: `lr1-lost-response-error.png`, `lr2-payment-lost-response.png`, `replay-blocked-after-edit.png`
  - Double submit: `pay-dblclick-review.png`

I stopped the local Worker on port 8790 after the runs. To re-run, restart it with `--persist-to /tmp/claude-0/s/551615784971/scratchpad/state-offline`.
