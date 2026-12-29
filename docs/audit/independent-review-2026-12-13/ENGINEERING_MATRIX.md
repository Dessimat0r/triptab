# Engineering assessment · 29 December 2026

Latest integrated triage from the tracker, exact-head CI and plan. The previous verified baseline is main commit `ac8c61bfa48aec09abad311375687650b9857285` (after #240). This is not a hosted release sign-off. V means complete with automated verification for that scope. I means implemented with outstanding acceptance checks. P means partial. N means unstarted. B means externally blocked. Each finding appears once, grouped by status until the next letter. Package status covers its own scope, including interim protections. Findings cover the full defect across packages. F-05 is a separate gate.

| Package | State | Findings | Evidence or outstanding work |
| --- | --- | --- | --- |
| 1.1 | I | I O1, O2, O3, V O7 | Offline queue safeguards, pending physical-device checks |
| 1.2 | V | V U1 | Invitation identity |
| 1.3 | I | I F6 | Attendance-aware selection and dated lines |
| 1.4 | I | I R01 | Confirmation evidence, pending consented receipts |
| 1.5 | I | P OPUS-01, I F5 | Cap warnings and individually confirmed payments; remaining payment capacity #223 merged (52341809211), covers full debt and next safe payment |
| 1.6 | I | P D1, I D2 | Offer containment and consistent named-discount explanation; actual D1 activation remains gated |
| 1.7 | V | V F7, OPUS-02, OPUS-03 | CSV round trips and traveller mapping |
| 1.8 | I | I OPUS-06, C01, OPUS-07 | Invitation and destination binding, pending hosted checks |
| 1.9 | I | V OPUS-05, C04, I C05 | Request bounds and storage errors; #189 patched critical RSC; Next/Sharp #191 merged; Vite/cross-spawn/source-map-js/fast-uri #192 and compatible transitive #195 merged; additional collection bounds #194 merged; Zod 4.6.6 and complete current-lock runtime disposition merged in #224 (six checks 52315274953); dev-only pinned tooling and hosted acceptance separate |
| 2.1 | V | - | Independent oracle and archived vectors |
| 2.2 | P | P F4, V F3 | Recording off, legacy tie order preserved |
| 2.3 | P | - | Synthetic rehearsal only, hosted reconciliation pending |
| 2.4 | P | - | Isolated currency limits |
| 3.1 | P | P F1, F2 | The format-6 editor and checked ledger writes store the approved membership, named adjustments and exact final shares. Historical corrections and wider writer compatibility remain open |
| 3.2 | P | I D3, D4, D5 | #234 confirms portion replay against trusted evidence. Complex scopes and precedence pending; merged dormant #228 (52364203013) adds exact unit-price reconciliation and per-use identity; #229 (52368244825) standalone D1 exact proportional rehearsal covers three audit counterexamples and 90 independent native/foreign vectors; the format-6 editor saves explicit units, per-use prices and savings, including explicit stacked net prices. Historical correction and activation remain; discount UX validates edited-price failures and removes redundant blank control without changing stored calculations; #186 merged; six exact checks 52249584070 and 600 independent comparisons for repeated-use groups/per-use caps (dormant) |
| 3.3 | P | - | Format-6 per-entry review and approvals reuse FX consent, with an expiring pending proposal and a settled-balance guard. Migration 0025 requires the private rollout gates |
| 4.1 | I | I O5, R02, U10, O6 | #232 protects occupied drafts, #236 retries unreadable photos, #235 fences stale amounts and retains uncertain payments. History payment (#169), saved photo-linked expense (#171), receipt allocations (#172) and payment bootstrap (#179) merged; receipt name/purchase/explicit amount recovery merged (#187 includes #183), typed translated-name recovery merged (#193); #196 and #197 merged explicit currency, FX, added/removed lines, printed raw text and applied adjustment recovery. #198/#199 merged (52233025387/52234570297); inbox photo recovery #200 and exact confirmed manual cleanup #205 merged; #206 all six exact checks 52253469605 verify same-account reauthentication and isolation from a different account, with physical/restart acceptance outstanding. #209 exact run 52268058656 merged online editor photo recovery; #210 exact run 52270598727 merged personal edits during recognition; #211 exact run 52272575739 merged explicit translation pair recovery. Waiting-form recovery #219/#221 and exact CI 52300350546/52309474914; saved scan recovery #222 merged (52336595153), protects posted allocations; #202 merged (52347132106) proves interrupted attachment retry; #225 merged (52320235039), covers save-first stale-save conflict; physical device and sign-out acceptance remains |
| 4.2 | P | I OPUS-08, P OPUS-09 | #233 and #237 fence suspended and cold-start reads in v17. Offline checkpoint/atomic queue and sign-out merged (#170); inbox photo retry/acknowledgement #200 merged; wider local sign-out safeguards plus uniquely identified legacy v1 cleanup #227 merged (52361883857); unknown or inaccessible old-tab copies and physical-device checks pending |
| 4.3 | I | I R04, R05, U2, OPUS-10, V OPUS-11 | Receipt review and offer attribution; cross-buyer scope shown once (14 receipt UI model checks passed on d6534fd); consented receipts remain |
| 4.4 | B | B C03 | New deletion snapshots minimised in #176; #184 merged deleted-member contact/payment read projections; retention decision required before historical removal |
| 5.1 | I | I U4, V OPUS-04, OPUS-14 | #178 merged whole-unit display/input and neutral status wording; device checks remain |
| 5.2 | I | I U3, OPUS-13, A3, U8, A4 | Navigation, physical large-text acceptance pending |
| 5.3 | I | I OPUS-12 | Allocation shortcuts and range selection |
| 5.4 | P | I U9, A5, U5, A1, A2, V A6, I U6, U11 | Panned keyboard focus #175 merged; merged #177 keeps history Retry/Refresh focus; editor Back guard #181 merged with all six CI checks; #212 merged with all six exact-head checks (52274402577), direct private invitation sign-in under approved existing ChatGPT account policy; hosted identity, physical navigation and stale screen checks remain |
| 5.5 | I | I U7 | Original-amount/count (#174) and adjustment controls (#182) merged; #185 merged (six checks 52236153860), eliminates original static debt; expanded conditional and receipt capture/localisation closes 54 missing keys; the four-language rendered money acceptance #225 merged with six passing checks (52320235039) |
| 6.1 | I | - | CI coverage and prior clients; #203 merged (52352345345), audit register reconciliation; final hosted candidate acceptance pending |
| 6.2 | P | V C02, C06 | README corrected; #190 merged readiness and 0022–0024 rollout runbook; hosted acceptance pending |
| 6.3 | B | - | Hosted identity, device, assistive technology, backup and candidate evidence |

Of 59 findings: V=14, I=38, P=6, N=0, B=1 (after the posted scan recovery merge; capacity candidate does not change the existing F5 count). This estimates 88% implemented (52/59) and 24% verified (14/59), with no credit for partial mitigations. Of 28 packages: V=3, I=14, P=9, N=0, B=2. Neither release gate has passed. The merged deletion event mitigation does not close C03.
