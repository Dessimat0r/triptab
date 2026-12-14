/**
 * Attribution of oracle differences to known defects, for the expected-failure
 * registers (tests/fixtures/expected/<mode>/register.json).
 *
 * The freeze command uses these rules to propose each register's fixture
 * lists. The oracle job does not use them: it checks every fixture's issues
 * against the committed, explicit lists. A difference these rules cannot
 * attribute is never registered, so the job fails until someone investigates.
 *
 * Attribution is by mechanism, decided from the failing entry's inputs:
 * a named adjustment (F2), a custom multi-use offer (D1), a whole-unit
 * receipt with printed adjustment amounts (OBS-2.1-1), a historical rule's
 * documented behaviour (HIST-*), and so on. No TripTab imports.
 */
import { expectation, judge, type TripJudgement } from './compare';
import { CLASSES, loadClass } from './corpus';
import { quantumOf } from './policy';
import { MODES, type Mode, type ObservedRecord } from './records';
import type { Expense, Fixture } from './types';

export type Mechanism = {
  /** Register entry ID. */
  id: string;
  /** Finding in docs/audit/independent-review-2026-12-13/CONSOLIDATED_FINDINGS.md, or a new observation / historical rule property. */
  finding: string;
  /** Package whose landing turns the entry into a blocking assertion, or why it never does. */
  remediation: string;
  summary: string;
};

export const MECHANISMS: Record<string, Mechanism> = {
  F1: { id: 'F1', finding: 'F1', remediation: '3.1 (equal intent stored as membership)',
    summary: 'Whole-bill "Split equally" is stored as two-decimal percentages, so shares differ from equal membership (first-listed people pay more).' },
  F2: { id: 'F2', finding: 'F2', remediation: '3.1 (single rounding, both scopes)',
    summary: 'Named adjustments are rounded per person before they are combined with item shares (and, on foreign receipts, rounded again on conversion), so a share can miss its exact entitlement or take an untied unit out of remainder order. Includes order-dependent cases where a reordering lines the two roundings up.' },
  F3: { id: 'F3', finding: 'F3', remediation: '2.2 (stored allocations, history) and 3.1 (new entries)',
    summary: 'Exact-tie winners follow input order: percentage key order, the order people are listed on items and adjustments, or trip-member order. Reordering equivalent inputs moves a tied unit between people. Only tie winners move: both results meet the policy.' },
  F4: { id: 'F4', finding: 'F4', remediation: '2.2 (stored allocations; the guard change) and 3.1 (new entries)',
    summary: 'Tie rotation depends on roster length, so appending an unrelated traveller moves a tied unit; the roster guard then refuses the traveller.' },
  D1: { id: 'D1', finding: 'D1', remediation: '1.6 (refusal), 3.2 (per-use savings)',
    summary: 'A custom multi-use offer pools its savings across uses and redistributes them by price, so savings move between buyers.' },
  'OPUS-01': { id: 'OPUS-01', finding: 'OPUS-01', remediation: '2.4 (currency-aware limits)',
    summary: 'The single 1,000,000-unit cap refuses ordinary amounts: the converted total of a receipt exceeds it.' },
  F5: { id: 'F5', finding: 'F5', remediation: '2.4',
    summary: 'A suggested transfer exceeds the largest recordable payment.' },
  'OBS-2.1-1': { id: 'OBS-2.1-1', finding: 'New observation (unreviewed)', remediation: 'Triage: product decision on printed amounts in whole-unit receipt currencies',
    summary: 'On a whole-unit receipt (JPY, KRW, VND), TripTab computes printed adjustment amounts in hundredths: a percentage gives a sub-yen amount and the entry is refused ("receipt totals must be whole currency units"), and a fixed item discount is divided into sub-yen line parts. The oracle reads the printed-line policy as whole receipt units (ISO 4217); a reviewer may decide otherwise.' },
  'HIST-ITEM-ROUNDING': { id: 'HIST-ITEM-ROUNDING', finding: 'Historical rule property', remediation: 'None: older rules keep their behaviour; accepted entries change only through 3.3',
    summary: 'The rule rounds each item to whole minor units separately and adds the results (superseded by receipt-total), so remainders can pile onto one person beyond the floor or ceiling of their entitlement, and unnamed receipt amounts fall back to every traveller.' },
  'HIST-SUBUNIT': { id: 'HIST-SUBUNIT', finding: 'Historical rule property', remediation: 'None (historical); new entries settle in whole units since native-minor-units / native-settlement-v2',
    summary: 'Rules before native-minor-units allocate in hundredths, so whole-unit settlement currencies (JPY, KRW, VND) get sub-unit shares and transfers.' },
  'HIST-FX': { id: 'HIST-FX', finding: 'Historical rule property', remediation: 'None (historical); the opt-in exact-fx-v1 review exists for eligible entries',
    summary: 'The converted total is apportioned by already rounded receipt-currency shares (double rounding), or a whole-unit settlement total is rounded through a floating-point rate division.' },
  'HIST-NAMED-SUBUNIT': { id: 'HIST-NAMED-SUBUNIT', finding: 'Historical rule property (F2 family)', remediation: 'None (historical); native-settlement-v2 settles named splits in whole units',
    summary: 'Rules native-minor-units to receipt-offers keep named per-person amounts in hundredths, so a named split on a whole-unit settlement currency (JPY, KRW, VND) can leave a sub-unit share (for example ¥59,416.50) and a sub-unit transfer.' },
  'HIST-ALL-MEMBERS': { id: 'HIST-ALL-MEMBERS', finding: 'Historical rule property', remediation: 'None (historical); selected-participants and later charge only selected people',
    summary: 'Under the unnamed legacy rule, receipt amounts with no priced item to follow fall back to every traveller, so an unrelated traveller added to the trip is charged.' },
  'OBS-2.1-2': { id: 'OBS-2.1-2', finding: 'New observation (unreviewed)', remediation: 'Triage: TripTab never stamps these rules on entries with adjustments; the read path could refuse with a message',
    summary: 'A stored entry with named adjustments under a rule older than scoped-adjustments, on a whole-unit settlement currency, throws an uncaught RangeError ("cannot be converted to a BigInt") instead of a validation message. TripTab never writes this combination; it is reachable only through altered or imported data.' },
  'HIST-NOT-APPLICABLE': { id: 'HIST-NOT-APPLICABLE', finding: 'Rule scope', remediation: 'None: TripTab never stamps this rule on such an entry',
    summary: 'The rule refuses entries outside its scope (exact-fx-v1 accepts only eligible foreign receipts).' },
};

