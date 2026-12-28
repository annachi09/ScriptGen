"""
Known technical anomalies, card "WATERNOTBI - water not billed yet" (RJ, 2026-12-28).

RJ, on the pending WATERNOTBI anomalies: "2 cards, the 47 and the rest." The 47 = known_waternotbi.py ("SANITARY - H2O
notbilled": Water billed, Sanitary not). This module = the rest: every other pending WATERNOTBI anomaly, defined as the exact
complement of that rule, so both cards always add up to all the pending ones.

Live 2026-12-28: 211 = the Water item of the same billing period and billing date is itself held by its own anomaly (amount
out of range 105, pending invoice for previous cycle 42, incorrect tariff 40, charge exceed limit 22) + 2 with none left.
The 42 "previous cycle" ones: only 1 has an older Water item still anomalous; for 40 the previous Water item is billed but its
bill is still ESTFAC0012 (in process, not issued yet), 1 is issued (ESTFAC0005) - hence the PREV_* columns.
Correction: solve the Water anomaly first (reason column). Script only for "ready": exactly one Water item and one Sanitary
item for the date, both STTOBILL00, no anomaly pending on the Water -> both STTOBILL01 and the WATERNOTBI anomaly ESTAN00005.
Link Water <-> Sanitary = the Sanitary contract's BILLTRIGGER_SECSUPPLY, same account. Pure logic: SQL text + shaping.
"""
from __future__ import annotations

from . import known_waternotbi as base
from .sql_format import format_sql_literal

DEFAULT_PROGRAM = "KNOWN_WATERPENDING"
DEFAULT_USER = base.DEFAULT_USER
VARIANT = {"id": "waterpending", "code": base.ANOMALY_CODE, "title": "WATERNOTBI - water not billed yet",
           "desc": "The other pending WATERNOTBI anomalies: the Water is not billed yet, with the anomaly that holds it."}

# reason keys that are not an anomaly code
READY, NO_WATER, RELEASED, CHECK = "ready", "nowater", "released", "check"
REASON_TEXT = {READY: "No anomaly left on the Water", NO_WATER: "No Water item for this date",
               RELEASED: "Water released, not billed yet", CHECK: "Check by hand"}
CORRECTION = {
    "OUTRAMOUNT": "Check the Water reading, usage and tariff, then correct or accept the bill",
    "HOLDPREVBI": "Check why the previous Water bill is still seen as pending",   # see _prev_cycle
    "ERRTARIFF": "Correct the Water tariff (Incorrect tariff card)",
    "OUTMXMAX": "Check the Water reading and usage, then correct or accept the charge",
    READY: "Release Water and Sanitary, cancel the anomaly",
    NO_WATER: "Find out why the Water has no item to bill for this date",
    RELEASED: "Wait for the billing batch",
}
BILL_IN_PROCESS = "ESTFAC0012"   # sent to be issued, not issued yet
_OTHER_ANOMALY = "Solve the anomaly on the Water item first"


def _from_where() -> str:
    return f"""FROM {base.ANOMALOUS_TBL} a0 WITH (NOLOCK)
JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c0 ON c0.ID_BILL_ANOM_COMP = a0.ID_PRINCIPAL_ANOMALY AND c0.ANOMALY_COD = '{base.ANOMALY_CODE}'"""


def _rest() -> str:
    return f"""WHERE a0.ANOMALOUS_STATUS IN ({base._st()})
  AND a0.ID_ANOMALOUS NOT IN (   -- not on the "SANITARY - H2O notbilled" card
SELECT a.ID_ANOMALOUS
{base._core()}
{base._where()})"""


def build_count_query() -> str:
    return f"SELECT COUNT(*) AS N\n{_from_where()}\n{_rest()}"


