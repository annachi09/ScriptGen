"""
Pending Bills menu (RJ 2026-12-10) - the logic behind the thin routes in web/server.py. SQL text is built by
app/core/pending_bills.py (read its docstring first: RJ's query, the faster equivalent, the live findings).

  summary(conn, ...)        main page: pending bills per billing period, split by bill status (first-level reason)
  period_detail(conn, ...)  an opened period: one row per pending bill, with service and notice temp row
  estimates(conn, ids)      RJ's Water_Estim / Elec_Estim for the opened period's accounts (on request - slow)
  periods(conn)             billing periods for the from / to pickers
  missing_services(conn, ...)        Round 2 main page: Water / Elec services with no bill, per period x service x why
  missing_services_detail(conn, ...) Round 2 opened period: one row per service with no bill, reading, item to bill, why
  default_window(...)       January of the `to` year .. the period before the current month

The main scan takes ~25-45 s, so its result is cached per connection + parameters for CACHE_TTL_S; the Overview card
(server.py _OVERVIEW_COUNTERS "pendingbills") reads the same cache, so the card and the page show the same number.
Refresh on the page passes fresh=True. Errors are never cached.
"""
from __future__ import annotations

import datetime as _dt
import threading
import time

from app.core import pending_bills as pb
from app.db import mssql

CACHE_TTL_S = 900
SCAN_TIMEOUT_S = 240
_cache: dict = {}
_locks: dict = {}
_guard = threading.Lock()


def _lock(key):
    with _guard:
        return _locks.setdefault(key, threading.Lock())


def _rows(res) -> list[dict]:
    return [{str(c).lower(): v for c, v in zip(res.columns, r)} for r in res.rows]


def _iso(v):
    if isinstance(v, (_dt.datetime, _dt.date)):
        return v.isoformat()[:19]
    return v


def _num(v):
    try:
        return int(v)
    except (TypeError, ValueError):
        try:
            return float(v)
        except (TypeError, ValueError):
            return None


def _ym(d) -> str | None:
    if isinstance(d, (_dt.datetime, _dt.date)):
        return f"{d.year:04d}-{d.month:02d}"
    return None


def default_window(today: _dt.date | None = None) -> tuple[str, str]:
    """RJ 2026-12-10 (plan point 2, OK): from January of the `to` year up to the period before the current month
    (the current period is still being billed)."""
    t = today or _dt.date.today()
    y, m = (t.year, t.month - 1) if t.month > 1 else (t.year - 1, 12)
    return f"{y:04d}-01", f"{y:04d}-{m:02d}"


def _reason(code: str) -> dict:
    label, why, tone = pb.STATUS_REASON.get(code or "", (code or "Unknown", "No explanation for this status yet.", "neutral"))
    return {"code": code, "label": label, "why": why, "tone": tone}


