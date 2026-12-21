"""
Pending Bills: active accounts whose bills have no notice yet, grouped by billing period, with the reason each bill
is still not issued.

RJ, 2026-12-10, own words: "Create a new menu Pending bills Menu, inside we will show all pending bills, group by each
billing period as main page, then can click the billing period and will show all accounts and bills, then i need
explanation why it is still not billed that service, we will build little by little how to establish what is missing
or what is the problem why it is still not billed. (try to formulate base on your knowledge to show why it is not yet
billed or issued) to detect, use this query: ... make a nice view dashboard, show first your design and plan".
Design shown (3 screens: periods -> accounts & bills -> why), option B agreed ("go"): the main page is one grouped
count by period and bill status; opening a period lists its bills. The deeper reason per bill (notice temp row state,
the service holding a 0015 bill, locks, anomalies, readings) is Round 2, one small rule at a time.

RJ's detection query, verbatim (kept as RJ_DETECT_QUERY below - "Query used" and the live equivalence check):

    SELECT DISTINCT PF.REFERENCE as 'Account_No', CASE ... END as 'Account_Status',
           convert(datetime, bp.period_name) as Billing_Period, B.ID_BILLING_PERIOD, x.id_notice,
           (... 30 * SUM(DAILY_AVG_USAGE) of the latest validated water reading ...) 'Water_Estim',
           (... same for electricity ...) 'Elec_Estim'
    FROM GCCOM_PAYMENT_FORM PF join gccom_bill b join gccom_billing_period bp
         left join GCCB_NOTICE_BILL NB left join GCCB_NOTICE x
    WHERE PF.PF_STATUS = '1000PFOSTS' and x.id_notice is null
      and year(convert(datetime, bp.period_name)) >= 2023 and B.ID_BILLING_PERIOD <= 10000000204
      AND NOT EXISTS (a bill of the same REFERENCE, in a LATER period (by period date), that HAS a notice)

i.e. a bill is "pending" when its account is active, the bill has no notice, and the account has had no notice in any
later period (an account that got a notice later is not stuck - the gap was skipped / regularized).

Live findings 2026-12-10 (tunnel DB, via /api/query/run):
- RJ's query as written did not finish within the app's 120 s limit (2 tries). The NOT EXISTS re-scans every bill +
  notice of the account for every candidate bill.
- Rewrite used here (same result): compute each account's LATEST period that has a notice once (`noticed` CTE, a
  GROUP BY over bills that have a notice), then keep the no-notice bills whose period is not before it:
      NOT EXISTS (noticed bill of the same REFERENCE with period_date > this period_date)
  <=> MAX(period_date of noticed bills of that REFERENCE) <= this period_date, or the account has none.
  Same joins (left NB / left x, `x.ID_NOTICE IS NULL`), same PF_STATUS filter (RJ's inner block tests the OUTER
  PF.PF_STATUS, so only the outer account must be active - kept as is), same period-date comparison
  (convert(datetime, PERIOD_NAME)). The `noticed` CTE may also be restricted to periods on / after the window start:
  only a notice LATER than a pending period matters, and every pending period is >= the window start, so an earlier
  notice can never decide anything. Checked: 1-January 2023 alone - RJ's own query 0 rows, rewrite 0 rows.
  Speed: 25-45 s for a calendar-year window.
- RJ's cap `ID_BILLING_PERIOD <= 10000000204` (= 12-December 2023) makes it a 2023-only query, and it returns 0 rows
  today: ~9,100 no-notice bills exist in 2023 but every one of those accounts had a notice in a later period. So the
  fixed cap became a from / to window on the page (default: January of the `to` year up to the period before the
  current month - the current period is the one being billed now: 12-December 2026 had 189,288 no-notice bills,
  130,934 of them ESTFAC0015, which would hide everything else).
- Jan-Nov 2026: 3,780 accounts, 10,032 bills; ESTFAC0015 8,074, 0012 1,435, 0008 258, 0007 235, 0028 24, 0010 6.
  0007 cancelled / 0028 disputed-rebilled / 0010 claimed need no notice -> left out by default (RJ OK'd).
- RJ's Water_Estim / Elec_Estim are correlated per account; they are NOT on the main page, only loaded for the
  accounts of an opened period (build_estimates_query - his exact sub-selects).
- Trap found while building it: CONVERT(datetime, PERIOD_NAME) reads '11-November 2026' as 2026-11-11 (day = month
  number for every period), so the window is [1st of `from` month, 1st of the month after `to`) - see
  ym_to_date_literal. A `<= '20261101'` bound would have silently dropped November.
- GCCOM_BILLING_PERIOD already has future periods (to 12-December 2027); the pickers stop at the current month.
- Verified live with the page's own SQL (Jan-Nov 2026, 0007/0028/0010 left out): 3,641 accounts, 9,767 bills =
  the 10,032 above minus the 265 no-notice-expected bills, period by period (Oct 1,198, Nov 7,797); 59 s.
  October detail: 1,198 rows (= its summary row), 104 s with `noticed` from the window start -> 45 s from the
  opened period (same rows). In October all 0012 bills sit at 5000NOTEMP (sample of 295).

Pure logic, same convention as every app/core module: builds SELECT text only; web/pending_bills.py runs it.
"""
from __future__ import annotations

import re
from typing import Iterable

from .sql_format import format_sql_literal

