"""
Known technical anomalies (RJ, 2026-12-21) - a tab of Anomalies Statistics.

RJ: "in the anomaly menu, add a new tab, known technical anomaly, 1st variant is the water and sanitary consumption
mismatch. List all with pending anomaly of this type. List the consumption of water vs sanitary in the following
sections: ITEM_TO_BILL_XML and READING_ITEM_TO BILL, the upgrade script is to make them similar. we will follow the
ready usage in READING_ITEM_TO_BILL of water" + (asked) "full Water total" + "ITB 00 -> 01 + anomaly resolved".

Variant 1 - SANWATUSG "Sanitary and Water Consumption Mismatch Anomaly" (GCCOM_BILL_ANOMALY_COMPANY.ANOMALY_COD).
Live 2026-12-21: 23 pending (all ESTAN00009), every one the same shape:
  - the anomaly sits on the SANITARY item to bill (offered service 190, STTOBILL00): 1 GCCOM_READINGS_ITEMSTOBILL row
    (its own direct-connection reading TIPTL00005 on the sanitary NISS) with READY_USAGE 0, and an XML with one
    <consumption>0.0</consumption>;
  - the WATER item to bill of the same account and billing period (service 19) is already billed (STTOBILL07) with 2
    rows: the direct-connection reading (0) + a TIPTL00017 usage-loss reading (7 .. 57), XML with 2 <consumption>.
  The Water item is found by account (ID_PAYMENT_FORM) + offered service 19 + same ID_BILLING_PERIOD - it does NOT share
  a reading with the Sanitary item.
Fix (per anomaly): Sanitary READINGS_ITEMSTOBILL.READY_USAGE = SUM(Water READINGS_ITEMSTOBILL.READY_USAGE); the Sanitary
XML <consumption> = the same number; Sanitary item to bill STTOBILL00 -> STTOBILL01; anomaly -> ESTAN00005. Every
UPDATE is guarded on the value it expects and stamped; the rollback restores each, guarded on the new value + program.
Rows that are not the known shape (Sanitary not exactly 1 row / 1 <consumption>, no or several Water items) are listed
but kept out of the script with the reason.
Pure logic: SQL text + shaping; the caller runs it.
"""
from __future__ import annotations

import re
from typing import Iterable

from .sql_format import format_sql_literal

ANOMALY_CODE = "SANWATUSG"
PENDING_STATUSES = ("ESTAN00001", "ESTAN00002", "ESTAN00006", "ESTAN00007", "ESTAN00009")
ANOM_RESOLVED = "ESTAN00005"
ITB_ANOMALOUS, ITB_PENDING = "STTOBILL00", "STTOBILL01"
WATER_SERVICE = 19
DEFAULT_PROGRAM = "KNOWN_SANWATUSG"
DEFAULT_USER = "RMA"
ANOMALOUS_TBL = "OUC_ADMIN.GCCOM_ANOMALOUS"
ITB_TBL = "OUC_ADMIN.GCCOM_ITEMS_TO_BILL"
RIT_TBL = "OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL"
XML_TBL = "OUC_ADMIN.GCCOM_ITEMS_TO_BILL_XML"

VARIANTS = [{"id": "sanwatusg", "code": ANOMALY_CODE, "title": "Water vs Sanitary consumption mismatch",
             "desc": "Sanitary item to bill whose consumption is not the Water consumption of the same account and period."}]

_CONS = re.compile(r"<consumption>([^<]*)</consumption>")


