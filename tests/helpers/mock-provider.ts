import { mock } from 'node:test';
import { providerIdentityPolicy } from '../../lib/provider-identity';
import { providerIdentityPolicy as fixture } from './synthetic-provider';

// Node's test runner isolates each test file. F-05 tests use no mocks here.
mock.method(providerIdentityPolicy, 'verify', fixture.verify);
mock.method(providerIdentityPolicy, 'acceptsLegacyGrants', fixture.acceptsLegacyGrants);