# RJ's query, verbatim (2026-12-10). Not run by the page (it times out in the app); kept for "Query used" and for the
# per-period equivalence check against the rewrite.
RJ_DETECT_QUERY = """SELECT DISTINCT PF.REFERENCE                      as 'Account_No',
                CASE
                    WHEN PF.PF_STATUS = '1000PFOSTS' then 'Active'
                    WHEN PF.PF_STATUS = '2000PFOSTS' then 'Inactive'
                    Else 'error'
                    END                           as 'Account_Status',
                convert(datetime, bp.period_name) as Billing_Period,
                B.ID_BILLING_PERIOD,
                x.id_notice,
                (Select top 1 30 * SUM(CASE WHEN RE.DAILY_AVG_USAGE < 0 then 0 else RE.DAILY_AVG_USAGE end)
                 from GCGT_RE_READING as RE
                          INNER JOIN GCCOM_CONTRACTED_SERVICE as CS ON CS.ID_SECTOR_SUPPLY = RE.ID_SECTOR_SUPPLY
                 WHERE CS.STATUS = 'ESTSC00002'
                   and CS.ID_OFFERED_SERVICE = 19
                   and CS.ID_PAYMENT_FORM = PF.ID_PAYMENT_FORM
                   and (RE.READING_TYPE = 'TIPTL00003' OR RE.READING_TYPE = 'TIPTL00005')
                   and RE.READY_USAGE is not null
                   and RE.READ_STATUS = '7000STSRED'
                 GROUP BY RE.ID_BILLING_PERIOD
                 ORDER BY RE.ID_BILLING_PERIOD DESC) 'Water_Estim',
                (Select top 1 30 * SUM(CASE WHEN RE.DAILY_AVG_USAGE < 0 then 0 else RE.DAILY_AVG_USAGE end)
                 from GCGT_RE_READING as RE
                          INNER JOIN GCCOM_CONTRACTED_SERVICE as CS ON CS.ID_SECTOR_SUPPLY = RE.ID_SECTOR_SUPPLY
                 WHERE CS.STATUS = 'ESTSC00002'
                   and CS.ID_OFFERED_SERVICE = 1
                   and CS.ID_PAYMENT_FORM = PF.ID_PAYMENT_FORM
                   and (RE.READING_TYPE = 'TIPTL00003' OR RE.READING_TYPE = 'TIPTL00005')
                   and RE.READY_USAGE is not null
                   and RE.READ_STATUS = '7000STSRED'
                 GROUP BY RE.ID_BILLING_PERIOD
                 ORDER BY RE.ID_BILLING_PERIOD DESC) 'Elec_Estim'
FROM GCCOM_PAYMENT_FORM as PF
         inner join gccom_bill b on b.id_payment_form = pf.id_payment_form
         inner join gccom_billing_period bp on bp.id_billing_period = b.id_billing_period
         left join GCCB_NOTICE_BILL NB on b.ID_BILL = NB.ID_BILL
         left join GCCB_NOTICE x on nb.ID_NOTICE = x.ID_NOTICE
WHERE PF.PF_STATUS = '1000PFOSTS'
  and x.id_notice is null
  and year(convert(datetime, bp.period_name)) >= 2023
  and B.ID_BILLING_PERIOD <= 10000000204
  AND NOT EXISTS(
        SELECT 1
        FROM GCCOM_PAYMENT_FORM as PF1
                 inner join gccom_bill b1 on b1.id_payment_form = pf1.id_payment_form
                 inner join gccom_billing_period bp1 on bp1.id_billing_period = b1.id_billing_period
                 left join GCCB_NOTICE_BILL NB1 on b1.ID_BILL = NB1.ID_BILL
                 left join GCCB_NOTICE x1 on nb1.ID_NOTICE = x1.ID_NOTICE
        WHERE PF.PF_STATUS = '1000PFOSTS'
          and convert(datetime, bp1.period_name) > convert(datetime, bp.period_name)
          and x1.id_notice is not null
          and PF1.REFERENCE = PF.REFERENCE)
  and year(convert(datetime, bp.period_name)) >= 2023
ORDER BY B.ID_BILLING_PERIOD ASC;"""

# Bill statuses that never get a notice: left out of the page unless "show bills that need no notice" is ticked
# (RJ 2026-12-10, plan point 3: OK).
NO_NOTICE_EXPECTED = ("ESTFAC0007", "ESTFAC0028", "ESTFAC0010")

# First-level reason = the bill's own status (docs/ouc_knowledge/billing.md "Bill status" + "Why a bill stays before
# issuance"). [label, short explanation, tone]
STATUS_REASON = {
    "ESTFAC0015": ("Waiting for other services", "Bill generated, held until every service of the account has its bill for the period (INCMSSGD10).", "warn"),
    "ESTFAC0012": ("In invoicing, no notice", "Dispatched to collection; the notice is built by INCMSSGD15 from the notice temp row (NOTEMP).", "bad"),
    "ESTFAC0008": ("Generated, never dispatched", "Conformed bill not picked by INCMSSGD10 (route reading %, locks, waiting rules).", "info"),
    "ESTFAC0016": ("Waiting for the final bill", "A move-out service request is near (DAYSFINALB).", "info"),
    "ESTFAC0031": ("Pending approval", "Online billing bill waiting for approval.", "info"),
    "ESTFAC0005": ("Invoiced, but no notice row", "ESTFAC0005 should always have a GCCB_NOTICE_BILL row - data gap.", "bad"),
    "ESTFAC0007": ("Cancelled", "No notice expected.", "neutral"),
    "ESTFAC0028": ("Disputed and rebilled", "No notice expected - the rebilled bill carries it.", "neutral"),
    "ESTFAC0010": ("Claimed", "Under a rebilling activity - no notice expected yet.", "neutral"),
}

NOTEMP_LABEL = {
    "1000NOTEMP": "1000 queued", "2000NOTEMP": "2000 generating", "3000NOTEMP": "3000 processed",
    "4000NOTEMP": "4000 cancelled", "5000NOTEMP": "5000 for validation", "5002NOTEMP": "5002 held",
}

DETAIL_MAX_ROWS = 20000

_YM = re.compile(r"^(\d{4})-(\d{2})$")


def ym_to_date_literal(ym: str, *, next_month: bool = False) -> str:
    """'2026-11' -> "'20261101'" (first day of that month), or with next_month=True "'20261201'" (first day of the
    month after - the exclusive upper bound).
    Live 2026-12-10: CONVERT(datetime, PERIOD_NAME) does NOT give the 1st of the month - SQL Server reads
    '11-November 2026' as day 11 of November (2026-11-11), '2-February 2026' as 2026-02-02, every period date has
    day = month number. So a window is [first of `from` month, first of the month after `to`), never `<= 'yyyymm01'`
    (that would silently drop the `to` period itself)."""
    m = _YM.match(str(ym or "").strip())
    if not m or not (1 <= int(m.group(2)) <= 12):
        raise ValueError(f"Period must be YYYY-MM, got {ym!r}.")
    y, mo = int(m.group(1)), int(m.group(2))
    if next_month:
        y, mo = (y + 1, 1) if mo == 12 else (y, mo + 1)
    return format_sql_literal(f"{y:04d}{mo:02d}01")


def _status_filter(include_no_notice: bool, alias: str = "b") -> str:
    if include_no_notice:
        return ""
    return f"\n    AND {alias}.BILLING_STATUS NOT IN ({', '.join(format_sql_literal(s) for s in NO_NOTICE_EXPECTED)})"


def _refs_filter(refs: Iterable[str] | None, alias: str = "PF") -> str:
    refs = [r for r in (refs or []) if r]
    if not refs:
        return ""
    return f"\n    AND {alias}.REFERENCE IN ({', '.join(format_sql_literal(str(r)) for r in refs)})"