def build_detect_query(inputs: list[str] | None = None) -> str:
    """One row per pending SANWATUSG anomaly + its Sanitary item (XML text) + the Water item(s) of the same account and
    period (XML text, reading rows aggregated). inputs = account references, NISS or anomaly ids."""
    st = ", ".join(f"'{s}'" for s in PENDING_STATUSES)
    find = ""
    if inputs:
        lst = ", ".join(format_sql_literal(t) for t in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR ss.NISS IN ({lst}) OR wss.NISS IN ({lst})"
                f" OR CAST(a.ID_ANOMALOUS AS varchar(30)) IN ({lst}))")
    return f"""
SELECT a.ID_ANOMALOUS, a.ANOMALOUS_STATUS, a.DETECTION_DATE, pf.REFERENCE AS ACCOUNT, re.FULL_NAME AS CUSTOMER,
       si.ID_BILLING_PERIOD, bp.PERIOD_NAME,
       si.ID_ITEM_TO_BILL AS SAN_ITB, si.STATUS AS SAN_ITB_STATUS, si.ID_XML AS SAN_XML_ID, sx.XML_TO_BILL AS SAN_XML,
       ss.NISS AS SAN_NISS, scs.ID_CONTRACTED_SERVICE AS SAN_CS,
       sr.N AS SAN_ROWS, sr.RU AS SAN_READY_USAGE, sr.RIT AS SAN_RIT, sr.RDG AS SAN_READING,
       w.N_W AS WATER_ITEMS, w.ID_ITEM_TO_BILL AS WAT_ITB, w.STATUS AS WAT_ITB_STATUS, w.ID_XML AS WAT_XML_ID,
       wx.XML_TO_BILL AS WAT_XML, wss.NISS AS WAT_NISS, wr.N AS WAT_ROWS, wr.RU AS WAT_READY_USAGE, wr.TYPES AS WAT_READING_TYPES
FROM {ANOMALOUS_TBL} a WITH (NOLOCK)
JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY AND c.ANOMALY_COD = '{ANOMALY_CODE}'
JOIN {ITB_TBL} si WITH (NOLOCK) ON si.ID_ITEM_TO_BILL = a.ID_ITEM_TO_BILL
LEFT JOIN {XML_TBL} sx WITH (NOLOCK) ON sx.ID_XML = si.ID_XML
JOIN GCCOM_BILLING_SERVICE sbs WITH (NOLOCK) ON sbs.ID_BILLING_SERVICE = si.ID_BILLING_SERVICE
JOIN GCCOM_CONTRACTED_SERVICE scs WITH (NOLOCK) ON scs.ID_CONTRACTED_SERVICE = sbs.ID_CONTRACTED_SERVICE
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = scs.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
OUTER APPLY (SELECT COUNT(*) AS N, SUM(r.READY_USAGE) AS RU, MIN(r.ID_READING_ITEM2BILL) AS RIT, MIN(r.ID_READING) AS RDG
             FROM {RIT_TBL} r WITH (NOLOCK) WHERE r.ID_ITEM_TO_BILL = si.ID_ITEM_TO_BILL) sr
OUTER APPLY (SELECT TOP 1 COUNT(*) OVER () AS N_W, wi.ID_ITEM_TO_BILL, wi.STATUS, wi.ID_XML, wcs.ID_SECTOR_SUPPLY
             FROM GCCOM_CONTRACTED_SERVICE wcs WITH (NOLOCK)
             JOIN GCCOM_BILLING_SERVICE wbs WITH (NOLOCK) ON wbs.ID_CONTRACTED_SERVICE = wcs.ID_CONTRACTED_SERVICE
             JOIN {ITB_TBL} wi WITH (NOLOCK) ON wi.ID_BILLING_SERVICE = wbs.ID_BILLING_SERVICE AND wi.ID_BILLING_PERIOD = si.ID_BILLING_PERIOD
             WHERE wcs.ID_PAYMENT_FORM = scs.ID_PAYMENT_FORM AND wcs.ID_OFFERED_SERVICE = {WATER_SERVICE}
               AND wi.STATUS NOT IN ('STTOBILL04')
             ORDER BY wi.CREATION_DATE DESC, wi.ID_ITEM_TO_BILL DESC) w
LEFT JOIN {XML_TBL} wx WITH (NOLOCK) ON wx.ID_XML = w.ID_XML
LEFT JOIN GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = w.ID_SECTOR_SUPPLY
OUTER APPLY (SELECT COUNT(*) AS N, SUM(r.READY_USAGE) AS RU,
                    STRING_AGG(CONCAT(g.READING_TYPE, '=', CAST(r.READY_USAGE AS varchar(40))), ', ') AS TYPES
             FROM {RIT_TBL} r WITH (NOLOCK) LEFT JOIN GCGT_RE_READING g WITH (NOLOCK) ON g.ID_READING = r.ID_READING
             WHERE r.ID_ITEM_TO_BILL = w.ID_ITEM_TO_BILL) wr
WHERE a.ANOMALOUS_STATUS IN ({st}){find}
ORDER BY a.ID_ANOMALOUS DESC"""


