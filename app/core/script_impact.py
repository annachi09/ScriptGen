"""
Script impact (RJ 2026-12-06): "on all the generated script, i want to know how many rows are expected to be updated
and inserted".

Any generated script (every page's `pre.script-output`) is split into statements and, for each data change, the rows
it would touch are counted LIVE, as the DB is right now (before the script runs):
  UPDATE t SET ... WHERE w;                -> SELECT COUNT_BIG(*) FROM t WHERE w
  UPDATE a SET ... FROM t a JOIN ... WHERE w -> SELECT COUNT_BIG(*) FROM t a JOIN ... WHERE w
  DELETE [FROM] t WHERE w;                 -> SELECT COUNT_BIG(*) FROM t WHERE w
  INSERT INTO t (...) VALUES (..), (..);   -> number of VALUES rows (no query)
  INSERT INTO t (...) SELECT ...;          -> SELECT COUNT_BIG(*) FROM (SELECT ...) q
A statement that uses an @variable (older DECLARE scripts) or can't be parsed is reported as "not checked".
Statements run one after another, so a later UPDATE whose WHERE depends on an earlier one can show 0 here and still
work - the page says so. Only SELECTs are sent to the DB (read only). Pure logic here; web/server.py runs it.
"""
from __future__ import annotations

import re

# RJ 2026-12-06 "make it fast": the cost is the round trip (a new tunnel connection was ~0.8 s per query), not the
# counting - the route now uses ONE connection for the whole check, bigger chunks, and splits a failing chunk in half
# instead of retrying every statement one by one.
MAX_CHECKED = 5000          # statements counted live per script
CHUNK = 400                 # count sub-queries per round trip

_KW = re.compile(r"[A-Za-z_]+")


def _strip_comments(sql: str) -> str:
    """Drop -- and /* */ comments outside string literals."""
    out, i, n = [], 0, len(sql)
    while i < n:
        c = sql[i]
        if c == "'":
            j = i + 1
            while j < n:
                if sql[j] == "'" and j + 1 < n and sql[j + 1] == "'":
                    j += 2
                    continue
                if sql[j] == "'":
                    break
                j += 1
            out.append(sql[i:j + 1]); i = j + 1
        elif sql.startswith("--", i):
            j = sql.find("\n", i)
            i = n if j == -1 else j
        elif sql.startswith("/*", i):
            j = sql.find("*/", i + 2)
            i = n if j == -1 else j + 2
        else:
            out.append(c); i += 1
    return "".join(out)


def _scan(sql: str):
    """Yield (index, char, depth) for characters outside string literals."""
    depth, i, n = 0, 0, len(sql)
    while i < n:
        c = sql[i]
        if c == "'":
            j = i + 1
            while j < n:
                if sql[j] == "'" and j + 1 < n and sql[j + 1] == "'":
                    j += 2
                    continue
                if sql[j] == "'":
                    break
                j += 1
            i = j + 1
            continue
        if c == "(":
            depth += 1
        elif c == ")":
            depth -= 1
        yield i, c, depth
        i += 1


def split_statements(sql: str) -> list[str]:
    sql = _strip_comments(sql or "")
    parts, start = [], 0
    for i, c, depth in _scan(sql):
        if c == ";" and depth == 0:
            parts.append(sql[start:i]); start = i + 1
    parts.append(sql[start:])
    out = []
    for p in parts:
        p = p.strip()
        if p and not re.fullmatch(r"(?i)go", p):
            out.append(p)
    return out


def _top_keywords(sql: str) -> list[tuple[int, str]]:
    """(position, UPPER keyword) of words at paren depth 0, outside strings."""
    res, word_start = [], None
    for i, c, depth in _scan(sql + " "):
        if c.isalnum() or c in "_@#$":
            if word_start is None:
                word_start = (i, depth)
        else:
            if word_start is not None:
                s, d = word_start
                if d == 0:
                    res.append((s, sql[s:i].upper()))
                word_start = None
    return res


def _first(kws, word, after=-1):
    for pos, w in kws:
        if w == word and pos > after:
            return pos
    return -1


def _count_values_rows(values_part: str) -> int:
    """Number of top-level (...) tuples after VALUES."""
    n = 0
    for _, c, depth in _scan(values_part):
        if c == "(" and depth == 1:
            n += 1
    return n


