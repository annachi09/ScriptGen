"""All About OUC (RJ 2026-12-10): "add a new menu 'All About OUC' ... map them in your memory and database".

What it is: a read-only reference built from the notes in docs/ouc_knowledge/*.md (what OUC / EWA is and how it works:
status codes, anomaly rules, batches, error codes, glossary), learned from CencoClaw (Minsait's AI) on 2026-12-10.
  * overview()  - modules, their sections and counts, and the "how far to trust it" note (README.md).
  * search()    - full-text search over every table row / bullet / SQL block of the notes (no DB).
  * verify()    - READ ONLY: reads the lookup tables (COD_DEVELOP / NAME_TYPE) that hold the real description of each code
                  family, so a code shown in the notes can be confirmed against the live DB. Also lists DB codes that the
                  notes do not mention. Schema-first: it checks INFORMATION_SCHEMA before it selects, and says "not found"
                  instead of failing when a table or column differs.
  * notemp_writers() - READ ONLY: GCCOM_NOTICE_TMP grouped by status / program / user (the open question "who sets 5000NOTEMP?").
No table, column or code is typed by the user into any SQL: the table list below is fixed.
Routes (thin hooks in server.py): GET /api/ouc-knowledge/overview | search ; POST /api/ouc-knowledge/verify | notemp-writers.
"""
from __future__ import annotations

import re
import threading
from pathlib import Path

from app.db import mssql

ROOT = Path(__file__).resolve().parents[1]
KB_DIR = ROOT / "docs" / "ouc_knowledge"

# file stem -> label shown on the menu (order = tab order). Any other docs/ouc_knowledge/<name>.md is picked up automatically:
# its label is the first heading without the "OUC knowledge - " prefix, and it is listed after these (alphabetical).
MODULES = [
    ("map", "Map of the repo"),
    ("readings", "Readings & metering"),
    ("billing", "Billing"),
    ("billing_calculation", "Billing: calculation modules"),
    ("billing_tariffs", "Billing: tariffs & prices"),
    ("billing_tax_rounding_anomalies", "Billing: tax, rounding, anomalies"),
    ("billing_printing_numbering", "Billing: printing & numbering"),
    ("billing_balance_control", "Billing: prepaid balance control"),
    ("billing_subsidies", "Billing: subsidies"),
    ("billing_authorizations", "Billing: authorizations"),
    ("payments", "Payments & collections"),
    ("payments_allocation", "Payments: registering & allocation"),
    ("payments_cancel_credits_cash", "Payments: cancels, credits, cash desks"),
    ("payments_direct_debit_files", "Payments: direct-debit bank files"),
    ("debt", "Debt management"),
    ("customer_service", "Customer service"),
    ("glossary", "Glossary & codes"),
]
MODULE_LABEL = dict(MODULES)


def _module_list() -> list[tuple[str, str]]:
    """Known modules first (in order), then any other .md in the folder with a label taken from its first heading."""
    out = list(MODULES)
    known = {m for m, _l in out}
    extra = []
    if KB_DIR.is_dir():
        for p in sorted(KB_DIR.glob("*.md")):
            if p.stem == "README" or p.stem in known:
                continue
            label = p.stem.replace("_", " ").title()
            try:
                for line in p.read_text(encoding="utf-8", errors="replace").splitlines():
                    if line.startswith("# "):
                        label = re.sub(r"^OUC (?:/ EWA )?(?:knowledge)?\s*[-:]\s*", "", line[2:].strip()).strip() or label
                        break
            except OSError:
                pass
            extra.append((p.stem, label[:60]))
    return out + extra


