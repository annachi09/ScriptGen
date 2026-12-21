"""
Known technical anomalies, case 3 - ERRTARIFF "Tariff does not match with RSC+Exceptional tariff" (RJ, 2026-12-21).

RJ: "IN THE known anomalies, create new one for incorrect tariff, if it is [electricity], sanitary or water add a column
if the one with anomaly has different billing class compared to the rest of the contracted service same as its id
payment form, do not include rate in the checking of billing class" + his check query:
    select PF.REFERENCE, CS.ID_CONTRACTED_SERVICE, ID_OFFERED_SERVICE, BILLING_CLASS
    from GCCOM_CONTRACTED_SERVICE cs join GCCOM_PAYMENT_FORM pf on cs.ID_PAYMENT_FORM = pf.ID_PAYMENT_FORM
    where pf.reference = '1100537982';

GCCOM_BILL_ANOMALY_COMPANY: ERRTARIFF = 10000000007 (water), 10000000009 (electricity), 10000000010, 10000000029.
Live 2026-12-21: 614 pending (578 electricity, 36 water, 0 sanitary), all on items to bill STTOBILL00.
The anomaly's contract = GCCOM_ANOMALOUS.ID_BILLING_SERVICE -> GCCOM_BILLING_SERVICE -> GCCOM_CONTRACTED_SERVICE.
Billing-class check (Rate 176 left out, the anomaly's own contract left out).
RJ 2026-12-21 (later): "do not consider terminated and cancelled. also to tag it, the other service should also not have
incorrect tariff anomaly" -> other services = not ESTSC00004 Terminated (Baja) / ESTSC00005 Cancelled (Anulado):
  alone      - no other such service on the account
  same       - every other one has the same BILLING_CLASS
  different  - TAGGED: another one has a different class AND has no pending ERRTARIFF of its own
  other_err  - only services that also have a pending ERRTARIFF differ (not tagged)
RJ 2026-12-21 (15:04): "for the incorrect tariff, exclude cases where the tariff of electricity is E-C22" -> anomalies on an
electricity contract whose billing-service tariff is E-C22 (Commercial with domestic price) are left out (list + count).
RJ 2026-12-21 (16:13): "the main driver is it has an existing unresolved incorrect tariff anomaly, only those will be listed.
I need to have the account and the supply where anomaly is detected and the compared other service. group it by the service"
-> each compared service now carries its NISS (7th field of the OTHERS text); the page groups by the anomaly's service, one row per
anomaly x compared service.
Read only (no fix asked). Pure logic: SQL text + shaping; the caller runs it.
"""
from __future__ import annotations

from .sql_format import format_sql_literal

ANOMALY_CODE = "ERRTARIFF"
PENDING_STATUSES = ("ESTAN00001", "ESTAN00002", "ESTAN00006", "ESTAN00007", "ESTAN00009")
RATE_SERVICE = 176
EXCLUDED_ELEC_RATE_CODES = ("E-C22",)     # RJ 2026-12-21: not listed when the electricity tariff is one of these

EXCLUDED_OTHER = ("ESTSC00004", "ESTSC00005")   # Terminated (Baja), Cancelled (Anulado) - not compared
SERVICES = {1: "Electricity", 19: "Water", 190: "Sanitary", 176: "Rate"}
CS_STATUS = {"ESTSC00002": "Active", "ESTSC00003": "Pending termination", "ESTSC00004": "Terminated",
             "ESTSC00007": "Suspended", "ESTSC00001": "Pending", "ESTSC00005": "Cancelled"}
CHECK_LABELS = {"alone": "No other service", "same": "Same billing class", "different": "Different billing class",
                "other_err": "Different, but that service also has ERRTARIFF"}
VARIANT = {"id": "errtariff", "code": ANOMALY_CODE, "title": "Incorrect tariff",
           "desc": "Pending ERRTARIFF (tariff vs RSC + exceptional tariff) with the billing-class check against the account's other services."}


def _st() -> str:
    return ", ".join(f"'{s}'" for s in PENDING_STATUSES)


