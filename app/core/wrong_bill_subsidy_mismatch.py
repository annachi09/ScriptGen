"""
Sanitary - "Subsidized water, sanitary not subsidized" (RJ 2026-12-06). Critical Overview card, tab in the Sanitary menu.

RJ: "SUBSIDIZED Water but Sanitary is not subsidized (Base on RSC code and Tariff), list the accounts and from dates"
-> "add this in critical" -> "it should be in critical dashboard but in Sanitary menu"
-> "not just check the rsc code, check also the tariff".

Pairing: the sanitary (190) contract and the water (19) contract it is billed with = the water contract on the
sanitary's GCCOM_CONTRACTED_SERVICE.BILLTRIGGER_SECSUPPLY, same account (same rule as Sanitary 0 with water
consumption; set on 398,371 of 398,376 active sanitary services). Both live: Active / Pending termination / Suspended.

Water subsidized  = RSC on EXCTARIF01 / EXCTARIF02 (RSC 110 / 311 / 313 "... Subsidized")
                    OR billing-service tariff W-D2 Domestic - Bahraini First Account (10000000004).
Sanitary NOT subsidized when ANY of (each shown separately on the page):
  - RSC       : COD_EXCTARIFF EXCTARIF06 (RSC 100 "... Non-Subsidized");
  - Tariff    : billing-service tariff W-SAN01 Sanitary Charges (10000000020);
  - Billed    : its bill(s) of the billing period (default = current) carry a SANITARY concept charged on W-SAN01
                (GCCOM_BILLING_CONCEPT.ID_FARE - the tariff actually used), whole bill or part of it.
  RJ 2026-12-08 ("why this is detected 1103267348, it should not as both are subsidized"): a W-SAN01 line with
  CONCEPT_AMOUNT = 0 charged nothing (1103267348: a 1-day bill 02-Dec on the contract start, 0.000 on W-SAN01 while
  the contract is RSC 110 / W-SAN03), so only W-SAN01 lines with an amount count as "Billed" (39 of 677 dropped).
  Zero tariff W-SAN02 (EXCTARIF00 / 07 / 08 / 09: not connected / private / special / exempted) is not "not
  subsidized" - left out.
Live 2026-12-06 (period 10000000240 Dec 2026): 9 with RSC 100 + W-SAN01 (no December bill yet), 87 whose contract says
RSC 01 / W-SAN03 but the December bill was charged entirely on W-SAN01, 520 charged partly on W-SAN01, 2 others.
RSC code shown = GCCOM_RSCODE_CONFIGURATION (sector, exceptional tariff, segment = BILLING_CLASS; Bahraini row first).
Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

OFFERED_WATER = 19
OFFERED_SANITARY = 190
WATER_SUB_EXC = ("EXCTARIF01", "EXCTARIF02")
WATER_SUB_FARE = 10000000004           # W-D2 Domestic - Bahraini First Account
SAN_NONSUB_EXC = "EXCTARIF06"           # RSC 100 Non-Subsidized
SAN_NONSUB_FARE = 10000000020           # W-SAN01 Sanitary Charges
SAN_SUB_FARE = 10000000022              # W-SAN03 Sanitary Charges Subsidy
LIVE = ("ESTSC00002", "ESTSC00003", "ESTSC00007")
BILL_EXCLUDED = ("ESTFAC0007", "ESTFAC0042")   # Cancelled, Rebilled
CREDIT_NOTE = "TIPFAC0011"
CS_STATUS_NAMES = {"ESTSC00002": "Active", "ESTSC00003": "Pending termination", "ESTSC00007": "Suspended"}


def _rsc(cs: str, ss: str, out: str) -> str:
    return f"""OUTER APPLY (SELECT TOP 1 CONCAT(r.RSC_CODE, ' - ', r.RSC_CODE_DESC) AS {out}
             FROM GCCOM_RSCODE_CONFIGURATION r
             WHERE r.EXCEPTIONAL_TARIFF = {cs}.COD_EXCTARIFF AND r.ID_SECTOR = {ss}.ID_SECTOR
               AND r.ID_SEGMENT = {cs}.BILLING_CLASS AND (r.NATIONALITY IS NULL OR r.NATIONALITY = re.NATIONALITY)
             ORDER BY CASE WHEN r.NATIONALITY = re.NATIONALITY THEN 0 ELSE 1 END) {out.lower()}_x"""


def build_query(billing_period: int, inputs: list[str] | None = None) -> str:
    live = ", ".join(f"'{s}'" for s in LIVE)
    wexc = ", ".join(f"'{s}'" for s in WATER_SUB_EXC)
    bex = ", ".join(f"'{s}'" for s in BILL_EXCLUDED)
    find = ""
    if inputs:
        lst = ", ".join("'" + str(x).replace("'", "''") + "'" for x in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR CAST(p.ID_PAYMENT_FORM AS varchar(30)) IN ({lst})"
                f" OR wss.NISS IN ({lst}) OR sss.NISS IN ({lst}) OR CAST(sss.ID_SUPPLY AS varchar(30)) IN ({lst}))")
    return f"""
