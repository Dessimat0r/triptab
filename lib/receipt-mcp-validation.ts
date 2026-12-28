import { z } from 'zod';
import { boundedRecord } from './bounded-validation';

// Keep the exact shared value schema accessible to the route-boundary
// regression test. Zod 4 parsers are per instance rather than on a prototype.
export const participantPercentageValue = z.number().finite().min(0).max(100);
export const participantPercentages = boundedRecord(
  z.record(z.string(), participantPercentageValue), 50, 'Choose no more than 50 people for the percentage split.',
);
