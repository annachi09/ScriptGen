"""
Per-case alert thresholds for the daily digest (RJ 2026-12-10).

Each digest counter (the same keys as the Overview cards) can carry two optional rules:
  * at_least - alert when today's count is >= this number
  * rise_by  - alert when the count went UP by at least this many since the previous digest run
A breach never replaces the normal digest; it adds a red "Threshold alerts" block at the top of the e-mail and
"ALERT" in the subject so it stands out. Stored in data/digest_thresholds.json (plain numbers, no secrets);
the last counts seen by a digest run are kept in the same file for the rise_by rule.
"""
from __future__ import annotations

import json
import os
import threading
from typing import Any, Optional

from app.utils.paths import get_data_dir

_LOCK = threading.Lock()
MAX_VALUE = 10_000_000


def _path():
    return get_data_dir() / "digest_thresholds.json"


def _load() -> dict:
    try:
        data = json.loads(_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    if not isinstance(data.get("rules"), dict):
        data["rules"] = {}
    if not isinstance(data.get("last_counts"), dict):
        data["last_counts"] = {}
    return data


def _save(data: dict) -> None:
    p = _path()
    tmp = p.with_name(f"{p.name}.{os.getpid()}.tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    os.replace(tmp, p)


def _num(v: Any) -> Optional[int]:
    if v is None or v == "":
        return None
    try:
        n = int(v)
    except (TypeError, ValueError):
        raise ValueError(f"Not a whole number: {v!r}")
    if n < 1 or n > MAX_VALUE:
        raise ValueError(f"Thresholds must be between 1 and {MAX_VALUE:,} (leave empty for none).")
    return n


def get_rules() -> dict[str, dict]:
    return {k: dict(v) for k, v in _load()["rules"].items()}


def set_rules(rules: dict, valid_keys: set[str]) -> dict[str, dict]:
    """Replace all rules. Unknown keys are rejected; entries with neither value are dropped."""
    clean: dict[str, dict] = {}
    for key, r in (rules or {}).items():
        if key not in valid_keys:
            raise ValueError(f"Unknown case: {key}")
        if not isinstance(r, dict):
            raise ValueError("Bad rule format.")
        at_least, rise_by = _num(r.get("at_least")), _num(r.get("rise_by"))
        if at_least is not None or rise_by is not None:
            clean[key] = {"at_least": at_least, "rise_by": rise_by}
    with _LOCK:
        data = _load()
        data["rules"] = clean
        _save(data)
    return clean


def evaluate(keyed: list[tuple], remember: bool = True) -> list[dict]:
    """keyed: (key, label, count or None, error) as the digest builds it. Returns the breaches, worst first, and
    (remember=True) stores today's counts for the next run's rise_by comparison."""
    with _LOCK:
        data = _load()
        rules, last = data["rules"], data["last_counts"]
        out: list[dict] = []
        for key, label, n, _err in keyed:
            if n is None:
                continue
            r = rules.get(key)
            if r:
                reasons = []
                if r.get("at_least") and n >= r["at_least"]:
                    reasons.append(f"at or above {r['at_least']:,}")
                prev = last.get(key)
                if r.get("rise_by") and isinstance(prev, int) and n - prev >= r["rise_by"]:
                    reasons.append(f"up {n - prev:,} since the last digest (was {prev:,})")
                if reasons:
                    out.append({"key": key, "label": label, "count": n, "reason": "; ".join(reasons)})
        if remember:
            for key, _label, n, _err in keyed:
                if n is not None:
                    last[key] = n
            try:
                _save(data)
            except OSError:
                pass
    out.sort(key=lambda b: -b["count"])
    return out
