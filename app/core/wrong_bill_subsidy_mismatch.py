"""
Sanitary - "Subsidized water, sanitary not subsidized" (RJ 2026-12-06, rule reset 2026-12-08). Critical Overview card,
tab in the Sanitary menu.

RJ 2026-12-08: "the basic is: the water has subsidized tariff, and the sanitary has not ... both sanitary zero and
sanitary subsidized are considered sanitary [subsidized], then check the latest bill, to see if it is fully billed as
sanitary not subsidized" -> latest bill = "Tariff only, bill as info".

Pairing: the sanitary (190) contract and the water (19) contract it is billed with = the water contract on the
sanitary's GCCOM_CONTRACTED_SERVICE.BILLTRIGGER_SECSUPPLY, same account. Both live: Active / Pending termination /
Suspended.

Listed when (billing-service tariffs, GCCOM_BILLING_SERVICE.ID_FARE):
  water tariff    = W-D2 Domestic - Bahraini First Account (10000000004)       -> subsidized water
  sanitary tariff NOT W-SAN02 Sanitary Zero tariff (10000000021) / W-SAN03 Sanitary Charges Subsidy (10000000022)
                  (in practice W-SAN01 Sanitary Charges)                       -> sanitary not subsidized
Info only (column + filter): the sanitary's LATEST bill (last 12 months; not Cancelled / Rebilled / credit note) -
  whole  = every SANITARY line on a non-subsidized tariff (fully billed as sanitary not subsidized)
  part   = some lines on W-SAN02 / W-SAN03
  subsidized = all lines on W-SAN02 / W-SAN03;  no bill = none yet.
RSC codes are shown, not used to decide (RJ: tariff is the basis). billing_period is no longer used.
Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

OFFERED_WATER = 19
OFFERED_SANITARY = 190
WATER_SUB_FARE = 10000000004           # W-D2 Domestic - Bahraini First Account
SAN_NONSUB_FARE = 10000000020           # W-SAN01 Sanitary Charges
SAN_ZERO_FARE = 10000000021             # W-SAN02 Sanitary Zero tariff (= subsidized side, RJ 2026-12-08)
SAN_SUB_FARE = 10000000022              # W-SAN03 Sanitary Charges Subsidy
SAN_SUB_FARES = (SAN_ZERO_FARE, SAN_SUB_FARE)
LIVE = ("ESTSC00002", "ESTSC00003", "ESTSC00007")
BILL_EXCLUDED = ("ESTFAC0007", "ESTFAC0042")   # Cancelled, Rebilled
CREDIT_NOTE = "TIPFAC0011"
LATEST_BILL_MONTHS = 12                # latest bill looked up within the last 12 months (speed)
CS_STATUS_NAMES = {"ESTSC00002": "Active", "ESTSC00003": "Pending termination", "ESTSC00007": "Suspended"}


def _rsc(kind: str, out: str) -> str:
    return f"""OUTER APPLY (SELECT TOP 1 CONCAT(r.RSC_CODE, ' - ', r.RSC_CODE_DESC) AS {out}
             FROM GCCOM_RSCODE_CONFIGURATION r
             WHERE r.EXCEPTIONAL_TARIFF = p.{kind}_EXC AND r.ID_SECTOR = {kind.lower()[0]}ss.ID_SECTOR
               AND r.ID_SEGMENT = p.{kind}_CLASS AND (r.NATIONALITY IS NULL OR r.NATIONALITY = re.NATIONALITY)
             ORDER BY CASE WHEN r.NATIONALITY = re.NATIONALITY THEN 0 ELSE 1 END) {out.lower()}_x"""


def latest_bill_sql() -> str:
    """OUTER APPLYs (lb, lc, lr): the sanitary contract's latest bill of the last 12 months with SANITARY lines (not
    Cancelled / Rebilled / credit note) and how those lines were charged - on W-SAN02 / W-SAN03 (subsidized side) or any
    other tariff. Per-row lookups beat a set-based pass here (case 2: ~70 s vs > 120 s on 47k pairs)."""
    bex = ", ".join(f"'{s}'" for s in BILL_EXCLUDED)
    subs = ", ".join(str(f) for f in SAN_SUB_FARES)
    return f"""OUTER APPLY (SELECT TOP 1 b.ID_BILL, b.BILLING_DATE, b.ID_BILLING_PERIOD
             FROM GCCOM_BILL b WITH (NOLOCK)
             WHERE b.ID_CONTRACTED_SERVICE = p.SAN_CS AND b.BILLING_STATUS NOT IN ({bex})
               AND ISNULL(b.BILLING_TYPE, '') <> '{CREDIT_NOTE}' AND b.BILLING_DATE >= DATEADD(month, -{LATEST_BILL_MONTHS}, CAST(GETDATE() AS date))
               AND EXISTS (SELECT 1 FROM GCCOM_BILLING_CONCEPT x WITH (NOLOCK) WHERE x.ID_BILL = b.ID_BILL AND x.COD_CONCEPT = 'SANITARY')
             ORDER BY b.BILLING_DATE DESC, b.ID_BILL DESC) lb
