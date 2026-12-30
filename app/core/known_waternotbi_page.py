"""
Known technical anomalies - WATERNOTBI, how the two cards are filled (RJ, 2026-12-28 22:49: "rework also WATERNOTBI anomaly, it is
confusing i need to know which ones i can fix with scripts").

Card 1 "SANITARY - H2O notbilled" = everything a script can fix, in four plain groups:
  release  Water billed, Sanitary not      -> release the Sanitary item, close the anomaly
  cancel   duplicate Sanitary item         -> cancel it (and the extra Water item), close the anomaly
  both     Water has no anomaly left       -> release Water and Sanitary, close the anomaly
  decide   duplicate with usage never billed -> the script would cancel it, but that usage is lost: not ticked, RJ decides
Card 2 "WATERNOTBI - work needed first" = no script yet: the Water has its own anomaly, or the case has to be checked by hand.
Rules and SQL stay in known_waternotbi.py (the 47) and known_waterpending.py (the rest); this only sorts their rows and joins the
two scripts. Both cards together = every pending WATERNOTBI anomaly.
"""
from __future__ import annotations

from . import known_waternotbi as wnb
from . import known_waterpending as wpd

GROUPS = [("release", "Release the Sanitary"), ("cancel", "Cancel the duplicate Sanitary"),
          ("both", "Release Water and Sanitary"), ("decide", "Decide first: usage would be lost")]
VERSION = 5     # the page asks for a restart when the server is older


def _num(v) -> str:
    return f"{float(v):,.3f}".rstrip("0").rstrip(".")


def merge(wnb_rows: list[dict], wpd_rows: list[dict]) -> tuple[list[dict], list[dict]]:
    """(rows a script can fix, rows that need work first), from the two shaped lists."""
    script, manual = [], []
    for r in wnb_rows:
        if not r["fixable"]:
            manual.append({**r, "reason": wpd.CHECK, "reason_text": wpd.REASON_TEXT[wpd.CHECK], "correction": r["not_fixable_why"]})
            continue
        extra = f" and extra Water item {', '.join(map(str, r['water_cancel']))}" if r["water_cancel"] else ""
        if r["action"] == "release":
            g, what = "release", f"Release Sanitary item {r['san_itb']} to billing"
        elif r["unbilled_usage"]:
            g, what = "decide", f"Would cancel Sanitary item {r['san_itb']}{extra}: usage {_num(r['unbilled_usage'])} was never billed"
        else:
            g, what = "cancel", f"Cancel Sanitary item {r['san_itb']}{extra}: {r['note']}"
        script.append({**r, "group": g, "what": what, "preselect": g != "decide"})
    for r in wpd_rows:
        if r["fixable"]:
            script.append({**r, "group": "both", "preselect": True, "what": f"Release Water item {r['wat_itb']} and Sanitary item {r['san_itb']} to billing"})
        else:
            manual.append(r)
    order = {k: i for i, (k, _) in enumerate(GROUPS)}
    script.sort(key=lambda r: (order[r["group"]], str(r.get("account"))))
    return script, manual


def summarize(script: list[dict], manual: list[dict]) -> dict:
    return {"count": len(script), "accounts": len({r.get("account") for r in script}), "ready": sum(1 for r in script if r["preselect"]),
            "groups": [{"key": k, "label": t, "count": sum(1 for r in script if r["group"] == k)} for k, t in GROUPS],
            "manual_count": len(manual), "version": VERSION}


def summarize_manual(script: list[dict], manual: list[dict]) -> dict:
    return {**wpd.summarize(manual), "script_count": len(script), "version": VERSION}


def build_script(rows: list[dict], *, program: str, user: str, clean: bool = False) -> tuple[str, str, dict]:
    a, b = [r for r in rows if r["group"] != "both"], [r for r in rows if r["group"] == "both"]
    parts, backs, n = [], [], 0
    for mod, sel in ((wnb, a), (wpd, b)):
        if sel:
            s, rb, c = mod.build_script(sel, program=program, user=user, clean=clean)
            parts.append(s); backs.append(rb); n += c["anomalies"]
    if not n:
        raise ValueError("Nothing selected that a script can fix.")
    return "\n".join(parts), "\n".join(backs), {"anomalies": n, "groups": {k: sum(1 for r in rows if r["group"] == k) for k, _ in GROUPS}}
