import { adjustmentSchema, applyAdjustments, MAX_ADJUSTMENTS, nextOfferLetter, type Adjustment, type AppliedAdjustment, type OfferUseSink, type TracedPortion } from './adjustments';
import { canonicalJson } from './data-utils';
import type { OfferRule } from './offer-rules';

/**
 * Package 1.6 containment (finding D1), completed by its follow-up. One policy for every writer:
 * the web editor, `validateLedger` (API, import, offline sync), MCP and receipt proposals.
 *
 * An item offer with a qualifying quantity (`buy`) can be used several times on one receipt. The
 * calculator adds the uses' savings together and spreads the total over the lines by price
 * (FINANCIAL_CROSSCHECK §6). That is only right when the result happens to match what the offer
 * means. It is not safe because of its benefit type: a percentage off the cheapest item of each
 * use is proportional to that item, not to the use, so a pooled spread moves saving between uses.
 * A pairing tag is not safe either: it only says the offer is a pair preset.
 *
 * So nothing is trusted from the rule's shape. For every offer used more than once, the saving
 * each use earns is taken from the calculator, the allocation the offer's stored choice *means*
 * is rebuilt here from those uses, and TripTab's own line parts must match it:
 *
 *  - "Give saving to discounted portions" (`rewardOnly`): each use's saving on that use's
 *    rewarded portions, in proportion to price.
 *  - Otherwise, by default: each use's saving stays inside that use, in proportion to price.
 *  - Deliberate proportional sharing (owner decision D01): an uncustomised "Buy one, get one
 *    free" or "Buy one, get one for a set price" preset left on "Share across the offer's items"
 *    spreads the total saving over all the promotion's items in proportion to price. The editor
 *    states this meaning where the choice is made. The tag alone does not qualify: the rule must be
 *    exactly the preset's shape, and the calculation must still match.
 *
 * Three conditions are checked independently, so that none can hide a failure of another:
 *  1. the offer's own calculated saving (after any maximum) equals the sum of its uses' savings,
 *     so no maximum binds;
 *  2. the saving TripTab applies (a printed amount, if any) equals that calculated saving;
 *  3. the line parts are jointly admissible: the exact sum of one admissible largest-remainder split
 *     per use, chosen together. An exact tie for the last unit may go either way within a use.
 * A binding maximum or a differing printed saving cannot be divided between uses by any recorded
 * rule, so such an offer is refused when it is used more than once.
 *
 * Resources: the calculator reports each use to a sink only for the offers checked here, without
 * copying; each sink keeps only aggregated fixed parts and the distinct unresolved ties (identical
 * ties merged with a count), so memory stays bounded by the receipt's lines, not its uses. The
 * receipt is calculated once for the mandatory check. Refusal guidance is optional and separate: it
 * runs only for small receipts (GUIDANCE_WORK_LIMIT), for the first refused offer only, and adds at
 * most three calculations; each remedy it names is checked on the whole changed receipt.
 *
 * Only NEW or CHANGED offers are refused. An offer whose record, qualifying lines and whole result
 * are exactly as stored on the previous version of the same entry keeps its calculation. Package
 * 3.2 replaces this with a per-use calculation.
 */

/** Offers that can be used more than once on a receipt, so their allocation is checked here. */
export function repeatableOffer(rule: OfferRule | undefined): boolean {
  return !!rule?.buy;
}

const PRESET_KEYS = new Set(['version', 'buy', 'cheapest', 'benefit', 'value', 'pairing', 'currency']);

/**
 * An uncustomised pair preset ("Buy one, get one free" or "… for a set price") whose saving the
 * person chose to share across the promotion's items (D01). No maximum, use limit or other change.
 */
export function promotionSharing(adjustment: Pick<Adjustment, 'rule' | 'rewardOnly' | 'allocation'>): boolean {
  const rule = adjustment.rule;
  return !!rule && !adjustment.rewardOnly && !adjustment.allocation && rule.pairing === 'highest-lowest'
    && rule.buy === 2 && rule.cheapest === 1 && rule.benefit === 'price'
    && Object.entries(rule).every(([key, value]) => value === undefined || PRESET_KEYS.has(key));
}

