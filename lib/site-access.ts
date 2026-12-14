import { env } from 'cloudflare:workers';
import { privatePair } from './private-setup';

// Only the canonical account ID resolved by the server grants access.
export function privateAccountAllowed(id: string): boolean {
  const raw = (env as unknown as { TRIPTAB_PRIVATE_ACCOUNT_IDS?: unknown }).TRIPTAB_PRIVATE_ACCOUNT_IDS;
  return privatePair(raw)?.includes(id) ?? false;
}
