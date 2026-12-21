"""
Pending Bills menu (RJ 2026-12-10) - the logic behind the thin routes in web/server.py. SQL text is built by
app/core/pending_bills.py (read its docstring first: RJ's query, the faster equivalent, the live findings).

  summary(conn, ...)        main page: pending bills per billing period, split by bill status (first-level reason)
  period_detail(conn, ...)  an opened period: one row per pending bill, with service and notice temp row
  estimates(conn, ids)      RJ's Water_Estim / Elec_Estim for the opened period's accounts (on request - slow)
  periods(conn)             billing periods for the from / to pickers
  missing_services(conn, ...)        Round 2 main page: Water / Elec services with no bill, per period x service x why
  missing_services_detail(conn, ...) Round 2 opened period: one row per service with no bill, reading, item to bill, why
  hierarchies(conn, period, ...)     Round 2c opened period, tab Hierarchies: main + secondaries counts, who is the problem
  hierarchy_detail(conn, period, mp) Round 2c View hierarchy: main + every secondary, each one's status and why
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


def point_kind(mp_type) -> str:
    """RJ 2026-12-10: "tell if the service is a main, secondary or normal" (exact kind, Main coupled kept apart)."""
    return pb.POINT_KIND.get(mp_type or "", "No point" if not mp_type else str(mp_type))


def point_group(mp_type) -> str:
    """Graph buckets: Main (incl. Main coupled) / Secondary / Normal / Control / No point."""
    k = point_kind(mp_type)
    return "Main" if k.startswith("Main") else k


def _bills(text) -> list[dict]:
    """'Rate|ESTFAC0015|1076997258;Water|ESTFAC0015|...' -> [{service, status, id_bill}] (bills already created)."""
    out = []
    for part in str(text or "").split(";"):
        bits = part.split("|")
        if len(bits) == 3 and bits[2]:
            out.append({"service": bits[0], "status": bits[1], "id_bill": _num(bits[2])})
    return sorted(out, key=lambda b: (b["service"], b["status"]))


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
        by_point: dict[str, int] = {}
        acc_other = 0
        for r in _rows(res):
            pid = _num(r["id_billing_period"])
            p = periods.setdefault(pid, {"id": pid, "name": r.get("period_name"), "ym": _ym(r.get("period_date")),
                                         "services": 0, "by_service": {}, "by_reason": {}, "by_point": {}, "acc_other": 0})
            if (r.get("kind") or "") == "ACC_OTHER":
                # accounts at 0015 with no Water / Elec service missing - held by something else (RJ 2026-12-10, 2b)
                p["acc_other"] = _num(r.get("accounts")) or 0
                acc_other += p["acc_other"]
                continue
            n = _num(r["services"]) or 0
            svc = pb.SERVICE_NAME.get(_num(r.get("id_offered_service")), str(r.get("id_offered_service")))
            code = r.get("reason") or "OTHER"
            point = point_group(r.get("mp_type"))
            p["services"] += n
            p["by_service"][svc] = p["by_service"].get(svc, 0) + n
            p["by_reason"][code] = p["by_reason"].get(code, 0) + n
            p["by_point"][point] = p["by_point"].get(point, 0) + n
            by_reason[code] = by_reason.get(code, 0) + n
            by_service[svc] = by_service.get(svc, 0) + n
            by_point[point] = by_point.get(point, 0) + n
        rows = sorted(periods.values(), key=lambda p: (p["ym"] or "", p["id"] or 0))
        for p in rows:
            top = max(p["by_reason"].items(), key=lambda kv: kv[1], default=("OTHER", 0))[0]
            p["top"] = _reason_meta(top)
        order = list(pb.MISSING_REASONS)
        payload = {
            "window": {"from": from_ym, "to": to_ym}, "default_window": (from_ym, to_ym) == (d_from, d_to), "searched": refs,
            "periods": rows, "total": {"services": sum(by_reason.values()), "by_service": by_service, "by_point": by_point,
                                       "acc_other": acc_other},
            "by_reason": [{**_reason_meta(c), "services": by_reason.get(c, 0)} for c in order if by_reason.get(c)],
            "reasons": reasons(),
            "elapsed_ms": int((time.time() - t0) * 1000), "scanned_at": _dt.datetime.now().isoformat(timespec="seconds"),
        }
        _svc_cache[key] = (time.time(), payload)
        return {**payload, "cached": False, "age_s": 0}


RE_LEVELS = {"3000ANMLEV": "Blocking", "2000ANMLEV": "Stop billing", "1000ANMLEV": "Warning"}
RE_STATUS = {"1000ANMSTA": "Pending to resolve"}


def _re_types(text) -> list[dict]:
    """'3000ANMLEV~1600ANMCOD~Previous cycle anomalous|...' -> [{level, level_name, code, name}] (most severe first)."""
    out = []
    for part in str(text or "").split("|"):
        if not part:
            continue
        lvl, code, name = (part.split("~", 2) + ["", ""])[:3]
        out.append({"level": lvl, "level_name": RE_LEVELS.get(lvl, lvl), "code": code, "name": name.strip()})
    return out


def anomaly_of(x: dict) -> dict | None:
    """The anomaly behind an anomaly reason: {kind, code, name, level?, text} - ITBANOM = the billing anomaly's type,
    RDANOM = the reading anomaly's types (first = most severe)."""
    code = x["reason"]["code"]
    if code == "ITBANOM" and (x.get("anomaly_code") or x.get("anomaly_name")):
        return {"kind": "billing", "code": x.get("anomaly_code") or "", "name": x.get("anomaly_name") or "",
                "text": f"{x.get('anomaly_code') or ''} {x.get('anomaly_name') or ''}".strip()}
    if code == "RDANOM" and x.get("re_types"):
        t = x["re_types"]
        return {"kind": "reading", "code": t[0]["code"], "name": t[0]["name"], "level": t[0]["level_name"],
                "text": "; ".join(f"{y['code']} {y['name']} ({y['level_name']})" for y in t)}
    return None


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
            # RJ 2026-12-21 "if the reason is anomaly, specify the anomaly": billing anomaly type + reading anomaly types
            "anomaly_code": r.get("anomaly_cod"), "anomaly_name": (r.get("anomaly_name") or "").strip() or None,
            "re_anomalous": _num(r.get("re_id_anomalous")), "re_status": r.get("re_status"), "re_date": _iso(r.get("re_date")),
            "re_types": _re_types(r.get("re_types")),
            # RJ 2026-12-10 2b: measuring point type, the main point of a secondary, the account's services + bills
            "id_mp": _num(r.get("id_mp")), "point": point_kind(r.get("mp_type")), "mp_type": r.get("mp_type"),
            "mp_status": r.get("mp_status"), "id_main_mp": _num(r.get("id_main_mp")), "main_niss": r.get("main_niss"),
            "n_svc": _num(r.get("n_svc")), "n_svc_billed": _num(r.get("n_svc_billed")), "bills": _bills(r.get("bills")),
        })
    by_reason: dict[str, int] = {}
    by_point: dict[str, int] = {}
    by_anomaly: dict = {}
    for x in out:
        a = x["anomaly"] = anomaly_of(x)
        if a:
            k = (x["reason"]["code"], a["code"])
            e = by_anomaly.setdefault(k, {"reason": k[0], "code": a["code"], "name": a["name"], "kind": a["kind"],
                                          "level": a.get("level"), "services": 0})
            e["services"] += 1
        by_reason[x["reason"]["code"]] = by_reason.get(x["reason"]["code"], 0) + 1
        by_point[x["point"]] = by_point.get(x["point"], 0) + 1
    return {
        "period_id": int(period_id), "window": {"from": from_ym, "to": to_ym}, "rows": out, "services": len(out),
        "accounts": len({x["reference"] for x in out}), "truncated": len(out) >= pb.DETAIL_MAX_ROWS,
        "by_reason": [{**_reason_meta(c), "services": by_reason[c]} for c in pb.MISSING_REASONS if by_reason.get(c)],
        "by_point": by_point,
        "by_anomaly": sorted(by_anomaly.values(), key=lambda e: (e["reason"], -e["services"])),
        "elapsed_ms": int((time.time() - t0) * 1000),
    }


