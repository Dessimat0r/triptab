import { env } from 'cloudflare:workers';
import { privatePair } from './private-setup';
import { interruptedOperations } from './receipt-operations';

// Only the canonical account ID resolved by the server grants access.
function privateAccountIds(): readonly [string, string] | null {
  const raw = (env as unknown as { TRIPTAB_PRIVATE_ACCOUNT_IDS?: unknown }).TRIPTAB_PRIVATE_ACCOUNT_IDS;
  return privatePair(raw);
}

export function privateAccountAllowed(id: string): boolean {
  return privateAccountIds()?.includes(id) ?? false;
}

// The production worker cannot scan a receipt queue without its private pair.
export async function privateReceiptCandidates(database: Parameters<typeof interruptedOperations>[0], now: number, limit: number) {
  const ids = privateAccountIds();
  return ids ? interruptedOperations(database, now, limit, ids) : null;
}
