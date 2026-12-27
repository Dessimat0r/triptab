import { balances, settlements, travellerFinancialPreview, type Trip } from '../lib/model';
import type { AllocationRevision } from '../lib/allocation-revision';

// Derive each account independently from immutable vectors and payment inputs.
// Equal totals alone cannot detect a shifted penny or a reversed payment.
export function verifyBalances(trip: Trip, records: readonly AllocationRevision[]) {
  const accounts = new Map(trip.members.map(({ id }) => [id, { cost: 0, paid: 0, sent: 0, received: 0 }]));
  if (accounts.size !== trip.members.length || records.length !== trip.expenses.length) return false;
  for (const entry of records) {
    const payer = accounts.get(entry.payer);
    if (!payer) return false;
    payer.paid += entry.settlementTotal;
    for (const share of entry.shares) {
      if (!share.amount) continue;
      const account = accounts.get(share.memberId);
      if (!account) return false;
      account.cost += share.amount;
    }
  }
  const payments = new Set<string>();
  for (const payment of trip.payments) {
    const sender = accounts.get(payment.from);
    const recipient = accounts.get(payment.to);
    if (!sender || !recipient || sender === recipient || payments.has(payment.id)) return false;
    payments.add(payment.id);
    sender.sent += payment.amount;
    recipient.received += payment.amount;
  }
  const current = balances(trip);
  const remaining = new Map<string, number>();
  for (const [index, member] of trip.members.entries()) {
    const account = accounts.get(member.id)!;
    const net = account.paid - account.cost + account.sent - account.received;
    const preview = travellerFinancialPreview(trip, member.id);
    if (!Object.values(account).every(Number.isSafeInteger) || !Number.isSafeInteger(net) || current[index] !== net
      || !preview.available || preview.netBalance !== net || preview.costShare !== account.cost
      || preview.paidUpfront !== account.paid || preview.paymentsSent !== account.sent
      || preview.paymentsReceived !== account.received) return false;
    remaining.set(member.id, net);
  }
  for (const { from, to, amount } of settlements(trip)) {
    const debtor = remaining.get(from);
    const creditor = remaining.get(to);
    if (!Number.isSafeInteger(amount) || amount <= 0 || debtor === undefined || creditor === undefined
      || debtor > -amount || creditor < amount) return false;
    remaining.set(from, debtor + amount);
    remaining.set(to, creditor - amount);
  }
  return [...remaining.values()].every(value => value === 0);
}
