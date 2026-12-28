# Engineering assessment based on c3c8b3d (27 December 2026)

Provisional triage from the integrated tracker, CI and plan. V means complete with automated verification for that scope. I means implemented with outstanding acceptance checks. P means partial. N means unstarted. B means externally blocked. Each finding appears once, grouped by status until the next letter. Package status covers its own scope, including interim protections. Findings cover the full defect across packages. F-05 is a separate gate.

| Package | State | Findings | Evidence or outstanding work |
| --- | --- | --- | --- |
| 1.1 | I | I O1, O2, O3, V O7 | Offline queue safeguards, pending physical-device checks |
| 1.2 | V | V U1 | Invitation identity |
| 1.3 | I | I F6 | Attendance-aware selection and dated lines |
| 1.4 | I | I R01 | Confirmation evidence, pending consented receipts |
| 1.5 | I | P OPUS-01, I F5 | Cap warnings and individually confirmed payments |
| 1.6 | I | P D1, D2 | Offer containment only |
| 1.7 | V | V F7, OPUS-02, OPUS-03 | CSV round trips and traveller mapping |
| 1.8 | I | I OPUS-06, C01, OPUS-07 | Invitation and destination binding, pending hosted checks |
| 1.9 | I | V OPUS-05, C04, P C05 | Request bounds and storage errors; #189 patched critical RSC; Next/Sharp #191 merged; Vite/cross-spawn/source-map-js/fast-uri #192 and compatible transitive #195 merged; remaining Zod/pinned tooling/reachability pending |
| 2.1 | V | - | Independent oracle and archived vectors |
| 2.2 | P | P F4, V F3 | Recording off, legacy tie order preserved |
| 2.3 | P | - | Synthetic rehearsal only, hosted reconciliation pending |
| 2.4 | P | - | Isolated currency limits |
| 3.1 | P | P F1, F2 | Candidate rounding, writer compatibility pending |
| 3.2 | P | I D4, P D3, D5 | Complex scopes and precedence pending; #186 candidate rehearses explicit repeated-use grouping and exact per-use caps (dormant) |
| 3.3 | P | - | FX consent only |
| 4.1 | P | P O5, O6, R02, U10 | History payment (#169), saved photo-linked expense (#171), receipt allocations (#172) and payment bootstrap (#179) merged; receipt name/purchase/explicit amount recovery merged (#187 includes #183), typed translated-name recovery merged (#193); #196 and #197 merged explicit currency, FX, added/removed lines, printed raw text and applied adjustment recovery. #198 and #199 merged, exact CI 52233025387/52234570297 verified; inbox/photo editor coverage and automatic pairing refresh remain |
| 4.2 | P | I OPUS-08, P OPUS-09 | Offline checkpoint/atomic queue and sign-out merged (#170); physical-device checks pending |
| 4.3 | I | I R04, R05, U2, OPUS-10, V OPUS-11 | Receipt review and offer attribution; cross-buyer scope shown once (14 receipt UI model checks passed on d6534fd); consented receipts remain |
| 4.4 | B | B C03 | New deletion snapshots minimised in #176; #184 merged deleted-member contact/payment read projections; retention decision required before historical removal |
| 5.1 | I | I U4, V OPUS-04, OPUS-14 | #178 merged whole-unit display/input and neutral status wording; device checks remain |
| 5.2 | I | I U3, OPUS-13, A3, U8, A4 | Navigation, physical large-text acceptance pending |
| 5.3 | I | I OPUS-12 | Allocation shortcuts and range selection |
| 5.4 | P | I U9, A5, U5, A1, A2, V A6, I U6, P U11 | Panned keyboard focus #175 merged; merged #177 keeps history Retry/Refresh focus; editor Back guard #181 merged with all six CI checks; physical navigation and stale screen cases remain |
| 5.5 | P | P U7 | Original-amount/count (#174) and adjustment controls (#182) merged; #185 merged (six checks 52236153860), eliminates original static debt; expanded conditional and receipt capture/localisation candidate closes 54 missing keys, rendered CI pending |
| 6.1 | I | - | CI coverage and prior clients, candidate replay pending |
| 6.2 | P | V C02, C06 | README corrected; #190 merged readiness and 0022–0024 rollout runbook; hosted acceptance pending |
| 6.3 | B | - | Hosted identity, device, assistive technology, backup and candidate evidence |

Of 59 findings, 14 are V, 28 I, 16 P and one B. This estimates 71% implemented (42/59) and 24% verified (14/59), with no credit for partial mitigations. Of 28 packages, three are V, twelve I, eleven P and two B. Neither release gate has passed. The classification includes #178, merged after all six exact-head CI jobs passed; #177 and #182 are merged and main CI passed. The merged deletion event mitigation does not close C03.
