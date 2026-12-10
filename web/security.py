"""
Login hardening (RJ 2026-12-10, improvements #1-#3 from the review).

  * Throttle   - failed logins / reset requests are counted in memory per (IP, user) and per IP; too many in the
                 window locks that key out for a while (doubling on repeat, capped). A correct login clears the
                 (IP, user) counter, so the owner is never locked out by someone else guessing from another PC.
  * Sessions   - idle timeout (default 8 h, admin can change, 0 = never) and "sign out everywhere": every session
                 stores the epoch it was created in; bumping the global epoch (admin) or a user's epoch (that
                 user) makes older sessions invalid on their next request.
  * Exposure   - lan_exposed() tells run_web / Diagnostics that the server listens beyond this PC.

State that must survive a restart (idle minutes, epochs) lives in data/web_security.json (not secret).
Counters are memory-only on purpose: a restart is also the owner's way to clear an accidental lock.
"""
from __future__ import annotations

import json
import os
import threading
import time

from app.utils.paths import get_data_dir
from web import applog

_log = applog.get("security")
_LOCK = threading.Lock()

# ----------------------------------------------------------------------------------------------------------
# Throttle
# ----------------------------------------------------------------------------------------------------------
_fails: dict[str, list[float]] = {}
_locked_until: dict[str, float] = {}
_strikes: dict[str, int] = {}

WINDOW = 15 * 60            # seconds a failure counts for
USER_LIMIT = 5              # failures per (IP, user) in the window
IP_LIMIT = 20               # failures per IP in the window
BASE_LOCK = 5 * 60          # first lock; doubles per repeat, capped below
MAX_LOCK = 30 * 60


def _now() -> float:
    return time.time()


def locked_for(*keys: str) -> int:
    """Seconds left on the longest active lock among `keys` (0 = free to try)."""
    now = _now()
    with _LOCK:
        left = 0
        for k in keys:
            until = _locked_until.get(k, 0.0)
            if until > now:
                left = max(left, int(until - now) + 1)
        return left


def record_failure(key: str, limit: int, base_lock: int = BASE_LOCK) -> int:
    """Counts one failure for `key`. Returns lock seconds if this failure tipped it over the limit, else 0."""
    now = _now()
    with _LOCK:
        hits = [t for t in _fails.get(key, []) if now - t < WINDOW]
        hits.append(now)
        _fails[key] = hits
        if len(hits) < limit:
            return 0
        strikes = _strikes.get(key, 0)
        lock = min(base_lock * (2 ** strikes), MAX_LOCK)
        _strikes[key] = strikes + 1
        _locked_until[key] = now + lock
        _fails[key] = []
        _log.warning("throttle: %s locked for %ss (strike %s)", key, lock, strikes + 1)
        return lock


def clear(key: str) -> None:
    with _LOCK:
        _fails.pop(key, None)
        _strikes.pop(key, None)
        _locked_until.pop(key, None)


def retry_text(seconds: int) -> str:
    m = max(1, round(seconds / 60))
    return f"Too many attempts. Try again in about {m} minute{'s' if m != 1 else ''}."


def login_keys(ip: str, username: str) -> tuple[str, str]:
    return f"login:{ip}:{(username or '').strip().lower()}", f"login-ip:{ip}"


def reset_request_allowed(ip: str, per_hour: int = 3) -> int:
    """Counts a reset-code request for this IP; returns lock seconds (0 = allowed)."""
    key = f"reset-start:{ip}"
    left = locked_for(key)
    if left:
        return left
    now = _now()
    with _LOCK:
        hits = [t for t in _fails.get(key, []) if now - t < 3600]
        hits.append(now)
        _fails[key] = hits
        if len(hits) > per_hour:
            _locked_until[key] = now + 3600
            _fails[key] = []
            _log.warning("throttle: %s locked for 3600s (too many reset-code requests)", key)
            return 3600
    return 0


# ----------------------------------------------------------------------------------------------------------
# Session settings + "sign out everywhere"
# ----------------------------------------------------------------------------------------------------------
DEFAULT_IDLE_MINUTES = 480
MAX_IDLE_MINUTES = 7 * 24 * 60


def _path():
    return get_data_dir() / "web_security.json"


def _load() -> dict:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    data.setdefault("idle_minutes", DEFAULT_IDLE_MINUTES)
    data.setdefault("global_epoch", 0)
    data.setdefault("user_epochs", {})
    return data


def _save(data: dict) -> None:
    p = _path()
    tmp = p.with_name(f"{p.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    os.replace(tmp, p)


def settings() -> dict:
    with _LOCK:
        d = _load()
    return {"idle_minutes": int(d["idle_minutes"]), "max_idle_minutes": MAX_IDLE_MINUTES,
            "default_idle_minutes": DEFAULT_IDLE_MINUTES}


def set_idle_minutes(minutes: int) -> dict:
    minutes = max(0, min(int(minutes), MAX_IDLE_MINUTES))
    with _LOCK:
        d = _load()
        d["idle_minutes"] = minutes
        _save(d)
    return settings()


def epoch_for(user: str) -> list[int]:
    with _LOCK:
        d = _load()
    return [int(d["global_epoch"]), int(d["user_epochs"].get((user or "").lower(), 0))]


def bump_global() -> None:
    with _LOCK:
        d = _load()
        d["global_epoch"] = int(d["global_epoch"]) + 1
        _save(d)
    _log.info("sign out everyone: global epoch bumped")


def bump_user(user: str) -> None:
    with _LOCK:
        d = _load()
        ue = d["user_epochs"]
        ue[(user or "").lower()] = int(ue.get((user or "").lower(), 0)) + 1
        _save(d)
    _log.info("sign out everywhere: %s", user)


def stamp_session(session, user: str) -> None:
    """Call right after a successful login."""
    session["ep"] = epoch_for(user)
    session["seen"] = int(_now())


def session_problem(session, user: str) -> str:
    """'' if the session may continue (and refreshes its last-seen stamp), else the reason to show."""
    ep = session.get("ep")
    if ep is None:                       # session from before this feature - adopt it
        session["ep"] = epoch_for(user)
    elif list(ep) != epoch_for(user):
        return "You were signed out. Please log in again."
    now = int(_now())
    idle = settings()["idle_minutes"]
    seen = session.get("seen")
    if idle and seen and now - int(seen) > idle * 60:
        return f"Your session expired after {idle} minutes without use. Please log in again."
    if not seen or now - int(seen) >= 60:   # not on every request - avoids rewriting the cookie constantly
        session["seen"] = now
    return ""


# ----------------------------------------------------------------------------------------------------------
# Exposure
# ----------------------------------------------------------------------------------------------------------
def lan_exposed() -> bool:
    return (os.environ.get("SCRIPTGEN_BIND_HOST") or "0.0.0.0") not in ("127.0.0.1", "localhost", "::1")
