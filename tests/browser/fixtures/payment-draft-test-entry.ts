import * as storage from '../../../lib/payment-recovery-storage';
import { reviewRecoveredPayment } from '../../../lib/payment-recovery';

Object.assign(window, { paymentDraftTest: { ...storage, reviewRecoveredPayment } });
