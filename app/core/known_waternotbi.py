"""
Known technical anomalies, case 2 - WATERNOTBI "Water Service Anomaly" (RJ, 2026-12-21).

RJ: "in know technical anomalies, make another case for WATERNOTBI, here is always linked to SR, so what we need is to
list all of this anomaly which is pending, with its sector supply and account, for the correction, we need to make sure
that both water and sanitary ITB is in status 0001, and cancel the anomaly"
+ (asked) SR shown = the anomaly's own SR (GCCOM_ANOMALOUS.ID_SERVREQ); Water already billed or 2-3 Water items in the
period -> fix the Sanitary only; target = STTOBILL01.

Live 2026-12-21: 411 pending (42 ESTAN00001 + 369 ESTAN00009), all on the SANITARY item to bill (offered service 190,
STTOBILL00). The Water item to bill = same account (ID_PAYMENT_FORM) + offered service 19 + same ID_BILLING_PERIOD
(STTOBILL04 left out, as in case 1): 348 have one, still STTOBILL00; 63 have 2-3; ~50 have it billed (STTOBILL07).
ID_SERVREQ is filled on only 2.
Fix (per anomaly):
  - Sanitary ITB STTOBILL00 -> STTOBILL01;
  - Water ITB STTOBILL00 -> STTOBILL01 only when the period has exactly ONE Water item and it is STTOBILL00
    (already STTOBILL01 = nothing to do; billed / several = left as is, Sanitary only);
  - anomaly -> ESTAN00005 (cancelled, as every other ScriptGen fix page).
Every UPDATE is guarded on the status it expects and stamped; the rollback restores each, guarded on the new status +
program. Rows whose Sanitary item is no longer STTOBILL00 are listed but kept out of the script.
Pure logic: SQL text + shaping; the caller runs it.
"""
from __future__ import annotations

from .sql_format import format_sql_literal

ANOMALY_CODE = "WATERNOTBI"
PENDING_STATUSES = ("ESTAN00001", "ESTAN00002", "ESTAN00006", "ESTAN00007", "ESTAN00009")
ANOM_CANCELLED = "ESTAN00005"
ITB_ANOMALOUS, ITB_PENDING = "STTOBILL00", "STTOBILL01"
WATER_SERVICE = 19
DEFAULT_PROGRAM = "KNOWN_WATERNOTBI"
DEFAULT_USER = "RMA"
ANOMALOUS_TBL = "OUC_ADMIN.GCCOM_ANOMALOUS"
ITB_TBL = "OUC_ADMIN.GCCOM_ITEMS_TO_BILL"

VARIANT = {"id": "waternotbi", "code": ANOMALY_CODE, "title": "Water not yet Billed",
           "desc": "Sanitary item to bill held by a WATERNOTBI anomaly: both items to STTOBILL01 and the anomaly cancelled."}


def _st() -> str:
    return ", ".join(f"'{s}'" for s in PENDING_STATUSES)


