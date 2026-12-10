"""
Publish a new ScriptGen version from inside the app (RJ 2026-12-09).

RJ: "how can i share a local copy of this?" -> "self downloading dependencies" -> "i want to be able to publish in the app
itself, add it in settings".

Settings > Updates > "Publish a new version" - admins, developer copy only (the git working folder; a teammate's
ScriptGen.bat install has no .git and never sees it). Same steps as tools/make_release.ps1, run in a background job
with a live step list:
  1. checks: on branch main, version higher than VERSION (or = VERSION when that tag was never made - the very first
     release), tag not taken, nothing secret about to be committed (data/, .env, *.key, token / credential files -
     .gitignore already keeps them out; this is a second guard);
  2. VERSION = x.y.z, git add -A, commit "Release vx.y.z", annotated tag, push main + the tag;
  3. the GitHub Release itself: GitHub CLI (gh) when installed and logged in; else the GitHub API with the login git
     already uses to push (Git Credential Manager, read with `git credential fill`, never stored, never shown); else
     the job ends with the "new release" page link (tag and notes filled in) - one click on "Publish release".
Menus (RJ 2026-12-09 "i want to set limited functionality/menu available for them, add it in the publish"): the
release carries release_menus.json - the menus team copies may show (see web/menu_access.py release_limit); written
right before the commit. Notes are suggested from the work logs (the md files in ..\\logs changed since the last release, their titles) or, with
no logs, from the commit subjects since the last tag.
Release text (RJ 2026-12-10, "2 sections, the main cool description and credits of the app, then the updates added
for the revision"): the GitHub Release body is web/release_text.compose_body() - Section 1 = docs/release_about.md
(description + credits, one shared text), Section 2 = "What's new in vX.Y.Z" + the notes. README.md's About / What's
new blocks are refreshed with the same text right before the commit, so the README always shows the latest release.
The teammates' copies pick the release up on their next ScriptGen.bat start (or Settings > Updates > Update now).
Logged in data/update_log.json (action "publish").
"""
from __future__ import annotations

import datetime as _dt
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from web import app_updates, menu_access, release_text

REPO = app_updates.REPO
BRANCH = "main"
LOGS_DIR_NAME = "logs"          # RJ's work logs live next to the repo folder: <...>\ScriptGen\logs
SECRET_PATTERNS = (re.compile(r"^data/"), re.compile(r"(^|/)\.env$"), re.compile(r"\.key$"),
                   re.compile(r"token", re.I), re.compile(r"credential", re.I), re.compile(r"\.dpapi$"),
                   re.compile(r"(^|/)runtime/"), re.compile(r"(^|/)\.venv/"))

_JOB_LOCK = threading.Lock()
_JOB: dict = {"running": False, "id": 0, "steps": [], "result": None, "error": None, "version": None, "started": None}

_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _root() -> Path:
    return app_updates._root()


def _git(*args: str, timeout: int = 60, input_text: str | None = None, env_extra: dict | None = None) -> subprocess.CompletedProcess:
    env = dict(os.environ)
    env.update({"GIT_TERMINAL_PROMPT": "0", "GCM_INTERACTIVE": "never", "GIT_ASKPASS": "", "SSH_ASKPASS": ""})
    if env_extra:
        env.update(env_extra)
    return subprocess.run(["git", *args], cwd=str(_root()), capture_output=True, text=True, timeout=timeout,
                          input=input_text, env=env, creationflags=_NO_WINDOW, encoding="utf-8", errors="replace")


def _ok(cp: subprocess.CompletedProcess) -> str:
    if cp.returncode != 0:
        raise RuntimeError((cp.stderr or cp.stdout or f"git exited {cp.returncode}").strip()[:600])
    return (cp.stdout or "").strip()


def available() -> tuple[bool, str]:
    if not app_updates.is_dev_copy():
        return False, "Publishing is done from the developer copy (the git folder), not from a ScriptGen.bat install."
    if not shutil.which("git"):
        return False, "git is not installed / not on PATH for the user running ScriptGen."
    return True, ""


