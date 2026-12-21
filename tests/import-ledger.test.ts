import assert from 'node:assert/strict';
import test from 'node:test';
import { CsvParticipantMappingRequired, parseCsv, previewImport } from '../lib/import-ledger';
import { expenseShares, balances, type Trip } from '../lib/model';
import { requireImportRequestFits, TRIPTAB_EXPORT_FILE_BYTES, TRIPTAB_IMPORT_REQUEST_BYTES } from '../lib/import-export-limits';

test('JSON account export previews more than 50 bills, one selected trip at a time', () => {
  const entries = Array.from({ length: 51 }, (_, index) => ({
    id: `bill-${index}`, kind: 'bill', name: `Bill ${index}`, currency: 'GBP',
    members: [{ id: 'alice', name: 'Alice' }], expenses: [], payments: [], drafts: [],
  }));
  const document = JSON.stringify({
    schemaVersion: 1, amountScale: 100, data: { trips: entries },
    // Account export metadata is not imported. It can make the file larger
    // than a single-trip request without making the selected bill too large.
    languagePreferences: 'x'.repeat(TRIPTAB_IMPORT_REQUEST_BYTES),
  });
  const preview = previewImport(document, 'triptab-account.json');
  assert.equal(preview.trips.length, 51);
  assert.equal(preview.trips[50]?.kind, 'bill');
  assert.equal(preview.trips[50]?.name, 'Bill 50');
  requireImportRequestFits(JSON.stringify({ accountId: 'demo', trip: preview.trips[50], memberId: 'alice' }));
  assert.match(preview.notes[0], /saved offer rules and language preferences are excluded/);
});

test('CSV and JSON previews use the export limit without relaxing upload limits', () => {
  assert.throws(() => previewImport('x'.repeat(TRIPTAB_EXPORT_FILE_BYTES + 1), 'trips.csv'), /CSV.*8 MiB/);
  assert.throws(() => previewImport(' '.repeat(TRIPTAB_EXPORT_FILE_BYTES + 1), 'trips.json'), /JSON.*8 MiB/);
  assert.throws(() => requireImportRequestFits('£'.repeat(TRIPTAB_IMPORT_REQUEST_BYTES / 2 + 1)), /selected trip is too large/);
});

test('TripTab CSV preserves bill kind and local timing on both expense and transfer', () => {
  const header = 'record_type,title,transaction_date_local,transaction_time_local,transaction_timezone,settlement_currency,settlement_amount_hundredths,paid_by,from,to,Alice_cost_share_hundredths,Bob_cost_share_hundredths,kind';
  const expense = 'expense,Dinner,2026-12-01,20:30,Europe/Paris,GBP,1001,Alice,,,501,500,bill';
  const payment = 'payment,,2026-12-02,09:00,Europe/London,GBP,500,,Bob,Alice,,,bill';
  const input = [header, expense, payment].join('\n');
  const trip = previewImport(input, 'bills.csv').trips[0];
  assert.equal(trip.kind, 'bill');
  assert.equal(trip.expenses[0].time, '20:30');
  assert.equal(trip.expenses[0].timezone, 'Europe/Paris');
  assert.deepEqual(expenseShares(trip.expenses[0], trip.members, 'GBP'), [501, 500]);
  assert.equal(trip.payments[0].time, '09:00');
  assert.equal(trip.payments[0].timezone, 'Europe/London');
  assert.equal(trip.payments[0].amount, 500);
  assert.throws(() => previewImport(input.replace(/bill$/, 'holiday'), 'bills.csv'), /one holiday or bill/);
});
test('CSV parser keeps commas, doubled quotes and multiline fields and rejects malformed records', () => {
  assert.deepEqual(
    parseCsv('Title,Note\r\n"Dinner, Prague","Bob said ""hello""\nthen paid"'),
    [
      ['Title', 'Note'],
      ['Dinner, Prague', 'Bob said "hello"\nthen paid'],
    ],
  );
  assert.throws(() => parseCsv('a,b\n"unfinished'), /unfinished/);
});
test('basic CSV and Splitwise net columns preserve exact shares without inventing a payer', () => {
  const a = previewImport(
    'Date,Description,Amount,Currency,Paid by,Shared by\n2026-10-10,Dinner,10.01,GBP,Alice,Alice;Bob',
    'trip.csv',
    { 2: 'separate' },
  ).trips[0];
  assert.deepEqual(
    expenseShares(a.expenses[0], a.members, a.currency),
    [501, 500],
  );
  const b = previewImport(
    'Date,Description,Category,Cost,Currency,Alice,Bob\n2026-10-10,Dinner,Food,10.01,GBP,5.00,-5.00',
    'splitwise.csv',
  ).trips[0];
  assert.deepEqual(
    expenseShares(b.expenses[0], b.members, b.currency),
    [501, 500],
  );
  assert.throws(
    () =>
      previewImport(
        'Date,Description,Cost,Currency,Alice,Bob\n2026-10-10,Dinner,10.01,GBP,0.00,0.00',
        'x.csv',
      ),
    /single payer/,
  );
});
test('JSON financial copy keeps saved rounding and item translations while dropping account links and photos', () => {
  const trip: Trip = {
    id: 'old',
    ownerId: 'old-owner',
    name: 'Trip',
    currency: 'GBP',
    members: [
      {
        id: 'a',
        name: 'Alice',
        userId: 'old-owner',
        email: 'alice@example.test',
        payTo: { paypal: 'alice' },
      },
      { id: 'b', name: 'Bob' },
    ],
    expenses: [
      {
        id: 'food',
        title: 'Food',
        date: '2026-10-10',
        time: '20:30',
        timezone: 'Europe/London',
        currency: 'GBP',
        payer: 'a',
        receiptId: 'old-photo',
        adjustmentAllocation: 'receipt-total',
        items: [
          {
            id: 'line',
            name: 'Tostada',
            nameLanguage: 'es',
            translations: {
              en: {
                text: 'Toast',
                sourceText: 'Tostada',
                pairedText: 'Tostada',
                sourceLanguage: 'es',
                provenance: 'user',
              },
            },
            amount: 1001,
            members: ['a', 'b'],
          },
        ],
        tax: 0,
        tip: 0,
        discount: 0,
      },
    ],
    drafts: [],
    payments: [],
  };
  const copy = previewImport(
    JSON.stringify({
      schemaVersion: 1,
      amountScale: 100,
      data: { trips: [trip] },
    }),
    'trip.json',
  ).trips[0];
  assert.notEqual(copy.id, trip.id);
  assert.equal(copy.members[0].userId, undefined);
  assert.equal(copy.expenses[0].receiptId, undefined);
  assert.equal(copy.members[0].payTo, undefined);
  assert.deepEqual(balances(copy), balances(trip));
  assert.deepEqual(
    copy.expenses[0].items[0].translations,
    trip.expenses[0].items[0].translations,
  );
});