type Entry = { items: Parameters<typeof applyAdjustments>[0]; adjustments?: readonly Adjustment[]; currency?: string | null };
/** Why an offer is refused. `printed-and-cap`: its printed saving differs and its maximum binds. */
export type OfferRefusalReason = 'printed' | 'cap' | 'printed-and-cap' | 'shared';
/** An alternative the refusal may suggest, only after it has been shown to work on this receipt. */
export type OfferRemedy = 'clear-printed' | 'remove-cap' | 'clear-printed-and-cap' | 'discounted-portions' | 'separate-uses';
export type OfferGuidance = { remedies: OfferRemedy[] };
export type OfferRefusal = { id: string; label: string; uses: number; reason: OfferRefusalReason; guidance?: OfferGuidance };

const labelOf = (adjustment: Adjustment) => adjustment.label?.trim() || 'This offer';
const inputs = (entry: Entry, adjustment: Adjustment) => canonicalJson(adjustment.scope.type === 'items'
  ? adjustment.scope.itemIds.map(id => { const item = entry.items.find(value => value.id === id); return [id, item?.amount ?? null, item?.quantity?.total ?? null]; }) : null);
const withoutSource = (adjustment: Adjustment) => canonicalJson({ ...adjustment, source: undefined });

/**
 * What largest remainder may give each line when `saving` is spread over lines weighted by price:
 * a part every admissible result gives (`fixed`), plus, where an exact tie for the last units may
 * go either way, `picks` further units to be given to distinct lines among `tied`, one each.
 * `count` (default 1) stands for that many identical splits.
 */
export type AdmissibleSplit = { fixed: Map<number, number>; tied: number[]; picks: number; count?: number };

export function admissibleSplit(saving: number, weights: Map<number, number>): AdmissibleSplit {
  const lines = [...weights.keys()];
  const fixed = new Map<number, number>(lines.map(line => [line, 0]));
  if (!saving || !lines.length) return { fixed, tied: [], picks: 0 };
  const total = lines.reduce((sum, line) => sum + BigInt(weights.get(line)!), BigInt(0));
  const weight = (line: number) => total > BigInt(0) ? BigInt(weights.get(line)!) : BigInt(1);
  const denominator = total > BigInt(0) ? total : BigInt(lines.length);
  const exact = lines.map(line => BigInt(saving) * weight(line));
  const remainders = exact.map(value => value % denominator);
  lines.forEach((line, k) => fixed.set(line, Number(exact[k] / denominator)));
  let left = saving - [...fixed.values()].reduce((sum, value) => sum + value, 0);
  const classes = [...new Set(remainders.filter(value => value > BigInt(0)))].sort((a, b) => (a > b ? -1 : a < b ? 1 : 0));
  for (const remainder of classes) {
    if (left <= 0) break;
    const members = lines.filter((_, k) => remainders[k] === remainder);
    // A whole class that fits gets its unit for certain; a class larger than what is left is the
    // one exact tie, and any `left` of its members may take the remaining units.
    if (members.length > left) return { fixed, tied: members, picks: left };
    for (const line of members) fixed.set(line, fixed.get(line)! + 1);
    left -= members.length;
  }
  return { fixed, tied: [], picks: 0 };
}

type TieGroup = { tied: number[]; picks: number; count: number };

/**
 * Maximum flow (Dinic, iterative) on a small layered network: source → tie groups → lines → sink.
 * Capacities are whole units. Returns the flow value.
 */
function maxFlow(nodes: number, edges: [number, number, number][], source: number, sink: number): number {
  const size = edges.length * 2;
  const to = new Int32Array(size), next = new Int32Array(size), cap = new Float64Array(size), head = new Int32Array(nodes).fill(-1);
  edges.forEach(([from, into, capacity], k) => {
    to[2 * k] = into; cap[2 * k] = capacity; next[2 * k] = head[from]; head[from] = 2 * k;
    to[2 * k + 1] = from; cap[2 * k + 1] = 0; next[2 * k + 1] = head[into]; head[into] = 2 * k + 1;
  });
  const level = new Int32Array(nodes), cursor = new Int32Array(nodes), queue = new Int32Array(nodes);
  let flow = 0;
  for (;;) {
    level.fill(-1); level[source] = 0;
    let read = 0, write = 0; queue[write++] = source;
    while (read < write) {
      const v = queue[read++];
      for (let e = head[v]; e !== -1; e = next[e]) if (cap[e] > 0 && level[to[e]] < 0) { level[to[e]] = level[v] + 1; queue[write++] = to[e]; }
    }
    if (level[sink] < 0) return flow;
    cursor.set(head);
    const path: number[] = [];
    let v = source;
    for (;;) {
      if (v === sink) {
        let push = Infinity;
        for (const e of path) push = Math.min(push, cap[e]);
        for (const e of path) { cap[e] -= push; cap[e ^ 1] += push; }
        flow += push;
        path.length = 0; v = source;
        continue;
      }
      let e = cursor[v];
      while (e !== -1 && !(cap[e] > 0 && level[to[e]] === level[v] + 1)) e = next[e];
      cursor[v] = e;
      if (e !== -1) { path.push(e); v = to[e]; continue; }
      // Dead end: no more augmenting paths through v in this phase.
      if (v === source) break;
      level[v] = -1;
      const back = path.pop()!;
      v = to[back ^ 1];
      cursor[v] = next[cursor[v]];
    }
  }
}