def _last_tag() -> str | None:
    cp = _git("describe", "--tags", "--abbrev=0", "--match", "v[0-9]*")
    return cp.stdout.strip() if cp.returncode == 0 and cp.stdout.strip() else None


def _tag_exists(tag: str) -> bool:
    return bool(_git("tag", "--list", tag).stdout.strip())


def _changes() -> list[dict]:
    out = []
    for line in _git("status", "--porcelain", "-uall").stdout.splitlines():
        if len(line) < 4:
            continue
        code, path = line[:2].strip() or "?", line[3:].strip().strip('"')
        if " -> " in path:
            path = path.split(" -> ", 1)[1]
        out.append({"code": code, "path": path.replace("\\", "/")})
    return out


def _secret_hits(paths: list[str]) -> list[str]:
    return [p for p in paths if any(rx.search(p) for rx in SECRET_PATTERNS)]


def _gh_state() -> tuple[bool, str]:
    gh = shutil.which("gh")
    if not gh:
        return False, "GitHub CLI (gh) not installed"
    try:
        cp = subprocess.run([gh, "auth", "status", "--hostname", "github.com"], capture_output=True, text=True,
                            timeout=15, creationflags=_NO_WINDOW)
        return (cp.returncode == 0), ("GitHub CLI logged in" if cp.returncode == 0 else "GitHub CLI installed but not logged in (gh auth login)")
    except Exception as exc:  # noqa: BLE001
        return False, f"GitHub CLI check failed: {exc}"


def suggest_versions(current: str) -> dict:
    major, minor, patch = app_updates._ver_tuple(current)[:3]
    first = not _tag_exists(f"v{current}") and _last_tag() is None
    return {"first_release": first,
            "patch": f"{major}.{minor}.{patch + 1}", "minor": f"{major}.{minor + 1}.0", "major": f"{major + 1}.0.0",
            "default": current if first else f"{major}.{minor + 1}.0"}


def suggest_notes(since: _dt.datetime | None) -> str:
    """Titles of the work logs (..\\logs\\*.md) changed since the last release; else commit subjects since the tag."""
    logs = _root().parent / LOGS_DIR_NAME
    items: list[tuple[float, str]] = []
    if logs.is_dir():
        for f in logs.glob("*.md"):
            try:
                mt = f.stat().st_mtime
                if since and mt < since.timestamp():
                    continue
                title = ""
                with f.open(encoding="utf-8", errors="replace") as fh:
                    for line in fh:
                        if line.startswith("# "):
                            title = line[2:].strip()
                            break
                title = re.sub(r"^\d{4}-\d{2}-\d{2}\s*[-:]\s*", "", title) or f.stem
                items.append((mt, title))
            except OSError:
                continue
    if items:
        items.sort()
        seen, lines = set(), []
        for _, t in items:
            if t.lower() not in seen:
                seen.add(t.lower())
                lines.append(f"- {t}")
        return "\n".join(lines[-40:])
    tag = _last_tag()
    rng = [f"{tag}..HEAD"] if tag else ["-n", "30"]
    subjects = [s for s in _git("log", *rng, "--pretty=%s").stdout.splitlines() if s and not s.startswith("Release v")]
    return "\n".join(f"- {s}" for s in subjects[:40])


