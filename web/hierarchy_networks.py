"""
Hierarchy Analysis > Networks (difference billed to main) - refresh job + reads of the local copy (RJ 2026-12-21).
SQL: app/core/hierarchy_networks.py (scope, RJ's queries, why). Store: app/db/hierarchy_networks_db.py.

  start_refresh(conn, path, user)  background job: state read -> add missing points -> update changed -> mark unlinked
  status(path)                     job progress + what is stored + last refresh result
  mains(path)                      one row per network (main) with its secondaries counted by status
  network(path, main_mp)           the main + every secondary of one network
Only one refresh runs at a time. Read only on the source DB; writes only the local SQLite file.
"""
from __future__ import annotations

import datetime as _dt
import json
import threading
import time

from app.core import hierarchy_networks as hn
from app.db import hierarchy_networks_db as store
from app.db import mssql

TIMEOUT_S = 300
FULL_FETCH_OVER = 20000      # more missing points than this -> one whole-scope detail query instead of id chunks
_job: dict = {"running": False}
_lock = threading.Lock()


def _now() -> str:
    return _dt.datetime.now().isoformat(sep=" ", timespec="seconds")


def _int(v):
    if v is None or v == "":
        return None
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def _f(v):
    if v is None or v == "":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def _iso(v):
    if isinstance(v, (_dt.datetime, _dt.date)):
        return v.isoformat(sep=" ")[:19] if isinstance(v, _dt.datetime) else v.isoformat()
    return _txt(v)


def _txt(v):
    return None if v is None else (str(v).strip() or None)


def _set(**kw):
    with _lock:
        _job.update(kw)


def start_refresh(conn, path: str, user: str) -> dict:
    with _lock:
        if _job.get("running"):
            return {"started": False, "job": dict(_job)}
        _job.clear()
        _job.update({"running": True, "user": user, "started_at": _now(), "step": "Reading the networks from OUC…",
                     "done": 0, "total": 0, "error": None})
    threading.Thread(target=_run, args=(conn, path), daemon=True, name="scriptgen-hier-networks").start()
    return {"started": True, "job": dict(_job)}


def _run(conn, path: str) -> None:
    t0 = time.time()
    try:
        with store.connect(path) as db0:
            manual = set(store.manual_mains(db0))
        res = mssql.run_query(conn, hn.build_state_query(sorted(manual)), timeout_seconds=TIMEOUT_S)
        state = {}
        for r in res.rows:
            mp, main, st, typ, mod, ss = r
            state[_int(mp)] = (_int(main), _txt(st), _txt(typ), _txt(ss), _int(mod))
        now = _now()
        with store.connect(path) as db:
            local = store.local_state(db)
            missing = [m for m in state if m not in local]
            _set(step=f"{len(state):,} points in OUC · {len(missing):,} not stored yet", total=len(missing), done=0)

            details = {}
            if len(missing) > FULL_FETCH_OVER:
                _set(step=f"Fetching {len(missing):,} new points (whole scope, ~1 min)…")
                for r in mssql.run_query(conn, hn.build_details_query(None), timeout_seconds=TIMEOUT_S).rows:
                    details[_int(r[4])] = r
                _set(done=len(missing))
            else:
                for i in range(0, len(missing), hn.DETAIL_CHUNK):
                    chunk = missing[i:i + hn.DETAIL_CHUNK]
                    for r in mssql.run_query(conn, hn.build_details_query(chunk), timeout_seconds=TIMEOUT_S).rows:
                        details[_int(r[4])] = r
                    _set(done=min(i + len(chunk), len(missing)), step=f"Fetching new points… {min(i + len(chunk), len(missing)):,} / {len(missing):,}")

            _set(step="Saving…")
            mains = [m for m, (main, st, typ, ss, mod) in state.items() if hn.is_main(typ, mod, main) and m not in manual]
            nums = store.assign_networks(db, mains, now)
            role = lambda mp, s: "main" if (hn.is_main(s[2], s[4], s[0]) or mp in manual) and s[0] is None else "secondary"  # noqa: E731
            net_of = lambda mp, s: nums.get(mp) if role(mp, s) == "main" else nums.get(s[0])  # noqa: E731

            added = 0
            rows = []
            for mp in missing:
                s = state[mp]
                d = details.get(mp)
                prem, niss, addr, nas = (_txt(d[0]), _txt(d[1]), _int(d[2]), _txt(d[3])) if d else (None, None, None, None)
                ss_id = _int(d[9]) if d else None
                rows.append((mp, s[0], role(mp, s), net_of(mp, s), prem, niss, addr, nas, s[1], s[2], s[3], ss_id, s[4],
                             1, now, now, now))
                added += 1
            db.executemany(f"INSERT OR REPLACE INTO points({', '.join(store.COLUMNS)}) VALUES ({', '.join('?' * len(store.COLUMNS))})", rows)

            updated, relinked = 0, 0
            upd = []
            for mp, s in state.items():
                old = local.get(mp)
                if not old:
                    continue
                o_main, o_st, o_typ, o_ss, o_mod, o_linked, o_role = old
                if (o_main, o_st, o_typ, o_ss, o_mod) != (s[0], s[1], s[2], s[3], s[4]) or not o_linked:
                    upd.append((s[0], role(mp, s), net_of(mp, s), s[1], s[2], s[3], s[4], now, now, mp))
                    updated += 1 if (o_main, o_st, o_typ, o_ss, o_mod) != (s[0], s[1], s[2], s[3], s[4]) else 0
                    relinked += 0 if o_linked else 1
            db.executemany("UPDATE points SET id_main_mp = ?, role = ?, network_nr = ?, mp_status = ?, mp_type = ?, ss_status = ?, "
                           "calc_module = ?, linked = 1, last_seen = ?, last_change = ? WHERE id_mp = ?", upd)
            db.execute("UPDATE points SET last_seen = ? WHERE linked = 1", (now,))

            gone = [mp for mp, old in local.items() if mp not in state and old[5]]
            db.executemany("UPDATE points SET linked = 0, last_change = ? WHERE id_mp = ?", [(now, mp) for mp in gone])
            result = {"at": now, "seconds": round(time.time() - t0, 1), "in_ouc": len(state), "added": added,
                      "updated": updated, "relinked": relinked, "unlinked": len(gone),
                      "no_details": sum(1 for m in missing if m not in details)}
            store.set_meta(db, "last_refresh", result)
        _set(running=False, step="Done", result=result, finished_at=_now())
    except Exception as exc:  # noqa: BLE001 - reported to the page
        _set(running=False, step="Failed", error=str(exc), finished_at=_now())


