"""
App updates from GitHub Releases (RJ 2026-12-03 / 2026-12-04).

RJ 2026-12-03: "i want to have the app auto update from github, when there is a new version. i will share with my team".
RJ 2026-12-04: "i want in the settings where only admin can do it or specific users i set to auto deploy new changes and
update" -> Settings > Updates.

- check():       latest GitHub RELEASE vs the local VERSION file (cached 1 h) - the "new version" banner + Settings.
- who:           admins always + the users an admin ticks (data/update_access.json). Everyone else only sees versions.
- apply_update(): downloads the release zip, backs the current code up to data/update_backups/<version>/, copies the
                 new code over the app folder (never data / exports / runtime / .git / ScriptGen.bat), writes VERSION
                 and restarts: the process exits with RESTART_EXIT_CODE and ScriptGen.bat's launcher starts it again
                 (re-checking packages first). Any copy error -> the backup is put back, no restart.
- rollback():    puts the newest backup back the same way.
- auto-update:   off / every N hours / nightly at HH:MM (data/update_access.json "auto"); skipped while a batch job is
                 running. Runs only in a launcher install (ScriptGen.bat) - never in a git working copy (RJ's dev
                 folder), where the code is managed by git.
- log:           data/update_log.json (last 100: who, when, from -> to, result).
Private repo (RJ 2026-12-28): the token saved in Settings > Updates > GitHub access (web/github_access.py), else the one the
launcher passes in SCRIPTGEN_GITHUB_TOKEN (process memory only).
Never raises from check() - a failed check just reports `error`.
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import re
import shutil
import tempfile
import threading
import time
import zipfile
from pathlib import Path

from app.utils.paths import get_app_dir

REPO = "annachi09/ScriptGen"
RELEASES_PAGE = f"https://github.com/{REPO}/releases"
CACHE_SECONDS = 3600
RESTART_EXIT_CODE = 75                     # tools/launcher/scriptgen_launcher.ps1 restarts on this code
KEEP_BACKUPS = 3
# top-level names never copied over / deleted by an update (data = logins, connection, history; runtime = Python)
PROTECTED_TOP = {"data", "exports", "runtime", ".git", ".venv", "ScriptGen.bat", "build", "dist", "logs"}
AUTO_MODES = ("off", "interval", "nightly")

_LOCK = threading.Lock()
_APPLY_LOCK = threading.Lock()
_CACHE: dict = {"at": 0.0, "data": None}
_STATE = {"busy": False, "last_auto_check": 0.0, "last_nightly_day": None, "scheduler": False}


# ------------------------------------------------------------------ paths / versions
def _root() -> Path:
    return Path(get_app_dir())


def _data() -> Path:
    d = _root() / "data"
    d.mkdir(parents=True, exist_ok=True)
    return d


def local_version() -> str:
    try:
        return (_root() / "VERSION").read_text(encoding="utf-8").strip() or "0.0.0"
    except OSError:
        return "0.0.0"


def _ver_tuple(v: str) -> tuple:
    v = re.sub(r"^[vV]", "", (v or "").strip())
    v = re.split(r"[-+ ]", v)[0]
    out = [int(p) if p.isdigit() else 0 for p in v.split(".")]
    while len(out) < 3:
        out.append(0)
    return tuple(out[:4])


def is_newer(latest: str, current: str) -> bool:
    return _ver_tuple(latest) > _ver_tuple(current)


def is_dev_copy() -> bool:
    return (_root() / ".git").exists()


def is_launcher() -> bool:
    return os.environ.get("SCRIPTGEN_LAUNCHER") == "1"


def can_self_update() -> tuple[bool, str]:
    if is_dev_copy():
        return False, "Developer copy (git working folder) - update it with git; publish versions with tools\\make_release.ps1."
    if not is_launcher():
        return False, "ScriptGen was not started with ScriptGen.bat - it cannot restart itself. Start it with ScriptGen.bat."
    return True, ""


# ------------------------------------------------------------------ access + settings (data/update_access.json)
def _access_path() -> Path:
    return _data() / "update_access.json"


def load_access() -> dict:
    try:
        d = json.loads(_access_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        d = {}
    auto = d.get("auto") or {}
    mode = auto.get("mode") if auto.get("mode") in AUTO_MODES else "off"
    try:
        hours = max(1, min(168, int(auto.get("hours") or 6)))
    except (TypeError, ValueError):
        hours = 6
    at = str(auto.get("at") or "02:00")
    if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", at):
        at = "02:00"
    return {"users": sorted({str(u) for u in (d.get("users") or []) if str(u).strip()}),
            "auto": {"mode": mode, "hours": hours, "at": at}}


def save_access(users: list[str] | None = None, auto: dict | None = None) -> dict:
    cur = load_access()
    if users is not None:
        cur["users"] = sorted({str(u).strip() for u in users if str(u).strip()})
    if auto is not None:
        cur["auto"].update({k: v for k, v in auto.items() if k in ("mode", "hours", "at")})
    _access_path().write_text(json.dumps(cur, indent=2), encoding="utf-8")
    return load_access()


def can_update(username: str, is_admin: bool) -> bool:
    return bool(is_admin) or username in load_access()["users"]


# ------------------------------------------------------------------ log
def _log_path() -> Path:
    return _data() / "update_log.json"


def read_log(limit: int = 20) -> list[dict]:
    try:
        items = json.loads(_log_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        items = []
    return list(reversed(items))[:limit]


def _log(user: str, action: str, frm: str, to: str, ok: bool, message: str) -> None:
    try:
        items = json.loads(_log_path().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        items = []
    items.append({"at": _dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S"), "user": user, "action": action,
                  "from": frm, "to": to, "ok": ok, "message": message[:500]})
    _log_path().write_text(json.dumps(items[-100:], indent=1), encoding="utf-8")


# ------------------------------------------------------------------ GitHub
def _headers() -> dict:
    h = {"User-Agent": "ScriptGen-App", "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    from web import github_access
    token = github_access.current()
    if token:
        h["Authorization"] = f"Bearer {token}"
    return h


def _whats_new(body) -> str:
    """RJ 2026-12-10: release bodies now start with the About + credits section (web/release_text.py); the in-app
    Updates panel / What's new popup show only the "What's new" part. Older bodies pass through unchanged."""
    try:
        from web import release_text
        return release_text.whats_new_only(body or "")
    except Exception:  # noqa: BLE001 - never let the notes text break the update check
        return body or ""


