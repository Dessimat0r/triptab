/**
 * The oracle's own description of TripTab's stored trip format: field names
 * and meanings as documented in the ledger schema, written out here so the
 * oracle never imports TripTab's types or functions.
 *
 * Amounts are integer hundredths of the major unit in every currency (so
 * ¥1,000 is 100000), percentages are decimals with at most two places, unit
 * quantities have at most six places, and rates are settlement-currency units
 * per receipt-currency unit.
 */

export type Member = { id: string; name: string; weight?: number };

export type Item = {
  id: string;
  name: string;
  amount: number;
  members: string[];
  percentages?: Record<string, number>;
  units?: { total: number; allocations: Record<string, number> };
};

export type OfferRule = {
  version: 1;
  buy?: number;
  cheapest?: number;
  benefit: 'price' | 'percent' | 'amount';
  value: number;
  limit?: number;
  pairing?: 'highest-lowest';
};

export type Adjustment = {
  id: string;
  kind: 'discount' | 'charge';
  amount?: number;
  percent?: number;
  rule?: OfferRule;
  rewardOnly?: boolean;
  scope: { type: 'receipt' } | { type: 'items'; itemIds: string[] };
  allocation?: Record<string, number>;
  memberSplit?: { mode: 'equal'; memberIds: string[] } | { mode: 'exact'; amounts: Record<string, number> };
};

export type Expense = {
  id: string;
  title: string;
  date: string;
  currency: string;
  payer: string;
  tax: number;
  tip: number;
  discount: number;
  items: Item[];
  percentages?: Record<string, number>;
  adjustments?: Adjustment[];
  fx?: { rate: number; asOf: string; source: 'manual' | 'reference' };
  bankAmount?: number;
  memberWeights?: Record<string, number>;
  /** Present only on observed records and on the "mode" runs: never set by a generator. */
  adjustmentAllocation?: string;
};

export type Payment = { id: string; from: string; to: string; amount: number; date: string };

export type Trip = {
  id: string;
  name: string;
  currency: string;
  members: Member[];
  expenses: Expense[];
  drafts: never[];
  payments: Payment[];
};

/**
 * What the person meant, where the stored inputs cannot say it.
 *  - equalAmong: "Split equally" on the whole bill, stored as rounded percentages (F1).
 *  - offerUses: for each offer adjustment, the item IDs forming each use, in the
 *    grouping the shopper's receipt implies. Grouping of multi-use offers is an
 *    open product decision (plan §2.5), so fixtures state it rather than the
 *    oracle choosing it.
 *  - settleWithObservedPayments: a multi-expense trip that is settled by
 *    recording the suggested transfers (payments are added when observed).
 */
export type Intent = {
  equalAmong?: Record<string, string[]>;
  offerUses?: Record<string, string[][]>;
  settleWithObservedPayments?: boolean;
};

export type Fixture = {
  /** Stable identifier: `<class>/<seed>/<index>`. */
  id: string;
  class: string;
  seed: number;
  index: number;
  /** Labels used for reporting and scoping, for example `domestic`, `foreign`, `whole-unit`. */
  tags: string[];
  trip: Trip;
  intent: Intent;
};