def status(path: str) -> dict:
    with store.connect(path) as db:
        c = db.execute("SELECT SUM(role = 'main') AS mains, SUM(role = 'secondary') AS secs, SUM(linked = 0) AS unlinked, "
                       "COUNT(*) AS points FROM points").fetchone()
        last = store.get_meta(db, "last_refresh")
    with _lock:
        job = dict(_job)
    return {"stored": {"networks": c["mains"] or 0, "secondaries": c["secs"] or 0, "unlinked": c["unlinked"] or 0,
                       "points": c["points"] or 0}, "last_refresh": last, "job": job}


def _row(r) -> dict:
    d = dict(r)
    d["mp_status_name"] = hn.MP_STATUS_NAMES.get(d.get("mp_status") or "", d.get("mp_status"))
    d["ss_status_name"] = hn.SS_STATUS_NAMES.get(d.get("ss_status") or "", d.get("ss_status"))
    d["mp_type_name"] = hn.MP_TYPE_NAMES.get(d.get("mp_type") or "", d.get("mp_type"))
    d["hierarchy_type"] = hn.hierarchy_type(d.get("calc_module")) if d.get("role") == "main" else None
    return d


def mains(path: str) -> dict:
    t0 = time.time()
    with store.connect(path) as db:
        rows = db.execute("""
SELECT m.*, COUNT(s.id_mp) AS n_sec,
       SUM(s.mp_status = '1000STAMPO') AS n_sec_connected,
       SUM(s.mp_status = '2000STAMPO') AS n_sec_disconnected,
       SUM(s.mp_status = '3000STAMPO') AS n_sec_inactive,
       SUM(s.ss_status = '2000SSSTAT') AS n_sec_ss_active,
       SUM(s.linked = 0) AS n_sec_unlinked
FROM points m
LEFT JOIN points s ON s.id_main_mp = m.id_mp AND s.role = 'secondary'
WHERE m.role = 'main'
GROUP BY m.id_mp
ORDER BY m.network_nr""").fetchall()
        out = [_row(r) for r in rows]
    return {"rows": out, "count": len(out), "elapsed_ms": int((time.time() - t0) * 1000)}


