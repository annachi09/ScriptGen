"""
Dunning (RJ, 2026-12-06).

RJ: "create a new menu for Dunning, create a dashboard, a graph KPI for the last 7 days. and use this for details"
+ his report query (Jasper, $P!{Date_From} / $P!{Date_To}): CSD (collections) disconnection work orders for
non-payment generated in a date window, with meter, account, customer, signal (payment form type), meter read mode,
status, balance, subsidized tariff, nationality and the RS code.

Work order types (GCGT_WO_TIPOLOGY, read live 2026-12-06):
  FOCSD...  field disconnection for non-payment - E = Electricity, W = Water; ME = measured, NM = non measured,
            NET = net metering; 07 / 08 / 19 = the disconnection variant of the type
  ROCSD...  remote (smart meter) Electricity disconnection
Statuses seen (GCGT_WO_ACTIVITY_STATUS): Resolved ACTSTA0014, Cancelled ACTSTA0003, Interrupted ACTSTA0023 and the
still-open ones Scheduled 0004, Sent 0010, In APP 0009, On Field 0024, In External System 0025.

Same rows / columns as RJ's query, rewritten for speed (no row-by-row repeats):
  - latest contracted service of the supply (TOP 1 ... ORDER BY END_DATE DESC) read ONCE (OUTER APPLY lcs) instead
    of 9 times; the customer of that contract's payment form once (lcust).
  - RS code: RJ's COALESCE of 3 lookups = config row for (exceptional tariff, sector, segment) where NATIONALITY = '18'
    when the customer is '18', else NATIONALITY IS NULL (any non-null customer nationality) - one OUTER APPLY TOP 1
    with the '18' row first. (His 2nd and 3rd branches together = "NATIONALITY IS NULL and customer nationality not
    null".)
  - Meter type (READMODE attribute) and Balance as OUTER APPLY (TOP 1 for the meter type: the scalar subquery would
    fail on a duplicate).
  - The duplicate join of GCCD_RELATIONSHIP (r / RE, same row) is one join.
RJ 2026-12-28 "how many are without meter?" -> "add them": the meter is a LEFT JOIN (his report query inner-joined it), so
non measured water work orders (FOCSDWNM08 / FOCSDWNM28, no ID_DEVICE) are listed and counted too, with no meter number.
Live, 30 days: disconnection 3,082 -> 3,101, termination 1,377 -> 1,662 (109 of the 285 added are still open).
Pure logic: builds SELECT text only. Read only (Monitor).
"""
from __future__ import annotations

import datetime as _dt

from .search_inputs import sql_list

TIPOLOGIES = ("FOCSDEME07", "FOCSDEME19", "FOCSDENM07", "FOCSDENM19", "FOCSDNET07", "FOCSDNET19",
              "FOCSDWME08", "FOCSDWME19", "FOCSDWNM08", "FOCSDWNM19", "ROCSDEME07", "ROCSDNET07")

# RJ 2026-12-20: "for the dunning, create a new dashboard for Termination due to non payment, same format for the
# Disconnection but this time the WO generated are : (...)". Same query / KPIs / graph, only the work-order types differ.
TERMINATION_TIPOLOGIES = ("FOCSDEME28", "FOCSDENM28", "FOCSDNET28", "FOCSDWME28", "FOCSDWME41", "FOCSDWNM28",
                          "NECSDEME28", "RNCSDEME28", "ROCSDEME28", "ROCSDNET28")
KINDS = {"disconnection": TIPOLOGIES, "termination": TERMINATION_TIPOLOGIES}
KIND_LABEL = {"disconnection": "Disconnection", "termination": "Termination"}


def tipologies(kind: str | None) -> tuple[str, ...]:
    k = (kind or "disconnection").lower()
    if k not in KINDS:
        raise ValueError("kind must be disconnection or termination.")
    return KINDS[k]


