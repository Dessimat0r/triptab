/**
 * Maintainer command: (re)build the committed corpus, the frozen observed
 * vectors, the oracle's expected vectors and the expected-failure registers.
 *
 *   npm run oracle:freeze -- [--phase corpus|observed|expected|register|all] [--review-corpus <dir>]
 *
 * Never run this to make a failing oracle job pass. A changed observed vector
 * means TripTab's calculation changed; that must be a deliberate, reviewed
 * change (see tests/oracle/README.md, "Changing frozen vectors").
 *
 * `--review-corpus <dir>` imports the December review's corpus from
 * gen_fixtures.py output files `fx_<seed>.jsonl` in <dir>; without it the
 * committed review corpus is kept.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { buildRegisters, expectedVectors } from './attribution';
import { CLASSES, corpusFile, loadClass } from './corpus';
import { GENERATED_CLASSES, generateClass } from './generate';
import { MODES, forStorage } from './records';
import type { RegisterCase } from './register';
import { REVIEW_SEEDS, fromGenerator } from './review-corpus';
import { CORPUS_DIR, EXPECTED_DIR, OBSERVED_DIR, readJson, readJsonlGz, writeJson, writeJsonlGz, type Manifest } from './store';
import { observe } from './triptab';

const args = process.argv.slice(2);
const phase = args.includes('--phase') ? args[args.indexOf('--phase') + 1] : 'all';
const reviewDir = args.includes('--review-corpus') ? args[args.indexOf('--review-corpus') + 1] : undefined;
const log = (text: string) => process.stdout.write(text + '\n');

function corpus() {
  const manifestFile = path.join(CORPUS_DIR, 'MANIFEST.json');
  let previous: Manifest | undefined;
  try { previous = readJson<Manifest>(manifestFile); } catch { previous = undefined; }
  const manifest: Manifest = {
    description: 'Oracle fixture corpus (package 2.1). Generated classes come from tests/oracle/generate.ts with the seeds in CLASS_SEEDS; review-f2 is the December review\'s named-adjustment corpus from gen_fixtures.py seeds 1001, 2002 and 3003. sha256 is of the uncompressed JSON Lines.',
    files: {},
  };
  for (const cls of GENERATED_CLASSES) {
    const { digest, changed } = writeJsonlGz(corpusFile(cls), generateClass(cls));
    manifest.files[`${cls}.jsonl.gz`] = { records: generateClass(cls).length, sha256: digest };
    log(`corpus ${cls}: ${changed ? 'written' : 'unchanged'}`);
  }
  if (reviewDir) {
    const fixtures = REVIEW_SEEDS.flatMap(seed => fromGenerator(readFileSync(path.join(reviewDir, `fx_${seed}.jsonl`), 'utf8'), seed));
    const { digest, changed } = writeJsonlGz(corpusFile('review-f2'), fixtures);
    manifest.files['review-f2.jsonl.gz'] = { records: fixtures.length, sha256: digest };
    log(`corpus review-f2: ${changed ? 'written' : 'unchanged'} (${fixtures.length})`);
  } else {
    const kept = previous?.files['review-f2.jsonl.gz'];
    if (!kept) throw new Error('No committed review corpus: pass --review-corpus <dir>');
    const { digest, records } = readJsonlGz(corpusFile('review-f2'));
    if (digest !== kept.sha256) throw new Error('Committed review corpus does not match its manifest');
    manifest.files['review-f2.jsonl.gz'] = { records: records.length, sha256: digest };
  }
  writeJson(manifestFile, manifest);
}

function observed() {
  for (const mode of MODES) {
    const manifest: Manifest = {
      description: `Frozen observed TripTab results, mode "${mode}" (tests/oracle/triptab.ts). sha256 is of the uncompressed JSON Lines.`,
      files: {},
    };
    for (const cls of CLASSES) {
      const started = Date.now();
      const records = loadClass(cls).map(fixture => forStorage(observe(fixture, mode)));
      const file = path.join(OBSERVED_DIR, mode, `${cls}.jsonl.gz`);
      const { digest, changed } = writeJsonlGz(file, records);
      manifest.files[`${cls}.jsonl.gz`] = { records: records.length, sha256: digest };
      log(`observed ${mode}/${cls}: ${changed ? 'CHANGED' : 'unchanged'} (${Date.now() - started} ms)`);
    }
    writeJson(path.join(OBSERVED_DIR, mode, 'MANIFEST.json'), manifest);
  }
}

function expected() {
  const manifest: Manifest = {
    description: 'The independent oracle\'s expected vectors per fixture and entry (tests/oracle/policy.ts): settlement total, every untied member\'s pinned allocation, and any exact tie group. sha256 is of the uncompressed JSON Lines.',
    files: {},
  };
  for (const cls of CLASSES) {
    const { digest, changed } = writeJsonlGz(path.join(EXPECTED_DIR, 'policy', `${cls}.jsonl.gz`), expectedVectors(loadClass(cls)));
    manifest.files[`${cls}.jsonl.gz`] = { records: loadClass(cls).length, sha256: digest };
    log(`expected policy/${cls}: ${changed ? 'CHANGED' : 'unchanged'}`);
  }
  writeJson(path.join(EXPECTED_DIR, 'policy', 'MANIFEST.json'), manifest);
}

function register() {
  const { registers, unattributed } = buildRegisters(observe);
  for (const [mode, { register: summary, cases }] of Object.entries(registers)) {
    const dir = path.join(EXPECTED_DIR, mode);
    let before: RegisterCase[] = [];
    try { before = readJsonlGz<RegisterCase>(path.join(dir, 'cases.jsonl.gz')).records; } catch { before = []; }
    const { digest } = writeJsonlGz(path.join(dir, 'cases.jsonl.gz'), cases);
    summary.cases.sha256 = digest;
    const changed = writeJson(path.join(dir, 'register.json'), summary);
    // Show the reviewer exactly which fixture–key pairs joined or left the register.
    const pairs = (list: RegisterCase[]) => new Set(list.flatMap(c => Object.keys(c.i).map(key => `${c.f} › ${key}`)));
    const old = pairs(before);
    const now = pairs(cases);
    const added = [...now].filter(p => !old.has(p));
    const removed = [...old].filter(p => !now.has(p));
    log(`register ${mode}: ${changed ? 'CHANGED' : 'unchanged'} (${now.size} pairs; +${added.length} −${removed.length})`);
    for (const p of added.slice(0, 20)) log(`  + ${p}`);
    for (const p of removed.slice(0, 20)) log(`  − ${p}`);
  }
  if (unattributed.length) {
    log(`\n${unattributed.length} unattributed issue(s); the registers were written without them and the oracle job will fail:`);
    for (const line of unattributed.slice(0, 50)) log(`  ${line}`);
    process.exitCode = 1;
  }
}

if (phase === 'corpus' || phase === 'all') corpus();
if (phase === 'observed' || phase === 'all') observed();
if (phase === 'expected' || phase === 'all') expected();
if (phase === 'register' || phase === 'expected' || phase === 'all') register();
