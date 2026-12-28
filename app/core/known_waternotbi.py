"""
Known technical anomalies, case 2 - WATERNOTBI, shown as "SANITARY - H2O notbilled" (RJ, 2026-12-21, reworked 2026-12-28).

RJ 2026-12-28: "for waternotbilled anomaly rename it, SANITARY - H20 notbilled, then i only need cases where water and
sanitary has same billing period, same billing date and water is already billed but sanitary is not and having this anomaly"

Water <-> Sanitary link (RJ 2026-12-28, his query): the Sanitary contract's BILLTRIGGER_SECSUPPLY = the Water sector supply,
Sanitary contract live (ESTSC00002 / 03 / 07); same account kept as a guard against a former tenant's Water contract on
that sector supply. Live: same 47 rows as the account-only link used before.
Cancelled never counts (RJ 2026-12-28, "do not consider cancelled ones"): cancelled items to bill (STTOBILL04), cancelled
contracts (ESTSC00005) and items whose bill is cancelled (ESTFAC0007 - Water then is not billed, nor is Sanitary).
Listed = pending WATERNOTBI anomaly on a Sanitary item to bill that is not billed, AND its linked Water has an item
(service 19) with the same ID_BILLING_PERIOD, the same BILLING_DATE (date only) and STATUS STTOBILL07 (billed), AND no
Sanitary item of that service / period / date is billed already.
Live 2026-12-28: 258 pending -> 47 listed (24 accounts). 23 of the accounts have TWO Sanitary items for the same period and
date, each with its own anomaly: releasing both would bill Sanitary twice. Only one is released. Which one (RJ 2026-12-28
15:31: "if sanitary is both anomalous and having same ending date, cancel the one where the period will be covered by the
other one"): the longest period is kept; same period = the one whose id is closest to the billed Water item.
Fix, kept item: Sanitary ITB STTOBILL00 -> STTOBILL01 and anomaly -> ESTAN00005.
Fix, duplicate (RJ 2026-12-28 15:30: "for duplicates, if there exist a billed itb covering the period of the not billed,
cancel the ITB and the anomaly"): when the kept Sanitary item (same end date) or the billed Water item covers its period, Sanitary ITB
STTOBILL00 -> STTOBILL04 and anomaly -> ESTAN00005, plus the unbilled Water item(s) of the same period / date that the billed
one covers as well (only when no anomaly is pending on them). Not covered = listed, no script.
UNBILLED_USAGE = usage on the duplicate above the usage on the kept Sanitary / billed Water item: cancelling drops it from
billing, so those rows can be ticked but are not pre-ticked. Live: 23 duplicates, all covered, 14 with such usage.
Every UPDATE is guarded on the status it expects and stamped; the rollback restores each, guarded on the new status +
program. Pure logic: SQL text + shaping; the caller runs it.
"""
from __future__ import annotations

from datetime import date

from .sql_format import format_sql_literal

ANOMALY_CODE = "WATERNOTBI"
PENDING_STATUSES = ("ESTAN00001", "ESTAN00002", "ESTAN00006", "ESTAN00007", "ESTAN00009")
ANOM_CANCELLED = "ESTAN00005"
ITB_ANOMALOUS, ITB_PENDING, ITB_BILLED = "STTOBILL00", "STTOBILL01", "STTOBILL07"
ITB_CANCELLED = "STTOBILL04"
ITB_CLOSED = ("STTOBILL04", "STTOBILL06")   # cancelled / resolved without billing: not a duplicate
WATER_SERVICE, SANITARY_SERVICE = 19, 190
BILL_CANCELLED, CONTRACT_CANCELLED = "ESTFAC0007", "ESTSC00005"
LIVE_CONTRACT = ("ESTSC00002", "ESTSC00003", "ESTSC00007")   # active, pending termination, suspended
DEFAULT_PROGRAM = "KNOWN_WATERNOTBI"
DEFAULT_USER = "RMA"
ANOMALOUS_TBL = "OUC_ADMIN.GCCOM_ANOMALOUS"
ITB_TBL = "OUC_ADMIN.GCCOM_ITEMS_TO_BILL"

