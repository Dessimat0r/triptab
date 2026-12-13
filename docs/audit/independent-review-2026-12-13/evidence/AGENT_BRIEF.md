# Brief for specialist sub-investigations (independent second-pass audit of TripTab)

You are helping an independent senior reviewer. The reviewer is running a second-pass audit of
TripTab. An earlier audit by "Astra" reported 45 findings (O1 critical; 16 high; 23 medium;
5 low). Your job is to **challenge** that audit. Do not endorse it by default. Reproduce
findings independently and classify each one. Find defects Astra missed. Report severities
proportionately. Agreeing with Astra is not the goal.

## Fixed facts

- Repository: `/home/user/triptab`, at commit `0db766c974211c3edc4d5c40cf28ffa14f2f95d2`. This is
  current `main` and is identical to the commit Astra audited.
- Astra's bundle is extracted, **read-only**, at `/tmp/claude-0/s/551615784971/scratchpad/bundle/TripTab/`.
  - `FINDINGS.md` holds the 45 findings: IDs, reproduction steps and claimed causes.
  - `evidence/` holds Astra's scripts and logs. You may read and run its scripts, but your
    reproduction should rest on your **own** scripts.
- Node 24 is required. Always run `export PATH=/tmp/claude-0/s/551615784971/scratchpad/node24/node-v24.24.0-linux-x64/bin:$PATH`.
  Run TypeScript model code from the repo root with `node --import tsx <script>`.
- The app is already built (`dist/`). Start **your own** isolated local Worker on your
  assigned port, with your own state directory:
  ```sh
  cd /home/user/triptab && export PATH=/tmp/claude-0/s/551615784971/scratchpad/node24/node-v24.24.0-linux-x64/bin:$PATH
  S=/tmp/claude-0/s/551615784971/scratchpad/state-<yourname>; mkdir -p $S
  for f in drizzle/0*.sql; do node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --local --config dist/server/wrangler.json --persist-to $S --file "$f" >/dev/null || break; done
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js dev --config dist/server/wrangler.json --local --persist-to $S --ip 127.0.0.1 --port <PORT> --inspector-port 0   # run in background
  ```
  Use a `load` wait plus a short timeout. `networkidle` never settles because the app polls
  every 5 s.
- API helper for synthetic accounts:
  `docs/audit/independent-review-2026-12-13/evidence/scripts/api.mjs`. It provides `register`,
  `login`, `api`, `getLedger`, `postLedger` and `postTrips`. Set `TRIPTAB_URL=http://127.0.0.1:<PORT>`.
  Ledger requests need the header `X-TripTab-Financial-Format: 5`, and POSTs need
  `origin: <base>`. The helper sets both.
- Browser: Playwright 1.62.1 is at `/home/user/triptab/node_modules/playwright/index.mjs`. Always
  launch Chromium with `executablePath: '/opt/pw-browsers/chromium'`.
  - **WebKit is not available** in this container. Say so. Do not claim WebKit or iPhone results.
  - Do not run `playwright install`.
  - Screenshots meant for the human reader use `deviceScaleFactor: 2`. Keep their number
    modest, around 25 at most per area.
- Synthetic data only. Use `@example.test` addresses. There is no AI provider key, so
  live recognition cannot be tested. If you simulate provider output, for example with
  Playwright route interception or the repo's test shims, label it **simulated**.

## Hard rules

- **Do not modify application source, tests or config.** Put diagnostic scripts, logs and
  screenshots ONLY under `docs/audit/independent-review-2026-12-13/evidence/<your-area>/`.
- Do not git commit or push. Do not contact production or any non-local host apart from
  public reads explicitly allowed below. Nothing destructive.
- Keep **observations** (what you saw, with an evidence file) separate from **hypotheses**.
- Do not inflate severity. Separate:
  - real user-facing defects;
  - API-only counterexamples;
  - theoretical risks;
  - policy decisions;
  - unsupported features.
- Severity scale: P0 Critical, P1 High, P2 Medium, P3 Low. Justify each one by realistic
  user impact × likelihood × recoverability.
- Validation classes for each Astra finding: Confirmed | Confirmed but understated |
  Confirmed but overstated | Partially confirmed | Incorrect or false positive | No longer
  reproducible on current main | Unable to verify.

## Deliverable

Write `docs/audit/independent-review-2026-12-13/evidence/<your-area>/REPORT.md` with:

1. **Environment and limitations.**
2. **One section per assigned Astra finding.** Give your reproduction steps (your own
   script), what you observed (with evidence file paths), the classification, the
   severity you recommend with a one-line rationale, and any disagreement with Astra's
   cause or remedy.
3. **New findings**, with temporary IDs `<AREA>-NEW-n`. For each give reproduction, evidence,
   impact, source refs (`file:line`), root cause and suggested remediation. Group them by
   root cause. Do not split one problem into many.
4. **Remediation notes** where Astra's proposed fix is wrong, insufficient or overcomplex.

Your final message back should be a concise summary: classifications table, new findings,
and the paths to your report and evidence. Your final message is not shown to the user;
the reviewer reconciles it.
