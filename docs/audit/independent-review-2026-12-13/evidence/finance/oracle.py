#!/usr/bin/env python3
"""Independent exact-arithmetic oracle for TripTab allocations.

It shares no code with TripTab and does not copy its rounding. For every fixture it derives the
exact rational entitlement of each person from the stated inputs. The rules are written out below.
It then judges TripTab's integer results (from run_triptab.mts) against that entitlement.

Stated-intent model (the policy assumptions are listed so a reader can disagree with them):
  * Item weights: unit allocations if given, else the item's percentages, else each person's weight
    (trip "counts as" weight, default 1).
  * An item-scoped fixed discount reduces the chosen lines in proportion to their current net price,
    exactly (no per-line rounding).
  * A receipt-scoped percentage discount or charge is a printed receipt amount: base x percent, rounded
    half up to a receipt minor unit.
  * Tax, tip, receipt discounts and receipt charges are shared in proportion to each person's item
    subtotal. A whole-receipt percentage split instead divides the final total by its percentages.
  * A named ("memberSplit") adjustment belongs only to the named people: equal means amount/k each,
    exactly. Exact means the given amounts.
  * FX: the settlement total C is either the bank charge or receipt total x decimal rate rounded to the
    settlement quantum. Each person's exact entitlement is C x (their receipt entitlement / receipt total).
  * Zero-decimal settlement currencies (JPY, KRW, VND, ISK, CLP) settle in whole units (quantum 100
    hundredths).
Admissible result: each share is the floor or the ceiling of its exact entitlement, in quanta, and the
shares sum to C. Any other result moves money between people beyond unavoidable rounding.
"""
import json, sys
from fractions import Fraction as F
from decimal import Decimal
from collections import defaultdict, Counter
import math

ZERO_DEC = {"JPY", "KRW", "VND", "ISK", "CLP"}
import os
LINE_POLICY = os.environ.get("LINE_POLICY", "printed")
MAX_AMOUNT = 100_000_000

def dec(x):
    # exact decimal value of a JSON number as written (shortest round-trip repr, as JS Number#toString)
    return F(Decimal(repr(x))) if isinstance(x, float) else F(x)

def half_up(x: F) -> int:
    return math.floor(x + F(1, 2))

def entitlements(trip, intent):
    e = trip["expenses"][0]
    members = trip["members"]
    ids = [m["id"] for m in members]
    mweight = {m["id"]: m.get("weight", 1) for m in members}
    items = e["items"]
    net = [F(it["amount"]) for it in items]
    adjs = e.get("adjustments", [])
    # 1. item-scoped adjustments, list order. Policy LINE_POLICY:
    #    "exact"   - spread exactly in proportion to price (no per-line rounding)
    #    "printed" - whole minor units per line, largest remainder, ties by line order (a receipt prints
    #                whole-penny line discounts; this is a legitimate rounding, so judged as the main policy)
    for a in adjs:
        if a["scope"]["type"] != "items":
            continue
        idx = [i for i, it in enumerate(items) if it["id"] in a["scope"]["itemIds"]]
        prices = [F(items[i]["amount"]) for i in idx]
        base = sum(prices)
        amount = F(a["amount"]) if "amount" in a else base * dec(a["percent"]) / 100
        sign = -1 if a["kind"] == "discount" else 1
        if LINE_POLICY == "exact" or not base:
            parts = [amount * pr / base if base else F(0) for pr in prices]
        else:
            quotas = [amount * pr / base for pr in prices]
            parts = [F(math.floor(x)) for x in quotas]
            left = int(amount - sum(parts))
            order = sorted(range(len(quotas)), key=lambda k: (-(quotas[k] - math.floor(quotas[k])), k))
            for k in order[:left]:
                parts[k] += 1
        for i, part in zip(idx, parts):
            net[i] += sign * part
    # 2. receipt-scoped adjustments, list order
    receipt_delta = F(0)
    named = defaultdict(F)
    named_total = F(0)
    for a in adjs:
        if a["scope"]["type"] != "receipt":
            continue
        base = sum(net) + receipt_delta
        amount = F(a["amount"]) if "amount" in a else F(half_up(max(base, 0) * dec(a["percent"]) / 100))
        sign = -1 if a["kind"] == "discount" else 1
        split = a.get("memberSplit")
        if split:
            named_total += sign * amount
            if split["mode"] == "equal":
                for mid in split["memberIds"]:
                    named[mid] += sign * amount / len(split["memberIds"])
            else:
                for mid, part in split["amounts"].items():
                    named[mid] += sign * F(part)
        else:
            receipt_delta += sign * amount
    proportional = sum(net) + receipt_delta + e.get("tax", 0) + e.get("tip", 0) - e.get("discount", 0)
    # person item subtotals
    sub = defaultdict(F)
    for it, n in zip(items, net):
        if "units" in it:
            w = {mid: dec(it["units"]["allocations"][mid]) for mid in it["members"]}
        elif "percentages" in it:
            w = {mid: dec(it["percentages"][mid]) for mid in it["members"]}
        else:
            w = {mid: F(mweight[mid]) for mid in it["members"]}
        W = sum(w.values())
        for mid, wi in w.items():
            sub[mid] += n * wi / W
    r = {mid: F(0) for mid in ids}
    if "percentages" in e:
        for mid, p in e["percentages"].items():
            r[mid] += proportional * dec(p) / 100
    else:
        S = sum(sub.values())
        if not S:
            # nothing left on the items: receipt-level amounts are shared by the people on the receipt,
            # by their "counts as" weight
            on = {mid for it in items for mid in it["members"]}
            sub = defaultdict(F, {mid: F(mweight[mid]) for mid in ids if mid in on})
            S = sum(sub.values())
        for mid in ids:
            r[mid] += proportional * sub[mid] / S if S else 0
    for mid, v in named.items():
        r[mid] += v
    T = proportional + named_total
    return r, T