# ---------------- Round 2c: hierarchies (RJ 2026-12-10) ----------------
# "show me the main, and the secondaries and Identify which is problematic" + "list main, and all secondaries and
# identify which is problematic and why it is problematic". First match wins (decided on the main first, because a
# secondary can only be billed once its main is):
HIER_PROBLEMS = {
    # code: (where, label, why template, fix page, fix label)
    "MAIN_TERM": ("main", "Main terminated", "The main point is terminated or not active (reading {m_rd} / point {m_status}) - nothing to distribute.", "bulkchecker", "Bulk Checker"),
    "MAIN_ANOM": ("main", "Main reading anomalous", "The main's reading in this period is 5000STSRED (anomalous) - not calculated, nothing distributed.", "readingvalidation", "Reading Validation"),
    "MAIN_ITBANOM": ("main", "Main item to bill anomalous", "The main's item to bill is STTOBILL00 - a billing anomaly is pending on the main.", "anomalystats", "Anomaly Statistics"),
    "MAIN_NOTCALC": ("main", "Main reading not calculated", "The main has no calculated billable reading in this period (newest: {m_rd_text}).", "readingvalidation", "Reading Validation"),
    "MAIN_PENDING": ("main", "Main not billed yet", "The main's reading is sent to bill (6000STSRED) but its item to bill ({m_itb}) is not billed yet.", "", ""),
    "SEC_STUCK": ("secondary", "Secondaries stuck after the main was billed", "The main is billed (STTOBILL07); {n_sec_09} secondary(ies) still at STTOBILL09.", "wrongstuckhierarchy", "Stuck Hierarchy ITBs"),
    "SEC_OWN": ("secondary", "Secondary with its own problem", "The main is billed; the pending secondary(ies) have their own problem: {own}.", "", ""),
    "OTHER": ("-", "No problem found", "Main state {m_rd_text}, item to bill {m_itb}.", "", ""),
}
BILLABLE_READING_TYPES = ("TIPTL00003", "TIPTL00005", "TIPTL00017")   # cycle, direct connection, distribution
READING_TYPE_NAME = {"TIPTL00001": "installation", "TIPTL00002": "removal", "TIPTL00003": "cycle", "TIPTL00004": "control",
                     "TIPTL00005": "direct connection", "TIPTL00006": "out of cycle", "TIPTL00007": "reading type 7",
                     "TIPTL00010": "disconnection", "TIPTL00011": "reconnection", "TIPTL00017": "distribution"}