def summary(conn, from_ym: str | None = None, to_ym: str | None = None, *, include_no_notice: bool = False,
            refs: list[str] | None = None, fresh: bool = False) -> dict:
    d_from, d_to = default_window()
    from_ym, to_ym = from_ym or d_from, to_ym or d_to
    if from_ym > to_ym:
        from_ym, to_ym = to_ym, from_ym
    refs = sorted({str(r).strip() for r in (refs or []) if str(r).strip()})
    key = (getattr(conn, "name", "") or str(id(conn)), from_ym, to_ym, bool(include_no_notice), tuple(refs))
    with _lock(key):
        hit = _cache.get(key)
        if hit and not fresh and time.time() - hit[0] < CACHE_TTL_S:
            return {**hit[1], "cached": True, "age_s": int(time.time() - hit[0])}
        sql = pb.build_summary_query(from_ym, to_ym, include_no_notice=include_no_notice, refs=refs)
        t0 = time.time()
        res = mssql.run_query(conn, sql, timeout_seconds=SCAN_TIMEOUT_S)
        periods: dict = {}
        total = {"accounts": 0, "bills": 0}
        by_status: dict[str, int] = {}
        for r in _rows(res):
            lvl = int(r.get("lvl") or 0)
            if lvl == 3:
                total = {"accounts": _num(r["accounts"]) or 0, "bills": _num(r["bills"]) or 0}
                continue
            pid = _num(r["id_billing_period"])
            p = periods.setdefault(pid, {"id": pid, "name": r.get("period_name"), "ym": _ym(r.get("period_date")),
                                         "accounts": 0, "bills": 0, "by_status": {}})
            if lvl == 1:
                p["accounts"], p["bills"] = _num(r["accounts"]) or 0, _num(r["bills"]) or 0
            else:
                code = r.get("billing_status") or ""
                p["by_status"][code] = {"accounts": _num(r["accounts"]) or 0, "bills": _num(r["bills"]) or 0}
                by_status[code] = by_status.get(code, 0) + (_num(r["bills"]) or 0)
        rows = sorted(periods.values(), key=lambda p: (p["ym"] or "", p["id"] or 0))
        for p in rows:
            top = max(p["by_status"].items(), key=lambda kv: kv[1]["bills"], default=(None, None))[0]
            p["top"] = _reason(top) if top else None
        payload = {
            "window": {"from": from_ym, "to": to_ym}, "default_window": (from_ym, to_ym) == (d_from, d_to),
            "include_no_notice": bool(include_no_notice),
            "searched": refs, "periods": rows, "total": total,
            "by_status": [{**_reason(c), "bills": n} for c, n in sorted(by_status.items(), key=lambda kv: -kv[1])],
            "no_notice_expected": list(pb.NO_NOTICE_EXPECTED),
            "elapsed_ms": int((time.time() - t0) * 1000), "scanned_at": _dt.datetime.now().isoformat(timespec="seconds"),
        }
        _cache[key] = (time.time(), payload)
        return {**payload, "cached": False, "age_s": 0}


def headline(conn) -> int:
    """Overview card. RJ 2026-12-10 Round 2: the page now leads with the Water / Elec services that have no bill, so the
    card shows that number (standing rule: Overview = the page's own headline), page defaults, same cache."""
    return missing_services(conn)["total"]["services"]


def period_detail(conn, period_id: int, from_ym: str | None = None, to_ym: str | None = None, *,
                  include_no_notice: bool = False, refs: list[str] | None = None) -> dict:
    d_from, d_to = default_window()
    from_ym, to_ym = from_ym or d_from, to_ym or d_to
    if from_ym > to_ym:
        from_ym, to_ym = to_ym, from_ym
    sql = pb.build_period_detail_query(int(period_id), from_ym, to_ym, include_no_notice=include_no_notice, refs=refs)
    t0 = time.time()
    res = mssql.run_query(conn, sql, timeout_seconds=SCAN_TIMEOUT_S)
    out = []
    for r in _rows(res):
        code = r.get("billing_status") or ""
        nt = r.get("notemp_status")
        out.append({
            "reference": r.get("reference"), "id_payment_form": _num(r.get("id_payment_form")),
            "id_bill": _num(r.get("id_bill")), "status": code, "reason": _reason(code),
            "service_id": _num(r.get("id_offered_service")), "service": (r.get("service_name") or "").strip() or None,
            "bill_type": r.get("bill_type"), "amount": _num(r.get("total_amount")),
            "created": _iso(r.get("creation_date")), "billing_date": _iso(r.get("billing_date")),
            "dispatched": _iso(r.get("dispatch_coll_date")),
            "notemp": nt, "notemp_label": pb.NOTEMP_LABEL.get(nt or "", nt), "notemp_date": _iso(r.get("notemp_update_date")),
        })
    accounts = len({r["reference"] for r in out})
    by_status: dict[str, int] = {}
    for r in out:
        by_status[r["status"]] = by_status.get(r["status"], 0) + 1
    return {
        "period_id": int(period_id), "window": {"from": from_ym, "to": to_ym}, "rows": out,
        "accounts": accounts, "bills": len(out), "truncated": len(out) >= pb.DETAIL_MAX_ROWS,
        "by_status": [{**_reason(c), "bills": n} for c, n in sorted(by_status.items(), key=lambda kv: -kv[1])],
        "elapsed_ms": int((time.time() - t0) * 1000),
    }