def info() -> dict:
    ok, why = available()
    current = app_updates.local_version()
    base = {"available": ok, "reason": why, "current": current, "repo": REPO}
    if not ok:
        return base
    tag = _last_tag()
    tag_date = None
    if tag:
        d = _git("log", "-1", "--format=%cI", tag).stdout.strip()
        try:
            tag_date = _dt.datetime.fromisoformat(d) if d else None
        except ValueError:
            tag_date = None
    branch = _git("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
    commits = int((_git("rev-list", "--count", f"{tag}..HEAD" if tag else "HEAD").stdout.strip() or "0"))
    changes = _changes()
    gh_ok, gh_msg = _gh_state()
    since = tag_date.astimezone().replace(tzinfo=None) if tag_date else None
    return {**base,
            "branch": branch, "on_main": branch == BRANCH,
            "last_tag": tag, "last_tag_date": tag_date.strftime("%Y-%m-%d %H:%M") if tag_date else None,
            "commits_since": commits, "changes": changes[:300], "change_count": len(changes),
            "secret_hits": _secret_hits([c["path"] for c in changes]),
            "versions": suggest_versions(current),
            "notes": suggest_notes(since),
            "about": release_text.read_about(),   # RJ 2026-12-10: Section 1 of the release text, for the preview
            "gh": {"ok": gh_ok, "message": gh_msg},
            # RJ 2026-12-09 "limited functionality/menu available for them": the menus a release can ship + what the last
            # publish chose (release_menus.json; None = all)
            # getattr: a server still running an older menu_access (not restarted) must not break this panel (RJ 2026-12-09)
            "menus": [{"id": m, "label": menu_access.MENU_LABELS.get(m, m),
                       "always": m in getattr(menu_access, "ALWAYS_IN_RELEASE", ("overview", "settings"))}
                      for m in menu_access.MENU_IDS],
            "release_menus": menu_access.read_release_menus() if hasattr(menu_access, "read_release_menus") else None,
            "menu_lock_ready": hasattr(menu_access, "write_release_menus"),
            "job": job_state()}


def job_state() -> dict:
    with _JOB_LOCK:
        return {k: (list(v) if isinstance(v, list) else v) for k, v in _JOB.items()}


def _step(name: str, status: str = "running", detail: str = "") -> None:
    with _JOB_LOCK:
        for s in _JOB["steps"]:
            if s["name"] == name:
                s.update(status=status, detail=detail[:800])
                break
        else:
            _JOB["steps"].append({"name": name, "status": status, "detail": detail[:800]})


def _credential_token() -> str | None:
    """The token git uses to push (Git Credential Manager), read only for this call - never stored or returned."""
    try:
        cp = _git("credential", "fill", input_text="protocol=https\nhost=github.com\n\n", timeout=20)
        if cp.returncode != 0:
            return None
        for line in cp.stdout.splitlines():
            if line.startswith("password="):
                return line.split("=", 1)[1].strip() or None
    except Exception:  # noqa: BLE001
        return None
    return None


def _create_release(tag: str, title: str, notes: str) -> dict:
    """gh -> GitHub API with git's own login -> manual link. Returns {"how", "url"}."""
    gh_ok, _ = _gh_state()
    if gh_ok:
        with tempfile.NamedTemporaryFile("w", suffix=".md", delete=False, encoding="utf-8") as fh:
            fh.write(notes)
            notes_file = fh.name
        try:
            cp = subprocess.run([shutil.which("gh"), "release", "create", tag, "--repo", REPO, "--title", title,
                                 "--notes-file", notes_file], capture_output=True, text=True, timeout=120,
                                creationflags=_NO_WINDOW, encoding="utf-8", errors="replace")
            if cp.returncode == 0:
                url = (cp.stdout or "").strip().splitlines()[-1] if cp.stdout.strip() else f"https://github.com/{REPO}/releases/tag/{tag}"
                return {"how": "GitHub CLI", "url": url}
            gh_err = (cp.stderr or cp.stdout).strip()[:300]
        finally:
            try:
                os.unlink(notes_file)
            except OSError:
                pass
    else:
        gh_err = ""
    token = _credential_token()
    if token:
        try:
            import requests
            r = requests.post(f"https://api.github.com/repos/{REPO}/releases", timeout=30,
                              headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                                       "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ScriptGen-App"},
                              json={"tag_name": tag, "name": title, "body": notes, "draft": False, "prerelease": False})
            if r.status_code in (200, 201):
                return {"how": "GitHub API (git login)", "url": r.json().get("html_url") or f"https://github.com/{REPO}/releases/tag/{tag}"}
            api_err = f"GitHub API {r.status_code}: {r.text[:200]}"
        except Exception as exc:  # noqa: BLE001
            api_err = f"GitHub API: {exc}"
        finally:
            token = None
    else:
        api_err = "no GitHub login found for the API"
    from urllib.parse import quote
    manual = (f"https://github.com/{REPO}/releases/new?tag={quote(tag)}&title={quote(title)}&body={quote(notes[:6000])}")
    return {"how": "manual", "url": manual, "why": "; ".join(x for x in (gh_err, api_err) if x)}


