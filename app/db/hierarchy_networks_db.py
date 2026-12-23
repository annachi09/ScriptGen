"""
Local copy of the "difference billed to main" hierarchy networks (RJ 2026-12-21) - SQLite, data/hierarchy_networks.db
(next to scriptgen_internal.db). Filled / refreshed by web/hierarchy_networks.py from app/core/hierarchy_networks.py.

points    one row per measuring point (main or secondary): RJ's #NET1 columns + role, network_nr, linked flag, dates.
          network_nr = the main's running number (networks table); a secondary carries its main's number.
networks  main_mp -> network_nr, assigned once (next number) the first time a main is stored, never renumbered.
meta      last refresh (time, counts, duration).
Points are never deleted: a point that left its network / the scope is kept with linked = 0 (RJ: the saved structure
bills the main and all its secondaries regardless of their state).
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from pathlib import Path

SCHEMA = """
CREATE TABLE IF NOT EXISTS points (
  id_mp            INTEGER PRIMARY KEY,
  id_main_mp       INTEGER,
  role             TEXT NOT NULL,          -- main | secondary
  network_nr       INTEGER,
  cod_premise      TEXT,
  niss             TEXT,
  id_address       INTEGER,
  nas_code         TEXT,
  mp_status        TEXT,
  mp_type          TEXT,
  ss_status        TEXT,
  id_sector_supply INTEGER,
  calc_module      INTEGER,
  linked           INTEGER NOT NULL DEFAULT 1,
  first_seen       TEXT,
  last_seen        TEXT,
  last_change      TEXT
);
CREATE INDEX IF NOT EXISTS ix_points_main ON points(id_main_mp);
CREATE INDEX IF NOT EXISTS ix_points_net ON points(network_nr);
CREATE INDEX IF NOT EXISTS ix_points_niss ON points(niss);
CREATE TABLE IF NOT EXISTS networks (
  main_mp    INTEGER PRIMARY KEY,
  network_nr INTEGER NOT NULL UNIQUE,
  first_seen TEXT
);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

