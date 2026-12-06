"""
Sanitary - "Water not subsidized, sanitary subsidized" (RJ 2026-12-06). Critical Overview card, tab in the Sanitary menu.

RJ: "can you check the other way around, water is not subsidized but sanitary is"
-> "disregard sanitary zero tariff" -> "no i mean the tariff itself" (= sanitary tariff W-SAN02 Sanitary Zero tariff).

Mirror of wrong_bill_subsidy_mismatch.py. Pairing: sanitary (190) contract + the water (19) contract on its
BILLTRIGGER_SECSUPPLY, same account, both live (Active / Pending termination / Suspended).

Water NOT subsidized = RSC not on EXCTARIF01 / EXCTARIF02 AND billing-service tariff not W-D2 (10000000004).
Sanitary subsidized when ANY of (each shown separately on the page):
  - RSC    : COD_EXCTARIFF EXCTARIF01 (RSC 110 "... Subsidized");
  - Tariff : billing-service tariff W-SAN03 Sanitary Charges Subsidy (10000000022);
  - Billed : its bill(s) of the billing period (default = current) carry a SANITARY concept charged on W-SAN03
             (GCCOM_BILLING_CONCEPT.ID_FARE), whole bill or part of it.
Sanitary on tariff W-SAN02 Sanitary Zero tariff (10000000021) is left out (RJ).
Live 2026-12-06 (period 10000000240 Dec 2026): 293 pairs - 163 with contract W-SAN01 but billed on W-SAN03
(49 whole, 114 part), 9 W-D1 / W-C1 water with a W-SAN03 contract, 121 W-Z1 / W-P1 / W-C3 water with W-SAN03.
Every W-SAN03 concept of the period was 0.000. ~13 s (W-SAN03 bill lines narrowed first via CTE b22).
Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

OFFERED_WATER = 19
OFFERED_SANITARY = 190
WATER_SUB_EXC = ("EXCTARIF01", "EXCTARIF02")
WATER_SUB_FARE = 10000000004           # W-D2 Domestic - Bahraini First Account
SAN_SUB_EXC = "EXCTARIF01"              # RSC 110 Subsidized
SAN_SUB_FARE = 10000000022              # W-SAN03 Sanitary Charges Subsidy
SAN_ZERO_FARE = 10000000021             # W-SAN02 Sanitary Zero tariff - ignored
LIVE = ("ESTSC00002", "ESTSC00003", "ESTSC00007")
BILL_EXCLUDED = ("ESTFAC0007", "ESTFAC0042")   # Cancelled, Rebilled
CREDIT_NOTE = "TIPFAC0011"


def _rsc(kind: str, out: str) -> str:
    return f"""OUTER APPLY (SELECT TOP 1 CONCAT(r.RSC_CODE, ' - ', r.RSC_CODE_DESC) AS {out}
             FROM GCCOM_RSCODE_CONFIGURATION r
             WHERE r.EXCEPTIONAL_TARIFF = p.{kind}_EXC AND r.ID_SECTOR = {kind.lower()[0]}ss.ID_SECTOR
               AND r.ID_SEGMENT = p.{kind}_CLASS AND (r.NATIONALITY IS NULL OR r.NATIONALITY = re.NATIONALITY)
             ORDER BY CASE WHEN r.NATIONALITY = re.NATIONALITY THEN 0 ELSE 1 END) {out.lower()}_x"""


def build_query(billing_period: int, inputs: list[str] | None = None) -> str:
    live = ", ".join(f"'{s}'" for s in LIVE)
    wexc = ", ".join(f"'{s}'" for s in WATER_SUB_EXC)
    bex = ", ".join(f"'{s}'" for s in BILL_EXCLUDED)
    bp = int(billing_period)
    find = ""
    if inputs:
        lst = ", ".join("'" + str(x).replace("'", "''") + "'" for x in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR CAST(p.ID_PAYMENT_FORM AS varchar(30)) IN ({lst})"
                f" OR wss.NISS IN ({lst}) OR sss.NISS IN ({lst}) OR CAST(sss.ID_SUPPLY AS varchar(30)) IN ({lst}))")
    return f"""
