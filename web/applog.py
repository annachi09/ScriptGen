"""
Rotating log file (RJ 2026-12-10, improvement #6): data/scriptgen.log, 1 MB x 3 files.

Why: a teammate's copy that "silently didn't work" had nothing to look at. Now unhandled errors, failed
logins / throttle locks, publish / update steps and the formerly-silent `except` blocks all land in one
file, and Settings > Diagnostics bundles its tail (secrets scrubbed) so it can be sent in one go.

Never logs request bodies, passwords, tokens or SQL parameters - only event text the code writes itself.
"""
from __future__ import annotations

import logging
import logging.handlers
import re

from app.utils.paths import get_log_path

_NAME = "scriptgen"
_ready = False

# Anything that looks like a credential gets masked before it can reach the file or a diagnostics bundle.
_SECRET = re.compile(
    r"(?i)(password|passwd|pwd|secret|token|api[_-]?key|authorization|code)(\s*[=:]\s*|\"\s*:\s*\")([^\s,;\"'&]+)"
)


def scrub(text: str) -> str:
    return _SECRET.sub(lambda m: f"{m.group(1)}{m.group(2)}***", text or "")


class _ScrubFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        try:
            record.msg = scrub(record.getMessage())
            record.args = ()
        except Exception:  # noqa: BLE001 - logging must never break the app
            pass
        return True


def setup() -> logging.Logger:
    global _ready
    log = logging.getLogger(_NAME)
    if _ready:
        return log
    _ready = True
    log.setLevel(logging.INFO)
    try:
        path = get_log_path()
        path.parent.mkdir(parents=True, exist_ok=True)
        handler = logging.handlers.RotatingFileHandler(path, maxBytes=1_000_000, backupCount=3, encoding="utf-8")
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)-7s %(name)s: %(message)s"))
        handler.addFilter(_ScrubFilter())
        log.addHandler(handler)
        # uvicorn's own error/warning output goes to the same file
        for other in ("uvicorn.error",):
            lg = logging.getLogger(other)
            if handler not in lg.handlers:
                lg.addHandler(handler)
    except OSError:
        pass   # read-only folder etc. - the app still runs, just without a file log
    return log


def get(name: str = "") -> logging.Logger:
    setup()
    return logging.getLogger(f"{_NAME}.{name}" if name else _NAME)


def tail(lines: int = 200) -> str:
    """Last `lines` lines of the current log file, scrubbed. Empty string if there is none."""
    try:
        text = get_log_path().read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    return scrub("\n".join(text.splitlines()[-max(1, lines):]))