/**
 * Whether `parts` (line index to part) is exactly `fixed` plus one choice per tie group: each of a
 * group's `count` identical splits gives its `picks` units to distinct lines among `tied`, and each
 * line takes exactly the units its part leaves. Checking each line against its own lowest and highest
 * part is not enough: a tie resolved one way on a line and the other way on its neighbour can hand one
 * use two units and another none. `count` identical groups are one group sending `picks × count`
 * units, at most `count` to a line: any such assignment splits back into `count` choices of distinct
 * lines, by dealing each line's units to the copies in turn. Decided exactly by maximum flow.
 */
function admissibleWith(fixed: ReadonlyMap<number, number>, ties: readonly TieGroup[], parts: ReadonlyMap<number, number>): boolean {
  const need = new Map<number, number>();
  for (const [line, part] of parts) need.set(line, part);
  for (const [line, part] of fixed) need.set(line, (need.get(line) ?? 0) - part);
  let leftover = 0;
  for (const value of need.values()) { if (value < 0 || !Number.isSafeInteger(value)) return false; leftover += value; }
  const required = ties.reduce((sum, group) => sum + group.picks * group.count, 0);
  if (leftover !== required) return false;
  if (!required) return true;
  const lines = [...need.keys()].filter(line => need.get(line)! > 0);
  const node = new Map(lines.map((line, k) => [line, 2 + ties.length + k]));
  const edges: [number, number, number][] = [];
  ties.forEach((group, g) => {
    edges.push([0, 2 + g, group.picks * group.count]);
    for (const line of group.tied) if (node.has(line)) edges.push([2 + g, node.get(line)!, group.count]);
  });
  for (const line of lines) edges.push([node.get(line)!, 1, need.get(line)!]);
  return maxFlow(2 + ties.length + lines.length, edges, 0, 1) === required;
}

/** Whether `parts` is the sum of one admissible split per entry of `splits`, chosen together. */
export function jointlyAdmissible(splits: readonly AdmissibleSplit[], parts: ReadonlyMap<number, number>): boolean {
  const fixed = new Map<number, number>();
  const ties: TieGroup[] = [];
  for (const split of splits) {
    const count = split.count ?? 1;
    for (const [line, part] of split.fixed) fixed.set(line, (fixed.get(line) ?? 0) + part * count);
    if (split.picks) ties.push({ tied: split.tied, picks: split.picks, count });
  }
  return admissibleWith(fixed, ties, parts);
}

/**
 * What one offer's uses mean, aggregated as the calculator reports them: the sum of the uses'
 * savings, the offer's own calculated saving, the parts every admissible split gives (summed), and
 * each distinct unresolved tie with how many uses share it. Nothing per use is kept.
 */
class OfferEvidence implements OfferUseSink {
  uses = 0;
  uncapped = 0;
  calculated: number | undefined;
  readonly fixed = new Map<number, number>();
  private readonly ties = new Map<string, TieGroup>();
  private readonly pooled: Map<number, number> | undefined;

  constructor(private readonly basis: 'portions' | 'reward' | 'promotion') {
    if (basis === 'promotion') this.pooled = new Map();
  }

  use(portions: readonly TracedPortion[], reward: readonly TracedPortion[], saving: number) {
    this.uses++;
    this.uncapped += saving;
    if (this.pooled) {
      for (const { line, price } of portions) this.pooled.set(line, (this.pooled.get(line) ?? 0) + price);
      return;
    }
    const group = this.basis === 'reward' ? reward : portions;
    if (!saving || !group.length) return;
    const first = group[0].line;
    let single = true;
    for (let k = 1; k < group.length && single; k++) single = group[k].line === first;
    // A use on one line gives that line its whole saving, whatever the weights.
    if (single) { this.fixed.set(first, (this.fixed.get(first) ?? 0) + saving); return; }
    const weights = new Map<number, number>();
    for (const { line, price } of group) weights.set(line, (weights.get(line) ?? 0) + price);
    this.add(admissibleSplit(saving, weights));
  }