# rule: the page checks it, so an app that was not restarted never shows the old list under the new name
VARIANT = {"id": "waternotbi", "code": ANOMALY_CODE, "title": "SANITARY - H2O notbilled", "rule": 4,
           "desc": "Water billed, Sanitary not billed, same billing period and billing date: Sanitary item to STTOBILL01 "
                   "and the anomaly cancelled."}


def _st() -> str:
    return ", ".join(f"'{s}'" for s in PENDING_STATUSES)


def _bill_ok(item: str) -> str:
    """The item's bill is not cancelled."""
    return (f"NOT EXISTS (SELECT 1 FROM OUC_COMMON_ADMIN.GCCOM_BILL cb WITH (NOLOCK) WHERE cb.ID_BILL = {item}.ID_BILL"
            f" AND cb.BILLING_STATUS = '{BILL_CANCELLED}')")


def _core() -> str:
    """FROM + rule, shared by the list and the count so both always give the same number."""
    closed = ", ".join(f"'{s}'" for s in ITB_CLOSED)
    live = ", ".join(f"'{s}'" for s in LIVE_CONTRACT)
    return f"""FROM {ANOMALOUS_TBL} a WITH (NOLOCK)
JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY AND c.ANOMALY_COD = '{ANOMALY_CODE}'
JOIN {ITB_TBL} si WITH (NOLOCK) ON si.ID_ITEM_TO_BILL = a.ID_ITEM_TO_BILL AND si.STATUS NOT IN ('{ITB_BILLED}', {closed})
JOIN GCCOM_BILLING_SERVICE sbs WITH (NOLOCK) ON sbs.ID_BILLING_SERVICE = si.ID_BILLING_SERVICE
JOIN GCCOM_CONTRACTED_SERVICE scs WITH (NOLOCK) ON scs.ID_CONTRACTED_SERVICE = sbs.ID_CONTRACTED_SERVICE
     AND scs.ID_OFFERED_SERVICE = {SANITARY_SERVICE} AND scs.STATUS IN ({live})
CROSS APPLY (SELECT TOP 1 wi.ID_ITEM_TO_BILL, wi.STATUS, wi.BILLING_DATE, wi.ID_BILL, wi.INI_DATE, wi.END_DATE, wi.ID_BILLING_SERVICE,
              wcs.ID_SECTOR_SUPPLY, wss.NISS AS WAT_NISS
             FROM GCCOM_CONTRACTED_SERVICE wcs WITH (NOLOCK)
             JOIN GCCOM_BILLING_SERVICE wbs WITH (NOLOCK) ON wbs.ID_CONTRACTED_SERVICE = wcs.ID_CONTRACTED_SERVICE
             JOIN {ITB_TBL} wi WITH (NOLOCK) ON wi.ID_BILLING_SERVICE = wbs.ID_BILLING_SERVICE
                  AND wi.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD AND wi.STATUS = '{ITB_BILLED}'
                  AND CAST(wi.BILLING_DATE AS date) = CAST(si.BILLING_DATE AS date)
             LEFT JOIN GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = wcs.ID_SECTOR_SUPPLY
             WHERE wcs.ID_SECTOR_SUPPLY = scs.BILLTRIGGER_SECSUPPLY AND wcs.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM
               AND wcs.ID_OFFERED_SERVICE = {WATER_SERVICE} AND wcs.STATUS <> '{CONTRACT_CANCELLED}'
               AND {_bill_ok('wi')}
             ORDER BY ABS(wi.ID_ITEM_TO_BILL - si.ID_ITEM_TO_BILL)) w"""


def _where() -> str:
    return f"""WHERE a.ANOMALOUS_STATUS IN ({_st()})
  AND NOT EXISTS (SELECT 1 FROM {ITB_TBL} sb WITH (NOLOCK)
                  WHERE sb.ID_BILLING_SERVICE = si.ID_BILLING_SERVICE AND sb.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
                    AND CAST(sb.BILLING_DATE AS date) = CAST(si.BILLING_DATE AS date) AND sb.STATUS = '{ITB_BILLED}'
                    AND {_bill_ok('sb')})"""


