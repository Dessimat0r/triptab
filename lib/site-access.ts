import { env } from 'cloudflare:workers';
import { privatePair } from './private-setup';

// Only the canonical account ID resolved by the server grants access.
export function privateAccountIds(): readonly [string, string] | null {
  const raw = (env as unknown as { TRIPTAB_PRIVATE_ACCOUNT_IDS?: unknown }).TRIPTAB_PRIVATE_ACCOUNT_IDS;
  return privatePair(raw);
}

export function privateAccountAllowed(id: string): boolean {
  return privateAccountIds()?.includes(id) ?? false;
}
