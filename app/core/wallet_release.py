"""
FIX BILLING CAMPAIGN 2026 - tab "Monthly Credit Wallet release" (RJ 2026-12-30).

RJ: "in the fix billing campaign, create new TAB monthly Credit Wallet release, for all of this: select COD_BEHAVIOUR,
count(ID_WALLET) as num_WALLET from EWA_GCCOM_SUBSIDY_WALLET group by COD_BEHAVIOUR; i want to know if a credit was already
release (gccb_remaining, remaining amount, remain manage type and status) remember always use description. So add the
account, how much is the remaining balance in subsidy wallet, what is the behaviour and when is the fix_day"
+ "no relation to the campaign table, use the EWA_GCCOM_SUBSIDY_WALLET as main table"
+ "only for the month, lets say now is december, so means credit is created on december".

Live findings (2026-12-30):
- Main table = every EWA_GCCOM_SUBSIDY_WALLET row (50,976, one per payment form), no campaign table involved.
- A wallet release = a GCCB_REMAINING_AMOUNT credit of manage type 2600RAMTYP ("DD Offering Credit") on the wallet's payment
  form. December: 12,788 of them, every one linked to a wallet movement (EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT.ID_REMAINING);
  over all months the linked credits have the same payment form, amount and month as their movement (28,258 / 28,258).
- 2700RAMTYP "Fixed Billing Seasonal Credit" and the other types on the same accounts are NOT wallet releases (0 linked).
- The credit is the base, not the movement: on 2026-11-01 18 credits were created without a movement, added two days later
  ("reconcile wallet"). A credit without a movement is still listed (release type empty).
- Who created the credit = first GCCB_REMAINING_HISTORY entry (ID_ASSOC_REMAINING = ID_REMAINING, lowest ID_REMAINING_HIST), RJ's
  check: "New Credit" by program /wallet/<account>/applyToDebt for every credit of Oct, Nov and Dec, also the 18 above. So no
  credit was created by a batch. GCCB_REMAINING_AMOUNT.UPDATE_PROGRAM is the LAST program that touched it, not the creator.
- Released = at least one credit created in the month that is not Cancelled (ESTSOB0003; 22 in November, no movement).
- UPDATE 2026-12-30 17:24: the monthly batch ran - ewaouc.batch.gccb.bc.wallet.EwaSubsidyWalletCreditBatchMain created 2,452
  credits (81,413.872) for fix day 1 wallets, Monthly Release 1,761 + Oustanding + Monthly Release 691, no Freeze: movement
  WALMOV0003, ORIGIN empty, credit Pending. The "none in December" / "no batch" notes here describe the data before that run.
- Month = the credit's CREATE_DATE, never the fix day. RJ 17:28: "we count them on when they are created so it will be december"
  (the 2,452 above, fix day 1).
- Movement types: WALMOV0002 "Credit released" (all of December, ORIGIN MOBILE / EWA Portal / PORTAL, program
  /wallet/<account>/applyToDebt) and WALMOV0003 "Monthly Credit released" (18 in November, none in December;
  the label comes from the manual reconcile, the credits themselves came from applyToDebt).
- A wallet can have many releases in a month (up to 18), so the credits are read apart and joined in Python.
Pure logic: builds SELECT text only.
"""
from __future__ import annotations

import datetime as _dt
import re

from app.core import search_inputs
from app.core.fix_billing_campaign import BEHAVIOUR_MASTER, MOVEMENT_TABLE, WALLET_TABLE

RELEASE_MANAGE_TYPE = "2600RAMTYP"      # DD Offering Credit
CANCELLED_STATE = "ESTSOB0003"
MONTHLY_MOVEMENT = "WALMOV0003"         # Monthly Credit released
FIRST_MONTH = "2026-10"                 # first wallet movements


def month_range(ym: str | None) -> tuple[str, str, str]:
    """'YYYY-MM' (empty = current month) -> (ym, first day, first day of the next month)."""
    ym = (ym or "").strip() or _dt.date.today().strftime("%Y-%m")
    m = re.fullmatch(r"(20\d{2})-(0[1-9]|1[0-2])", ym)
    if not m:
        raise ValueError("Month must be YYYY-MM.")
    y, mo = int(m.group(1)), int(m.group(2))
    nxt = _dt.date(y + (mo == 12), mo % 12 + 1, 1)
    return ym, f"{ym}-01", nxt.isoformat()