# status code -> group shown on the dashboard
STATUS_GROUP = {"ACTSTA0014": "resolved", "ACTSTA0003": "cancelled", "ACTSTA0023": "interrupted"}
GROUP_LABEL = {"resolved": "Resolved", "open": "Open", "interrupted": "Interrupted", "cancelled": "Cancelled"}
NATIONALITY_LOCAL = "18"
MAX_DAYS = 92


def window(date_from: str | None, date_to: str | None, days: int = 7) -> tuple[_dt.date, _dt.date]:
    """(from, to) both INCLUSIVE. Default = the last `days` days up to today."""
    today = _dt.date.today()
    d_to = _dt.date.fromisoformat(date_to) if date_to else today
    d_from = _dt.date.fromisoformat(date_from) if date_from else d_to - _dt.timedelta(days=max(1, days) - 1)
    if d_from > d_to:
        d_from, d_to = d_to, d_from
    if (d_to - d_from).days + 1 > MAX_DAYS:
        raise ValueError(f"Max {MAX_DAYS} days per scan.")
    return d_from, d_to


def build_details_query(d_from: _dt.date, d_to: _dt.date, inputs: list[str] | None = None,
                        kind: str = "disconnection") -> str:
    """RJ's report query for GENERATION_DATE in [d_from, d_to] (dates inclusive). inputs narrow it to work orders /
    accounts / meter numbers."""
    end_excl = d_to + _dt.timedelta(days=1)
    types = tipologies(kind)
    find = ""
    if inputs:
        lst = sql_list(inputs)
        find = (f"\n  AND (PF.REFERENCE IN ({lst}) OR MED.SERIAL_NUM IN ({lst})"
                f" OR CAST(FA.ID_FIELD_ACTIVITY AS varchar(30)) IN ({lst}))")
    return f"""-- Dunning: CSD {(kind or 'disconnection').lower()} work orders generated {d_from:%Y-%m-%d} .. {d_to:%Y-%m-%d} (RJ's report query, optimized)
SELECT
  FA.ID_SECTOR_SUPPLY,
  FA.ID_FIELD_ACTIVITY AS Work_Order,
  FA.COD_TIPOLOGY,
  TIP.DESCRIPTION AS Type,
  FA.GENERATION_DATE AS Generation_Date,
  FA.REQUEST_EXECUTION_DATE AS Request_Time,
  FA.EXECUTION_LAST_DATE AS Execution_Time,
  MED.SERIAL_NUM AS Meter_Number,
  PF.REFERENCE AS Account_No,
  RE.FULL_NAME AS CUSTOMER_NAME,
  PFT.DESCRIPTION AS signal,
  mt.NAME_TYPE AS Meter_Type,
  FA.COD_STATUS_DEVELOP AS STATUS_CODE,
  ST.DESCRIPTION AS Status,
  COALESCE(bal.pending, 0) + COALESCE(rem.remaining, 0) AS Balance,
  CASE WHEN EXISTS (SELECT 1 FROM GCCOM_CONTRACTED_SERVICE cs
                    WHERE cs.ID_PAYMENT_FORM = PF.ID_PAYMENT_FORM
                      AND cs.STATUS IN ('ESTSC00002', 'ESTSC00003', 'ESTSC00007')
                      AND cs.COD_EXCTARIFF IN ('EXCTARIF01', 'EXCTARIF02'))
       THEN 'Tariff Subsidized' ELSE 'Tariff not Subsidized' END AS subsidized,
  GEOC.NAME_TYPE AS Nationality,
  rs.rscode
FROM GCGT_WO_FIELD_ACTIVITY FA
JOIN GCGT_WO_TIPOLOGY TIP ON TIP.COD_TIPOLOGY = FA.COD_TIPOLOGY
LEFT JOIN GCGT_ME_DEVICE MED ON MED.ID_DEVICE = FA.ID_DEVICE
JOIN GCCOM_PAYMENT_FORM PF ON PF.ID_PAYMENT_FORM = FA.ID_PAYMENT_FORM
JOIN GCCD_RELATIONSHIP RE ON RE.ID_RELATIONSHIP = PF.ID_CUSTOMER
JOIN GCCOM_PAYMENT_FORM_TYPE PFT ON PFT.COD_DEVELOP = PF.COD_TYPE
JOIN GCCOM_SECTOR_SUPPLY SS ON SS.ID_SECTOR_SUPPLY = FA.ID_SECTOR_SUPPLY
JOIN GCCOM_GEO_COUNTRY GEOC ON GEOC.ID_GEO_COUNTRY = RE.NATIONALITY
JOIN GCGT_WO_ACTIVITY_STATUS ST ON ST.COD_DEVELOP = FA.COD_STATUS_DEVELOP
OUTER APPLY (SELECT TOP 1 av.NAME_TYPE FROM GCGT_ME_DEVICE_ATTRIBUTE da
             JOIN GCGT_ATTRIBUTE_VALUES av ON av.COD_DEVELOP = da.VALUE
             WHERE da.COD_MASTER_ATTRIBUTE = 'READMODE' AND da.ID_DEVICE = MED.ID_DEVICE) mt
OUTER APPLY (SELECT -1 * SUM(b2.PENDING_AMOUNT) AS pending FROM GCCOM_BILL b2
             WHERE b2.ID_PAYMENT_FORM = PF.ID_PAYMENT_FORM
               AND b2.COLLECTION_STATUS NOT IN ('ESTFAC8812')
               AND b2.BILLING_STATUS NOT IN ('ESTFAC0007', 'ESTFAC0008', 'ESTFAC0015', 'ESTFAC0016', 'ESTFAC0031')) bal
OUTER APPLY (SELECT SUM(r.REMAINING_AMOUNT) AS remaining FROM GCCB_REMAINING_AMOUNT r
             WHERE r.ID_PAYMENT_FORM = PF.ID_PAYMENT_FORM AND r.COD_MANAGEMENT_STATE = 'ESTSOB0001') rem
OUTER APPLY (SELECT TOP 1 CS.COD_EXCTARIFF, CS.BILLING_CLASS, CS.ID_PAYMENT_FORM FROM GCCOM_CONTRACTED_SERVICE CS
             WHERE CS.ID_SECTOR_SUPPLY = SS.ID_SECTOR_SUPPLY ORDER BY CS.END_DATE DESC) lcs
OUTER APPLY (SELECT TOP 1 R2.NATIONALITY FROM GCCOM_PAYMENT_FORM P2
             JOIN GCCD_RELATIONSHIP R2 ON R2.ID_RELATIONSHIP = P2.ID_CUSTOMER
             WHERE P2.ID_PAYMENT_FORM = lcs.ID_PAYMENT_FORM) lcust
OUTER APPLY (SELECT TOP 1 CONCAT(RSCO.RSC_CODE, ' - ', RSCO.RSC_CODE_DESC) AS rscode
             FROM GCCOM_RSCODE_CONFIGURATION RSCO
             WHERE RSCO.EXCEPTIONAL_TARIFF = lcs.COD_EXCTARIFF AND RSCO.ID_SECTOR = SS.ID_SECTOR
               AND RSCO.ID_SEGMENT = lcs.BILLING_CLASS AND lcust.NATIONALITY IS NOT NULL
               AND ((RSCO.NATIONALITY = '{NATIONALITY_LOCAL}' AND lcust.NATIONALITY = '{NATIONALITY_LOCAL}')
                    OR RSCO.NATIONALITY IS NULL)
             ORDER BY CASE WHEN RSCO.NATIONALITY = '{NATIONALITY_LOCAL}' THEN 0 ELSE 1 END) rs
WHERE FA.GENERATION_DATE >= '{d_from:%Y-%m-%d}' AND FA.GENERATION_DATE < '{end_excl:%Y-%m-%d}'
  AND FA.COD_TIPOLOGY IN ({sql_list(list(types))}){find}
ORDER BY FA.GENERATION_DATE DESC, FA.ID_FIELD_ACTIVITY DESC"""