def build_detect_query(inputs: list[str] | None = None) -> str:
    """One row per pending WATERNOTBI anomaly: account, sector supply (Sanitary + Water), period, the Sanitary item,
    the Water item(s) of the same account and period, the anomaly's own SR. inputs = account, NISS, anomaly id, SR code."""
    find = ""
    if inputs:
        lst = ", ".join(format_sql_literal(t) for t in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR ss.NISS IN ({lst}) OR w.WAT_NISS IN ({lst}) OR sr.SR_CODE IN ({lst})"
                f" OR CAST(a.ID_ANOMALOUS AS varchar(30)) IN ({lst}))")
    return f"""
SELECT a.ID_ANOMALOUS, a.ANOMALOUS_STATUS, a.DETECTION_DATE, a.BILLING_DATE, pf.REFERENCE AS ACCOUNT, re.FULL_NAME AS CUSTOMER,
       si.ID_BILLING_PERIOD, bp.PERIOD_NAME,
       scs.ID_SECTOR_SUPPLY AS SAN_ID_SECTOR_SUPPLY, ss.NISS AS SAN_NISS,
       si.ID_ITEM_TO_BILL AS SAN_ITB, si.STATUS AS SAN_ITB_STATUS,
       ISNULL(w.N_W, 0) AS WATER_ITEMS, w.ID_ITEM_TO_BILL AS WAT_ITB, w.STATUS AS WAT_ITB_STATUS,
       w.ID_SECTOR_SUPPLY AS WAT_ID_SECTOR_SUPPLY, w.WAT_NISS, wl.LIST AS WAT_ITB_LIST,
       a.ID_SERVREQ, sr.SR_CODE, sr.SERVREQ_TYPE, sr.SERVREQ_STATUS, sst.NAME_TYPE AS SERVREQ_STATUS_NAME, sr.CREATE_DATE AS SR_CREATED
FROM {ANOMALOUS_TBL} a WITH (NOLOCK)
JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY AND c.ANOMALY_COD = '{ANOMALY_CODE}'
JOIN {ITB_TBL} si WITH (NOLOCK) ON si.ID_ITEM_TO_BILL = a.ID_ITEM_TO_BILL
JOIN GCCOM_BILLING_SERVICE sbs WITH (NOLOCK) ON sbs.ID_BILLING_SERVICE = si.ID_BILLING_SERVICE
JOIN GCCOM_CONTRACTED_SERVICE scs WITH (NOLOCK) ON scs.ID_CONTRACTED_SERVICE = sbs.ID_CONTRACTED_SERVICE
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = scs.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_SERVICE_REQUEST sr WITH (NOLOCK) ON sr.ID_SERVREQ = a.ID_SERVREQ
LEFT JOIN GCCOM_SERVREQUEST_STATUS sst ON sst.COD_DEVELOP = sr.SERVREQ_STATUS
OUTER APPLY (SELECT TOP 1 COUNT(*) OVER () AS N_W, wi.ID_ITEM_TO_BILL, wi.STATUS, wcs.ID_SECTOR_SUPPLY, wss.NISS AS WAT_NISS
             FROM GCCOM_CONTRACTED_SERVICE wcs WITH (NOLOCK)
             JOIN GCCOM_BILLING_SERVICE wbs WITH (NOLOCK) ON wbs.ID_CONTRACTED_SERVICE = wcs.ID_CONTRACTED_SERVICE
             JOIN {ITB_TBL} wi WITH (NOLOCK) ON wi.ID_BILLING_SERVICE = wbs.ID_BILLING_SERVICE AND wi.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
             LEFT JOIN GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = wcs.ID_SECTOR_SUPPLY
             WHERE wcs.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM AND wcs.ID_OFFERED_SERVICE = {WATER_SERVICE}
               AND wi.STATUS NOT IN ('STTOBILL04')
             ORDER BY wi.CREATION_DATE DESC, wi.ID_ITEM_TO_BILL DESC) w
OUTER APPLY (SELECT STRING_AGG(CONCAT(wi.ID_ITEM_TO_BILL, ':', wi.STATUS), ', ') AS LIST
             FROM GCCOM_CONTRACTED_SERVICE wcs WITH (NOLOCK)
             JOIN GCCOM_BILLING_SERVICE wbs WITH (NOLOCK) ON wbs.ID_CONTRACTED_SERVICE = wcs.ID_CONTRACTED_SERVICE
             JOIN {ITB_TBL} wi WITH (NOLOCK) ON wi.ID_BILLING_SERVICE = wbs.ID_BILLING_SERVICE AND wi.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
             WHERE w.N_W > 1 AND wcs.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM AND wcs.ID_OFFERED_SERVICE = {WATER_SERVICE}
               AND wi.STATUS NOT IN ('STTOBILL04')) wl
WHERE a.ANOMALOUS_STATUS IN ({_st()}){find}
ORDER BY a.ID_ANOMALOUS DESC"""


def build_count_query() -> str:
    return (f"SELECT COUNT(*) AS N FROM {ANOMALOUS_TBL} a WITH (NOLOCK)\n"
            f"JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY AND c.ANOMALY_COD = '{ANOMALY_CODE}'\n"
            f"WHERE a.ANOMALOUS_STATUS IN ({_st()})")


def _int(v) -> int:
    try:
        return int(float(str(v)))
    except (TypeError, ValueError):
        return 0


