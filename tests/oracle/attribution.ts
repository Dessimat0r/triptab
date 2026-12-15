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
 * a named adjustment (F2), a custom multi-use offer whose printed lines move
 * a saving between uses (D1), a whole-unit
 * receipt with printed adjustment amounts (OBS-2.1-1), a historical rule's
 * documented behaviour (HIST-*), and so on. No TripTab imports.
 */
import { expectation, identity, judge, type TripJudgement } from './compare';
import { summarise, type Register, type RegisterCase } from './register';
import { CLASSES, loadClass } from './corpus';
import { quantumOf, type ExpectedEntry } from './policy';
import { MODES, type LineRecord, type Mode, type ObservedRecord } from './records';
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
    summary: 'A custom multi-use offer pools its savings across uses and redistributes them by price, so savings move between buyers. Attributed only where TripTab\'s printed line parts show it: for some use, the parts on its items do not add up to that use\'s saving (a containment refusal: in the same receipt stored under receipt-offers). An offer whose saving TripTab credits per use (a percentage off the reward item of each use) is not D1.' },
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
  // Resolved by the package 1.6 follow-up, which accepts these presets. Kept so that a refusal returning to one is attributed, not lost.
  'OBS-2.1-3': { id: 'OBS-2.1-3', finding: 'New observation (unreviewed): package 1.6 containment versus D01', remediation: 'Triage: owner decision on whether D01 permits a preset\'s saving to be spread across several uses; 3.2 (per-use savings) either way',
    summary: 'Package 1.6 refuses a new "second item at a set price" preset (pairing tag, saving spread over every item, not only the discounted ones) used more than once on a receipt. The oracle reads D01 as spreading such a preset\'s saving over all the promotion\'s items, and TripTab\'s pooled result meets that policy, so these refusals block entries whose result was correct. No amount is wrong: the entry is refused, not miscalculated.' },
  'HIST-NOT-APPLICABLE': { id: 'HIST-NOT-APPLICABLE', finding: 'Rule scope', remediation: 'None: TripTab never stamps this rule on such an entry',
    summary: 'The rule refuses entries outside its scope (exact-fx-v1 accepts only eligible foreign receipts).' },
};

const named = (e: Expense) => Boolean(e.adjustments?.some(a => a.memberSplit));
const customMultiUseOffers = (e: Expense, f: Fixture) => (e.adjustments ?? []).filter(a => a.rule && !a.rule.pairing && a.rule.buy && (f.intent.offerUses?.[a.id]?.length ?? 0) > 1);
/** The inputs D1 needs: a custom (untagged) offer used more than once. Necessary, not sufficient: see `savingsMove`. */
export const customMultiUse = (e: Expense, f: Fixture) => customMultiUseOffers(e, f).length > 0;
/**
 * D1's own evidence on an accepted entry: TripTab's printed line parts move a
 * saving between uses of a custom multi-use offer, that is, for some use
 * TripTab formed, the parts on that use's items do not add up to the saving
 * TripTab states for that use. A custom multi-use offer alone is not D1: an
 * offer whose saving TripTab allocates per use (a percentage off the reward
 * item of each use) moves nothing, and any difference it shows has another
 * mechanism (for example whole-unit printed amounts, OBS-2.1-1).
 */
export function savingsMove(e: Expense, f: Fixture, lines: LineRecord | string | null | undefined): boolean {
  if (!lines || typeof lines === 'string') return false;
  return customMultiUseOffers(e, f).some(a => {
    const [, parts, uses] = lines.a[a.id] ?? [];
    return Boolean(uses?.some(([items, saving]) => items.reduce((sum, id) => sum + (parts?.[id] ?? 0), 0) !== saving));
  });
}
/** A tagged preset whose saving is spread over every item of the promotion (D01), used more than once, with a saving that is not the reward itself. */
const presetSpreadMultiUse = (e: Expense, f: Fixture) => Boolean(e.adjustments?.some(a => a.rule?.pairing && a.rule.buy && !a.rewardOnly
  && (a.rule.benefit === 'amount' || a.rule.benefit === 'price' && a.rule.value > 0) && (f.intent.offerUses?.[a.id]?.length ?? 0) > 1));
const wholeUnitPrinted = (e: Expense) => quantumOf(e.currency) > 1 && Boolean(e.adjustments?.some(a => a.percent !== undefined || a.rule
  || (a.scope.type === 'items' && !a.allocation)));
const foreign = (e: Expense, f: Fixture) => e.currency !== f.trip.currency;
const wholeUnitSettlement = (f: Fixture) => quantumOf(f.trip.currency) > 1;
const PRE_NATIVE = new Set(['legacy', 'selected-participants', 'receipt-total', 'rotating-remainder']);
const PER_ITEM = new Set(['legacy', 'selected-participants']);
const NAMED_HUNDREDTHS = new Set(['native-minor-units', 'scoped-adjustments', 'receipt-offers']);

