"""
Hierarchy Analysis - tab "Networks (difference billed to main)" (RJ 2026-12-21).

RJ: "in Hierarchy Analysis, create a new tab, here we will list all primaries with type difference billed to primary,
regardless of the status, then have filter for status. In our internal DB, we will billed the main and all it's
secondaries regardless of the state of the secondaries. we will use this saved structure of hierarchy in generating the
readings per billing period of the whole network (primary and secondaries)." + his two queries (#NET1: the main sector
supply's premise / address / NAS code / measuring point; then INSERT its secondaries = MPs whose ID_MAIN_MP is in #NET1)
+ "when we refresh(rebuild) it will just try to find what is not on our local db .. and add it. then you can optimize".
Answers 18:41: network_nr "up to you" -> running number per network (as in his dbo.aar_EWAOUCEAM_12209 report: 1..4,669,
one per network), assigned once and kept; refresh also updates status; scope "only difference billed to main".

Scope (live 2026-12-21):
  main      = GCGT_RE_MEASUREMENT_POINT.MP_TYPE 'TIPEQM0003' (Main) AND ID_CALCULATION_MODULE 1130
              (GCCOM_CALCULATION_MODULE "Hierarchy - Difference billed to the main supply"; the other 19,102 mains use 1150
              "Percentage of association between Primary and Secondary" - out of scope)  -> 11,506 mains
  secondary = any MP whose ID_MAIN_MP is one of those mains (TIPEQM0002 + a few TIPEQM0005 main coupled)  -> 145,482
  One level only: no secondary of these networks has secondaries of its own (checked live).
RJ's joins are kept (sector supply -> supply -> premise -> supply address for ID_ADDRESS / NAS_CODE); they drop no row
(every main has premise + address). His first query joins the premise address (ee) but never uses it - left out.

Refresh (web/hierarchy_networks.py):
  1. build_state_query: every point of the scope with its main / statuses / type / module - light (156,988 rows ~8 s)
  2. points not stored yet -> build_details_query (RJ's columns) for those ids in chunks of 2,000 (~3 s each), or the
     whole scope at once when the local copy is (nearly) empty (~51 s)
  3. stored points whose main / statuses / type changed are updated; points that left the scope are kept, marked unlinked.
Readings per billing period (RJ 2026-12-21, 18:54 + 19:12): "i will give a list of main sector supply where we will
generate the hierarchy per billing period. give me option from when to when ... this will be saved in our internal table"
-> 1. "ok add it but priority is the difference billed to main. add also type of hierarchy and prompt me if i selected to
build a percentage" (a listed main outside 1130 is added to the saved structure, flagged manual, after a confirm);
2. reading types "cycle and distribution and usage adjustments, removal" = TIPTL00003 / 00017 / 00007 / 00002;
3. "replace" (generating a main + period again replaces its rows).
Live 2026-12-21: module-1130 networks carry, per period, the main's cycle (+ a distribution reading = the difference billed
to it, + usage adjustments) and the secondaries' cycle readings. Readings by point id + period list: ~1.5 s per 50 networks.
Pure logic: SELECT text only. Read only on the source DB.
"""
from __future__ import annotations

MP_TYPE_MAIN = "TIPEQM0003"
CALC_MODULE_DIFF_TO_MAIN = 1130
DETAIL_CHUNK = 2000

MP_TYPE_NAMES = {"TIPEQM0001": "Normal", "TIPEQM0002": "Secondary", "TIPEQM0003": "Main", "TIPEQM0004": "Control",
                 "TIPEQM0005": "Main coupled"}
MP_STATUS_NAMES = {"1000STAMPO": "Connected", "2000STAMPO": "Disconnected", "3000STAMPO": "Inactive", "0000STAMPO": "Non-existent"}
SS_STATUS_NAMES = {"1000SSSTAT": "Pending", "2000SSSTAT": "Active", "3000SSSTAT": "Inactive", "4000SSSTAT": "4000SSSTAT",
                   "5000SSSTAT": "5000SSSTAT", "6000SSSTAT": "Shut off", "9999SSSTAT": "Default (new)"}

CALC_MODULE_NAMES = {1130: "Difference billed to main", 1150: "Percentage of association"}
READING_TYPES = {"TIPTL00003": "Cycle", "TIPTL00017": "Distribution", "TIPTL00007": "Usage adjustment", "TIPTL00002": "Removal"}
NETWORK_BATCH = 50


def hierarchy_type(calc_module) -> str:
    try:
        m = int(float(calc_module))
    except (TypeError, ValueError):
        return "No calculation module"
    return CALC_MODULE_NAMES.get(m, f"Module {m}")


_MAINS = (f"SELECT ID_MEASURING_POINT FROM GCGT_RE_MEASUREMENT_POINT "
          f"WHERE MP_TYPE = '{MP_TYPE_MAIN}' AND ID_CALCULATION_MODULE = {CALC_MODULE_DIFF_TO_MAIN}")


def _ids(values) -> str:
    return ", ".join(str(int(v)) for v in values)