def shape_rows(rows: list[dict]) -> list[dict]:
    """Adds: water_action ("to01" | "ok" | "leave"), water_note, fixable, not_fixable_why, plan (short text)."""
    for r in rows:
        n_w, wst = _int(r.get("water_items")), str(r.get("wat_itb_status") or "")
        if n_w == 1 and wst == ITB_ANOMALOUS:
            r["water_action"], r["water_note"] = "to01", "Water ITB 00 → 01"
        elif n_w == 1 and wst == ITB_PENDING:
            r["water_action"], r["water_note"] = "ok", "Water ITB already 01"
        elif n_w == 0:
            r["water_action"], r["water_note"] = "leave", "no Water item in the period - Sanitary only"
        elif n_w > 1:
            r["water_action"], r["water_note"] = "leave", f"{n_w} Water items in the period - Sanitary only"
        else:
            r["water_action"], r["water_note"] = "leave", f"Water ITB is {wst} - Sanitary only"
        why = []
        if str(r.get("san_itb_status")) != ITB_ANOMALOUS:
            why.append(f"Sanitary item is {r.get('san_itb_status')}, not {ITB_ANOMALOUS}")
        r["fixable"] = not why
        r["not_fixable_why"] = "; ".join(why)
        r["sanitary_only"] = r["water_action"] == "leave"
    return rows


def summarize(rows: list[dict]) -> dict:
    return {"count": len(rows), "fixable": sum(1 for r in rows if r["fixable"]),
            "both": sum(1 for r in rows if r["fixable"] and not r["sanitary_only"]),
            "sanitary_only": sum(1 for r in rows if r["fixable"] and r["sanitary_only"]),
            "with_sr": sum(1 for r in rows if r.get("id_servreq")),
            "accounts": len({r.get("account") for r in rows})}


def build_script(rows: list[dict], *, program: str = DEFAULT_PROGRAM, user: str = DEFAULT_USER,
                 clean: bool = False) -> tuple[str, str, dict]:
    """(script, rollback, counts) for the fixable rows."""
    fix = [r for r in rows if r.get("fixable")]
    if not fix:
        raise ValueError("None of the selected anomalies can be fixed automatically (see the reason column).")
    usr, prog, rprog = format_sql_literal(user), format_sql_literal(program), format_sql_literal(program + " ROLLBACK")
    stamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {prog}"
    rstamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {rprog}"
    out, rb, water = [], [], 0
    if not clean:
        out.append(f"-- Known technical anomaly WATERNOTBI - Water service anomaly ({program}): {len(fix)} anomal(y/ies)")
        out.append("-- Sanitary ITB 00 -> 01; Water ITB 00 -> 01 when it is the only Water item of the period; anomaly -> ESTAN00005\n")
    rb.append(f"-- ROLLBACK of Known technical anomaly WATERNOTBI ({program})\n")
    for r in fix:
        aid, sitb = int(r["id_anomalous"]), int(r["san_itb"])
        old_st = format_sql_literal(str(r["anomalous_status"]))
        if not clean:
            sr = f"  SR {r.get('sr_code')}" if r.get("sr_code") else ""
            out.append(f"-- anomaly {aid}  account {r.get('account')}  NISS {r.get('san_niss')}  period "
                       f"{r.get('period_name') or r.get('id_billing_period')}{sr}: {r.get('water_note')}")
        out.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{ITB_PENDING}', {stamp}\n"
                   f"WHERE ID_ITEM_TO_BILL = {sitb} AND STATUS = '{ITB_ANOMALOUS}';")
        rb.append(f"-- anomaly {aid}")
        rb.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{ITB_ANOMALOUS}', {rstamp}\n"
                  f"WHERE ID_ITEM_TO_BILL = {sitb} AND STATUS = '{ITB_PENDING}' AND UPDATE_PROGRAM = {prog};")
        if r.get("water_action") == "to01":
            witb = int(r["wat_itb"]); water += 1
            out.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{ITB_PENDING}', {stamp}\n"
                       f"WHERE ID_ITEM_TO_BILL = {witb} AND STATUS = '{ITB_ANOMALOUS}';")
            rb.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{ITB_ANOMALOUS}', {rstamp}\n"
                      f"WHERE ID_ITEM_TO_BILL = {witb} AND STATUS = '{ITB_PENDING}' AND UPDATE_PROGRAM = {prog};")
        out.append(f"UPDATE {ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = '{ANOM_CANCELLED}', {stamp}\n"
                   f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = {old_st};\n")
        rb.append(f"UPDATE {ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = {old_st}, {rstamp}\n"
                  f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = '{ANOM_CANCELLED}' AND UPDATE_PROGRAM = {prog};\n")
    return "\n".join(out), "\n".join(rb), {"anomalies": len(fix), "water_items": water, "skipped": len(rows) - len(fix)}
