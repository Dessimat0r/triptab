/**
 * The committed corpus and the oracle's expected vectors: integrity,
 * reproducibility from their seeds, and the coverage counts package 2.1
 * requires (at least 1,000 seeded fixtures per financial class; the review's
 * 1,350 named-adjustment fixtures, 1,102 of them scored).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pythonCommand } from '../python-command';
import { expectedVectors } from './attribution';
import { CLASSES, loadClass } from './corpus';
import { FIXTURES_PER_CLASS, GENERATED_CLASSES, generateClass } from './generate';
import { REVIEW_KINDS, REVIEW_PER_KIND, REVIEW_SEEDS, fromGenerator } from './review-corpus';
import { CORPUS_DIR, EXPECTED_DIR, ROOT, jsonl, readJson, readJsonlGz, sha256, type Manifest } from './store';

const corpusManifest = readJson<Manifest>(path.join(CORPUS_DIR, 'MANIFEST.json'));
const policyManifest = readJson<Manifest>(path.join(EXPECTED_DIR, 'policy', 'MANIFEST.json'));

describe('corpus', () => {
  test('every class has at least 1,000 seeded fixtures with unique, stable IDs', () => {
    const seen = new Set<string>();
    for (const cls of CLASSES) {
      const fixtures = loadClass(cls);
      assert.ok(fixtures.length >= FIXTURES_PER_CLASS, `${cls}: ${fixtures.length}`);
      for (const f of fixtures) {
        assert.match(f.id, /^[a-z_0-9-]+\/\d+\/\d+$/);
        assert.equal(f.id, `${f.class}/${f.seed}/${f.index}`);
        assert.ok(!seen.has(f.id), `duplicate ${f.id}`);
        seen.add(f.id);
        const members = new Set(f.trip.members.map(m => m.id));
        assert.equal(members.size, f.trip.members.length, `${f.id}: member IDs must be unique`);
      }
    }
  });

  for (const cls of GENERATED_CLASSES) {
    test(`${cls}: the generator reproduces the committed fixtures from seed`, () => {
      assert.equal(sha256(jsonl(generateClass(cls))), corpusManifest.files[`${cls}.jsonl.gz`].sha256);
    });
  }

  test('coverage: domestic and foreign rounding, every financial input kind', () => {
    const all = CLASSES.flatMap(cls => loadClass(cls));
    const expenses = all.flatMap(f => f.trip.expenses.map(e => ({ f, e })));
    const count = (predicate: (x: (typeof expenses)[number]) => boolean) => expenses.filter(predicate).length;
    const whole = new Set(['JPY', 'KRW', 'VND', 'ISK', 'CLP']);
    const counts = {
      domestic: count(({ f, e }) => e.currency === f.trip.currency),
      foreign: count(({ f, e }) => e.currency !== f.trip.currency),
      wholeUnitSettlement: count(({ f }) => whole.has(f.trip.currency)),
      wholeUnitReceipt: count(({ e }) => whole.has(e.currency)),
      bankAmount: count(({ e }) => e.bankAmount !== undefined),
      percentages: count(({ e }) => e.percentages !== undefined),
      itemPercentages: count(({ e }) => e.items.some(i => i.percentages)),
      units: count(({ e }) => e.items.some(i => i.units)),
      memberWeights: count(({ e }) => e.memberWeights !== undefined),
      scalars: count(({ e }) => Boolean(e.tax || e.tip || e.discount)),
      discounts: count(({ e }) => Boolean(e.adjustments?.some(a => a.kind === 'discount' && !a.rule && !a.memberSplit))),
      charges: count(({ e }) => Boolean(e.adjustments?.some(a => a.kind === 'charge' && !a.memberSplit))),
      named: count(({ e }) => Boolean(e.adjustments?.some(a => a.memberSplit))),
      offers: count(({ e }) => Boolean(e.adjustments?.some(a => a.rule))),
      multiExpenseTrips: all.filter(f => f.trip.expenses.length > 1).length,
      payments: all.filter(f => f.trip.payments.length > 0).length,
      settledTrips: all.filter(f => f.intent.settleWithObservedPayments).length,
    };
    for (const [key, value] of Object.entries(counts)) assert.ok(value >= 200, `${key}: ${value}`);
  });

  test('review-f2: the December review\'s 1,350 named-adjustment fixtures, by seed and kind', () => {
    const fixtures = loadClass('review-f2');
    assert.equal(fixtures.length, REVIEW_SEEDS.length * REVIEW_KINDS.length * REVIEW_PER_KIND);
    for (const seed of REVIEW_SEEDS) for (const kind of REVIEW_KINDS) {
      assert.equal(fixtures.filter(f => f.seed === seed && f.tags.includes(`review:${kind}`)).length, REVIEW_PER_KIND);
    }
    const f1193 = fixtures.find(f => f.id === 'review-f2/1001/1193');
    assert.ok(f1193, 'seed 1001, fixture 1193');
    assert.equal(f1193.trip.currency, 'GBP');
  });

  test('review-f2: gen_fixtures.py regenerates the committed review corpus', () => {
    let python: ReturnType<typeof pythonCommand>;
    try { python = pythonCommand(); } catch { assert.fail('Python 3 is required to regenerate the review corpus'); }
    const script = path.join(ROOT, 'docs/audit/independent-review-2026-12-13/evidence/finance/gen_fixtures.py');
    const fixtures = REVIEW_SEEDS.flatMap(seed => fromGenerator(execFileSync(python.file, [...python.args, script, String(seed), String(REVIEW_PER_KIND)], { encoding: 'utf8', maxBuffer: 1 << 28 }), seed));
    assert.equal(sha256(jsonl(fixtures)), corpusManifest.files['review-f2.jsonl.gz'].sha256);
  });
});

describe('expected policy vectors', () => {
  for (const cls of CLASSES) {
    test(`${cls}: the oracle reproduces its frozen expected vectors`, () => {
      const file = `${cls}.jsonl.gz`;
      const frozen = readJsonlGz(path.join(EXPECTED_DIR, 'policy', file));
      assert.equal(frozen.digest, policyManifest.files[file].sha256, `policy/${file} does not match its MANIFEST.json`);
      const fresh = expectedVectors(loadClass(cls));
      if (sha256(jsonl(fresh)) !== frozen.digest) {
        const changed = fresh.map((v, k) => [v, frozen.records[k]]).filter(([a, b]) => JSON.stringify(a) !== JSON.stringify(b)).slice(0, 5);
        assert.fail(`The oracle's expected vectors changed for ${cls}. The policy must not drift silently:\n${changed.map(([a, b]) => `  frozen ${JSON.stringify(b)}\n  now    ${JSON.stringify(a)}`).join('\n')}`);
      }
    });
  }
});
