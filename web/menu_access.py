"""
Per-role sidebar menu visibility for the web UI.

Lets an admin decide which top-level nav pages (Workspace, Script,
History, Dashboard, AI Assist, DIFF DATES Anomaly, Tools, Settings) each
role's sidebar shows at all - e.g. a shop that only ever wants viewers
running ad-hoc queries could hide Batch/Detect-All-heavy pages they'd
never need, without touching what viewers are individually allowed to DO
on the pages they still see (that's still web/auth.py's ROLE_RANK gates).

Deliberately NOT a new security boundary. This only controls what the
sidebar renders and which page a nav click reveals - it does NOT gate any
API route. A role with a menu hidden here still hits the exact same
require_editor/require_admin 403 it would today if it called that page's
underlying route directly (hiding the button is just UX declutter, same
"the button existing/not existing is not the real gate" principle
documented in web/auth.py's own module docstring for EDITOR_ONLY_IDS).
Hiding "Settings" from a role, for instance, does NOT stop that role's
account-level actions (self-service password change is still reachable
via /api/account/change-password) from working if called directly - it
only removes the page most people would use to reach them.

Storage: a small standalone JSON file (get_menu_access_path(), same
directory/pattern as web_users.json), keyed by role, each an explicit
ALLOW-LIST of menu ids - not a deny-list. Two consequences of that
choice, both deliberate:
  - No saved file yet (fresh install, or nobody's touched this panel) =
    every role sees every menu - today's behavior is the implicit
    default, nothing changes until an admin opens this panel.
  - A role's list, once saved, is exactly what's visible - if a FUTURE
    round adds a new MENU_ID and an admin already has a customized list
    saved for some role, that brand-new page will NOT appear for that
    role until the admin explicitly re-checks it. This is the safer
    failure mode for an admin who deliberately trimmed a role's menu
    down (a new page silently reappearing for a role someone restricted
    would be more surprising than it silently staying hidden) - but it
    does mean "add a new page to the sidebar" isn't purely additive for
    accounts that already have a customized config; worth remembering if
    a future round adds an app.py-level page/nav item.
    SUPERSEDED 2026-09-25: saves now record "known_ids", and pages added
    after the last save are shown to every role automatically - see
    MENU_IDS_ADDED_BEFORE_TRACKING. Only a page the admin actually saw and
    unticked stays hidden.
"""
from __future__ import annotations

import json
from dataclasses import dataclass

from app.utils.paths import get_menu_access_path
from web.auth import ROLES, ROLE_ADMIN

# Must match web/static/index.html's `data-page="..."` values exactly -
# these ARE the ids used everywhere (server config, the admin panel, and
# the frontend's own nav-item lookup), so there's exactly one place
# (here) that has to change if a page is ever added/renamed/removed.
MENU_IDS = ("overview", "workspace", "script", "history", "dashboard", "ai", "dateanomaly", "hierarchy", "readingvalidation", "readingshub", "wrongstuckhierarchy", "doubleitb", "wrongbill", "wrongbilledconsumption", "billissuance", "pendingbills", "incorrectbillingperiod", "bulkchecker", "anomalystats", "rebillingmonitor", "tempdashboard", "readingdiscrepancies", "fixbillingcampaign", "billingstats", "srquickfix", "mptools", "reprocessefts", "sanitarystatus", "tnbdashboard", "dunning", "documentation", "oucknowledge", "oucatlas", "tools", "settings")

MENU_LABELS = {
    "overview": "Overview",
    "workspace": "Workspace",
    "script": "Script",
    "history": "History",
    "dashboard": "Dashboard",
    "ai": "AI Assist",
    # RJ 2026-11-18: labels renamed to one Title Case style (acronyms kept) - mirror of MENU_NAMES in navx.js
    "dateanomaly": "Diff Dates Anomalies",
    "hierarchy": "Hierarchy Analysis",
    "readingvalidation": "Reading Validation",
    "readingshub": "Readings Hub",  # RJ 2026-12-10
    "wrongstuckhierarchy": "Stuck Hierarchy ITBs",
    "doubleitb": "Double ITBs",
    "wrongbill": "Wrong Bills",
    "wrongbilledconsumption": "Wrong Billed Consumption",
    "billissuance": "Bill Issuance Validator",
    "incorrectbillingperiod": "Incorrect Billing Period",
    "bulkchecker": "Bulk Checker",
    "anomalystats": "Anomaly Statistics",
    "rebillingmonitor": "Rebilling Monitor",
    "tempdashboard": "Temp Dashboard",
    "readingdiscrepancies": "Reading Discrepancies (now Readings Hub tabs)",  # RJ 2026-10-13; RJ 2026-12-21 merged into Readings Hub - either id shows the Hub
    "fixbillingcampaign": "Fix Billing Campaign 2026",  # RJ 2026-10-18
    "billingstats": "Billing Statistics",  # RJ 2026-11-04
    "srquickfix": "Service Requests",  # RJ 2026-11-09; 2026-12-09 "merge pending SR and SR QUICK FIX" (pendingsr is its Pending SRs tab now)
    "mptools": "MP Tools",  # RJ 2026-11-18
    "reprocessefts": "Reprocess EFTS",  # RJ 2026-11-23 (admin only)
    "sanitarystatus": "Sanitary",  # RJ 2026-11-24; renamed 2026-12-06 ("rename sanitary status to Sanitary")
    "tnbdashboard": "TNB Dashboard",  # RJ 2026-11-25 (also holds the former TNB Cycle & Disconnection / TNB Disconnections menus)
    "dunning": "Dunning",  # RJ 2026-12-06
    "pendingbills": "Pending Bills",  # RJ 2026-12-10
    "documentation": "Documentation",
    "oucknowledge": "All About OUC",  # RJ 2026-12-10
    "oucatlas": "OUC Atlas",  # RJ 2026-12-10
    "tools": "Tools",
    "settings": "Settings",
}

