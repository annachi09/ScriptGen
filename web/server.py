"""
FastAPI backend for ScriptGen's web UI - Phase 1 (see README's "Web +
desktop, one codebase" section): login, run a query, edit the grid,
generate the UPDATE/rollback scripts. Talks to SQL Server and builds
scripts through the exact same app.core/app.db modules the Tkinter
desktop app used (script_generator, diff_engine, sql_format, sql_pretty,
mssql) - none of that logic changed, only the UI shell around it did.

Run directly for local dev:
    uvicorn web.server:app --reload --port 8420
Or via the desktop launcher (desktop_launcher.py), which starts this
same app in-process and opens it in a native window instead of a
browser tab - see that file's docstring.
"""
from __future__ import annotations

import copy
import decimal
import os
import re
import sys
import uuid
import time
from datetime import date, datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from typing import Optional

from fastapi import FastAPI, HTTPException, Request, Depends, Response
from fastapi.staticfiles import StaticFiles
from openpyxl import Workbook
from openpyxl.styles import Font
from pydantic import BaseModel, ConfigDict, Field
from starlette.middleware.sessions import SessionMiddleware

from app.config import load_config, save_config, ConnectionConfig
from app.core import ai_assist, diff_engine, schema_check, script_generator, sql_pretty, date_anomaly
from app.core import hierarchy_analysis
from app.core import bill_issuance_validator
from app.core import incorrect_billing_period
from app.core import bulk_checker
from app.core import bulk_temp_termination   # RJ 2026-12-08 Bulk Checker: temp-terminate not-billed services
from app.core import reading_validation
from app.core import tnb_cycle_disc
from app.core import wrong_stuck_hierarchy
from app.core import disconnection_tnb
from app.core import double_itb
from app.core import wrong_billed_consumption
from app.core import unusual_sanitary
from app.core import rebilling_monitor
from app.core import pending_service_request
from app.core import temp_dashboard
from app.core import reading_discrepancies
from app.core import reading_active_reactive   # RJ 2026-12-09 Reading Discrepancies case 3 - active / reactive split
from app.core import fix_billing_campaign  # RJ 2026-10-18
from app.core import wrong_bill_perc_dist
from app.core import wrong_bill_sanitary_zero
from app.core import wrong_bill_first_regularized
from app.core import wrong_bill_subsidy_mismatch   # RJ 2026-12-06 Wrong Bill Case 5
from app.core import sanitary_subsidy_reverse   # RJ 2026-12-06 Sanitary: water not subsidized, sanitary subsidized
from app.core import anomaly_stats
from app.core import billing_stats   # RJ 2026-11-04 Billing Statistics dashboard
from app.core import sr_quick_fix    # RJ 2026-11-09 SR Quick FIX menu
from app.core import mp_tools        # RJ 2026-11-18 MP Tools menu
from app.core import ssh_tunnel      # RJ 2026-11-19 built-in SSH tunnel
from app.core import efts_reprocess  # RJ 2026-11-23 Reprocess EFTS menu
from app.core import sanitary_status  # RJ 2026-11-24 Sanitary Status dashboard
from app.core import tnb_dashboard    # RJ 2026-11-25 TNB Dashboard
from app.core import tnb_only_cancelled   # RJ 2026-12-09 TNB Dashboard Case 8 - account with only cancelled contracts
from app.core import script_impact    # RJ 2026-12-06 expected rows on every generated script
from app.core import sanitary_tnb_twice   # RJ 2026-12-09 Sanitary: TNB sanitary billed twice
from app.core import dunning          # RJ 2026-12-06 Dunning dashboard
from app.core import dunning_readings  # RJ 2026-12-28 Dunning: reading of each work order + termination update script
from app.core import rebilling_offline_error  # RJ 2026-11-26 Rebilling Monitor tab 3
from app.core import rebilling_lacks_data     # RJ 2026-11-26 Rebilling Monitor tab 4
from app.core import coupled_distribution     # RJ 2026-12-01 Hierarchy Analysis tab 2
from app.core import search_inputs            # RJ 2026-11-26 Search screen on today's pages
from app.core.sql_format import format_sql_literal
from app.core import stats as stats_mod
from app.core import snapshot_diff
from app.db import date_anomaly_history, internal_store, mssql, script_history
from app.db import bulk_checker_db
from web.auth import (
    WebUser, WebUserStore, ROLE_ADMIN, ROLE_EDITOR, ROLE_VIEWER, ROLES, ROLE_RANK,
    consume_first_run_notice, get_session_secret,
)
from web import auth as _auth   # RJ 2026-12-09 forgotten admin password reset
from web import applog as _applog, security as _sec   # RJ 2026-12-10 log file + login hardening
_applog.setup()
_slog = _applog.get("server")
from web.session_store import sessions, QueryState, date_anomaly_sessions, DateAnomalyState
from web import batch_jobs
from web import wbc_jobs
from web import menu_access
from web import alerts

# Same sys.frozen check app/utils/paths.py uses: a PyInstaller --onefile
# build extracts bundled data (see build_web_desktop.bat's --add-data)
# under sys._MEIPASS at runtime, not next to this source file, so
# __file__-relative lookup alone would 404 every static asset once frozen.
if getattr(sys, "frozen", False):
    STATIC_DIR = Path(sys._MEIPASS) / "web" / "static"  # type: ignore[attr-defined]
else:
    STATIC_DIR = Path(__file__).resolve().parent / "static"

# Process start time + PID, captured once at import time - exposed via the
# unauthenticated /api/server-info route below and shown in the UI (login
# screen + sidebar) so "did my restart actually take effect" is something
# the analyst can SEE instead of guessing. This exists because of a real,
# repeated support cycle: run_web.py binds a FIXED port (8420) and, if that
# port is already open, silently just opens a browser tab to whatever is
# ALREADY running there instead of starting a new server (see run_web.py's
# docstring) - so "closing and re-running run_dev.bat" does nothing at all
# if an old ScriptGen console window/process was still alive in the
# background, and every code change looks like it "didn't take" even though
# it's sitting right there on disk. A visibly stale started_at timestamp is
# the fastest way to catch that instead of re-checking code for the tenth
# time.
SERVER_STARTED_AT = datetime.now(timezone.utc).isoformat()
SERVER_PID = os.getpid()

app = FastAPI(title="ScriptGen Web")


@app.on_event("startup")
def _start_alert_scheduler() -> None:
    # Daily 7 AM e-mail alerts (web/alerts.py) - Wrong Bill CASE 1.
    alerts.start_scheduler()


@app.on_event("startup")
def _start_ssh_tunnel() -> None:
    # RJ 2026-11-19: open the built-in SSH tunnel when ScriptGen starts (Settings > SSH tunnel, auto start).
    # RJ 2026-11-19 (later): "there is a check first if tunnel is running already then if not i will do its own
    # tunnel, same thing if it lost tunnel connection, it will trigger a retry on its own" - one supervisor loop
    # (app/core/ssh_tunnel.supervise): external tunnel on the port and the DB answers -> use it; port free ->
    # open our own; ours drops -> reconnect; external drops -> ours takes over. Every 15 s.
    def _probe_db():
        cfg = load_config()
        conn = cfg.get_active_connection()
        if conn is None:
            return False, "no active DB connection configured"
        import copy
        quick = copy.copy(conn)
        quick.timeout_seconds = 10      # probe only - the real connection keeps its own (longer) timeout
        ok, msg, _ms = mssql.test_connection(quick)
        return ok, msg
    try:
        ssh_tunnel.supervise(lambda: load_config().ssh, _probe_db)
    except Exception as exc:  # noqa: BLE001
        print(f"[ssh-tunnel] supervisor not started: {exc}")


@app.on_event("shutdown")
def _stop_ssh_tunnel() -> None:
    try:
        ssh_tunnel.stop()
    except Exception:  # noqa: BLE001
        _slog.exception("stopping the SSH tunnel on shutdown failed")


app.add_middleware(
    SessionMiddleware,
    secret_key=get_session_secret(),
    session_cookie="scriptgen_session",
    same_site="lax",
    # https_only left at its default (False) so local/LAN HTTP still
    # works out of the box; turn it on once this sits behind real TLS -
    # see the README's web-deployment note.
)


# RJ 2026-10-21: FIX BILLING now returns every account (~163k expected) - compress big JSON
# responses (repetitive keys shrink ~10x) so the transfer is not the bottleneck.
from starlette.middleware.gzip import GZipMiddleware
# RJ 2026-11-27 ("optimize all" -> page load & app speed): compress everything >= 1 KB (JS / CSS / HTML too, not
# only the big JSON) - app.js 749 KB -> ~180 KB on the wire, the other 25 static files ~4x smaller.
app.add_middleware(GZipMiddleware, minimum_size=1_000)


@app.middleware("http")
async def _no_cache_static_assets(request, call_next):
    """
    This app is under active, frequent development - index.html/app.js/
    styles.css change from one session to the next, and Starlette's
    StaticFiles serves them with default browser-cacheable headers. A
    browser that already has app.js cached will keep running the OLD
    JavaScript after a plain refresh (no full navigation happens in this
    SPA, so a stale cached script silently "does nothing" for whatever
    changed - this bit a real round: new sub-nav tabs rendered from fresh
    HTML but their click handlers, defined in the still-cached old
    app.js, weren't there yet). Blanket no-store on every response is
    fine for a small local/tunnel-only tool like this one - the cost of
    always refetching a few small static files is trivial compared to
    the cost of "why isn't my change showing up" confusion during
    development. Revisit if this ever needs to scale to many concurrent
    users on a slow link.
    """
    response = await call_next(request)
    # RJ 2026-11-27 (page load & app speed): static files are now "no-cache" + ETag / Last-Modified (StaticFiles sets
    # them) - the browser keeps its copy but asks every time, and the server answers 304 Not Modified when the file
    # did not change. Same "always the newest code" guarantee, without re-downloading ~1.3 MB on every reload.
    # API responses stay no-store.
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
        response.headers["Pragma"] = "no-cache"
    else:
        response.headers["Cache-Control"] = "no-cache"
    return response


# ---------------------------------------------------------------------
# "Query used" for every table (RJ 2026-10-21: "always add the query used in the
# information for all our tables in this project ... add it as secondary info for
# all"). Every SQL text sent through mssql.run_query during an /api/ request is
# captured (contextvar) and kept per browser session + endpoint; the UI's
# "ℹ Query used" button on each result card reads it back via /api/query-log.
# Read-only bookkeeping - the SQL itself is unchanged.
# ---------------------------------------------------------------------
import contextvars as _ctxv
import hashlib as _hashlib
import threading as _ql_threading

_SQL_CAPTURE: "_ctxv.ContextVar[list | None]" = _ctxv.ContextVar("sg_sql_capture", default=None)
_QUERY_LOG: dict[tuple[str, str], dict] = {}
_QUERY_LOG_LOCK = _ql_threading.Lock()
_QUERY_LOG_MAX_SQL = 200_000          # characters kept per statement
_orig_run_query = mssql.run_query


def _run_query_logged(conn_cfg, sql, *args, **kwargs):
    captured = _SQL_CAPTURE.get()
    if captured is not None and isinstance(sql, str):
        captured.append(sql[:_QUERY_LOG_MAX_SQL])
    return _orig_run_query(conn_cfg, sql, *args, **kwargs)


mssql.run_query = _run_query_logged


def _ql_client_key(request) -> str:
    raw = (request.cookies.get("scriptgen_session") or "") + "|" + (request.client.host if request.client else "")
    return _hashlib.sha1(raw.encode("utf-8", "ignore")).hexdigest()[:16]


@app.middleware("http")
async def _capture_query_used(request, call_next):
    path = request.url.path
    if not path.startswith("/api/") or path.startswith("/api/query-log"):
        return await call_next(request)
    captured: list = []
    token = _SQL_CAPTURE.set(captured)
    try:
        response = await call_next(request)
    finally:
        _SQL_CAPTURE.reset(token)
    if captured:
        with _QUERY_LOG_LOCK:
            _QUERY_LOG[(_ql_client_key(request), path)] = {
                "path": path, "method": request.method,
                "at": datetime.now(timezone.utc).isoformat(), "queries": captured[-20:],
            }
        response.headers["X-SG-Query-Count"] = str(len(captured))
    return response


# RJ 2026-12-09: "i want to set limited functionality/menu available for them, add it in the publish" - in a team copy
# (ScriptGen.bat install) the API routes of a menu left out of the release answer 403, whoever calls them
# (web/menu_access.py release_limit / blocked_by_release; the developer copy is never limited).
@app.middleware("http")
async def _release_menu_gate(request, call_next):
    path = request.url.path
    if path.startswith("/api/"):
        try:
            blocked = menu_access.blocked_by_release(path)
        except Exception:  # noqa: BLE001 - a broken release file must never take the app down
            blocked = None
        if blocked:
            from starlette.responses import JSONResponse as _JSONResponse
            return _JSONResponse(status_code=403, content={
                "detail": f"'{menu_access.MENU_LABELS.get(blocked, blocked)}' is not part of this ScriptGen release."})
    return await call_next(request)


@app.get("/api/query-log")
def query_log(request: Request, path: str = ""):
    """Last SQL statement(s) run for `path` by this browser session (all paths if empty)."""
    key = _ql_client_key(request)
    with _QUERY_LOG_LOCK:
        items = [dict(v) for (k, p), v in _QUERY_LOG.items() if k == key and (not path or p == path)]
    items.sort(key=lambda x: x["at"], reverse=True)
    return {"items": items}


# ---------------------------------------------------------------------
# Auth
# ---------------------------------------------------------------------
class LoginRequest(BaseModel):
    username: str
    password: str


def _current_web_user(request: Request) -> WebUser:
    """Loads the full account record for whoever the session cookie says
    is logged in - not just trusting the cookie's username. This means
    deactivating or deleting someone's account takes effect on their
    NEXT request, not just their next login - an admin revoking access
    doesn't have to wait for a session to expire on its own."""
    username = request.session.get("user")
    if not username:
        raise HTTPException(status_code=401, detail="Not logged in.")
    store = WebUserStore.load()
    user = store.get(username)
    if user is None or not user.active:
        request.session.clear()
        raise HTTPException(status_code=401, detail="Your account is no longer active. Please log in again.")
    problem = _sec.session_problem(request.session, user.username)   # RJ 2026-12-10 idle timeout / sign out everywhere
    if problem:
        request.session.clear()
        raise HTTPException(status_code=401, detail=problem)
    return user


def require_login(request: Request) -> str:
    return _current_web_user(request).username


def require_editor(request: Request) -> str:
    """Gate for anything that produces/saves a script or otherwise
    changes shared state beyond running a read query - see web/auth.py's
    module docstring for the full role matrix. Returns just the
    username (like require_login) so existing routes swapping to this
    dependency don't need any other code changes."""
    user = _current_web_user(request)
    if ROLE_RANK[user.role] < ROLE_RANK[ROLE_EDITOR]:
        raise HTTPException(status_code=403, detail="This action requires an Editor or Admin account.")
    return user.username


def require_admin(request: Request) -> str:
    """Gate for connections, AI settings, and user management - see
    web/auth.py's module docstring."""
    user = _current_web_user(request)
    if user.role != ROLE_ADMIN:
        raise HTTPException(status_code=403, detail="This action requires an Admin account.")
    return user.username


def get_session_id(request: Request) -> str:
    sid = request.session.get("sid")
    if not sid:
        sid = uuid.uuid4().hex
        request.session["sid"] = sid
    return sid


@app.post("/api/login")
def login(body: LoginRequest, request: Request):
    # RJ 2026-12-10: throttle guessing - 5 failures per (IP, user) / 20 per IP in 15 min => locked 5 min, doubling
    ip = request.client.host if request.client else "?"
    k_user, k_ip = _sec.login_keys(ip, body.username)
    left = _sec.locked_for(k_user, k_ip)
    if left:
        raise HTTPException(status_code=429, detail=_sec.retry_text(left), headers={"Retry-After": str(left)})
    store = WebUserStore.load()
    if not store.verify(body.username, body.password):
        _slog.warning("failed login for '%s' from %s", body.username[:40], ip)
        lock = max(_sec.record_failure(k_user, _sec.USER_LIMIT), _sec.record_failure(k_ip, _sec.IP_LIMIT, 600))
        if lock:
            raise HTTPException(status_code=429, detail=_sec.retry_text(lock), headers={"Retry-After": str(lock)})
        raise HTTPException(status_code=401, detail="Wrong username or password.")
    _sec.clear(k_user)
    user = store.get(body.username)
    request.session["user"] = user.username
    request.session.setdefault("sid", uuid.uuid4().hex)
    _sec.stamp_session(request.session, user.username)
    consume_first_run_notice()
    return {
        "username": user.username, "role": user.role, "must_change_password": user.must_change_password,
        "allowed_menus": menu_access.MenuAccessStore.load().allowed_for_role(user.role),
    }


class AdminResetRequest(BaseModel):
    code: str
    username: str = "admin"
    new_password: str


# RJ 2026-12-09: "also if main admin password is forgotten, allow users to reset it". No login needed to ASK
# (the login screen calls it) - the code only lands in data/ on the PC running ScriptGen (web/auth.py).
@app.post("/api/admin-reset/start")
def admin_reset_start(request: Request):
    ip = request.client.host if request.client else "?"
    local = ip in ("127.0.0.1", "::1", "localhost")
    wait = _sec.reset_request_allowed(ip)
    if wait:
        raise HTTPException(status_code=429, detail=_sec.retry_text(wait), headers={"Retry-After": str(wait)})
    info = _auth.start_admin_recovery()
    _slog.warning("admin password reset code requested from %s%s", ip, " (reused live code)" if info.get("reused") else "")
    opened = False
    if os.name == "nt" and local:
        try:
            os.startfile(info["file"])   # noqa: S606 - opens the notice in Notepad on this PC
            opened = True
        except OSError:
            opened = False
    # RJ 2026-12-10: the path and the admin names only go back to the PC itself - not to anyone on the LAN
    return {"ok": True, "opened": opened, "local": local, "minutes": info["minutes"],
            "file": info["file"] if local else "", "admins": _auth.admin_usernames() if local else []}


@app.post("/api/admin-reset/complete")
def admin_reset_complete(body: AdminResetRequest, request: Request):
    ip = request.client.host if request.client else "?"
    key = f"reset-done:{ip}"
    left = _sec.locked_for(key)
    if left:
        raise HTTPException(status_code=429, detail=_sec.retry_text(left), headers={"Retry-After": str(left)})
    try:
        username = _auth.complete_admin_recovery(body.code, body.username, body.new_password)
    except ValueError as e:
        _sec.record_failure(key, 10)
        raise HTTPException(status_code=400, detail=str(e))
    _sec.clear(key)
    _slog.warning("admin password reset completed for '%s' from %s", username, ip)
    return {"ok": True, "username": username}


# RJ 2026-12-10: anything unhandled is written (with its traceback) to data\\scriptgen.log, and the browser gets a
# readable JSON message instead of a bare "Internal Server Error".
@app.exception_handler(Exception)
async def _unhandled_error(request: Request, exc: Exception):
    from fastapi.responses import JSONResponse
    _slog.error("unhandled error on %s %s: %r", request.method, request.url.path, exc, exc_info=exc)
    return JSONResponse({"detail": "Something went wrong on the server - the details are in data\\scriptgen.log "
                                   "(Settings > Diagnostics bundles it)."}, status_code=500)


# RJ 2026-12-10: session length + "sign out everywhere" (web/security.py)
class IdleRequest(BaseModel):
    idle_minutes: int


@app.get("/api/security")
def get_security(user: str = Depends(require_admin)):
    return {**_sec.settings(), "lan_exposed": _sec.lan_exposed()}


@app.put("/api/security")
def put_security(body: IdleRequest, user: str = Depends(require_admin)):
    out = _sec.set_idle_minutes(body.idle_minutes)
    _slog.info("session idle timeout set to %s min by %s", out["idle_minutes"], user)
    return {**out, "lan_exposed": _sec.lan_exposed()}


@app.post("/api/security/sign-out-all")
def post_sign_out_all(request: Request, user: str = Depends(require_admin)):
    _sec.bump_global()
    _sec.stamp_session(request.session, user)      # the admin who pressed it stays signed in
    return {"ok": True}


@app.post("/api/account/sign-out-everywhere")
def post_sign_out_everywhere(request: Request, user: str = Depends(require_login)):
    _sec.bump_user(user)
    _sec.stamp_session(request.session, user)      # this browser stays signed in; every other session ends
    return {"ok": True}


# RJ 2026-12-10: Diagnostics bundle (web/diagnostics.py), share connection setup (web/conn_share.py), What's new
@app.get("/api/diagnostics")
def diagnostics_report(user: str = Depends(require_login)):
    from web import diagnostics
    rec = WebUserStore.load().get(user)
    is_admin = bool(rec and rec.role == ROLE_ADMIN)
    try:
        health = connection_health(user)
    except Exception as exc:  # noqa: BLE001 - the bundle is most useful exactly when the check fails
        health = {"ok": False, "stage": "check", "message": f"The check itself failed: {exc}"}
    text = diagnostics.build(user, is_admin, health, SERVER_STARTED_AT, SERVER_PID)
    return {"filename": f"scriptgen-diagnostics-{datetime.now().strftime('%Y%m%d-%H%M')}.txt", "text": text}


class ConnExportRequest(BaseModel):
    passphrase: str
    include_ssh: bool = True
    include_ai: bool = False
    include_github: bool = False   # RJ 2026-12-28 (private repository)


class ConnImportRequest(BaseModel):
    text: str
    passphrase: str
    apply: bool = False          # False = only decrypt and describe what is inside (no secrets, nothing saved)
    include_ssh: bool = True
    include_ai: bool = False
    make_active: bool = True
    include_github: bool = False


@app.post("/api/config/connections/export")
def export_connections(body: ConnExportRequest, user: str = Depends(require_admin)):
    from web import conn_share, github_access
    github = github_access.current() if body.include_github else ""
    if body.include_github and not github:
        raise HTTPException(status_code=400, detail="No GitHub token is saved in this copy - add it in Settings > Updates first.")
    try:
        text, summary = conn_share.export_bundle(load_config(), body.passphrase, body.include_ssh, body.include_ai, user, github)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    _slog.warning("connection setup exported by %s (%s connection(s), ssh=%s, ai=%s, github=%s)", user,
                  summary["connections"], summary["ssh"], summary["ai"], summary["github"])
    return {"filename": f"scriptgen-connections-{datetime.now().strftime('%Y%m%d')}{conn_share.FILE_EXT}",
            "text": text, "summary": summary}


@app.post("/api/config/connections/import")
def import_connections(body: ConnImportRequest, user: str = Depends(require_admin)):
    from web import conn_share
    key = f"import:{user}"
    left = _sec.locked_for(key)
    if left:
        raise HTTPException(status_code=429, detail=_sec.retry_text(left), headers={"Retry-After": str(left)})
    try:
        payload = conn_share.open_bundle(body.text, body.passphrase)
    except ValueError as e:
        _sec.record_failure(key, 5)
        raise HTTPException(status_code=400, detail=str(e))
    _sec.clear(key)
    if not body.apply:
        return {"applied": False, "preview": conn_share.preview(payload)}
    config = load_config()
    result = conn_share.apply_bundle(config, payload, body.include_ssh, body.include_ai, body.make_active)
    save_config(config)
    result["github"], result["github_error"] = False, ""
    if body.include_github and payload.get("github"):
        from web import app_updates, github_access
        try:
            github_access.save(payload["github"])
            app_updates.forget_check()
            app_updates.log_event(user, "GitHub token", True, "Token imported from a setup file")
            result["github"] = True
        except (github_access.AccessError, OSError) as exc:
            result["github_error"] = str(exc)
    _slog.warning("connection setup imported by %s: %s", user, result)
    return {"applied": True, "result": result, "preview": conn_share.preview(payload)}


@app.get("/api/whatsnew")
def whatsnew(user: str = Depends(require_login)):
    from web import app_updates, usage_prefs
    cur = app_updates.local_version()
    seen = usage_prefs.get_seen_version(user)
    if not seen:                                   # first time on record: remember, don't pop up
        usage_prefs.set_seen_version(user, cur)
        return {"show": False, "version": cur}
    if seen == cur:
        return {"show": False, "version": cur}
    if app_updates.is_newer(seen, cur):            # rolled back to an older version
        usage_prefs.set_seen_version(user, cur)
        return {"show": False, "version": cur}
    info = app_updates.release_notes(cur)
    if not info.get("notes"):                      # offline / no notes: try again next sign-in, don't mark seen
        return {"show": False, "version": cur}
    return {"show": True, "version": cur, "previous": seen, "notes": info["notes"], "url": info["url"]}


@app.post("/api/whatsnew/seen")
def whatsnew_seen(user: str = Depends(require_login)):
    from web import app_updates, usage_prefs
    usage_prefs.set_seen_version(user, app_updates.local_version())
    return {"ok": True}


@app.post("/api/logout")
def logout(request: Request):
    sid = request.session.get("sid")
    if sid:
        sessions.clear(sid)
        date_anomaly_sessions.clear(sid)
    request.session.clear()
    return {"ok": True}


@app.get("/api/session")
def session_info(request: Request):
    user = _current_web_user(request)
    allowed_menus = menu_access.MenuAccessStore.load().allowed_for_role(user.role)
    return {
        "username": user.username, "role": user.role, "must_change_password": user.must_change_password,
        # Which sidebar pages this role's config currently shows - see
        # web/menu_access.py's module docstring for why this is a
        # visibility convenience, not a second security boundary (the
        # real one stays require_editor/require_admin on each route).
        "allowed_menus": allowed_menus,
    }


@app.get("/api/config/menu-access")
def get_menu_access(user: str = Depends(require_admin)):
    """Admin-only: the full role -> visible-menu-ids map, plus the known
    menu id/label list so the frontend's admin panel can render checkboxes
    without hardcoding the menu list twice (see MENU_LABELS)."""
    store = menu_access.MenuAccessStore.load()
    limit = menu_access.release_limit()   # RJ 2026-12-09: a team copy only lists the menus its release ships
    return {
        "menus": [{"id": m, "label": menu_access.MENU_LABELS[m]} for m in menu_access.MENU_IDS if not limit or m in limit],
        "release_limited": bool(limit),
        "access": store.access,
        "admin_required_menu": menu_access.ADMIN_REQUIRED_MENU,
    }


class MenuAccessUpdateRequest(BaseModel):
    access: dict[str, list[str]]


@app.put("/api/config/menu-access")
def put_menu_access(body: MenuAccessUpdateRequest, user: str = Depends(require_admin)):
    try:
        store = menu_access.set_access(body.access)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"access": store.access}


@app.get("/api/server-info")
def server_info():
    """
    Deliberately unauthenticated (unlike every other route here) - it
    needs to be checkable from the LOGIN screen itself, before signing in,
    since that's the fastest way to tell whether a "restart" actually
    started a new process. See SERVER_STARTED_AT's comment above for why
    this exists: run_web.py's fixed-port design means a restart can
    silently no-op and just reattach to an old still-running instance.
    """
    return {"started_at": SERVER_STARTED_AT, "pid": SERVER_PID}


# ---------------------------------------------------------------------
# Self-service account actions (any logged-in user, own account only)
# ---------------------------------------------------------------------
class ChangePasswordRequest(BaseModel):
    old_password: str
    new_password: str


@app.post("/api/account/change-password")
def change_own_password(body: ChangePasswordRequest, user: str = Depends(require_login)):
    store = WebUserStore.load()
    try:
        store.change_own_password(user, body.old_password, body.new_password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True}


# RJ 2026-11-18: favorite menus per user (+ "show only favorites"), web/favorites.py
class FavoritesRequest(BaseModel):
    favorites: list[str] = []
    only: bool = False


@app.get("/api/account/favorites")
def get_favorites(user: str = Depends(require_login)):
    from web import favorites
    return favorites.get(user)


@app.put("/api/account/favorites")
def put_favorites(body: FavoritesRequest, user: str = Depends(require_login)):
    from web import favorites
    return favorites.put(user, body.favorites, body.only)


# RJ 2026-12-08: Overview cards ticked as Critical, per user (web/critical_cards.py)
class CriticalCardsRequest(BaseModel):
    added: list[str] = []
    removed: list[str] = []


@app.get("/api/account/critical-cards")
def get_critical_cards(user: str = Depends(require_login)):
    from web import critical_cards
    return critical_cards.get(user)


@app.put("/api/account/critical-cards")
def put_critical_cards(body: CriticalCardsRequest, user: str = Depends(require_login)):
    from web import critical_cards
    return critical_cards.put(user, body.added, body.removed)


# RJ 2026-12-09: learned frequent menus + own landing page, per user (web/usage_prefs.py)
class MenuVisitRequest(BaseModel):
    menu: str


class LandingRequest(BaseModel):
    mode: str = "overview"
    menu: str = ""


@app.get("/api/account/usage")
def get_usage(user: str = Depends(require_login)):
    from web import usage_prefs
    return usage_prefs.get(user)


@app.post("/api/account/menu-visit")
def post_menu_visit(body: MenuVisitRequest, user: str = Depends(require_login)):
    from web import usage_prefs
    return usage_prefs.record_visit(user, body.menu)


@app.put("/api/account/landing")
def put_landing(body: LandingRequest, user: str = Depends(require_login)):
    from web import usage_prefs
    return usage_prefs.set_landing(user, body.mode, body.menu)


# ---------------------------------------------------------------------
# User management (admin only) - see web/auth.py's module docstring for
# the role model and the guard rails (can't deactivate/delete/demote
# yourself or the last active admin) enforced inside WebUserStore itself,
# not just here - so the CLI (web/manage_users.py) can't bypass them either.
# ---------------------------------------------------------------------
@app.get("/api/users")
def list_users(admin: str = Depends(require_admin)):
    store = WebUserStore.load()
    return {"users": [u.to_public_dict() for u in store.list_users()]}


class CreateUserRequest(BaseModel):
    username: str
    password: str
    role: str = ROLE_EDITOR


@app.post("/api/users")
def create_user(body: CreateUserRequest, admin: str = Depends(require_admin)):
    store = WebUserStore.load()
    try:
        user = store.add_user(body.username, body.password, role=body.role, created_by=admin)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return user.to_public_dict()


class SetRoleRequest(BaseModel):
    role: str


@app.put("/api/users/{username}/role")
def set_user_role(username: str, body: SetRoleRequest, admin: str = Depends(require_admin)):
    store = WebUserStore.load()
    try:
        store.set_role(username, body.role)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return store.get(username).to_public_dict()


@app.post("/api/users/{username}/deactivate")
def deactivate_user(username: str, admin: str = Depends(require_admin)):
    store = WebUserStore.load()
    try:
        store.deactivate(username, acting_username=admin)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return store.get(username).to_public_dict()


@app.post("/api/users/{username}/reactivate")
def reactivate_user(username: str, admin: str = Depends(require_admin)):
    store = WebUserStore.load()
    try:
        store.reactivate(username)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return store.get(username).to_public_dict()


class ResetPasswordRequest(BaseModel):
    new_password: str


@app.post("/api/users/{username}/reset-password")
def reset_user_password(username: str, body: ResetPasswordRequest, admin: str = Depends(require_admin)):
    store = WebUserStore.load()
    try:
        store.set_password(username, body.new_password)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True}


@app.delete("/api/users/{username}")
def delete_user(username: str, admin: str = Depends(require_admin)):
    store = WebUserStore.load()
    try:
        store.remove_user(username, acting_username=admin)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"ok": True}


# RJ 2026-12-10: "All About OUC" - notes on how OUC / EWA works (docs/ouc_knowledge/*.md) + read-only check of the lookup
# tables. Everything lives in web/ouc_knowledge.py; these are the thin hooks.
@app.get("/api/ouc-knowledge/overview")
def ouc_knowledge_overview(user: str = Depends(require_login)):
    from web import ouc_knowledge
    return ouc_knowledge.overview()


@app.get("/api/ouc-knowledge/search")
def ouc_knowledge_search(q: str = "", module: str = "", section: str = "", user: str = Depends(require_login)):
    from web import ouc_knowledge
    return ouc_knowledge.search(q, module, section)


@app.get("/api/ouc-knowledge/topics")
def ouc_knowledge_topics(user: str = Depends(require_login)):
    from web import ouc_knowledge   # RJ 2026-12-20 knowledge base redesign (topic pages)
    return ouc_knowledge.topics()


@app.get("/api/ouc-knowledge/topic")
def ouc_knowledge_topic(id: str = "", user: str = Depends(require_login)):
    from web import ouc_knowledge
    return ouc_knowledge.topic(id)


def _ouc_knowledge_db(fn_name: str):
    from web import ouc_knowledge
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        return getattr(ouc_knowledge, fn_name)(conn)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.post("/api/ouc-knowledge/verify")
def ouc_knowledge_verify(user: str = Depends(require_login)):
    return _ouc_knowledge_db("verify")


@app.post("/api/ouc-knowledge/notemp-writers")
def ouc_knowledge_notemp_writers(user: str = Depends(require_login)):
    return _ouc_knowledge_db("notemp_writers")


# RJ 2026-12-10: Pending Bills menu - pending bills by billing period -> bills -> why not issued. Logic in
# web/pending_bills.py, SQL in app/core/pending_bills.py (RJ's query + the faster equivalent); these are the thin hooks.
class PendingBillsRequest(BaseModel):
    from_ym: str = ""            # YYYY-MM; empty = default window (January .. last month)
    to_ym: str = ""
    include_no_notice: bool = False   # also show 0007 / 0028 / 0010 bills
    inputs: str = ""              # Search: account numbers (REFERENCE); empty = Detect all
    fresh: bool = False           # Refresh: rescan instead of the 15-minute cache (in the body so the path stays exact)


class PendingBillsEstimatesRequest(BaseModel):
    payment_form_ids: list[int] = Field(default_factory=list)


def _pending_bills_call(fn, *args, **kwargs):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        return fn(conn, *args, **kwargs)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc))


@app.get("/api/pending-bills/periods")
def pending_bills_periods(user: str = Depends(require_login)):
    from web import pending_bills
    return _pending_bills_call(pending_bills.periods)


@app.post("/api/pending-bills/summary")
def pending_bills_summary(body: PendingBillsRequest, fresh: int = 0, user: str = Depends(require_login)):
    from web import pending_bills
    return _pending_bills_call(pending_bills.summary, body.from_ym or None, body.to_ym or None,
                               include_no_notice=body.include_no_notice, refs=_find_inputs(body),
                               fresh=bool(fresh) or body.fresh)


@app.post("/api/pending-bills/period/{period_id}")
def pending_bills_period(period_id: int, body: PendingBillsRequest, user: str = Depends(require_login)):
    from web import pending_bills
    return _pending_bills_call(pending_bills.period_detail, period_id, body.from_ym or None, body.to_ym or None,
                               include_no_notice=body.include_no_notice, refs=_find_inputs(body))


# RJ 2026-12-10 Round 2: "find the service without a bill ... how many service and which service has no bill and why"
# (Water / Electricity only) - graph for the main page + the services of one period.
@app.post("/api/pending-bills/services")
def pending_bills_services(body: PendingBillsRequest, user: str = Depends(require_login)):
    from web import pending_bills
    return _pending_bills_call(pending_bills.missing_services, body.from_ym or None, body.to_ym or None,
                               refs=_find_inputs(body), fresh=body.fresh)


@app.post("/api/pending-bills/services/{period_id}")
def pending_bills_services_period(period_id: int, body: PendingBillsRequest, user: str = Depends(require_login)):
    from web import pending_bills
    return _pending_bills_call(pending_bills.missing_services_detail, period_id, body.from_ym or None, body.to_ym or None,
                               refs=_find_inputs(body))


# RJ 2026-12-21: Readings Hub tab "Monthly readers" - per billing period, each reader and the meters he read (what the
# Route App sent: EWA_GCGT_RE_ROUTE_INTERFACE.UNLOAD_DATA JSON), no-read code, estimated, itinerary (EXT_ROUTE_REF).
# Logic in web/monthly_readers.py, SQL in app/core/monthly_readers.py; these are the thin hooks. Read only.
class MonthlyReadersRequest(BaseModel):
    period_id: int
    reader_id: Optional[int] = None
    route_id: Optional[int] = None
    inputs: str = ""              # Search: NISS / meter serial / itinerary ref / reading id / MP id
    fresh: bool = False           # Refresh: rescan instead of the 10-minute cache


@app.get("/api/monthly-readers/periods")
def monthly_readers_periods(user: str = Depends(require_login)):
    from web import monthly_readers
    return _pending_bills_call(monthly_readers.periods)


@app.post("/api/monthly-readers/summary")
def monthly_readers_summary(body: MonthlyReadersRequest, user: str = Depends(require_login)):
    from web import monthly_readers
    return _pending_bills_call(monthly_readers.summary, body.period_id, fresh=body.fresh)


class MonthlyReadersReportRequest(BaseModel):
    period_id: int
    full: bool = True             # True = Summary per reader + All readings; False = summary sheet only


@app.post("/api/monthly-readers/report.xlsx")
def monthly_readers_report(body: MonthlyReadersReportRequest, user: str = Depends(require_login)):
    """RJ 2026-12-21: formatted Excel report - sheet 1 summary per reader, sheet 2 every reading of the month
    (web/monthly_reader_report.py)."""
    from web import monthly_reader_report
    content, fname, _info = _pending_bills_call(monthly_reader_report.build_report, body.period_id, full=body.full)
    return Response(content=content, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{fname}"'})


@app.post("/api/monthly-readers/meters")
def monthly_readers_meters(body: MonthlyReadersRequest, user: str = Depends(require_login)):
    from web import monthly_readers
    return _pending_bills_call(monthly_readers.meters, body.period_id, reader_id=body.reader_id,
                               route_id=body.route_id, inputs=_find_inputs(body))


# RJ 2026-12-21: Hierarchy Analysis tab "Networks (difference billed to main)" - local copy of every main with calculation
# module 1130 + all its secondaries (data/hierarchy_networks.db), refreshed incrementally from OUC. Logic in
# web/hierarchy_networks.py, SQL in app/core/hierarchy_networks.py; these are the thin hooks.
def _hier_networks_path() -> str:
    from app.db import hierarchy_networks_db
    return hierarchy_networks_db.db_path(load_config().internal_db_path)


@app.get("/api/hier-networks/status")
def hier_networks_status(user: str = Depends(require_login)):
    from web import hierarchy_networks
    return hierarchy_networks.status(_hier_networks_path())


@app.post("/api/hier-networks/refresh")
def hier_networks_refresh(user: str = Depends(require_login)):
    from web import hierarchy_networks
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    return hierarchy_networks.start_refresh(conn, _hier_networks_path(), user)


@app.get("/api/hier-networks/mains")
def hier_networks_mains(user: str = Depends(require_login)):
    from web import hierarchy_networks
    return hierarchy_networks.mains(_hier_networks_path())


# RJ 2026-12-21 (19:12): readings per billing period of listed networks, saved in the same local file (replace per main + period)
class HierReadingsRequest(BaseModel):
    niss: str = ""                 # main NISS, one per line / comma separated
    from_id: Optional[int] = None
    to_id: Optional[int] = None
    confirm_other: bool = False    # RJ: "prompt me if i selected to build a percentage" - must be true to include non-1130 mains


def _hier_conn():
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    return conn


@app.get("/api/hier-networks/periods")
def hier_networks_periods(user: str = Depends(require_login)):
    from web import hierarchy_networks
    return _pending_bills_call(hierarchy_networks.periods)


@app.post("/api/hier-networks/readings/check")
def hier_networks_readings_check(body: HierReadingsRequest, user: str = Depends(require_login)):
    from web import hierarchy_networks
    return _pending_bills_call(hierarchy_networks.check_mains, _hier_networks_path(), body.niss)


@app.post("/api/hier-networks/readings/generate")
def hier_networks_readings_generate(body: HierReadingsRequest, user: str = Depends(require_login)):
    from web import hierarchy_networks
    conn = _hier_conn()
    try:
        pers = hierarchy_networks.period_range(conn, body.from_id or 0, body.to_id or 0)
        return hierarchy_networks.start_readings(conn, _hier_networks_path(), user, body.niss, pers, confirm_other=body.confirm_other)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/hier-networks/readings/status")
def hier_networks_readings_status(user: str = Depends(require_login)):
    from web import hierarchy_networks
    return hierarchy_networks.readings_status(_hier_networks_path())


@app.post("/api/hier-networks/readings/resume/{run_id}")
def hier_networks_readings_resume(run_id: int, user: str = Depends(require_login)):
    """RJ 2026-12-21 (22:00): continue a run that stopped - only its networks not done yet."""
    from web import hierarchy_networks
    try:
        return hierarchy_networks.resume_readings(_hier_conn(), _hier_networks_path(), user, run_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/hier-networks/readings/{action}")
def hier_networks_readings_control(action: str, user: str = Depends(require_login)):
    """RJ 2026-12-21 (22:10): batch panel - pause / cancel after the network being processed (Continue resumes)."""
    from web import hierarchy_networks
    if action not in ("pause", "cancel"):
        raise HTTPException(status_code=404, detail="Unknown action.")
    try:
        return hierarchy_networks.control_readings(action)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/hier-networks/readings/run/{run_id}/networks")
def hier_networks_readings_run_networks(run_id: int, status: str = "", q: str = "", offset: int = 0, limit: int = 200,
                                        user: str = Depends(require_login)):
    from web import hierarchy_networks
    return hierarchy_networks.run_networks(_hier_networks_path(), run_id, status, q, offset, min(max(limit, 1), 1000))


@app.get("/api/hier-networks/readings/run/{run_id}")
def hier_networks_readings_run(run_id: int, user: str = Depends(require_login)):
    from web import hierarchy_networks
    try:
        return hierarchy_networks.run_summary(_hier_networks_path(), run_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/hier-networks/readings/network/{main_mp}/{period_id}")
def hier_networks_readings_network(main_mp: int, period_id: int, user: str = Depends(require_login)):
    from web import hierarchy_networks
    return hierarchy_networks.network_period(_hier_networks_path(), main_mp, period_id)


@app.get("/api/hier-networks/network/{main_mp}")
def hier_networks_network(main_mp: int, user: str = Depends(require_login)):
    from web import hierarchy_networks
    try:
        return hierarchy_networks.network(_hier_networks_path(), main_mp)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# RJ 2026-12-10 Round 2c: hierarchies of a period (main, secondaries, which is problematic and why) + View hierarchy.
class PendingBillsHierarchyRequest(BaseModel):
    pending_reasons: dict[str, int] = Field(default_factory=dict)   # the period's missing services under this main, by reason


@app.post("/api/pending-bills/hierarchies/{period_id}")
def pending_bills_hierarchies(period_id: int, body: PendingBillsRequest, user: str = Depends(require_login)):
    from web import pending_bills
    return _pending_bills_call(pending_bills.hierarchies, period_id, body.from_ym or None, body.to_ym or None,
                               refs=_find_inputs(body))


@app.post("/api/pending-bills/hierarchy/{period_id}/{main_mp}")
def pending_bills_hierarchy(period_id: int, main_mp: int, body: PendingBillsHierarchyRequest,
                            user: str = Depends(require_login)):
    from web import pending_bills
    return _pending_bills_call(pending_bills.hierarchy_detail, period_id, main_mp, pending_reasons=body.pending_reasons)


@app.post("/api/pending-bills/estimates")
def pending_bills_estimates(body: PendingBillsEstimatesRequest, user: str = Depends(require_login)):
    from web import pending_bills
    if len(body.payment_form_ids) > 20000:
        raise HTTPException(status_code=400, detail="Too many accounts for estimates (max 20,000) - narrow the filters.")
    return _pending_bills_call(pending_bills.estimates, body.payment_form_ids)


# ---------------------------------------------------------------------
# Connection status
# ---------------------------------------------------------------------
@app.get("/api/connection/status")
def connection_status(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        return {"connected": False, "message": "No connection configured.", "elapsed_ms": 0}
    ok, message, elapsed_ms = mssql.test_connection(conn)
    return {"connected": ok, "message": message, "elapsed_ms": elapsed_ms}


# RJ 2026-12-03: "i want also to have a notification if it is not connected to tunnel or db" - polled by
# web/static/appwatch.js. Tells the TUNNEL apart from the DB: first a plain TCP connect to the connection's
# server:port (localhost:1433 = the tunnel's local end - refused = tunnel down), then a real DB login + query.
@app.get("/api/connection/health")
def connection_health(user: str = Depends(require_login)):
    import socket
    config = load_config()
    conn = config.get_active_connection()
    ssh_enabled = bool(getattr(config.ssh, "enabled", False))
    try:
        ssh_state = ssh_tunnel.status() if ssh_enabled else None
    except Exception:  # noqa: BLE001
        _slog.exception("ssh tunnel status failed")
        ssh_state = None
    base = {"ssh_enabled": ssh_enabled, "ssh": ssh_state}
    if not conn:
        return {**base, "ok": False, "stage": "config", "message": "No database connection configured (Settings)."}
    # RJ 2026-12-09: "the checking of the tunnel, skip it if im directly connected to the network" - localhost with
    # no tunnel but the SQL Server answering directly = route "direct": no tunnel check, DB check only.
    from app.core import net_route
    server, port, route = net_route.resolve(conn.server, conn.port)
    base["route"] = route
    where = f"{server}:{port}"
    t0 = time.perf_counter()
    try:
        with socket.create_connection((server, int(port)), timeout=3):
            pass
    except OSError as exc:
        net_route.forget()
        local = str(conn.server).lower() in ("localhost", "127.0.0.1", "::1")
        return {**base, "ok": False, "stage": "tunnel" if local or ssh_enabled else "network", "server": where,
                "message": (f"Tunnel is not open - nothing is listening on {where}." if local or ssh_enabled
                            else f"Cannot reach the database server {where}.") + f" ({exc})",
                "elapsed_ms": (time.perf_counter() - t0) * 1000}
    if route == "none":   # the tunnel came up since the last probe - refresh the cached route
        net_route.forget()
        route = base["route"] = "tunnel"
    ok, message, elapsed_ms = mssql.test_connection(conn)
    if not ok:
        net_route.forget()
    via = "directly (no tunnel needed)" if route == "direct" else "through the tunnel" if route == "tunnel" else ""
    return {**base, "ok": ok, "stage": "ok" if ok else "db", "server": where,
            "message": (f"{message} - connected {via}".strip(" -") if ok
                        else f"{'The server answers' if route == 'direct' else 'Tunnel is open'} but the database login / query failed: {message}"),
            "elapsed_ms": elapsed_ms}


# RJ 2026-12-03: in-app "new version available" (web/app_updates.py); the update itself is done by ScriptGen.bat
@app.get("/api/app/version")
def app_version(force: bool = False, user: str = Depends(require_login)):
    from web import app_updates
    return app_updates.check(force=force)


# RJ 2026-12-04: Settings > Updates - "only admin can do it or specific users i set to auto deploy new changes and
# update". Everyone logged in sees the versions; admins + ticked users can update / roll back; admins set who + auto.
@app.on_event("startup")
def _start_auto_update() -> None:
    from web import app_updates
    app_updates.start_scheduler()


def _require_updater(request: Request) -> str:
    from web import app_updates
    user = _current_web_user(request)
    if not app_updates.can_update(user.username, user.role == ROLE_ADMIN):
        raise HTTPException(status_code=403, detail="Only admins or users an admin allowed (Settings > Updates) can update ScriptGen.")
    return user.username


@app.get("/api/updates/status")
def updates_status(request: Request, force: bool = False):
    from web import app_updates
    user = _current_web_user(request)
    is_admin = user.role == ROLE_ADMIN
    ok, why = app_updates.can_self_update()
    access = app_updates.load_access()
    return {
        **app_updates.check(force=force),
        "can_update": app_updates.can_update(user.username, is_admin),
        "is_admin": is_admin,
        "self_update_ok": ok,
        "self_update_reason": why,
        "dev_copy": app_updates.is_dev_copy(),
        "backups": app_updates.list_backups(),
        "auto": access["auto"],
        "allowed_users": access["users"] if is_admin else None,
        "busy": app_updates.busy_reason(),
        "log": app_updates.read_log(20),
    }


@app.post("/api/updates/apply")
def updates_apply(user: str = Depends(_require_updater)):
    from web import app_updates
    try:
        return app_updates.apply_update(user)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.post("/api/updates/rollback")
def updates_rollback(user: str = Depends(_require_updater)):
    from web import app_updates
    try:
        return app_updates.rollback(user)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


class UpdateAccessRequest(BaseModel):
    users: Optional[list[str]] = None
    mode: Optional[str] = None
    hours: Optional[int] = None
    at: Optional[str] = None


@app.post("/api/updates/settings")
def updates_settings(body: UpdateAccessRequest, admin: str = Depends(require_admin)):
    from web import app_updates
    auto = None
    if body.mode is not None or body.hours is not None or body.at is not None:
        if body.mode is not None and body.mode not in app_updates.AUTO_MODES:
            raise HTTPException(status_code=400, detail=f"mode must be one of {app_updates.AUTO_MODES}")
        auto = {k: v for k, v in (("mode", body.mode), ("hours", body.hours), ("at", body.at)) if v is not None}
    users = None
    if body.users is not None:
        known = {u.username for u in WebUserStore.load().list_users()}
        users = [u for u in body.users if u in known]
    return app_updates.save_access(users=users, auto=auto)


# RJ 2026-12-28: "i will make scriptgen private, add a config for github token we will add it on the app, so it will still allow
# download" - Settings > Updates > GitHub access (web/github_access.py). The token goes in, never comes back out.
class GithubAccessRequest(BaseModel):
    value: str


@app.get("/api/updates/github")
def github_access_status(admin: str = Depends(require_admin)):
    from web import github_access
    return github_access.status()


@app.post("/api/updates/github")
def github_access_save(body: GithubAccessRequest, admin: str = Depends(require_admin)):
    """Tested with GitHub first - only a token that works is saved."""
    from web import app_updates, github_access
    try:
        res = github_access.verify(body.value)
        github_access.save(body.value)
    except (github_access.AccessError, OSError) as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    app_updates.forget_check()
    app_updates.log_event(admin, "GitHub token", True, "Token saved" + (f", expires {res['expires']}" if res["expires"] else ""))
    return {**github_access.status(), **res}


@app.post("/api/updates/github/test")
def github_access_test(admin: str = Depends(require_admin)):
    from web import app_updates, github_access
    try:
        res = github_access.verify()
    except github_access.AccessError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from None
    app_updates.forget_check()
    return {**github_access.status(), **res}


@app.delete("/api/updates/github")
def github_access_remove(admin: str = Depends(require_admin)):
    from web import app_updates, github_access
    github_access.remove()
    app_updates.forget_check()
    app_updates.log_event(admin, "GitHub token", True, "Token removed")
    return {**github_access.status(), "message": "Token removed from this copy."}


# RJ 2026-12-09: "i want to be able to publish in the app itself, add it in settings" - Settings > Updates > Publish a new
# version (admins, developer copy only). web/app_publish.py = tools/make_release.ps1 as a background job + live steps.
class PublishRequest(BaseModel):
    version: str
    notes: str = ""
    menus: Optional[list[str]] = None   # RJ 2026-12-09: menus the team copies may show (None = all)


@app.get("/api/updates/publish/info")
def updates_publish_info(admin: str = Depends(require_admin)):
    from web import app_publish
    return app_publish.info()


@app.post("/api/updates/publish")
def updates_publish(body: PublishRequest, admin: str = Depends(require_admin)):
    from web import app_publish
    try:
        return app_publish.start(admin, body.version, body.notes, body.menus)
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))


@app.get("/api/updates/publish/job")
def updates_publish_job(admin: str = Depends(require_admin)):
    from web import app_publish
    return app_publish.job_state()


# ---------------------------------------------------------------------
# Query
# ---------------------------------------------------------------------
class ScriptImpactRequest(BaseModel):
    sql: str


@app.post("/api/script/impact")
def script_impact_check(body: ScriptImpactRequest, user: str = Depends(require_login)):
    """RJ 2026-12-06: "on all the generated script, i want to know how many rows are expected to be updated and
    inserted". Counts, live and read only, the rows each UPDATE / DELETE / INSERT ... SELECT of a generated script
    would touch right now; INSERT ... VALUES rows are counted from the script. See app/core/script_impact.py."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    items = script_impact.analyze_script(body.sql or "")
    by_i = {it["i"]: it for it in items}
    state = {"queries": 0, "errors": 0}

    # RJ 2026-12-06 "make it fast": ONE connection for the whole check (each new tunnel connection cost ~0.8 s), big
    # chunks, and a failing chunk is split in half (a bad statement costs ~2 x log2(chunk) queries, not one per row).
    def _count(part: list[dict]) -> None:
        if not part:
            return
        if state["errors"] > 40:
            for it in part:
                it["note"] = it["note"] or "not checked"
            return
        state["queries"] += 1
        try:
            res = mssql.run_query(conn, script_impact.batch_sql(part), timeout_seconds=120)
            for i, n in res.rows:
                by_i[int(i)]["rows"] = int(n or 0)
        except mssql.ConnectionError_ as exc:
            if len(part) == 1:
                state["errors"] += 1
                part[0]["note"] = "could not count: " + str(exc)[:160]
                return
            mid = len(part) // 2
            _count(part[:mid])
            _count(part[mid:])

    batches = script_impact.count_batches(items)
    if batches:
        try:
            with mssql.reuse_connection(conn):
                for idxs, _sql in batches:
                    _count([by_i[i] for i in idxs])
        except mssql.ConnectionError_ as exc:   # could not even connect (tunnel / DB down)
            raise HTTPException(status_code=502, detail=str(exc)) from exc
    for it in items:
        if it.get("count_sql") and it.get("rows") is None and not it["note"]:
            it["note"] = f"not checked (over {script_impact.MAX_CHECKED} statements)"
    out = script_impact.summarize(items)
    out["items"] = [{k: it.get(k) for k in ("i", "kind", "table", "rows", "note", "text")}
                    for it in items if it["kind"] in ("update", "insert", "delete", "merge")]
    out["elapsed_ms"] = round((time.time() - t0) * 1000)
    out["queries"] = state["queries"]
    return out


class RunQueryRequest(BaseModel):
    sql: str


@app.post("/api/query/run")
def run_query(body: RunQueryRequest, user: str = Depends(require_login), sid: str = Depends(get_session_id)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    sql = body.sql.strip()
    if not sql:
        raise HTTPException(status_code=400, detail="Query is empty.")

    try:
        result = mssql.run_query(conn, sql)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    sessions.set(
        sid,
        QueryState(
            sql=sql,
            columns=result.columns,
            original_rows=result.rows,
            source_schema=result.source_schema,
            source_table=result.source_table,
        ),
    )

    config.add_recent_query(sql)
    save_config(config)

    display_rows = [[diff_engine.cell_display(v) for v in row] for row in result.rows]
    return {
        "columns": result.columns,
        "display_rows": display_rows,
        "row_count": result.row_count,
        "elapsed_ms": result.elapsed_ms,
        "source_schema": result.source_schema,
        "source_table": result.source_table,
    }


class FormatQueryRequest(BaseModel):
    sql: str


@app.post("/api/query/format")
def format_query(body: FormatQueryRequest, user: str = Depends(require_login)):
    return {"sql": sql_pretty.prettify_sql(body.sql)}


@app.get("/api/query/recent")
def recent_queries(user: str = Depends(require_login)):
    config = load_config()
    return {"queries": config.recent_queries}


# ---------------------------------------------------------------------
# Key columns
# ---------------------------------------------------------------------
class KeyLookupRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    schema_: str = Field(default="", alias="schema")
    table: str


@app.post("/api/keys/lookup")
def lookup_keys(body: KeyLookupRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        columns = mssql.get_primary_key_columns(conn, body.schema_ or "dbo", body.table)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"key_columns": columns}


# ---------------------------------------------------------------------
# Grid diff / live SQL preview (mirrors MainWindow._refresh_grid_highlights
# + _refresh_sql_preview, just returning JSON instead of painting a
# tksheet widget)
# ---------------------------------------------------------------------
class GridDiffRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    edited_rows: list[list[str]]
    key_columns: list[str] = []
    schema_: str = Field(default="", alias="schema")
    table: str = ""
    program: str = script_generator.DEFAULT_AUDIT_PROGRAM


def _load_state_or_400(sid: str) -> QueryState:
    state = sessions.get(sid)
    if not state.columns:
        raise HTTPException(status_code=400, detail="Run a query first.")
    return state


@app.post("/api/grid/diff")
def grid_diff(body: GridDiffRequest, user: str = Depends(require_login), sid: str = Depends(get_session_id)):
    state = _load_state_or_400(sid)
    try:
        changes = diff_engine.compute_row_changes(
            state.columns, state.original_rows, body.edited_rows, key_columns=body.key_columns
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    table = body.table or state.source_table or ""
    schema = body.schema_ or state.source_schema
    changed_rows = []
    for change in changes:
        preview_line = ""
        if table:
            preview_line = script_generator.build_preview_line(schema, table, change, program=body.program)
        changed_rows.append(
            {
                "row_index": change.row_index,
                "changed_columns": [c.column for c in change.cell_changes],
                "key_is_full_row": change.key_is_full_row,
                "preview_line": preview_line,
            }
        )
    return {"changes": changed_rows}


# ---------------------------------------------------------------------
# Script generation
# ---------------------------------------------------------------------
class GenerateScriptRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    edited_rows: list[list[str]]
    key_columns: list[str] = []
    schema_: str = Field(default="", alias="schema")
    table: str
    program: str = script_generator.DEFAULT_AUDIT_PROGRAM
    kind: str = "update"  # "update" | "rollback"


@app.post("/api/script/generate")
def generate_script(body: GenerateScriptRequest, user: str = Depends(require_editor), sid: str = Depends(get_session_id)):
    state = _load_state_or_400(sid)
    if not body.table.strip():
        raise HTTPException(status_code=400, detail="Target table is required.")
    try:
        changes = diff_engine.compute_row_changes(
            state.columns, state.original_rows, body.edited_rows, key_columns=body.key_columns
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    schema = body.schema_ or state.source_schema
    builder = script_generator.generate_rollback_script if body.kind == "rollback" else script_generator.generate_update_script
    result = builder(schema, body.table, changes, source_sql=state.sql, program=body.program)

    try:
        script_history.record_script(
            load_config().internal_db_path,
            username=user,
            kind=script_history.KIND_ROLLBACK if body.kind == "rollback" else script_history.KIND_UPDATE,
            schema_name=schema or "",
            table_name=body.table,
            program=body.program,
            statement_count=result.statement_count,
            warning_count=result.warning_count,
            sql_text=result.sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        # Same stance as the desktop app: history is a record of the
        # event, never a precondition for seeing the script you just
        # generated - never let a logging failure surface as a 500 here.
        pass

    return {
        "sql_text": result.sql_text,
        "statement_count": result.statement_count,
        "warning_count": result.warning_count,
    }


# ---------------------------------------------------------------------
# Script history (read-only view of app/db/script_history.py; every entry
# generated here or by the Tkinter desktop app on the same machine)
# ---------------------------------------------------------------------
@app.get("/api/history")
def history_list(user: str = Depends(require_login), mine_only: bool = True):
    config = load_config()
    entries = script_history.list_history(
        config.internal_db_path, limit=200, username=user if mine_only else None
    )
    return {
        "entries": [
            {
                "id": e.id,
                "created_at_utc": e.created_at_utc,
                "username": e.username,
                "kind": e.kind,
                "schema_name": e.schema_name,
                "table_name": e.table_name,
                "program": e.program,
                "statement_count": e.statement_count,
                "warning_count": e.warning_count,
                "source": e.source,
                "apply_state": e.apply_state,
                "applied_at_utc": e.applied_at_utc,
                "applied_by": e.applied_by,
                "rows_affected": e.rows_affected,
                "apply_note": e.apply_note,
            }
            for e in entries
        ]
    }


class HistoryApplyRequest(BaseModel):
    state: Optional[str] = None            # "applied" | "verified" | None (clear the mark)
    rows_affected: Optional[int] = Field(default=None, ge=0, le=100_000_000)
    note: str = Field(default="", max_length=500)


@app.post("/api/history/{entry_id}/apply-state")
def history_set_apply_state(entry_id: int, body: HistoryApplyRequest, request: Request):
    """RJ 2026-12-10: mark a generated script applied / verified, with the rows-affected count, as an audit trail.
    ScriptGen never runs scripts, so this is the person's own statement. Allowed for the script's author or an admin
    (editor or above)."""
    web_user = _current_web_user(request)
    if ROLE_RANK[web_user.role] < ROLE_RANK[ROLE_EDITOR]:
        raise HTTPException(status_code=403, detail="This action requires an Editor or Admin account.")
    config = load_config()
    entry = script_history.get_entry(config.internal_db_path, entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="History entry not found.")
    if web_user.role != ROLE_ADMIN and entry.username != web_user.username:
        raise HTTPException(status_code=403, detail="Only the person who generated a script (or an admin) can mark it.")
    state = (body.state or "").strip().lower() or None
    if state is not None and state not in script_history.STATES:
        raise HTTPException(status_code=400, detail="state must be 'applied', 'verified' or empty.")
    updated = script_history.set_apply_state(
        config.internal_db_path, entry_id, state, web_user.username, body.rows_affected, body.note)
    _slog.info("history #%s marked %s by %s (rows=%s)", entry_id, state or "cleared", web_user.username, body.rows_affected)
    return {
        "id": entry_id, "apply_state": updated.apply_state if updated else None,
        "applied_at_utc": updated.applied_at_utc if updated else None,
        "applied_by": updated.applied_by if updated else None,
        "rows_affected": updated.rows_affected if updated else None,
        "apply_note": updated.apply_note if updated else None,
    }


@app.get("/api/history/{entry_id}")
def history_detail(entry_id: int, user: str = Depends(require_login)):
    config = load_config()
    entry = script_history.get_entry(config.internal_db_path, entry_id)
    if entry is None:
        raise HTTPException(status_code=404, detail="History entry not found.")
    return {
        "id": entry.id,
        "created_at_utc": entry.created_at_utc,
        "username": entry.username,
        "kind": entry.kind,
        "schema_name": entry.schema_name,
        "table_name": entry.table_name,
        "program": entry.program,
        "statement_count": entry.statement_count,
        "warning_count": entry.warning_count,
        "source": entry.source,
        "apply_state": entry.apply_state,
        "applied_at_utc": entry.applied_at_utc,
        "applied_by": entry.applied_by,
        "rows_affected": entry.rows_affected,
        "apply_note": entry.apply_note,
        "sql_text": entry.sql_text,
    }


# ---------------------------------------------------------------------
# Config: connections (the web equivalent of the desktop Config dialog's
# connection management + Environment switcher, and of Tools > Environment)
# ---------------------------------------------------------------------
_KEY_RE = re.compile(r"[^a-z0-9_]+")


def _slugify_key(name: str, existing: set[str]) -> str:
    base = _KEY_RE.sub("_", name.strip().lower()).strip("_") or "connection"
    key = base
    i = 2
    while key in existing:
        key = f"{base}_{i}"
        i += 1
    return key


def _connection_out(key: str, conn: ConnectionConfig, active_key: str) -> dict:
    return {
        "key": key,
        "name": conn.name,
        "server": conn.server,
        "port": conn.port,
        "database": conn.database,
        "username": conn.username,
        "timeout_seconds": conn.timeout_seconds,
        "notes": conn.notes,
        "is_active": key == active_key,
    }


class ConnectionIn(BaseModel):
    name: str
    server: str
    port: int = 1433
    database: str = ""
    username: str = ""
    password: str = ""  # required on create; blank on update = keep the existing password
    timeout_seconds: int = 10
    notes: str = ""


@app.get("/api/config/connections")
def list_connections(user: str = Depends(require_login)):
    config = load_config()
    return {
        "connections": [
            _connection_out(key, conn, config.active_connection)
            for key, conn in config.connections.items()
        ]
    }


@app.post("/api/config/connections")
def create_connection(body: ConnectionIn, user: str = Depends(require_admin)):
    config = load_config()
    if not body.name.strip():
        raise HTTPException(status_code=400, detail="Connection name is required.")
    key = _slugify_key(body.name, set(config.connections))
    conn = ConnectionConfig(
        name=body.name, server=body.server, port=body.port, database=body.database,
        username=body.username, timeout_seconds=body.timeout_seconds, notes=body.notes,
    )
    conn.set_password(body.password)
    config.add_connection(key, conn)
    if len(config.connections) == 1:
        config.active_connection = key
    save_config(config)
    return _connection_out(key, conn, config.active_connection)


@app.put("/api/config/connections/{key}")
def update_connection(key: str, body: ConnectionIn, user: str = Depends(require_admin)):
    config = load_config()
    if key not in config.connections:
        raise HTTPException(status_code=404, detail="Connection not found.")
    conn = config.connections[key]
    conn.name = body.name
    conn.server = body.server
    conn.port = body.port
    conn.database = body.database
    conn.username = body.username
    conn.timeout_seconds = body.timeout_seconds
    conn.notes = body.notes
    if body.password:
        conn.set_password(body.password)
    save_config(config)
    return _connection_out(key, conn, config.active_connection)


@app.delete("/api/config/connections/{key}")
def delete_connection(key: str, user: str = Depends(require_admin)):
    config = load_config()
    if key not in config.connections:
        raise HTTPException(status_code=404, detail="Connection not found.")
    try:
        config.remove_connection(key)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    save_config(config)
    return {"ok": True}


@app.post("/api/config/connections/{key}/activate")
def activate_connection(key: str, user: str = Depends(require_admin)):
    config = load_config()
    if key not in config.connections:
        raise HTTPException(status_code=404, detail="Connection not found.")
    config.active_connection = key
    save_config(config)
    return {"active_connection": key}


class ConnectionTestRequest(BaseModel):
    key: Optional[str] = None
    # Ad-hoc "Test before you save" fields, used when `key` is omitted -
    # the web equivalent of the desktop Config dialog's Test Connection
    # button working on a not-yet-saved connection.
    name: str = "Test"
    server: str = ""
    port: int = 1433
    database: str = ""
    username: str = ""
    password: str = ""
    timeout_seconds: int = 10


@app.post("/api/config/connections/test")
def test_connection_endpoint(body: ConnectionTestRequest, user: str = Depends(require_admin)):
    config = load_config()
    if body.key:
        if body.key not in config.connections:
            raise HTTPException(status_code=404, detail="Connection not found.")
        conn = config.connections[body.key]
        if body.password:
            # Test a saved connection with a not-yet-saved password
            # override, without mutating the stored one.
            conn = copy.deepcopy(conn)
            conn.set_password(body.password)
    else:
        conn = ConnectionConfig(
            name=body.name, server=body.server, port=body.port, database=body.database,
            username=body.username, timeout_seconds=body.timeout_seconds,
        )
        conn.set_password(body.password)
    ok, message, elapsed_ms = mssql.test_connection(conn)
    return {"connected": ok, "message": message, "elapsed_ms": elapsed_ms}


# ---------------------------------------------------------------------
# Config: AI (Gemini) settings
# ---------------------------------------------------------------------
class AIConfigIn(BaseModel):
    model: str
    api_key: str = ""  # blank = leave the currently-stored key unchanged
    enabled: bool = True


@app.get("/api/config/ai")
def get_ai_config(user: str = Depends(require_login)):
    config = load_config()
    return {
        "model": config.ai.model,
        "enabled": config.ai.enabled,
        "has_key": bool(config.ai.get_api_key()),
    }


@app.post("/api/config/ai")
def set_ai_config(body: AIConfigIn, user: str = Depends(require_admin)):
    config = load_config()
    config.ai.model = body.model.strip() or config.ai.model
    if body.api_key:
        # Saving a NEW key is itself an affirmative "turn this on" - the
        # enabled checkbox reflects the PREVIOUS saved state when the
        # form loads, so requiring it to also be ticked would silently
        # leave AI Assist off the first time someone pastes in a key.
        config.ai.set_api_key(body.api_key)  # AIConfig.set_api_key also flips enabled True
        config.ai.enabled = True
    else:
        config.ai.enabled = body.enabled and bool(config.ai.get_api_key())
    save_config(config)
    return {"model": config.ai.model, "enabled": config.ai.enabled, "has_key": bool(config.ai.get_api_key())}


class AIKeyTestRequest(BaseModel):
    api_key: str = ""  # blank = test the currently-stored key
    model: str = ""    # blank = test the currently-stored model


@app.post("/api/config/ai/test")
def test_ai_key(body: AIKeyTestRequest, user: str = Depends(require_admin)):
    config = load_config()
    api_key = body.api_key or config.ai.get_api_key()
    model = body.model or config.ai.model
    result = ai_assist.test_api_key(api_key, model)
    return {"success": result.success, "text": result.text}


# ---------------------------------------------------------------------
# Saved queries (Tools tab equivalent - distinct from the rolling,
# unnamed Recent-queries menu on the Workspace page)
# ---------------------------------------------------------------------
class SavedQueryIn(BaseModel):
    name: str
    sql: str


@app.get("/api/queries/saved")
def list_saved_queries(user: str = Depends(require_login)):
    config = load_config()
    return {
        "queries": [
            {"name": q.name, "sql": q.sql, "created_at_utc": q.created_at_utc}
            for q in config.saved_queries
        ]
    }


@app.post("/api/queries/saved")
def save_query(body: SavedQueryIn, user: str = Depends(require_editor)):
    if not body.name.strip() or not body.sql.strip():
        raise HTTPException(status_code=400, detail="Both a name and a query are required.")
    config = load_config()
    config.save_query(body.name, body.sql)
    save_config(config)
    return {"ok": True}


@app.delete("/api/queries/saved/{name}")
def delete_saved_query(name: str, user: str = Depends(require_editor)):
    config = load_config()
    config.delete_query(name)
    save_config(config)
    return {"ok": True}


# ---------------------------------------------------------------------
# Schema validation (Tools tab: "Validate Target Schema")
# ---------------------------------------------------------------------
class SchemaValidateRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    schema_: str = Field(default="dbo", alias="schema")
    table: str
    key_columns: list[str] = []


@app.post("/api/schema/validate")
def validate_schema(
    body: SchemaValidateRequest, user: str = Depends(require_login), sid: str = Depends(get_session_id)
):
    state = _load_state_or_400(sid)
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    if not body.table.strip():
        raise HTTPException(status_code=400, detail="Enter a target table first.")
    try:
        table_columns = mssql.get_table_columns(conn, body.schema_ or "dbo", body.table)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    result = schema_check.validate_columns(state.columns, body.key_columns, table_columns)
    return {
        "table_exists": result.table_exists,
        "missing_columns": result.missing_columns,
        "missing_key_columns": result.missing_key_columns,
        "extra_table_columns": result.extra_table_columns,
        "ok": result.ok,
    }


# ---------------------------------------------------------------------
# Snapshots (Tools tab: Snapshot Diff Viewer + the internal-DB export the
# Workspace page's Export menu also reaches on the desktop app)
# ---------------------------------------------------------------------
class SnapshotExportRequest(BaseModel):
    name: str


@app.post("/api/snapshot/export")
def export_snapshot_endpoint(
    body: SnapshotExportRequest, user: str = Depends(require_editor), sid: str = Depends(get_session_id)
):
    state = _load_state_or_400(sid)
    if not body.name.strip():
        raise HTTPException(status_code=400, detail="Enter a name for this snapshot.")
    config = load_config()
    snapshot_table = internal_store.export_snapshot(
        config.internal_db_path, body.name.strip(), state.columns, state.original_rows,
        source_sql=state.sql, source_table=state.source_table or "",
    )
    return {"snapshot_table": snapshot_table}


@app.get("/api/snapshot/list")
def list_snapshots_endpoint(user: str = Depends(require_login)):
    config = load_config()
    snaps = internal_store.list_snapshots(config.internal_db_path)
    return {
        "snapshots": [
            {
                "snapshot_table": s.snapshot_table,
                "display_name": s.display_name,
                "created_at_utc": s.created_at_utc,
                "source_table": s.source_table,
                "row_count": s.row_count,
            }
            for s in snaps
        ]
    }


@app.delete("/api/snapshot/{snapshot_table}")
def delete_snapshot_endpoint(snapshot_table: str, user: str = Depends(require_editor)):
    config = load_config()
    internal_store.delete_snapshot(config.internal_db_path, snapshot_table)
    return {"ok": True}


class SnapshotDiffRequest(BaseModel):
    snapshot_a: str
    snapshot_b: str
    key_columns: list[str] = []


@app.post("/api/snapshot/diff")
def diff_snapshots_endpoint(body: SnapshotDiffRequest, user: str = Depends(require_login)):
    config = load_config()
    cols_a, rows_a = internal_store.load_snapshot(config.internal_db_path, body.snapshot_a)
    cols_b, rows_b = internal_store.load_snapshot(config.internal_db_path, body.snapshot_b)
    if cols_a != cols_b:
        raise HTTPException(
            status_code=400,
            detail="These two snapshots don't have the same columns - pick two snapshots of the same table/query.",
        )
    unknown = [c for c in body.key_columns if c not in cols_a]
    if unknown:
        raise HTTPException(status_code=400, detail=f"Unknown key column(s): {', '.join(unknown)}")
    result = snapshot_diff.diff_snapshots(cols_a, rows_a, rows_b, body.key_columns)

    def _row_out(r):
        return {
            "key": r.key,
            "status": r.status,
            "cell_changes": [
                {"column": c.column, "old_value": c.old_value, "new_value": c.new_value}
                for c in r.cell_changes
            ],
        }

    return {
        "added": [_row_out(r) for r in result.added],
        "removed": [_row_out(r) for r in result.removed],
        "changed": [_row_out(r) for r in result.changed],
        "unchanged_count": result.unchanged_count,
        "key_is_full_row": result.key_is_full_row,
    }


# ---------------------------------------------------------------------
# AI Assist (Gemini) - mirrors the desktop AI Assist page + the Script
# page's AI Pre-Flight Review button. Every route reads the key/model
# from the saved AI config (Settings page) rather than taking a key over
# the wire, so a key never has to round-trip through the browser again
# once it's saved.
# ---------------------------------------------------------------------
def _ai_creds_or_400() -> tuple[str, str]:
    config = load_config()
    api_key = config.ai.get_api_key()
    if not config.ai.enabled or not api_key:
        raise HTTPException(
            status_code=400, detail="AI Assist isn't configured - add a Gemini API key in Settings."
        )
    return api_key, config.ai.model


class AISqlRequest(BaseModel):
    sql: str
    intent: str = "improve this query"


@app.post("/api/ai/suggest")
def ai_suggest(body: AISqlRequest, user: str = Depends(require_editor)):
    api_key, model = _ai_creds_or_400()
    result = ai_assist.suggest_snippet(api_key, model, body.sql, body.intent)
    return {"success": result.success, "text": result.text, "extracted_sql": result.extracted_sql}


@app.post("/api/ai/optimize")
def ai_optimize(body: AISqlRequest, user: str = Depends(require_editor)):
    api_key, model = _ai_creds_or_400()
    result = ai_assist.optimize_query(api_key, model, body.sql)
    return {"success": result.success, "text": result.text, "extracted_sql": result.extracted_sql}


@app.post("/api/ai/explain")
def ai_explain(body: AISqlRequest, user: str = Depends(require_login)):
    api_key, model = _ai_creds_or_400()
    result = ai_assist.explain_query(api_key, model, body.sql)
    return {"success": result.success, "text": result.text, "extracted_sql": result.extracted_sql}


class AINlWhereRequest(BaseModel):
    request: str
    table_context: str = ""


@app.post("/api/ai/nl_where")
def ai_nl_where(
    body: AINlWhereRequest, user: str = Depends(require_editor), sid: str = Depends(get_session_id)
):
    api_key, model = _ai_creds_or_400()
    state = sessions.get(sid)
    result = ai_assist.suggest_where_clause(api_key, model, state.columns, body.request, body.table_context)
    return {"success": result.success, "text": result.text, "extracted_sql": result.extracted_sql}


class AIReviewRequest(BaseModel):
    sql_text: str


@app.post("/api/ai/review")
def ai_review(body: AIReviewRequest, user: str = Depends(require_editor)):
    api_key, model = _ai_creds_or_400()
    result = ai_assist.review_script(api_key, model, body.sql_text)
    return {"success": result.success, "text": result.text}


class DateAnomalyExplainRowRequest(BaseModel):
    """
    Mirrors the row shape date_anomaly_detect_all returns (see that
    route) - the frontend sends back exactly the row object it already
    has from its last /detect-all response rather than the id alone, so
    this route doesn't need its own DB round-trip just to explain a
    finding the caller already fetched.
    """
    id_item_to_bill: str = ""
    account: str = ""
    supply: str = ""
    offered_service: str = ""
    contract_status: str = ""
    anomalous_type: str = ""
    anomalous_type_code: str = ""
    anomalous_type_description: str = ""
    anomalous_status: str = ""
    anomalous_status_description: str = ""
    item_status: str = ""
    needs_status_advance: bool = False
    detection_date: str = ""


@app.post("/api/date-anomaly/detect-all/explain")
def date_anomaly_detect_all_explain(body: DateAnomalyExplainRowRequest, user: str = Depends(require_login)):
    """
    AI-assisted explanation of ONE Detect All row - require_login (not
    require_editor) since this only reads/explains, it never mutates
    anything, same read-vs-write split as /api/ai/explain for the SQL
    Query page. Deliberately single-row: the frontend button is only
    enabled when exactly one checkbox is selected (see app.js), so this
    route doesn't need to defend against a multi-row payload itself.
    """
    api_key, model = _ai_creds_or_400()
    row_context = "\n".join(
        [
            f"ID_ITEM_TO_BILL: {body.id_item_to_bill}",
            f"Account: {body.account or '(none)'}",
            f"Supply (NISS): {body.supply or '(none)'}",
            f"Offered service: {body.offered_service or '(none)'}",
            f"Contract status: {body.contract_status or '(none)'}",
            f"Anomaly type: {body.anomalous_type_description or body.anomalous_type or '(unknown)'}"
            + (f" (code {body.anomalous_type_code})" if body.anomalous_type_code else ""),
            f"Anomaly status: {body.anomalous_status_description or body.anomalous_status or '(unknown)'}",
            f"Item-to-bill status: {body.item_status or '(unknown)'}",
            f"Needs STATUS advance to {date_anomaly.ITEM_STATUS_TO}: "
            f"{'Yes' if body.needs_status_advance else 'No'}",
            f"Detected: {body.detection_date or '(unknown)'}",
        ]
    )
    result = ai_assist.explain_anomaly_finding(api_key, model, row_context)
    return {"success": result.success, "text": result.text}


# ---------------------------------------------------------------------
# Dashboard - stats/histogram/correlation/trend data for the current
# session's query result. The heavy lifting (bucketing, Pearson r) is
# the exact same app.core.stats module the desktop Dashboard uses; this
# just returns the numbers as JSON instead of a matplotlib Figure -
# rendering (canvas-drawn bars/histograms/scatter) is the frontend's job.
# ---------------------------------------------------------------------
@app.get("/api/dashboard/stats")
def dashboard_stats(user: str = Depends(require_login), sid: str = Depends(get_session_id)):
    state = _load_state_or_400(sid)
    column_stats = stats_mod.compute_column_stats(state.columns, state.original_rows)
    summary = stats_mod.summary_counts(column_stats)
    return {
        "row_count": len(state.original_rows),
        "column_count": len(state.columns),
        "source_table": state.source_table,
        "summary": summary,
        # Row-level data-quality signal alongside the per-column ones below
        # - exact duplicate rows (full-value match), not just duplicate
        # keys. Cheap to compute (one extra pass, no new query) so it's
        # always included rather than gated behind its own endpoint.
        "duplicate_row_count": stats_mod.duplicate_row_count(state.original_rows),
        # Plain-language observations synthesized from column_stats itself
        # (likely id columns, constant columns, high-null columns, numeric
        # columns with outliers) - see data_quality_flags' own docstring.
        "quality_flags": stats_mod.data_quality_flags(column_stats),
        "columns": [
            {
                "name": s.name,
                "kind": s.kind,
                "row_count": s.row_count,
                "non_null_count": s.non_null_count,
                "null_count": s.null_count,
                "distinct_count": s.distinct_count,
                "min_value": s.min_value,
                "max_value": s.max_value,
                "mean_value": s.mean_value,
                "sum_value": s.sum_value,
                "stdev_value": s.stdev_value,
                "median_value": s.median_value,
                "p25_value": s.p25_value,
                "p75_value": s.p75_value,
                "outlier_count": s.outlier_count,
                "unique_ratio": s.unique_ratio,
                "top_values": s.top_values,
            }
            for s in column_stats.values()
        ],
    }


class HistogramRequest(BaseModel):
    column: str
    bins: int = 12


@app.post("/api/dashboard/histogram")
def dashboard_histogram(
    body: HistogramRequest, user: str = Depends(require_login), sid: str = Depends(get_session_id)
):
    state = _load_state_or_400(sid)
    if body.column not in state.columns:
        raise HTTPException(status_code=400, detail="Unknown column.")
    col_index = state.columns.index(body.column)
    labels, counts = stats_mod.numeric_bucket_histogram(state.original_rows, col_index, bins=body.bins)
    return {"labels": labels, "counts": counts}


def _is_numeric_value(v) -> bool:
    return isinstance(v, stats_mod.NUMERIC_TYPES) and not isinstance(v, bool)


class CorrelationRequest(BaseModel):
    column_a: str
    column_b: str


@app.post("/api/dashboard/correlation")
def dashboard_correlation(
    body: CorrelationRequest, user: str = Depends(require_login), sid: str = Depends(get_session_id)
):
    state = _load_state_or_400(sid)
    if body.column_a not in state.columns or body.column_b not in state.columns:
        raise HTTPException(status_code=400, detail="Unknown column.")
    idx_a = state.columns.index(body.column_a)
    idx_b = state.columns.index(body.column_b)
    r = stats_mod.pearson_correlation(state.original_rows, idx_a, idx_b)

    points = [
        [float(row[idx_a]), float(row[idx_b])]
        for row in state.original_rows
        if _is_numeric_value(row[idx_a]) and _is_numeric_value(row[idx_b])
    ]
    max_points = 500
    if len(points) > max_points:
        step = len(points) / max_points
        points = [points[int(i * step)] for i in range(max_points)]
    return {"r": r, "points": points}


@app.get("/api/dashboard/trend")
def dashboard_trend(table: str = "", user: str = Depends(require_login)):
    config = load_config()
    snaps = internal_store.list_snapshots(config.internal_db_path)
    if table:
        snaps = [s for s in snaps if s.source_table == table]
    snaps = sorted(snaps, key=lambda s: s.created_at_utc)
    return {
        "points": [
            {"created_at_utc": s.created_at_utc, "row_count": s.row_count, "display_name": s.display_name}
            for s in snaps
        ]
    }


# ---------------------------------------------------------------------
# Overview (home dashboard across every menu) - RJ, 2026-09-23, verbatim:
# "for the whole scriptgen, create a dashboard for all our menu, bulk
# checker, diffdates, bill validator, etc.. i want a good dashboard with
# modern graphs, pie chart... also when the graph or dashboard is clicked
# it will redirect you to the details/menu." NOT the same thing as the
# "Dashboard" page above (that one profiles the CURRENT query result grid,
# via app.core.stats) - this is a separate landing page summarizing every
# OTHER page in the sidebar, each stat/chart segment clickable through to
# that page.
#
# Two different data sources, kept clearly separate:
# 1. LOCAL (this app's own internal SQLite db - script_history,
#    bulk_checker_db - always fast, no tunnel DB round trip): script
#    activity by kind (pie) and a 14-day daily trend (bar).
# 2. LIVE (the tunnel SQL Server DB): one bounded, already-capped query
#    per area, EACH WRAPPED IN ITS OWN try/except - same "one slow/failing
#    area doesn't blank the whole page" defensive pattern Case 4
#    "Unclassified" already uses when it calls multiple other cases' own
#    query builders. A None value (not a 0) means that area's count
#    couldn't be fetched - the frontend renders that card as "-" rather
#    than a misleading zero. Case 4 "Unclassified" itself is deliberately
#    left out here - it internally re-runs Case 1/2/3's own queries a
#    second time (see bill_issuance_case4_detect), so including it too
#    would roughly double this route's own live-query cost for a number
#    that's already implied by the other four cards.
# ---------------------------------------------------------------------
@app.get("/api/overview/stats")
def overview_stats(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()

    entries = script_history.list_history(config.internal_db_path, limit=1000)
    kind_labels = {
        script_history.KIND_UPDATE: "Workspace Update",
        script_history.KIND_ROLLBACK: "Rollback",
        script_history.KIND_DATE_ANOMALY: "DIFF DATES",
        script_history.KIND_BILL_ISSUANCE: "Bill Issuance",
        script_history.KIND_INCORRECT_BILLING_PERIOD: "Incorrect Billing Period",
        script_history.KIND_WRONG_STUCK_HIERARCHY: "Wrong Stuck in Hierarchy",
        script_history.KIND_DUNNING_READING_TYPE: "Dunning - termination reading type",
        script_history.KIND_DOUBLE_ITB: "DOUBLE ITB",
        script_history.KIND_HIGH_SANITARY_REBILLING: "High Sanitary Rebilling",
        script_history.KIND_RELEASE: "Bill Issuance Release",
        script_history.KIND_GENERATED_ROLLBACK: "Rollback (generated)",
    }
    kind_counts: dict[str, int] = {}
    for e in entries:
        label = kind_labels.get(e.kind, e.kind or "Other")
        kind_counts[label] = kind_counts.get(label, 0) + 1

    today = datetime.now(timezone.utc).date()
    day_counts: dict[str, int] = {}
    for e in entries:
        try:
            d = datetime.fromisoformat(e.created_at_utc).date()
        except ValueError:
            continue
        if 0 <= (today - d).days < 14:
            key = d.isoformat()
            day_counts[key] = day_counts.get(key, 0) + 1
    trend = []
    for i in range(13, -1, -1):
        d = today - timedelta(days=i)
        trend.append({"date": d.isoformat(), "count": day_counts.get(d.isoformat(), 0)})

    # Live counts moved to /api/overview/count/{key} (RJ 2026-10-01: "show
    # also case 4 ... and all that we have created") - the browser loads
    # each card's count in parallel instead of this route running ~15
    # detection queries one after another.
    live: dict[str, Optional[int]] = {}

    try:
        bulk_checker_search_count = len(bulk_checker_db.list_search_history(config.internal_db_path))
    except Exception:
        bulk_checker_search_count = None

    return {
        "has_connection": conn is not None,
        "script_kind_counts": kind_counts,
        "script_total": len(entries),
        "script_trend": trend,
        "live": live,
        "bulk_checker_search_count": bulk_checker_search_count,
    }


def _ov_dateanomaly(conn, user):
    return len(mssql.run_query(conn, date_anomaly.build_detect_all_anomalies_query(limit=date_anomaly.DETECT_ALL_DEFAULT_LIMIT)).rows)


def _ov_hierarchy(conn, user):
    return len(mssql.run_query(conn, hierarchy_analysis.build_pending_primaries_query(limit=hierarchy_analysis.HIERARCHY_DEFAULT_LIMIT)).rows)


def _ov_biss1(conn, user):
    # RJ 2026-11-24: "for bill issuance validator, the top cards are not updated, no more to detect but cards
    # are still showing number, case 1". The card counted its own copy of the two queries (default next-period
    # window, no one-row-per-account rule) - now it calls the page's own detect, so it is the page's row count.
    return len(bill_issuance_detect(user=user)["rows"])


# RJ 2026-10-21: "for bill issuance validator, why in the overview there is 600++ but when i
# check detail it is only 9?" - the Overview counted Case 3's raw rows (677) while the Case 3
# page removes accounts already in Case 1 / Case 2 (668 of them) -> 9. Case 2's card had the
# same gap (no Case 1 exclusion). The cards now call the page's own detect functions, so the
# number on the Overview is exactly the number the page shows.
def _ov_biss2(conn, user):
    return bill_issuance_case2_detect(user=user)["accounts_needing_action"]


def _ov_biss3(conn, user):
    return bill_issuance_case3_detect(user=user)["account_count"]


def _ov_pendingbills(conn, user):
    # RJ 2026-12-10: Pending Bills headline = pending accounts with the page's defaults (same cached scan as the page)
    from web import pending_bills
    return pending_bills.headline(conn)


def _run_queries_parallel(conn, sqls: list[str], max_workers: int = 5) -> list:
    """Run independent SELECTs at the same time, one connection per worker
    thread (mssql.run_query only reuses a connection published on its own
    thread). Results come back in the same order as `sqls`; the first
    error is re-raised. Same SQL as running them one by one - only the wait
    changes (slowest query instead of the sum)."""
    from concurrent.futures import ThreadPoolExecutor
    if len(sqls) <= 1:
        return [mssql.run_query(conn, s) for s in sqls]
    with ThreadPoolExecutor(max_workers=min(max_workers, len(sqls))) as pool:
        # RJ 2026-10-21: run each worker in a copy of the request's context, so the
        # "ℹ Query used" capture (_SQL_CAPTURE) also sees queries run in parallel
        # (Bill Issuance cases, Overview counts) - worker threads don't inherit it.
        import contextvars as _cv
        futures = [pool.submit(_cv.copy_context().run, mssql.run_query, conn, s) for s in sqls]
        return [f.result() for f in futures]


# key -> callable(conn, user) returning an int. Cards whose page is driven
# by a user input (Reading Validation NISS, Wrong Billed Consumption's
# chunked period job, Bulk Checker) have no count here.
_OVERVIEW_COUNTERS = {
    "dateanomaly": _ov_dateanomaly,
    "hierarchy": _ov_hierarchy,
    "billissuance_case1": _ov_biss1,
    "billissuance_case15": lambda conn, user: bill_issuance_case15_detect(user=user)["count"],   # RJ 2026-12-28
    "billissuance_case2": _ov_biss2,
    "billissuance_case3": _ov_biss3,
    "billissuance_case4": lambda conn, user: bill_issuance_case4_detect(user=user)["account_count"],
    "incorrectbillingperiod": lambda conn, user: incorrect_billing_period_detect(user=user)["anomaly_count"],
    "tnbcycledisc": lambda conn, user: tnb_cycle_disc_detect(user=user)["count"],
    "wrongstuckhierarchy": lambda conn, user: wrong_stuck_hierarchy_detect(body=None, user=user)["count"],
    "wrongstuckhierarchy_sanitary": lambda conn, user: wrong_stuck_hierarchy_sanitary_detect(user=user)["count"],
    "disconnectiontnb": lambda conn, user: disconnection_tnb_detect(user=user)["count"],
    # RJ 2026-10-21 "make sure all overview aligns with its real application in the menu":
    # every card now returns the same headline number its page shows, from the page's own
    # detect function (DOUBLE ITB: anomalous items, as the page summary leads with; Wrong
    # Bill Case 1: the page's alerts.detect_unusual_sanitary rows, not the raw query).
    "doubleitb": lambda conn, user: double_itb_detect(user=user)["anomalous_item_count"],
    "unusualsanitary": lambda conn, user: unusual_sanitary_detect(user=user)["count"],
    "wrongbill_case2": lambda conn, user: wrong_bill_perc_dist_detect(user=user)["primary_count"],
    "wrongbill_case3": lambda conn, user: wrong_bill_sanitary_zero_detect(body=None, user=user)["count"],
    "wrongbill_case4": lambda conn, user: wrong_bill_first_regularized_detect(body=None, user=user)["count"],
    # RJ 2026-12-06: Sanitary tab 3 (Critical card) - subsidized water, sanitary not subsidized (same account + supply)
    # RJ 2026-12-08: tariff rule - count only (distinct accounts), no latest-bill lookup, so the card stays fast
    "sanitarystatus_subsidy": lambda conn, user: int(mssql.run_query(conn, wrong_bill_subsidy_mismatch.build_count(), timeout_seconds=120).rows[0][0]),
    # RJ 2026-12-06: the other way around - water not subsidized, sanitary subsidized (Critical card)
    "sanitarystatus_subsidyrev": lambda conn, user: int(mssql.run_query(conn, sanitary_subsidy_reverse.build_count(), timeout_seconds=120).rows[0][0]),
    # RJ 2026-12-09: pairs with no credit note on any of their bills yet (= still to fix)
    "sanitarystatus_tnbtwice": lambda conn, user: len({r.get("grp_key") for r in _tnb_twice_rows(conn, [])[0] if r.get("pair_credit") == "none"}),
    "anomstats_billing": lambda conn, user: int(mssql.run_query(conn, anomaly_stats.build_billing_count_query()).rows[0][0]),
    "anomstats_reading": lambda conn, user: int(mssql.run_query(conn, anomaly_stats.build_reading_count_query()).rows[0][0]),
    # RJ 2026-10-21: the Rebilling Monitor's main tab is now "Open rebillings" (every open
    # activity, 2,511 live) - the card showed only the ScriptGen-tagged ones (3).
    "rebillingmonitor": lambda conn, user: rebilling_monitor_open(user=user)["count"],
    # RJ 2026-10-21: cards for the menus added since the Overview was built
    "readingdiscrepancies": lambda conn, user: reading_discrepancies_pending(user=user)["count"],
    # RJ 2026-12-09: Reading Discrepancies case 3 - electricity cycle active / reactive, one Sent to bill + one Anomalous
    "readingdiscrepancies_actreact": lambda conn, user: reading_discrepancies_active_reactive(user=user)["count"],
    # RJ 2026-11-27 (optimize): the card reads the menu's saved last result (cache "prefer", refreshed by its Scan
    # button and the idle background job) - it re-ran the 50k-row campaign query (31 s) on every app open.
    "fixbillingcampaign": lambda conn, user: fix_billing_campaign_detect(FixBillingCampaignRequest(cache="prefer", limit=1), user=user)["main_count"],  # RJ 2026-10-29: = Campaign tab default (successful requests, no cancelled)
    # RJ 2026-10-09: pending service requests with a JIRA comment
    "pendingsr": lambda conn, user: pending_service_request_detect(user=user)["count"],
    # RJ 2026-11-24: Sanitary Status tab 1 - the page's own detect, same number the page leads with
    "sanitarystatus_disccharged": lambda conn, user: sanitary_status_disc_charged_detect(user=user)["count"],
    # RJ 2026-12-06: Sanitary Status tab 2 - headline = sanitary services still on with the water terminated
    "sanitarystatus_waterterm": lambda conn, user: sanitary_status_water_terminated_detect(user=user)["count"],
    # RJ 2026-11-25: TNB Dashboard tab 1 - the page's own detect (TNB bills not debt-transferred)
    "tnbdashboard_nottransferred": lambda conn, user: tnb_dashboard_not_transferred_detect(user=user)["count"],
    # RJ 2026-11-25: TNB Dashboard tab 2 - headline = RCCS whose only contracts on that service are Cancelled
    "tnbdashboard_cancelled": lambda conn, user: tnb_dashboard_cancelled_contract_detect(user=user)["only_cancelled_count"],
    # RJ 2026-11-26: TNB Dashboard case 2 - bills transferred to an account that is not the selected destination
    "tnbdashboard_wrongdest": lambda conn, user: tnb_dashboard_wrong_destination_detect(user=user)["count"],
    # RJ 2026-12-09: TNB Case 8 - accounts whose contracts of a service are all cancelled (headline = accounts)
    "tnbdashboard_onlycancelled": lambda conn, user: tnb_dashboard_only_cancelled_detect(user=user)["account_count"],
    "rebillingmonitor_offlineerr": lambda conn, user: rebilling_offline_error_detect(user=user)["complete"],   # RJ 2026-11-26
    "rebillingmonitor_lacksdata": lambda conn, user: rebilling_lacks_data_detect(user=user)["count"],   # RJ 2026-11-26
    "hierarchy_coupleddist": lambda conn, user: hierarchy_coupled_distribution_detect(user=user)["count"],   # RJ 2026-12-01
    # RJ 2026-12-06: Dunning - the page's headline = disconnection work orders still open, last 7 days
    "dunning_open": lambda conn, user: dunning_detect(user=user)["totals"]["open"],
    # RJ 2026-12-21: Known technical anomaly SANWATUSG (water vs sanitary consumption) still pending
    "known_sanwatusg": lambda conn, user: known_sanwatusg_detect(user=user)["count"],
    "known_waternotbi": lambda conn, user: known_waternotbi_detect(user=user)["count"],   # RJ 2026-12-21
    "known_waterpending": lambda conn, user: known_waterpending_count(user=user)["count"],   # RJ 2026-12-28
    "known_errtariff": lambda conn, user: known_errtariff_count(user=user)["count"],   # RJ 2026-12-21
    # RJ 2026-12-20: Dunning Termination tab - termination work orders still open, last 7 days
    "dunning_term_open": lambda conn, user: dunning_detect(DunningRequest(kind="termination"), user=user)["totals"]["open"],
    "pendingbills": _ov_pendingbills,   # RJ 2026-12-10 Pending Bills
    # RJ 2026-11-04: Billing Statistics headline = distinct accounts with an INVOICED (ESTFAC0005,
    # page default status) Service bill in the current billing period. Not an anomaly - kept out
    # of the daily digest.
    # RJ 2026-11-08: Case 5 headline = held (5002NOTEMP) accounts
    "billissuance_case5": lambda conn, user: bill_issuance_case5_detect(user=user)["account_count"],
    # RJ 2026-11-09: SR Quick FIX headline = system-wide candidate readings (sent to bill,
    # VALUE < PREV_VALUE, not a rollover) - the page's "All candidates" scan.
    "srquickfix_incbp": lambda conn, user: sr_inc_bp_detect(None, user=user)["account_count"],  # RJ 2026-11-12: accounts with an unresolved SR
    "billingstats": lambda conn, user: sum(int(str(r.get("accounts") or 0).replace(",", "") or 0)
                                           for r in billing_stats_detect(BillingStatsRequest(), user=user)["rows"]
                                           if "ESTFAC0005" in str(r.get("statuses") or "").split("|")),
}

# RJ 2026-10-09: daily digest e-mail = the same counters, readable labels.
_DIGEST_LABELS = {
    "dateanomaly": "DIFF DATES anomalies", "hierarchy": "Hierarchy - pending primaries",
    "billissuance_case1": "Bill Issuance Case 1", "billissuance_case2": "Bill Issuance Case 2",
    "billissuance_case3": "Bill Issuance Case 3", "billissuance_case4": "Bill Issuance Case 4 (unclassified)",
    "billissuance_case5": "Bill Issuance Case 5 (Temp Stop PCAL)",
    "billissuance_case15": "Bill Issuance Case 1.5 (previous period held)",   # RJ 2026-12-28
    "incorrectbillingperiod": "Incorrect Billing Period", "tnbcycledisc": "TNB Dashboard - Cycle vs Disconnection",
    "wrongstuckhierarchy": "Wrong Stuck in Hierarchy ITB", "wrongstuckhierarchy_sanitary": "Wrong Stuck - Sanitary vs Water",
    "disconnectiontnb": "TNB Dashboard - TNB disconnections", "doubleitb": "DOUBLE ITB (needs rebilling)",
    "unusualsanitary": "Wrong Bill Case 1 - High Sanitary", "wrongbill_case2": "Wrong Bill Case 2",
    "wrongbill_case3": "Wrong Bill Case 3", "wrongbill_case4": "Wrong Bill Case 4",
    "sanitarystatus_subsidy": "CRITICAL Sanitary - subsidized water, sanitary not subsidized",   # RJ 2026-12-06
    "sanitarystatus_subsidyrev": "CRITICAL Sanitary - water not subsidized, sanitary subsidized",   # RJ 2026-12-06
    "sanitarystatus_tnbtwice": "TNB Dashboard - Sanitary billed twice (not credited)",   # RJ 2026-12-09
    "rebillingmonitor": "Open rebilling activities",
    "readingdiscrepancies": "Readings pending validation > 3 days",
    "readingdiscrepancies_actreact": "Electricity cycle active / reactive - one Sent to bill, one Anomalous",   # RJ 2026-12-09
    "fixbillingcampaign": "FIX BILLING CAMPAIGN 2026 successful requests",   # RJ 2026-10-29
    "pendingsr": "Pending Service Requests (JIRA)",
    "sanitarystatus_disccharged": "Sanitary - disconnected premise still on Sanitary Charges",   # RJ 2026-11-24
    "sanitarystatus_waterterm": "Sanitary active / pending termination - water terminated (same account + supply)",   # RJ 2026-12-06
    "tnbdashboard_nottransferred": "TNB billed - debt not transferred to the destination account",   # RJ 2026-11-25
    "tnbdashboard_cancelled": "TNB RCCS on a cancelled contract only",   # RJ 2026-11-25
    "tnbdashboard_wrongdest": "TNB debt transferred to the wrong account",   # RJ 2026-11-26
    "tnbdashboard_onlycancelled": "TNB Dashboard - accounts with only cancelled contracts",   # RJ 2026-12-09
    "rebillingmonitor_offlineerr": "Rebilling complete - End Massive Rebilling action still pending",   # RJ 2026-11-26
    "rebillingmonitor_lacksdata": "Disputed bills - rebilling anomaly Lacks Data (bill date)",   # RJ 2026-11-26
    "hierarchy_coupleddist": "Distribution readings on a Main coupled MP (main on 1130)",   # RJ 2026-12-01
    "dunning_open": "Dunning - disconnection work orders still open (last 7 days)",   # RJ 2026-12-06
    "known_sanwatusg": "Known anomaly - water vs sanitary consumption mismatch (SANWATUSG) pending",   # RJ 2026-12-21
    "known_waternotbi": "Known anomaly - SANITARY - H2O notbilled (WATERNOTBI), fix with script",   # RJ 2026-12-21
    "known_waterpending": "Known anomaly - WATERNOTBI, work needed first",   # RJ 2026-12-28
    "known_errtariff": "Known anomaly - incorrect tariff (ERRTARIFF) pending",   # RJ 2026-12-21
    "dunning_term_open": "Dunning - termination work orders still open (last 7 days)",   # RJ 2026-12-20
    "pendingbills": "Pending Bills - Water / Electricity services with no bill (January .. last month)",   # RJ 2026-12-10 Round 2
    "srquickfix_incbp": "SR Incorrect Billing Period - readings lower than previous",  # RJ 2026-11-09
}
alerts.register_digest_counters({k: (_DIGEST_LABELS.get(k, k), fn) for k, fn in _OVERVIEW_COUNTERS.items()
                                 if not k.startswith("anomstats") and k != "billingstats"})


# RJ 2026-12-20: dashboards that can be e-mailed as Excel (Settings > Reports, web/reports.py). Same detect functions
# the Overview cards use, called with the same defaults, but the whole response is kept: its "rows" become the Excel.
# key -> (label, page that gets the "E-mail this dashboard" link, fn(user) -> response)
from web import reports as _reports
_reports.register_sources({
    "fixbillingcampaign": ("FIX BILLING CAMPAIGN 2026 - successful requests", "fixbillingcampaign",
                           lambda u: fix_billing_campaign_detect(FixBillingCampaignRequest(cache="prefer"), user=u)),
    "fixbillingplanned": ("FIX BILLING - subsidized, planned billing", "fixbillingcampaign",
                          lambda u: fix_billing_campaign_subsidy_planned(SubsidyPlannedRequest(cache="prefer"), user=u)),
    "hierarchy_coupleddist": ("Hierarchy - coupled distribution readings", "hierarchy",
                         lambda u: hierarchy_coupled_distribution_detect(user=u)),
    "billissuance_case1": ("Bill Issuance - Case 1", "billissuance", lambda u: bill_issuance_detect(user=u)),
    "billissuance_case15": ("Bill Issuance - Case 1.5 (previous period held)", "billissuance", lambda u: bill_issuance_case15_detect(user=u)),
    "billissuance_case5": ("Bill Issuance - Case 5 (Temp Stop PCAL)", "billissuance", lambda u: bill_issuance_case5_detect(user=u)),
    "unusualsanitary": ("Wrong Bill Case 1 - High Sanitary", "wrongbill", lambda u: unusual_sanitary_detect(user=u)),
    "wrongbill_case3": ("Wrong Bill Case 3", "wrongbill", lambda u: wrong_bill_sanitary_zero_detect(body=None, user=u)),
    "doubleitb": ("DOUBLE ITB", "doubleitb", lambda u: double_itb_detect(user=u)),
    "wrongstuckhierarchy": ("Wrong Stuck in Hierarchy ITB", "wrongstuckhierarchy", lambda u: wrong_stuck_hierarchy_detect(body=None, user=u)),
    "wrongstuckhierarchy_sanitary": ("Wrong Stuck - Sanitary vs Water", "wrongstuckhierarchy", lambda u: wrong_stuck_hierarchy_sanitary_detect(user=u)),
    "tnbcycledisc": ("TNB Dashboard - Cycle vs Disconnection", "tnbdashboard", lambda u: tnb_cycle_disc_detect(user=u)),
    "disconnectiontnb": ("TNB Dashboard - TNB disconnections", "tnbdashboard", lambda u: disconnection_tnb_detect(user=u)),
    "tnbdashboard_nottransferred": ("TNB billed - debt not transferred", "tnbdashboard", lambda u: tnb_dashboard_not_transferred_detect(user=u)),
    "tnbdashboard_cancelled": ("TNB RCCS on a cancelled contract only", "tnbdashboard", lambda u: tnb_dashboard_cancelled_contract_detect(user=u)),
    "tnbdashboard_wrongdest": ("TNB debt transferred to the wrong account", "tnbdashboard", lambda u: tnb_dashboard_wrong_destination_detect(user=u)),
    "tnbdashboard_onlycancelled": ("TNB - accounts with only cancelled contracts", "tnbdashboard", lambda u: tnb_dashboard_only_cancelled_detect(user=u)),
    "sanitarystatus_disccharged": ("Sanitary - disconnected premise still charged", "sanitarystatus", lambda u: sanitary_status_disc_charged_detect(user=u)),
    "sanitarystatus_waterterm": ("Sanitary on - water terminated", "sanitarystatus", lambda u: sanitary_status_water_terminated_detect(user=u)),
    "rebillingmonitor": ("Open rebilling activities", "rebillingmonitor", lambda u: rebilling_monitor_open(user=u)),
    "rebillingmonitor_offlineerr": ("Rebilling complete - End Massive Rebilling pending", "rebillingmonitor", lambda u: rebilling_offline_error_detect(user=u)),
    "rebillingmonitor_lacksdata": ("Disputed bills - rebilling anomaly Lacks Data", "rebillingmonitor", lambda u: rebilling_lacks_data_detect(user=u)),
    "readingdiscrepancies": ("Readings pending validation > 3 days", "readingdiscrepancies", lambda u: reading_discrepancies_pending(user=u)),
    "readingdiscrepancies_actreact": ("Electricity cycle active / reactive", "readingdiscrepancies", lambda u: reading_discrepancies_active_reactive(user=u)),
    "pendingsr": ("Pending Service Requests (JIRA)", "srquickfix", lambda u: pending_service_request_detect(user=u)),
    "dunning_open": ("Dunning - disconnection work orders", "dunning", lambda u: dunning_detect(user=u)),
    "known_sanwatusg": ("Known anomaly - water vs sanitary consumption mismatch", "anomalystats", lambda u: known_sanwatusg_detect(user=u)),
    "known_waternotbi": ("Known anomaly - SANITARY - H2O notbilled (WATERNOTBI)", "anomalystats", lambda u: known_waternotbi_detect(user=u)),
    "known_waterpending": ("Known anomaly - WATERNOTBI, work needed first", "anomalystats", lambda u: known_waterpending_detect(user=u)),
    "known_errtariff": ("Known anomaly - incorrect tariff (ERRTARIFF)", "anomalystats", lambda u: known_errtariff_detect(user=u)),
    "dunning_termination": ("Dunning - termination work orders", "dunning", lambda u: dunning_detect(DunningRequest(kind="termination"), user=u)),
    "srquickfix_incbp": ("SR Incorrect Billing Period", "srquickfix", lambda u: sr_inc_bp_detect(None, user=u)),
    "billingstats": ("Billing Statistics", "billingstats", lambda u: billing_stats_detect(BillingStatsRequest(), user=u)),
})


# RJ 2026-11-27 ("optimize all" -> page load & app speed): every app open / reload ran ~25 full detect scans for the
# Overview cards (Wrong Bill case 3 alone 10.5 s). Counts are now cached per connection + card for
# _OVERVIEW_TTL_S; concurrent requests for the same card wait for the one scan in flight instead of starting
# another. ?fresh=1 (the Overview's Refresh button) forces a new scan. Errors are never cached.
import threading as _ov_threading
_OVERVIEW_TTL_S = 600
_overview_cache: dict = {}            # (conn name, key) -> (ts, payload)
_overview_locks: dict = {}
_overview_locks_guard = _ov_threading.Lock()


def _overview_lock(k):
    with _overview_locks_guard:
        return _overview_locks.setdefault(k, _ov_threading.Lock())


@app.get("/api/overview/count/{key}")
def overview_count(key: str, fresh: int = 0, user: str = Depends(require_login)):
    fn = _OVERVIEW_COUNTERS.get(key)
    if fn is None:
        raise HTTPException(status_code=404, detail=f"Unknown overview card '{key}'.")
    conn = load_config().get_active_connection()
    if not conn:
        return {"key": key, "count": None, "error": "No connection configured."}
    ck = (getattr(conn, "name", "") or str(id(conn)), key)
    with _overview_lock(ck):
        hit = _overview_cache.get(ck)
        if hit and not fresh and time.time() - hit[0] < _OVERVIEW_TTL_S:
            return {**hit[1], "cached": True, "age_s": int(time.time() - hit[0])}
        t0 = time.time()
        try:
            count = fn(conn, user)
        except HTTPException as exc:
            return {"key": key, "count": None, "error": str(exc.detail)}
        except Exception as exc:  # noqa: BLE001 - a failing card must not break the page
            return {"key": key, "count": None, "error": str(exc)}
        payload = {"key": key, "count": count, "elapsed_ms": int((time.time() - t0) * 1000)}
        _overview_cache[ck] = (time.time(), payload)
        return {**payload, "cached": False, "age_s": 0}


# ---------------------------------------------------------------------
# Date Anomaly ("Diff Date System" correction workflow) - web port of the
# desktop app's Date Anomaly tab. State lives server-side per session
# (date_anomaly_sessions, same trade-off as QueryState above) rather than
# round-tripping through the browser, since app.core.date_anomaly needs
# real Python-typed id_reading/item/xml values and full XML text to
# build correct SQL literals - see session_store.py's DateAnomalyState.
# ---------------------------------------------------------------------
def _da_col(row: dict, name: str):
    """Case-insensitive dict lookup - mirrors the identical helper in
    app/ui/main_window.py (desktop version of this same page)."""
    for k, v in row.items():
        if k.lower() == name.lower():
            return v
    return None


class DateAnomalyDetectRequest(BaseModel):
    niss: str
    threshold: int = 0


@app.post("/api/date-anomaly/detect")
def date_anomaly_detect(
    body: DateAnomalyDetectRequest, user: str = Depends(require_login), sid: str = Depends(get_session_id)
):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    niss = body.niss.strip()
    if not niss:
        raise HTTPException(status_code=400, detail="NISS is required.")

    try:
        detect_result, correct_result = _run_queries_parallel(conn, [
            date_anomaly.build_detect_query(niss, body.threshold),
            date_anomaly.build_correct_date_query(niss, body.threshold),
        ])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = [dict(zip(detect_result.columns, r)) for r in detect_result.rows]
    # Analyst request: flag when this NISS's anomalous readings span more
    # than one billing period - computed straight from the rows already
    # fetched above (r.* already carries ID_BILLING_PERIOD), no extra
    # query needed. The frontend colors the whole table orange for this.
    billing_period_count = len({_da_col(r, "ID_BILLING_PERIOD") for r in rows})

    correct_date = None
    correct_date_reading = None
    if correct_result.rows:
        crow = dict(zip(correct_result.columns, correct_result.rows[0]))
        correct_date = _da_col(crow, "READING_DATE")
        correct_date_reading = _da_col(crow, "ID_READING")

    # Best-effort account/offered-service/contract-status lookup for this
    # NISS - purely to enrich the "Analyze with AI" context below (see
    # date_anomaly.build_niss_account_query's docstring). Never blocks
    # Detect: an analyst without a resolving contracted-service row should
    # still see their anomalous readings, just with account left None.
    account = None
    offered_service = None
    contract_status = None
    try:
        account_result = mssql.run_query(conn, date_anomaly.build_niss_account_query(niss))
        if account_result.rows:
            arow = dict(zip(account_result.columns, account_result.rows[0]))
            account = _da_col(arow, "ACCOUNT")
            offered_service = _da_col(arow, "OFFERED_SERVICE")
            contract_status = _da_col(arow, "CONTRACT_STATUS")
    except mssql.ConnectionError_:
        pass

    explanation = date_anomaly.build_case_explanation(
        niss=niss, threshold=body.threshold, anomaly_count=len(rows),
        correct_date=correct_date, correct_date_source_reading=correct_date_reading,
    )

    # Record this analysis pass to history now - Detect is the earliest
    # point "this NISS was analyzed" is true, regardless of whether the
    # analyst goes on to Resolve/Generate. Non-blocking: same stance as
    # every other Script History write in this app.
    history_id = None
    try:
        history_id = date_anomaly_history.record_analysis(
            load_config().internal_db_path,
            username=user, niss=niss, threshold=body.threshold, anomaly_count=len(rows),
            correct_date=correct_date, correct_date_reading=correct_date_reading,
            explanation=explanation, source=date_anomaly_history.SOURCE_WEB,
        )
    except Exception:
        pass

    date_anomaly_sessions.set(
        sid,
        DateAnomalyState(
            niss=niss, threshold=body.threshold, anomaly_rows=rows,
            correct_date=correct_date, correct_date_reading=correct_date_reading,
            history_id=history_id,
            account=account, offered_service=offered_service, contract_status=contract_status,
        ),
    )

    return {
        "rows": [
            {
                "id_reading": diff_engine.cell_display(_da_col(r, "ID_READING")),
                "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
                "reading_date": diff_engine.cell_display(_da_col(r, "READING_DATE")),
                "read_status": diff_engine.cell_display(_da_col(r, "READ_STATUS")),
                # RJ, 2026-09-13: "if not all cycle, i need to know if it
                # contains removal or not" - the actual reading type name
                # (e.g. "Removal", "Reconnection") straight from
                # GCGT_RE_READING_TYPE, not a guess. Falls back to the raw
                # TIPTL code if this reading's type isn't in that lookup.
                "reading_type": diff_engine.cell_display(_da_col(r, "READING_TYPE")),
                "reading_type_desc": diff_engine.cell_display(_da_col(r, "READING_TYPE_DESC"))
                if _da_col(r, "READING_TYPE_DESC") is not None else None,
                "is_cycle_reading": bool(_da_col(r, "IS_CYCLE_READING")),
            }
            for r in rows
        ],
        "correct_date": diff_engine.cell_display(correct_date) if correct_date is not None else None,
        "correct_date_reading": diff_engine.cell_display(correct_date_reading)
        if correct_date_reading is not None else None,
        "account": account,
        "offered_service": diff_engine.cell_display(offered_service) if offered_service is not None else None,
        "contract_status": diff_engine.cell_display(contract_status) if contract_status is not None else None,
        "billing_period_count": billing_period_count,
        "explanation": explanation,
    }


@app.post("/api/date-anomaly/resolve")
def date_anomaly_resolve(user: str = Depends(require_login), sid: str = Depends(get_session_id)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    da_state = date_anomaly_sessions.get(sid)
    if not da_state.anomaly_rows:
        raise HTTPException(status_code=400, detail="Run Detect first.")

    id_readings = [_da_col(r, "ID_READING") for r in da_state.anomaly_rows]
    try:
        # ID_READING -> list[ID_ITEM_TO_BILL]: GCCOM_READINGS_ITEMSTOBILL can
        # have more than one row per reading, so this must accumulate, not
        # overwrite - a plain dict[reading]=item silently dropped every item
        # past the first one for a given reading (the bug behind a NISS
        # coming back with fewer items-to-bill than expected).
        item_map: dict = {}
        item_sql = date_anomaly.build_item_to_bill_query(id_readings)
        if item_sql:
            item_result = mssql.run_query(conn, item_sql)
            for r in item_result.rows:
                row = dict(zip(item_result.columns, r))
                reading_id = _da_col(row, "ID_READING")
                item_id = _da_col(row, "ID_ITEM_TO_BILL")
                if item_id is None:
                    continue
                item_map.setdefault(reading_id, [])
                if item_id not in item_map[reading_id]:
                    item_map[reading_id].append(item_id)

        item_ids = sorted({v for ids in item_map.values() for v in ids}, key=str)
        # RJ, 2026-09-13: "you are updating using id_item_to_bill, you
        # need to get first the id_xml from gccom_item_to_bill and
        # update with that id" - GCCOM_ITEMS_TO_BILL.ID_XML is the real
        # FK, confirmed wrong to assume it equals ID_ITEM_TO_BILL (see
        # date_anomaly module docstring). Must look this up FIRST.
        item_to_xml_map: dict = {}
        item_xml_id_sql = date_anomaly.build_item_xml_id_query(item_ids)
        if item_xml_id_sql:
            item_xml_id_result = mssql.run_query(conn, item_xml_id_sql)
            for r in item_xml_id_result.rows:
                row = dict(zip(item_xml_id_result.columns, r))
                id_xml_val = _da_col(row, "ID_XML")
                if id_xml_val is not None:
                    item_to_xml_map[_da_col(row, "ID_ITEM_TO_BILL")] = id_xml_val

        xml_rows: dict = {}
        real_id_xmls = sorted({v for v in item_to_xml_map.values()}, key=str)
        xml_sql = date_anomaly.build_xml_lookup_query(real_id_xmls)
        if xml_sql:
            xml_result = mssql.run_query(conn, xml_sql)
            for r in xml_result.rows:
                row = dict(zip(xml_result.columns, r))
                xml_rows[_da_col(row, "ID_XML")] = _da_col(row, date_anomaly.XML_TO_BILL_COLUMN)

        # Part 5 candidates - item-to-bill ids with an OPEN anomaly
        # (ESTAN00009/ESTAN00001) to cancel. build_anomalous_query already
        # filters to open statuses, so every distinct ID_ITEM_TO_BILL that
        # comes back is one that needs a Part 5 statement.
        anomalous_item_ids: list = []
        anomalous_sql = date_anomaly.build_anomalous_query(item_ids)
        if anomalous_sql:
            anomalous_result = mssql.run_query(conn, anomalous_sql)
            seen_anomalous: set = set()
            for r in anomalous_result.rows:
                row = dict(zip(anomalous_result.columns, r))
                aid = _da_col(row, "ID_ITEM_TO_BILL")
                if aid is not None and aid not in seen_anomalous:
                    seen_anomalous.add(aid)
                    anomalous_item_ids.append(aid)

        # Part 3 candidates - item-to-bill ids still at STTOBILL00, to
        # advance to STTOBILL01. build_item_status_query already filters
        # to that status, so every distinct ID_ITEM_TO_BILL that comes
        # back is one that needs a Part 3 statement.
        item_status_ids: list = []
        item_status_sql = date_anomaly.build_item_status_query(item_ids)
        if item_status_sql:
            item_status_result = mssql.run_query(conn, item_status_sql)
            seen_item_status: set = set()
            for r in item_status_result.rows:
                row = dict(zip(item_status_result.columns, r))
                sid_val = _da_col(row, "ID_ITEM_TO_BILL")
                if sid_val is not None and sid_val not in seen_item_status:
                    seen_item_status.add(sid_val)
                    item_status_ids.append(sid_val)

        reading_cols = mssql.get_table_columns(conn, date_anomaly.READING_SCHEMA, date_anomaly.READING_TABLE)
        item_cols = mssql.get_table_columns(conn, date_anomaly.ADMIN_SCHEMA, date_anomaly.ITEMS_TO_BILL_TABLE)
        reading_has_audit = "update_program" in {c.lower() for c in reading_cols}
        item_has_audit = "update_program" in {c.lower() for c in item_cols}
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    da_state.item_to_bill_map = item_map
    da_state.xml_rows = xml_rows
    da_state.item_to_xml_map = item_to_xml_map
    da_state.anomalous_item_ids = anomalous_item_ids
    da_state.item_status_ids = item_status_ids
    da_state.reading_has_audit = reading_has_audit
    da_state.item_has_audit = item_has_audit
    date_anomaly_sessions.set(sid, da_state)

    linked = sum(1 for ids in item_map.values() if ids)
    total_items = sum(len(ids) for ids in item_map.values())
    distinct_items = len({v for ids in item_map.values() for v in ids})
    explanation = date_anomaly.build_case_explanation(
        niss=da_state.niss, threshold=da_state.threshold, anomaly_count=len(da_state.anomaly_rows),
        correct_date=da_state.correct_date, correct_date_source_reading=da_state.correct_date_reading,
        item_count=distinct_items, xml_count=len(xml_rows),
        item_status_count=len(item_status_ids), anomalous_count=len(anomalous_item_ids),
    )

    if da_state.history_id is not None:
        try:
            date_anomaly_history.update_analysis(
                load_config().internal_db_path, da_state.history_id,
                item_count=distinct_items, xml_count=len(xml_rows),
                item_status_count=len(item_status_ids), anomalous_count=len(anomalous_item_ids),
                explanation=explanation,
            )
        except Exception:
            pass

    return {
        "linked": linked,
        "total_readings": len(da_state.anomaly_rows),
        "distinct_items": distinct_items,
        "total_items": total_items,
        "xml_count": len(xml_rows),
        "anomalous_count": len(anomalous_item_ids),
        "item_status_count": len(item_status_ids),
        "explanation": explanation,
    }


class DateAnomalyGenerateRequest(BaseModel):
    program: str = script_generator.DEFAULT_AUDIT_PROGRAM
    clean: bool = False
    # Analyst request: when this NISS's anomalous readings span more than
    # one billing period, scope the generated script to just the earliest
    # one - see date_anomaly.lowest_billing_period_rows(). No-op (every
    # reading included as before) when there's only one billing period to
    # begin with.
    lowest_billing_period_only: bool = False


@app.post("/api/date-anomaly/generate")
def date_anomaly_generate(
    body: DateAnomalyGenerateRequest, user: str = Depends(require_editor), sid: str = Depends(get_session_id)
):
    da_state = date_anomaly_sessions.get(sid)
    if not da_state.anomaly_rows or da_state.correct_date is None:
        raise HTTPException(status_code=400, detail="Run Detect (and Resolve Bill Links) first.")
    program = body.program.strip()
    if not program:
        raise HTTPException(status_code=400, detail="Jira / Program # is required.")

    # Analyst request - see date_anomaly.lowest_billing_period_rows' own
    # docstring. Computed from the FULL (unfiltered) anomaly_rows first so
    # billing_period_count below always reflects the true total, then
    # scoped_rows narrows what id_readings/orphan_usage_ids are actually
    # derived from when the option is checked. No-op when there's only one
    # billing period to begin with.
    scoped_rows = (
        date_anomaly.lowest_billing_period_rows(da_state.anomaly_rows)
        if body.lowest_billing_period_only else da_state.anomaly_rows
    )
    id_readings = [_da_col(r, "ID_READING") for r in scoped_rows]
    # Part 6 candidates - non-cycle readings (READING_TYPE TIPTL00011) among
    # the already-fetched anomaly rows (all READ_STATUS 6000STSRED already,
    # by build_detect_query's own WHERE clause - see
    # date_anomaly.READING_TYPE_ORPHAN_USAGE for the analyst's rule). No
    # extra query needed - READING_TYPE/READ_STATUS are already columns on
    # every row from Detect. Derived from scoped_rows, same as id_readings
    # above, so a lowest-billing-period-only script never resets an orphan
    # reading that belongs to an excluded, later billing period.
    orphan_usage_ids = [
        _da_col(r, "ID_READING") for r in scoped_rows
        if _da_col(r, "READING_TYPE") == date_anomaly.READING_TYPE_ORPHAN_USAGE
        and _da_col(r, "READ_STATUS") == date_anomaly.READ_STATUS_ANOMALY
    ]
    billing_period_count = len({_da_col(r, "ID_BILLING_PERIOD") for r in da_state.anomaly_rows})
    result = date_anomaly.build_correction_script(
        niss=da_state.niss,
        threshold=da_state.threshold,
        correct_date=da_state.correct_date,
        correct_date_source_reading=da_state.correct_date_reading,
        anomaly_id_readings=id_readings,
        item_to_bill_map=da_state.item_to_bill_map,
        xml_rows=da_state.xml_rows,
        item_to_xml_map=da_state.item_to_xml_map,
        anomalous_item_ids=da_state.anomalous_item_ids,
        item_status_ids=da_state.item_status_ids,
        orphan_usage_id_readings=orphan_usage_ids,
        billing_period_count=billing_period_count,
        scoped_to_lowest_period=body.lowest_billing_period_only,
        reading_has_audit_cols=da_state.reading_has_audit,
        item_has_audit_cols=da_state.item_has_audit,
        program=program,
        clean=body.clean,
    )

    try:
        script_history.record_script(
            load_config().internal_db_path,
            username=user,
            kind=script_history.KIND_DATE_ANOMALY,
            schema_name="",
            table_name=f"NISS {da_state.niss}",
            program=program,
            statement_count=result.statement_count,
            warning_count=result.warning_count,
            sql_text=result.sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        # Same stance as everywhere else - history is a record of the
        # event, never a precondition for seeing the script.
        pass

    if da_state.history_id is not None:
        try:
            date_anomaly_history.update_analysis(
                load_config().internal_db_path, da_state.history_id,
                item_count=result.item_count, xml_count=result.xml_count,
                item_status_count=result.item_status_count, anomalous_count=result.anomalous_count,
                generated=True, explanation=result.explanation,
            )
        except Exception:
            pass

    return {
        "sql_text": result.sql_text,
        "reading_count": result.reading_count,
        "item_count": result.item_count,
        "xml_count": result.xml_count,
        "anomalous_count": result.anomalous_count,
        "item_status_count": result.item_status_count,
        "orphan_reading_count": result.orphan_reading_count,
        "billing_period_count": result.billing_period_count,
        "scoped_to_lowest_period": result.scoped_to_lowest_period,
        "explanation": result.explanation,
        "warnings": result.warnings,
    }


@app.post("/api/date-anomaly/explain-ai")
def date_anomaly_explain_ai(user: str = Depends(require_login), sid: str = Depends(get_session_id)):
    """
    "Analyze with AI" for the Single NISS tab - a Gemini second opinion on
    top of the deterministic date_anomaly.build_case_explanation already
    shown automatically after Detect/Resolve (see those routes above).
    Pulls entirely from server-side session state (DateAnomalyState), same
    as generate - no request body needed since the analyst already ran
    Detect (and optionally Resolve) on this NISS before clicking this.
    """
    api_key, model = _ai_creds_or_400()
    da_state = date_anomaly_sessions.get(sid)
    if not da_state.anomaly_rows and da_state.niss == "":
        raise HTTPException(status_code=400, detail="Run Detect first.")

    distinct_items = len({v for ids in da_state.item_to_bill_map.values() for v in ids})
    billing_period_count = len({_da_col(r, "ID_BILLING_PERIOD") for r in da_state.anomaly_rows})
    orphan_count = sum(
        1 for r in da_state.anomaly_rows
        if _da_col(r, "READING_TYPE") == date_anomaly.READING_TYPE_ORPHAN_USAGE
        and _da_col(r, "READ_STATUS") == date_anomaly.READ_STATUS_ANOMALY
    )
    # Per-reading detail (billing period + reading date), not just a count -
    # the AI had nothing but aggregate numbers before, which made for a
    # generic, not-very-useful "second opinion". Capped so a NISS with an
    # unusually large anomaly count doesn't blow up the prompt.
    _MAX_READING_DETAIL_ROWS = 25
    reading_detail_lines = [
        f"  - ID_READING {_da_col(r, 'ID_READING')}: billing period {_da_col(r, 'ID_BILLING_PERIOD')}, "
        f"reading date {diff_engine.cell_display(_da_col(r, 'READING_DATE'))}, "
        f"reading type {_da_col(r, 'READING_TYPE')}"
        for r in da_state.anomaly_rows[:_MAX_READING_DETAIL_ROWS]
    ]
    if len(da_state.anomaly_rows) > _MAX_READING_DETAIL_ROWS:
        reading_detail_lines.append(f"  - ... and {len(da_state.anomaly_rows) - _MAX_READING_DETAIL_ROWS} more")

    case_context = "\n".join(
        [
            f"NISS: {da_state.niss}",
            f"Account: {da_state.account or '(none found)'}",
            f"Offered service: {da_state.offered_service if da_state.offered_service is not None else '(unknown)'}",
            f"Contract status: {da_state.contract_status if da_state.contract_status is not None else '(unknown)'}",
            f"Billing period floor: {da_state.threshold}",
            f"Anomalous readings found: {len(da_state.anomaly_rows)}",
            f"Distinct billing periods among them: {billing_period_count}"
            + (" (spans more than one billing period - worth flagging)" if billing_period_count > 1 else ""),
            "Anomalous reading detail:",
            *(reading_detail_lines or ["  (none)"]),
            f"Correct date found: "
            f"{diff_engine.cell_display(da_state.correct_date) if da_state.correct_date is not None else '(none found)'}"
            + (f" (from ID_READING {da_state.correct_date_reading})" if da_state.correct_date_reading is not None else ""),
            f"Resolved to distinct item-to-bill rows: {distinct_items}"
            if da_state.item_to_bill_map else "Resolve Bill Links not run yet",
            f"Items needing STATUS advance (STTOBILL00 -> STTOBILL01): {len(da_state.item_status_ids)}",
            f"Open GCCOM_ANOMALOUS records to cancel: {len(da_state.anomalous_item_ids)}",
            f"Non-cycle (READING_TYPE {date_anomaly.READING_TYPE_ORPHAN_USAGE}) readings needing "
            f"GCCOM_READINGS_ITEMSTOBILL delete + READ_STATUS reset to {date_anomaly.READ_STATUS_RESET}: {orphan_count}",
            f"READING audit columns present: {'Yes' if da_state.reading_has_audit else 'No'}",
            f"ITEMS_TO_BILL audit columns present: {'Yes' if da_state.item_has_audit else 'No'}",
        ]
    )
    result = ai_assist.explain_single_niss_case(api_key, model, case_context)
    return {"success": result.success, "text": result.text}


@app.get("/api/date-anomaly/history")
def date_anomaly_history_list(user: str = Depends(require_login), mine_only: bool = True):
    """Every NISS analyzed through Detect (single-NISS or batch), most
    recently updated first - same "your own work, or admin oversight"
    mine_only convention as /api/history. Includes analyses that never
    made it to Generate (Detect found nothing, or the analyst stopped
    to review after Resolve) - see app.db.date_anomaly_history's
    module docstring for why that's deliberate."""
    config = load_config()
    entries = date_anomaly_history.list_analyses(
        config.internal_db_path, limit=100, username=user if mine_only else None
    )
    return {
        "entries": [
            {
                "id": e.id,
                "created_at_utc": e.created_at_utc,
                "updated_at_utc": e.updated_at_utc,
                "username": e.username,
                "niss": e.niss,
                "threshold": e.threshold,
                "source": e.source,
                "anomaly_count": e.anomaly_count,
                "correct_date": e.correct_date,
                "correct_date_reading": e.correct_date_reading,
                "item_count": e.item_count,
                "xml_count": e.xml_count,
                "item_status_count": e.item_status_count,
                "anomalous_count": e.anomalous_count,
                "generated": e.generated,
                "explanation": e.explanation,
            }
            for e in entries
        ]
    }


@app.post("/api/date-anomaly/detect-all")
def date_anomaly_detect_all(user: str = Depends(require_login)):
    """
    System-wide "detect all pending anomalies" scan - unlike Detect above,
    takes no NISS/threshold: runs date_anomaly.build_detect_all_anomalies_
    query() directly against GCCOM_ANOMALOUS (LEFT JOINed to GCCOM_ITEMS_
    TO_BILL for each row's current STATUS) and returns every OPEN Diff
    Date System anomaly found. Stateless - no session state is written
    here, unlike Detect/Resolve/Generate; the frontend holds the returned
    rows and the analyst's checkbox selection itself, and POSTs the
    selected ids straight to /detect-all/generate when ready.

    Two defensive additions on top of the original scan (this route has no
    NISS to scope it down, so it's the one Date Anomaly query that could
    otherwise run away on a large production database):

    1. Schema pre-check - date_anomaly.ANOMALOUS_TYPE_COLUMN (ID_PRINCIPAL_
       ANOMALY) is explicitly flagged as unverified against the real
       GCCOM_ANOMALOUS schema (see its definition). Rather than let a wrong
       guess surface as a raw "Invalid column name" DB error the way the
       ANOMALOUS_STATUS bug did in an earlier round, check the column
       actually exists first and fail with a clear, actionable message.
    2. Row cap - build_detect_all_anomalies_query(limit=...) adds a
       TOP (N) clause; comparing the returned row count to that same limit
       tells the caller whether the result was truncated, surfaced to the
       frontend as `possibly_truncated` so the analyst knows the list isn't
       necessarily complete rather than assuming it is.

    Each row also carries a human-readable status/type description (falls
    back to the raw code if the lookup join found nothing) and billing-
    service enrichment (account/supply/offered-service/contract-status)
    from date_anomaly.build_detect_all_anomalies_query's own LEFT JOINs -
    see that function's docstring for the join chain and its "unverified
    against the live schema" caveat. Also carries all_cycle (bool) -
    whether every reading linked to the item is a "cycle" reading type,
    per date_anomaly.CYCLE_READING_TYPES - and non_cycle_reading_types
    (str, RJ 2026-09-13), the actual confirmed-live name(s) of whichever
    reading type(s) made all_cycle false (e.g. "Removal", "Reconnection"),
    not just the bare yes/no.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        anomalous_cols = mssql.get_table_columns(conn, date_anomaly.ADMIN_SCHEMA, date_anomaly.ANOMALOUS_TABLE)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if anomalous_cols and date_anomaly.ANOMALOUS_TYPE_COLUMN.lower() not in {c.lower() for c in anomalous_cols}:
        raise HTTPException(
            status_code=502,
            detail=(
                f"Column '{date_anomaly.ANOMALOUS_TYPE_COLUMN}' was not found on "
                f"{date_anomaly.ADMIN_SCHEMA}.{date_anomaly.ANOMALOUS_TABLE}. This column name is an "
                "unverified assumption (see date_anomaly.ANOMALOUS_TYPE_COLUMN) - check the real "
                "anomaly-type column on GCCOM_ANOMALOUS and update it before Detect All can run."
            ),
        )

    limit = date_anomaly.DETECT_ALL_DEFAULT_LIMIT
    try:
        result = mssql.run_query(conn, date_anomaly.build_detect_all_anomalies_query(limit=limit))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = [dict(zip(result.columns, r)) for r in result.rows]
    return {
        "rows": [
            {
                "id_item_to_bill": diff_engine.cell_display(_da_col(r, "ID_ITEM_TO_BILL")),
                # Codes are still sent alongside their descriptions (not
                # dropped) so the frontend can fall back to the raw code
                # when a lookup join finds nothing - a code with no
                # matching description row shouldn't read as a blank cell.
                "anomalous_status": diff_engine.cell_display(_da_col(r, date_anomaly.ANOMALOUS_STATUS_COLUMN)),
                "anomalous_status_description": diff_engine.cell_display(_da_col(r, "ANOMALOUS_STATUS_DESC")),
                "anomalous_type": diff_engine.cell_display(_da_col(r, date_anomaly.ANOMALOUS_TYPE_COLUMN)),
                "anomalous_type_code": diff_engine.cell_display(_da_col(r, "ANOMALOUS_TYPE_CODE")),
                "anomalous_type_description": diff_engine.cell_display(_da_col(r, "ANOMALOUS_TYPE_DESC")),
                "item_status": diff_engine.cell_display(_da_col(r, "ITEM_STATUS")),
                "needs_status_advance": _da_col(r, "ITEM_STATUS") == date_anomaly.ITEM_STATUS_FROM,
                "account": diff_engine.cell_display(_da_col(r, "ACCOUNT")),
                "supply": diff_engine.cell_display(_da_col(r, "SUPPLY")),
                "offered_service": diff_engine.cell_display(_da_col(r, "OFFERED_SERVICE")),
                "contract_status": diff_engine.cell_display(_da_col(r, "CONTRACT_STATUS")),
                "detection_date": diff_engine.cell_display(_da_col(r, "DETECTION_DATE")),
                # None (not True/False) when the SQL Server bit itself came
                # back NULL - shouldn't happen given the CASE always
                # resolves to 0/1, but _da_col returning None (unknown
                # column) shouldn't silently read as "all cycle".
                "all_cycle": (
                    bool(_da_col(r, "ALL_CYCLE")) if _da_col(r, "ALL_CYCLE") is not None else None
                ),
                # int, not bool - the frontend derives ">1" for orange-row
                # styling but shows the actual count in a tooltip. None only
                # if the column is somehow absent (same "don't guess"
                # stance as all_cycle above) - a real COUNT(...) always
                # comes back as a real int, 0 included, never NULL.
                "billing_period_count": (
                    int(_da_col(r, "BILLING_PERIOD_COUNT"))
                    if _da_col(r, "BILLING_PERIOD_COUNT") is not None else None
                ),
                # RJ, 2026-09-13: "if not all cycle, i need to know if it
                # contains removal or not" - comma-separated actual type
                # name(s) (e.g. "Removal", "Reconnection, Distribution")
                # for whichever readings made ALL_CYCLE false on this row.
                # Empty string (not None) when ALL_CYCLE is true - nothing
                # non-cycle to list, same "don't leave a blank you can't
                # tell apart from unknown" reasoning as all_cycle above,
                # but "" reads more naturally than null in this table cell.
                "non_cycle_reading_types": diff_engine.cell_display(_da_col(r, "NON_CYCLE_READING_TYPES")) or "",
            }
            for r in rows
        ],
        "possibly_truncated": len(rows) >= limit,
        "limit": limit,
    }


class DetectAllExportRow(BaseModel):
    """One row of whatever the Detect All table currently has VISIBLE
    (i.e. filtered/searched) - the frontend sends back exactly the same
    row shape its own CSV export already builds client-side
    (daCleanupExportCsv's `header` list in app.js), so this endpoint
    never re-derives Detect All's own filter logic server-side; it only
    turns already-selected rows into a real .xlsx workbook, which a
    browser can't build on its own without pulling in an external
    library (deliberately avoided - see README's Detect All charts
    section on why this app doesn't introduce a second/third
    JS dependency for something this small)."""

    id_item_to_bill: str = ""
    account: str = ""
    supply: str = ""
    offered_service: str = ""
    contract_status: str = ""
    anomalous_type: str = ""
    anomalous_status: str = ""
    item_status: str = ""
    needs_status_advance: bool = False
    all_cycle: Optional[bool] = None
    billing_period_count: Optional[int] = None
    non_cycle_reading_types: str = ""


class DetectAllExportXlsxRequest(BaseModel):
    rows: list[DetectAllExportRow]


@app.post("/api/date-anomaly/detect-all/export-xlsx")
def date_anomaly_detect_all_export_xlsx(body: DetectAllExportXlsxRequest, user: str = Depends(require_login)):
    """
    Excel counterpart to the client-side CSV export next to it
    (#da-cleanup-export-csv-btn) - same columns, same "whatever's
    currently visible" semantics, just built as a real .xlsx workbook
    via openpyxl (already a project dependency - see requirements.txt's
    own comment on it: "xlsx export for the results grid / Dashboard
    stats table") since a browser can't produce that binary format on
    its own. require_login only, same as the CSV export effectively
    is (no server round-trip there at all) - this is a read-only export
    of data the caller's own Detect All scan already returned to them.
    """
    if not body.rows:
        raise HTTPException(status_code=400, detail="No rows to export.")

    wb = Workbook()
    ws = wb.active
    ws.title = "Detect All"
    headers = [
        "ID Item To Bill", "Account", "Supply (NISS)", "Offered Service", "Contract Status",
        "Anomaly Type", "Anomaly Status", "Item Status", "Status Still Pending (STTOBILL00)", "All Cycle",
        "Non-Cycle Type(s)", "Billing Periods",
    ]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    for r in body.rows:
        ws.append([
            r.id_item_to_bill, r.account, r.supply, r.offered_service, r.contract_status,
            r.anomalous_type, r.anomalous_status, r.item_status,
            "Yes" if r.needs_status_advance else "",
            "Yes" if r.all_cycle is True else ("No" if r.all_cycle is False else ""),
            r.non_cycle_reading_types,
            r.billing_period_count if r.billing_period_count is not None else "",
        ])
    widths = [16, 14, 16, 18, 14, 45, 30, 14, 24, 10, 26, 16]
    for i, width in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = width
    ws.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="detect_all_anomalies.xlsx"'},
    )


class DateAnomalyCleanupGenerateRequest(BaseModel):
    item_ids: list[str]
    program: str = script_generator.DEFAULT_AUDIT_PROGRAM
    clean: bool = False


@app.post("/api/date-anomaly/detect-all/generate")
def date_anomaly_detect_all_generate(
    body: DateAnomalyCleanupGenerateRequest, user: str = Depends(require_editor),
):
    """
    Generates a bulk-cleanup script (date_anomaly.build_cleanup_script -
    STATUS advance + GCCOM_ANOMALOUS cancellation ONLY, see that
    function's docstring for why it stops there) for whatever item-to-
    bill ids the analyst checked on the detect-all list. Re-runs
    build_item_status_query on exactly those ids right before generating
    (the "re-verify at generate time" pattern used elsewhere in this
    module) rather than trusting the detect-all list's snapshot, in case
    something changed between the scan and clicking Generate.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    # ID_ITEM_TO_BILL is a numeric column everywhere else in this module
    # (format_sql_literal leaves ints unquoted/unprefixed) - these ids
    # round-tripped through the browser as display strings (detect-all is
    # the one Date Anomaly workflow where that happens - see the module
    # docstring's typed-values-never-cross-the-browser note for why every
    # OTHER workflow avoids this), so they're converted back to int here
    # rather than left as str, which would silently format them as
    # N'500'-style text literals instead of a plain 500 - technically
    # often still matches via SQL Server's implicit conversion, but
    # inconsistent with every other query this module builds.
    try:
        item_ids = [int(i.strip()) for i in body.item_ids if str(i).strip()]
    except ValueError:
        raise HTTPException(status_code=400, detail="Item-to-bill ids must be numeric.")
    if not item_ids:
        raise HTTPException(status_code=400, detail="Select at least one item to bill.")
    program = body.program.strip()
    if not program:
        raise HTTPException(status_code=400, detail="Jira / Program # is required.")

    try:
        item_status_ids: list = []
        item_status_sql = date_anomaly.build_item_status_query(item_ids)
        if item_status_sql:
            item_status_result = mssql.run_query(conn, item_status_sql)
            seen: set = set()
            for r in item_status_result.rows:
                row = dict(zip(item_status_result.columns, r))
                sid_val = _da_col(row, "ID_ITEM_TO_BILL")
                if sid_val is not None and sid_val not in seen:
                    seen.add(sid_val)
                    item_status_ids.append(sid_val)
        item_cols = mssql.get_table_columns(conn, date_anomaly.ADMIN_SCHEMA, date_anomaly.ITEMS_TO_BILL_TABLE)
        item_has_audit = "update_program" in {c.lower() for c in item_cols}
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    result = date_anomaly.build_cleanup_script(
        item_ids=item_ids, item_status_ids=item_status_ids,
        item_has_audit_cols=item_has_audit, program=program, clean=body.clean,
    )

    try:
        script_history.record_script(
            config.internal_db_path,
            username=user,
            kind=script_history.KIND_DATE_ANOMALY,
            schema_name="",
            table_name=f"Bulk anomaly cleanup ({len(item_ids)} item(s))",
            program=program,
            statement_count=result.statement_count,
            warning_count=result.warning_count,
            sql_text=result.sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        pass

    return {
        "sql_text": result.sql_text,
        "item_status_count": result.item_status_count,
        "anomalous_count": result.anomalous_count,
        "warnings": result.warnings,
    }


class DateAnomalyBatchStartRequest(BaseModel):
    niss_list: list[str]
    threshold: int = 0
    program: str = script_generator.DEFAULT_AUDIT_PROGRAM
    clean: bool = False
    # Analyst request - same option as Single NISS's DateAnomalyGenerateRequest,
    # applied per-NISS across the whole batch. Also what Detect All's
    # "Generate Script for Selected" forwards when it delegates here - see
    # app.js's daCleanupGenerateBtn handler.
    lowest_billing_period_only: bool = False


def _batch_job_or_404(job_id: str, user: WebUser) -> batch_jobs.BatchJob:
    """A job is only visible to whoever started it, or an admin - same
    "your own work, or admin oversight" boundary as /api/history's
    mine_only default. Returns 404 rather than 403 for someone else's
    job id so this doesn't confirm/deny that a given job id exists."""
    job = batch_jobs.jobs.get(job_id)
    if job is None or (job.created_by != user.username and user.role != ROLE_ADMIN):
        raise HTTPException(status_code=404, detail="Batch job not found.")
    return job


@app.post("/api/date-anomaly/batch/start")
def date_anomaly_batch_start(body: DateAnomalyBatchStartRequest, user: str = Depends(require_editor)):
    """
    Kicks off the Detect -> Resolve -> Generate pipeline for every NISS
    in body.niss_list, on a background thread (web/batch_jobs.py) -
    returns almost immediately with a job id rather than blocking the
    request for the whole batch, since a long NISS list against a real
    DB could take minutes. Poll GET /api/date-anomaly/batch/{job_id}
    for progress. A failure on one NISS does not stop the rest of the
    batch - see date_anomaly.BatchNissResult / STATUS_ERROR.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    # Dedup while preserving order, in case the textarea has repeats.
    seen: set[str] = set()
    niss_values: list[str] = []
    for raw in body.niss_list:
        n = raw.strip()
        if n and n not in seen:
            seen.add(n)
            niss_values.append(n)
    if not niss_values:
        raise HTTPException(status_code=400, detail="At least one NISS is required.")
    program = body.program.strip()
    if not program:
        raise HTTPException(status_code=400, detail="Jira / Program # is required.")

    job = batch_jobs.start_batch(
        created_by=user, conn_cfg=conn, niss_list=niss_values, threshold=body.threshold, program=program,
        internal_db_path=config.internal_db_path, clean=body.clean,
        lowest_billing_period_only=body.lowest_billing_period_only,
    )
    return {"job_id": job.id, "status": job.status, "niss_total": job.niss_total}


@app.get("/api/date-anomaly/batch/jobs")
def date_anomaly_batch_jobs(request: Request):
    """Recent batch jobs for the CURRENT user only (not admin-wide - see
    _batch_job_or_404's docstring for why single-job lookups make that
    exception for admins; the list view stays scoped to "your own runs"
    same as /api/history's default), so reopening the Batch card after
    a page refresh can reattach to an in-flight or just-finished job
    instead of losing track of it."""
    user = _current_web_user(request)
    jobs = batch_jobs.jobs.list_for_user(user.username)
    return {"jobs": [j.to_public_dict() for j in jobs]}


@app.get("/api/date-anomaly/batch/{job_id}")
def date_anomaly_batch_status(job_id: str, request: Request):
    user = _current_web_user(request)
    job = _batch_job_or_404(job_id, user)
    return job.to_public_dict()


@app.post("/api/date-anomaly/batch/{job_id}/cancel")
def date_anomaly_batch_cancel(job_id: str, request: Request):
    user = _current_web_user(request)
    if ROLE_RANK[user.role] < ROLE_RANK[ROLE_EDITOR]:
        raise HTTPException(status_code=403, detail="This action requires an Editor or Admin account.")
    job = _batch_job_or_404(job_id, user)
    cancelled = batch_jobs.jobs.request_cancel(job_id)
    if not cancelled:
        raise HTTPException(status_code=400, detail=f"Job is already {job.status} - nothing to cancel.")
    return {"status": "cancel_requested"}


@app.post("/api/date-anomaly/batch/{job_id}/explain-ai")
def date_anomaly_batch_explain_ai(job_id: str, request: Request):
    """
    "Analyze with AI" for the Batch tab - a Gemini summary of a finished
    (or in-progress) job's per-NISS results as a whole, since batch has no
    per-row selection the way Detect All does (see ai_assist.
    explain_batch_run's docstring). require_login only (not require_editor)
    - same read-vs-write split as every other AI explain route here.
    """
    user = _current_web_user(request)
    job = _batch_job_or_404(job_id, user)
    api_key, model = _ai_creds_or_400()
    if not job.results:
        raise HTTPException(status_code=400, detail="This batch job has no results yet.")

    status_counts: dict[str, int] = {}
    lines = [
        f"Job: {job.niss_total} NISS submitted, {job.processed} processed, overall status {job.status}.",
        "",
    ]
    for r in job.results:
        status_counts[r["status"]] = status_counts.get(r["status"], 0) + 1
        line = f"- NISS {r['niss']}: {r['status']}"
        if r["status"] == date_anomaly.STATUS_OK:
            line += (
                f" (readings={r['reading_count']}, items={r['item_count']}, "
                f"xml={r['xml_count']}, status_advance={r['item_status_count']}, "
                f"anomalies_cancelled={r['anomalous_count']}, warnings={r['warning_count']})"
            )
        elif r.get("error"):
            line += f" - {r['error']}"
        lines.append(line)
    lines.insert(2, "Status breakdown: " + ", ".join(f"{k}={v}" for k, v in status_counts.items()))
    batch_context = "\n".join(lines)

    result = ai_assist.explain_batch_run(api_key, model, batch_context)
    return {"success": result.success, "text": result.text}


# ---------------------------------------------------------------------
# Hierarchy Analysis - system-wide scan for PRIMARY meter hierarchies
# (GCGT_RE_MEASUREMENT_POINT.IND_DIST_PPAL = 1) with a not-yet-billed
# reading, plus a per-hierarchy drill-down. See app/core/hierarchy_
# analysis.py's module docstring for the full background and the
# "KNOWN ASSUMPTIONS" this was built against - those assumptions were
# confirmed live against the tunnel DB but NOT yet confirmed by the
# analyst's own review, so this whole section should be treated as a
# draft pending their sign-off. Stateless (unlike Date Anomaly, no
# session state is kept here) - every route re-runs its query fresh.
# ---------------------------------------------------------------------
@app.post("/api/hierarchy-analysis/detect")
def hierarchy_analysis_detect(user: str = Depends(require_login)):
    """
    System-wide scan via hierarchy_analysis.build_pending_primaries_
    query - every primary measuring point (MP_TYPE IN PRIMARY_MP_TYPES,
    MP_STATUS IN MP_STATUS_ALLOWED - the analyst's own correction, see
    the module's "KNOWN ASSUMPTIONS" docstring) with at least one
    not-yet-billed Cycle/Distribution reading for a billing period after
    hierarchy_analysis.MIN_BILLING_PERIOD, narrowed to that primary's
    earliest such pending billing period. Each row also carries
    SECONDARY_COUNT (how many children report to that primary) and
    CALC_MODULE_TYPE (GCCOM_CALCULATION_MODULE's label for the primary's
    own ID_CALCULATION_MODULE code). Schema pre-check on MP_TYPE first,
    same defensive pattern as date_anomaly_detect_all's check on
    ANOMALOUS_TYPE_COLUMN - this whole feature hinges on that one column
    existing and meaning what the analyst says it means, so a wrong
    guess should fail with a clear message rather than a raw "Invalid
    column name" DB error.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        mp_cols = mssql.get_table_columns(
            conn, hierarchy_analysis.READING_SCHEMA, hierarchy_analysis.MEASUREMENT_POINT_TABLE,
        )
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if mp_cols and hierarchy_analysis.MP_TYPE_COLUMN.lower() not in {c.lower() for c in mp_cols}:
        raise HTTPException(
            status_code=502,
            detail=(
                f"Column '{hierarchy_analysis.MP_TYPE_COLUMN}' was not found on "
                f"{hierarchy_analysis.READING_SCHEMA}.{hierarchy_analysis.MEASUREMENT_POINT_TABLE}. "
                "This is the column Hierarchy Analysis uses to identify a 'primary' measuring point - "
                "check the real column name and update hierarchy_analysis.MP_TYPE_COLUMN."
            ),
        )

    limit = hierarchy_analysis.HIERARCHY_DEFAULT_LIMIT
    try:
        result = mssql.run_query(conn, hierarchy_analysis.build_pending_primaries_query(limit=limit))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = [dict(zip(result.columns, r)) for r in result.rows]
    return {
        "rows": [
            {
                "id_measuring_point": diff_engine.cell_display(_da_col(r, "ID_MEASURING_POINT")),
                "id_main_mp": diff_engine.cell_display(_da_col(r, "ID_MAIN_MP")),
                "secondary_count": diff_engine.cell_display(_da_col(r, "SECONDARY_COUNT")),
                # How many of this primary's secondaries are still not
                # sent to bill (READ_STATUS Available/Anomalous, or no
                # in-scope reading at all) - 0 means the primary's own
                # pending reading is the ONLY thing left to fix in this
                # whole hierarchy. Drives the frontend's green highlight
                # + "primary-only" filter (task, 2026-09-11).
                "secondaries_not_sent_count": diff_engine.cell_display(_da_col(r, "SECONDARIES_NOT_SENT_COUNT")),
                "id_calculation_module": diff_engine.cell_display(_da_col(r, "ID_CALCULATION_MODULE")),
                "calc_module_type": diff_engine.cell_display(_da_col(r, "CALC_MODULE_TYPE")),
                "id_sector_supply": diff_engine.cell_display(_da_col(r, "ID_SECTOR_SUPPLY")),
                "id_meter": diff_engine.cell_display(_da_col(r, "ID_METER")),
                "niss": diff_engine.cell_display(_da_col(r, "NISS")),
                "mp_type": diff_engine.cell_display(_da_col(r, "MP_TYPE")),
                "mp_type_desc": diff_engine.cell_display(_da_col(r, "MP_TYPE_DESC")),
                "mp_status": diff_engine.cell_display(_da_col(r, "MP_STATUS")),
                "mp_status_desc": diff_engine.cell_display(_da_col(r, "MP_STATUS_DESC")),
                "perc_dist": diff_engine.cell_display(_da_col(r, "PERC_DIST")),
                "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
                "billing_period_desc": diff_engine.cell_display(_da_col(r, "BILLING_PERIOD_DESC")),
                "id_reading": diff_engine.cell_display(_da_col(r, "ID_READING")),
                "reading_date": diff_engine.cell_display(_da_col(r, "READING_DATE")),
                "reading_prev_date": diff_engine.cell_display(_da_col(r, "READING_PREV_DATE")),
                "reading_type": diff_engine.cell_display(_da_col(r, "READING_TYPE")),
                "reading_type_desc": diff_engine.cell_display(_da_col(r, "READING_TYPE_DESC")),
                "read_status": diff_engine.cell_display(_da_col(r, "READ_STATUS")),
                "value": diff_engine.cell_display(_da_col(r, "VALUE")),
                # READY_USAGE is the analyst's own most-important field on this
                # page - the finalized/validated usage, distinct from the raw
                # READING_USAGE next to it. Surfaced explicitly rather than
                # left for the generic column dump other fields get.
                "ready_usage": diff_engine.cell_display(_da_col(r, "READY_USAGE")),
                "reading_usage": diff_engine.cell_display(_da_col(r, "READING_USAGE")),
                "usage_type": diff_engine.cell_display(_da_col(r, "USAGE_TYPE")),
                "ind_estimate": diff_engine.cell_display(_da_col(r, "IND_ESTIMATE")),
                # 1/0 - is this reading's period already billed (a
                # non-cancelled contract covering the reading date has a
                # TFGEN00001 bill matching its dates)? RJ, 2026-09-27 - see
                # hierarchy_analysis._period_billed_expr.
                "period_billed": diff_engine.cell_display(_da_col(r, "PERIOD_BILLED")),
            }
            for r in rows
        ],
        "possibly_truncated": len(rows) >= limit,
        "limit": limit,
    }


class HierarchyDetailRequest(BaseModel):
    id_measuring_point: str
    # Optional: the pending-primary row's own ID_BILLING_PERIOD. When
    # present, scopes every child's reading to that SAME billing period
    # (the analyst's own request) instead of the child's full reading
    # history across every period. The frontend always sends this now
    # (it has the value on hand from the row that was clicked); left
    # optional here so a direct API call without it still works.
    id_billing_period: str | None = None


@app.post("/api/hierarchy-analysis/detail")
def hierarchy_analysis_detail(body: HierarchyDetailRequest, user: str = Depends(require_login)):
    """
    Drill-down for one hierarchy - hierarchy_analysis.build_hierarchy_
    detail_query, the analyst's own reference query parameterized on the
    id. Opened from a pending-primaries row (id_measuring_point there),
    shows every member of that primary's hierarchy, scoped to that same
    row's billing period when id_billing_period is supplied.
    """
    mp_id = (body.id_measuring_point or "").strip()
    if not mp_id:
        raise HTTPException(status_code=400, detail="id_measuring_point is required.")
    try:
        mp_id_int = int(mp_id)
    except ValueError:
        raise HTTPException(status_code=400, detail="id_measuring_point must be numeric.")

    bp_raw = (body.id_billing_period or "").strip()
    bp_int: int | None = None
    if bp_raw:
        try:
            bp_int = int(bp_raw)
        except ValueError:
            raise HTTPException(status_code=400, detail="id_billing_period must be numeric.")

    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(
            conn, hierarchy_analysis.build_hierarchy_detail_query(mp_id_int, bp_int)
        )
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = [dict(zip(result.columns, r)) for r in result.rows]
    return {
        "rows": [
            {
                "id_measuring_point": diff_engine.cell_display(_da_col(r, "ID_MEASURING_POINT")),
                "id_main_mp": diff_engine.cell_display(_da_col(r, "ID_MAIN_MP")),
                # Needed so the frontend's reading-history popup (opened
                # from this row) can call /api/hierarchy-analysis/reading-
                # history without a second round-trip to look it up.
                "id_sector_supply": diff_engine.cell_display(_da_col(r, "ID_SECTOR_SUPPLY")),
                "niss": diff_engine.cell_display(_da_col(r, "NISS")),
                "ind_dist_ppal": diff_engine.cell_display(_da_col(r, "IND_DIST_PPAL")),
                "perc_dist": diff_engine.cell_display(_da_col(r, "PERC_DIST")),
                "mp_type": diff_engine.cell_display(_da_col(r, "MP_TYPE")),
                "status": diff_engine.cell_display(_da_col(r, "STATUS")),
                "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
                "billing_period_desc": diff_engine.cell_display(_da_col(r, "BILLING_PERIOD_DESC")),
                "id_reading": diff_engine.cell_display(_da_col(r, "ID_READING")),
                "reading_date": diff_engine.cell_display(_da_col(r, "READING_DATE")),
                "reading_prev_date": diff_engine.cell_display(_da_col(r, "READING_PREV_DATE")),
                "reading_type": diff_engine.cell_display(_da_col(r, "READING_TYPE")),
                "reading_type_desc": diff_engine.cell_display(_da_col(r, "READING_TYPE_DESC")),
                "read_status": diff_engine.cell_display(_da_col(r, "READ_STATUS")),
                "value": diff_engine.cell_display(_da_col(r, "VALUE")),
                "ready_usage": diff_engine.cell_display(_da_col(r, "READY_USAGE")),
            }
            for r in rows
        ],
    }


class ReadingHistoryRequest(BaseModel):
    id_sector_supply: str


@app.post("/api/hierarchy-analysis/reading-history")
def hierarchy_analysis_reading_history(body: ReadingHistoryRequest, user: str = Depends(require_login)):
    """
    Reading-history popup (task #143) - hierarchy_analysis.build_reading_
    history_query, the analyst's own draft query adapted per their two
    rounds of review: filters directly on ID_SECTOR_SUPPLY (no join to
    GCCOM_SECTOR_SUPPLY needed), and selects the specific columns they
    asked for. Opened from a Hierarchy Detail row (id_sector_supply is
    already on that row's own response - see hierarchy_analysis_detail
    above). Highlighting "the reading period we're checking" is handled
    entirely client-side in app.js, not here - this route just returns
    every reading for the supply, newest billing period first.
    """
    supply_raw = (body.id_sector_supply or "").strip()
    if not supply_raw:
        raise HTTPException(status_code=400, detail="id_sector_supply is required.")
    try:
        supply_int = int(supply_raw)
    except ValueError:
        raise HTTPException(status_code=400, detail="id_sector_supply must be numeric.")

    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, hierarchy_analysis.build_reading_history_query(supply_int))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = [dict(zip(result.columns, r)) for r in result.rows]
    return {
        "rows": [
            {
                "billing_period": diff_engine.cell_display(_da_col(r, "BILLING_PERIOD")),
                "id_reading": diff_engine.cell_display(_da_col(r, "ID_READING")),
                # RJ 2026-10-07: measuring point type on the reading
                "id_measuring_point": diff_engine.cell_display(_da_col(r, "ID_MEASURING_POINT")),
                "mp_type": diff_engine.cell_display(_da_col(r, "MP_TYPE")),
                "mp_type_desc": diff_engine.cell_display(_da_col(r, "MP_TYPE_DESC")),
                "reading_type": diff_engine.cell_display(_da_col(r, "READING_TYPE")),
                "usage_type": diff_engine.cell_display(_da_col(r, "USAGE_TYPE")),
                "read_status": diff_engine.cell_display(_da_col(r, "READ_STATUS")),
                "prev_date": diff_engine.cell_display(_da_col(r, "PREV DATE")),
                "reading_date": diff_engine.cell_display(_da_col(r, "READING_DATE")),
                "prev_value": diff_engine.cell_display(_da_col(r, "PREV_VALUE")),
                "value": diff_engine.cell_display(_da_col(r, "VALUE")),
                "reading_usage": diff_engine.cell_display(_da_col(r, "READING_USAGE")),
                "ready_usage": diff_engine.cell_display(_da_col(r, "READY_USAGE")),
                "ind_estimate": diff_engine.cell_display(_da_col(r, "IND_ESTIMATE")),
            }
            for r in rows
        ],
    }


class HierarchyExportRow(BaseModel):
    """Mirrors DetectAllExportRow's rationale - see that class's own
    docstring. Same shape as one row of hierarchy_analysis_detect's own
    response, sent back by the frontend for whatever's currently
    visible/filtered."""

    id_measuring_point: str = ""
    id_main_mp: str = ""
    niss: str = ""
    mp_type: str = ""
    mp_status: str = ""
    secondary_count: str = ""
    # See hierarchy_analysis_detect's own comment on this field - 0 means
    # the primary's own reading is the only thing left to fix in the
    # whole hierarchy (task, 2026-09-11).
    secondaries_not_sent_count: str = ""
    id_calculation_module: str = ""
    calc_module_type: str = ""
    id_billing_period: str = ""
    billing_period_desc: str = ""
    id_reading: str = ""
    reading_date: str = ""
    reading_type: str = ""
    reading_type_desc: str = ""
    read_status: str = ""
    # The analyst's own most-important field on this page - see the
    # matching comment on hierarchy_analysis_detect's response mapping.
    ready_usage: str = ""
    reading_usage: str = ""


class HierarchyExportXlsxRequest(BaseModel):
    rows: list[HierarchyExportRow]


@app.post("/api/hierarchy-analysis/export-xlsx")
def hierarchy_analysis_export_xlsx(body: HierarchyExportXlsxRequest, user: str = Depends(require_login)):
    """Excel export for the pending-primaries table - same approach as
    date_anomaly_detect_all_export_xlsx (see that route's docstring for
    why this round-trips through the server instead of a client-side
    Blob)."""
    if not body.rows:
        raise HTTPException(status_code=400, detail="No rows to export.")

    wb = Workbook()
    ws = wb.active
    ws.title = "Hierarchy Analysis"
    headers = [
        "ID Measuring Point", "ID Main MP", "Supply (NISS)", "MP Type", "MP Status",
        "Secondaries", "Sec. Not Sent", "ID Calculation Module", "Type (Calc Module)",
        "Billing Period", "Billing Period Desc", "ID Reading", "Reading Date",
        "Reading Type", "Reading Type Desc", "Read Status", "Ready Usage", "Usage",
    ]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    # Column 17 (1-indexed) is "Ready Usage" - the analyst's own
    # most-important field on this page, bolded in the data rows too
    # (not just the header) so it stands out in the exported file the
    # same way it does in the on-screen table.
    ready_usage_col = 17
    for r in body.rows:
        ws.append([
            r.id_measuring_point, r.id_main_mp, r.niss, r.mp_type, r.mp_status,
            r.secondary_count, r.secondaries_not_sent_count, r.id_calculation_module, r.calc_module_type,
            r.id_billing_period, r.billing_period_desc, r.id_reading, r.reading_date,
            r.reading_type, r.reading_type_desc, r.read_status, r.ready_usage, r.reading_usage,
        ])
        ws.cell(row=ws.max_row, column=ready_usage_col).font = Font(bold=True)
    widths = [16, 14, 16, 12, 12, 12, 12, 16, 24, 14, 20, 14, 16, 14, 20, 14, 12, 10]
    for i, width in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = width
    ws.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="hierarchy_analysis.xlsx"'},
    )


# ---------------------------------------------------------------------
# Bill Issuance Validator - system-wide scan for accounts whose next
# Electricity/Water bill is stuck (BILLING_STATUS = ESTFAC0015, "waiting
# for other services") behind a Rate (ID_OFFERED_SERVICE 176) bill that's
# still being put to collection. See app/core/bill_issuance_validator.py's
# module docstring for the full background (RJ's own query + rules,
# 2026-09-15) - every code/id this route touches was confirmed live
# against the tunnel DB before this route was written. Stateless, same as
# Hierarchy Analysis - every call re-runs the query fresh.
# ---------------------------------------------------------------------
@app.post("/api/bill-issuance/detect")
def bill_issuance_detect(
    max_periods_ahead: int = bill_issuance_validator.NEXT_PERIOD_MAX_AHEAD_DEFAULT,
    user: str = Depends(require_login),
):
    """
    Case 1's combined table - RJ, 2026-09-14 (later same day): "I wanted
    the 2 cases merged in 1 table, maybe you can do union but there will
    be clear identifier of the case that i can use to filter." Runs BOTH
    of Case 1's own patterns - bill_issuance_validator.build_stuck_bills_
    query (see that function's own docstring for the full CTE chain) and
    build_new_contract_match_query (see its own docstring/module comment)
    - and merges them into one row list, each row carrying a `pattern`
    field ("stuck_bill" or "new_contract") as the "clear identifier ... to
    filter" RJ asked for. Deliberately merged in Python here rather than a
    hand-written SQL UNION: each query builder stays the single source of
    truth for its own business rule (same "call the existing builder,
    don't re-derive it" convention Case 4 already uses), and the two
    patterns' row shapes only partially overlap (next-period bill info
    only applies to stuck_bill; contract dates only apply to new_contract).

    Common fields across both patterns: id_payment_form, reference,
    notice_update_date, id_bill_rate (the matched Rate bill), period_rate
    (its billing period). Pattern-specific fields are "" for a row where
    they don't apply - id_bill_next/offered_service_next_desc/period_next/
    status_next_desc/periods_ahead are stuck_bill-only; billing_status_
    desc/last_billing_date/contract_from_date/contract_status are new_
    contract-only.

    One row per account for stuck_bill matches (RJ, 2026-09-15: "i dont
    want duplicates") - an account with BOTH its Electricity and Water
    bills stuck for the same period surfaces once, preferring Electricity.
    New Contract Match has no such dedup concern (one bill per account
    already, by construction of its own period_counts/pending_counts
    filters).

    `max_periods_ahead` (query param, RJ 2026-09-14: "the next water or
    ele bills can be up to 11 billing period ahead of the rate bills, and
    they are valid") widens the next-period lookup from a single exact
    period to a range - defaults to NEXT_PERIOD_MAX_AHEAD_DEFAULT (11),
    the number RJ confirmed live. Only applies to the stuck_bill pattern.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    stuck_limit = bill_issuance_validator.BILL_ISSUANCE_DEFAULT_LIMIT
    new_contract_limit = bill_issuance_validator.NEW_CONTRACT_MATCH_DEFAULT_LIMIT
    try:
        # Independent SELECTs - run in parallel (RJ 2026-10-02 query optimization).
        stuck_result, new_contract_result, case5_result = _run_queries_parallel(conn, [
            bill_issuance_validator.build_stuck_bills_query(limit=stuck_limit, max_periods_ahead=max_periods_ahead),
            bill_issuance_validator.build_new_contract_match_query(limit=new_contract_limit),
            _biss_case5_sql(),
        ])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    # RJ 2026-12-21 case priority: accounts held by a temp stop belong to Case 5, not Case 1.
    case5_ids = _biss_ids(case5_result)
    stuck_all = [dict(zip(stuck_result.columns, r)) for r in stuck_result.rows]
    new_contract_all = [dict(zip(new_contract_result.columns, r)) for r in new_contract_result.rows]
    stuck_rows = [r for r in stuck_all if _biss_pf(r) not in case5_ids]
    new_contract_rows = [r for r in new_contract_all if _biss_pf(r) not in case5_ids]
    excluded_case5 = len({_biss_pf(r) for r in stuck_all + new_contract_all} & case5_ids)

    rows = [
        {
            "pattern": "stuck_bill",
            "id_payment_form": diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")),
            "reference": diff_engine.cell_display(_da_col(r, "REFERENCE")),
            "notice_update_date": diff_engine.cell_display(_da_col(r, "NOTICE_UPDATE_DATE")),
            "id_bill_rate": diff_engine.cell_display(_da_col(r, "ID_BILL_RATE")),
            "period_rate": diff_engine.cell_display(_da_col(r, "PERIOD_RATE")),
            "id_bill_next": diff_engine.cell_display(_da_col(r, "ID_BILL_NEXT")),
            "offered_service_next": diff_engine.cell_display(_da_col(r, "OFFERED_SERVICE_NEXT")),
            "offered_service_next_desc": diff_engine.cell_display(_da_col(r, "OFFERED_SERVICE_NEXT_DESC")),
            "period_next": diff_engine.cell_display(_da_col(r, "PERIOD_NEXT")),
            "status_next": diff_engine.cell_display(_da_col(r, "STATUS_NEXT")),
            "status_next_desc": diff_engine.cell_display(_da_col(r, "STATUS_NEXT_DESC")),
            "periods_ahead": diff_engine.cell_display(_da_col(r, "PERIODS_AHEAD")),
            "billing_status_desc": "",
            "last_billing_date": "",
            "contract_from_date": "",
            "contract_status": "",
        }
        for r in stuck_rows
    ] + [
        {
            "pattern": "new_contract",
            "id_payment_form": diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")),
            "reference": diff_engine.cell_display(_da_col(r, "REFERENCE")),
            "notice_update_date": diff_engine.cell_display(_da_col(r, "NOTICE_UPDATE_DATE")),
            "id_bill_rate": diff_engine.cell_display(_da_col(r, "ID_BILL")),
            "period_rate": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
            "id_bill_next": "",
            "offered_service_next": "",
            "offered_service_next_desc": "",
            "period_next": "",
            "status_next": "",
            "status_next_desc": "",
            "periods_ahead": "",
            "billing_status_desc": diff_engine.cell_display(_da_col(r, "BILLING_STATUS_DESC")),
            "last_billing_date": diff_engine.cell_display(_da_col(r, "LAST_BILLING_DATE")),
            "contract_from_date": diff_engine.cell_display(_da_col(r, "CONTRACT_FROM_DATE")),
            "contract_status": diff_engine.cell_display(_da_col(r, "CONTRACT_STATUS")),
        }
        for r in new_contract_rows
    ]

    return {
        "rows": rows,
        "stuck_bill_count": len(stuck_rows),
        "new_contract_match_count": len(new_contract_rows),
        "possibly_truncated": len(stuck_all) >= stuck_limit or len(new_contract_all) >= new_contract_limit,
        "limit": stuck_limit,
        "max_periods_ahead": max_periods_ahead,
        "excluded_case5_accounts": excluded_case5,
    }


class BillIssuanceExportRow(BaseModel):
    """
    One row of whatever Case 1's combined table currently has VISIBLE
    (i.e. filtered by the Months Ahead range and/or Pattern filter) - same
    "frontend sends back exactly its own CSV-export row shape, server just
    turns it into a real .xlsx" convention as DetectAllExportRow above, so
    this endpoint never re-derives Case 1's own filter logic server-side.

    Covers both patterns (RJ, 2026-09-14: "I wanted the 2 cases merged in
    1 table") - `pattern` is the same "clear identifier ... to filter"
    field the detect route and the frontend table use; the stuck_bill-only
    and new_contract-only fields are simply "" on a row where they don't
    apply.
    """

    pattern: str = ""
    reference: str = ""
    notice_update_date: str = ""
    id_bill_rate: str = ""
    period_rate: str = ""
    id_bill_next: str = ""
    offered_service_next_desc: str = ""
    period_next: str = ""
    periods_ahead: str = ""
    status_next_desc: str = ""
    billing_status_desc: str = ""
    last_billing_date: str = ""
    contract_from_date: str = ""
    contract_status: str = ""


class BillIssuanceExportXlsxRequest(BaseModel):
    rows: list[BillIssuanceExportRow]


@app.post("/api/bill-issuance/export-xlsx")
def bill_issuance_export_xlsx(body: BillIssuanceExportXlsxRequest, user: str = Depends(require_login)):
    """
    Excel counterpart to Case 1's client-side CSV export
    (#billiss-export-csv-btn) - RJ, 2026-09-14: "i noticed that the excel
    download is also missing" (Case 2/Case 3 both have CSV only too, but
    RJ specifically flagged Case 1 here, matching Detect All's own
    CSV+Excel pair - see date_anomaly_detect_all_export_xlsx above for
    the identical pattern/reasoning this copies). require_login only,
    read-only export of data the caller's own scan already returned.
    """
    if not body.rows:
        raise HTTPException(status_code=400, detail="No rows to export.")

    wb = Workbook()
    ws = wb.active
    ws.title = "Bill Issuance Case 1"
    headers = [
        "Account", "Pattern", "Notice Updated", "Bill", "Billing Period", "Next Bill",
        "Service", "Next Period", "Months Ahead", "Next Status", "Bill Status",
        "Last Billing Date", "Contract Start", "Contract Status",
    ]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    for r in body.rows:
        ws.append([
            r.reference, r.pattern, r.notice_update_date, r.id_bill_rate, r.period_rate, r.id_bill_next,
            r.offered_service_next_desc, r.period_next, r.periods_ahead, r.status_next_desc,
            r.billing_status_desc, r.last_billing_date, r.contract_from_date, r.contract_status,
        ])
    widths = [16, 14, 20, 14, 14, 14, 14, 14, 14, 30, 30, 16, 16, 16]
    for i, width in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = width
    ws.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="bill_issuance_case1.xlsx"'},
    )


class BillIssuanceGenerateReleaseRequest(BaseModel):
    # Optional subset of ID_BILL_RATE (as display strings) the analyst
    # checked on the Case 1 table - empty means "every currently detected
    # Rate bill", same "no selection = act on everything detected" default
    # Case 2's own Generate route uses.
    id_bill_rates: list[str] = []
    program: str = bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_PROGRAM
    audit_user: str = bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_USER
    clean: bool = False
    max_periods_ahead: int = bill_issuance_validator.NEXT_PERIOD_MAX_AHEAD_DEFAULT


@app.post("/api/bill-issuance/generate-release")
def bill_issuance_generate_release(
    body: BillIssuanceGenerateReleaseRequest, user: str = Depends(require_editor),
):
    """
    Generates Case 1's "Generate Release Script" (bill_issuance_validator.
    build_release_notice_script) - RJ's own words: "for case 1, create
    script for all detected, 'Generate Release script'", with RJ's own
    exact UPDATE template. See build_release_notice_script's own docstring
    (and the module-level comment block just above it) for the full
    business meaning and RJ's verbatim template.

    Re-runs BOTH of Case 1's own patterns fresh right before generating -
    build_stuck_bills_query and build_new_contract_match_query - same
    "re-verify at generate time" pattern every other Generate route in
    this app uses (Case 2's own Generate route, date_anomaly's detect-all
    cleanup, batch, etc) - rather than trusting whatever the analyst's
    browser last rendered, since Case 1's detect snapshot may be stale by
    the time Generate is clicked. RJ, 2026-09-14 (later same day, merging
    the two patterns into one table): since both patterns are Rate bills
    with a pending notice, releasing covers both the same way - the
    combined table's Generate button now releases whichever bills are
    selected/detected across EITHER pattern, not just Stuck Bills.
    Collects every matched bill id from both fresh results, optionally
    narrowed to id_bill_rates (RJ can check specific rows instead of
    releasing everything detected, same optional-subset convention as
    BillIssuanceCase2GenerateRequest.id_payment_forms).
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    program = body.program.strip() or bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_USER

    scope = None
    if body.id_bill_rates:
        scope = {str(x).strip() for x in body.id_bill_rates if str(x).strip()}

    stuck_limit = bill_issuance_validator.BILL_ISSUANCE_DEFAULT_LIMIT
    new_contract_limit = bill_issuance_validator.NEW_CONTRACT_MATCH_DEFAULT_LIMIT
    try:
        stuck_result, new_contract_result, case5_result = _run_queries_parallel(conn, [
            bill_issuance_validator.build_stuck_bills_query(
                limit=stuck_limit, max_periods_ahead=body.max_periods_ahead,
            ),
            bill_issuance_validator.build_new_contract_match_query(limit=new_contract_limit),
            _biss_case5_sql(),
        ])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    # RJ 2026-12-21 case priority: never release a Case 5 (temp stop) account from Case 1.
    case5_ids = _biss_ids(case5_result)
    stuck_rows = [r for r in (dict(zip(stuck_result.columns, x)) for x in stuck_result.rows) if _biss_pf(r) not in case5_ids]
    new_contract_rows = [r for r in (dict(zip(new_contract_result.columns, x)) for x in new_contract_result.rows) if _biss_pf(r) not in case5_ids]

    bill_ids = []
    for r in stuck_rows:
        bill_id = _da_col(r, "ID_BILL_RATE")
        if scope is not None and str(bill_id) not in scope:
            continue
        bill_ids.append(bill_id)
    for r in new_contract_rows:
        bill_id = _da_col(r, "ID_BILL")
        if scope is not None and str(bill_id) not in scope:
            continue
        bill_ids.append(bill_id)

    if not bill_ids:
        raise HTTPException(status_code=400, detail="No Rate bills detected to release.")

    release_result = bill_issuance_validator.build_release_notice_script(
        bill_ids, program=program, user=audit_user, clean=body.clean,
    )

    try:
        script_history.record_script(
            config.internal_db_path,
            username=user,
            kind=script_history.KIND_BILL_ISSUANCE,
            schema_name="",
            table_name=f"Bill Issuance Case 1 Release ({release_result.bill_count} bill(s))",
            program=program,
            statement_count=1 if release_result.bill_count else 0,
            warning_count=release_result.warning_count,
            sql_text=release_result.sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        pass

    return {
        "sql_text": release_result.sql_text,
        "bill_count": release_result.bill_count,
        "warnings": release_result.warnings,
    }


@app.post("/api/bill-issuance/case1/new-contract-match/detect")
def bill_issuance_case1_new_contract_match_detect(user: str = Depends(require_login)):
    """
    bill_issuance_validator.build_new_contract_match_query - RJ's own
    words: "incorporate in case 1, the existing case 1 is ok, now i only
    want to add the case that its is only rate which is in pending
    validation notice_tmp and invoicing gccom_bill, the contract start
    (from_date) of gccom_contracted service is same as last_billing_date
    of gccom_bill". See that function's own docstring (and the module-
    level comment block just above it) for RJ's exact starting SQL and
    the uniqueness-filter fix he explicitly asked for.

    A second, independent detection within the Case 1 tab - not a new
    numbered Case (RJ was explicit: "the existing case 1 is ok") and not
    related to the Stuck Bills next-period lookup above; this route is
    entirely separate/stateless, same as every other detect route in this
    app - every call re-runs the query fresh.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    limit = bill_issuance_validator.NEW_CONTRACT_MATCH_DEFAULT_LIMIT
    try:
        result, case5_result = _run_queries_parallel(conn, [
            bill_issuance_validator.build_new_contract_match_query(limit=limit), _biss_case5_sql()])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    case5_ids = _biss_ids(case5_result)   # RJ 2026-12-21: Case 5 first
    rows = [r for r in (dict(zip(result.columns, x)) for x in result.rows) if _biss_pf(r) not in case5_ids]
    return {
        "rows": [
            {
                "id_payment_form": diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")),
                "reference": diff_engine.cell_display(_da_col(r, "REFERENCE")),
                "notice_update_date": diff_engine.cell_display(_da_col(r, "NOTICE_UPDATE_DATE")),
                "id_bill": diff_engine.cell_display(_da_col(r, "ID_BILL")),
                "billing_status": diff_engine.cell_display(_da_col(r, "BILLING_STATUS")),
                "billing_status_desc": diff_engine.cell_display(_da_col(r, "BILLING_STATUS_DESC")),
                "last_billing_date": diff_engine.cell_display(_da_col(r, "LAST_BILLING_DATE")),
                "billing_date": diff_engine.cell_display(_da_col(r, "BILLING_DATE")),
                "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
                "id_contracted_service": diff_engine.cell_display(_da_col(r, "ID_CONTRACTED_SERVICE")),
                "contract_from_date": diff_engine.cell_display(_da_col(r, "CONTRACT_FROM_DATE")),
                "contract_status": diff_engine.cell_display(_da_col(r, "CONTRACT_STATUS")),
            }
            for r in rows
        ],
        "possibly_truncated": len(rows) >= limit,
        "limit": limit,
    }


# Case 2 (RJ, 2026-09-15, redesigned 2026-09-16/17) - terminated-account
# billing-period mismatch. See app/core/bill_issuance_validator.py's
# Case 2 comment block (above CONTRACTED_SERVICE_TABLE) for the full
# business-rule narrative, RJ's own 342702 example, and the redesign's
# account-grouped/drill-down/Complete-filter UI decisions.
_OFFERED_SERVICE_NAMES = {1: "Electricity", 19: "Water", 176: "Rate", 190: "Sanitary"}


def _case2_group_rows_by_account(rows: list[dict]) -> list[dict]:
    """
    Groups build_terminated_period_mismatch_query's per-service rows into
    one object per account (ID_PAYMENT_FORM) - RJ's own words: "the idea
    is i only want to see the accounts, maybe its a drill down to show
    the bills". Each account object carries REFERENCE, TARGET_PERIOD, an
    ACCOUNT_HAS_ISSUE-derived `complete` flag (true only when every one
    of its services already needed no update - RJ's own "Complete"
    filter case), summary counts for the account-level table, and a
    `services` list (one entry per terminated service) for the drill-
    down. Row order from the query is already ID_PAYMENT_FORM, ID_
    OFFERED_SERVICE - dict insertion order preserves that grouping
    without needing a second sort here.

    RJ, 2026-09-14: "you did not add the filter to see the ones that need
    action where the bill is missing" - NEEDS_UPDATE (from the query) is
    1 for TWO different reasons that the account-level table previously
    collapsed into one `needs_update_count` (see build_terminated_period_
    mismatch_query's own `flagged` CTE docstring): (a) ID_BILL IS NULL -
    no bill at all was found dated this service's own termination date,
    nothing to correct, needs manual investigation; or (b) a bill WAS
    found but its ID_BILLING_PERIOD disagrees with TARGET_PERIOD while
    still ESTFAC0012 - the Generate button's UPDATE script can fix this
    one automatically. These need different filters because they need
    different analyst action, so this now splits the per-service `needs_
    update` flag into a `reason` ("missing_bill" / "period_mismatch" /
    None) and rolls that up into two separate account-level counts
    (`missing_bill_count`, `period_mismatch_count` - they sum to `needs_
    update_count`, kept as-is for backward compat with the existing
    "Needs action" filter/KPI card, which means "either reason").
    """
    accounts: dict[str, dict] = {}
    for r in rows:
        pf = diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM"))
        acct = accounts.get(pf)
        if acct is None:
            acct = {
                "id_payment_form": pf,
                "reference": diff_engine.cell_display(_da_col(r, "REFERENCE")),
                "target_period": diff_engine.cell_display(_da_col(r, "TARGET_PERIOD")),
                "complete": not bool(_da_col(r, "ACCOUNT_HAS_ISSUE")),
                "service_count": 0,
                "needs_update_count": 0,
                "missing_bill_count": 0,
                "period_mismatch_count": 0,
                # RJ, 2026-09-30: "an indicator to see immediately what is
                # the missing bill" + a filter on it - offered-service names
                # of the services with no final bill (e.g. ["Rate"]).
                "missing_services": [],
                "niss": [],  # RJ 2026-10-04: NISS of the account's services (export)
                "services": [],
            }
            accounts[pf] = acct
        niss = diff_engine.cell_display(_da_col(r, "NISS"))
        if niss and niss not in acct["niss"]:
            acct["niss"].append(niss)
        offered_service_id = _da_col(r, "ID_OFFERED_SERVICE")
        raw_id_bill = _da_col(r, "ID_BILL")
        needs_update = bool(_da_col(r, "NEEDS_UPDATE"))
        missing_bill = needs_update and raw_id_bill is None
        reason = "missing_bill" if missing_bill else ("period_mismatch" if needs_update else None)
        acct["service_count"] += 1
        if needs_update:
            acct["needs_update_count"] += 1
            if missing_bill:
                acct["missing_bill_count"] += 1
                name = _OFFERED_SERVICE_NAMES.get(offered_service_id) or f"Service {offered_service_id}"
                if name not in acct["missing_services"]:
                    acct["missing_services"].append(name)
            else:
                acct["period_mismatch_count"] += 1
        acct["services"].append({
            "id_offered_service": diff_engine.cell_display(offered_service_id),
            "offered_service_desc": _OFFERED_SERVICE_NAMES.get(offered_service_id, ""),
            "id_contracted_service": diff_engine.cell_display(_da_col(r, "ID_CONTRACTED_SERVICE")),
            "end_date": diff_engine.cell_display(_da_col(r, "END_DATE")),
            "niss": niss,
            "id_bill": diff_engine.cell_display(raw_id_bill),
            "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
            "billing_status": diff_engine.cell_display(_da_col(r, "BILLING_STATUS")),
            "needs_update": needs_update,
            "reason": reason,
        })
    return list(accounts.values())


# Case priority (RJ, 2026-09-30): "what is in case 1 should not be in 2, 3,
# 4, and case 4 should not have case 1, 2, 3" - i.e. an account belongs to
# the FIRST case that flags it: Case 1 (Stuck Bills + New Contract Match)
# > Case 2 > Case 3 > Case 4 (Unclassified). Each case's own detect (and
# Case 2's generate) removes the account ids of every higher case. These
# helpers return those id sets from the cases' own query builders
# (unlimited), same approach Case 4 already used.
def _biss_ids(result) -> set[str]:
    idx = [c.upper() for c in result.columns].index("ID_PAYMENT_FORM")
    return {diff_engine.cell_display(row[idx]) for row in result.rows}


def _biss_case1_sqls() -> list[str]:
    return [
        bill_issuance_validator.build_stuck_bills_query(limit=None),
        bill_issuance_validator.build_new_contract_match_query(limit=None),
    ]


def _biss_case2_sql() -> str:
    return bill_issuance_validator.build_terminated_period_mismatch_query(limit=None, days_back=None)


# RJ 2026-12-21: "if a case is detected already in a case, should not be detected again on the next case, 50002,
# 50003, 50004 and so on is prioritized to be detected first in the 5th case" - priority is now
# Case 5 (temp stops) > Case 1 > Case 2 > Case 3 > Case 4: Case 5's accounts are removed from every other case
# (detect AND generate). Light id-only query (~1.6 s) instead of Case 5's full ~50 s scan.
def _biss_case5_sql() -> str:
    return bill_issuance_validator.build_case5_account_ids_query()


# RJ 2026-12-28 Case 1.5 (previous period held, other service billed next period): priority 5 > 1 > 1.5 > 2 > 3 > 4
def _biss_case15_sql() -> str:
    from app.core import bill_issuance_case15
    return bill_issuance_case15.build_account_ids_query()


def _biss_split(conn, main_sql: str, groups: dict[str, list[str]]):
    """Main query + each group's id queries in one parallel batch -> (main_result, {group: id set})."""
    order = [(g, q) for g, qs in groups.items() for q in qs]
    results = _run_queries_parallel(conn, [main_sql] + [q for _, q in order])
    sets: dict[str, set[str]] = {g: set() for g in groups}
    for (g, _), r in zip(order, results[1:]):
        sets[g] |= _biss_ids(r)
    return results[0], sets


def _biss_pf(r) -> str:
    return diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM"))


def _biss_with_exclusions(conn, main_sql: str, exclusion_sqls: list[str]):
    """Query optimization (RJ 2026-10-02): runs a case's main query AND the
    higher cases' exclusion queries in one parallel batch (they are all
    independent SELECTs) instead of one after another. Returns
    (main_result, union of the exclusion queries' ID_PAYMENT_FORMs)."""
    results = _run_queries_parallel(conn, [main_sql] + exclusion_sqls)
    return results[0], set().union(*(_biss_ids(r) for r in results[1:]))


def _biss_case1_ids(conn) -> set[str]:
    return set().union(*(_biss_ids(r) for r in _run_queries_parallel(conn, _biss_case1_sqls())))


def _biss_case2_ids(conn) -> set[str]:
    return _biss_ids(mssql.run_query(conn, _biss_case2_sql()))


@app.post("/api/bill-issuance/case2/detect")
def bill_issuance_case2_detect(days_back: int | None = None, user: str = Depends(require_login)):
    """
    bill_issuance_validator.build_terminated_period_mismatch_query - see
    that function's own docstring for the full CTE chain and the
    2026-09-17 performance finding (index seeks defeated by N'...'
    literals against varchar columns - see app/core/sql_format.py).
    Stateless, same as Case 1 - every call re-runs the query fresh.

    Returns account-grouped rows (see _case2_group_rows_by_account) -
    the UI's primary table is one row per account with a drill-down for
    per-service detail, plus a `complete` flag per account so the
    frontend can filter Complete (every service's final bill already
    aligned) vs. Needs-action, per RJ's own redesign request.

    `days_back` (query param) overrides TERMINATED_PERIOD_LOOKBACK_DAYS_
    DEFAULT - pass 0 (falsy) to scan every Terminated service regardless
    of age (slower - see the query builder's own docstring for real
    scan-size numbers at no filter vs. a date-scoped one).
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    limit = bill_issuance_validator.TERMINATED_PERIOD_DEFAULT_LIMIT
    effective_days_back = days_back if days_back is not None else bill_issuance_validator.TERMINATED_PERIOD_LOOKBACK_DAYS_DEFAULT
    try:
        result, ex = _biss_split(
            conn,
            bill_issuance_validator.build_terminated_period_mismatch_query(
                limit=limit, days_back=effective_days_back or None,
            ),
            {"case5": [_biss_case5_sql()], "case1": _biss_case1_sqls(), "case15": [_biss_case15_sql()]},
        )
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    # RJ 2026-12-21: Case 5 first, then Case 1 - an account shows in one case only
    case5_ids = ex["case5"]
    case15_ids = ex["case15"] - case5_ids - ex["case1"]   # RJ 2026-12-28 Case 1.5
    case1_ids = ex["case1"] | case5_ids | case15_ids

    all_rows = [dict(zip(result.columns, r)) for r in result.rows]
    # Case priority: accounts already in Case 1 don't show in Case 2.
    rows = [r for r in all_rows if diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")) not in case1_ids]
    _all_pf = {diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")) for r in all_rows}
    excluded_case5 = len(_all_pf & case5_ids)
    excluded_case1 = len(_all_pf & (ex["case1"] - case5_ids))
    accounts = _case2_group_rows_by_account(rows)
    return {
        "excluded_case1_accounts": excluded_case1,
        "excluded_case5_accounts": excluded_case5,
        "excluded_case15_accounts": len(_all_pf & case15_ids),
        "accounts": accounts,
        "account_count": len(accounts),
        "accounts_needing_action": sum(1 for a in accounts if not a["complete"]),
        # RJ, 2026-09-14: wants to filter specifically to "the bill is
        # missing" accounts (missing_bill_count > 0) as distinct from
        # "needs action" in general (which also includes accounts that
        # only have a period mismatch, auto-fixable via Generate) - see
        # _case2_group_rows_by_account's own docstring for the reasoning.
        "accounts_with_missing_bill": sum(1 for a in accounts if a["missing_bill_count"] > 0),
        "possibly_truncated": len(rows) >= limit,
        "limit": limit,
        "days_back": effective_days_back or None,
    }


class BillIssuanceCase2GenerateRequest(BaseModel):
    # Optional subset of ID_PAYMENT_FORM (as display strings, same
    # round-tripped-through-the-browser convention as DateAnomalyCleanup
    # GenerateRequest.item_ids) the analyst checked on the Case 2 table -
    # empty means "every flagged account", same "no selection = act on
    # everything detected" default the Detect All -> bulk cleanup flow
    # uses when nothing's checked.
    id_payment_forms: list[str] = []
    program: str = script_generator.DEFAULT_AUDIT_PROGRAM
    clean: bool = False
    days_back: int | None = None
    # RJ 2026-09-30 sub-tabs: "missing_rate" = only the anomaly INSERTs,
    # "period_mismatch" = only the period UPDATEs, "" = both (as before).
    mode: str = ""


@app.post("/api/bill-issuance/case2/generate")
def bill_issuance_case2_generate(
    body: BillIssuanceCase2GenerateRequest, user: str = Depends(require_editor),
):
    """
    Generates the Case 2 UPDATE script (bill_issuance_validator.build_
    terminated_period_fix_script) - RJ's own words: "an update on the
    bill with different id_billing_period, but having same billing date
    should be created, the new billing_period will be the latest
    id_billing_period among the bills that are in pending validation in
    NOTICE_TMP or status invoicing in GCCOM_BILL... so you will add a
    button form me to generate the update script".

    Re-runs build_terminated_period_mismatch_query fresh right before
    generating - the same "re-verify at generate time" pattern every
    other Generate route in this app uses (date_anomaly's detect-all
    cleanup, batch, etc) - rather than trusting whatever the analyst's
    browser last rendered, since the detect snapshot may be stale by the
    time Generate is clicked. Keeps only NEEDS_UPDATE rows, optionally
    scoped to id_payment_forms.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    program = body.program.strip()
    if not program:
        raise HTTPException(status_code=400, detail="Jira / Program # is required.")

    scope = None
    if body.id_payment_forms:
        scope = {str(x).strip() for x in body.id_payment_forms if str(x).strip()}

    limit = bill_issuance_validator.TERMINATED_PERIOD_DEFAULT_LIMIT
    effective_days_back = body.days_back if body.days_back is not None else bill_issuance_validator.TERMINATED_PERIOD_LOOKBACK_DAYS_DEFAULT
    try:
        result, case1_ids = _biss_with_exclusions(
            conn,
            bill_issuance_validator.build_terminated_period_mismatch_query(
                limit=limit, days_back=effective_days_back or None,
            ),
            [_biss_case5_sql()] + _biss_case1_sqls() + [_biss_case15_sql()],
        )
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    # Case priority: never script an account that belongs to Case 5 (RJ 2026-12-21) or Case 1.
    rows = [dict(zip(result.columns, r)) for r in result.rows]
    rows = [r for r in rows if diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")) not in case1_ids]
    updates = []
    # RJ, 2026-09-30: a Rate service (176) with NO bill on its termination
    # date gets the GCCOM_ANOMALOUS + GCCOM_DETECTED_ANOMALY INSERTs instead
    # of being skipped with a warning.
    missing_rate: dict[str, dict] = {}
    for r in rows:
        if not _da_col(r, "NEEDS_UPDATE"):
            continue
        pf = _da_col(r, "ID_PAYMENT_FORM")
        if scope is not None and str(pf) not in scope:
            continue
        id_bill = _da_col(r, "ID_BILL")
        cs_id = _da_col(r, "ID_CONTRACTED_SERVICE")
        if id_bill is None and _da_col(r, "ID_OFFERED_SERVICE") == bill_issuance_validator.OFFERED_SERVICE_RATE and cs_id is not None:
            if body.mode != "period_mismatch":
                missing_rate[str(cs_id)] = {"reference": diff_engine.cell_display(_da_col(r, "REFERENCE"))}
            continue
        if body.mode == "missing_rate" or (body.mode == "period_mismatch" and id_bill is None):
            continue
        updates.append((id_bill, _da_col(r, "TARGET_PERIOD")))

    anomaly_result = None
    if missing_rate:
        try:
            ctx = mssql.run_query(conn, bill_issuance_validator.build_missing_rate_bill_context_query(missing_rate.keys()))
        except mssql.ConnectionError_ as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        services = []
        for cr in (dict(zip(ctx.columns, x)) for x in ctx.rows):
            cs_id = str(_da_col(cr, "ID_CONTRACTED_SERVICE"))
            services.append({
                "id_contracted_service": cs_id,
                "id_payment_form": _da_col(cr, "ID_PAYMENT_FORM"),
                "reference": missing_rate.get(cs_id, {}).get("reference"),
                "id_billing_service": _da_col(cr, "ID_BILLING_SERVICE"),
                "cod_periodicity": _da_col(cr, "COD_PERIODICITY"),
                "bill_serv_status": _da_col(cr, "BILL_SERV_STATUS"),
                "termination_date": _da_col(cr, "TERMINATION_DATE"),
                "last_billing_date": _da_col(cr, "LAST_BILLING_DATE"),
                "last_billing_source": _da_col(cr, "LAST_BILLING_SOURCE"),
            })
        anomaly_result = bill_issuance_validator.build_missing_rate_anomaly_script(services, clean=body.clean)

    if not updates and not (anomaly_result and anomaly_result.anomaly_count):
        raise HTTPException(status_code=400, detail="No bills need a billing-period update and no missing Rate bills need an anomaly.")

    fix_result = bill_issuance_validator.build_terminated_period_fix_script(
        updates, program=program, clean=body.clean,
    )
    if anomaly_result is not None:
        # Rate-only selection: no period-update section, just the anomaly INSERTs.
        fix_result.sql_text = (
            anomaly_result.sql_text if not updates
            else fix_result.sql_text.rstrip("\n") + "\n\n" + anomaly_result.sql_text
        )
        fix_result.statement_count += 2 * anomaly_result.anomaly_count
        fix_result.warnings.extend(anomaly_result.warnings)

    try:
        script_history.record_script(
            config.internal_db_path,
            username=user,
            kind=script_history.KIND_BILL_ISSUANCE,
            schema_name="",
            table_name=f"Bill Issuance Case 2 ({len(updates)} bill(s))",
            program=program,
            statement_count=fix_result.statement_count,
            warning_count=fix_result.warning_count,
            sql_text=fix_result.sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        pass

    return {
        "sql_text": fix_result.sql_text,
        "update_count": fix_result.update_count,
        "anomaly_count": anomaly_result.anomaly_count if anomaly_result else 0,
        "warnings": fix_result.warnings,
    }


# Case 3 (RJ, 2026-09-14) - "All Contract Status - Bills Complete". See
# app/core/bill_issuance_validator.py's Case 3 comment block (above
# CONTRACT_STATUS_ACTIVE) for RJ's own verbatim starting SQL and the
# per-period/optimization reasoning. Read-only/informational - unlike
# Case 1/2 this finds accounts where billing is ALREADY complete for a
# period, so there's nothing to generate an UPDATE script for; just a
# detect route.
@app.post("/api/bill-issuance/case3/detect")
def bill_issuance_case3_detect(
    year: int = bill_issuance_validator.ALL_CONTRACT_STATUS_DEFAULT_YEAR,
    billing_period_id: str | None = None,
    with_active_contract: str | None = None,
    user: str = Depends(require_login),
):
    """
    bill_issuance_validator.build_bills_complete_query - see that
    function's own docstring for the full CTE chain.

    `year` scopes to every GCCOM_BILLING_PERIOD row in that calendar year
    (RJ, 2026-09-14: "repeat this for all the billing period of 2026...
    use the billing period 1 by 1 to obtain the correct result") - default
    2026, the year RJ asked for, but left open so this doesn't need a code
    change once 2027 periods exist.

    `billing_period_id` (optional, from the frontend's own period filter)
    narrows to just that one period instead of the whole year - passed
    straight through as build_bills_complete_query's billing_period_ids
    (single-element list).

    `with_active_contract` (optional query param, "yes"/"no") filters to
    just that WITH_ACTIVE_CONTRACT value; anything else (including absent)
    means no filter - both shown.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    active_filter: bool | None = None
    if with_active_contract and with_active_contract.strip().lower() == "yes":
        active_filter = True
    elif with_active_contract and with_active_contract.strip().lower() == "no":
        active_filter = False

    period_ids = [billing_period_id] if billing_period_id else None
    limit = bill_issuance_validator.ALL_CONTRACT_STATUS_DEFAULT_LIMIT
    try:
        result, higher_ids = _biss_with_exclusions(
            conn,
            bill_issuance_validator.build_bills_complete_query(
                year=year if not period_ids else None,
                billing_period_ids=period_ids,
                with_active_contract=active_filter,
                limit=limit,
            ),
            [_biss_case5_sql()] + _biss_case1_sqls() + [_biss_case15_sql(), _biss_case2_sql()],   # RJ 2026-12-21: Case 5 first
        )
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    all_rows = [dict(zip(result.columns, r)) for r in result.rows]
    # Case priority: accounts already in Case 5 (temp stop, RJ 2026-12-21), Case 1 or Case 2 don't show in Case 3.
    rows = [r for r in all_rows if diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")) not in higher_ids]
    excluded_higher = len({diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")) for r in all_rows} & higher_ids)
    out_rows = [
        {
            "reference": diff_engine.cell_display(_da_col(r, "REFERENCE")),
            "id_payment_form": diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")),
            "contracted_services": diff_engine.cell_display(_da_col(r, "CONTRACTED_SERVICES")),
            "bills": diff_engine.cell_display(_da_col(r, "BILLS")),
            "missing_bills": diff_engine.cell_display(_da_col(r, "MISSING_BILLS")),
            "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
            "billing_period_name": diff_engine.cell_display(_da_col(r, "BILLING_PERIOD_NAME")),
            "with_active_contract": diff_engine.cell_display(_da_col(r, "WITH_ACTIVE_CONTRACT")),
        }
        for r in rows
    ]
    return {
        "rows": out_rows,
        "excluded_higher_case_accounts": excluded_higher,
        "row_count": len(out_rows),
        "account_count": len({r["id_payment_form"] for r in out_rows}),
        "with_active_contract_count": sum(1 for r in out_rows if r["with_active_contract"] == "YES"),
        "possibly_truncated": len(out_rows) >= limit,
        "limit": limit,
        "year": year,
    }


class BillIssuanceReleaseCompleteRequest(BaseModel):
    case: str                              # "case2" | "case3"
    id_payment_forms: list[str] = []       # optional subset (visible / selected); empty = every complete account
    days_back: int | None = None           # case2 scope, same as its detect
    year: int = bill_issuance_validator.ALL_CONTRACT_STATUS_DEFAULT_YEAR  # case3 scope
    billing_period_id: str | None = None
    with_active_contract: str | None = None
    program: str = bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_PROGRAM
    audit_user: str = bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_USER
    clean: bool = False


@app.post("/api/bill-issuance/release-complete")
def bill_issuance_release_complete(body: BillIssuanceReleaseCompleteRequest, user: str = Depends(require_editor)):
    """RJ 2026-10-04: Case 2 / Case 3 release script, COMPLETE accounts
    only (RJ's own UPDATE GCCOM_NOTICE_TMP template). Re-runs the case's
    detection fresh so only accounts that are complete right now are
    released; a requested id not complete any more is reported, not used."""
    if body.case == "case2":
        data = bill_issuance_case2_detect(days_back=body.days_back, user=user)
        complete = [str(a["id_payment_form"]) for a in data["accounts"] if a.get("complete")]
        label = "Case 2 (Terminated Account Period Mismatch)"
    elif body.case == "case3":
        data = bill_issuance_case3_detect(year=body.year, billing_period_id=body.billing_period_id,
                                          with_active_contract=body.with_active_contract, user=user)
        complete = list(dict.fromkeys(str(r["id_payment_form"]) for r in data["rows"]))
        label = "Case 3 (All Contract Status - Bills Complete)"
    elif body.case == "case5":
        # RJ 2026-11-08: "i want to know if they can be released, checking the service and the bill
        # generated are complete" - Case 5 accounts whose every billable service has its bill
        data = bill_issuance_case5_detect(user=user)
        complete = [str(r["id_payment_form"]) for r in data["rows"] if str(r.get("release_ready")) == "1"]
        label = "Case 5 (Temp Stop PCAL - services complete)"
    else:
        raise HTTPException(status_code=400, detail="case must be 'case2', 'case3' or 'case5'.")
    requested = [str(x).strip() for x in body.id_payment_forms if str(x).strip()]
    if requested:
        cset = set(complete)
        skipped = [p for p in requested if p not in cset]
        ids = [p for p in requested if p in cset]
    else:
        skipped, ids = [], complete
    script = bill_issuance_validator.build_release_by_account_script(
        ids, case_label=label, program=body.program, user=body.audit_user, clean=body.clean)
    warnings = list(script.warnings)
    if body.case == "case3" and data.get("possibly_truncated"):
        warnings.append(f"Case 3 scan hit its {data.get('limit')} row limit - narrow by billing period to be sure every account is included.")
    if skipped:
        warnings.append(f"{len(skipped)} selected account(s) are not complete any more and were left out.")
    if script.bill_count:
        _record_script(user, script_history.KIND_RELEASE, f"{label} release ({script.bill_count} account(s))",
                       body.program, script.sql_text, script.bill_count, len(warnings))
    return {"sql_text": script.sql_text, "account_count": script.bill_count, "skipped": skipped, "warnings": warnings}


@app.get("/api/bill-issuance/case3/billing-periods")
def bill_issuance_case3_billing_periods(
    year: int = bill_issuance_validator.ALL_CONTRACT_STATUS_DEFAULT_YEAR,
    user: str = Depends(require_login),
):
    """
    Powers the Case 3 period-filter dropdown - every GCCOM_BILLING_PERIOD
    row for `year`, so the frontend can offer "January 2026", "February
    2026", etc. instead of a raw ID_BILLING_PERIOD. Read-only, no
    app/core query builder needed for a plain lookup like this (same
    convention as RECENT_BILLING_PERIODS_SQL in bulk_checker.py).
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    sql = (
        f"SELECT {bill_issuance_validator.BILLING_PERIOD_ID_COLUMN}, "
        f"{bill_issuance_validator.BILLING_PERIOD_NAME_COLUMN} "
        f"FROM {bill_issuance_validator.BILL_SCHEMA}.{bill_issuance_validator.BILLING_PERIOD_TABLE} "
        f"WHERE YEAR({bill_issuance_validator.BILLING_PERIOD_YEAR_COLUMN}) = {int(year)} "
        f"ORDER BY {bill_issuance_validator.BILLING_PERIOD_ID_COLUMN}"
    )
    try:
        result = mssql.run_query(conn, sql)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [dict(zip(result.columns, r)) for r in result.rows]
    return {
        "periods": [
            {
                "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
                "period_name": diff_engine.cell_display(_da_col(r, "PERIOD_NAME")),
            }
            for r in rows
        ],
    }


# Case 4 (RJ, 2026-09-14, same day) - "Unclassified": every account that's
# pending validation (same NOTICE_TMP/ESTFAC0012 gate Case 1/2/3 all use)
# but that NONE of Case 1/2/3 actually flagged. See app/core/bill_
# issuance_validator.py's Case 4 comment block (above UNCLASSIFIED_
# DEFAULT_LIMIT) for the full design rationale: rather than re-deriving
# Case 1/2/3's own business rules here, this route calls their own query
# builders directly (unlimited) to get each Case's real account-ID set,
# then excludes those accounts from build_unclassified_query's general
# pending universe - guaranteeing Case 4 can never disagree with what
# Case 1/2/3 themselves flag, and extends cleanly to a future Case 5 (add
# its own account-ID set to `excluded_ids` below, nothing else changes).
# Read-only/informational, same as Case 3 - "Unclassified" isn't itself
# something to generate an UPDATE script for (each account here needs its
# own investigation, which is the entire point of surfacing it), so this
# only has a detect route + an Excel export, no generate route.
#
# RJ, 2026-09-14 (later same day, asked directly): "was this new rule
# considered in case for unclassified?" - Case 1's own New Contract Match
# addition (a same-tab addition, not a new numbered Case) had NOT been
# added to `excluded_ids` below when it shipped, so its 656 live matches
# were silently still showing up as Unclassified. Fixed - build_new_
# contract_match_query is now a fifth exclusion source. Any FUTURE
# addition to the Case 1 tab (numbered Case or not) needs the same manual
# step: add its own account-ID set to `excluded_ids` here.
def _case4_group_rows_by_account(rows: list[dict]) -> list[dict]:
    """
    Groups build_unclassified_query's per-bill rows into one object per
    account (ID_PAYMENT_FORM) - RJ's own words for Case 4: "Make it look
    like case 2, where there is a drill down on the bills and just
    showing the accounts on the row". Unlike Case 2, there's no NEEDS_
    UPDATE/complete concept here - every bill in the input is already
    "currently issuing and unexplained by any other Case", so each
    account object just carries its REFERENCE, a `bill_count`, and a
    `bills` list (one entry per pending bill) for the drill-down. Row
    order from the query is already REFERENCE, ID_BILLING_PERIOD - dict
    insertion order preserves that grouping without a second sort here.
    """
    accounts: dict[str, dict] = {}
    for r in rows:
        pf = diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM"))
        acct = accounts.get(pf)
        if acct is None:
            acct = {
                "id_payment_form": pf,
                "reference": diff_engine.cell_display(_da_col(r, "REFERENCE")),
                "bill_count": 0,
                "bills": [],
            }
            accounts[pf] = acct
        acct["bill_count"] += 1
        acct["bills"].append({
            "id_bill": diff_engine.cell_display(_da_col(r, "ID_BILL")),
            "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
            "bill_type": diff_engine.cell_display(_da_col(r, "BILL_TYPE")),
            "offered_service_desc": diff_engine.cell_display(_da_col(r, "OFFERED_SERVICE_DESC")),
            "billing_status_desc": diff_engine.cell_display(_da_col(r, "BILLING_STATUS_DESC")),
            "billing_date": diff_engine.cell_display(_da_col(r, "BILLING_DATE")),
        })
    return list(accounts.values())


# RJ 2026-12-28 "add case 1.5 tab": app/core/bill_issuance_case15.py
def _biss_case15_rows(conn) -> tuple[list[dict], int, int]:
    """(rows of the case, accounts left out because Case 5 / Case 1 has them, elapsed ms)."""
    from app.core import bill_issuance_case15
    t0 = time.time()
    results = _run_queries_parallel(conn, [bill_issuance_case15.build_detect_query(), _biss_case5_sql()] + _biss_case1_sqls())
    higher = set().union(*(_biss_ids(r) for r in results[1:]))
    found = _row_dicts(results[0])
    rows = [r for r in found if diff_engine.cell_display(r.get("id_payment_form")) not in higher]
    left_out = len({diff_engine.cell_display(r.get("id_payment_form")) for r in found} & higher)
    return bill_issuance_case15.shape_rows(rows), left_out, round((time.time() - t0) * 1000)


@app.post("/api/bill-issuance/case15/detect")
def bill_issuance_case15_detect(user: str = Depends(require_login)):
    from app.core import bill_issuance_case15
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        rows, left_out, ms = _biss_case15_rows(conn)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"rows": rows, **bill_issuance_case15.summarize(rows), "excluded_accounts": left_out, "elapsed_ms": ms}


class BillIssuanceCase15GenerateRequest(BaseModel):
    keys: list[str] = []            # "<ID_PAYMENT_FORM>-<ID_BILLING_PERIOD>"
    program: str = bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_PROGRAM
    audit_user: str = bill_issuance_validator.RELEASE_SCRIPT_DEFAULT_USER
    clean: bool = False


@app.post("/api/bill-issuance/case15/generate")
def bill_issuance_case15_generate(body: BillIssuanceCase15GenerateRequest, user: str = Depends(require_editor)):
    """Re-reads live: only the selected account periods that are still in the case go in."""
    from app.core import bill_issuance_case15
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    wanted = {str(k).strip() for k in body.keys if str(k).strip()}
    if not wanted:
        raise HTTPException(status_code=400, detail="Select at least one period.")
    try:
        rows, _left_out, _ms = _biss_case15_rows(conn)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    selected = [r for r in rows if r["key"] in wanted]
    if not selected:
        raise HTTPException(status_code=400, detail="None of the selected periods is held any more - scan again.")
    program = body.program.strip() or bill_issuance_case15.DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or bill_issuance_case15.DEFAULT_USER
    sql_text, rollback, counts = bill_issuance_case15.build_release_script(selected, program=program, user=audit_user, clean=body.clean)
    _record_script(user, script_history.KIND_RELEASE, f"Bill Issuance Case 1.5 release ({counts['accounts']} account(s))",
                   program, sql_text, sql_text.count(";"), sum(1 for r in selected if not r["ready"]))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Bill Issuance Case 1.5 release",
                   program, rollback, statements=rollback.count(";"))
    return {"sql": sql_text, "rollback_sql": rollback, **counts, "gone": len(wanted) - len(selected)}


@app.post("/api/bill-issuance/case5/detect")
def bill_issuance_case5_detect(user: str = Depends(require_login)):
    """RJ 2026-11-08: Case 5 - Temp Stop PCAL (5002NOTEMP) analysis, read only
    (bill_issuance_validator.build_case5_temp_stop_query + case5_main_issue)."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    try:
        res = mssql.run_query(conn, bill_issuance_validator.build_case5_temp_stop_query(), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    checks = {k: 0 for k, _ in bill_issuance_validator.CASE5_ISSUES}
    issues: dict[str, int] = {}
    segments: dict[str, int] = {}
    for r in rows:
        r["main_issue"] = bill_issuance_validator.case5_main_issue(r)
        issues[r["main_issue"]] = issues.get(r["main_issue"], 0) + 1
        segments[str(r.get("segment"))] = segments.get(str(r.get("segment")), 0) + 1
        for k in checks:
            if str(r.get(k) or "0").replace(",", "") not in ("0", ""):
                checks[k] += 1
    return {"rows": rows, "account_count": len(rows),
            "notice_count": sum(int(str(r.get("notices") or 0).replace(",", "") or 0) for r in rows),
            "issues": issues, "segments": segments, "checks": checks,
            # RJ 2026-11-08: release readiness = every billable service has its bill for the period
            "ready_count": sum(1 for r in rows if str(r.get("release_ready")) == "1"),
            "ready_clean_count": sum(1 for r in rows if str(r.get("release_ready")) == "1"
                                     and r["main_issue"] == bill_issuance_validator.CASE5_NO_ISSUE),
            "check_labels": dict(bill_issuance_validator.CASE5_ISSUES),
            "no_issue_label": bill_issuance_validator.CASE5_NO_ISSUE,
            "seconds": round(time.time() - t0, 1)}


@app.post("/api/bill-issuance/case4/detect")
def bill_issuance_case4_detect(user: str = Depends(require_login)):
    """
    Computes Case 4 "Unclassified" - see the module-level design comment
    just above and app/core/bill_issuance_validator.py's own Case 4
    comment block. Five live queries per call (Case 1 Stuck Bills, Case
    1's own New Contract Match, Case 2, Case 3 - each unlimited - plus
    build_unclassified_query itself, also unlimited) - confirmed live
    (2026-09-14) the original four each ran in ~1-1.6s, so a full Case 4
    scan costs a few seconds, acceptable for an on-demand button click
    rather than something polled/auto-run.

    RJ, 2026-09-14 (asked directly): "was this new rule considered in
    case for unclassified?" - it hadn't been: New Contract Match (build_
    new_contract_match_query) was added to the Case 1 tab AFTER this
    route was first built, and this route's own exclusion set was never
    updated to call it, so every account it matches (656 live at the
    time this was caught) was silently still showing up as "Unclassified"
    even though Case 1 now explains it. Fixed by adding it as a fifth
    exclusion source, same as Case 1/2/3 - this is exactly the "any other
    case that we will add in the future" scenario the module's own Case 4
    design comment already anticipated, just missed in practice for a
    same-tab addition that isn't a new numbered Case.

    Case 3's own account set is scoped to ALL_CONTRACT_STATUS_DEFAULT_
    YEAR (2026, the year RJ's Case 3 tab itself defaults to) - if a
    future year needs its own Case 3 scan, this route's Case 3 exclusion
    would need widening to match, same as Case 3's own tab would.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    try:
        # Query optimization (RJ 2026-10-02 "optimize all the queries"): the
        # five SELECTs are independent, so they run in parallel (one
        # connection each) - same SQL, same results, wait = slowest one
        # instead of the sum (live: ~14s -> ~6s).
        (case1_result, new_contract_match_result, case2_result, case3_result,
         unclassified_result, case5_result, case15_result) = _run_queries_parallel(conn, [
            bill_issuance_validator.build_stuck_bills_query(limit=None),
            bill_issuance_validator.build_new_contract_match_query(limit=None),
            bill_issuance_validator.build_terminated_period_mismatch_query(limit=None, days_back=None),
            bill_issuance_validator.build_bills_complete_query(
                year=bill_issuance_validator.ALL_CONTRACT_STATUS_DEFAULT_YEAR, limit=None,
            ),
            bill_issuance_validator.build_unclassified_query(limit=None),
            _biss_case5_sql(),   # RJ 2026-12-21: Case 5 (temp stops) has priority over every case
            _biss_case15_sql(),  # RJ 2026-12-28
        ])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    def _account_ids(result) -> set[str]:
        idx = result.columns.index("ID_PAYMENT_FORM")
        return {diff_engine.cell_display(row[idx]) for row in result.rows}

    excluded_ids = (
        _account_ids(case5_result)
        | _account_ids(case15_result)
        | _account_ids(case1_result)
        | _account_ids(new_contract_match_result)
        | _account_ids(case2_result)
        | _account_ids(case3_result)
    )

    all_rows = [dict(zip(unclassified_result.columns, r)) for r in unclassified_result.rows]
    rows = [r for r in all_rows if diff_engine.cell_display(_da_col(r, "ID_PAYMENT_FORM")) not in excluded_ids]

    limit = bill_issuance_validator.UNCLASSIFIED_DEFAULT_LIMIT
    possibly_truncated = len(all_rows) >= limit
    accounts = _case4_group_rows_by_account(rows)
    return {
        "accounts": accounts,
        "account_count": len(accounts),
        "bill_count": len(rows),
        "case1_account_count": len(_account_ids(case1_result)),
        "new_contract_match_account_count": len(_account_ids(new_contract_match_result)),
        "case2_account_count": len(_account_ids(case2_result)),
        "case3_account_count": len(_account_ids(case3_result)),
        "case5_account_count": len(_account_ids(case5_result)),   # RJ 2026-12-21
        "possibly_truncated": possibly_truncated,
        "limit": limit,
    }


class BillIssuanceCase4ExportRow(BaseModel):
    """
    One row of whatever Case 4's account table currently has VISIBLE - a
    flat, account-level shape (like BillIssuanceExportRow), so this
    endpoint never re-derives Case 4's own grouping/exclusion logic
    server-side. `offered_services` and `billing_periods` are already
    comma-joined by the frontend before it sends the request.
    """

    reference: str = ""
    id_payment_form: str = ""
    bill_count: str = ""
    offered_services: str = ""
    billing_periods: str = ""


class BillIssuanceCase4ExportXlsxRequest(BaseModel):
    rows: list[BillIssuanceCase4ExportRow]


@app.post("/api/bill-issuance/case4/export-xlsx")
def bill_issuance_case4_export_xlsx(body: BillIssuanceCase4ExportXlsxRequest, user: str = Depends(require_login)):
    """
    Excel counterpart to Case 4's client-side CSV export - RJ's own
    request for Case 4 explicitly included "export to excel" (unlike
    Case 2/3, which only ever got a CSV button). Same round-trip-through-
    openpyxl pattern as bill_issuance_export_xlsx (Case 1) above.
    """
    if not body.rows:
        raise HTTPException(status_code=400, detail="No rows to export.")

    wb = Workbook()
    ws = wb.active
    ws.title = "Bill Issuance Case 4"
    headers = ["Account", "Payment Form ID", "Bill Count", "Services", "Billing Periods"]
    ws.append(headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    for r in body.rows:
        ws.append([r.reference, r.id_payment_form, r.bill_count, r.offered_services, r.billing_periods])
    widths = [16, 16, 12, 30, 24]
    for i, width in enumerate(widths, start=1):
        ws.column_dimensions[ws.cell(row=1, column=i).column_letter].width = width
    ws.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="bill_issuance_case4.xlsx"'},
    )


# ---------------------------------------------------------------------
# Incorrect Billing Period ("RATE INCORRECT BILLING PERIOD") - RJ,
# 2026-09-23, own SQL - see app/core/incorrect_billing_period.py's module
# docstring for the full query provenance and the correction script's own
# exact template.
# ---------------------------------------------------------------------
def _group_rows_by_offered_service(rows: list[dict]) -> list[dict]:
    """
    Groups build_detect_query's flat rows into one object per ID_OFFERED_
    SERVICE - RJ's own words: "Group it with id_offered_service, and can
    be filtered with ID_OFFERED_SERVICE description". Row order from the
    query is already CS.ID_OFFERED_SERVICE, AN.ID_ANOMALOUS (see that
    function's own ORDER BY), so dict insertion order preserves the
    grouping without a second sort here - same convention as
    _case2_group_rows_by_account.
    """
    groups: dict[Any, dict] = {}
    for r in rows:
        key = diff_engine.cell_display(_da_col(r, "ID_OFFERED_SERVICE"))
        g = groups.get(key)
        if g is None:
            g = {
                "id_offered_service": key,
                "offered_service_desc": diff_engine.cell_display(_da_col(r, "OFFERED_SERVICE_DESC")) or "",
                "anomalies": [],
            }
            groups[key] = g
        g["anomalies"].append({
            "id_anomalous": diff_engine.cell_display(_da_col(r, "ID_ANOMALOUS")),
            "anomalous_status": diff_engine.cell_display(_da_col(r, "ANOMALOUS_STATUS")),
            "account": diff_engine.cell_display(_da_col(r, "ACCOUNT")),
            "niss": diff_engine.cell_display(_da_col(r, "NISS")),
            "last_billing_date": diff_engine.cell_display(_da_col(r, "LAST_BILLING_DATE")),
            "billing_date": diff_engine.cell_display(_da_col(r, "BILLING_DATE")),
            "id_billing_period": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
            "id_item_to_bill": diff_engine.cell_display(_da_col(r, "ID_ITEM_TO_BILL")),
            "item_status": diff_engine.cell_display(_da_col(r, "ITEM_STATUS")),
            "id_reading": diff_engine.cell_display(_da_col(r, "ID_READING")),
            "read_status": diff_engine.cell_display(_da_col(r, "READ_STATUS")),
            "reading_type": diff_engine.cell_display(_da_col(r, "READING_TYPE")),
            "ready_usage": diff_engine.cell_display(_da_col(r, "READY_USAGE")),
            "reading_prev_date": diff_engine.cell_display(_da_col(r, "READING_PREV_DATE")),
            "reading_date": diff_engine.cell_display(_da_col(r, "READING_DATE")),
            "niss_at_reading": diff_engine.cell_display(_da_col(r, "NISS_AT_READING")),
        })
    return list(groups.values())


@app.post("/api/incorrect-billing-period/detect")
def incorrect_billing_period_detect(user: str = Depends(require_login)):
    """
    incorrect_billing_period.build_detect_query - see that function's own
    docstring and the module docstring for RJ's exact SQL and business
    reasoning. Stateless - every call re-runs the query fresh.

    Returns offered-service-grouped rows (see _group_rows_by_offered_
    service) - the UI's primary table is one section per ID_OFFERED_
    SERVICE (with its human-readable description), each holding the
    anomalies for that service.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    limit = incorrect_billing_period.DETECT_DEFAULT_LIMIT
    try:
        result = mssql.run_query(conn, incorrect_billing_period.build_detect_query(limit=limit))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = [dict(zip(result.columns, r)) for r in result.rows]
    groups = _group_rows_by_offered_service(rows)
    return {
        "groups": groups,
        "anomaly_count": len(rows),
        "possibly_truncated": len(rows) >= limit,
        "limit": limit,
    }


class IncorrectBillingPeriodGenerateRequest(BaseModel):
    # Required, not optional like Case 2's id_payment_forms - RJ's own
    # words: "can generate script base on the selected anomalies from the
    # list only", i.e. there is no "nothing checked = act on everything
    # detected" default here.
    anomaly_ids: list[str] = []
    program: str = incorrect_billing_period.CORRECTION_SCRIPT_DEFAULT_PROGRAM
    audit_user: str = incorrect_billing_period.CORRECTION_SCRIPT_DEFAULT_USER
    clean: bool = False


@app.post("/api/incorrect-billing-period/generate")
def incorrect_billing_period_generate(
    body: IncorrectBillingPeriodGenerateRequest, user: str = Depends(require_editor),
):
    """
    Generates the correction script (incorrect_billing_period.build_
    correction_script) - RJ's own exact UPDATE template, cancelling only
    the ID_ANOMALOUS values the analyst checked on the detect list.

    Re-runs build_detect_query fresh right before generating (same "re-
    verify at generate time" pattern every other Generate route in this
    app uses) rather than trusting anomaly_ids' types as given by the
    browser - the native ID_ANOMALOUS value from the fresh row is what
    actually gets passed to build_correction_script, so the browser's
    strings never need coercing to match the DB column's real type.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    program = body.program.strip() or incorrect_billing_period.CORRECTION_SCRIPT_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or incorrect_billing_period.CORRECTION_SCRIPT_DEFAULT_USER

    scope = {str(x).strip() for x in body.anomaly_ids if str(x).strip()}
    if not scope:
        raise HTTPException(status_code=400, detail="Select at least one anomaly to correct.")

    limit = incorrect_billing_period.DETECT_DEFAULT_LIMIT
    try:
        result = mssql.run_query(conn, incorrect_billing_period.build_detect_query(limit=limit))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = [dict(zip(result.columns, r)) for r in result.rows]
    seen: set[str] = set()
    anomaly_ids = []
    for r in rows:
        aid = _da_col(r, "ID_ANOMALOUS")
        if str(aid) in scope and str(aid) not in seen:
            seen.add(str(aid))
            anomaly_ids.append(aid)

    if not anomaly_ids:
        raise HTTPException(status_code=400, detail="None of the selected anomalies are still detected.")

    fix_result = incorrect_billing_period.build_correction_script(
        anomaly_ids, program=program, user=audit_user, clean=body.clean,
    )

    try:
        script_history.record_script(
            config.internal_db_path,
            username=user,
            kind=script_history.KIND_INCORRECT_BILLING_PERIOD,
            schema_name="",
            table_name=f"Incorrect Billing Period ({len(anomaly_ids)} anomaly(ies))",
            program=program,
            statement_count=1,
            warning_count=fix_result.warning_count,
            sql_text=fix_result.sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        pass

    return {
        "sql_text": fix_result.sql_text,
        "anomaly_count": fix_result.anomaly_count,
        "warnings": fix_result.warnings,
    }


# ---------------------------------------------------------------------
# Reading Validation/Modif - RJ, 2026-09-23, own SQL - see app/core/
# reading_validation.py's module docstring for the full query provenance.
# Phase 1 scope only (RJ: "this is the main query for now"): display,
# filter, sort. No UPDATE/MODIF capability yet despite the menu's own
# name - require_login only, same as every other read-heavy page here.
# ---------------------------------------------------------------------
def _rv_row(result) -> list[dict]:
    return [dict(zip(result.columns, r)) for r in result.rows]


class ReadingValidationSearchAccountRequest(BaseModel):
    account_number: str


@app.post("/api/reading-validation/search-account")
def reading_validation_search_account(
    body: ReadingValidationSearchAccountRequest, user: str = Depends(require_login),
):
    """
    reading_validation.build_account_niss_query - RJ: "we will add a
    search by account, which will lead to create 2 tabs, we expect to
    have 1 or 2 niss for this, either water or electricity". Returns one
    entry per distinct sector supply under this account, so the frontend
    can open one tab per entry (each tab then calls the detect route
    below with that entry's id_sector_supply).
    """
    account_number = body.account_number.strip()
    if not account_number:
        raise HTTPException(status_code=400, detail="Account number is required.")
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, reading_validation.build_account_niss_query(account_number))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = _rv_row(result)
    supplies: dict[Any, dict] = {}
    for r in rows:
        sid = _da_col(r, "ID_SECTOR_SUPPLY")
        if sid in supplies:
            continue
        supplies[sid] = {
            "id_sector_supply": diff_engine.cell_display(sid),
            "niss": diff_engine.cell_display(_da_col(r, "NISS")),
            "offered_service_desc": diff_engine.cell_display(_da_col(r, "OFFERED_SERVICE_DESC")) or "",
            "contract_status": diff_engine.cell_display(_da_col(r, "CONTRACT_STATUS")),
        }
    return {"account_number": account_number, "supplies": list(supplies.values())}


class ReadingValidationDetectRequest(BaseModel):
    id_sector_supply: str = ""
    niss: str = ""
    id_measuring_point: str = ""
    id_device: str = ""


@app.post("/api/reading-validation/detect")
def reading_validation_detect(body: ReadingValidationDetectRequest, user: str = Depends(require_login)):
    """
    reading_validation.build_readings_query - every reading for one
    sector supply, filtered primarily by GCCOM_SECTOR_SUPPLY.NISS or the
    raw ID_SECTOR_SUPPLY (either works - if only a NISS is given, it's
    resolved to its ID_SECTOR_SUPPLY first with a small lookup query, no
    app/core builder needed for a plain lookup like this, same convention
    as bill_issuance_case3_billing_periods). Billing period, reading date
    range, reading type, read status, and consumption type filters are
    NOT applied here - they're applied client-side against this route's
    full result set, same "detect once, filter/sort client-side" pattern
    Incorrect Billing Period and Detect All already use, since a single
    supply's own reading history is never large enough to need a second
    server round-trip per filter change.
    """
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")

    id_sector_supply_raw = body.id_sector_supply.strip()
    niss = body.niss.strip()
    if not id_sector_supply_raw and not niss:
        raise HTTPException(status_code=400, detail="Sector supply (or NISS) is required.")

    try:
        if not id_sector_supply_raw:
            lookup = mssql.run_query(
                conn,
                f"SELECT ID_SECTOR_SUPPLY FROM {reading_validation.SECTOR_SUPPLY_TABLE} "
                f"WHERE NISS = {format_sql_literal(niss)}",
            )
            if not lookup.rows:
                raise HTTPException(status_code=404, detail=f"No sector supply found for NISS {niss}.")
            id_sector_supply_raw = str(lookup.rows[0][0])

        id_sector_supply = int(id_sector_supply_raw)
        id_measuring_point = int(body.id_measuring_point) if body.id_measuring_point.strip() else None
        id_device = int(body.id_device) if body.id_device.strip() else None
    except ValueError:
        raise HTTPException(status_code=400, detail="Sector supply / measuring point / device must be numeric.")

    try:
        result = mssql.run_query(
            conn,
            reading_validation.build_readings_query(
                id_sector_supply, id_measuring_point=id_measuring_point, id_device=id_device,
            ),
        )
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    rows = _rv_row(result)
    out_rows = [{c: diff_engine.cell_display(_da_col(r, c)) for c in result.columns} for r in rows]
    return {
        "id_sector_supply": id_sector_supply,
        "rows": out_rows,
        "count": len(out_rows),
    }


@app.get("/api/reading-validation/reading-types")
def reading_validation_reading_types(user: str = Depends(require_login)):
    """reading_validation.build_reading_types_query - every GCGT_RE_
    READING_TYPE code + English description, for the Reading Type edit
    dropdown (RJ, 2026-09-25: "reading_type(make it as dropdown ...)")."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, reading_validation.build_reading_types_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _rv_row(result)
    return {
        "reading_types": [
            {"code": diff_engine.cell_display(_da_col(r, "CODE")), "description": diff_engine.cell_display(_da_col(r, "DESCRIPTION"))}
            for r in rows
        ]
    }


@app.get("/api/reading-validation/read-statuses")
def reading_validation_read_statuses(user: str = Depends(require_login)):
    """RJ 2026-11-18: every GCGT_RE_READ_STATUS code + English description for the Read Status dropdown."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, reading_validation.build_read_statuses_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "read_statuses": [
            {"code": diff_engine.cell_display(_da_col(r, "CODE")), "description": diff_engine.cell_display(_da_col(r, "DESCRIPTION"))}
            for r in _rv_row(result)
        ]
    }


class ReadingValidationCellEdit(BaseModel):
    column: str
    old_value: str = ""
    new_value: str = ""


class ReadingValidationRowEdit(BaseModel):
    id_reading: str
    edits: list[ReadingValidationCellEdit] = []


class ReadingValidationGenerateRequest(BaseModel):
    rows: list[ReadingValidationRowEdit]
    program: str = script_generator.DEFAULT_AUDIT_PROGRAM
    audit_user: str = script_generator.DEFAULT_AUDIT_USER
    kind: str = "update"  # "update" | "rollback"
    clean: bool = False   # RJ 2026-11-17: "also add option for clean script" - no comment lines


def _strip_sql_comments(sql_text: str) -> str:
    """Clean script: drops every whole-line `-- ...` comment and collapses the blank lines left behind
    (comments inside string literals, e.g. an XML value, are on the same line as code - never dropped)."""
    out, blank = [], False
    for line in sql_text.splitlines():
        if line.lstrip().startswith("--"):
            continue
        if not line.strip():
            if blank or not out:
                continue
            blank = True
        else:
            blank = False
        out.append(line)
    return "\n".join(out).rstrip() + "\n"


@app.post("/api/reading-validation/generate-script")
def reading_validation_generate_script(
    body: ReadingValidationGenerateRequest, user: str = Depends(require_editor),
):
    """
    Turns the grid's in-memory edits (dates, reading/prev_value, the three
    usage columns, reading_type's raw code) into a GCGT_RE_READING update
    script, reusing this app's existing script_generator/diff_engine
    infrastructure (RowChange/CellChange) rather than a hand-rolled
    template - same reasoning as every other "generate a script from
    edited grid cells" feature in this app. RJ, 2026-09-25: "once the
    values are update, we will generate an update script for GCGT_RE_
    READING, with the updated values, in the where clause, we need to put
    the original values" - that's exactly what build_update_statements'
    per-changed-column WHERE guard already does (see script_generator.py's
    _where_predicate_with_changed_columns), on top of the ID_READING key.

    Reading Validation has its own separate "current result set" (the
    last /detect call), not the single shared Workspace QueryState this
    app's generic /api/script/generate route depends on - so this builds
    RowChange objects directly from what the frontend posts (its own
    tracked original-vs-edited values), rather than trying to reuse that
    session-bound endpoint.
    """
    if not body.rows:
        raise HTTPException(status_code=400, detail="No changes to generate a script for.")

    row_changes: list[diff_engine.RowChange] = []
    for idx, row in enumerate(body.rows):
        if not row.edits:
            continue
        cell_changes: list[diff_engine.CellChange] = []
        for edit in row.edits:
            mapping = reading_validation.EDITABLE_COLUMNS.get(edit.column)
            if not mapping:
                raise HTTPException(status_code=400, detail=f"Column '{edit.column}' is not editable.")
            db_col, kind = mapping
            old_val = reading_validation.coerce_edit_value(kind, edit.old_value)
            new_val = reading_validation.coerce_edit_value(kind, edit.new_value)
            cell_changes.append(diff_engine.CellChange(column=db_col, old_value=old_val, new_value=new_val))
        if not cell_changes:
            continue
        id_reading_val = reading_validation.coerce_edit_value("decimal", row.id_reading)
        row_changes.append(
            diff_engine.RowChange(
                row_index=idx,
                key_predicate={"ID_READING": id_reading_val},
                key_is_full_row=False,
                cell_changes=cell_changes,
            )
        )

    if not row_changes:
        raise HTTPException(status_code=400, detail="No changes to generate a script for.")

    # RJ 2026-11-17: "dont update if uau is affected give a warning" - readings in 7001STSRED
    # (UAU - Billed) are dropped from the script entirely, checked live.
    uau_ids: list[str] = []
    utc_ids: list[str] = []   # RJ 2026-12-09: readings that got IND_USAGE_TO_CAL = 1 added (ending up Available)
    rv_conn = load_config().get_active_connection()
    if rv_conn:
        try:
            sres = mssql.run_query(rv_conn, reading_validation.build_read_status_query(
                [rc.key_predicate["ID_READING"] for rc in row_changes]))
            live = {str(r.get("id_reading")): r for r in _row_dicts(sres)}
            uau_ids = [i for i, r in live.items()
                       if str(r.get("read_status")) == reading_validation.READ_STATUS_UAU_BILLED]
        except mssql.ConnectionError_ as exc:
            raise HTTPException(status_code=502, detail=f"Could not check the reading statuses: {exc}") from exc
        # RJ 2026-12-09: "why if updating an available or to available reading, the ind_usage_to_cal is not set to 1" -
        # a reading that is / becomes Available (1000STSRED) also gets IND_USAGE_TO_CAL = 1 (WHERE guard = its live value),
        # unless the grid edited IND_USAGE_TO_CAL itself.
        for rc in row_changes:
            cur = live.get(str(rc.key_predicate["ID_READING"]))
            if not cur:
                continue
            changes = {cc.column: (cc.old_value, cc.new_value) for cc in rc.cell_changes}
            if reading_validation.usage_to_cal_needed(changes, cur.get("read_status"), cur.get("ind_usage_to_cal")):
                rc.cell_changes.append(diff_engine.CellChange(
                    column="IND_USAGE_TO_CAL",
                    old_value=reading_validation.coerce_edit_value("decimal", str(cur.get("ind_usage_to_cal") or "")),
                    new_value=decimal.Decimal(1)))
                utc_ids.append(str(rc.key_predicate["ID_READING"]))
    if uau_ids:
        row_changes = [rc for rc in row_changes if str(rc.key_predicate["ID_READING"]) not in uau_ids]
        if not row_changes:
            raise HTTPException(status_code=400, detail=(
                f"Not generated: reading(s) {', '.join(uau_ids)} are UAU - Billed (7001STSRED) and are not updated."))
    uau_warning = (f"WARNING: reading(s) {', '.join(uau_ids)} are UAU - Billed (7001STSRED) - left out of this script, "
                   "not updated." if uau_ids else "")

    builder = script_generator.generate_rollback_script if body.kind == "rollback" else script_generator.generate_update_script
    result = builder(None, "GCGT_RE_READING", row_changes, program=body.program, user=body.audit_user)
    sql_text, statements = result.sql_text, result.statement_count

    # RJ 2026-11-17: a Sent-to-bill (6000STSRED) reading also gets its GCCOM_READINGS_ITEMSTOBILL rows
    # (water reading = water + sanitary ITB) and the ITB XML <consumption> updated - checked live here.
    sync_notes: list[str] = []
    sync_count = 0
    edited_rows = [{"id_reading": rc.key_predicate["ID_READING"],
                    "changes": {cc.column: (cc.old_value, cc.new_value) for cc in rc.cell_changes}}
                   for rc in row_changes]
    sync_rows = [r for r in edited_rows
                 if any(c in reading_validation.SYNC_TRIGGER_COLUMNS for c in r["changes"])]   # RJ 2026-11-18: dates/values too
    if sync_rows:
        conn = load_config().get_active_connection()
        if conn:
            try:
                lres = mssql.run_query(conn, reading_validation.build_sent_to_bill_links_query(
                    [r["id_reading"] for r in sync_rows]))
                links = _row_dicts(lres)
                sync_sql, sync_count, sync_notes = reading_validation.build_sent_to_bill_sync(
                    sync_rows, links, program=body.program, user=body.audit_user, rollback=body.kind == "rollback")
                if sync_sql:
                    sql_text = (sql_text.rstrip() + "\n\n-- ===== Sent to bill only: reading items to bill "
                                "+ item-to-bill XML (RJ 2026-11-17 / 2026-12-03) =====\n" + sync_sql)
                    statements += sync_count
            except mssql.ConnectionError_ as exc:
                sync_notes.append(f"Could not check Sent-to-bill links ({exc}) - only GCGT_RE_READING is in the script.")
        else:
            sync_notes.append("No connection - only GCGT_RE_READING is in the script.")
    if utc_ids:   # RJ 2026-12-09
        sync_notes.append(f"IND_USAGE_TO_CAL = 1 added for {len(utc_ids)} reading(s) ending up Available (1000STSRED): "
                          + ", ".join(utc_ids[:20]) + (" ..." if len(utc_ids) > 20 else ""))
    if sync_notes:
        sql_text += "\n-- NOTE: " + "\n-- NOTE: ".join(sync_notes) + "\n"
    if uau_warning:
        sql_text = f"-- {uau_warning}\n\n" + sql_text
    if body.clean:
        sql_text = _strip_sql_comments(sql_text)

    try:
        config = load_config()
        script_history.record_script(
            config.internal_db_path,
            username=user,
            kind=script_history.KIND_ROLLBACK if body.kind == "rollback" else script_history.KIND_UPDATE,
            schema_name="",
            table_name="GCGT_RE_READING" + (" + READINGS_ITEMSTOBILL + ITEMS_TO_BILL_XML" if sync_count else ""),
            program=body.program,
            statement_count=statements,
            warning_count=result.warning_count,
            sql_text=sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        # Same stance as /api/script/generate: history is a record of the
        # event, never a precondition for seeing the script just generated.
        pass

    return {
        "sql_text": sql_text,
        "statement_count": statements,
        "warning_count": result.warning_count,
        "sent_to_bill_statements": sync_count,
        "notes": sync_notes,
        "uau_readings": uau_ids,
        "warning": uau_warning,
    }


# ---------------------------------------------------------------------
# TNB CYCLE/DISC analysis (RJ, 2026-09-25) - see app/core/tnb_cycle_disc.py
# for the query provenance. One scan, filtered client-side (billing
# period + NISS), same "detect once, filter/sort in the browser" pattern
# Incorrect Billing Period already uses.
# ---------------------------------------------------------------------
@app.post("/api/tnb-cycle-disc/detect")
def tnb_cycle_disc_detect(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, tnb_cycle_disc.build_tnb_cycle_disc_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [
        {c.lower(): diff_engine.cell_display(v) for c, v in zip(result.columns, r)}
        for r in result.rows
    ]
    rows = _tnb_rccs_enrich(conn, rows, ("c_id_reading", "d_id_reading"), "id_sector_supply")   # RJ 2026-12-20
    return {
        "rows": rows,
        "count": len(rows),
        "supply_count": len({r.get("id_sector_supply") for r in rows}),
    }


# ---------------------------------------------------------------------
# Wrong Stuck in Hierarchy ITB (RJ, 2026-09-25) - see app/core/
# wrong_stuck_hierarchy.py. Default scan covers every billing period
# (RJ: "initial search should not have any param"); the per-period rule
# is enforced inside the query by matching periods. An optional
# id_billing_period still narrows it.
# ---------------------------------------------------------------------
class WrongStuckHierarchyRequest(BaseModel):
    id_billing_period: str = ""


@app.post("/api/wrong-stuck-hierarchy/detect")
def wrong_stuck_hierarchy_detect(body: WrongStuckHierarchyRequest | None = None, user: str = Depends(require_login)):
    raw = ((body.id_billing_period if body else "") or "").strip()
    if raw and not raw.isdigit():
        raise HTTPException(status_code=400, detail="Billing period id must be numeric.")
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, wrong_stuck_hierarchy.build_wrong_stuck_query(int(raw) if raw else None))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [
        {c.lower(): diff_engine.cell_display(v) for c, v in zip(result.columns, r)}
        for r in result.rows
    ]
    # RJ 2026-12-09: the matched main's contract status by name (Terminated = billed, then moved out)
    _cs_names = {"ESTSC00001": "Pending", "ESTSC00002": "Active", "ESTSC00003": "Pending termination",
                 "ESTSC00004": "Terminated", "ESTSC00005": "Cancelled", "ESTSC00007": "Suspended"}
    for r in rows:
        r["main_cs_status_name"] = _cs_names.get(r.get("main_cs_status"), r.get("main_cs_status") or "")
    return {
        "id_billing_period": int(raw) if raw else None,
        "rows": rows,
        "count": len(rows),
        "account_count": len({r.get("reference") for r in rows}),
        "main_mp_count": len({r.get("id_main_mp") for r in rows}),
        "period_count": len({r.get("id_billing_period") for r in rows}),
    }


@app.post("/api/wrong-stuck-hierarchy/sanitary/detect")
def wrong_stuck_hierarchy_sanitary_detect(user: str = Depends(require_login)):
    """Tab 2 - sanitary (190) item stuck in STTOBILL09 while the account's
    water (19) item for the same period + billing date is already billed
    (STTOBILL07) or pending (STTOBILL01). See wrong_stuck_hierarchy.
    build_sanitary_stuck_water_done_query."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, wrong_stuck_hierarchy.build_sanitary_stuck_water_done_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [
        {c.lower(): diff_engine.cell_display(v) for c, v in zip(result.columns, r)}
        for r in result.rows
    ]
    return {
        "rows": rows,
        "count": len(rows),
        "account_count": len({r.get("reference") for r in rows}),
        "period_count": len({r.get("id_billing_period") for r in rows}),
    }


class WrongStuckSanitaryGenerateRequest(BaseModel):
    # RJ 2026-12-21: tab 2 "Sanitary Stuck, Water Billed/Pending" script generator (sanitary ITB STTOBILL09 -> STTOBILL01)
    item_ids: list[str] = []  # ID_ITEM_TO_BILL_SANITARY of each ticked row
    program: str = wrong_stuck_hierarchy.SANITARY_SCRIPT_DEFAULT_PROGRAM
    audit_user: str = wrong_stuck_hierarchy.CORRECTION_SCRIPT_DEFAULT_USER
    clean: bool = False


@app.post("/api/wrong-stuck-hierarchy/sanitary/generate")
def wrong_stuck_hierarchy_sanitary_generate(body: WrongStuckSanitaryGenerateRequest, user: str = Depends(require_editor)):
    """Same safety pattern as the Billed Primary generate: the tab's detection is re-run here and only sanitary items that
    are BOTH ticked and still detected go into the script (ids come from the database, not the browser). Script + rollback
    are recorded in History."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    scope = {str(x).strip() for x in body.item_ids if str(x).strip()}
    if not scope:
        raise HTTPException(status_code=400, detail="Select at least one row to correct.")
    program = body.program.strip() or wrong_stuck_hierarchy.SANITARY_SCRIPT_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or wrong_stuck_hierarchy.CORRECTION_SCRIPT_DEFAULT_USER
    try:
        result = mssql.run_query(conn, wrong_stuck_hierarchy.build_sanitary_stuck_water_done_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    seen, item_ids = set(), []
    for r in result.rows:
        iid = str(_da_col(dict(zip(result.columns, r)), "ID_ITEM_TO_BILL_SANITARY"))
        if iid in scope and iid not in seen:
            seen.add(iid)
            item_ids.append(int(iid) if iid.isdigit() else iid)
    if not item_ids:
        raise HTTPException(status_code=400, detail="None of the selected sanitary items are still stuck - re-scan.")
    sql_text = wrong_stuck_hierarchy.build_sanitary_correction_script(item_ids, program=program, user=audit_user, clean=body.clean)
    rollback = wrong_stuck_hierarchy.build_sanitary_rollback_script(item_ids, program=program, user=audit_user, clean=body.clean)
    n_stmt = -(-len(item_ids) // wrong_stuck_hierarchy.CORRECTION_CHUNK_SIZE)
    for kind_text, txt in (("", sql_text), (" - ROLLBACK", rollback)):
        try:
            script_history.record_script(
                config.internal_db_path, username=user, kind=script_history.KIND_WRONG_STUCK_HIERARCHY, schema_name="",
                table_name=f"Wrong Stuck in Hierarchy ITB - Sanitary ({len(item_ids)} item(s)){kind_text}",
                program=program, statement_count=n_stmt, warning_count=0, sql_text=txt, source=script_history.SOURCE_WEB,
            )
        except Exception:
            pass
    return {"sql_text": sql_text, "rollback_sql": rollback, "item_count": len(item_ids), "not_found": len(scope) - len(item_ids)}


class WrongStuckHierarchyGenerateRequest(BaseModel):
    item_ids: list[str] = []  # the STUCK ID_ITEM_TO_BILL of each selected row
    program: str = wrong_stuck_hierarchy.CORRECTION_SCRIPT_DEFAULT_PROGRAM
    audit_user: str = wrong_stuck_hierarchy.CORRECTION_SCRIPT_DEFAULT_USER
    clean: bool = False


@app.post("/api/wrong-stuck-hierarchy/generate")
def wrong_stuck_hierarchy_generate(body: WrongStuckHierarchyGenerateRequest, user: str = Depends(require_editor)):
    """RJ's STTOBILL09 -> STTOBILL01 update (see wrong_stuck_hierarchy.
    build_correction_script). Same safety pattern as Incorrect Billing
    Period's generate: detection is re-run server-side and only rows whose
    stuck item is BOTH selected and still detected go into the script, so
    the ids (and their service-190 partners) come from the database, not
    from the browser."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    scope = {str(x).strip() for x in body.item_ids if str(x).strip()}
    if not scope:
        raise HTTPException(status_code=400, detail="Select at least one row to correct.")
    program = body.program.strip() or wrong_stuck_hierarchy.CORRECTION_SCRIPT_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or wrong_stuck_hierarchy.CORRECTION_SCRIPT_DEFAULT_USER
    try:
        result = mssql.run_query(conn, wrong_stuck_hierarchy.build_wrong_stuck_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [dict(zip(result.columns, r)) for r in result.rows]
    selected = [r for r in rows if str(_da_col(r, "ID_ITEM_TO_BILL")) in scope]
    if not selected:
        raise HTTPException(status_code=400, detail="None of the selected items are still stuck - re-scan.")
    item_ids = wrong_stuck_hierarchy.collect_correction_item_ids(selected)
    stuck_count = len({str(_da_col(r, "ID_ITEM_TO_BILL")) for r in selected})
    sql_text = wrong_stuck_hierarchy.build_correction_script(
        item_ids, program=program, user=audit_user, clean=body.clean,
    )
    try:
        script_history.record_script(
            config.internal_db_path,
            username=user,
            kind=script_history.KIND_WRONG_STUCK_HIERARCHY,
            schema_name="",
            table_name=f"Wrong Stuck in Hierarchy ITB ({len(item_ids)} item(s))",
            program=program,
            statement_count=-(-len(item_ids) // wrong_stuck_hierarchy.CORRECTION_CHUNK_SIZE),
            warning_count=0,
            sql_text=sql_text,
            source=script_history.SOURCE_WEB,
        )
    except Exception:
        pass
    return {
        "sql_text": sql_text,
        "item_count": len(item_ids),
        "stuck_count": stuck_count,
        "partner_count": len(item_ids) - stuck_count,
        "not_found": len(scope) - stuck_count,
    }


# ---------------------------------------------------------------------
# Wrong Billed Consumption (RJ, 2026-09-27) - see app/core/
# wrong_billed_consumption.py. One billing period per scan (~23s each).
# ---------------------------------------------------------------------
@app.get("/api/wrong-billed-consumption/billing-periods")
def wrong_billed_consumption_periods(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, wrong_billed_consumption.build_billing_periods_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [dict(zip(result.columns, r)) for r in result.rows]
    return {
        "periods": [
            {"id": diff_engine.cell_display(_da_col(r, "ID_BILLING_PERIOD")),
             "description": diff_engine.cell_display(_da_col(r, "DESCRIPTION")),
             # "we start always with the current billing period" (RJ 2026-09-28)
             "is_current": str(diff_engine.cell_display(_da_col(r, "IS_CURRENT"))) == "1"}
            for r in rows
        ]
    }


class WrongBilledConsumptionRequest(BaseModel):
    id_billing_period: str


def _wbc_username(user) -> str:
    return str(getattr(user, "username", user))


@app.post("/api/wrong-billed-consumption/detect")
def wrong_billed_consumption_detect(body: WrongBilledConsumptionRequest, user: str = Depends(require_login)):
    """Starts the bill-centric scan of one billing period as a background
    job (web/wbc_jobs.py - the period is scanned in ID_BILL chunks because
    one query over ~1.7M bills can't fit the 120s timeout). Poll
    GET /api/wrong-billed-consumption/jobs/{job_id}."""
    raw = (body.id_billing_period or "").strip()
    if not raw.isdigit():
        raise HTTPException(status_code=400, detail="Pick a billing period.")
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    job = wbc_jobs.start(conn, int(raw), _wbc_username(user))
    return job.summary()


def _wbc_job_or_404(job_id: str, user) -> "wbc_jobs.WbcJob":
    job = wbc_jobs.jobs.get(job_id)
    if not job or job.created_by != _wbc_username(user):
        raise HTTPException(status_code=404, detail="Scan not found (the server may have restarted).")
    return job


@app.get("/api/wrong-billed-consumption/jobs/{job_id}")
def wrong_billed_consumption_job(job_id: str, user: str = Depends(require_login)):
    job = _wbc_job_or_404(job_id, user)
    return job.summary(include_rows=job.status != wbc_jobs.STATUS_RUNNING)


@app.post("/api/wrong-billed-consumption/jobs/{job_id}/cancel")
def wrong_billed_consumption_cancel(job_id: str, user: str = Depends(require_login)):
    job = _wbc_job_or_404(job_id, user)
    job.cancel_requested = True
    return {"ok": True}


# ---------------------------------------------------------------------
# Wrong Bill CASE 1 - Unusual high Sanitary (RJ, 2026-09-30) + e-mail alert
# settings. See app/core/unusual_sanitary.py and web/alerts.py.
# ---------------------------------------------------------------------
@app.post("/api/unusual-sanitary/detect")
def unusual_sanitary_detect(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        rows = alerts.detect_unusual_sanitary(conn)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {
        "rows": rows,
        "count": len(rows),
        "bill_count": len({r.get("id_bill") for r in rows}),
        "account_count": len({r.get("reference") for r in rows}),
    }


def _record_script(user: str, kind: str, title: str, program: str, sql_text: str,
                   statements: int = 0, warnings: int = 0) -> None:
    """RJ 2026-10-09 ("script history for all menus"): best-effort audit
    entry for a generated script - never breaks the generate itself."""
    try:
        script_history.record_script(
            load_config().internal_db_path, username=user, kind=kind, schema_name="",
            table_name=title, program=program or "", statement_count=int(statements or 0),
            warning_count=int(warnings or 0), sql_text=sql_text or "", source=script_history.SOURCE_WEB,
        )
    except Exception:  # noqa: BLE001
        pass


# ---------------------------------------------------------------------
# Temp Dashboard (RJ 2026-10-11) - app/core/temp_dashboard.py
# ---------------------------------------------------------------------
class TempDashboardRequest(BaseModel):
    billing_period: int = temp_dashboard.DEFAULT_BILLING_PERIOD
    account: Optional[str] = None


@app.post("/api/temp-dashboard/detect")
def temp_dashboard_detect(body: TempDashboardRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    # RJ 2026-10-11: account box accepts a pasted list (one per line / comma / space).
    accounts = temp_dashboard.parse_accounts(body.account)
    try:
        res = mssql.run_query(conn, temp_dashboard.build_query(body.billing_period, accounts or None),
                              timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    found = {str(r.get("account")) for r in rows}
    not_found = [a for a in accounts if a not in found]
    yes = lambda k: sum(1 for r in rows if r.get(k) == "YES")  # noqa: E731
    any_reading = sum(1 for r in rows if "YES" in (r.get("with_reading_ele"), r.get("with_reading_water")))
    return {
        "rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "billing_period": body.billing_period,
        "with_ele": yes("with_ele"), "with_reading_ele": yes("with_reading_ele"),
        "with_water": yes("with_water"), "with_reading_water": yes("with_reading_water"),
        "with_any_reading": any_reading, "without_reading": len(rows) - any_reading,
        "ele_billed": yes("ele_billed"), "water_billed": yes("water_billed"),
        "requested_accounts": len(accounts), "not_found": not_found,
    }


class TempDashboardSanitaryRequest(BaseModel):
    billing_period: int = temp_dashboard.DEFAULT_BILLING_PERIOD


# RJ 2026-10-12: Temp Dashboard tab 2 "SANITARY not Match Water Status"
# (temp_dashboard.build_sanitary_mismatch_query).
@app.post("/api/temp-dashboard/sanitary-mismatch")
def temp_dashboard_sanitary_mismatch(body: TempDashboardSanitaryRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, temp_dashboard.build_sanitary_mismatch_query(body.billing_period),
                              timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    by_status: dict[str, int] = {}
    for r in rows:
        r["san_status_name"] = temp_dashboard.ITB_STATUS_NAMES.get(r.get("san_status"), r.get("san_status"))
        r["mismatch"] = "YES" if str(r.get("san_billed_in_group") or "0") in ("0", "") else "NO"
        by_status[r["san_status"]] = by_status.get(r["san_status"], 0) + 1
    mismatch = sum(1 for r in rows if r["mismatch"] == "YES")
    return {"rows": rows, "count": len(rows), "mismatch": mismatch, "twin_billed": len(rows) - mismatch,
            "by_status": by_status, "status_names": temp_dashboard.ITB_STATUS_NAMES,
            "billing_period": body.billing_period, "elapsed_ms": res.elapsed_ms}


# RJ 2026-10-14: Temp Dashboard tab 4 "Water vs Sanitary status"
@app.post("/api/temp-dashboard/water-sanitary-status")
def temp_dashboard_water_sanitary_status(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, temp_dashboard.build_water_sanitary_status_query(), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    for r in rows:
        r["san_status_name"] = temp_dashboard.CS_STATUS_NAMES.get(r.get("san_status"), r.get("san_status"))
        r["water_status_name"] = temp_dashboard.CS_STATUS_NAMES.get(r.get("water_status"), r.get("water_status"))
    a = sum(1 for r in rows if r.get("case_type") == "A")
    return {"rows": rows, "count": len(rows), "case_a": a, "case_b": len(rows) - a,
            "elapsed_ms": res.elapsed_ms}


# RJ 2026-10-18: Temp Dashboard tab 5 "DDI eligibility x complaints"
class TempDashboardDdiRequest(BaseModel):
    scope: str = "with"


@app.post("/api/temp-dashboard/ddi-complaints")
def temp_dashboard_ddi_complaints(body: TempDashboardDdiRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, temp_dashboard.build_ddi_complaint_query(body.scope), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    total = with_c = None
    for r in rows:
        total = r.pop("ewa_total", total)
        with_c = r.pop("ewa_with_complaint", with_c)
    columns = [c.lower() for c in res.columns if c.upper() not in ("EWA_TOTAL", "EWA_WITH_COMPLAINT")]
    return {"rows": rows, "columns": columns, "count": len(rows), "scope": body.scope,
            "ewa_total": total, "ewa_with_complaint": with_c, "row_cap": temp_dashboard.DDI_ROW_CAP,
            "complaint_types": temp_dashboard.DDI_COMPLAINT_TYPES, "elapsed_ms": res.elapsed_ms}


# RJ 2026-10-22: Temp Dashboard tab 6 "RCCS list check" - pasted RCCS + account rows ->
# complaint (id, status, type) + subsidy wallet (id, amount, behaviour); one output row per
# input row, same order (temp_dashboard.parse_rccs_list / build_rccs_list_query).
class TempDashboardRccsListRequest(BaseModel):
    text: str = ""


@app.post("/api/temp-dashboard/rccs-list")
def temp_dashboard_rccs_list(body: TempDashboardRccsListRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    items = temp_dashboard.parse_rccs_list(body.text)
    if not items:
        raise HTTPException(status_code=400, detail="Paste at least one row (RCCS and account).")
    try:
        res = mssql.run_query(conn, temp_dashboard.build_rccs_list_query(items), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    by_n = {}
    for r in res.rows:
        d = {c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)}
        by_n[str(d.get("n"))] = d
    rows = []
    for it in items:
        d = dict(by_n.get(str(it["n"]), {}))
        d.update({"n": it["n"], "rccs": it["rccs"], "account": it["account"], "group": it["group"], "valid": it["valid"]})
        d["note"] = temp_dashboard.rccs_list_note(d)
        rows.append(d)
    return {"rows": rows, "count": len(rows), "max": temp_dashboard.RCCS_LIST_MAX, "elapsed_ms": res.elapsed_ms}


# RJ 2026-10-24: Temp Dashboard tab 7 "Sanitary: last bill date > billing date"
@app.post("/api/temp-dashboard/sanitary-last-bill-date")
def temp_dashboard_sanitary_last_bill_date(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, temp_dashboard.build_sanitary_last_bill_date_query(), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms}


# RJ 2026-10-25: Temp Dashboard tab "Duplicate RCCS" - campaign RCCS references that exist as
# 2+ complaints (campaign vs non-campaign), ~16s live.
@app.post("/api/temp-dashboard/duplicate-rccs")
def temp_dashboard_duplicate_rccs(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, temp_dashboard.build_duplicate_rccs_query(), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms}


# RJ 2026-10-12: Temp Dashboard tab 3 "Subsidized, September not generated"
# (temp_dashboard.build_subsidy_missing_bill_query) - ~90s live, 5-min timeout.
@app.post("/api/temp-dashboard/subsidy-missing-bill")
def temp_dashboard_subsidy_missing_bill(body: TempDashboardSanitaryRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, temp_dashboard.build_subsidy_missing_bill_query(body.billing_period),
                              timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    # RJ 2026-10-12: only accounts with a not-yet-billed reading are returned;
    # missing_before_reading_check = accounts missing a bill before that check.
    before = int(rows[0].get("missing_before_reading_check") or 0) if rows else None
    none = sum(1 for r in rows if r.get("period_bill_status") == "NONE")
    return {"rows": rows, "count": len(rows), "none": none, "partial": len(rows) - none,
            "missing_before_reading_check": before, "billing_period": body.billing_period,
            "elapsed_ms": res.elapsed_ms}


# ---------------------------------------------------------------------
# Reading Discrepancies (RJ 2026-10-13) - app/core/reading_discrepancies.py
# ---------------------------------------------------------------------
def _rdisc_scan(conn) -> tuple[list[dict], float, str, str]:
    import datetime as _dt
    today = _dt.date.today()
    date_from, date_to = reading_discrepancies.date_window(today)
    periods = mssql.run_query(conn, reading_discrepancies.build_period_ids_query(date_from, today))
    period_ids = [r[0] for r in periods.rows]
    res = mssql.run_query(conn, reading_discrepancies.build_pending_validation_query(period_ids, date_from, date_to),
                          timeout_seconds=300)
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    return rows, res.elapsed_ms, f"{date_from:%Y-%m-%d}", f"{date_to:%Y-%m-%d}"


@app.post("/api/reading-discrepancies/pending-validation")
def reading_discrepancies_pending(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        rows, ms, dfrom, dto = _rdisc_scan(conn)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    by_period: dict[str, int] = {}
    by_type: dict[str, int] = {}
    for r in rows:
        by_period[r.get("billing_period") or "?"] = by_period.get(r.get("billing_period") or "?", 0) + 1
        by_type[r.get("reading_type_name") or "?"] = by_type.get(r.get("reading_type_name") or "?", 0) + 1
    return {"rows": rows, "count": len(rows), "by_period": by_period, "by_type": by_type,
            "date_from": dfrom, "date_to_exclusive": dto, "elapsed_ms": ms}


# RJ 2026-10-16: tab 2 "Unbilled readings" (reading_discrepancies.build_unbilled_*)
@app.get("/api/reading-discrepancies/periods")
def reading_discrepancies_periods(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, reading_discrepancies.build_recent_periods_query(12))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"periods": [{"id": int(r[0]), "name": r[1]} for r in res.rows],
            "types": reading_discrepancies.UNBILLED_READING_TYPES,
            "statuses": reading_discrepancies.UNBILLED_READ_STATUSES}


class UnbilledReadingsRequest(BaseModel):
    billing_period: Optional[int] = None      # None = all periods of the last 6 months
    reading_types: list[str] = []
    statuses: list[str] = []


@app.post("/api/reading-discrepancies/unbilled")
def reading_discrepancies_unbilled(body: UnbilledReadingsRequest, user: str = Depends(require_login)):
    import datetime as _dt
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        if body.billing_period:
            period_ids = [int(body.billing_period)]
        else:
            today = _dt.date.today()
            date_from, _ = reading_discrepancies.date_window(today)
            pres = mssql.run_query(conn, reading_discrepancies.build_period_ids_query(date_from, today))
            period_ids = [int(r[0]) for r in pres.rows]
        sres = mssql.run_query(conn, reading_discrepancies.build_unbilled_summary_query(
            period_ids, body.reading_types, body.statuses), timeout_seconds=300)
        dres = mssql.run_query(conn, reading_discrepancies.build_unbilled_detail_query(
            period_ids, body.reading_types, body.statuses), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    summary = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(sres.columns, r)} for r in sres.rows]
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(dres.columns, r)} for r in dres.rows]
    tn, sn = reading_discrepancies.UNBILLED_READING_TYPES, reading_discrepancies.UNBILLED_READ_STATUSES
    for r in rows:
        r["reading_type_name"] = tn.get(r.get("reading_type"), r.get("reading_type"))
        r["read_status_name"] = sn.get(r.get("read_status"), r.get("read_status"))
    total = sum(int(s.get("n") or 0) for s in summary)
    return {"summary": summary, "rows": rows, "total": total, "row_count": len(rows),
            "truncated": total > len(rows), "cap": reading_discrepancies.UNBILLED_ROW_CAP,
            "period_ids": period_ids, "types": tn, "statuses": sn,
            "elapsed_ms": sres.elapsed_ms + dres.elapsed_ms}


class ReadingDiscrepanciesGenerateRequest(BaseModel):
    reading_ids: list[str] = []
    program: str = reading_discrepancies.SCRIPT_DEFAULT_PROGRAM
    audit_user: str = reading_discrepancies.SCRIPT_DEFAULT_USER
    clean: bool = False


@app.post("/api/reading-discrepancies/generate")
def reading_discrepancies_generate(body: ReadingDiscrepanciesGenerateRequest, user: str = Depends(require_editor)):
    """Pending validation -> Available + IND_USAGE_TO_CAL = 1. The scan is re-run
    server-side; only readings both selected AND still detected go in the script."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    scope = {str(x).strip() for x in body.reading_ids if str(x).strip()}
    if not scope:
        raise HTTPException(status_code=400, detail="Select at least one reading.")
    try:
        rows, _ms, _f, _t = _rdisc_scan(conn)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    selected = [r for r in rows if str(r.get("id_reading")) in scope]
    if not selected:
        raise HTTPException(status_code=400, detail="None of the selected readings are still pending validation - re-scan.")
    program = body.program.strip() or reading_discrepancies.SCRIPT_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or reading_discrepancies.SCRIPT_DEFAULT_USER
    ids = [r["id_reading"] for r in selected]
    sql_text = reading_discrepancies.build_release_script(ids, user=audit_user, program=program, clean=body.clean)
    rollback = reading_discrepancies.build_release_rollback(selected, user=audit_user, program=program)
    _record_script(user, script_history.KIND_READING_RELEASE,
                   f"Reading Discrepancies - pending validation -> available ({len(ids)} reading(s))",
                   program, sql_text, statements=sql_text.count("UPDATE GCGT_RE_READING"))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Reading Discrepancies release",
                   program, rollback, statements=rollback.count("UPDATE GCGT_RE_READING"))
    return {"sql": sql_text, "rollback_sql": rollback, "reading_count": len(ids),
            "skipped": len(scope) - len(ids)}


# ---------------------------------------------------------------------
# SR Quick FIX (RJ 2026-11-09) - app/core/sr_quick_fix.py
# Tab 1: SR INCORRECT BILLING PERIOD - account(s) -> sent-to-bill electricity / water readings
# (VALUE < PREV_VALUE pre-selected) -> RJ's 3 UPDATEs, UPDATE_PROGRAM = INC_BP (+ rollback).
# ---------------------------------------------------------------------
class SrIncBpDetectRequest(BaseModel):
    accounts: str = ""           # pasted list; empty = system-wide candidates (VALUE < PREV_VALUE)
    period_floor: Optional[int] = sr_quick_fix.DEFAULT_PERIOD_FLOOR


def _sr_inc_bp_scan(conn, accounts: list[str], period_floor) -> tuple[list[dict], float]:
    res = mssql.run_query(conn, sr_quick_fix.build_readings_query(accounts or None, period_floor))
    rows = _row_dicts(res)
    ms = res.elapsed_ms
    ids = sr_quick_fix.clean_ids(r.get("id_reading") for r in rows)
    items: dict[str, list[dict]] = {}
    for s in range(0, len(ids), 1000):
        ires = mssql.run_query(conn, sr_quick_fix.build_items_query(ids[s:s + 1000]))
        ms += ires.elapsed_ms
        for it in _row_dicts(ires):
            items.setdefault(str(it.get("id_reading")), []).append(it)
    # RJ 2026-11-12: qualified only with an SR-linked "Incorrect billing period" anomaly
    anoms: dict[str, list[dict]] = {}
    for s in range(0, len(ids), 1000):
        ares = mssql.run_query(conn, sr_quick_fix.build_sr_anomalies_query(ids[s:s + 1000]))
        ms += ares.elapsed_ms
        for a in _row_dicts(ares):
            a["qualifying"] = sr_quick_fix.is_qualifying(a)
            anoms.setdefault(str(a.get("id_reading")), []).append(a)
    for r in rows:
        # only the SR anomalies of THIS account (the anomaly's own payment form)
        r["sr_anomalies"] = [a for a in anoms.get(str(r.get("id_reading")), []) if str(a.get("account")) == str(r.get("account"))]
        r["qualified"] = any(a["qualifying"] for a in r["sr_anomalies"])
        r["sr_codes"] = sorted({str(a.get("sr_code")) for a in r["sr_anomalies"] if a["qualifying"] and a.get("sr_code")})
        its = items.get(str(r.get("id_reading")), [])
        r["items"] = its
        r["lower_than_prev"] = str(r.get("lower_than_prev")) == "1"
        try:
            usage = float(str(r.get("reading_usage") or 0).replace(",", ""))
        except ValueError:
            usage = 0.0
        # VALUE < PREV_VALUE but a positive usage = meter rollover (not this SR case)
        r["rollover"] = r["lower_than_prev"] and usage > 0
        r["has_sanitary"] = any(str(i.get("id_offered_service")) == "190" for i in its)
        r["shared_itb"] = max([int(str(i.get("shared_readings") or 0).replace(",", "") or 0) for i in its] or [0])
        r["open_anomalies"] = sum(int(str(i.get("open_anomalies") or 0).replace(",", "") or 0) for i in its)
        # RJ 2026-11-12: the SR cases are VALUE 0 with a wrap-around usage (e.g. prev 67056 -> 0,
        # usage 932944), so a positive usage is NOT a reason to skip once the SR qualifies it.
        r["candidate"] = r["lower_than_prev"] and r["qualified"]
    return rows, ms


@app.post("/api/sr-quick-fix/incorrect-bp/detect")
def sr_inc_bp_detect(body: Optional[SrIncBpDetectRequest] = None, user: str = Depends(require_login)):
    body = body or SrIncBpDetectRequest()
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    accounts = sr_quick_fix.clean_accounts(body.accounts)
    try:
        rows, ms = _sr_inc_bp_scan(conn, accounts, body.period_floor)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    scanned = len(rows)
    # RJ 2026-11-12: "we only need the one with SR, the rest remove" - only qualified readings
    # (Incorrect billing period anomaly on an unresolved SR) are returned.
    rows = [r for r in rows if r["qualified"]]
    # "I am expecting 1 SR only for each account, if there are multiple sector supply involved,
    # add it as a sub data" - one group per account (its SR(s)), sector supplies as sub rows.
    groups: dict[str, dict] = {}
    for r in rows:
        g = groups.setdefault(str(r.get("account")), {"account": r.get("account"), "srs": {}, "supplies": {}})
        for a in r["sr_anomalies"]:
            g["srs"].setdefault(str(a.get("id_servreq")), {
                k: a.get(k) for k in ("id_servreq", "sr_code", "servreq_type", "servreq_type_desc",
                                      "servreq_status", "servreq_status_desc", "creation_sr_date")})
        sup = g["supplies"].setdefault(str(r.get("niss")), {"niss": r.get("niss"), "service_desc": r.get("service_desc"),
                                                             "id_offered_service": r.get("id_offered_service"), "readings": []})
        sup["readings"].append(r)
    acc_groups = []
    for g in groups.values():
        g["srs"] = list(g["srs"].values())
        g["supplies"] = list(g["supplies"].values())
        g["multi_sr"] = len(g["srs"]) > 1
        acc_groups.append(g)
    found = {str(r.get("account")) for r in rows}
    return {
        "rows": rows, "groups": acc_groups, "count": len(rows), "scanned_count": scanned, "accounts": accounts,
        "missing_accounts": [a for a in accounts if a not in found],
        "candidate_count": sum(1 for r in rows if r["candidate"]),
        "lower_count": sum(1 for r in rows if r["lower_than_prev"]),
        "qualified_count": len(rows),
        "account_count": len(acc_groups),
        "sr_count": len({a.get("id_servreq") for r in rows for a in r["sr_anomalies"]}),
        "multi_sr_accounts": [g["account"] for g in acc_groups if g["multi_sr"]],
        "supply_count": sum(len(g["supplies"]) for g in acc_groups),
        "sanitary_count": sum(1 for r in rows if r["has_sanitary"]),
        "rollover_count": sum(1 for r in rows if r["rollover"]),
        "elapsed_ms": ms, "scope": "accounts" if accounts else "all",
    }


class SrIncBpGenerateRequest(BaseModel):
    accounts: str = ""
    period_floor: Optional[int] = sr_quick_fix.DEFAULT_PERIOD_FLOOR
    reading_ids: list[str] = []
    program: str = sr_quick_fix.DEFAULT_PROGRAM
    audit_user: str = sr_quick_fix.DEFAULT_USER
    clean: bool = False


@app.post("/api/sr-quick-fix/incorrect-bp/generate")
def sr_inc_bp_generate(body: SrIncBpGenerateRequest, user: str = Depends(require_editor)):
    """Re-scans server-side; only readings both selected AND still sent to bill go in."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    scope = {str(x).strip() for x in body.reading_ids if str(x).strip()}
    if not scope:
        raise HTTPException(status_code=400, detail="Select at least one reading.")
    try:
        rows, _ms = _sr_inc_bp_scan(conn, sr_quick_fix.clean_accounts(body.accounts), body.period_floor)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    # RJ 2026-11-12: only readings with an SR-linked Incorrect billing period anomaly qualify
    selected = [r for r in rows if str(r.get("id_reading")) in scope and r["qualified"]]
    if not selected:
        raise HTTPException(status_code=400, detail="None of the selected readings qualify (still Sent to bill with an SR-linked "
                                                    "Incorrect billing period anomaly) - re-scan.")
    program = body.program.strip() or sr_quick_fix.DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or sr_quick_fix.DEFAULT_USER
    sql_text = sr_quick_fix.build_fix_script(selected, program=program, user=audit_user, clean=body.clean)
    rollback = sr_quick_fix.build_rollback_script(selected, program=program, user=audit_user)
    accs = sorted({str(r.get("account")) for r in selected})
    _record_script(user, script_history.KIND_SR_INC_BP,
                   f"SR Incorrect Billing Period - {len(selected)} reading(s), account(s) {', '.join(accs[:10])}",
                   program, sql_text, statements=sql_text.count("UPDATE "))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of SR Incorrect Billing Period",
                   program, rollback, statements=rollback.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": rollback, "reading_count": len(selected),
            "skipped": len(scope) - len(selected),
            "item_count": len({i.get("id_item_to_bill") for r in selected for i in r["items"]}),
            "sanitary_items": sum(1 for r in selected for i in r["items"] if str(i.get("id_offered_service")) == "190")}


# MP Tools (RJ 2026-11-18) - tab 1 TMP ACTIVATE MP (app/core/mp_tools.py)
class MpActivateDetectRequest(BaseModel):
    inputs: str = ""   # MP ids and / or NISS
    mode: str = "inputs"   # RJ 2026-11-18: "all" = every Inactive MP with an Available / Calculated-usage reading
    since_months: int = mp_tools.DETECT_ALL_DEFAULT_MONTHS   # "all" mode window, 0 = no date limit


@app.post("/api/mp-tools/tmp-activate/detect")
def mp_tmp_activate_detect(body: MpActivateDetectRequest, user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    detect_all = body.mode == "all"
    mps, niss = ([], []) if detect_all else mp_tools.parse_inputs(body.inputs)
    if not detect_all and not (mps or niss):
        raise HTTPException(status_code=400, detail="Enter an ID_MEASURING_POINT or a NISS (e.g. 10084569-301).")
    try:
        sql = (mp_tools.build_detect_all_query(max(0, int(body.since_months or 0))) if detect_all
               else mp_tools.build_detect_query(mps, niss))
        res = mssql.run_query(conn, sql)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    found_mp = {str(r.get("id_measuring_point")) for r in rows}
    found_niss = {str(r.get("niss")) for r in rows}
    return {
        "rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms,
        "mp_count": len(found_mp),
        "calc_readings": len({r.get("id_reading") for r in rows if r.get("read_status") == mp_tools.READ_CALCULATED}),
        # RJ 2026-11-18: Available readings whose IND_USAGE_TO_CAL is not 1 (the query only returns those)
        "avail_readings": len({r.get("id_reading") for r in rows if r.get("read_status") == mp_tools.READ_AVAILABLE}),
        "inactive_mps": len({r.get("id_measuring_point") for r in rows if r.get("mp_status") == mp_tools.MP_INACTIVE}),
        "inactive_hists": len({r.get("id_mp_status_hist") for r in rows if r.get("hist_status") == mp_tools.MP_INACTIVE}),
        "missing": [str(m) for m in mps if str(m) not in found_mp] + [n for n in niss if n not in found_niss],
        "mode": "all" if detect_all else "inputs",
        "capped": detect_all and len(found_mp) >= mp_tools.DETECT_ALL_MAX_MPS,
    }


class MpActivateGenerateRequest(BaseModel):
    inputs: str = ""
    mp_ids: list[str] = []
    program: str = mp_tools.DEFAULT_PROGRAM
    audit_user: str = mp_tools.DEFAULT_USER
    clean: bool = False


@app.post("/api/mp-tools/tmp-activate/generate")
def mp_tmp_activate_generate(body: MpActivateGenerateRequest, user: str = Depends(require_editor)):
    """Re-scans live, then builds the update + the revert (MP + MP_STATUS_HIST only)."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    mps, niss = mp_tools.parse_inputs(body.inputs)
    sel = [int(x) for x in body.mp_ids if str(x).strip().isdigit()]
    if not (mps or niss):   # RJ 2026-11-18: "detect all" - re-scan just the selected MPs
        mps = sel[:mp_tools.MAX_INPUTS]
    if not sel or not (mps or niss):
        raise HTTPException(status_code=400, detail="Select at least one measuring point.")
    try:
        rows = _row_dicts(mssql.run_query(conn, mp_tools.build_detect_query(mps, niss)))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    program = body.program.strip() or mp_tools.DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or mp_tools.DEFAULT_USER
    try:
        sql_text, revert, counts = mp_tools.build_activate_script(rows, sel, program=program, user=audit_user, clean=body.clean)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _record_script(user, script_history.KIND_MP_TMP_ACTIVATE,
                   f"TMP ACTIVATE MP - {counts['mps']} MP(s), {counts['readings'] + counts.get('available_readings', 0)} reading(s), MP {', '.join(map(str, sel[:10]))}",
                   program, sql_text, statements=sql_text.count("UPDATE "))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "REVERT of TMP ACTIVATE MP (MP + MP_STATUS_HIST)",
                   program, revert, statements=revert.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": revert, **counts}


class FindRequest(BaseModel):
    """RJ 2026-11-26 ("why no search screen"): optional Search input - empty = Detect all."""
    inputs: str = ""


def _find_inputs(body) -> list[str]:
    try:
        return search_inputs.parse(body.inputs if body else "")
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


# Dunning (RJ 2026-12-06) - app/core/dunning.py. Read only. "create a new menu for Dunning, create a dashboard, a graph
# KPI for the last 7 days. and use this for details" (his CSD disconnection work-order report query).
class TableExportRequest(BaseModel):
    # RJ 2026-12-20: shared "⬇ Excel" on every results table (web/table_export.py, sg-tabletools.js)
    title: str = "export"
    columns: list = Field(default_factory=list)
    rows: list = Field(default_factory=list)


@app.post("/api/export/xlsx")
def table_export_xlsx(body: TableExportRequest, user: str = Depends(require_login)):
    from web import table_export
    try:
        data = table_export.build(body.title, body.columns, body.rows)
    except table_export.ExportError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    fname = table_export.file_name(body.title)
    return Response(content=data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{fname}"'})


class DunningRequest(BaseModel):
    inputs: str = ""
    date_from: Optional[str] = None      # YYYY-MM-DD, inclusive; default = today - (days - 1)
    date_to: Optional[str] = None        # YYYY-MM-DD, inclusive; default = today
    days: int = 7
    kind: str = "disconnection"          # RJ 2026-12-20: "disconnection" | "termination" (dunning.KINDS)
    readings: bool = False               # RJ 2026-12-28: the page asks for them; Overview cards / e-mail reports skip the 2nd query


@app.post("/api/dunning/detect")
def dunning_detect(body: Optional[DunningRequest] = None, user: str = Depends(require_login)):
    body = body or DunningRequest()
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        d_from, d_to = dunning.window(body.date_from, body.date_to, body.days)
        inputs = search_inputs.parse(body.inputs)
        kind = (body.kind or "disconnection").lower()
        dunning.tipologies(kind)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    try:
        res = mssql.run_query(conn, dunning.build_details_query(d_from, d_to, inputs, kind), timeout_seconds=180)
        rres = (mssql.run_query(conn, dunning_readings.build_readings_query(d_from, d_to, kind), timeout_seconds=180)
                if body.readings else None)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = dunning.shape_rows(_row_dicts(res))
    if rres is not None:
        dunning_readings.attach(rows, _row_dicts(rres))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms + (rres.elapsed_ms if rres else 0),
            "searched": inputs, "kind": kind,
            "tipologies": list(dunning.tipologies(kind)),
            "date_from": d_from.isoformat(), "date_to": d_to.isoformat(),
            "default_window": (d_from, d_to) == dunning.window(None, None, 7),   # = the Overview card's number
            **dunning.summarize(rows, d_from, d_to)}


class DunningReadingTypeRequest(BaseModel):
    reading_ids: list[str] = []
    program: str = dunning_readings.SCRIPT_DEFAULT_PROGRAM
    audit_user: str = dunning_readings.SCRIPT_DEFAULT_USER
    clean: bool = False


@app.post("/api/dunning/reading-type/generate")
def dunning_reading_type_generate(body: DunningReadingTypeRequest, user: str = Depends(require_editor)):
    """RJ 2026-12-28: "do an update script in termination, if the reading is out of cycle change it to disconnection".
    The readings are re-read live: only those of a termination WO that are still Out Of Cycle go in the script."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    asked = dunning_readings.clean_ids(body.reading_ids)
    if not asked:
        raise HTTPException(status_code=400, detail="No Out Of Cycle reading selected.")
    live: list[dict] = []
    size = dunning_readings.CHUNK_SIZE
    try:
        for i in range(0, len(asked), size):
            live += _row_dicts(mssql.run_query(conn, dunning_readings.build_recheck_query(asked[i:i + size]), timeout_seconds=120))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    ids = dunning_readings.clean_ids(r["id_reading"] for r in live)
    if not ids:
        raise HTTPException(status_code=400, detail="None of these readings are Out Of Cycle any more - re-scan.")
    opts = {"program": body.program.strip() or dunning_readings.SCRIPT_DEFAULT_PROGRAM,
            "user": body.audit_user.strip() or dunning_readings.SCRIPT_DEFAULT_USER, "clean": body.clean}
    sql_text = dunning_readings.build_update_script(ids, **opts)
    rollback = dunning_readings.build_rollback_script(ids, **opts)
    title = f"Dunning termination - reading Out Of Cycle -> Disconnection ({len(ids)} reading(s))"
    for kind, name, text in ((script_history.KIND_DUNNING_READING_TYPE, title, sql_text),
                             (script_history.KIND_GENERATED_ROLLBACK, f"ROLLBACK of {title}", rollback)):
        _record_script(user, kind, name, opts["program"], text, statements=text.count("UPDATE GCGT_RE_READING"))
    by_status: dict[str, int] = {}
    for r in live:
        by_status[str(r.get("read_status"))] = by_status.get(str(r.get("read_status")), 0) + 1
    return {"sql_text": sql_text, "rollback_sql": rollback, "reading_count": len(ids),
            "skipped": len(asked) - len(ids), "by_status": by_status}


def _tnb_rccs_enrich(conn, rows: list[dict], reading_keys=(), supply_key=None, account_key=None) -> list[dict]:
    """RJ 2026-12-20: every TNB tab shows a TNB RCCS + its creation date (app/core/tnb_rccs_lookup.py). A failed lookup
    never breaks the page - the rows come back with empty RCCS fields."""
    from app.core import tnb_rccs_lookup as trl
    if not rows:
        return rows
    sql = trl.build_query([r.get(k) for r in rows for k in reading_keys],
                          [r.get(supply_key) for r in rows] if supply_key else (),
                          [r.get(account_key) for r in rows] if account_key else ())
    found = []
    if sql:
        try:
            found = _row_dicts(mssql.run_query(conn, sql, timeout_seconds=180))
        except Exception as exc:  # noqa: BLE001
            _slog.warning("TNB RCCS lookup failed: %s", exc)
    return trl.apply(rows, found, reading_keys, supply_key, account_key)


def _rccs_dates(conn, rows: list[dict], code_key: str, date_key: str) -> list[dict]:
    """RJ 2026-12-20: creation date of another RCCS a row mentions by code (case 2 actual_via_rccs, case 6 other_rccs)."""
    from app.core import tnb_rccs_lookup as trl
    sql = trl.build_dates_by_code(r.get(code_key) for r in rows)
    dates = {}
    if sql:
        try:
            dates = {str(d.get("cod_ref_complaint")): str(d.get("create_date") or "")[:19]
                     for d in _row_dicts(mssql.run_query(conn, sql, timeout_seconds=120))}
        except Exception:  # noqa: BLE001
            pass
    for r in rows:
        r[date_key] = dates.get(str(r.get(code_key) or ""), "")
    return rows


def _tnb_accounts(conn, rows: list[dict]) -> list[dict]:
    """RJ 2026-12-09: Selected / Transferred / Default-by-system accounts on every RCCS-based TNB case."""
    ids = [r.get("id_complaint") for r in rows if r.get("id_complaint") not in (None, "")]
    if not ids:
        return tnb_dashboard.apply_accounts(rows, [])
    res = mssql.run_query(conn, tnb_dashboard.build_accounts_query(ids), timeout_seconds=180)
    return tnb_dashboard.apply_accounts(rows, _row_dicts(res))


# TNB Dashboard (RJ 2026-11-25) - app/core/tnb_dashboard.py. Read only.
@app.post("/api/tnb-dashboard/not-transferred/detect")
def tnb_dashboard_not_transferred_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    """Case 1: solved TNB RCCS with a destination account whose Fraud Off Cycle bill on the source account was
    never debt-transferred (no Credit Allocation collection)."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        # RJ 2026-11-26: staged batch (temp tables), ~10-15 s - allow up to 3 min over the tunnel
        inputs = _find_inputs(body)
        res = mssql.run_query(conn, tnb_dashboard.build_not_transferred_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _tnb_accounts(conn, tnb_dashboard.shape_rows(_row_dicts(res)))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "rccs_count": len({r.get("cod_ref_complaint") for r in rows}),
            "half_done": sum(1 for r in rows if r.get("half_done"))}


# RJ 2026-12-09 Reading Discrepancies case 3: "Ele Active reactive reading, 1 is sent to bill, 1 anomalous for the same
# period and sector supply, same reading date. cycle reading". app/core/reading_active_reactive.py. Read only.
# (Placed after FindRequest - the annotation needs it defined.)
@app.post("/api/reading-discrepancies/active-reactive/detect")
def reading_discrepancies_active_reactive(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    """One row per pair: the Sent-to-bill (6000STSRED) cycle reading + the Anomalous (5000STSRED) one of the other usage type
    (active TPCONS0001 / reactive TPCONS0002), same electricity sector supply, billing period and reading date."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    try:
        res = mssql.run_query(conn, reading_active_reactive.build_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = reading_active_reactive.shape_rows(_row_dicts(res))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "supply_count": len({r.get("id_sector_supply") for r in rows})}


# RJ 2026-12-09 TNB Case 8: "Account with Only cancelled contracted service for each offered service. List the account
# and the sector supply under it, when was created and cancelled". app/core/tnb_only_cancelled.py. Read only.
@app.post("/api/tnb-dashboard/only-cancelled/detect")
def tnb_dashboard_only_cancelled_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    """One row per cancelled contract (sector supply) of an account + offered service whose contracts are ALL Cancelled."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    try:
        res = mssql.run_query(conn, tnb_only_cancelled.build_query(inputs), timeout_seconds=240)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = tnb_only_cancelled.shape_rows(_row_dicts(res))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "account_count": len({r.get("id_payment_form") for r in rows}),
            "all_cancelled_account_count": len({r.get("id_payment_form") for r in rows if str(r.get("acct_all_cancelled")) == "1"})}


@app.post("/api/tnb-dashboard/wrong-destination/detect")
def tnb_dashboard_wrong_destination_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    """Case 2 (RJ 2026-11-26): TNB bills transferred (Credit Allocation) whose transfer pair landed on an account that
    is not the RCCS's selected destination (TNBDESTACC). One row per bill."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        inputs = _find_inputs(body)
        res = mssql.run_query(conn, tnb_dashboard.build_wrong_destination_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _tnb_accounts(conn, tnb_dashboard.shape_wrong_destination_rows(_row_dicts(res)))
    rows = _rccs_dates(conn, rows, "actual_via_rccs", "actual_via_rccs_date")   # RJ 2026-12-20
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "rccs_count": len({r.get("cod_ref_complaint") for r in rows}),
            "after_selection": sum(1 for r in rows if not r.get("selected_after_transfer"))}


@app.post("/api/tnb-dashboard/cancelled-contract/detect")
def tnb_dashboard_cancelled_contract_detect(user: str = Depends(require_login)):
    """Tab 2 (RJ 2026-11-25): TNB RCCS whose account + offered service has a Cancelled contract; headline =
    RCCS whose only contracts on that service are Cancelled."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, tnb_dashboard.build_cancelled_contract_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _tnb_accounts(conn, tnb_dashboard.shape_cancelled_rows(_row_dicts(res)))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms,
            "only_cancelled_count": sum(1 for r in rows if r.get("only_cancelled"))}


@app.post("/api/tnb-dashboard/continues/detect")
def tnb_dashboard_continues_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    """Continues TNB (RJ 2026-12-06): open TNB RCCS (not Solved / Canceled / Rejected) whose sector supply has more
    TNB (8000STSRED) readings after the RCCS was created than the ones linked to it in GCCC_RELATION_ENTITY."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        inputs = _find_inputs(body)
        res = mssql.run_query(conn, tnb_dashboard.build_continues_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _tnb_accounts(conn, tnb_dashboard.shape_continues_rows(_row_dicts(res)))
    rows = _rccs_dates(conn, rows, "other_rccs", "other_rccs_date")   # RJ 2026-12-20
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "new_readings": sum(int(float(r.get("new_readings") or 0)) for r in rows)}


# Sanitary Status dashboard (RJ 2026-11-24) - app/core/sanitary_status.py. Read only.
@app.post("/api/sanitary-status/disc-charged/detect")
def sanitary_status_disc_charged_detect(user: str = Depends(require_login)):
    """Case 1: premise disconnected (latest sanitary-network action) but the active sanitary service is still on
    W-SAN01 Sanitary Charges (not the zero tariff / subsidy)."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, sanitary_status.build_disc_charged_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    for r in rows:
        r["cs_status_name"] = sanitary_status.CS_STATUS_NAMES.get(r.get("cs_status"), r.get("cs_status"))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms,
            "premise_count": len({r.get("id_premise") for r in rows})}


@app.post("/api/sanitary-status/water-terminated/detect")
def sanitary_status_water_terminated_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    """RJ 2026-12-06 Case 2: "Sanitary which is still active or pending termination, where the same account and
    gccom_supply, the water is already terminated" (no live water there). See sanitary_status.py."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    try:
        res = mssql.run_query(conn, sanitary_status.build_water_terminated_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    for r in rows:
        r["san_status_name"] = sanitary_status.CS_STATUS_NAMES_ALL.get(r.get("san_status"), r.get("san_status"))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "active": sum(1 for r in rows if r.get("san_status") == "ESTSC00002"),
            "pending_termination": sum(1 for r in rows if r.get("san_status") == "ESTSC00003")}


# Reprocess EFTS (RJ 2026-11-23) - app/core/efts_reprocess.py. Admin only: it re-sends real EFTS messages
# to the EFTS service on the SSH server (localhost:7005 there) through the Settings > SSH tunnel login.
class EftsFindRequest(BaseModel):
    ids: str = ""
    receiver: str = efts_reprocess.DEFAULT_RECEIVER
    sender: str = efts_reprocess.DEFAULT_SENDER
    message_type: str = efts_reprocess.DEFAULT_MESSAGE_TYPE
    priority: str = efts_reprocess.DEFAULT_PRIORITY


def _efts_fields(body) -> tuple[str, str, str, str]:
    try:
        return (efts_reprocess.check_field("receiver", body.receiver), efts_reprocess.check_field("sender", body.sender),
                efts_reprocess.check_field("messageType", body.message_type),
                efts_reprocess.check_field("priority", body.priority))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def _efts_read(ids: list[int]):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, efts_reprocess.build_query(ids))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return _row_dicts(res), res.elapsed_ms


@app.post("/api/efts/find")
def efts_find(body: EftsFindRequest, user: str = Depends(require_admin)):
    ids = efts_reprocess.parse_ids(body.ids)
    if not ids:
        raise HTTPException(status_code=400, detail="Enter at least one ID_EFTS_INPUT (one per line or comma separated).")
    if len(ids) > efts_reprocess.MAX_IDS:
        raise HTTPException(status_code=400, detail=f"Max {efts_reprocess.MAX_IDS} ids per search ({len(ids)} given).")
    receiver, sender, mtype, prio = _efts_fields(body)
    rows, ms = _efts_read(ids)
    shaped = efts_reprocess.shape_rows(rows, receiver, sender, mtype, prio)
    found = {r["id_efts_input"] for r in shaped}
    return {"rows": shaped, "count": len(shaped), "elapsed_ms": ms,
            "missing": [str(i) for i in ids if str(i) not in found], "url": efts_reprocess.SERVICE_URL}


class EftsSendRequest(EftsFindRequest):
    confirm_count: int = 0   # the page sends the number RJ confirmed; must match the ids


@app.post("/api/efts/send")
def efts_send(body: EftsSendRequest, user: str = Depends(require_admin)):
    """Re-reads the rows live, then POSTs each payload once (in order) through SSH. Never retries a send."""
    ids = efts_reprocess.parse_ids(body.ids)
    if not ids:
        raise HTTPException(status_code=400, detail="Tick at least one row to reprocess.")
    if len(ids) > efts_reprocess.MAX_SEND:
        raise HTTPException(status_code=400, detail=f"Max {efts_reprocess.MAX_SEND} messages per click ({len(ids)} ticked).")
    if body.confirm_count != len(ids):
        raise HTTPException(status_code=400, detail="Confirmation count does not match the ticked rows - press Reprocess again.")
    receiver, sender, mtype, prio = _efts_fields(body)
    rows, _ms = _efts_read(ids)
    by_id = {str(r.get("id_efts_input")): r for r in rows}
    ssh_cfg = load_config().ssh
    results, use_exec = [], False
    for i in ids:
        r = by_id.get(str(i))
        if r is None:
            results.append({"id_efts_input": str(i), "ok": False, "sent": False, "status": None,
                            "body": "Not found in EWA_GCCB_EFTS_INPUT - not sent.", "ms": 0, "via": ""})
            continue
        payload = efts_reprocess.build_body(r, receiver, sender, mtype, prio)
        if not payload["message"]:
            results.append({"id_efts_input": str(i), "msg_ref": payload["reference"], "ok": False, "sent": False,
                            "status": None, "body": "Empty message - not sent.", "ms": 0, "via": ""})
            continue
        try:
            if use_exec:
                res = ssh_tunnel.exec_curl(ssh_cfg, efts_reprocess.curl_exec_command(payload))
            else:
                try:
                    res = ssh_tunnel.http_post(ssh_cfg, efts_reprocess.SERVICE_HOST, efts_reprocess.SERVICE_PORT,
                                               efts_reprocess.SERVICE_PATH, efts_reprocess.body_json(payload).encode("utf-8"))
                except ssh_tunnel.ChannelRefused:
                    use_exec = True   # nothing was sent - run RJ's curl on the SSH server instead (this and the rest)
                    res = ssh_tunnel.exec_curl(ssh_cfg, efts_reprocess.curl_exec_command(payload))
        except Exception as exc:  # noqa: BLE001 - SSH login failed etc.: nothing sent for this row
            res = {"ok": False, "sent": False, "status": None, "body": f"SSH: {exc}", "ms": 0, "via": ""}
        results.append({"id_efts_input": str(i), "msg_ref": payload["reference"], **res})
    ok = sum(1 for x in results if x.get("ok"))
    lines = [f"-- Reprocess EFTS by {user}: {ok} OK / {len(results) - ok} failed - {efts_reprocess.SERVICE_URL}"]
    for x in results:
        lines.append(f"-- {x['id_efts_input']} ref {x.get('msg_ref', '')}: {'OK' if x.get('ok') else 'FAILED'} "
                     f"HTTP {x.get('status')} via {x.get('via') or '-'} - {str(x.get('body') or '')[:200]}")
    lines += [efts_reprocess.curl_text(efts_reprocess.build_body(by_id[str(i)], receiver, sender, mtype, prio))
              for i in ids if str(i) in by_id]
    _record_script(user, script_history.KIND_EFTS_REPROCESS,
                   f"Reprocess EFTS - {len(results)} message(s), {ok} OK, id(s) {', '.join(map(str, ids[:10]))}",
                   "REPROCESS_EFTS", "\n".join(lines), statements=len(results))
    return {"results": results, "ok": ok, "failed": len(results) - ok, "url": efts_reprocess.SERVICE_URL}


@app.post("/api/efts/route-check")
def efts_route_check(user: str = Depends(require_admin)):
    """Is the EFTS service port reachable through SSH? Opens and closes a channel - sends nothing."""
    try:
        return ssh_tunnel.route_check(load_config().ssh, efts_reprocess.SERVICE_HOST, efts_reprocess.SERVICE_PORT)
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "message": str(exc)}


# SR Quick FIX tab 2 (RJ 2026-11-17): SANITARY ANOMALY - H2O Pending - by SR code
class SanH2oDetectRequest(BaseModel):
    sr_codes: str = ""
    mode: str = "bysr"   # RJ 2026-11-18: "all" = every unresolved WATERNOTBI anomaly with an ID_SERVREQ


def _sanh2o_scan(conn, codes: list[str], detect_all: bool = False) -> tuple[list[dict], list[dict], float]:
    ares = mssql.run_query(conn, sr_quick_fix.build_sanh2o_anomalies_query(codes, detect_all=detect_all))
    anoms = _row_dicts(ares)
    ms = ares.elapsed_ms
    links: list[dict] = []
    aids = sr_quick_fix.clean_ids(a.get("id_anomalous") for a in anoms)
    for s in range(0, len(aids), 1000):
        lres = mssql.run_query(conn, sr_quick_fix.build_sanh2o_links_query(aids[s:s + 1000]))
        links += _row_dicts(lres)
        ms += lres.elapsed_ms
    by_a: dict[str, list[dict]] = {}
    for l in links:
        by_a.setdefault(str(l.get("id_anomalous")), []).append(l)
    for a in anoms:
        ls = by_a.get(str(a.get("id_anomalous")), [])
        a["links"] = ls
        a["itb_to_move"] = sorted({str(l.get("id_item_to_bill")) for l in ls
                                   if str(l.get("itb_status")) == sr_quick_fix.ITB_ANOMALOUS})
    return anoms, links, ms


@app.post("/api/sr-quick-fix/san-h2o/detect")
def sr_san_h2o_detect(body: SanH2oDetectRequest, user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    detect_all = body.mode == "all"
    codes = [] if detect_all else sr_quick_fix.clean_sr_codes(body.sr_codes)
    if not codes and not detect_all:
        raise HTTPException(status_code=400, detail="Enter at least one SR code.")
    try:
        anoms, links, ms = _sanh2o_scan(conn, codes, detect_all)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    found = {str(a.get("sr_code")).upper() for a in anoms}
    return {
        "rows": anoms, "count": len(anoms), "sr_codes": codes, "mode": "all" if detect_all else "bysr",
        "missing_sr": [c for c in codes if c not in found],
        "sr_count": len(found), "account_count": len({a.get("account") for a in anoms}),
        "itb_to_move": len({i for a in anoms for i in a["itb_to_move"]}),
        "elapsed_ms": ms,
    }


class SanH2oGenerateRequest(BaseModel):
    sr_codes: str = ""
    mode: str = "bysr"
    anomaly_ids: list[str] = []
    program: str = sr_quick_fix.SANH2O_DEFAULT_PROGRAM
    audit_user: str = sr_quick_fix.DEFAULT_USER
    clean: bool = False


@app.post("/api/sr-quick-fix/san-h2o/generate")
def sr_san_h2o_generate(body: SanH2oGenerateRequest, user: str = Depends(require_editor)):
    """Re-scans live; only anomalies both selected AND still unresolved go in."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    detect_all = body.mode == "all"
    codes = [] if detect_all else sr_quick_fix.clean_sr_codes(body.sr_codes)
    scope = {str(x).strip() for x in body.anomaly_ids if str(x).strip()}
    if (not codes and not detect_all) or not scope:
        raise HTTPException(status_code=400, detail="Select at least one anomaly.")
    try:
        anoms, links, _ms = _sanh2o_scan(conn, codes, detect_all)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    selected = [a for a in anoms if str(a.get("id_anomalous")) in scope]
    if not selected:
        raise HTTPException(status_code=400, detail="None of the selected anomalies are still unresolved - re-scan.")
    program = body.program.strip() or sr_quick_fix.SANH2O_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or sr_quick_fix.DEFAULT_USER
    sql_text, rollback, counts = sr_quick_fix.build_sanh2o_script(
        selected, links, program=program, user=audit_user, clean=body.clean)
    srs = sorted({str(a.get("sr_code")) for a in selected})
    _record_script(user, script_history.KIND_SR_SAN_H2O,
                   f"Sanitary Anomaly - H2O Pending - {counts['anomalies']} anomaly(ies), SR {', '.join(srs[:10])}",
                   program, sql_text, statements=sql_text.count("UPDATE "))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Sanitary Anomaly - H2O Pending",
                   program, rollback, statements=rollback.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": rollback, "anomaly_count": counts["anomalies"],
            "itb_count": counts["itbs"], "skipped": len(scope) - len(selected)}


# ---------------------------------------------------------------------
# FIX BILLING CAMPAIGN 2026 (RJ 2026-10-18) - app/core/fix_billing_campaign.py
# EWA_DDI_ELIGIBILITY + subsidy wallet + /mobileapp/complaint requests + RCCS attributes
# ---------------------------------------------------------------------
# RJ 2026-11-08: "optimize FIX BILLING CAMPAIGN 2026, also try to have a cache of the last data
# loaded, and try to slowly load the data at the background when in rest mode".
# Every FIX BILLING data set is kept as the LAST loaded result on disk (data/cache/fbc_*.json.gz,
# survives a restart) + in memory. Requests take `cache`:
#   "prefer"  -> return the last loaded result instantly when there is one (any age), else run;
#   "refresh" -> run the query and store it (Scan button, idle background refresh).
# Responses carry cached_at (ISO) and from_cache.
import gzip as _fbc_gzip, hashlib as _fbc_hash, json as _fbc_json, threading as _fbc_threading
_FBC_CACHE_DIR = Path(__file__).resolve().parent.parent / "data" / "cache"
_FBC_MEM: dict = {}
_FBC_LOCK = _fbc_threading.Lock()


def _fbc_cache_path(kind: str, params: dict) -> Path:
    h = _fbc_hash.sha1(_fbc_json.dumps(params, sort_keys=True).encode()).hexdigest()[:12]
    return _FBC_CACHE_DIR / f"fbc_{kind}_{h}.json.gz"


def _fbc_cached(kind: str, params: dict, mode: str, compute):
    """Return (payload, from_cache). compute() -> JSON-able dict (run the SQL)."""
    path = _fbc_cache_path(kind, params)
    if mode != "refresh":
        hit = _FBC_MEM.get(path.name)
        if hit is None and path.exists():
            try:
                with _fbc_gzip.open(path, "rt", encoding="utf-8") as fh:
                    hit = _fbc_json.load(fh)
                _FBC_MEM[path.name] = hit
            except Exception:
                hit = None
        if hit is not None:
            return hit, True
    payload = compute()
    payload["cached_at"] = datetime.now().isoformat(timespec="seconds")
    with _FBC_LOCK:
        _FBC_MEM[path.name] = payload
        try:
            _FBC_CACHE_DIR.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            with _fbc_gzip.open(tmp, "wt", encoding="utf-8") as fh:
                _fbc_json.dump(payload, fh, default=str)
            os.replace(tmp, path)
        except Exception:
            pass   # memory copy still serves
    return payload, False


@app.get("/api/fix-billing-campaign/cache-status")
def fix_billing_campaign_cache_status(user: str = Depends(require_login)):
    """Age of every cached FIX BILLING data set (for the idle background refresh)."""
    out = []
    if _FBC_CACHE_DIR.exists():
        for p in _FBC_CACHE_DIR.glob("fbc_*.json.gz"):
            out.append({"file": p.name, "kind": p.name.split("_")[1],
                        "saved_at": datetime.fromtimestamp(p.stat().st_mtime).isoformat(timespec="seconds"),
                        "age_seconds": int(time.time() - p.stat().st_mtime)})
    return {"items": out}


class FixBillingCampaignRequest(BaseModel):
    scope: str = "all"   # RJ 2026-10-21: request-based scopes (fix_billing_campaign.SCOPES)
    since: str = fix_billing_campaign.DEFAULT_SINCE
    cache: str = "refresh"   # RJ 2026-11-08: "prefer" = last loaded result, "refresh" = run
    # RJ 2026-12-20 ("fix billing campaign is very slow ... just do paging, show first 1000"): the page used to receive
    # every row at once (~50k rows, ~93 MB of JSON). limit = rows to return starting at offset (0 = all, the old
    # behaviour); the totals below always cover ALL rows, so the Overview card is unchanged.
    offset: int = Field(default=0, ge=0)
    limit: int = Field(default=0, ge=0, le=100000)


@app.post("/api/fix-billing-campaign/detect")
def fix_billing_campaign_detect(body: FixBillingCampaignRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        # RJ 2026-11-08: the SQL is always the "all" shape (scope applied below), so the cache is
        # keyed on `since` only and every scope reuses it.
        sql_text = fix_billing_campaign.build_query("all", body.since)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    def _compute():
        res = mssql.run_query(conn, sql_text, timeout_seconds=300)
        return {"columns": list(res.columns),
                "rows": [fix_billing_campaign.shape_row({c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)})
                         for r in res.rows],
                "elapsed_ms": res.elapsed_ms}
    try:
        # "detectfb" (RJ 2026-11-09: fixed billing base) - new key so an old request-based cache is not served
        cached, from_cache = _fbc_cached("detectfb", {"since": body.since}, body.cache, _compute)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if from_cache:   # keep "ℹ Query used" filled on a cache hit
        cap = _SQL_CAPTURE.get()
        if cap is not None:
            cap.append(f"-- (cached result from {cached.get('cached_at')})\n" + sql_text)

    class _Res:   # same attribute names the code below used on the live result
        columns = cached["columns"]
        elapsed_ms = cached.get("elapsed_ms")
    res = _Res
    rows = list(cached["rows"])
    # RJ 2026-11-01: scope filtered here (the SQL always runs the fast "all" shape)
    if body.scope and body.scope != "all":
        rows = [r for r in rows if fix_billing_campaign.scope_match(r, body.scope)]
    # RJ 2026-10-21: rows come from the requests; EWA_DDI_ELIGIBILITY values are the
    # EWA_* columns at the end (info only).
    ewa_cols = [c.lower() for c in res.columns if c.upper().startswith("EWA_")]
    # RJ 2026-10-29: default page view = every successful request / RCCS except cancelled ones;
    # accounts with 2+ of them are only marked "Multi RCCS". main_count / multi_accounts mirror the
    # page defaults (Overview card = main_count).
    # RJ 2026-11-01: cancelled RCCS are now INCLUDED by default ("include it but add a filter") -
    # main_count = every row; wallet_cancelled = rows with a wallet whose RCCS is Canceled.
    per_acc: dict = {}
    for r in rows:
        per_acc[r.get("account")] = per_acc.get(r.get("account"), 0) + 1
    main_count = sum(per_acc.values())
    wallet_cancelled = sum(1 for r in rows if r.get("has_wallet")
                           and str(r.get("rccs_status") or "") == fix_billing_campaign.CANCELLED_RCCS_STATUS)
    multi_accounts = sum(1 for n in per_acc.values() if n > 1)
    page = rows[body.offset:body.offset + body.limit] if body.limit else rows
    has_more = bool(body.limit) and body.offset + body.limit < len(rows)
    return {"rows": page, "offset": body.offset, "has_more": has_more,
            "count": len(rows), "main_count": main_count, "multi_accounts": multi_accounts,
            "wallet_cancelled": wallet_cancelled,
            "cancelled_status": fix_billing_campaign.CANCELLED_RCCS_STATUS,
            "ewa_columns": ewa_cols, "scope": body.scope, "since": body.since,
            "row_cap": fix_billing_campaign.ROW_CAP, "attrs": fix_billing_campaign.ATTRS,
            "elapsed_ms": res.elapsed_ms, "cached_at": cached.get("cached_at"), "from_cache": from_cache}


# RJ 2026-11-01: tab "Bahraini First Account categories" (fix_billing_campaign.build_bfa_categories_query)
class BfaCategoriesRequest(BaseModel):
    billing_period: int = fix_billing_campaign.BFA_PERIOD_DEFAULT
    since: str = fix_billing_campaign.DEFAULT_SINCE
    include_all_others: bool = False   # RJ 2026-11-01: list all ~294k "Others" rows (heavy)
    cache: str = "refresh"             # RJ 2026-11-08: "prefer" | "refresh"


@app.post("/api/fix-billing-campaign/bfa-categories")
def fix_billing_campaign_bfa_categories(body: BfaCategoriesRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        sql_text = fix_billing_campaign.build_bfa_categories_query(body.billing_period, body.since,
                                                                   body.include_all_others)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    def _compute():
        res = mssql.run_query(conn, sql_text, timeout_seconds=300)
        tot_keys = ("cat1_total", "cat1_gen", "cat2_total", "cat2_gen", "cat3_total", "cat3_gen")
        rows, totals = [], {}
        for r in res.rows:
            d = {c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)}
            if not totals:
                totals = {k: d.get(k) for k in tot_keys}
            for k in tot_keys:   # constant on every row - sent once in "totals"
                d.pop(k, None)
            rows.append(d)
        return {"rows": rows, "count": len(rows), "totals": totals,
                "categories": list(fix_billing_campaign.BFA_CATEGORIES), "all_others": body.include_all_others,
                "billing_period": body.billing_period, "since": body.since, "elapsed_ms": res.elapsed_ms}
    try:
        payload, from_cache = _fbc_cached("bfa", {"bp": body.billing_period, "since": body.since,
                                                  "all": body.include_all_others}, body.cache, _compute)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if from_cache:
        cap = _SQL_CAPTURE.get()
        if cap is not None:
            cap.append(f"-- (cached result from {payload.get('cached_at')})\n" + sql_text)
    return {**payload, "from_cache": from_cache}


# RJ 2026-10-23: tab 2 "Subsidized - planned billing" (fix_billing_campaign.build_subsidy_planned_query)
class SubsidyPlannedRequest(BaseModel):
    billing_period: int = fix_billing_campaign.SUBSIDY_PERIOD_DEFAULT
    cache: str = "refresh"   # RJ 2026-11-08: "prefer" | "refresh"


@app.post("/api/fix-billing-campaign/subsidy-planned")
def fix_billing_campaign_subsidy_planned(body: SubsidyPlannedRequest, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    sql_text = fix_billing_campaign.build_subsidy_planned_query(body.billing_period)

    def _compute():
        res = mssql.run_query(conn, sql_text, timeout_seconds=300)
        rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
        return {"rows": rows, "count": len(rows), "billing_period": body.billing_period,
                "planned_days": fix_billing_campaign.PLANNED_BILLING_DAYS,
                "tariffs": fix_billing_campaign.SUBSIDY_FARES, "elapsed_ms": res.elapsed_ms}
    try:
        payload, from_cache = _fbc_cached("planned", {"bp": body.billing_period}, body.cache, _compute)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if from_cache:
        cap = _SQL_CAPTURE.get()
        if cap is not None:
            cap.append(f"-- (cached result from {payload.get('cached_at')})\n" + sql_text)
    return {**payload, "from_cache": from_cache}


# RJ 2026-10-18: raw request JSON for one message (table "JSON" column, on demand)
@app.get("/api/fix-billing-campaign/request/{id_seq}")
def fix_billing_campaign_request(id_seq: int, user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, fix_billing_campaign.build_request_json_query(id_seq))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    if not res.rows:
        raise HTTPException(status_code=404, detail="Request not found.")
    return {c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, res.rows[0])}


# RJ 2026-11-29: tab "Cancellation" - pasted accounts -> their EWA_GCCOM_FIXED_BILLING rows + subsidy
# wallet; script = fixed billing IND_ACTIVE 0 / WITHDRAWAL_DATE today / TO = FROM period + wallet
# COD_BEHAVIOUR RCCSCRDU03 (fix_billing_campaign.build_cancel_script). No cache - always live.
def _fb_cancel_scan(conn, accounts: list[str]):
    fb_rows, w_rows, fb_cols, w_cols, ms = [], [], set(), set(), 0.0
    for s in range(0, len(accounts), fix_billing_campaign.CANCEL_CHUNK):
        ch = accounts[s:s + fix_billing_campaign.CANCEL_CHUNK]
        fres = mssql.run_query(conn, fix_billing_campaign.build_cancel_fb_query(ch), timeout_seconds=300)
        fb_rows += _row_dicts(fres)
        fb_cols |= {c.upper() for c in fres.columns}
        wres = mssql.run_query(conn, fix_billing_campaign.build_cancel_wallet_query(ch), timeout_seconds=300)
        w_rows += _row_dicts(wres)
        w_cols |= {c.upper() for c in wres.columns}
        ms += (fres.elapsed_ms or 0) + (wres.elapsed_ms or 0)
    return fb_rows, w_rows, fb_cols, w_cols, ms


# RJ 2026-12-30: tab "Monthly Credit Wallet release" - every subsidy wallet + the credit released in the month.
# Logic in web/wallet_release.py, SQL in app/core/wallet_release.py. Read only.
class WalletReleaseRequest(BaseModel):
    month: str = ""     # YYYY-MM; empty = current month
    inputs: str = ""    # Search: accounts / wallet ids; empty = Detect all


@app.post("/api/fix-billing-campaign/wallet-release")
def fix_billing_wallet_release(body: WalletReleaseRequest, user: str = Depends(require_login)):
    from web import wallet_release
    return _pending_bills_call(wallet_release.scan, body.month, body.inputs)


class FbCancelScanRequest(BaseModel):
    accounts: str = ""


@app.post("/api/fix-billing-campaign/cancel/scan")
def fix_billing_cancel_scan(body: FbCancelScanRequest, user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    accounts = fix_billing_campaign.clean_cancel_accounts(body.accounts)
    if not accounts:
        raise HTTPException(status_code=400, detail="Paste at least one account.")
    if len(accounts) > fix_billing_campaign.CANCEL_MAX_ACCOUNTS:
        raise HTTPException(status_code=400, detail=f"Max {fix_billing_campaign.CANCEL_MAX_ACCOUNTS:,} accounts per scan.")
    try:
        fb_rows, w_rows, fb_cols, w_cols, ms = _fb_cancel_scan(conn, accounts)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    beh = fix_billing_campaign.CANCEL_BEHAVIOUR
    # one entry per pasted account (input order): its fixed billing rows + wallet(s)
    by_fb: dict[str, list] = {}
    for r in fb_rows:
        r["active"] = fix_billing_campaign._is_one(r.get("ind_active"))
        by_fb.setdefault(str(r.get("account")), []).append(r)
    by_w: dict[str, list] = {}
    found = set()
    for r in w_rows:
        found.add(str(r.get("account")))
        if str(r.get("id_wallet") or "").strip():
            by_w.setdefault(str(r.get("account")), []).append(r)
    pf_of = {str(r.get("account")): r.get("pf_id") for r in w_rows}
    items = []
    for a in accounts:
        fbs, ws = by_fb.get(a, []), by_w.get(a, [])
        act = [f for f in fbs if f["active"]]
        w_change = [w for w in ws if str(w.get("cod_behaviour") or "").strip() != beh]
        if a not in found:
            state = "not_found"
        elif act:
            state = "to_cancel"
        elif fbs:
            state = "already_inactive"
        else:
            state = "no_fixed_billing"
        items.append({"account": a, "id_payment_form": pf_of.get(a), "state": state, "fixed_billing": fbs,
                      "wallets": ws, "active_fb": len(act), "wallet_change": len(w_change),
                      "actionable": bool(act or w_change)})
    return {
        "items": items, "count": len(items), "elapsed_ms": ms,
        "to_cancel": sum(1 for i in items if i["state"] == "to_cancel"),
        "already_inactive": sum(1 for i in items if i["state"] == "already_inactive"),
        "no_fixed_billing": sum(1 for i in items if i["state"] == "no_fixed_billing"),
        "not_found": sum(1 for i in items if i["state"] == "not_found"),
        "wallet_change": sum(i["wallet_change"] for i in items),
        "wallet_already": sum(1 for i in items for w in i["wallets"] if str(w.get("cod_behaviour") or "").strip() == beh),
        "no_wallet": sum(1 for i in items if i["state"] != "not_found" and not i["wallets"]),
        "target_behaviour": beh,
        "fb_audit": [c for c in fix_billing_campaign.AUDIT_COLS if c in fb_cols],
        "wallet_audit": [c for c in fix_billing_campaign.AUDIT_COLS if c in w_cols],
    }


class FbCancelGenerateRequest(BaseModel):
    accounts: list[str] = []      # the ticked accounts (re-scanned live here)
    program: str = fix_billing_campaign.CANCEL_DEFAULT_PROGRAM
    audit_user: str = fix_billing_campaign.CANCEL_DEFAULT_USER
    clean: bool = False


@app.post("/api/fix-billing-campaign/cancel/generate")
def fix_billing_cancel_generate(body: FbCancelGenerateRequest, user: str = Depends(require_editor)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    accounts = fix_billing_campaign.clean_cancel_accounts(body.accounts)
    if not accounts:
        raise HTTPException(status_code=400, detail="Select at least one account.")
    try:
        fb_rows, w_rows, fb_cols, w_cols, _ms = _fb_cancel_scan(conn, accounts)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    program = body.program.strip() or fix_billing_campaign.CANCEL_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or fix_billing_campaign.CANCEL_DEFAULT_USER
    try:
        sql_text, rollback, counts = fix_billing_campaign.build_cancel_script(
            fb_rows, w_rows, accounts, fb_cols=fb_cols, w_cols=w_cols, program=program,
            user=audit_user, clean=body.clean)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _record_script(user, script_history.KIND_FB_CANCEL,
                   f"FIX BILLING CANCELLATION - {counts['fb_rows']} fixed billing row(s), {counts['wallets']} wallet(s), "
                   f"{len(accounts)} account(s): {', '.join(accounts[:10])}{' ...' if len(accounts) > 10 else ''}",
                   program, sql_text, statements=sql_text.count("UPDATE "))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of FIX BILLING CANCELLATION",
                   program, rollback, statements=rollback.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": rollback, **counts}


# ---------------------------------------------------------------------
# Pending Service Request (RJ 2026-10-09) - app/core/pending_service_request.py
# ---------------------------------------------------------------------
@app.post("/api/pending-sr/detect")
def pending_service_request_detect(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, pending_service_request.build_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    by_status: dict[str, int] = {}
    for r in rows:
        by_status[r.get("status") or "?"] = by_status.get(r.get("status") or "?", 0) + 1
    return {"rows": rows, "count": len(rows), "by_status": by_status, "elapsed_ms": res.elapsed_ms}


# ---------------------------------------------------------------------
# Rebilling Monitor (RJ 2026-10-09) - every rebilling activity a ScriptGen
# script inserted (DESCRIPTION tag), status in English. See
# app/core/rebilling_monitor.py.
# ---------------------------------------------------------------------
# RJ 2026-10-18: main tab "Open rebillings" - every activity not Rejected / Rebilled
@app.post("/api/rebilling-monitor/open")
def rebilling_monitor_open(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, rebilling_monitor.build_open_query(), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    tags = rebilling_monitor.TAGS
    for r in rows:
        r["aging"] = rebilling_monitor.aging_bucket(r.get("age_days"))
        r["source"] = tags.get(r.get("description") or "", "")
        rebilling_monitor.shape_open_row(r)   # RJ 2026-10-18: rebilling state from bill lines
    return {"rows": rows, "count": len(rows),
            "states": [s[0] for s in rebilling_monitor.REB_STATES] + [rebilling_monitor.STATE_NO_LINES, "Other"],
            "dn_status_names": rebilling_monitor.DN_STATUS_NAMES,
            "aging_buckets": [b[1] for b in rebilling_monitor.AGING_BUCKETS],
            "elapsed_ms": res.elapsed_ms}


@app.post("/api/rebilling-monitor/detect")
def rebilling_monitor_detect(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, rebilling_monitor.build_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    out = rebilling_monitor.shape(rows)
    out["stuck_days_default"] = rebilling_monitor.DEFAULT_STUCK_DAYS
    return out


# RJ 2026-11-26: tab 3 "Rebilling complete with offline task error" - RCCS (ACTI600007) / SR (ACTI600008)
# "End Massive Rebilling Activity" action still Pending although its rebilling is Rebilled.
# app/core/rebilling_offline_error.py
def _rebilling_offline_rows(inputs: list[str] | None = None):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, rebilling_offline_error.build_detect_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return rebilling_offline_error.shape_rows(_row_dicts(res)), res.elapsed_ms


@app.post("/api/rebilling-monitor/offline-error/detect")
def rebilling_offline_error_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    inputs = _find_inputs(body)
    rows, ms = _rebilling_offline_rows(inputs)
    return {"rows": rows, "searched": inputs, **rebilling_offline_error.summary(rows), "states": rebilling_offline_error.STATES,
            "cases": {k: {"label": v["label"], "program": v["program"], "action": v["action"]}
                      for k, v in rebilling_offline_error.CASES.items()},
            "default_user": rebilling_offline_error.DEFAULT_USER, "elapsed_ms": ms}


class RebillingOfflineFixRequest(BaseModel):
    activity_ids: list[str]
    user: str = rebilling_offline_error.DEFAULT_USER
    program_rccs: str = rebilling_offline_error.CASES["RCCS"]["program"]
    program_sr: str = rebilling_offline_error.CASES["SR"]["program"]
    clean: bool = False


@app.post("/api/rebilling-monitor/offline-error/generate")
def rebilling_offline_error_generate(body: RebillingOfflineFixRequest, user: str = Depends(require_editor)):
    """Re-scans live; only selected cases still 'complete' get the fix (RJ's two scripts)."""
    if not body.activity_ids:
        raise HTTPException(status_code=400, detail="Select at least one case.")
    rows, _ = _rebilling_offline_rows()
    try:
        sql_text, rollback, counts = rebilling_offline_error.build_fix_script(
            rows, body.activity_ids, user=body.user,
            programs={"RCCS": body.program_rccs, "SR": body.program_sr}, clean=body.clean)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    program = ", ".join(p for p, n in ((body.program_rccs, counts["rccs"]), (body.program_sr, counts["sr"])) if n)
    _record_script(user, script_history.KIND_REBILLING_OFFLINE_ERROR,
                   f"Rebilling complete with offline task error - {counts['rccs']} RCCS, {counts['sr']} SR",
                   program, sql_text, statements=sql_text.count("UPDATE "))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Rebilling complete with offline task error",
                   program, rollback, statements=rollback.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": rollback, **counts}


# RJ 2026-11-26: tab 4 "Rebilling with anomaly in bill date (LACKS DATA)" - Disputed bills whose rebilling line is
# Anomalous 'NOSUFDATFO - Lacks Data'; fix = LAST_BILLING_DATE := READING_PREV_DATE. app/core/rebilling_lacks_data.py
def _rebilling_lacks_data_rows(inputs: list[str] | None = None):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, rebilling_lacks_data.build_detect_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return rebilling_lacks_data.shape_rows(_row_dicts(res)), res.elapsed_ms


@app.post("/api/rebilling-monitor/lacks-data/detect")
def rebilling_lacks_data_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    inputs = _find_inputs(body)
    rows, ms = _rebilling_lacks_data_rows(inputs)
    return {"rows": rows, "searched": inputs, **rebilling_lacks_data.summary(rows), "reason": rebilling_lacks_data.REASON_LABEL,
            "default_program": rebilling_lacks_data.DEFAULT_PROGRAM, "default_user": rebilling_lacks_data.DEFAULT_USER,
            "elapsed_ms": ms}


class RebillingLacksDataFixRequest(BaseModel):
    bill_ids: list[str]
    user: str = rebilling_lacks_data.DEFAULT_USER
    program: str = rebilling_lacks_data.DEFAULT_PROGRAM
    clean: bool = False


@app.post("/api/rebilling-monitor/lacks-data/generate")
def rebilling_lacks_data_generate(body: RebillingLacksDataFixRequest, user: str = Depends(require_editor)):
    """Re-scans live; only selected bills that still need the date change are scripted."""
    if not body.bill_ids:
        raise HTTPException(status_code=400, detail="Select at least one bill.")
    rows, _ = _rebilling_lacks_data_rows()
    try:
        sql_text, rollback, counts = rebilling_lacks_data.build_fix_script(
            rows, body.bill_ids, user=body.user, program=body.program, clean=body.clean)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    program = body.program.strip() or rebilling_lacks_data.DEFAULT_PROGRAM
    _record_script(user, script_history.KIND_REBILLING_LACKS_DATA,
                   f"Rebilling LACKS DATA - LAST_BILLING_DATE of {counts['bills']} disputed bill(s)",
                   program, sql_text, statements=sql_text.count("UPDATE "))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Rebilling LACKS DATA bill date fix",
                   program, rollback, statements=rollback.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": rollback, **counts}


# RJ 2026-12-01: Hierarchy Analysis tab 2 "Distribution on Main coupled" - Distribution readings (TIPTL00017) created
# while the MP was Main coupled (TIPEQM0005, from MP history) under a main on module 1130. app/core/coupled_distribution.py
@app.post("/api/hierarchy-analysis/coupled-distribution/detect")
def hierarchy_coupled_distribution_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    inputs = _find_inputs(body)
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, coupled_distribution.build_detect_query(inputs), timeout_seconds=240)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = coupled_distribution.shape_rows(_row_dicts(res))
    return {"rows": rows, "searched": inputs, **coupled_distribution.summary(rows), "elapsed_ms": res.elapsed_ms}


class UnusualSanitaryRebillRequest(BaseModel):
    bill_ids: list[str]
    user: str = double_itb.FIX_USER_DEFAULT
    program: str = unusual_sanitary.FIX_PROGRAM_DEFAULT
    creation_user: int = double_itb.REB_CREATION_USER_DEFAULT
    batch: bool = True
    clean: bool = False


@app.post("/api/unusual-sanitary/rebilling")
def unusual_sanitary_rebilling(body: UnusualSanitaryRebillRequest, user: str = Depends(require_editor)):
    """RJ 2026-10-09: rebilling script for the selected high-Sanitary bills -
    one activity per Sanitary bill holding the Sanitary + Water bill(s), same
    criteria as DOUBLE ITB, DESCRIPTION 'WRONG-SANITARY HIGH BILL', plus the
    monitoring query. Re-reads the live state first (open rebillings skipped)."""
    ids = [str(x).strip() for x in body.bill_ids if str(x).strip().isdigit()]
    if not ids:
        raise HTTPException(status_code=400, detail="Select at least one bill.")
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, unusual_sanitary.build_rebilling_context_query(ids))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): v for c, v in zip(res.columns, r)} for r in res.rows]
    # RJ 2026-10-14: Generated Sanitary bills get a correction (reading rows +
    # XML + cancel + item to bill Pending) instead of a rebilling.
    gen_ids = [str(r.get("san_id_bill")) for r in rows if r.get("san_status") == unusual_sanitary.BILL_STATUS_GENERATED]
    fix_rows: list[dict] = []
    if gen_ids:
        try:
            fres = mssql.run_query(conn, unusual_sanitary.build_generated_fix_context_query(gen_ids))
        except mssql.ConnectionError_ as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        fix_rows = [{c.lower(): v for c, v in zip(fres.columns, r)} for r in fres.rows]
    program = (body.program or "").strip() or unusual_sanitary.FIX_PROGRAM_DEFAULT
    out = unusual_sanitary.build_rebilling_script(
        rows, user=(body.user or "").strip() or double_itb.FIX_USER_DEFAULT,
        program=program, creation_user=body.creation_user, batch=body.batch, clean=body.clean,
        fix_rows=fix_rows)
    if out["rebilling_count"] or out.get("fix_count"):   # nothing generated -> nothing to keep
        _record_script(user, script_history.KIND_HIGH_SANITARY_REBILLING,
                       f"High Sanitary rebilling ({out['rebilling_count']} activity(ies), {out['bill_count']} bill(s))"
                       f" + {out.get('fix_count', 0)} Generated-bill correction(s)",
                       program, out["sql_text"], out["rebilling_count"] + out.get("fix_count", 0), len(out["warnings"]))
    if out.get("rollback_sql"):
        _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of High Sanitary rebilling",
                       program, out["rollback_sql"], out["rebilling_count"], 0)
    return out


@app.post("/api/wrong-bill/perc-dist/detect")
def wrong_bill_perc_dist_detect(user: str = Depends(require_login)):
    """Wrong Bill Case 2 (RJ 2026-10-01): % distribution primaries (calc
    module 1150) with an active secondary that has a current device. One
    entry per primary with its secondaries as details."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, wrong_bill_perc_dist.build_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    flat = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    primaries = wrong_bill_perc_dist.group_rows(flat)
    return {
        "primaries": primaries,
        "primary_count": len(primaries),
        "metered_secondary_count": sum(p["metered_count"] for p in primaries),
        "secondary_count": len(flat),
    }


class WrongBillSanitaryZeroRequest(BaseModel):
    id_billing_period: Optional[str] = None
    billing_periods: list[str] = []      # several periods (RJ 2026-10-01)
    date_from: Optional[str] = None      # bill CREATE_DATE range (inclusive)
    date_to: Optional[str] = None


def _current_billing_period_id(conn) -> Optional[int]:
    res = mssql.run_query(conn, wrong_billed_consumption.build_billing_periods_query())
    for r in res.rows:
        row = dict(zip([c.upper() for c in res.columns], r))
        if str(diff_engine.cell_display(row.get("IS_CURRENT"))) == "1":
            return int(row["ID_BILLING_PERIOD"])
    return None


@app.post("/api/wrong-bill/sanitary-zero/detect")
def wrong_bill_sanitary_zero_detect(body: WrongBillSanitaryZeroRequest | None = None, user: str = Depends(require_login)):
    """Wrong Bill Case 3 (RJ 2026-10-01): charging-tariff Sanitary bill with
    SANITARY = 0 while the same account's water bill (same period + billing
    date) has CONCSMO003 > 0. Scope: one billing period (default current)
    or a billing-date range."""
    body = body or WrongBillSanitaryZeroRequest()
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        raw = [p.strip() for p in (body.billing_periods or []) if p and p.strip()]
        if (body.id_billing_period or "").strip():
            raw.append(body.id_billing_period.strip())
        if any(not p.isdigit() for p in raw):
            raise HTTPException(status_code=400, detail="Billing period ids must be numeric.")
        periods = sorted({int(p) for p in raw})
        has_dates = bool(body.date_from or body.date_to)
        if not periods and not has_dates:
            current = _current_billing_period_id(conn)
            if current is None:
                raise HTTPException(status_code=400, detail="No current billing period found - pick one.")
            periods = [current]
        id_from = id_to = None
        if has_dates and body.date_from and body.date_to:
            # Step 1: resolve the ID_BILL window for the creation dates, then
            # pass it as literals (keeps the main query on a PK seek).
            rng = mssql.run_query(conn, wrong_bill_sanitary_zero.build_id_range_query(body.date_from, body.date_to))
            if rng.rows:
                id_from, id_to = int(rng.rows[0][0]), int(rng.rows[0][1])
        sql = wrong_bill_sanitary_zero.build_query(
            billing_periods=periods,
            date_from=body.date_from if has_dates else None,
            date_to=body.date_to if has_dates else None,
            id_from=id_from, id_to=id_to,
        )
        scope = {"billing_periods": periods, "date_from": body.date_from if has_dates else None,
                 "date_to": body.date_to if has_dates else None}
        res = mssql.run_query(conn, sql)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]
    return {
        "scope": scope,
        "rows": rows,
        "count": len(rows),
        "account_count": len({r.get("reference") for r in rows}),
    }


# RJ 2026-12-06 Sanitary tab 3: "SUBSIDIZED Water but Sanitary is not subsidized (Base on RSC code and Tariff),
# list the accounts and from dates" -> "it should be in critical dashboard but in Sanitary menu" (Critical Overview
# card, tab in the Sanitary menu). app/core/wrong_bill_subsidy_mismatch.py. Read only.
class SanitarySubsidyRequest(BaseModel):
    inputs: str = ""
    billing_period: Optional[int] = None    # default = current billing period


@app.post("/api/sanitary-status/subsidy-mismatch/detect")
def sanitary_subsidy_mismatch_detect(body: Optional[SanitarySubsidyRequest] = None, user: str = Depends(require_login)):
    """RJ 2026-12-08 rule: water tariff W-D2 and sanitary tariff not W-SAN02 / W-SAN03; latest sanitary bill shown as
    info (app/core/wrong_bill_subsidy_mismatch.py). billing_period is ignored."""
    body = body or SanitarySubsidyRequest()
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    period = body.billing_period
    if period is None:
        period = _current_billing_period_id(conn)
        if period is None:
            raise HTTPException(status_code=400, detail="No current billing period found - pick one.")
    try:
        res = mssql.run_query(conn, wrong_bill_subsidy_mismatch.build_query(int(period), inputs), timeout_seconds=240)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    for r in rows:
        r["water_status_name"] = wrong_bill_subsidy_mismatch.CS_STATUS_NAMES.get(r.get("water_status"), r.get("water_status"))
        r["san_status_name"] = wrong_bill_subsidy_mismatch.CS_STATUS_NAMES.get(r.get("san_status"), r.get("san_status"))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "billing_period": int(period), "default_period": body.billing_period is None,
            "account_count": len({r.get("reference") for r in rows})}


# RJ 2026-12-21: correction script for "Subsidized water, sanitary not subsidized" - sanitary billing-service tariff ->
# W-SAN03 Sanitary Charges Subsidy, sanitary contract COD_EXCTARIFF -> EXCTARIF01 Subsidy (+ rollback).
# Re-reads live for the selected accounts only (fast), keeps the selected sanitary / water pairs.
class SanitarySubsidyFixRequest(BaseModel):
    keys: list[str] = []          # "water_cs|san_cs" of the ticked rows
    program: str = "SAN_SUBSIDY_FIX"
    audit_user: str = "RMA"
    clean: bool = False


@app.post("/api/sanitary-status/subsidy-mismatch/generate")
def sanitary_subsidy_mismatch_generate(body: SanitarySubsidyFixRequest, user: str = Depends(require_editor)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    keys = {str(k).strip() for k in body.keys if str(k).strip()}
    if not keys:
        raise HTTPException(status_code=400, detail="Tick at least one row.")
    san_cs = sorted({k.split("|")[-1] for k in keys})
    try:
        # inputs = the ticked sanitary contracts' accounts: look them up first (cheap), then re-run the rule for them
        ref = mssql.run_query(conn, "SELECT DISTINCT pf.REFERENCE FROM GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK) "
                                    "JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = cs.ID_PAYMENT_FORM "
                                    f"WHERE cs.ID_CONTRACTED_SERVICE IN ({', '.join(str(int(x)) for x in san_cs if x.isdigit())})",
                              timeout_seconds=60)
        refs = [str(r[0]) for r in ref.rows]
        if not refs:
            raise HTTPException(status_code=400, detail="The ticked contracts were not found - re-scan.")
        res = mssql.run_query(conn, wrong_bill_subsidy_mismatch.build_query(None, refs), timeout_seconds=240)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [r for r in _row_dicts(res) if f"{r.get('water_cs')}|{r.get('san_cs')}" in keys]
    if not rows:
        raise HTTPException(status_code=400, detail="None of the ticked rows still match (water W-D2, sanitary not subsidized) - re-scan.")
    program = body.program.strip() or wrong_bill_subsidy_mismatch.FIX_DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or wrong_bill_subsidy_mismatch.FIX_DEFAULT_USER
    try:
        sql_text, rollback, counts = wrong_bill_subsidy_mismatch.build_fix_script(rows, program=program, user=audit_user, clean=body.clean)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _record_script(user, script_history.KIND_SANITARY_SUBSIDY_FIX,
                   f"Sanitary subsidy fix - {counts['accounts']} account(s)", program, sql_text,
                   statements=sql_text.count("UPDATE "), warnings=0)
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Sanitary subsidy fix",
                   program, rollback, statements=rollback.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": rollback, **counts, "gone": len(keys) - len(rows)}


# RJ 2026-12-06 Sanitary tab: "can you check the other way around, water is not subsidized but sanitary is" ->
# "disregard sanitary zero tariff" (the tariff W-SAN02). app/core/sanitary_subsidy_reverse.py. Critical card. Read only.
@app.post("/api/sanitary-status/subsidy-reverse/detect")
def sanitary_subsidy_reverse_detect(body: Optional[SanitarySubsidyRequest] = None, user: str = Depends(require_login)):
    """RJ 2026-12-08 rule: sanitary tariff W-SAN02 / W-SAN03 and water tariff not W-D2; latest sanitary bill shown as
    info (app/core/sanitary_subsidy_reverse.py). billing_period is ignored."""
    body = body or SanitarySubsidyRequest()
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    period = body.billing_period
    if period is None:
        period = _current_billing_period_id(conn)
        if period is None:
            raise HTTPException(status_code=400, detail="No current billing period found - pick one.")
    try:
        res = mssql.run_query(conn, sanitary_subsidy_reverse.build_query(int(period), inputs), timeout_seconds=240)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    for r in rows:
        r["water_status_name"] = wrong_bill_subsidy_mismatch.CS_STATUS_NAMES.get(r.get("water_status"), r.get("water_status"))
        r["san_status_name"] = wrong_bill_subsidy_mismatch.CS_STATUS_NAMES.get(r.get("san_status"), r.get("san_status"))
    return {"rows": rows, "count": len(rows), "elapsed_ms": res.elapsed_ms, "searched": inputs,
            "billing_period": int(period), "default_period": body.billing_period is None,
            "account_count": len({r.get("reference") for r in rows})}


# RJ 2026-12-09 Sanitary tab: "TNB Sanitary billed twice, usually same date, same amount" (2 TNB bills on the same
# sanitary sector supply, same billing date - e.g. 10523322-701). app/core/sanitary_tnb_twice.py. Read only.
def _tnb_twice_rows(conn, inputs):
    res = mssql.run_query(conn, sanitary_tnb_twice.build_query(inputs), timeout_seconds=180)
    rows = _row_dicts(res)
    credited = {}
    for r in rows:
        r["cs_status_name"] = sanitary_tnb_twice.CS_STATUS_NAMES.get(r.get("cs_status"), r.get("cs_status"))
        credited.setdefault(r.get("grp_key"), 0)
        credited[r.get("grp_key")] += 1 if int(float(r.get("n_credit") or 0)) > 0 else 0
    for r in rows:   # pair status: no bill credited / some / all
        n_c, n_b = credited.get(r.get("grp_key"), 0), int(float(r.get("n_bills") or 0))
        r["pair_credit"] = "none" if n_c == 0 else ("all" if n_c >= n_b else "some")
    return rows, res.elapsed_ms


@app.post("/api/sanitary-status/tnb-twice/detect")
def sanitary_tnb_twice_detect(body: Optional[FindRequest] = None, user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    try:
        rows, ms = _tnb_twice_rows(conn, inputs)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _tnb_rccs_enrich(conn, rows, account_key="id_payment_form")   # RJ 2026-12-20
    pairs = {r.get("grp_key") for r in rows}
    open_pairs = {r.get("grp_key") for r in rows if r.get("pair_credit") == "none"}
    return {"rows": rows, "count": len(rows), "pair_count": len(pairs), "open_pair_count": len(open_pairs),
            "elapsed_ms": ms, "searched": inputs}


class WrongBillFirstRegularizedRequest(BaseModel):
    billing_periods: list[str] = []      # default = current period
    date_from: Optional[str] = None      # bill CREATE_DATE range (RJ 2026-10-02: "latest 7 days")
    date_to: Optional[str] = None


@app.post("/api/wrong-bill/first-regularized/detect")
def wrong_bill_first_regularized_detect(body: WrongBillFirstRegularizedRequest | None = None, user: str = Depends(require_login)):
    """Wrong Bill Case 4 (RJ 2026-10-02): first bill of a contracted service
    (LAST_BILLING_DATE = cs FROM_DATE, services 1/19/190) carrying a
    regularization concept <> 0, with the bills it regularized
    (ID_REG_BILL). Summary per billing period + drill-down bills."""
    body = body or WrongBillFirstRegularizedRequest()
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    mod = wrong_bill_first_regularized
    t0 = time.time()
    try:
        raw = [p.strip() for p in (body.billing_periods or []) if p and p.strip()]
        if any(not p.isdigit() for p in raw):
            raise HTTPException(status_code=400, detail="Billing period ids must be numeric.")
        periods = sorted({int(p) for p in raw})
        has_dates = bool(body.date_from or body.date_to)
        if has_dates and not (body.date_from and body.date_to):
            raise HTTPException(status_code=400, detail="Give both creation dates (from and to).")
        ids: list[int] = []
        if has_dates:
            # Creation-date scope: ID_BILL window for the dates (CREATE_DATE
            # is not indexed), then the flagged ids inside it (periods = AND).
            rng = mssql.run_query(conn, wrong_bill_sanitary_zero.build_id_range_query(body.date_from, body.date_to))
            if rng.rows:
                fres = mssql.run_query(conn, mod.build_first_bills_by_date_query(
                    rng.rows[0][0], rng.rows[0][1], body.date_from, body.date_to, periods or None))
                ids.extend(int(x[0]) for x in fres.rows)
        else:
            if not periods:
                current = _current_billing_period_id(conn)
                if current is None:
                    raise HTTPException(status_code=400, detail="No current billing period found - pick one.")
                periods = [current]
            # Step 1: ID_BILL window per period; step 2: flagged ids per period
            # (one query each keeps every statement well under the timeout);
            # step 3: detail for the flagged ids in chunks.
            bres = mssql.run_query(conn, mod.build_bounds_query(periods))
            step2 = []
            for r in bres.rows:
                row = dict(zip([c.upper() for c in bres.columns], r))
                if row.get("LO") is None or row.get("HI") is None:
                    continue
                step2.append(mod.build_first_bills_query(row["P"], row["LO"], row["HI"]))
            # Periods are independent - scanned in parallel (max 3 at once
            # to keep the load on the DB reasonable).
            for fres in _run_queries_parallel(conn, step2, max_workers=3):
                ids.extend(int(x[0]) for x in fres.rows)
        flat: list[dict] = []
        chunks = [mod.build_detail_query(ids[i:i + mod.DETAIL_CHUNK]) for i in range(0, len(ids), mod.DETAIL_CHUNK)]
        for dres in _run_queries_parallel(conn, chunks, max_workers=3):
            flat.extend({c.lower(): diff_engine.cell_display(v) for c, v in zip(dres.columns, r)} for r in dres.rows)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    bills, period_summary = mod.group_rows(flat)
    # Periods picked but with no case still appear in the summary (count 0).
    seen = {p["id_billing_period"] for p in period_summary}
    for p in (periods if not has_dates else []):
        if str(p) not in seen:
            period_summary.append({"id_billing_period": str(p), "billing_period_desc": None, "count": 0,
                                   "account_count": 0, "electricity": 0, "water": 0, "sanitary": 0,
                                   "reg_amount": 0, "regularized_bills": 0, "no_regularized": 0})
    period_summary.sort(key=lambda x: x["id_billing_period"], reverse=True)
    return {
        "scope": {"billing_periods": periods, "date_from": body.date_from if has_dates else None,
                  "date_to": body.date_to if has_dates else None},
        "periods": period_summary,
        "bills": bills,
        "count": len(bills),
        "account_count": len({b.get("reference") for b in bills}),
        "regularized_count": sum(b["regularized_count"] for b in bills),
        "seconds": round(time.time() - t0, 1),
    }


# ---------------------------------------------------------------------
# Billing Statistics (RJ 2026-11-04) - see app/core/billing_stats.py.
# Account-focused: distinct accounts per bill status for the current billing period (by date),
# Service bills by default; segment cards Subsidized / Normal / Fixed billing; tariff + signal.
# ---------------------------------------------------------------------
class BillingStatsRequest(BaseModel):
    billing_period: int | None = None          # None = the period covering today
    bill_types: list[str] = [billing_stats.SERVICE_BILL_TYPE]   # ["ALL"] = every bill type
    # RJ 2026-11-04 (speed): bill statuses filtered in SQL; [] / ["ALL"] = every status
    statuses: list[str] = [billing_stats.DEFAULT_STATUS]
    force: bool = False                        # True = bypass the 10-min cache (Refresh button)


# RJ 2026-11-04 (speed): results cached 10 min per (period, bill types, statuses); the bill type x
# status summary + lookups cached per period. Refresh (force) re-runs.
_BST_CACHE: dict = {}
_BST_TTL = 600


def _bst_cached(key, fn, force=False, log_sql=None):
    hit = _BST_CACHE.get(key)
    if hit and not force and time.time() - hit[0] < _BST_TTL:
        cap = _SQL_CAPTURE.get()          # keep "ℹ Query used" filled on a cache hit
        if cap is not None and log_sql:
            cap.append("-- (cached result, run within the last 10 min)\n" + log_sql)
        return hit[1]
    val = fn()
    _BST_CACHE[key] = (time.time(), val)
    return val


def _bst_meta(conn):
    """Current period (by today's date), period list (with dates), status / bill type names -
    cached per day. RJ 2026-11-04: shared by both tabs (period picker, default = today's period)."""
    def _meta():
        cur = mssql.run_query(conn, billing_stats.build_current_period_query())
        current = {"id": int(cur.rows[0][0]), "name": str(cur.rows[0][1])} if cur.rows else None
        lk = mssql.run_query(conn, billing_stats.build_lookups_query())
        per = mssql.run_query(conn, billing_stats.build_periods_query(current["id"])) if current else None
        return {"current": current,
                "statuses": {str(r[1]): str(r[2]) for r in lk.rows if r[0] == "STATUS"},
                "bill_types": {str(r[1]): str(r[2]) for r in lk.rows if r[0] == "BILLTYPE"},
                "periods": [{"id": int(r[0]), "name": str(r[1]), "from": str(r[2] or ""), "to": str(r[3] or "")}
                            for r in (per.rows if per else [])]}
    return _bst_cached(("meta", datetime.now().strftime("%Y-%m-%d")), _meta)


@app.post("/api/billing-stats/detect")
def billing_stats_detect(body: BillingStatsRequest, user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    try:
        meta = _bst_meta(conn)
        current = meta["current"]
        bp = int(body.billing_period or (current["id"] if current else 0))
        if not bp:
            raise HTTPException(status_code=400, detail="No billing period covers today - pick one.")
        sum_sql = billing_stats.build_summary_query(bp)
        summary = _bst_cached(("summary", bp), lambda: _row_dicts(mssql.run_query(
            conn, sum_sql, timeout_seconds=300)), body.force, sum_sql)
        sts = sorted(body.statuses or [])
        stats_sql = billing_stats.build_stats_query(bp, body.bill_types, sts)
        rows = _bst_cached(("stats", bp, tuple(sorted(body.bill_types)), tuple(sts)),
                           lambda: _row_dicts(mssql.run_query(conn, stats_sql, timeout_seconds=300)),
                           body.force, stats_sql)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    # bill-type chips: bills per type; status chips: bills per status within the selected types
    all_bt = "ALL" in body.bill_types
    bt_counts: dict[str, int] = {}
    st_counts: dict[str, int] = {}
    for r in summary:
        n = int(str(r.get("bills") or 0).replace(",", "") or 0)
        bt_counts[str(r.get("bill_type"))] = bt_counts.get(str(r.get("bill_type")), 0) + n
        if all_bt or str(r.get("bill_type")) in body.bill_types:
            st_counts[str(r.get("billing_status"))] = st_counts.get(str(r.get("billing_status")), 0) + n
    periods = meta["periods"]
    period_name = next((p["name"] for p in periods if p["id"] == bp), str(bp))
    return {"rows": rows, "statuses": meta["statuses"], "bill_types": meta["bill_types"],
            "bill_type_counts": [{"bill_type": k, "bills": v} for k, v in sorted(bt_counts.items(), key=lambda x: -x[1])],
            "status_counts": [{"status": k, "bills": v} for k, v in sorted(st_counts.items(), key=lambda x: -x[1])],
            "periods": periods, "current_period": current,
            "billing_period": bp, "billing_period_name": period_name,
            "selected_bill_types": body.bill_types, "selected_statuses": sts,
            "generated_at": billing_stats.generated_at(), "seconds": round(time.time() - t0, 1)}


class BillingAccountsRequest(BillingStatsRequest):
    # RJ 2026-11-04: "add a last table to list the account and I want to download only the filter
    # account" + "base on the filters only" - same filters as the page (statuses in SQL, the rest here)
    tariff: str = ""
    signal: str = ""
    seg: str = "all"          # all | sub | normal
    fixed: str = "all"        # all | yes | no
    search: str = ""          # account number contains
    offset: int = 0
    limit: int = 200
    csv: bool = False         # True = every filtered account as a CSV file


@app.post("/api/billing-stats/accounts")
def billing_stats_accounts(body: BillingAccountsRequest, user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    try:
        meta = _bst_meta(conn)
        bp = int(body.billing_period or (meta["current"]["id"] if meta["current"] else 0))
        sts = sorted(body.statuses or [])
        acc_sql = billing_stats.build_stats_query(bp, body.bill_types, sts, per_account=True)

        def _run():
            res = mssql.run_query(conn, acc_sql, timeout_seconds=300)
            return [tuple(diff_engine.cell_display(v) for v in r) for r in res.rows]
        rows = _bst_cached(("accounts", bp, tuple(sorted(body.bill_types)), tuple(sts)), _run, body.force, acc_sql)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    # row = ACCOUNT, STATUSES, TARIFFS, SIGNAL, SUBSIDIZED, FIXED_BILLING, BILLS, AMOUNT, PENDING
    q = (body.search or "").strip()

    def ok(r):
        if body.tariff and body.tariff not in str(r[2]).split("|"):
            return False
        if body.signal and str(r[3]) != body.signal:
            return False
        sub, fix = str(r[4]) == "1", str(r[5]) == "1"
        if body.seg == "sub" and not sub or body.seg == "normal" and sub:
            return False
        if body.fixed == "yes" and not fix or body.fixed == "no" and fix:
            return False
        return not q or q in str(r[0])
    flt = [r for r in rows if ok(r)]
    names = meta["statuses"]
    if body.csv:
        import csv as _csv, io as _io
        buf = _io.StringIO()
        w = _csv.writer(buf)
        w.writerow(["ACCOUNT", "BILL_STATUS", "TARIFF", "SIGNAL", "SUBSIDIZED", "FIXED_BILLING", "BILLS", "BILLED_AMOUNT", "PENDING_AMOUNT"])
        for r in flt:
            w.writerow([r[0], "|".join(names.get(s, s) for s in str(r[1]).split("|")), r[2], r[3],
                        "YES" if str(r[4]) == "1" else "NO", "YES" if str(r[5]) == "1" else "NO", r[6], r[7], r[8]])
        return Response(content="﻿" + buf.getvalue(), media_type="text/csv; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="billing_statistics_accounts_{bp}.csv"'})
    off, lim = max(0, body.offset), max(1, min(body.limit, 1000))
    cols = ["account", "statuses", "tariffs", "signal", "subsidized", "fixed_billing", "bills", "amount", "pending"]
    return {"total": len(flt), "all": len(rows), "offset": off,
            "rows": [dict(zip(cols, r)) for r in flt[off:off + lim]],
            "seconds": round(time.time() - t0, 1)}


class BillingOpsRequest(BaseModel):
    date_from: str | None = None   # None = first day of the current billing period
    date_to: str | None = None     # None = today
    # RJ 2026-11-04: "i want to be able to change the billing period but by default will be by the
    # current day" - a period sets From/To to its dates (To capped at today); None = today's period
    billing_period: int | None = None


@app.post("/api/billing-stats/operations")
def billing_stats_operations(body: BillingOpsRequest, user: str = Depends(require_login)):
    """RJ 2026-11-04: Billing Statistics tab 2 "Operations" (billing_stats.build_operations_query)."""
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    try:
        meta = _bst_meta(conn)
        current = meta["current"]
        today = datetime.now().strftime("%Y-%m-%d")
        bp = int(body.billing_period or (current["id"] if current else 0))
        per = next((p for p in meta["periods"] if p["id"] == bp), None)
        d1, d2 = body.date_from, body.date_to
        if not d1:
            d1 = per["from"] if per and per["from"] else datetime.now().strftime("%Y-%m-01")
        if not d2:
            d2 = min(per["to"], today) if per and per["to"] else today
        if d2 < d1:
            d2 = d1
        res = mssql.run_query(conn, billing_stats.build_operations_query(d1, d2), timeout_seconds=300)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"rows": _row_dicts(res), "date_from": d1, "date_to": d2,
            "billing_period": bp, "periods": meta["periods"], "current_period": current,
            "generated_at": billing_stats.generated_at(), "seconds": round(time.time() - t0, 1)}


# ---------------------------------------------------------------------
# Anomalies Statistics (RJ 2026-10-03) - see app/core/anomaly_stats.py.
# The browser aggregates the records (charts, cross-filtering), so these
# routes only return the shaped open-anomaly records.
# ---------------------------------------------------------------------
def _row_dicts(res) -> list[dict]:
    return [{c.lower(): diff_engine.cell_display(v) for c, v in zip(res.columns, r)} for r in res.rows]


# RJ 2026-12-21: Anomalies Statistics tab "Known technical anomalies" - app/core/known_anomalies.py (SQL + script).
# Variant 1 SANWATUSG: Sanitary item to bill whose consumption is not the Water READY_USAGE total of the same account
# and period. The script copies the Water total to the Sanitary READINGS_ITEMSTOBILL row + XML <consumption>, moves the
# Sanitary ITB 00 -> 01 and resolves the anomaly (ESTAN00005); rollback included.
class KnownAnomalyRequest(BaseModel):
    inputs: str = ""
    cache: str = "refresh"     # RJ 2026-12-21 "optimize it": "prefer" = last Detect-all result (<= 10 min) at once


_KNOWN_CACHE: dict = {}        # last Detect-all result: {"at": epoch, "payload": dict}
_KNOWN_CACHE_TTL = 600


@app.get("/api/known-anomalies/sanwatusg/count")
def known_sanwatusg_count(user: str = Depends(require_login)):
    from app.core import known_anomalies
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, known_anomalies.build_count_query(), timeout_seconds=60)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    return {"count": int(float(rows[0]["n"])) if rows else 0, "elapsed_ms": res.elapsed_ms}


def _known_sanwatusg_scan(conn, inputs: list[str]):
    from app.core import known_anomalies
    res = mssql.run_query(conn, known_anomalies.build_detect_query(inputs), timeout_seconds=180)
    return known_anomalies.shape_rows(_row_dicts(res)), res.elapsed_ms


@app.post("/api/known-anomalies/sanwatusg/detect")
def known_sanwatusg_detect(body: Optional[KnownAnomalyRequest] = None, user: str = Depends(require_login)):
    from app.core import known_anomalies
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    hit = _KNOWN_CACHE.get("all")
    if not inputs and body and body.cache == "prefer" and hit and time.time() - hit["at"] < _KNOWN_CACHE_TTL:
        return {**hit["payload"], "from_cache": True, "cached_at": hit["at"]}
    try:
        rows, ms = _known_sanwatusg_scan(conn, inputs)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    payload = {"rows": rows, "elapsed_ms": ms, "searched": inputs, "variants": known_anomalies.VARIANTS,
               **known_anomalies.summarize(rows)}
    if not inputs:
        _KNOWN_CACHE["all"] = {"at": time.time(), "payload": payload}
    return {**payload, "from_cache": False}


class KnownSanwatusgGenerateRequest(BaseModel):
    anomaly_ids: list[str] = []
    program: str = "KNOWN_SANWATUSG"
    audit_user: str = "RMA"
    clean: bool = False


@app.post("/api/known-anomalies/sanwatusg/generate")
def known_sanwatusg_generate(body: KnownSanwatusgGenerateRequest, user: str = Depends(require_editor)):
    """Re-reads live; only anomalies selected AND still pending AND of the known shape go in."""
    from app.core import known_anomalies
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    scope = {str(x).strip() for x in body.anomaly_ids if str(x).strip()}
    if not scope:
        raise HTTPException(status_code=400, detail="Select at least one anomaly.")
    try:
        rows, _ms = _known_sanwatusg_scan(conn, [])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    selected = [r for r in rows if str(r.get("id_anomalous")) in scope]
    if not selected:
        raise HTTPException(status_code=400, detail="None of the selected anomalies are still pending - re-scan.")
    program = body.program.strip() or known_anomalies.DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or known_anomalies.DEFAULT_USER
    try:
        sql_text, rollback, counts = known_anomalies.build_script(selected, program=program, user=audit_user, clean=body.clean)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _record_script(user, script_history.KIND_KNOWN_SANWATUSG,
                   f"Known anomaly SANWATUSG - water vs sanitary consumption - {counts['anomalies']} anomaly(ies)",
                   program, sql_text, statements=sql_text.count("UPDATE "), warnings=counts["skipped"])
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Known anomaly SANWATUSG",
                   program, rollback, statements=rollback.count("UPDATE "))
    return {"sql": sql_text, "rollback_sql": rollback, **counts,
            "not_selected_gone": len(scope) - len(selected),
            "skipped_rows": [{"id_anomalous": r.get("id_anomalous"), "why": r.get("not_fixable_why")}
                             for r in selected if not r.get("fixable")]}


# RJ 2026-12-21: Known technical anomalies, case 2 WATERNOTBI - app/core/known_waternotbi.py. Pending anomaly on the
# Sanitary item to bill. RJ 2026-12-28: renamed "SANITARY - H2O notbilled" and only listed when the Water item of the same
# billing period + billing date is billed and the Sanitary is not; the script moves the Sanitary ITB 00 -> 01 (one per
# account / date; covered duplicates -> STTOBILL04) and cancels the anomaly (ESTAN00005); rollback included.
# RJ 2026-12-28 22:49 "i need to know which ones i can fix with scripts": both cards come from ONE scan
# (app/core/known_waternotbi_page.py): waternotbi = what a script can fix, waterpending = what needs work first.
_KNOWN_WNB_CACHE: dict = {}


def _known_wnb_scan(inputs: list[str], prefer: bool = False) -> dict:
    """{"script", "manual", "elapsed_ms", "at", "from_cache"}. The full scan is kept _KNOWN_CACHE_TTL for both cards."""
    from app.core import known_waternotbi, known_waternotbi_page, known_waterpending
    hit = _KNOWN_WNB_CACHE.get("all")
    if prefer and not inputs and hit and time.time() - hit["at"] < _KNOWN_CACHE_TTL:
        return {**hit, "from_cache": True}
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    try:
        a, b = _run_queries_parallel(conn, [known_waternotbi.build_detect_query(inputs), known_waterpending.build_detect_query(inputs)])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    script, manual = known_waternotbi_page.merge(known_waternotbi.shape_rows(_row_dicts(a)), known_waterpending.shape_rows(_row_dicts(b)))
    out = {"script": script, "manual": manual, "elapsed_ms": round((time.time() - t0) * 1000), "at": time.time(), "from_cache": False}
    if not inputs:
        _KNOWN_WNB_CACHE["all"] = out
    return out


@app.get("/api/known-anomalies/waternotbi/count")
def known_waternotbi_count(user: str = Depends(require_login)):
    d = _known_wnb_scan([], prefer=True)
    return {"count": len(d["script"]), "elapsed_ms": d["elapsed_ms"]}


@app.get("/api/known-anomalies/waterpending/count")
def known_waterpending_count(user: str = Depends(require_login)):
    d = _known_wnb_scan([], prefer=True)
    return {"count": len(d["manual"]), "elapsed_ms": d["elapsed_ms"]}


@app.post("/api/known-anomalies/waternotbi/detect")
def known_waternotbi_detect(body: Optional[KnownAnomalyRequest] = None, user: str = Depends(require_login)):
    from app.core import known_waternotbi_page
    inputs = _find_inputs(body)
    d = _known_wnb_scan(inputs, prefer=bool(body and body.cache == "prefer"))
    return {"rows": d["script"], "elapsed_ms": d["elapsed_ms"], "searched": inputs, "from_cache": d["from_cache"], "cached_at": d["at"],
            **known_waternotbi_page.summarize(d["script"], d["manual"])}


@app.post("/api/known-anomalies/waterpending/detect")
def known_waterpending_detect(body: Optional[KnownAnomalyRequest] = None, user: str = Depends(require_login)):
    from app.core import known_waternotbi_page
    inputs = _find_inputs(body)
    d = _known_wnb_scan(inputs, prefer=bool(body and body.cache == "prefer"))
    return {"rows": d["manual"], "elapsed_ms": d["elapsed_ms"], "searched": inputs, "from_cache": d["from_cache"], "cached_at": d["at"],
            **known_waternotbi_page.summarize_manual(d["script"], d["manual"])}


class KnownWaternotbiGenerateRequest(BaseModel):
    anomaly_ids: list[str] = []
    program: str = "KNOWN_WATERNOTBI"
    audit_user: str = "RMA"
    clean: bool = False


@app.post("/api/known-anomalies/waternotbi/generate")
def known_waternotbi_generate(body: KnownWaternotbiGenerateRequest, user: str = Depends(require_editor)):
    """Re-reads live; only selected anomalies a script can still fix go in."""
    from app.core import known_waternotbi, known_waternotbi_page
    scope = {str(x).strip() for x in body.anomaly_ids if str(x).strip()}
    if not scope:
        raise HTTPException(status_code=400, detail="Select at least one anomaly.")
    selected = [r for r in _known_wnb_scan([])["script"] if str(r.get("id_anomalous")) in scope]
    if not selected:
        raise HTTPException(status_code=400, detail="None of the selected anomalies can be fixed with a script any more - scan again.")
    program = body.program.strip() or known_waternotbi.DEFAULT_PROGRAM
    audit_user = body.audit_user.strip() or known_waternotbi.DEFAULT_USER
    try:
        sql_text, rollback, counts = known_waternotbi_page.build_script(selected, program=program, user=audit_user, clean=body.clean)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _record_script(user, script_history.KIND_KNOWN_WATERNOTBI,
                   f"Known anomaly SANITARY - H2O notbilled (WATERNOTBI) - {counts['anomalies']} anomaly(ies)",
                   program, sql_text, statements=sql_text.count("UPDATE OUC"), warnings=counts["groups"]["decide"])
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of Known anomaly SANITARY - H2O notbilled (WATERNOTBI)",
                   program, rollback, statements=rollback.count("UPDATE OUC"))
    _KNOWN_WNB_CACHE.pop("all", None)
    return {"sql": sql_text, "rollback_sql": rollback, **counts, "not_selected_gone": len(scope) - len(selected)}


# RJ 2026-12-21: Known technical anomalies, case 3 ERRTARIFF (incorrect tariff) - app/core/known_errtariff.py. Pending
# anomaly + the billing-class check against the account's other contracted services (Rate left out). Read only.
_KNOWN_ERT_CACHE: dict = {}


@app.get("/api/known-anomalies/errtariff/count")
def known_errtariff_count(user: str = Depends(require_login)):
    from app.core import known_errtariff
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, known_errtariff.build_count_query(), timeout_seconds=60)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = _row_dicts(res)
    return {"count": int(float(rows[0]["n"])) if rows else 0, "elapsed_ms": res.elapsed_ms}


@app.post("/api/known-anomalies/errtariff/detect")
def known_errtariff_detect(body: Optional[KnownAnomalyRequest] = None, user: str = Depends(require_login)):
    from app.core import known_errtariff
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    inputs = _find_inputs(body)
    hit = _KNOWN_ERT_CACHE.get("all")
    if not inputs and body and body.cache == "prefer" and hit and time.time() - hit["at"] < _KNOWN_CACHE_TTL:
        return {**hit["payload"], "from_cache": True, "cached_at": hit["at"]}
    try:
        res = mssql.run_query(conn, known_errtariff.build_detect_query(inputs), timeout_seconds=180)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = known_errtariff.shape_rows(_row_dicts(res))
    payload = {"rows": rows, "elapsed_ms": res.elapsed_ms, "searched": inputs, "variant": known_errtariff.VARIANT,
               **known_errtariff.summarize(rows)}
    if not inputs:
        _KNOWN_ERT_CACHE["all"] = {"at": time.time(), "payload": payload}
    return {**payload, "from_cache": False}


@app.get("/api/anomaly-stats/billing")
def anomaly_stats_billing(user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    try:
        res = mssql.run_query(conn, anomaly_stats.build_billing_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    records = anomaly_stats.shape_billing(_row_dicts(res))
    return {"kind": "billing", "statuses": anomaly_stats.BILLING_STATUSES, "records": records,
            "count": len(records), "generated_at": anomaly_stats.generated_at(), "seconds": round(time.time() - t0, 1)}


@app.get("/api/anomaly-stats/reading")
def anomaly_stats_reading(user: str = Depends(require_login)):
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    t0 = time.time()
    try:
        # Three independent SELECTs in parallel (one combined statement: 43s).
        hdr, det, svc = _run_queries_parallel(conn, [
            anomaly_stats.build_reading_headers_query(),
            anomaly_stats.build_reading_details_query(),
            anomaly_stats.build_reading_services_query(),
        ])
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    records = anomaly_stats.shape_reading(_row_dicts(hdr), _row_dicts(det), _row_dicts(svc))
    return {"kind": "reading", "statuses": anomaly_stats.READING_STATUSES, "levels": anomaly_stats.READING_LEVELS,
            "records": records, "count": len(records), "detail_count": len(det.rows),
            "generated_at": anomaly_stats.generated_at(), "seconds": round(time.time() - t0, 1)}


@app.post("/api/alerts/digest/send-now")
def daily_digest_send_now(user: str = Depends(require_editor)):
    """RJ 2026-10-09: run the daily digest now (sends even if nothing is open,
    so the e-mail can be checked)."""
    return alerts.run_daily_digest(force=True)


@app.get("/api/alerts/digest/preview")
def daily_digest_preview(user: str = Depends(require_login)):
    """RJ 2026-10-09: what the digest e-mail looks like, with SAMPLE numbers
    (instant - the real digest counts every menu, which takes minutes).
    Nothing is sent."""
    from fastapi.responses import HTMLResponse
    return HTMLResponse(alerts.build_digest_html(_digest_sample(), datetime.now().date().isoformat()))


def _digest_sample():
    return [("unusualsanitary", "Wrong Bill Case 1 - High Sanitary", 2, ""),
            ("doubleitb", "DOUBLE ITB (needs rebilling)", 59, ""),
            ("billissuance_case2", "Bill Issuance Case 2", 109, ""),
            ("billissuance_case1", "Bill Issuance Case 1", 12, ""),
            ("wrongstuckhierarchy", "Wrong Stuck in Hierarchy ITB", 0, ""),
            ("hierarchy", "Hierarchy - pending primaries", 34, ""),
            ("disconnectiontnb", "Disconnection TNB", 7, ""),
            ("rebillingmonitor", "Open ScriptGen rebillings", 0, ""),
            ("wrongbill_case3", "Wrong Bill Case 3", None, "Query timeout")]


class ThresholdsRequest(BaseModel):
    rules: dict[str, dict] = {}


@app.get("/api/alerts/thresholds")
def get_digest_thresholds(user: str = Depends(require_login)):
    """RJ 2026-12-10: per-case alert thresholds for the daily digest (web/thresholds.py)."""
    from web import thresholds as _thr
    rules = _thr.get_rules()
    cases = [{"key": k, "label": lab, "at_least": (rules.get(k) or {}).get("at_least"),
              "rise_by": (rules.get(k) or {}).get("rise_by")}
             for k, (lab, _fn) in sorted(alerts._digest_counters.items(), key=lambda kv: kv[1][0].lower())]
    return {"cases": cases}


@app.put("/api/alerts/thresholds")
def put_digest_thresholds(body: ThresholdsRequest, user: str = Depends(require_admin)):
    from web import thresholds as _thr
    try:
        saved = _thr.set_rules(body.rules, set(alerts._digest_counters))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    _slog.info("digest thresholds saved by %s (%d rule(s))", user, len(saved))
    return {"saved": len(saved)}


# ---- RJ 2026-12-20: Settings > Reports - e-mail a dashboard's Excel (web/reports.py) ----------------------------
class ReportSaveRequest(BaseModel):
    id: str = ""
    name: str = ""
    source: str
    recipients: str = ""
    daily_time: str = ""
    enabled: bool = True


def _reports_call(fn, *args, **kwargs):
    from web import reports as _rep
    try:
        return fn(*args, **kwargs)
    except _rep.ReportError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.get("/api/reports")
def reports_list(user: str = Depends(require_admin)):
    from web import reports as _rep
    return {"sources": _rep.list_sources(), "reports": _rep.list_reports(),
            "email_configured": bool(load_config().email.is_configured())}


@app.put("/api/reports")
def reports_save(body: ReportSaveRequest, user: str = Depends(require_admin)):
    from web import reports as _rep
    rec = _reports_call(_rep.save_report, body.model_dump())
    _slog.info("report '%s' saved by %s", rec["name"], user)
    return rec


@app.delete("/api/reports/{report_id}")
def reports_delete(report_id: str, user: str = Depends(require_admin)):
    from web import reports as _rep
    if not _rep.delete_report(report_id):
        raise HTTPException(status_code=404, detail="Report not found.")
    return {"deleted": True}


@app.post("/api/reports/{report_id}/send")
def reports_send(report_id: str, test: bool = False, user: str = Depends(require_admin)):
    """Build the Excel from the dashboard's live data and e-mail it now (test=true: build only, send nothing)."""
    from web import reports as _rep
    return _reports_call(_rep.run_report, report_id, test_only=test)


@app.get("/api/alerts/digest/status")
def daily_digest_status(user: str = Depends(require_login)):
    config = load_config()
    return {"log": alerts.recent_log(config.internal_db_path, alerts.DIGEST_KEY)}


@app.get("/api/alerts/unusual-sanitary/status")
def unusual_sanitary_alert_status(user: str = Depends(require_login)):
    config = load_config()
    today = datetime.now().date().isoformat()
    em = config.email
    return {
        "configured": em.is_configured(),
        "enabled": em.alerts_enabled,
        "send_hour": em.send_hour,
        "retry_minutes": em.retry_minutes,
        "recipients": em.recipients,
        "sent_today": alerts.sent_today(config.internal_db_path, unusual_sanitary.ALERT_KEY, today),
        "log": alerts.recent_log(config.internal_db_path, unusual_sanitary.ALERT_KEY),
    }


@app.post("/api/alerts/unusual-sanitary/send-now")
def unusual_sanitary_alert_send_now(user: str = Depends(require_editor)):
    """Runs the check and e-mails immediately (ignores 7 AM / already-sent)."""
    return alerts.run_unusual_sanitary(force=True)


class EmailSettingsRequest(BaseModel):
    smtp_host: str = ""
    smtp_port: int = 587
    use_tls: bool = True
    username: str = ""
    password: str | None = None      # None/blank = keep the saved one
    from_addr: str = ""
    recipients: list[str] = []
    alerts_enabled: bool = True
    send_hour: int = 7
    retry_minutes: int = 15


@app.get("/api/settings/email")
def email_settings_get(user: str = Depends(require_admin)):
    em = load_config().email
    return {
        "smtp_host": em.smtp_host, "smtp_port": em.smtp_port, "use_tls": em.use_tls,
        "username": em.username, "has_password": bool(em.get_password()),
        "from_addr": em.from_addr, "recipients": em.recipients,
        "alerts_enabled": em.alerts_enabled, "send_hour": em.send_hour, "retry_minutes": em.retry_minutes,
    }


@app.post("/api/settings/email")
def email_settings_save(body: EmailSettingsRequest, user: str = Depends(require_admin)):
    config = load_config()
    em = config.email
    em.smtp_host = body.smtp_host.strip()
    em.smtp_port = int(body.smtp_port or 587)
    em.use_tls = bool(body.use_tls)
    em.username = body.username.strip()
    if body.password:
        em.set_password(body.password)
    em.from_addr = body.from_addr.strip()
    em.recipients = [r.strip() for r in body.recipients if r and r.strip()]
    em.alerts_enabled = bool(body.alerts_enabled)
    em.send_hour = max(0, min(23, int(body.send_hour)))
    em.retry_minutes = max(1, int(body.retry_minutes))
    save_config(config)
    return {"ok": True}


@app.post("/api/settings/email/test")
def email_settings_test(user: str = Depends(require_admin)):
    config = load_config()
    try:
        alerts.send_email(config.email, "[ScriptGen] Test e-mail",
                          "This is a test e-mail from ScriptGen's alert settings. If you got this, alerts will work.")
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"Test e-mail failed: {exc}") from exc
    return {"ok": True, "sent_to": config.email.recipients}


# ---------------------------------------------------------------------
# Built-in SSH tunnel (RJ 2026-11-19) - app/core/ssh_tunnel.py, settings in config.ssh
# ---------------------------------------------------------------------
class SshSettingsRequest(BaseModel):
    enabled: bool = False
    auto_start: bool = True
    ssh_host: str = ""
    ssh_port: int = 22
    ssh_user: str = ""
    auth: str = "password"
    password: str | None = None          # None/blank = keep the saved one
    key_path: str = ""
    key_passphrase: str | None = None
    remote_host: str = ""
    remote_port: int = 1433
    local_port: int = 1433
    keepalive_seconds: int = 30


def _ssh_public(s) -> dict:
    return {
        "enabled": s.enabled, "auto_start": s.auto_start, "ssh_host": s.ssh_host, "ssh_port": s.ssh_port,
        "ssh_user": s.ssh_user, "auth": s.auth, "has_password": bool(s.get_password()), "key_path": s.key_path,
        "has_key_passphrase": bool(s.get_key_passphrase()), "remote_host": s.remote_host,
        "remote_port": s.remote_port, "local_port": s.local_port, "keepalive_seconds": s.keepalive_seconds,
    }


def _ssh_apply(s, body: SshSettingsRequest) -> None:
    s.enabled = bool(body.enabled)
    s.auto_start = bool(body.auto_start)
    s.ssh_host = body.ssh_host.strip()
    s.ssh_port = int(body.ssh_port or 22)
    s.ssh_user = body.ssh_user.strip()
    s.auth = "key" if body.auth == "key" else "password"
    if body.password:
        s.set_password(body.password)
    s.key_path = body.key_path.strip().strip('"')
    if body.key_passphrase:
        s.set_key_passphrase(body.key_passphrase)
    s.remote_host = body.remote_host.strip()
    s.remote_port = int(body.remote_port or 1433)
    s.local_port = int(body.local_port or 1433)
    s.keepalive_seconds = max(5, int(body.keepalive_seconds or 30))


@app.get("/api/settings/ssh")
def ssh_settings_get(user: str = Depends(require_admin)):
    return {**_ssh_public(load_config().ssh), "status": ssh_tunnel.status()}


@app.post("/api/settings/ssh")
def ssh_settings_save(body: SshSettingsRequest, user: str = Depends(require_admin)):
    config = load_config()
    _ssh_apply(config.ssh, body)
    save_config(config)
    return {"ok": True, **_ssh_public(config.ssh)}


@app.post("/api/settings/ssh/test")
def ssh_settings_test(body: SshSettingsRequest, user: str = Depends(require_admin)):
    """Tests the values in the form (saved secrets are used when the password fields are left blank)."""
    import copy
    s = copy.deepcopy(load_config().ssh)
    _ssh_apply(s, body)
    try:
        return ssh_tunnel.test(s)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"SSH test failed: {exc}") from exc


@app.get("/api/ssh/status")
def ssh_status(user: str = Depends(require_login)):
    s = load_config().ssh
    try:   # RJ 2026-12-09: "tunnel" | "direct" (office network, no tunnel needed) | "none"
        from app.core import net_route
        route = net_route.route(s.local_port or 1433)["route"]
    except Exception:  # noqa: BLE001
        _slog.exception("net_route.route failed")
        route = ""
    return {**ssh_tunnel.status(), "enabled": s.enabled, "route": route}


@app.post("/api/ssh/start")
def ssh_start(user: str = Depends(require_admin)):
    s = load_config().ssh
    try:
        return ssh_tunnel.start(s)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/ssh/stop")
def ssh_stop(user: str = Depends(require_admin)):
    return ssh_tunnel.stop(manual=True)   # also cancels the startup auto-retry


# ---------------------------------------------------------------------
# DOUBLE ITB (RJ, 2026-09-27) - see app/core/double_itb.py. One scan, no
# parameters; filtered client-side.
# ---------------------------------------------------------------------
class DoubleItbGenerateRequest(BaseModel):
    anom_ids: list[str]
    user: str = double_itb.FIX_USER_DEFAULT
    program: str = double_itb.FIX_PROGRAM_DEFAULT
    creation_user: int = double_itb.REB_CREATION_USER_DEFAULT
    batch: bool = True
    clean: bool = False


@app.post("/api/double-itb/generate")
def double_itb_generate(body: DoubleItbGenerateRequest, user: str = Depends(require_editor)):
    """RJ 2026-10-05: fix script for the selected duplicate (Anomalous) items
    to bill - cancel ITB, readings -> Billed, rebilling (batch) when ready
    usage > 0. Re-reads the live state first; items no longer Anomalous with
    a Billed twin are left out."""
    ids = [str(x).strip() for x in body.anom_ids if str(x).strip().isdigit()]
    if not ids:
        raise HTTPException(status_code=400, detail="Select at least one item.")
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, double_itb.build_fix_context_query(ids))
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): v for c, v in zip(res.columns, r)} for r in res.rows]
    out = double_itb.build_fix_script(
        rows, user=(body.user or "").strip() or double_itb.FIX_USER_DEFAULT,
        program=(body.program or "").strip() or double_itb.FIX_PROGRAM_DEFAULT,
        creation_user=body.creation_user, batch=body.batch, clean=body.clean)
    found = {str(r.get("anom_id")) for r in rows}
    skipped = [i for i in ids if i not in found]
    if skipped:
        out["warnings"].append(f"{len(skipped)} selected item(s) are no longer Anomalous with a Billed twin and were left out.")
    out["skipped"] = skipped
    program = (body.program or "").strip() or double_itb.FIX_PROGRAM_DEFAULT
    _record_script(user, script_history.KIND_DOUBLE_ITB,
                   f"DOUBLE ITB fix ({len(rows)} duplicate(s), {out['rebilling_count']} rebilling)",
                   program, out["sql_text"], out["itb_count"], len(out["warnings"]))
    if out.get("rollback_sql"):
        _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of DOUBLE ITB fix",
                       program, out["rollback_sql"], out["itb_count"], 0)
    return out


@app.post("/api/double-itb/detect")
def double_itb_detect(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, double_itb.build_double_itb_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [
        {c.lower(): diff_engine.cell_display(v) for c, v in zip(result.columns, r)}
        for r in result.rows
    ]
    return {
        "rows": rows,
        "count": len(rows),
        "anomalous_item_count": len({r.get("anom_id_item_to_bill") for r in rows}),
        "needs_rebilling_count": sum(1 for r in rows if r.get("needs_rebilling") == "1"),
    }


# RJ 2026-10-24: DOUBLE ITB tab 2 "Sanitary only" (water is ok, the Sanitary duplicate remains)
@app.post("/api/double-itb/sanitary-only")
def double_itb_sanitary_only(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, double_itb.build_sanitary_only_query(), timeout_seconds=300)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [{c.lower(): diff_engine.cell_display(v) for c, v in zip(result.columns, r)} for r in result.rows]
    return {"rows": rows, "count": len(rows),
            "account_count": len({r.get("account") for r in rows}),
            "needs_rebilling_count": sum(1 for r in rows if r.get("needs_rebilling") == "1"),
            "elapsed_ms": result.elapsed_ms}


# ---------------------------------------------------------------------
# Disconnection TNB (RJ, 2026-09-27) - see app/core/disconnection_tnb.py.
# One scan, no parameters; filtered client-side.
# ---------------------------------------------------------------------
@app.post("/api/disconnection-tnb/detect")
def disconnection_tnb_detect(user: str = Depends(require_login)):
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(conn, disconnection_tnb.build_disconnection_tnb_query())
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    rows = [
        {c.lower(): diff_engine.cell_display(v) for c, v in zip(result.columns, r)}
        for r in result.rows
    ]
    rows = _tnb_rccs_enrich(conn, rows, ("id_reading",), "id_sector_supply")   # RJ 2026-12-20
    return {
        "rows": rows,
        "count": len(rows),
        "supply_count": len({r.get("id_sector_supply") for r in rows}),
        "no_contract_count": sum(1 for r in rows if not r.get("id_contracted_service")),
    }


# ---------------------------------------------------------------------
# Bulk Checker - ported from the standalone EWA Bulk Checker project
# (2026-09-12, RJ's request - see app/core/bulk_checker.py's module
# docstring for the full provenance note). Finds bulk accounts with no
# generated lot/file yet for a billing cycle and drills into one
# account's bills. Read-only against SQL Server (require_login only,
# same as every other read-heavy page here); notes/saved searches are
# local collaboration state any signed-in user can write, same as the
# source project's own "not admin-only" design for those.
# ---------------------------------------------------------------------
def _bc_parse_date(label: str, raw: str) -> date:
    try:
        return date.fromisoformat((raw or "").strip())
    except (ValueError, AttributeError):
        raise HTTPException(status_code=400, detail=f"{label} must be a valid date (YYYY-MM-DD).")


def _bc_parse_billing_period(raw) -> int:
    try:
        return int(str(raw).strip())
    except (ValueError, TypeError):
        raise HTTPException(status_code=400, detail="Billing period must be a number.")


@app.get("/api/bulk-checker/billing-periods")
def bulk_checker_billing_periods(user: str = Depends(require_login)):
    """Best-effort recent-periods picker - hidden client-side on failure,
    same as build_pending_bulks_sql's other table/column guesses (see
    bulk_checker.RECENT_BILLING_PERIODS_SQL's own comment). Typing a
    billing period by hand always works regardless."""
    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        return {"available": False, "columns": [], "rows": []}
    try:
        result = mssql.run_query(conn, bulk_checker.RECENT_BILLING_PERIODS_SQL)
    except mssql.ConnectionError_:
        return {"available": False, "columns": [], "rows": []}
    return {
        "available": True,
        "columns": result.columns,
        "rows": [[diff_engine.cell_display(v) for v in row] for row in result.rows],
    }


class BulkCheckerSearchRequest(BaseModel):
    date_from: str
    date_to: str
    billing_period: str
    status_filter: str = bulk_checker.DEFAULT_STATUS_FILTER
    refresh: bool = False


# RJ 2026-10-07: "allow up to 5 mins, try to cache the data so that it loads
# in the background". One unfiltered run per (period, from, to), kept for
# _BC_CACHE_TTL seconds; status filters are applied in Python
# (bulk_checker.row_matches_status). A per-key lock means a background
# prefetch and a user click share the same in-flight query instead of
# running it twice.
import threading as _bc_threading

_BC_CACHE_TTL = 30 * 60
_bc_cache: dict = {}            # key -> (fetched_at, QueryResult)
_bc_locks: dict = {}
_bc_locks_guard = _bc_threading.Lock()


def _bc_get_all(conn, billing_period, date_from, date_to, refresh=False):
    key = (billing_period, date_from.isoformat(), date_to.isoformat())
    with _bc_locks_guard:
        lock = _bc_locks.setdefault(key, _bc_threading.Lock())
    with lock:
        hit = _bc_cache.get(key)
        if hit and not refresh and time.time() - hit[0] < _BC_CACHE_TTL:
            return hit[1], True, hit[0]
        result = mssql.run_query(
            conn,
            bulk_checker.build_pending_bulks_sql(billing_period, date_from, date_to, "all"),
            timeout_seconds=bulk_checker.SEARCH_TIMEOUT_SECONDS,
        )
        now = time.time()
        _bc_cache[key] = (now, result)
        return result, False, now


@app.post("/api/bulk-checker/search")
def bulk_checker_search(body: BulkCheckerSearchRequest, user: str = Depends(require_login)):
    date_from = _bc_parse_date("From date", body.date_from)
    date_to = _bc_parse_date("To date", body.date_to)
    if date_to <= date_from:
        raise HTTPException(status_code=400, detail="To date must be after the from date.")
    billing_period = _bc_parse_billing_period(body.billing_period)
    status_filter = body.status_filter if body.status_filter in bulk_checker.STATUS_FILTERS else "all"

    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        full, from_cache, fetched_at = _bc_get_all(conn, billing_period, date_from, date_to, body.refresh)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    lc_all = [c.lower() for c in full.columns]
    # Per-filter counts over the whole cached set (one row per bulk/lot).
    filter_counts = {f: 0 for f in bulk_checker.STATUS_FILTERS}
    kept_rows = []
    for r in full.rows:
        d = dict(zip(lc_all, r))
        for f in bulk_checker.STATUS_FILTERS:
            if bulk_checker.row_matches_status(d, f):
                filter_counts[f] += 1
        if bulk_checker.row_matches_status(d, status_filter):
            kept_rows.append(r)

    class _R:  # filtered view with the same shape the code below expects
        columns = full.columns
        rows = kept_rows
        elapsed_ms = 0 if from_cache else full.elapsed_ms
    result = _R()

    file_number_idx = next((i for i, c in enumerate(result.columns) if c.lower() == "file_number"), None)
    missing_bill_idx = next((i for i, c in enumerate(result.columns) if c.lower() == "has_missing_bill"), None)
    in_invoicing_idx = next((i for i, c in enumerate(result.columns) if c.lower() == "has_bill_in_invoicing"), None)
    pending_amount_idx = next((i for i, c in enumerate(result.columns) if c.lower() == "pending_amount"), None)

    # RJ 2026-10-05: page totals (services / sub-accounts / services with a
    # missing bill / bulks complete but no file) - counted once per bulk
    # account (a bulk with more than one lot appears on several rows).
    lc = [c.lower() for c in result.columns]
    def _ix(name):
        return lc.index(name) if name in lc else None
    bunch_i, ts_i, ms_i, ta_i = _ix("id_payment_form_buncher"), _ix("total_services"), _ix("missing_services"), _ix("total_accounts")
    seen_bulks: set = set()
    total_services = missing_services = total_accounts = complete_no_file = 0
    for row in result.rows:
        key = row[bunch_i] if bunch_i is not None else id(row)
        if key in seen_bulks:
            continue
        seen_bulks.add(key)
        ts = int(row[ts_i] or 0) if ts_i is not None else 0
        ms = int(row[ms_i] or 0) if ms_i is not None else 0
        total_services += ts
        missing_services += ms
        total_accounts += int(row[ta_i] or 0) if ta_i is not None else 0
        if file_number_idx is not None and row[file_number_idx] is None and ts > 0 and ms == 0:
            complete_no_file += 1

    columns = result.columns + ["is_pending"]
    display_rows: list[list[str]] = []
    pending_count = 0
    missing_bill_count = 0
    in_invoicing_count = 0
    outstanding_total = 0.0
    for row in result.rows:
        is_pending = file_number_idx is not None and row[file_number_idx] is None
        if is_pending:
            pending_count += 1
        if missing_bill_idx is not None and row[missing_bill_idx]:
            missing_bill_count += 1
        if in_invoicing_idx is not None and row[in_invoicing_idx]:
            in_invoicing_count += 1
        if (
            pending_amount_idx is not None
            # SQL Server money/decimal columns come back from pytds as
            # decimal.Decimal, not a plain float - the original isinstance
            # check here only covered (int, float) and silently treated
            # every real pending_amount as "not numeric", so Outstanding
            # always summed to 0 (caught live-verifying against the tunnel
            # DB, 2026-09-12: 242 rows with real non-zero pending_amount
            # values still showed "Outstanding: 0").
            and not is_pending
            and isinstance(row[pending_amount_idx], (int, float, decimal.Decimal))
            and row[pending_amount_idx] > 0
        ):
            outstanding_total += float(row[pending_amount_idx])
        display_rows.append([diff_engine.cell_display(v) for v in row] + ["Yes" if is_pending else "No"])

    # Snapshot into Trend history - only for a full, unfiltered search
    # (see bulk_checker_db.record_search's docstring for why a narrower
    # filter's row count isn't the period's true total). Best-effort:
    # never breaks the search itself.
    # 2026-10-07: the cache always holds the unfiltered set, so record on
    # every fresh fetch using the whole-set counts (filter_counts).
    if not from_cache:
        try:
            bulk_checker_db.record_search(
                config.internal_db_path,
                billing_period=str(billing_period),
                date_from=date_from.isoformat(),
                date_to=date_to.isoformat(),
                total=len(full.rows),
                pending=filter_counts.get("pending", 0),
                missing_bill=filter_counts.get("missing_bill", 0),
                in_invoicing=filter_counts.get("in_invoicing", 0),
                outstanding_amount=outstanding_total,
                searched_by=user,
            )
        except Exception:
            pass

    return {
        "columns": columns,
        "display_rows": display_rows,
        "row_count": len(result.rows),
        "pending_count": pending_count,
        "missing_bill_count": missing_bill_count,
        "in_invoicing_count": in_invoicing_count,
        "outstanding_amount": outstanding_total,
        "bulk_count": len(seen_bulks),
        "total_services": total_services,
        "missing_services": missing_services,
        "total_accounts": total_accounts,
        "complete_no_file_count": complete_no_file,
        "nofile_majority_count": filter_counts.get("nofile_majority", 0),
        "filter_counts": filter_counts,
        "total_row_count": len(full.rows),
        "from_cache": from_cache,
        "cached_at": datetime.fromtimestamp(fetched_at).strftime("%Y-%m-%d %H:%M:%S"),
        "elapsed_ms": result.elapsed_ms,
        "status_filter": status_filter,
    }


class BulkCheckerDetailRequest(BaseModel):
    date_from: str
    date_to: str
    billing_period: str
    account_number: str
    bill_filter: str = "all"


@app.post("/api/bulk-checker/detail")
def bulk_checker_detail(body: BulkCheckerDetailRequest, user: str = Depends(require_login)):
    date_from = _bc_parse_date("From date", body.date_from)
    date_to = _bc_parse_date("To date", body.date_to)
    billing_period = _bc_parse_billing_period(body.billing_period)
    account_number = body.account_number.strip()
    if not account_number:
        raise HTTPException(status_code=400, detail="Account number is required.")
    bill_filter = body.bill_filter if body.bill_filter in bulk_checker.BILL_FILTERS else "all"

    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        result = mssql.run_query(
            conn, bulk_checker.build_bill_detail_sql(billing_period, date_from, date_to, account_number, bill_filter)
        )
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {
        "columns": result.columns,
        "display_rows": [[diff_engine.cell_display(v) for v in row] for row in result.rows],
        "row_count": result.row_count,
        "elapsed_ms": result.elapsed_ms,
        "bill_filter": bill_filter,
        "account_number": account_number,
    }


class BulkTempTermRequest(BaseModel):
    contracted_services: list[str] = []
    bulk: str = ""
    mode: str = "terminate"   # or "revert"
    program: str = bulk_temp_termination.DEFAULT_PROGRAM
    audit_user: str = bulk_temp_termination.DEFAULT_USER


def _bulk_tt_lookup(ids: list[int]) -> list[dict]:
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    rows = []
    try:
        for k in range(0, len(ids), 1000):
            res = mssql.run_query(conn, bulk_temp_termination.lookup_query(ids[k:k + 1000]))
            rows += [{c.lower(): v for c, v in zip(res.columns, r)} for r in res.rows]
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return rows


@app.post("/api/bulk-checker/temp-terminate/generate")
def bulk_checker_temp_terminate(body: BulkTempTermRequest, user: str = Depends(require_editor)):
    """RJ 2026-12-08: tagged not-billed services -> Active (ESTSC00002) to Terminated (ESTSC00004). Re-reads the tagged
    contracted services live; only the ones still Active go in (app/core/bulk_temp_termination.py).
    mode "revert" (RJ "add also a revert of course"): tagged Terminated services that this tool terminated
    (UPDATE_PROGRAM = the program) go back to Active."""
    ids = bulk_temp_termination.clean_ids(body.contracted_services)
    if not ids:
        raise HTTPException(status_code=400, detail="Tag at least one service.")
    rows = _bulk_tt_lookup(ids)
    program = (body.program or "").strip() or bulk_temp_termination.DEFAULT_PROGRAM
    audit_user = (body.audit_user or "").strip() or bulk_temp_termination.DEFAULT_USER
    revert = body.mode == "revert"
    if revert:
        ok = lambda r: r.get("status") == bulk_temp_termination.STATUS_TERMINATED and str(r.get("update_program") or "") == program
        why = lambda r: "not Terminated" if r.get("status") != bulk_temp_termination.STATUS_TERMINATED else f"terminated by {r.get('update_program')}"
    else:
        ok = lambda r: r.get("status") == bulk_temp_termination.STATUS_ACTIVE
        why = lambda r: f"status {r.get('status')}"
    picked = [r for r in rows if ok(r)]
    skipped = [{"id_contracted_service": str(r.get("id_contracted_service")), "status": why(r), "niss": r.get("niss")}
               for r in rows if not ok(r)]
    found = {int(r["id_contracted_service"]) for r in rows}
    skipped += [{"id_contracted_service": str(i), "status": "not found", "niss": ""} for i in ids if i not in found]
    if not picked:
        raise HTTPException(status_code=400, detail=(f"None of the tagged services is Terminated by {program}." if revert
                                                     else "None of the tagged services is still Active (ESTSC00002)."))
    bulk = body.bulk.strip()
    if revert:
        sql_text = bulk_temp_termination.build_revert_script(picked, program=program, user=audit_user, bulk=bulk)
        rollback = bulk_temp_termination.build_revert_rollback(picked, program=program, user=audit_user)
        title = f"Bulk Checker REVERT temp termination - {len(picked)} service(s){' - bulk ' + bulk if bulk else ''}"
    else:
        sql_text = bulk_temp_termination.build_script(picked, program=program, user=audit_user, bulk=bulk)
        rollback = bulk_temp_termination.build_rollback(picked, program=program, user=audit_user)
        title = f"Bulk Checker temp termination - {len(picked)} service(s){' - bulk ' + bulk if bulk else ''}"
    _record_script(user, "bulk_temp_termination_revert" if revert else "bulk_temp_termination", title, program, sql_text,
                   statements=len(picked))
    _record_script(user, script_history.KIND_GENERATED_ROLLBACK, "ROLLBACK of " + title, program, rollback, statements=len(picked))
    return {"sql": sql_text, "rollback_sql": rollback, "count": len(picked), "skipped": skipped, "mode": "revert" if revert else "terminate"}


class BulkCheckerBulkDetailRequest(BaseModel):
    date_from: str
    date_to: str
    billing_period: str
    account_numbers: list[str]
    bill_filter: str = "all"


@app.post("/api/bulk-checker/bulk-detail")
def bulk_checker_bulk_detail(body: BulkCheckerBulkDetailRequest, user: str = Depends(require_login)):
    """Runs the same bill-detail query once per selected account and
    concatenates the results, so several accounts can be exported
    together instead of one at a time (same rationale as EWA's own
    pending_bulk_detail route)."""
    date_from = _bc_parse_date("From date", body.date_from)
    date_to = _bc_parse_date("To date", body.date_to)
    billing_period = _bc_parse_billing_period(body.billing_period)
    account_numbers = list(dict.fromkeys(a.strip() for a in body.account_numbers if a.strip()))
    if not account_numbers:
        raise HTTPException(status_code=400, detail="Select at least one account.")
    if len(account_numbers) > bulk_checker.MAX_BULK_ACCOUNTS:
        raise HTTPException(
            status_code=400, detail=f"Select at most {bulk_checker.MAX_BULK_ACCOUNTS} accounts at a time."
        )
    bill_filter = body.bill_filter if body.bill_filter in bulk_checker.BILL_FILTERS else "all"

    config = load_config()
    conn = config.get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    columns: list[str] = []
    display_rows: list[list[str]] = []
    total_elapsed_ms = 0.0
    try:
        for account_number in account_numbers:
            result = mssql.run_query(
                conn, bulk_checker.build_bill_detail_sql(billing_period, date_from, date_to, account_number, bill_filter)
            )
            if not columns:
                columns = result.columns
            display_rows.extend([diff_engine.cell_display(v) for v in row] for row in result.rows)
            total_elapsed_ms += result.elapsed_ms
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return {
        "columns": columns,
        "display_rows": display_rows,
        "row_count": len(display_rows),
        "elapsed_ms": total_elapsed_ms,
        "account_numbers": account_numbers,
        "bill_filter": bill_filter,
    }


class BulkCheckerSaveSearchRequest(BaseModel):
    name: str
    date_from: str
    date_to: str
    billing_period: str


@app.get("/api/bulk-checker/saved-searches")
def bulk_checker_list_saved_searches(user: str = Depends(require_login)):
    config = load_config()
    return {
        "searches": [
            {
                "id": s.id, "name": s.name, "date_from": s.date_from, "date_to": s.date_to,
                "billing_period": s.billing_period, "created_by": s.created_by, "created_at_utc": s.created_at_utc,
            }
            for s in bulk_checker_db.list_saved_searches(config.internal_db_path)
        ]
    }


@app.post("/api/bulk-checker/saved-searches")
def bulk_checker_create_saved_search(body: BulkCheckerSaveSearchRequest, user: str = Depends(require_login)):
    _bc_parse_date("From date", body.date_from)
    _bc_parse_date("To date", body.date_to)
    _bc_parse_billing_period(body.billing_period)
    config = load_config()
    try:
        s = bulk_checker_db.save_search(
            config.internal_db_path, body.name, body.date_from, body.date_to, body.billing_period, user
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "id": s.id, "name": s.name, "date_from": s.date_from, "date_to": s.date_to,
        "billing_period": s.billing_period,
    }


@app.delete("/api/bulk-checker/saved-searches/{search_id}")
def bulk_checker_delete_saved_search(search_id: int, user: str = Depends(require_login)):
    config = load_config()
    bulk_checker_db.delete_saved_search(config.internal_db_path, search_id)
    return {"ok": True}


@app.get("/api/bulk-checker/trend")
def bulk_checker_trend(user: str = Depends(require_login)):
    config = load_config()
    entries = bulk_checker_db.list_search_history(config.internal_db_path)
    return {
        "entries": [
            {
                "billing_period": e.billing_period, "date_from": e.date_from, "date_to": e.date_to,
                "total": e.total, "pending": e.pending, "missing_bill": e.missing_bill,
                "in_invoicing": e.in_invoicing, "outstanding_amount": e.outstanding_amount,
                "searched_by": e.searched_by, "searched_at_utc": e.searched_at_utc,
            }
            for e in entries
        ]
    }


class BulkCheckerNoteRequest(BaseModel):
    billing_period: str
    status: str = bulk_checker_db.STATUS_OPEN
    note: str = ""


# RJ 2026-12-08: temp-termination tags + reviewed bulks, saved in the internal SQLite db (app/db/bulk_checker_db.py) -
# "i want to see in the main report page also if there is a tagged for temp termination and add also a button on the
# details to tag it as reviewed" / "maybe will be good if you have an internal db to save this things that i have tagged".
class BulkTagsRequest(BaseModel):
    kind: str = "terminate"
    add: list[dict] = []
    remove: list[str] = []
    clear_all: bool = False


class BulkReviewedRequest(BaseModel):
    billing_period: str
    reviewed: bool = True


# RJ 2026-12-08 Bill Issuance (all cases): "add a check box to include customer in fix billing / all or not fix billing or
# fix billing. to determine, use ewa_gccom_fix_billing, ind_active = 1 and end_billing period is null" - live table is
# OUC_ADMIN.EWA_GCCOM_FIXED_BILLING; the end period column is TO_ID_BILLING_PERIOD. 50,591 active accounts (2026-12-08).
# Cached 10 min; the pages filter their rows client-side on the account reference.
FIXED_BILLING_ACTIVE_SQL = """
SELECT DISTINCT pf.REFERENCE
FROM OUC_ADMIN.EWA_GCCOM_FIXED_BILLING fb WITH (NOLOCK)
JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = fb.ID_PAYMENT_FORM
WHERE fb.IND_ACTIVE = 1 AND fb.TO_ID_BILLING_PERIOD IS NULL
"""
_FIXED_BILLING_CACHE: dict = {}


@app.get("/api/fix-billing/active-accounts")
def fix_billing_active_accounts(fresh: bool = False, user: str = Depends(require_login)):
    now = time.time()
    hit = _FIXED_BILLING_CACHE.get("v")
    if hit and not fresh and now - hit["t"] < 600:
        return hit["d"]
    conn = load_config().get_active_connection()
    if not conn:
        raise HTTPException(status_code=400, detail="No connection configured.")
    try:
        res = mssql.run_query(conn, FIXED_BILLING_ACTIVE_SQL, timeout_seconds=120)
    except mssql.ConnectionError_ as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    refs = [str(r[0]) for r in res.rows if r[0] is not None]
    d = {"references": refs, "count": len(refs), "loaded_at": time.strftime("%H:%M")}
    _FIXED_BILLING_CACHE["v"] = {"t": now, "d": d}
    return d


@app.get("/api/bulk-checker/tags")
def bulk_checker_list_tags(billing_period: str = "", user: str = Depends(require_login)):
    db = load_config().internal_db_path
    return {"tags": bulk_checker_db.list_tags(db),
            "reviewed": bulk_checker_db.list_reviewed(db, billing_period) if billing_period else {}}


@app.put("/api/bulk-checker/tags")
def bulk_checker_update_tags(body: BulkTagsRequest, user: str = Depends(require_login)):
    db = load_config().internal_db_path
    add = list(body.add or [])
    auto = []
    # RJ 2026-12-08: "when water is tagged for temp terminate, automatically tag sanitary" - the sanitary billed with a
    # tagged water (BILLTRIGGER_SECSUPPLY, same account) is tagged too (auto_from = the water); untagging the water
    # untags it. Same for revert (sanitary still Terminated).
    ids = bulk_temp_termination.clean_ids([t.get("cs") for t in add])
    conn = load_config().get_active_connection() if ids else None
    if ids and conn:
        status = (bulk_temp_termination.STATUS_TERMINATED if body.kind == "revert" else bulk_temp_termination.STATUS_ACTIVE)
        by_cs = {str(t.get("cs")): t for t in add}
        try:
            for k in range(0, len(ids), 1000):
                res = mssql.run_query(conn, bulk_temp_termination.linked_sanitary_query(ids[k:k + 1000], status))
                for w_cs, s_cs, ss_id, niss, acc in res.rows:
                    if str(s_cs) in by_cs:
                        continue
                    src = by_cs.get(str(w_cs), {})
                    auto.append({"cs": str(s_cs), "bulk": src.get("bulk", ""), "account": str(acc or ""), "niss": str(niss or ""),
                                 "ss": str(ss_id or ""), "auto_from": str(w_cs)})
        except mssql.ConnectionError_:
            pass   # the water tag itself still saves
    try:
        bulk_checker_db.update_tags(db, body.kind, add + auto, body.remove, user, clear_all=body.clear_all)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"tags": bulk_checker_db.list_tags(db), "auto_added": auto}


@app.put("/api/bulk-checker/reviewed/{bulk}")
def bulk_checker_set_reviewed(bulk: str, body: BulkReviewedRequest, user: str = Depends(require_login)):
    try:
        r = bulk_checker_db.set_reviewed(load_config().internal_db_path, bulk, body.billing_period, body.reviewed, user)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {"bulk": bulk, "reviewed": r}


@app.get("/api/bulk-checker/notes")
def bulk_checker_list_notes(billing_period: str, user: str = Depends(require_login)):
    config = load_config()
    items = bulk_checker_db.list_notes_for_period(config.internal_db_path, billing_period)
    return {
        "notes": {
            n.account_number: {
                "status": n.status, "note": n.note,
                "updated_by": n.updated_by, "updated_at_utc": n.updated_at_utc,
            }
            for n in items
        }
    }


@app.put("/api/bulk-checker/notes/{account_number}")
def bulk_checker_upsert_note(account_number: str, body: BulkCheckerNoteRequest, user: str = Depends(require_login)):
    config = load_config()
    try:
        n = bulk_checker_db.set_note(
            config.internal_db_path, account_number, body.billing_period, body.status, body.note, user
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return {
        "account_number": n.account_number, "status": n.status, "note": n.note,
        "updated_by": n.updated_by, "updated_at_utc": n.updated_at_utc,
    }


@app.delete("/api/bulk-checker/notes/{account_number}")
def bulk_checker_delete_note(account_number: str, billing_period: str, user: str = Depends(require_login)):
    config = load_config()
    bulk_checker_db.clear_note(config.internal_db_path, account_number, billing_period)
    return {"ok": True}


class BulkCheckerExportXlsxRequest(BaseModel):
    """Generic (not per-field) export request - Bulk Checker's two result
    sets are wide (13 / 29 columns) and come straight from SQL Server
    column names, unlike Hierarchy's small curated field set, so the
    frontend just sends back whatever headers/rows are currently
    visible/filtered on screen rather than this needing a fixed-shape
    row model per column."""

    filename: str = "bulk_checker.xlsx"
    headers: list[str]
    rows: list[list[str]]


@app.post("/api/bulk-checker/export-xlsx")
def bulk_checker_export_xlsx(body: BulkCheckerExportXlsxRequest, user: str = Depends(require_login)):
    if not body.rows:
        raise HTTPException(status_code=400, detail="No rows to export.")

    wb = Workbook()
    ws = wb.active
    ws.title = "Bulk Checker"
    ws.append(body.headers)
    for cell in ws[1]:
        cell.font = Font(bold=True)
    for row in body.rows:
        ws.append(row)
    for col_cells in ws.columns:
        length = max((len(str(c.value)) for c in col_cells if c.value is not None), default=8)
        ws.column_dimensions[col_cells[0].column_letter].width = min(max(length + 2, 10), 40)
    ws.freeze_panes = "A2"

    buf = BytesIO()
    wb.save(buf)
    filename = body.filename if body.filename.endswith(".xlsx") else f"{body.filename}.xlsx"
    return Response(
        content=buf.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


# ---------------------------------------------------------------------
# Static frontend (must be mounted last so /api/* routes above win)
# ---------------------------------------------------------------------
app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")
