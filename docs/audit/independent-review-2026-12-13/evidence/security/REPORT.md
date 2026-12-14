<!-- Specialist report for area `security`, returned as text by a delegated reviewer and saved verbatim by the lead reviewer (subagents could not write report files). Its conclusions were reconciled independently in ASTRA_FINDING_VALIDATION.md; where the lead reviewer's severity differs, that document records the final view and the reason. -->

# Security, privacy and dependency second pass (area `security`)

Commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2` (the commit Astra audited). Date 2026-12-13.
`EV/` below means `docs/audit/independent-review-2026-12-13/evidence/security/`. All other paths are relative to the repository root.
This report keeps **observations** (each with an evidence file) separate from **hypotheses**. Anything I did not check myself is marked **UNVERIFIED**.

## Summary

| Astra | Astra sev. | Classification | Recommended | Rationale (one line) |
|---|---|---|---|---|
| C01 | P1 | Confirmed but overstated | P3 | A mis-pasted foreign URL becomes a hostname handle on the chosen provider. The likely result is a dead link. A different real payee would need a provider account named like a hostname (UNVERIFIED). |
| C02 | P2 | Confirmed but overstated | P3 | README lists migrations 0000–0011 but the app needs 0020. This affects local/self-hosted setup only, and the failure is loud. |
| C03 | P2 | Confirmed (cause refined) | P2 | The email and bank details of a deleted account stay in shared history. The deletion event also writes a fresh copy of them. |
| C04 | P2 | Confirmed but overstated | P3 | Every storage error and unknown error returns 400 "Check your entries". The message misleads, but the offline queue keeps entries and no data loss was seen. |
| C05 | P1 | Partially confirmed | zod P2 (SEC-NEW-1), rest P3 | None of next, sharp, source-map-js, baseline-browser-mapping or fast-uri is in the shipped Worker or client bundle. Zod is in it, and it is exploitable. |
| C06 | P3 | Confirmed | P3 | The README promises an update prompt. The service worker updates silently (`skipWaiting`). |

| New | Sev. | Runtime status | Title |
|---|---|---|---|
| SEC-NEW-1 | P2 | Runtime. Needs any signed-in account (registration is open). | A 2 MB request drives the isolate to about 0.8 GB (zod 3 collection validation, plus `failure()` stringifying every issue) |
| SEC-NEW-2 | P3 | Runtime, before authentication. Cloudflare effect UNVERIFIED. | `/mcp` reads the whole unauthenticated body before its size check |
| SEC-NEW-3 | P2 | Runtime. Needs a malicious trip member. | Any member can set or replace payment details of unlinked travellers, including members who left. Payers see no provenance. |
| SEC-NEW-4 | P3 | Runtime, former member only | A used invitation link keeps returning live trip data after the member leaves |
| SEC-NEW-5 | P3 | Runtime. Needs the link to leak. | An address-restricted invitation can be accepted by an unverified account that registered the address first |
| SEC-NEW-6 | Not rated (deployment-dependent) | Confirmed on the local built Worker. Production UNVERIFIED. | The built Worker trusts client-supplied `oai-authenticated-user-*` identity headers |

## 1. Environment and limitations

- **Worker.** The built `dist/server` was served by `wrangler dev --local` on 127.0.0.1:8788. D1/R2 state was isolated (scratch `state-security`), with all 21 migrations (0000–0020) applied. After a container restart I restarted the Worker on the same state directory.
- **Accounts and network.** All accounts were synthetic `@example.test` addresses. I contacted no production host, no Sites gateway and no payment provider.
- **Tooling.** Node v24.24.0. No AI key, so receipt recognition was not exercised. No browser run was needed. WebKit is unavailable, so I make no WebKit/iPhone claims.
- **Memory limits.** Local workerd does not enforce Cloudflare's 128 MB per-isolate memory limit. Memory figures here are local process RSS/VmHWM and only indicative. Cloudflare behaviour is UNVERIFIED.
- **Advisories.** The `gh api /advisories/...` calls were refused (HTTP 403, session bound to configured repositories), and I did not re-run `npm audit`. Advisory titles come from Astra's `evidence/deps.log`. The applicability analysis is my own, from the bundle, the lock tree and the code.
- **Not exercised.** Password reset and email verification need mail delivery, so I checked them by code reading only (UNVERIFIED live). I did not run the Python backup-client test.

## 2. Astra findings

### C01: pasted payment link changes the payee (Astra P1)

**Reproduction.** `EV/scripts/c01-matrix.mts` → `EV/logs/c01-matrix.log`. The script runs the real `normalisePaymentHandle`, the server `payToSchema` and `paymentLinks` against each provider field.

**Observations.**
- `lib/payment-links.ts:32` always drops everything after the first `/`, `?` or `#`. The provider host is stripped only when it matches the field.
- A URL for another site therefore becomes its hostname. For example, `https://revolut.me/alice` pasted into the Monzo field becomes the handle `revolut.me`, and the link becomes `https://monzo.me/revolut.me/...`.
- 31 rows show `FOREIGN URL -> HOSTNAME AS HANDLE` for the Monzo, Revolut and Wise fields. The server schema (`[A-Za-z0-9._-]`) accepts these handles.
- The PayPal field rejects every foreign URL, because its pattern has no dot.
- URLs for the same provider normalise correctly.
- Generated links always point to the field's own provider domain, so there is no open redirect.
- The person saving sees the resulting handle in their own row (e.g. "Monzo revolut.me"). Payers in Settle up see only "Pay {name} {amount} with Monzo".

