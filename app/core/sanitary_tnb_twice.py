"""
Sanitary - "TNB Sanitary billed twice" (RJ 2026-12-09: "for the menu of sanitary, add a new case, TNB Sanitary billed
twice, usually same date, same amount" -> "i mean 2 TNB bill, this is sector supply 10523322-701").

Example 10523322-701 (sector supply 20471648): two live TNB bills (TIPFAC0013) dated 2026-07-26, 295.900 each,
created one second apart on 2026-09-22 - one on account 110299859 (CS 21060251), one on account 331761 (CS 21020844),
both sanitary (190) contracts of the same sector supply.

Detected: the same sanitary sector supply has 2+ live TNB bills (not Cancelled ESTFAC0007 / Rebilled ESTFAC0042) with
the same BILLING_DATE. One row per bill; GRP_KEY groups the pair. SAME_AMOUNT = every bill of the group has the same
TOTAL_AMOUNT. CREDITED = credit notes (TIPFAC0004) on the bill's contract created on/after the TNB bill for minus its
amount (count + total) - shows whether it was already reversed (the example has one credit per account, plus a 2nd one
on 110299859 on 2026-12-08). Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

OFFERED_SANITARY = 190
TNB = "TIPFAC0013"
CREDIT_NOTE = "TIPFAC0004"
BILL_EXCLUDED = ("ESTFAC0007", "ESTFAC0042")
CS_STATUS_NAMES = {"ESTSC00001": "Pending", "ESTSC00002": "Active", "ESTSC00003": "Pending termination",
                   "ESTSC00004": "Terminated", "ESTSC00005": "Cancelled", "ESTSC00007": "Suspended"}


def build_query(inputs: list[str] | None = None) -> str:
    bex = ", ".join(f"'{s}'" for s in BILL_EXCLUDED)
    find = ""
    if inputs:
        lst = ", ".join("'" + str(x).replace("'", "''") + "'" for x in inputs)
        find = (f"\nWHERE (pf.REFERENCE IN ({lst}) OR ss.NISS IN ({lst}) OR CAST(b.ID_BILL AS varchar(30)) IN ({lst})"
                f" OR b.BILL_NUMBER IN ({lst}) OR CAST(d.ID_SECTOR_SUPPLY AS varchar(30)) IN ({lst}))")
    return f"""
WITH tnb AS (   -- live TNB bills of sanitary contracts
  SELECT b.ID_BILL, cs.ID_SECTOR_SUPPLY, CAST(b.BILLING_DATE AS date) AS BDATE, b.TOTAL_AMOUNT
  FROM GCCOM_BILL b WITH (NOLOCK)
  JOIN GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK) ON cs.ID_CONTRACTED_SERVICE = b.ID_CONTRACTED_SERVICE AND cs.ID_OFFERED_SERVICE = {OFFERED_SANITARY}
  WHERE b.BILLING_TYPE = '{TNB}' AND b.BILLING_STATUS NOT IN ({bex})
),
grp AS (   -- same sanitary sector supply, same billing date, 2+ bills
  SELECT ID_SECTOR_SUPPLY, BDATE, COUNT(*) AS N_BILLS, COUNT(DISTINCT TOTAL_AMOUNT) AS N_AMOUNTS
  FROM tnb GROUP BY ID_SECTOR_SUPPLY, BDATE HAVING COUNT(*) > 1
),
d AS (
  SELECT t.ID_BILL, t.ID_SECTOR_SUPPLY, t.BDATE, g.N_BILLS, g.N_AMOUNTS
  FROM tnb t JOIN grp g ON g.ID_SECTOR_SUPPLY = t.ID_SECTOR_SUPPLY AND g.BDATE = t.BDATE
)
SELECT CONCAT(d.ID_SECTOR_SUPPLY, '|', CONVERT(varchar(10), d.BDATE, 120)) AS GRP_KEY, d.N_BILLS,
       CASE WHEN d.N_AMOUNTS = 1 THEN 1 ELSE 0 END AS SAME_AMOUNT,
       d.ID_SECTOR_SUPPLY, ss.NISS, b.ID_BILL, b.BILL_NUMBER, b.BILLING_STATUS, b.BILLING_DATE, b.CREATE_DATE,
       b.TOTAL_AMOUNT, b.ID_BILLING_PERIOD, b.ID_PAYMENT_FORM, pf.REFERENCE, re.FULL_NAME AS CUSTOMER_NAME,
       b.ID_CONTRACTED_SERVICE, cs.STATUS AS CS_STATUS, CAST(cs.FROM_DATE AS date) AS CS_FROM, CAST(cs.END_DATE AS date) AS CS_END,
       cn.N_CREDIT, cn.CREDIT_AMOUNT, cn.CREDIT_BILLS
FROM d
JOIN GCCOM_BILL b WITH (NOLOCK) ON b.ID_BILL = d.ID_BILL
JOIN GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK) ON cs.ID_CONTRACTED_SERVICE = b.ID_CONTRACTED_SERVICE
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = d.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = b.ID_PAYMENT_FORM
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
OUTER APPLY (SELECT COUNT(*) AS N_CREDIT, SUM(c.TOTAL_AMOUNT) AS CREDIT_AMOUNT,
                    STRING_AGG(CONCAT(c.BILL_NUMBER, ' (', CONVERT(varchar(10), c.BILLING_DATE, 120), ')'), ', ') AS CREDIT_BILLS
             FROM GCCOM_BILL c WITH (NOLOCK)
             WHERE c.ID_CONTRACTED_SERVICE = b.ID_CONTRACTED_SERVICE AND c.BILLING_TYPE = '{CREDIT_NOTE}'
               AND c.BILLING_STATUS NOT IN ({bex}) AND c.CREATE_DATE >= b.CREATE_DATE
               AND c.TOTAL_AMOUNT = -b.TOTAL_AMOUNT) cn{find}
ORDER BY d.BDATE DESC, d.ID_SECTOR_SUPPLY, b.CREATE_DATE, b.ID_BILL
"""