def build_detect_query(inputs: list[str] | None = None) -> str:
    """One row per listed anomaly: account, sector supply (Sanitary + Water), period, billing date, the Sanitary item, the
    billed Water item, the other open Sanitary items of the same date, the anomaly's own SR.
    inputs = account, NISS, anomaly id, SR code."""
    find = ""
    if inputs:
        lst = ", ".join(format_sql_literal(t) for t in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR ss.NISS IN ({lst}) OR w.WAT_NISS IN ({lst}) OR sr.SR_CODE IN ({lst})"
                f" OR CAST(a.ID_ANOMALOUS AS varchar(30)) IN ({lst}))")
    closed = ", ".join(f"'{s}'" for s in ITB_CLOSED)
    return f"""
SELECT a.ID_ANOMALOUS, a.ANOMALOUS_STATUS, a.DETECTION_DATE, pf.REFERENCE AS ACCOUNT, re.FULL_NAME AS CUSTOMER,
       si.ID_BILLING_PERIOD, bp.PERIOD_NAME, si.BILLING_DATE,
       scs.ID_SECTOR_SUPPLY AS SAN_ID_SECTOR_SUPPLY, ss.NISS AS SAN_NISS,
       si.ID_ITEM_TO_BILL AS SAN_ITB, si.STATUS AS SAN_ITB_STATUS, tw.LIST AS SAN_TWINS,
       si.INI_DATE AS SAN_INI, si.END_DATE AS SAN_END, su.USAGE AS SAN_USAGE,
       w.INI_DATE AS WAT_INI, w.END_DATE AS WAT_END, wu.USAGE AS WAT_USAGE, wd.LIST AS WAT_DUPLICATES,
       w.ID_ITEM_TO_BILL AS WAT_ITB, w.STATUS AS WAT_ITB_STATUS, w.BILLING_DATE AS WAT_BILLING_DATE, w.ID_BILL AS WAT_BILL,
       w.ID_SECTOR_SUPPLY AS WAT_ID_SECTOR_SUPPLY, w.WAT_NISS,
       a.ID_SERVREQ, sr.SR_CODE, sr.SERVREQ_TYPE, sr.SERVREQ_STATUS, sst.NAME_TYPE AS SERVREQ_STATUS_NAME, sr.CREATE_DATE AS SR_CREATED
{_core()}
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = scs.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_SERVICE_REQUEST sr WITH (NOLOCK) ON sr.ID_SERVREQ = a.ID_SERVREQ
LEFT JOIN GCCOM_SERVREQUEST_STATUS sst ON sst.COD_DEVELOP = sr.SERVREQ_STATUS
OUTER APPLY (SELECT STRING_AGG(CONCAT(o.ID_ITEM_TO_BILL, ':', o.STATUS, ':', CONVERT(varchar(10), o.INI_DATE, 120), ':',
                                      CONVERT(varchar(10), o.END_DATE, 120), ':', ou.USAGE), ',') AS LIST
             FROM {ITB_TBL} o WITH (NOLOCK)
             OUTER APPLY (SELECT SUM(ri.READY_USAGE) AS USAGE FROM OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL ri WITH (NOLOCK)
                          WHERE ri.ID_ITEM_TO_BILL = o.ID_ITEM_TO_BILL) ou
             WHERE o.ID_BILLING_SERVICE = si.ID_BILLING_SERVICE AND o.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
               AND CAST(o.BILLING_DATE AS date) = CAST(si.BILLING_DATE AS date)
               AND o.ID_ITEM_TO_BILL <> si.ID_ITEM_TO_BILL AND o.STATUS NOT IN ('{ITB_BILLED}', {closed})) tw
OUTER APPLY (SELECT SUM(ri.READY_USAGE) AS USAGE FROM OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL ri WITH (NOLOCK)
             WHERE ri.ID_ITEM_TO_BILL = si.ID_ITEM_TO_BILL) su
OUTER APPLY (SELECT SUM(ri.READY_USAGE) AS USAGE FROM OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL ri WITH (NOLOCK)
             WHERE ri.ID_ITEM_TO_BILL = w.ID_ITEM_TO_BILL) wu
OUTER APPLY (SELECT STRING_AGG(CAST(o.ID_ITEM_TO_BILL AS varchar(20)), ',') AS LIST
             FROM {ITB_TBL} o WITH (NOLOCK)
             WHERE o.ID_BILLING_SERVICE = w.ID_BILLING_SERVICE AND o.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
               AND CAST(o.BILLING_DATE AS date) = CAST(si.BILLING_DATE AS date) AND o.STATUS = '{ITB_ANOMALOUS}'
               AND CAST(o.INI_DATE AS date) >= CAST(w.INI_DATE AS date) AND CAST(o.END_DATE AS date) <= CAST(w.END_DATE AS date)
               AND NOT EXISTS (SELECT 1 FROM {ANOMALOUS_TBL} oa WITH (NOLOCK)
                               WHERE oa.ID_ITEM_TO_BILL = o.ID_ITEM_TO_BILL AND oa.ANOMALOUS_STATUS IN ({_st()}))) wd
{_where()}{find}
ORDER BY pf.REFERENCE, si.BILLING_DATE DESC, a.ID_ANOMALOUS DESC"""


