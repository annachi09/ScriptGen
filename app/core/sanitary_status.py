"""
Sanitary Status dashboard (RJ, 2026-11-24).

RJ: "create a new menu for new dashboard, sanitary status, first case is to find all sanitary where the premise
is disconnected but the tariff is sanitary billing not subsidized or zero tarif".

Case 1 - "Disconnected premise, still charged" - rules, confirmed live 2026-11-24:
  - Premise disconnected = the premise's LATEST row in EWA_GCGT_NS_SANITARY_PREMISE (by FROM_DATE, then
    ID_SAN_PREMISE) has ACTION_TYPE = 'Disconnected'. NOT "TO_DATE IS NULL": live, every Disconnected row is a
    one-day event (FROM_DATE = TO_DATE or TO_DATE a few days later) - only Connected rows stay open. Live: 882
    premises whose latest action is Disconnected (vs 169,762 Connected, 108,673 Not Connected).
  - Premise -> sanitary service: GCCOM_SUPPLY.ID_PREMISE -> GCCOM_SECTOR_SUPPLY.ID_SUPPLY ->
    GCCOM_CONTRACTED_SERVICE (ID_OFFERED_SERVICE = 190 Sanitary), contract not Pending / Terminated / Cancelled
    (ESTSC00001 / 4 / 5 - same "active" rule as Temp Dashboard).
  - Tariff = GCCOM_BILLING_SERVICE.ID_FARE not 10000000021 (W-SAN02 Sanitary Zero tariff) and not 10000000022
    (W-SAN03 Sanitary Charges Subsidy) - i.e. 10000000020 (W-SAN01 Sanitary Charges), the only other sanitary
    fare live.
  Live 2026-11-24: 36 contracted services on 7 premises (1.8 s). Same premises: 208 active services correctly on
  the zero tariff, 9 on the subsidy (left out - RJ: "not subsidized or zero tariff").
  Checked, not assumed: premise 122657 has only a Disconnected event (2026-01-01); its billing service
  20713676 was on W-SAN02 until 2025-12-31 (GCCOM_BILLING_SERVICE_HIST) and then on W-SAN01, charged every month
  since (bill 1078234255, 2026-11-02, 9.131).
Extra columns (same rows): bills issued on the service since the disconnection date (not Cancelled ESTFAC0007 /
Rebilled ESTFAC0042 / credit note TIPFAC0011), their total concept amount, the last one.

Pure logic: builds SELECT text only. Read only (Monitor) - no script.
"""
from __future__ import annotations

OFFERED_SANITARY = 190
DISCONNECTED = "Disconnected"
ZERO_FARE = 10000000021        # W-SAN02 Sanitary Zero tariff
SUBSIDY_FARE = 10000000022     # W-SAN03 Sanitary Charges Subsidy
EXCLUDED_CS_STATUSES = ("ESTSC00001", "ESTSC00004", "ESTSC00005")   # Pending, Terminated, Cancelled
BILL_EXCLUDED_STATUSES = ("ESTFAC0007", "ESTFAC0042")              # Cancelled, Rebilled
BILLING_TYPE_CREDIT_NOTE = "TIPFAC0011"

CS_STATUS_NAMES = {"ESTSC00002": "Active", "ESTSC00003": "Pending termination", "ESTSC00007": "Suspended"}


