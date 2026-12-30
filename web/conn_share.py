"""
Share connection setup (RJ 2026-12-10, improvement #7).

A release copy has no DB password or SSH tunnel settings (secrets never ship), and the ones saved on a PC are
encrypted with THAT install's key, so they can't be copied across. This module makes a portable file instead:

  export  - the admin picks a passphrase; the connections (+ SSH tunnel, optionally the AI key) are written as
            plain values INSIDE an envelope that is encrypted with a key derived from the passphrase
            (PBKDF2-HMAC-SHA256, 600k rounds, random salt -> Fernet). The file is useless without the passphrase.
  import  - the teammate's admin enters the same passphrase; the values are validated, then re-encrypted with
            THEIR install's key as they are saved.

The passphrase travels separately from the file (tell it by phone/chat, not in the same message). Nothing here is
logged except "exported N connections" / "imported N connections" - never a value.
"""
from __future__ import annotations

import base64
import json
import os
from datetime import datetime, timezone

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

from app.config import AppConfig, ConnectionConfig, SshConfig

FORMAT = "scriptgen-connection-setup"
ITERATIONS = 600_000
MIN_PASSPHRASE = 8
MAX_FILE_CHARS = 400_000
FILE_EXT = ".sgconn"


def _key(passphrase: str, salt: bytes, iterations: int) -> bytes:
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32, salt=salt, iterations=iterations)
    return base64.urlsafe_b64encode(kdf.derive(passphrase.encode("utf-8")))


def _check_passphrase(passphrase: str) -> None:
    if len(passphrase or "") < MIN_PASSPHRASE:
        raise ValueError(f"The passphrase must be at least {MIN_PASSPHRASE} characters.")


def export_bundle(cfg: AppConfig, passphrase: str, include_ssh: bool = True, include_ai: bool = False,
                  exported_by: str = "", github: str = "") -> tuple[str, dict]:
    """Returns (file text, summary)."""
    _check_passphrase(passphrase)
    payload: dict = {
        "exported_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "exported_by": exported_by,
        "active_connection": cfg.active_connection,
        "connections": {
            key: {"name": c.name, "server": c.server, "port": c.port, "database": c.database,
                  "username": c.username, "password": c.get_password(),
                  "timeout_seconds": c.timeout_seconds, "notes": c.notes}
            for key, c in cfg.connections.items()
        },
    }
    if include_ssh and (cfg.ssh.ssh_host or cfg.ssh.enabled):
        s = cfg.ssh
        payload["ssh"] = {
            "enabled": s.enabled, "auto_start": s.auto_start, "ssh_host": s.ssh_host, "ssh_port": s.ssh_port,
            "ssh_user": s.ssh_user, "auth": s.auth, "password": s.get_password(), "key_path": s.key_path,
            "key_passphrase": s.get_key_passphrase(), "remote_host": s.remote_host, "remote_port": s.remote_port,
            "local_port": s.local_port, "keepalive_seconds": s.keepalive_seconds,
        }
    if include_ai and cfg.ai.get_api_key():
        payload["ai"] = {"api_key": cfg.ai.get_api_key(), "model": cfg.ai.model}
    if github:   # RJ 2026-12-28 private repository: read-only key for the updates (older copies ignore it)
        payload["github"] = github
    salt = os.urandom(16)
    token = Fernet(_key(passphrase, salt, ITERATIONS)).encrypt(json.dumps(payload).encode("utf-8"))
    envelope = {
        "format": FORMAT, "version": 1, "kdf": "pbkdf2-sha256", "iterations": ITERATIONS,
        "salt": base64.b64encode(salt).decode("ascii"), "data": token.decode("ascii"),
        "note": "ScriptGen connection setup - encrypted with a passphrase. Import it in Settings > Database.",
    }
    summary = {"connections": len(payload["connections"]), "ssh": "ssh" in payload, "ai": "ai" in payload, "github": "github" in payload}
    return json.dumps(envelope, indent=1), summary


def open_bundle(text: str, passphrase: str) -> dict:
    """Decrypts + validates. Raises ValueError with a message that is safe to show."""
    if not text or len(text) > MAX_FILE_CHARS:
        raise ValueError("That is not a ScriptGen connection setup file.")
    try:
        env = json.loads(text)
        assert env.get("format") == FORMAT and int(env.get("version", 0)) == 1
        iterations = int(env["iterations"])
        if not (100_000 <= iterations <= 2_000_000):
            raise ValueError
        salt = base64.b64decode(env["salt"])
        token = str(env["data"]).encode("ascii")
    except Exception:  # noqa: BLE001 - any malformed envelope
        raise ValueError("That is not a ScriptGen connection setup file.") from None
    try:
        raw = Fernet(_key(passphrase or "", salt, iterations)).decrypt(token)
        payload = json.loads(raw.decode("utf-8"))
    except (InvalidToken, ValueError):
        raise ValueError("Wrong passphrase, or the file is damaged.") from None
    return _validate(payload)


def _s(v, name: str, limit: int = 300) -> str:
    if v is None:
        return ""
    if not isinstance(v, str) or len(v) > limit:
        raise ValueError(f"The file has an invalid value for '{name}'.")
    return v


def _i(v, name: str, lo: int, hi: int, default: int) -> int:
    if v is None:
        return default
    if isinstance(v, bool) or not isinstance(v, int) or not (lo <= v <= hi):
        raise ValueError(f"The file has an invalid value for '{name}'.")
    return v


