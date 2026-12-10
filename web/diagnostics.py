"""
Diagnostics bundle (RJ 2026-12-10, improvement #9): one text file a teammate can send instead of describing a
problem. Version, how it is running, the connection set-up WITHOUT any secret, the live connection check, package
versions, file sizes in data/ (names only) and the scrubbed tail of data/scriptgen.log.

Never includes passwords, keys, tokens, query results or the contents of any data file. For non-admins even the
server name and DB user are left out (they only see "set / not set").
"""
from __future__ import annotations

import platform
import shutil
import sys
from datetime import datetime, timezone
from importlib import metadata

from app.config import load_config
from app.utils.paths import get_data_dir
from web import applog, app_updates, security

_PACKAGES = ("fastapi", "starlette", "uvicorn", "python-tds", "cryptography", "bcrypt", "requests", "openpyxl",
             "sqlparse", "paramiko", "itsdangerous")


def _pkg(name: str) -> str:
    try:
        return metadata.version(name)
    except metadata.PackageNotFoundError:
        return "not installed"


def build(user: str, is_admin: bool, health: dict | None, started_at: str, pid: int, log_lines: int = 200) -> str:
    out: list[str] = []
    add = out.append
    add("ScriptGen diagnostics")
    add("=====================")
    add(f"Created (UTC): {datetime.now(timezone.utc).isoformat(timespec='seconds')}   by: {user} ({'admin' if is_admin else 'user'})")
    add("")
    add("-- App")
    add(f"Version: {app_updates.local_version()}   dev copy: {app_updates.is_dev_copy()}   launcher: {app_updates.is_launcher()}")
    add(f"Server started (UTC): {started_at}   pid: {pid}")
    add(f"Python: {sys.version.split()[0]}   OS: {platform.platform()}")
    add(f"Open to the network: {security.lan_exposed()}   session idle timeout: {security.settings()['idle_minutes']} min")
    add("")
    add("-- Database connection (no secrets)")
    try:
        cfg = load_config()
        add(f"Active connection: {cfg.active_connection}   total saved: {len(cfg.connections)}")
        for key, c in cfg.connections.items():
            who = f"{c.server}:{c.port} db='{c.database}' user='{c.username}'" if is_admin else "(details hidden for non-admins)"
            add(f"  [{key}] {who}  password: {'set' if c.password_enc and c.get_password() else 'NOT SET'}  timeout: {c.timeout_seconds}s")
        s = cfg.ssh
        host = f"{s.ssh_host}:{s.ssh_port} user='{s.ssh_user}'" if is_admin else "(hidden)"
        add(f"SSH tunnel: enabled={s.enabled} auto_start={s.auto_start} auth={s.auth} host={host} local_port={s.local_port}")
        add(f"AI key: {'set' if cfg.ai.get_api_key() else 'not set'}   model: {cfg.ai.model}")
    except Exception as exc:  # noqa: BLE001
        add(f"(could not read the configuration: {exc})")
    add("")
    add("-- Live connection check")
    if health is None:
        add("(not run)")
    else:
        for k in ("ok", "stage", "route", "message", "latency_ms"):
            if k in health:
                add(f"{k}: {health[k]}")
        if isinstance(health.get("ssh"), dict):
            add(f"ssh: {health['ssh']}")
    add("")
    add("-- Packages")
    add("  ".join(f"{p}={_pkg(p)}" for p in _PACKAGES))
    add("")
    add("-- data folder (names and sizes only)")
    try:
        data = get_data_dir()
        for f in sorted(data.iterdir()):
            if f.is_file():
                add(f"  {f.name:<34} {f.stat().st_size:>10,} bytes")
        free = shutil.disk_usage(data).free // (1024 * 1024)
        add(f"Free disk space here: {free:,} MB")
    except OSError as exc:
        add(f"(could not list data: {exc})")
    add("")
    add(f"-- Last {log_lines} log lines (scrubbed)")
    add(applog.tail(log_lines) or "(log is empty)")
    return applog.scrub("\n".join(out)) + "\n"