def build_disc_charged_query() -> str:
    cs_excl = ", ".join(f"'{s}'" for s in EXCLUDED_CS_STATUSES)
    b_excl = ", ".join(f"'{s}'" for s in BILL_EXCLUDED_STATUSES)
    return f"""
WITH lp AS (
  SELECT ID_PREMISE, ACTION_TYPE, FROM_DATE,
         ROW_NUMBER() OVER (PARTITION BY ID_PREMISE ORDER BY FROM_DATE DESC, ID_SAN_PREMISE DESC) AS rn
  FROM EWA_GCGT_NS_SANITARY_PREMISE WITH (NOLOCK)),
disc AS (SELECT ID_PREMISE, FROM_DATE AS DISCONNECTED_DATE FROM lp WHERE rn = 1 AND ACTION_TYPE = '{DISCONNECTED}')
SELECT cs.ID_PAYMENT_FORM, pf.REFERENCE, ss.NISS, d.ID_PREMISE, d.DISCONNECTED_DATE,
       cs.ID_CONTRACTED_SERVICE, cs.STATUS AS CS_STATUS,
       bs.ID_BILLING_SERVICE, bs.ID_FARE, fa.RATE_CODE, fa.NAME_TYPE AS FARE_NAME, bs.UPDATE_DATE AS BS_UPDATE_DATE,
       ISNULL(lb.BILLS_SINCE, 0) AS BILLS_SINCE, lb.AMOUNT_SINCE, lb.LAST_BILL_DATE, lb.LAST_ID_BILL
FROM disc d
JOIN GCCOM_SUPPLY sp WITH (NOLOCK) ON sp.ID_PREMISE = d.ID_PREMISE
JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SUPPLY = sp.ID_SUPPLY
JOIN GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK)
     ON cs.ID_SECTOR_SUPPLY = ss.ID_SECTOR_SUPPLY AND cs.ID_OFFERED_SERVICE = {OFFERED_SANITARY}
    AND cs.STATUS NOT IN ({cs_excl})
JOIN GCCOM_BILLING_SERVICE bs WITH (NOLOCK)
     ON bs.ID_CONTRACTED_SERVICE = cs.ID_CONTRACTED_SERVICE AND bs.ID_FARE NOT IN ({ZERO_FARE}, {SUBSIDY_FARE})
JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = cs.ID_PAYMENT_FORM
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE fa ON fa.ID_FARE = bs.ID_FARE
OUTER APPLY (
  SELECT COUNT(*) AS BILLS_SINCE, SUM(x.AMT) AS AMOUNT_SINCE, MAX(x.BILLING_DATE) AS LAST_BILL_DATE, MAX(x.ID_BILL) AS LAST_ID_BILL
  FROM (SELECT b.ID_BILL, b.BILLING_DATE,
               (SELECT SUM(c.CONCEPT_AMOUNT) FROM GCCOM_BILLING_CONCEPT c WITH (NOLOCK) WHERE c.ID_BILL = b.ID_BILL) AS AMT
        FROM GCCOM_BILL b WITH (NOLOCK)
        WHERE b.ID_CONTRACTED_SERVICE = cs.ID_CONTRACTED_SERVICE AND b.BILLING_DATE >= d.DISCONNECTED_DATE
          AND b.BILLING_STATUS NOT IN ({b_excl}) AND ISNULL(b.BILLING_TYPE, '') <> '{BILLING_TYPE_CREDIT_NOTE}') x
) lb
ORDER BY d.DISCONNECTED_DATE DESC, cs.ID_PAYMENT_FORM
"""


# ---------------------------------------------------------------------------------------------------------------
# Case 2 - "Sanitary on, water terminated" (RJ 2026-12-06): "Sanitary which is still active or pending termination,
# where the same account and gccom_supply, the water is already terminated."
#   - Sanitary (190) contracted service in Active ESTSC00002 or Pending termination ESTSC00003.
#   - Same account (ID_PAYMENT_FORM) and same GCCOM_SUPPLY: the sanitary and water sector supplies
#     (GCCOM_SECTOR_SUPPLY, sector 7 / 3) share GCCOM_SECTOR_SUPPLY.ID_SUPPLY.
#   - Water (19) there has a Terminated (ESTSC00004) contract and NO live one (Pending / Active / Pending termination /
#     Suspended). Live 2026-12-06: 1,037 sanitary services have a terminated water on the account + supply, but 985 + 50
#     of them also have an active water there (re-contract / older contract still active) - left out; 2 match, both
#     Pending termination, both still billed sanitary after the water ended (11 and 8 bills). 2.5 s.
#   - Water shown = the latest terminated one (END_DATE, then id). Bills after = sanitary bills dated after the water
#     END_DATE, same exclusions as case 1 (not Cancelled / Rebilled / credit note), concept amount.
# Started from the terminated water (small set) instead of every sanitary service: 25 s -> 2.5 s.
# ---------------------------------------------------------------------------------------------------------------
OFFERED_WATER = 19
SAN_CASE2_STATUSES = ("ESTSC00002", "ESTSC00003")
WATER_LIVE_STATUSES = ("ESTSC00001", "ESTSC00002", "ESTSC00003", "ESTSC00007")
CS_STATUS_NAMES_ALL = {"ESTSC00001": "Pending", "ESTSC00002": "Active", "ESTSC00003": "Pending termination",
                       "ESTSC00004": "Terminated", "ESTSC00005": "Cancelled", "ESTSC00007": "Suspended"}