OUTER APPLY (SELECT COUNT(*) AS SAN_LINES,
                    SUM(CASE WHEN ISNULL(bc.ID_FARE, 0) IN ({subs}) THEN 1 ELSE 0 END) AS SAN_SUB_LINES,
                    SUM(CASE WHEN ISNULL(bc.ID_FARE, 0) NOT IN ({subs}) THEN 1 ELSE 0 END) AS SAN_NONSUB_LINES,
                    SUM(CASE WHEN ISNULL(bc.ID_FARE, 0) NOT IN ({subs}) THEN bc.CONCEPT_AMOUNT ELSE 0 END) AS SAN_NONSUB_AMOUNT,
                    SUM(bc.CONCEPT_AMOUNT) AS SAN_AMOUNT
             FROM GCCOM_BILLING_CONCEPT bc WITH (NOLOCK)
             WHERE bc.ID_BILL = lb.ID_BILL AND bc.COD_CONCEPT = 'SANITARY') lc
OUTER APPLY (SELECT STRING_AGG(z.RATE_CODE, ', ') AS BILL_SAN_RATES
             FROM (SELECT DISTINCT f.RATE_CODE FROM GCCOM_BILLING_CONCEPT bc WITH (NOLOCK)
                   JOIN OUC_COMMON_ADMIN.GCCOM_FARE f ON f.ID_FARE = bc.ID_FARE
                   WHERE bc.ID_BILL = lb.ID_BILL AND bc.COD_CONCEPT = 'SANITARY') z) lr"""


def find_sql(inputs: list[str] | None) -> str:
    if not inputs:
        return ""
    lst = ", ".join("'" + str(x).replace("'", "''") + "'" for x in inputs)
    return (f"\n  AND (pf.REFERENCE IN ({lst}) OR CAST(p.ID_PAYMENT_FORM AS varchar(30)) IN ({lst})"
            f" OR wss.NISS IN ({lst}) OR sss.NISS IN ({lst}) OR CAST(sss.ID_SUPPLY AS varchar(30)) IN ({lst}))")


def pairs_sql(where: str) -> str:
    live = ", ".join(f"'{s}'" for s in LIVE)
    return f"""p AS (   -- sanitary + the water it is billed with (BILLTRIGGER_SECSUPPLY), same account, both live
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
    AND {where}
)"""


def select_sql(billed_col: str, whole_when: str, part_when: str, none_label: str, find: str) -> str:
    return f"""SELECT pf.REFERENCE, p.ID_PAYMENT_FORM, sss.ID_SUPPLY, re.FULL_NAME AS CUSTOMER_NAME, re.NATIONALITY,
       p.WATER_CS, p.WATER_STATUS, p.WATER_FROM, wss.NISS AS WATER_NISS, p.WATER_EXC, water_rsc_x.WATER_RSC,
       p.WATER_FARE, wf.RATE_CODE AS WATER_RATE, wf.NAME_TYPE AS WATER_FARE_NAME,
       p.SAN_CS, p.SAN_STATUS, p.SAN_FROM, sss.NISS AS SAN_NISS, p.SAN_EXC, san_rsc_x.SAN_RSC,
       p.SAN_FARE, sf.RATE_CODE AS SAN_RATE, sf.NAME_TYPE AS SAN_FARE_NAME, p.SAN_BS,
       lb.ID_BILL AS BILL_ID, lb.BILLING_DATE AS BILL_DATE, lb.ID_BILLING_PERIOD AS BILL_PERIOD, lr.BILL_SAN_RATES,
       lc.SAN_LINES, lc.SAN_SUB_LINES, lc.SAN_NONSUB_LINES, lc.SAN_NONSUB_AMOUNT, lc.SAN_AMOUNT,
       CASE WHEN lb.ID_BILL IS NULL THEN 'no bill'
            WHEN {whole_when} THEN 'whole'
            WHEN {part_when} THEN 'part'
            ELSE '{none_label}' END AS {billed_col}