def build_wallets_query(tokens: list[str] | None = None) -> str:
    """Every wallet: account, balance, behaviour description, fix day. tokens = searched accounts / wallet ids."""
    where = ""
    if tokens:
        vals = search_inputs.sql_list(tokens)
        where = f"\nWHERE pf.REFERENCE IN ({vals}) OR CAST(w.ID_WALLET AS varchar(30)) IN ({vals})"
    return f"""
SELECT w.ID_WALLET, pf.REFERENCE AS ACCOUNT, w.ID_PAYMENT_FORM, w.BALANCE, w.COD_BEHAVIOUR, bv.TXT AS BEHAVIOUR_DESC,
       w.FIXED_DAY, w.MONTHLY_AMOUNT, w.IND_ACTIVE
FROM {WALLET_TABLE} w WITH (NOLOCK)
LEFT JOIN GCCOM_PAYMENT_FORM pf WITH (NOLOCK) ON pf.ID_PAYMENT_FORM = w.ID_PAYMENT_FORM
LEFT JOIN (SELECT v.COD_DEVELOP, COALESCE(d.TEXT, v.NAME_TYPE) AS TXT
           FROM OUC_COMMON_ADMIN.GCGT_ATTRIBUTE_VALUES v
           LEFT JOIN GCTS_DICTIONARY d ON d.ID = v.NAME_TYPE_XI18N AND d.LOCALE = 'EN'
           WHERE v.COD_MASTER_ATTRIBUTE = '{BEHAVIOUR_MASTER}') bv ON bv.COD_DEVELOP = w.COD_BEHAVIOUR{where}
"""


def build_releases_query(ym: str | None = None) -> str:
    """Wallet credits (GCCB_REMAINING_AMOUNT) created in the month, with the descriptions of their codes."""
    _, first, nxt = month_range(ym)
    return f"""
SELECT w.ID_WALLET, r.ID_REMAINING, r.CREATE_DATE, r.TOTAL_AMOUNT, r.REMAINING_AMOUNT,
       r.COD_MANAGEMENT_TYPE, COALESCE(NULLIF(mt.NAME_TYPE, ''), dmt.TEXT) AS MANAGE_TYPE_DESC,
       r.COD_MANAGEMENT_STATE, COALESCE(dst.TEXT, st.NAME_TYPE) AS STATUS_DESC,
       m.MOVEMENT_TYPE, COALESCE(dvt.TEXT, vt.NAME_TYPE) AS RELEASE_TYPE_DESC, m.ORIGIN
FROM OUC_ADMIN.GCCB_REMAINING_AMOUNT r WITH (NOLOCK)
JOIN {WALLET_TABLE} w WITH (NOLOCK) ON w.ID_PAYMENT_FORM = r.ID_PAYMENT_FORM
LEFT JOIN {MOVEMENT_TABLE} m WITH (NOLOCK) ON m.ID_REMAINING = r.ID_REMAINING AND m.ID_WALLET = w.ID_WALLET
LEFT JOIN OUC_ADMIN.GCCB_REMAIN_MANAGE_TYPE mt ON mt.COD_DEVELOP = r.COD_MANAGEMENT_TYPE
LEFT JOIN GCTS_DICTIONARY dmt ON dmt.ID = mt.NAME_TYPE_XI18N AND dmt.LOCALE = 'EN'
LEFT JOIN OUC_ADMIN.GCCB_REMAINING_STATUS_TYPE st ON st.COD_DEVELOP = r.COD_MANAGEMENT_STATE
LEFT JOIN GCTS_DICTIONARY dst ON dst.ID = st.NAME_TYPE_XI18N AND dst.LOCALE = 'EN'
LEFT JOIN OUC_COMMON_ADMIN.EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT_TYPE vt ON vt.COD_DEVELOP = m.MOVEMENT_TYPE
LEFT JOIN GCTS_DICTIONARY dvt ON dvt.ID = vt.NAME_TYPE_XI18N AND dvt.LOCALE = 'EN'
WHERE r.COD_MANAGEMENT_TYPE = '{RELEASE_MANAGE_TYPE}'
  AND r.CREATE_DATE >= '{first}' AND r.CREATE_DATE < '{nxt}'
"""
