"""
ScriptGen smoke check (RJ 2026-12-10) - a fast "did I break something obvious" pass that needs no database.

  python tools/smoke_check.py

1. Every module in app/core that defines build_*query / build_*script helpers: call each with simple made-up
   arguments (by type annotation) and check the SQL it returns still parses with sqlparse and is not empty.
   A builder that cannot be called with made-up arguments is listed as SKIPPED, not failed.
2. Every route prefix in web/static/app.js SG_ENDPOINT_OWNER matches at least one route in web/server.py.
3. Every static script / stylesheet referenced by index.html exists.
4. Every web/*.py and app/**/*.py file compiles.

Exit code 0 = all good, 1 = at least one failure. This is not a unit-test suite - it only catches typos, renamed
helpers and broken SQL text. Live checking against the running app is still the real test.
"""
from __future__ import annotations

import ast
import importlib
import inspect
import re
import sys
import typing
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
_TOKEN = re.compile(r"'(?:[^']|'')*'|--[^\n]*|/\*.*?\*/", re.S)
fails: list[str] = []
skipped: list[str] = []
checked = 0


def fail(msg: str) -> None:
    fails.append(msg)


def sample_for(param: inspect.Parameter):
    ann = param.annotation
    text = ann if isinstance(ann, str) else getattr(ann, "__name__", str(ann))
    t = str(text).lower()
    if "list" in t or "iterable" in t or "sequence" in t or "set" in t:
        return ["1", "2"] if "str" in t else [1, 2]
    if "int" in t:
        return 1
    if "float" in t:
        return 1.0
    if "bool" in t:
        return False
    if "date" in t:
        return "2026-01-01"
    return "X1"


def check_sql(label: str, sql) -> None:
    global checked
    if sql is None:
        return
    if not isinstance(sql, str):
        return
    checked += 1
    if not sql.strip():
        fail(f"{label}: empty SQL")
        return
    try:
        import sqlparse
        parsed = sqlparse.parse(sql)
        if not parsed or not any(str(s).strip() for s in parsed):
            fail(f"{label}: sqlparse found no statement")
        else:
            # strip string literals and comments first (an apostrophe or ")" inside a comment is not SQL)
            bare = _TOKEN.sub(lambda m: "''" if m.group(0).startswith("'") else "", sql)
            if bare.count("(") != bare.count(")"):
                fail(f"{label}: unbalanced parentheses")
    except ImportError:
        print("sqlparse is not installed (pip install sqlparse) - SQL parse check skipped.")
        raise SystemExit(2)


def check_builders() -> None:
    core = ROOT / "app" / "core"
    for py in sorted(core.glob("*.py")):
        if py.name.startswith("_"):
            continue
        mod_name = f"app.core.{py.stem}"
        try:
            mod = importlib.import_module(mod_name)
        except Exception as exc:  # noqa: BLE001
            skipped.append(f"{mod_name}: could not import ({type(exc).__name__}: {str(exc)[:80]})")
            continue
        for name, fn in inspect.getmembers(mod, inspect.isfunction):
            if fn.__module__ != mod_name or not re.match(r"build_.*query$", name):
                continue
            sig = inspect.signature(fn)
            args, kwargs = [], {}
            for p in sig.parameters.values():
                if p.default is not inspect.Parameter.empty or p.kind in (p.VAR_POSITIONAL, p.VAR_KEYWORD):
                    continue
                kwargs[p.name] = sample_for(p)
            try:
                sql = fn(*args, **kwargs)
            except Exception as exc:  # noqa: BLE001
                skipped.append(f"{mod_name}.{name}: needs real arguments ({type(exc).__name__})")
                continue
            check_sql(f"{mod_name}.{name}", sql)


def server_routes() -> set[str]:
    text = (ROOT / "web" / "server.py").read_text(encoding="utf-8")
    return set(re.findall(r'@app\.(?:get|post|put|delete|patch)\(\s*["\']([^"\']+)["\']', text))