def analyze(stmt: str) -> dict:
    """{kind, table, rows (int|None), count_sql (str|None), note}."""
    s = stmt.strip()
    kws = _top_keywords(s)
    head = kws[0][1] if kws else ""
    item = {"kind": head.lower() or "other", "table": "", "rows": None, "count_sql": None, "note": "", "text": s[:300]}
    if head not in ("UPDATE", "INSERT", "DELETE", "MERGE"):
        item["kind"] = "other"
        return item
    if "@" in s:
        uses_var = re.search(r"@[A-Za-z_]", s) is not None
    else:
        uses_var = False
    if head == "INSERT":
        m = re.match(r"(?is)INSERT\s+(?:INTO\s+)?([^\s(]+)", s)
        item["table"] = m.group(1) if m else ""
        v = _first(kws, "VALUES")
        sel = _first(kws, "SELECT")
        if v != -1 and (sel == -1 or v < sel):
            item["rows"] = _count_values_rows(s[v + len("VALUES"):])
            return item
        if sel != -1:
            if uses_var:
                item["note"] = "uses a variable - not checked"
                return item
            item["count_sql"] = f"SELECT COUNT_BIG(*) FROM ({s[sel:]}) q"
            return item
        item["note"] = "not understood - not checked"
        return item
    if head == "MERGE":
        item["note"] = "MERGE - not checked"
        return item
    if uses_var:
        m = re.match(r"(?is)(?:UPDATE|DELETE\s+(?:FROM\s+)?)\s*([^\s(]+)", s)
        item["table"] = m.group(1) if m else ""
        item["note"] = "uses a variable - not checked"
        return item
    where = _first(kws, "WHERE")
    if head == "UPDATE":
        m = re.match(r"(?is)UPDATE\s+(?:TOP\s*\([^)]*\)\s*)?([^\s(]+)", s)
        target = m.group(1) if m else ""
        item["table"] = target
        set_pos = _first(kws, "SET")
        frm = _first(kws, "FROM", set_pos)
        if set_pos == -1:
            item["note"] = "not understood - not checked"
            return item
        if frm != -1 and (where == -1 or frm < where):
            src = s[frm + 4:where if where != -1 else len(s)].strip()
            cond = s[where + 5:].strip() if where != -1 else ""
            item["count_sql"] = f"SELECT COUNT_BIG(*) FROM {src}" + (f" WHERE {cond}" if cond else "")
        else:
            cond = s[where + 5:].strip() if where != -1 else ""
            item["count_sql"] = f"SELECT COUNT_BIG(*) FROM {target} WITH (NOLOCK)" + (f" WHERE {cond}" if cond else "")
            if not cond:
                item["note"] = "no WHERE - whole table"
        return item
    # DELETE: "DELETE [FROM] t WHERE w" or "DELETE a FROM t a JOIN ... WHERE w"
    m = re.match(r"(?is)DELETE\s+(FROM\s+)?([^\s(]+)", s)
    target = m.group(2) if m else ""
    item["table"] = target
    froms = [pos for pos, w in kws if w == "FROM"]
    src_from = froms[1] if (m and m.group(1) and len(froms) > 1) else (froms[0] if (m and not m.group(1) and froms) else -1)
    cond = s[where + 5:].strip() if where != -1 else ""
    if src_from != -1 and (where == -1 or src_from < where):
        src = s[src_from + 4:where if where != -1 else len(s)].strip()
        item["count_sql"] = f"SELECT COUNT_BIG(*) FROM {src}" + (f" WHERE {cond}" if cond else "")
    else:
        item["count_sql"] = f"SELECT COUNT_BIG(*) FROM {target} WITH (NOLOCK)" + (f" WHERE {cond}" if cond else "")
    if not cond:
        item["note"] = "no WHERE - whole table"
    return item


def analyze_script(sql: str) -> list[dict]:
    items = []
    for i, st in enumerate(split_statements(sql)):
        it = analyze(st)
        it["i"] = i
        items.append(it)
    return items


def count_batches(items: list[dict]) -> list[tuple[list[int], str]]:
    """[(statement indexes, one SELECT returning I, N per statement)] in chunks."""
    todo = [it for it in items if it.get("count_sql")][:MAX_CHECKED]
    return [([it["i"] for it in todo[k:k + CHUNK]], batch_sql(todo[k:k + CHUNK])) for k in range(0, len(todo), CHUNK)]


def batch_sql(part: list[dict]) -> str:
    """One SELECT returning (I, N) for every item of `part`."""
    return "SET NOCOUNT ON;\n" + "\nUNION ALL\n".join(
        f"SELECT {it['i']} AS I, ({it['count_sql']}) AS N" for it in part) + ";"


def single_count_sql(item: dict) -> str:
    return f"SELECT {item['i']} AS I, ({item['count_sql']}) AS N;"


def summarize(items: list[dict]) -> dict:
    tot = {"update": {"statements": 0, "rows": 0}, "insert": {"statements": 0, "rows": 0}, "delete": {"statements": 0, "rows": 0}}
    unchecked = zero = 0
    for it in items:
        k = it["kind"]
        if k not in tot:
            continue
        tot[k]["statements"] += 1
        if isinstance(it.get("rows"), int):
            tot[k]["rows"] += it["rows"]
            if it["rows"] == 0:
                zero += 1
        else:
            unchecked += 1
    return {"totals": tot, "unchecked": unchecked, "zero_rows": zero,
            "statements": sum(v["statements"] for v in tot.values())}
