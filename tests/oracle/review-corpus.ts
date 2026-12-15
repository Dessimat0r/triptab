/**
 * The December review's named-adjustment corpus (F2), preserved.
 *
 * `docs/audit/independent-review-2026-12-13/evidence/finance/gen_fixtures.py`
 * generated 6,300 fixtures from seeds 1001, 2002 and 3003, 150 per class per
 * seed. Its three named-adjustment classes (named, fx_named, vnd_settle) are
 * 1,350 fixtures; TripTab refuses 248 VND inputs at the amount cap, leaving
 * the 1,102 scored fixtures and the 227 F2 exceptions of FINANCIAL_CROSSCHECK.md.
 *
 * They are committed as tests/fixtures/corpus/review-f2.jsonl.gz, keeping
 * the review's own fixture index (the line number in the generator's output),
 * so "seed 1001, fixture 1193" is `review-f2/1001/1193`.
 */
import type { Fixture } from './types';

export const REVIEW_SEEDS = [1001, 2002, 3003] as const;
export const REVIEW_KINDS = ['named', 'fx_named', 'vnd_settle'] as const;
export const REVIEW_PER_KIND = 150;

type PythonFixture = { kind: string; seed: number; trip: Fixture['trip']; intent: Record<string, unknown> };

/** Convert one seed's generator output (JSONL text) into oracle fixtures, keeping only the named classes. */
export function fromGenerator(jsonl: string, seed: number): Fixture[] {
  return jsonl.split('\n').filter(Boolean).flatMap((line, index) => {
    const source = JSON.parse(line) as PythonFixture;
    if (!(REVIEW_KINDS as readonly string[]).includes(source.kind)) return [];
    if (source.seed !== seed) throw new Error(`Seed mismatch at line ${index}`);
    const trip = source.trip;
    const expense = trip.expenses[0];
    const tags = [`review:${source.kind}`, expense.currency === trip.currency ? 'domestic' : 'foreign', 'named'];
    if (trip.currency === 'VND' || trip.currency === 'JPY') tags.push('whole-unit-settlement');
    return [{ id: `review-f2/${seed}/${index}`, class: 'review-f2', seed, index, tags: tags.sort(), trip, intent: {} }];
  });
}

/** Scope of a review fixture, as the review reported it. */
export const reviewScope = (fixture: Fixture) => fixture.trip.expenses[0].currency === fixture.trip.currency ? 'same-currency' : 'foreign';