const named = (e: Expense) => Boolean(e.adjustments?.some(a => a.memberSplit));
const customMultiUse = (e: Expense, f: Fixture) => Boolean(e.adjustments?.some(a => a.rule && !a.rule.pairing && a.rule.buy && (f.intent.offerUses?.[a.id]?.length ?? 0) > 1));
const wholeUnitPrinted = (e: Expense) => quantumOf(e.currency) > 1 && Boolean(e.adjustments?.some(a => a.percent !== undefined || a.rule
  || (a.scope.type === 'items' && !a.allocation)));
const foreign = (e: Expense, f: Fixture) => e.currency !== f.trip.currency;
const wholeUnitSettlement = (f: Fixture) => quantumOf(f.trip.currency) > 1;
const PRE_NATIVE = new Set(['legacy', 'selected-participants', 'receipt-total', 'rotating-remainder']);
const PER_ITEM = new Set(['legacy', 'selected-participants']);
const NAMED_HUNDREDTHS = new Set(['native-minor-units', 'scoped-adjustments', 'receipt-offers']);

/** Mechanisms that explain a failing entry, from its inputs and the mode. */
function entryMechanisms(e: Expense, f: Fixture, mode: Mode, verdict: string): string[] {
  const out: string[] = [];
  if (named(e)) out.push('F2');
  if (customMultiUse(e, f)) out.push('D1');
  if (wholeUnitPrinted(e)) out.push('OBS-2.1-1');
  if (PER_ITEM.has(mode)) out.push('HIST-ITEM-ROUNDING');
  if (PRE_NATIVE.has(mode) && wholeUnitSettlement(f) && (verdict === 'quantum' || verdict === 'inadmissible' || verdict === 'order' || verdict === 'total')) out.push('HIST-SUBUNIT');
  if (PRE_NATIVE.has(mode) && foreign(e, f)) out.push('HIST-FX');
  if (NAMED_HUNDREDTHS.has(mode) && named(e) && wholeUnitSettlement(f) && verdict === 'quantum') out.push('HIST-NAMED-SUBUNIT');
  if (mode === 'native-minor-units' && foreign(e, f) && wholeUnitSettlement(f) && verdict === 'total') out.push('HIST-FX');
  return out;
}

