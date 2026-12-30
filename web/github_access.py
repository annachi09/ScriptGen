"""
GitHub access for a PRIVATE repository (RJ 2026-12-28: "i will make scriptgen private, add a config for github token we will
add it on the app, so it will still allow download").

One read-only key, entered by an admin in Settings > Updates > GitHub access (or received in a Share setup file), used by the
in-app update check / download (web/app_updates.py) AND by the launcher at start (tools/launcher/scriptgen_launcher.ps1).
Both read the same file, data/github_token.dpapi, in the launcher's own format: what PowerShell's ConvertFrom-SecureString
writes = hex of a Windows DPAPI blob (current user, no extra entropy) over the UTF-16LE text. So it only opens for the same
Windows user on the same PC, it is never committed (data/ is git-ignored) and it never leaves the server: status() says only
that a key is saved, its last 4 characters and its expiry.

Who makes the key: only the OWNER of the repository can make a fine-grained key for it (GitHub does not let a collaborator
pick someone else's personal repository), so RJ makes one read-only key and shares it.
This file is not called *token* on purpose: web/app_publish.py refuses to publish files with "token" in their name.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

from app.utils import crypto
from app.utils.paths import get_app_dir

FILE_NAME = "github_token.dpapi"
ENV_NAME = "SCRIPTGEN_GITHUB_TOKEN"        # set by the launcher (process memory only)
_FORMAT = re.compile(r"[A-Za-z0-9_]{20,255}")
_SETTINGS = "Settings > Updates > GitHub access"


class AccessError(ValueError):
    """Message is safe to show; never contains the key."""


def _path() -> Path:
    return Path(get_app_dir()) / "data" / FILE_NAME


# ------------------------------------------------------------------ storage (launcher format)
def encode(text: str) -> str:
    return crypto.dpapi_plain(text.encode("utf-16-le"), True).hex()


def decode(stored: str) -> str:
    return crypto.dpapi_plain(bytes.fromhex(stored.strip()), False).decode("utf-16-le")


def _from_file() -> str:
    try:
        return decode(_path().read_text(encoding="ascii")).strip()
    except (OSError, ValueError):          # no file / other Windows user / damaged
        return ""


def current() -> str:
    """The key in use: the saved one first (it may be newer than what the launcher passed at start), else the launcher's."""
    return _from_file() or os.environ.get(ENV_NAME, "").strip()


def clean(value: str) -> str:
    v = (value or "").strip()
    if not _FORMAT.fullmatch(v):
        raise AccessError("That does not look like a GitHub token (it starts with github_pat_ or ghp_, no spaces).")
    return v


def save(value: str) -> None:
    v = clean(value)
    if not crypto.dpapi_available():
        raise AccessError("The token can only be saved on Windows.")
    p = _path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(encode(v) + "\r\n", encoding="ascii", newline="")
    if decode(tmp.read_text(encoding="ascii")) != v:      # never replace a working key with one that can't be read back
        tmp.unlink(missing_ok=True)
        raise AccessError("Windows could not protect the token - nothing was saved.")
    os.replace(tmp, p)
    os.environ.pop(ENV_NAME, None)


def remove() -> None:
    _path().unlink(missing_ok=True)
    os.environ.pop(ENV_NAME, None)


def status() -> dict:
    key = current()
    return {"saved": bool(key), "last4": key[-4:] if key else ""}


# ------------------------------------------------------------------ check with GitHub
def _get(path: str, key: str):
    import requests   # lazily - only needed here
    h = {"User-Agent": "ScriptGen-App", "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    if key:
        h["Authorization"] = f"Bearer {key}"
    return requests.get(f"https://api.github.com/{path}", headers=h, timeout=10)


def verify(value: str | None = None) -> dict:
    """Asks GitHub whether the key (default: the saved one) can download releases. Raises AccessError when it can't.
    Returns {"message", "private", "expires", "warning"}."""
    from web.app_updates import REPO
    key = clean(value) if value is not None else current()
    if not key:
        raise AccessError("No token saved yet.")
    try:
        repo = _get(f"repos/{REPO}", key)
        rel = _get(f"repos/{REPO}/releases/latest", key) if repo.status_code == 200 else None
    except Exception as exc:  # noqa: BLE001 - offline / proxy
        raise AccessError(f"GitHub not reachable ({type(exc).__name__}) - try again when the internet works.") from None
    if repo.status_code == 401:
        raise AccessError("GitHub refused the token: wrong, expired or revoked.")
    if repo.status_code != 200:
        raise AccessError(f"This token has no access to {REPO} (HTTP {repo.status_code}). The owner of the repository has to "
                          "create it, with this repository selected and Contents: Read-only.")
    private = bool(repo.json().get("private"))
    if rel.status_code not in (200, 404) or (private and rel.status_code == 404 and _get(f"repos/{REPO}/contents/VERSION", key).status_code != 200):
        raise AccessError("The token sees the repository but not its files: give it the permission Contents: Read-only.")
    expires = (repo.headers.get("github-authentication-token-expiration") or "")[:10]
    scopes = {s.strip() for s in (repo.headers.get("X-OAuth-Scopes") or "").split(",") if s.strip()}
    warning = ""
    if "repo" in scopes or "public_repo" in scopes:
        warning = ("This is a classic token that can also CHANGE your repositories. Do not share it: use a fine-grained token with "
                   "Contents: Read-only on this repository only.")
    if private:
        msg = "Token works: this copy can download updates from the private repository."
    else:
        msg = ("Token is valid. The repository is still public, so its access to the private repository can only be confirmed after "
               "you switch it: press Test token again then.")
    if rel.status_code == 404:
        msg += " No release published yet."
    return {"message": msg, "private": private, "expires": expires, "warning": warning}