def network(path: str, main_mp: int) -> dict:
    with store.connect(path) as db:
        rows = db.execute("SELECT * FROM points WHERE id_mp = ? OR (id_main_mp = ? AND role = 'secondary') "
                          "ORDER BY role = 'secondary', niss", (int(main_mp), int(main_mp))).fetchall()
    out = [_row(r) for r in rows]
    if not out:
        raise ValueError(f"Main MP {main_mp} is not in the local copy - Refresh first.")
    return {"main": out[0], "points": out, "count": len(out)}


# =====================================================================================================================
# Readings per billing period of listed networks (RJ 2026-12-21, 18:54 / 19:12) - see app/core/hierarchy_networks.py.
# =====================================================================================================================
_rjob: dict = {"running": False}


def _rset(**kw):
    with _lock:
        _rjob.update(kw)


def periods(conn) -> dict:
    """Billing periods for the From / To pickers (oldest first, up to the current month) - Pending Bills' list."""
    from web import pending_bills
    return pending_bills.periods(conn)


def _parse_niss(text) -> list[str]:
    import re
    out, seen = [], set()
    for t in re.findall(r"[A-Za-z0-9-]+", str(text or "")):
        if t.upper() not in seen:
            seen.add(t.upper())
            out.append(t)
    if len(out) > 20000:
        raise ValueError("Max 20,000 NISS per generation.")
    return out


def check_mains(conn, path: str, niss_text) -> dict:
    """What the listed NISS are: main or not, hierarchy type (calculation module), saved or not, network number."""
    niss = _parse_niss(niss_text)
    if not niss:
        raise ValueError("Type or paste at least one main NISS.")
    found: dict = {}
    for i in range(0, len(niss), 1000):
        for r in mssql.run_query(conn, hn.build_main_lookup_query(niss[i:i + 1000]), timeout_seconds=TIMEOUT_S).rows:
            n, mp, typ, st, main, mod, ss, nsec = r
            key = str(n).strip().upper()
            if key not in found:      # first row = the main MP of that supply when there is one
                found[key] = {"mp": _int(mp), "mp_type": _txt(typ), "mp_status": _txt(st), "main_mp": _int(main),
                              "calc_module": _int(mod), "ss_status": _txt(ss), "n_sec": _int(nsec) or 0}
    with store.connect(path) as db:
        nums = store.network_numbers(db)
    rows = []
    for n in niss:
        f = found.get(n.upper())
        if not f:
            rows.append({"niss": n, "ok": False, "note": "NISS not found"})
            continue
        if f["mp_type"] != hn.MP_TYPE_MAIN or f["main_mp"] is not None:
            rows.append({"niss": n, "ok": False, "mp": f["mp"], "note": f"Not a main ({hn.MP_TYPE_NAMES.get(f['mp_type'], f['mp_type'])})"})
            continue
        rows.append({"niss": n, "ok": True, "mp": f["mp"], "calc_module": f["calc_module"], "hierarchy_type": hn.hierarchy_type(f["calc_module"]),
                     "is_diff_to_main": f["calc_module"] == hn.CALC_MODULE_DIFF_TO_MAIN, "mp_status": f["mp_status"],
                     "mp_status_name": hn.MP_STATUS_NAMES.get(f["mp_status"] or "", f["mp_status"]), "n_sec": f["n_sec"],
                     "saved": f["mp"] in nums, "network_nr": nums.get(f["mp"]),
                     "note": "" if f["calc_module"] == hn.CALC_MODULE_DIFF_TO_MAIN else "Percentage / other hierarchy - needs your confirmation"})
    ok = [r for r in rows if r["ok"]]
    return {"rows": rows, "mains": len(ok), "not_ok": len(rows) - len(ok),
            "percentage": sum(1 for r in ok if not r["is_diff_to_main"]), "not_saved": sum(1 for r in ok if not r["saved"])}


