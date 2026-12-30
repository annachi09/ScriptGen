"""
Fix Billing Campaign > tab "Monthly Credit Wallet release" (RJ 2026-12-30) - the logic behind the thin route
POST /api/fix-billing-campaign/wallet-release. SQL text and business rule: app/core/wallet_release.py.
Always live (about 5-10 s), read only.

scan(conn, month, inputs) -> one row per wallet, its credits of the month in "releases" (newest first).
"""
from __future__ import annotations

from app.core import search_inputs
from app.core import wallet_release as wr
from app.db import mssql

TIMEOUT_S = 180


def _num(v):
    if v is None:
        return None
    f = float(v)
    return int(f) if f.is_integer() else round(f, 3)


def _rows(res) -> list[dict]:
    return [{str(c).lower(): v for c, v in zip(res.columns, r)} for r in res.rows]


def scan(conn, month: str = "", inputs: str = "") -> dict:
    ym, _first, _next = wr.month_range(month)
    tokens = search_inputs.parse(inputs)
    wres = mssql.run_query(conn, wr.build_wallets_query(tokens), timeout_seconds=TIMEOUT_S)
    rres = mssql.run_query(conn, wr.build_releases_query(ym), timeout_seconds=TIMEOUT_S)
    by_wallet: dict[int, list] = {}
    seen: set = set()
    for r in _rows(rres):
        rid = _num(r["id_remaining"])
        if rid in seen:      # one credit = one release, even if it ever had two movements
            continue
        seen.add(rid)
        by_wallet.setdefault(_num(r["id_wallet"]), []).append({
            "id_remaining": rid, "created": str(r["create_date"] or "")[:19],
            "total": _num(r["total_amount"]), "remaining": _num(r["remaining_amount"]),
            "manage_code": r["cod_management_type"], "manage_type": r["manage_type_desc"],
            "status_code": r["cod_management_state"], "status": r["status_desc"],
            "release_code": r["movement_type"], "release_type": r["release_type_desc"], "origin": r["origin"],
            "cancelled": r["cod_management_state"] == wr.CANCELLED_STATE})
    rows = []
    for w in _rows(wres):
        rel = sorted(by_wallet.get(_num(w["id_wallet"]), []), key=lambda x: (x["created"], x["id_remaining"]), reverse=True)
        live = [x for x in rel if not x["cancelled"]]
        rows.append({
            "id_wallet": _num(w["id_wallet"]), "account": w["account"], "id_payment_form": _num(w["id_payment_form"]),
            "balance": _num(w["balance"]), "behaviour_code": w["cod_behaviour"],
            "behaviour": w["behaviour_desc"] or w["cod_behaviour"] or "No behaviour",
            "fixed_day": _num(w["fixed_day"]), "monthly_amount": _num(w["monthly_amount"]),
            "active": bool(_num(w["ind_active"])), "released": bool(live), "releases": rel,
            "rel_total": round(sum(x["total"] or 0 for x in live), 3),
            "rel_remaining": round(sum(x["remaining"] or 0 for x in live), 3)})
    rows.sort(key=lambda r: (not r["released"], str(r["account"] or "")))
    return {"month": ym, "searched": tokens, "count": len(rows), "rows": rows,
            "released_count": sum(1 for r in rows if r["released"]),
            "monthly_release_count": sum(1 for r in rows for x in r["releases"] if x["release_code"] == wr.MONTHLY_MOVEMENT),
            "elapsed_ms": (wres.elapsed_ms or 0) + (rres.elapsed_ms or 0)}