  done(calculated: number) {
    this.calculated = calculated;
    // D01: the total over all the promotion's items, by price.
    if (this.pooled) this.add(admissibleSplit(this.uncapped, this.pooled));
  }

  private add(split: AdmissibleSplit) {
    for (const [line, part] of split.fixed) if (part) this.fixed.set(line, (this.fixed.get(line) ?? 0) + part);
    if (!split.picks) return;
    const tied = [...split.tied].sort((a, b) => a - b);
    const key = `${split.picks}|${tied.join(',')}`;
    const group = this.ties.get(key);
    if (group) group.count++;
    else this.ties.set(key, { tied, picks: split.picks, count: 1 });
  }

  admits(parts: ReadonlyMap<number, number>) { return admissibleWith(this.fixed, [...this.ties.values()], parts); }
}

const basisOf = (adjustment: Adjustment) => promotionSharing(adjustment) ? 'promotion' : adjustment.rewardOnly ? 'reward' : 'portions';
const candidateOffer = (adjustment: Adjustment) => repeatableOffer(adjustment.rule) && adjustment.scope.type === 'items';
const lineIndex = (entry: Entry) => new Map(entry.items.map((item, index) => [item.id, index] as const).reverse());

/** Why this offer's result is not what it means, or undefined when it is. Each condition stands alone. */
function verdict(adjustment: Adjustment, lines: Map<string | undefined, number>, result: AppliedAdjustment | undefined, evidence: OfferEvidence | undefined): OfferRefusalReason | undefined {
  if (!result || !evidence || evidence.uses < 2 || adjustment.scope.type !== 'items') return undefined;
  const uncapped = evidence.uncapped;
  const calculated = evidence.calculated ?? uncapped;
  // 1. The offer's own saving against its uses: a binding maximum.
  const capBinds = calculated !== uncapped;
  // 2. The saving applied against the offer's own saving: a printed amount that differs.
  const printedDiffers = result.amount !== calculated;
  if (capBinds && printedDiffers) return adjustment.printedAmount !== undefined ? 'printed-and-cap' : 'shared';
  if (capBinds) return 'cap';
  if (printedDiffers) return adjustment.printedAmount !== undefined ? 'printed' : 'shared';
  // 3. The line parts against every use's admissible splits, chosen together.
  const parts = new Map<number, number>();
  let total = 0;
  for (const itemId of new Set(adjustment.scope.itemIds)) {
    const line = lines.get(itemId);
    if (line === undefined) return 'shared';
    const part = result.allocation?.[itemId] ?? 0;
    parts.set(line, (parts.get(line) ?? 0) + part);
    total += part;
  }
  if (total !== uncapped) return 'shared';
  return evidence.admits(parts) ? undefined : 'shared';
}

type Assessment = { refusals: OfferRefusal[]; applied: AppliedAdjustment[]; errors: string[]; evidence: Map<string, OfferEvidence> };

/** One calculation of the receipt, tracing every repeatable item offer, and each one's verdict. */
function assess(entry: Entry, adjustments: readonly Adjustment[] = entry.adjustments ?? []): Assessment {
  const candidates = adjustments.filter(candidateOffer);
  const wanted = new Map(candidates.map(adjustment => [adjustment.id, adjustment]));
  const evidence = new Map<string, OfferEvidence>();
  const { applied, errors } = applyAdjustments(entry.items, adjustments, entry.currency, {
    offerUses: id => {
      const adjustment = wanted.get(id);
      if (!adjustment) return undefined;
      const sink = new OfferEvidence(basisOf(adjustment));
      evidence.set(id, sink);
      return sink;
    },
  });
  const lines = lineIndex(entry);
  const refusals = candidates.flatMap(adjustment => {
    const result = applied.find(value => value.id === adjustment.id);
    const reason = verdict(adjustment, lines, result, evidence.get(adjustment.id));
    return reason ? [{ id: adjustment.id, label: labelOf(adjustment), uses: result?.uses ?? evidence.get(adjustment.id)!.uses, reason }] : [];
  });
  return { refusals, applied, errors, evidence };
}

