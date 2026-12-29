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

test('pinned baseline preserves stored ordering and current member results, without claiming prior acceptance', async t => {
  const { input, output } = setup(t);
  const before = readFileSync(input);
  const summary = await captureReconciliationBaseline(input, output, metadata);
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
  const { diagnostics, ...capture } = trailer;
  assert.deepEqual(diagnostics.F3, { trips: 1, entries: 1, memberTripPairs: 2, unscored: 1,
    money: { GBP: { largest: 1, absoluteTotal: '2' } } });
  assert.deepEqual(capture, { type: 'complete', trips: 1, entries: 2, currentResultUnavailable: 1, previousAcceptanceUnknown: 2,
    settlementPrecisionTrips: 0, settlementPrecisionEntries: 0, settlementPrecisionMemberTripPairs: 0,
    namedRounding: { 'same-currency': { scored: 0, flagged: 0, unscored: 0 }, foreign: { scored: 0, flagged: 0, unscored: 0 } },
    sha256: createHash('sha256').update(lines.slice(0, -1).join('\n') + '\n').digest('hex') });
  assert.equal(summary.sha256, trailer.sha256);
});

test('bad rows do not leave a complete-looking baseline and existing files are never overwritten', async t => {
  const { input, output } = setup(t, [['trip', 6, JSON.stringify(trip)], ['zzz', 0, '{malformed']]);
  await assert.rejects(captureReconciliationBaseline(input, output, metadata));
  assert.equal(existsSync(output), false);
  writeFileSync(output, 'existing file');
  await assert.rejects(captureReconciliationBaseline(input, output, metadata), { code: 'EEXIST' });
  assert.equal(readFileSync(output, 'utf8'), 'existing file');
  await assert.rejects(captureReconciliationBaseline(input, input, metadata), { code: 'EEXIST' });
});