def _fetch_latest() -> dict:
    import requests   # lazily - only needed here
    r = requests.get(f"https://api.github.com/repos/{REPO}/releases/latest", headers=_headers(), timeout=8)
    if r.status_code == 404:
        from web import github_access
        return {"latest": None, "error": ("the saved token has no access to the repository, or no release is published yet"
                                          if github_access.current() else
                                          "the repository is private (or has no release yet) - an admin can add a GitHub token below")}
    if r.status_code == 401:
        return {"latest": None, "error": "the GitHub token was refused (expired or revoked) - an admin has to save a new one below"}
    r.raise_for_status()
    j = r.json()
    return {"latest": re.sub(r"^[vV]", "", str(j.get("tag_name") or "")).strip() or None,
            "url": j.get("html_url") or RELEASES_PAGE, "notes": _whats_new(j.get("body"))[:4000],
            "published_at": j.get("published_at"), "zipball_url": j.get("zipball_url"), "error": None}


_NOTES_CACHE: dict = {}


def release_notes(version: str) -> dict:
    """RJ 2026-12-10 ("What's new"): GitHub release notes of one version (cached for the process). Never raises."""
    version = re.sub(r"^[vV]", "", (version or "").strip())
    if not version:
        return {"version": "", "notes": "", "url": RELEASES_PAGE}
    if version in _NOTES_CACHE:
        return _NOTES_CACHE[version]
    out = {"version": version, "notes": "", "url": RELEASES_PAGE}
    try:
        import requests
        for tag in (f"v{version}", version):
            r = requests.get(f"https://api.github.com/repos/{REPO}/releases/tags/{tag}", headers=_headers(), timeout=8)
            if r.status_code == 200:
                j = r.json()
                out.update(notes=_whats_new(j.get("body"))[:4000], url=j.get("html_url") or RELEASES_PAGE,
                           published_at=j.get("published_at"))
                _NOTES_CACHE[version] = out
                break
    except Exception:  # noqa: BLE001 - offline: just no notes this time
        pass
    return out


def forget_check() -> None:
    """The next check asks GitHub again (used after the token changed)."""
    with _LOCK:
        _CACHE["data"], _CACHE["at"] = None, 0.0


def log_event(user: str, action: str, ok: bool, message: str) -> None:
    v = local_version()
    _log(user, action, v, v, ok, message)


