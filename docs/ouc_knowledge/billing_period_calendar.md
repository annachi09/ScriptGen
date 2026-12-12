# OUC knowledge - Billing calendar, billing period and reading cycle

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. Related: `readings.md`, `readings_to_bill_chain.md`, `billing_bill_notice_deep.md`.

**There is no billing-period status.** The calendar and its periods are plain dates. The state (defined / scheduled / generated / being read / received / closed) lives on the **reading cycle** (`GCGT_RE_CYCLE.STATUS`).

## Tables and keys
| Table | Rows | Content |
|---|---|---|
| `OUC_COMMON_ADMIN.GCCOM_BILLING_CALENDAR` | 20 | one row per periodicity and year. PK `ID_BILLING_CALENDAR`; `COD_BILL_PERIODICITY` -> `GCGT_RE_PERIODICITY.COD_DEVELOP`, `ID_UTILITY_COMPANY` -> `GCCOM_COMPANY`, `YEAR`, `TOTAL_PHASES`, `DESCRIPTION` |
| `GCGT_RE_PERIODICITY` | 6 | `COD_DEVELOP`, `CYCLES`, `MONTHS_PER_CYCLE`, `STANDARD_DAYS`, `TOLERANCE_DAYS`, `IND_ACTIVE` |
| `GCGT_RE_PERIODICITY_CYCLE` | 28 | cycle definitions: `ID_PERIODITY_CYCLE`, `ID_BEFORE_CYCLE`, `MONTHS_BEFORE_CYCLE`, `DAYS_BEFORE_CYCLE`, `CYCLE_TYPE` |
| `GCCOM_BILLING_PERIOD` | 240 | the billing period. PK `ID_BILLING_PERIOD`; `ID_BILLING_CALENDAR` (FK `FK_GCCOM_BILL_PERIOD_ID_B_01`), `PERIOD_NAME`, `INITIAL_DATE`, `END_DATE`, `PERIOD_ORDER`, `PERIOD_DAYS`, `ADJUST_COEFFICIENT`. **No status column** |
| `OUC_ADMIN.GCCOM_BILLING_PERIOD_DETAIL` | 0 | per phase: `ID_BILLING_PERIOD`, `PHASE`, `SEND_DATE`, `EMISSION_DATE`, `INI_PAY_DATE`, `EMISSION_LIMIT_DATE`. Empty in the snapshot |
| `OUC_ADMIN.GCGT_RE_CYCLE` | 17,963 | the reading + billing cycle. PK `ID_CYCLE`; `ID_PERIODITY_CYCLE`, `INIT_DATE`, `END_DATE`, `ACTUAL_INIT_DATE`, `ACTUAL_END_DATE`, `STATUS`, `CYCLE_TYPE`, `ID_ROUTE_SET`, `ID_BILLING_PERIOD` (FK `FK_RECYCLE_BILLINGPERIOD_02`), `ID_ACCOUNTING_CYCLE` -> `GCACC_ACCOUNTING_PERIOD`, `PHASE` |
| `GCGT_RE_ROUTE` | | `ID_CYCLE` links a route to its cycle |

## Cycle status (`GCGT_RE_CYCLE_STATUS`, 6 rows; constants in `GcgtReStateMachineMeasurements`)
`ESTCI00001` defined, `ESTCI00002` scheduled, `ESTCI00003` generated, `ESTCI00004` being read, **`ESTCT00005` received** (the code's prefix is `ESTCT`, not `ESTCI`), `ESTCI00006` closed.

## Cycle type (`GCGT_RE_CYCLE_TYPE`, 5 rows)
The code uses `1000STGTYP` (in cycle), `2000STGTYP` (out of cycle), `3000STGTYP` (meaning unknown). The control cycle type is a separate constant.

## How a period gets its dates and status
- **Creation:** billing calendar maintenance (`BillingCalendarMaintenanceHelper.insertBillingCalendar` / `updateBillingCalendar`) sets `PERIOD_NAME`, `INITIAL_DATE`, `END_DATE`, `PERIOD_ORDER`, `ADJUST_COEFFICIENT`. `BillingCalendarDeleteHelper` can delete one.
- **Status:** none on the period. The cycle carries it; created and scheduled by `GcgtReScheduleHelper` and `GcgtReCycleHelper`. Scheduled -> generated through reading generation; -> closed when its reads are complete.
- **Lookup by date:** `GccomBillingPeriod.findByDateOrderByPeriodDaysAsc(date)` returns the periods that contain a date, shortest first (used by `GccomConform`, `GccomUsageCalcAndBillingForCSHelper`, `ServReqResolutionHelper`). Billing uses `GCCOM_BILL.BILLING_DATE` to find the period.

## How other records refer to a period (all `ID_BILLING_PERIOD` -> `GCCOM_BILLING_PERIOD`)
- **Bill:** `GCCOM_BILL.ID_BILLING_PERIOD` (FK `FK_BILL_BILLINGPERIOD_02`), with `PHASE`, `ID_ACCOUNTING_CYCLE`, `CYCLE_NUMBER`.
- **Item to bill:** `GCCOM_ITEMS_TO_BILL.ID_BILLING_PERIOD` (FK `FK_ITEMTOBILL_BILLINGPERIOD_03`), with `PHASE`.
- **Reading:** `GCGT_RE_READING.ID_BILLING_PERIOD` (FK `FK_REREADING_BILLINGPERIOD_06`), set at generation from the cycle. A non-cycle reading sent to billing together with a cycle reading takes the cycle's period. Index `IDX_GCGT_RE_READING_09` on (`ID_BILLING_PERIOD`, `ID_SECTOR_SUPPLY`).
- **Contracted service:** no period column. Its periodicity is `GCCOM_BILLING_SERVICE.COD_PERIODICITY` -> `GCGT_RE_PERIODICITY`, which selects the calendar by `COD_BILL_PERIODICITY`.

## Not verified
- The transitions that move a cycle to "being read" and "received" (only constants and cycle code paths seen).
- The meaning of calendar `ID_UTILITY_COMPANY`.
- The meaning of `3000STGTYP`.