# The one menu every admin account must always keep, regardless of what's
# submitted - this IS this module's one real guard, mirroring web/auth.py's
# "can't deactivate/demote the last active admin" philosophy: without it,
# an admin could save a config that hides Settings from admin itself and
# lock every admin out of the only page that can undo it (no CLI escape
# hatch for this config the way manage_users.py is for accounts).
ADMIN_REQUIRED_MENU = "settings"

# Overview is the app's home/landing page (2026-09-23) - RJ: "i want the
# dashboard to be the first page and all data loaded upon opening". Every
# role, not just admin, must always keep it - unlike a normal new menu id
# (see the module docstring above: a SAVED config only gets filtered on
# load, never auto-gains new ids), so an account that customized its menu
# list BEFORE this page existed silently lost its own landing page: their
# saved list didn't include "overview", so applyMenuVisibilityToUI() in
# app.js hid its nav button and auto-redirected to the first still-visible
# page (Workspace) - exactly the bug RJ hit. Forcing it in both load() and
# set_access() (silently, not an error like ADMIN_REQUIRED_MENU - losing
# your home page by an unchecked box is a mistake, not a deliberate admin
# choice worth blocking) means this can never happen again for any role,
# on this config or a future one.
ALWAYS_VISIBLE_MENU = "overview"

# RJ 2026-11-23: menus only the Admin role can ever see - Reprocess EFTS re-sends real EFTS messages (RJ: "yes"
# to admin only). Stripped from Editor / Viewer on load and on save; the API routes also require_admin.
ADMIN_ONLY_MENUS = ("reprocessefts",)


def _strip_admin_only(access: dict[str, list[str]]) -> dict[str, list[str]]:
    for role in ROLES:
        if role != ROLE_ADMIN:
            access[role] = [m for m in access.get(role, []) if m not in ADMIN_ONLY_MENUS]
    return access

# New pages should just APPEAR (RJ, 2026-09-25: added TNB CYCLE/DISC
# Analysis, restarted, "not showing" - his saved config predated the new
# id, so the old allow-list rule silently kept it hidden for every role).
# Fix: every save now also records "known_ids" = the MENU_IDS that existed
# at save time. On load, any menu id NOT in that list is new since the
# admin last saved, so it's added to every role automatically - while an
# id the admin saw and deliberately unticked stays hidden, same as before.
# Files saved before this tracking existed have no "known_ids"; for those,
# every id except the ones listed here is treated as already known. When
# adding a new page in future, nothing needs to go here - known_ids
# handles it; this tuple only covers ids added before the tracking.
MENU_IDS_ADDED_BEFORE_TRACKING = ("tnbcycledisc", "wrongstuckhierarchy", "disconnectiontnb")
# A legacy file is upgraded in place on first load (known_ids written
# back), so from then on new pages are detected purely via known_ids and
# this tuple never needs to grow again.


# ---------------------------------------------------------------------------------------------------------------
# Release menu limit (RJ 2026-12-09): "i want to set limited functionality/menu available for them, add it in the
# publish". Settings > Updates > Publish writes release_menus.json (app root, committed WITH the release). A team copy
# (ScriptGen.bat install = no .git folder) applies it on top of its own role config for EVERY user, its admin too:
# menus not in the release are gone from the sidebar, the Overview, the Menu access panel - and their API routes answer
# 403 (server.py _release_menu_gate, owner = app.js SG_ENDPOINT_OWNER). RJ's developer copy (git folder) ignores it.
# No file / {"all": true} = no limit. Overview + Settings always ship (home page; connection / password / updates).
# ---------------------------------------------------------------------------------------------------------------
import os as _os
import re as _re
from pathlib import Path as _Path

