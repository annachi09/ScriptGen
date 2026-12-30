"""
Bill Issuance Validator, Case 1.5 - "Previous period held, other service billed next period" (RJ, 2026-12-28).

RJ: "add case 1.5 tab, here we check that there is a service in either waiting for other service or invoicing which has been
held by the tmp status of the notice tmp on a billing period, but also has a bill already generated for the other service on
the next billing period, here we need to release both bills in the previous billing period together ... for the one in status
invoicing but held by the notice tmp status, the update is the same, but the one which is in waiting for other service, change
status to invoicing and insert a record in notice_tmp to allow generation of invoice, take a look at this 1103113674, so
November cannot be issued because October other service is still pending to be issued. most combinations will be like this, or
both service is in invoicing, or both is in waiting for other service, but other service is already billed on the next billing
period".

1103113674 live: contracts started 28-Sep. October has Electricity (ESTFAC0015) and Rate (ESTFAC0012, notice 5000NOTEMP); the
first Water and Sanitary bills run 28-Sep..30-Oct and carry the NOVEMBER period, so October never gets a Water / Sanitary bill
and waits for ever.

RJ 2026-12-28 22:48: "the criteria is that there is a bill in a billing period which in status waiting for other service or
invoicing, and the other remaining service is already waiting for other service on the next billing period or up to +3 billing
period (same as we check case 1)". So the other service's next bill must be in P + 1 .. P + 3 and not issued yet: ESTFAC0015, or
ESTFAC0008 Generated (what 1103113674 has: the step just before 0015). A later bill already invoicing / issued does not count.

One row = one account + billing period P with:
  - HELD cycle bills in P: ESTFAC0015 (waiting), or ESTFAC0012 with a pending notice (5000 / 5002 / 5003 / 5004NOTEMP), and
  - at least one other live service with NO bill in P whose next bill is in P + 1 .. P + 3 and is waiting (ESTFAC0015) or generated (ESTFAC0008).
Checks (row listed, not pre-ticked, reason shown): a live service with no bill in P nor later; a service that still has an open
item to bill for P or before; a service whose next bill only starts after P (P itself was never billed); another bill of P
that is generated or in process outside this script.
Priority: Case 5 > 1 > 1.5 > 2 > 3 > 4 (an account belongs to the first case that finds it).

Script (plain statements, guarded, no DECLARE):
  1. held invoicing bills: GCCOM_NOTICE_TMP pending -> 1000NOTEMP (same update as Case 1);
  2. waiting bills: INSERT the GCCOM_NOTICE_TMP row (1000NOTEMP) exactly as the statement batch (INCMSSGD10) writes it - only when
     the bill has none; id from OUC_ADMIN.SEC_GCCOM_NOTICETMP1 (the DB synonym's target);
  3. waiting bills: GCCOM_BILL ESTFAC0015 -> ESTFAC0012, only when the row of step 2 is there.
Pure logic: SQL text + shaping; the caller runs it.
"""
from __future__ import annotations

from . import bill_issuance_validator as biv
from .sql_format import format_sql_literal

BILL = f"{biv.BILL_SCHEMA}.{biv.BILL_TABLE}"
NOTICE = f"{biv.NOTICE_SCHEMA}.{biv.NOTICE_TABLE}"
WAITING, INVOICING, CANCELLED = biv.BILL_STATUS_WAITING_OTHER_SERVICES, biv.BILL_STATUS_ISSUING, "ESTFAC0007"
RELEASED = biv.NOTICE_STATUS_RELEASE
LIVE = "('ESTSC00002', 'ESTSC00003', 'ESTSC00007')"             # active, pending termination, suspended
OPEN_ITB = "('STTOBILL00', 'STTOBILL01', 'STTOBILL05', 'STTOBILL08', 'STTOBILL09')"
NOTICE_SEQUENCE = "OUC_ADMIN.SEC_GCCOM_NOTICETMP1"
NOTICE_MODE = "DISPMO0001"                                      # every live row has this COD_MODE
SERVICE_NAMES = {1: "Electricity", 19: "Water", 176: "Rate", 190: "Sanitary"}
DEFAULT_PROGRAM, DEFAULT_USER = biv.RELEASE_SCRIPT_DEFAULT_PROGRAM, biv.RELEASE_SCRIPT_DEFAULT_USER
CHUNK = 500
MAX_AHEAD = 3
NEXT_STATUSES = (WAITING, "ESTFAC0008")
NEXT_IN = "(" + ", ".join(f"'{s}'" for s in NEXT_STATUSES) + ")"