def build_count_query() -> str:
    return f"SELECT COUNT(*) AS N\n{_core()}\n{_where()}"


def _int(v) -> int:
    try:
        return int(float(str(v)))
    except (TypeError, ValueError):
        return 0


def _twins(r: dict) -> list[dict]:
    """The other open Sanitary items of the same period and billing date: "id:status:from:to:usage,..."."""
    out = []
    for part in str(r.get("san_twins") or "").split(","):
        f = (part.strip().split(":") + [""] * 5)[:5]
        if _int(f[0]):
            out.append({"id": _int(f[0]), "status": f[1], "ini": f[2], "end": f[3], "usage": _num(f[4])})
    return out


def _span(it: dict) -> int:
    try:
        return (date.fromisoformat(it["end"]) - date.fromisoformat(it["ini"])).days
    except ValueError:
        return -1


def _covers(ini: str, end: str, it: dict) -> bool:
    return all((ini, end, it["ini"], it["end"])) and ini <= it["ini"] and it["end"] <= end


def _num(v) -> float:
    try:
        return float(str(v))
    except (TypeError, ValueError):
        return 0.0


def _day(v) -> str:
    return str(v or "")[:10]


def shape_rows(rows: list[dict]) -> list[dict]:
    """Adds: duplicate, twin_ids, action ("release" | "cancel" | ""), covered_by, unbilled_usage, water_cancel, note, fixable,
    preselect, not_fixable_why. Only one Sanitary item per account / period / billing date is ever released: the longest
    period (same period: id closest to the billed Water item), and none once another is already released."""
    for r in rows:
        witb, twins = _int(r.get("wat_itb")), _twins(r)
        me = {"id": _int(r.get("san_itb")), "ini": _day(r.get("san_ini")), "end": _day(r.get("san_end")),
              "usage": _num(r.get("san_usage"))}
        r["twin_ids"] = [t["id"] for t in twins]
        released = [t for t in twins if t["status"] != ITB_ANOMALOUS]
        keep = released[0] if released else min([me, *twins], key=lambda t: (-_span(t), abs(t["id"] - witb), t["id"]))
        r["duplicate"] = keep["id"] != me["id"]
        r["action"], r["not_fixable_why"], r["note"], r["covered_by"] = "", "", "", ""
        r["water_cancel"], r["unbilled_usage"] = [], 0
        if r["duplicate"]:
            if keep["end"] == me["end"] and _covers(keep["ini"], keep["end"], me):
                r["covered_by"] = f"Sanitary {keep['id']}"
            elif _covers(_day(r.get("wat_ini")), _day(r.get("wat_end")), me):
                r["covered_by"] = f"billed Water {witb}"
        if str(r.get("san_itb_status")) != ITB_ANOMALOUS:
            r["not_fixable_why"] = "Sanitary item is no longer anomalous"
        elif not r["duplicate"]:
            r["action"] = "release"
        elif r["covered_by"]:
            r["action"] = "cancel"
            r["water_cancel"] = [_int(x) for x in str(r.get("wat_duplicates") or "").split(",") if _int(x)]
            extra = me["usage"] - min(keep["usage"], _num(r.get("wat_usage")))
            r["unbilled_usage"] = round(extra, 3) if extra > 0.001 else 0
            r["note"] = f"period covered by {r['covered_by']}"
        else:
            r["not_fixable_why"] = f"duplicate of {keep['id']}, but its period is not covered by it or by the billed Water"
        r["fixable"] = bool(r["action"])
        r["preselect"] = r["fixable"] and not r["unbilled_usage"]
    return rows