**Classification: Confirmed but overstated → P3.** The likely outcome is a link to a non-existent handle: the payment fails and no money moves. Sending money to a different real person needs a provider account whose handle equals that hostname. Whether Monzo, Revolut or Wise allow such handles is UNVERIFIED. Deliberate misdirection does not need this bug at all; see SEC-NEW-3.

**Cause and remedy.** Astra's cause is right.
- Remedy: reject any input with a scheme or `/` unless the host matches the field's provider.
- Show the final handle beside the Settle-up action. This also mitigates SEC-NEW-3.
- Do not blanket-reject dotted handles. The schema allows them, and provider rules are UNVERIFIED.

### C02: README migration list leaves the database unready (Astra P2)

**Observations.**
- `README.md:46` says "apply all twelve migrations (`0000` through `0011`)". `docs/operations.md:20` says this version needs migrations through `0020`.
- With all 21 migrations applied, `/healthz` returned 200 on my Worker.
- I did not re-run the twelve-migration path. Astra's `evidence/controls/results.txt` records 503 after 12 migrations and 200 after 21 (UNVERIFIED by me).
- With tables missing, routes would fail through the C04 mapper as a misleading 400 (inferred from the C04 reproduction).

**Classification: Confirmed but overstated → P3.** This is a documentation defect for local and self-hosted setup. Production applies migrations through the Sites lifecycle (`docs/operations.md:20,71`), and the failure is loud.

**Remedy.** Replace the count with "apply every file in `migrations/` in order". The count will drift again.

### C03: account deletion leaves bank details and email in shared history (Astra P2)

**Reproduction.** `EV/scripts/c03-retention.mjs` → `EV/logs/c03-retention.log`. Setup: owner Olivia; member Dan with an account email, PayPal handle, bank text and a payment note containing a synthetic phone number. Dan then deletes his account.

