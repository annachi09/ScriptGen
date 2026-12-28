"""
Dunning - the meter reading of each work order (RJ, 2026-12-28).

RJ: "for the dunning, can we link the WO with the reading, i want to see the reading type and the value and status, both
termination and disconnection", then "implement, and do an update script in termination, if the reading is out of cycle
change it to disconnection."

The link is a real key, not a date match (read live 2026-12-28):
  GCGT_WO_FIELD_ACTIVITY.ID_FIELD_ACTIVITY -> GCGT_WO_FIELD_DEVICE.ID_FIELD_ACTIVITY
  GCGT_WO_FIELD_DEVICE.ID_FIELD_DEVICE     -> GCGT_WO_READING_DEVICE.ID_FIELD_DEVICE   (READING = value noted on the WO)
  GCGT_WO_READING_DEVICE.ID_READING        -> GCGT_RE_READING.ID_READING
Coverage, last 91 days: all 4,828 resolved metered WOs have their reading. Rows are only written when the WO is resolved,
and non measured water (FOCSDWNM..) has no meter, so no reading. A WO can have more than one reading (active + reactive
energy, or two water meters) - that is why this is a second query joined in Python, never a join that repeats the WO.

Reading types seen: disconnection WOs -> always Control TIPTL00004, Available (91 days). Termination WOs, all history: the type
follows the work-order type - FOCSDWME28 always Disconnection TIPTL00010 (258); ROCSDEME28 (586), FOCSDWME41 (56) and
FOCSDEME28 (8) always Out Of Cycle TIPTL00006. So new Out Of Cycle rows keep coming until the WO configuration changes.

Update script (termination only): READING_TYPE TIPTL00006 -> TIPTL00010 on GCGT_RE_READING, whatever the reading status.
Nothing else changes (value, usage, status, item to bill). Pure logic: builds SQL text only.
"""
from __future__ import annotations

import datetime as _dt

from .dunning import TERMINATION_TIPOLOGIES, tipologies
from .search_inputs import sql_list
from .sql_format import format_sql_literal

TYPE_OUT_OF_CYCLE = "TIPTL00006"
TYPE_DISCONNECTION = "TIPTL00010"
SCRIPT_DEFAULT_PROGRAM = "DUNNING_TERM_READING_TYPE"
SCRIPT_DEFAULT_USER = "RMA"
CHUNK_SIZE = 500

_FROM = """FROM GCGT_WO_FIELD_ACTIVITY FA
JOIN GCGT_WO_FIELD_DEVICE FD ON FD.ID_FIELD_ACTIVITY = FA.ID_FIELD_ACTIVITY
JOIN GCGT_WO_READING_DEVICE RD ON RD.ID_FIELD_DEVICE = FD.ID_FIELD_DEVICE
JOIN GCGT_RE_READING R ON R.ID_READING = RD.ID_READING"""


def build_readings_query(d_from: _dt.date, d_to: _dt.date, kind: str = "disconnection") -> str:
    """One row per (work order, reading) for the work orders generated in [d_from, d_to]."""
    end_excl = d_to + _dt.timedelta(days=1)
    return f"""-- Dunning: meter readings taken by the {(kind or 'disconnection').lower()} work orders
SELECT FA.ID_FIELD_ACTIVITY AS WORK_ORDER, R.ID_READING, R.READING_TYPE, R.USAGE_TYPE, R.VALUE,
       RD.READING AS WO_VALUE, R.READ_STATUS, R.READING_DATE
{_FROM}
WHERE FA.GENERATION_DATE >= '{d_from:%Y-%m-%d}' AND FA.GENERATION_DATE < '{end_excl:%Y-%m-%d}'
  AND FA.COD_TIPOLOGY IN ({sql_list(list(tipologies(kind)))})
ORDER BY FA.ID_FIELD_ACTIVITY, R.USAGE_TYPE, R.ID_READING"""


def attach(rows: list[dict], reading_rows: list[dict]) -> list[dict]:
    """Adds `readings` (list) to every work-order row. The number of rows never changes."""
    by_wo: dict[str, list[dict]] = {}
    for r in reading_rows:
        lst = by_wo.setdefault(str(r.get("work_order")), [])
        if any(x["id_reading"] == r.get("id_reading") for x in lst):
            continue
        lst.append({"id_reading": r.get("id_reading"), "reading_type": r.get("reading_type"),
                    "usage_type": r.get("usage_type"), "value": r.get("value"), "wo_value": r.get("wo_value"),
                    "read_status": r.get("read_status"), "reading_date": str(r.get("reading_date") or "")[:10]})
    for row in rows:
        row["readings"] = by_wo.get(str(row.get("work_order")), [])
    return rows


def clean_ids(reading_ids) -> list[int]:
    out, seen = [], set()
    for v in reading_ids or []:
        s = str(v).strip()
        if s.isdigit() and int(s) not in seen:
            seen.add(int(s))
            out.append(int(s))
    return out


def build_recheck_query(reading_ids: list[int]) -> str:
    """Live re-read before generating: only readings of a termination WO that are still Out Of Cycle."""
    return f"""-- Dunning termination: readings still Out Of Cycle
SELECT DISTINCT R.ID_READING, R.READ_STATUS
{_FROM}
WHERE R.ID_READING IN ({", ".join(str(i) for i in reading_ids)})
  AND R.READING_TYPE = '{TYPE_OUT_OF_CYCLE}'
  AND FA.COD_TIPOLOGY IN ({sql_list(list(TERMINATION_TIPOLOGIES))})
ORDER BY R.ID_READING"""


def _script(ids: list[int], old: str, new: str, user: str, program: str, head: str) -> str:
    if not ids:
        raise ValueError("No readings selected.")
    parts = [head] if head else []
    for i in range(0, len(ids), CHUNK_SIZE):
        id_list = ",\n       ".join(str(x) for x in ids[i:i + CHUNK_SIZE])
        parts.append("UPDATE GCGT_RE_READING\n"
                     f"SET READING_TYPE   = {format_sql_literal(new)},\n"
                     f"    UPDATE_USER    = {format_sql_literal(user)},\n"
                     f"    UPDATE_PROGRAM = {format_sql_literal(program)},\n"
                     "    UPDATE_DATE    = GETDATE()\n"
                     "WHERE ID_READING IN\n"
                     f"      ({id_list})\n"
                     f"  AND READING_TYPE = {format_sql_literal(old)};\n")
    return "\n".join(parts)


def build_update_script(ids: list[int], *, user: str = SCRIPT_DEFAULT_USER, program: str = SCRIPT_DEFAULT_PROGRAM,
                        clean: bool = False) -> str:
    head = "" if clean else (f"-- Dunning termination: {len(ids)} reading(s) Out Of Cycle ({TYPE_OUT_OF_CYCLE}) "
                             f"-> Disconnection ({TYPE_DISCONNECTION})\n")
    return _script(ids, TYPE_OUT_OF_CYCLE, TYPE_DISCONNECTION, user, program, head)


def build_rollback_script(ids: list[int], *, user: str = SCRIPT_DEFAULT_USER, program: str = SCRIPT_DEFAULT_PROGRAM,
                          clean: bool = False) -> str:
    head = "" if clean else (f"-- ROLLBACK: {len(ids)} reading(s) Disconnection ({TYPE_DISCONNECTION}) "
                             f"-> Out Of Cycle ({TYPE_OUT_OF_CYCLE})\n")
    return _script(ids, TYPE_DISCONNECTION, TYPE_OUT_OF_CYCLE, user, program, head)
