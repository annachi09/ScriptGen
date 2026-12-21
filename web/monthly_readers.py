"""
Readings Hub - tab "Monthly readers" (RJ 2026-12-21) - the logic behind the thin routes in web/server.py.
SQL text: app/core/monthly_readers.py (read its docstring: source tables, JSON shape, live numbers).

  periods(conn)                        billing periods that have Route App unloads (newest first)
  summary(conn, period_id, fresh)      itineraries of the period + per-reader totals + period KPIs + no-read codes
  meters(conn, period_id, ...)         the readings the reader sent, for one reader / itinerary / searched values

summary() is cached per connection + period for CACHE_TTL_S (Refresh passes fresh=True). Errors are never cached.
Read only.
"""
from __future__ import annotations

import datetime as _dt
import threading
import time

from app.core import monthly_readers as mr
from app.db import mssql

CACHE_TTL_S = 600
TIMEOUT_S = 300
MAX_METER_ROWS = 30000
_cache: dict = {}
_guard = threading.Lock()


def _rows(res) -> list[dict]:
    return [{str(c).lower(): v for c, v in zip(res.columns, r)} for r in res.rows]


def _iso(v):
    if isinstance(v, (_dt.datetime, _dt.date)):
        return v.isoformat(sep=" ")[:19] if isinstance(v, _dt.datetime) else v.isoformat()
    return v


def _num(v):
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(f) if f.is_integer() else f


def _txt(v):
    return None if v is None else str(v).strip()


def _bool(v) -> bool:
    if isinstance(v, str):
        return v.strip().lower() in ("1", "true")
    return bool(v)


def periods(conn) -> dict:
    res = mssql.run_query(conn, mr.build_periods_query(), timeout_seconds=TIMEOUT_S)
    items = [{"id": _num(r["id_billing_period"]), "name": _txt(r.get("period_name")) or str(r["id_billing_period"]),
              "itineraries": _num(r.get("itineraries")), "readers": _num(r.get("readers")),
              "last_unload": _iso(r.get("last_unload"))} for r in _rows(res)]
    return {"periods": items}


def _key(conn, period_id) -> str:
    return f"{getattr(conn, 'name', '')}|{getattr(conn, 'server', '')}|{getattr(conn, 'database', '')}|{period_id}"


def summary(conn, period_id: int, *, fresh: bool = False) -> dict:
    period_id = int(period_id)
    key = _key(conn, period_id)
    with _guard:
        hit = _cache.get(key)
    if hit and not fresh and time.time() - hit["at"] < CACHE_TTL_S:
        return {**hit["data"], "cached": True}

    t0 = time.perf_counter()
    res = mssql.run_query(conn, mr.build_itinerary_summary_query(period_id), timeout_seconds=TIMEOUT_S)
    itins = []
    for r in _rows(res):
        itins.append({
            "route_id": _num(r["id_route"]), "ext_ref": _txt(r.get("ext_route_ref")), "route_desc": _txt(r.get("route_desc")),
            "route_status": _txt(r.get("route_status")), "reader_id": _num(r.get("id_reader")),
            "reader_code": _txt(r.get("reader_code")), "reader_name": _txt(r.get("reader_name")),
            "unload_date": _iso(r.get("unload_date")), "process_error": bool(_num(r.get("ind_process_error"))),
            "meters": _num(r.get("meters")) or 0, "readings": _num(r.get("readings")) or 0,
            "read": _num(r.get("read_ok")) or 0, "no_read": _num(r.get("no_read")) or 0,
            "estimated": _num(r.get("estimated")) or 0, "self_read": _num(r.get("self_read")) or 0,
            "zero_cons": _num(r.get("zero_cons")) or 0,
        })
    res2 = mssql.run_query(conn, mr.build_nrc_summary_query(period_id), timeout_seconds=TIMEOUT_S)
    codes = [{"code": _txt(r.get("no_read_code")), "name": _txt(r.get("no_read_name")) or "",
              "readings": _num(r.get("readings")) or 0, "estimated": _num(r.get("estimated")) or 0} for r in _rows(res2)]

    fields = ("meters", "readings", "read", "no_read", "estimated", "self_read", "zero_cons")
    readers: dict = {}
    for it in itins:
        rid = it["reader_id"]
        rd = readers.setdefault(rid, {"reader_id": rid, "reader_code": it["reader_code"], "reader_name": it["reader_name"],
                                      "itineraries": 0, "last_unload": None, "errors": 0, **{f: 0 for f in fields}})
        rd["itineraries"] += 1
        rd["errors"] += 1 if it["process_error"] else 0
        for f in fields:
            rd[f] += it[f]
        if it["unload_date"] and (not rd["last_unload"] or it["unload_date"] > rd["last_unload"]):
            rd["last_unload"] = it["unload_date"]
    totals = {"readers": len(readers), "itineraries": len(itins), **{f: sum(it[f] for it in itins) for f in fields}}
    data = {
        "period_id": period_id,
        "readers": sorted(readers.values(), key=lambda x: (x["reader_name"] or "").lower()),
        "itineraries": itins,
        "no_read_codes": codes,
        "totals": totals,
        "elapsed_ms": int((time.perf_counter() - t0) * 1000),
        "scanned_at": _dt.datetime.now().isoformat(timespec="seconds"),
    }
    with _guard:
        _cache[key] = {"at": time.time(), "data": data}
    return {**data, "cached": False}


def headline(conn, period_id: int) -> int:
    """Readings sent by readers in the period (the summary's lead number)."""
    return summary(conn, period_id)["totals"]["readings"]


def meters(conn, period_id: int, *, reader_id: int | None = None, route_id: int | None = None,
           inputs: list[str] | None = None) -> dict:
    t0 = time.perf_counter()
    sql = mr.build_meters_query(period_id, reader_id=reader_id, route_id=route_id, inputs=inputs or None)
    res = mssql.run_query(conn, sql, timeout_seconds=TIMEOUT_S)
    cols = ["reader_id", "reader_code", "reader_name", "route_id", "ext_ref", "route_status", "unload_date", "mp_id",
            "read_seq", "serial", "niss", "reading_id", "value", "reading_date", "nrc", "nrc_name", "estimated",
            "self_read", "zero_cons", "tries", "comments"]
    rows = []
    for r in res.rows[:MAX_METER_ROWS]:
        (rid, rcode, rname, route, ext, rstat, unload, mp, seq, serial, niss, reading, value, rdate, nrc, nrc_name,
         est, selfr, zero, tries, comments) = r
        rows.append([_num(rid), _txt(rcode), _txt(rname), _num(route), _txt(ext), _txt(rstat), _iso(unload), _num(mp),
                     _num(seq), _txt(serial), _txt(niss), _num(reading), _num(value), _iso(rdate), _txt(nrc),
                     _txt(nrc_name), _bool(est), _bool(selfr), _bool(zero), _num(tries), _txt(comments)])
    return {"columns": cols, "rows": rows, "total": len(res.rows), "truncated": len(res.rows) > MAX_METER_ROWS,
            "searched": inputs or [], "elapsed_ms": int((time.perf_counter() - t0) * 1000)}