WITH p AS (   -- sanitary + the water it is billed with (BILLTRIGGER_SECSUPPLY), water subsidized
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
    AND (w.COD_EXCTARIFF IN ({wexc}) OR wb.ID_FARE = {WATER_SUB_FARE})
),
bl AS (   -- the period's sanitary bills of those contracts: SANITARY concepts by tariff actually charged
  SELECT b.ID_CONTRACTED_SERVICE,
         COUNT(*) AS SAN_CONCEPTS,
         SUM(CASE WHEN bc.ID_FARE = {SAN_NONSUB_FARE} AND bc.CONCEPT_AMOUNT <> 0 THEN 1 ELSE 0 END) AS SAN01_CONCEPTS,
         SUM(CASE WHEN bc.ID_FARE = {SAN_NONSUB_FARE} AND bc.CONCEPT_AMOUNT = 0 THEN 1 ELSE 0 END) AS SAN01_ZERO_CONCEPTS,
         SUM(CASE WHEN bc.ID_FARE = {SAN_NONSUB_FARE} THEN bc.CONCEPT_AMOUNT ELSE 0 END) AS SAN01_AMOUNT,
         SUM(bc.CONCEPT_AMOUNT) AS SAN_AMOUNT,
         MAX(b.ID_BILL) AS BILL_ID, MAX(b.BILLING_DATE) AS BILL_DATE
  FROM GCCOM_BILL b WITH (NOLOCK)
  JOIN p ON p.SAN_CS = b.ID_CONTRACTED_SERVICE
  JOIN GCCOM_BILLING_CONCEPT bc WITH (NOLOCK) ON bc.ID_BILL = b.ID_BILL AND bc.COD_CONCEPT = 'SANITARY'
  WHERE b.ID_BILLING_PERIOD = {int(billing_period)} AND b.BILLING_STATUS NOT IN ({bex})
    AND ISNULL(b.BILLING_TYPE, '') <> '{CREDIT_NOTE}'
  GROUP BY b.ID_CONTRACTED_SERVICE)
SELECT pf.REFERENCE, p.ID_PAYMENT_FORM, sss.ID_SUPPLY, re.FULL_NAME AS CUSTOMER_NAME, re.NATIONALITY,
       p.WATER_CS, p.WATER_STATUS, p.WATER_FROM, wss.NISS AS WATER_NISS, p.WATER_EXC, water_rsc_x.WATER_RSC,
       p.WATER_FARE, wf.RATE_CODE AS WATER_RATE, wf.NAME_TYPE AS WATER_FARE_NAME,
       CASE WHEN p.WATER_EXC IN ({wexc}) THEN 1 ELSE 0 END AS WATER_RSC_SUB,
       CASE WHEN p.WATER_FARE = {WATER_SUB_FARE} THEN 1 ELSE 0 END AS WATER_TARIFF_SUB,
       p.SAN_CS, p.SAN_STATUS, p.SAN_FROM, sss.NISS AS SAN_NISS, p.SAN_EXC, san_rsc_x.SAN_RSC,
       p.SAN_FARE, sf.RATE_CODE AS SAN_RATE, sf.NAME_TYPE AS SAN_FARE_NAME, p.SAN_BS,
       CASE WHEN p.SAN_EXC = '{SAN_NONSUB_EXC}' THEN 1 ELSE 0 END AS SAN_RSC_NONSUB,
       CASE WHEN p.SAN_FARE = {SAN_NONSUB_FARE} THEN 1 ELSE 0 END AS SAN_TARIFF_NONSUB,
       {int(billing_period)} AS ID_BILLING_PERIOD,
       bl.BILL_ID, bl.BILL_DATE, bl.SAN_CONCEPTS, ISNULL(bl.SAN01_CONCEPTS, 0) AS SAN01_CONCEPTS, ISNULL(bl.SAN01_ZERO_CONCEPTS, 0) AS SAN01_ZERO_CONCEPTS,
       bl.SAN01_AMOUNT, bl.SAN_AMOUNT,
       CASE WHEN bl.ID_CONTRACTED_SERVICE IS NULL THEN 'no bill'
            WHEN bl.SAN01_CONCEPTS = 0 THEN 'subsidized'
            WHEN bl.SAN01_CONCEPTS + bl.SAN01_ZERO_CONCEPTS = bl.SAN_CONCEPTS THEN 'whole'
            ELSE 'part' END AS BILLED_W_SAN01
FROM p
LEFT JOIN bl ON bl.ID_CONTRACTED_SERVICE = p.SAN_CS
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY sss WITH (NOLOCK) ON sss.ID_SECTOR_SUPPLY = p.SAN_SS
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = p.WATER_SS
JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = p.ID_PAYMENT_FORM
JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE wf ON wf.ID_FARE = p.WATER_FARE
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE sf ON sf.ID_FARE = p.SAN_FARE
{_rsc("wcs", "wss", "WATER_RSC").replace("wcs.", "p.WATER_").replace("p.WATER_COD_EXCTARIFF", "p.WATER_EXC").replace("p.WATER_BILLING_CLASS", "p.WATER_CLASS")}
{_rsc("scs", "sss", "SAN_RSC").replace("scs.", "p.SAN_").replace("p.SAN_COD_EXCTARIFF", "p.SAN_EXC").replace("p.SAN_BILLING_CLASS", "p.SAN_CLASS")}
WHERE (p.SAN_EXC = '{SAN_NONSUB_EXC}' OR p.SAN_FARE = {SAN_NONSUB_FARE} OR bl.SAN01_CONCEPTS > 0){find}
ORDER BY CASE WHEN p.SAN_EXC = '{SAN_NONSUB_EXC}' OR p.SAN_FARE = {SAN_NONSUB_FARE} THEN 0 ELSE 1 END,
         CASE WHEN bl.SAN01_CONCEPTS + bl.SAN01_ZERO_CONCEPTS = bl.SAN_CONCEPTS THEN 0 ELSE 1 END, p.SAN_FROM DESC, pf.REFERENCE
"""
