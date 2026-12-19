import * as storage from '../../../lib/payment-recovery-storage';
import { reviewRecoveredPayment } from '../../../lib/payment-recovery';
import { preparePaymentDraftResume } from '../../../lib/payment-recovery-resume';

Object.assign(window, { paymentDraftTest: { ...storage, reviewRecoveredPayment, preparePaymentDraftResume } });
