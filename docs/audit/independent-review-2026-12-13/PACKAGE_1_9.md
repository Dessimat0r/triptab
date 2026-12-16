# Package 1.9 request limits and error handling

## Incoming request bodies

Limits are inclusive and measured in bytes. The shared reader rejects an over-limit decimal `Content-Length` before consuming the stream and counts bytes independently as they arrive. It cancels the reader on overflow. Missing, malformed or understated lengths cannot bypass the byte count. The route's authentication, origin and financial-format checks still determine which requests reach body parsing.

| Routes and methods | Limit | Supported payload |
| --- | ---: | --- |
| POST `/api/ledger` | 2,000,000 | Existing snapshot and per-trip revision requests, including saved receipt metadata. The separate stored trip and ledger budgets still apply. |
| POST `/api/import` | 2,000,000 | Existing client limit for one selected trip in its JSON request envelope. The larger client-side export file can contain multiple trips. |
| POST `/api/offline-expenses` | 128,000 | One queued expense and its account and trip IDs. An associated image is uploaded separately. |
| POST `/api/receipt` | 5 MiB | One JPEG, PNG or WebP image. |
| POST `/share-receipt` | 11 MiB | Browser share fallback for a single image up to 10 MiB with room for multipart framing. The installed service worker also handles photo sharing locally. |
| POST `/mcp` | 1,500,000 | One JSON-RPC message, including a receipt draft update with text, line evidence and offer proposals. Images are retrieved by reference. The old post-buffer limit counted UTF-16 code units. The new limit counts UTF-8 bytes. String RPC IDs can contain up to 256 UTF-16 code units so error envelopes stay small. |
| POST `/api/receipt/translate` | 150,000 | Up to 200 translation rows with bounded item text and receipt context, or one language suggestion. |
| POST `/api/push`, `/api/trip-language` | 8,192 | Web Push endpoint and subscription keys, or language preferences with one display key. |
| POST `/api/account`, `/api/auth`, `/api/interface-language`, `/api/invite`, `/api/notification-preferences`, `/api/profile`, `/api/receipt/ai-settings`, `/api/remind`, `/api/trip` | 4,096 | Compact account and trip actions, credentials, preferences, and identifiers. |
| POST `/api/chatgpt-plan/start`, `/api/receipt/process`, and PUT `/api/receipt/offer-rules` | 2,048 | A return path, one saved draft fingerprint and its IDs, or one compact offer rule. |

The route inventory covers server reads of incoming request bodies. Provider response parsing, local file imports and the browser's local receipt handling have their own entry points. Other HTTP methods use headers, path or query values.

## C05 Zod disposition

The lockfile resolves Zod **3.25.76**. [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) lists releases below **4.6.6** as affected. The GitHub advisory API and npm registry were checked on 2026-12-16. npm lists **3.25.76** as the latest 3.x and **4.6.7** as the latest release. The request and shared model schemas use the Zod 3 API, so a fixed major release would require a migration.

The mitigation keeps the existing byte limits and tests an array's existing size limit before asking Zod to parse its elements. The same guards apply to nested receipt scans, items, aliases, adjustments and offer proposals. Existing participant limits on percentage and unit maps also apply before parsing their values. The synchronous Zod 3 parse adapter stops after five confirmed issues on the affected request paths. Failed alternatives of an ordinary union use Zod's branch-local contexts. The adapter depends on the locked Zod 3 parse context and has regression coverage for custom refinements and valid union alternatives. Provider schemas and candidate-bundle dependency assessment remain part of L2 where applicable.

## Response handling

HTTP APIs retain the `error` string for current clients. Zod responses add up to five issues with allowlisted paths and bounded messages. Malformed JSON and invalid values use 400 and a body exceeding its byte ceiling uses 413. D1, R2 and unexpected errors surface as 500 or 503 with retry guidance. MCP uses JSON-RPC error envelopes for body and infrastructure failures and retains the MCP tool-error result for invalid arguments and other actionable tool failures. Existing authentication, permission, conflict and financial-format responses retain their meaning.

Ledger and import clients only advance on a successful save. Offline sync retains the queued entry on every refusal and reports the error. A retry uses the same expense ID so a lost write response does not create a duplicate.

## Independent review corrections

### P2-01 collection checks

| Field | Early maximum | Existing constraint |
| --- | ---: | --- |
| MCP receipt percentages, metadata patch percentages and item percentages | 50 keys | A holiday has at most 50 travellers. The saved receipt and item schemas already enforce this participant limit. Nullable receipt percentages can still clear a split. |
| Exact adjustment member amounts | 50 keys | Every named participant must belong to the trip roster. |
| Scoped adjustment portions | 200 keys | Each key must name one of the selected lines. An adjustment can select up to 200 lines. |
| Manual item allocations in strict posted-expense validation | 200 keys | Posting requires an allocation for each selected line. Structural reads and draft validation continue to accept unmatched allocations that the application may retain for review. |
| Item translations | One per supported receipt language | The map keys come from the existing receipt language enum. |
| Remembered display choices | 2,000 keys | Language preferences already enforce this maximum across a trip. |

Saved traveller weights are historical calculation inputs. They can retain keys from previous rosters or imported snapshots, so the request byte and issue limits remain their resource bounds.

The review's instrumented MCP test submitted 51 numeric shares separately in the receipt metadata, metadata patch and item fields. The prior candidate validated all 51 values in each case. The corrected candidate rejects each map before visiting a value, with the existing MCP tool-error result. A real D1 fixture checks that rejected requests leave the trip row, ledger revision and event history intact. It also saves valid 50-person receipt and item splits.

For large multilingual receipts, send compact UTF-8 JSON such as `JSON.stringify(payload)` without an indentation argument. Formatting and Unicode escapes use part of the same 1,500,000-byte allowance. If necessary, split a large update into smaller calls using the revision returned by the previous write. The regression fixture saves 490 multilingual evidence lines in a 1,494,613-byte request. The same request with indentation uses 1,531,005 bytes and receives 413.

The Zod adapter limits confirmed issues in the root parse context. Ordinary union alternatives have branch-local issue arrays. Any future alternative that contains a collection needs its own early bounds and regression tests for the valid alternative and rejection path.

The multipart share fallback returns 413 for request envelope overflow and 400 when an image in an accepted form exceeds its per-file limit.

### P2-02 stored-record errors

Saved offers and trip language preferences use the same stored-record decoding rule as saved trips. Invalid JSON and schema-invalid records fail the read with a safe retry message. Account exports and MCP receipt context use those same boundaries. The decoder leaves the stored bytes untouched. A missing language preference row still uses defaults, while a stored empty string is malformed JSON.

In the disposable D1 reproduction, a schema-invalid offer or preference returned 400 from its GET route and account export on the review candidate. MCP returned HTTP 200 with a tool error. A stored empty preference string returned defaults from the GET route and let the MCP context read succeed. On the corrected candidate, both kinds of invalid stored data return HTTP 500 across those readers. Healthy records and 400 responses for invalid submitted settings are covered.
