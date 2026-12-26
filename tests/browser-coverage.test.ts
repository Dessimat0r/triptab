import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const verifier = fileURLToPath(new URL('../scripts/check-browser-coverage.mjs', import.meta.url));
const candidate = (projectName: string, status = 'passed') => ({
  projectName, expectedStatus: status, status: status === 'passed' ? 'expected' : 'skipped',
  results: [{ status }],
});
const required = [
  [
    'cached-client.spec.ts',
    'control: without the boundary the previous bundle settles the BOGOF receipt at gross prices (£6.75, not £3.75)',
    'online'
  ],
  [
    'cached-client.spec.ts',
    'the previous bundle shows no amounts or suggestions from the new server, and cannot record a payment',
    'online'
  ],
  [
    'cached-client.spec.ts',
    'a previous bundle opened before the release keeps only its pre-release amounts, labelled, and its payment is refused',
    'online'
  ],
  [
    'offline-cold-start.spec.ts',
    'an open old bundle cannot overwrite or discard recovery after a same-origin upgrade',
    'offline'
  ]
];
function check(matrix: ReturnType<typeof candidate>[], engine = 'chromium', omitRequired = false) {
  const directory = mkdtempSync(join(tmpdir(), 'triptab-browser-gate-'));
  try {
    const report = join(directory, 'report.json');
    writeFileSync(report, JSON.stringify({
      suites: [{ suites: [{ specs: matrix.map((entry, i) => ({
        file: 'tests/browser/example.spec.ts', title: `Case ${i}`, tests: [entry],
      })).map((spec, i) => {
        if (spec.tests[0].projectName === 'mobile-webkit') return {
          ...spec, file: 'tests/browser/mobile-webkit.spec.ts', title: 'iPhone touch navigation opens and closes the expense editor',
        };
        if (omitRequired) return spec;
        const named = required[i < 3 ? i : i === 398 ? 3 : -1];
        return named ? { ...spec, file: 'tests/browser/' + named[0], title: named[1] } : spec;
      }) }] }],
    }));
    return spawnSync(process.execPath, [verifier, report, engine], { encoding: 'utf8' });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
const matrix = (engine: string) => [
  ...Array.from({ length: 398 }, () => candidate(engine)),
  ...Array.from({ length: 6 }, () => candidate(`offline-${engine}`)),
  ...(engine === 'webkit' ? [candidate('mobile-webkit')] : []),
];

test('browser gate accepts both complete engine matrices, including dedicated offline projects', () => {
  for (const engine of ['chromium', 'webkit']) {
    const result = check(matrix(engine), engine);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, engine === 'webkit' ? /405 passed.*mobile-webkit: 1/ : /404 passed/);
  }
});

test('browser gate rejects skipped cases even with more passing cases than the floor', () => {
  const result = check([...matrix('chromium'), candidate('offline-chromium', 'skipped')]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /did not pass: offline-chromium/);
});

test('browser gate rejects missing coverage even when the other project passes', () => {
  for (const incomplete of [
    matrix('chromium').slice(1),
    matrix('chromium').filter((_, i) => i !== 403),
  ]) {
    const result = check(incomplete);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /coverage dropped/);
  }
});

test('browser gate rejects a full suite missing the named previous-bundle cases', () => {
  const result = check(matrix('chromium'), 'chromium', true);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Required previous-bundle case missing/);
});

test('desktop and offline WebKit results cannot substitute for the touch run', () => {
  const result = check(matrix('webkit').slice(0, 404), 'webkit');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Required iPhone WebKit emulation case missing/);
});
