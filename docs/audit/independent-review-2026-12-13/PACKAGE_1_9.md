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
