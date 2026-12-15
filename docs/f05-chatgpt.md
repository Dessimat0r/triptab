# L1 / F-05 · preserve ChatGPT access

**2026-12-14 UTC · DRAFT · Gate A and Gate B blocked. Do not merge or publish.**

Reviewed [plan §3, L1](audit/independent-review-2026-12-13/FINAL_REMEDIATION_PLAN.md), [acceptance matrix F-05](audit/independent-review-2026-12-13/RELEASE_ACCEPTANCE_MATRIX.md) and [#103](https://github.com/Dessimat0r/triptab/pull/103) at 19fedf16 against main 18d29e24. The owner's decision rules out provider suspension and first-password recovery. This draft retains the private account restriction, notification filtering and receipt queue correction. It leaves #104 and #105 separate.

**Decision requested.** Keep current access unchanged while the owner obtains Dispatch guarantees and arranges isolated testing (preferred), or pursue independent client eligibility and a verified subject crosswalk in parallel. Neither path is cleared for rollout. Confirmed hosted impersonation would be P0. No such result has been established.

## What is known

Official OpenAI Sites plugin references read 2026-12-14 (installed Sites skill, references/identity-and-secrets.md, “Request Identity”, “Sign-In”, “Service Access”, and references/site-mcp-server.md, “Sites authenticates MCP requests”). This is a reading date. Obtain a dated written platform assurance for the actual environments before sign-off.

| Surface | Documented or observed | Still required |
| --- | --- | --- |
| Browser | Dispatch owns /signin-with-chatgpt, /signout-with-chatgpt and /callback. Private Sites require authentication. Signed-in requests carry oai-authenticated-user-id, stable within one Site and different across Sites. | Confirm actual audience, aliases, redirects and identity provenance on the target configuration. Never copy staging subjects to production. |
| API and Worker | build/sites-worker.ts forwards fetch to the framework. The Worker reads identity metadata without independent signature validation. In local simulation, supplying a matching subject suffices. | Prove universal removal or overwrite of untrusted metadata including duplicates, and exclusive ingress. Obtain platform routing evidence covering direct Worker URLs, internal bindings and alternate hosts. Local acceptance demonstrates reliance, not a live bypass. |
| Preview | build/sites-vite-plugin.ts implements development simulation. | Separately attest managed preview identity, routing, audience and storage isolation. Exclude preview access to production resources. |
| Service | Dispatch consumes its service credential. It supplies no visitor identity or connected-app consent. | Verify that service requests cannot assert visitor metadata or access private data. Scheduled maintenance uses persisted grants and no browser principal. |
| MCP | Sites documents caller authentication, Site view permission and forwarded Site identity on /mcp. | Confirm equivalent sanitisation and subject scope. Exercise tool calls separately from discovery. |

### Application boundary

* lib/site-access.ts reads server-only TRIPTAB_PRIVATE_ACCOUNTS as exactly two distinct [Site subject, canonical profile ID] pairs, for example `[["synthetic-a","synthetic-a"],["synthetic-b","profile-b"]]`. Missing or malformed configuration blocks private access and receipt resumption. Never commit real values. This is an authorisation check. A matching header on an untrusted path would still be accepted.
* app/api/auth, lib/store.ts (owner and ensureProfile, including FX and receipt routes), and app/mcp pass that policy into the same auth snapshot. Existing auth_links take precedence. Legacy same-ID resolution requires an existing live profile without disconnected credentials. The configured pair must agree with that lookup. No provisioning, relinking or profile updates on sign-in. Names and addresses come from storage. Neither proves ownership. Private requests require ChatGPT even with an old password cookie. Registration, password actions and link changes are rejected. Anonymous status and logout can clear browser state without issuing a session. The remaining general auth helpers support historical tests and must not be exposed by new handlers without the Site policy.
* Trip membership and receipt permissions still apply after identity resolution. Existing shared settings stay pinned to their canonical owner. Email-based first setup is unavailable. If the pin is missing, stop and investigate. Receipt plan authorization is a separate permission. Review outstanding execution grants and old sessions before release. The queue filters canonical users before LIMIT and preserves grant, membership and commit checks.
* No D1 migration, R2 rewrite, account merge, owner transfer or credential setup. tests/f05.test.ts exercises local Miniflare D1/R2 with a linked and a same-ID profile, a control, read isolation, a shared photo, logout marker and resume, immutable account/trip/settings snapshots, denied actions and a completed background reading behind three excluded jobs. Other multi-user suites substitute fixture policy. No test proves real ChatGPT authentication or actual account continuity.

## Targeted review correction · 2026-12-15

After integrating #104 at `22a88141`, the reproduction commit `baf581cc` failed two checks in `npx tsx --test tests/private-notifications.test.ts`. Twenty older excluded rows left both eligible summaries pending (0 delivered, expected 2). A mixed batch delivered 13 instead of 20. At `958ddf4`, the same cases delivered both summaries and drained the mixed queue in batches of 20, 5 and 0. Excluded history stayed intact. See [notification operations](operations.md#signout-and-notification-delivery) for configuration behaviour.

The private route tests use synthetic subjects and isolated storage. They cover invitation creation and acceptance, recipient isolation, and account deletion including loss of the provider link before commit. Local tests cannot establish the hosted identity boundary. Both gates remain blocked.

## Integration of main · 2026-12-15

Merged main at `737667f6` (packages 1.3, 1.5, 1.8, 1.6) into `292bed39`. One textual conflict, `components/account-security.tsx`: the email panel stays limited to password sessions, because the private Site refuses `request_verification` for ChatGPT identities, and keeps the package 1.8 mailbox condition inside that gate. `lib/auth.ts`, `lib/store.ts`, `lib/model.ts` and `app/mcp/route.ts` merged without conflicts. The private snapshot reads `mailbox_verified` from the same row. Every identity path still passes `sitePolicy`. No migration beyond main's `0021_mailbox_verification.sql`.

Package 1.8 consequence: `mailbox_verified_at` has no backfill and the private Site offers no mailbox confirmation, so neither pinned account can accept an email-restricted invitation unless it confirmed its mailbox before release. Organisers use unrestricted links, which bind on acceptance. This fails closed.

`tests/private-routes.test.ts` now also runs package 1.8 through the real private binding rather than the fixture policy. Restricted invitations are refused despite a matching gateway email claim. Mailbox, password, registration and link actions are refused and write nothing. A pre-existing confirmed mailbox is honoured. Payment-destination authority holds for both pinned accounts and the owner cannot override a linked traveller. Disabling either 1.8 guard fails these tests.

### Verified here and still outstanding

| Verified in isolated tests (local Worker, D1, R2, synthetic subjects) | Outstanding hosted identity assurance (not testable here) |
| --- | --- |
| Only the two configured `[subject, profile]` pairs authenticate, and only when the stored link or legacy same-ID rule agrees. Missing or malformed configuration denies everyone. | Dispatch strips or overwrites client-supplied `oai-authenticated-*` metadata, including duplicates, on every ingress. |
| No registration, password, reset, mailbox, link or unlink action. Password cookies are ignored. No profile is created on sign-in. | The Worker cannot be reached by a direct URL, alternate host, preview or internal binding that skips Dispatch. |
| Trip membership, receipt ownership, photo isolation and settings owner apply after identity. Receipt resumption filters to permitted accounts before `LIMIT`. | `oai-authenticated-user-id` on the production Site equals the subject recorded in each existing `auth_links` row (subjects differ across Sites). |
| Notifications, digests, reminders and push reach permitted recipients only. Excluded rows stay intact. | MCP tool calls get the same sanitisation and subject scope as browser requests. |
| Package 1.8 restricted invitations and payment-destination authority hold under the private policy. Package 1.6 offer containment and 1.5 amount caps apply on every write path. | Written, dated platform assurance for the production environment, and isolated hosted results for this SHA. |

Local tests show the application relies on the header. They do not show that the header is trustworthy. Gates A and B stay blocked until the right-hand column is evidenced.

## Two-user release runbook

The operator runs this for the existing deployment. No step creates, links, migrates or edits an account, trip, bill, receipt or financial row. Stop at the first failed check.

**1. Configure `TRIPTAB_PRIVATE_ACCOUNTS` before main can publish this change.** The hourly publisher deploys main. Without valid configuration the release denies both people.
- Store it as an encrypted Sites runtime secret on the production Site only. Never put it in Git, `wrangler` `vars`, build arguments, URLs, CI, logs, chat or release records. Staging gets its own synthetic pairs.
- Value: `[["<site subject A>","<profile id A>"],["<site subject B>","<profile id B>"]]`. Two distinct subjects and two distinct profiles, no whitespace inside an ID, no `*` and no `deleted:` prefix.
- Check the value offline without printing it. Read it from a file with mode 0600 on the operator machine, then shred the file: `npx tsx -e "import {parsePrivateAccounts as p} from './lib/private-accounts'; console.log(p(require('fs').readFileSync(0,'utf8').trim()) ? 'valid' : 'INVALID')" < /secure/pairs.json`.
- A wrong pair denies access. It cannot cross accounts, because the stored link or legacy rule must agree with the pair.

**2. Verify each account mapping read-only from production records** through the approved operator path. Do not use live sign-in probes. For each person record:
- `profiles`: the canonical ID exists, `deleted_at = ''`, email and display name are present.
- Subject: if an `auth_links` row exists, its `oai_user_id` is the subject and `user_id` the profile. Otherwise the profile ID itself is the subject (legacy same-ID). It must have **no** `auth_credentials` row, or the legacy disconnection rule denies it. If it has one, stop. Do not delete credentials or add links without a separate approved decision.
- No other `auth_links` row maps either subject or either profile.
- `receipt_ai_settings.user_id` for `shared` is one of the two profiles. Shared trip `memberships` reference the canonical IDs.
- Both subjects came from sign-ins to this same production Site, not staging or a recreated Site.
- Migration `0021_mailbox_verification` is recorded as applied. The private snapshot reads its column.

**3. Recovery arrangements before release.**
- Record the current production Sites version and environment revision as the rollback target. This change has no schema change of its own and 0021 is additive, so the previous version runs on the same D1 and R2.
- Take and test-restore an encrypted D1 and R2 backup ([operations](operations.md)). Keep the key apart from the backup.
- Baseline per person: trip and bill counts, memberships and owners, expense and payment totals, balances, receipt object count and hashes, receipt settings owner. Record counts and hashes, not contents.
- There is no in-app recovery. No password, email reset or relinking. Losing a ChatGPT account means losing access until a separately approved operator procedure. Both people should accept this in writing.

**4. Release, after CI, independent security review and explicit owner approval of the exact SHA.**
- Merge only when steps 1 to 3 are recorded. The hourly publisher then runs migrations before publication. Do not change or pause it.
- Each person, in a fresh browser: sign in with ChatGPT, confirm the same canonical ID and baseline, open a shared trip, a permitted receipt and settings, sign out and back in. Record both results.

**5. On failure.**
- Both denied: check the secret first (step 1). Fix it, or republish the recorded previous version. Do not clear queues or edit rows.
- One person denied: recheck that person's mapping (step 2). Do not relink or re-register.
- Wrong data visible, or suspected impersonation: restrict Site access, preserve evidence, republish the previous version, escalate. Restore data only for proven corruption, with separate approval.

## Alternative assessed 2026-12-14

OpenAI's [website OIDC guide](https://developers.openai.com/siwc/website) and [client registration guide](https://developers.openai.com/siwc/request-client-id) describe a limited commercial partner trial. TripTab entitlement and registration are unverified. An enabled Platform organisation owner or OAuth apps manager must register exact HTTPS callbacks and submit for review. Separate clients isolate staging and production. Before publication testers must belong to that Platform organisation. Workspace membership alone is insufficient. No client requested or published.

Use authorization code with S256 PKCE, one-use state and nonce, server exchange with the registered authentication method, pinned OpenAI discovery issuer and JWKS signature validation, allowed algorithm, exact issuer, client audience, time bounds, nonce and nonempty subject. Bind (issuer, client ID, sub) to a preverified existing ID only. No evidence equates this tuple to a Sites subject. Require an authoritative one-to-one mapping for both people, without email matching or user data transfer. Do not repurpose receipt-plan credentials. Independent browser sessions would also require a supported MCP identity binding, revocation and proof that Sites permits this integration.

## Staging evidence register

**Not run.** The connected Sites inventory did not include TripTab Staging. No approved deployment, isolated binding evidence or three authorised test sessions were available. No production requests, credentials, data or changes. Keep diagnostics, identifiers and raw evidence in the restricted operator record. Record custodian, UTC, version, SHA, scope, reviewer and evidence hashes.

- [ ] Obtain explicit staging deployment approval. Confirm separate private project, audience for exactly the test participants, synthetic D1 and R2 resources distinct from production, isolated secrets, disabled external delivery and no real AI spend. Preserve staging manifest. Seed two fictional existing profiles with verified staging associations and a third excluded identity. Never import user data.
- [ ] Record each result separately in fresh browser profiles A, B and C. A and B each use genuine ChatGPT navigation, check canonical ID, shared trip, permitted receipt bytes, denied private trip and photo of the other, settings owner vs participant, logout, denied signed-out read, fresh login and identical ID. C must reach the app policy test and be denied. Distinguish any earlier audience denial.
- [ ] For every ingress above record platform-supported negative controls for absent and unverified identity, no new session, denied registration/linking, API reads and writes, owner management, MCP discovery vs private tools and no persistent changes. Obtain independent platform evidence for sanitisation and ingress exclusivity. Stop on ambiguity. Never probe production.

## Publisher and two-user release checklist

2026-12-14 inspection found .github/workflows/ci.yml (read-only checks, local Worker builds and browsers) and GitHub's Copilot review workflow. GitHub deployments returned zero entries. Repository hook inspection returned HTTP 403. [Testing and staging](testing-and-staging.md) describes hourly **main** publication and manual staging. The connected automation inventory contained no TripTab publisher, so its live source selection and other external jobs are **unverified**. Sites source sync, manual version publication/rollback and the temporary operator backup build described in [operations](operations.md) are independent paths. The tracked manifest identifies production. No Sites sync, version save, publish, automation change or main update was performed. A draft alone cannot enforce an approval gate.

- [ ] Before any merge, operator records effective hourly job definition, recent run SHA, hooks, environment rules, other schedules, release credentials and manual Sites access. Verify only approved main revisions can reach production, including backup/restore builds. Exclude PR refs and auto-merge. Require explicit approval of the exact SHA before main can pick it up. Leave unrelated releases running. Recheck drift and both gates.
- [ ] Obtain passing CI and independent security review on the staged revision. Compare both accounts separately in a restricted preflight using authorised operator records. Verify Site identity, subject associations, active canonical IDs, no collisions, no password requirement, permissions and receipt settings owner. Stop if either cannot be proven.
- [ ] Record previous compatible Sites version, environment revision, encrypted recovery backup and tested restore. Baseline per person holidays, standalone bills, shared membership/ownership, drafts, image keys and hashes, expenses, history, settlements, balances and processing settings. No data edits. Confirm private pairs against the original Site independently.
- [ ] Only after explicit release authorisation, publish the reviewed revision on the original Site with its original storage. Each actual user independently signs in with ChatGPT, verifies the same ID and baseline, checks shared and private resources and settings, then signs out and back in. Record both results before declaring success.
- [ ] On lockout, drift or incorrect access stop rollout and prevent candidate republication. Restrict access if impersonation is suspected, preserve evidence and escalate. With authorisation restore the last safe compatible version and environment, retain D1/R2 and repeat both checks. Do not reopen a known unsafe version, re-register, relink, transfer data or blindly overwrite financial writes. Use separately approved reconciled restore only for proven corruption.