def judge(fixture, out):
    trip = fixture["trip"]
    e = trip["expenses"][0]
    ids = [m["id"] for m in trip["members"]]
    tc, rc = trip["currency"], e["currency"]
    Q = 100 if tc in ZERO_DEC else 1
    r, T = entitlements(trip, fixture.get("intent", {}))
    res = {"kind": fixture["kind"], "index": out["index"], "rule": out.get("rule")}
    C = out["total"]
    # converted total check
    if rc == tc:
        exactC = T
    elif "bankAmount" in e:
        exactC = F(e["bankAmount"])
    else:
        exactC = T * F(Decimal(fixture["intent"]["rate_text"]))
    res["total_dev_quanta"] = float((F(C) - exactC) / Q)
    res["total_ok"] = abs(F(C) - exactC) <= F(Q, 2)
    s = out["shares"]
    res["conserved"] = sum(s) == C
    q = [F(C) * r[mid] / T if T else F(0) for mid in ids]
    devs = [F(si) - qi for si, qi in zip(s, q)]
    res["max_dev_quanta"] = float(max(abs(d) for d in devs) / Q)
    adm = []
    for si, qi in zip(s, q):
        lo, hi = math.floor(qi / Q) * Q, math.ceil(qi / Q) * Q
        adm.append(si in (lo, hi))
    res["admissible"] = all(adm)
    res["multiple_of_quantum"] = all(si % Q == 0 for si in s)
    # largest-remainder consistency (ceil given to someone with a strictly smaller fraction than a floored person)
    fr = [(qi / Q) - math.floor(qi / Q) for qi in q]
    ups = [i for i, (si, qi) in enumerate(zip(s, q)) if si > qi]
    downs = [i for i, (si, qi) in enumerate(zip(s, q)) if si < qi]
    res["lr_violation"] = any(fr[u] < fr[d] for u in ups for d in downs)
    # stated intent: equal among everyone (whole-bill "Split equally" stored as 2dp percentages)
    if "equal_among" in fixture.get("intent", {}):
        n = len(fixture["intent"]["equal_among"])
        eq = F(C, n)
        d_eq = [F(si) - eq for si in s]
        res["equal_intent_max_dev_quanta"] = float(max(abs(d) for d in d_eq) / Q)
        res["equal_intent_first_member_overpays"] = float(d_eq[0] / Q)
        res["equal_intent_admissible"] = all(si in (math.floor(eq / Q) * Q, math.ceil(eq / Q) * Q) for si in s)
    # settlement checks on TripTab's own balances/settlements
    bal = out["balances"]
    res["balances_sum_zero"] = sum(bal) == 0
    remaining = dict(zip(ids, bal))
    for t in out["settlements"]:
        remaining[t["from"]] += t["amount"]
        remaining[t["to"]] -= t["amount"]
    res["settlements_clear"] = all(v == 0 for v in remaining.values())
    res["transfers_recordable"] = all(0 < t["amount"] <= MAX_AMOUNT and t["amount"] % Q == 0 for t in out["settlements"])
    res["transfer_count_ok"] = len(out["settlements"]) <= max(len(ids) - 1, 0)
    if "permutedShares" in out:
        res["permuted_changed"] = out["permutedShares"] != s
        res["permuted_rule_kept"] = out.get("permutedRule") == out.get("rule")
        res["permuted_max_move_quanta"] = max(abs(a - b) for a, b in zip(out["permutedShares"], s)) / Q
    res["add_traveller_refused"] = out.get("addTraveller") not in (None, "accepted")
    res["shares"], res["exact"] = s, [str(x) for x in q]
    return res