def summarize(rows: list[dict]) -> dict:
    return {"count": len(rows), "fixable": sum(1 for r in rows if r["fixable"]),
            "release": sum(1 for r in rows if r["action"] == "release"),
            "cancel": sum(1 for r in rows if r["action"] == "cancel"),
            "with_usage": sum(1 for r in rows if r["unbilled_usage"]),
            "duplicates": sum(1 for r in rows if r["duplicate"]),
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
    out, rb, n_water = [], [], 0

    def itb(item: int, new: str) -> None:
        out.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{new}', {stamp}\n"
                   f"WHERE ID_ITEM_TO_BILL = {item} AND STATUS = '{ITB_ANOMALOUS}';")
        rb.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{ITB_ANOMALOUS}', {rstamp}\n"
                  f"WHERE ID_ITEM_TO_BILL = {item} AND STATUS = '{new}' AND UPDATE_PROGRAM = {prog};")

    if not clean:
        out.append(f"-- Known technical anomaly SANITARY - H2O notbilled (WATERNOTBI, {program}): {len(fix)} anomal(y/ies)")
        out.append("-- Water already billed, same period and billing date: Sanitary ITB 00 -> 01; anomaly -> ESTAN00005")
        out.append("-- Duplicates whose period is covered: Sanitary ITB (and extra Water ITB) 00 -> 04; anomaly -> ESTAN00005\n")
    rb.append(f"-- ROLLBACK of Known technical anomaly WATERNOTBI ({program})\n")
    for r in fix:
        aid, sitb = int(r["id_anomalous"]), int(r["san_itb"])
        old_st = format_sql_literal(str(r["anomalous_status"]))
        if not clean:
            sr = f"  SR {r.get('sr_code')}" if r.get("sr_code") else ""
            out.append(f"-- anomaly {aid}  account {r.get('account')}  NISS {r.get('san_niss')}  period "
                       f"{r.get('period_name') or r.get('id_billing_period')}  billing date {str(r.get('billing_date') or '')[:10]}{sr}"
                       f"  Water ITB {r.get('wat_itb')} billed"
                       + (f"  CANCEL duplicate, {r['note']}" if r["action"] == "cancel" else "")
                       + (f"  ** usage not billed: {r['unbilled_usage']} **" if r["unbilled_usage"] else ""))
        rb.append(f"-- anomaly {aid}")
        itb(sitb, ITB_CANCELLED if r["action"] == "cancel" else ITB_PENDING)
        for witb in r["water_cancel"]:
            n_water += 1
            itb(witb, ITB_CANCELLED)
        out.append(f"UPDATE {ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = '{ANOM_CANCELLED}', {stamp}\n"
                   f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = {old_st};\n")
        rb.append(f"UPDATE {ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = {old_st}, {rstamp}\n"
                  f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = '{ANOM_CANCELLED}' AND UPDATE_PROGRAM = {prog};\n")
    return "\n".join(out), "\n".join(rb), {"anomalies": len(fix), "released": sum(1 for r in fix if r["action"] == "release"),
        "cancelled": sum(1 for r in fix if r["action"] == "cancel"), "water_cancelled": n_water, "skipped": len(rows) - len(fix)}