def _base() -> str:
    """#h held bills, #g account + period with a bill in the next period, #s live services with no bill in that period + their
    next bill, #k = the rows of the case."""
    ok = f"b.BILL_TYPE = '{biv.BILL_TYPE_CYCLE}' AND b.BILLING_STATUS <> '{CANCELLED}'"
    return f"""SET NOCOUNT ON;
IF OBJECT_ID('tempdb..#h') IS NOT NULL DROP TABLE #h;
IF OBJECT_ID('tempdb..#g') IS NOT NULL DROP TABLE #g;
IF OBJECT_ID('tempdb..#s') IS NOT NULL DROP TABLE #s;
IF OBJECT_ID('tempdb..#k') IS NOT NULL DROP TABLE #k;
-- held bills: waiting for other services, or invoicing with a pending notice
SELECT b.ID_BILL, b.ID_PAYMENT_FORM AS PF, b.ID_BILLING_PERIOD AS P, b.ID_OFFERED_SERVICE AS OS, b.BILLING_STATUS AS ST,
       nt.COD_STATUS AS NS, b.BILLING_DATE AS BD, b.TOTAL_AMOUNT AS AMT
INTO #h
FROM {BILL} b WITH (NOLOCK)
LEFT JOIN {NOTICE} nt WITH (NOLOCK) ON nt.ID_BILL = b.ID_BILL
WHERE b.BILL_TYPE = '{biv.BILL_TYPE_CYCLE}'
  AND (b.BILLING_STATUS = '{WAITING}' OR (b.BILLING_STATUS = '{INVOICING}' AND nt.COD_STATUS IN {biv.PENDING_NOTICE_IN}));
CREATE CLUSTERED INDEX cx ON #h (PF, P);
-- account + period with a waiting / generated bill in the next {MAX_AHEAD} periods
SELECT h.PF, h.P, MAX(h.BD) AS BD INTO #g FROM #h h
WHERE EXISTS (SELECT 1 FROM {BILL} b WITH (NOLOCK) WHERE b.ID_PAYMENT_FORM = h.PF AND b.ID_BILLING_PERIOD BETWEEN h.P + 1 AND h.P + {MAX_AHEAD}
                AND b.BILL_TYPE = '{biv.BILL_TYPE_CYCLE}' AND b.BILLING_STATUS IN {NEXT_IN})
GROUP BY h.PF, h.P;
CREATE CLUSTERED INDEX cx ON #g (PF, P);
-- live services of the account with no bill in that period, and their next bill
SELECT g.PF, g.P, g.BD, cs.ID_CONTRACTED_SERVICE AS C, cs.ID_SECTOR_SUPPLY AS SS, cs.ID_OFFERED_SERVICE AS OS, cs.FROM_DATE AS FD,
       n.ID_BILL AS NB, n.ID_BILLING_PERIOD AS NP, n.BILLING_STATUS AS NST, n.LAST_BILLING_DATE AS NFROM, n.BILLING_DATE AS NTO
INTO #s
FROM #g g
JOIN GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK) ON cs.ID_PAYMENT_FORM = g.PF AND cs.STATUS IN {LIVE}
OUTER APPLY (SELECT TOP 1 b.ID_BILL, b.ID_BILLING_PERIOD, b.BILLING_STATUS, b.LAST_BILLING_DATE, b.BILLING_DATE
             FROM {BILL} b WITH (NOLOCK)
             WHERE b.ID_CONTRACTED_SERVICE = cs.ID_CONTRACTED_SERVICE AND b.ID_BILLING_PERIOD > g.P AND {ok}
             ORDER BY b.ID_BILLING_PERIOD, b.ID_BILL) n
WHERE NOT EXISTS (SELECT 1 FROM {BILL} b WITH (NOLOCK)
                  WHERE b.ID_CONTRACTED_SERVICE = cs.ID_CONTRACTED_SERVICE AND b.ID_BILLING_PERIOD = g.P AND {ok});
SELECT DISTINCT PF, P INTO #k FROM #s WHERE NP BETWEEN P + 1 AND P + {MAX_AHEAD} AND NST IN {NEXT_IN};
CREATE CLUSTERED INDEX cx ON #k (PF, P);
"""


_DROP = "DROP TABLE #h; DROP TABLE #g; DROP TABLE #s; DROP TABLE #k;"


def build_account_ids_query() -> str:
    """Only the accounts, for the case priority (Cases 2, 3 and 4 leave them out)."""
    return f"{_base()}SELECT DISTINCT PF AS ID_PAYMENT_FORM FROM #k;\n{_DROP}"