def main(fixture_path, result_path):
    fixtures = [json.loads(l) for l in open(fixture_path)]
    results = [json.loads(l) for l in open(result_path)]
    rows = []
    errors = Counter()
    for out in results:
        fixture = fixtures[out["index"]]
        if "validationError" in out or "calcError" in out:
            errors[(fixture["kind"], (out.get("validationError") or "CALC " + out["calcError"]).split("\n")[0][:100])] += 1
            continue
        rows.append(judge(fixture, out))
    return rows, errors

if __name__ == "__main__":
    allrows, allerrors = [], Counter()
    for pair in sys.argv[1:]:
        fp, rp = pair.split(":")
        rows, errors = main(fp, rp)
        for row in rows:
            row["source"] = fp
        allrows += rows
        allerrors += errors
    by = defaultdict(list)
    for row in allrows:
        by[row["kind"]].append(row)
    keys = ["n", "conserved", "total_ok", "admissible", "multiple_of_quantum", "lr_violation", "max_dev_q",
            "settle_clear", "recordable", "perm_changed", "add_refused"]
    print("| kind | rule(s) | " + " | ".join(keys) + " |")
    print("|" + "---|" * (len(keys) + 2))
    for kind, rs in by.items():
        rules = ",".join(sorted({str(r["rule"]) for r in rs}))
        perm = [r for r in rs if "permuted_changed" in r]
        print(f"| {kind} | {rules} | {len(rs)} | {sum(r['conserved'] for r in rs)} | {sum(r['total_ok'] for r in rs)} | "
              f"{sum(r['admissible'] for r in rs)} | {sum(r['multiple_of_quantum'] for r in rs)} | {sum(r['lr_violation'] for r in rs)} | "
              f"{max(r['max_dev_quanta'] for r in rs):.3f} | {sum(r['settlements_clear'] for r in rs)} | {sum(r['transfers_recordable'] for r in rs)} | "
              f"{sum(r['permuted_changed'] for r in perm)}/{len(perm)} | {sum(r['add_traveller_refused'] for r in rs)} |")
    eq = by.get("receipt_pct_equal_intent", [])
    if eq:
        print()
        print(f"Whole-bill 'Split equally' intent (n={len(eq)}): admissible vs equal intent "
              f"{sum(r['equal_intent_admissible'] for r in eq)}/{len(eq)}; max deviation from equal "
              f"{max(r['equal_intent_max_dev_quanta'] for r in eq):.2f} quanta; first member overpays in "
              f"{sum(r['equal_intent_first_member_overpays'] > 0.5 for r in eq)} cases (by > 0.5 quantum)")
    print()
    print("Input refusals by TripTab (not judged):")
    for (kind, msg), n in sorted(allerrors.items(), key=str):
        print(f"  {n:4d}  {kind}: {msg}")
    with open("oracle_rows.jsonl", "w") as fh:
        for row in allrows:
            fh.write(json.dumps(row) + "\n")