test('flags nonrecordable whole-unit per-person shares even when they cancel at trip level', async t => {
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
  const summary = await captureReconciliationBaseline(input, output, metadata);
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

test('precision diagnostics quantify affected person amounts without changing the ledger', async t => {
  const recorded = {
    ...trip, currency: 'JPY', expenses: [{
      ...expense, currency: 'JPY', percentages: undefined,
      items: [{ id: 'line', name: 'Meal', amount: 10100, members: ['a', 'b'] }],
    }],
    payments: [{ id: 'payment', from: 'a', to: 'b', amount: 5015, date: '2026-12-18' }],
  };
  const { input, output } = setup(t, [[recorded.id, 3, JSON.stringify(recorded)]]);
  const before = readFileSync(input);
  const summary = await captureReconciliationBaseline(input, output, metadata);
  assert.deepEqual(readFileSync(input), before);
  const stored = JSON.parse(readFileSync(output, 'utf8').split('\n')[1]);
  assert.deepEqual(stored.findings.diagnostics.find((row: { defect: string }) => row.defect === 'OPUS-02').distances, [50, 50]);
  assert.deepEqual(stored.findings.paymentPrecision[0].distances, [15, 15]);
  assert.deepEqual(summary.diagnostics['OPUS-02'], { trips: 1, entries: 2, memberTripPairs: 2, unscored: 0,
    money: { JPY: { largest: 50, absoluteTotal: '130' } } });
});

test('the comparator reads captures emitted directly from two synthetic SQLite runs', async t => {
  const payment = { id: 'settlement', from: 'a', to: 'b', amount: 50, date: '2026-12-18', note: 'keep this payment note private' };
  const saved = { ...trip, expenses: [expense], payments: [payment] };
  const { input, output } = setup(t, [['trip', 6, JSON.stringify(saved)]]);
  await captureReconciliationBaseline(input, output, metadata);
  await captureReconciliationBaseline(input, output + '.candidate', {...metadata,calculationCommit:'b'.repeat(40)});
  const result = compareReconciliationCaptures(output, output + '.candidate');
  assert.equal(result.match,true);
  assert.equal(result.comparableEntries,1);
  assert.doesNotMatch(readFileSync(output, 'utf8'), /keep this payment note/);
  const changed = setup(t, [['trip', 6, JSON.stringify({ ...saved, payments: [{ ...payment, amount: 49 }] })]]);
  await captureReconciliationBaseline(changed.input, changed.output, metadata);
  assert.equal(compareReconciliationCaptures(output, changed.output).differentTripInputs, 1);
});

test('includes only private per-member F2 distances and aggregate scope counts', async t => {
  const fixture = loadClass('review-f2').find(f => f.id === 'review-f2/1001/1193')!;
  const saved = validateLedger({ trips: [fixture.trip] }).trips[0];
  const { input, output } = setup(t, [[saved.id, 0, JSON.stringify(saved)]]);
  const summary = await captureReconciliationBaseline(input, output, metadata);
  assert.deepEqual(summary.namedRounding, {
    'same-currency': { scored: 1, flagged: 1, unscored: 0 }, foreign: { scored: 0, flagged: 0, unscored: 0 },
  });
  const row = JSON.parse(readFileSync(output, 'utf8').split('\n')[1]);
  assert.deepEqual(row.findings.namedRounding, [{
    expenseId: saved.expenses[0].id, status: 'scored', scope: 'same-currency',
    findings: saved.members.map(({ id }) => ({ memberId: id, distanceToAdmissibleHundredths: 1 })),
  }]);
  assert.deepEqual(summary.diagnostics['F2-same-currency'], { trips: 1, entries: 1, memberTripPairs: 2, unscored: 0,
    money: { GBP: { largest: 1, absoluteTotal: '2' } } });
});

test('synthetic baseline distinguishes equality candidates, known-date shares, and legacy receipt warnings', async t => {
  const curious = {
    ...expense, id: 'equal', percentages: { a: 33.34, b: 33.33, c: 33.33 },
    items: [{ id: 'line', name: 'Meal', amount: 60000, members: ['a', 'b', 'c'] }],
  };
  const legacy = {
    ...curious, id: 'legacy', fieldSources: { date: 'default' },
    receiptScan: { version: 1, status: 'matched', printedTotal: 60000, warnings: [
      { code: 'unmapped-adjustment', lineIndex: 4, observedText: 'keep this receipt line private', resolved: true },
    ] },
  };
  const copy = { ...trip, members: [
    { id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }, { id: 'c', name: 'Ceri, Jr', leftOn: '2026-12-10' },
  ], expenses: [curious, legacy] };
  const { input, output } = setup(t, [[copy.id, 3, JSON.stringify(copy)]]);
  const summary = await captureReconciliationBaseline(input, output, metadata);
  assert.deepEqual(summary.diagnostics.F1, { trips: 1, entries: 2, memberTripPairs: 3, unscored: 0,
    money: { GBP: { largest: 4, absoluteTotal: '16' } } });
  assert.deepEqual(summary.diagnostics.F6, { trips: 1, entries: 1, memberTripPairs: 1, unscored: 1,
    money: { GBP: { largest: 19998, absoluteTotal: '19998' } } });
  assert.equal(summary.diagnostics.R01.entries, 1);
  const raw = readFileSync(output, 'utf8');
  assert.doesNotMatch(raw, /keep this receipt line private|Ceri/);
  const report = JSON.parse(raw.split('\n')[1]);
  assert.deepEqual(report.findings.delimiterMemberIds, ['c']);
});

test('a historical two-for-five offer reports the independent 51p displacement per buyer', async t => {
  const offer = {
    ...expense, percentages: undefined, adjustmentAllocation: 'receipt-offers',
    items: [350, 300, 280, 250].map((amount, index) => ({
      id: `line-${index}`, name: 'Item', amount, members: [index < 2 ? 'b' : 'a'],
    })),
    adjustments: [{ id: 'deal', kind: 'discount', rule: { version: 1, buy: 2, benefit: 'price', value: 500 },
      scope: { type: 'items', itemIds: ['line-0', 'line-1', 'line-2', 'line-3'] } }],
  };
  const copy = { ...trip, expenses: [offer] };
  const { input, output } = setup(t, [[copy.id, 3, JSON.stringify(copy)]]);
  const summary = await captureReconciliationBaseline(input, output, metadata);
  assert.deepEqual(summary.diagnostics.D1, { trips: 1, entries: 1, memberTripPairs: 2, unscored: 0,
    money: { GBP: { largest: 51, absoluteTotal: '102' } } });
});

test('allocation rehearsal resumes, pins the baseline and never writes the source; verification detects a conserved penny shift', async t => {
  const { verifyAllocations } = await import('../scripts/verify-allocations');
  const { input, output } = setup(t, [['trip', 6, JSON.stringify({ ...trip, expenses: [expense] })]]);
  const db = new DatabaseSync(input);
  db.exec(readFileSync(new URL('../drizzle/0023_allocation_revision_events.sql', import.meta.url), 'utf8'));
  db.close();
  await captureReconciliationBaseline(input, output, metadata);
  const bytes = readFileSync(input);
  const absent = await verifyAllocations(input, output);
  assert.equal(absent.match, false);
  assert.equal(absent.missing, 1);
  const rehearsal = { output: input + '.events', actorId: 'test-runner' };
  const first = await verifyAllocations(input, output, rehearsal);
  assert.equal(first.reconstructed, 1);
  assert.equal(first.match, true);
  const resumed = await verifyAllocations(input, output, rehearsal);
  assert.equal(resumed.reconstructed, 0);
  assert.equal(resumed.matched, 1);
  assert.deepEqual(readFileSync(input), bytes);
  const events = new DatabaseSync(rehearsal.output, { readOnly: true });
  const row = events.prepare('SELECT content, sha256 FROM latest_allocation_revision').get()!;
  events.close();
  const record = JSON.parse(String(row.content));
  assert.equal(record.provenance.origin, 'reconstruction');
  assert.equal(record.provenance.currentAsOf, metadata.asOf);
  const copy = new DatabaseSync(input);
  const insert = copy.prepare("INSERT INTO allocation_revision_events VALUES ('trip','expense',?,?,?)");
  insert.run(1, row.sha256, row.content);
  const exact = readFileSync(input);
  assert.equal((await verifyAllocations(input, output)).match, true);
  assert.deepEqual(readFileSync(input), exact);
  record.revision++;
  record.shares[0].amount++;
  record.shares[1].amount--;
  const content = JSON.stringify(record);
  insert.run(2, createHash('sha256').update(content).digest('hex'), content);
  const comparison = await verifyAllocations(input, output);
  assert.equal(comparison.match, false);
  assert.equal(comparison.differentMemberShares, 2);
  assert.equal(comparison.differentTotals, 0);
  record.revision++;
  insert.run(3, 'a'.repeat(64), JSON.stringify(record));
  assert.equal((await verifyAllocations(input, output)).invalid, 1);
  copy.exec('UPDATE trips SET revision=revision+1');
  copy.close();
  await assert.rejects(verifyAllocations(input, output, rehearsal), /revision changed/);
});

test('isolated restore reproduces all scored review cases with zero changed shares and keeps the source unchanged', async t => {
  const { rehearseRestore } = await import('../scripts/rehearse-restore');
  const { scored } = JSON.parse(readFileSync(new URL('./fixtures/expected/review-f2/python-oracle-verdicts.json', import.meta.url), 'utf8'));
  const ids = new Set<string>(scored);
  const rows = loadClass('review-f2').filter(f => ids.has(f.id)).map(f => {
    const saved = validateLedger({ trips: [f.trip] }, { previous: { trips: [] }, source: 'web', claimEditedProposals: true }).trips[0];
    return [f.id, 1, JSON.stringify({ ...saved, id: f.id })] as [string, number, string];
  });
  assert.equal(rows.length, 1102);
  const { input, output } = setup(t, rows);
  const before = readFileSync(input);
  const summary = await captureReconciliationBaseline(input, output, metadata);
  assert.equal(summary.namedRounding['same-currency'].flagged, 36);
  assert.equal(summary.namedRounding.foreign.flagged, 191);
  const report = await rehearseRestore(input, output, 'audit-fixture', metadata.calculationCommit);
  assert.equal(report.match, true);
  assert.equal(report.reconstructed, rows.length);
  assert.equal(report.verifiedTrips, rows.length);
  assert.equal(report.verifiedBalances, rows.reduce((sum, [, , data]) => sum + JSON.parse(data).members.length, 0));
  assert.equal(report.verifiedBalances, 6026);
  assert.deepEqual(readFileSync(input), before);
});

test('partial recording survives a restore, including exact payments, but tombstones and stale builds never pass', async t => {
  const { rehearseRestore } = await import('../scripts/rehearse-restore');
  const { newRevision } = await import('../lib/allocation-dual-write');
  const saved = validateLedger({ trips: [{ ...trip, expenses: [expense, { ...expense, id: 'second' }],
    payments: [{ id: 'payment', from: 'a', to: 'b', amount: 100, date: '2026-12-18' }] }] }).trips[0];
  const { input, output } = setup(t, [[saved.id, 6, JSON.stringify(saved)]]);
  const db = new DatabaseSync(input);
  db.exec(readFileSync(new URL('../drizzle/0023_allocation_revision_events.sql', import.meta.url), 'utf8'));
  const original = await newRevision(saved.expenses[0], saved, 1, {
    calculationCommit: metadata.calculationCommit, actorId: 'original', recordedAt: metadata.asOf, sourceTripRevision: 5,
  });
  db.prepare('INSERT INTO allocation_revision_events VALUES (?,?,?,?,?)').run(saved.id, original.expenseId, 1, original.sha256, original.content);
  await captureReconciliationBaseline(input, output, metadata);
  const before = readFileSync(input);
  const run = () => rehearseRestore(input, output, 'test-runner', metadata.calculationCommit);
  const report = await run();
  assert.equal(report.match, true);
  assert.equal(report.retained, 1);
  assert.equal(report.reconstructed, 1);
  assert.equal(report.verifiedPayments, 1);
  assert.deepEqual(readFileSync(input), before);
  await assert.rejects(rehearseRestore(input, output, 'test-runner', 'b'.repeat(40)), /build mismatch/);
  db.prepare('INSERT INTO allocation_revision_events VALUES (?,?,2,NULL,NULL)').run(saved.id, original.expenseId);
  db.close();
  await assert.rejects(run(), /removal history/);
});

test('restore rehearsal rejects incomplete allocation guards even with unchanged financial results', async t => {
  const { rehearseRestore } = await import('../scripts/rehearse-restore');
  for (const [title, damage] of [
    ['revision order', 'DROP TRIGGER allocation_revision_in_order'],
    ['immutability on update', `DROP TRIGGER allocation_revision_immutable_update;
      CREATE TRIGGER allocation_revision_immutable_update BEFORE UPDATE ON allocation_revision_events BEGIN SELECT 1; END`],
    ['immutability on delete', 'DROP TRIGGER allocation_revision_immutable_delete'],
    ['latest revision', `DROP VIEW latest_allocation_revision;
      CREATE VIEW latest_allocation_revision AS SELECT * FROM allocation_revision_events WHERE revision=1`],
  ]) {
    await t.test(title, async t => {
      const { input, output } = setup(t, [['trip', 6, JSON.stringify({ ...trip, expenses: [expense] })]]);
      const db = new DatabaseSync(input);
      try {
        db.exec(readFileSync(new URL('../drizzle/0023_allocation_revision_events.sql', import.meta.url), 'utf8'));
        db.exec(damage);
      } finally { db.close(); }
      await captureReconciliationBaseline(input, output, metadata);
      const before = readFileSync(input);
      await assert.rejects(rehearseRestore(input, output, 'test-runner', metadata.calculationCommit),
        /Restore failed allocation storage checks/);
      assert.deepEqual(readFileSync(input), before);
    });
  }
});

test('post-cutover restore evidence uses the paid historical vector after a late join', async t => {
  const { rehearseRestore } = await import('../scripts/rehearse-restore');
  const { newRevision } = await import('../lib/allocation-dual-write');
  const { balances, expenseShares, validateLedger: validate } = await import('../lib/model');
  const [original] = validate({ trips: [{ ...trip, members: [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }],
    expenses: [{ ...expense, id: 'e1', percentages: undefined, items: [{ id: 'line', name: 'Dinner', amount: 1001, members: ['a', 'b'] }] }],
  }] }).trips;
  const split = expenseShares(original.expenses[0], original.members, original.currency);
  const joined = { ...original, allocationAuthority: 1, members: [...original.members, { id: 'c', name: 'Carol' }],
    payments: [{ id: 'settled', date: expense.date, from: 'a', to: 'b', amount: split[0] }] };
  assert.notDeepEqual(balances({ ...joined, allocationAuthority: 1 }), [0, 0, 0]);
  const { input, output } = setup(t, [[joined.id, 6, JSON.stringify(joined)]]);
  const record = await newRevision(original.expenses[0], original, 1, {
    actorId: 'original', calculationCommit: metadata.calculationCommit, recordedAt: metadata.asOf, sourceTripRevision: 5,
  });
  const database = new DatabaseSync(input);
  try {
    database.exec(readFileSync(new URL('../drizzle/0023_allocation_revision_events.sql', import.meta.url), 'utf8'));
    database.prepare('INSERT INTO allocation_revision_events VALUES (?,?,?,?,?)').run(joined.id, record.expenseId, 1, record.sha256, record.content);
  } finally { database.close(); }
  const originalBytes = readFileSync(input);
  await captureReconciliationBaseline(input, output, metadata);
  const captured = JSON.parse(readFileSync(output, 'utf8').split('\n')[1]);
  assert.deepEqual(captured.entries[0].current.shares.map((share: { amount: number }) => share.amount), [...split, 0]);
  const result = await rehearseRestore(input, output, 'test-runner', metadata.calculationCommit);
  assert.equal(result.match, true);
  assert.equal(result.retained, 1);
  assert.equal(result.reconstructed, 0);
  assert.deepEqual(readFileSync(input), originalBytes);
});