**Observations.**
- **Before deletion.** Co-travellers' `/api/ledger` shows Dan's `userId` and account email.
- **After deletion, current record.** The current trip record is `{name: "Deleted traveller 2", retired: true}`. userId, email and payTo are removed (`lib/account-security.ts:196-201`).
- **Activity API.** `/api/activity` still returns Dan's email, bank text, PayPal handle, old display name and the phone number in the note to every current member. Those events are append-only.
- **The deletion event.** The deletion itself appends a new event (actor "Deleted traveller") with `before = { ...target }` (`lib/account-security.ts:196`). That copy includes the email and `payTo.bank`, so the deletion request adds another copy of the data it was meant to remove.
- **Exports.** The activity JSON/CSV export strips emails (`app/api/export/route.ts:33`, `exportContacts`) but keeps bank text, PayPal handle, name and note. The trip and account exports contain no email or bank details, though free-text notes remain.
- **Wording and docs.** The deletion copy does not mention that bank details or email remain in history. `docs/operations.md:156-161` still says deletion is not implemented (doc drift).

**Classification: Confirmed, cause refined → P2.** Bank details and email of a person who asked for deletion stay visible to all remaining members indefinitely, and there is no operator redaction path. How much financial audit retention justifies is a policy decision. No legal conclusion is drawn.

**Remedy.**
1. Make the deletion snapshot minimal: id, name and retired.
2. Because SQLite triggers forbid UPDATE/DELETE on events, redact at read and export time for deleted accounts (drop email, payTo and contact text). This is simpler and safer than rewriting append-only history.
3. Fix the deletion copy and `docs/operations.md`.

### C04: storage failures mapped to HTTP 400 (Astra P2)

**Reproduction.** `EV/scripts/c04-failure.mjs` → `EV/logs/c04-failure.log`. The script bundles the real `lib/store.ts` with an empty `cloudflare:workers` env and calls the real `failure()`.

**Observations.**
- These all returned **HTTP 400** `{"error":"Unable to complete this request. Check your entries and try again."}`:
  - `db()` and `bucket()` with no binding (real code paths, `lib/store.ts:75-85`);
  - D1/R2-style errors (simulated messages: SQLITE_BUSY, "Network connection lost.", maximum DB size, R2 503);
  - a TypeError.
- The status defaults to 400 at `lib/store.ts:904`.
- Offline capture keeps the queued entry on any non-OK response (`components/offline-capture.tsx:178-185`), so no queued data is lost.

**Classification: Confirmed but overstated → P3.** The message misleads, and 5xx-based monitoring and retry logic cannot see outages. No data loss was observed.

**Remedy.** Map unknown errors to 500/503 with "try again later". Keep 400 for typed validation errors only. No wider error taxonomy is needed.

### C05: dependency advisories (Astra P1)

**Evidence.**
- `EV/logs/c05-bundle-inventory.log`: imports, bundle string search, installed versions, and probes of Vinext endpoints.
- The zod experiments for SEC-NEW-1.
- Astra's `evidence/controls/deps.txt` for the dependency paths.

**Observations.**
- The app imports only `next/headers`, `next/navigation` and types from `next`. It has no `'use server'` or `'use cache'` directives.
- Vinext 1.0.0-beta.5 aliases `next/*` to its own shims.
- `dist/server` and `dist/client` contain none of these strings: `node_modules/next/dist`, ImageResponse, satori, resvg, `@vercel/og`, sharp, ajv, fast-uri, source-map-js, baseline-browser-mapping, react-hook-form.
- Vinext's own equivalents do exist in the bundle and were probed:
  - The image endpoint answers 400 for a remote URL or a `//host` URL. For a local path it answers with a 302 same-origin redirect (no fetch, no transform).
  - The server-action dispatch answers a POST carrying `next-action` with 404 "Server action not found.". The app defines no actions.

| Package | Route into the tree | In the shipped bundle? | Verdict |
|---|---|---|---|
| next 16.3.4 (critical and other advisories) | direct dependency; Vinext replaces it at build | no Next.js server code | not reachable at runtime. Vinext's image and action endpoints are its own code, so the Next advisory does not describe them. |
| sharp 0.35.4 | optional through next; miniflare override | no | dev and build only |
| source-map-js 1.2.1 | postcss/tailwind | no | build only |
| baseline-browser-mapping 2.10.30 | next → browserslist | no | build only |
| fast-uri 3.1.7 | @hookform/resolvers → ajv 8.20.0 | no (tree-shaken) | not reachable |
| zod 3.25.76, GHSA-mrhx-c7xc-m3w5 "Zod can exhaust memory while validating oversized constrained collections" (fix needs zod ≥ 4.6.6, a breaking change) | direct dependency; every API body schema | yes: `dist/server/_next/static/trip-lifecycle-CKcUOZV0.js` and the SSR trip-app chunk | **runtime-applicable and exploitable**; see SEC-NEW-1 |

