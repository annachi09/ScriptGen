"""
Hierarchy Analysis tab 2 - "Distribution on Main coupled MP" (RJ 2026-12-01).

RJ: "check for cases where the distribution reading is in a main coupled measuring point, consider MP_HIST" ->
"create new dashboard about this in hierarchy menu, create as new tab".

- Distribution reading = GCGT_RE_READING.READING_TYPE TIPTL00017 (the net usage a main keeps after its secondaries).
- Main coupled = GCGT_RE_MP_TYPE TIPEQM0005 "Principal acoplado" (a child of a main, with its own secondaries).
- MP history = GCGT_RE_MEASUREMENT_POINT_HIST. A history row holds the state BEFORE the change at its MODIF_DATE
  (checked live on MP 164602), so the type on date D = first history row with MODIF_DATE > D, else the current row.
- A reading is a case when the MP was Main coupled when the reading was CREATED (the billing generated the
  distribution then) AND the main it hung from had ID_CALCULATION_MODULE 1130 "Hierarchy - Difference billed to the
  main supply" (RJ 2026-12-01: "the main meter should only have the id_calculation module, difference between main
  and secondary, billed to main"). Coupled-when-created under a main on another module (1150 percentage) = own group. "Reading date only" = coupled on the reading date but no longer when created (lower priority).
- Only readings created by InCMS (CREATE_DATE >= 2023-02-05); migrated ones (2007-2022, created 2023-02-04) have no
  MP history before migration - only counted.
Live 2026-12-01: 1,799 MPs ever coupled, 1,947 distribution readings on them, 1,392 migrated, 81 rows: 55 cases (main 1130) on 14 MPs,
4 under a 1150 main, 22 reading-date-only. Query ~40 s (MP history OUTER APPLYs).

Pure logic: builds SQL text only.
"""
from __future__ import annotations

from .search_inputs import sql_list

MP_TYPE_COUPLED = "TIPEQM0005"
READING_TYPE_DISTRIBUTION = "TIPTL00017"
INCMS_SINCE = "2023-02-05"
MP_TYPE_NAMES = {"TIPEQM0001": "Normal", "TIPEQM0002": "Secondary", "TIPEQM0003": "Main", "TIPEQM0004": "Control",
                 MP_TYPE_COUPLED: "Main coupled"}
MP_STATUS_NAMES = {"1000STAMPO": "Active", "2000STAMPO": "Disconnected", "3000STAMPO": "Inactive"}
ITB_STATUS_NAMES = {"STTOBILL00": "Anomalous", "STTOBILL01": "Pending", "STTOBILL04": "Cancelled",
                    "STTOBILL05": "Usage modified", "STTOBILL07": "Billed"}
CALC_DIFF_TO_MAIN = "1130"   # "Hierarchy - Difference billed to the main supply" - RJ: the only module a main should have here
CALC_NAMES = {"1130": "Difference billed to main", "1150": "Percentage of association", "1100": "Linear split to secondaries",
              "1110": "Proportional to secondaries' usage", "1140": "Non usage in entrance - main meter"}
GROUP_CREATED = "created"          # case: coupled when created, its main on 1130
GROUP_OTHER_MODULE = "other_module"  # coupled when created, but its main on another module (e.g. 1150 percentage)
GROUP_READING_ONLY = "reading_only"


