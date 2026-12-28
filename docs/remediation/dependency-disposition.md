# Candidate dependency disposition (C05 / L2)

## Repeatable, local build evidence

This is an opt-in build diagnostic, not a production hook. It records package names from the bundler's rendered module graph, zero-length modules, bare external imports, and counts of unresolved dependency/edge identifiers. Reports include the lockfile SHA-256, never module paths, source code, environment values or account data. Keep the evidence directory outside the published build.

```sh
npm run install:ci
evidence="$(mktemp -d)"
RECEIPT_AI_OWNER_EMAIL=ci-owner@example.invalid \
  TRIPTAB_BUNDLE_INVENTORY_DIR="$evidence" npm run build
ls "$evidence"
sha256sum package-lock.json
npm audit --json --ignore-scripts > "$evidence/npm-audit.json"
```

The final command may return nonzero for findings; inspect its result and distinguish transport or registry errors from advisory results. Never interpret an unavailable scan as a clean audit. The CI owner address above is fictional, and this build does not deploy or access production.

## 27 December 2026 baseline

An isolated production build of main `c3c8b3d` with the opt-in diagnostic succeeded. The original lockfile SHA-256 was `b6a1d62a681a2d4613ed3822f9d6ba3c8c6d8e39e46161176574702cedd987c1`. The browser, RSC and SSR graphs emitted 8, 83 and 9 rendered chunks respectively, plus one-entry RSC and SSR outputs. All five reports had zero unclassified dependency modules. The four server reports each had two unclassified external edges, so absence from the rendered package list alone is **not proof of runtime exclusion**.

