# Package 1.1 recovery race follow-up

Baseline `a5fca8c485e1a7a098ff9ab557beb65167b70b2e`. The review reproduction patch was unavailable in the workspace. The two cases were reconstructed in `tests/browser/amount-limit-lifecycle.spec.ts` and exercised in separate same-origin tabs with real localStorage.

| Reproduction | Baseline in Chromium and WebKit | Corrected behavior |
| --- | --- | --- |
| Resume in A and B, open the discard confirmation in A, persist a new title in B, confirm in A. | The recovery banner disappears and B's newer draft is lost. | A closes and the banner offers B's newer title. B's exact stored record survives. |
| Leave A's banner on the old title, persist a new title in B, click Resume in A and leave A untouched. | A opens the old title and its automatic write replaces B's recovery record. | A re-reads and opens the latest title for the same entry. The stored record stays byte-identical after the debounce. |

The contention test holds the actual Web Lock, queues two debounced writes, and checks the browser's lock queue before releasing it. Only the first write can advance the shared revision. A second write at the same timestamp gets a distinct generation. The losing editor preserves its in-memory fields, including after cancelled discard, and cannot claim the slot after the current owner clears it. Other tests exercise a stale banner discard, a stale successful expense save, quota refusal and unresolved-amount cleanup, loss of Web Locks, account and holiday transitions while a write is waiting, and resuming legacy data.

## Storage guarantees and limits

Updated tabs take the same exclusive Web Lock for all mutations of a recovery slot. The revision check and the write, discard, or failed-write cleanup run within that lock. The original browser storage key is retained. Existing records without a generation are compared using their exact stored value until their first versioned write. Each new write has a fresh generation and its account and holiday identity. Storage events keep the banner current when available, and Resume checks the record again at activation.

This manual recovery still has one slot per account and holiday. An editor cannot replace a draft it does not own. Browsers without Web Locks can read existing records, with writes and deletion disabled. Locks protect cooperating tabs running the corrected code. Refresh older TripTab tabs before continuing the same draft across tabs. An edit still waiting for its lock is in memory, so a forced close before the lock is granted can lose that edit. The existing immediate-refresh regression exercises the uncontended unresolved-amount path in Chromium and WebKit. Physical-device checks remain in L4.