def start_readings(conn, path: str, user: str, niss_text, period_ids: list[int], *, confirm_other: bool = False) -> dict:
    if not period_ids:
        raise ValueError("Pick a From and a To billing period.")
    chk = check_mains(conn, path, niss_text)
    mains = [r for r in chk["rows"] if r["ok"]]
    if not mains:
        raise ValueError("None of the listed NISS is a main measuring point.")
    if chk["percentage"] and not confirm_other:
        raise ValueError(f"{chk['percentage']} of the listed mains are not 'difference billed to main' (percentage / other) - confirm to include them.")
    with _lock:
        if _rjob.get("running"):
            return {"started": False, "job": dict(_rjob)}
        _rjob.clear()
        _rjob.update({"running": True, "user": user, "started_at": _now(), "step": "Starting…", "done": 0, "total": len(mains), "error": None})
    threading.Thread(target=_run_readings, args=(conn, path, user, mains, [int(p) for p in period_ids], _parse_niss(niss_text)),
                     daemon=True, name="scriptgen-hier-readings").start()
    return {"started": True, "job": dict(_rjob), "check": chk}


def _u(row) -> float:
    """Usage counted in the summary. Live 2026-12-21 (network main MP 17, Nov 2026): the main's cycle reading carries the
    meter consumption in READING / CORRECTED_USAGE (3,446) and READY_USAGE 0; its distribution reading (TIPTL00017) carries
    only READY_USAGE (36); secondaries' cycle: corrected 3,434 / ready 3,422. So: distribution -> READY_USAGE; every other
    type -> CORRECTED_USAGE, else READING_USAGE, else READY_USAGE. The gap (main - secondaries - distribution) is shown as
    information: it is not 0 in the live data (12 vs 36 here) - the rule behind the distribution value is still to confirm."""
    keys = ("ready_usage",) if row.get("reading_type") == "TIPTL00017" else ("corrected_usage", "reading_usage", "ready_usage")
    for k in keys:
        if row.get(k) is not None:
            return float(row[k])
    return 0.0


def _save_structure(conn, path: str, mains: list[dict], now: str) -> int:
    """Step 1: every listed network not saved yet gets its structure (main + all secondaries) saved first."""
    with store.connect(path) as db:
        saved = set(store.network_numbers(db))
    missing = [m for m in mains if m["mp"] not in saved]
    for i in range(0, len(missing), hn.NETWORK_BATCH * 4):
        part = missing[i:i + hn.NETWORK_BATCH * 4]
        _rset(step=f"Step 1 - saving the hierarchy structure: {i + len(part):,} / {len(missing):,} network(s)…")
        rows = mssql.run_query(conn, hn.build_details_query(main_mps=[m["mp"] for m in part]), timeout_seconds=TIMEOUT_S).rows
        part_ids = {m["mp"] for m in part}
        with store.connect(path) as db:
            for manual in (False, True):
                ids = [m["mp"] for m in part if (not m["is_diff_to_main"]) == manual]
                if ids:
                    store.assign_networks(db, ids, now, manual=manual)
            nums = store.network_numbers(db)
            recs = []
            for r in rows:
                mp, main = _int(r[4]), _int(r[5])
                is_m = mp in part_ids and main is None
                recs.append((mp, main, "main" if is_m else "secondary", nums.get(mp if is_m else main), _txt(r[0]), _txt(r[1]),
                             _int(r[2]), _txt(r[3]), _txt(r[6]), _txt(r[7]), _txt(r[8]), _int(r[9]), _int(r[10]), 1, now, now, now))
            db.executemany(f"INSERT OR REPLACE INTO points({', '.join(store.COLUMNS)}) VALUES ({', '.join('?' * len(store.COLUMNS))})", recs)
    return len(missing)


def _year_chunks(period_ids: list[int], pnames: dict) -> list[list[int]]:
    """RJ 2026-12-21 (22:10, "proceed" on year by year): the periods of one network are read one year at a time (<= 12 per
    query) so the batch panel can show which period is being worked on; 48 queries per network would be ~4x slower."""
    chunks, cur, cur_year = [], [], None
    for pid in period_ids:
        name = str(pnames.get(pid) or "")
        year = name[-4:] if name[-4:].isdigit() else None
        if cur and (year != cur_year or len(cur) >= 12):
            chunks.append(cur)
            cur = []
        cur.append(pid)
        cur_year = year
    if cur:
        chunks.append(cur)
    return chunks