WITH b22 AS (   -- sanitary contracts whose bill of the period has a SANITARY line on W-SAN03
  SELECT DISTINCT b.ID_CONTRACTED_SERVICE
  FROM GCCOM_BILL b WITH (NOLOCK)
  JOIN GCCOM_BILLING_CONCEPT bc WITH (NOLOCK) ON bc.ID_BILL = b.ID_BILL AND bc.COD_CONCEPT = 'SANITARY' AND bc.ID_FARE = {SAN_SUB_FARE}
  WHERE b.ID_BILLING_PERIOD = {bp} AND b.BILLING_STATUS NOT IN ({bex}) AND ISNULL(b.BILLING_TYPE, '') <> '{CREDIT_NOTE}'
),
p AS (   -- subsidized sanitary + the water it is billed with (BILLTRIGGER_SECSUPPLY), water not subsidized
  SELECT s.ID_PAYMENT_FORM, s.ID_CONTRACTED_SERVICE AS SAN_CS, s.STATUS AS SAN_STATUS, s.FROM_DATE AS SAN_FROM,
         s.COD_EXCTARIFF AS SAN_EXC, s.BILLING_CLASS AS SAN_CLASS, s.ID_SECTOR_SUPPLY AS SAN_SS,
         sb.ID_BILLING_SERVICE AS SAN_BS, sb.ID_FARE AS SAN_FARE,
         w.ID_CONTRACTED_SERVICE AS WATER_CS, w.STATUS AS WATER_STATUS, w.FROM_DATE AS WATER_FROM,
         w.COD_EXCTARIFF AS WATER_EXC, w.BILLING_CLASS AS WATER_CLASS, w.ID_SECTOR_SUPPLY AS WATER_SS, wb.ID_FARE AS WATER_FARE
  FROM GCCOM_CONTRACTED_SERVICE s WITH (NOLOCK)
  JOIN GCCOM_BILLING_SERVICE sb WITH (NOLOCK) ON sb.ID_CONTRACTED_SERVICE = s.ID_CONTRACTED_SERVICE
  JOIN GCCOM_CONTRACTED_SERVICE w WITH (NOLOCK)
       ON w.ID_SECTOR_SUPPLY = s.BILLTRIGGER_SECSUPPLY AND w.ID_PAYMENT_FORM = s.ID_PAYMENT_FORM
      AND w.ID_OFFERED_SERVICE = {OFFERED_WATER} AND w.STATUS IN ({live})
  JOIN GCCOM_BILLING_SERVICE wb WITH (NOLOCK) ON wb.ID_CONTRACTED_SERVICE = w.ID_CONTRACTED_SERVICE
  WHERE s.ID_OFFERED_SERVICE = {OFFERED_SANITARY} AND s.STATUS IN ({live})
    AND ISNULL(sb.ID_FARE, 0) <> {SAN_ZERO_FARE}
    AND (s.COD_EXCTARIFF = '{SAN_SUB_EXC}' OR sb.ID_FARE = {SAN_SUB_FARE}
         OR s.ID_CONTRACTED_SERVICE IN (SELECT ID_CONTRACTED_SERVICE FROM b22))
    AND ISNULL(w.COD_EXCTARIFF, '') NOT IN ({wexc}) AND ISNULL(wb.ID_FARE, 0) <> {WATER_SUB_FARE}
),
bl AS (   -- the period's SANITARY concepts of those sanitary contracts, by tariff actually charged
  SELECT b.ID_CONTRACTED_SERVICE,
         COUNT(*) AS SAN_CONCEPTS,
         SUM(CASE WHEN bc.ID_FARE = {SAN_SUB_FARE} THEN 1 ELSE 0 END) AS SAN03_CONCEPTS,
         SUM(CASE WHEN bc.ID_FARE = {SAN_SUB_FARE} THEN bc.CONCEPT_AMOUNT ELSE 0 END) AS SAN03_AMOUNT,
         SUM(bc.CONCEPT_AMOUNT) AS SAN_AMOUNT,
         MAX(b.ID_BILL) AS BILL_ID, MAX(b.BILLING_DATE) AS BILL_DATE
  FROM GCCOM_BILL b WITH (NOLOCK)
  JOIN p ON p.SAN_CS = b.ID_CONTRACTED_SERVICE
  JOIN GCCOM_BILLING_CONCEPT bc WITH (NOLOCK) ON bc.ID_BILL = b.ID_BILL AND bc.COD_CONCEPT = 'SANITARY'
  WHERE b.ID_BILLING_PERIOD = {bp} AND b.BILLING_STATUS NOT IN ({bex})
    AND ISNULL(b.BILLING_TYPE, '') <> '{CREDIT_NOTE}'
  GROUP BY b.ID_CONTRACTED_SERVICE)