/** Mechanisms that explain a failing entry, from its inputs and the mode. */
function entryMechanisms(e: Expense, f: Fixture, mode: Mode, verdict: string, lines: LineRecord | string | null | undefined): string[] {
  const out: string[] = [];
  if (named(e)) out.push('F2');
  if (savingsMove(e, f, lines)) out.push('D1');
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
  // Package 1.6 (D1 containment) and its follow-up refuse a new multi-use offer whose line parts
  // are not what it means. Attributed by the oracle's own reading of the fixture, never by the
  // refusal alone: a refused custom offer is D1's interim outcome; a refused tagged preset that
  // D01 spreads would be OBS-2.1-3 (none since the follow-up accepts them).
  // A refused entry prints no lines, so D1's evidence is the stored-entry calculation of the same
  // receipt (line allocation does not depend on the calculation rule): attribution.test.ts checks
  // that every refusal attributed to D1 here moves a saving between uses there.
  if (/can’t yet keep each use’s saving with its own items/.test(text)) {
    if (f.trip.expenses.some(e => customMultiUse(e, f))) return ['D1'];
    if (f.trip.expenses.some(e => presetSpreadMultiUse(e, f))) return ['OBS-2.1-3'];
    return [];
  }
  if (/cannot be converted to a BigInt/.test(text) && PRE_NATIVE.has(mode) && f.trip.expenses.some(named)) return ['OBS-2.1-2'];
  return [];
}

/** Mechanisms that can make a receipt line differ: the offer pooling defect, where the lines show it, and whole-unit printed amounts. */
function lineMechanisms(e: Expense, f: Fixture, lines: LineRecord | string | null | undefined): string[] {
  const out: string[] = [];
  if (savingsMove(e, f, lines)) out.push('D1');
  if (wholeUnitPrinted(e)) out.push('OBS-2.1-1');
  return out;
}

const SHARE_VERDICT = /^(?:entry|share):(total|conservation|quantum|inadmissible|order|tie-count)$/;

/**
 * For every issue key of a judged fixture, the mechanisms that explain it
 * (empty: unattributed). A key names its expense, so it is attributed from
 * that expense's own inputs, never from another entry in the same trip.
 */
export function attribute(f: Fixture, j: TripJudgement, record: ObservedRecord, mode: Mode): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const index = (expenseId: string) => f.trip.expenses.findIndex(e => e.id === expenseId);
  const forEntry = (k: number, verdict: string) => (k < 0 ? [] : entryMechanisms(f.trip.expenses[k], f, mode, verdict, record.l?.[k]));
  const failingEntries = j.entries.map((entry, k) => (entry.verdict !== 'pass' && entry.verdict !== 'agree-refused' ? k : -1)).filter(k => k >= 0);
  const failing = () => [...new Set(failingEntries.flatMap(k => forEntry(k, j.entries[k].verdict)))];
  for (const issue of j.issues) {
    const [invariant, ...subject] = issue.split('|');
    let mechanisms: string[] = [];
    const k = subject.length ? index(subject[0]) : -1;
    const share = SHARE_VERDICT.exec(invariant);
    if (invariant.startsWith('intent:')) mechanisms = ['F1'];
    else if (invariant === 'entry:refused') mechanisms = k < 0 ? [] : refusalMechanisms(j.entries[k].detail ?? '', f, mode);
    else if (share) mechanisms = forEntry(k, share[1]);
    else if (invariant.startsWith('line:') || invariant.startsWith('offer:')) mechanisms = k < 0 ? [] : lineMechanisms(f.trip.expenses[k], f, record.l?.[k]);
    else if (invariant === 'trip-refused') mechanisms = refusalMechanisms(subject.join('|'), f, mode);
    else if (invariant === 'append-refused') mechanisms = ['F4'];
    else if (invariant.startsWith('variant:')) {
      const [, kind, ...rest] = invariant.split(':');
      const qualifier = rest.filter(part => part !== 'total')[0];
      if (!qualifier) mechanisms = kind === 'append' ? ['F4'] : ['F3'];
      else if (qualifier === 'charges-unrelated') mechanisms = mode === 'legacy' ? ['HIST-ALL-MEMBERS'] : [];
      else if (qualifier === 'untied' || qualifier === 'failing-entry') mechanisms = forEntry(k, j.entries[k]?.verdict ?? '');
    } else if (invariant === 'cancelling-errors') mechanisms = failing();
    else if (invariant === 'settled:policy-residual') {
      // Settling observed transfers leaves each person's policy difference;
      // it comes from failing entries or from equal intent stored as percentages.
      mechanisms = [...new Set([...failing(), ...(j.issues.some(i => i.startsWith('intent:')) ? ['F1'] : [])])];
    } else if (invariant === 'settlement:unrecordable' || invariant === 'settled:refused') mechanisms = ['F5'];
    else if (invariant === 'ledger:refused') mechanisms = refusalMechanisms(subject.join('|'), f, mode);
    else if (invariant === 'settlement:not-whole-units' || invariant === 'settled:not-zero') {
      mechanisms = !wholeUnitSettlement(f) ? []
        : PRE_NATIVE.has(mode) ? ['HIST-SUBUNIT']
          : NAMED_HUNDREDTHS.has(mode) && f.trip.expenses.some(named) ? ['HIST-NAMED-SUBUNIT'] : [];
    }
    out.set(issue, mechanisms);
  }
  return out;
}