def build_water_terminated_query(inputs: list[str] | None = None) -> str:
    """Case 2 rows: one per sanitary contracted service. `inputs` (account references / ID_PAYMENT_FORM / NISS /
    supply) narrow it."""
    san_in = ", ".join(f"'{s}'" for s in SAN_CASE2_STATUSES)
    live_in = ", ".join(f"'{s}'" for s in WATER_LIVE_STATUSES)
    b_excl = ", ".join(f"'{s}'" for s in BILL_EXCLUDED_STATUSES)
    find = ""
    if inputs:
        lst = ", ".join("'" + str(x).replace("'", "''") + "'" for x in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR CAST(s.ID_PAYMENT_FORM AS varchar(30)) IN ({lst})"
                f" OR ss.NISS IN ({lst}) OR CAST(ss.ID_SUPPLY AS varchar(30)) IN ({lst}))")
    return f"""
WITH wt AS (   -- terminated Water contracts per account + supply (latest first)
  SELECT w.ID_PAYMENT_FORM, wss.ID_SUPPLY, w.ID_CONTRACTED_SERVICE, w.END_DATE, w.DROP_DATE, wss.NISS AS WATER_NISS,
         ROW_NUMBER() OVER (PARTITION BY w.ID_PAYMENT_FORM, wss.ID_SUPPLY ORDER BY w.END_DATE DESC, w.ID_CONTRACTED_SERVICE DESC) AS RN,
         COUNT(*) OVER (PARTITION BY w.ID_PAYMENT_FORM, wss.ID_SUPPLY) AS WATER_TERMINATED
  FROM GCCOM_CONTRACTED_SERVICE w WITH (NOLOCK)
  JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = w.ID_SECTOR_SUPPLY
  WHERE w.ID_OFFERED_SERVICE = {OFFERED_WATER} AND w.STATUS = 'ESTSC00004')
SELECT pf.REFERENCE, s.ID_PAYMENT_FORM, ss.ID_SUPPLY, ss.NISS AS SAN_NISS, wt.WATER_NISS,
       s.ID_CONTRACTED_SERVICE AS SAN_CS, s.STATUS AS SAN_STATUS, s.FROM_DATE AS SAN_FROM, s.DROP_DATE AS SAN_DROP,
       wt.ID_CONTRACTED_SERVICE AS WATER_CS, wt.END_DATE AS WATER_END, wt.DROP_DATE AS WATER_DROP, wt.WATER_TERMINATED,
       DATEDIFF(DAY, wt.END_DATE, GETDATE()) AS DAYS_SINCE,
       ISNULL(lb.BILLS_AFTER, 0) AS BILLS_AFTER, lb.AMOUNT_AFTER, lb.LAST_BILL_DATE, lb.LAST_ID_BILL
FROM GCCOM_CONTRACTED_SERVICE s WITH (NOLOCK)
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = s.ID_SECTOR_SUPPLY
JOIN wt ON wt.ID_PAYMENT_FORM = s.ID_PAYMENT_FORM AND wt.ID_SUPPLY = ss.ID_SUPPLY AND wt.RN = 1
JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = s.ID_PAYMENT_FORM
OUTER APPLY (
  SELECT COUNT(*) AS BILLS_AFTER, SUM(x.AMT) AS AMOUNT_AFTER, MAX(x.BILLING_DATE) AS LAST_BILL_DATE, MAX(x.ID_BILL) AS LAST_ID_BILL
  FROM (SELECT b.ID_BILL, b.BILLING_DATE,
               (SELECT SUM(c.CONCEPT_AMOUNT) FROM GCCOM_BILLING_CONCEPT c WITH (NOLOCK) WHERE c.ID_BILL = b.ID_BILL) AS AMT
        FROM GCCOM_BILL b WITH (NOLOCK)
        WHERE b.ID_CONTRACTED_SERVICE = s.ID_CONTRACTED_SERVICE AND b.BILLING_DATE > wt.END_DATE
          AND b.BILLING_STATUS NOT IN ({b_excl}) AND ISNULL(b.BILLING_TYPE, '') <> '{BILLING_TYPE_CREDIT_NOTE}') x
) lb
WHERE s.ID_OFFERED_SERVICE = {OFFERED_SANITARY} AND s.STATUS IN ({san_in})
  AND NOT EXISTS (SELECT 1 FROM GCCOM_CONTRACTED_SERVICE l WITH (NOLOCK)
                  JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY lss WITH (NOLOCK) ON lss.ID_SECTOR_SUPPLY = l.ID_SECTOR_SUPPLY
                  WHERE l.ID_PAYMENT_FORM = s.ID_PAYMENT_FORM AND lss.ID_SUPPLY = ss.ID_SUPPLY
                    AND l.ID_OFFERED_SERVICE = {OFFERED_WATER} AND l.STATUS IN ({live_in})){find}
ORDER BY wt.END_DATE, pf.REFERENCE
"""