React and react-dom are bundled at 19.2.6. Astra's audit output lists no React advisories, and I did not check them (UNVERIFIED).

**Classification: Partially confirmed.** The inventory is accurate. "High and critical advisories" overstates five of the six packages, which are not in the shipped Worker. It understates zod, which was listed without showing applicability.

**Recommendation.**
- The zod part is P2, tracked as SEC-NEW-1.
- The rest is P3 hygiene: upgrade on the normal cadence and record why each package is excluded at runtime.
- Astra's remedy ("resolve or document exclusions per runtime") is right. However, the zod upgrade is a breaking v3→v4 migration, so a targeted in-place mitigation should come first.

### C06: README update descriptions (Astra P3)

**Observations.**
- `README.md:25` promises "an update-available prompt … Updates wait until the current form is finished or closed".
- `README.md:148` says service-worker updates activate silently, with no banner or reload.
- `public/sw.js:28,44` call `skipWaiting()`, and I found no prompt UI.
- `README.md:23` ("25 currencies") is a further drift item from the pre-audit. I did not re-count.

**Classification: Confirmed → P3.** This is documentation drift. There is no forced reload, so form data is not lost.

## 3. New findings (grouped by root cause)

### Group A: memory amplified by a single request

#### SEC-NEW-1 (P2): a 2 MB authenticated request drives the isolate to about 0.8 GB

**Reproduction.**
1. `EV/scripts/zod-payloads.mts` builds worst-case bodies within the route bounds: ledger and import 2,000,000 bytes, offline 128,000 bytes.
2. `EV/scripts/zod-bound-driver.mjs` runs `EV/scripts/zod-bound-child.mts` in plain Node. The child does `JSON.parse`, then the real `parseLedgerStructure` or schema, then reads `error.message` as `failure()` does. Logs: `EV/logs/zod-smoke.log`, `EV/logs/zod-cap2048.log`, `EV/logs/zod-cap128.log`.
3. `EV/scripts/zod-live-worker.mjs` sends one request to the live local Worker → `EV/logs/zod-live-worker.log`.

**Observations (Node, 2 GB heap cap).**

| Shape | Issues | zod parse | Heap after parse | `error.message` | Peak RSS |
|---|---|---|---|---|---|
| valid 1,000-expense control (251 KB) | 0 | 45 ms | +17 MB | n/a | n/a |
| ledger `trips: [0,0,…]` (999,983 elements) | 999,984 | 0.7–0.9 s | +331 MB | 187.9 M chars, ~1.0 s, +579 MB | 953 MB |
| ledger `trips: [{},…]` | 4,666,586 | 5.8 s | +1,259 MB | RangeError (string too long) | 2,136 MB |
| ledger members `[{},…]` | 1,333,245 | 1.7 s | +377 MB | 274 M chars | 1,126 MB |
| ledger expenses `[{},…]` | 5,332,849 | 9.0 s | +1,087 MB | RangeError | 2,243 MB |
| ledger payments `[{},…]` | 3,333,031 | 4.8 s | +713 MB | see log | 1,914 MB |
| ledger items `[{},…]` | 2,666,273 | 3.0 s | +739 MB | see log | 1,559 MB |
| ledger item members `[0,…]` | 999,831 | see log | +403 MB | 265 M chars | 1,158 MB |
| import members `[{},…]` | 1,333,241 | see log | +327 MB | 242 M chars | 1,056 MB |
| offline items `[{},…]` (128 KB bound) | 170,461 | see log | +72 MB | 30.7 M chars, +105 MB | 302 MB |

