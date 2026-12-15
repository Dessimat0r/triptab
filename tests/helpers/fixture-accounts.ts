import { interruptedOperations } from '../../lib/receipt-operations';

// Multi-user authorisation suites exercise arbitrary membership graphs.
// Private deployment policy is tested separately with real Worker bindings.
// Existing digest revocation and push suites use these two recipients.
export function privateAccountIds() { return ['alice', 'bob'] as const; }
export function privateAccountAllowed() { return true; }

// This bundled substitute has only fictional accounts. Tests of the private
// rollout bypass this substitute and exercise the real allowlist and queue.
export function privateReceiptCandidates(database: Parameters<typeof interruptedOperations>[0], now: number, limit: number) {
  return interruptedOperations(database, now, limit);
}
export const sitePolicy = {};