function refusalMechanisms(text: string, f: Fixture, mode: Mode): string[] {
  if (/Converted amount is out of range/.test(text)) return ['OPUS-01'];
  if (/receipt totals must be whole currency units/.test(text)) return f.trip.expenses.some(wholeUnitPrinted) ? ['OBS-2.1-1'] : [];
  if (mode === 'exact-fx-v1' && /Review this foreign receipt|Exact FX/.test(text)) return ['HIST-NOT-APPLICABLE'];
  if (/Review an invalid recorded payment/.test(text)) return ['F5'];
  if (/cannot be converted to a BigInt/.test(text) && PRE_NATIVE.has(mode) && f.trip.expenses.some(named)) return ['OBS-2.1-2'];
  return [];
}

/** For every issue of a judged fixture, the mechanisms that explain it (empty: unattributed). */
export function attribute(f: Fixture, j: TripJudgement, record: ObservedRecord, mode: Mode): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const failing = (indexes: number[]) => [...new Set(indexes.flatMap(i => entryMechanisms(f.trip.expenses[i], f, mode, j.entries[i]?.verdict ?? '')))];
  const failingEntries = j.entries.map((entry, i) => (entry.verdict !== 'pass' && entry.verdict !== 'agree-refused' ? i : -1)).filter(i => i >= 0);
  for (const issue of j.issues) {
    let mechanisms: string[] = [];
    const [head, ...rest] = issue.split(':');
    const tail = rest.join(':');
    if (head === 'intent') mechanisms = ['F1'];
    else if (head === 'entry') mechanisms = failing(failingEntries);
    else if (head === 'entry-refused') {
      const indexes = j.entries.map((entry, i) => (entry.verdict === 'refused' ? i : -1)).filter(i => i >= 0);
      mechanisms = [...new Set(indexes.flatMap(i => refusalMechanisms(j.entries[i].detail ?? '', f, mode)))];
    } else if (head === 'trip-refused') mechanisms = refusalMechanisms(tail, f, mode);
    else if (head === 'append-refused') mechanisms = ['F4'];
    else if (head === 'variant') {
      const [kind, qualifier] = rest;
      const indexes = (record.v?.[kind as keyof NonNullable<ObservedRecord['v']>] as number[] | undefined) ?? [];
      if (!qualifier) mechanisms = kind === 'append' ? ['F4'] : ['F3'];
      else if (qualifier === 'charges-unrelated') mechanisms = mode === 'legacy' ? ['HIST-ALL-MEMBERS'] : [];
      else mechanisms = failing(indexes);
    } else if (head === 'cancelling-errors') mechanisms = failing(failingEntries);
    else if (issue === 'settled:policy-residual') {
      // Settling observed transfers leaves each person's policy difference;
      // it comes from failing entries or from equal intent stored as percentages.
      mechanisms = [...new Set([...failing(failingEntries), ...(j.issues.some(i => i.startsWith('intent:')) ? ['F1'] : [])])];
    }
    else if (issue === 'settlement:unrecordable' || head === 'settled-refused' || head === 'ledger-refused') {
      mechanisms = head === 'ledger-refused' ? refusalMechanisms(tail, f, mode) : ['F5'];
    } else if (issue === 'settlement:not-whole-units' || issue === 'settled:not-zero') {
      mechanisms = !wholeUnitSettlement(f) ? []
        : PRE_NATIVE.has(mode) ? ['HIST-SUBUNIT']
          : NAMED_HUNDREDTHS.has(mode) && f.trip.expenses.some(named) ? ['HIST-NAMED-SUBUNIT'] : [];
    }
    out.set(issue, mechanisms);
  }
  return out;
}

export type RegisterEntry = Mechanism & {
  status: 'expected-failure';
  count: number;
  /** Each fixture belongs to exactly one group of exact issue keys for this finding. */
  cases: { issues: string[]; fixtures: string[] }[];
};
export type Register = {
  mode: Mode;
  description: string;
  fixturesJudged: number;
  fixturesPassing: number;
  entries: RegisterEntry[];
};