def build_state_query(extra_mains: list[int] | None = None) -> str:
    """Every point of every 'difference billed to main' network: id, main, statuses, type, module (no joins beyond the
    sector supply - this is what a refresh compares with the local copy). extra_mains = mains added by hand (other
    modules, RJ 2026-12-21) so their networks are refreshed too."""
    extra = ""
    if extra_mains:
        ids = _ids(extra_mains)
        extra = f"\n   OR gg.ID_MEASURING_POINT IN ({ids})\n   OR gg.ID_MAIN_MP IN ({ids})"
    return f"""
SELECT gg.ID_MEASURING_POINT, gg.ID_MAIN_MP, gg.STATUS, gg.MP_TYPE, gg.ID_CALCULATION_MODULE, bb.SECTOR_SUPPLY_STATUS
FROM GCGT_RE_MEASUREMENT_POINT gg
JOIN GCCOM_SECTOR_SUPPLY bb ON bb.ID_SECTOR_SUPPLY = gg.ID_SECTOR_SUPPLY
WHERE gg.ID_MEASURING_POINT IN ({_MAINS})
   OR gg.ID_MAIN_MP IN ({_MAINS}){extra}"""


def build_details_query(mp_ids: list[int] | None = None, main_mps: list[int] | None = None) -> str:
    """RJ's #NET1 columns (main and secondaries share one shape) for the given measuring points, for whole networks
    (main_mps: the mains + every MP whose ID_MAIN_MP is one of them), or for the whole 1130 scope when both are None."""
    if main_mps:
        ids = _ids(main_mps)
        where = f"gg.ID_MEASURING_POINT IN ({ids})\n   OR gg.ID_MAIN_MP IN ({ids})"
    elif mp_ids:
        where = f"gg.ID_MEASURING_POINT IN ({_ids(mp_ids)})"
    else:
        where = f"gg.ID_MEASURING_POINT IN ({_MAINS})\n   OR gg.ID_MAIN_MP IN ({_MAINS})"
    return f"""
SELECT dd.COD_PREMISE, bb.NISS, cc.ID_ADDRESS, ff.NAS_CODE, gg.ID_MEASURING_POINT, gg.ID_MAIN_MP, gg.STATUS, gg.MP_TYPE,
       bb.SECTOR_SUPPLY_STATUS, bb.ID_SECTOR_SUPPLY, gg.ID_CALCULATION_MODULE
FROM GCGT_RE_MEASUREMENT_POINT gg
JOIN GCCOM_SECTOR_SUPPLY bb ON bb.ID_SECTOR_SUPPLY = gg.ID_SECTOR_SUPPLY
JOIN GCCOM_SUPPLY cc ON cc.ID_SUPPLY = bb.ID_SUPPLY
JOIN GCGT_NS_PREMISE dd ON dd.ID_PREMISE = cc.ID_PREMISE
JOIN GCCOM_ADDRESS ff ON ff.ID_ADDRESS = cc.ID_ADDRESS
WHERE {where}"""


def is_main(mp_type, calc_module, main_mp) -> bool:
    try:
        mod = int(float(calc_module)) if calc_module not in (None, "") else None
    except (TypeError, ValueError):
        mod = None
    return mp_type == MP_TYPE_MAIN and mod == CALC_MODULE_DIFF_TO_MAIN and main_mp in (None, "")


def build_main_lookup_query(niss_list: list[str]) -> str:
    """The listed NISS: is it a main, which calculation module (hierarchy type), how many points hang under it."""
    lst = ", ".join("'" + str(n).replace("'", "''") + "'" for n in niss_list)
    return f"""
SELECT bb.NISS, gg.ID_MEASURING_POINT, gg.MP_TYPE, gg.STATUS, gg.ID_MAIN_MP, gg.ID_CALCULATION_MODULE, bb.SECTOR_SUPPLY_STATUS,
       (SELECT COUNT(*) FROM GCGT_RE_MEASUREMENT_POINT s WHERE s.ID_MAIN_MP = gg.ID_MEASURING_POINT) AS N_SEC
FROM GCCOM_SECTOR_SUPPLY bb
JOIN GCGT_RE_MEASUREMENT_POINT gg ON gg.ID_SECTOR_SUPPLY = bb.ID_SECTOR_SUPPLY
WHERE bb.NISS IN ({lst})
ORDER BY bb.NISS, CASE WHEN gg.MP_TYPE = '{MP_TYPE_MAIN}' THEN 0 ELSE 1 END, gg.ID_MEASURING_POINT DESC"""


def build_readings_query(mp_ids: list[int], period_ids: list[int]) -> str:
    """Readings of the given points in the given billing periods, only RJ's types (cycle, distribution, usage adjustment,
    removal)."""
    types = ", ".join(f"'{t}'" for t in READING_TYPES)
    return f"""
SELECT r.ID_MEASURING_POINT, r.ID_BILLING_PERIOD, r.ID_READING, r.READING_TYPE, r.USAGE_TYPE, r.READING_PREV_DATE,
       r.READING_DATE, r.PREV_VALUE, r.VALUE, r.READING_USAGE, r.CORRECTED_USAGE, r.READY_USAGE, r.IND_ESTIMATE,
       r.READ_STATUS, r.NO_READ_CODE, r.ID_DEVICE, dv.SERIAL_NUM
FROM GCGT_RE_READING r
LEFT JOIN OUCW_ADMIN.GCGT_ME_DEVICE dv ON dv.ID_DEVICE = r.ID_DEVICE   -- RJ 2026-12-21 22:12: meter number
WHERE r.ID_MEASURING_POINT IN ({_ids(mp_ids)})
  AND r.ID_BILLING_PERIOD IN ({_ids(period_ids)})
  AND r.READING_TYPE IN ({types})"""