def build_detect_query(inputs: list[str] | None = None) -> str:
    """inputs (Search): NISS (with or without -301 / -101), MP id, or the main's NISS / MP id."""
    L = sql_list(inputs) if inputs else ""
    search = (f"""
-- Search: only the MPs whose NISS / MP id (or their main's) was entered
DELETE c FROM #cp c
JOIN GCGT_RE_MEASUREMENT_POINT mp WITH (NOLOCK) ON mp.ID_MEASURING_POINT = c.ID_MEASURING_POINT
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = mp.ID_SECTOR_SUPPLY
LEFT JOIN GCGT_RE_MEASUREMENT_POINT mm WITH (NOLOCK) ON mm.ID_MEASURING_POINT = mp.ID_MAIN_MP
LEFT JOIN GCCOM_SECTOR_SUPPLY mss WITH (NOLOCK) ON mss.ID_SECTOR_SUPPLY = mm.ID_SECTOR_SUPPLY
WHERE CASE WHEN CAST(c.ID_MEASURING_POINT AS varchar(30)) IN ({L}) OR ss.NISS IN ({L}) OR LEFT(ss.NISS, 8) IN ({L})
           OR CAST(mp.ID_MAIN_MP AS varchar(30)) IN ({L}) OR mss.NISS IN ({L}) OR LEFT(mss.NISS, 8) IN ({L}) THEN 1 ELSE 0 END = 0;  -- NULL-safe
""" if inputs else "")
    return f"""
SET NOCOUNT ON;
IF OBJECT_ID('tempdb..#cp') IS NOT NULL DROP TABLE #cp;
IF OBJECT_ID('tempdb..#d') IS NOT NULL DROP TABLE #d;

-- 1) every MP that is or was Main coupled (current row or MP history)
SELECT DISTINCT ID_MEASURING_POINT INTO #cp FROM (
  SELECT ID_MEASURING_POINT FROM GCGT_RE_MEASUREMENT_POINT WITH (NOLOCK) WHERE MP_TYPE = '{MP_TYPE_COUPLED}'
  UNION SELECT ID_MEASURING_POINT FROM GCGT_RE_MEASUREMENT_POINT_HIST WITH (NOLOCK) WHERE MP_TYPE = '{MP_TYPE_COUPLED}') x;
{search}
-- migrated distribution readings (no MP history before migration) - counted only
DECLARE @migrated int = (SELECT COUNT(*) FROM GCGT_RE_READING rd WITH (NOLOCK) JOIN #cp c ON c.ID_MEASURING_POINT = rd.ID_MEASURING_POINT
                         WHERE rd.READING_TYPE = '{READING_TYPE_DISTRIBUTION}' AND rd.CREATE_DATE < '{INCMS_SINCE}');
DECLARE @ever int = (SELECT COUNT(*) FROM #cp);

-- 2) their InCMS distribution readings + the MP type when created / on the reading date (MP history)
SELECT rd.ID_READING, rd.ID_MEASURING_POINT, rd.ID_SECTOR_SUPPLY, rd.READING_PREV_DATE, rd.READING_DATE,
       rd.CREATE_DATE AS RD_CREATED, rd.READY_USAGE, rd.READ_STATUS, rd.ID_BILLING_PERIOD, rd.READING_SOURCE, rd.UPDATE_PROGRAM,
       COALESCE(hc.MP_TYPE, mp.MP_TYPE) AS TYPE_AT_CREATE, COALESCE(hc.ID_MAIN_MP, mp.ID_MAIN_MP) AS MAIN_AT_CREATE,
       CASE WHEN hc.MP_TYPE IS NULL THEN mp.ID_CALCULATION_MODULE ELSE hc.ID_CALCULATION_MODULE END AS CALC_AT_CREATE,
       COALESCE(hr.MP_TYPE, mp.MP_TYPE) AS TYPE_AT_READING, mp.MP_TYPE AS TYPE_NOW, mp.STATUS AS MP_STATUS_NOW
INTO #d
FROM GCGT_RE_READING rd WITH (NOLOCK)
JOIN #cp c ON c.ID_MEASURING_POINT = rd.ID_MEASURING_POINT
JOIN GCGT_RE_MEASUREMENT_POINT mp WITH (NOLOCK) ON mp.ID_MEASURING_POINT = rd.ID_MEASURING_POINT
OUTER APPLY (SELECT TOP 1 h.MP_TYPE, h.ID_MAIN_MP, h.ID_CALCULATION_MODULE FROM GCGT_RE_MEASUREMENT_POINT_HIST h WITH (NOLOCK)
             WHERE h.ID_MEASURING_POINT = rd.ID_MEASURING_POINT AND h.MODIF_DATE > rd.CREATE_DATE
             ORDER BY h.MODIF_DATE, h.ID_MEASURING_POINT_HIST) hc
OUTER APPLY (SELECT TOP 1 h.MP_TYPE FROM GCGT_RE_MEASUREMENT_POINT_HIST h WITH (NOLOCK)
             WHERE h.ID_MEASURING_POINT = rd.ID_MEASURING_POINT AND h.MODIF_DATE > rd.READING_DATE
             ORDER BY h.MODIF_DATE, h.ID_MEASURING_POINT_HIST) hr
WHERE rd.READING_TYPE = '{READING_TYPE_DISTRIBUTION}' AND rd.CREATE_DATE >= '{INCMS_SINCE}';

DELETE FROM #d WHERE TYPE_AT_CREATE <> '{MP_TYPE_COUPLED}' AND TYPE_AT_READING <> '{MP_TYPE_COUPLED}';

-- 3) detail: NISS, the main it hung from, the item to bill / bill the reading ended on
SELECT d.ID_READING, d.ID_MEASURING_POINT, ss.NISS, pf.REFERENCE AS ACCOUNT,
       d.TYPE_AT_CREATE, d.TYPE_AT_READING, d.TYPE_NOW, d.MP_STATUS_NOW,
       d.CALC_AT_CREATE, d.MAIN_AT_CREATE, mss.NISS AS MAIN_NISS, COALESCE(hm.MP_TYPE, mm.MP_TYPE) AS MAIN_TYPE_AT_CREATE, mm.MP_TYPE AS MAIN_TYPE_NOW,
       CASE WHEN hm.ID_MEASURING_POINT IS NULL THEN mm.ID_CALCULATION_MODULE ELSE hm.ID_CALCULATION_MODULE END AS MAIN_CALC_AT_CREATE,
       mm.ID_CALCULATION_MODULE AS MAIN_CALC_NOW,
       d.READING_PREV_DATE, d.READING_DATE, d.RD_CREATED, d.READY_USAGE, d.ID_BILLING_PERIOD, bp.DESCRIPTION AS BILLING_PERIOD,
       d.READ_STATUS, d.READING_SOURCE, d.UPDATE_PROGRAM,
       ib.ITB_STATUS, ib.BILL_NUMBER, ib.BILLING_STATUS,
       @migrated AS MIGRATED_COUNT, @ever AS EVER_COUPLED
FROM #d d
LEFT JOIN GCCOM_SECTOR_SUPPLY ss WITH (NOLOCK) ON ss.ID_SECTOR_SUPPLY = d.ID_SECTOR_SUPPLY
LEFT JOIN GCGT_RE_MEASUREMENT_POINT mm WITH (NOLOCK) ON mm.ID_MEASURING_POINT = d.MAIN_AT_CREATE
LEFT JOIN GCCOM_SECTOR_SUPPLY mss WITH (NOLOCK) ON mss.ID_SECTOR_SUPPLY = mm.ID_SECTOR_SUPPLY
-- the main it hung from, as it was when the reading was created (MP history). RJ: a main should only be
-- 1130 "Hierarchy - Difference billed to the main supply"
OUTER APPLY (SELECT TOP 1 h.ID_MEASURING_POINT, h.MP_TYPE, h.ID_CALCULATION_MODULE FROM GCGT_RE_MEASUREMENT_POINT_HIST h WITH (NOLOCK)
             WHERE h.ID_MEASURING_POINT = d.MAIN_AT_CREATE AND h.MODIF_DATE > d.RD_CREATED
             ORDER BY h.MODIF_DATE, h.ID_MEASURING_POINT_HIST) hm
LEFT JOIN GCCOM_BILLING_PERIOD bp WITH (NOLOCK) ON bp.ID_BILLING_PERIOD = d.ID_BILLING_PERIOD
OUTER APPLY (SELECT TOP 1 itb.STATUS AS ITB_STATUS, b.BILL_NUMBER, b.BILLING_STATUS, b.ID_PAYMENT_FORM
             FROM GCCOM_READINGS_ITEMSTOBILL rib WITH (NOLOCK)
             JOIN GCCOM_ITEMS_TO_BILL itb WITH (NOLOCK) ON itb.ID_ITEM_TO_BILL = rib.ID_ITEM_TO_BILL
             LEFT JOIN GCCOM_BILL b WITH (NOLOCK) ON b.ID_BILL = itb.ID_BILL
             WHERE rib.ID_READING = d.ID_READING ORDER BY itb.ID_ITEM_TO_BILL DESC) ib
LEFT JOIN GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = ib.ID_PAYMENT_FORM
ORDER BY ss.NISS, d.READING_DATE, d.ID_READING;

DROP TABLE #cp; DROP TABLE #d;
"""