def _github_api(method: str, path: str, payload: dict | None = None):
    """GitHub REST call with the same logins as _create_release: GitHub CLI first, else git's own login (read for this
    call only, never stored). Raises RuntimeError when neither works."""
    gh_ok, _ = _gh_state()
    if gh_ok:
        args = [shutil.which("gh"), "api", "-X", method, path, "-H", "Accept: application/vnd.github+json"]
        if payload is not None:
            args += ["--input", "-"]
        cp = subprocess.run(args, capture_output=True, text=True, timeout=60, creationflags=_NO_WINDOW,
                            input=json.dumps(payload) if payload is not None else None, encoding="utf-8", errors="replace")
        if cp.returncode == 0:
            return json.loads(cp.stdout) if cp.stdout.strip() else None
    token = _credential_token()
    if not token:
        raise RuntimeError("no GitHub login (GitHub CLI or the git login) for the API")
    try:
        import requests
        r = requests.request(method, f"https://api.github.com/{path}", json=payload, timeout=30,
                             headers={"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                                      "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "ScriptGen-App"})
        if r.status_code >= 300:
            raise RuntimeError(f"GitHub API {r.status_code}: {r.text[:200]}")
        return r.json() if r.text.strip() else None
    finally:
        token = None


def _upgrade_older_releases(new_tag: str) -> list[str]:
    """RJ 2026-12-10 ("i will publish and should update first and 2nd version"): rewrite every earlier release whose
    text is not in the two-section format yet (About & credits, then What's new = its original notes). Releases that
    already have the format are skipped, so each one is rewritten once. Returns the tags changed."""
    changed: list[str] = []
    for rel in _github_api("GET", f"repos/{REPO}/releases?per_page=100") or []:
        tag = str(rel.get("tag_name") or "")
        if not tag or tag == new_tag or rel.get("draft"):
            continue
        day = None
        try:
            day = _dt.datetime.fromisoformat(str(rel.get("published_at") or "").replace("Z", "+00:00")).astimezone().date()
        except ValueError:
            pass
        body = release_text.upgrade_body(rel.get("body") or "", tag, day)
        if body is None:
            continue
        _github_api("PATCH", f"repos/{REPO}/releases/{rel['id']}", {"body": body})
        changed.append(tag)
    return changed