def _validate(p) -> dict:
    if not isinstance(p, dict) or not isinstance(p.get("connections"), dict):
        raise ValueError("The file has no connections in it.")
    if len(p["connections"]) > 50:
        raise ValueError("The file has too many connections.")
    conns = {}
    for key, c in p["connections"].items():
        if not isinstance(c, dict) or not isinstance(key, str) or not key or len(key) > 80:
            raise ValueError("The file has an invalid connection.")
        conns[key] = {
            "name": _s(c.get("name") or key, "name", 120), "server": _s(c.get("server"), "server", 255),
            "port": _i(c.get("port"), "port", 1, 65535, 1433), "database": _s(c.get("database"), "database", 128),
            "username": _s(c.get("username"), "username", 128), "password": _s(c.get("password"), "password", 400),
            "timeout_seconds": _i(c.get("timeout_seconds"), "timeout", 1, 3600, 30), "notes": _s(c.get("notes"), "notes", 500),
        }
    out = {"connections": conns, "active_connection": _s(p.get("active_connection"), "active", 80),
           "exported_utc": _s(p.get("exported_utc"), "exported_utc", 40), "exported_by": _s(p.get("exported_by"), "exported_by", 80)}
    s = p.get("ssh")
    if s is not None:
        if not isinstance(s, dict):
            raise ValueError("The file has an invalid SSH section.")
        out["ssh"] = {
            "enabled": bool(s.get("enabled")), "auto_start": bool(s.get("auto_start", True)),
            "ssh_host": _s(s.get("ssh_host"), "ssh_host", 255), "ssh_port": _i(s.get("ssh_port"), "ssh_port", 1, 65535, 22),
            "ssh_user": _s(s.get("ssh_user"), "ssh_user", 128), "auth": "key" if s.get("auth") == "key" else "password",
            "password": _s(s.get("password"), "ssh password", 400), "key_path": _s(s.get("key_path"), "key_path", 400),
            "key_passphrase": _s(s.get("key_passphrase"), "key passphrase", 400),
            "remote_host": _s(s.get("remote_host"), "remote_host", 255), "remote_port": _i(s.get("remote_port"), "remote_port", 1, 65535, 1433),
            "local_port": _i(s.get("local_port"), "local_port", 1, 65535, 1433),
            "keepalive_seconds": _i(s.get("keepalive_seconds"), "keepalive", 5, 600, 30),
        }
    a = p.get("ai")
    if isinstance(a, dict) and a.get("api_key"):
        out["ai"] = {"api_key": _s(a.get("api_key"), "api key", 400), "model": _s(a.get("model"), "model", 80)}
    if p.get("github"):
        out["github"] = _s(p.get("github"), "GitHub token", 255)
    return out


def preview(payload: dict) -> dict:
    """Secret-free description of a decrypted bundle, for the confirmation step."""
    return {
        "exported_utc": payload.get("exported_utc", ""), "exported_by": payload.get("exported_by", ""),
        "connections": [{"key": k, "name": c["name"], "server": c["server"], "port": c["port"],
                         "database": c["database"], "username": c["username"], "has_password": bool(c["password"])}
                        for k, c in payload["connections"].items()],
        "ssh": ({"host": payload["ssh"]["ssh_host"], "user": payload["ssh"]["ssh_user"], "auth": payload["ssh"]["auth"],
                 "local_port": payload["ssh"]["local_port"]} if "ssh" in payload else None),
        "ai": "ai" in payload,
        "github": "github" in payload,
    }


def apply_bundle(cfg: AppConfig, payload: dict, include_ssh: bool = True, include_ai: bool = False,
                 make_active: bool = True) -> dict:
    """Merges the bundle into `cfg` (same key = overwritten; others untouched). Caller saves the config."""
    added = updated = 0
    for key, c in payload["connections"].items():
        existing = key in cfg.connections
        conn = cfg.connections.get(key) or ConnectionConfig()
        conn.name, conn.server, conn.port, conn.database = c["name"], c["server"], c["port"], c["database"]
        conn.username, conn.timeout_seconds, conn.notes = c["username"], c["timeout_seconds"], c["notes"]
        conn.set_password(c["password"])
        cfg.connections[key] = conn
        updated += existing
        added += not existing
    if make_active and payload.get("active_connection") in cfg.connections:
        cfg.active_connection = payload["active_connection"]
    ssh_done = False
    if include_ssh and "ssh" in payload:
        s = payload["ssh"]
        new = SshConfig(enabled=s["enabled"], auto_start=s["auto_start"], ssh_host=s["ssh_host"], ssh_port=s["ssh_port"],
                        ssh_user=s["ssh_user"], auth=s["auth"], key_path=s["key_path"], remote_host=s["remote_host"],
                        remote_port=s["remote_port"], local_port=s["local_port"], keepalive_seconds=s["keepalive_seconds"])
        new.set_password(s["password"])
        new.set_key_passphrase(s["key_passphrase"])
        cfg.ssh = new
        ssh_done = True
    ai_done = False
    if include_ai and "ai" in payload:
        cfg.ai.set_api_key(payload["ai"]["api_key"])
        if payload["ai"].get("model"):
            cfg.ai.model = payload["ai"]["model"]
        ai_done = True
    return {"added": added, "updated": updated, "ssh": ssh_done, "ai": ai_done}