def build_detect_query(inputs: list[str] | None = None) -> str:
    """One row per anomaly. inputs = account, NISS, anomaly id, item to bill."""
    find = ""
    if inputs:
        lst = ", ".join(format_sql_literal(t) for t in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR ss.NISS IN ({lst}) OR w.WAT_NISS IN ({lst})"
                f" OR CAST(a0.ID_ANOMALOUS AS varchar(30)) IN ({lst}) OR CAST(si.ID_ITEM_TO_BILL AS varchar(30)) IN ({lst})"
                f" OR CAST(w.ID_ITEM_TO_BILL AS varchar(30)) IN ({lst}))")
    closed = ", ".join(f"'{s}'" for s in base.ITB_CLOSED)
    return f"""
SELECT a0.ID_ANOMALOUS, a0.ANOMALOUS_STATUS, a0.DETECTION_DATE, pf.REFERENCE AS ACCOUNT, re.FULL_NAME AS CUSTOMER,
       si.ID_BILLING_PERIOD, bp.PERIOD_NAME, si.BILLING_DATE, ss.NISS AS SAN_NISS,
       si.ID_ITEM_TO_BILL AS SAN_ITB, si.STATUS AS SAN_ITB_STATUS, si.INI_DATE AS SAN_INI, si.END_DATE AS SAN_END, su.USAGE AS SAN_USAGE,
       tw.N AS SAN_TWINS,
       ISNULL(w.N_W, 0) AS WATER_ITEMS, w.WAT_NISS, w.ID_ITEM_TO_BILL AS WAT_ITB, w.STATUS AS WAT_ITB_STATUS,
       w.INI_DATE AS WAT_INI, w.END_DATE AS WAT_END, wu.USAGE AS WAT_USAGE, wa.LIST AS WAT_ANOMALIES,
       pr.ID_ITEM_TO_BILL AS PREV_ITB, pr.STATUS AS PREV_ITB_STATUS, pr.END_DATE AS PREV_END, pr.ID_BILL AS PREV_BILL,
       pr.BILLING_STATUS AS PREV_BILL_STATUS
{_from_where()}
JOIN {base.ITB_TBL} si WITH (NOLOCK) ON si.ID_ITEM_TO_BILL = a0.ID_ITEM_TO_BILL
JOIN GCCOM_BILLING_SERVICE sbs WITH (NOLOCK) ON sbs.ID_BILLING_SERVICE = si.ID_BILLING_SERVICE
JOIN GCCOM_CONTRACTED_SERVICE scs WITH (NOLOCK) ON scs.ID_CONTRACTED_SERVICE = sbs.ID_CONTRACTED_SERVICE
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = scs.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
OUTER APPLY (SELECT TOP 1 COUNT(*) OVER () AS N_W, wi.ID_ITEM_TO_BILL, wi.STATUS, wi.INI_DATE, wi.END_DATE, wi.ID_BILLING_SERVICE,
                    wss.NISS AS WAT_NISS
             FROM GCCOM_CONTRACTED_SERVICE wcs WITH (NOLOCK)
             JOIN GCCOM_BILLING_SERVICE wbs WITH (NOLOCK) ON wbs.ID_CONTRACTED_SERVICE = wcs.ID_CONTRACTED_SERVICE
             JOIN {base.ITB_TBL} wi WITH (NOLOCK) ON wi.ID_BILLING_SERVICE = wbs.ID_BILLING_SERVICE
                  AND wi.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD AND wi.STATUS NOT IN ({closed})
                  AND CAST(wi.BILLING_DATE AS date) = CAST(si.BILLING_DATE AS date)
             LEFT JOIN GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = wcs.ID_SECTOR_SUPPLY
             WHERE wcs.ID_SECTOR_SUPPLY = scs.BILLTRIGGER_SECSUPPLY AND wcs.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM
               AND wcs.ID_OFFERED_SERVICE = {base.WATER_SERVICE} AND wcs.STATUS <> '{base.CONTRACT_CANCELLED}'
             ORDER BY ABS(wi.ID_ITEM_TO_BILL - si.ID_ITEM_TO_BILL)) w
OUTER APPLY (SELECT STRING_AGG(CONCAT(wc.ANOMALY_COD, '~', wc.NAME_TYPE), '|') AS LIST
             FROM {base.ANOMALOUS_TBL} aw WITH (NOLOCK)
             JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY wc ON wc.ID_BILL_ANOM_COMP = aw.ID_PRINCIPAL_ANOMALY
             WHERE aw.ID_ITEM_TO_BILL = w.ID_ITEM_TO_BILL AND aw.ANOMALOUS_STATUS IN ({base._st()})) wa
OUTER APPLY (SELECT TOP 1 o.ID_ITEM_TO_BILL, o.STATUS, o.END_DATE, o.ID_BILL, pb.BILLING_STATUS   -- the Water item before this one
             FROM {base.ITB_TBL} o WITH (NOLOCK)
             LEFT JOIN OUC_COMMON_ADMIN.GCCOM_BILL pb WITH (NOLOCK) ON pb.ID_BILL = o.ID_BILL
             WHERE o.ID_BILLING_SERVICE = w.ID_BILLING_SERVICE AND o.STATUS NOT IN ({closed})
               AND o.ID_ITEM_TO_BILL <> w.ID_ITEM_TO_BILL AND CAST(o.END_DATE AS date) < CAST(w.END_DATE AS date)
             ORDER BY o.END_DATE DESC, o.ID_ITEM_TO_BILL DESC) pr
OUTER APPLY (SELECT COUNT(*) AS N FROM {base.ITB_TBL} o WITH (NOLOCK)
             WHERE o.ID_BILLING_SERVICE = si.ID_BILLING_SERVICE AND o.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
               AND CAST(o.BILLING_DATE AS date) = CAST(si.BILLING_DATE AS date)
               AND o.ID_ITEM_TO_BILL <> si.ID_ITEM_TO_BILL AND o.STATUS NOT IN ({closed})) tw
OUTER APPLY (SELECT SUM(ri.READY_USAGE) AS USAGE FROM OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL ri WITH (NOLOCK)
             WHERE ri.ID_ITEM_TO_BILL = si.ID_ITEM_TO_BILL) su
OUTER APPLY (SELECT SUM(ri.READY_USAGE) AS USAGE FROM OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL ri WITH (NOLOCK)
             WHERE ri.ID_ITEM_TO_BILL = w.ID_ITEM_TO_BILL) wu
{_rest()}{find}
ORDER BY si.BILLING_DATE, pf.REFERENCE, a0.ID_ANOMALOUS"""