def build_detect_query(inputs: list[str] | None = None) -> str:
    excl = ", ".join(f"'{s}'" for s in EXCLUDED_OTHER)
    find = ""
    if inputs:
        lst = ", ".join(format_sql_literal(t) for t in inputs)
        find = (f"\n  AND (pf.REFERENCE IN ({lst}) OR ss.NISS IN ({lst}) OR CAST(a.ID_ANOMALOUS AS varchar(30)) IN ({lst})"
                f" OR CAST(cs.ID_CONTRACTED_SERVICE AS varchar(30)) IN ({lst}))")
    return f"""
SELECT a.ID_ANOMALOUS, a.ANOMALOUS_STATUS, a.DETECTION_DATE, c.ID_BILL_ANOM_COMP,
       pf.REFERENCE AS ACCOUNT, re.FULL_NAME AS CUSTOMER, re.NATIONALITY,
       cs.ID_CONTRACTED_SERVICE AS CS, cs.ID_OFFERED_SERVICE AS OFFERED, cs.STATUS AS CS_STATUS, cs.FROM_DATE AS CS_FROM,
       cs.ID_SECTOR_SUPPLY, ss.NISS, cs.BILLING_CLASS, sg.NAME_TYPE AS BILLING_CLASS_NAME, cs.COD_EXCTARIFF, et.NAME_TYPE AS EXCTARIFF_NAME,
       bs.ID_BILLING_SERVICE, bs.ID_FARE, f.RATE_CODE, f.NAME_TYPE AS FARE_NAME, rsc.RSC,
       i.ID_ITEM_TO_BILL AS ITB, i.STATUS AS ITB_STATUS, i.ID_BILLING_PERIOD, bp.PERIOD_NAME,
       o.N_OTHER, o.N_DIFF, o.N_DIFF_ERR, o.OTHERS
FROM OUC_ADMIN.GCCOM_ANOMALOUS a WITH (NOLOCK)
JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY AND c.ANOMALY_COD = '{ANOMALY_CODE}'
JOIN GCCOM_BILLING_SERVICE bs WITH (NOLOCK) ON bs.ID_BILLING_SERVICE = a.ID_BILLING_SERVICE
JOIN GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK) ON cs.ID_CONTRACTED_SERVICE = bs.ID_CONTRACTED_SERVICE
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = cs.ID_SECTOR_SUPPLY
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = cs.ID_PAYMENT_FORM
LEFT JOIN GCCD_RELATIONSHIP re WITH (NOLOCK) ON re.ID_RELATIONSHIP = pf.ID_CUSTOMER
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_SEGMENT sg ON sg.ID_SEGMENT = cs.BILLING_CLASS
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_EXCEPTIONAL_TARIFFS et ON et.COD_DEVELOP = cs.COD_EXCTARIFF
LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE f ON f.ID_FARE = bs.ID_FARE
LEFT JOIN OUC_ADMIN.GCCOM_ITEMS_TO_BILL i WITH (NOLOCK) ON i.ID_ITEM_TO_BILL = a.ID_ITEM_TO_BILL
LEFT JOIN GCCOM_BILLING_PERIOD bp ON bp.ID_BILLING_PERIOD = i.ID_BILLING_PERIOD
OUTER APPLY (SELECT TOP 1 CONCAT(r.RSC_CODE, ' - ', r.RSC_CODE_DESC) AS RSC
             FROM GCCOM_RSCODE_CONFIGURATION r
             WHERE r.EXCEPTIONAL_TARIFF = cs.COD_EXCTARIFF AND r.ID_SECTOR = ss.ID_SECTOR AND r.ID_SEGMENT = cs.BILLING_CLASS
               AND (r.NATIONALITY IS NULL OR r.NATIONALITY = re.NATIONALITY)
             ORDER BY CASE WHEN r.NATIONALITY = re.NATIONALITY THEN 0 ELSE 1 END) rsc
OUTER APPLY (SELECT COUNT(*) AS N_OTHER,
                    SUM(CASE WHEN z.D = 1 AND z.E = 0 THEN 1 ELSE 0 END) AS N_DIFF,
                    SUM(CASE WHEN z.D = 1 AND z.E = 1 THEN 1 ELSE 0 END) AS N_DIFF_ERR,
                    STRING_AGG(z.TXT, '|') AS OTHERS
             FROM (SELECT CASE WHEN ISNULL(x.BILLING_CLASS, 0) <> ISNULL(cs.BILLING_CLASS, 0) THEN 1 ELSE 0 END AS D,
                          CASE WHEN EXISTS (SELECT 1 FROM OUC_ADMIN.GCCOM_ANOMALOUS a2 WITH (NOLOCK)
                                            JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c2 ON c2.ID_BILL_ANOM_COMP = a2.ID_PRINCIPAL_ANOMALY AND c2.ANOMALY_COD = '{ANOMALY_CODE}'
                                            JOIN GCCOM_BILLING_SERVICE b2 WITH (NOLOCK) ON b2.ID_BILLING_SERVICE = a2.ID_BILLING_SERVICE
                                            WHERE b2.ID_CONTRACTED_SERVICE = x.ID_CONTRACTED_SERVICE AND a2.ANOMALOUS_STATUS IN ({_st()}))
                               THEN 1 ELSE 0 END AS E,
                          x.ID_OFFERED_SERVICE, x.ID_CONTRACTED_SERVICE, x.STATUS, x.BILLING_CLASS, xs.NAME_TYPE, xss.NISS AS XNISS
                   FROM GCCOM_CONTRACTED_SERVICE x WITH (NOLOCK)
                   LEFT JOIN OUC_COMMON_ADMIN.GCCOM_SEGMENT xs ON xs.ID_SEGMENT = x.BILLING_CLASS
                   LEFT JOIN GCCOM_SECTOR_SUPPLY xss WITH (NOLOCK) ON xss.ID_SECTOR_SUPPLY = x.ID_SECTOR_SUPPLY
                   WHERE x.ID_PAYMENT_FORM = cs.ID_PAYMENT_FORM AND x.ID_CONTRACTED_SERVICE <> cs.ID_CONTRACTED_SERVICE
                     AND x.ID_OFFERED_SERVICE <> {RATE_SERVICE} AND x.STATUS NOT IN ({excl})) y
             CROSS APPLY (SELECT y.D, y.E, CONCAT(y.ID_OFFERED_SERVICE, '~', y.ID_CONTRACTED_SERVICE, '~', y.STATUS, '~', y.BILLING_CLASS, '~', y.NAME_TYPE, '~', y.E, '~', y.XNISS) AS TXT) z) o
WHERE a.ANOMALOUS_STATUS IN ({_st()}){_excl_sql()}{find}
ORDER BY CASE WHEN o.N_DIFF > 0 THEN 0 ELSE 1 END, a.ID_ANOMALOUS DESC"""