-- RJ 2026-12-21 (19:12): readings per billing period of listed networks ("replace" = latest generation wins)
CREATE TABLE IF NOT EXISTS reading_runs (
  run_id       INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at   TEXT, user TEXT, from_period TEXT, to_period TEXT,
  period_ids   TEXT,      -- json list
  mains        TEXT,      -- json list of main MP ids
  niss         TEXT,      -- json list as typed
  status       TEXT, result TEXT, seconds REAL
);
CREATE TABLE IF NOT EXISTS network_readings (
  main_mp INTEGER NOT NULL, id_billing_period INTEGER NOT NULL, period_name TEXT, network_nr INTEGER,
  id_mp INTEGER NOT NULL, role TEXT, niss TEXT, mp_status TEXT, mp_type TEXT, linked INTEGER,
  id_reading INTEGER, reading_type TEXT, usage_type TEXT, prev_date TEXT, reading_date TEXT, prev_value REAL, value REAL,
  reading_usage REAL, corrected_usage REAL, ready_usage REAL, ind_estimate INTEGER, read_status TEXT, no_read_code TEXT,
  run_id INTEGER, generated_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_nr_main_period ON network_readings(main_mp, id_billing_period);
-- RJ 2026-12-21 (22:00): one network at a time - per-network progress of a run (Continue = the ones not done)
CREATE TABLE IF NOT EXISTS reading_run_mains (
  run_id INTEGER NOT NULL, main_mp INTEGER NOT NULL, niss TEXT, status TEXT, rows INTEGER, seconds REAL, error TEXT, done_at TEXT,
  PRIMARY KEY (run_id, main_mp)
);
CREATE TABLE IF NOT EXISTS network_period_summary (
  main_mp INTEGER NOT NULL, id_billing_period INTEGER NOT NULL, period_name TEXT, network_nr INTEGER, main_niss TEXT,
  calc_module INTEGER, hierarchy_type TEXT, n_points INTEGER, n_with_reading INTEGER, n_without_reading INTEGER,
  main_usage REAL, sec_usage REAL, difference REAL, main_distribution REAL, check_gap REAL,
  run_id INTEGER, generated_at TEXT,
  PRIMARY KEY (main_mp, id_billing_period)
);
"""

# network_readings, in insert order (RJ 2026-12-21 22:12: + id_device, meter_serial)
READING_COLUMNS = ("main_mp", "id_billing_period", "period_name", "network_nr", "id_mp", "role", "niss", "mp_status", "mp_type", "linked",
                   "id_reading", "reading_type", "usage_type", "prev_date", "reading_date", "prev_value", "value", "reading_usage",
                   "corrected_usage", "ready_usage", "ind_estimate", "read_status", "no_read_code", "run_id", "generated_at",
                   "id_device", "meter_serial")

COLUMNS = ("id_mp", "id_main_mp", "role", "network_nr", "cod_premise", "niss", "id_address", "nas_code", "mp_status",
           "mp_type", "ss_status", "id_sector_supply", "calc_module", "linked", "first_seen", "last_seen", "last_change")


def db_path(internal_db_path: str) -> str:
    return str(Path(internal_db_path).with_name("hierarchy_networks.db"))


@contextmanager
def connect(path: str):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        conn.executescript(SCHEMA)
        cols = {r[1] for r in conn.execute("PRAGMA table_info(networks)")}
        if "manual" not in cols:   # RJ 2026-12-21: mains added by hand (outside module 1130)
            conn.execute("ALTER TABLE networks ADD COLUMN manual INTEGER NOT NULL DEFAULT 0")
        ncols = {r[1] for r in conn.execute("PRAGMA table_info(network_readings)")}
        for col, typ in (("id_device", "INTEGER"), ("meter_serial", "TEXT")):   # RJ 2026-12-21 22:12: meter number
            if col not in ncols:
                conn.execute(f"ALTER TABLE network_readings ADD COLUMN {col} {typ}")
        rcols = {r[1] for r in conn.execute("PRAGMA table_info(reading_run_mains)")}
        for col in ("points", "periods_with_readings"):   # RJ 2026-12-21 22:10: batch panel
            if col not in rcols:
                conn.execute(f"ALTER TABLE reading_run_mains ADD COLUMN {col} INTEGER")
        yield conn
        conn.commit()
    finally:
        conn.close()


def get_meta(conn, key: str, default=None):
    row = conn.execute("SELECT value FROM meta WHERE key = ?", (key,)).fetchone()
    if not row:
        return default
    try:
        return json.loads(row["value"])
    except (TypeError, ValueError):
        return default


def set_meta(conn, key: str, value) -> None:
    conn.execute("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                 (key, json.dumps(value)))


def local_state(conn) -> dict:
    """id_mp -> (id_main_mp, mp_status, mp_type, ss_status, calc_module, linked, role)"""
    return {r["id_mp"]: (r["id_main_mp"], r["mp_status"], r["mp_type"], r["ss_status"], r["calc_module"], r["linked"], r["role"])
            for r in conn.execute("SELECT id_mp, id_main_mp, mp_status, mp_type, ss_status, calc_module, linked, role FROM points")}


def network_numbers(conn) -> dict:
    return {r["main_mp"]: r["network_nr"] for r in conn.execute("SELECT main_mp, network_nr FROM networks")}


def manual_mains(conn) -> list[int]:
    return [r["main_mp"] for r in conn.execute("SELECT main_mp FROM networks WHERE manual = 1")]


def assign_networks(conn, main_mps: list[int], now: str, manual: bool = False) -> dict:
    """Give every main not numbered yet the next running number (in id order). Returns the full main -> nr map."""
    nums = network_numbers(conn)
    nxt = (max(nums.values()) if nums else 0) + 1
    for m in sorted(set(main_mps) - set(nums)):
        conn.execute("INSERT INTO networks(main_mp, network_nr, first_seen, manual) VALUES (?, ?, ?, ?)", (m, nxt, now, 1 if manual else 0))
        nums[m] = nxt
        nxt += 1
    return nums
