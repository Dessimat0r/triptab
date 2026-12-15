# Package 1.8 · Payment destinations and invitation binding

Findings: **OPUS-06** (P1), **OPUS-07** (P1) and **C01** (P3), from the [final remediation plan](../audit/independent-review-2026-12-13/FINAL_REMEDIATION_PLAN.md#18--payment-destinations-and-invitation-binding--opus-06-c01-opus-07--m). Server lane, first package. Built on `main` at `22a8814` (package 1.2 merged). It does not touch PR #106 or the F-05 hosting question.

Evidence in this folder: [`package-1.8-evidence/`](package-1.8-evidence/): the reproduction scripts, their output before and after, the mutation run and screenshots.

**Independent review (REQUEST CHANGES on `3e54db6`).** The corrections for its seven findings are described in place below and reported finding by finding, with before-and-after evidence, in [package-1.8-review-corrections.md](package-1.8-review-corrections.md).

## 1. Root causes

| Finding | Root cause in the code before this change |
|---|---|
| OPUS-06: anyone could replace an unlinked or departed traveller's details | `writeLedger` (`lib/store.ts`) checked authorship of `payTo` only for travellers with a membership row. Every other traveller's details were open to any member, and `leaveTrip` drops the membership, so a departed traveller lost the protection too. The client's `canEditPaymentDetails` matched this ("anyone may fill in an unlinked traveller"). |
| OPUS-06: payers could not tell who set a destination | Nothing recorded who supplied `payTo` or when, and Settle up showed provider names without the handle a link opens. |
| OPUS-06: a joiner silently inherited details as their own | Invitation acceptance spread the traveller's stored fields onto the new account (`{ ...value, userId, email }`), after which the linked-account rule locked the inherited details and the UI said "Only Carol can change these". Bills had the same effect through `addConnectedMember`. |
| C01: a link for another provider became a handle | `normalisePaymentHandle` stripped only the field's own host; anything else fell through to the handle pattern, which allows dots. `revolut.me/carol` in the Monzo field became `revolut.me`, giving `monzo.me/revolut.me`. The server schema accepted it. Bank text accepted bidirectional and zero-width characters. |
| OPUS-07: a former member kept a live financial preview | `checkInvite` returned early for `used_by === caller` before the expiry check, and the preview did not check current membership. A person who left could still read the trip name, their traveller's live balances and the history snapshot through their own used link. |
| OPUS-07: unverified addresses satisfied restricted invitations | The address check compared the profile's email, which comes from registration or from the ChatGPT gateway header, neither of which proves ownership. The final `UPDATE` re-checked the same unverified value. |

## 2. What changed

### Payment destination ownership (server-enforced)

`authorisePaymentDetailsChange` in `lib/store.ts` runs for every traveller whose `payTo` differs from the stored copy, and for every removed traveller who had details (removing them and re-adding a namesake would otherwise bypass the rule). Refusals are `403` and nothing is written.

| Traveller | No details yet | Details saved: replace, extend or remove |
|---|---|---|
| Linked to an account | Only that account | Only that account. **The organiser has no override** (unchanged linked-account protection). |
| No account, never linked | Any current member | **Organiser only** |
| No account, departed, details supplied or confirmed by their own account (`payToEndorsement`) | Any current member (none exist) | **No one.** They stay as the traveller left them; the traveller can change them after joining again. |
| No account, departed, details saved before provenance existed | Any current member | **No one** (append-only history and used invitations show the traveller was once linked; nothing is guessed). |
| Any traveller, details someone else entered, later linked | n/a | The linked account only. It is asked to keep them (`confirm-payment-details`) or remove them. |
| A different account is connected to a traveller whose details another account endorsed | n/a | The details and their attribution stay; the endorsement is reset in the same write, and the new account must keep or remove them. |

"Current member" means the trip owner or an account with a membership row, as before. The decision is taken on the baseline snapshot the save is diffed against, and holds through commit because the commit statement already requires the same global or per-trip revision, the same owner, and the writer's current access. Any membership change, departure, join, ownership transfer or payment-detail change in between makes the save conflict. The tests pause real commits to show this.

### Provenance (server-controlled)

Two separate server-stamped records sit beside `payTo` (review findings 2 and 5):

* **Historical attribution, `payToSource: { by, name, at, role }`.** `by` is the supplier's traveller ID on this trip, `name` their traveller name at that moment, `at` server time, `role` `self`, `owner` or `member` (`confirmed` was written only by the reviewed draft and is still read). It is shown **as recorded**: a later rename, removal or membership change never rewrites it. The exception is account deletion, which erases the deleted person's name everywhere, including attributions.
* **Current endorsement, `payToEndorsement: { account, name, at }`.** It records the account (an ID of up to 512 characters, as everywhere else) that supplied or confirmed exactly these details. It counts only while that same account is linked to the traveller, and is removed when the details change or when a different account is connected.
* No email is stored. The account ID already sits on the linked member (`userId`); the endorsement repeats it so that it can be compared after the traveller leaves.
* The server keeps both while details are unchanged and stamps them when details change. Any value a client sends is discarded.

They are shown wherever destinations are: the payment-details panel ("Added for Carol by Mallory on 14 Dec 2026, 18:05 · Not yet confirmed by Carol"), Settle up for holidays and bills (with the handle each link opens), the join screen, and History. Details saved before this release have no `payToSource` and read "Added before TripTab recorded who sets payment details". No author or date is inferred.

### Validation (C01, review finding 4)

`lib/payment-links.ts` parses each provider's links with an explicit grammar, from the raw text and before any URL normalisation:

* A field accepts a bare handle, `@handle`, or an `http(s)` link whose host is exactly that provider's (optionally `www.`): `paypal.me/<name>[/<amount>]` or `paypal.com/paypalme/<name>[/<amount>]`, `monzo.me/<name>[/<amount>]`, `revolut.me/<name>`, `wise.com/pay/me/<name>`. A trailing slash, query string or fragment is allowed and discarded, because none of them names the recipient. An amount segment is accepted only where the provider documents one, and is discarded too.
* The following are refused, never reinterpreted: another host or provider; credentials or a port; a trailing-dot host or a look-alike host; any non-ASCII or invisible character; any `%` encoding or backslash; `.` or `..` segments; empty segments; and any other path shape.
* A handle may not be `.` or `..`, or a payment provider's own address (such as `revolut.me` in the Monzo field). The reviewed draft also refused handles that merely ended in `.com`, `.me` and so on. That heuristic is gone: such names are legitimate usernames, and their link stays on the provider's host.
* Stored handle, displayed recipient and generated link agree. `paymentLinks` builds the URL, parses it back, and offers it only if the URL's own normalised path still names the stored handle.
* Bank text may not contain control characters (other than a new line), Unicode format characters (bidirectional overrides, zero-width joiners) or default-ignorable code points (combining grapheme joiners, variation selectors, fillers, tag characters). Validation and the review rendering, which shows such characters as `[U+XXXX]`, share one definition.
* `payToProblem` runs on the server for every new or changed destination. `paymentLinks` applies the same handle check, so an older stored value that fails it is shown but not linked.
* The stored schema is unchanged, so every existing record still parses. Existing valid handles produce the same links as before.

### Inherited details

* **Invitations.** The preview returns the traveller's saved details exactly as stored, their attribution as recorded, and any reason they can't be used. Acceptance requires `paymentDetails: "keep" | "clear"` when details exist:
  * "Keep" endorses them for the joining account and leaves the attribution untouched. It is refused for details that can't be used as shown (review finding 6).
  * "Clear" removes the details, attribution and endorsement in the same write.
  * The acceptance `UPDATE` requires the stored trip to equal the previewed snapshot (`t.data = ?`), so details substituted between review and commit refuse the join. A test now shows this even when the global revision does not change (review finding 8).
* **Bills (`addConnectedMember`) and people who joined before this release.** Connecting an account keeps the details and attribution, and drops any endorsement given by a different account, in the same compare-and-swap as the link (review finding 2). The linked person then sees every destination in full (each handle with the address its link opens, and the complete bank text) inside the same group as **Keep as mine** and **Remove them** (review finding 3). Keep is `POST /api/trip {action: "confirm-payment-details", payTo}` with exactly the displayed object. It commits only while the stored trip, including exactly those details, and the caller's link to that traveller are unchanged.
* Expenses, payments, drafts, balances and history are untouched by either path. A test compares them byte for byte across a join.

### Invitations (OPUS-07)

* Expiry is checked first, for used and unused links alike (`410`).
* A used link returns `409 "already been used"` with no trip data to anyone except the current member it linked. For that member it returns only `alreadyMember` and the trip name (a way back in), never a financial preview.
* An address-restricted link needs **independently confirmed ownership of the matching mailbox**: `auth_credentials.mailbox_verified_at` (migration 0021), for the profile's current address. It is set only when the holder opens a link TripTab emailed to that address. `email_verified_at` does not count, because `setPassword` also fills it from the ChatGPT gateway's claim, and older timestamps have no recorded provenance (review finding 1). This is checked in the preview, before the write, and again inside the acceptance `UPDATE`. Wrong, unconfirmed, provider-vouched and gateway-only addresses get the same `403` text, which reveals nothing about the trip or the invited address.
* Revocation, replacement, expiry, membership, owner, open-list limit and trip-snapshot conditions in the acceptance `UPDATE` are unchanged. The tests revoke, remove the confirmation or link another account while a prepared acceptance is paused, and confirm nothing is written.
* Package 1.2's panel-identity protections are unchanged. Its browser tests pass.

### Authentication compatibility

There is no change to sign-in, sessions, ChatGPT linking, passwords or account requirements.

The ChatGPT gateway's `oai-authenticated-user-email` header is identity metadata, and F-05 (whether hosted requests are sanitised on every route) is unresolved. This package therefore **does not treat it as verified email ownership**, either directly or through the `email_verified_at` that `setPassword` derives from it. A password alone proves nothing. The only mailbox proof TripTab has is an opened confirmation or reset link, and that needs a TripTab password account. So an account that signs in only with ChatGPT (both current users) **cannot accept an address-restricted invitation**. That operation fails closed with a message suggesting a link without an address, and the invite form says so. Unrestricted invitations, the normal flow, work exactly as before.

A password account whose email a provider vouched for is now offered the confirmation link again ("To join with invitations sent to this address, open a confirmation link TripTab emails to it."). Opening it records `mailbox_verified_at`. Sign-in, recovery and the `emailVerified` flag are unchanged. If F-05 later yields dated platform evidence that the gateway email is mailbox-verified, `VERIFIED_INVITE_EMAIL` in `app/api/invite/route.ts` is the single place to widen.

## 3. Before and after

[`package-1.8-evidence/reproduce.mts`](package-1.8-evidence/reproduce.mts) drives the production routes on an isolated Miniflare D1 with synthetic accounts. It asserts nothing, so it runs unchanged on both trees.

| Scenario | Before ([log](package-1.8-evidence/before.log)) | After ([log](package-1.8-evidence/after.log)) |
|---|---|---|
| Member adds unlinked Carol's details (initial) | 200, no provenance | 200, `{by: mallory, role: member, at}` |
| Organiser replaces them | 200 | 200, provenance → organiser |
| Member Mallory replaces them with her own | **200, Carol's Monzo becomes Mallory's** | **403**, unchanged |
| `revolut.me` saved in a Monzo field (server) | **200** | **400** |
| Right-to-left override in bank text (server) | **200** | **400** |
| Member / organiser replaces departed Rae's own details | **200 / 200** | **403 / 403** |
| Former member previews their used invitation | **200 with trip name and live balances** | **409, no trip data** |
| Joiner sees inherited details in the preview | not shown | shown with provenance |
| Joiner accepts without choosing | **200, inherits Mallory's details unlabelled** | **409**, nothing written |
| Used invitation after expiry | **200** | **410** |
| Address-restricted link, ChatGPT-header email only: preview / accept | **200 / 200** | **403 / 403** |

Running the new route-level suite (`tests/payment-destinations.test.ts`) on unmodified `main` fails 17 of 22 cases. The 5 that pass are guarantees that already held and are kept as regressions: the revision fence on concurrent ledger saves, revocation before commit, and a competing claim before commit.

## 4. Regression tests

| Requirement | Test |
|---|---|
| Initial details for an unlinked traveller | `payment-destinations.test.ts` › any member may add … records who and when |
| Unauthorised replacement → 403, state unchanged | › another member cannot replace, extend or remove … (including remove-and-re-add) |
| Authorised replacement | › the organiser may replace … provenance updates |
| Linked-account protection preserved | › a linked traveller's details stay theirs alone; the organiser gains no override |
| Departed traveller protection | › a departed traveller's own details …; › details saved before provenance … protected from history |
| Cross-provider URL rejection | `payment-links.test.ts` › C01 …refused in every field; `payment-destinations.test.ts` › C01 the server refuses …; browser › pasted link for another provider is refused |
| Existing valid links | `payment-links.test.ts` › each provider accepts its own link shapes; › C01 existing valid details … keep working and are labelled |
| Provenance creation and update; client value ignored | › records who and when; › organiser may replace; › provenance a client sends is ignored |
| Inherited details: explicit keep / clear | › a joiner … must keep or remove them explicitly; › keeping inherited details … preserves history and balances; › a linked traveller can keep details … only exactly as shown; browser › joining … requires keeping or removing them |
| Expired unused and used invitations | › OPUS-07 expired invitations, used or unused …; `invite.test.ts` › expired invitations … |
| Former member reusing an invitation | › a former member cannot use their own used invitation |
| Incorrect and unverified emails | › address-restricted … wrong, unconfirmed or gateway-only address is refused; `invite.test.ts` › standalone accounts join … only after confirming |
| Successful authorised acceptance | the same two tests, after confirmation |
| Changes immediately before commit | › details substituted between review and commit; › initial add refused if the traveller joins first; › a member who leaves while their add is prepared; › losing the confirmed email, revocation or a competing join just before commit |

Route-level tests use the real route handlers on Miniflare D1 with every migration (`tests/helpers/receipt-operation-worker.ts`). Concurrency tests pause the actual commit batch, make the competing change through real routes or SQL, then release it. Every refusal compares the trip row, its revision, memberships, invitations and history count before and after. Four existing invitation tests that accepted address-restricted links with a gateway-only email now confirm the address first, and assert the unconfirmed attempt is refused.

## 5. Financial and historical compatibility

* **No change to money.** Allocation, rounding, balances, settlement suggestions, recorded payments and financial history are untouched. No financial module was edited. Joining, connecting and confirming change only the member's `payTo`, `payToSource` and `payToEndorsement`, which tests check against the stored expenses, payments and drafts.
* **Trip data: additive only.** `payToSource` and `payToEndorsement` are new optional member fields inside the existing trip JSON. There is no backfill and no rewrite of existing rows. Existing details stay exactly as stored, including unsafe legacy bank text, and are labelled as predating provenance.
* **Schema: one additive column.** Migration `0021_mailbox_verification.sql` adds nullable `auth_credentials.mailbox_verified_at`, with no backfill (review finding 1). It must be applied before this code is deployed, as with every migration; `/healthz` checks for the column. Older code ignores it.
* **Readers, imports, exports and backups.**
  * The stored schema accepts records with and without the new fields. Older cached bundles ignore and drop them on save, and the server restores both from the stored copy, so a stale client can't erase or forge them.
  * Imports go through the same stamping: a client's values are discarded, and only the importer's own traveller is endorsed (by the importer's account).
  * Both fields are excluded from the content-size budget and from MCP output, and are removed with a deleted account's details.
  * The data export and backups carry the trip JSON and tables unchanged, so the fields and the column are included and need no special handling.
* **History.** Member update events include both fields in their before/after snapshots. History shows the supplier's recorded name and the endorsement by its recorded name and time, never the account ID. Older events are unchanged.
* **Rollback.** Reverting the code is safe. Older code ignores and strips the two fields on its next save of that trip (losing only provenance and endorsement, never details), and returns to the previous, weaker rules. The column can stay; nothing older reads it. Dropping it is not required.
* **Behaviour that intentionally changes for existing data:**
  * Saved details of an unlinked traveller can no longer be changed by non-owners.
  * Details saved before this release on a traveller who has since left are frozen.
  * A handle that fails the new policy (for example `revolut.me` in the Monzo field, which was always a dead link, or `..`) is no longer turned into a link, and must be corrected before that traveller's details can be saved again.
  * Bank text containing hidden or direction-changing characters stays stored but is neither shown nor copied in Settle up, and can't be kept or confirmed until someone allowed replaces it.
  * Address-restricted invitations need a mailbox confirmed by an opened TripTab link. Existing `email_verified_at` timestamps don't qualify, so a password holder must open a fresh confirmation link, and ChatGPT-only accounts can't accept them.
  * People whose own details predate provenance, and people connected to details another account endorsed, are offered "Keep as mine" once.

## 6. Assumptions and product decisions for review

The independent review accepted decisions 1 to 4 and 7, and decision 8 from the PR. Their current form:

1. **Departed travellers' personally supplied or confirmed details are frozen, even for the organiser.** The traveller can change them after joining again. Unsafe legacy bank text on such a traveller is frozen the same way, but it is never shown, copied or endorsed.
2. **Removing a traveller with saved details** follows the replacement rule (organiser only), as a protected destination change.
3. **Bills: `addConnectedMember`** still links without asking. Endorsement now follows the account (review finding 2), so the connected person keeps or removes the details themselves.
4. **Restricted invitations fail closed** without independently confirmed mailbox ownership. Unrestricted invitations stay available to ChatGPT-only accounts.
5. **Payer notifications** about destination changes (recommended by OPUS-06) remain deferred for this private deployment. This needs the owner's explicit approval; Settle up and History show the author and the change.
6. **Handle policy, revised (review finding 4).** Domain-like usernames are accepted. Only the providers' own addresses, dot segments and the explicitly listed link shapes are policed.
7. **One-time review of older details.** Linked travellers whose own details predate provenance (including the two current users) see "Keep as mine" once, now with every destination shown in full.
8. **Cached invitation clients** from before this release get `409` with refresh guidance when accepting a link for a traveller with saved details.

**Outstanding address-restricted invitations.** After deployment, a restricted invitation whose recipient has no mailbox confirmed by an opened TripTab link can't be accepted. For ChatGPT-only recipients (both current users) that means it can't be accepted at all. **Replace link** keeps the address (it re-creates the invitation with the same `email`). To give such a recipient a link they can use, the organiser creates a new invitation for that traveller with the email field left blank. That also replaces the earlier unused link. An operator can count such invitations, read-only, with `SELECT COUNT(*) FROM invites WHERE email IS NOT NULL AND used_by IS NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now')`. This has not been run against production.
