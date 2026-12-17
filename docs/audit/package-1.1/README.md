# Package 1.1 browser evidence

Baseline `0edbdcc89d753b81e452d9d7a517c8bfed5d7b80` is the approved package 1.6 follow-up on main. Seven regression checks failed against a production build of that revision in Chromium. The comparison used synthetic account and trip fixtures, a locally installed service worker and real IndexedDB for the queue.

## Acceptance matrix

| Finding | Baseline reproduction | Candidate expectation and automated check |
| --- | --- | --- |
| O1 | Capture an £8.50 expense with a receipt photo and a separate control expense. Reopen TripTab, return HTTP 503 from offline sync and tap Discard once. The selected IndexedDB row and photo were removed immediately. | The three controls are visibly spaced with at least 24 × 24 CSS pixel targets. Discard uses destructive styling. The dialog names the expense, amount and photo state. Cancel keeps the whole row and exact photo bytes. Confirming a stale revision leaves the updated row intact. Confirming the current revision removes only that row after reload. |
| O2 | Fill the offline form, select a photo and click Try again with the origin unreachable. The worker returned a new offline document with an empty form. In the pending editor, Escape closed a dirty form without asking. | Failed retry keeps the document, fields and selected file. Dismissing the confirmation after reconnect preserves them too. Escape asks before abandoning pending changes. Cancel retains the changed title and amount, the original attachment and unchanged IndexedDB data. |
| O3 | Save after scrolling through a 390 × 330 viewport. The status existed above the viewport with an intersection ratio of 0. | Local save moves focus from the input to the full, in-view `role="status"` message. The cold-start success test separately verifies the synchronised notice after the server accepts the entry and the queue drains. Headless tests use a shortened viewport and focused input to model constrained mobile space. |
| O7 | Seed a recoverable draft and close an untouched new editor. The banner disappeared. Resume a seeded draft and press Escape without typing. The editor closed without a confirmation. | Untouched close preserves the recovery banner through reload. Resumed Escape asks before discard, cancel retains the draft and confirmed discard clears it. The unit test checks account, trip and entry identity, stale banner state and a failed write of a different draft. |
| O5 interim | Edit an existing payment note and dispatch a cancelable `beforeunload` event. The event was allowed. | Dirty payment fields cancel `beforeunload` during editing, review, failed save and cancelled discard. After successful save or confirmed discard the event is allowed again. |

The queue tests use the `offline-chromium` and `offline-webkit` projects. They verify service-worker control and disconnect an HTTP proxy to reproduce a failed navigation without substituting for browser storage. The payment check dispatches the cancelable event in the document so it can assert the application's behavior in both engines.

## Chromium screenshots

| Baseline save viewport | Candidate save viewport |
| --- | --- |
| ![Offline save button and retry link with the save status out of view](offline-status-before.png) | ![Local save status fully visible above the form](offline-status-after.png) |

![Discard dialog naming the pending expense, £8.50 amount and attached photo, with Cancel first](pending-discard-confirmation.png)