def build_pending_cte(from_ym: str, to_ym: str, *, include_no_notice: bool = False,
                      refs: Iterable[str] | None = None, period_id: int | None = None) -> str:
    """`noticed` + `pend` CTEs (see the module docstring for why this equals RJ's NOT EXISTS). `pend` = one row per
    pending bill: REFERENCE, ID_PAYMENT_FORM, ID_BILL, ID_BILLING_PERIOD, PERIOD_NAME, PERIOD_DATE, BILLING_STATUS,
    ID_OFFERED_SERVICE. The status filter only removes rows from the result, never from `noticed`, so an excluded
    0007 bill can't change which accounts count as pending."""
    d_from, d_to = ym_to_date_literal(from_ym), ym_to_date_literal(to_ym, next_month=True)
    one = f"\n    AND b.ID_BILLING_PERIOD = {format_sql_literal(int(period_id))}" if period_id is not None else ""
    # Only a notice in a LATER period can clear a pending bill, so `noticed` may start at the earliest period that
    # can be pending: the window start, or - for one opened period - that period itself (same result, far fewer
    # notices to scan: the October 2026 detail went from 104 s to the summary's speed).
    notice_from = d_from if period_id is None else (
        "(SELECT CONVERT(datetime, PERIOD_NAME) FROM GCCOM_BILLING_PERIOD "
        f"WHERE ID_BILLING_PERIOD = {format_sql_literal(int(period_id))})")
    return (
        "WITH noticed AS (\n"
        "  SELECT PF1.REFERENCE, MAX(CONVERT(datetime, bp1.PERIOD_NAME)) AS LAST_NOTICED\n"
        "  FROM GCCOM_PAYMENT_FORM PF1\n"
        "  JOIN GCCOM_BILL b1 ON b1.ID_PAYMENT_FORM = PF1.ID_PAYMENT_FORM\n"
        "  JOIN GCCOM_BILLING_PERIOD bp1 ON bp1.ID_BILLING_PERIOD = b1.ID_BILLING_PERIOD\n"
        "  JOIN GCCB_NOTICE_BILL NB1 ON NB1.ID_BILL = b1.ID_BILL\n"
        "  JOIN GCCB_NOTICE x1 ON x1.ID_NOTICE = NB1.ID_NOTICE\n"
        f"  WHERE CONVERT(datetime, bp1.PERIOD_NAME) >= {notice_from}{_refs_filter(refs, 'PF1')}\n"
        "  GROUP BY PF1.REFERENCE),\n"
        "pend AS (\n"
        "  SELECT PF.REFERENCE, PF.ID_PAYMENT_FORM, b.ID_BILL, b.ID_BILLING_PERIOD, bp.PERIOD_NAME,\n"
        "         CONVERT(datetime, bp.PERIOD_NAME) AS PERIOD_DATE, b.BILLING_STATUS, b.ID_OFFERED_SERVICE\n"
        "  FROM GCCOM_PAYMENT_FORM PF\n"
        "  JOIN GCCOM_BILL b ON b.ID_PAYMENT_FORM = PF.ID_PAYMENT_FORM\n"
        "  JOIN GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = b.ID_BILLING_PERIOD\n"
        "  LEFT JOIN GCCB_NOTICE_BILL NB ON NB.ID_BILL = b.ID_BILL\n"
        "  LEFT JOIN GCCB_NOTICE x ON x.ID_NOTICE = NB.ID_NOTICE\n"
        "  LEFT JOIN noticed n ON n.REFERENCE = PF.REFERENCE\n"
        "  WHERE PF.PF_STATUS = '1000PFOSTS'\n"
        "    AND x.ID_NOTICE IS NULL\n"
        f"    AND CONVERT(datetime, bp.PERIOD_NAME) >= {d_from}\n"
        f"    AND CONVERT(datetime, bp.PERIOD_NAME) < {d_to}\n"
        "    AND (n.LAST_NOTICED IS NULL OR n.LAST_NOTICED <= CONVERT(datetime, bp.PERIOD_NAME))"
        f"{one}{_status_filter(include_no_notice)}{_refs_filter(refs)}\n"
        ")\n"
    )


def build_summary_query(from_ym: str, to_ym: str, *, include_no_notice: bool = False,
                        refs: Iterable[str] | None = None) -> str:
    """Main page: one query, three grouping levels - (period, status), (period), () - so the distinct account counts
    are right at every level (one account can be pending in several periods / with several statuses).
    LVL: 0 = period + status, 1 = period total, 3 = grand total."""
    return build_pending_cte(from_ym, to_ym, include_no_notice=include_no_notice, refs=refs) + (
        "SELECT ID_BILLING_PERIOD, MAX(PERIOD_NAME) AS PERIOD_NAME, MAX(PERIOD_DATE) AS PERIOD_DATE, BILLING_STATUS,\n"
        "       COUNT(DISTINCT REFERENCE) AS ACCOUNTS, COUNT(DISTINCT ID_BILL) AS BILLS,\n"
        "       GROUPING(ID_BILLING_PERIOD) * 2 + GROUPING(BILLING_STATUS) AS LVL\n"
        "FROM pend\n"
        "GROUP BY GROUPING SETS ((ID_BILLING_PERIOD, BILLING_STATUS), (ID_BILLING_PERIOD), ())\n"
        "ORDER BY LVL, PERIOD_DATE, BILLS DESC;"
    )


def build_period_detail_query(period_id: int, from_ym: str, to_ym: str, *, include_no_notice: bool = False,
                              refs: Iterable[str] | None = None, limit: int = DETAIL_MAX_ROWS) -> str:
    """Opened period: one row per pending bill of that period. The window is kept so `noticed` is identical to the
    main page's (same accounts as the period's row there). Adds the service name, the bill's amount / dates and the
    newest GCCOM_NOTICE_TMP row of the bill (shown as data; the reason rules on it are Round 2)."""
    return build_pending_cte(from_ym, to_ym, include_no_notice=include_no_notice, refs=refs, period_id=period_id) + (
        f"SELECT TOP {int(limit)} p.REFERENCE, p.ID_PAYMENT_FORM, p.ID_BILL, p.BILLING_STATUS, p.ID_OFFERED_SERVICE,\n"
        "       os.NAME_TYPE AS SERVICE_NAME, b.BILL_TYPE, b.TOTAL_AMOUNT, b.CREATION_DATE, b.BILLING_DATE, b.DISPATCH_COLL_DATE,\n"
        "       nt.COD_STATUS AS NOTEMP_STATUS, nt.UPDATE_DATE AS NOTEMP_UPDATE_DATE\n"
        "FROM pend p\n"
        "JOIN GCCOM_BILL b ON b.ID_BILL = p.ID_BILL\n"
        "OUTER APPLY (SELECT TOP 1 o.NAME_TYPE FROM GCCOM_COMPANY_OFFERED_SERVICE o\n"
        "             WHERE o.ID_OFFERED_SERVICE = p.ID_OFFERED_SERVICE) os\n"
        "OUTER APPLY (SELECT TOP 1 t.COD_STATUS, t.UPDATE_DATE FROM GCCOM_NOTICE_TMP t\n"
        "             WHERE t.ID_BILL = p.ID_BILL ORDER BY t.UPDATE_DATE DESC) nt\n"
        "ORDER BY p.BILLING_STATUS, p.REFERENCE, p.ID_BILL;"
    )


