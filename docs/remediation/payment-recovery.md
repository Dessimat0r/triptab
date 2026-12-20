# Package 4.1: payment recovery payload and resume boundary

This is an editor-only contract for shared-store integration, not an enabled persistence feature. It adds no keys, writes, migrations or payment API behaviour.

- The payload has a stable payment ID and raw, bounded form fields. It excludes Review/confirmation state, bank destinations, calculated balances and the original record's contents. Edits carry a digest of the original posted payment instead.
- Resume must be driven by a fresh authorised trip read and the same account/trip/generation and logout-epoch guard as the chosen slot. Recheck the guard before exposing restored fields, including after asynchronous digest work.
- A new ID already present in the ledger is not reposted and does not prove what happened. An edited payment that changed or disappeared stays a protected recovery choice. A currency change or missing traveller never silently retargets it.
- Success opens a fresh entry form, not Review. Invalid amount text stays unchanged and must pass the normal form validation. The existing payment save and write-outcome contracts remain authoritative.

Before wiring the editor, extend the existing recovery service with a discriminated payment entry in the same IndexedDB database, distinct from the expense slot and without expense legacy imports. Prove staged older-bundle compatibility; adopt the account/logout and generation-conditional clear rules so another tab's draft cannot be erased. Decide retention for stored note/method fields and add expiry/removal on sign-out or lost access. Cover refresh, quota failure, interrupted writes, lost acknowledgement, fresh review, concurrent tabs and changed/removed payments in the rendered journey before enabling it.