RELEASE_FILE_NAME = "release_menus.json"
ALWAYS_IN_RELEASE = ("overview", "settings")
# app.js still names a few endpoints after menus merged since (TNB) - they belong to the merged menu now
LEGACY_MENU_OWNER = {"tnbcycledisc": "tnbdashboard", "disconnectiontnb": "tnbdashboard", "pendingsr": "srquickfix"}
# endpoints owned by one menu but read by others (a pick-list) - never blocked
SHARED_API_PATHS = ("/api/wrong-billed-consumption/billing-periods", "/api/reading-discrepancies/periods")
_release_cache: dict = {"mtime": None, "menus": None}
_owner_cache: dict = {"mtime": None, "map": []}


def _app_root() -> _Path:
    from app.utils.paths import get_app_dir
    return _Path(get_app_dir())


def release_file() -> _Path:
    return _app_root() / RELEASE_FILE_NAME


def read_release_menus() -> list[str] | None:
    """The menu list saved in release_menus.json (None = all menus / no file). Cached on the file's mtime."""
    p = release_file()
    try:
        mt = p.stat().st_mtime
    except OSError:
        _release_cache.update(mtime=None, menus=None)
        return None
    if _release_cache["mtime"] != mt:
        menus = None
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if not raw.get("all") and isinstance(raw.get("menus"), list):
                menus = [m for m in MENU_IDS if m in raw["menus"] or m in ALWAYS_IN_RELEASE]
        except (OSError, ValueError):
            menus = None
        _release_cache.update(mtime=mt, menus=menus)
    return list(_release_cache["menus"]) if _release_cache["menus"] is not None else None


def is_dev_copy() -> bool:
    return (_app_root() / ".git").exists()


def release_limit() -> list[str] | None:
    """The menus this copy may show at all - None = no limit (developer copy, no file, or 'all')."""
    if is_dev_copy():
        return None
    return read_release_menus()


def write_release_menus(menus: list[str] | None, by: str = "") -> dict:
    """Saved by Publish right before the commit. None / every menu = {"all": true}."""
    import datetime as _dt
    chosen = None if menus is None else [m for m in MENU_IDS if m in menus or m in ALWAYS_IN_RELEASE]
    if chosen is not None and len(chosen) == len(MENU_IDS):
        chosen = None
    raw = {"all": chosen is None, "menus": chosen if chosen is not None else list(MENU_IDS),
           "labels": {m: MENU_LABELS.get(m, m) for m in (chosen or MENU_IDS)},
           "set_by": by, "set_at": _dt.datetime.now().strftime("%Y-%m-%d %H:%M")}
    release_file().write_text(json.dumps(raw, indent=2), encoding="utf-8")
    return raw


def endpoint_owner_map() -> list[tuple[str, str]]:
    """(api prefix, menu id) pairs from web/static/app.js SG_ENDPOINT_OWNER (the 'Query used' map), longest first."""
    p = _app_root() / "web" / "static" / "app.js"
    try:
        mt = p.stat().st_mtime
    except OSError:
        return []
    if _owner_cache["mtime"] != mt:
        try:
            txt = p.read_text(encoding="utf-8", errors="replace")
            start = txt.find("const SG_ENDPOINT_OWNER")
            end = txt.find("\n];", start)
            block = txt[start:end] if start >= 0 else ""
            pairs = []
            for prefix, owner in _re.findall(r'\[\s*"(/api/[^"]+)"\s*,\s*"([a-z0-9]+)"', block):
                owner = LEGACY_MENU_OWNER.get(owner, owner)
                if owner in MENU_IDS:
                    pairs.append((prefix, owner))
            pairs.sort(key=lambda x: -len(x[0]))
            _owner_cache.update(mtime=mt, map=pairs)
        except OSError:
            _owner_cache.update(mtime=mt, map=[])
    return list(_owner_cache["map"])


def blocked_by_release(path: str) -> str | None:
    """The menu id that makes this API path unavailable in this copy, or None."""
    limit = release_limit()
    if not limit or not path.startswith("/api/") or path.startswith(SHARED_API_PATHS):
        return None
    if path.startswith("/api/overview/count/"):
        key = path.rsplit("/", 1)[-1]
        page = key if key in MENU_IDS else key.split("_", 1)[0]
        page = LEGACY_MENU_OWNER.get(page, page)
        return page if page in MENU_IDS and page not in limit else None
    for prefix, owner in endpoint_owner_map():
        if path.startswith(prefix):
            return owner if owner not in limit else None
    return None