def _prev_cycle(r: dict) -> str:
    """HOLDPREVBI: what is wrong with the previous Water."""
    if r.get("prev_itb") and str(r.get("prev_itb_status")) != base.ITB_BILLED:
        return f"Fix and bill the previous Water item {r['prev_itb']} first"
    if str(r.get("prev_bill_status")) == BILL_IN_PROCESS:
        return f"Previous Water bill {r.get('prev_bill')} is in process, not issued: get it issued first (Bill Issuance Validator)"
    return CORRECTION["HOLDPREVBI"]


def shape_rows(rows: list[dict]) -> list[dict]:
    """Adds: reason (anomaly code or READY / NO_WATER / RELEASED / CHECK), reason_text (every anomaly on the Water), correction,
    fixable."""
    for r in rows:
        n_w, wst, sst = base._int(r.get("water_items")), str(r.get("wat_itb_status") or ""), str(r.get("san_itb_status") or "")
        anoms = [x.partition("~") for x in dict.fromkeys(str(r.get("wat_anomalies") or "").split("|")) if x]
        if sst != base.ITB_ANOMALOUS:
            reason, text, fix = CHECK, REASON_TEXT[CHECK], "The Sanitary item is no longer anomalous, only the anomaly is still open"
        elif n_w == 0:
            reason, text, fix = NO_WATER, REASON_TEXT[NO_WATER], CORRECTION[NO_WATER]
        elif wst == base.ITB_BILLED:
            reason, text, fix = CHECK, REASON_TEXT[CHECK], "Water is billed: Sanitary already billed for this date, or the Water bill is cancelled"
        elif anoms:
            reason, text = anoms[0][0], ", ".join(n or c for c, _, n in anoms)
            fix = _prev_cycle(r) if reason == "HOLDPREVBI" else CORRECTION.get(reason, _OTHER_ANOMALY)
        elif n_w > 1 or base._int(r.get("san_twins")):
            reason, text, fix = CHECK, REASON_TEXT[CHECK], "Several items to bill for the same date"
        elif wst == base.ITB_ANOMALOUS:
            reason, text, fix = READY, REASON_TEXT[READY], CORRECTION[READY]
        elif wst == base.ITB_PENDING:
            reason, text, fix = RELEASED, REASON_TEXT[RELEASED], CORRECTION[RELEASED]
        else:
            reason, text, fix = CHECK, REASON_TEXT[CHECK], "Unexpected status on the Water item"
        r["reason"], r["reason_text"], r["correction"], r["fixable"] = reason, text, fix, reason == READY
    return rows