def build_count_query() -> str:
    """RJ 2026-12-21 "optimize it": the tab counter, filled when Anomalies Statistics opens (~0.7 s)."""
    st = ", ".join(f"'{s}'" for s in PENDING_STATUSES)
    return (f"SELECT COUNT(*) AS N FROM {ANOMALOUS_TBL} a WITH (NOLOCK)\n"
            f"JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY AND c.ANOMALY_COD = '{ANOMALY_CODE}'\n"
            f"WHERE a.ANOMALOUS_STATUS IN ({st})")


def _num(v):
    try:
        return float(str(v).replace(",", ""))
    except (TypeError, ValueError):
        return None


def cons_text(v: float) -> str:
    """Number as the XML writes it: 22.338, 7.0 (at least one decimal, no trailing zeros beyond that)."""
    s = f"{float(v):.6f}".rstrip("0")
    return s + "0" if s.endswith(".") else s


def num_sql(v: float) -> str:
    s = f"{float(v):.6f}".rstrip("0").rstrip(".")
    return s or "0"


def shape_rows(rows: list[dict]) -> list[dict]:
    for r in rows:
        san_nodes = _CONS.findall(str(r.get("san_xml") or ""))
        wat_nodes = _CONS.findall(str(r.get("wat_xml") or ""))
        r["san_xml_nodes"] = san_nodes
        r["wat_xml_nodes"] = wat_nodes
        r["san_xml_cons"] = sum(_num(x) or 0 for x in san_nodes)
        r["wat_xml_cons"] = sum(_num(x) or 0 for x in wat_nodes)
        r.pop("san_xml", None); r.pop("wat_xml", None)
        su, wu = _num(r.get("san_ready_usage")) or 0.0, _num(r.get("wat_ready_usage"))
        r["san_ready_num"], r["wat_ready_num"] = su, wu
        r["target"] = wu
        r["diff"] = None if wu is None else round(wu - su, 6)
        why = []
        if not r.get("wat_itb"):
            why.append("no Water item to bill for this account and period")
        elif int(_num(r.get("water_items")) or 0) > 1:
            why.append(f"{int(_num(r.get('water_items')))} Water items to bill in the period - check by hand")
        if int(_num(r.get("san_rows")) or 0) != 1:
            why.append(f"Sanitary item has {int(_num(r.get('san_rows')) or 0)} reading rows (expected 1)")
        if len(san_nodes) != 1:
            why.append(f"Sanitary XML has {len(san_nodes)} <consumption> nodes (expected 1)")
        if str(r.get("san_itb_status")) != ITB_ANOMALOUS:
            why.append(f"Sanitary item is {r.get('san_itb_status')}, not {ITB_ANOMALOUS}")
        r["fixable"] = not why
        r["not_fixable_why"] = "; ".join(why)
        r["matches"] = wu is not None and abs(wu - su) < 1e-6 and abs((r["wat_xml_cons"]) - r["san_xml_cons"]) < 1e-6
    return rows


def summarize(rows: list[dict]) -> dict:
    return {"count": len(rows), "fixable": sum(1 for r in rows if r["fixable"]),
            "accounts": len({r.get("account") for r in rows}),
            "periods": sorted({str(r.get("period_name") or r.get("id_billing_period")) for r in rows}),
            "water_total": round(sum(r["wat_ready_num"] or 0 for r in rows), 3)}