FROM p
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY sss WITH (NOLOCK) ON sss.ID_SECTOR_SUPPLY = p.SAN_SS
JOIN OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY wss WITH (NOLOCK) ON wss.ID_SECTOR_SUPPLY = p.WATER_SS
JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = p.ID_PAYMENT_FORM
JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE wf ON wf.ID_FARE = p.WATER_FARE
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE sf ON sf.ID_FARE = p.SAN_FARE
{_rsc("WATER", "WATER_RSC")}
{_rsc("SAN", "SAN_RSC")}
{latest_bill_sql()}
WHERE 1 = 1{find}
ORDER BY CASE WHEN lb.ID_BILL IS NULL THEN 2 WHEN {whole_when} THEN 0 ELSE 1 END, p.SAN_FROM DESC, pf.REFERENCE
"""


def count_query(where: str) -> str:
    """Overview card: distinct accounts only (no latest-bill lookup)."""
    return "\nWITH " + pairs_sql(where) + """
SELECT COUNT(DISTINCT p.ID_PAYMENT_FORM) AS N FROM p"""


def build_count(billing_period: int | None = None) -> str:
    subs = ", ".join(str(f) for f in SAN_SUB_FARES)
    return count_query(f"wb.ID_FARE = {WATER_SUB_FARE} AND ISNULL(sb.ID_FARE, 0) NOT IN ({subs})")


def build_query(billing_period: int | None = None, inputs: list[str] | None = None) -> str:
    subs = ", ".join(str(f) for f in SAN_SUB_FARES)
    where = f"wb.ID_FARE = {WATER_SUB_FARE} AND ISNULL(sb.ID_FARE, 0) NOT IN ({subs})"
    return "\nWITH " + pairs_sql(where) + "\n" + select_sql(
        "BILLED_NONSUB",
        "lc.SAN_SUB_LINES = 0 AND lc.SAN_LINES > 0", "lc.SAN_NONSUB_LINES > 0", "subsidized", find_sql(inputs))


# --- Correction script (RJ 2026-12-21) ----------------------------------------------------------------------------
# RJ: "for sanitary not subsidized, water subsidized, the correction script is to change the tariff of sanitary to
# Subsidized, in BIlling service, then changed the exceptional tariff of sanitary in GCCOM_CONTRACTED_SERVICE to
# subsidized exceptional_tariff".
# Targets confirmed live 2026-12-21 on active sanitary contracts: W-SAN03 "Sanitary Charges Subsidy" (10000000022) is
# paired with COD_EXCTARIFF EXCTARIF01 "Subsidy" (146,496 contracts); W-SAN01 with EXCTARIF06 "Non-Subsidized".
# Per row: GCCOM_BILLING_SERVICE.ID_FARE -> 10000000022, then GCCOM_CONTRACTED_SERVICE.COD_EXCTARIFF -> EXCTARIF01,
# each guarded on the value read at scan time and stamped; rollback restores both.
FIX_FARE = SAN_SUB_FARE                # W-SAN03 Sanitary Charges Subsidy
FIX_EXCTARIFF = "EXCTARIF01"           # Subsidy
FIX_DEFAULT_PROGRAM = "SAN_SUBSIDY_FIX"
FIX_DEFAULT_USER = "RMA"
BS_TBL = "OUC_COMMON_ADMIN.GCCOM_BILLING_SERVICE"
CS_TBL = "OUC_COMMON_ADMIN.GCCOM_CONTRACTED_SERVICE"


def _lit(v) -> str:
    return "'" + str(v).replace("'", "''") + "'"


def _int(v):
    try:
        return int(float(str(v).replace(",", "")))
    except (TypeError, ValueError):
        return None


def build_fix_script(rows: list[dict], *, program: str = FIX_DEFAULT_PROGRAM, user: str = FIX_DEFAULT_USER,
                     clean: bool = False) -> tuple[str, str, dict]:
    """(script, rollback, counts). rows = detect rows (lower-case keys: san_bs, san_cs, san_fare, san_exc, reference)."""
    usr, prog, rprog = _lit(user), _lit(program), _lit(program + " ROLLBACK")
    stamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {prog}"
    rstamp = f"UPDATE_DATE = GETDATE(), UPDATE_USER = {usr}, UPDATE_PROGRAM = {rprog}"
    out, rb, bs_n, cs_seen = [], [], 0, set()
    if not clean:
        out.append(f"-- Sanitary not subsidized, water subsidized ({program}): sanitary tariff -> W-SAN03 Sanitary Charges Subsidy "
                   f"({FIX_FARE}) in GCCOM_BILLING_SERVICE, exceptional tariff -> {FIX_EXCTARIFF} (Subsidy) in GCCOM_CONTRACTED_SERVICE\n")
    rb.append(f"-- ROLLBACK of sanitary subsidy fix ({program})\n")
    for r in rows:
        bs, cs, fare = _int(r.get("san_bs")), _int(r.get("san_cs")), _int(r.get("san_fare"))
        if bs is None or cs is None:
            continue
        exc = str(r.get("san_exc") or "").strip()
        fare_guard = f"ID_FARE = {fare}" if fare is not None else "ID_FARE IS NULL"
        if not clean:
            out.append(f"-- account {r.get('reference')}  sanitary NISS {r.get('san_niss')}  CS {cs}: "
                       f"{r.get('san_rate') or fare} / {exc or '(none)'} -> W-SAN03 / {FIX_EXCTARIFF}")
        if fare != FIX_FARE:
            bs_n += 1
            out.append(f"UPDATE {BS_TBL}\nSET ID_FARE = {FIX_FARE}, {stamp}\n"
                       f"WHERE ID_BILLING_SERVICE = {bs} AND ID_CONTRACTED_SERVICE = {cs} AND {fare_guard};")
            rb.append(f"UPDATE {BS_TBL}\nSET ID_FARE = {fare if fare is not None else 'NULL'}, {rstamp}\n"
                      f"WHERE ID_BILLING_SERVICE = {bs} AND ID_FARE = {FIX_FARE} AND UPDATE_PROGRAM = {prog};")
        if cs not in cs_seen and exc != FIX_EXCTARIFF:
            cs_seen.add(cs)
            exc_guard = f"COD_EXCTARIFF = {_lit(exc)}" if exc else "COD_EXCTARIFF IS NULL"
            out.append(f"UPDATE {CS_TBL}\nSET COD_EXCTARIFF = '{FIX_EXCTARIFF}', {stamp}\n"
                       f"WHERE ID_CONTRACTED_SERVICE = {cs} AND {exc_guard};")
            rb.append(f"UPDATE {CS_TBL}\nSET COD_EXCTARIFF = {_lit(exc) if exc else 'NULL'}, {rstamp}\n"
                      f"WHERE ID_CONTRACTED_SERVICE = {cs} AND COD_EXCTARIFF = '{FIX_EXCTARIFF}' AND UPDATE_PROGRAM = {prog};")
        if not clean:
            out.append("")
    if not bs_n and not cs_seen:
        raise ValueError("Nothing to change - the selected sanitary contracts are already W-SAN03 / EXCTARIF01.")
    return "\n".join(out), "\n".join(rb), {"billing_services": bs_n, "contracts": len(cs_seen),
                                            "accounts": len({r.get('reference') for r in rows})}