def build_estimates_query(payment_form_ids: Iterable[int]) -> str:
    """RJ's Water_Estim / Elec_Estim, his exact sub-selects, for a list of payment forms (an opened period's accounts)."""
    ids = sorted({int(i) for i in payment_form_ids if i is not None})
    if not ids:
        raise ValueError("No payment forms.")

    def est(service: int) -> str:
        return (
            "(Select top 1 30 * SUM(CASE WHEN RE.DAILY_AVG_USAGE < 0 then 0 else RE.DAILY_AVG_USAGE end)\n"
            "   from GCGT_RE_READING as RE\n"
            "   INNER JOIN GCCOM_CONTRACTED_SERVICE as CS ON CS.ID_SECTOR_SUPPLY = RE.ID_SECTOR_SUPPLY\n"
            f"   WHERE CS.STATUS = 'ESTSC00002' and CS.ID_OFFERED_SERVICE = {service}\n"
            "     and CS.ID_PAYMENT_FORM = PF.ID_PAYMENT_FORM\n"
            "     and (RE.READING_TYPE = 'TIPTL00003' OR RE.READING_TYPE = 'TIPTL00005')\n"
            "     and RE.READY_USAGE is not null and RE.READ_STATUS = '7000STSRED'\n"
            "   GROUP BY RE.ID_BILLING_PERIOD ORDER BY RE.ID_BILLING_PERIOD DESC)"
        )
    return (
        f"SELECT PF.ID_PAYMENT_FORM,\n  {est(19)} AS WATER_ESTIM,\n  {est(1)} AS ELEC_ESTIM\n"
        "FROM GCCOM_PAYMENT_FORM PF\n"
        f"WHERE PF.ID_PAYMENT_FORM IN ({', '.join(str(i) for i in ids)});"
    )


def build_periods_query(since_year: int = 2023) -> str:
    """Billing periods for the from / to pickers, oldest first."""
    return (
        "SELECT ID_BILLING_PERIOD, PERIOD_NAME, CONVERT(datetime, PERIOD_NAME) AS PERIOD_DATE\n"
        "FROM GCCOM_BILLING_PERIOD\n"
        f"WHERE YEAR(CONVERT(datetime, PERIOD_NAME)) >= {int(since_year)}\n"
        "ORDER BY CONVERT(datetime, PERIOD_NAME), ID_BILLING_PERIOD;"
    )


# --- Round 2: services with no bill (RJ 2026-12-10) ---------------------------------------------------------------
# RJ, after Round 1: "maybe better make like a graph for the main page, then the idea is to find the service without a
# bill, so tell how many service and which service has no bill and why no bill" + "check if there is reading for the
# service apply for water and ele only" -> design (graph + "why no bill" panel + services per period) -> "proceed".
#
# A missing service = a Water (19) or Electricity (1) contracted service, status active / suspended / terminating
# (ESTSC00002 / 00007 / 00003 - today's status), of an account that has a pending bill at ESTFAC0015 ("waiting for other
# services") in that period, with NO GCCOM_BILL of its own (ID_CONTRACTED_SERVICE + ID_BILLING_PERIOD) in that period.
# Why = first match on the service's newest cycle / direct-connection reading of that period (GCGT_RE_READING by NISS
# = ID_SECTOR_SUPPLY + ID_BILLING_PERIOD, TIPTL00003 / 00005 - the same reading types as RJ's estimates) and its newest
# item to bill of that period (GCCOM_BILLING_SERVICE -> GCCOM_ITEMS_TO_BILL). Order = the order below.
# Round 2b (RJ 2026-12-10): + measuring point type (POINT_KIND) and reason NORMHIER (STTOBILL09 on a Normal point),
# + in the detail the account's services ("4 services · 3 with a bill") and the bills already created in the period,
# + per period the accounts waiting at 0015 with no Water / Elec missing (held by something else).
# Live 2026-12-10 (Jan-Nov 2026): 1,202 services (Water 843, Electricity 359); hierarchy 437, ITB anomalous 356, not
# calculated 130, no reading 114, reading anomalous 97, reading billed no bill 43, terminated 18, other 7.
# October 2026: 293 (hierarchy 112, ITB anomalous 86, no reading 45, reading anomalous 24, not calculated 19, gap 7).
# 16 s for the whole window, ~3 s for one period. A service missing in 3 periods counts 3 times (service x period).

MISSING_SERVICE_IDS = (1, 19)                      # RJ: "apply for water and ele only"
SERVICE_NAME = {1: "Electricity", 19: "Water"}
SERVICE_STATUSES_BILLABLE = ("ESTSC00002", "ESTSC00007", "ESTSC00003")   # active, suspended, terminating
PENDING_ANOMALY_STATUSES = ("ESTAN00001", "ESTAN00002", "ESTAN00006", "ESTAN00007", "ESTAN00009")

# RJ 2026-12-10 (round 2b): "tell if the service is a main, secondary or normal" - GCGT_RE_MEASUREMENT_POINT.MP_TYPE,
# codes as confirmed live in app/core/hierarchy_analysis.py (GCGT_RE_MP_TYPE lookup). The point used = the one the
# period's reading was taken on, else the supply's non-inactive (not 3000STAMPO) point, newest first.
# October 2026 (293 services): Secondary 164, Normal 117, Main 11, Main coupled 1; every secondary has ID_MAIN_MP.
POINT_KIND = {"TIPEQM0003": "Main", "TIPEQM0005": "Main coupled", "TIPEQM0002": "Secondary",
              "TIPEQM0001": "Normal", "TIPEQM0004": "Control"}

# code -> (label, why, fix menu page id or "", fix menu label, colour). Order = the CASE order in _REASON_CASE.
MISSING_REASONS = {
    "NORMHIER": ("Normal point held in hierarchy", "Item to bill STTOBILL09 on a Normal measuring point - it has no main point to wait for.",
                 "wrongstuckhierarchy", "Stuck Hierarchy ITBs", "#a855f7"),
    "HIER": ("Waiting for hierarchy", "Reading sent to bill, item to bill STTOBILL09 - the main point's reading is not processed yet.",
             "wrongstuckhierarchy", "Stuck Hierarchy ITBs", "#7c3aed"),
    "ITBANOM": ("Item to bill anomalous", "Item to bill STTOBILL00 - a billing anomaly is pending on it.",
                "anomalystats", "Anomaly Statistics", "#dc2626"),
    "NOREAD": ("No reading in the period", "No cycle / direct-connection reading for the NISS in this period.",
               "readingdiscrepancies", "Reading Discrepancies", "#f59e0b"),
    "RDANOM": ("Reading anomalous", "Reading 5000STSRED - usage anomaly, never sent to bill.",
               "readingvalidation", "Reading Validation", "#be185d"),
    "NOTCALC": ("Reading not calculated", "Reading 1000 / 4000STSRED - usage calculation (INCMSBID05) not done.",
                "readingvalidation", "Reading Validation", "#38bdf8"),
    "BILLEDGAP": ("Reading billed, no bill", "Reading 7000 / 7001STSRED but no bill for this service in the period - data gap.",
                  "bulkchecker", "Bulk Checker", "#64748b"),
    "TERM": ("Terminated, not billed", "Reading 8000STSRED (terminated not billed).", "bulkchecker", "Bulk Checker", "#cbd5e1"),
    "OTHER": ("Other", "Reading sent to bill, item to bill missing or still pending.", "", "", "#334155"),
}

