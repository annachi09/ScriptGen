"""
Readings Hub > Monthly IBOS Reading - Excel report (RJ 2026-12-21).

RJ: "generate an excel report with good formatting, the report will contain all readings for that month, on 2nd tab. and
first tab will be summary per reader." + 2 buttons -> "Report + summary":
  full=True   sheet 1 "Summary per reader" + sheet 2 "All readings" (the whole month, ~22k rows, ~20 s)
  full=False  sheet 1 only (instant, uses the page's 10-minute summary cache)

Sheet 1: title block (month, source, generated at), KPI tiles, one row per reader (itineraries, meters, readings, read,
no-read, estimated, self-read, zero consumption, % read, % estimated, process errors, last unload, top no-read codes)
with a totals row, then the month's no-read codes. Sheet 2: one row per reading the reader sent (same columns as the
page's meters table), header frozen, filters on, estimated rows shaded by a conditional format (cheap on 20k+ rows).
SQL: app/core/monthly_readers.py; data: web/monthly_readers.py. Read only.
"""
from __future__ import annotations

import datetime as _dt
import io
import re

from openpyxl import Workbook
from openpyxl.formatting.rule import DataBarRule, FormulaRule
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from app.core import monthly_readers as mr
from app.db import mssql
from web import monthly_readers as data

ACCENT = "0F766E"          # teal header
ACCENT_LIGHT = "E6F4F1"
TOTAL_FILL = "D1ECE6"
EST_FILL = "FDECEC"
GREY = "6B7280"
_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")

THIN = Side(style="thin", color="D1D5DB")
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)
HEAD_FONT = Font(bold=True, color="FFFFFF")
HEAD_FILL = PatternFill("solid", fgColor=ACCENT)
HEAD_ALIGN = Alignment(horizontal="center", vertical="center", wrap_text=True)


def _clean(v):
    return _ILLEGAL.sub("", v) if isinstance(v, str) else v


def _dt_or_none(v):
    if not v:
        return None
    try:
        return _dt.datetime.fromisoformat(str(v)[:19])
    except ValueError:
        return None


def _header(ws, row: int, labels: list[str]) -> None:
    for c, label in enumerate(labels, 1):
        cell = ws.cell(row=row, column=c, value=label)
        cell.font, cell.fill, cell.alignment, cell.border = HEAD_FONT, HEAD_FILL, HEAD_ALIGN, BORDER
    ws.row_dimensions[row].height = 30


def _widths(ws, widths: list[int]) -> None:
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w


def _period_name(conn, period_id: int) -> str:
    try:
        for p in data.periods(conn)["periods"]:
            if p["id"] == period_id:
                return p["name"]
    except Exception:  # noqa: BLE001 - the name is cosmetic
        pass
    return str(period_id)


