"""
Release text in two sections (RJ 2026-12-10).

RJ: "i dont like the description of the scriptgen, i want it to have 2 sections, the main cool description and credits
of the app, then the updates added for the revision" - for both the GitHub README page and the GitHub Release text.

  Section 1 - About + credits: one shared text, docs/release_about.md (edit the wording there only).
  Section 2 - "What's new in vX.Y.Z": the release notes typed / suggested in Settings > Updates > Publish.

Used by:
  - web/app_publish.py: the release body = compose_body(); README.md's two marked blocks are refreshed by
    update_readme() right before the release commit, so the README always shows the latest release.
  - web/app_updates.py: whats_new_only() strips Section 1 off a release body, so the team's Updates panel and the
    "What's new" popup show only the changes (bodies without the marker - releases before this - pass through as is).
  - web/app_publish.py also upgrades OLDER releases on the next publish (RJ 2026-12-10: "i will publish and should
    update first and 2nd version"): upgrade_body() turns a pre-format body into the two-section text, keeping its
    notes as the What's new part; a body that already has the marker is left alone (so it happens once per release).
  - tools/make_release.ps1: `python -m web.release_text --version X --notes-file F --body-out B --write-readme`.
Pure text in / text out plus two file reads/writes; no git, no network.
"""
from __future__ import annotations

import argparse
import datetime as _dt
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ABOUT_FILE = ROOT / "docs" / "release_about.md"
README_FILE = ROOT / "README.md"
REPO = "annachi09/ScriptGen"

WHATS_NEW_MARK = "<!-- sg:whats-new -->"          # in a release body: everything after it is Section 2
ABOUT_START, ABOUT_END = "<!-- sg:about:start -->", "<!-- sg:about:end -->"
NEW_START, NEW_END = "<!-- sg:whats-new:start -->", "<!-- sg:whats-new:end -->"

_FALLBACK_ABOUT = "## 🛠️ ScriptGen\n\nCrafted by **RJ**."


def read_about() -> str:
    """Section 1 text (docs/release_about.md), without its leading HTML comment block."""
    try:
        text = ABOUT_FILE.read_text(encoding="utf-8")
    except OSError:
        return _FALLBACK_ABOUT
    text = re.sub(r"^\s*<!--.*?-->\s*", "", text, count=1, flags=re.S)   # the editing note at the top of the file
    return text.strip() or _FALLBACK_ABOUT


def whats_new_block(version: str, notes: str, date: _dt.date | None = None) -> str:
    """Section 2: heading + the notes (or a one-line placeholder)."""
    version = re.sub(r"^[vV]", "", (version or "").strip())
    day = (date or _dt.date.today()).isoformat()
    body = (notes or "").strip() or "- Maintenance release."
    return f"## 🆕 What's new in v{version} · {day}\n\n{body}"


def compose_body(version: str, notes: str, date: _dt.date | None = None) -> str:
    """The full GitHub Release text: Section 1, a rule, the marker, Section 2."""
    return f"{read_about()}\n\n---\n\n{WHATS_NEW_MARK}\n{whats_new_block(version, notes, date)}\n"


def upgrade_body(body: str, tag: str, date: _dt.date | None = None) -> str | None:
    """A release body written before the two-section format, rewritten in it (its notes become Section 2).
    None when the body already has the marker (nothing to do)."""
    body = (body or "").strip()
    if WHATS_NEW_MARK in body:
        return None
    version = re.sub(r"^[vV]", "", (tag or "").strip())
    if re.fullmatch(r"(ScriptGen\s+)?v?" + re.escape(version), body, flags=re.I):
        body = ""   # the old default body was just the title ("ScriptGen v1.0.0")
    if not body and version == "1.0.0":
        body = "- First release of ScriptGen for the team."
    return compose_body(version, body, date)


def whats_new_only(body: str) -> str:
    """Section 2 of a release body (for the in-app Updates panel / What's new popup). No marker -> body unchanged."""
    if not body or WHATS_NEW_MARK not in body:
        return body or ""
    return body.split(WHATS_NEW_MARK, 1)[1].strip()


def _replace_block(text: str, start: str, end: str, inner: str) -> str:
    pat = re.compile(re.escape(start) + r".*?" + re.escape(end), re.S)
    if not pat.search(text):
        raise ValueError(f"README.md has no {start} ... {end} block")
    return pat.sub(lambda _m: f"{start}\n{inner}\n{end}", text, count=1)


def render_readme(readme: str, version: str, notes: str, date: _dt.date | None = None) -> str:
    """README text with both marked blocks refreshed (About from the shared file, What's new for this version)."""
    out = _replace_block(readme, ABOUT_START, ABOUT_END, read_about())
    new = (f"{whats_new_block(version, notes, date)}\n\n"
           f"<sub>Every version: [Releases](https://github.com/{REPO}/releases)</sub>")
    return _replace_block(out, NEW_START, NEW_END, new)


def update_readme(version: str, notes: str, date: _dt.date | None = None) -> bool:
    """Rewrite README.md's two blocks in place. Returns False (and leaves the file alone) when the markers are missing."""
    try:
        text = README_FILE.read_text(encoding="utf-8")
        new = render_readme(text, version, notes, date)
    except (OSError, ValueError):
        return False
    if new != text:
        README_FILE.write_text(new, encoding="utf-8", newline="\n")
    return True


def _cli() -> int:
    ap = argparse.ArgumentParser(description="ScriptGen two-section release text")
    ap.add_argument("--version", required=True)
    ap.add_argument("--notes-file", help="UTF-8 file with the release notes (Section 2)")
    ap.add_argument("--notes", default="", help="notes as a string (when no --notes-file)")
    ap.add_argument("--body-out", help="write the full release body to this file")
    ap.add_argument("--write-readme", action="store_true", help="refresh README.md's About / What's new blocks")
    a = ap.parse_args()
    notes = Path(a.notes_file).read_text(encoding="utf-8") if a.notes_file else a.notes
    body = compose_body(a.version, notes)
    if a.body_out:
        Path(a.body_out).write_text(body, encoding="utf-8")
    else:
        print(body)
    if a.write_readme and not update_readme(a.version, notes):
        print("README.md not updated (markers missing)")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(_cli())
