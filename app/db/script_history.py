"""
Script history: a persisted audit trail of every UPDATE/rollback script
ScriptGen has generated - who generated it, when, for which table, and
the full script text - independent of whether it was produced from the
Tkinter desktop app or the web UI (both call into the exact same
app.core.script_generator, and both write into this same internal
SQLite db via get_internal_db_path()).

This exists so a reviewer (or the person who ran it) can answer "what
did I actually generate for JIRA-4821 last Tuesday, and did anyone else
touch that table this week" without having to have kept the .sql file
around. It never stores anything about whether a script was actually
*run* against the source database - ScriptGen doesn't execute scripts,
so it has no way to know that; this is a record of generation only.

Uses the same plain stdlib sqlite3 as app.db.internal_store, in the
same database file, as a separate table.
"""
from __future__ import annotations

import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

_TABLE = "_scriptgen_script_history"

_CREATE_SQL = f"""
CREATE TABLE IF NOT EXISTS {_TABLE} (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at_utc  TEXT NOT NULL,
    username        TEXT NOT NULL,
    kind            TEXT NOT NULL,
    schema_name     TEXT,
    table_name      TEXT NOT NULL,
    program         TEXT,
    statement_count INTEGER NOT NULL,
    warning_count   INTEGER NOT NULL,
    source          TEXT NOT NULL,
    sql_text        TEXT NOT NULL
)
"""

# RJ 2026-12-10 ("script applied/verified tracking"): ScriptGen still never runs a script, so whether one was run is
# something the person TELLS us - marked by hand on the History page, with the rows-affected count SQL Server
# reported. Added as nullable columns on the existing table (older databases are upgraded in _connect).
STATE_APPLIED = "applied"
STATE_VERIFIED = "verified"
STATES = (STATE_APPLIED, STATE_VERIFIED)
_EXTRA_COLUMNS = (
    ("apply_state", "TEXT"),
    ("applied_at_utc", "TEXT"),
    ("applied_by", "TEXT"),
    ("rows_affected", "INTEGER"),
    ("apply_note", "TEXT"),
)

# "source" distinguishes which UI produced the entry - purely informational.
SOURCE_DESKTOP = "desktop"
SOURCE_WEB = "web"

KIND_UPDATE = "update"
KIND_ROLLBACK = "rollback"
KIND_DATE_ANOMALY = "date_anomaly_correction"
KIND_BILL_ISSUANCE = "bill_issuance_correction"
KIND_INCORRECT_BILLING_PERIOD = "incorrect_billing_period_correction"
KIND_WRONG_STUCK_HIERARCHY = "wrong_stuck_hierarchy_correction"
# RJ 2026-10-09 ("script history for all menus"):
KIND_DOUBLE_ITB = "double_itb_fix"
KIND_HIGH_SANITARY_REBILLING = "high_sanitary_rebilling"
KIND_RELEASE = "bill_issuance_release"
KIND_GENERATED_ROLLBACK = "generated_rollback"
# RJ 2026-10-13: Reading Discrepancies - pending validation -> available
KIND_READING_RELEASE = "reading_pending_validation_release"
# RJ 2026-11-09: SR Quick FIX - SR Incorrect Billing Period (reading lower than previous, INC_BP)
KIND_SR_INC_BP = "sr_incorrect_billing_period"
# RJ 2026-11-17: SR Quick FIX tab 2 - Sanitary Anomaly - H2O Pending
KIND_SR_SAN_H2O = "sr_sanitary_anomaly_h2o_pending"
# RJ 2026-11-18: MP Tools tab 1 - TMP ACTIVATE MP
KIND_MP_TMP_ACTIVATE = "mp_tmp_activate"
# RJ 2026-11-26: Rebilling Monitor tab 3 - rebilling complete with offline task error
KIND_REBILLING_OFFLINE_ERROR = "rebilling_offline_task_error"
# RJ 2026-11-26: Rebilling Monitor tab 4 - LACKS DATA bill date (LAST_BILLING_DATE := READING_PREV_DATE)
KIND_REBILLING_LACKS_DATA = "rebilling_lacks_data_bill_date"
# RJ 2026-11-23: Reprocess EFTS - one entry per Reprocess click (results + the curl of each message)
KIND_EFTS_REPROCESS = "efts_reprocess"
# RJ 2026-11-29: FIX BILLING CAMPAIGN tab "Cancellation" (fixed billing off + wallet behaviour RCCSCRDU03)
KIND_FB_CANCEL = "fix_billing_cancellation"
# RJ 2026-12-21: Anomalies Statistics tab "Known technical anomalies" - SANWATUSG water vs sanitary consumption
KIND_KNOWN_SANWATUSG = "known_anomaly_sanwatusg"
KIND_KNOWN_WATERNOTBI = "known_anomaly_waternotbi"   # RJ 2026-12-21
KIND_KNOWN_WATERPENDING = "known_anomaly_waterpending"   # RJ 2026-12-28
KIND_SANITARY_SUBSIDY_FIX = "sanitary_subsidy_fix"       # RJ 2026-12-21
KIND_DUNNING_READING_TYPE = "dunning_reading_type"       # RJ 2026-12-28 termination readings Out Of Cycle -> Disconnection