_REASON_CASE = (
    "CASE WHEN it.STATUS = 'STTOBILL09' AND mp.MP_TYPE = 'TIPEQM0001' THEN 'NORMHIER'\n"
    "            WHEN it.STATUS = 'STTOBILL09' THEN 'HIER'\n"
    "            WHEN it.STATUS = 'STTOBILL00' THEN 'ITBANOM'\n"
    "            WHEN rd.READ_STATUS IS NULL THEN 'NOREAD'\n"
    "            WHEN rd.READ_STATUS = '5000STSRED' THEN 'RDANOM'\n"
    "            WHEN rd.READ_STATUS IN ('1000STSRED', '4000STSRED') THEN 'NOTCALC'\n"
    "            WHEN rd.READ_STATUS IN ('7000STSRED', '7001STSRED') THEN 'BILLEDGAP'\n"
    "            WHEN rd.READ_STATUS = '8000STSRED' THEN 'TERM'\n"
    "            ELSE 'OTHER' END"
)


def _missing_services_cte(from_ym: str, to_ym: str, *, refs: Iterable[str] | None = None,
                          period_id: int | None = None) -> str:
    """`pend` (Round 1, defaults) + `acc` (account x period with a 0015 bill) + `svc` (its Water / Elec services with no
    bill in that period) + `x` (newest reading, newest item to bill, reason)."""
    svc_ids = ", ".join(str(i) for i in MISSING_SERVICE_IDS)
    sts = ", ".join(format_sql_literal(s) for s in SERVICE_STATUSES_BILLABLE)
    cte = build_pending_cte(from_ym, to_ym, refs=refs, period_id=period_id).rstrip()
    return cte + (
        ",\nacc AS (SELECT DISTINCT REFERENCE, ID_PAYMENT_FORM, ID_BILLING_PERIOD, PERIOD_NAME, PERIOD_DATE FROM pend\n"
        "        WHERE BILLING_STATUS = 'ESTFAC0015'),\n"
        "svc AS (\n"
        "  SELECT acc.REFERENCE, acc.ID_PAYMENT_FORM, acc.ID_BILLING_PERIOD, acc.PERIOD_NAME, acc.PERIOD_DATE,\n"
        "         cs.ID_CONTRACTED_SERVICE, cs.ID_OFFERED_SERVICE, cs.STATUS AS CS_STATUS, cs.ID_SECTOR_SUPPLY\n"
        "  FROM acc JOIN GCCOM_CONTRACTED_SERVICE cs ON cs.ID_PAYMENT_FORM = acc.ID_PAYMENT_FORM\n"
        f"  WHERE cs.ID_OFFERED_SERVICE IN ({svc_ids}) AND cs.STATUS IN ({sts})\n"
        "    AND NOT EXISTS (SELECT 1 FROM GCCOM_BILL b2 WHERE b2.ID_CONTRACTED_SERVICE = cs.ID_CONTRACTED_SERVICE\n"
        "                    AND b2.ID_BILLING_PERIOD = acc.ID_BILLING_PERIOD)),\n"
        "x AS (\n"
        "  SELECT s.*, rd.ID_READING, rd.READ_STATUS, rd.READING_TYPE, rd.READING_DATE,\n"
        "         it.ID_ITEM_TO_BILL, it.STATUS AS ITB_STATUS,\n"
        "         mp.ID_MEASURING_POINT AS ID_MP, mp.MP_TYPE, mp.ID_MAIN_MP, mp.STATUS AS MP_STATUS,\n"
        f"         {_REASON_CASE} AS REASON\n"
        "  FROM svc s\n"
        "  OUTER APPLY (SELECT TOP 1 r.ID_READING, r.ID_MEASURING_POINT, r.READ_STATUS, r.READING_TYPE, r.READING_DATE\n"
        "               FROM GCGT_RE_READING r\n"
        "               WHERE r.ID_SECTOR_SUPPLY = s.ID_SECTOR_SUPPLY AND r.ID_BILLING_PERIOD = s.ID_BILLING_PERIOD\n"
        "                 AND r.READING_TYPE IN ('TIPTL00003', 'TIPTL00005')\n"
        "               ORDER BY r.READING_DATE DESC, r.ID_READING DESC) rd\n"
        "  OUTER APPLY (SELECT TOP 1 i.ID_ITEM_TO_BILL, i.STATUS FROM GCCOM_BILLING_SERVICE bs\n"
        "               JOIN GCCOM_ITEMS_TO_BILL i ON i.ID_BILLING_SERVICE = bs.ID_BILLING_SERVICE\n"
        "               WHERE bs.ID_CONTRACTED_SERVICE = s.ID_CONTRACTED_SERVICE AND i.ID_BILLING_PERIOD = s.ID_BILLING_PERIOD\n"
        "               ORDER BY i.CREATION_DATE DESC, i.ID_ITEM_TO_BILL DESC) it\n"
        "  OUTER APPLY (SELECT TOP 1 m.ID_MEASURING_POINT, m.MP_TYPE, m.ID_MAIN_MP, m.STATUS FROM GCGT_RE_MEASUREMENT_POINT m\n"
        "               WHERE m.ID_SECTOR_SUPPLY = s.ID_SECTOR_SUPPLY\n"
        "               ORDER BY CASE WHEN m.ID_MEASURING_POINT = rd.ID_MEASURING_POINT THEN 0 ELSE 1 END,\n"
        "                        CASE WHEN m.STATUS = '3000STAMPO' THEN 1 ELSE 0 END, m.ID_MEASURING_POINT DESC) mp)\n"
    )


