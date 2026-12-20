"""
Dashboard reports by e-mail (RJ 2026-12-20).

RJ: "add in settings a new functionality to send reports (the excel of the dashboard i choose, here i will choose the
dashboard and set which emails will send it to ...)". A report = one dashboard (a "source": the page's own detect
function, the same one its Overview card uses) + a recipient list + an optional daily send time. The Excel holds the
dashboard's data table (one row per result row) and a Summary sheet with the page's headline numbers.

- web/server.py registers the sources (register_sources) because it owns the detect functions; this module only
  needs `fn(user) -> response dict`.
- Reports are stored in data/report_schedules.json (names, e-mail addresses, times - no secrets). SMTP settings come
  from Settings > E-mail alerts, so they are never entered twice.
- alerts._tick() calls tick() once a minute for the daily sends; one report runs at a time (the app's
  "one query at a time" rule).
"""
from __future__ import annotations

import datetime
import io
import json
import os
import re
import threading
import uuid
from typing import Any, Callable, Optional

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Font

from app.config import load_config
from app.utils.paths import get_data_dir
from web import applog

_log = applog.get("reports")
_SOURCES: dict[str, tuple[str, str, Callable[[str], Any]]] = {}   # key -> (label, page, fn(user) -> response dict)
_LOCK = threading.Lock()          # file access
_RUN_LOCK = threading.Lock()      # one report at a time
SCHEDULED_USER = "scheduled-report"
MAX_ROWS = 200_000
MAX_ATTACHMENT_BYTES = 22 * 1024 * 1024    # most mail servers refuse more than ~25 MB
MAX_REPORTS = 25
MAX_RECIPIENTS = 20
XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
_EMAIL_RE = re.compile(r"^[^@\s;,]+@[^@\s;,]+\.[^@\s;,]+$")
_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")


class ReportError(Exception):
    """A problem the person can act on (shown as is)."""


def register_sources(sources: dict[str, tuple[str, str, Callable[[str], Any]]]) -> None:
    _SOURCES.clear()
    _SOURCES.update(sources)


def list_sources() -> list[dict]:
    return sorted(({"key": k, "label": v[0], "page": v[1]} for k, v in _SOURCES.items()), key=lambda s: s["label"].lower())


# ---------------------------------------------------------------- storage
def _path():
    return get_data_dir() / "report_schedules.json"


def _load() -> list[dict]:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    items = data.get("reports") if isinstance(data, dict) else None
    return [r for r in items if isinstance(r, dict)] if isinstance(items, list) else []