| Package | Locked baseline | Observed in build | Disposition |
| --- | --- | --- | --- |
| zod | 3.25.76 | Rendered (client, RSC, SSR) | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) remains applicable; the existing package 1.9 byte and collection bounds mitigate request exhaustion. A fixed-major migration and reachability review remain open. |
| react-server-dom-webpack | 19.2.6 | Rendered (client, RSC, SSR) | [GHSA-xqc2-xf4c-x3h3](https://github.com/advisories/GHSA-xqc2-xf4c-x3h3), critical, and [GHSA-h3gv-c5rc-p453](https://github.com/react/react/security/advisories/GHSA-h3gv-c5rc-p453), high, apply to earlier 19.2 releases. The corresponding fixed patch is 19.2.9. Upgrade React, React DOM and the RSC package together, then rerun the whole candidate suite. Bundle presence is established; actual exploitation or the serving production revision is not established. |
| next | 16.3.4 | Not observed as rendered or named external import | [GHSA-2464-fhr4-w9xw](https://github.com/advisories/GHSA-2464-fhr4-w9xw) concerns a Next image optimiser using a native dependency. Vinext is the actual bundler/runtime; confirm the optimiser and external-edge exclusions before claiming the advisory is inapplicable. |
| sharp | 0.35.4 | Not observed | Same image-optimiser dependency path requires reachability evidence; do not count a lockfile-only exclusion as a completed check. |
| source-map-js | 1.2.1 | Not observed | Confirm external and tooling-only paths against current advisories. |
| baseline-browser-mapping | 2.10.30 | Not observed | Confirm external and tooling-only paths against current advisories. |
| fast-uri | 3.1.7 | Not observed | [GHSA-qw65-cvwx-89v3](https://github.com/advisories/GHSA-qw65-cvwx-89v3) lists 3.1.7 as a fixed release for that particular issue; this is not an all-advisories clearance. |

The GitHub advisory pages above were checked on 27 December. The full live npm audit request from the earlier isolated workspace did not return a report; the advisory list is therefore targeted, not comprehensive. The original historical audit is not superseded by this partial evidence.

For every release candidate, retain the build reports, lockfile hash and current advisory inventory. Resolve each advisory using the specific affected code and actual external/runtime paths. C05/L2 remains open until those dispositions have been completed, including the Zod path and all current bundle dependencies. Production backup, hosted identity and real-device gates remain independent.

## Patched candidate

Updated the three React packages together to the advisory-fixed 19.2.9 release, using the registry-generated lockfile rather than editing integrity metadata manually. No other locked dependency was changed. A clean locked install confirmed all three actual installed package versions; TypeScript, focused lint, the three inventory/lock regression tests and a second isolated production build succeeded. The patched lockfile SHA-256 is `6d271dac5ec65a5dfc3f0ba4a9da5fdb6af0b9d233f9a90f7faa659184a58a1e`. The [baseline](dependency-disposition-evidence/baseline) and [patched](dependency-disposition-evidence/patched) reports are stored with this record. The complete candidate CI suite and production rollout verification are separate requirements. A second bounded npm audit request timed out without a report; no claim of complete advisory coverage is made.

The 19.2.9 change addresses the cited React advisories in the candidate dependencies. It is **not deployed**, and it does not establish the deployed version, previous exploitation, or completion of C05/L2.

## Public GitHub advisory enumeration on the patched RSC lockfile (27 December)

The public GitHub advisory API successfully answered all 22 batches for the **856 distinct package/version pairs** in the patched RSC lockfile. Each request used the exact package/version filter and followed pagination. Independently matching the returned affected semver ranges to the lockfile yielded **97 unique advisories across 24 locked package names (104 package/advisory rows)**. The [dated evidence](dependency-disposition-evidence/github-advisories-2026-12-27.json) records the lock hash, query counts and matched rows. This includes dev-only and optional packages; it is not proof of exploitable server code, a complete view of unpublished flaws, or a production deployment scan.

Repeat the public advisory query on a later candidate if its lockfile changes:

```sh
python3 scripts/github-advisories.py package-lock.json /tmp/triptab-advisories-new.json
```

The script writes only after every page has succeeded and refuses to overwrite an existing output. The response is public advisory metadata; the only inputs sent are registry package names and versions. The earlier npm-audit timeout still does not count as a clean scan.

The patched RSC package was not among the matches. Of the eight package names observed as rendered in the prior build, **only Zod 3.25.76** matched; GHSA-mrhx-c7xc-m3w5 is fixed in Zod 4.6.6. Migration must preserve the current early-abort issue cap, request/collection limits, sparse language records, exact saved ledger keys and validation-message privacy. Do not drop these protections solely to change a dependency version.

The next candidate updates locked Next and its ESLint config from 16.3.4 to 16.4.5, and the shared Sharp/Miniflare pin from 0.35.4 to 0.35.5. This retires 18 of the 97 identified advisory matches (17 Next, one Sharp, including all three listed critical Next advisories). The registry-generated lockfile adds 40 distinct package/version pairs; a separate exact GitHub query returned no advisories for those new pairs. There are still 79 known matches from the preceding scan. Neither absence from Vite's named rendered graph nor a dev-only lock marker proves no runtime reachability. Vite, cross-spawn, es-toolkit, source-map-js, fast-uri, Zod and other remaining matches require separate disposition. Keep deployment and actual serving revision verification separate.

The candidate was installed from the new lockfile and passed TypeScript, targeted lint, all 12 inventory and Worker configuration checks, and a complete isolated production build. The [five new build reports](dependency-disposition-evidence/next-sharp-patched) match lockfile SHA-256 `5ebc9493b78e6763843a27f2f31c02352cdcaf1b6858d7da46d7dd8ed24d583b`. The same eight named client packages appear, with two unclassified external edges in each server report. Full integrated CI and a deployed revision remain separate gates.

## Build-tooling follow-up (28 December)

The Next/Sharp patch merged as #191 after all six exact-head CI jobs passed ([52191933788](https://github.com/Dessimat0r/triptab/actions/runs/52191933788)). The present candidate updates Vite to 8.1.7, cross-spawn to 7.1.1, source-map-js to 1.2.2 and fast-uri to 3.1.9 using the registry-generated lockfile. The existing peer/dependency ranges permit these updates. They retire another 17 historical matched advisories, including critical Vite and cross-spawn. Native Rolldown bundles and other changed transitive dependencies are included in the exact 28 new package/version pair query.

The previous 97 raw matched advisories included four now confirmed withdrawn or duplicate GitHub records (the direct advisory lookups return a non-null withdrawal timestamp). The [tooling delta evidence](dependency-disposition-evidence/github-advisories-tooling-delta-2026-12-28.json) preserves those timestamps, the 17 retired IDs and all 28 queried pairs. The delta returned one already-withdrawn picomatch record, not an additional active advisory. Excluding the four withdrawn records and the 35 retired matches, 58 original non-withdrawn matches remain. These are not established runtime vulnerabilities. The public scanner now reports withdrawn and non-withdrawn counts separately; the count of returned records is not by itself an exact affected-range calculation.

A clean locked installation, TypeScript, focused lint, 13 inventory/scheduler tests (including a lock-floor guard for every nested occurrence of the four updated packages), and an isolated production build passed. [Five build inventories](dependency-disposition-evidence/tooling-patched) use candidate lock SHA-256 `77fcf366aaea437154305abe1761323b2b9c454cdcc3d2b62533cfb33d0e4619`. The same eight named client packages appear. The remaining Zod, tooling, optional dependency and external-edge dispositions, integrated CI, and actual serving revision remain open. No production deployment or data change.

## Compatible transitive updates (28 December)

The tooling patch merged as #192 after all six integrated checks passed (52200100977). This follow-up uses registry-generated lock changes within existing dependency ranges: Babel core 7.29.21, baseline-browser-mapping 2.11.46, brace-expansion 1.1.22 and 5.1.6, browserslist 4.30.0, es-toolkit 1.54.0, fflate 0.7.5, js-yaml 4.3.3, semver 6.3.2 and 7.8.6, and terser 5.51.4. There are no top-level dependency changes or forced incompatible overrides.

The [exact 29-pair delta](dependency-disposition-evidence/github-advisories-compatible-delta-2026-12-28.json) returned zero advisories. Comparing the original exact matched versions to the updated lock excludes 18 additional non-withdrawn advisory IDs, leaving 40 original non-withdrawn matched IDs from the previous enumeration. These are package/version matches, not known deployed vulnerabilities. The new lock SHA-256 is `e7009927bfc9bdb956cdb51f03a3b14dc809520c590b310e1e41fefd218780e4`. Clean locked installation, 14 unique inventory/Worker checks, TypeScript, focused lint and a complete isolated production build passed. The [five sanitized reports](dependency-disposition-evidence/compatible-patched) match the candidate lock and show the same eight named client packages, with two unclassified external edges on each server graph. The floor regression checks all nested versions of the reviewed packages. Exact CI, pinned transitive packages (including undici/ws), Zod and unclassified external edges remain pending. No production deployment or financial changes.

## Generated asset external edges (28 December)

The two unclassified server analysis edges on the compatible lockfile were independently reproduced in an isolated build from main `cc0c47f5`. They are precisely `virtual:vite-rsc/assets-manifest` and `./vinext-client-assets.js`. Inspecting the installed pinned Vite RSC and Vinext build implementations shows the former rewritten to the generated RSC asset manifest and the latter generated as the client asset sidecar. The finished build contains both files in the server and SSR output trees. No unidentified external URL, path, or virtual import has been suppressed.

The diagnostic now separately records only the two exact reviewed identifiers; all other unknown edges remain unclassified. The [five sanitized inventories and four sidecar hash records](dependency-disposition-evidence/generated-asset-edges) from a fresh completed synthetic build retain the same lock SHA-256 `e7009927bfc9bdb956cdb51f03a3b14dc809520c590b310e1e41fefd218780e4` and have zero unclassified dependency modules or external imports. Run the following diagnostic after an inventory build; it parses the generated sidecars as data (without importing or executing code), refuses missing or unexpected files and prints only their names, hashes and expected field names:

```sh
node scripts/verify-generated-assets.mjs dist
```

Eight targeted tests passed, including exact allowlist, malicious lookalike import, missing, malformed and executable sidecar cases. This resolves the two previously unidentified *build* edges on that candidate, not all runtime reachability, pinned tooling advisories, Zod migration, or hosted deployment evidence. C05 remains partial. No change to published runtime behaviour or production data.

## Zod fixed-major candidate (28 December)

The exact [GitHub advisory](dependency-disposition-evidence/zod-v4/advisory.json) confirms GHSA-mrhx-c7xc-m3w5 (high, oversized constrained collections) affects Zod <4.6.6. Its fixed version is 4.6.6, and a same-day exact-version GitHub advisory query returned zero records. The registry-generated lock changes only the Zod dependency from 3.25.76 to 4.6.6. The new lock SHA-256 is `2e309ad3ce3b8fbb7cdfae322f7451c1249ad8ea60d46fdd3fd2203c364389a1`.

A simple major-version bump would not preserve the existing request validation contract. The request-scoped adapter now caps each actual child issue array at the remaining five-issue budget, allowing speculative union alternatives to fail independently without spending their parent's confirmed issues. Pre-traversal array/record caps still stop child validation entirely. Ordinary parsing is unaffected; unsupported lazy/intersection graphs fail closed in this bounded synchronous adapter. The sparse receipt-language record retains its original optional keys rather than requiring every supported language. Zod 4 issue-code changes preserve redaction of invalid values, unknown keys and nested paths. The real MCP percentage-value parser receives zero visits on oversized metadata/item input, with a valid positive control on the same parser. No request or collection limit, monetary rule, account authority or eager error-budget test is relaxed.

The [stored-corpus comparison](dependency-disposition-evidence/zod-v4/stored-corpus-comparison.json) directly executed `parseLedgerStructure` from isolated checkouts using the baseline 3.25.76 archive (integrity matched its original lock) and the candidate. All 13,350 committed synthetic fixtures had identical accepted outputs, including exact keys, defaults, arrays and values; both JSON-line digests were `c0c5f9502d01a11d43097e0945cfc797f7ce71baae715f6fd42b7c6eda10d533`. A new regression test freezes that independently obtained baseline digest. This is not a production read or restore.

The inventory distinguishes Zod's v3 compatibility API from v4 and separately records external Zod subpath families. The current-build CI gate requires all five same-lock graphs, the expected browser/RSC/SSR environments, v4 only and zero unknown module/edge identifiers. It checks only the new build, not the intentionally pinned previous clients. The existing independent oracle and both browser suites remain required without any expected-vector refresh or relaxed coverage.

A final isolated build passed the new gate: [five exact-lock reports and inert sidecar hashes](dependency-disposition-evidence/zod-v4) record v4 only, no Zod external edges, and zero unknown modules or external edges. The initial 340 focused checks passed; 146 focused request/MCP/stored-record checks, a six-case bounded parser regression, the positive real-parser control, ten inventory/gate tests and the frozen corpus digest also passed. Full local suites were started for additional evidence; full exact CI remains the merge gate. Full exact CI and remaining tooling advisories are independent requirements. The candidate does not activate a financial format, change stored records or deploy. C05 remains partial until remaining reachable/tooling dispositions are completed.

### Complete current-lock advisory disposition

On 28 December, the public GitHub scanner successfully queried all **856 distinct package/version pairs** in 22 batches, including all pages, against the candidate lock hash above. Exact npm semver-range matching of the returned advisories produced **39 active matched IDs and three withdrawn IDs**. The [current-lock disposition record](dependency-disposition-evidence/zod-v4/current-advisory-disposition.json) identifies every affected locked path and its dev/optional scope. All active matches are in dev-marked tooling paths; none of their package names appears in any of the five named rendered graphs or external edge sets, and all graphs have zero unknown module/edge identifiers. This is evidence about this candidate, not a claim that the tooling is safe or that the deployed app serves it.

The five specific exclusions requested by C05 (Next, Sharp, source-map-js, baseline-browser-mapping and fast-uri) are absent from the rendered/external inventory and have no active matched advisory at their current locked versions. React, React DOM, React Server Components and Zod are rendered and have zero current matched advisories. The Zod API-family gate additionally excludes the packaged v3 compatibility API. The verified generated sidecars are inert data. This completes the requested candidate-side runtime disposition subject to exact integrated CI; hosted release verification remains separate.

Remaining **development-tooling** advisory exposure merits its own backlog, rather than forcing incompatible overrides into the release:

| Package | Current dev dependency path or pin | Next safe work |
| --- | --- | --- |
| undici, ws | Miniflare 4.20260515.0 pins undici 7.24.8 and ws 8.18.0; Cloudflare Vite plugin 1.37.1 also pins ws 8.18.0 | Evaluate coordinated Wrangler/Miniflare/plugin upgrade; current later releases move to substantially newer dependencies and majors. Do not force their exact pins. |
| esbuild | Deprecated esbuild-kit core-utils 3.3.2 pins ~0.18.20; Wrangler pins 0.27.3; tsx admits ~0.28.0 | Review compatible patch updates and replacement of deprecated tooling; build and migration command compatibility required. |
| image-size | Vinext 1.0.0-beta.5 pins 2.0.2 | Evaluate a compatible reviewed Vinext release with generated-asset and full browser tests. |
| minimatch | TypeScript ESLint estree pins ^10.2.2 while affected-range fixes include 11.x | Review matched paths and compatible ESLint tooling update; no cross-major forced override. |
| satori | @vercel/og 0.8.6 pins 0.16.0 | Review compatible parent update and image/build behaviour. |

These tools still run on developer or CI computers; avoid exposing local development endpoints or processing untrusted inputs there. No production deployment, data read, backup or financial activation was performed.