def build_missing_services_summary_query(from_ym: str, to_ym: str, *, refs: Iterable[str] | None = None) -> str:
    """Main page graph: missing services per period x service x reason x measuring point type, plus (KIND = 'ACC_OTHER')
    per period the accounts waiting at 0015 with NO Water / Elec service missing - held by something else (Rate,
    Sanitary, ...), counted so they are not lost (RJ 2026-12-10, round 2b)."""
    return _missing_services_cte(from_ym, to_ym, refs=refs) + (
        "SELECT 'SVC' AS KIND, ID_BILLING_PERIOD, MAX(PERIOD_NAME) AS PERIOD_NAME, MAX(PERIOD_DATE) AS PERIOD_DATE,\n"
        "       ID_OFFERED_SERVICE, REASON, MP_TYPE, COUNT(*) AS SERVICES, COUNT(DISTINCT REFERENCE) AS ACCOUNTS\n"
        "FROM x\n"
        "GROUP BY ID_BILLING_PERIOD, ID_OFFERED_SERVICE, REASON, MP_TYPE\n"
        "UNION ALL\n"
        "SELECT 'ACC_OTHER', a.ID_BILLING_PERIOD, MAX(a.PERIOD_NAME), MAX(a.PERIOD_DATE), NULL, NULL, NULL, 0, COUNT(*)\n"
        "FROM acc a\n"
        "WHERE NOT EXISTS (SELECT 1 FROM svc s WHERE s.ID_PAYMENT_FORM = a.ID_PAYMENT_FORM AND s.ID_BILLING_PERIOD = a.ID_BILLING_PERIOD)\n"
        "GROUP BY a.ID_BILLING_PERIOD\n"
        "ORDER BY KIND DESC, PERIOD_DATE, ID_OFFERED_SERVICE, SERVICES DESC;"
    )


def build_missing_services_detail_query(period_id: int, from_ym: str, to_ym: str, *,
                                        refs: Iterable[str] | None = None, limit: int = DETAIL_MAX_ROWS) -> str:
    """Opened period: one row per missing service - account, NISS, service, contract status, reading, item to bill,
    the newest pending billing anomaly of its billing service, reason."""
    an = ", ".join(format_sql_literal(s) for s in PENDING_ANOMALY_STATUSES)
    return _missing_services_cte(from_ym, to_ym, refs=refs, period_id=period_id) + (
        f"SELECT TOP {int(limit)} x.REFERENCE, x.ID_PAYMENT_FORM, x.ID_CONTRACTED_SERVICE, x.ID_OFFERED_SERVICE, x.CS_STATUS,\n"
        "       ss.NISS, x.ID_READING, x.READ_STATUS, x.READING_TYPE, x.READING_DATE, x.ID_ITEM_TO_BILL, x.ITB_STATUS,\n"
        "       an.ID_ANOMALOUS, an.ANOMALOUS_STATUS, an.DETECTION_DATE, an.ANOMALY_COD, an.ANOMALY_NAME, x.REASON,\n"
        "       ra.RE_ID_ANOMALOUS, ra.RE_STATUS, ra.RE_DATE, rt.RE_TYPES,\n"
        "       x.ID_MP, x.MP_TYPE, x.MP_STATUS, x.ID_MAIN_MP, mss.NISS AS MAIN_NISS,\n"
        "       ac.N_SVC, ac.N_SVC_BILLED, bl.BILLS\n"
        "FROM x\n"
        "LEFT JOIN GCCOM_SECTOR_SUPPLY ss ON ss.ID_SECTOR_SUPPLY = x.ID_SECTOR_SUPPLY\n"
        "LEFT JOIN GCGT_RE_MEASUREMENT_POINT mm ON mm.ID_MEASURING_POINT = x.ID_MAIN_MP\n"
        "LEFT JOIN GCCOM_SECTOR_SUPPLY mss ON mss.ID_SECTOR_SUPPLY = mm.ID_SECTOR_SUPPLY\n"
        # RJ 2026-12-10: "in the detail, i want to see also the bills that are created already, and how many services"
        # (no subquery inside SUM() in SQL Server - count the non-null side of an OUTER APPLY instead)
        "OUTER APPLY (SELECT COUNT(*) AS N_SVC, COUNT(hb.HAS_BILL) AS N_SVC_BILLED\n"
        "             FROM GCCOM_CONTRACTED_SERVICE c\n"
        "             OUTER APPLY (SELECT TOP 1 1 AS HAS_BILL FROM GCCOM_BILL b3 WHERE b3.ID_CONTRACTED_SERVICE = c.ID_CONTRACTED_SERVICE\n"
        "                          AND b3.ID_BILLING_PERIOD = x.ID_BILLING_PERIOD) hb\n"
        f"             WHERE c.ID_PAYMENT_FORM = x.ID_PAYMENT_FORM AND c.STATUS IN ({', '.join(format_sql_literal(v) for v in SERVICE_STATUSES_BILLABLE)})) ac\n"
        "OUTER APPLY (SELECT STRING_AGG(CAST(CONCAT(ISNULL(o.NAME_TYPE, CAST(b4.ID_OFFERED_SERVICE AS varchar(15))), '|', b4.BILLING_STATUS, '|',\n"
        "                                          b4.ID_BILL) AS varchar(120)), ';') AS BILLS\n"
        "             FROM GCCOM_BILL b4\n"
        "             OUTER APPLY (SELECT TOP 1 co.NAME_TYPE FROM GCCOM_COMPANY_OFFERED_SERVICE co\n"
        "                          WHERE co.ID_OFFERED_SERVICE = b4.ID_OFFERED_SERVICE) o\n"
        "             WHERE b4.ID_PAYMENT_FORM = x.ID_PAYMENT_FORM AND b4.ID_BILLING_PERIOD = x.ID_BILLING_PERIOD) bl\n"
        # RJ 2026-12-21: "for the pending bill, if the reason is anomaly, specify the anomaly" - the billing anomaly's type
        # (ID_PRINCIPAL_ANOMALY -> GCCOM_BILL_ANOMALY_COMPANY, English name from GCTS_DICTIONARY like Anomaly Statistics)
        "OUTER APPLY (SELECT TOP 1 a.ID_ANOMALOUS, a.ANOMALOUS_STATUS, a.DETECTION_DATE, c.ANOMALY_COD,\n"
        "                    COALESCE(dc.TEXT, c.DESCRIPTION) AS ANOMALY_NAME FROM GCCOM_BILLING_SERVICE bs\n"
        "             JOIN GCCOM_ANOMALOUS a ON a.ID_BILLING_SERVICE = bs.ID_BILLING_SERVICE\n"
        "             LEFT JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY\n"
        "             LEFT JOIN GCTS_DICTIONARY dc ON dc.ID = c.NAME_TYPE_XI18N AND dc.LOCALE = 'EN'\n"
        f"             WHERE bs.ID_CONTRACTED_SERVICE = x.ID_CONTRACTED_SERVICE AND a.ANOMALOUS_STATUS IN ({an})\n"
        "             ORDER BY a.DETECTION_DATE DESC, a.ID_ANOMALOUS DESC) an\n"
        # reading anomalous (RDANOM): reading -> GCGT_RE_ANOMALY_SET.ID_READING (RJ's join hint 2026-10-06) -> header
        # (pending 1000ANMSTA first, then newest) -> its detail anomalies -> param -> master; every type, most severe first.
        # Live Nov 2026: all 49 RDANOM readings linked (GCGT_RE_ANOMALY.ID_READING alone only reached 11).
        "OUTER APPLY (SELECT TOP 1 h.ID_ANOMALOUS AS RE_ID_ANOMALOUS, h.STATUS AS RE_STATUS, h.ANOMALY_DATE AS RE_DATE\n"
        "             FROM OUC_COMMON_ADMIN.GCGT_RE_ANOMALY_SET s\n"
        "             JOIN OUC_COMMON_ADMIN.GCGT_RE_ANOMALOUS h ON h.ID_ANOMALOUS = s.ID_ANOMALOUS\n"
        "             WHERE x.REASON = 'RDANOM' AND s.ID_READING = x.ID_READING\n"
        "             ORDER BY CASE WHEN h.STATUS = '1000ANMSTA' THEN 0 ELSE 1 END, h.ANOMALY_DATE DESC, h.ID_ANOMALOUS DESC) ra\n"
        "OUTER APPLY (SELECT STRING_AGG(CAST(CONCAT(t.LVL, '~', t.CODE, '~', t.NAME) AS varchar(400)), '|')\n"
        "                    WITHIN GROUP (ORDER BY t.LVL DESC, t.CODE) AS RE_TYPES\n"
        "             FROM (SELECT DISTINCT p.ANOMALY_LEVEL AS LVL, m.ANOMALY_CODE AS CODE, COALESCE(dm.TEXT, m.ANOMALY_NAME) AS NAME\n"
        "                   FROM OUC_COMMON_ADMIN.GCGT_RE_ANOMALY y\n"
        "                   LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_ANOMALY_PARAM p ON p.ID_ANOMALY_PARAM = y.ID_ANOMALY_PARAM\n"
        "                   LEFT JOIN OUC_COMMON_ADMIN.GCGT_RE_ANOMALY_MASTER m ON m.ID_ANOMALY_MASTER = p.ID_ANOMALY_MASTER\n"
        "                   LEFT JOIN GCTS_DICTIONARY dm ON dm.ID = m.ANOMALY_NAME_XI18N AND dm.LOCALE = 'EN'\n"
        "                   WHERE y.ID_ANOMALOUS = ra.RE_ID_ANOMALOUS) t) rt\n"
        "ORDER BY x.REASON, x.ID_OFFERED_SERVICE, x.REFERENCE;"
    )


