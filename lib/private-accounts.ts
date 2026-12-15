// Operator-pinned [Site subject, canonical profile] pairs. Never infer a
// binding from a contact field, the first visitors or the order of DB rows.
export function parsePrivateAccounts(raw: unknown): [[string, string], [string, string]] | null {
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

export function privatePolicy(raw: unknown) {
  const pairs = parsePrivateAccounts(raw);
  return {
    existingProvider(subject: string, id: string) {
      return pairs?.some(([provider, account]) => provider === subject && account === id) ?? false;
    },
  };
}