def build_detect_query() -> str:
    return f"""{_base()}CREATE CLUSTERED INDEX cx ON #s (PF, P);
IF OBJECT_ID('tempdb..#o') IS NOT NULL DROP TABLE #o;
IF OBJECT_ID('tempdb..#a') IS NOT NULL DROP TABLE #a;
-- services without a bill in the period: next bill + open items to bill up to the period
SELECT x.PF, x.P, x.OS, ss.NISS, x.NB, x.NP, x.NST, x.NFROM, x.NTO, x.FD, x.BD, it.N AS ITB
INTO #o
FROM #k k
JOIN #s x ON x.PF = k.PF AND x.P = k.P
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = x.SS
OUTER APPLY (SELECT COUNT(*) AS N FROM GCCOM_BILLING_SERVICE bs WITH (NOLOCK)
             JOIN OUC_ADMIN.GCCOM_ITEMS_TO_BILL i WITH (NOLOCK) ON i.ID_BILLING_SERVICE = bs.ID_BILLING_SERVICE
             WHERE bs.ID_CONTRACTED_SERVICE = x.C AND i.ID_BILLING_PERIOD <= x.P AND i.STATUS IN {OPEN_ITB}) it;
-- the other cycle bills of the period
SELECT k.PF, k.P, b.ID_BILL, b.ID_OFFERED_SERVICE AS OS, b.BILLING_STATUS AS ST
INTO #a
FROM #k k
JOIN {BILL} b WITH (NOLOCK) ON b.ID_PAYMENT_FORM = k.PF AND b.ID_BILLING_PERIOD = k.P
WHERE b.BILL_TYPE = '{biv.BILL_TYPE_CYCLE}' AND b.BILLING_STATUS <> '{CANCELLED}';
SELECT pf.REFERENCE, k.PF AS ID_PAYMENT_FORM, k.P AS ID_BILLING_PERIOD, bp.PERIOD_NAME, re.FULL_NAME AS CUSTOMER, h.HELD, s.OTHERS, o.REST,
       (SELECT COUNT(DISTINCT x.P) FROM #h x WHERE x.PF = k.PF AND x.P < k.P) AS OLDER_PERIODS
FROM #k k
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = k.PF
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = k.P
LEFT JOIN (SELECT x.PF, x.P, STRING_AGG(CAST(CONCAT(x.ID_BILL, '~', x.OS, '~', x.ST, '~', x.NS, '~', x.AMT, '~', CONVERT(varchar(10), x.BD, 120)) AS varchar(max)), '|')
                  WITHIN GROUP (ORDER BY x.OS, x.ID_BILL) AS HELD
           FROM #k y JOIN #h x ON x.PF = y.PF AND x.P = y.P GROUP BY x.PF, x.P) h ON h.PF = k.PF AND h.P = k.P
LEFT JOIN (SELECT x.PF, x.P, STRING_AGG(CAST(CONCAT(x.OS, '~', x.NISS, '~', x.NB, '~', x.NP - x.P, '~', x.NST, '~', CONVERT(varchar(10), x.NFROM, 120), '~',
                  CONVERT(varchar(10), x.NTO, 120), '~', CASE WHEN x.FD > x.BD THEN 1 ELSE 0 END, '~', CASE WHEN x.NFROM > x.BD THEN 1 ELSE 0 END, '~',
                  x.ITB) AS varchar(max)), '|') WITHIN GROUP (ORDER BY x.OS) AS OTHERS
           FROM #o x GROUP BY x.PF, x.P) s ON s.PF = k.PF AND s.P = k.P
LEFT JOIN (SELECT x.PF, x.P, STRING_AGG(CAST(CONCAT(x.ID_BILL, '~', x.OS, '~', x.ST) AS varchar(max)), '|') AS REST
           FROM #a x WHERE NOT EXISTS (SELECT 1 FROM #h z WHERE z.PF = x.PF AND z.P = x.P AND z.ID_BILL = x.ID_BILL)
           GROUP BY x.PF, x.P) o ON o.PF = k.PF AND o.P = k.P
ORDER BY k.P, pf.REFERENCE;
DROP TABLE #o; DROP TABLE #a; {_DROP}"""


def _int(v) -> int:
    try:
        return int(float(str(v).replace(",", "")))
    except (TypeError, ValueError):
        return 0


def _svc(os_id) -> str:
    return SERVICE_NAMES.get(_int(os_id), f"Service {os_id}")