test('TripTab JSON preserves bill kind and applies bill validation on import', () => {
  const bill: Trip = { id: 'bill', kind: 'bill', name: 'Dinner', currency: 'GBP', billPhotoId: 'private-bill-image', members: [{ id: 'a', name: 'Alice' }, { id: 'b', name: 'Bob' }], expenses: [], drafts: [], payments: [] };
  const input = (trip: Trip) => JSON.stringify({ schemaVersion: 1, amountScale: 100, data: { trips: [trip] } });
  const copy = previewImport(input(bill), 'bill.json').trips[0];
  assert.equal(copy.kind, 'bill');
  assert.equal(copy.name, bill.name);
  assert.equal(copy.currency, bill.currency);
  assert.equal(copy.billPhotoId, undefined, 'a copied bill must not adopt a source account\'s private image');
  assert.deepEqual(copy.members.map(member => member.name), ['Alice', 'Bob']);
  for (const extra of [{ startDate: '2026-10-10' }, { budget: 100 }, { members: [{ id: 'a', name: 'Alice', weight: 2 }] }]) {
    assert.throws(() => previewImport(input({ ...bill, ...extra }), 'bill.json'), /Bills don’t/);
  }
  const csv = previewImport('Date,Description,Amount,Currency,Paid by,Shared by\n2026-10-10,Dinner,10.00,GBP,Alice,Alice;Bob', 'bill.csv', { 2: 'separate' }).trips[0];
  assert.equal(csv.kind ?? 'holiday', 'holiday');
});

test('whole-unit CSV imports split in native units and reject unrecordable amounts by row', () => {
  const basic = 'Date,Description,Amount,Currency,Paid by,Shared by\n2026-10-10,Dinner,1000,JPY,Alice,Alice;Bob;Ceri';
  const trip = previewImport(basic, 'japan.csv', { 2: 'separate' }).trips[0];
  assert.equal(trip.expenses[0].adjustmentAllocation, 'native-settlement-v2');
  assert.deepEqual(expenseShares(trip.expenses[0], trip.members, trip.currency), [33400, 33300, 33300]);
  assert.throws(() => previewImport(basic.replace(',1000,JPY', ',1234.56,JPY'), 'japan.csv', { 2: 'separate' }), /Row 2: the expense amount must use whole JPY units/);
  assert.throws(() => previewImport(basic.replace(',1000,JPY', ',1234.567,JPY'), 'japan.csv', { 2: 'separate' }), /Row 2: Enter a positive amount/);
  const splitwise = 'Date,Description,Cost,Currency,Alice,Bob\n2026-10-10,Dinner,1000,JPY,500.50,-500.50';
  assert.throws(() => previewImport(splitwise, 'japan.csv'), /Row 2: every traveller’s share must use whole JPY units/);
  const native = 'record_type,title,transaction_date_local,settlement_currency,settlement_amount_hundredths,paid_by,from,to,Alice_cost_share_hundredths,Bob_cost_share_hundredths';
  const expense = 'expense,Dinner,2026-10-10,JPY,100000,Alice,,,50001,49999';
  const payment = 'payment,,2026-10-10,JPY,10001,,Alice,Bob,,';
  assert.throws(() => previewImport([native, expense].join('\n'), 'japan.csv'), /Row 2: every traveller’s share must use whole JPY units/);
  assert.throws(() => previewImport([native, payment].join('\n'), 'japan.csv'), /Row 2: the payment amount must use whole JPY units/);
});