# code family -> its lookup table (all keyed by COD_DEVELOP with a NAME_TYPE description). The schema is found at run time.
LOOKUPS = [
    ("Bill status (ESTFAC)", "GCCOM_BILL_STATUS"),
    ("Notice-tmp status (NOTEMP)", "GCCOM_NOTICE_TMP_STATUS"),
    ("Item-to-bill status (STTOBILL)", "GCCOM_ITEMS_TO_BILL_STATUS"),
    ("Billing anomaly status (ESTAN)", "GCCOM_ANOMALOUS_STATUS"),
    ("Billing type (TIPFAC)", "GCCOM_BILLING_TYPE"),
    ("Reading status (STSRED)", "GCGT_RE_READ_STATUS"),
    ("Reading type (TIPTL)", "GCGT_RE_READING_TYPE"),
    ("No-read code (NRDCOD)", "GCGT_RE_NO_READ_CODE"),
    ("Route status (RUSTA)", "GCGT_RE_ROUTE_STATUS"),
    ("Cycle status (ESTCI)", "GCGT_RE_CYCLE_STATUS"),
    ("Measurement point status (STAMPO)", "GCGT_RE_MEASURE_POINT_STATUS"),
    ("Supply status", "GCCOM_SUPPLY_STATUS"),
    ("Consumption type (TPCONS)", "GCCOM_CONSUM_TYPE"),
]
SCHEMA_PREFERENCE = ("OUC_COMMON_ADMIN", "OUC_ADMIN", "OUCW_ADMIN")

# ---------------------------------------------------------------- parsing the notes
_lock = threading.Lock()
_cache: dict = {"sig": None, "entries": [], "trust": []}
_SEP = re.compile(r"^:?-{3,}:?$")
_HEAD = re.compile(r"^(#{1,4})\s+(.*)$")
_BULLET = re.compile(r"^(\s*)([-*]|\d+\.)\s+(.*)$")


def _plain(text: str) -> str:
    return re.sub(r"[`*]", "", text or "").strip()


def _parse_file(path: Path, module: str) -> list[dict]:
    out: list[dict] = []
    heads: list[str] = []
    in_code, code_buf, table_head = False, [], None

    def add(kind: str, text: str, cells=None, head=None):
        section = " › ".join(heads[1:]) if len(heads) > 1 else (heads[0] if heads else "")
        out.append({"id": f"{module}-{len(out)}", "module": module, "module_label": MODULE_LABEL.get(module, module),
                    "section": section, "kind": kind, "text": text, "cells": cells, "head": head})

    for raw in path.read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.rstrip()
        if line.startswith("```"):
            if in_code:
                add("sql", "\n".join(code_buf))
                code_buf, in_code = [], False
            else:
                in_code = True
            continue
        if in_code:
            code_buf.append(line)
            continue
        m = _HEAD.match(line)
        if m:
            level = len(m.group(1))
            heads = heads[: level - 1] + [_plain(m.group(2))]
            table_head = None
            continue
        if not line.strip():
            table_head = None
            continue
        if line.lstrip().startswith("|"):
            cells = [_plain(c) for c in line.strip().strip("|").split("|")]
            if all(_SEP.match(c) for c in cells if c):
                continue
            if table_head is None:
                table_head = cells
                continue
            add("row", " | ".join(cells), cells=cells, head=table_head)
            continue
        b = _BULLET.match(line)
        text = _plain(b.group(3) if b else line.strip())
        if text:
            add("note", text)
    return out


def _load() -> list[dict]:
    files = sorted(KB_DIR.glob("*.md")) if KB_DIR.is_dir() else []
    sig = tuple((p.name, p.stat().st_mtime) for p in files)
    with _lock:
        if _cache["sig"] == sig:
            return _cache["entries"]
        entries: list[dict] = []
        trust: list[str] = []
        MODULE_LABEL.update(dict(_module_list()))
        for p in files:
            if p.stem == "README":
                trust = _readme_trust(p)
                continue
            entries.extend(_parse_file(p, p.stem))
        _cache.update(sig=sig, entries=entries, trust=trust)
        return entries


def _readme_trust(path: Path) -> list[str]:
    """The bullets under '## How reliable is it' and '## Open items' of README.md."""
    out, on = [], False
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("## "):
            on = line.lower().startswith(("## how reliable", "## open items"))
            if on:
                out.append("§" + line[3:].strip())
            continue
        if on and line.strip():
            out.append(_plain(re.sub(r"^\s*(?:[-*]|\d+\.)\s+", "", line)))
    return out