def _split(text, n: int) -> list[list[str]]:
    return [(p.split("~") + [""] * n)[:n] for p in str(text or "").split("|") if p]


def shape_rows(rows: list[dict]) -> list[dict]:
    """key, held / others / rest as lists, kind ("mixed" | "invoicing" | "waiting"), checks (reasons), ready."""
    for r in rows:
        r["key"] = f"{r.get('id_payment_form')}-{r.get('id_billing_period')}"
        r["held"] = [{"id_bill": b, "service": _svc(o), "status": s, "notice": n, "amount": a, "billing_date": d}
                     for b, o, s, n, a, d in _split(r.get("held"), 6)]
        others, checks = [], []
        for o, niss, nb, ahead, st, nfrom, nto, not_started, gap, itb in _split(r.get("others"), 10):
            svc = _svc(o)
            if _int(not_started) and not nb:
                continue                                    # contract starts after this period: nothing to wait for
            others.append({"service": svc, "niss": niss, "id_bill": nb, "ahead": _int(ahead), "status": st, "from": nfrom, "to": nto})
            if not nb:
                checks.append(f"{svc} has no bill in this period or later")
            elif _int(ahead) > MAX_AHEAD:
                checks.append(f"{svc} next bill is {_int(ahead)} periods later")
            elif _int(gap):
                checks.append(f"{svc} next bill only starts {nfrom}: this period was not billed")
            if _int(itb):
                checks.append(f"{svc} still has {_int(itb)} open item(s) to bill for this period or before")
        r["others"] = others
        r["rest"] = [{"id_bill": b, "service": _svc(o), "status": s} for b, o, s in _split(r.get("rest"), 3)]
        for b in r["rest"]:
            if b["status"] in ("ESTFAC0008", "ESTFAC0016", "ESTFAC0031", INVOICING):
                checks.append(f"{b['service']} bill {b['id_bill']} of this period is not issued yet and not held here")
        ahead = [o for o in others if o["status"] in NEXT_STATUSES and o["ahead"] <= MAX_AHEAD]
        r["next_status"] = "waiting" if any(o["status"] == WAITING for o in ahead) else "generated"
        r["next_ahead"] = min((o["ahead"] for o in ahead), default=0)
        waiting = sum(1 for b in r["held"] if b["status"] == WAITING)
        r["waiting"], r["invoicing"] = waiting, len(r["held"]) - waiting
        r["kind"] = "mixed" if waiting and r["invoicing"] else "waiting" if waiting else "invoicing"
        r["older_periods"] = _int(r.get("older_periods"))
        r["checks"], r["ready"] = checks, not checks
    return rows


def summarize(rows: list[dict]) -> dict:
    n = lambda f: sum(1 for r in rows if f(r))   # noqa: E731
    return {"count": len(rows), "account_count": len({r.get("id_payment_form") for r in rows}), "ready": n(lambda r: r["ready"]),
            "mixed": n(lambda r: r["kind"] == "mixed"), "invoicing": n(lambda r: r["kind"] == "invoicing"),
            "waiting": n(lambda r: r["kind"] == "waiting"), "check": n(lambda r: not r["ready"]), "next_waiting": n(lambda r: r["next_status"] == "waiting"),
            "next_generated": n(lambda r: r["next_status"] == "generated")}


def _chunks(items: list) -> list[list]:
    return [items[i:i + CHUNK] for i in range(0, len(items), CHUNK)]