def build_script(rows: list[dict], *, program: str = DEFAULT_PROGRAM, user: str = DEFAULT_USER,
                 clean: bool = False) -> tuple[str, str, dict]:
    """(script, rollback, counts) for the fixable rows."""
    fix = [r for r in rows if r.get("fixable")]
    if not fix:
        raise ValueError("None of the selected anomalies can be fixed automatically (see the reason column).")
    usr, prog, rprog = format_sql_literal(user), format_sql_literal(program), format_sql_literal(program + " ROLLBACK")
    stamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {prog}"
    rstamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {rprog}"
    out, rb = [], []
    if not clean:
        out.append(f"-- Known technical anomaly SANWATUSG - Water vs Sanitary consumption mismatch ({program}): {len(fix)} anomal(y/ies)")
        out.append("-- Sanitary READINGS_ITEMSTOBILL.READY_USAGE + XML <consumption> = Water READY_USAGE total; Sanitary ITB 00 -> 01; anomaly -> ESTAN00005\n")
    rb.append(f"-- ROLLBACK of Known technical anomaly SANWATUSG ({program})\n")
    for r in fix:
        aid, sitb, rit, xid = int(r["id_anomalous"]), int(r["san_itb"]), int(r["san_rit"]), int(r["san_xml_id"])
        old_ru, new_ru = r["san_ready_num"], r["target"]
        old_x, new_x = r["san_xml_nodes"][0], cons_text(new_ru)
        if not clean:
            out.append(f"-- anomaly {aid}  account {r.get('account')}  period {r.get('period_name') or r.get('id_billing_period')}: "
                       f"Water ITB {r.get('wat_itb')} = {num_sql(new_ru)} ({r.get('wat_reading_types') or ''}); "
                       f"Sanitary ITB {sitb} = {num_sql(old_ru)} / XML {old_x}")
        out.append(f"UPDATE {RIT_TBL}\nSET READY_USAGE = {num_sql(new_ru)}, {stamp}\n"
                   f"WHERE ID_READING_ITEM2BILL = {rit} AND ID_ITEM_TO_BILL = {sitb} AND READY_USAGE = {num_sql(old_ru)};")
        out.append(f"UPDATE {XML_TBL}\nSET XML_TO_BILL = REPLACE(XML_TO_BILL, '<consumption>{old_x}</consumption>', "
                   f"'<consumption>{new_x}</consumption>'), {stamp}\n"
                   f"WHERE ID_XML = {xid} AND XML_TO_BILL LIKE '%<consumption>{old_x}</consumption>%';")
        out.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{ITB_PENDING}', {stamp}\n"
                   f"WHERE ID_ITEM_TO_BILL = {sitb} AND STATUS = '{ITB_ANOMALOUS}';")
        out.append(f"UPDATE {ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = '{ANOM_RESOLVED}', {stamp}\n"
                   f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = {format_sql_literal(str(r['anomalous_status']))};\n")
        rb.append(f"-- anomaly {aid}")
        rb.append(f"UPDATE {RIT_TBL}\nSET READY_USAGE = {num_sql(old_ru)}, {rstamp}\n"
                  f"WHERE ID_READING_ITEM2BILL = {rit} AND READY_USAGE = {num_sql(new_ru)} AND UPDATE_PROGRAM = {prog};")
        rb.append(f"UPDATE {XML_TBL}\nSET XML_TO_BILL = REPLACE(XML_TO_BILL, '<consumption>{new_x}</consumption>', "
                  f"'<consumption>{old_x}</consumption>'), {rstamp}\n"
                  f"WHERE ID_XML = {xid} AND UPDATE_PROGRAM = {prog} AND XML_TO_BILL LIKE '%<consumption>{new_x}</consumption>%';")
        rb.append(f"UPDATE {ITB_TBL}\nSET STATUS = '{ITB_ANOMALOUS}', {rstamp}\n"
                  f"WHERE ID_ITEM_TO_BILL = {sitb} AND STATUS = '{ITB_PENDING}' AND UPDATE_PROGRAM = {prog};")
        rb.append(f"UPDATE {ANOMALOUS_TBL}\nSET ANOMALOUS_STATUS = {format_sql_literal(str(r['anomalous_status']))}, {rstamp}\n"
                  f"WHERE ID_ANOMALOUS = {aid} AND ANOMALOUS_STATUS = '{ANOM_RESOLVED}' AND UPDATE_PROGRAM = {prog};\n")
    return "\n".join(out), "\n".join(rb), {"anomalies": len(fix), "skipped": len(rows) - len(fix)}
