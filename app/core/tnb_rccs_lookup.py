"""
TNB RCCS + creation date for TNB rows that have no RCCS of their own (RJ, 2026-12-20).

RJ: "for continued tnb, and all tnb, add RCCS Creation date" -> asked what to show on the cases without an RCCS ->
"give both if you are showing tnb rccs, show their creation date". So every TNB tab shows a TNB RCCS + its
GCCC_COMPLAINT.CREATE_DATE:
  - Case 4 Cycle vs Disconnection / Case 5 TNB disconnections (rows = readings): the TNB RCCS the batch opened FOR that
    reading - GCCC_RELATION_ENTITY parent 6600REFTYP = RCCS, child 9993REFTYP = reading (same link as Continues TNB).
    When the reading has none: the latest TNB RCCS on any account with a contract on that sector supply ("supply").
  - Case 7 Sanitary billed twice (rows = bills): the latest TNB RCCS on the bill's account ("account").
  - Case 2 / Case 6 mention another RCCS by code (actual_via_rccs / other_rccs): its creation date by code.
Run as a second, small query after the case's own scan (the scans themselves are unchanged). Pure logic: SQL text +
merge; the caller runs it through mssql.run_query.
TNB RCCS = types 5164COMTYP (Electricity) / 5163COMTYP (Water), any status.
"""
from __future__ import annotations

from .search_inputs import sql_list

TNB_TYPES = ("5164COMTYP", "5163COMTYP")
REL_TYPE_RCCS = "6600REFTYP"
REL_TYPE_READING = "9993REFTYP"
STATUS_NAMES = {"COMPLST155": "Billing of TNB Usage", "COMPLST142": "Assignation", "COMPLST157": "Validate Owner Account",
                "COMPLST158": "Debt Transfer (TNB billing)", "COMPLST054": "Solved", "COMPLST001": "Canceled",
                "COMPLST061": "Rejected", "COMPLST002": "In Resolution"}
SOURCE_LABEL = {"R": "reading", "S": "supply", "A": "account"}


def _ids(values) -> list[int]:
    out = set()
    for v in values:
        s = str(v if v is not None else "").strip().split(".")[0]
        if s.isdigit():
            out.add(int(s))
    return sorted(out)


def build_query(readings=(), supplies=(), accounts=()) -> str | None:
    keys = [("R", i) for i in _ids(readings)] + [("S", i) for i in _ids(supplies)] + [("A", i) for i in _ids(accounts)]
    if not keys:
        return None
    inserts = "\n".join("INSERT INTO #k (KIND, K) VALUES " + ", ".join(f"('{k}', {i})" for k, i in keys[n:n + 900]) + ";"
                        for n in range(0, len(keys), 900))
    types = ", ".join(f"'{t}'" for t in TNB_TYPES)
    pick = f"""SELECT TOP 1 c.COD_REF_COMPLAINT, c.CREATE_DATE, c.COD_STATUS_COMPLAINT, t.COD_DEVELOP AS RCCS_TYPE
    FROM GCCC_COMPLAINT c WITH (NOLOCK)
    JOIN OUC_ADMIN.GCCC_COMPLAINT_TYPE t ON t.ID_COMPLAINT_TYPE = c.ID_COMPLAINT_TYPE AND t.COD_DEVELOP IN ({types})"""
    return f"""
SET NOCOUNT ON;
IF OBJECT_ID('tempdb..#k') IS NOT NULL DROP TABLE #k;
CREATE TABLE #k (KIND char(1) NOT NULL, K bigint NOT NULL);
{inserts}
-- R: the TNB RCCS opened for the reading (GCCC_RELATION_ENTITY {REL_TYPE_RCCS} -> {REL_TYPE_READING})
SELECT k.KIND, k.K, x.COD_REF_COMPLAINT, x.CREATE_DATE, x.COD_STATUS_COMPLAINT, x.RCCS_TYPE
FROM #k k
CROSS APPLY ({pick}
    JOIN GCCC_RELATION_ENTITY re WITH (NOLOCK) ON re.ID_ENTITY_PARENT = c.ID_COMPLAINT
     AND re.TYPE_ENTITY_PARENT = '{REL_TYPE_RCCS}' AND re.TYPE_ENTITY_CHILD = '{REL_TYPE_READING}'
    WHERE re.ID_ENTITY_CHILD = k.K
    ORDER BY c.CREATE_DATE DESC) x
WHERE k.KIND = 'R'
UNION ALL
-- S: latest TNB RCCS on any account that has (had) a contract on the sector supply
SELECT k.KIND, k.K, x.COD_REF_COMPLAINT, x.CREATE_DATE, x.COD_STATUS_COMPLAINT, x.RCCS_TYPE
FROM #k k
CROSS APPLY ({pick}
    WHERE c.ID_ACCOUNT IN (SELECT cs.ID_PAYMENT_FORM FROM GCCOM_CONTRACTED_SERVICE cs WITH (NOLOCK) WHERE cs.ID_SECTOR_SUPPLY = k.K)
    ORDER BY c.CREATE_DATE DESC) x
WHERE k.KIND = 'S'
UNION ALL
-- A: latest TNB RCCS on the account
SELECT k.KIND, k.K, x.COD_REF_COMPLAINT, x.CREATE_DATE, x.COD_STATUS_COMPLAINT, x.RCCS_TYPE
FROM #k k
CROSS APPLY ({pick}
    WHERE c.ID_ACCOUNT = k.K
    ORDER BY c.CREATE_DATE DESC) x
WHERE k.KIND = 'A';
"""


def build_dates_by_code(codes) -> str | None:
    codes = sorted({str(c).strip() for c in codes if c and str(c).strip()})
    if not codes:
        return None
    return f"""SELECT COD_REF_COMPLAINT, MAX(CREATE_DATE) AS CREATE_DATE FROM GCCC_COMPLAINT WITH (NOLOCK)
WHERE COD_REF_COMPLAINT IN ({sql_list(codes)}) GROUP BY COD_REF_COMPLAINT"""


def _index(found: list[dict]) -> dict:
    return {(str(r.get("kind")).strip(), str(r.get("k")).split(".")[0]): r for r in found}


def apply(rows: list[dict], found: list[dict], reading_keys=(), supply_key=None, account_key=None) -> list[dict]:
    """Adds tnb_rccs, tnb_rccs_date, tnb_rccs_status, tnb_rccs_status_en, tnb_rccs_type, tnb_rccs_source to each row:
    first a reading's own RCCS (newest of the row's readings), then the supply's, then the account's."""
    idx = _index(found)
    key = lambda v: str(v if v is not None else "").strip().split(".")[0]
    for r in rows:
        hit, src = None, ""
        cands = [idx.get(("R", key(r.get(k)))) for k in reading_keys]
        cands = [c for c in cands if c]
        if cands:
            hit, src = max(cands, key=lambda c: str(c.get("create_date") or "")), "R"
        if not hit and supply_key:
            hit, src = idx.get(("S", key(r.get(supply_key)))), "S"
        if not hit and account_key:
            hit, src = idx.get(("A", key(r.get(account_key)))), "A"
        st = (hit or {}).get("cod_status_complaint") or ""
        r.update({"tnb_rccs": (hit or {}).get("cod_ref_complaint") or "",
                  "tnb_rccs_date": str((hit or {}).get("create_date") or "")[:19],
                  "tnb_rccs_status": st, "tnb_rccs_status_en": STATUS_NAMES.get(st, st),
                  "tnb_rccs_type": (hit or {}).get("rccs_type") or "",
                  "tnb_rccs_source": SOURCE_LABEL.get(src, "") if hit else ""})
    return rows
