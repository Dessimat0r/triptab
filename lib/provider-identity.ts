import type { AuthIdentity } from './auth';

// F-05: no independently verifiable assertion is available. Neither headers,
// a stored link nor a legacy ID proves who submitted a request. No runtime
// switch: restoring either capability requires a reviewed code change.
export const providerIdentityPolicy = {
  verify(_request: Request): AuthIdentity | null {
    return null;
  },
  // Previously queued work has no independently authenticated provenance.
  acceptsLegacyGrants(): boolean {
    return false;
  },
};