def _do_network(conn, path: str, run_id: int, main_mp: int, period_ids: list[int], pnames: dict, now: str) -> int:
    """Step 2, one network: all its points x all periods -> network_readings + network_period_summary (replace)."""
    with store.connect(path) as db:
        net = [dict(r) for r in db.execute("SELECT * FROM points WHERE linked = 1 AND (id_mp = ? OR (role = 'secondary' AND id_main_mp = ?))",
                                           (main_mp, main_mp))]
    readings: dict = {}
    ids = [p["id_mp"] for p in net]
    done_periods: list[int] = []
    _rset(current={**(_rjob.get("current") or {}), "points": len(net), "periods_total": len(period_ids), "periods_done": []})
    for chunk in _year_chunks(period_ids, pnames):
        cur = dict(_rjob.get("current") or {})
        cur.update({"working": [pnames.get(p, str(p)) for p in chunk], "working_ids": chunk,
                    "label": f"{pnames.get(chunk[0], chunk[0])} - {pnames.get(chunk[-1], chunk[-1])}"})
        _rset(current=cur)
        for i in range(0, len(ids), 2000):     # very large networks: 2,000 points per query
            for r in mssql.run_query(conn, hn.build_readings_query(ids[i:i + 2000], chunk), timeout_seconds=TIMEOUT_S).rows:
                (mp, per, rid, rtype, utype, pdate, rdate, pval, val, ru, cu, ready, est, rst, nrc, dev, serial) = r
                readings.setdefault((_int(mp), _int(per)), []).append({"id_device": _int(dev), "meter_serial": _txt(serial),
                    "id_reading": _int(rid), "reading_type": _txt(rtype), "usage_type": _txt(utype), "prev_date": _iso(pdate),
                    "reading_date": _iso(rdate), "prev_value": _f(pval), "value": _f(val), "reading_usage": _f(ru),
                    "corrected_usage": _f(cu), "ready_usage": _f(ready), "ind_estimate": _int(est), "read_status": _txt(rst),
                    "no_read_code": _txt(nrc)})
        done_periods += chunk
        cur = dict(_rjob.get("current") or {})
        cur["periods_done"] = list(done_periods)
        _rset(current=cur)
    main_pt = next((p for p in net if p["role"] == "main"), None)
    out_rows, sums = [], []
    for per in period_ids:
        s_main = s_sec = s_dist = 0.0
        has_dist = False
        with_r = 0
        for p in net:
            rs = readings.get((p["id_mp"], per), [])
            with_r += 1 if rs else 0
            base = (main_mp, per, pnames.get(per), p["network_nr"], p["id_mp"], p["role"], p["niss"], p["mp_status"], p["mp_type"], p["linked"])
            if not rs:
                out_rows.append(base + (None,) * 13 + (run_id, now, None, None))
            for x in rs:
                out_rows.append(base + (x["id_reading"], x["reading_type"], x["usage_type"], x["prev_date"], x["reading_date"],
                                        x["prev_value"], x["value"], x["reading_usage"], x["corrected_usage"], x["ready_usage"],
                                        x["ind_estimate"], x["read_status"], x["no_read_code"], run_id, now, x["id_device"], x["meter_serial"]))
                u = _u(x)
                if x["reading_type"] == "TIPTL00017":
                    if p["role"] == "main":
                        s_dist += u
                        has_dist = True
                elif p["role"] == "main":
                    s_main += u
                else:
                    s_sec += u
        diff = s_main - s_sec
        sums.append((main_mp, per, pnames.get(per), main_pt["network_nr"] if main_pt else None, main_pt["niss"] if main_pt else None,
                     main_pt["calc_module"] if main_pt else None, hn.hierarchy_type(main_pt["calc_module"] if main_pt else None),
                     len(net), with_r, len(net) - with_r, round(s_main, 3), round(s_sec, 3), round(diff, 3),
                     round(s_dist, 3) if has_dist else None, round(diff - s_dist, 3) if has_dist else None, run_id, now))
    with store.connect(path) as db:
        qp = ",".join("?" * len(period_ids))
        db.execute(f"DELETE FROM network_readings WHERE main_mp = ? AND id_billing_period IN ({qp})", [main_mp] + period_ids)
        db.execute(f"DELETE FROM network_period_summary WHERE main_mp = ? AND id_billing_period IN ({qp})", [main_mp] + period_ids)
        db.executemany(f"INSERT INTO network_readings({', '.join(store.READING_COLUMNS)}) VALUES ({','.join('?' * len(store.READING_COLUMNS))})", out_rows)
        db.executemany("INSERT INTO network_period_summary VALUES (" + ",".join("?" * 17) + ")", sums)
    _rset(last_network={"points": len(net), "periods_with_readings": sum(1 for x in sums if x[8])})
    return len(out_rows)


