/**
 * Loads the committed fixture corpus. No TripTab imports.
 */
import path from 'node:path';
import { GENERATED_CLASSES } from './generate';
import { CORPUS_DIR, readJson, readJsonlGz, type Manifest } from './store';
import type { Fixture } from './types';

export const CLASSES = [...GENERATED_CLASSES, 'review-f2'] as const;
export type FixtureClass = typeof CLASSES[number];

export const corpusFile = (cls: string) => path.join(CORPUS_DIR, `${cls}.jsonl.gz`);

const cache = new Map<string, Fixture[]>();

/** The committed fixtures of a class, checked against the corpus manifest. */
export function loadClass(cls: string): Fixture[] {
  const cached = cache.get(cls);
  if (cached) return cached;
  const manifest = readJson<Manifest>(path.join(CORPUS_DIR, 'MANIFEST.json'));
  const { records, digest } = readJsonlGz<Fixture>(corpusFile(cls));
  const entry = manifest.files[`${cls}.jsonl.gz`];
  if (!entry || entry.sha256 !== digest || entry.records !== records.length) {
    throw new Error(`Corpus file for ${cls} does not match tests/fixtures/corpus/MANIFEST.json`);
  }
  cache.set(cls, records);
  return records;
}
