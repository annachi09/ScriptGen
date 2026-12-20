"""
TNB Dashboard - Case 8 "Account with only cancelled contracts" (RJ 2026-12-09).

RJ: "For TNB, create a new case, Account with Only cancelled contracted service for each offered service. List the
account and the sector supply under it, when was created and cancelled".

Per account (GCCOM_CONTRACTED_SERVICE.ID_PAYMENT_FORM) and offered service (1 Electricity, 19 Water, 190 Sanitary,
176 Rate, ...): every contracted service of that service on the account is Cancelled (ESTSC00005) - none Pending /
Active / Pending termination / Terminated / Suspended. One row per cancelled contract = per sector supply under it.
  Created   = CREATION_DATE (business date; CREATE_DATE is the record's insert, 2023-02-03 for migrated contracts).
  Cancelled = OUC_ADMIN.GCCOM_HIST_STATUS_CS latest ESTSC00005 row (CHANGE_STATUS_DATE + who / program), else
              DROP_DATE, else END_DATE when not 2999-12-31, else the record's UPDATE_DATE - CANCEL_DATE_SRC says which.
Flags: ACCT_ALL_CANCELLED = the account has no non-cancelled contract on any service; N_TNB_RCCS / LAST_TNB_RCCS =
TNB RCCS (5164COMTYP / 5163COMTYP) raised on the account; SUPPLY_LIVE_REF = the account holding a non-cancelled
contract of the same service on that sector supply now (supply moved on).
Live 2026-12-09: 40,352 contracts / 17,191 accounts (13,217 with every contract cancelled); 38,567 contracts whose supply is now
live on another account (1,785 not); 117 accounts with a TNB RCCS; cancel date from the status history on 39,064.
~13 s. NO ORDER BY in SQL: with it the plan went to 274 s -
server.py sorts (shape_rows).
Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

CS_CANCELLED = "ESTSC00005"
TNB_RCCS_TYPES = ("5164COMTYP", "5163COMTYP")
OPEN_END = "2999-12-31"
CS_STATUS_NAMES = {"ESTSC00001": "Pending", "ESTSC00002": "Active", "ESTSC00003": "Pending termination",
                   "ESTSC00004": "Terminated", "ESTSC00005": "Cancelled", "ESTSC00007": "Suspended"}


def build_query(inputs: list[str] | None = None) -> str:
    types = ", ".join(f"'{t}'" for t in TNB_RCCS_TYPES)
    find = ""
    if inputs:
        lst = ", ".join("'" + str(x).replace("'", "''") + "'" for x in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR CAST(cs.ID_PAYMENT_FORM AS varchar(30)) IN ({lst})"
                f" OR ss.NISS IN ({lst}) OR CAST(ss.ID_SUPPLY AS varchar(30)) IN ({lst})"
                f" OR CAST(cs.ID_SECTOR_SUPPLY AS varchar(30)) IN ({lst}))")
    return f"""
WITH g AS (   -- account + offered service whose contracts are ALL cancelled
  SELECT ID_PAYMENT_FORM, ID_OFFERED_SERVICE, COUNT(*) AS N_CONTRACTS
  FROM GCCOM_CONTRACTED_SERVICE WITH (NOLOCK)
  GROUP BY ID_PAYMENT_FORM, ID_OFFERED_SERVICE
  HAVING SUM(CASE WHEN STATUS = '{CS_CANCELLED}' THEN 0 ELSE 1 END) = 0),
live AS (SELECT DISTINCT ID_PAYMENT_FORM FROM GCCOM_CONTRACTED_SERVICE WITH (NOLOCK) WHERE STATUS <> '{CS_CANCELLED}'),
tnb AS (
  SELECT c.ID_ACCOUNT, COUNT(*) AS N_TNB_RCCS, MAX(c.COD_REF_COMPLAINT) AS LAST_TNB_RCCS,
         MAX(c.CREATE_DATE) AS LAST_TNB_RCCS_DATE   -- RJ 2026-12-20: RCCS creation date on every TNB case
  FROM GCCC_COMPLAINT c WITH (NOLOCK)
  JOIN OUC_ADMIN.GCCC_COMPLAINT_TYPE t ON t.ID_COMPLAINT_TYPE = c.ID_COMPLAINT_TYPE AND t.COD_DEVELOP IN ({types})
  GROUP BY c.ID_ACCOUNT)