const MODE_TEXT: Record<Mode, string> = {
  stamped: 'Today\'s write path for a new entry (validateLedger stamps the current rule). Entries here are known defects in what TripTab does now; each pair turns into a blocking assertion when its remediation lands: remove the resolved pairs and the fixtures must pass.',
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

export const byFixtureId = (a: string, b: string) => {
  const [ca, sa, ia] = a.split('/');
  const [cb, sb, ib] = b.split('/');
  return ca < cb ? -1 : ca > cb ? 1 : Number(sa) - Number(sb) || Number(ia) - Number(ib);
};

/**
 * Build every mode's register from fresh observations: for each failing
 * fixture, every issue key with the mechanisms that explain it. Historical
 * modes' registers are permanent (older rules keep their behaviour); the
 * stamped register is the list to flip as remediation lands.
 */
export function buildRegisters(observeFn: (fixture: Fixture, mode: Mode) => ObservedRecord, modes: readonly Mode[] = MODES): { registers: Record<string, { register: Register; cases: RegisterCase[] }>; unattributed: string[] } {
  const registers: Record<string, { register: Register; cases: RegisterCase[] }> = {};
  const unattributed: string[] = [];
  for (const mode of modes) {
    const cases: RegisterCase[] = [];
    const counts = { judged: 0, passing: 0, unjudged: 0, agreeRefused: 0 };
    for (const cls of CLASSES) {
      for (const fixture of loadClass(cls)) {
        const record = observeFn(fixture, mode);
        const j = judge(fixture, record, { stamped: mode === 'stamped' });
        counts.judged++;
        if (!j.issues.length) counts.passing++;
        counts.unjudged += j.entries.filter(e => e.verdict === 'unjudged').length;
        counts.agreeRefused += j.entries.filter(e => e.verdict === 'agree-refused').length;
        const issues: Record<string, string[]> = {};
        for (const [issue, mechanisms] of attribute(fixture, j, record, mode)) {
          if (!mechanisms.length) { unattributed.push(identity(mode, fixture.id, issue)); continue; }
          issues[issue] = [...mechanisms].sort((a, b) => Object.keys(MECHANISMS).indexOf(a) - Object.keys(MECHANISMS).indexOf(b));
        }
        if (Object.keys(issues).length) cases.push({ f: fixture.id, i: issues });
      }
    }
    cases.sort((a, b) => byFixtureId(a.f, b.f));
    registers[mode] = {
      cases,
      register: summarise(mode, MODE_TEXT[mode], counts, cases, MECHANISMS),
    };
  }
  return { registers, unattributed };
}

const lineVector = (lines: ExpectedEntry['lines']) => ({
  net: Object.fromEntries([...lines.net].map(([id, v]) => [id, Number(v)])),
  adjustments: Object.fromEntries([...lines.adjustments].map(([id, a]) => [id, {
    amount: Number(a.amount),
    ...(a.parts ? { parts: Object.fromEntries([...a.parts].map(([item, v]) => [item, Number(v)])) } : {}),
    ...(a.ties.length ? { ties: a.ties.map(t => ({ items: t.items, extra: t.extra, floor: Object.fromEntries([...t.floor].map(([item, v]) => [item, Number(v)])) })) } : {}),
    ...(a.uses ? { uses: a.uses.map(u => ({ items: u.items, saving: Number(u.saving) })) } : {}),
  }])),
});

/**
 * The oracle's expected vectors for each fixture and entry, for
 * tests/fixtures/expected/policy: settlement total, pinned shares, any member
 * tie group and, for entries with adjustments, the expected receipt lines
 * (exact line ties resolved by line order and listed as ties), or the reason
 * the recorded policy does not define the entry.
 */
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
        ...(v.lines.adjustments.size ? { lines: lineVector(v.lines) } : {}),
      };
    }),
  }));
}
