import { z } from 'zod';

const ISSUE_LIMIT = 5;

/** Zod 3 checks .max() but still visits every element. Abort that subtree first. */
export function boundedArray<T extends z.ZodTypeAny>(element: T, max: number, min = 0) {
  return z.custom<z.input<T>[]>((value) => !Array.isArray(value) || value.length <= max, {
    message: `Array must contain at most ${max} element(s)`,
    fatal: true,
  }).pipe(z.array(element).min(min));
}

/** Guard records with an existing business limit before parsing their entries. */
export function boundedRecord<T extends z.ZodRecord<z.KeySchema, z.ZodTypeAny>>(schema: T, max: number, message: string) {
  return z.custom<z.input<T>>(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return true;
    let entries = 0;
    for (const key in value) {
      // Zod 3 discards __proto__ when materializing a record.
      if (key !== '__proto__' && ++entries > max) return false;
    }
    return true;
  }, { message, fatal: true }).pipe(schema);
}

/**
 * Adapt Zod 3's synchronous parse context so confirmed issues stop validation
 * at the response budget, even for records without an existing key limit.
 * Speculative union issues stay in Zod's branch-local contexts; a valid
 * alternative never spends the root budget. Collection-bearing alternatives
 * therefore need their own bounds and regression coverage.
 */
export function parseWithIssueLimit<T extends z.ZodTypeAny>(schema: T, data: unknown): z.output<T> {
  const issues: z.ZodIssue[] = [];
  issues.push = (...added) => {
    const size = Array.prototype.push.apply(issues, added.slice(0, ISSUE_LIMIT - issues.length));
    if (size >= ISSUE_LIMIT) throw new z.ZodError(issues.slice());
    return size;
  };
  const path: (string | number)[] = [];
  const parent: z.ParseContext = {
    common: { issues, async: false },
    data,
    parsedType: z.getParsedType(data),
    schemaErrorMap: schema._def.errorMap,
    path,
    parent: null,
  };
  const result = schema._parseSync({ data, path, parent });
  if (!z.isValid(result)) throw new z.ZodError(issues.slice());
  return result.value;
}

/** Keep invalid persisted data out of HTTP request-validation responses. */
export function decodeStoredRecord<T extends z.ZodTypeAny>(schema: T, data: string): z.output<T> {
  try {
    return parseWithIssueLimit(schema, JSON.parse(data));
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof z.ZodError)) throw error;
    throw new Error('Stored record could not be read');
  }
}

export function validationIssueMessage(issue: z.ZodIssue) {
  switch (issue.code) {
    case 'unrecognized_keys':
      return 'Remove unsupported fields.';
    case 'invalid_union':
    case 'invalid_enum_value':
    case 'invalid_literal':
    case 'invalid_union_discriminator':
      return 'Choose a supported value.';
    default:
      return issue.message.slice(0, 160) || 'Check this value.';
  }
}

export function validationIssues(error: z.ZodError, fields: ReadonlySet<string>) {
  return error.issues.slice(0, ISSUE_LIMIT).map(issue => ({
    path: issue.path.slice(0, 12).map(part => typeof part === 'number' ? String(part + 1) : fields.has(part) ? part : 'entry').join(' → ') || 'Entry',
    message: validationIssueMessage(issue),
  }));
}