def default_access() -> dict[str, list[str]]:
    """Every role sees every menu - today's behavior, and what a fresh
    install (no saved file) returns."""
    return _strip_admin_only({role: list(MENU_IDS) for role in ROLES})


@dataclass
class MenuAccessStore:
    access: dict[str, list[str]]

    @classmethod
    def load(cls) -> "MenuAccessStore":
        path = get_menu_access_path()
        data = default_access()
        if path.exists():
            try:
                raw = json.loads(path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                raw = {}
            saved = raw.get("access", {})
            known = raw.get("known_ids")
            if not isinstance(known, list):
                known = [m for m in MENU_IDS if m not in MENU_IDS_ADDED_BEFORE_TRACKING]
                # Upgrade the legacy file once so later pages are caught by
                # known_ids alone. Best-effort: a read-only file just means
                # we fall back to this same logic on every load.
                try:
                    path.write_text(json.dumps({**raw, "known_ids": known}, indent=2), encoding="utf-8")
                except OSError:
                    pass
            new_since_save = [m for m in MENU_IDS if m not in known]
            for role in ROLES:
                if role in saved and isinstance(saved[role], list):
                    # Filter to known ids only - drops anything left over
                    # from a since-removed menu id rather than surfacing a
                    # dead entry in the admin panel forever.
                    data[role] = [m for m in saved[role] if m in MENU_IDS]
                    # Pages added since this config was saved show up for
                    # every role (see MENU_IDS_ADDED_BEFORE_TRACKING).
                    data[role] += [m for m in new_since_save if m not in data[role]]
        # Belt-and-suspenders even on a saved file that somehow dropped it
        # (hand-edited, or written by a future bug) - never load a state
        # where admin can't see Settings.
        if ADMIN_REQUIRED_MENU not in data[ROLE_ADMIN]:
            data[ROLE_ADMIN].append(ADMIN_REQUIRED_MENU)
        # Every role always keeps the home page, even a config saved before
        # it existed - see ALWAYS_VISIBLE_MENU above.
        for role in ROLES:
            if ALWAYS_VISIBLE_MENU not in data[role]:
                data[role].append(ALWAYS_VISIBLE_MENU)
        # RJ 2026-12-09: the release limit sits on top of every role, the local admin too (team copies only)
        limit = release_limit()
        if limit:
            data = {role: [m for m in data[role] if m in limit] for role in ROLES}
        return cls(access=_strip_admin_only(data))

    def save(self) -> None:
        # known_ids = the menus the admin could actually see and tick - a menu a LATER release adds back then counts
        # as new and shows up for every role, instead of looking like one the admin unticked (RJ 2026-12-09)
        limit = release_limit()
        raw = {"access": self.access, "known_ids": [m for m in MENU_IDS if not limit or m in limit]}
        get_menu_access_path().write_text(json.dumps(raw, indent=2), encoding="utf-8")

    def allowed_for_role(self, role: str) -> list[str]:
        return list(self.access.get(role, MENU_IDS))

    def is_allowed(self, role: str, menu_id: str) -> bool:
        return menu_id in self.access.get(role, MENU_IDS)


def set_access(new_access: dict[str, list[str]]) -> MenuAccessStore:
    """Validates and saves a full role->menu-id-list replacement (the
    admin panel always submits all three roles' lists together, not a
    partial patch - simpler to validate/reason about than merging a
    partial update role-by-role). Raises ValueError on anything invalid;
    the caller (web/server.py's route) turns that into a 400."""
    if not isinstance(new_access, dict):
        raise ValueError("Menu access must be an object keyed by role.")
    cleaned: dict[str, list[str]] = {}
    for role in ROLES:
        ids = new_access.get(role, [])
        if not isinstance(ids, list) or not all(isinstance(m, str) for m in ids):
            raise ValueError(f"Menu list for role '{role}' must be a list of menu ids.")
        unknown = [m for m in ids if m not in MENU_IDS]
        if unknown:
            raise ValueError(f"Unknown menu id(s) for role '{role}': {', '.join(unknown)}")
        limit = release_limit()   # RJ 2026-12-09: menus outside this release can't be ticked back on
        cleaned[role] = [m for m in dict.fromkeys(ids) if not limit or m in limit]  # dedupe, preserve order
    for role in ROLES:
        if ALWAYS_VISIBLE_MENU not in cleaned[role]:
            cleaned[role].append(ALWAYS_VISIBLE_MENU)
    if ADMIN_REQUIRED_MENU not in cleaned[ROLE_ADMIN]:
        raise ValueError(
            f"Admin must always keep '{MENU_LABELS[ADMIN_REQUIRED_MENU]}' visible - "
            "otherwise no admin could ever get back here to fix it."
        )
    store = MenuAccessStore(access=_strip_admin_only(cleaned))
    store.save()
    return store