def _service(code: str) -> str:
    c = (code or "").upper()
    return "Water" if c[5:6] == "W" else "Electricity"


def _channel(code: str) -> str:
    return "Remote" if (code or "").upper().startswith("R") else "Field"


def _money(v) -> float:
    try:
        return round(float(v or 0), 2)
    except (TypeError, ValueError):
        return 0.0


def shape_rows(rows: list[dict]) -> list[dict]:
    out = []
    for r in rows:
        code = str(r.get("cod_tipology") or "")
        gen = r.get("generation_date")
        day = str(gen)[:10] if gen else ""
        st = str(r.get("status_code") or "")
        out.append({
            "id_sector_supply": r.get("id_sector_supply"), "work_order": r.get("work_order"), "cod_tipology": code,
            "type": r.get("type"), "service": _service(code), "channel": _channel(code),
            "generation_date": str(gen or "")[:19], "day": day,
            "request_time": str(r.get("request_time") or "")[:19], "execution_time": str(r.get("execution_time") or "")[:19],
            "meter_number": r.get("meter_number"), "account_no": r.get("account_no"), "customer_name": r.get("customer_name"),
            "signal": r.get("signal"), "meter_type": r.get("meter_type"), "status_code": st, "status": r.get("status"),
            "status_group": STATUS_GROUP.get(st, "open"), "balance": _money(r.get("balance")),
            "subsidized": r.get("subsidized"), "nationality": r.get("nationality"), "rscode": r.get("rscode"),
        })
    return out