ESTIMATE_CHUNK = 500


def estimates(conn, payment_form_ids: list[int]) -> dict:
    """RJ's Water_Estim / Elec_Estim (30 x daily average of the latest validated reading) per payment form."""
    ids = sorted({int(i) for i in payment_form_ids if i is not None})
    out: dict[str, dict] = {}
    t0 = time.time()
    with mssql.reuse_connection(conn):
        for i in range(0, len(ids), ESTIMATE_CHUNK):
            res = mssql.run_query(conn, pb.build_estimates_query(ids[i:i + ESTIMATE_CHUNK]), timeout_seconds=SCAN_TIMEOUT_S)
            for r in _rows(res):
                out[str(_num(r["id_payment_form"]))] = {"water": _num(r.get("water_estim")), "elec": _num(r.get("elec_estim"))}
    return {"estimates": out, "count": len(out), "elapsed_ms": int((time.time() - t0) * 1000)}


def periods(conn) -> dict:
    res = mssql.run_query(conn, pb.build_periods_query())
    # GCCOM_BILLING_PERIOD already holds future periods (live 2026-12-10: up to 12-December 2027) - offer up to
    # the current month only.
    now = _dt.date.today()
    cur = f"{now.year:04d}-{now.month:02d}"
    seen, items = set(), []
    for r in _rows(res):
        ym = _ym(r.get("period_date"))
        if not ym or ym in seen or ym > cur:
            continue
        seen.add(ym)
        items.append({"ym": ym, "name": r.get("period_name"), "id": _num(r.get("id_billing_period"))})
    d_from, d_to = default_window()
    return {"periods": items, "default": {"from": d_from, "to": d_to}}


# ---------------- Round 2: services with no bill (RJ 2026-12-10) ----------------
_svc_cache: dict = {}


def _reason_meta(code: str) -> dict:
    label, why, fix_page, fix_label, color = pb.MISSING_REASONS.get(code or "", (code or "?", "", "", "", "#334155"))
    return {"code": code, "label": label, "why": why, "fix_page": fix_page, "fix_label": fix_label, "color": color}


def reasons() -> list[dict]:
    return [_reason_meta(c) for c in pb.MISSING_REASONS]