/** Offers on this receipt used more than once whose result is not what the offer means. */
export function misallocatedOffers(entry: Entry): OfferRefusal[] {
  return entry.adjustments?.some(candidateOffer) ? assess(entry).refusals : [];
}

/** The previous version's calculation, worked out at most once per write. */
type History = { previous?: Entry; before?: AppliedAdjustment[] };

/**
 * Whether this misallocated offer is new or financially changed, so the write must refuse it. An
 * offer already on the previous version of this same entry is kept only when its record, its
 * qualifying lines and its whole result are exactly as stored, so retaining the adjustment ID never
 * carries a financial change through. A copy, a moved record or a different entry is new.
 */
function refusable(entry: Entry, applied: readonly AppliedAdjustment[], id: string, history: History, budget?: GuidanceBudget): boolean {
  const { previous } = history;
  const now = entry.adjustments!.find(value => value.id === id)!;
  const old = previous?.adjustments?.find(value => value.id === id);
  if (!old || withoutSource(old) !== withoutSource(now)) return true;
  // Its qualifying lines are inputs too: a new price or quantity is a financial change even
  // when this offer's own parts happen to come out the same.
  if (inputs(entry, now) !== inputs(previous!, old)) return true;
  // From guidance, the previous version is calculated only within the budget; if it cannot be, the
  // offer counts as refused, so the remedy is not offered.
  const calculatePrevious = () => applyAdjustments(previous!.items, previous!.adjustments, previous!.currency).applied;
  history.before ??= budget ? budget.run(previous!, calculatePrevious) : calculatePrevious();
  if (!history.before) return true;
  const result = (list: readonly AppliedAdjustment[]) => canonicalJson(list.find(value => value.id === id) ?? null);
  return result(history.before) !== result(applied);
}

type Checked = { base: Assessment; refusals: OfferRefusal[] };

/** The mandatory check: one calculation of the receipt, plus the previous version's only if needed. */
function check(entry: Entry, history: History): Checked | undefined {
  if (!entry.adjustments?.some(candidateOffer)) return undefined;
  const base = assess(entry);
  return { base, refusals: base.refusals.filter(refusal => refusable(entry, base.applied, refusal.id, history)) };
}

/**
 * The offers a write may not create or change: the mandatory financial validation, with no guidance.
 * An affected offer already on the previous version of this same entry is allowed only when its
 * record and its resulting amounts, parts and uses are exactly as stored.
 */
export function offerContainmentRefusals(entry: Entry, previous?: Entry): OfferRefusal[] {
  return check(entry, { previous })?.refusals ?? [];
}

/**
 * Guidance is optional and has a fixed budget. It is worked out only when one calculation of the
 * receipt is small: at most this many portions × adjustments, far below the 40,000 portions × 20
 * adjustments a receipt may hold. Within that it costs at most three further calculations (one direct
 * change, the uses' lines, and their separate offers), for the first refusal only, and each of those
 * runs only if the receipt it calculates, replacement adjustments included, is within the same limit
 * (GuidanceBudget). Beyond it, or where no remedy is shown to work, the refusal names its reason and suggests
 * nothing.
 */
export const GUIDANCE_WORK_LIMIT = 5_000;

/** An upper bound on one calculation's work: every portion of every line, for every adjustment. */
export function calculationSize(entry: Entry): number {
  const portions = entry.items.reduce((sum, item) => sum + (item.quantity?.total ?? 1), 0);
  return portions * Math.max(1, entry.adjustments?.length ?? 0);
}

/**
 * The only way guidance may calculate a receipt. Each optional calculation states the receipt it
 * would calculate, with the adjustments it would actually hold (a replacement counts its own
 * adjustments, so splitting one offer into its uses is projected at its full size), and runs only if
 * that projected size is within the limit. Otherwise it does not run and the remedy is not offered.
 */
export type GuidanceBudget = { limit: number; run<T>(entry: Entry, calculation: () => T): T | undefined };

export function guidanceBudget(limit = GUIDANCE_WORK_LIMIT): GuidanceBudget {
  return { limit, run: (entry, calculation) => calculationSize(entry) <= limit ? calculation() : undefined };
}