@dataclass
class HistoryEntry:
    id: int
    created_at_utc: str
    username: str
    kind: str
    schema_name: str
    table_name: str
    program: str
    statement_count: int
    warning_count: int
    source: str
    sql_text: str
    apply_state: str | None = None       # None = not marked, "applied", "verified"
    applied_at_utc: str | None = None
    applied_by: str | None = None
    rows_affected: int | None = None
    apply_note: str | None = None


_ALL_COLS = (
    "id, created_at_utc, username, kind, schema_name, table_name, program, statement_count, warning_count, "
    "source, sql_text, apply_state, applied_at_utc, applied_by, rows_affected, apply_note"
)


def _connect(db_path: str) -> sqlite3.Connection:
    conn = sqlite3.connect(db_path)
    conn.execute(_CREATE_SQL)
    have = {r[1] for r in conn.execute(f"PRAGMA table_info({_TABLE})")}
    for name, typ in _EXTRA_COLUMNS:
        if name not in have:
            conn.execute(f"ALTER TABLE {_TABLE} ADD COLUMN {name} {typ}")
    conn.commit()
    return conn


def set_apply_state(
    db_path: str, entry_id: int, state: str | None, username: str,
    rows_affected: int | None = None, note: str = "",
) -> HistoryEntry | None:
    """Mark a generated script applied / verified (or clear the mark with state=None). Returns the updated entry,
    or None when the id doesn't exist. `rows_affected` is what the person saw SQL Server report after running it."""
    if state is not None and state not in STATES:
        raise ValueError(f"state must be one of {STATES} or None")
    conn = _connect(db_path)
    try:
        if state is None:
            cur = conn.execute(
                f"UPDATE {_TABLE} SET apply_state=NULL, applied_at_utc=NULL, applied_by=NULL, "
                f"rows_affected=NULL, apply_note=NULL WHERE id=?", (entry_id,))
        else:
            cur = conn.execute(
                f"UPDATE {_TABLE} SET apply_state=?, applied_at_utc=?, applied_by=?, rows_affected=?, apply_note=? "
                f"WHERE id=?",
                (state, datetime.now(timezone.utc).isoformat(), username or "unknown",
                 rows_affected, (note or "")[:500], entry_id))
        conn.commit()
        if cur.rowcount == 0:
            return None
    finally:
        conn.close()
    return get_entry(db_path, entry_id)


def record_script(
    db_path: str,
    username: str,
    kind: str,
    schema_name: str,
    table_name: str,
    program: str,
    statement_count: int,
    warning_count: int,
    sql_text: str,
    source: str = SOURCE_DESKTOP,
) -> int:
    """Records one generated script. Returns its new history id."""
    conn = _connect(db_path)
    try:
        cur = conn.execute(
            f"INSERT INTO {_TABLE} "
            "(created_at_utc, username, kind, schema_name, table_name, program, "
            " statement_count, warning_count, source, sql_text) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (
                datetime.now(timezone.utc).isoformat(),
                username or "unknown",
                kind,
                schema_name or "",
                table_name or "",
                program or "",
                statement_count,
                warning_count,
                source,
                sql_text,
            ),
        )
        conn.commit()
        return int(cur.lastrowid)
    finally:
        conn.close()


def list_history(db_path: str, limit: int = 100, username: str | None = None) -> list[HistoryEntry]:
    """Most recent first. Pass `username` to scope to one person's own
    entries (the web UI's default view); omit it for everyone's (an
    admin/"team activity" view)."""
    conn = _connect(db_path)
    try:
        sql = f"SELECT {_ALL_COLS} FROM {_TABLE}"
        params: tuple[Any, ...] = ()
        if username:
            sql += " WHERE username = ?"
            params = (username,)
        sql += " ORDER BY created_at_utc DESC LIMIT ?"
        params = params + (limit,)
        cur = conn.execute(sql, params)
        return [HistoryEntry(*row) for row in cur.fetchall()]
    finally:
        conn.close()


def get_entry(db_path: str, entry_id: int) -> HistoryEntry | None:
    conn = _connect(db_path)
    try:
        cur = conn.execute(
            f"SELECT {_ALL_COLS} FROM {_TABLE} WHERE id = ?",
            (entry_id,),
        )
        row = cur.fetchone()
        return HistoryEntry(*row) if row else None
    finally:
        conn.close()