def summarize(rows: list[dict], d_from: _dt.date, d_to: _dt.date) -> dict:
    """KPI totals + one point per day (every day of the window, 0 when none) per status group / service / channel."""
    days = [(d_from + _dt.timedelta(days=i)).isoformat() for i in range((d_to - d_from).days + 1)]
    series = {d: {"day": d, "total": 0, "resolved": 0, "open": 0, "interrupted": 0, "cancelled": 0,
                  "electricity": 0, "water": 0, "remote": 0, "field": 0} for d in days}
    tot = {"total": 0, "resolved": 0, "open": 0, "interrupted": 0, "cancelled": 0, "electricity": 0, "water": 0,
           "remote": 0, "field": 0, "subsidized": 0}
    acct_bal, by_type, by_status = {}, {}, {}
    for r in rows:
        p = series.get(r["day"])
        for bucket in (p, tot):
            if bucket is None:
                continue
            bucket["total"] += 1
            bucket[r["status_group"]] += 1
            bucket[r["service"].lower()] += 1
            bucket[r["channel"].lower()] += 1
        if r.get("subsidized") == "Tariff Subsidized":
            tot["subsidized"] += 1
        if r.get("account_no") is not None:
            acct_bal[r["account_no"]] = r["balance"]     # balance is per account: count it once
        by_type[r["type"] or r["cod_tipology"]] = by_type.get(r["type"] or r["cod_tipology"], 0) + 1
        by_status[r["status"] or r["status_code"]] = by_status.get(r["status"] or r["status_code"], 0) + 1
    tot["accounts"] = len(acct_bal)
    tot["balance"] = round(sum(acct_bal.values()), 2)                       # negative = customers owe
    tot["debt"] = round(-sum(v for v in acct_bal.values() if v < 0), 2)
    tot["debtors"] = sum(1 for v in acct_bal.values() if v < 0)
    closed = tot["total"] - tot["cancelled"]
    tot["resolved_rate"] = round(100.0 * tot["resolved"] / closed, 1) if closed else None
    return {"totals": tot, "series": list(series.values()),
            "by_type": sorted(({"label": k, "count": v} for k, v in by_type.items()), key=lambda x: -x["count"]),
            "by_status": sorted(({"label": k, "count": v} for k, v in by_status.items()), key=lambda x: -x["count"])}