test('ambiguous CSV names are never assigned without a row-level decision', () => {
  const csv = 'Date,Description,Amount,Currency,Paid by,Shared by\n2026-10-10,Dinner,10.01,GBP,Alice,"Alice,Bob"';
  assert.throws(() => previewImport(csv, 'split.csv'), (error) => error instanceof CsvParticipantMappingRequired
    && error.cells[0].row === 2 && error.cells[0].input === 'Alice,Bob');
  const split = previewImport(csv, 'split.csv', { 2: 'separate' });
  assert.equal(split.confirmCsvTravellers, true);
  assert.deepEqual(split.trips[0].members.map(member => member.name), ['Alice', 'Bob']);
  assert.deepEqual(expenseShares(split.trips[0].expenses[0], split.trips[0].members, 'GBP'), [501, 500]);
  const single = previewImport(csv, 'split.csv', { 2: 'one' });
  assert.deepEqual(single.trips[0].members.map(member => member.name), ['Alice', 'Alice,Bob']);
  assert.deepEqual(expenseShares(single.trips[0].expenses[0], single.trips[0].members, 'GBP'), [0, 1001]);
});

test('an unfamiliar single name needs an explicit literal choice', () => {
  const csv = 'Date,Description,Amount,Currency,Paid by,Shared by\n2026-10-10,Dinner,10.01,GBP,Alice,Ceri';
  for (const choices of [undefined, { 2: 'separate' }] as const) {
    assert.throws(() => previewImport(csv, 'split.csv', choices), (error) => error instanceof CsvParticipantMappingRequired
      && error.cells[0].row === 2 && error.cells[0].input === 'Ceri' && !error.cells[0].canSplit);
  }
  const preview = previewImport(csv, 'split.csv', { 2: 'one' });
  assert.equal(preview.confirmCsvTravellers, true);
  const [trip] = preview.trips;
  assert.deepEqual(trip.members.map(member => member.name), ['Alice', 'Ceri']);
  assert.deepEqual(expenseShares(trip.expenses[0], trip.members, 'GBP'), [0, 1001]);
});

test('CSV preview still bounds row and column counts', () => {
  assert.throws(() => parseCsv('x,'.repeat(100) + 'x'), /too many rows or columns/);
  assert.throws(() => parseCsv('row\n'.repeat(2002)), /too many rows or columns/);
});

test('delimiter choices remain explicit with known payers and a case alias can map to an existing traveller', () => {
  for (const delimiter of [';', '|', ',']) {
    const csv = [
      'Date,Description,Amount,Currency,Paid by,Shared by',
      `2026-10-10,Dinner,10.01,GBP,Alice,"Alice${delimiter}Bob"`,
      '2026-10-11,Tea,2.00,GBP,Bob,alice',
    ].join('\n');
    const unresolved = (row: number) => (error: unknown) => error instanceof CsvParticipantMappingRequired
      && error.cells.some(cell => cell.row === row);
    assert.throws(() => previewImport(csv, 'known.csv', { 3: 'existing:Alice' }), unresolved(2));
    assert.throws(() => previewImport(csv, 'known.csv', { 2: 'separate', 3: 'existing:Carol' }), unresolved(3));
    const [trip] = previewImport(csv, 'known.csv', { 2: 'separate', 3: 'existing:Alice' }).trips;
    assert.deepEqual(trip.members.map(member => member.name), ['Alice', 'Bob']);
    assert.deepEqual(expenseShares(trip.expenses[0], trip.members, 'GBP'), [501, 500]);
    assert.deepEqual(expenseShares(trip.expenses[1], trip.members, 'GBP'), [200, 0]);
  }
});

test('a case-conflicting alias cannot create a second traveller or sneak through a split', () => {
  const source = [
    'Date,Description,Amount,Currency,Paid by,Shared by',
    '2026-10-10,Dinner,10.01,GBP,Alice,alice;Bob',
    '2026-10-11,Tea,2.00,GBP,Bob,alice',
  ].join('\n');
  assert.throws(() => previewImport(source, 'aliases.csv', { 2: 'separate', 3: 'one' }), (error) =>
    error instanceof CsvParticipantMappingRequired
    && error.cells.length === 2 && error.cells[0].splitAliases[0].options[0] === 'Alice' && !error.cells[1].canKeep);
  assert.throws(() => previewImport(source, 'aliases.csv', { 2: 'separate', 3: 'existing:Alice' }, { 2: { 0: 'Bob' } }),
    CsvParticipantMappingRequired);
  const [trip] = previewImport(source, 'aliases.csv', { 2: 'separate', 3: 'existing:Alice' }, { 2: { 0: 'Alice' } }).trips;
  assert.deepEqual(trip.members.map(person => person.name), ['Alice', 'Bob']);
  assert.deepEqual(expenseShares(trip.expenses[0], trip.members, 'GBP'), [501, 500]);
});