# --- Round 2c: hierarchies (RJ 2026-12-10) --------------------------------------------------------------------------
# RJ: "for Pending bills, create a tab for each billing period, i want to see the hierarchies that are pending, so you
# need to show me the main, and the secondaries and Identify which is problematic" + "if its also a hierarch, add a link
# to open the hierarchy detail for that period, list main, and all secondaries and identify which is problematic and why
# it is problematic" + "i mean in the deatail" -> design screens 4 + 5 -> "proceed".
# A pending hierarchy (per period) = a main measuring point (MP_TYPE Main / Main coupled) that is itself one of the
# period's missing services, or is the ID_MAIN_MP of one. Per main: its newest reading of the period (any type - a
# main's billable reading can be a distribution reading, TIPTL00017), newest item to bill and bill of its supply, and
# counts over its non-inactive secondaries (ID_MAIN_MP = main, STATUS <> 3000STAMPO). Which point is the problem and
# why is decided in web/pending_bills.py (hierarchy_problem / point_status) from these raw values.
# Live October 2026: 13 mains behind the 108 "waiting for hierarchy" secondaries - main reading 5000 x9, no calculated
# cycle reading x2 (newest is installation / control), main terminated 8000 x1, main billed + 3 secondaries still at
# STTOBILL09 x1 (main MP 120929: 26 secondaries, 16 billed, 7 disconnected).
MAIN_POINT_TYPES = ("TIPEQM0003", "TIPEQM0005")


def _point_cols(alias: str, period: str) -> str:
    """Newest reading (by measuring point), newest item to bill + bills (by the point's supply) of one point."""
    return (
        f"  OUTER APPLY (SELECT TOP 1 r.ID_READING, r.READ_STATUS, r.READING_TYPE, r.READING_DATE FROM GCGT_RE_READING r\n"
        f"               WHERE r.ID_MEASURING_POINT = {alias}.ID_MEASURING_POINT AND r.ID_BILLING_PERIOD = {period}\n"
        f"               ORDER BY r.READING_DATE DESC, r.ID_READING DESC) {alias}rd\n"
        f"  OUTER APPLY (SELECT TOP 1 i.ID_ITEM_TO_BILL, i.STATUS FROM GCCOM_CONTRACTED_SERVICE c\n"
        f"               JOIN GCCOM_BILLING_SERVICE bs ON bs.ID_CONTRACTED_SERVICE = c.ID_CONTRACTED_SERVICE\n"
        f"               JOIN GCCOM_ITEMS_TO_BILL i ON i.ID_BILLING_SERVICE = bs.ID_BILLING_SERVICE\n"
        f"               WHERE c.ID_SECTOR_SUPPLY = {alias}.ID_SECTOR_SUPPLY AND i.ID_BILLING_PERIOD = {period}\n"
        f"               ORDER BY i.CREATION_DATE DESC, i.ID_ITEM_TO_BILL DESC) {alias}it\n"
        f"  OUTER APPLY (SELECT TOP 1 1 AS X FROM GCCOM_CONTRACTED_SERVICE c JOIN GCCOM_BILL b ON b.ID_CONTRACTED_SERVICE = c.ID_CONTRACTED_SERVICE\n"
        f"               WHERE c.ID_SECTOR_SUPPLY = {alias}.ID_SECTOR_SUPPLY AND b.ID_BILLING_PERIOD = {period}) {alias}bl\n"
    )