def _run_readings(conn, path: str, user: str, mains: list[dict], period_ids: list[int], niss: list[str], run_id: int | None = None) -> None:
    """RJ 2026-12-21 (22:00): "build first the hierarchy for all. then 1 by 1 complete the readings for all periods 1 supply
    first then the next supply, until complete. save this internally". Step 1 saves every structure; step 2 does one network
    (all periods) at a time and records it in reading_run_mains, so an interrupted run continues where it stopped (Continue)."""
    t0 = time.time()
    now = _now()
    try:
        try:
            pnames = {p["id"]: p["name"] for p in periods(conn)["periods"]}
        except Exception:  # noqa: BLE001 - names are cosmetic
            pnames = {}
        with store.connect(path) as db:
            if run_id is None:
                cur = db.execute("INSERT INTO reading_runs(created_at, user, from_period, to_period, period_ids, mains, niss, status) "
                                 "VALUES (?, ?, ?, ?, ?, ?, ?, 'running')",
                                 (now, user, pnames.get(period_ids[0], str(period_ids[0])), pnames.get(period_ids[-1], str(period_ids[-1])),
                                  json.dumps(period_ids), json.dumps([m["mp"] for m in mains]), json.dumps(niss)))
                run_id = cur.lastrowid
            else:
                db.execute("UPDATE reading_runs SET status = 'running' WHERE run_id = ?", (run_id,))
            for m in mains:
                db.execute("INSERT OR IGNORE INTO reading_run_mains(run_id, main_mp, niss, status) VALUES (?, ?, ?, 'pending')",
                           (run_id, m["mp"], m["niss"]))
            todo = {r["main_mp"] for r in db.execute("SELECT main_mp FROM reading_run_mains WHERE run_id = ? AND status <> 'done'", (run_id,))}
        _rset(run_id=run_id)

        added = _save_structure(conn, path, mains, now)

        order = [m for m in mains if m["mp"] in todo]
        with store.connect(path) as db:
            nums = store.network_numbers(db)
        n_rows = n_done = n_failed = 0
        stopped = None
        t_loop = time.time()
        _rset(total=len(order), done=0, loop_started=t_loop, rows_now=0, failed_now=0, pause=False, cancel=False)
        # one connection for the whole loop (RJ 2026-12-21 22:10 - like web/batch_jobs.py: the tunnel handshake costs as much
        # as the query itself)
        with mssql.reuse_connection(conn):
            for k, m in enumerate(order, 1):
                if _rjob.get("pause") or _rjob.get("cancel"):
                    stopped = "cancelled" if _rjob.get("cancel") else "paused"
                    break
                _rset(done=k - 1, step=f"Step 2 - readings, network {k:,} / {len(order):,} · {m['niss']}",
                      current={"main_mp": m["mp"], "niss": m["niss"], "network_nr": nums.get(m["mp"]), "k": k})
                t1 = time.time()
                try:
                    rows = _do_network(conn, path, run_id, m["mp"], period_ids, pnames, now)
                    n_rows += rows
                    n_done += 1
                    ln = _rjob.get("last_network") or {}
                    with store.connect(path) as db:
                        db.execute("UPDATE reading_run_mains SET status = 'done', rows = ?, seconds = ?, error = NULL, done_at = ?, "
                                   "points = ?, periods_with_readings = ? WHERE run_id = ? AND main_mp = ?",
                                   (rows, round(time.time() - t1, 1), _now(), ln.get("points"), ln.get("periods_with_readings"), run_id, m["mp"]))
                except Exception as exc:  # noqa: BLE001 - one bad network does not stop the others
                    n_failed += 1
                    with store.connect(path) as db:
                        db.execute("UPDATE reading_run_mains SET status = 'failed', error = ?, seconds = ?, done_at = ? WHERE run_id = ? AND main_mp = ?",
                                   (str(exc)[:500], round(time.time() - t1, 1), _now(), run_id, m["mp"]))
                _rset(rows_now=n_rows, failed_now=n_failed, done=k)
        with store.connect(path) as db:
            c = db.execute("SELECT COUNT(*) AS n, SUM(status = 'done') AS done, SUM(rows) AS rows FROM reading_run_mains WHERE run_id = ?", (run_id,)).fetchone()
            result = {"run_id": run_id, "networks": c["n"], "done": c["done"] or 0, "failed_now": n_failed, "periods": len(period_ids),
                      "rows": c["rows"] or 0, "rows_now": n_rows, "added_networks": added, "seconds": round(time.time() - t0, 1)}
            status = stopped or ("done" if (c["done"] or 0) == c["n"] else "partial")
            db.execute("UPDATE reading_runs SET status = ?, result = ?, seconds = ? WHERE run_id = ?", (status, json.dumps(result), result["seconds"], run_id))
        step = {"done": "Done", "paused": "Paused - Continue resumes with the next network",
                "cancelled": "Cancelled - Continue resumes with the next network"}.get(status, f"Stopped with {n_failed} network(s) failed - Continue retries them")
        _rset(running=False, step=step, result=result, finished_at=_now(), current=None)
    except Exception as exc:  # noqa: BLE001 - reported to the page
        try:
            with store.connect(path) as db:
                db.execute("UPDATE reading_runs SET status = 'failed', result = ? WHERE run_id = ?", (json.dumps({"error": str(exc)}), _rjob.get("run_id")))
        except Exception:  # noqa: BLE001
            pass
        _rset(running=False, step="Failed", error=str(exc), finished_at=_now())


