"""
Sanitary - "Water not subsidized, sanitary subsidized" (RJ 2026-12-06, rule reset 2026-12-08). Critical Overview card,
tab in the Sanitary menu. Mirror of wrong_bill_subsidy_mismatch.py (pairing, latest-bill info shared from there).

RJ 2026-12-08: "the sanitary has subsidized tariff but the water has not. both sanitary zero and sanitary subsidized are
considered sanitary [subsidized], then check the latest bill, to see if it is fully billed as ... sanitary subsidized"
-> W-SAN02 now counts (it was left out on 2026-12-06); latest bill = info only. RJ confirmed after seeing the live
count (47,545 accounts on 2026-12-08, mostly W-D1 / W-C1 water + W-SAN02): "Tariff only, with W-SAN02". ~70 s.

Listed when (billing-service tariffs):
  sanitary tariff = W-SAN02 Sanitary Zero tariff (10000000021) or W-SAN03 Sanitary Charges Subsidy (10000000022)
  water tariff    NOT W-D2 Domestic - Bahraini First Account (10000000004)
Info only: the sanitary's LATEST bill (last 12 months) - whole = every SANITARY line on W-SAN02 / W-SAN03 (fully billed as subsidized),
part = some, not subsidized = none, no bill. RSC codes shown, not used to decide.
Pure logic: SELECT text only. Read only.
"""
from __future__ import annotations

from app.core.wrong_bill_subsidy_mismatch import (SAN_SUB_FARES, WATER_SUB_FARE, count_query, find_sql, pairs_sql,
                                                   select_sql)


def _where() -> str:
    subs = ", ".join(str(f) for f in SAN_SUB_FARES)
    return f"ISNULL(sb.ID_FARE, 0) IN ({subs}) AND ISNULL(wb.ID_FARE, 0) <> {WATER_SUB_FARE}"


def build_count(billing_period: int | None = None) -> str:
    return count_query(_where())


def build_query(billing_period: int | None = None, inputs: list[str] | None = None) -> str:
    return "\nWITH " + pairs_sql(_where()) + "\n" + select_sql(
        "BILLED_SUB",
        "lc.SAN_NONSUB_LINES = 0 AND lc.SAN_LINES > 0", "lc.SAN_SUB_LINES > 0", "not subsidized", find_sql(inputs))
