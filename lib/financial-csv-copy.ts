import { boundedArray } from './bounded-validation';
import { z } from 'zod';

export const FINANCIAL_COPY_COLUMN = 'triptab_copy_v2_json';

const id = z.string().min(1).max(100);
const name = z.string().min(1).max(50).refine(value => value === value.trim());
const roster = boundedArray(z.object({ id, name }).strict(), 50, 1);
const shares = boundedArray(z.number().int().safe().nonnegative(), 50, 1);
const common = { members: roster.optional() };
const metadata = z.discriminatedUnion('type', [
  z.object({ ...common, type: z.literal('expense'), payer: id, shares }).strict(),
  z.object({ ...common, type: z.literal('payment'), from: id, to: id }).strict(),
]);
export type FinancialCsvCopy = z.infer<typeof metadata>;

export function spreadsheetCell(text: string, reversible = false) {
  return (reversible && text.startsWith("'")) || /^[=+\-@]/.test(text.trimStart()) || /^[\t\r\n]/.test(text)
    ? "'" + text : text;
}

export function decodeFinancialCopyCell(text: string) {
  const literal = text.startsWith("'") ? text.slice(1) : text;
  return literal !== text && spreadsheetCell(literal, true) === text ? literal : text;
}

export function readFinancialCopyMetadata(raw: string, row: number) {
  try {
    return metadata.parse(JSON.parse(raw));
  } catch {
    throw Error(`Row ${row}: invalid TripTab copy data. Export the original trip again.`);
  }
}