With `--max-old-space-size=128`, the control passed. The four 2 MB shapes tested aborted with "V8 heap exhausted" in about 1.5 s. The 128 KB offline shape survived.

**Live local Worker.** One 1,999,999-byte `POST /api/ledger` (`trips` of zeros) from a synthetic account returned 400 `trips: Array must contain at most 200 element(s)` after **1,773 ms**. User-worker RSS went from 105 to 587 MB and its peak (VmHWM) from **105 to 828 MB**. The next GET returned 200 (local workerd enforces no limit).

**Impact (hypothesis, Cloudflare UNVERIFIED).**
- Each such request should exceed the 128 MB isolate limit. That fails the request and other requests in flight on the same isolate.
- At 2 MB per request, repeating it can keep the API unavailable.
- Nothing is written, because the request is rejected before any write.

**Root cause.**
1. zod 3.25.76 `ZodArray` records `too_big` but still parses every element (the GHSA-mrhx-c7xc-m3w5 behaviour). A two-byte `0,` yields one issue, so the body bound (`lib/store.ts:41-73`) does not bound the issue count.
2. `failure()` reads `e.message` for every error (`lib/store.ts:888`). `ZodError.message` is `JSON.stringify(issues, …, 2)` (`node_modules/zod/v3/ZodError.js:105-106`), which roughly doubles the memory.

**Remediation.**
1. Before zod runs, walk the parsed JSON and reject arrays longer than their schema maximum, with an early exit.
2. In `failure()`, never touch `ZodError.message`; build the message from `issues[0]`.
3. Then migrate to zod ≥ 4.6.6 with schema regression tests.

Step 2 alone is not enough, because the zod parse alone reached +331 MB to +1.26 GB.

**Acceptance.** The shapes above return 400 in under 50 ms with less than 20 MB heap growth. MCP tool-argument schemas were not tested (UNVERIFIED).

#### SEC-NEW-2 (P3): `/mcp` reads the whole unauthenticated body before checking its size

**Reproduction.** `EV/scripts/mcp-and-headers.mjs` → `EV/logs/mcp-and-headers.log`.

**Observation.** A `POST /mcp` with only `Content-Type: application/json` and a 60 MiB body returned 413 "Request is too large." after 315 ms. User-worker RSS/peak went from 113/113 to **192/254 MB**: +141 MB peak from one unauthenticated request.

**Source.** `app/mcp/route.ts:535-536` calls `await request.text()` and only then checks `body.length > 1500000`. Other routes use the streaming `readBoundedBody` (`lib/store.ts:41-73`).

**Impact.** No sign-in is needed. Memory per request is limited only by the platform body limit. Cloudflare publishes 100 MB for Free/Pro plans; I did not verify that here. This is less efficient for an attacker than SEC-NEW-1, hence P3.

**Remediation.** Reject on `Content-Length` and use `readBoundedBody(request, 1_500_000)`.

### Group B: integrity of payment destinations

#### SEC-NEW-3 (P2): any member can set or replace payment details of unlinked travellers, including members who left, and payers see no provenance

**Reproduction.** `EV/scripts/pay-variants.mjs` → `EV/logs/pay-variants.log`. The departed-member variant is in `EV/logs/authz-matrix.log`, row `B POST /api/ledger change departed R payTo (now unlinked) 200 *** ALLOWED ***`.

