# Evidence bundle

This folder holds the raw material behind the independent second-pass review of TripTab at commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`.

## Isolation

* Every run used locally built Workers (`wrangler dev --local`) with isolated D1 and R2 state in a scratch directory, and synthetic accounts on `example.test`.
* No production system, deployed site or real user data was contacted.
* No application source, test or configuration file was changed.
* No paid AI provider was called. Receipt recognition output is **simulated**, using the repository's own provider shim (`tests/helpers/workers-shim.ts`).
* Simulated failures (for example 503 responses or a missing photo) used Playwright route interception and are labelled in each log.

## Layout

| Path | Contents |
|---|---|
| `00_INITIAL_OBSERVATIONS_PRE_ASTRA.md` | The lead reviewer's first impressions, written before reading Astra's audit |
| `AGENT_BRIEF.md` | The common brief given to the four specialist investigations |
| `scripts/` | A shared local API client (`api.mjs`) and the cap and JPY-import probes |
| `finance/` | The independent oracle (`gen_fixtures.py`, `oracle.py`) and the TripTab driver (`run_triptab.mts`), with their summary log; end-to-end counterexamples; F4, F6, promotion and round-trip scripts; browser checks for OPUS-01, F4 and OPUS-02, with screenshots in `screens/` |
| `offline/` | Offline, recovery and concurrency investigation: `REPORT.md`, scripts with matching logs, and screenshots. The [physical-device checklist](offline/REPORT.md) is in its §6. |
| `receipt/` | Receipt workflow investigation: `REPORT.md`, `scripts/`, `logs/`, `shots/` |
| `security/` | Security, privacy and dependency investigation: `REPORT.md`, `scripts/`, `logs/` (see "Withheld" below) |
| `ux/` | UX, visual and accessibility investigation: `REPORT.md`, `scripts/`, `logs/`, `shots/` |
| `tests/` | Re-runs of the repository's own suites: Node (`unit-summary.log`, 1,729 of 1,729 passed) and Chromium browser (`browser-chromium.log`, 317 passed and 3 skipped) |

Each specialist `REPORT.md` was returned as text by a delegated reviewer and saved verbatim. Its first line says so. The lead reviewer re-checked the key claims in code, or by re-running them, and recorded the final classifications in [`../ASTRA_FINDING_VALIDATION.md`](../ASTRA_FINDING_VALIDATION.md) and [`../NEW_FINDINGS.md`](../NEW_FINDINGS.md). Where they differ from a specialist report (for example, O1 is P1 here and P2 in the offline report), those two documents hold the final view.

## Re-running

These steps were used on Linux with Node 24.24.0 and Chromium 1243 (Playwright 1.62.1). Run them from the repository root unless stated.

1. **Install and build.** The receipt-owner address is a synthetic placeholder required by the build.

   ```sh
   npm ci
   RECEIPT_AI_OWNER_EMAIL=owner@example.test npm run build
   ```

2. **Create a fresh local database with every migration.** `STATE` is any empty scratch directory.

   ```sh
   for f in drizzle/0*.sql; do
     node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local \
       --config dist/server/wrangler.json --persist-to "$STATE" --file "$f"
   done
   ```

3. **Start the local Worker.**

   ```sh
   node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js dev \
     --config dist/server/wrangler.json --local --persist-to "$STATE" --ip 127.0.0.1 --port 8787 --inspector-port 0
   ```

   The lead reviewer's scripts expect port 8787. The specialists used separate Workers: security on 8788, UX on 8789, offline on 8790, and receipts on 8791 behind `receipt/scripts/harness.mts`. Most scripts accept `TRIPTAB_URL` to override the address.

4. **End-to-end and browser scripts.** TypeScript scripts run with `tsx`, for example:

   ```sh
   node --import tsx docs/audit/independent-review-2026-12-13/evidence/finance/e2e-counterexamples.mts
   ```

   Browser scripts use Playwright's Chromium. Where a script launches a browser explicitly, it uses `/opt/pw-browsers/chromium`. Change this to your own Chromium path, or remove it.

   The scripts are kept exactly as they were run. A few write intermediate files to a scratch directory given as an absolute path from the review environment: `SCRATCH` in `ux/scripts/lib.mjs` and `offline/lib.mjs`, and `out` in `security/scripts/c04-failure.mjs`. Point these at any writable directory. Specialist reports likewise mention their own scratch state directories.

5. **The independent oracle.** It has three stages: fixtures, TripTab's results, then judgement. The judgement shares no code with TripTab.

   ```sh
   E=docs/audit/independent-review-2026-12-13/evidence/finance
   for s in 1001 2002 3003; do
     python3 -I $E/gen_fixtures.py $s 150 > /tmp/fx_$s.jsonl
     node --import tsx $E/run_triptab.mts /tmp/fx_$s.jsonl > /tmp/tt_$s.jsonl
   done
   python3 -I $E/oracle.py /tmp/fx_1001.jsonl:/tmp/tt_1001.jsonl /tmp/fx_2002.jsonl:/tmp/tt_2002.jsonl /tmp/fx_3003.jsonl:/tmp/tt_3003.jsonl
   ```

   `LINE_POLICY=printed` is the default: line discounts are spread in whole minor units, as on a printed receipt, which is the policy TripTab follows. `LINE_POLICY=exact` spreads them exactly in proportion to price instead. See [`../FINANCIAL_CROSSCHECK.md`](../FINANCIAL_CROSSCHECK.md) §1 and §9.

6. **The repository's own suites:**

   ```sh
   npm test
   TRIPTAB_LAYOUT_URL=http://127.0.0.1:8787 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/opt/pw-browsers/chromium \
     npx playwright test --config tests/browser/playwright.config.ts --project chromium --trace off
   ```

   The three skipped browser cases need `TRIPTAB_PREVIOUS_URL`, which points at a preview of main `01be219`.

## Withheld from the public repository

The repository is public, and OPUS-05 (memory amplification by one request) and the F-05 identity-header question are not fixed. The following scripts are therefore **not committed**:

* `security/scripts/zod-payloads.mts`: builds worst-case request bodies;
* `security/scripts/zod-bound-driver.mjs` and `security/scripts/zod-bound-child.mts`: measure validation memory in plain Node;
* `security/scripts/zod-live-worker.mjs`: sends one such request to a local Worker;
* `security/scripts/mcp-and-headers.mjs`: the `/mcp` body-size probe and the identity-header probe, run against a local Worker only.

Their **logs are committed** (`security/logs/zod-*.log`, `security/logs/mcp-and-headers.log`), so the measurements can be checked. The scripts are kept in the reviewer's local archive and can be given to maintainers on request. The plan's package 1.9 and gate L1 describe the fixes and verification without them.

## Limits of this evidence

* **Browsers:** Chromium only. WebKit was not available in this environment, and desktop WebKit would not establish iPhone Safari behaviour anyway.
* **Devices:** no physical device, screen reader, OS text scaling or software keyboard was used.
* **Production identity:** the gateway behaviour for `oai-authenticated-user-*` headers (F-05) cannot be observed from a local build.
* **Memory limits:** the 128 MB isolate limit on Cloudflare was not exercised. The OPUS-05 measurements are local.
* **Advisories:** the live advisory database was not reachable, so the React Server Components advisories were checked against the reviewer's knowledge only.
* **Not reproduced:** R02, and U10's save-first variant.

Full limitations are in [`../INDEPENDENT_REVIEW.md`](../INDEPENDENT_REVIEW.md).
