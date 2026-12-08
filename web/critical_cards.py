"""
Overview cards ticked as Critical, per user (RJ 2026-12-08): "for all the dashboard, add an option to show them to the
critical of the overview, just a tick box".

Every Overview card gets a "Critical" tick box. Ticked = the card is shown in the Overview's Critical group (red,
pulsing when its count > 0). Cards that are critical by default (critical: true in app.js OVERVIEW_CARDS) start ticked
and can be unticked. Stored like web/favorites.py: data/web_critical_cards.json, encrypted (crypto.dumps_secure), keyed
by the lower-cased username: {"rj": {"added": ["tnbdashboard_cancelled"], "removed": []}}.
"""
from __future__ import annotations

import os
import re
import threading

from app.utils import crypto
from app.utils.paths import get_data_dir

_LOCK = threading.Lock()
_KEY = re.compile(r"^[A-Za-z0-9_]{1,80}$")


def _path():
    return get_data_dir() / "web_critical_cards.json"


def _load_all() -> dict:
    p = _path()
    if not p.exists():
        return {}
    data, _enc = crypto.loads_secure(p.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}


def _clean(keys) -> list[str]:
    return list(dict.fromkeys(k for k in (keys or []) if isinstance(k, str) and _KEY.match(k)))[:300]


def get(username: str) -> dict:
    with _LOCK:
        rec = _load_all().get((username or "").lower(), {})
    return {"added": _clean(rec.get("added")), "removed": _clean(rec.get("removed"))}


def put(username: str, added: list, removed: list) -> dict:
    rec = {"added": _clean(added), "removed": _clean(removed)}
    with _LOCK:
        data = _load_all()
        data[(username or "").lower()] = rec
        p = _path()
        tmp = p.with_name(f"{p.name}.{os.getpid()}.tmp")
        tmp.write_text(crypto.dumps_secure(data), encoding="utf-8")
        os.replace(tmp, p)
    return rec