def _num(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return 0.0


def shape_rows(rows: list[dict]) -> list[dict]:
    for r in rows:
        main_calc = str(r.get("main_calc_at_create") or "")
        if r.get("type_at_create") != MP_TYPE_COUPLED:
            r["group"] = GROUP_READING_ONLY
        else:
            r["group"] = GROUP_CREATED if main_calc == CALC_DIFF_TO_MAIN else GROUP_OTHER_MODULE
        r["main_calc_en"] = CALC_NAMES.get(main_calc, main_calc)
        r["own_calc_en"] = CALC_NAMES.get(str(r.get("calc_at_create") or ""), str(r.get("calc_at_create") or ""))
        r["main_type_at_create_en"] = MP_TYPE_NAMES.get(r.get("main_type_at_create") or "", r.get("main_type_at_create") or "")
        r["service"] = "Electricity" if str(r.get("niss") or "").endswith("-101") else (
            "Water" if str(r.get("niss") or "").endswith("-301") else "Other")
        r["unit"] = "kWh" if r["service"] == "Electricity" else "m³"
        r["usage"] = _num(r.get("ready_usage"))
        r["negative"] = r["usage"] < 0
        r["type_at_create_en"] = MP_TYPE_NAMES.get(r.get("type_at_create") or "", r.get("type_at_create") or "")
        r["type_at_reading_en"] = MP_TYPE_NAMES.get(r.get("type_at_reading") or "", r.get("type_at_reading") or "")
        r["type_now_en"] = MP_TYPE_NAMES.get(r.get("type_now") or "", r.get("type_now") or "")
        r["mp_status_en"] = MP_STATUS_NAMES.get(r.get("mp_status_now") or "", r.get("mp_status_now") or "")
        r["itb_status_en"] = ITB_STATUS_NAMES.get(r.get("itb_status") or "", r.get("itb_status") or "")
        r["month"] = str(r.get("reading_date") or "")[:7]
        r["still_coupled"] = r.get("type_now") == MP_TYPE_COUPLED
    return rows


def summary(rows: list[dict]) -> dict:
    cases = [r for r in rows if r["group"] == GROUP_CREATED]
    first = rows[0] if rows else {}
    return {
        "count": len(cases),
        "mps": len({r.get("id_measuring_point") for r in cases}),
        "other_module": sum(1 for r in rows if r["group"] == GROUP_OTHER_MODULE),
        "reading_only": sum(1 for r in rows if r["group"] == GROUP_READING_ONLY),
        "migrated": int(_num(first.get("migrated_count"))),
        "ever_coupled": int(_num(first.get("ever_coupled"))),
    }