def _rd_text(rd, rt) -> str:
    if not rd:
        return "no reading"
    return f"{rd} ({READING_TYPE_NAME.get(rt or '', rt or '?')})"


def _main_billed(m_rd, m_itb) -> bool:
    return (m_itb or "") == "STTOBILL07" or (m_rd or "") in ("7000STSRED", "7001STSRED")


def hierarchy_problem(h: dict) -> dict:
    """Which point of the hierarchy is the problem, and why (h = one row of build_hierarchies_query, lower-case keys)."""
    m_rd, m_rt, m_itb, m_status = h.get("m_rd"), h.get("m_rt"), h.get("m_itb"), h.get("m_status")
    n09 = _num(h.get("n_sec_09")) or 0
    if _main_billed(m_rd, m_itb):
        code = "SEC_STUCK" if n09 else "SEC_OWN"
    elif (m_status or "") != "1000STAMPO" or (m_rd or "") == "8000STSRED":
        code = "MAIN_TERM"
    elif (m_rd or "") == "5000STSRED":
        code = "MAIN_ANOM"
    elif (m_itb or "") == "STTOBILL00":
        code = "MAIN_ITBANOM"
    elif not m_rd or m_rd in ("1000STSRED", "4000STSRED") or (m_rt or "") not in BILLABLE_READING_TYPES:
        code = "MAIN_NOTCALC"
    elif m_rd == "6000STSRED":
        code = "MAIN_PENDING"
    else:
        code = "OTHER"
    where, label, why, fix_page, fix_label = HIER_PROBLEMS[code]
    own = ", ".join(f"{_reason_meta(r)['label'].lower()} {n}" for r, n in sorted(h.get("pending_reasons", {}).items(), key=lambda kv: -kv[1]))
    why = why.format(m_rd=m_rd or "none", m_status=m_status or "?", m_rd_text=_rd_text(m_rd, m_rt), m_itb=m_itb or "none",
                     n_sec_09=n09, own=own or "-")
    if where == "main":
        # e.g. main MP 242531 (Oct 2026): the main itself is the missing service, its 8 secondaries are billed
        why += f" {n09} secondary(ies) wait for it at STTOBILL09." if n09 else " No secondary is waiting - the main's own bill is the missing one."
    return {"code": code, "where": where, "label": label, "why": why, "fix_page": fix_page, "fix_label": fix_label}