def _excl_sql() -> str:
    codes = ", ".join(f"'{c}'" for c in EXCLUDED_ELEC_RATE_CODES)
    return f"\n  AND NOT (cs.ID_OFFERED_SERVICE = 1 AND ISNULL(f.RATE_CODE, '') IN ({codes}))"


def build_count_query() -> str:
    return ("SELECT COUNT(*) AS N FROM OUC_ADMIN.GCCOM_ANOMALOUS a WITH (NOLOCK)\n"
            f"JOIN OUC_ADMIN.GCCOM_BILL_ANOMALY_COMPANY c ON c.ID_BILL_ANOM_COMP = a.ID_PRINCIPAL_ANOMALY AND c.ANOMALY_COD = '{ANOMALY_CODE}'\n"
            "JOIN GCCOM_BILLING_SERVICE bs WITH (NOLOCK) ON bs.ID_BILLING_SERVICE = a.ID_BILLING_SERVICE\n"
            "JOIN GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK) ON cs.ID_CONTRACTED_SERVICE = bs.ID_CONTRACTED_SERVICE\n"
            "LEFT JOIN OUC_COMMON_ADMIN.GCCOM_FARE f ON f.ID_FARE = bs.ID_FARE\n"
            f"WHERE a.ANOMALOUS_STATUS IN ({_st()}){_excl_sql()}")


def _int(v) -> int:
    try:
        return int(float(str(v).replace(",", "")))
    except (TypeError, ValueError):
        return 0


def shape_rows(rows: list[dict]) -> list[dict]:
    for r in rows:
        r["service"] = SERVICES.get(_int(r.get("offered")), str(r.get("offered")))
        r["cs_status_name"] = CS_STATUS.get(str(r.get("cs_status")), r.get("cs_status"))
        others = []
        for part in str(r.get("others") or "").split("|"):
            if not part:
                continue
            os_, cs_, st_, bc_, nm_, e_, niss_ = (part.split("~") + [""] * 7)[:7]
            others.append({"service": SERVICES.get(_int(os_), os_), "cs": cs_, "niss": niss_, "status": CS_STATUS.get(st_, st_),
                           "billing_class": bc_, "billing_class_name": nm_, "errtariff": e_ == "1",
                           "same": bc_ == str(r.get("billing_class") or "")})
        r["others_list"] = others
        r.pop("others", None)
        n, d, de = _int(r.get("n_other")), _int(r.get("n_diff")), _int(r.get("n_diff_err"))
        r["bc_check"] = "alone" if n == 0 else "different" if d > 0 else "other_err" if de > 0 else "same"
        r["bc_check_label"] = CHECK_LABELS[r["bc_check"]]
        r["bc_others_text"] = "; ".join(f"{o['service']} {o['cs']} ({o['status']}): {o['billing_class_name'] or o['billing_class']}"
                                        + (" [ERRTARIFF]" if o["errtariff"] else "") for o in others)
    return rows


def summarize(rows: list[dict]) -> dict:
    by = lambda k: sum(1 for r in rows if r["bc_check"] == k)
    return {"count": len(rows), "accounts": len({r.get("account") for r in rows}),
            "different": by("different"), "same": by("same"), "alone": by("alone"), "other_err": by("other_err"),
            "by_service": {s: sum(1 for r in rows if r["service"] == s) for s in sorted({r["service"] for r in rows})}}
