// Package 2.2 / 2.3 evidence only. Compare two private captures from the same
// restored snapshot. This command has no DB connection and cannot change balances.
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';

const integer = z.number().int().safe();
const counts = z.number().int().safe().nonnegative();
const identifier = z.string().min(1);
const header = z.object({
  type: z.literal('baseline'), version: z.literal(1),
  asOf: z.string().datetime({ precision: 3 }), calculationCommit: z.string().regex(/^[a-f0-9]{40}$/),
  interpretation: z.literal('current-as-of'), amounts: z.literal('currency hundredths'),
});
const entry = z.object({
  inputs: z.object({ id: identifier, payer: identifier }).passthrough(),
  current: z.object({ total: integer, shares: z.array(z.object({memberId: identifier, amount: integer})) }).nullable(),
});
const trip = z.object({
  type: z.literal('trip'), id: identifier, revision: counts, currency: z.string().length(3),
  roster: z.array(z.object({ id: identifier }).passthrough()), entries: z.array(entry),
  payments: z.array(z.object({ id: identifier, from: identifier, to: identifier, amount: integer, date: z.string() })).optional(),
});
const trailer = z.object({
  type: z.literal('complete'), trips: counts, entries: counts, currentResultUnavailable: counts,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
});

export function readCapture(path: string) {
  const fd = openSync(path, 'r');
  let bytes: Buffer;
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw Error('Expected a local capture under 32 MiB.');
    bytes = readFileSync(fd);
  } finally { closeSync(fd); }
  const lines = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes).split('\n');
  if (lines.pop() !== '' || lines.length < 2) throw Error('Incomplete capture.');
  const end = trailer.parse(JSON.parse(lines.pop()!));
  const digest = createHash('sha256').update(lines.join('\n') + '\n').digest('hex');
  if (end.sha256 !== digest) throw Error('Capture checksum does not match.');
  const start = header.parse(JSON.parse(lines.shift()!));
  const trips = new Map<string, z.infer<typeof trip>>();
  let entries = 0, unavailable = 0;
  for (const line of lines) {
    const t = trip.parse(JSON.parse(line));
    const ids = new Set(t.roster.map(m => m.id));
    if (trips.has(t.id) || ids.size !== t.roster.length) throw Error('Duplicate capture identity.');
    trips.set(t.id, t);
    const entryIds = new Set<string>();
    for (const e of t.entries) {
      entries++;
      if (entryIds.has(e.inputs.id)) throw Error('Duplicate entry identity.');
      entryIds.add(e.inputs.id);
      if (!e.current) { unavailable++; continue; }
      const shares = e.current.shares;
      if (!ids.has(e.inputs.payer) || shares.length !== t.roster.length
        || shares.some((s, i) => s.memberId !== t.roster[i].id)
        || shares.reduce((n, s) => n + BigInt(s.amount), BigInt(0)) !== BigInt(e.current.total)) {
        throw Error('Invalid member allocation evidence.');
      }
    }
  }
  if (trips.size !== end.trips || entries !== end.entries || unavailable !== end.currentResultUnavailable) {
    throw Error('Capture counts do not match.');
  }
  return { start, trips, digest };
}

export function compareReconciliationCaptures(beforePath: string, afterPath: string) {
  const before = readCapture(beforePath), after = readCapture(afterPath);
  const summary = { comparableEntries: 0, changedAmounts: 0, changedMemberShares: 0, unavailableEntries: 0, differentTripInputs: 0, differentEntryInputs: 0 };
  if (before.start.asOf !== after.start.asOf) throw Error('Snapshot timestamps differ.');
  for (const id of new Set([...before.trips.keys(), ...after.trips.keys()])) {
    const a = before.trips.get(id), b = after.trips.get(id);
    if (!a || !b || a.revision !== b.revision || a.currency !== b.currency || JSON.stringify(a.roster) !== JSON.stringify(b.roster)
      || JSON.stringify(a.payments) !== JSON.stringify(b.payments)
      || JSON.stringify(a.entries.map(e => e.inputs.id)) !== JSON.stringify(b.entries.map(e => e.inputs.id))) {
      summary.differentTripInputs++;
      continue;
    }
    for (let i = 0; i < a.entries.length; i++) {
      const x = a.entries[i], y = b.entries[i];
      if (JSON.stringify(x.inputs) !== JSON.stringify(y.inputs)) { summary.differentEntryInputs++; continue; }
      if (!x.current || !y.current) { summary.unavailableEntries++; continue; }
      summary.comparableEntries++;
      if (x.current.total !== y.current.total) summary.changedAmounts++;
      if (x.current.shares.some((s, j) => s.amount !== y.current!.shares[j].amount)) summary.changedMemberShares++;
    }
  }
  const match = summary.comparableEntries > 0 && Object.entries(summary).every(([key, value]) => key === 'comparableEntries' || value === 0);
  return { match, ...summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 4) throw Error('Expected two captures.');
    const result = compareReconciliationCaptures(process.argv[2], process.argv[3]);
    console.log(JSON.stringify(result));
    if (!result.match) process.exitCode = 2;
  } catch {
    // A parser error may contain private values or filenames.
    console.error('TripTab capture comparison failed. Supply two complete private captures of the same restored snapshot.');
    process.exitCode = 1;
  }
}
