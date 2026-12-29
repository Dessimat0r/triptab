import { currencyAmountLimit } from './currency-policy';
import { reviewedFinancialFormat } from './financial-format';
import { FINANCIAL_COPY_COLUMN, decodeFinancialCopyCell, readFinancialCopyMetadata } from './financial-csv-copy';
import { RequestError } from './request-body';
import { parseWithIssueLimit } from './bounded-validation';
import {
  CURRENCIES,
  currencyQuantum,
  NATIVE_SETTLEMENT_RULE,
  expenseSchema,
  tripSchema,
  validateLedger,
  type Currency,
  type Expense,
  type Trip,
} from './model';

import { TRIPTAB_EXPORT_FILE_BYTES, TRIPTAB_IMPORT_PREVIEW_TRIPS } from './import-export-limits';
const newId = () => crypto.randomUUID();
const supported = (value: string): Currency => {
  const currency = value.trim().toUpperCase();
  if (!CURRENCIES.some((item) => item.code === currency))
    throw Error(`Unsupported currency: ${currency}`);
  return currency as Currency;
};
const hundredths = (value: string, currency?: Currency) => {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim()))
    throw Error(`Enter a positive amount with up to two decimals: ${value}`);
  const [whole, fraction = ''] = value.trim().split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(amount) || amount > currencyAmountLimit(currency))
    throw Error('An imported amount exceeds the expense limit.');
  return amount;
};

/** Bounded RFC 4180 parser, including escaped quotes and multiline fields. */
export function parseCsv(text: string): string[][] {
  // The downloadable report can contain item detail that is not sent in the
  // compact financial copy. Keep this preview limit separate from the POST limit.
  if (new TextEncoder().encode(text).byteLength > TRIPTAB_EXPORT_FILE_BYTES)
    throw Error('TripTab CSV files must be no larger than 8 MiB.');
  const rows: string[][] = [];
  let row: string[] = [],
    field = '',
    quoted = false,
    closed = false;
  const pushField = () => {
    if (row.length >= 100) throw Error('This CSV has too many rows or columns.');
    row.push(field);
  };
  const pushRow = () => {
    if (!row.some((value) => value.trim())) return;
    if (rows.length >= 2001) throw Error('This CSV has too many rows or columns.');
    rows.push(row);
  };
  text = text.replace(/^\uFEFF/, '');
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (quoted) {
      if (character === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          quoted = false;
          closed = true;
        }
      } else field += character;
      continue;
    }
    if (character === '"') {
      if (field || closed) throw Error('A CSV quote is out of place.');
      quoted = true;
      continue;
    }
    if (character === ',' || character === '\n' || character === '\r') {
      pushField();
      field = '';
      closed = false;
      if (character !== ',') {
        pushRow();
        row = [];
        if (character === '\r' && text[index + 1] === '\n') index++;
      }
      continue;
    }
    if (closed && character !== ' ' && character !== '\t')
      throw Error('Unexpected text after a CSV quote.');
    if (!closed) field += character;
  }
  if (quoted) throw Error('A CSV quoted field is unfinished.');
  pushField();
  pushRow();
  return rows;
}

function exactExpense(
  title: string,
  date: string,
  currency: Currency,
  payer: string,
  amount: number,
  allocations: Record<string, number>,
): Expense {
  if (
    Object.values(allocations).some(
      (value) => !Number.isSafeInteger(value) || value < 0,
    ) ||
    Object.values(allocations).reduce((sum, value) => sum + value, 0) !== amount
  )
    throw Error('Participant shares do not add up to the expense total.');
  const selected = Object.keys(allocations).filter((id) => allocations[id] > 0);
  return expenseSchema.parse({
    id: newId(),
    title,
    date,
    currency,
    payer,
    source: 'manual',
    adjustmentAllocation: currencyQuantum(currency) > 1 ? NATIVE_SETTLEMENT_RULE : 'receipt-total',
    tax: 0,
    tip: 0,
    discount: 0,
    items: [
      {
        id: newId(),
        name: title,
        amount,
        members: selected,
        units: {
          total: amount / 100,
          allocations: Object.fromEntries(
            selected.map((id) => [id, allocations[id] / 100]),
          ),
        },
      },
    ],
  });
}

