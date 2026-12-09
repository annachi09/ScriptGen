"""
Reading Discrepancies - case 3 "Active / reactive split" (RJ 2026-12-09).

RJ: "in reading descrepancies, add a new case, Ele Active reactive reading, 1 is sent to bill, 1 anomalous for the same
period and sector supply, same reading date. cycle reading".

Electricity sector supply (GCCOM_SECTOR_SUPPLY.ID_SECTOR = 1), two CYCLE readings (READING_TYPE TIPTL00003) of the
same ID_SECTOR_SUPPLY, ID_BILLING_PERIOD and reading date (date only): one Active Energy (USAGE_TYPE TPCONS0001), one
Reactive Energy (TPCONS0002); one of them Sent to bill (6000STSRED), the other Anomalous consumption (5000STSRED).
Both directions are listed (SENT_USAGE says which one went to bill).
Account = the electricity contracted service (offered service 1) on that sector supply that started on/before the reading
date (latest one). ITB = the Sent-to-bill reading's GCCOM_READINGS_ITEMSTOBILL row.
Live 2026-12-09: 4 pairs, all reactive Sent to bill + active Anomalous, period 10000000234 (readings 2026-05-19..21)
- e.g. sector supply 20032887 (ALIA SCHOOL, 1100704061): active 338 -> 407 (69, ready 34,500) anomalous, reactive 6 -> 6
sent to bill (ITB 1036106610). ~1.7 s.
Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

SECTOR_ELECTRICITY = 1
OFFERED_ELECTRICITY = 1
READING_TYPE_CYCLE = "TIPTL00003"
USAGE_ACTIVE = "TPCONS0001"
USAGE_REACTIVE = "TPCONS0002"
USAGE_NAMES = {USAGE_ACTIVE: "Active", USAGE_REACTIVE: "Reactive"}
STATUS_SENT_TO_BILL = "6000STSRED"
STATUS_ANOMALOUS = "5000STSRED"


def build_query(inputs: list[str] | None = None) -> str:
    find = ""
    if inputs:
        lst = ", ".join("'" + str(x).replace("'", "''") + "'" for x in inputs)
        find = (f"\n  AND (ss.NISS IN ({lst}) OR CAST(s.ID_SECTOR_SUPPLY AS varchar(30)) IN ({lst})"
                f" OR CAST(ss.ID_SUPPLY AS varchar(30)) IN ({lst}) OR acc.REFERENCE IN ({lst})"
                f" OR CAST(s.ID_READING AS varchar(30)) IN ({lst}) OR CAST(a.ID_READING AS varchar(30)) IN ({lst}))")
    return f"""
WITH c AS (
  SELECT r.ID_READING, r.ID_SECTOR_SUPPLY, r.ID_BILLING_PERIOD, CAST(r.READING_DATE AS date) AS READ_DAY, r.READING_DATE,
         r.READING_PREV_DATE, r.USAGE_TYPE, r.READ_STATUS, r.VALUE, r.PREV_VALUE, r.READING_USAGE, r.CORRECTED_USAGE,
         r.READY_USAGE, r.ID_DEVICE, r.UPDATE_DATE, r.UPDATE_PROGRAM
  FROM OUC_COMMON_ADMIN.GCGT_RE_READING r WITH (NOLOCK)
  JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY xs WITH (NOLOCK)
       ON xs.ID_SECTOR_SUPPLY = r.ID_SECTOR_SUPPLY AND xs.ID_SECTOR = {SECTOR_ELECTRICITY}
  WHERE r.READING_TYPE = '{READING_TYPE_CYCLE}' AND r.USAGE_TYPE IN ('{USAGE_ACTIVE}', '{USAGE_REACTIVE}')
    AND r.READ_STATUS IN ('{STATUS_SENT_TO_BILL}', '{STATUS_ANOMALOUS}'))
SELECT s.ID_SECTOR_SUPPLY, ss.NISS, ss.ID_SUPPLY, s.ID_BILLING_PERIOD, bp.DESCRIPTION AS BILLING_PERIOD, s.READ_DAY,
       acc.REFERENCE, acc.ID_PAYMENT_FORM, acc.ID_CONTRACTED_SERVICE, acc.CS_STATUS, acc.CUSTOMER_NAME,
       s.ID_READING AS SENT_ID_READING, s.USAGE_TYPE AS SENT_USAGE, s.READING_PREV_DATE AS SENT_PREV_DATE, s.READING_DATE AS SENT_DATE,
       s.PREV_VALUE AS SENT_PREV_VALUE, s.VALUE AS SENT_VALUE, s.READING_USAGE AS SENT_READING_USAGE, s.READY_USAGE AS SENT_READY_USAGE,
       itb.ID_ITEM_TO_BILL AS SENT_ITB,
       a.ID_READING AS ANOM_ID_READING, a.USAGE_TYPE AS ANOM_USAGE, a.READING_PREV_DATE AS ANOM_PREV_DATE, a.READING_DATE AS ANOM_DATE,
       a.PREV_VALUE AS ANOM_PREV_VALUE, a.VALUE AS ANOM_VALUE, a.READING_USAGE AS ANOM_READING_USAGE,
       a.CORRECTED_USAGE AS ANOM_CORRECTED_USAGE, a.READY_USAGE AS ANOM_READY_USAGE, a.UPDATE_DATE AS ANOM_UPDATE_DATE,
       a.UPDATE_PROGRAM AS ANOM_UPDATE_PROGRAM
FROM c s
JOIN c a ON a.ID_SECTOR_SUPPLY = s.ID_SECTOR_SUPPLY AND a.ID_BILLING_PERIOD = s.ID_BILLING_PERIOD AND a.READ_DAY = s.READ_DAY
        AND a.USAGE_TYPE <> s.USAGE_TYPE AND a.READ_STATUS = '{STATUS_ANOMALOUS}'
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = s.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = s.ID_BILLING_PERIOD
OUTER APPLY (
  SELECT TOP 1 pf.REFERENCE, cs.ID_PAYMENT_FORM, cs.ID_CONTRACTED_SERVICE, cs.STATUS AS CS_STATUS, re.FULL_NAME AS CUSTOMER_NAME
  FROM GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK)
  JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = cs.ID_PAYMENT_FORM
  LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
  WHERE cs.ID_SECTOR_SUPPLY = s.ID_SECTOR_SUPPLY AND cs.ID_OFFERED_SERVICE = {OFFERED_ELECTRICITY}
    AND CAST(cs.FROM_DATE AS date) <= s.READ_DAY
  ORDER BY cs.FROM_DATE DESC) acc
OUTER APPLY (
  SELECT TOP 1 rit.ID_ITEM_TO_BILL FROM OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL rit WITH (NOLOCK)
  WHERE rit.ID_READING = s.ID_READING ORDER BY rit.ID_ITEM_TO_BILL DESC) itb
WHERE s.READ_STATUS = '{STATUS_SENT_TO_BILL}'{find}
ORDER BY s.ID_BILLING_PERIOD DESC, s.READ_DAY DESC, s.ID_SECTOR_SUPPLY
"""


def shape_rows(rows: list[dict]) -> list[dict]:
    for r in rows:
        r["sent_usage_name"] = USAGE_NAMES.get(r.get("sent_usage"), r.get("sent_usage") or "")
        r["anom_usage_name"] = USAGE_NAMES.get(r.get("anom_usage"), r.get("anom_usage") or "")
    return rows
