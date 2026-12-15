/**
 * The oracle must not share TripTab's financial calculation code. Only the
 * driver (triptab.ts) and the test files that run TripTab through it may
 * import from the application; every policy, generator and comparison module
 * stands alone.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DRIVER = 'triptab.ts';

test('only the driver imports TripTab application code', () => {
  for (const file of readdirSync(DIR).filter(name => name.endsWith('.ts'))) {
    const text = readFileSync(path.join(DIR, file), 'utf8');
    const imports = [...text.matchAll(/(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"]([^'"]+)['"]/g)].map(m => m[1]);
    for (const specifier of imports) {
      if (specifier.startsWith('node:')) continue;
      if (file === DRIVER) {
        assert.ok(specifier.startsWith('./') || ['../../lib/model', '../../lib/adjustments', '../../lib/offer-rules'].includes(specifier), `${file}: unexpected import ${specifier}`);
        continue;
      }
      // Test files may reach TripTab only through the driver; ../python-command is a test utility.
      assert.ok(specifier.startsWith('./') || specifier === '../python-command', `${file} imports ${specifier}: the oracle must not import application code`);
    }
  }
});

test('the policy modules use no floating-point arithmetic on money', () => {
  for (const file of ['policy.ts', 'offers.ts', 'rational.ts']) {
    const text = readFileSync(path.join(DIR, file), 'utf8');
    assert.doesNotMatch(text, /Math\.(round|floor|ceil|trunc)\(/, `${file} must round with exact rationals`);
    assert.doesNotMatch(text, /parseFloat|toFixed/, file);
  }
});