def _summary_sheet(ws, conn, period_id: int, period_name: str, summ: dict, full: bool) -> None:
    t = summ["totals"]
    ws.title = "Summary per reader"
    ws.sheet_view.showGridLines = False

    ws["A1"] = f"Monthly IBOS Reading - {period_name}"
    ws["A1"].font = Font(bold=True, size=16, color=ACCENT)
    ws["A2"] = ("What each reader sent from the Route App (EWA_GCGT_RE_ROUTE_INTERFACE.UNLOAD_DATA), billing period "
                f"{period_name} ({period_id}). Generated {_dt.datetime.now():%Y-%m-%d %H:%M} by ScriptGen."
                + ("" if full else " Summary only - use the full report for every reading."))
    ws["A2"].font = Font(italic=True, color=GREY, size=9)

    # KPI tiles (row 4 label, row 5 value)
    tiles = [("Readers", t["readers"], "#,##0"), ("Itineraries", t["itineraries"], "#,##0"), ("Meters", t["meters"], "#,##0"),
             ("Readings", t["readings"], "#,##0"), ("Read", t["read"], "#,##0"), ("No-read", t["no_read"], "#,##0"),
             ("Estimated", t["estimated"], "#,##0"), ("Self-read", t["self_read"], "#,##0"),
             ("% read", (t["read"] / t["readings"]) if t["readings"] else 0, "0.0%")]
    for i, (label, value, fmt) in enumerate(tiles):
        col = i + 1
        lc = ws.cell(row=4, column=col, value=label)
        lc.font, lc.fill, lc.alignment, lc.border = Font(bold=True, color=GREY, size=9), PatternFill("solid", fgColor=ACCENT_LIGHT), HEAD_ALIGN, BORDER
        vc = ws.cell(row=5, column=col, value=value)
        vc.font, vc.alignment, vc.border, vc.number_format = Font(bold=True, size=14, color=ACCENT), Alignment(horizontal="center"), BORDER, fmt
    ws.row_dimensions[5].height = 24

    # per-reader top no-read codes
    top: dict = {}
    try:
        res = mssql.run_query(conn, mr.build_reader_nrc_query(period_id), timeout_seconds=data.TIMEOUT_S)
        for rid, code, name, n in res.rows:
            top.setdefault(data._num(rid), []).append(f"{(name or code or '').strip()} {int(n):,}")
    except mssql.ConnectionError_:
        top = {}

    cols = ["Reader", "Reader code", "Itineraries", "Meters", "Readings", "Read", "No-read", "Estimated", "Self-read",
            "Zero consumption", "% read", "% estimated", "Process errors", "Last unload", "Top no-read codes"]
    hr = 7
    _header(ws, hr, cols)
    r = hr
    for rd in summ["readers"]:
        r += 1
        row = [rd["reader_name"] or "(no reader)", rd["reader_code"], rd["itineraries"], rd["meters"], rd["readings"],
               rd["read"], rd["no_read"], rd["estimated"], rd["self_read"], rd["zero_cons"],
               f"=IF(E{r}=0,0,F{r}/E{r})", f"=IF(E{r}=0,0,H{r}/E{r})", rd["errors"],
               _dt_or_none(rd["last_unload"]), "; ".join(top.get(rd["reader_id"], [])[:3])]
        for c, v in enumerate(row, 1):
            cell = ws.cell(row=r, column=c, value=_clean(v))
            cell.border = BORDER
            if 3 <= c <= 10 or c == 13:
                cell.number_format = "#,##0"
            elif c in (11, 12):
                cell.number_format = "0.0%"
            elif c == 14:
                cell.number_format = "yyyy-mm-dd"
                cell.alignment = Alignment(horizontal="center")
        if (r - hr) % 2 == 0:
            for c in range(1, len(cols) + 1):
                ws.cell(row=r, column=c).fill = PatternFill("solid", fgColor="F9FAFB")
    first, last = hr + 1, r
    # totals
    r += 1
    tot = ["Total", "", *[f"=SUM({get_column_letter(c)}{first}:{get_column_letter(c)}{last})" for c in range(3, 11)],
           f"=IF(E{r}=0,0,F{r}/E{r})", f"=IF(E{r}=0,0,H{r}/E{r})", f"=SUM(M{first}:M{last})", "", ""]
    for c, v in enumerate(tot, 1):
        cell = ws.cell(row=r, column=c, value=v)
        cell.font, cell.fill = Font(bold=True), PatternFill("solid", fgColor=TOTAL_FILL)
        cell.border = Border(left=THIN, right=THIN, bottom=THIN, top=Side(style="medium", color=ACCENT))
        cell.number_format = "0.0%" if c in (11, 12) else "#,##0"
    if last >= first:
        ws.conditional_formatting.add(f"K{first}:K{last}", DataBarRule(start_type="num", start_value=0, end_type="num", end_value=1, color="5EB8A9"))
        ws.conditional_formatting.add(f"L{first}:L{last}", DataBarRule(start_type="num", start_value=0, end_type="num", end_value=1, color="F28B82"))
        ws.auto_filter.ref = f"A{hr}:{get_column_letter(len(cols))}{last}"
    ws.freeze_panes = ws.cell(row=hr + 1, column=3)

    # no-read codes of the month
    r += 3
    ws.cell(row=r - 1, column=1, value="No-read codes this month").font = Font(bold=True, size=12, color=ACCENT)
    _header(ws, r, ["No-read reason", "Code", "Readings", "Estimated", "% of readings"])
    start = r + 1
    for code in summ.get("no_read_codes") or []:
        r += 1
        vals = [code["name"] or code["code"], code["code"], code["readings"], code["estimated"], f"=IF({t['readings']}=0,0,C{r}/{t['readings']})"]
        for c, v in enumerate(vals, 1):
            cell = ws.cell(row=r, column=c, value=_clean(v))
            cell.border = BORDER
            cell.number_format = "0.0%" if c == 5 else "#,##0"
    if r >= start:
        ws.conditional_formatting.add(f"E{start}:E{r}", DataBarRule(start_type="num", start_value=0, end_type="max", color="F6B26B"))

    _widths(ws, [30, 14, 12, 11, 11, 11, 11, 11, 11, 15, 10, 12, 10, 13, 60])
    ws.page_setup.orientation = "landscape"
    ws.page_setup.fitToWidth = 1
    ws.sheet_properties.pageSetUpPr.fitToPage = True
    ws.print_title_rows = f"{hr}:{hr}"


