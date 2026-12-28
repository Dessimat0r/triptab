import { z } from 'zod';
import type { $ZodRawIssue, $ZodType, ParseContextInternal, ParsePayload } from 'zod/v4/core';

const ISSUE_LIMIT = 5;

/** Check length before traversing an array; do not parse excess elements. */
export function boundedArray<T extends z.ZodType>(element: T, max: number, min = 0) {
  return z.custom<z.input<T>[]>((value) => !Array.isArray(value) || value.length <= max, {
    message: `Array must contain at most ${max} element(s)`,
    abort: true,
  }).pipe(z.array(element).min(min));
}

/** Guard records with an existing business limit before parsing their entries. */
export function boundedRecord<T extends z.ZodRecord>(schema: T, max: number, message: string) {
  return z.preprocess((value: z.input<T>, ctx) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    let entries = 0;
    for (const key in value) {
      // Zod strips __proto__ rather than materializing it.
      if (key !== '__proto__' && ++entries > max) {
        ctx.addIssue({ code: 'custom', message });
        return z.NEVER;
      }
    }
    return value;
  }, schema);
}

// Zod 4 has a separate issue array for each child. Limit each actual
// synchronous parse payload before aggregation and pass the remaining
// parent budget to child payloads. Speculative union branches inherit
// the same remaining budget independently; a valid alternative costs
// nothing. The exact child path is retained by Zod's normal aggregation.
//
// This adapter intentionally depends on the pinned parser's internal
// run contract (as the previous Zod 3 adapter did). It affects only calls
// carrying this private context, not ordinary safeParse or async callers.
const budgetContext = Symbol('triptab-validation-budget');
type Scope = { issues: $ZodRawIssue[]; limit: number };
type Budget = { stack: Scope[] };
type Context = ParseContextInternal & { [budgetContext]?: Budget };
const wrapped = new WeakSet<$ZodType>();

function wrapBudgetNode(node: $ZodType) {
  const run = node._zod.run;
  node._zod.run = (payload: ParsePayload, ctx: Context) => {
    const budget = ctx[budgetContext];
    if (!budget) return run(payload, ctx);
    const parent = budget.stack.at(-1);
    if (parent?.issues === payload.issues) return run(payload, ctx);
    const issues = payload.issues;
    const limit = parent ? parent.limit - parent.issues.length : ISSUE_LIMIT;
    const stop = {};
    const previous = Object.getOwnPropertyDescriptor(issues, 'push');
    Object.defineProperty(issues, 'push', {
      configurable: true,
      value: (...added: $ZodRawIssue[]) => {
        const size = Array.prototype.push.apply(issues, added.slice(0, Math.max(0, limit - issues.length)));
        if (size >= limit) throw stop;
        return size;
      },
    });
    budget.stack.push({ issues, limit });
    try {
      return run(payload, ctx);
    } catch (error) {
      if (error !== stop) throw error;
      payload.aborted = true;
      return payload;
    } finally {
      budget.stack.pop();
      if (previous) Object.defineProperty(issues, 'push', previous);
      else Reflect.deleteProperty(issues, 'push');
    }
  };
  wrapped.add(node);
}

function installBudget(root: $ZodType) {
  if (wrapped.has(root)) return;
  // Collect the entire graph first. No input is visited, and a refused
  // graph cannot leave a partly installed budget on the next request.
  const seen = new WeakSet<object>(), pending: $ZodType[] = [];
  function visit(value: unknown) {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if ('_zod' in value && typeof (value as $ZodType)._zod?.run === 'function') {
      const node = value as $ZodType;
      if (wrapped.has(node)) return;
      // A lazy getter can construct a fresh unwrapped graph at parse time;
      // an intersection can reconcile issues that may have been truncated.
      // Neither is used by the audited request/store schemas. Fail closed
      // if a future caller adds one until its budget contract is specified.
      if (node._zod.def.type === 'lazy' || node._zod.def.type === 'intersection')
        throw new Error('Unsupported schema in bounded validation');
      pending.push(node);
      visit(node._zod.def);
    } else if (Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
      for (const child of Object.values(value)) visit(child);
    }
  }
  visit(root);
  for (const node of pending) wrapBudgetNode(node);
}

export function parseWithIssueLimit<T extends z.ZodType>(schema: T, data: unknown): z.output<T> {
  installBudget(schema);
  const context = { jitless: true, [budgetContext]: { stack: [] as Scope[] } };
  return schema.parse(data, context);
}

/** Keep invalid persisted data out of HTTP request-validation responses. */
export function decodeStoredRecord<T extends z.ZodType>(schema: T, data: string): z.output<T> {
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
    case 'invalid_value':
    case 'invalid_key':
      return 'Choose a supported value.';
    default:
      return issue.message.slice(0, 160) || 'Check this value.';
  }
}

export function validationIssues(error: z.ZodError, fields: ReadonlySet<string>) {
  return error.issues.slice(0, ISSUE_LIMIT).map(issue => ({
    path: issue.path.slice(0, 12).map(part => typeof part === 'number' ? String(part + 1) : typeof part === 'string' && fields.has(part) ? part : 'entry').join(' → ') || 'Entry',
    message: validationIssueMessage(issue),
  }));
}
