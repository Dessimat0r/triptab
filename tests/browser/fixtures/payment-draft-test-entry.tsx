import * as storage from '../../../lib/payment-recovery-storage';
import { reviewRecoveredPayment } from '../../../lib/payment-recovery';
import { preparePaymentDraftResume } from '../../../lib/payment-recovery-resume';

import { preparePaymentDraftSignOut } from '../../../lib/payment-recovery-signout';

Object.assign(window, { paymentDraftTest: { ...storage, reviewRecoveredPayment, preparePaymentDraftResume, preparePaymentDraftSignOut, mountPaymentEditor } });

import { createRoot } from 'react-dom/client';
import PaymentEditor from '../../../components/payment-editor';
import type { PaymentRecoveryFields } from '../../../lib/payment-recovery';
import type { Payment } from '../../../lib/model';

export function mountPaymentEditor(initialFields: PaymentRecoveryFields) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const events = { changes: [] as PaymentRecoveryFields[], saved: [] as Payment[], discards: 0, closed: false, allowDiscard: false };
  root.render(<PaymentEditor trip={{ id: 'trip', name: 'Holiday', currency: 'GBP',
    members: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }], payments: [], drafts: [], expenses: [] }}
    initial={{ id: 'recovered', from: 'two', to: 'one', amount: 1, date: '2026-12-01' }}
    busy={false} onClose={() => { events.closed = true; root.unmount(); }}
    onSave={async value => { events.saved.push(value); return true; }}
    recovery={{ initialFields, onChange: value => { events.changes.push(value); },
      onDiscard: async () => { events.discards++; return events.allowDiscard; } }} />);
  return events;
}
