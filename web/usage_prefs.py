"""
Per-user menu usage + landing page (RJ 2026-12-09): "learn which is the most common menu used for the
user, then add it in the common menu ... first thing on the app menu" and "allow user to have landing
page of its own".

Stored in data/web_usage.json, encrypted like web_users.json / web_favorites.json (crypto.dumps_secure),
keyed by the lower-cased username:
    {"rj": {"counts": {"tnbdashboard": 42, ...}, "landing": {"mode": "overview", "menu": ""}, "last": "..."}}

- counts: how many times this user opened each menu (the sidebar's "Frequent" list reads the top of these).
- landing: what opens right after sign-in - mode is overview | frequent | last | menu (menu uses "menu").
- last: the menu the user opened most recently (for the "where I left off" landing mode).

Only known menu ids (web.menu_access.MENU_IDS) are kept, so a renamed/removed menu can't linger or point
the landing page at a dead page. The sidebar still filters to what the user's role + release allow - this
module only records and reports, it does not widen access.
"""
from __future__ import annotations

import os
import threading

from app.utils import crypto
from app.utils.paths import get_data_dir
from web.menu_access import MENU_IDS

_LOCK = threading.Lock()

LANDING_MODES = ("overview", "frequent", "last", "menu")
_DEFAULT_LANDING = {"mode": "overview", "menu": ""}
# A single user can't realistically open a menu billions of times, but keep counts bounded anyway so the
# file can't grow without limit if something ever loops.
_MAX_COUNT = 10 ** 9


def _path():
    return get_data_dir() / "web_usage.json"


def _load_all() -> dict:
    p = _path()
    if not p.exists():
        return {}
    try:
        data, _enc = crypto.loads_secure(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - a corrupt/again-unreadable prefs file must never block login
        return {}
    return data if isinstance(data, dict) else {}


def _save_all(data: dict) -> None:
    p = _path()
    tmp = p.with_name(f"{p.name}.{os.getpid()}.tmp")
    tmp.write_text(crypto.dumps_secure(data), encoding="utf-8")
    os.replace(tmp, p)


def _clean_landing(raw) -> dict:
    if not isinstance(raw, dict):
        return dict(_DEFAULT_LANDING)
    mode = raw.get("mode")
    if mode not in LANDING_MODES:
        mode = "overview"
    menu = raw.get("menu") or ""
    if mode != "menu" or menu not in MENU_IDS:
        menu = ""
        if mode == "menu":
            mode = "overview"
    return {"mode": mode, "menu": menu}


def get(username: str) -> dict:
    with _LOCK:
        rec = _load_all().get((username or "").lower(), {})
    counts = {m: int(n) for m, n in (rec.get("counts") or {}).items()
              if m in MENU_IDS and isinstance(n, (int, float)) and n > 0}
    last = rec.get("last") if rec.get("last") in MENU_IDS else ""
    return {"counts": counts, "landing": _clean_landing(rec.get("landing")), "last": last}


def record_visit(username: str, menu: str) -> dict:
    """Bumps this user's open-count for `menu` by one and remembers it as the last menu opened.
    Unknown menu ids are ignored (returns ok:false)."""
    if menu not in MENU_IDS:
        return {"ok": False}
    key = (username or "").lower()
    with _LOCK:
        data = _load_all()
        rec = data.get(key) or {}
        counts = dict(rec.get("counts") or {})
        counts[menu] = min(int(counts.get(menu, 0)) + 1, _MAX_COUNT)
        rec["counts"] = counts
        rec["last"] = menu
        rec.setdefault("landing", dict(_DEFAULT_LANDING))
        data[key] = rec
        _save_all(data)
    return {"ok": True, "count": counts[menu]}


def set_landing(username: str, mode: str, menu: str = "") -> dict:
    landing = _clean_landing({"mode": mode, "menu": menu})
    key = (username or "").lower()
    with _LOCK:
        data = _load_all()
        rec = data.get(key) or {}
        rec["landing"] = landing
        data[key] = rec
        _save_all(data)
    return landing


def get_seen_version(username: str) -> str:
    """The release version whose "What's new" this user has already seen ("" = never recorded)."""
    with _LOCK:
        rec = _load_all().get((username or "").lower(), {})
    v = rec.get("seen_version")
    return v if isinstance(v, str) and len(v) <= 40 else ""


def set_seen_version(username: str, version: str) -> None:
    key = (username or "").lower()
    with _LOCK:
        data = _load_all()
        rec = data.get(key) or {}
        rec["seen_version"] = (version or "")[:40]
        data[key] = rec
        _save_all(data)