SELECT pf.REFERENCE, cs.ID_PAYMENT_FORM, re.FULL_NAME AS CUSTOMER_NAME,
       cs.ID_OFFERED_SERVICE, os.NAME_TYPE AS OFFERED_SERVICE, g.N_CONTRACTS,
       cs.ID_CONTRACTED_SERVICE, cs.ID_SECTOR_SUPPLY, ss.NISS, ss.ID_SUPPLY,
       cs.CREATION_DATE, cs.FROM_DATE, cs.DROP_DATE, cs.DROP_REASON, cs.UPDATE_DATE,
       COALESCE(hc.CHANGE_STATUS_DATE, cs.DROP_DATE, CASE WHEN cs.END_DATE < '{OPEN_END}' THEN cs.END_DATE END, cs.UPDATE_DATE) AS CANCEL_DATE,
       CASE WHEN hc.CHANGE_STATUS_DATE IS NOT NULL THEN 'status history' WHEN cs.DROP_DATE IS NOT NULL THEN 'drop date'
            WHEN cs.END_DATE < '{OPEN_END}' THEN 'end date' ELSE 'last update' END AS CANCEL_DATE_SRC,
       COALESCE(hc.UPDATE_PROGRAM, cs.UPDATE_PROGRAM) AS CANCEL_PROGRAM, COALESCE(hc.UPDATE_USER, cs.UPDATE_USER) AS CANCEL_USER,
       CASE WHEN live.ID_PAYMENT_FORM IS NULL THEN 1 ELSE 0 END AS ACCT_ALL_CANCELLED,
       ISNULL(tnb.N_TNB_RCCS, 0) AS N_TNB_RCCS, tnb.LAST_TNB_RCCS, tnb.LAST_TNB_RCCS_DATE,
       sl.REFERENCE AS SUPPLY_LIVE_REF, sl.STATUS AS SUPPLY_LIVE_STATUS
FROM g
JOIN GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK)
     ON cs.ID_PAYMENT_FORM = g.ID_PAYMENT_FORM AND cs.ID_OFFERED_SERVICE = g.ID_OFFERED_SERVICE
LEFT JOIN live ON live.ID_PAYMENT_FORM = g.ID_PAYMENT_FORM
LEFT JOIN tnb ON tnb.ID_ACCOUNT = g.ID_PAYMENT_FORM
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = cs.ID_PAYMENT_FORM
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = cs.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_COMPANY_OFFERED_SERVICE os ON os.ID_OFFERED_SERVICE = cs.ID_OFFERED_SERVICE
OUTER APPLY (
  SELECT TOP 1 h.CHANGE_STATUS_DATE, h.UPDATE_PROGRAM, h.UPDATE_USER
  FROM OUC_ADMIN.GCCOM_HIST_STATUS_CS h WITH (NOLOCK)
  WHERE h.ID_CONTRACTED_SERVICE = cs.ID_CONTRACTED_SERVICE AND h.COD_STATUS = '{CS_CANCELLED}'
  ORDER BY h.CHANGE_STATUS_DATE DESC, h.ID_HIST_STATUS_CS DESC) hc
OUTER APPLY (
  SELECT TOP 1 lpf.REFERENCE, l.STATUS
  FROM GCCOM_CONTRACTED_SERVICE l WITH (NOLOCK)
  JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM lpf WITH (NOLOCK) ON lpf.ID_PAYMENT_FORM = l.ID_PAYMENT_FORM
  WHERE l.ID_SECTOR_SUPPLY = cs.ID_SECTOR_SUPPLY AND l.ID_OFFERED_SERVICE = cs.ID_OFFERED_SERVICE
    AND l.STATUS <> '{CS_CANCELLED}' AND l.ID_PAYMENT_FORM <> cs.ID_PAYMENT_FORM
  ORDER BY l.FROM_DATE DESC) sl
WHERE 1 = 1{find}
"""


def shape_rows(rows: list[dict]) -> list[dict]:
    """Sort (fully-cancelled accounts first, then account, service, created) + readable status. The SQL has no
    ORDER BY on purpose (see the module note)."""
    for r in rows:
        r["supply_live_status_name"] = CS_STATUS_NAMES.get(r.get("supply_live_status"), r.get("supply_live_status") or "")
    rows.sort(key=lambda r: (0 if str(r.get("acct_all_cancelled")) == "1" else 1, str(r.get("reference") or ""),
                             str(r.get("id_offered_service") or ""), str(r.get("creation_date") or "")))
    return rows
