# Evidence bundle

This folder holds the raw material behind the independent second-pass review of TripTab at commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`.

**Revised on 13 December 2026** after a maintainer review on PR #102. The withheld scripts now have a named custodian, SHA-256 hashes and safe regression criteria, and `tests/` summarises the CI run on the PR.

**Amended on 13 December 2026 (F2).** `finance/f2-named-rounding.mts` and its log add the F2 run in both scopes: TripTab's saved rule and its existing `exact-fx-v1` rule over the 1,102 scored named-adjustment fixtures.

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
| `finance/` | The independent oracle (`gen_fixtures.py`, `oracle.py`) and the TripTab driver (`run_triptab.mts`), with their summary log; the F2 run in both scopes (`f2-named-rounding.mts`, with its log); end-to-end counterexamples; F4, F6, promotion and round-trip scripts; browser checks for OPUS-01, F4 and OPUS-02, with screenshots in `screens/` |
| `offline/` | Offline, recovery and concurrency investigation: `REPORT.md`, scripts with matching logs, and screenshots. The [physical-device checklist](offline/REPORT.md) is in its §6. |
| `receipt/` | Receipt workflow investigation: `REPORT.md`, `scripts/`, `logs/`, `shots/` |
| `security/` | Security, privacy and dependency investigation: `REPORT.md`, `scripts/`, `logs/` (see "Withheld" below) |
| `ux/` | UX, visual and accessibility investigation: `REPORT.md`, `scripts/`, `logs/`, `shots/` |
| `tests/` | Re-runs of the repository's own suites: Node (`unit-summary.log`, 1,729 of 1,729 passed) and Chromium browser (`browser-chromium.log`, 317 passed and 3 skipped). Also a summary of CI run 49157890190 on PR #102 (`ci-run-49157890190.log`: 1,729 Node, 320 Chromium and 320 desktop WebKit tests passed on the audited application code). |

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

   The F2 run uses the same fixtures. For the three named-adjustment classes it writes TripTab's saved-rule results and the results after the real `exact-fx-v1` opt-in write, and the oracle judges each ([log](finance/f2-named-rounding.log)). Each oracle run also writes `oracle_rows.jsonl` in the current directory.

   ```sh
   mkdir -p /tmp/f2
   for s in 1001 2002 3003; do
     node --import tsx $E/f2-named-rounding.mts /tmp/fx_$s.jsonl /tmp/f2 $s
   done
   python3 -I $E/oracle.py /tmp/fx_1001.jsonl:/tmp/f2/saved_1001.jsonl /tmp/fx_2002.jsonl:/tmp/f2/saved_2002.jsonl /tmp/fx_3003.jsonl:/tmp/f2/saved_3003.jsonl
   python3 -I $E/oracle.py /tmp/fx_1001.jsonl:/tmp/f2/exact_1001.jsonl /tmp/fx_2002.jsonl:/tmp/f2/exact_2002.jsonl /tmp/fx_3003.jsonl:/tmp/f2/exact_3003.jsonl
   ```

6. **The repository's own suites:**

   ```sh
   npm test
   TRIPTAB_LAYOUT_URL=http://127.0.0.1:8787 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/opt/pw-browsers/chromium \
     npx playwright test --config tests/browser/playwright.config.ts --project chromium --trace off
   ```

   The three skipped browser cases need `TRIPTAB_PREVIOUS_URL`, which points at a preview of main `01be219`.

## Withheld from the public repository

The repository is public, and OPUS-05 (memory amplification by one request) and the F-05 identity-header question are not fixed. The following scripts are therefore **not committed**. Each SHA-256 is an immutable reference: any copy can be checked against it.

| Script | Purpose | SHA-256 |
|---|---|---|
| `security/scripts/zod-payloads.mts` | Builds worst-case request bodies | `c5e33cdd09c8fae719be749985d50ee3b70d737d42b2f504f93cfbb7383abc41` |
| `security/scripts/zod-bound-driver.mjs` | Measures validation memory in plain Node (driver) | `1289afdd9850d841f0a029327c66f885322039f226e2c531d2374eacaf150295` |
| `security/scripts/zod-bound-child.mts` | Measures validation memory in plain Node (child process) | `789446eae916da539cec346344caf04a7aaa3e36f4df7fadc62487a7191c1cdb` |
| `security/scripts/zod-live-worker.mjs` | Sends one such request to a local Worker | `8a659a02c8b47ea5dc1c7b6d71bc710e04552405208855e181585fded16b199b` |
| `security/scripts/mcp-and-headers.mjs` | The `/mcp` body-size probe and the identity-header probe, run against a local Worker only | `52216b82f6a689dc2ad68f607e6c21a3674f21c205ed319f692b30e955b49a15` |

* **Custodian: ConForza** (GitHub account), who commissioned this review and holds the scripts in the full archive delivered with it, outside the repository. ConForza confirmed custody on 13 December 2026, together with the decision to keep the scripts out of the repository.
* **Logs are committed** (`security/logs/zod-*.log`, `security/logs/mcp-and-headers.log`), so the measurements can be checked.
* **Sharing.** The custodian decides who receives the scripts: only people fixing or verifying OPUS-05 or F-05, over a private channel. Publish them, if at all, only after both are fixed.
* **Safe regression criteria.** The public tests do not need the scripts:
  * OPUS-05 (package 1.9): a plainly oversized input, such as more array entries than the schema allows, asserting early rejection, a bounded error body and bounded memory. No amplification payloads.
  * F-05 (L1): dated platform evidence, and forged-header tests only in an authorised staging environment, never against production.

## Limits of this evidence

* **Browsers:** this review ran Chromium only, because WebKit was not available in this environment. CI run 49157890190 later ran the repository's suite in desktop WebKit (320 of 320). Desktop WebKit does not establish iPhone Safari behaviour.
* **Devices:** no physical device, screen reader, OS text scaling or software keyboard was used.
* **Production identity:** the gateway behaviour for `oai-authenticated-user-*` headers (F-05) cannot be observed from a local build.
* **Memory limits:** the 128 MB isolate limit on Cloudflare was not exercised. The OPUS-05 measurements are a local process high-water mark.
* **Oracle scope:** the generated run exercised four of the eight named calculation rules, with no legacy (no-rule) corpus. The F2 run also exercised `exact-fx-v1` on the 652 scored foreign named-adjustment fixtures. The round-trip script compares balances by name.
* **Restore:** no restore was rehearsed. The repository's backup tests passed, but they are not a rehearsal.
* **Advisories:** the live advisory database was not reachable, so the React Server Components advisories were checked against the reviewer's knowledge only.
* **Not reproduced:** R02, and U10's save-first variant.

Full limitations are in [`../INDEPENDENT_REVIEW.md`](../INDEPENDENT_REVIEW.md).
