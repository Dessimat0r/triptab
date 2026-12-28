# Engineering assessment through 2a59469 (28 December 2026)

The assessment uses merged source, automated checks and the acceptance plan. Pending PRs receive no credit. V means complete with automated verification for that scope. I means implemented with outstanding acceptance checks. P means partial. N means unstarted. B means externally blocked. Each finding appears once, grouped by status until the next letter. Package status covers its own scope, including interim protections. Findings cover the full defect across packages. F-05 is a separate gate.

| Package | State | Findings | Evidence or outstanding work |
| --- | --- | --- | --- |
| 1.1 | I | I O1, O2, O3, V O7 | Offline queue safeguards, pending physical-device checks |
| 1.2 | V | V U1 | Invitation identity |
| 1.3 | I | I F6 | Attendance-aware selection and dated lines |
| 1.4 | I | I R01 | Confirmation evidence, pending consented receipts |
| 1.5 | I | P OPUS-01, I F5 | Cap warnings and individually confirmed payments |
| 1.6 | I | P D1, V D2 | Multi-use refusal and named-credit disclosure exercised in offer-containment.spec.ts. Repeated-use pricing remains isolated in 3.2. |
| 1.7 | V | V F7, OPUS-02, OPUS-03 | CSV round trips and traveller mapping |
| 1.8 | I | I OPUS-06, C01, OPUS-07 | Invitation and destination binding, pending hosted checks |
| 1.9 | I | V OPUS-05, C04, P C05 | Request bounds and storage errors; #189 patched critical RSC; Next/Sharp #191 merged; Vite/cross-spawn/source-map-js/fast-uri #192 and compatible transitive #195 merged; remaining Zod/pinned tooling/reachability pending |
| 2.1 | V | - | Independent oracle and archived vectors |
| 2.2 | P | P F4, V F3 | Recording off, legacy tie order preserved |
| 2.3 | P | - | Synthetic rehearsal only, hosted reconciliation pending |
| 2.4 | P | - | Isolated currency limits |
| 3.1 | P | P F1, F2 | Candidate rounding, writer compatibility pending |
| 3.2 | P | I D4, V D3, D5 | expense-readiness.test.ts checks the negative-share blocker. discounts.spec.ts exercises legacy rows and duplicate warnings. #186 rehearses explicit grouping and caps only. Full rule and writer compatibility remain open. |
| 3.3 | P | - | FX consent only |
| 4.1 | P | I O5, P O6, I R02, V U10 | Payment recovery #157/#169/#179 and reviewed allocations #172 require session and device acceptance. #171 covers saved manual attachments and Keep their version followed by Escape. #187, #193 and #196–199 extend reviewed drafts. Saved OCR-linked expenses and all photo transitions still need coverage. |
| 4.2 | I | I OPUS-08, OPUS-09 | Offline queue and capture revisions, lost responses, storage persistence and sign-out #163/#170. Device eviction and installed-app lifecycle remain unverified. Editor attachment work belongs to 4.1. |
| 4.3 | I | I R04, R05, U2, OPUS-10, V OPUS-11 | Receipt review and offer attribution; cross-buyer scope shown once (14 receipt UI model checks passed on d6534fd); consented receipts remain |
| 4.4 | B | B C03 | New deletion snapshots minimised in #176; #184 merged deleted-member contact/payment read projections; retention decision required before historical removal |
| 5.1 | I | I U4, V OPUS-04, OPUS-14 | #178 merged whole-unit display/input and neutral status wording; device checks remain |
| 5.2 | I | I U3, OPUS-13, A3, U8, A4 | Navigation, physical large-text acceptance pending |
| 5.3 | I | I OPUS-12 | Allocation shortcuts and range selection |
| 5.4 | I | I U9, A5, U5, A1, A2, V A6, U6, I U11 | Focus #175/#177 and editor Back #181. The agreed private ChatGPT invitation flow supersedes the registration step. invitation-handoff.spec.ts covers three layouts and both motion preferences. Hosted identity and assistive technology remain open. |
| 5.5 | I | I U7 | Static catalogue debt is empty after #174/#182/#185. Payment review and balances use formatMoney. Keep beta labels until rendered copy and dynamic strings pass native-language checks. |
| 6.1 | I | - | CI coverage and prior clients, candidate replay pending |
| 6.2 | I | V C02, C06 | README and operations guidance include readiness checks and migration order through 0024 (#190). Hosted rehearsal remains open. |
| 6.3 | B | - | Hosted identity, device, assistive technology, backup and candidate evidence |

Of 59 findings, 19 are V, 32 I, 7 P and one B. This estimates 86% implemented (51/59) and 32% verified (19/59). Each finding has equal weight. Partial and blocked work receives no credit. Of 28 packages, 3 are V, 16 I, 7 P and 2 B. No items are unstarted.

## Release evidence still required

Neither Gate A nor Gate B has passed. A green synthetic replay preserves the archived 227 discrepancies and cannot demonstrate a production restore. Keep format 5 and historical allocations unchanged. Do not activate new rounding, currency limits, recording or correction rules based on this assessment.

Record build, environment, date, outcome and a redacted evidence reference for each outstanding acceptance check. Never include account tokens, real images or ledger contents in this register.

| Check | Evidence to collect |
| --- | --- |
| iPhone Safari and installed PWA | Interrupt each editor before and during save, resume the same account offline and online, switch holidays, then sign out and check another account. Verify persistence refusal and OS eviction messaging. |
| Assistive technology | Repeat navigation, validation, Retry, modal exit and settlement Review with VoiceOver, largest text, reduced motion and an external keyboard. Record focus and announcements. |
| Hosted identity | Verify the gateway, ChatGPT return to the pending invitation, revoked sessions and former-member denial. Confirm profile, trip and receipt IDs survive. |
| Receipts and retention | Evaluate consented real receipts against annotated totals and named allocations. Record the retention decision before any historical purge. |
| Financial release | Follow the operations runbook for an authorised D1 and R2 restore, member-level reconciliation, unchanged settled balances, downgrade fencing and rollback. Keep affected-member consent separate from rehearsal. |