# ---------------------------------------------------------------- public API
def overview() -> dict:
    entries = _load()
    mods = []
    for stem, label in _module_list():
        secs: dict[str, int] = {}
        for e in entries:
            if e["module"] == stem:
                secs[e["section"]] = secs.get(e["section"], 0) + 1
        if secs:
            mods.append({"id": stem, "label": label, "count": sum(secs.values()),
                         "sections": [{"name": k, "count": v} for k, v in secs.items()]})
    return {"modules": mods, "total": len(entries), "trust": _cache["trust"], "folder": "docs/ouc_knowledge",
            "found": bool(entries), "source": "CencoClaw (Minsait AI, project ouc), learned 2026-12-10"}


def search(q: str = "", module: str = "", section: str = "", limit: int = 120) -> dict:
    entries = _load()
    tokens = [t for t in re.split(r"\s+", (q or "").lower().strip()) if t]
    hits = []
    for e in entries:
        if module and e["module"] != module:
            continue
        if section and e["section"] != section:
            continue
        if tokens:
            hay = (e["section"] + " " + e["text"]).lower()
            if not all(t in hay for t in tokens):
                continue
            words = set(re.findall(r"[a-z0-9_]+", e["text"].lower()))
            score = sum(3 if t in words else 1 for t in tokens) + (1 if e["kind"] == "row" else 0)
        else:
            score = 0
        hits.append((score, e))
    if tokens:
        hits.sort(key=lambda x: -x[0])
    total = len(hits)
    return {"q": q, "module": module, "section": section, "total": total, "shown": min(total, limit),
            "entries": [e for _s, e in hits[:limit]]}


def _rows(res) -> list[dict]:
    return [{str(c).lower(): v for c, v in zip(res.columns, r)} for r in res.rows]


def _find_tables(conn, names: list[str]) -> dict[str, dict]:
    """table name -> {schema, columns:set} (INFORMATION_SCHEMA first - schema-first rule)."""
    in_list = ",".join(f"'{n}'" for n in names)               # fixed names from LOOKUPS, never user input
    tabs = _rows(mssql.run_query(conn, f"SELECT TABLE_SCHEMA, TABLE_NAME FROM INFORMATION_SCHEMA.TABLES "
                                       f"WHERE TABLE_NAME IN ({in_list})", timeout_seconds=60))
    cols = _rows(mssql.run_query(conn, f"SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS "
                                       f"WHERE TABLE_NAME IN ({in_list})", timeout_seconds=60))
    found: dict[str, dict] = {}
    for t in tabs:
        name, schema = str(t["table_name"]).upper(), str(t["table_schema"])
        cur = found.get(name)
        if cur is None or _pref(schema) < _pref(cur["schema"]):
            found[name] = {"schema": schema, "columns": set()}
    for c in cols:
        name, schema = str(c["table_name"]).upper(), str(c["table_schema"])
        if name in found and found[name]["schema"] == schema:
            found[name]["columns"].add(str(c["column_name"]).upper())
    return found


def _pref(schema: str) -> int:
    return SCHEMA_PREFERENCE.index(schema) if schema in SCHEMA_PREFERENCE else len(SCHEMA_PREFERENCE)


def verify(conn) -> dict:
    """Read the lookup tables and compare them with the notes. Read only."""
    blob = " ".join(e["text"] for e in _load()).lower()
    found = _find_tables(conn, [t for _l, t in LOOKUPS])
    out, codes, elapsed = [], {}, 0
    for label, table in LOOKUPS:
        info = found.get(table)
        item = {"label": label, "table": table, "schema": info["schema"] if info else None, "found": bool(info),
                "rows": [], "missing_in_notes": [], "note": ""}
        if not info:
            item["note"] = "table not found in this database"
        elif not {"COD_DEVELOP", "NAME_TYPE"} <= info["columns"]:
            item["note"] = "columns differ: " + ", ".join(sorted(info["columns"]))[:200]
        else:
            res = mssql.run_query(conn, f"SELECT COD_DEVELOP AS code, NAME_TYPE AS name FROM "
                                        f"{info['schema']}.{table} ORDER BY COD_DEVELOP", timeout_seconds=60)
            elapsed += getattr(res, "elapsed_ms", 0) or 0
            item["rows"] = [{"code": str(r["code"]), "name": "" if r["name"] is None else str(r["name"])} for r in _rows(res)]
            for r in item["rows"]:
                codes.setdefault(r["code"], {"name": r["name"], "table": table})
                if r["code"].lower() not in blob:
                    item["missing_in_notes"].append(r["code"])
        out.append(item)
    return {"tables": out, "codes": codes, "elapsed_ms": elapsed,
            "found": sum(1 for t in out if t["rows"]), "total": len(out)}


