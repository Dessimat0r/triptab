import type { AuthIdentity } from '../../lib/auth';

// Fixture for exercising dormant link, grant and tool behaviour in isolation.
// Only used in test processes and explicitly substituted Miniflare bundles.
export const providerIdentityPolicy = {
  acceptsLegacyGrants: () => true,
  verify(request: Request): AuthIdentity | null {
    const id = request.headers.get('oai-authenticated-user-id');
    if (!id || id.length > 512 || /[\u0000-\u001f\u007f]/.test(id)) return null;
    let email: string | undefined;
    const address = request.headers.get('oai-authenticated-user-email');
    if (address?.includes('@')) email = address.trim().toLowerCase();
    let displayName: string | undefined;
    const encodedName = request.headers.get('oai-authenticated-user-full-name');
    if (encodedName) {
      try { displayName = decodeURIComponent(encodedName).trim().slice(0, 50) || undefined; } catch { /* Ignore malformed optional name. */ }
    }
    return { id, email, displayName, kind: 'chatgpt', chatgptId: id, emailVerified: !!email };
  },
};