def _save(items: list[dict]) -> None:
    p = _path()
    tmp = p.with_name(f"{p.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps({"reports": items}, indent=1), encoding="utf-8")
    os.replace(tmp, p)


def list_reports() -> list[dict]:
    with _LOCK:
        return _load()


def _clean_recipients(value: Any) -> list[str]:
    parts = re.split(r"[;,\s]+", value) if isinstance(value, str) else list(value or [])
    out: list[str] = []
    for p in parts:
        p = str(p).strip()
        if not p:
            continue
        if not _EMAIL_RE.match(p):
            raise ReportError(f"'{p}' is not a valid e-mail address.")
        if p.lower() not in {o.lower() for o in out}:
            out.append(p)
    if not out:
        raise ReportError("Add at least one recipient e-mail address.")
    if len(out) > MAX_RECIPIENTS:
        raise ReportError(f"At most {MAX_RECIPIENTS} recipients per report.")
    return out


def _clean_time(value: Any) -> str:
    v = str(value or "").strip()
    if not v:
        return ""
    m = re.match(r"^([01]?\d|2[0-3]):([0-5]\d)$", v)
    if not m:
        raise ReportError("The daily time must look like 07:30 (24-hour clock), or be empty for 'send manually only'.")
    return f"{int(m.group(1)):02d}:{m.group(2)}"


def save_report(data: dict) -> dict:
    source = str(data.get("source") or "")
    if source not in _SOURCES:
        raise ReportError("Choose a dashboard from the list.")
    name = str(data.get("name") or "").strip()[:80] or _SOURCES[source][0]
    rec = {
        "name": name, "source": source, "recipients": _clean_recipients(data.get("recipients")),
        "daily_time": _clean_time(data.get("daily_time")), "enabled": bool(data.get("enabled", True)),
    }
    with _LOCK:
        items = _load()
        rid = str(data.get("id") or "")
        existing = next((r for r in items if r.get("id") == rid), None) if rid else None
        if existing is None:
            if len(items) >= MAX_REPORTS:
                raise ReportError(f"At most {MAX_REPORTS} reports - delete one first.")
            rec["id"] = uuid.uuid4().hex[:10]
            items.append(rec)
        else:
            for k in ("last_run_at", "last_status", "last_rows", "last_sent_date", "last_attempt_at"):
                if k in existing:
                    rec[k] = existing[k]
            rec["id"] = rid
            items[items.index(existing)] = rec
        _save(items)
    return rec


def delete_report(rid: str) -> bool:
    with _LOCK:
        items = _load()
        kept = [r for r in items if r.get("id") != rid]
        if len(kept) == len(items):
            return False
        _save(kept)
    return True


def _record_run(rid: str, **fields: Any) -> None:
    with _LOCK:
        items = _load()
        for r in items:
            if r.get("id") == rid:
                r.update(fields)
        _save(items)


# ---------------------------------------------------------------- the Excel
def _cell_value(v: Any) -> Any:
    if v is None:
        return ""
    if isinstance(v, bool):
        return "YES" if v else "NO"
    if isinstance(v, (int, float)):
        return v
    if isinstance(v, (list, tuple, set)):
        return _ILLEGAL.sub("", "; ".join(str(x) for x in v))[:32000]
    if isinstance(v, dict):
        return _ILLEGAL.sub("", json.dumps(v, default=str))[:32000]
    return _ILLEGAL.sub("", str(v))[:32000]


def _rows_and_columns(resp: Any) -> tuple[list[str], list[list[Any]]]:
    rows = resp.get("rows") if isinstance(resp, dict) else None
    if not isinstance(rows, list):
        raise ReportError("This dashboard has no row data to export.")
    if not rows:
        return [], []
    if isinstance(rows[0], dict):
        cols: list[str] = []
        seen: set = set()
        for r in rows[:2000] + rows[-200:]:
            for k in r:
                if k not in seen and not str(k).startswith("_"):
                    seen.add(k)
                    cols.append(k)
        return cols, [[r.get(c) for c in cols] for r in rows]
    cols = [str(c) for c in (resp.get("columns") or [])]
    if not cols:
        raise ReportError("This dashboard returns rows without column names.")
    return cols, [list(r) for r in rows]


def build_workbook(source_key: str, title: str = "") -> tuple[bytes, int, str]:
    """Run the dashboard's own detect function and return (xlsx bytes, row count, sheet-safe label)."""
    src = _SOURCES.get(source_key)
    if not src:
        raise ReportError("Unknown dashboard.")
    label, _page, fn = src
    try:
        resp = fn(SCHEDULED_USER)
    except ReportError:
        raise
    except Exception as exc:  # noqa: BLE001 - detect functions raise HTTPException / ConnectionError_ ...
        raise ReportError(f"The dashboard could not be loaded: {getattr(exc, 'detail', None) or exc}") from exc
    cols, rows = _rows_and_columns(resp)
    truncated = len(rows) > MAX_ROWS
    total_rows = len(rows)
    rows = rows[:MAX_ROWS]

    wb = Workbook(write_only=True)
    bold = Font(bold=True)
    # Summary sheet: the page's headline numbers (every short scalar of the response)
    ws0 = wb.create_sheet("Summary")
    ws0.column_dimensions["A"].width = 38
    ws0.column_dimensions["B"].width = 60

    def head(text: str) -> WriteOnlyCell:
        c = WriteOnlyCell(ws0, value=text)
        c.font = bold
        return c
    ws0.append([head(title or label)])
    ws0.append(["Dashboard", label])
    ws0.append(["Generated", datetime.datetime.now().strftime("%Y-%m-%d %H:%M")])
    ws0.append(["Rows in the Data sheet", len(rows)])
    if truncated:
        ws0.append(["Note", f"Only the first {MAX_ROWS:,} of {total_rows:,} rows are included."])
    ws0.append([])
    if isinstance(resp, dict):
        for k, v in resp.items():
            if k in ("rows", "columns", "attrs") or isinstance(v, (list, dict)):
                continue
            if isinstance(v, (int, float, bool)) or (isinstance(v, str) and len(v) <= 200):
                ws0.append([str(k).replace("_", " "), _cell_value(v)])
    ws = wb.create_sheet("Data")
    ws.freeze_panes = "A2"
    hdr = []
    for c in cols:
        cell = WriteOnlyCell(ws, value=str(c))
        cell.font = bold
        hdr.append(cell)
    if hdr:
        ws.append(hdr)
    for r in rows:
        ws.append([_cell_value(v) for v in r])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue(), len(rows), label


# ---------------------------------------------------------------- sending
def _filename(label: str) -> str:
    safe = re.sub(r"[^A-Za-z0-9 _-]+", "", label).strip().replace(" ", "_")[:50] or "report"
    return f"{safe}_{datetime.date.today().isoformat()}.xlsx"


def run_report(rid: str, test_only: bool = False, scheduled: bool = False) -> dict:
    """Build (and unless test_only, e-mail) one report. Returns {status, rows, size_mb, detail}."""
    from web import alerts   # lazy: alerts imports this module's tick
    report = next((r for r in list_reports() if r.get("id") == rid), None)
    if not report:
        raise ReportError("Report not found.")
    if not _RUN_LOCK.acquire(blocking=False):
        raise ReportError("Another report is being prepared right now - try again in a minute.")
    try:
        _record_run(rid, last_attempt_at=datetime.datetime.now().isoformat(timespec="seconds"))
        try:
            data, n_rows, label = build_workbook(report["source"], report.get("name", ""))
            if len(data) > MAX_ATTACHMENT_BYTES:
                raise ReportError(f"The Excel is {len(data) / 1048576:.0f} MB - too big to e-mail (limit about "
                                  f"{MAX_ATTACHMENT_BYTES // 1048576} MB). Use a smaller dashboard.")
            size_mb = round(len(data) / 1048576, 1)
            if test_only:
                return {"status": "ok", "rows": n_rows, "size_mb": size_mb, "detail": "Test only - nothing was sent."}
            cfg = load_config().email
            today = datetime.date.today().isoformat()
            subject = f"[ScriptGen] Report: {report['name']} - {today}"
            body = (f"Hello,\n\nAttached: {report['name']} ({label}) - {n_rows:,} row(s), generated "
                    f"{datetime.datetime.now():%Y-%m-%d %H:%M}.\n\n-- Sent by ScriptGen")
            alerts.send_email(cfg, subject, body, attachments=[(_filename(report["name"]), data, XLSX_MIME)],
                              recipients=report["recipients"])
            _record_run(rid, last_run_at=datetime.datetime.now().isoformat(timespec="seconds"), last_status="sent",
                        last_rows=n_rows, last_sent_date=today)
            _log.info("report %s (%s) sent to %d recipient(s), %d rows", rid, report["source"], len(report["recipients"]), n_rows)
            return {"status": "sent", "rows": n_rows, "size_mb": size_mb,
                    "detail": f"Sent to {', '.join(report['recipients'])}."}
        except Exception as exc:  # noqa: BLE001
            msg = str(exc) if isinstance(exc, (ReportError, RuntimeError)) else f"{type(exc).__name__}: {exc}"
            _record_run(rid, last_run_at=datetime.datetime.now().isoformat(timespec="seconds"),
                        last_status=f"error: {msg[:300]}")
            _log.warning("report %s failed: %s", rid, msg)
            if isinstance(exc, ReportError):
                raise
            raise ReportError(msg) from exc
    finally:
        _RUN_LOCK.release()


def tick() -> None:
    """Called once a minute by alerts._tick: send every enabled report whose daily time has passed today."""
    now = datetime.datetime.now()
    cfg = load_config().email
    retry = datetime.timedelta(minutes=max(1, int(cfg.retry_minutes or 15)))
    for r in list_reports():
        t = r.get("daily_time")
        if not r.get("enabled") or not t or r.get("last_sent_date") == now.date().isoformat():
            continue
        hh, mm = (int(x) for x in t.split(":"))
        if now < now.replace(hour=hh, minute=mm, second=0, microsecond=0):
            continue
        last = r.get("last_attempt_at")
        if last:
            try:
                if now - datetime.datetime.fromisoformat(last) < retry:
                    continue
            except ValueError:
                pass
        try:
            run_report(r["id"], scheduled=True)
        except ReportError:
            pass   # already recorded in last_status; retried after `retry`
        except Exception:  # noqa: BLE001
            _log.exception("scheduled report %s crashed", r.get("id"))
        break   # one report per tick - the next one goes out on the next minute