def notemp_writers(conn) -> dict:
    """GCCOM_NOTICE_TMP by status / program / user - who writes which NOTEMP status. Read only (aggregate)."""
    found = _find_tables(conn, ["GCCOM_NOTICE_TMP"]).get("GCCOM_NOTICE_TMP")
    if not found:
        return {"found": False, "rows": [], "note": "GCCOM_NOTICE_TMP not found in this database"}
    cols = found["columns"]
    if "COD_STATUS" not in cols:
        return {"found": True, "rows": [], "note": "COD_STATUS not in GCCOM_NOTICE_TMP: " + ", ".join(sorted(cols))[:200]}
    sel, grp = ["COD_STATUS AS status"], ["COD_STATUS"]
    for c in ("UPDATE_PROGRAM", "UPDATE_USER"):
        if c in cols:
            sel.append(f"{c} AS {c.lower()}")
            grp.append(c)
    sel.append("COUNT(*) AS num_rows")
    if "UPDATE_DATE" in cols:
        sel.append("MAX(UPDATE_DATE) AS last_update")
    sql = (f"SELECT {', '.join(sel)} FROM {found['schema']}.GCCOM_NOTICE_TMP "
           f"GROUP BY {', '.join(grp)} ORDER BY COD_STATUS, COUNT(*) DESC")
    res = mssql.run_query(conn, sql, timeout_seconds=120)
    rows = [{k: ("" if v is None else str(v)) for k, v in r.items()} for r in _rows(res)]
    return {"found": True, "rows": rows, "columns": [c.split(" AS ")[-1] for c in sel],
            "note": "" if len(sel) > 2 else "UPDATE_PROGRAM / UPDATE_USER columns not present - only counts per status."}


# ---------------------------------------------------------------- topic pages (RJ 2026-12-20)
# RJ: "redo the knowledge base, it is not engaging so plain. make good format and good layouts.. illustrations, workflow,
# examples drawings.. labels, like a professional website presentation". The page (web/static/sg-ouc-kb.js) now shows
# one topic = one note as an article; these two calls give it the topic list (grouped) and one note as ordered blocks
# (headings, paragraphs, lists, tables, code) with the inline markdown kept so the page can style codes and tables.
GROUPS = [
    ("start", "Start here", ("map", "glossary", "glossary_terms_usage", "relations_entities_deep", "customer_data_model")),
    ("readings", "Readings & meters", ("readings", "meter_", "device_", "irregularities")),
    ("billing", "Billing", ("billing",)),
    ("payments", "Payments & accounts", ("payments", "account_")),
    ("debt", "Debt & collection", ("debt", "dunning")),
    ("contracts", "Contracts, supplies & requests", ("contract", "new_supply", "enrolment", "work_orders", "locks")),
    ("customer", "Customer service", ("customer", "campaigns")),
    ("platform", "Platform & batches", ("batch_framework", "workflow_engine", "accounting_erp")),
]


def _group_of(stem: str) -> str:
    for gid, _label, prefixes in GROUPS:
        if stem in prefixes or any(stem.startswith(p) for p in prefixes if p.endswith("_") or len(p) > 3):
            return gid
    return "platform"


def _title_of(lines: list[str], stem: str) -> str:
    for line in lines:
        if line.startswith("# "):
            t = re.sub(r"^OUC (?:/ EWA )?(?:knowledge)?\s*[-:]\s*", "", line[2:].strip()).strip()
            return t or stem
    return MODULE_LABEL.get(stem, stem.replace("_", " ").capitalize())


