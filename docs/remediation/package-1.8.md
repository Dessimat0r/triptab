# Package 1.8 · Payment destinations and invitation binding

Findings: **OPUS-06** (P1), **OPUS-07** (P1) and **C01** (P3), from the [final remediation plan](../audit/independent-review-2026-12-13/FINAL_REMEDIATION_PLAN.md#18--payment-destinations-and-invitation-binding--opus-06-c01-opus-07--m). Server lane, first package. Built on `main` at `22a8814` (package 1.2 merged). It does not touch PR #106 or the F-05 hosting question.

Evidence in this folder: [`package-1.8-evidence/`](package-1.8-evidence/): the reproduction script, its output before and after, and screenshots.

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
| No account, departed, details saved or confirmed with their own account | Any current member (none exist) | **No one.** They stay as the traveller left them; the traveller can change them after joining again. |
| No account, departed, details saved before provenance existed | Any current member | **No one** (append-only history and used invitations show the traveller was once linked; nothing is guessed). |
| Any traveller, details someone else entered, later linked | n/a | The linked account only. It is asked to keep them (`confirm-payment-details`) or remove them. |

"Current member" means the trip owner or an account with a membership row, as before. The decision is taken on the baseline snapshot the save is diffed against, and holds through commit because the commit statement already requires the same global or per-trip revision, the same owner, and the writer's current access. Any membership change, departure, join, ownership transfer or payment-detail change in between makes the save conflict. The tests pause real commits to show this.

### Provenance (server-controlled)

Each traveller with details gets `payToSource: { by, name, at, role }`:

* `by`: the supplier's traveller ID on this trip, `name`: their traveller name at the time, `at`: server time, `role`: `self`, `confirmed`, `owner` or `member`.
* No account ID or email is stored.
* The server keeps the stored value while details are unchanged and stamps a new one when they change. Any value a client sends is discarded.

It is shown wherever destinations are: the payment-details panel ("Added for Carol by Mallory on 14 Dec 2026, 18:05"), Settle up for holidays and bills (with the handle each link opens), the join screen, and History ("Payment details added by"). Details saved before this release have no `payToSource` and read "Added before TripTab recorded who sets payment details". No author or date is inferred.

### Validation (C01)

`lib/payment-links.ts` now has an explicit per-provider policy:

* A field accepts a bare handle, `@handle`, or an `http(s)` link on that provider's own host (`paypal.me/` or `paypal.com/paypalme/`, `monzo.me/`, `revolut.me/`, `wise.com/pay/me/`). Any other scheme, host or path is refused, never reinterpreted.
* A handle may not be a web address (ending in a common top-level domain) or contain a payment provider's address.
* Bank text may not contain bidirectional overrides, zero-width or other invisible control characters (new lines are allowed).
* `payToProblem` runs on the server for every new or changed destination. `paymentLinks` applies the same handle check, so an older stored value that fails it is shown but not linked.
* The stored schema is unchanged, so every existing record still parses. Existing valid handles produce the same links as before.

### Inherited details

* **Invitations.** The preview returns the traveller's saved details with their provenance. Acceptance requires `paymentDetails: "keep" | "clear"` when details exist. "Keep" stamps `role: "confirmed"`. "Clear" removes them in the same write. The acceptance `UPDATE` already requires the stored trip to equal the previewed snapshot (`t.data = ?`), so details substituted between review and commit refuse the join (tested with a paused commit).
* **Bills (`addConnectedMember`) and people who joined before this release.** The linked person sees "Someone else entered these payment details for you…" with **Keep as mine** and **Remove them**. Keep is `POST /api/trip {action: "confirm-payment-details", payTo}`. It commits only while the stored trip, including exactly those details, and the caller's link to that traveller are unchanged.
* Expenses, payments, drafts, balances and history are untouched by either path. A test compares them byte for byte across a join.

### Invitations (OPUS-07)

* Expiry is checked first, for used and unused links alike (`410`).
* A used link returns `409 "already been used"` with no trip data to anyone except the current member it linked. For that member it returns only `alreadyMember` and the trip name (a way back in), never a financial preview.
* An address-restricted link needs a **TripTab-confirmed** matching email: `auth_credentials.email_verified_at` set, for the profile's current address. This is checked in the preview, before the write, and again inside the acceptance `UPDATE`. Wrong, unconfirmed and gateway-only addresses get the same `403` text, which reveals nothing about the trip or the invited address.
* Revocation, replacement, expiry, membership, owner, open-list limit and trip-snapshot conditions in the acceptance `UPDATE` are unchanged. The tests revoke, remove the confirmation or link another account while a prepared acceptance is paused, and confirm nothing is written.
* Package 1.2's panel-identity protections are unchanged. Its browser tests pass.

### Authentication compatibility

There is no change to sign-in, sessions, ChatGPT linking, passwords or account requirements.

The ChatGPT gateway's `oai-authenticated-user-email` header is identity metadata, and F-05 (whether hosted requests are sanitised on every route) is unresolved. This package therefore **does not treat it as verified email ownership**. The verification flow that does exist requires a TripTab password. So an account that signs in only with ChatGPT (both current users) **cannot accept an address-restricted invitation**. That operation fails closed with a message suggesting a link without an address, and the invite form now says so. Unrestricted invitations, the normal flow, work exactly as before. If F-05 later yields dated platform evidence that the gateway email is verified, `VERIFIED_INVITE_EMAIL` in `app/api/invite/route.ts` is the single place to widen.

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

* **No change to money.** Allocation, rounding, balances, settlement suggestions, recorded payments and financial history are untouched. No financial module was edited. Joining and confirming change only the member's `payTo`/`payToSource`, which a test checks against the stored expenses, payments and drafts.
* **Additive data only.** `payToSource` is a new optional member field inside the existing trip JSON. There is no migration, no backfill and no rewrite of existing rows. Existing details stay exactly as stored and are labelled as predating provenance.
* **Readers.** The stored schema accepts records with and without the field. Older cached bundles ignore and drop it on save, and the server restores it from the stored copy, so a stale client cannot erase or forge provenance. The field is excluded from the content-size budget, from MCP output and from deleted accounts' members.
* **History.** Member update events now include `payToSource` in their before/after snapshots. Older events are unchanged.
* **Rollback.** Reverting the code is safe. Older code ignores and strips `payToSource` on its next save of that trip (losing only provenance, never details), and returns to the previous, weaker rules. There is no schema to roll back.
* **Behaviour that intentionally changes for existing data:**
  * Saved details of an unlinked traveller can no longer be changed by non-owners.
  * Details saved before this release on a traveller who has since left are frozen.
  * A handle that fails the new policy (for example `revolut.me` in the Monzo field, which was always a dead link) is no longer turned into a link, and must be corrected before that traveller's details can be saved again.
  * Address-restricted invitations cannot be accepted by ChatGPT-only accounts.
  * People whose own details predate provenance are offered "Keep as mine" once.

## 6. Assumptions and product decisions for review

1. **Departed travellers' own details are frozen, even for the organiser.** This is the strictest reading of "retain their protection". The alternative is to let the organiser remove (not replace) them. Removal cannot redirect money, but it is still a change made on someone else's behalf.
2. **Removing a traveller with saved details** follows the replacement rule (organiser only). Without this, a member could delete and re-add a namesake.
3. **Bills: `addConnectedMember`** links an existing person without asking them, so their details are flagged as unconfirmed until they keep or remove them, rather than blocking the link or clearing the details.
4. **Restricted invitations and ChatGPT-only accounts** fail closed, as required, until F-05 provides evidence or ChatGPT users gain a verification path that needs no password. The form says so.
5. **Notifying payers when a destination changes** (recommended by OPUS-06) is not included. Settle up and History show the change and its author.
6. **Handle policy.** A handle ending in a common top-level domain (`.me`, `.com`, `.co`, `.uk`, `.io` …) is treated as a web address. A genuine username of that shape would need to be entered differently; none of the four providers documents such usernames.
7. **Existing confirmation prompt.** Linked travellers whose own details predate provenance (including the two current users) see "Keep as mine" once. This is the price of not attributing older details to anyone.