def build_release_script(rows: list[dict], *, program: str = DEFAULT_PROGRAM, user: str = DEFAULT_USER,
                         clean: bool = False) -> tuple[str, str, dict]:
    """(script, rollback, counts). Both held kinds of every selected account + period, together."""
    if not rows:
        raise ValueError("Nothing selected to release.")
    usr, prog, rprog = format_sql_literal(user), format_sql_literal(program), format_sql_literal((program + " RB")[:100])
    stamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {prog}"
    rstamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {rprog}"
    notices: dict[str, list[int]] = {}
    waiting: list[int] = []
    for r in rows:
        for b in r["held"]:
            (waiting if b["status"] == WAITING else notices.setdefault(b["notice"], [])).append(_int(b["id_bill"]))
    out, rb = [], [f"-- ROLLBACK of Bill Issuance Case 1.5 release ({program}) - only what INCMSSGD15 has not picked up yet\n"]
    n_inv = sum(len(v) for v in notices.values())
    if not clean:
        out.append(f"-- Bill Issuance Case 1.5: {len(rows)} account period(s) - {n_inv} invoicing bill(s) held by the notice, {len(waiting)} waiting bill(s)")
        for r in rows:
            out.append(f"--   {r.get('reference')}  {r.get('period_name') or r.get('id_billing_period')}: "
                       + ", ".join(f"{b['service']} {b['id_bill']}" for b in r["held"]) + (f"  ** {'; '.join(r['checks'])} **" if r["checks"] else ""))
        out.append("")
    # rollback runs in the opposite order: waiting bills first
    for ids in _chunks(waiting):
        lst = ", ".join(map(str, ids))
        rb.append(f"UPDATE {BILL}\nSET BILLING_STATUS = '{WAITING}', {rstamp}\nWHERE ID_BILL IN ({lst})\n  AND BILLING_STATUS = '{INVOICING}' AND UPDATE_PROGRAM = {prog}\n"
                  f"  AND ID_BILL IN (SELECT n.ID_BILL FROM {NOTICE} n WHERE n.ID_BILL IN ({lst}) AND n.COD_STATUS = '{RELEASED}' AND n.UPDATE_PROGRAM = {prog});")
        rb.append(f"DELETE FROM {NOTICE}\nWHERE ID_BILL IN ({lst})\n  AND COD_STATUS = '{RELEASED}' AND UPDATE_PROGRAM = {prog}\n"
                  f"  AND ID_BILL IN (SELECT b.ID_BILL FROM {BILL} b WHERE b.ID_BILL IN ({lst}) AND b.BILLING_STATUS = '{WAITING}');\n")
    if notices and not clean:
        out.append("-- 1. Invoicing bills held by the notice: release the notice")
    for old, all_ids in notices.items():
        for ids in _chunks(all_ids):
            lst = ", ".join(map(str, ids))
            out.append(f"UPDATE {NOTICE}\nSET COD_STATUS = '{RELEASED}', {stamp}\nWHERE ID_BILL IN ({lst})\n  AND COD_STATUS = {format_sql_literal(old)}\n"
                       f"  AND ID_BILL IN (SELECT b.ID_BILL FROM {BILL} b WHERE b.ID_BILL IN ({lst}) AND b.BILLING_STATUS = '{INVOICING}');\n")
            rb.append(f"UPDATE {NOTICE}\nSET COD_STATUS = {format_sql_literal(old)}, {rstamp}\nWHERE ID_BILL IN ({lst})\n  AND COD_STATUS = '{RELEASED}' AND UPDATE_PROGRAM = {prog};\n")
    for ids in _chunks(waiting):
        lst = ", ".join(map(str, ids))
        if not clean:
            out.append("-- 2. Waiting bills: add the notice record, then move the bill to Invoicing (run both)")
        out.append(f"INSERT INTO {NOTICE}\n  (CREATE_DATE, UPDATE_DATE, UPDATE_USER, UPDATE_PROGRAM, OPTIMIST_LOCK, ID_NOTICE_TMP, ID_BILL, ID_PAYMENT_FORM, COD_STATUS,\n"
                   f"   COD_MODE, BILLING_TYPE, ID_CONTRACTED_SERVICE)\n"
                   f"SELECT GETDATE(), GETDATE(), {usr}, {prog}, 1, NEXT VALUE FOR {NOTICE_SEQUENCE}, b.ID_BILL, b.ID_PAYMENT_FORM, '{RELEASED}',\n"
                   f"   '{NOTICE_MODE}', b.BILLING_TYPE, b.ID_CONTRACTED_SERVICE\nFROM {BILL} b\nWHERE b.ID_BILL IN ({lst})\n  AND b.BILLING_STATUS = '{WAITING}'\n"
                   f"  AND NOT EXISTS (SELECT 1 FROM {NOTICE} n WHERE n.ID_BILL = b.ID_BILL);\n")
        out.append(f"UPDATE {BILL}\nSET BILLING_STATUS = '{INVOICING}', {stamp}\nWHERE ID_BILL IN ({lst})\n  AND BILLING_STATUS = '{WAITING}'\n"
                   f"  AND ID_BILL IN (SELECT n.ID_BILL FROM {NOTICE} n WHERE n.ID_BILL IN ({lst}) AND n.COD_STATUS = '{RELEASED}');\n")
    return "\n".join(out), "\n".join(rb), {"periods": len(rows), "accounts": len({r.get("id_payment_form") for r in rows}),
                                           "invoicing_bills": n_inv, "waiting_bills": len(waiting)}
