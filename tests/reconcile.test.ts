import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { compareReconciliationCaptures } from '../scripts/compare-reconciliation';
import { loadClass } from './oracle/corpus';
import { validateLedger } from '../lib/model';
import { captureReconciliationBaseline } from '../scripts/reconcile';

const metadata = { asOf: '2026-12-18T12:00:00.000Z', calculationCommit: 'a'.repeat(40) };
const expense = {
  id: 'expense', title: 'keep this receipt description private', date: '2026-12-18',
  currency: 'GBP', payer: 'b',
  items: [{ id: 'line', name: 'keep this item name private', amount: 101, members: ['a', 'b'], units: { total: 2, allocations: { a: 1, b: 1 }, label: 'keep this unit label private' } }],
  percentages: { b: 50, a: 50 }, tax: 0, tip: 0, discount: 0,
};
const trip = {
  id: 'trip', name: 'keep this trip name private', currency: 'GBP', drafts: [], payments: [],
  members: [{ id: 'b', name: 'keep this member name private', weight: 2 }, { id: 'a', name: 'Alice' }],
  expenses: [expense, { ...expense, id: 'missing-fx', currency: 'EUR' }],
};

function setup(t: { after(callback: () => void): void }, rows: [string, number, string][] = [['trip', 6, JSON.stringify(trip)]]) {
  const directory = mkdtempSync(join(tmpdir(), 'triptab-baseline-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'copy.sqlite');
  const output = join(directory, 'baseline.jsonl');
  const db = new DatabaseSync(input);
  try {
    db.exec('CREATE TABLE trips (id TEXT PRIMARY KEY, revision INTEGER, data TEXT)');
    for (const row of rows) db.prepare('INSERT INTO trips VALUES (?, ?, ?)').run(...row);
  } finally { db.close(); }
  return { input, output };
}

test('pinned baseline preserves stored ordering and current member results, without claiming prior acceptance', t => {
  const { input, output } = setup(t);
  const before = readFileSync(input);
  const summary = captureReconciliationBaseline(input, output, metadata);
  assert.deepEqual(readFileSync(input), before);
  assert.equal(statSync(output).mode & 0o777, 0o600);
  const raw = readFileSync(output, 'utf8');
  assert.doesNotMatch(raw, /keep this/);
  const lines = raw.trimEnd().split('\n');
  const [header, saved, trailer] = lines.map(line => JSON.parse(line));
  assert.deepEqual(header, { type: 'baseline', version: 1, ...metadata, interpretation: 'current-as-of', amounts: 'currency hundredths' });
  assert.equal(saved.revision, 6);
  assert.deepEqual(saved.roster, [{ id: 'b', weight: 2 }, { id: 'a' }]);
  assert.deepEqual(Object.keys(saved.entries[0].inputs.percentages), ['b', 'a']);
  assert.deepEqual(saved.entries[0].inputs.items[0].members, ['a', 'b']);
  assert.deepEqual(saved.entries[0].inputs.items[0].units, { total: 2, allocations: { a: 1, b: 1 } });
  assert.deepEqual(saved.entries[0].current, { total: 101, shares: [{ memberId: 'b', amount: 51 }, { memberId: 'a', amount: 50 }] });
  assert.equal(saved.entries[1].current, null);
  assert.deepEqual(saved.previousAcceptanceUnknown, ['expense', 'missing-fx']);
  assert.deepEqual(trailer, { type: 'complete', trips: 1, entries: 2, currentResultUnavailable: 1, previousAcceptanceUnknown: 2,
    settlementPrecisionTrips: 0, settlementPrecisionEntries: 0, settlementPrecisionMemberTripPairs: 0,
    namedRounding: { 'same-currency': { scored: 0, flagged: 0, unscored: 0 }, foreign: { scored: 0, flagged: 0, unscored: 0 } },
    sha256: createHash('sha256').update(lines.slice(0, -1).join('\n') + '\n').digest('hex') });
  assert.equal(summary.sha256, trailer.sha256);
});

test('bad rows do not leave a complete-looking baseline and existing files are never overwritten', t => {
  const { input, output } = setup(t, [['trip', 6, JSON.stringify(trip)], ['zzz', 0, '{malformed']]);
  assert.throws(() => captureReconciliationBaseline(input, output, metadata));
  assert.equal(existsSync(output), false);
  writeFileSync(output, 'existing file');
  assert.throws(() => captureReconciliationBaseline(input, output, metadata), { code: 'EEXIST' });
  assert.equal(readFileSync(output, 'utf8'), 'existing file');
  assert.throws(() => captureReconciliationBaseline(input, input, metadata), { code: 'EEXIST' });
});

test('flags nonrecordable whole-unit per-person shares even when they cancel at trip level', t => {
  const amounts = (id: string, amount: number, payer = 'a') => ({
    ...expense, id, payer, currency: 'JPY', percentages: undefined,
    items: [{ id: 'line', name: 'Item', amount, members: ['a', 'b'] }],
  });
  const yenTrip = {
    ...trip, id: 'yen-trip', currency: 'JPY',
    // Two ¥101.00 equal splits paid by opposite people have zero combined
    // balance, but each expense still allocates ¥50.50 to each person.
    expenses: [amounts('paid-by-a', 10100), amounts('paid-by-b', 10100, 'b'), amounts('whole-shares', 10200), amounts('whole-shares-other-payer', 10200, 'b')],
  };
  const { input, output } = setup(t, [
    ['trip', 6, JSON.stringify(trip)], ['yen-trip', 7, JSON.stringify(yenTrip)],
  ]);
  const summary = captureReconciliationBaseline(input, output, metadata);
  assert.equal(summary.settlementPrecisionTrips, 1);
  assert.equal(summary.settlementPrecisionEntries, 2);
  assert.equal(summary.settlementPrecisionMemberTripPairs, 2);
  const [, pounds, yen] = readFileSync(output, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(pounds.findings.settlementPrecision, []);
  assert.deepEqual(yen.entries[0].current.shares, [{ memberId: 'b', amount: 5050 }, { memberId: 'a', amount: 5050 }]);
  let netForA = 0;
  for (const { current, inputs } of yen.entries) {
    if (inputs.payer === 'a') netForA += current.total;
    netForA -= current.shares.find(({ memberId }: { memberId: string }) => memberId === 'a').amount;
  }
  assert.equal(netForA, 0);
  assert.deepEqual(yen.findings.settlementPrecision, [
    { expenseId: 'paid-by-a', totalOutOfQuantum: false, memberIdsOutOfQuantum: ['b', 'a'] },
    { expenseId: 'paid-by-b', totalOutOfQuantum: false, memberIdsOutOfQuantum: ['b', 'a'] },
  ]);
});

test('the comparator reads captures emitted directly from two synthetic SQLite runs', t => {
  const { input, output } = setup(t, [['trip', 6, JSON.stringify({...trip,expenses:[expense]})]]);
  captureReconciliationBaseline(input, output, metadata);
  captureReconciliationBaseline(input, output + '.candidate', {...metadata,calculationCommit:'b'.repeat(40)});
  const result = compareReconciliationCaptures(output, output + '.candidate');
  assert.equal(result.match,true);
  assert.equal(result.comparableEntries,1);
});

test('includes only private per-member F2 distances and aggregate scope counts', t => {
  const fixture = loadClass('review-f2').find(f => f.id === 'review-f2/1001/1193')!;
  const saved = validateLedger({ trips: [fixture.trip] }).trips[0];
  const { input, output } = setup(t, [[saved.id, 0, JSON.stringify(saved)]]);
  const summary = captureReconciliationBaseline(input, output, metadata);
  assert.deepEqual(summary.namedRounding, {
    'same-currency': { scored: 1, flagged: 1, unscored: 0 }, foreign: { scored: 0, flagged: 0, unscored: 0 },
  });
  const row = JSON.parse(readFileSync(output, 'utf8').split('\n')[1]);
  assert.deepEqual(row.findings.namedRounding, [{
    expenseId: saved.expenses[0].id, status: 'scored', scope: 'same-currency',
    findings: saved.members.map(({ id }) => ({ memberId: id, distanceToAdmissibleHundredths: 1 })),
  }]);
});