SELECT pf.REFERENCE, p.ID_PAYMENT_FORM, sss.ID_SUPPLY, re.FULL_NAME AS CUSTOMER_NAME, re.NATIONALITY,
       p.WATER_CS, p.WATER_STATUS, p.WATER_FROM, wss.NISS AS WATER_NISS, p.WATER_EXC, water_rsc_x.WATER_RSC,
       p.WATER_FARE, wf.RATE_CODE AS WATER_RATE, wf.NAME_TYPE AS WATER_FARE_NAME,
       p.SAN_CS, p.SAN_STATUS, p.SAN_FROM, sss.NISS AS SAN_NISS, p.SAN_EXC, san_rsc_x.SAN_RSC,
       p.SAN_FARE, sf.RATE_CODE AS SAN_RATE, sf.NAME_TYPE AS SAN_FARE_NAME, p.SAN_BS,
       CASE WHEN p.SAN_EXC = '{SAN_SUB_EXC}' THEN 1 ELSE 0 END AS SAN_RSC_SUB,
       CASE WHEN p.SAN_FARE = {SAN_SUB_FARE} THEN 1 ELSE 0 END AS SAN_TARIFF_SUB,
       {bp} AS ID_BILLING_PERIOD,
       bl.BILL_ID, bl.BILL_DATE, bl.SAN_CONCEPTS, ISNULL(bl.SAN03_CONCEPTS, 0) AS SAN03_CONCEPTS, bl.SAN03_AMOUNT, bl.SAN_AMOUNT,
       CASE WHEN bl.ID_CONTRACTED_SERVICE IS NULL THEN 'no bill'
            WHEN bl.SAN03_CONCEPTS = 0 THEN 'not subsidized'
            WHEN bl.SAN03_CONCEPTS = bl.SAN_CONCEPTS THEN 'whole'
            ELSE 'part' END AS BILLED_W_SAN03
FROM p
LEFT JOIN bl ON bl.ID_CONTRACTED_SERVICE = p.SAN_CS
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY sss WITH (NOLOCK) ON sss.ID_SECTOR_SUPPLY = p.SAN_SS
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = p.WATER_SS
JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = p.ID_PAYMENT_FORM
JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE wf ON wf.ID_FARE = p.WATER_FARE
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE sf ON sf.ID_FARE = p.SAN_FARE
{_rsc("WATER", "WATER_RSC")}
{_rsc("SAN", "SAN_RSC")}
WHERE 1 = 1{find}
ORDER BY CASE WHEN p.SAN_EXC = '{SAN_SUB_EXC}' OR p.SAN_FARE = {SAN_SUB_FARE} THEN 1 ELSE 0 END,
         CASE WHEN bl.SAN03_CONCEPTS = bl.SAN_CONCEPTS THEN 0 ELSE 1 END, p.SAN_FROM DESC, pf.REFERENCE
"""