def resume_readings(conn, path: str, user: str, run_id: int) -> dict:
    """Continue a run that stopped (restart, error): only its networks not done yet, same periods."""
    with store.connect(path) as db:
        run = db.execute("SELECT * FROM reading_runs WHERE run_id = ?", (int(run_id),)).fetchone()
        if not run:
            raise ValueError(f"Run {run_id} not found.")
        done = {r["main_mp"] for r in db.execute("SELECT main_mp FROM reading_run_mains WHERE run_id = ? AND status = 'done'", (int(run_id),))}
        niss = json.loads(run["niss"] or "[]")
        period_ids = json.loads(run["period_ids"] or "[]")
    chk = check_mains(conn, path, "\n".join(niss))
    mains = [r for r in chk["rows"] if r["ok"] and r["mp"] not in done]
    if not mains:
        raise ValueError(f"Run {run_id} is already complete.")
    with _lock:
        if _rjob.get("running"):
            return {"started": False, "job": dict(_rjob)}
        _rjob.clear()
        _rjob.update({"running": True, "user": user, "started_at": _now(), "step": f"Continuing run {run_id}…", "done": 0,
                      "total": len(mains), "error": None, "run_id": int(run_id)})
    threading.Thread(target=_run_readings, args=(conn, path, user, mains, period_ids, niss, int(run_id)),
                     daemon=True, name="scriptgen-hier-readings").start()
    return {"started": True, "job": dict(_rjob), "remaining": len(mains)}


def control_readings(action: str) -> dict:
    """Pause / cancel the running generation after the network being processed (both can be continued later)."""
    with _lock:
        if not _rjob.get("running"):
            raise ValueError("No generation is running.")
        if action not in ("pause", "cancel"):
            raise ValueError("Unknown action.")
        _rjob[action] = True
        _rjob["step"] = f"{'Pausing' if action == 'pause' else 'Cancelling'} after the current network…"
        return dict(_rjob)


def run_networks(path: str, run_id: int, status: str = "", q: str = "", offset: int = 0, limit: int = 200) -> dict:
    """The networks of a run with their progress (done / pending / failed), newest finished first."""
    where, args = ["m.run_id = ?"], [int(run_id)]
    if status in ("done", "pending", "failed"):
        where.append("m.status = ?")
        args.append(status)
    if q.strip():
        where.append("(m.niss LIKE ? OR CAST(n.network_nr AS TEXT) = ?)")
        args += [f"%{q.strip()}%", q.strip()]
    with store.connect(path) as db:
        counts = dict(db.execute("SELECT COUNT(*) AS n, SUM(status = 'done') AS done, SUM(status = 'pending') AS pending, "
                                 "SUM(status = 'failed') AS failed, SUM(rows) AS rows FROM reading_run_mains WHERE run_id = ?",
                                 (int(run_id),)).fetchone())
        total = db.execute(f"SELECT COUNT(*) FROM reading_run_mains m LEFT JOIN networks n ON n.main_mp = m.main_mp WHERE {' AND '.join(where)}",
                           args).fetchone()[0]
        rows = [dict(r) for r in db.execute(
            f"SELECT m.main_mp, m.niss, m.status, m.rows, m.seconds, m.error, m.done_at, m.points, m.periods_with_readings, n.network_nr "
            f"FROM reading_run_mains m LEFT JOIN networks n ON n.main_mp = m.main_mp WHERE {' AND '.join(where)} "
            f"ORDER BY CASE m.status WHEN 'failed' THEN 0 WHEN 'done' THEN 2 ELSE 1 END, m.done_at DESC, n.network_nr "
            f"LIMIT ? OFFSET ?", args + [int(limit), int(offset)])]
    return {"counts": counts, "total": total, "rows": rows, "offset": offset, "limit": limit}