def _readings_sheet(wb, conn, period_id: int, period_name: str) -> int:
    ws = wb.create_sheet("All readings")
    res = mssql.run_query(conn, mr.build_meters_query(period_id), timeout_seconds=data.TIMEOUT_S)
    cols = ["Reader code", "Reader", "Itinerary", "Route status", "Unloaded", "Read seq", "Meter", "NISS", "MP id",
            "Reading id", "Value", "Reading date", "No-read code", "No-read reason", "Estimated", "Self-read",
            "Zero consumption", "Tries", "Comment"]
    _header(ws, 1, cols)
    statuses = {"RUSTA00005": "Closed", "RUSTA00016": "Pending validation", "RUSTA00002": "Being read", "RUSTA00007": "Partially read",
                "RUSTA00015": "Downloaded", "RUSTA00003": "Generated", "RUSTA00017": "Reassigned", "RUSTA00018": "Pending iBOS / batch validation"}
    yn = lambda b: "Yes" if data._bool(b) else "No"  # noqa: E731
    n = 0
    for row in res.rows:
        (rid, rcode, rname, route, ext, rstat, unload, mp, seq, serial, niss, reading, value, rdate, nrc, nrc_name,
         est, selfr, zero, tries, comments) = row
        n += 1
        ws.append([_clean(data._txt(rcode)), _clean(data._txt(rname)), data._txt(ext) or route,
                   statuses.get(data._txt(rstat) or "", data._txt(rstat)), unload if isinstance(unload, _dt.datetime) else _dt_or_none(unload),
                   data._num(seq), data._txt(serial), data._txt(niss), data._num(mp), data._num(reading), data._num(value),
                   rdate if isinstance(rdate, _dt.datetime) else _dt_or_none(rdate), data._txt(nrc), _clean(data._txt(nrc_name)),
                   yn(est), yn(selfr), yn(zero), data._num(tries), _clean(data._txt(comments))])
    last = n + 1
    if n:
        for col, fmt in (("E", "yyyy-mm-dd"), ("L", "yyyy-mm-dd hh:mm"), ("K", "#,##0.##"), ("I", "0"), ("J", "0")):
            for (cell,) in ws[f"{col}2:{col}{last}"]:
                cell.number_format = fmt
        ws.conditional_formatting.add(f"A2:S{last}", FormulaRule(formula=['$O2="Yes"'], fill=PatternFill("solid", fgColor=EST_FILL)))
        ws.conditional_formatting.add(f"M2:N{last}", FormulaRule(formula=['$M2<>""'], font=Font(color="B45309", bold=True)))
    ws.auto_filter.ref = f"A1:S{max(last, 1)}"
    ws.freeze_panes = "D2"
    _widths(ws, [12, 26, 12, 16, 11, 8, 15, 14, 10, 12, 11, 16, 13, 30, 10, 10, 12, 7, 60])
    ws.sheet_properties.tabColor = ACCENT
    return n


def build_report(conn, period_id: int, *, full: bool = True) -> tuple[bytes, str, dict]:
    period_id = int(period_id)
    summ = data.summary(conn, period_id)
    name = _period_name(conn, period_id)
    wb = Workbook()
    _summary_sheet(wb.active, conn, period_id, name, summ, full)
    wb.active.sheet_properties.tabColor = "14B8A6"
    n = _readings_sheet(wb, conn, period_id, name) if full else 0
    wb.properties.title = f"Monthly IBOS Reading - {name}"
    wb.properties.creator = "ScriptGen"
    buf = io.BytesIO()
    wb.save(buf)
    safe = re.sub(r"[^A-Za-z0-9 _-]+", "", name).strip().replace(" ", "_") or str(period_id)
    fname = f"Monthly_IBOS_Reading_{safe}{'' if full else '_summary'}.xlsx"
    return buf.getvalue(), fname, {"readers": summ["totals"]["readers"], "readings": n}