const MODE_TEXT: Record<Mode, string> = {
  stamped: 'Today\'s write path for a new entry (validateLedger stamps the current rule). Entries here are known defects in what TripTab does now; each turns into a blocking assertion when its remediation lands: remove the entry and the fixtures must pass.',
  legacy: 'Read path for a stored entry saved with no calculation rule.',
  'selected-participants': 'Read path for stored entries under the selected-participants rule.',
  'receipt-total': 'Read path for stored entries under the receipt-total rule.',
  'rotating-remainder': 'Read path for stored entries under the rotating-remainder rule.',
  'native-minor-units': 'Read path for stored entries under the native-minor-units rule.',
  'scoped-adjustments': 'Read path for stored entries under the scoped-adjustments rule.',
  'receipt-offers': 'Read path for stored entries under the receipt-offers rule.',
  'native-settlement-v2': 'Read path for stored entries under the native-settlement-v2 rule.',
  'exact-fx-v1': 'Read path for stored entries under the opt-in exact-fx-v1 rule.',
};

const byId = (a: string, b: string) => {
  const [ca, sa, ia] = a.split('/');
  const [cb, sb, ib] = b.split('/');
  return ca < cb ? -1 : ca > cb ? 1 : Number(sa) - Number(sb) || Number(ia) - Number(ib);
};

/**
 * Build every mode's register from fresh observations. Historical modes'
 * entries are permanent (older rules keep their behaviour); the stamped
 * register is the list to flip as remediation lands.
 */
export function buildRegisters(observeFn: (fixture: Fixture, mode: Mode) => ObservedRecord, modes: readonly Mode[] = MODES): { registers: Record<string, Register>; unattributed: string[] } {
  const registers: Record<string, Register> = {};
  const unattributed: string[] = [];
  for (const mode of modes) {
    const lists = new Map<string, Map<string, Set<string>>>();
    let judged = 0;
    let passing = 0;
    for (const cls of CLASSES) {
      for (const fixture of loadClass(cls)) {
        const record = observeFn(fixture, mode);
        const j = judge(fixture, record, { stamped: mode === 'stamped' });
        judged++;
        if (!j.issues.length) passing++;
        for (const [issue, mechanisms] of attribute(fixture, j, record, mode)) {
          if (!mechanisms.length) { unattributed.push(`${mode} ${fixture.id} ${issue}`); continue; }
          for (const id of mechanisms) {
            const list = lists.get(id) ?? new Map<string, Set<string>>();
            const issues = list.get(fixture.id) ?? new Set<string>();
            issues.add(issue);
            list.set(fixture.id, issues);
            lists.set(id, list);
          }
        }
      }
    }
    registers[mode] = {
      mode, description: MODE_TEXT[mode], fixturesJudged: judged, fixturesPassing: passing,
      entries: Object.keys(MECHANISMS).filter(id => lists.has(id)).map(id => {
        const list = lists.get(id)!;
        const groups = new Map<string, RegisterEntry['cases'][number]>();
        for (const fixture of [...list.keys()].sort(byId)) {
          const issues = [...list.get(fixture)!].sort();
          const key = JSON.stringify(issues);
          const group = groups.get(key) ?? { issues, fixtures: [] };
          group.fixtures.push(fixture);
          groups.set(key, group);
        }
        const cases = [...groups.values()];
        return { ...MECHANISMS[id], status: 'expected-failure' as const, count: list.size, cases };
      }),
    };
  }
  return { registers, unattributed };
}

/** The oracle's expected vectors for each fixture and entry, for tests/fixtures/expected/policy. */
export function expectedVectors(fixtures: Fixture[]): unknown[] {
  return fixtures.map(fixture => ({
    id: fixture.id,
    e: fixture.trip.expenses.map(expense => {
      const x = expectation(expense, fixture.trip, fixture.intent, true);
      if (!x.ok) return { undefined: x.reason };
      const v = x.value;
      return {
        total: v.total,
        pinned: Object.fromEntries(v.pinned),
        ...(v.tie ? { tie: { members: v.tie.members, extraUnits: v.tie.extraUnits, floor: Object.fromEntries(v.tie.floor) } } : {}),
      };
    }),
  }));
}