**Observations.** Synthetic owner Olivia, member Mallory, unlinked creditor Carol, retired Dan, and member Rae who leaves.
1. **Pre-set by the creator.** A new trip keeps payTo on unlinked travellers. `lib/store.ts:677` strips only userId and email.
2. **Overwrite.** Mallory replaced Carol's Monzo and Revolut handles with `mallory99` and set the bank text to "NEW ACCOUNT - Carol asked us to use this one…". The save returned 200, and payer Olivia's client received the new details.
3. **Departed members.** `leaveTrip` keeps the leaver's payTo on the now-unlinked traveller (`lib/trip-lifecycle.ts:184-185`). Another member then changed it (200). Leaving silently drops the protection linked members have, while the leaver may still be owed money.
4. **Retired unlinked travellers.** Mallory set payTo on retired Dan (200).
5. **Inheritance on joining.**
   - Carol's invitation preview omits payTo (`app/api/invite/route.ts:178-179`).
   - Acceptance spreads the existing member (`app/api/invite/route.ts:323`), so Carol inherits Mallory's destination.
   - Afterwards Mallory and the owner get 403 "Only Carol Creditor can change their own payment details.", and the UI says "Only Carol can change these" (`components/payment-details.tsx:106`).
   - The planted destination is now locked and presented as Carol's own. Carol can change it, but she is never prompted to review it.
6. **Visibility.**
   - Payers' notification says only "Mallory Member updated a traveller.".
   - Settle up shows provider labels with no handle and no "set by".
   - Shared history does record the actor and before/after values, so the change is detectable and recoverable afterwards.
7. **Control characters.** Bank text (≤200 chars) and traveller names accept U+202E (right-to-left override) and U+200B (zero-width space).

