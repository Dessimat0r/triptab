import { env } from 'cloudflare:workers';
import { interruptedOperations } from './receipt-operations';
import { parsePrivateAccounts, privatePolicy } from './private-accounts';

function configuration() {
  return (env as unknown as { TRIPTAB_PRIVATE_ACCOUNTS?: unknown }).TRIPTAB_PRIVATE_ACCOUNTS;
}

export function privateAccountAllowed(id: string) {
  return parsePrivateAccounts(configuration())?.some(([, account]) => account === id) ?? false;
}

export const sitePolicy = {
  existingProvider(subject: string, id: string) {
    return privatePolicy(configuration()).existingProvider(subject, id);
  },
};

export async function privateReceiptCandidates(database: Parameters<typeof interruptedOperations>[0], now: number, limit: number) {
  const pair = parsePrivateAccounts(configuration());
  return pair ? interruptedOperations(database, now, limit, [pair[0][1], pair[1][1]]) : null;
}