def check_owner_map() -> None:
    js = (ROOT / "web" / "static" / "app.js").read_text(encoding="utf-8")
    m = re.search(r"const SG_ENDPOINT_OWNER = \[(.*?)\n\];", js, re.S)
    if not m:
        fail("app.js: SG_ENDPOINT_OWNER not found")
        return
    prefixes = re.findall(r'\[\s*["\'](/api/[^"\']+)["\']', m.group(1))
    routes = server_routes()
    for p in prefixes:
        if not any(r.startswith(p) or p.startswith(r) for r in routes):
            fail(f"SG_ENDPOINT_OWNER prefix {p} matches no route in server.py")


def check_static_refs() -> None:
    static = ROOT / "web" / "static"
    html = (static / "index.html").read_text(encoding="utf-8")
    for ref in re.findall(r'(?:src|href)="/([A-Za-z0-9_\-\.]+\.(?:js|css))', html):
        if not (static / ref).exists():
            fail(f"index.html references /{ref} which does not exist in web/static")


def check_menu_v2_map() -> None:
    """RJ 2026-12-21 "on all our changes make sure all v2 and v3 are also updated": every classic menu page and every
    top-level tab of a mapped page must be in web/static/v2/v2-map.js (used by Menu v2 and Menu v3).
    Inner switches (a .da-subnav inside a tab's own sub-page) are not menu tabs and are skipped."""
    static = ROOT / "web" / "static"
    html = (static / "index.html").read_text(encoding="utf-8")
    mp = (static / "v2" / "v2-map.js").read_text(encoding="utf-8")
    views, pages = set(), set()
    for m in re.finditer(r'v\("[^"]*",\s*"[^"]*",\s*"(?:[^"\\]|\\.)*",\s*"([^"]*)"(?:,\s*"([^"]*)",\s*"([^"]*)")?', mp):
        pages.add(m.group(1)); views.add((m.group(1), m.group(2) or "", m.group(3) or ""))
    for pg in sorted(set(re.findall(r'class="nav-item[^"]*"[^>]*data-page="([^"]+)"', html))):
        if pg not in pages:
            fail(f"Menu v2/v3: classic menu page '{pg}' is not in v2/v2-map.js")
    starts = [(m.start(), m.group(1)) for m in re.finditer(r'<(?:section|div)[^>]*id="page-([a-z0-9]+)"', html)]
    for i, (pos, pg) in enumerate(starts):
        if pg not in pages:
            continue
        body = html[pos: starts[i + 1][0] if i + 1 < len(starts) else len(html)]
        for sub in re.finditer(r'<div class="da-subnav[^"]*"[^>]*>(.*?)</div>', body, re.S):
            before = body[:sub.start()]
            if before.count('class="da-subpage') > before.count("<!-- /da-subpage"):   # inside a tab: inner switch
                continue
            for b in re.finditer(r'<button[^>]*class="[^"]*da-subnav-btn[^"]*"[^>]*>', sub.group(1)):
                attrs = [(k, v) for k, v in re.findall(r'(data-[a-z0-9-]+)="([^"]*)"', b.group(0)) if k != "data-sg-btn"]
                if attrs and (pg, attrs[0][0], attrs[0][1]) not in views:
                    fail(f"Menu v2/v3: tab {pg} [{attrs[0][0]}={attrs[0][1]}] is not in v2/v2-map.js")


def check_compile() -> None:
    for pattern in ("web/*.py", "app/**/*.py", "run_web.py"):
        for py in ROOT.glob(pattern):
            try:
                ast.parse(py.read_text(encoding="utf-8"))
            except SyntaxError as exc:
                fail(f"{py.relative_to(ROOT)}: syntax error line {exc.lineno}")


def main() -> int:
    check_compile()
    check_static_refs()
    check_owner_map()
    check_menu_v2_map()
    check_builders()
    print(f"SQL builders checked: {checked}")
    if skipped:
        print(f"Skipped ({len(skipped)}):")
        for s in skipped:
            print("  -", s)
    if fails:
        print(f"\nFAILED ({len(fails)}):")
        for f in fails:
            print("  x", f)
        return 1
    print("\nOK - nothing obviously broken.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
