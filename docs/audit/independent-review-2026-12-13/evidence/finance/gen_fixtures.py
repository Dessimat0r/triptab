#!/usr/bin/env python3
"""Independent fixture generator for the TripTab financial cross-check.

Writes one JSON object per line: {"kind", "seed", "trip", "intent"}.
`trip` is a TripTab ledger trip (inputs only). `intent` records what the person meant
(for example "equal" for a whole-bill split chosen as "Split equally").
Uses no TripTab code. Amounts are integer hundredths of the major unit, as in TripTab.
"""
import json, random, sys
from decimal import Decimal

ZERO_DEC = {"JPY", "KRW", "VND", "ISK", "CLP"}

def amount(rng, lo=1, hi=200_000, currency="GBP"):
    # log-uniform pence; whole units for zero-decimal currencies
    import math
    v = int(math.exp(rng.uniform(math.log(lo), math.log(hi))))
    if currency in ZERO_DEC:
        v = max(100, (v // 100) * 100)
    return max(1, v)

def pct_split(rng, n):
    # n positive 2dp percentages summing to exactly 100.00 (basis points)
    cuts = sorted(rng.sample(range(1, 10000), n - 1)) if n > 1 else []
    bps = [b - a for a, b in zip([0] + cuts, cuts + [10000])]
    return [b / 100 for b in bps]

def unit_split(rng, n, total_units_micro):
    cuts = sorted(rng.sample(range(1, total_units_micro), n - 1)) if n > 1 else []
    parts = [b - a for a, b in zip([0] + cuts, cuts + [total_units_micro])]
    return parts

def micro_str(m):
    return str(Decimal(m) / Decimal(1_000_000)).rstrip("0").rstrip(".") if "." in str(Decimal(m) / Decimal(1_000_000)) else str(Decimal(m) / Decimal(1_000_000))

def members(rng, n, weighted=False):
    out = []
    for i in range(n):
        m = {"id": f"m{i:02d}-{rng.randrange(16**6):06x}", "name": f"P{i}"}
        if weighted and rng.random() < 0.5:
            m["weight"] = rng.randint(2, 4)
        out.append(m)
    return out

def base_expense(rng, eid, currency, payer, items, **extra):
    e = {"id": eid, "title": "E" + eid[-4:], "date": "2026-10-01", "currency": currency, "payer": payer,
         "tax": 0, "tip": 0, "discount": 0, "items": items}
    e.update(extra)
    return e

MID = {("EUR","GBP"): 0.85, ("USD","GBP"): 0.78, ("JPY","GBP"): 0.0052, ("CHF","GBP"): 0.9,
       ("GBP","JPY"): 190.0, ("EUR","JPY"): 160.0, ("EUR","VND"): 27500.0}

def rate_text(rng, src, dst):
    # realistic mid rate, perturbed, written with 2-6 significant decimals as a person/provider would
    mid = MID[(src, dst)] * rng.uniform(0.9, 1.1)
    dp = rng.randint(2, 6)
    if mid < 0.1: dp = rng.randint(4, 7)
    text = f"{mid:.{dp}f}".rstrip("0").rstrip(".")
    return text

def make(kind, rng, idx):
    trip_ccy = "GBP"
    receipt_ccy = "GBP"
    intent = {}
    n = rng.randint(2, 9)
    weighted = kind == "weighted"
    ms = members(rng, n, weighted)
    ids = [m["id"] for m in ms]
    payer = rng.choice(ids)
    eid = f"e{idx:06d}-{rng.randrange(16**8):08x}"
    extra = {}
    if kind in ("fx", "fx_bank", "fx_named"):
        receipt_ccy = rng.choice(["EUR", "USD", "JPY", "CHF"])
    if kind == "jpy_settle":
        trip_ccy = "JPY"; receipt_ccy = rng.choice(["JPY", "EUR", "GBP"])
    if kind == "vnd_settle":
        trip_ccy = "VND"; receipt_ccy = "EUR"
    def subset(k_min=1):
        k = rng.randint(k_min, n)
        chosen = set(rng.sample(ids, k))
        return [i for i in ids if i in chosen]  # trip-member order, as the UI produces
    items = []
    n_items = 1 if kind in ("equal", "receipt_pct_equal_intent") else rng.randint(1, 6)
    hi = 300_000 if trip_ccy != "VND" else 20_000
    for j in range(n_items):
        mem = ids[:] if kind == "receipt_pct_equal_intent" else subset()
        it = {"id": f"{eid}-i{j}", "name": f"item{j}", "amount": amount(rng, 1, hi, receipt_ccy), "members": mem}
        if kind == "item_pct":
            it["percentages"] = dict(zip(mem, pct_split(rng, len(mem))))
        if kind == "units":
            total_micro = rng.randint(len(mem), 12) * 1_000_000 + rng.choice([0, 500_000, 250_000, 333_333])
            parts = unit_split(rng, len(mem), total_micro)
            it["units"] = {"total": total_micro / 1_000_000, "allocations": {m: p / 1_000_000 for m, p in zip(mem, parts)}}
        items.append(it)
    if kind == "mixed_scalars":
        extra["tax"] = rng.randint(0, 3000); extra["tip"] = rng.randint(0, 3000)
        extra["discount"] = rng.randint(0, min(2000, sum(i["amount"] for i in items) // 2))
    if kind == "receipt_pct":
        sel = subset()
        extra["percentages"] = dict(zip(sel, pct_split(rng, len(sel))))
    if kind == "receipt_pct_equal_intent":
        # What the UI stores for Whole bill + Split equally (equalPercentages in components/share-split.tsx),
        # re-derived independently: largest remainder of 10000 bp over n, first members get the extra bp.
        q, r = divmod(10000, n)
        bps = [q + (1 if i < r else 0) for i in range(n)]
        extra["percentages"] = {m: b / 100 for m, b in zip(ids, bps)}
        intent["equal_among"] = ids
    if kind == "adjust_items":
        scope = [it["id"] for it in items if rng.random() < 0.7] or [items[0]["id"]]
        base = sum(it["amount"] for it in items if it["id"] in scope)
        adjs = [{"id": f"{eid}-a0", "kind": "discount", "amount": max(1, base // rng.randint(3, 10)), "scope": {"type": "items", "itemIds": scope}}]
        if rng.random() < 0.5:
            adjs.append({"id": f"{eid}-a1", "kind": "discount", "percent": rng.choice([5, 10, 12.5, 15]), "scope": {"type": "receipt"}})
        if rng.random() < 0.5:
            adjs.append({"id": f"{eid}-a2", "kind": "charge", "amount": rng.randint(1, 2000), "scope": {"type": "receipt"}})
        extra["adjustments"] = adjs
    if kind in ("named", "fx_named", "vnd_settle"):
        named = subset()
        amt = rng.randint(1, 1500) if kind != "vnd_settle" else rng.randint(1, 15)
        if receipt_ccy in ZERO_DEC:
            amt = rng.randint(1, 15) * 100  # whole units, as TripTab requires for zero-decimal receipts
        if rng.random() < 0.6:
            split = {"mode": "equal", "memberIds": named}
        else:
            cuts = sorted(rng.randint(0, amt) for _ in range(len(named) - 1))
            parts = [b - a for a, b in zip([0] + cuts, cuts + [amt])]
            split = {"mode": "exact", "amounts": dict(zip(named, parts))}
            if not any(parts):
                split = {"mode": "equal", "memberIds": named}
        extra["adjustments"] = [{"id": f"{eid}-n0", "kind": rng.choice(["charge", "charge", "discount"]), "amount": amt, "scope": {"type": "receipt"}, "memberSplit": split}]
        # keep discounts feasible
        if extra["adjustments"][0]["kind"] == "discount":
            extra["adjustments"][0]["kind"] = "charge"
    if receipt_ccy != trip_ccy:
        rt = rate_text(rng, receipt_ccy, trip_ccy)
        extra["fx"] = {"rate": float(rt), "asOf": "2026-10-01", "source": "manual"}
        intent["rate_text"] = rt
        if kind == "fx_bank":
            extra["bankAmount"] = rng.randint(100, 400_000)
            if trip_ccy in ZERO_DEC:
                extra["bankAmount"] = max(100, extra["bankAmount"] // 100 * 100)
    exp = base_expense(rng, eid, receipt_ccy, payer, items, **extra)
    trip = {"id": f"t{idx:06d}", "name": f"Trip {idx}", "currency": trip_ccy, "members": ms, "expenses": [exp], "drafts": [], "payments": []}
    return {"kind": kind, "trip": trip, "intent": intent}

KINDS = ["equal", "weighted", "item_pct", "receipt_pct", "units", "mixed_scalars", "adjust_items", "named",
         "fx", "fx_bank", "fx_named", "jpy_settle", "vnd_settle", "receipt_pct_equal_intent"]

if __name__ == "__main__":
    seed = int(sys.argv[1]); per_kind = int(sys.argv[2])
    rng = random.Random(seed)
    idx = 0
    for kind in KINDS:
        for _ in range(per_kind):
            fx = make(kind, rng, idx); fx["seed"] = seed; idx += 1
            print(json.dumps(fx))
