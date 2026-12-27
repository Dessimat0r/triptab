# Engineering assessment at 74ba3db and recovery follow-ups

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
| 1.9 | I | V OPUS-05, C04, P C05 | Request bounds and storage errors, refresh advisories |
| 2.1 | V | - | Independent oracle and archived vectors |
| 2.2 | P | P F4, V F3 | Recording off, legacy tie order preserved |
| 2.3 | P | - | Synthetic rehearsal only, hosted reconciliation pending |
| 2.4 | P | - | Isolated currency limits |
| 3.1 | P | P F1, F2 | Candidate rounding, writer compatibility pending |
| 3.2 | P | I D4, P D3, D5 | Complex scopes and precedence pending |
| 3.3 | P | - | FX consent only |
| 4.1 | P | P O5, O6, R02, U10 | History payment recovery merged (#169); wider draft work outstanding |
| 4.2 | P | I OPUS-08, P OPUS-09 | Acknowledgements; offline capture scope and in-flight form guards; wider drafts and device lifecycle pending |
| 4.3 | P | I R04, R05, U2, OPUS-10, P OPUS-11 | Receipt review and offer attribution |
| 4.4 | B | B C03 | Retention decision required before historical removal |
| 5.1 | P | I U4, P OPUS-04, OPUS-14 | Amounts and status language |
| 5.2 | I | I U3, OPUS-13, A3, U8, A4 | Navigation, physical large-text acceptance pending |
| 5.3 | I | I OPUS-12 | Allocation shortcuts and range selection |
| 5.4 | P | I U9, A5, U5, A1, A2, P U6, A6, U11 | Focus and stale screen cases |
| 5.5 | P | P U7 | Translation and formatting gaps |
| 6.1 | I | - | CI coverage and prior clients, candidate replay pending |
| 6.2 | P | V C02, C06 | README corrected, rollout runbooks pending |
| 6.3 | B | - | Hosted identity, device, assistive technology, backup and candidate evidence |

Of 59 findings, 10 are V, 27 I, 21 P and one B. This estimates 63% implemented (37/59) and 17% verified (10/59), with no credit for partial mitigations. Of 28 packages, three are V, ten I, thirteen P and two B. Neither release gate has passed. The classification uses prior merged evidence pending current candidate verification.