def check(force: bool = False) -> dict:
    current = local_version()
    with _LOCK:
        cached = _CACHE["data"]
        fresh = cached is not None and time.time() - _CACHE["at"] < CACHE_SECONDS
    if not fresh or force:
        try:
            data = _fetch_latest()
        except Exception as exc:  # noqa: BLE001 - offline / proxy / GitHub down: just no update
            data = {"latest": None, "error": f"GitHub not reachable: {exc}"}
        with _LOCK:
            _CACHE["data"], _CACHE["at"] = data, time.time()
        cached = data
    latest = cached.get("latest")
    return {
        "current": current,
        "latest": latest,
        "update_available": bool(latest) and is_newer(latest, current),
        "url": cached.get("url") or RELEASES_PAGE,
        "notes": cached.get("notes") or "",
        "published_at": cached.get("published_at"),
        "launcher": is_launcher(),
        "error": cached.get("error"),
    }


# ------------------------------------------------------------------ file operations
def _skip(rel: Path) -> bool:
    parts = rel.parts
    return not parts or parts[0] in PROTECTED_TOP or "__pycache__" in parts


def _files(base: Path) -> set[Path]:
    out = set()
    for p in base.rglob("*"):
        if p.is_file():
            rel = p.relative_to(base)
            if not _skip(rel):
                out.add(rel)
    return out


def mirror(src: Path, dst: Path) -> tuple[int, int]:
    """Make dst's code = src's code: copy every file of src, delete dst files src doesn't have. Protected top-level
    names (data, runtime, ...) and __pycache__ are never touched. Returns (copied, deleted)."""
    new, old = _files(src), _files(dst)
    copied = deleted = 0
    for rel in sorted(new):
        target = dst / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src / rel, target)
        copied += 1
    for rel in sorted(old - new):
        try:
            (dst / rel).unlink()
            deleted += 1
        except OSError:
            pass
    return copied, deleted


def _backup_dir() -> Path:
    d = _data() / "update_backups"
    d.mkdir(parents=True, exist_ok=True)
    return d


def list_backups() -> list[dict]:
    out = []
    for d in _backup_dir().iterdir():
        if d.is_dir() and (d / "run_web.py").exists():
            out.append({"version": d.name, "at": _dt.datetime.fromtimestamp(d.stat().st_mtime).strftime("%Y-%m-%d %H:%M")})
    return sorted(out, key=lambda b: _ver_tuple(b["version"]), reverse=True)


def _make_backup(version: str) -> Path:
    b = _backup_dir() / version
    if b.exists():
        shutil.rmtree(b, ignore_errors=True)
    b.mkdir(parents=True)
    mirror(_root(), b)
    (b / "VERSION").write_text(version + "\n", encoding="utf-8")
    for old in list_backups()[KEEP_BACKUPS:]:
        shutil.rmtree(_backup_dir() / old["version"], ignore_errors=True)
    return b


def _safe_extract(zip_path: Path, dest: Path) -> Path:
    with zipfile.ZipFile(zip_path) as z:
        base = dest.resolve()
        for m in z.infolist():
            target = (dest / m.filename).resolve()
            if target != base and base not in target.parents:
                raise ValueError(f"unsafe path in the release zip: {m.filename}")
        z.extractall(dest)
    roots = [p for p in dest.iterdir() if p.is_dir()]
    src = roots[0] if len(roots) == 1 else dest
    if not (src / "run_web.py").exists():
        raise ValueError("the downloaded release does not look like ScriptGen (no run_web.py)")
    return src


def _restart_soon() -> None:
    """Exit after the HTTP response went out; the launcher (ScriptGen.bat) starts ScriptGen again."""
    threading.Timer(2.0, lambda: os._exit(RESTART_EXIT_CODE)).start()


def busy_reason() -> str | None:
    try:
        from web import batch_jobs
        with batch_jobs.jobs._lock:   # noqa: SLF001 - read-only peek at the job registry
            running = [j for j in batch_jobs.jobs._jobs.values()
                       if j.status in (batch_jobs.STATUS_QUEUED, batch_jobs.STATUS_RUNNING)]
        if running:
            return f"{len(running)} batch job(s) still running"
    except Exception:  # noqa: BLE001
        pass
    return None


