# Private access for two existing TripTab accounts

**Draft only. Do not activate without product-owner approval, independent
security review and an authorised staging rehearsal.** This procedure is
for two existing people who currently enter through ChatGPT. It does not
open registration or change Site visibility. The [F-05 hold](f05-authentication.md)
still applies.

Keep Sites private to the intended pair. Sites may prompt for ChatGPT first.
The app then checks a TripTab password or existing independent session. A
successful Sites prompt alone cannot identify someone to this build. If
ChatGPT-only access must continue, stop here until that boundary is verified.

## Before changing anything

1. Record the decision, owner and review date. Get the staging operator's
   authorisation and test on isolated synthetic data. Rehearse restoration.
   No production access is authorised by this document.
2. Independently verify each person's ownership and current mailbox over an
   established private channel. Confirm their canonical **TripTab profile ID**
   and normalised email against authorised records. A provider link may point
   to a different profile ID. Never infer ownership from a header, a matching
   email, a handle, a trip invitation or an old link. Stop for a missing,
   deleted, ambiguous or contested account. Never share passwords.
3. Inventory pre-existing credentials, verification, active sessions, owner
   pins, push subscriptions, memberships and unfinished sync work. Investigate
   any unexpected credentials or links separately. Test both accounts' access
   to the expected trips before cutover. Preserve unsynced data on each device.
   Existing independent password users keep their passwords. A setup code
   cannot replace an existing password.

## Rehearse on the separate private staging Site

Use the [separate staging resources](testing-and-staging.md). Provision two
synthetic profiles in the authorised staging fixture, with distinct normalised
addresses and a shared trip. Keep one unrelated test account outside the pair.
Sites IDs vary by Site. Never copy live identifiers, codes or credentials to
staging. A new empty database is not a provisioned pair.

1. On a trusted local machine with Node 24 and locked dependencies installed,
   run the offline helper from the project root in a private terminal.

   ```sh
   npx --no-install tsx scripts/private-setup.ts
   ```

   Enter the two profile IDs. For each account with **no password**, enter
   its independently confirmed email. Leave the email blank for an existing
   password account. The utility makes no network calls or database changes.
   It creates a restricted directory under the ignored `.sites-runtime/`.
   Keep every file private and out of the source tree sent to Sites.
2. Set **server runtime secrets** in the isolated environment using the
   contents of the matching files. Never use public build variables.

   | Setting | Lifetime and purpose |
   | --- | --- |
   | `TRIPTAB_PRIVATE_ACCOUNT_IDS` | Required. A JSON array of exactly two distinct canonical IDs. Missing or malformed configuration denies access. Keep it after setup. |
   | `TRIPTAB_PRIVATE_SETUP` | Temporary. Account-bound digests and expiration times only. Omit or remove when neither person needs setup. Setup fails closed without it. |

   Restart with the reviewed candidate only after separate deployment approval.
   Retire older Workers, preview paths and scheduled handlers. A passing
   `/healthz` checks storage and schema only.
3. Deliver each `code-1` or `code-2` only to the corresponding verified
   person, privately. Do not put codes in chat, logs, URLs or Site variables.
   Each person chooses **I have a setup code**, enters their own email and
   code, and creates a separate password. The code expires after one hour.
   The credential is inserted once against the existing ID. Setup revokes old
   sessions for that account and clears outstanding email tokens. It leaves
   the email unverified until mailbox verification. No trip or receipt moves.
4. Have each person run a fresh password sign-in separately (do not count the
   setup response or an existing cookie). Record pass/fail for the same
   canonical profile, expected trip memberships, authorised photos, saves
   and pinned owner access. Require two passes before cutover; this checklist
   is not evidence of either live account's readiness. Confirm denial
   for the unrelated account, expired sessions, reused codes, unauthenticated
   registration and private MCP tools. Recheck invitation handoff. Verify
   mailbox recovery where configured. Retain redacted results per F-05.
5. Remove the temporary setting and securely discard the code files.
   Recheck login for both users. If one code expires, prepare only that
   person's setup again while retaining both IDs. Replacing the temporary
   setting invalidates earlier unused codes once old instances are drained.
   If a code leaks, withdraw setup immediately and investigate any redemption.

If any check fails, stop rollout. Preserve existing IDs, credentials and
financial data. Isolate affected traffic and roll forward on reviewed
session-only code. Never restore trust in raw identity headers. Do not
self-register a replacement account, overwrite a credential or transfer an
owner pin to work around a failed check.
