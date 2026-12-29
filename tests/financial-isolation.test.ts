import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

test('only the versioned allocation paths import calculation candidates', () => {
  const candidates = new Set(readdirSync('lib').filter(name => name.endsWith('-candidate.ts'))
    .map(name => basename(name, '.ts')));
  assert.ok(candidates.has('equal-intent-candidate'));
  assert.ok(candidates.has('offer-review-candidate'));
  const violations: string[] = [];
  for (const root of ['app', 'components', 'hooks', 'lib', 'db']) {
    for (const file of readdirSync(root, { recursive: true, encoding: 'utf8' })) {
      if (!/\.[jt]sx?$/.test(file) || (root === 'lib' && candidates.has(file.replace(/\.ts$/, '')))) continue;
      const path = join(root, file);
      const source = readFileSync(path, 'utf8');
      if (!source.includes('-candidate')) continue;
      for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
        const name = basename(fileName).replace(/\.[jt]s$/, '');
        if (path === 'lib/reviewed-allocation.ts' && name === 'allocation-candidate') continue;
        if (path === 'lib/adjustments.ts' && name === 'offer-evidence-candidate') continue;
        if (candidates.has(name)) violations.push(path + ' imports ' + fileName);
      }
    }
  }
  assert.deepEqual(violations, []);
});