def _blocks(lines: list[str]) -> list[dict]:
    out: list[dict] = []
    in_code, code = False, []
    table = None
    lst = None

    def flush():
        nonlocal table, lst
        if table:
            out.append(table)
        if lst:
            out.append(lst)
        table, lst = None, None

    for raw in lines:
        line = raw.rstrip()
        if line.startswith("```"):
            if in_code:
                out.append({"t": "code", "text": "\n".join(code)})
                code, in_code = [], False
            else:
                flush()
                in_code = True
            continue
        if in_code:
            code.append(line)
            continue
        m = _HEAD.match(line)
        if m:
            flush()
            if len(m.group(1)) > 1:
                out.append({"t": "h", "level": len(m.group(1)), "text": m.group(2).strip()})
            continue
        if not line.strip():
            flush()
            continue
        if line.lstrip().startswith("|"):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if all(_SEP.match(c) for c in cells if c):
                continue
            if lst:
                out.append(lst)
                lst = None
            if table is None:
                table = {"t": "table", "head": cells, "rows": []}
            else:
                table["rows"].append(cells)
            continue
        b = _BULLET.match(line)
        if b:
            if table:
                out.append(table)
                table = None
            kind = "ol" if b.group(2)[0].isdigit() else "ul"
            if not lst or lst["t"] != kind:
                if lst:
                    out.append(lst)
                lst = {"t": kind, "items": []} if kind == "ul" else {"t": kind, "items": [], "nums": []}
            lst["items"].append(b.group(3).strip())
            if kind == "ol":
                lst["nums"].append(int(re.sub(r"\D", "", b.group(2)) or 0) or len(lst["items"]))
            continue
        if lst and raw.startswith(("  ", "\t")):
            lst["items"][-1] += " " + line.strip()
            continue
        flush()
        out.append({"t": "p", "text": line.strip()})
    flush()
    if in_code and code:
        out.append({"t": "code", "text": "\n".join(code)})
    return out


def _summary(blocks: list[dict]) -> str:
    """The intro paragraph (before the first ## heading), not the source line; else the section names."""
    for b in blocks:
        if b["t"] == "h":
            break
        if b["t"] == "p" and not re.match(r"^\W*(source|related|scope)\b", b["text"].lower()):
            s = _plain(b["text"]).lstrip("> ").strip()
            return s if len(s) <= 260 else s[:257].rsplit(" ", 1)[0] + "…"
    secs = [_plain(b["text"]) for b in blocks if b["t"] == "h" and b["level"] == 2][:4]
    return ("Covers: " + " · ".join(secs)) if secs else ""


def topics() -> dict:
    _load()
    items = []
    for stem, label in _module_list():
        p = KB_DIR / f"{stem}.md"
        if not p.is_file():
            continue
        lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
        blocks = _blocks(lines)
        items.append({"id": stem, "title": _title_of(lines, stem), "label": label, "group": _group_of(stem),
                      "summary": _summary(blocks),
                      "sections": [b["text"] for b in blocks if b["t"] == "h" and b["level"] == 2][:12],
                      "tables": sum(1 for b in blocks if b["t"] == "table"),
                      "words": sum(len(str(b.get("text", ""))) for b in blocks) // 6})
    return {"groups": [{"id": g, "label": l} for g, l, _p in GROUPS], "topics": items,
            "total_facts": len(_load()), "source": "CencoClaw (Minsait AI, project ouc), learned 2026-12-10",
            "trust": _cache["trust"]}


def topic(stem: str) -> dict:
    stem = re.sub(r"[^A-Za-z0-9_]", "", stem or "")
    p = KB_DIR / f"{stem}.md"
    if not stem or stem == "README" or not p.is_file():
        return {"found": False, "id": stem}
    lines = p.read_text(encoding="utf-8", errors="replace").splitlines()
    blocks = _blocks(lines)
    return {"found": True, "id": stem, "title": _title_of(lines, stem), "group": _group_of(stem),
            "summary": _summary(blocks), "blocks": blocks}
