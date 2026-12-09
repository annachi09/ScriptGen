"""
Tunnel or direct? (RJ 2026-12-09: "for the scriptgen, the checking of the tunnel, skip it if im directly connected to
the network like right now").

The DB connection points at the tunnel's local end (localhost:1433). On the office network the SQL Server itself
(Settings > SSH tunnel > "remote host", sqlagpro.ouc.ewa:1433) answers directly, so no tunnel is needed:

  resolve(server, port)
    - server is not localhost                 -> as configured
    - something listens on 127.0.0.1:port     -> "tunnel" (MobaXterm / built-in tunnel up) - as configured
    - the direct SQL Server answers           -> "direct" - connect to remote_host:remote_port instead
    - neither                                 -> as configured ("tunnel" expected - the health check says so)

Results are cached 30 s so every query does not pay the TCP probes. Used by app/db/mssql._open (every DB
connection), web/server.connection_health (no "tunnel not open" bar when direct) and app/core/ssh_tunnel.supervise
(does not open its own tunnel when direct).
"""
from __future__ import annotations

import socket
import threading
import time

_LOCAL = ("localhost", "127.0.0.1", "::1", ".", "(local)")
_CACHE: dict = {}
_LOCK = threading.Lock()
TTL = 30


def _tcp(host: str, port: int, timeout: float) -> bool:
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True
    except OSError:
        return False


def is_local(server: str) -> bool:
    return str(server or "").strip().lower() in _LOCAL


def direct_target() -> tuple[str, int] | None:
    """The real SQL Server = Settings > SSH tunnel remote host / port (empty -> no direct option)."""
    try:
        from app.config import load_config
        s = load_config().ssh
        host = (s.remote_host or "").strip()
        return (host, int(s.remote_port or 1433)) if host else None
    except Exception:  # noqa: BLE001
        return None


def route(port: int, fresh: bool = False) -> dict:
    """{"route": "tunnel" | "direct" | "none", "host", "port"} for a localhost:<port> connection (cached TTL s)."""
    key = int(port)
    now = time.time()
    with _LOCK:
        hit = _CACHE.get(key)
        if hit and not fresh and now - hit["t"] < TTL:
            return hit["v"]
    if _tcp("127.0.0.1", key, 0.5):
        v = {"route": "tunnel", "host": "localhost", "port": key}
    else:
        tgt = direct_target()
        if tgt and _tcp(tgt[0], tgt[1], 2.0):
            v = {"route": "direct", "host": tgt[0], "port": tgt[1]}
        else:
            v = {"route": "none", "host": "localhost", "port": key}
    with _LOCK:
        _CACHE[key] = {"t": now, "v": v}
    return v


def resolve(server: str, port: int) -> tuple[str, int, str]:
    """(server, port, route) to actually connect to."""
    if not is_local(server):
        return server, int(port), "configured"
    r = route(port)
    if r["route"] == "direct":
        return r["host"], r["port"], "direct"
    return server, int(port), r["route"]


def forget() -> None:
    with _LOCK:
        _CACHE.clear()
