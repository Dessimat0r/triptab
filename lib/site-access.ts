import { env } from 'cloudflare:workers';
import { interruptedOperations } from './receipt-operations';

// Operator-pinned [Site subject, canonical profile] pairs. Never infer a
// binding from a contact field, the first visitors or the order of DB rows.
function accounts(): [[string, string], [string, string]] | null {
  const raw = (env as unknown as { TRIPTAB_PRIVATE_ACCOUNTS?: unknown }).TRIPTAB_PRIVATE_ACCOUNTS;
  if (typeof raw !== 'string') return null;
  let pairs;
  try { pairs = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(pairs) || pairs.length !== 2 || !pairs.every(pair =>
    Array.isArray(pair) && pair.length === 2 && pair.every(id =>
      typeof id === 'string' && id.length > 0 && id.length <= 512 &&
      !/[\s,\u0000-\u001f\u007f]/.test(id) && id !== '*' && !id.startsWith('deleted:')))) return null;
  const [a, b] = pairs;
  return a[0] !== b[0] && a[1] !== b[1] ? [a, b] : null;
}

export function privateAccountAllowed(id: string) {
  return accounts()?.some(([, account]) => account === id) ?? false;
}

export const sitePolicy = {
  existingProvider(subject: string, id: string) {
    return accounts()?.some(([provider, account]) => provider === subject && account === id) ?? false;
  },
};

export async function privateReceiptCandidates(database: Parameters<typeof interruptedOperations>[0], now: number, limit: number) {
  const pair = accounts();
  return pair ? interruptedOperations(database, now, limit, [pair[0][1], pair[1][1]]) : null;
}
