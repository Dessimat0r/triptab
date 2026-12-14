# L1 / F-05 authentication containment

**14 December 2026 · OPEN · blocks Gate A and Gate B.** Draft against
`18d29e243b0b5e266c0ef321329f97c60683c716`. No production requests,
deployment, data migration or hosted test. Hosted impersonation is unconfirmed.
**Confirmed impersonation is P0.** Stop release work, privately notify the
incident lead and platform owner immediately, preserve restricted evidence,
contain affected ingress and investigate credentials issued during exposure.

The current app is private to two people. No invited beta or public release
is planned by this change. Before any private rollout, confirm separately
that **both** can authenticate independently to the correct existing account
and retain their trips, including any pinned owner. Keep account identifiers
and results private. If either would be locked out, hold deployment pending
approved recovery. A private audience does not prove exclusive ingress.

Scope follows [L1](audit/independent-review-2026-12-13/FINAL_REMEDIATION_PLAN.md#3-long-lead-tracks-start-immediately),
[the matrix, F-05 and DIAG](audit/independent-review-2026-12-13/RELEASE_ACCEPTANCE_MATRIX.md#4-security-and-privacy)
and [the security report](audit/independent-review-2026-12-13/evidence/security/REPORT.md#L276).
The report demonstrates local header trust in the prior build. Tool discovery
does not prove access to private tool calls.

## Platform evidence

OpenAI Sites integration guidance, read 2026-12-14 UTC via the Sites skill.
These dates are retrieval dates. No publication dates or deployment-specific
attestation accompanied the references. SHA-256 covers the reference text
as supplied, UTF-8.

| Official reference | Documented contract | SHA-256 |
| --- | --- | --- |
| Sites / references/identity-and-secrets.md, Request Identity and Service Access | Signed-in requests receive a Site-scoped ID and email. Email and name are contact/display data. Public requests may be anonymous. Service access supplies no visitor identity. | `bbef523afbed85160d5ef0b74534c8516253f7dca5e69323aa7844f3c8b9fb17` |
| Sites / references/site-mcp-server.md | Sites authenticates MCP callers, checks Site visibility and forwards identity headers. The application enforces resource access. | `b1d304a65d7cdffab4a0b2234cebcddd44c6af52a84f8ee9ca360b1b2403999e` |

**Header stripping or overwrite on every path — unknown. Direct Worker
reachability — unknown.** Neither reference promises universal sanitisation,
defines collision handling or attests exclusive ingress. The repository's
`.openai/hosting.json` declares bindings and MCP. The Vite development
middleware and generated local configuration cannot establish hosted routing.
Staging is managed separately in Sites. No authorised isolated staging target,
route inventory or signed results were available.
No assumption about a preview sharing production data is safe.

## Containment and reproducible local evidence

The Worker removes the entire identity header family before dispatch.
Independently, `lib/provider-identity.ts` returns no identity on any route,
even without the wrapper. No runtime flag restores it. The unused page
header helper is removed. Session lookups still require exactly one opaque
cookie, a matching hash, an unexpired session and a live profile.

| Boundary | Candidate behaviour |
| --- | --- |
| Auth, profile, ledger, exports and writes | No provider fallback, provider-based verification, implicit profile creation or public registration. Only the configured pair may use the app. No provider login or new link. Local password sessions retain their account, including the ability to unlink. Existing links are historical state. |
| Receipts | Private image reads still require resource access. Shared settings remain pinned to the canonical account. Matching email or a link cannot bootstrap an owner. The independent plan OAuth flow authorises inference only. |
| Receipt work | New grants require the current session. Old provider grants fail the shared SQL guard before spend and at commit, including resumed work. |
| MCP | Discovery and ping disclose no ledger data. Every tools/call requires provider-only resolution, which now fails with 401 before tool execution. Browser cookies cannot substitute. |

From a clean checkout with Node 24 and npm, run

```sh
npm run install:ci
npx --no-install tsx --test tests/security-headers.test.ts tests/f05.test.ts tests/private-access.test.ts
```

Local result on 2026-12-14 — eleven passed. The wrapper test checks filtering,
body, cookie and abort propagation. The isolated Miniflare tests use migrated
D1, R2, synthetic accounts, blocked external fetch and real route auth.
They assert absent cookies on denied login, unchanged account and trip rows,
empty foreign ledger, denied private image and owner changes, denied MCP,
successful owner access, zero calls when a legacy grant is found before spend,
and a refused commit when found after a mocked call. The fixture has
no configurable remote target. Older positive provider tests explicitly
substitute a synthetic verifier in Node or test-only bundles to keep dormant
behaviour covered. Multi-user fixtures substitute the account list to exercise
arbitrary membership graphs. The F-05 and private access Worker tests use the
real pair policy. They check cross-account denial, simultaneous code redemption,
expiry, conflicting credentials and preservation of a shared trip for both users.
They supply no evidence about hosting.

## Required private staging record

1. Obtain written authorisation, a named operator, test window, isolated data,
   two synthetic principals with disjoint trips/images, a mock inference service
   and an approved candidate deployment. Record SHA, Sites version, Worker
   revision, routing/configuration revision and UTC timestamps. No production,
   shared production bindings or real visitor data.
2. Have platform operations attest the full route inventory, sanitisation order
   and behaviour on anonymous, signed-in and service requests. Obtain control
   plane evidence for direct Worker and preview exposure, alternate routes,
   service bindings and restrictions. Mark absent classes with evidence.
3. For each authorised staging equivalent of the generated domain, custom
   domain, preview/version, embedded, API, MCP, service and independent Worker
   paths, record whether the request reached the Worker. Use restricted
   platform observations **before** app filtering to distinguish gateway
   behaviour from containment. Verify absent, conflicting and duplicate identity
   metadata with anonymous and authenticated controls. Keep diagnostics with
   [the custodian](audit/independent-review-2026-12-13/evidence/README.md#withheld-from-the-public-repository).
4. Repeat the boundary table with valid, expired, revoked and mismatched
   sessions. Check actual tool calls, owner bootstrap and replacement, receipt
   bytes, background resumption and write effects. Include positive password
   login, reset, own-trip saves and own receipt reads. Compare account, session,
   credential, link, ownership and trip state before and after each case.
5. Retain only redacted results by ingress, expected/observed principal class,
   status, state delta, evidence reference and reviewer. Missing classes,
   unexplained differences or a different candidate keep both gates blocked.
   Obtain independent security sign-off. Never restore raw-header trust.

## Product decision required before rollout

**Pending.** Product owner, decision, rationale, compensating controls and
review date must be recorded before approval. Proposed temporary restriction
suspends provider-only sign-in, new links, external tools and first owner setup.

- Inventory provider-only profiles including legacy IDs without links, linked
  password users, outstanding invitations, unsynced drafts and pinned owners
  on an authorised copy. Verify email delivery and support communications.
- Existing password users may sign in or use existing mailbox reset for a
  credential. Reset invalidates previous sign-ins and links. Review historical
  provider-assisted credential creation, email verification, sessions and pins
  for independent provenance before trusting existing state. Containment
  cannot undo earlier compromise. Quarantine uncertain cases for incident
  review before activation.
- Both current users report signing in via ChatGPT. They risk losing access. Preserve data and IDs. Do not merge by
  email, issue credentials from header claims, transfer pins or advise creating
  another account to recover trips. The [proposed private setup](private-access.md)
  is disabled without explicit, time-limited operator grants. It uses independent
  ownership checks and preserves both canonical account IDs. No codes have
  been issued for live accounts. This proposal is not approved.