def hierarchies(conn, period_id: int, from_ym: str | None = None, to_ym: str | None = None, *,
                refs: list[str] | None = None) -> dict:
    """Period view, tab Hierarchies: every hierarchy (main) behind a missing service of the period + who is the problem."""
    d_from, d_to = default_window()
    from_ym, to_ym = from_ym or d_from, to_ym or d_to
    if from_ym > to_ym:
        from_ym, to_ym = to_ym, from_ym
    t0 = time.time()
    res = mssql.run_query(conn, pb.build_hierarchies_query(int(period_id), from_ym, to_ym, refs=refs), timeout_seconds=SCAN_TIMEOUT_S)
    out = []
    for r in _rows(res):
        pend: dict[int, str] = {}
        for part in str(r.get("pending_mps") or "").split(","):
            mp, _, reason = part.partition(":")
            if mp.strip().isdigit():
                pend[int(mp)] = reason or "OTHER"
        reasons: dict[str, int] = {}
        for reason in pend.values():
            reasons[reason] = reasons.get(reason, 0) + 1
        h = {
            "id_main": _num(r.get("id_main")), "main_niss": r.get("m_niss"), "main_account": r.get("m_account"),
            "main_kind": point_kind(r.get("m_type")), "m_type": r.get("m_type"), "m_status": r.get("m_status"),
            "m_rd": r.get("m_rd"), "m_rt": r.get("m_rt"), "m_rd_text": _rd_text(r.get("m_rd"), r.get("m_rt")),
            "m_rd_date": _iso(r.get("m_rd_date")), "m_itb": r.get("m_itb"), "m_bill": bool(_num(r.get("m_bill"))),
            "n_pending": _num(r.get("n_pending")) or 0, "pending": {str(k): v for k, v in pend.items()}, "pending_reasons": reasons,
            "n_sec": _num(r.get("n_sec")) or 0, "n_sec_09": _num(r.get("n_sec_09")) or 0,
            "n_sec_billed": _num(r.get("n_sec_billed")) or 0, "n_sec_rdprob": _num(r.get("n_sec_rdprob")) or 0,
            "n_sec_disc": _num(r.get("n_sec_disc")) or 0,
        }
        h["problem"] = hierarchy_problem(h)
        out.append(h)
    by_problem: dict[str, int] = {}
    for h in out:
        by_problem[h["problem"]["code"]] = by_problem.get(h["problem"]["code"], 0) + 1
    return {
        "period_id": int(period_id), "hierarchies": out, "count": len(out),
        "pending_services": sum(h["n_pending"] for h in out),
        "problem_main": sum(1 for h in out if h["problem"]["where"] == "main"),
        "problem_secondary": sum(1 for h in out if h["problem"]["where"] == "secondary"),
        "by_problem": [{"code": c, "label": HIER_PROBLEMS[c][1], "where": HIER_PROBLEMS[c][0], "count": by_problem[c]}
                       for c in HIER_PROBLEMS if by_problem.get(c)],
        "elapsed_ms": int((time.time() - t0) * 1000),
    }