/** Whether `after` has no error that `before` did not already have (as a multiset). */
function noNewErrors(before: readonly string[], after: readonly string[]) {
  const counts = new Map<string, number>();
  for (const error of before) counts.set(error, (counts.get(error) ?? 0) + 1);
  return after.every(error => { const left = counts.get(error) ?? 0; counts.set(error, left - 1); return left > 0; });
}

/**
 * Whether replacing `original` with `replacements` gives a receipt the write would accept as far as
 * this change goes, judged on the whole changed receipt in one calculation: valid records within
 * the adjustment limit, no new calculation error, every replacement applied, no replacement
 * refused, and no other offer newly refused. That includes a later or overlapping offer whose
 * result the change moves, and a historical offer that would no longer be exactly as stored. An
 * offer the write already refuses for its own reasons is not counted against the change.
 */
function works(budget: GuidanceBudget, entry: Entry, history: History, checked: Checked, original: Adjustment, replacements: Adjustment[], extra?: (applied: readonly AppliedAdjustment[]) => boolean): boolean {
  const adjustments = entry.adjustments!.flatMap(value => value === original ? replacements : [value]);
  if (adjustments.length > MAX_ADJUSTMENTS || !replacements.every(value => adjustmentSchema.safeParse(value).success)) return false;
  if (new Set(adjustments.map(value => value.id)).size !== adjustments.length) return false;
  const changed: Entry = { ...entry, adjustments };
  // Projected on the changed receipt, with its replacement adjustments, before anything runs.
  const after = budget.run(changed, () => assess(changed));
  if (!after) return false;
  if (!noNewErrors(checked.base.errors, after.errors)) return false;
  if (!replacements.every(value => after.applied.some(result => result.id === value.id))) return false;
  const already = new Set(checked.refusals.map(refusal => refusal.id).filter(id => id !== original.id));
  if (after.refusals.some(refusal => !already.has(refusal.id) && refusable(changed, after.applied, refusal.id, history, budget))) return false;
  return !extra || extra(after.applied);
}

/**
 * The one direct change that answers this refusal's reason, if there is one, chosen from the
 * evidence already gathered. No search.
 */
function directChange(adjustment: Adjustment, reason: OfferRefusalReason, uncapped: number): [OfferRemedy, Adjustment] | undefined {
  const rule = adjustment.rule!;
  const printed = adjustment.printedAmount;
  const withoutCap = { ...rule, cap: undefined };
  if (reason === 'printed' && printed !== undefined) return ['clear-printed', { ...adjustment, printedAmount: undefined }];
  if (reason === 'cap' || reason === 'printed-and-cap') {
    if (printed === undefined) return reason === 'cap' ? ['remove-cap', { ...adjustment, rule: withoutCap }] : undefined;
    // A printed saving equal to the uses' total stands once the maximum goes; any other printed
    // saving would still differ, so both are named.
    return printed === uncapped ? ['remove-cap', { ...adjustment, rule: withoutCap }]
      : ['clear-printed-and-cap', { ...adjustment, printedAmount: undefined, rule: withoutCap }];
  }
  if (reason === 'shared' && rule.cheapest && !adjustment.rewardOnly && !adjustment.allocation) return ['discounted-portions', { ...adjustment, rewardOnly: true }];
  return undefined;
}

/** Each use's lines and portion counts, from one calculation. */
function usesOf(entry: Entry, adjustment: Adjustment): Map<number, number>[] {
  const uses: Map<number, number>[] = [];
  applyAdjustments(entry.items, entry.adjustments, entry.currency, {
    offerUses: id => id !== adjustment.id ? undefined : {
      use: portions => { const counts = new Map<number, number>(); for (const { line } of portions) counts.set(line, (counts.get(line) ?? 0) + 1); uses.push(counts); },
      done: () => undefined,
    },
  });
  return uses;
}

/**
 * Optional guidance for the first refusal, within GUIDANCE_WORK_LIMIT. At most two remedies are
 * tried, each built directly from the refusal and checked on the whole changed receipt: the direct
 * change for its reason, and, only when the offer's own saving stands (a `shared` refusal) and the
 * uses fit within the adjustment limit, each use as its own offer. A printed saving or a maximum
 * cannot be kept by separate uses, so they are not suggested for those refusals.
 */