def missing_services(conn, from_ym: str | None = None, to_ym: str | None = None, *,
                     refs: list[str] | None = None, fresh: bool = False) -> dict:
    """Main page graph: per period the Water / Elec services with no bill, split by service and by why."""
    d_from, d_to = default_window()
    from_ym, to_ym = from_ym or d_from, to_ym or d_to
    if from_ym > to_ym:
        from_ym, to_ym = to_ym, from_ym
    refs = sorted({str(r).strip() for r in (refs or []) if str(r).strip()})
    key = (getattr(conn, "name", "") or str(id(conn)), from_ym, to_ym, tuple(refs))
    with _lock(("svc",) + key):
        hit = _svc_cache.get(key)
        if hit and not fresh and time.time() - hit[0] < CACHE_TTL_S:
            return {**hit[1], "cached": True, "age_s": int(time.time() - hit[0])}
        t0 = time.time()
        res = mssql.run_query(conn, pb.build_missing_services_summary_query(from_ym, to_ym, refs=refs), timeout_seconds=SCAN_TIMEOUT_S)
        periods: dict = {}
        by_reason: dict[str, int] = {}
        by_service: dict[str, int] = {}
        for r in _rows(res):
            pid = _num(r["id_billing_period"])
            p = periods.setdefault(pid, {"id": pid, "name": r.get("period_name"), "ym": _ym(r.get("period_date")),
                                         "services": 0, "by_service": {}, "by_reason": {}})
            n = _num(r["services"]) or 0
            svc = pb.SERVICE_NAME.get(_num(r.get("id_offered_service")), str(r.get("id_offered_service")))
            code = r.get("reason") or "OTHER"
            p["services"] += n
            p["by_service"][svc] = p["by_service"].get(svc, 0) + n
            p["by_reason"][code] = p["by_reason"].get(code, 0) + n
            by_reason[code] = by_reason.get(code, 0) + n
            by_service[svc] = by_service.get(svc, 0) + n
        rows = sorted(periods.values(), key=lambda p: (p["ym"] or "", p["id"] or 0))
        for p in rows:
            top = max(p["by_reason"].items(), key=lambda kv: kv[1])[0]
            p["top"] = _reason_meta(top)
        order = list(pb.MISSING_REASONS)
        payload = {
            "window": {"from": from_ym, "to": to_ym}, "default_window": (from_ym, to_ym) == (d_from, d_to), "searched": refs,
            "periods": rows, "total": {"services": sum(by_reason.values()), "by_service": by_service},
            "by_reason": [{**_reason_meta(c), "services": by_reason.get(c, 0)} for c in order if by_reason.get(c)],
            "reasons": reasons(),
            "elapsed_ms": int((time.time() - t0) * 1000), "scanned_at": _dt.datetime.now().isoformat(timespec="seconds"),
        }
        _svc_cache[key] = (time.time(), payload)
        return {**payload, "cached": False, "age_s": 0}


def missing_services_detail(conn, period_id: int, from_ym: str | None = None, to_ym: str | None = None, *,
                            refs: list[str] | None = None) -> dict:
    d_from, d_to = default_window()
    from_ym, to_ym = from_ym or d_from, to_ym or d_to
    if from_ym > to_ym:
        from_ym, to_ym = to_ym, from_ym
    t0 = time.time()
    res = mssql.run_query(conn, pb.build_missing_services_detail_query(int(period_id), from_ym, to_ym, refs=refs),
                          timeout_seconds=SCAN_TIMEOUT_S)
    out = []
    for r in _rows(res):
        sid = _num(r.get("id_offered_service"))
        out.append({
            "reference": r.get("reference"), "id_payment_form": _num(r.get("id_payment_form")),
            "id_contracted_service": _num(r.get("id_contracted_service")), "service_id": sid,
            "service": pb.SERVICE_NAME.get(sid, str(sid)), "cs_status": r.get("cs_status"), "niss": r.get("niss"),
            "id_reading": _num(r.get("id_reading")), "read_status": r.get("read_status"), "reading_type": r.get("reading_type"),
            "reading_date": _iso(r.get("reading_date")), "id_itb": _num(r.get("id_item_to_bill")), "itb_status": r.get("itb_status"),
            "id_anomalous": _num(r.get("id_anomalous")), "anomalous_status": r.get("anomalous_status"),
            "anomaly_date": _iso(r.get("detection_date")), "reason": _reason_meta(r.get("reason") or "OTHER"),
        })
    by_reason: dict[str, int] = {}
    for x in out:
        by_reason[x["reason"]["code"]] = by_reason.get(x["reason"]["code"], 0) + 1
    return {
        "period_id": int(period_id), "window": {"from": from_ym, "to": to_ym}, "rows": out, "services": len(out),
        "accounts": len({x["reference"] for x in out}), "truncated": len(out) >= pb.DETAIL_MAX_ROWS,
        "by_reason": [{**_reason_meta(c), "services": by_reason[c]} for c in pb.MISSING_REASONS if by_reason.get(c)],
        "elapsed_ms": int((time.time() - t0) * 1000),
    }
