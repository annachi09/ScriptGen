"""
Shared table export to Excel (RJ, 2026-12-20).

RJ: "review all menu, each one with a report, should have an update script section and export excel, csv section.
also the ones with sub filter, should show how many is filtered like 50/2000 selected/filtered" -> "Keep existing, add
where missing". The page side (web/static/sg-tabletools.js) collects the rows the page would export (the page's own
CSV when it has one, else the table on screen) and posts them here; this builds a real .xlsx with openpyxl
(write-only, so 100k+ rows stay fast). No database access - it only formats what the browser sends.
"""
from __future__ import annotations

import io
import re
from typing import Any

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Font

MAX_ROWS = 200_000
MAX_COLS = 300
_ILLEGAL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_NUM = re.compile(r"^-?\d{1,15}(\.\d+)?$")


class ExportError(ValueError):
    pass


def _cell(v: Any) -> Any:
    if v is None:
        return ""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return v
    s = _ILLEGAL.sub("", str(v))[:32000]
    # plain numbers become numbers (so Excel can sum them) - but keep codes with leading zeros as text
    if _NUM.match(s) and not (len(s) > 1 and s[0] == "0" and s[1] != ".") and len(s.lstrip("-").split(".")[0]) <= 12:
        try:
            return float(s) if "." in s else int(s)
        except ValueError:
            return s
    return s


def sheet_name(title: str) -> str:
    return (re.sub(r"[\[\]:*?/\\]", " ", title or "Data").strip() or "Data")[:31]


def file_name(title: str) -> str:
    return (re.sub(r"[^A-Za-z0-9 _-]+", "", title or "").strip().replace(" ", "_")[:60] or "export") + ".xlsx"


def build(title: str, columns: list, rows: list) -> bytes:
    if not isinstance(columns, list) or not columns:
        raise ExportError("Nothing to export - no columns.")
    if len(columns) > MAX_COLS:
        raise ExportError(f"Too many columns ({len(columns)}).")
    if len(rows) > MAX_ROWS:
        raise ExportError(f"Too many rows for one Excel file ({len(rows):,} - max {MAX_ROWS:,}). Filter first.")
    wb = Workbook(write_only=True)
    ws = wb.create_sheet(sheet_name(title))
    ws.freeze_panes = "A2"
    bold = Font(bold=True)
    head = []
    for c in columns:
        cell = WriteOnlyCell(ws, value=_cell(str(c)))
        cell.font = bold
        head.append(cell)
    ws.append(head)
    n = len(columns)
    for r in rows:
        vals = list(r)[:n] if isinstance(r, (list, tuple)) else [r]
        ws.append([_cell(v) for v in vals])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