**Source.** `components/payment-details.tsx:16` (`canEditPaymentDetails`: anyone may edit an unlinked traveller; this is documented in the footnote at `:143`), `lib/store.ts:652-661` (only linked members' payTo is author-checked), `lib/trip-lifecycle.ts:184-185`, `app/api/invite/route.ts:323`.

**Impact.** One malicious member can redirect money owed to a traveller who has not joined, or who has left, to their own account. Bank transfers are hard to reverse. Likelihood is limited by the need for a malicious insider and by the history trail, hence P2.

Editing unlinked travellers is a documented design choice, which makes it a policy question. Items 3 and 5 look unintended.

**Remediation.**
- Show "set by {actor}, {date}" and the handle beside every destination and in Settle up.
- Send payer-specific notifications when a destination changes.
- Keep a departed member's payTo protected.
- Make the joiner confirm or clear inherited payment details when accepting.
- Reject bidi and zero-width control characters in names and bank text.
- Owner decision: should non-owners edit unlinked travellers' payment details at all?

### Group C: invitation binding

#### SEC-NEW-4 (P3): a used invitation link keeps returning live trip data after the member leaves

**Reproduction.** `EV/scripts/authz-matrix.mjs` → `EV/logs/authz-matrix.log`, row `R GET /api/invite?token=<R used token> after leaving 200 *** ALLOWED ***`.

**Observation.** After Rae left T1, ledger, activity, receipt and export access were all denied. Her used token still returned 200 with tripId, tripName, memberName, expiresAt, the traveller's live financial preview (`history`) and the history snapshot. Accepting it again returned 409.

**Source.** `app/api/invite/route.ts:62-63` returns early for `used_by === profile.id`, before the expiry check at `:66`. The ignored expiry was established by code reading only and not exercised live (UNVERIFIED).

**Impact.** A former member keeps a narrow read channel. This contradicts `docs/operations.md:54`: "Leaving or losing access … data cannot be downloaded subsequently".

**Remediation.** Return 404/410 for a used token when the caller is not a current member, and apply expiry to used tokens.

#### SEC-NEW-5 (P3): address-restricted invitations accept an unverified account that registered the address first

**Reproduction.** `EV/logs/authz-matrix.log`. A different address was refused (403), but `S restricted invite accepted by UNVERIFIED same-address acct 200`.

**Source.** `app/api/invite/route.ts:69-70` compares the restriction against the profile email, which need not be verified. Astra's `CONTROLS.md:11` lists "address match" as a control without this caveat.

**Impact.** Anyone who obtains the link and registers the invitee's address first takes the traveller slot. That includes any inherited payTo (see SEC-NEW-3) and the history. It requires the link to leak.

**Remediation.** Require `email_verified_at` for address-restricted acceptance; the verification flow already exists.

### Group D: identity at the deployment boundary

#### SEC-NEW-6 (deployment-dependent; not rated): the built Worker trusts client-supplied `oai-authenticated-user-*` headers

**Reproduction.** `EV/scripts/mcp-and-headers.mjs` → `EV/logs/mcp-and-headers.log`.

**Observations (local built Worker).** A request with only the `oai-authenticated-user-id`, `-email` and `-full-name` headers and no cookie got these responses:
- `GET /api/auth` → 200 `authenticated: true`, with a newly created profile whose id equals the header id;
- `GET /api/ledger` → 200;
- `POST /mcp tools/list` → 200.

Stripping exists only in the dev Vite plugin (`build/sites-vite-plugin.ts:49`). `build/sites-worker.ts` neither strips nor verifies these headers.

**Context.** Profile id equals provider id, and `/api/ledger` returns linked members' userIds to every co-traveller. Password-only accounts are protected by the legacy_disconnected check (code reading).

**Hypothesis.** If the production gateway passed client-supplied `oai-*` headers through unchanged, a co-traveller could act as any ChatGPT-identity member whose id they have seen. `docs/operations.md:3` says production gateway verification has not been done. I did no production probing and have no evidence that the gateway passes the headers through.

**Severity.** Not rated as a confirmed vulnerability. Treat it as release-gating verification: it would be P1 or higher if the headers pass through, and informational if the gateway always strips or overwrites them.

**Remediation.** Test the real gateway with a synthetic header. Add defence in depth: require a gateway-signed marker in `build/sites-worker.ts`, and strip `oai-*` headers otherwise.

## 4. Authorisation matrix: existing protections

`EV/scripts/authz-matrix.mjs` → `EV/logs/authz-matrix.log`. Accounts:

| Account | Role |
|---|---|
| A | owner of T1, which has a receipt |
| B | member of T1 |
| R | member of T1 who later leaves |
| X | outsider, owner of T2 |
| S | same-address squatter |

**Outsider X against T1: all 32 checks denied** (403/404/409/400). Routes covered:
- ledger read and write, in the known-trip, new-trip and whole-ledger forms;
- activity and activity-entry;
- export: trip JSON/CSV, activity, receipts;
- receipt GET/POST/DELETE and cross-trip receipt attach;
- receipt audit, process and translate;
- expense-creator;
- invite list and create;
- remind, offline-expenses, and import reusing T1's id;
- trip archive, leave, transfer, delete, restore-deleted, purge-deleted and discard;
- trip-language.

**Member B.**
- Own-trip reads allowed.
- T2 receipt read and attach denied.
- Invite management, delete and transfer denied.
- Removing linked R → 400.
- Changing R's payTo while R was linked → 403.
- Forged `ownerId`/`userId`/`email` in a save were ignored.

**After leaving, R.** Ledger, activity, receipt, export and write were denied, and re-accepting returned 409. The used-token preview is the exception (SEC-NEW-4).

**Invitations.** Replaced, revoked, used-by-another, malformed and wrong-address tokens were denied. An invite for an already-linked traveller returned 409. Squatting is the exception (SEC-NEW-5).

**Not tested (UNVERIFIED).**
- expired invitations, live (code checks expiry at `app/api/invite/route.ts:66`);
- owner transfer voiding older invitations;
- archived or deleted trips accessed by former members, and lost updates on archived trips;
- the notifications, push, profile, account, notification-preferences, receipt offer-rules and AI-settings routes;
- MCP tool calls across accounts.

## 5. Session handling

`EV/scripts/session-checks.mjs` → `EV/logs/session-checks.log`. Every expectation held.

| Check | Result |
|---|---|
| Cookie `tt_session` | `HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` (30 days). `Secure` is omitted only for loopback HTTP (`lib/auth.ts:298`). The production flag is by code reading. |
| Logout | Revokes the server-side token (replay → 401). Another browser stays signed in. |
| Same-browser re-login | Replaces the old token (old → 401). |
| `set_password` (needs the current password) | Revokes every session, including other browsers, and issues a new one. Old password → 401, new → 200. |
| Cross-origin / `text/plain` auth requests | Refused (403 / 415). |
| Rate limit | After 8 wrong passwords for one address, every attempt for that address returns 429, including the correct password. |
| Password reset | Revokes all sessions per code (`lib/auth.ts:606-640`). Not exercised (UNVERIFIED live). |

The rate-limit row is a policy note, not a finding: anyone who knows an address can block that user's password sign-in for the window.

## 6. Privacy and retention notes (emails and bank details)

| Data | Live trip (`/api/ledger`, UI) | Shared history (`/api/activity`) | Exports | After leaving | After account deletion |
|---|---|---|---|---|---|
| Account email of a linked member | sent to every member and shown in traveller details (`components/trip-app.tsx:2827`, `components/trip-details.tsx:79`) | in join, edit, leave and deletion snapshots, returned to every member | stripped except the actor's own (`app/api/export/route.ts:33`) | removed from the record (`lib/trip-lifecycle.ts:185`), kept in history | removed from the record, kept in history, **re-copied** by the deletion event |
| payTo (handles, bank text) | every member | every before/after | activity export keeps; trip export does not | kept on the traveller and becomes editable by others (SEC-NEW-3) | removed from the record, kept in history, re-copied by the deletion event |
| Display name and free-text notes | every member | yes | yes | kept | record renamed "Deleted traveller N"; old name, notes and notifications remain |

Assessment (not a legal opinion):
- Amounts, payers, dates and the existence of a traveller are needed to keep shared balances auditable.
- The email addresses and bank details of a deleted account are not needed for the arithmetic, so they are candidates for read-time redaction.
- Exposing co-travellers' account emails in the live UI while exports strip them is inconsistent. Choose one rule.
- `docs/operations.md:156-161` already acknowledges that there is no redaction mechanism and that a restore could undo a deletion.

## 7. Data operations: migrations, backup, restore

- **Migrations and rollback.** There are 21 forward SQL migrations and no rollback scripts. A code rollback is not a data rollback (`docs/operations.md:28`), and versions older than a financial-format boundary must not be redeployed (`:30`).
- **Tooling and tests.** Tooling: `scripts/operator-backup.py`, `lib/operator-backup*.ts`, `scripts/verify-operator-backup.py`. The repository's backup tests pass **26/26**, using temp directories only → `EV/logs/operator-backup-tests.log`. The tests run were `tests/operator-backup.test.ts`, `operator-backup-sql`, `operator-backup-client`, `backup-package` and `backup-release-profile`. The Python client test was not run.
- **Realism.** The documents are candid: no scheduled backup, monitoring, restore drill or gateway verification exists (`:3`), and restore capability is unverified until a drill succeeds (`:179`).
- **Manual-only gaps.** Three gaps are documented but handled only by hand:
  - A restore revives revoked sessions and invitations (`:192`).
  - A restore can bring back a deleted account's data (`:161`).
  - D1 Time Travel does not cover R2 (`:90`; reconciliation at `:94`).

  Recommendation: script the post-restore steps (revoke sessions and pending invitations older than the restore point, replay deletion tombstones), then run one drill on isolated resources.

## 8. Remediation notes on Astra's proposals

| Finding | Note on Astra's fix |
|---|---|
| C01 | Adequate. Add the handle beside the Settle-up action, which also helps SEC-NEW-3. Do not blanket-flag dotted handles. |
| C02 | Replace the migration count with "all files in order", so it cannot drift again. |
| C03 | Prefer a minimal deletion snapshot plus read- and export-time redaction for deleted accounts over rewriting append-only history. |
| C04 | A simple remap to 500/503 is enough. No new error taxonomy is needed. |
| C05 | "Resolve all advisories" is overcomplex in the short term for five build-only packages. The zod exposure needs the targeted mitigation in SEC-NEW-1 now, then the v4 migration. |
