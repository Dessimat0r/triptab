# Manual expense recovery state

A recovery scope is an account and holiday. The shared slot has a generation even when empty after a removal. A fresh editor can claim an empty slot in its first transaction. A resumed editor or checkpoint must match its observed generation. An occupied slot also requires the originating entry ID. The editor advances its ownership only after IndexedDB commits a transaction. A conflict leaves the editor's form intact and ends that editor's right to publish over the competing revision.

Web Locks still control when manual draft mutations start. The generation read, comparison, mutation and legacy dismissal commit in one IndexedDB transaction. Cross-document localStorage reads and storage-event delivery cannot establish ownership. Notifications prompt other tabs to reread the database. Resume and discard also read the database directly, even when a notification has yet to arrive.

The tab checkpoint is written synchronously before shared publication. Its origin is the shared generation it was based on. Editor identity and an edit sequence also identify publications from the same editor that finish while a later edit is in progress. A checkpoint shadows only its own predecessor. A competing shared revision appears separately. When a competitor is removed, the pending tab draft remains available for review and cannot republish against the competitor's now-empty slot. A shared commit records the tab token it supersedes, even when a failed storage operation leaves that token in sessionStorage. Discard can remove the same checkpoint if it committed while confirmation was open. A subsequent publication must still survive a stale confirmation.

Discard captures the observed draft before asking for confirmation. It clears the matching shared predecessor before removing a tab checkpoint. Newer competing records survive, including after successful expense save. An expense already on the ledger can only be resumed as an explicitly separate expense. Legacy content is identified by a fingerprint and dismissed in IndexedDB. The old browser storage keys remain under earlier bundles' control. The rejected candidate’s v2 record and dismissal marker can bootstrap a slot. Once the slot is committed in IndexedDB, later v2 writes cannot change it. Earlier v1 bundles can still contribute separate drafts through their own key.

A failed checkpoint update invalidates the previous checkpoint when possible and warns immediately while leaving the current form intact. A failed shared commit leaves the previous transaction's state intact and is reported to the editor. A failed discard reports that an earlier copy may survive. When storage cannot record invalidation or a tab disappears before publication, a later tab cannot tell from an old copy whether newer input was lost. Consequently a recovered manual expense requires deliberate verification of its amounts before submission. Existing unresolved amount text still requires correction.

## Reproduction against 2f91342

The independent review archive was unavailable. The reproduction used a production build of `2f91342bf48d54dfb46365efc5004739fdbd723e`, real browser Web Locks and native storage. Injected failures were separate from runs that filled sessionStorage to an actual `QuotaExceededError`.

| Finding | Rejected build in Chromium and WebKit | Replacement regression check |
| --- | --- | --- |
| Checkpoint update failure | After typing ₫1,600,000, both genuine quota exhaustion and a refused checkpoint write left ₫300,000 in sessionStorage without immediate feedback. Refresh restored that amount with Save enabled. | The open editor preserves ₫1,600,000 and gives an immediate warning. Successful invalidation removes the tab copy. If removal also fails, the surviving amount still requires deliberate verification. |
| Discard of a superseding checkpoint | Discarding the tab's ₫1,500,000 checkpoint brought back its ₫250,000 shared predecessor with Save enabled. | Confirmed discard removes the matching shared predecessor and the tab copy. |
| Competing edits after refresh | The ₫310,000 checkpoint hid the other editor's ₫450,000 shared draft. Once the other editor discarded its draft, the ₫310,000 checkpoint offered Save immediately. | Both sources are shown. Discarding the tab copy preserves the competing record byte for byte. Discarding the shared copy leaves the tab snapshot available for verification without giving it the vacant shared slot. |
| Shared publication, removal and legacy dismissal failures | A failed unresolved publication coupled with refused removal or legacy marker writes left ₫250,000 visible in another tab with Save enabled. Closing the form showed no cleanup warning. | Injected native transaction aborts preserve the last committed revision. Failed publication and discard give specific feedback. The observer must verify recovered amounts, even if no invalidation could be recorded. Legacy fingerprint dismissal commits atomically and is independently retryable. |
| Competing writes | Chromium passed 24 of 24 instrumented trials. WebKit passed 23 of 24. In WebKit trial 23 both callbacks read the originating generation and wrote their own replacement. | The browser test instruments native readwrite transaction reads and commit events. The second callback must read the winning generation and make no commit. The losing form stays intact, and a separate reloaded document reads the winner. |

The failing WebKit pair recorded these operations in lock order. Browser instrumentation forwarded the native calls and observed storage events separately.

| Callback | Native read | Native write | Callback exit and notification |
| --- | --- | --- | --- |
| First queued editor | `0347596d-fae1-45ad-b798-8fb75d21abcf` | `f6eae298-ddef-402d-9d83-2e4dd930d0a6` | Exited before the next callback entered |
| Second queued editor | `0347596d-fae1-45ad-b798-8fb75d21abcf` | `f5798266-8193-4065-96b0-437dccf5e6c0` | Received the first editor's storage event after exiting |

## Browser limits

Shared publication and clean-up require Web Locks and functioning IndexedDB. Legacy migration additionally needs access to its localStorage source. BroadcastChannel is only a refresh signal. Focus and explicit recovery actions reread storage. If all mechanisms refuse a write, no tab can reliably distinguish an earlier committed snapshot from newer input that was lost before publication. Recovery may lose that newer input on a browser refresh, eviction or tab close. The editor warns while it has the input, and reopened manual drafts require amount verification. The safety check cannot be retrofitted into an already running older bundle. Headless WebKit exercises the storage APIs, with physical-device checks still in L4.