# ------------------------------------------------------------------ update / rollback
def apply_update(user: str, *, ignore_busy: bool = False) -> dict:
    ok, why = can_self_update()
    if not ok:
        raise RuntimeError(why)
    if not _APPLY_LOCK.acquire(blocking=False):
        raise RuntimeError("An update is already running.")
    try:
        if not ignore_busy and (b := busy_reason()):
            raise RuntimeError(f"Not now: {b}. Try again when they finish.")
        info = check(force=True)
        if info.get("error"):
            raise RuntimeError(info["error"])
        current, latest = info["current"], info["latest"]
        if not info["update_available"]:
            return {"updated": False, "current": current, "latest": latest, "message": f"Already up to date ({current})."}
        with _LOCK:
            zip_url = (_CACHE["data"] or {}).get("zipball_url")
        if not zip_url:
            raise RuntimeError("The release has no source zip.")
        import requests
        tmp = Path(tempfile.mkdtemp(prefix="scriptgen_update_"))
        try:
            z = tmp / "release.zip"
            with requests.get(zip_url, headers=_headers(), timeout=300, stream=True) as r:
                r.raise_for_status()
                with open(z, "wb") as f:
                    for chunk in r.iter_content(1 << 16):
                        f.write(chunk)
            src = _safe_extract(z, tmp / "x")
            backup = _make_backup(current)
            try:
                copied, deleted = mirror(src, _root())
                (_root() / "VERSION").write_text(latest + "\n", encoding="utf-8")
            except Exception as exc:   # half copied -> put the old code back
                mirror(backup, _root())
                (_root() / "VERSION").write_text(current + "\n", encoding="utf-8")
                _log(user, "update", current, latest, False, f"copy failed, old version restored: {exc}")
                raise RuntimeError(f"Update failed while copying ({exc}) - the previous version {current} was restored.")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)
        msg = f"Updated {current} -> {latest} ({copied} files, {deleted} removed). Restarting..."
        _log(user, "update", current, latest, True, msg)
        _restart_soon()
        return {"updated": True, "current": latest, "previous": current, "message": msg, "restarting": True}
    except Exception as exc:
        if not str(exc).startswith(("Not now", "An update")):
            _log(user, "update", local_version(), "", False, str(exc))
        raise
    finally:
        _APPLY_LOCK.release()


def rollback(user: str) -> dict:
    ok, why = can_self_update()
    if not ok:
        raise RuntimeError(why)
    current = local_version()
    backups = [b for b in list_backups() if b["version"] != current]
    if not backups:
        raise RuntimeError("No previous version kept to roll back to.")
    target = backups[0]["version"]
    if not _APPLY_LOCK.acquire(blocking=False):
        raise RuntimeError("An update is already running.")
    try:
        if b := busy_reason():
            raise RuntimeError(f"Not now: {b}. Try again when they finish.")
        src = _backup_dir() / target
        _make_backup(current)          # so the rollback itself can be undone with Update now
        mirror(src, _root())
        (_root() / "VERSION").write_text(target + "\n", encoding="utf-8")
        msg = f"Rolled back {current} -> {target}. Restarting..."
        _log(user, "rollback", current, target, True, msg)
        _restart_soon()
        return {"rolled_back": True, "current": target, "previous": current, "message": msg, "restarting": True}
    finally:
        _APPLY_LOCK.release()


# ------------------------------------------------------------------ auto-update scheduler
def _auto_tick() -> None:
    ok, _why = can_self_update()
    if not ok:
        return
    auto = load_access()["auto"]
    now = _dt.datetime.now()
    if auto["mode"] == "interval":
        if time.time() - _STATE["last_auto_check"] < auto["hours"] * 3600:
            return
    elif auto["mode"] == "nightly":
        hh, mm = (int(x) for x in auto["at"].split(":"))
        due = now.replace(hour=hh, minute=mm, second=0, microsecond=0)
        if now < due or _STATE["last_nightly_day"] == now.date() or now - due > _dt.timedelta(hours=3):
            return
    else:
        return
    if busy_reason():
        return                         # try again on the next tick
    _STATE["last_auto_check"] = time.time()
    if auto["mode"] == "nightly":
        _STATE["last_nightly_day"] = now.date()
    try:
        if check(force=True).get("update_available"):
            apply_update("auto-update")
    except Exception as exc:  # noqa: BLE001 - logged by apply_update; keep the scheduler alive
        print(f"[auto-update] {exc}")


def start_scheduler() -> None:
    if _STATE["scheduler"]:
        return
    _STATE["scheduler"] = True
    _STATE["last_auto_check"] = time.time()   # first interval check one period after start (the launcher just checked)

    def loop():
        while True:
            time.sleep(60)
            try:
                _auto_tick()
            except Exception as exc:  # noqa: BLE001
                print(f"[auto-update] tick failed: {exc}")

    threading.Thread(target=loop, name="auto-update", daemon=True).start()