def readings_status(path: str) -> dict:
    with _lock:
        job = dict(_rjob)
    if job.get("running") and job.get("loop_started") and job.get("done"):
        el = time.time() - job["loop_started"]
        rate = job["done"] / el if el > 0 else 0
        job["elapsed_s"] = round(el)
        job["per_network_s"] = round(el / job["done"], 2)
        job["eta_s"] = round((job["total"] - job["done"]) / rate) if rate else None
    with store.connect(path) as db:
        runs = [dict(r) for r in db.execute("SELECT run_id, created_at, user, from_period, to_period, status, result, seconds, mains "
                                            "FROM reading_runs ORDER BY run_id DESC LIMIT 30")]
        prog = {r["run_id"]: dict(r) for r in db.execute(
            "SELECT run_id, COUNT(*) AS n, SUM(status = 'done') AS done, SUM(status = 'failed') AS failed, SUM(rows) AS rows "
            "FROM reading_run_mains GROUP BY run_id")}
        cur = None
    for r in runs:
        r["result"] = json.loads(r["result"]) if r.get("result") else None
        r["n_mains"] = len(json.loads(r.pop("mains") or "[]"))
        p = prog.get(r["run_id"]) or {}
        r["n_done"], r["n_failed"], r["rows"] = p.get("done") or 0, p.get("failed") or 0, p.get("rows") or 0
        if r["status"] == "running" and not (job.get("running") and job.get("run_id") == r["run_id"]):
            r["status"] = "interrupted"     # the server stopped while it ran - Continue picks it up
        r["can_continue"] = r["status"] in ("interrupted", "partial", "failed", "paused", "cancelled") or (r["status"] == "done" and r["n_done"] < r["n_mains"])
    return {"job": job, "runs": runs, "current": cur}


def run_summary(path: str, run_id: int) -> dict:
    """Current saved summary (network x period) for the mains + periods of a run (later runs may have replaced rows)."""
    with store.connect(path) as db:
        run = db.execute("SELECT * FROM reading_runs WHERE run_id = ?", (int(run_id),)).fetchone()
        if not run:
            raise ValueError(f"Run {run_id} not found.")
        mains, pers = json.loads(run["mains"] or "[]"), json.loads(run["period_ids"] or "[]")
        rows = []
        for i in range(0, len(mains), 500):
            part = mains[i:i + 500]
            rows += [dict(r) for r in db.execute(
                f"SELECT * FROM network_period_summary WHERE main_mp IN ({','.join('?' * len(part))}) AND id_billing_period IN ({','.join('?' * len(pers))}) "
                "ORDER BY network_nr, id_billing_period", part + pers)]
    return {"run": {k: run[k] for k in run.keys()}, "rows": rows, "count": len(rows)}


def network_period(path: str, main_mp: int, period_id: int) -> dict:
    with store.connect(path) as db:
        rows = [dict(r) for r in db.execute("SELECT * FROM network_readings WHERE main_mp = ? AND id_billing_period = ? "
                                            "ORDER BY role = 'secondary', niss, reading_type", (int(main_mp), int(period_id)))]
    for r in rows:
        r["reading_type_name"] = hn.READING_TYPES.get(r.get("reading_type") or "", r.get("reading_type"))
        r["mp_status_name"] = hn.MP_STATUS_NAMES.get(r.get("mp_status") or "", r.get("mp_status"))
    return {"rows": rows, "count": len(rows)}


def period_range(conn, from_id: int, to_id: int) -> list[int]:
    """Every billing period from From to To (inclusive, in calendar order of the picker list)."""
    ids = [p["id"] for p in periods(conn)["periods"]]
    if int(from_id) not in ids or int(to_id) not in ids:
        raise ValueError("Pick the From and To billing periods from the list.")
    a, b = ids.index(int(from_id)), ids.index(int(to_id))
    if a > b:
        a, b = b, a
    return ids[a:b + 1]