def _run(user: str, version: str, notes: str, menus: list[str] | None = None) -> None:
    current = app_updates.local_version()
    tag = f"v{version}"
    title = f"ScriptGen {tag}"
    try:
        _step("Check")
        branch = _git("rev-parse", "--abbrev-ref", "HEAD").stdout.strip()
        if branch != BRANCH:
            raise RuntimeError(f"Releases are made from {BRANCH} (this folder is on '{branch}').")
        if _tag_exists(tag):
            raise RuntimeError(f"Tag {tag} already exists.")
        newer = app_updates.is_newer(version, current)
        first_same = version == current and _last_tag() is None
        if not (newer or first_same):
            raise RuntimeError(f"Version {version} must be higher than the current {current}.")
        hits = _secret_hits([c["path"] for c in _changes()])
        if hits:
            raise RuntimeError("Refused - these look like secrets / local data and would be committed: " + ", ".join(hits[:10]))
        _step("Check", "done", f"branch {branch}, {current} -> {version}")

        _step("Write VERSION")
        (_root() / "VERSION").write_text(version + "\n", encoding="ascii")
        _step("Write VERSION", "done", version)

        _step("Release text")   # RJ 2026-12-10: Section 1 (about + credits) + Section 2 (what's new), README too
        body = release_text.compose_body(version, notes)
        readme_ok = release_text.update_readme(version, notes)
        _step("Release text", "done", "About + What's new" + ("; README updated" if readme_ok else "; README markers missing - README left as is"))

        _step("Menus for the team")   # RJ 2026-12-09 - shipped in the release, enforced in every team copy
        if not hasattr(menu_access, "write_release_menus"):
            raise RuntimeError("ScriptGen must be restarted first (the menu settings code is newer than the running server).")
        rm = menu_access.write_release_menus(menus, by=user)
        _step("Menus for the team", "done", "all menus" if rm["all"] else f"{len(rm['menus'])} of {len(menu_access.MENU_IDS)}: " + ", ".join(rm["labels"].values()))

        _step("Commit")
        _ok(_git("add", "-A", timeout=120))
        cp = _git("commit", "-m", f"Release {tag}", timeout=120)
        if cp.returncode != 0 and "nothing to commit" not in (cp.stdout + cp.stderr):
            raise RuntimeError((cp.stderr or cp.stdout).strip()[:600])
        _step("Commit", "done", _git("rev-parse", "--short", "HEAD").stdout.strip())

        _step("Tag")
        _ok(_git("tag", "-a", tag, "-m", title))
        _step("Tag", "done", tag)

        _step("Push to GitHub")
        _ok(_git("push", "origin", BRANCH, timeout=300))
        _ok(_git("push", "origin", tag, timeout=300))
        _step("Push to GitHub", "done", f"{BRANCH} + {tag}")

        _step("Create the release")
        rel = _create_release(tag, title, body)
        if rel["how"] == "manual":
            _step("Create the release", "manual", "Tag pushed. Open GitHub and click 'Publish release'." + (f" ({rel.get('why')})" if rel.get("why") else ""))
        else:
            _step("Create the release", "done", f"{rel['how']}: {rel['url']}")
        _step("Older releases")   # RJ 2026-12-10: bring v1.0.0 / v1.1.0 ... into the two-section text (once each)
        try:
            changed = _upgrade_older_releases(tag)
            _step("Older releases", "done", ("rewritten: " + ", ".join(changed)) if changed else "all already in the new format")
        except Exception as exc:  # noqa: BLE001 - never fails the publish; the next publish tries again
            _step("Older releases", "manual", f"skipped - {exc} (tried again on the next publish)")
        with app_updates._LOCK:
            app_updates._CACHE["at"] = 0.0          # Settings > Updates shows the new "latest" at once
        with _JOB_LOCK:
            _JOB["result"] = {"version": version, "tag": tag, "url": rel["url"], "how": rel["how"]}
        app_updates._log(user, "publish", current, version, True,
                         f"{rel['how']}: {rel['url'] if rel['how'] != 'manual' else 'tag pushed, release to finish on GitHub'}")
    except Exception as exc:  # noqa: BLE001
        with _JOB_LOCK:
            for s in _JOB["steps"]:
                if s["status"] == "running":
                    s["status"] = "failed"
                    s["detail"] = str(exc)[:800]
            _JOB["error"] = str(exc)[:800]
        app_updates._log(user, "publish", current, version, False, str(exc))
    finally:
        with _JOB_LOCK:
            _JOB["running"] = False


def start(user: str, version: str, notes: str, menus: list[str] | None = None) -> dict:
    ok, why = available()
    if not ok:
        raise RuntimeError(why)
    version = re.sub(r"^[vV]", "", (version or "").strip())
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise RuntimeError(f"Version must look like 1.2.0 (got '{version}').")
    with _JOB_LOCK:
        if _JOB["running"]:
            raise RuntimeError("A publish is already running.")
        _JOB.update(running=True, id=_JOB["id"] + 1, steps=[], result=None, error=None, version=version,
                    started=time.strftime("%Y-%m-%d %H:%M:%S"))
    if menus is not None:
        unknown = [m for m in menus if m not in menu_access.MENU_IDS]
        if unknown:
            raise RuntimeError(f"Unknown menu id(s): {', '.join(unknown)}")
    threading.Thread(target=_run, args=(user, version, (notes or "").strip(), menus), daemon=True, name="scriptgen-publish").start()
    return job_state()
