# Package 1.8: corrections after independent review

**Reviewed head:** `3e54db66d7b0562116f6668f223a4473cd6e752d` (PR #108). **Verdict:** REQUEST CHANGES.

The corrections are made within PR #108 on `claude/dreamy-mendel-xonffr`, which has been updated to current `main` (`8fe2bd3`, packages 1.2 and 1.3). The exact corrected head SHAs and their CI results are recorded in the PR description. A document can't name the commit that contains it.

The package description, [package-1.8.md](package-1.8.md), has been revised in place to describe the corrected behaviour.

**Evidence** is in [`package-1.8-evidence/`](package-1.8-evidence/):

* `reproduce-review.mts` replays each high and medium finding against real routes in an isolated Miniflare D1 database, with synthetic accounts only.
  * `review-before.log` is its output on the reviewed tree (a worktree of `3e54db6`).
  * `review-after.log` is its output on the corrected tree.
* `mutations.mts` / `mutations.log`: 20 focused mutations that remove each new protection. Each one is detected by a named test, or is a documented layered backstop whose combined removal is detected.
* `screenshots/` (Chromium at 2x): `reviewed-3e54db6-unconfirmed-own-details-chromium.png` is the reviewed "before" for finding 3. The remaining screenshots show the corrected UI.

No production system was probed, no payment was sent and no real destination was contacted.

## Second review (REQUEST CHANGES on `ed09ed5`)

The second independent review confirmed that the four original high findings are resolved, that the concurrency protections hold, and that migration 0021 is sound. Its 20 mutations reproduced as 18 detected and 2 legitimate layered survivors. It raised one new high finding and two partially open medium findings. All three are corrected below, along with the two non-blocking UX notes where that was cheap.

### Re-review high: an endorsement could make a valid ledger unsaveable

**Problem.** Account IDs are accepted up to 512 characters (`trustedChatGPTIdentity` in `lib/auth.ts`, `accountId` in `lib/model.ts`, `addConnectedMember` in `lib/trip-lifecycle.ts`). `payToEndorsementSchema.account` allowed only 200. An account with a longer ID could accept an invitation and keep the details. After that, every save of that trip, including unrelated ones, failed with 400.

**Correction.** `lib/payment-links.ts` now exports a single `accountIdSchema` (1–512 characters). The endorsement uses it, and so does `lib/model.ts` for `userId` and `ownerId`, so a stored reference to an account can't be narrower than the accounts that exist.

**Evidence.**
* `tests/payment-destinations.test.ts`, "re-review: … longest supported ID (512)". It uses an account ID of exactly 512 characters for:
  * invitation acceptance with Keep;
  * an unrelated organiser save, and one by that account;
  * bill connection and confirmation, followed by an unrelated save;
  * a self-save followed by another save.
* With the old 200 limit restored, the test fails at the first unrelated save with `actual: 400`, which is the reviewer's result. With the fix it passes.
* `tests/payment-links.test.ts` checks the schema boundary at 512 and 513 characters.
* Mutation M19 is killed.

### Re-review medium: History rewrote supplier attribution and exposed the endorsing account

**Problem.** `components/activity-panel.tsx` resolved `payToSource.by` through today's traveller names, and rendered `payToEndorsement` through the generic object formatter, which included the account ID.

**Correction.**
* History shows `payToSource.name` as recorded, with the traveller ID for reference.
* `payToEndorsement` has its own row, "Payment details confirmed by": "{recorded name}’s own account" and its recorded time. The account ID is never shown.

**Evidence.**
* `tests/activity-renderer.test.ts`, "re-review: History shows the payment-details supplier as recorded …": the supplier is recorded as `Original` and later renamed `Renamed`, and the account ID is absent from the rendered markup.
* The test fails on `ed09ed5` and passes now.
* Mutations M20 and M21 are killed.

### Re-review medium: invisible bank characters

**Problem.** U+034F (combining grapheme joiner) and U+FE0F (variation selector) were accepted. The validation list and the review rendering were also two separate copies.

**Correction.**
* `lib/payment-links.ts` has one definition: every control character except a new line, every Unicode format character (`\p{Cf}`), every default-ignorable code point (`\p{Default_Ignorable_Code_Point}`, which covers combining grapheme joiners, variation selectors, Mongolian free variation selectors, Hangul fillers and tag characters), and the line and paragraph separators.
* `bankDetailsProblem` and the new `visibleHiddenText` both use it. `components/payment-details.tsx` re-exports the latter as `visibleText`.
* Stored text is still never rewritten. Legacy text containing these characters becomes not usable as shown: it stays readable with the code points made visible, it can't be copied, kept or confirmed, and an allowed person can replace it.

**Evidence.**
* `tests/payment-links.test.ts`, "re-review: bank text refuses every invisible or default-ignorable character …":
  * 18 representative characters are refused and revealed, including U+034F, U+FE0F, U+E0041 and U+1D173;
  * ordinary accented, currency and multi-line bank text is still accepted;
  * validation and rendering agree on every code point in the Basic Multilingual Plane and the tag block.
* Mutation M22 is killed.

### Non-blocking notes

* **Bills.** The bill people panel now receives the app's save refusal, like the holiday panel (`components/bill-people.tsx`, `components/trip-app.tsx`), so the server's reason appears there too.
* **Previously linked legacy travellers.** These may still look editable where only the server knows their membership history. The server refuses the change and its reason is shown, as the reviewer observed. Sending membership history to every client to close this gap would widen what clients learn, so it is left as is.

### Operational prerequisite: the hourly publisher

`docs/operations.md` now names `0021_mailbox_verification.sql` as the required schema level; it previously said 0020. It also states that the release adding 0021 must go through the Sites release path that applies migrations before uploading the Worker. A failing `/healthz` detects a missing column but can't order a release.

The hourly main deployment task's configuration isn't in this repository, and I can't inspect or change it. **Before merge, the owner or operator needs to confirm that the task publishes through that migration-aware path.** The publisher has not been modified.

## Summary

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High | Email verification provenance | Corrected. A new `mailbox_verified_at` records only an opened TripTab email link. Restricted invitations require it at preview, at accept and inside the commit. |
| 2 | High | Connected-member payment endorsement | Corrected. A new `payToEndorsement` is bound to an account. It is reset atomically when a different account connects. |
| 3 | High | Disclosure before confirmation | Corrected. Every destination is shown in full beside Keep as mine, and the server commits exactly what was shown. |
| 4 | High | Payment URL normalisation | Corrected. Links are parsed by an explicit grammar for each provider, the TLD heuristic is removed, and generated links are checked against the stored handle. |
| 5 | Medium | Historical attribution | Corrected. The supplier's name is shown as recorded. |
| 6 | Medium | Unsafe legacy bank details | Corrected. They are preserved, but can't be copied, kept or confirmed. The problem is explained, and an authorised person can replace them. |
| 7 | Low | UI and server lock consistency | Corrected. The client uses the server's rules and shows the server's refusal. |
| 8 | Tests | Commit conditions, mutations | Added. |

None of the seven findings is deferred.

## Finding 1 (high): email verification provenance

**Problem.** `setPassword` (`lib/auth.ts`, the `INSERT … ON CONFLICT` near line 491) sets `email_verified_at` from the ChatGPT gateway's claim (`providerVerified`). The invitation check accepted any non-null `email_verified_at`, so an address vouched for only by identity metadata counted as proven mailbox ownership.

**Every path that touches verification:**

| Path | Sets `email_verified_at` | Proves the mailbox | Now sets `mailbox_verified_at` |
|---|---|---|---|
| `setPassword` with a gateway email (`lib/auth.ts` ~491) | from the provider claim, kept with `COALESCE` | no | no |
| `verifyEmail`, an opened `/#verify-email=` link (`lib/auth.ts` ~575–595) | yes (`COALESCE`) | yes | yes |
| `resetPassword`, an opened reset link (`lib/auth.ts` ~621–637) | yes (`COALESCE`) | yes | yes (`COALESCE`) |
| `claimUnverifiedCredential` (`lib/auth.ts` ~535) | no; it removes an unverified squatting credential, as before | n/a | n/a |
| Historical rows | provenance unknown | unknown | **not backfilled**, so they don't qualify |
| Profile snapshot (`lib/auth.ts` ~208, ~289) | read only | n/a | read as `mailboxConfirmed` |

**Correction.**

* **Schema.** `db/schema.ts`, `drizzle/0021_mailbox_verification.sql`: a nullable `auth_credentials.mailbox_verified_at`. It is additive, has no backfill, and older code ignores it.
* **Verify links.** `verifyEmail` sets the column once, and only for the mailbox the token was sent to (`… AND mailbox_verified_at IS NULL`). It then deletes the remaining verify tokens.
  * The existing "verified" audit fires only when `email_verified_at` was previously empty.
  * A new `mailboxConfirmed` audit records the new proof.
* **Requesting a link.** `requestVerification` now treats a vouched-but-unconfirmed address as still needing a link.
* **Invitation check.** `VERIFIED_INVITE_EMAIL` (`app/api/invite/route.ts:75`) requires `verified.mailbox_verified_at IS NOT NULL` for the profile's current email. The same SQL fragment is used in three places:
  * the preview;
  * the pre-write check;
  * the acceptance compare-and-swap.
* **Messages.** The refusal is unchanged in kind and still reveals nothing, but its text now says how to qualify.
* **Account screens.**
  * The account security panel offers "To join with invitations sent to this address, open a confirmation link TripTab emails to it." to password holders whose mailbox isn't confirmed.
  * Account activity shows the new field.
* **Unchanged.** A password is never treated as verification. Sign-in, recovery and `emailVerified` are unchanged. No account is invalidated, migrated or asked to relink. Both current users keep ChatGPT sign-in. Unrestricted invitations are unaffected.

**Evidence.**

| Step | Before (`3e54db6`) | After |
|---|---|---|
| ChatGPT identity adds a password: `email_verified_at` / `mailbox_verified_at` | set / no such column | set / **not set** |
| Restricted invitation for that address: preview | 200 | **403** |
| Restricted invitation for that address: accept | 200 | **403** |

Tests:

* `tests/invite.test.ts:786`: the real `set_password` gives 403, then `request_verification`, then the real `verify_email` link, then acceptance.
* The restricted-email test in `tests/payment-destinations.test.ts` adds a "vouched" account with `email_verified_at` only, which is refused.
* The standalone restricted test in `tests/invite.test.ts` now verifies through the real emailed token.

Mutations M2, M3 and M4 are killed.

## Finding 2 (high): connected-member payment endorsement

**Problem.** "Confirmed" was recorded against the traveller ID (`payToSource.role = 'confirmed'`, `by = <traveller>`). When a different account was later connected to that traveller, the details were presented as that new account's own choice. The original supplier was also overwritten.

**Correction.** Attribution and endorsement are now separate fields:

* `payToSource` is the historical supplier. It is never rewritten by keeping or confirming.
* `payToEndorsement: { account, name, at }` records which account supplied or confirmed exactly these details (`lib/payment-links.ts`, `payToEndorsementSchema`). `paymentDetailsEndorsed(member)` is true only while `endorsement.account === member.userId`.

Where it is maintained:

* **Saves.** `stampPaymentDetails` (`lib/store.ts:628`) keeps an endorsement while the details are unchanged and the same account is linked, or no account is linked (a departed traveller). Any other change removes it. A self-save endorses for the saver's own account.
* **Bill connections.** `addConnectedMember` (`lib/trip-lifecycle.ts:450`) deletes an endorsement from a different account inside the same compare-and-swap as the link, so membership and endorsement change atomically.
* **Keep as mine.** `confirmPaymentDetails` (`lib/trip-lifecycle.ts:218`) and the invitation "keep" path set an endorsement for the caller's account and leave attribution untouched.
* **Freeze rule.** Departed travellers' protection (`authorisePaymentDetailsChange`, `lib/store.ts:601`) now freezes details that an account endorsed. It also accepts the reviewed draft's `self`/`confirmed` sources for compatibility.
* **Account deletion.** `lib/account-security.ts` removes the endorsement along with the details.
* **Display.** The connected person sees "· Not yet confirmed by Pat" and the Keep as mine / Remove choice. Unconfirmed details are never shown as endorsed.

**Evidence.** Pat's details are entered by the organiser, endorsed by Mallory, Mallory leaves, then Carol is connected:

| After Carol connects | Before | After |
|---|---|---|
| Attribution | `{by: b-pat, name: Pat, role: confirmed}` (supplier lost) | `{by: b-alice, name: Alice, role: owner}` |
| Endorsement | not recorded | none |
| Presented as Carol's own choice | **true** | false |
| Text | "Confirmed by Pat when joining" | "Added for Pat by Alice (organiser) … · Not yet confirmed by Pat" |

Tests in `tests/payment-destinations.test.ts`:

* Line 450 covers departure (frozen), reconnection of the same account (endorsement kept), connection of a different account (reset, then a fresh confirmation), and removal.
* Line 493 covers concurrency: a confirmation paused at commit while the membership changes, and a connection paused while details change. Each loser is refused and nothing is half-applied.

Mutations M5–M8 are killed.

## Finding 3 (high): complete disclosure before confirmation

**Problem.** Keep as mine was shown with a summary rather than the full details. See `screenshots/reviewed-3e54db6-unconfirmed-own-details-chromium.png`.

**Correction.**

* **Shared list.** `PaymentDestinationList` (`components/payment-details.tsx:67`) renders every method with its stored handle and the exact host and path its link opens, plus the complete bank text (pre-wrapped, with hidden characters made visible as `[U+XXXX]`).
* **Where it appears.** The same component is used inside the Keep as mine group and on the invitation join screen, which is the reference design. It stays compact on mobile and adds no new dialog.
* **What the client sends.** The POST carries exactly the displayed `payTo` object.
* **What the server accepts.** It commits only if the stored trip still equals the snapshot (`t.data = ?`). Different details mean a refusal.

**Evidence.**

* Screenshots: `unconfirmed-own-details-chromium.png` (after) and `join-inherited-details-chromium.png`.
* Browser test `tests/browser/payment-destinations.spec.ts:94` asserts that every handle, address and bank line is visible beside the buttons, and that the request body equals what is shown.

Mutations M9 and M10 are killed.

## Finding 4 (high): payment URL normalisation

**Problem.** `new URL()` normalisation and loose path handling let several inputs produce the wrong recipient:

* `monzo.me/..` became the handle `..`;
* `monzo.me/alice/extra` became `alice`;
* `monzo.me/./alice` became `.`.

A stored `..` produced the link `https://monzo.me/../10.00`, which the browser resolves to a different page. Meanwhile a common-TLD heuristic rejected legitimate usernames such as `carol.example.com`.

**Correction.** `lib/payment-links.ts`:

* **Link shapes.** Each provider lists its documented link shapes explicitly as `links: [{host, prefix}]` and `amountSegment`. `linkRecipient` (line 64) parses the raw text with no URL normalisation, and requires:
  * an exact host (or `www.`);
  * the exact prefix;
  * one recipient segment;
  * an optional amount segment only where the provider documents one;
  * at most one trailing slash.

  Query strings and fragments are discarded.
* **Always refused, never reinterpreted:**
  * non-ASCII characters, `%` encodings and backslashes;
  * credentials and ports;
  * dot segments and empty segments;
  * any other host;
  * any other path shape.
* **Handles.** `normalisePaymentHandle` (line 87) treats a bare `name` or `@name` as a handle. The handle check refuses dot segments and the providers' own addresses. The TLD heuristic is removed, because it wasn't demonstrably necessary and rejected valid names.
* **Generated links.** `paymentLinks` (line 133) parses each URL it builds and offers it only if the recipient segment still equals the encoded stored handle (`builtRecipient`). A legacy stored `..` is therefore shown but not linked.
* **Server.** `payToProblem` runs on every new or changed destination.

**Evidence.**

| Input | Before | After |
|---|---|---|
| `monzo.me/..` | `..` | refused |
| `monzo.me/alice/extra` | `alice` | refused |
| `wise.com/pay/me/alice/extra` | `alice` | refused |
| `monzo.me/./alice` | `.` | refused |
| `..` | `..` | refused |
| `carol.example.com` (Revolut username) | refused | accepted |
| Server saves Monzo `..` | 200, link `https://monzo.me/../10.00?d=x` | 400, no link |
| Server saves Revolut `carol.example.com` | 400 | 200 |

Tests:

* `tests/payment-links.test.ts:70` covers each refusal class and each accepted documented form (with and without `www.`, trailing slash, amount, query and fragment). It also checks that handle, displayed recipient and link agree for every provider.
* The server C01 test in `tests/payment-destinations.test.ts`.

Mutations M11b and M12–M15b are killed. M11 and M15 alone survive by design: the character class and the dot-segment handle check also cover those cases.

## Finding 5 (medium): historical attribution

**Problem.** Attribution looked up the supplier's current name, so a rename rewrote history.

**Correction.**

* `paymentSourceText` (`lib/payment-links.ts:212`) renders `payToSource.name`, the name recorded at the time. Membership changes and renames don't alter it, and endorsement is rendered separately.
* Account deletion is the only exception: it replaces the deleted person's recorded name with the deleted-account placeholder, consistent with erasure elsewhere.

**Evidence.**

* After a rename the text reads "Added for Erin by Mallory (renamed)" before the fix and "Added for Erin by Mallory" after it.
* Tests: `tests/payment-links.test.ts:119` and browser `tests/browser/payment-destinations.spec.ts:144`.
* Mutation M16 is killed.

## Finding 6 (medium): unsafe legacy bank details

**Problem.** Bank text stored before validation, containing bidirectional overrides or invisible characters, could still be copied, kept or confirmed.

**Correction.**

* **Detection.** `bankDetailsProblem` (`lib/payment-links.ts:109`) is part of `payToProblem`. The stored text is preserved and never silently sanitised.
* **Settle up.** It shows a warning in place of the text and offers no copy button.
* **Review screens.** The review and join screens show the text with hidden characters made visible, explain the problem, and offer only Remove.
* **Server.** The server refuses keep and confirm with 409 "These payment details can't be kept as they are. … Replace or remove them instead."
* **Who can fix it.** The people allowed to change those details can replace them.

**Evidence.**

* Keeping such text returned 200 and presented it as the person's own choice before the fix. After the fix it returns 409 and is not presented as their own.
* Screenshots: `unsafe-bank-settle-up-chromium.png` and `unsafe-bank-review-chromium.png`.
* Tests: `tests/payment-destinations.test.ts:527` and browser `:118`.
* Mutations M17 and M18 are killed.

## Finding 7 (low): UI and server lock consistency

**Correction.**

* **Lock rule.** `canEditPaymentDetails` now uses the same departed-traveller rule as the server (`paymentDetailsLeftByTraveller`, including the reviewed draft's compatibility case).
* **Refusals.** When the server refuses a change that the client allowed because it lacks history, the server's own reason is shown beside the details, not a generic error (`components/payment-details.tsx:150`).
* **Server.** It is unchanged and remains authoritative.

**Evidence.**

* Screenshot: `server-refusal-shown-chromium.png`.
* Test: browser `tests/browser/payment-destinations.spec.ts:155`.

## Finding 8: commit-condition and mutation tests

* **Unchanged-revision test.** The reviewer's additional unchanged-revision test was not present on any branch or in the PR comments, so an equivalent was written. `tests/payment-destinations.test.ts:556` substitutes the stored trip data directly between review and commit, leaving `sync_state` unchanged (asserted). Both the invitation acceptance and Keep as mine are then refused.
* **Concurrency.** Real-route, isolated-database tests pause commits with the worker test hooks: `tests/payment-destinations.test.ts:493` and the existing race tests.
* **Mutation results.** `mutations.log`, all 20 detected or documented as layered.

## Product decisions retained

| Decision | Status |
|---|---|
| Departed travellers' personally supplied or confirmed details are frozen | Retained. "Personally confirmed" now means endorsed by the traveller's own account. |
| Deleting a traveller with details is a protected change | Retained |
| Automatic bill linking | Retained. Endorsement is reset for a different account. |
| Restricted invitations fail closed without independent mailbox verification | Retained and strengthened |
| Unrestricted invitations stay available to ChatGPT-only accounts | Retained |
| One-time review of older details | Retained, with full disclosure |
| Cached invitation clients get refresh guidance | Retained |
| Payer notifications deferred | Retained. **Requires the owner's explicit approval.** |

**Outstanding address-restricted invitations.** After deployment, a restricted invitation can be accepted only by an account whose mailbox has been confirmed through an opened TripTab link. Both current users sign in only with ChatGPT, so neither can accept one.

**Replace link** re-creates an invitation with the same address, so it doesn't help. The organiser must create a new invitation for that traveller with the email field left blank; this also replaces the earlier unused link.

An operator can count affected invitations, read-only:

```sql
SELECT COUNT(*) FROM invites
WHERE email IS NOT NULL AND used_by IS NULL
  AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now');
```

This was not run against production.

## Financial and integration safeguards

* **Money.** Allocations, payments, balances, settlement suggestions and historical rules are untouched. No financial module was edited. Tests compare expenses, payments and drafts byte for byte across joins.
* **Base.** The branch was updated by merging current `main` (`8fe2bd3`) with no conflicts. Package 1.2 (invitation panel binding) and package 1.3 (Whole bill presence) are preserved, and their tests are part of the full suite.
* **Schema and rollback.**
  * Migration 0021 adds one nullable column. Apply it before deploying, as for every migration; `/healthz` checks for it.
  * Rollback means reverting the code. The column can stay, because older code doesn't read it.
  * Older code strips `payToEndorsement` on its next save of a trip, losing only endorsement, never details.
  * No data rewrite is needed in either direction.
* **Stale clients.** Older bundles drop the new member fields on save. The server restores them from the stored copy, so a stale client can neither erase nor forge an endorsement. Cached invitation clients that don't send a payment choice get 409 with refresh guidance.
* **Imports, exports and backups.**
  * Imports pass through `stampPaymentDetails`. Client-supplied provenance is discarded, only the importer's own traveller is endorsed, and imported unsafe destinations are refused.
  * Exports and backups carry the trip JSON and tables unchanged. MCP output strips both fields.
* **Other open PRs.**
  * #106 (F-05, ChatGPT sign-in preservation) also edits `lib/auth.ts`, `lib/store.ts` and `lib/ui-copy.json`. Its edits cover identity resolution (`executionGrant`, `resolveIdentity`, `authSnapshot`). This package changes only the email-verification functions and adds one column to the profile snapshot query, so any conflict would be textual and adjacent, not semantic. This package changes no sign-in arrangement and relies on no F-05 outcome. `VERIFIED_INVITE_EMAIL` stays the single place to widen if F-05 later proves gateway mailbox verification. Whichever of the two merges second must be rebased and its auth tests rerun.
  * #105 (independent financial oracle) and #109 (package 1.5, amount entry) share no source files with this package.
  * Migration numbering: 0021 is the next free number on `main`. If another PR lands a 0021 first, this one will be renumbered before merge.

## Verification

Run on the corrected tree before pushing. CI results for the pushed head are in the PR description.

* Targeted: `tests/invite.test.ts`, `tests/payment-destinations.test.ts`, `tests/payment-links.test.ts`, and the auth, account, recovery, health, migration, profile and backup test files.
* Real-route isolated-database concurrency tests (above).
* Mutation run (`mutations.log`).
* Full `npm test`, `tsc --noEmit`, `npm run lint`, production build.
* Playwright Chromium (full suite) locally. WebKit runs in CI.

Not done, as instructed: no production probing, no change to authentication arrangements, no merge, no deploy, no change to the hourly publisher, no start on package 1.9.
