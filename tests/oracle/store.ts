/**
 * Committed fixture and vector files: gzipped JSON Lines, one record per line,
 * with the SHA-256 of the uncompressed text in a MANIFEST.json beside them.
 * Digests are of the text, not the gzip bytes, so a re-freeze on another
 * platform that writes different gzip headers changes nothing that matters.
 * No TripTab imports.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const FIXTURES = path.join(ROOT, 'tests', 'fixtures');
export const CORPUS_DIR = path.join(FIXTURES, 'corpus');
export const OBSERVED_DIR = path.join(FIXTURES, 'observed');
export const EXPECTED_DIR = path.join(FIXTURES, 'expected');

export const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
export const jsonl = (records: unknown[]) => records.map(record => JSON.stringify(record)).join('\n') + '\n';

export function readJsonlGz<T>(file: string): { records: T[]; digest: string } {
  const text = gunzipSync(readFileSync(file)).toString('utf8');
  return { records: text.split('\n').filter(Boolean).map(line => JSON.parse(line) as T), digest: sha256(text) };
}

/** Write only when the uncompressed content changed. Returns the content digest. */
export function writeJsonlGz(file: string, records: unknown[]): { digest: string; changed: boolean } {
  const text = jsonl(records);
  const digest = sha256(text);
  if (existsSync(file) && sha256(gunzipSync(readFileSync(file)).toString('utf8')) === digest) return { digest, changed: false };
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, gzipSync(Buffer.from(text, 'utf8'), { level: 9 }));
  return { digest, changed: true };
}

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

export function writeJson(file: string, value: unknown): boolean {
  const text = JSON.stringify(value, null, 2) + '\n';
  if (existsSync(file) && readFileSync(file, 'utf8') === text) return false;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return true;
}

export type Manifest = {
  description: string;
  files: Record<string, { records: number; sha256: string }>;
};