def summarize(rows: list[dict]) -> dict:
    reasons: dict[str, dict] = {}
    for r in rows:
        g = reasons.setdefault(r["reason"], {"key": r["reason"], "label": REASON_TEXT.get(r["reason"], r["reason_text"].split(", ")[0]), "count": 0})
        g["count"] += 1
    return {"count": len(rows), "fixable": sum(1 for r in rows if r["fixable"]), "accounts": len({r.get("account") for r in rows}),
            "reasons": sorted(reasons.values(), key=lambda g: -g["count"])}


def build_script(rows: list[dict], *, program: str = DEFAULT_PROGRAM, user: str = DEFAULT_USER,
                 clean: bool = False) -> tuple[str, str, dict]:
    fix = [r for r in rows if r.get("fixable")]
    if not fix:
        raise ValueError("None of the selected anomalies is ready - the Water anomaly has to be solved first.")
    usr, prog, rprog = format_sql_literal(user), format_sql_literal(program), format_sql_literal(program + " ROLLBACK")
    stamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {prog}"
    rstamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {rprog}"
    out, rb = [], [f"-- ROLLBACK of WATERNOTBI - water not billed yet ({program})\n"]
    if not clean:
        out.append(f"-- WATERNOTBI - water not billed yet ({program}): {len(fix)} anomal(y/ies)")
        out.append("-- No anomaly left on the Water: Water and Sanitary ITB 00 -> 01; anomaly -> ESTAN00005\n")
    for r in fix:
        aid, old = int(r["id_anomalous"]), format_sql_literal(str(r["anomalous_status"]))
        if not clean:
            out.append(f"-- anomaly {aid}  account {r.get('account')}  NISS {r.get('san_niss')}  billing date {str(r.get('billing_date') or '')[:10]}")
        rb.append(f"-- anomaly {aid}")
        for item in (int(r["wat_itb"]), int(r["san_itb"])):
            out.append(f"UPDATE {base.ITB_TBL}\nSET STATUS = '{base.ITB_PENDING}', {stamp}\n"
                       f"WHERE ID_ITEM_TO_BILL = {item} AND STATUS = '{base.ITB_ANOMALOUS}';")
            rb.append(f"UPDATE {base.ITB_TBL}\nSET STATUS = '{base.ITB_ANOMALOUS}', {rstamp}\n"
                      f"WHERE ID_ITEM_TO_BILL = {item} AND STATUS = '{base.ITB_PENDING}' AND UPDATE_PROGRAM = {prog};")
        out.append(f"UPDATE {base.ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = '{base.ANOM_CANCELLED}', {stamp}\n"
                   f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = {old};\n")
        rb.append(f"UPDATE {base.ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = {old}, {rstamp}\n"
                  f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = '{base.ANOM_CANCELLED}' AND UPDATE_PROGRAM = {prog};\n")
    return "\n".join(out), "\n".join(rb), {"anomalies": len(fix), "skipped": len(rows) - len(fix)}
