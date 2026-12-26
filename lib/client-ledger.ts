import { canonicalJson } from './data-utils';
import type { Ledger, Payment, Trip } from './model';

export type LedgerConflict = { tripId: string; entityType: string; entityId: string };

export function equalSavedValue(a: unknown, b: unknown) { return canonicalJson(a, 'undefined') === canonicalJson(b, 'undefined'); }
/** Exact authoritative readback for a reviewed payment, never a similar transfer. */
export function acknowledgesPayment(data: Ledger | undefined, tripId: string, currency: string, payment: Payment) {
  if (!Array.isArray(data?.trips)) return false;
  const trip = data.trips.find(entry => entry?.id === tripId);
  if (!trip || trip.currency !== currency || !Array.isArray(trip.payments)) return false;
  const matches = trip.payments.filter(entry => entry?.id === payment.id);
  return matches.length === 1 && equalSavedValue(matches[0], payment);
}

export function equalFinancialValue(a: unknown, b: unknown) {
  const omitConversation = (value: unknown) => {
    if (!value || typeof value !== 'object') return value;
    const result = { ...value as Record<string, unknown> };
    delete result.conversation;
    return result;
  };
  return equalSavedValue(omitConversation(a), omitConversation(b));
}

/** An unsuccessful transport is not proof that a POST was rejected. A fresh
 * same-account snapshot can confirm only changes already reflected by stable
 * identities, without applying a rebase or replaying the write. */
export function ledgerWriteIsReflected(base: Ledger, submitted: Ledger, current: Ledger): boolean {
  if (equalSavedValue(base, submitted)) return false;
  const replay = rebaseLedger(base, submitted, current);
  if (replay.conflicts.length > 0 || !equalSavedValue(replay.data, current)) return false;
  const orderReflected = (old: { id: string }[], intended: { id: string }[], actual: { id: string }[]) => {
    const oldIds = new Set(old.map(value => value.id));
    const intendedIds = new Set(intended.map(value => value.id));
    const oldOrder = old.filter(value => intendedIds.has(value.id)).map(value => value.id);
    const intendedOrder = intended.filter(value => oldIds.has(value.id)).map(value => value.id);
    if (equalSavedValue(oldOrder, intendedOrder)) return true;
    // Rebase checks membership and content, but intentionally ignores
    // reordering. Require any requested reorder to appear in the fresh read.
    const reordered = new Set(intendedOrder);
    return equalSavedValue(intendedOrder, actual.filter(value => reordered.has(value.id)).map(value => value.id));
  };
  if (!orderReflected(base.trips, submitted.trips, current.trips)) return false;
  return submitted.trips.every(trip => {
    const previous = base.trips.find(value => value.id === trip.id);
    if (!previous) return true;
    const saved = current.trips.find(value => value.id === trip.id);
    return (['members', 'expenses', 'payments', 'drafts'] as const)
      .every(key => orderReflected(previous[key], trip[key], saved?.[key] ?? []));
  });
}

/** A newly recorded matching transfer needs a fresh, explicit duplicate review. */
export function hasNewMatchingPayment(base: Ledger, local: Ledger, remote: Ledger): boolean {
  for (const trip of local.trips) {
    const baselineIds = new Set(base.trips.find(value => value.id === trip.id)?.payments.map(payment => payment.id) || []);
    const current = remote.trips.find(value => value.id === trip.id)?.payments || [];
    for (const payment of trip.payments) {
      // Existing baseline duplicates were already visible at review time. A
      // stable ID already committed remotely is an idempotent retry, not a new
      // second payment, even when another similar transfer also exists.
      if (baselineIds.has(payment.id) || current.some(value => value.id === payment.id)) continue;
      if (current.some(value => !baselineIds.has(value.id) && value.id !== payment.id
        && value.from === payment.from && value.to === payment.to
        && value.amount === payment.amount && value.date === payment.date)) return true;
    }
  }
  return false;
}

// Apply only the user's changes to fresh data. A changed entity is never silently
// overwritten. Receipt messages are append-only and can merge independently.
export function rebaseLedger(base: Ledger, local: Ledger, remote: Ledger): { data: Ledger; conflicts: LedgerConflict[] } {
  const conflicts: LedgerConflict[] = [];
  const data = structuredClone(remote);
  const conflict = (tripId: string, entityType: string, entityId: string) => conflicts.push({ tripId, entityType, entityId });
  for (const id of new Set([...base.trips.map(t => t.id), ...local.trips.map(t => t.id)])) {
    const before = base.trips.find(t => t.id === id), proposed = local.trips.find(t => t.id === id), current = data.trips.find(t => t.id === id);
    if (equalSavedValue(before, proposed)) continue;
    if (!before) {
      if (!current) data.trips.push(structuredClone(proposed!));
      else if (!equalSavedValue(current, proposed)) conflict(id, 'trip', id);
      continue;
    }
    if (!proposed || !current) {
      if (equalSavedValue(current, before)) data.trips = data.trips.filter(t => t.id !== id);
      else if (!equalSavedValue(current, proposed)) conflict(id, 'trip', id);
      continue;
    }
    const arrays = ['members', 'expenses', 'payments', 'drafts'] as const;
    const next = structuredClone(current);
    for (const key of new Set([...Object.keys(before), ...Object.keys(proposed)])) {
      if ((arrays as readonly string[]).includes(key)) continue;
      const b = (before as unknown as Record<string, unknown>)[key], l = (proposed as unknown as Record<string, unknown>)[key], r = (current as unknown as Record<string, unknown>)[key];
      if (equalSavedValue(b, l)) continue;
      if (!equalSavedValue(b, r) && !equalSavedValue(l, r)) conflict(id, 'trip', id);
      else (next as unknown as Record<string, unknown>)[key] = l;
    }
    for (const kind of arrays) {
      const b = before[kind] as { id: string; conversation?: { id: string }[] }[], l = proposed[kind] as typeof b, r = current[kind] as typeof b;
      let result = structuredClone(r);
      for (const entityId of new Set([...b.map(v => v.id), ...l.map(v => v.id)])) {
        const old = b.find(v => v.id === entityId), edit = l.find(v => v.id === entityId), saved = r.find(v => v.id === entityId);
        if (equalSavedValue(old, edit)) continue;
        if (!edit) {
          if (!equalSavedValue(old, saved) && saved) conflict(id, kind, entityId);
          else result = result.filter(v => v.id !== entityId);
          continue;
        }
        if (!saved) {
          if (old) conflict(id, kind, entityId);
          else result = kind === 'expenses' ? [structuredClone(edit), ...result] : [...result, structuredClone(edit)];
          continue;
        }
        if (!equalFinancialValue(old, saved) && !equalFinancialValue(old, edit) && !equalFinancialValue(edit, saved)) {
          conflict(id, kind, entityId);
          continue;
        }
        const merged = structuredClone(equalFinancialValue(old, edit) ? saved : edit);
        const messages = [...saved.conversation || []];
        for (const message of edit.conversation || []) {
          const existing = messages.find(value => value.id === message.id);
          if (existing && !equalSavedValue(existing, message)) conflict(id, kind, entityId);
          else if (!existing) messages.push(message);
        }
        if (messages.length) merged.conversation = messages;
        result = result.map(v => v.id === entityId ? merged : v);
      }
      (next as unknown as Record<string, unknown>)[kind] = result;
    }
    data.trips = data.trips.map(t => t.id === id ? next as Trip : t);
  }
  return { data, conflicts };
}