export type ImportPreview = { trips: Trip[]; notes: string[]; confirmCsvTravellers?: boolean };
export type SharedByChoice = 'one' | 'separate' | `existing:${string}`;
export type SharedBySplitAliases = Partial<Record<number, Partial<Record<number, string>>>>;
export type CsvParticipantCell = {
  row: number;
  input: string;
  canSplit: boolean;
  canKeep: boolean;
  existingTravellers: readonly string[];
  splitAliases: readonly { index: number; input: string; options: readonly string[] }[];
};
const splitNames = (input: string, delimiter: RegExp) => input.split(delimiter).map(name => name.trim()).filter(Boolean);
export class CsvParticipantMappingRequired extends Error {
  constructor(readonly cells: CsvParticipantCell[]) {
    super('Choose how to read each ambiguous or unfamiliar Shared by cell.');
    this.name = 'CsvParticipantMappingRequired';
  }
}
/** Imports are new holidays. No source account, payment destination or photo is adopted. */
export function previewImport(text: string, filename: string,
  sharedByChoices: Partial<Record<number, SharedByChoice>> = {},
  sharedBySplitAliases: SharedBySplitAliases = {}): ImportPreview {
  const json = filename.toLowerCase().endsWith('.json') || text.trimStart().startsWith('{');
  if (json) {
    if (new TextEncoder().encode(text).byteLength > TRIPTAB_EXPORT_FILE_BYTES)
      throw Error('TripTab JSON files must be no larger than 8 MiB.');
    const document = JSON.parse(text);
    if (
      document.schemaVersion !== 1 ||
      document.amountScale !== 100 ||
      !Array.isArray(document.data?.trips)
    )
      throw Error('Choose a TripTab JSON export with schema version 1.');
    if (!document.data.trips.length || document.data.trips.length > TRIPTAB_IMPORT_PREVIEW_TRIPS)
      throw Error('Choose an export containing 1–200 holidays or bills.');
    const trips = document.data.trips.map((value: unknown) => {
      const trip = tripSchema.parse(value);
      trip.id = newId();
      delete trip.ownerId;
      delete trip.billPhotoId; // A financial-only import must not reference another trip's private image.
      trip.members = trip.members.map(
        ({ id, name, weight, joinedOn, leftOn, retired }) => ({
          id,
          name,
          weight,
          joinedOn,
          leftOn,
          retired,
        }),
      );
      trip.drafts = [];
      trip.expenses = trip.expenses.map((entry) => {
        const copy = structuredClone(entry);
        for (const key of [
          'receiptId',
          'receiptScan',
          'conversation',
          'memory',
          'sourceDraftId',
          'languageViewId',
          'fieldSources',
        ] as const)
          delete copy[key];
        copy.items = copy.items.map((item) => {
          const copy = { ...item };
          delete copy.fieldSources;
          delete copy.scanSource;
          return copy;
        });
        return copy;
      });
      // The preview is a list to choose from, not an entire ledger to
      // restore. Apply financial invariants per trip; the server still
      // enforces the destination account’s open-list limits at import.
      return validateLedger({ trips: [trip] }, { preserveCalculationRules: true, allowReviewedAllocation: reviewedFinancialFormat }).trips[0];
    });
    return {
      trips,
      notes: [
        'Financial entries, item splits and saved rounding rules are copied. Photos, pending drafts, chats, history, account links, payment details, saved offer rules and language preferences are excluded.',
      ],
    };
  }
  const rows = parseCsv(text);
  if (rows.length < 2) throw Error('The CSV has no expenses.');
  const copyColumns = rows[0].flatMap((cell, index) =>
    /^triptab_copy_/i.test(cell.trim()) ? [index] : []);
  const v2 = copyColumns.length > 0;
  const copyIndex = copyColumns[0] ?? -1;
  if (v2 && (copyColumns.length !== 1 || rows[0][copyIndex] !== FINANCIAL_COPY_COLUMN))
    throw Error('Unknown or duplicate TripTab copy columns. Export the original trip again.');
  const headers = rows[0].map((value) => v2 ? decodeFinancialCopyCell(value) : value.trim()),
    normalized = headers.map((value) =>
      value.toLowerCase().replace(/[ _-]/g, ''),
    );
  const raw = (row: string[], ...names: string[]) => {
    const index = normalized.findIndex((header) => names.includes(header));
    return index < 0 ? '' : row[index] || '';
  };
  const get = (row: string[], ...names: string[]) => raw(row, ...names).trim();
  const names: string[] = [],
    members = new Map<string, string>();
  const member = (name: string) => {
    name = name.trim();
    if (!name) throw Error('A traveller name is missing.');
    if (!members.has(name)) {
      if (names.length >= 50) throw Error('Import no more than 50 travellers.');
      names.push(name);
      members.set(name, newId());
    }
    return members.get(name)!;
  };
  const triptab = normalized.includes('recordtype');
  const shareColumns = headers.flatMap((header, index) =>
    header.endsWith('_cost_share_hundredths')
      ? [{ name: header.slice(0, -'_cost_share_hundredths'.length), index }]
      : [],
  );
  if (v2 && !triptab) throw Error('TripTab copy data requires a financial CSV.');
  const wide = !triptab && !normalized.includes('paidby');
  const sharedNamesByRow = new Map<number, string[]>();
  if (!triptab && !wide) {
    const knownPayers = new Set(rows.slice(1).map(row => get(row, 'paidby')).filter(Boolean));
    if (knownPayers.size > 50) throw Error('Import no more than 50 travellers.');
    const existingTravellers = [...knownPayers];
    const payerNamesByCase = new Map<string, string[]>();
    for (const name of existingTravellers) {
      const lower = name.toLowerCase();
      payerNamesByCase.set(lower, [...(payerNamesByCase.get(lower) ?? []), name]);
    }
    const aliasOptions = (name: string) => knownPayers.has(name) ? [] : payerNamesByCase.get(name.toLowerCase()) ?? [];
    const unresolved: CsvParticipantCell[] = [];
    rows.slice(1).forEach((row, index) => {
      const input = get(row, 'sharedby', 'participants');
      const number = index + 2;
      const names = splitNames(input, /[;,|]/);
      if (!input || !names.length) return;
      if (!/[;,|]/.test(input) && knownPayers.has(input)) {
        sharedNamesByRow.set(number, [input]);
        return;
      }
      const canSplit = names.length > 1;
      const canKeep = !aliasOptions(input).length;
      const splitAliases = names.flatMap((name, index) => {
        const options = aliasOptions(name);
        return options.length ? [{ index, input: name, options }] : [];
      });
      const splitChoices = sharedBySplitAliases[number];
      const splitValid = canSplit && splitAliases.every(({ index, options }) => {
        const mapped = splitChoices?.[index];
        return mapped !== undefined && options.includes(mapped);
      });
      const choice = sharedByChoices[number];
      const existing = choice?.startsWith('existing:') ? choice.slice('existing:'.length) : undefined;
      if (choice === 'one' && canKeep) sharedNamesByRow.set(number, [input]);
      else if (choice === 'separate' && splitValid) {
        const selected = [...names];
        for (const { index } of splitAliases) {
          const mapped = splitChoices?.[index];
          if (mapped !== undefined) selected[index] = mapped;
        }
        sharedNamesByRow.set(number, selected);
      } else if (existing !== undefined && knownPayers.has(existing)) sharedNamesByRow.set(number, [existing]);
      else unresolved.push({ row: number, input, canSplit, canKeep, existingTravellers, splitAliases });
    });
    if (unresolved.length) throw new CsvParticipantMappingRequired(unresolved);
  }
  const known = new Set([
    'date',
    'description',
    'title',
    'category',
    'cost',
    'amount',
    'currency',
    'notes',
    'note',
  ]);
  const participantColumns = wide
    ? headers.flatMap((name, index) =>
        !known.has(normalized[index]) ? [{ name, index }] : [],
      )
    : [];
  if (wide && !participantColumns.length)
    throw Error(
      'CSV needs Paid by and Shared by columns, or Splitwise participant balance columns.',
    );
  if (!v2) {
    for (const column of [...shareColumns, ...participantColumns]) member(column.name);
  }
  // The source IDs are trip-local. The import route still creates a new
  // trip and only links the explicitly selected traveller to the caller.
  let copyMembers: Trip['members'] | undefined;
  let currency: Currency | undefined;
  let tripKind: 'bill' | 'holiday' | undefined;
  const expenses: Expense[] = [],
    payments: Trip['payments'] = [];
  for (let index = 1; index < rows.length; index++) {
    const row = v2 ? rows[index].map(decodeFinancialCopyCell) : rows[index];
    if (row.length !== headers.length)
      throw Error(`CSV row ${index + 1} has a different number of columns.`);
    const date = get(row, 'transactiondatelocal', 'date'),
      title = v2 ? raw(row, 'description', 'title') : get(row, 'description', 'title');
    if (!v2 && !date && /^(total balance|total costs|total)$/i.test(title || row[0]))
      continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date))
      throw Error(`Row ${index + 1}: dates must use YYYY-MM-DD.`);
    const time = triptab ? get(row, 'transactiontimelocal') : '';
    const timezone = triptab ? get(row, 'transactiontimezone') : '';
    const timing = { ...(time ? { time } : {}), ...(timezone ? { timezone } : {}) };
    const kind = triptab ? get(row, 'kind') : '';
    if (kind) {
      if (kind !== 'bill' && kind !== 'holiday') throw Error(`Row ${index + 1}: unknown trip kind.`);
      if (tripKind && tripKind !== kind) throw Error('Choose a CSV for one holiday or bill.');
      tripKind = kind;
    }
    const code = supported(get(row, 'settlementcurrency', 'currency') || 'GBP');
    if (currency && currency !== code)
      throw Error(
        'CSV imports need one settlement currency. Use a TripTab JSON export to preserve multiple receipt currencies.',
      );
    currency = code;
    const quantum = currencyQuantum(code);
    const requireRecordableAmount = (value: number, label: string) => {
      if (!Number.isSafeInteger(value))
        throw Error(`Row ${index + 1}: ${label} is not a valid amount.`);
      if (Math.abs(value) > currencyAmountLimit(code)) throw Error(`Row ${index + 1}: ${label} exceeds the currency limits.`);
      if (value % quantum)
        throw Error(`Row ${index + 1}: ${label} must use whole ${code} units.`);
      return value;
    };
    const settlementAmount = () => {
      const input = get(row, 'settlementamounthundredths');
      if (!/^\d+$/.test(input)) throw Error(`Row ${index + 1}: enter the settlement amount in integer hundredths.`);
      return Number(input);
    };
    const recordType = get(row, 'recordtype');
    if (v2 && recordType === 'expense' && get(row, 'calculationerror'))
      throw Error(`Row ${index + 1} needs review in the source holiday before importing.`);
    const copy = v2 ? readFinancialCopyMetadata(row[copyIndex], index + 1) : undefined;
    if (copy) {
      if (copy.type !== recordType || (index === 1 ? !copy.members : !!copy.members))
        throw Error(`Row ${index + 1}: TripTab copy type or traveller data does not match.`);
      if (copy.members) {
        if (new Set(copy.members.map(({id}) => id)).size !== copy.members.length
          || shareColumns.length !== copy.members.length
          || shareColumns.some((column, i) => column.name !== copy.members![i].name))
          throw Error('TripTab copy traveller columns do not match its roster.');
        copyMembers = copy.members;
      }
    }
    const copyTraveller = (id: string, shownName: string) => {
      if (!copyMembers?.some(person => person.id === id && person.name === shownName))
        throw Error(`Row ${index + 1}: TripTab copy traveller does not match the displayed name.`);
      return id;
    };
    if (triptab && recordType === 'payment') {
      payments.push({
        id: newId(),
        date,
        ...timing,
        from: copy?.type === 'payment' ? copyTraveller(copy.from, raw(row, 'from')) : member(get(row, 'from')),
        to: copy?.type === 'payment' ? copyTraveller(copy.to, raw(row, 'to')) : member(get(row, 'to')),
        amount: requireRecordableAmount(settlementAmount(), 'the payment amount'),
        method: (v2 ? raw(row, 'paymentmethod') : get(row, 'paymentmethod')) || undefined,
        note: (v2 ? raw(row, 'note') : get(row, 'note')) || undefined,
      });
      continue;
    }
    if (triptab && get(row, 'recordtype') !== 'expense')
      throw Error(`Row ${index + 1}: unknown record type.`);
    if (triptab && get(row, 'calculationerror'))
      throw Error(
        `Row ${index + 1} needs review in the source holiday before importing.`,
      );
    let parsedAmount: number;
    try { parsedAmount = triptab ? settlementAmount() : hundredths(get(row, 'cost', 'amount'), code); }
    catch (error) {
      if (triptab || !(error instanceof Error)) throw error;
      throw Error(`Row ${index + 1}: ${error.message}`);
    }
    const amount = requireRecordableAmount(parsedAmount, 'the expense amount');
    let payer: string,
      allocations: Record<string, number> = {};
    if (copy?.type === 'expense') {
      payer = copyTraveller(copy.payer, raw(row, 'paidby'));
      if (!copyMembers || copy.shares.length !== copyMembers.length || shareColumns.some((column, i) =>
        row[column.index] !== String(copy.shares[i]))) {
        throw Error(`Row ${index + 1}: TripTab copy shares do not match the displayed shares.`);
      }
      allocations = Object.fromEntries(copyMembers.map(({id}, i) => [id, copy.shares[i]]));
    } else if (triptab) {
      payer = member(get(row, 'paidby'));
      for (const column of shareColumns)
        allocations[member(column.name)] = Number(row[column.index]);
    } else if (wide) {
      const net = participantColumns.map((column) => {
        const value = row[column.index].trim();
        if (!/^-?\d+(?:\.\d{1,2})?$/.test(value))
          throw Error(`Row ${index + 1}: unsupported participant balance.`);
        return {
          id: member(column.name),
          value:
            (value.startsWith('-') ? -1 : 1) *
            hundredths(value.replace(/^-/, ''), code),
        };
      });
      const payers = net.filter((value) => value.value > 0);
      if (
        payers.length !== 1 ||
        net.reduce((sum, value) => sum + value.value, 0) !== 0
      )
        throw Error(
          `Row ${index + 1}: cannot infer a single payer. Use a CSV with Paid by and Shared by columns.`,
        );
      payer = payers[0].id;
      allocations = Object.fromEntries(
        net.map((value) => [
          value.id,
          value.id === payer ? amount - value.value : -value.value,
        ]),
      );
    } else {
      payer = member(get(row, 'paidby'));
      const shared = sharedNamesByRow.get(index + 1) ?? [];
      if (!shared.length)
        throw Error(
          `Row ${index + 1}: list Shared by travellers separated with semicolons.`,
        );
      const ids = [...new Set(shared.map(member))];
      const units = amount / quantum;
      allocations = Object.fromEntries(
        ids.map((id, index) => [
          id,
          (Math.floor(units / ids.length) +
            (index < units % ids.length ? 1 : 0)) * quantum,
        ]),
      );
    }
    for (const share of Object.values(allocations)) requireRecordableAmount(share, 'every traveller’s share');
    expenses.push({
      ...exactExpense(
        title || 'Imported expense',
        date,
        code,
        payer,
        amount,
        allocations,
      ), ...timing,
    });
  }
  const trip: Trip = {
    id: newId(),
    ...(tripKind ? { kind: tripKind } : {}),
    name: filename.replace(/\.[^.]+$/, '').slice(0, 90) || 'Imported holiday',
    currency: currency || 'GBP',
    members: copyMembers ?? names.map((name) => ({ id: members.get(name)!, name })),
    expenses,
    payments,
    drafts: [],
  };
  return {
    trips: validateLedger({ trips: [trip] }, { preserveCalculationRules: true, allowReviewedAllocation: reviewedFinancialFormat })
      .trips,
    confirmCsvTravellers: true,
    notes: [
      v2
        ? 'This TripTab copy preserves traveller identities, settlement amounts and exact shares as one line per expense. Use JSON for item detail and original receipt currencies.'
        : triptab
          ? 'CSV restores settlement amounts and each traveller’s exact share as one line per expense. Use JSON to keep original item detail, traveller names and receipt currencies.'
          : 'CSV restores a single payer and exact cost shares per expense. Refunds, mixed currencies and ambiguous payers need conversion before importing.',
    ],
  };
}

export function prepareImportedTrip(value: unknown, memberId: string): Trip {
  const trip = parseWithIssueLimit(tripSchema, value);
  if (!trip.members.some((member) => member.id === memberId && !member.retired))
    throw new RequestError('Choose your traveller in the imported holiday.');
  delete trip.ownerId;
  trip.members = trip.members.map(
    ({ id, name, weight, joinedOn, leftOn, retired }) => ({
      id,
      name,
      weight,
      joinedOn,
      leftOn,
      retired,
    }),
  );
  trip.drafts = [];
  if (
    trip.billPhotoId ||
    trip.expenses.some(
      (entry) =>
        entry.receiptId ||
        entry.receiptScan ||
        entry.conversation?.length ||
        entry.memory,
    )
  )
    throw new RequestError('Import a financial copy without receipt images or chats.');
  return validateLedger({ trips: [trip] }, { preserveCalculationRules: true, allowReviewedAllocation: reviewedFinancialFormat })
    .trips[0];
}