function guidanceFor(entry: Entry, history: History, checked: Checked, budget: GuidanceBudget): OfferGuidance | undefined {
  if (calculationSize(entry) > budget.limit) return undefined;
  const refusal = checked.refusals[0];
  const adjustment = entry.adjustments!.find(value => value.id === refusal.id)!;
  const remedies: OfferRemedy[] = [];
  const direct = directChange(adjustment, refusal.reason, checked.base.evidence.get(adjustment.id)!.uncapped);
  if (direct && works(budget, entry, history, checked, adjustment, [direct[1]])) remedies.push(direct[0]);
  if (refusal.reason === 'shared' && entry.adjustments!.length - 1 + refusal.uses <= MAX_ADJUSTMENTS) {
    const ids = entry.items.map(item => item.id!);
    // Each new offer gets its own overlap letter, as the editor gives every offer one.
    const taken: Adjustment[] = entry.adjustments!.filter(value => value !== adjustment);
    // The replacement holds one offer per use in place of this one: project it before any calculation.
    const projected: Entry = { ...entry, adjustments: [...entry.adjustments!.filter(value => value !== adjustment), ...Array<Adjustment>(refusal.uses).fill(adjustment)] };
    const uses = budget.run(projected, () => usesOf(entry, adjustment)) ?? [];
    const separate = uses.map((counts, k): Adjustment => {
      const value: Adjustment = {
        ...adjustment, id: `${adjustment.id}-use-${k + 1}`.slice(-100), printedAmount: undefined, allocation: undefined, source: undefined, sourceLineIndex: undefined,
        group: adjustment.group === undefined ? undefined : nextOfferLetter(taken),
        scope: { type: 'items', itemIds: [...counts.keys()].map(line => ids[line]), portions: Object.fromEntries([...counts].map(([line, count]) => [ids[line], count])) },
      };
      taken.push(value);
      return value;
    });
    if (separate.length === refusal.uses && works(budget, entry, history, checked, adjustment, separate, applied => separate.every(value => applied.find(result => result.id === value.id)?.uses === 1))) {
      remedies.push('separate-uses');
    }
  }
  return { remedies };
}

/**
 * The refusals with optional guidance on the first, for its message. The mandatory check is the
 * same as offerContainmentRefusals; guidance never changes which offers are refused.
 */
export function explainedOfferRefusals(entry: Entry, previous?: Entry, budget: GuidanceBudget = guidanceBudget()): OfferRefusal[] {
  const history: History = { previous };
  const checked = check(entry, history);
  if (!checked?.refusals.length) return [];
  const guidance = guidanceFor(entry, history, checked, budget);
  const [first, ...rest] = checked.refusals;
  return [guidance ? { ...first, guidance } : first, ...rest];
}

/** Stable phrase in every refusal. The oracle attributes refusals by it. */
export const OFFER_CONTAINMENT_PHRASE = 'TripTab can’t yet keep each use’s saving with its own items';

const REASONS: Record<OfferRefusalReason, string> = {
  printed: ' and its printed saving differs from the offer’s own calculation, so ',
  cap: ' and its maximum saving applies, so ',
  'printed-and-cap': ', its printed saving differs from the offer’s own calculation and its maximum saving applies, so ',
  shared: ', and with this split ',
};
const REMEDIES: Record<OfferRemedy, string> = {
  'clear-printed': 'clear the printed saving',
  'remove-cap': 'remove the maximum saving',
  'clear-printed-and-cap': 'clear the printed saving and remove the maximum saving',
  'discounted-portions': 'choose Give saving to discounted portions',
  'separate-uses': 'add each use as its own offer on just its items',
};

/** The reason, and a remedy only where one was shown to work on this receipt. */
export function offerContainmentMessage(refusals: readonly OfferRefusal[]): string {
  const [first] = refusals;
  const name = refusals.length > 1 ? `${first.label} and ${refusals.length - 1} more` : first.label;
  const statement = `“${name}” is used ${first.uses} times on this receipt${REASONS[first.reason]}${OFFER_CONTAINMENT_PHRASE}.`;
  const remedies = first.guidance?.remedies ?? [];
  if (!remedies.length) return statement;
  const text = remedies.map(remedy => REMEDIES[remedy]).join(', or ');
  return `${statement} ${text[0].toUpperCase()}${text.slice(1)}.`;
}

/** The refusal message, or undefined when every offer on the entry may be written. */
export function offerContainmentError(entry: Entry, previous?: Entry): string | undefined {
  const refusals = explainedOfferRefusals(entry, previous);
  return refusals.length ? offerContainmentMessage(refusals) : undefined;
}