def point_status(p: dict, main: dict) -> dict:
    """One point of an opened hierarchy: ok / waiting / problem, with why."""
    rd, itb, status = p.get("read_status"), p.get("itb_status"), p.get("mp_status")
    billed = bool(p.get("bills")) or (itb or "") == "STTOBILL07"
    if p["role"] == "Main":
        prob = main.get("problem") or {}
        if prob.get("where") == "main":
            return {"level": "problem", "label": prob.get("label"), "why": prob.get("why"), "fix_page": prob.get("fix_page"), "fix_label": prob.get("fix_label")}
        return {"level": "ok", "label": "Billed" if _main_billed(rd, itb) else "Main", "why": f"Reading {_rd_text(rd, p.get('reading_type'))}, item to bill {itb or 'none'}."}
    main_ok = _main_billed(main.get("m_rd"), main.get("m_itb"))
    if (itb or "") == "STTOBILL09":
        if main_ok:
            return {"level": "problem", "label": "Stuck in hierarchy", "why": "Still at STTOBILL09 although the main is billed (STTOBILL07).",
                    "fix_page": "wrongstuckhierarchy", "fix_label": "Stuck Hierarchy ITBs"}
        return {"level": "wait", "label": "Waiting for the main", "why": "Held at STTOBILL09 until the main is billed - the main is the problem."}
    if (itb or "") == "STTOBILL07" or (rd or "") in ("7000STSRED", "7001STSRED") and billed:
        return {"level": "ok", "label": "Billed", "why": ""}
    if (status or "") != "1000STAMPO" and not itb:
        return {"level": "neutral", "label": "Disconnected", "why": f"Point {status}, reading {_rd_text(rd, p.get('reading_type'))} - nothing to bill."}
    if (itb or "") == "STTOBILL00":
        return {"level": "problem", "label": "Item to bill anomalous", "why": "STTOBILL00 - a billing anomaly is pending on this secondary.",
                "fix_page": "anomalystats", "fix_label": "Anomaly Statistics"}
    if not rd:
        return {"level": "problem", "label": "No reading", "why": "No reading for this secondary in the period.",
                "fix_page": "readingdiscrepancies", "fix_label": "Reading Discrepancies"}
    if rd == "5000STSRED":
        return {"level": "problem", "label": "Reading anomalous", "why": "Its own reading is 5000STSRED (anomalous).",
                "fix_page": "readingvalidation", "fix_label": "Reading Validation"}
    if rd in ("1000STSRED", "4000STSRED"):
        return {"level": "problem", "label": "Reading not calculated", "why": f"Its own reading is {rd} - not calculated.",
                "fix_page": "readingvalidation", "fix_label": "Reading Validation"}
    if rd == "8000STSRED":
        return {"level": "neutral", "label": "Terminated", "why": "Reading 8000STSRED (terminated not billed)."}
    if billed:
        return {"level": "ok", "label": "Billed", "why": ""}
    return {"level": "neutral", "label": "Pending", "why": f"Reading {_rd_text(rd, p.get('reading_type'))}, item to bill {itb or 'none'}."}


def hierarchy_detail(conn, period_id: int, main_mp: int, main: dict | None = None,
                     pending_reasons: dict | None = None) -> dict:
    """View hierarchy: the main + all secondaries of one period, each with its status and why. `main` (optional) = the
    hierarchy row from hierarchies() (carries the problem verdict); without it the verdict is worked out here."""
    t0 = time.time()
    res = mssql.run_query(conn, pb.build_hierarchy_detail_query(int(period_id), int(main_mp)), timeout_seconds=SCAN_TIMEOUT_S)
    pts = []
    for r in _rows(res):
        pts.append({
            "role": r.get("role"), "id_mp": _num(r.get("id_measuring_point")), "point": point_kind(r.get("mp_type")),
            "mp_status": r.get("mp_status"), "niss": r.get("niss"), "account": r.get("account"),
            "id_reading": _num(r.get("id_reading")), "read_status": r.get("read_status"), "reading_type": r.get("reading_type"),
            "reading_type_name": READING_TYPE_NAME.get(r.get("reading_type") or "", r.get("reading_type")),
            "reading_date": _iso(r.get("reading_date")), "id_itb": _num(r.get("id_item_to_bill")), "itb_status": r.get("itb_status"),
            "bills": _bills(r.get("bills")),
        })
    mrow = next((p for p in pts if p["role"] == "Main"), None)
    secs = [p for p in pts if p["role"] != "Main"]
    if main is None and mrow:
        main = {"m_rd": mrow["read_status"], "m_rt": mrow["reading_type"], "m_itb": mrow["itb_status"], "m_status": mrow["mp_status"],
                "n_sec_09": sum(1 for p in secs if p["itb_status"] == "STTOBILL09"),
                "pending_reasons": {str(k): int(v) for k, v in (pending_reasons or {}).items() if str(v).isdigit()}}
        main["problem"] = hierarchy_problem(main)
    main = main or {}
    for p in pts:
        p["status"] = point_status(p, main)
    order = {"problem": 0, "wait": 1, "neutral": 2, "ok": 3}
    pts.sort(key=lambda p: (0 if p["role"] == "Main" else 1, order.get(p["status"]["level"], 9), p.get("niss") or ""))
    count = lambda lvl: sum(1 for p in secs if p["status"]["level"] == lvl)
    return {
        "period_id": int(period_id), "main_mp": int(main_mp), "points": pts, "problem": main.get("problem"),
        "secondaries": len(secs), "sec_problem": count("problem"), "sec_wait": count("wait"), "sec_ok": count("ok"),
        "sec_neutral": count("neutral"), "elapsed_ms": int((time.time() - t0) * 1000),
    }