def build_hierarchies_query(period_id: int, from_ym: str, to_ym: str, *, refs: Iterable[str] | None = None) -> str:
    """Period view, tab Hierarchies: one row per pending hierarchy (main) with the main's reading / item to bill / bill,
    its secondaries' counts and which of the period's missing services hang on it (PENDING_MPS)."""
    pid = format_sql_literal(int(period_id))
    mains = ", ".join(format_sql_literal(t) for t in MAIN_POINT_TYPES)
    return _missing_services_cte(from_ym, to_ym, refs=refs, period_id=period_id) + (
        ",\nhm AS (\n"
        f"  SELECT CASE WHEN x.ID_MAIN_MP IS NOT NULL THEN x.ID_MAIN_MP ELSE x.ID_MP END AS ID_MAIN, COUNT(*) AS N_PENDING,\n"
        "         STRING_AGG(CAST(CONCAT(x.ID_MP, ':', x.REASON) AS varchar(60)), ',') AS PENDING_MPS\n"
        "  FROM x\n"
        f"  WHERE x.ID_MAIN_MP IS NOT NULL OR x.MP_TYPE IN ({mains})\n"
        "  GROUP BY CASE WHEN x.ID_MAIN_MP IS NOT NULL THEN x.ID_MAIN_MP ELSE x.ID_MP END)\n"
        "SELECT hm.ID_MAIN, hm.N_PENDING, hm.PENDING_MPS, mm.MP_TYPE AS M_TYPE, mm.STATUS AS M_STATUS, ss.NISS AS M_NISS,\n"
        "       (SELECT TOP 1 pf.REFERENCE FROM GCCOM_CONTRACTED_SERVICE c JOIN GCCOM_PAYMENT_FORM pf ON pf.ID_PAYMENT_FORM = c.ID_PAYMENT_FORM\n"
        "        WHERE c.ID_SECTOR_SUPPLY = mm.ID_SECTOR_SUPPLY ORDER BY c.ID_CONTRACTED_SERVICE DESC) AS M_ACCOUNT,\n"
        "       mmrd.READ_STATUS AS M_RD, mmrd.READING_TYPE AS M_RT, mmrd.READING_DATE AS M_RD_DATE, mmit.STATUS AS M_ITB,\n"
        "       CASE WHEN mmbl.X IS NULL THEN 0 ELSE 1 END AS M_BILL,\n"
        "       sec.N_SEC, sec.N_SEC_09, sec.N_SEC_BILLED, sec.N_SEC_RDPROB, sec.N_SEC_DISC\n"
        "FROM hm\n"
        "JOIN GCGT_RE_MEASUREMENT_POINT mm ON mm.ID_MEASURING_POINT = hm.ID_MAIN\n"
        "LEFT JOIN GCCOM_SECTOR_SUPPLY ss ON ss.ID_SECTOR_SUPPLY = mm.ID_SECTOR_SUPPLY\n"
        + _point_cols("mm", pid) +
        "  OUTER APPLY (\n"
        "    SELECT COUNT(*) AS N_SEC,\n"
        "           SUM(CASE WHEN spit.STATUS = 'STTOBILL09' THEN 1 ELSE 0 END) AS N_SEC_09,\n"
        "           COUNT(spbl.X) AS N_SEC_BILLED,\n"
        "           SUM(CASE WHEN sp.STATUS = '1000STAMPO' AND spbl.X IS NULL AND ISNULL(spit.STATUS, '') <> 'STTOBILL09'\n"
        "                     AND (sprd.READ_STATUS IS NULL OR sprd.READ_STATUS IN ('5000STSRED', '1000STSRED', '4000STSRED'))\n"
        "                    THEN 1 ELSE 0 END) AS N_SEC_RDPROB,\n"
        "           SUM(CASE WHEN sp.STATUS <> '1000STAMPO' THEN 1 ELSE 0 END) AS N_SEC_DISC\n"
        "    FROM GCGT_RE_MEASUREMENT_POINT sp\n"
        + _point_cols("sp", pid).replace("\n  OUTER APPLY", "\n    OUTER APPLY").replace("  OUTER APPLY", "    OUTER APPLY", 1) +
        "    WHERE sp.ID_MAIN_MP = hm.ID_MAIN AND sp.STATUS <> '3000STAMPO') sec\n"
        "ORDER BY sec.N_SEC_09 DESC, hm.N_PENDING DESC;"
    )


def build_hierarchy_detail_query(period_id: int, main_mp: int) -> str:
    """View hierarchy: the main + all its non-inactive secondaries, each with reading, item to bill, bills of the period."""
    pid = format_sql_literal(int(period_id))
    mp = format_sql_literal(int(main_mp))
    return (
        "WITH pts AS (\n"
        "  SELECT 'Main' AS ROLE, ID_MEASURING_POINT, MP_TYPE, STATUS, ID_SECTOR_SUPPLY, ID_MAIN_MP FROM GCGT_RE_MEASUREMENT_POINT\n"
        f"  WHERE ID_MEASURING_POINT = {mp}\n"
        "  UNION ALL\n"
        "  SELECT 'Secondary', ID_MEASURING_POINT, MP_TYPE, STATUS, ID_SECTOR_SUPPLY, ID_MAIN_MP FROM GCGT_RE_MEASUREMENT_POINT\n"
        f"  WHERE ID_MAIN_MP = {mp} AND STATUS <> '3000STAMPO')\n"
        "SELECT p.ROLE, p.ID_MEASURING_POINT, p.MP_TYPE, p.STATUS AS MP_STATUS, ss.NISS,\n"
        "       (SELECT TOP 1 pf.REFERENCE FROM GCCOM_CONTRACTED_SERVICE c JOIN GCCOM_PAYMENT_FORM pf ON pf.ID_PAYMENT_FORM = c.ID_PAYMENT_FORM\n"
        "        WHERE c.ID_SECTOR_SUPPLY = p.ID_SECTOR_SUPPLY ORDER BY c.ID_CONTRACTED_SERVICE DESC) AS ACCOUNT,\n"
        "       prd.ID_READING, prd.READ_STATUS, prd.READING_TYPE, prd.READING_DATE, pit.ID_ITEM_TO_BILL, pit.STATUS AS ITB_STATUS,\n"
        "       (SELECT STRING_AGG(CAST(CONCAT(ISNULL(o.NAME_TYPE, CAST(b.ID_OFFERED_SERVICE AS varchar(15))), '|', b.BILLING_STATUS, '|', b.ID_BILL)\n"
        "                               AS varchar(120)), ';')\n"
        "        FROM GCCOM_CONTRACTED_SERVICE c JOIN GCCOM_BILL b ON b.ID_CONTRACTED_SERVICE = c.ID_CONTRACTED_SERVICE\n"
        "        OUTER APPLY (SELECT TOP 1 co.NAME_TYPE FROM GCCOM_COMPANY_OFFERED_SERVICE co WHERE co.ID_OFFERED_SERVICE = b.ID_OFFERED_SERVICE) o\n"
        f"        WHERE c.ID_SECTOR_SUPPLY = p.ID_SECTOR_SUPPLY AND b.ID_BILLING_PERIOD = {pid}) AS BILLS\n"
        "FROM pts p\n"
        "LEFT JOIN GCCOM_SECTOR_SUPPLY ss ON ss.ID_SECTOR_SUPPLY = p.ID_SECTOR_SUPPLY\n"
        + _point_cols("p", pid).replace("pbl", "pbx") +
        "ORDER BY CASE p.ROLE WHEN 'Main' THEN 0 ELSE 1 END, ss.NISS;"
    )
