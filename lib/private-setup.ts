import { encodeBase64url, sha256Hex } from './data-utils';

export const SETUP_WINDOW = 60 * 60 * 1000;
type Grant = { id: string; expires: number; digest: string };

export function privatePair(raw: unknown): [string, string] | null {
  if (typeof raw !== 'string') return null;
  let ids: unknown;
  try { ids = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1]) return null;
  return ids.every(value => typeof value === 'string' && value.length > 0 && value.length <= 512
    && !/[\s\u0000-\u001f\u007f]/.test(value) && value !== '*' && !value.startsWith('deleted:'))
    ? [ids[0], ids[1]] : null;
}

function digest(id: string, email: string, expires: number, code: string) {
  return sha256Hex(JSON.stringify(['triptab-first-password-v1', id, email, expires, code]));
}

// Called by the offline operator utility only. Never return a code from HTTP.
export async function preparePrivateSetup(id: string, email: string) {
  const expires = Date.now() + SETUP_WINDOW;
  const code = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
  return { code, grant: { id, expires, digest: await digest(id, email, expires, code) } };
}

export async function matchPrivateSetup(raw: unknown, email: string, code: unknown, allowed: (id: string) => boolean): Promise<Grant | null> {
  if (typeof raw !== 'string' || typeof code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
  let grants: unknown;
  try { grants = JSON.parse(raw); } catch { return null; }
  const now = Date.now();
  if (!Array.isArray(grants) || grants.length < 1 || grants.length > 2 ||
    !grants.every(g => g && typeof g.id === 'string' && allowed(g.id) && Number.isSafeInteger(g.expires)
      && g.expires <= now + SETUP_WINDOW && typeof g.digest === 'string' && /^[a-f0-9]{64}$/.test(g.digest))
    || new Set(grants.map(g => g.id)).size !== grants.length) return null;
  for (const grant of grants) {
    if (grant.expires > now && await digest(grant.id, email, grant.expires, code) === grant.digest) return grant;
  }
  return null;
}
