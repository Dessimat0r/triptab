import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';

/**
 * Review finding B2: containment must not raise the calculation's memory use. Each maximum-size
 * receipt (200 lines of 200 units, 20 stacked item offers, up to 800,000 uses) is written through
 * validateLedger in its own Node 24 process with a 128 MiB old-space limit, as `main` manages. The
 * candidate rejected at `6795505` ran out of heap on the first four. `printedCap` is the final
 * review's combined printed/maximum case: far above the guidance budget, its refusal must state the
 * reason with no remedy worked out. This is a local resource check: it does
 * not establish a hosted Worker's limits.
 */
const helper = path.join(import.meta.dirname, 'helpers', 'offer-containment-stress.ts');
const expected = { reported: 'refused', accepted: 'accepted', ties: 'refused', pairs: 'accepted', printedCap: 'refused' } as const;

for (const [variant, outcome] of Object.entries(expected)) {
  test(`maximum-size receipt (${variant}) is checked within a 128 MiB heap`, () => {
    assert.equal(process.versions.node.split('.')[0], '24', 'TripTab runs on Node 24');
    const run = spawnSync(process.execPath, ['--max-old-space-size=128', '--import', 'tsx', helper, variant], { encoding: 'utf8', timeout: 120_000, cwd: path.join(import.meta.dirname, '..') });
    assert.equal(run.status, 0, `${variant}: exit ${run.status ?? run.signal}\n${run.stderr.slice(-2000)}`);
    const result = JSON.parse(run.stdout.trim().split('\n').pop()!);
    assert.equal(result.outcome, outcome, JSON.stringify(result));
    if (outcome === 'refused') assert.match(result.message, /can’t yet keep each use’s saving with its own items/);
    // Far above the guidance budget, the refusal states its reason only: no remedy was worked out.
    if (outcome === 'refused') assert.match(result.message, /own items\. Nothing was saved\.$/, result.message);
  });
}
