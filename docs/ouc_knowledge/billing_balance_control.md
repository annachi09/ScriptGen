# OUC knowledge - Balance control and disconnection control batches (INCMSSGD30 / 35 / 45)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. The balance-control tables have 0 rows in PRE.

**Scope:** these three batches serve **prepaid telecontrol services only** (service rate type `240TYSERRA`). They are NOT the dunning path for postpaid non-payment; that is `INCMSCLD*` (see debt.md). All three classes are in `isf.batch.gccom.balance` and use `GccomBalanceControlHelper` (`isf/helper/gccom/balance/`).

## INCMSSGD30 - `GccomBalanceControlExtractorBatchMain`
- Input: contracted services in `ESTSC00002` (active) or `ESTSC00007` (suspended) with sector supply rate type `240TYSERRA` (`findByStatusServiceRateType`).
- Inserts one balance-control input row per service only if: bill trigger `2000TYPBTG` (reading), rate type `240TYSERRA`, no pending input row for the service, and the service has at least one billing service.
- Table: `OUC_ADMIN.GCCOM_BALANCE_CONTROL_INPUT` (`ID_CONTRACTED_SERVICE`, `ID_BILLING_SERVICE`, `STATUS`); row starts at **`ESTBAL0001`** (pending). Parameter: execution date only.
- Log codes: `BI201772` OK, `BI201773` error; helper raises `BI201764` on creation errors.

## INCMSSGD35 - `GccomBalanceControlBatchMain`
- Input: `GCCOM_BALANCE_CONTROL_INPUT` with `STATUS=ESTBAL0001`.
- `checkBalanceControl`: (1) aggregates telemetered curve usage since the last reading; (2) simulates a bill for it; (3) remaining balance = unapplied credit (`GCCB_REMAINING_AMOUNT` in `ESTSOB0001` or `ESTSOB0004`) - pending amount of cycle / out-of-cycle service bills (`TIPFAC0001`, `TIPFAC0002`, bill type `TFGEN00001`) - simulated total; (4) sets input to **`ESTBAL0002`** (processed) and runs the action validation; (5) creates a remaining-balance alert if service attribute `ATTREMAIN` = 1.
- Tables: `GCCOM_BALANCE_CONTROL_OUTPUT` (`REMAINING_BALANCE`, `SIMULATED_TOTAL_AMOUNT`, `CURRENT_ACCOUNT_CREDIT`, `CURRENT_ACCOUNT_DEBIT`, `FROM_DATE`, `TO_DATE`), `GCCOM_BALANCE_CONTROL_USAGE` (`CONSUM_TYPE`, `USAGE_VALUE`, `ID_TOU_SCHEMA`, `FROM_DATE`, `TO_DATE`), `GCCOM_BALANCE_CONTROL_INTERVAL`, `GCCC_ALERTS`, work orders in `GCGT_WO_FIELD_ACTIVITY`.
- Log codes: `BI201771` OK, `BI201770` error.

## INCMSSGD45 - `GccomDisconnectionControlBatchMain`
- Input: services in `ESTSC00007` (suspended only) with rate type `240TYSERRA`.
- `createReadingDisconnectionControlWorkOrder`: creates a work order to review the disconnection (comment `ROELE80001`), reserved date = execution date + `GRACEDAYS` `VALUE1` days; only if no field activity (query `WO_EXIST_FA`) was generated for that supply in the last `GRACEDAYS VALUE1` days. Process `PR0066`, unit 13, motive from parameter `BALANCEUPM VALUE1` (keyed by process PR0066).
- Log codes: `BI201774` OK, `BI201775` error.

## How a prepaid service is disconnected (`doActionsValidation`)
Thresholds: service attributes `ATTTFN` (notification) and `ATTTFD` (disconnection), table `GCCOM_CONTR_SERV_ATTRIBUTES` (`COD_ATTRIBUTE`, `VALUE`); a missing attribute defaults to -1.
- **Disconnect:** remaining balance <= `ATTTFD` and service `ESTSC00002`, and a low-balance alert exists whose creation date + `GRACEDAYS VALUE2` days is before the execution date (alert in `GCCC_ALERTS`, low-amount notification, message `CC200566`). Then it creates a disconnection work order and closes the alert. Process `PR0065`, unit 13, motive from `BALANCEUPM` (comment `ROELE30001`). The batch does not change the service status; the service goes to suspended when that work order is resolved (not verified).
- **Notify:** balance <= `ATTTFN`, service active, no unexpired alert -> creates the low-balance alert (`ALTYP...`, message `CC200566`).
- **Reconnect:** balance > `ATTTFD` and service `ESTSC00007` -> reconnection work order (comment `ROELE20001`), no grace period.
- **Clear:** if the balance is fine, any open low-balance alert is expired.

Other codes: `BI201766` saving usage, `BI201767` anomaly detected, `BI201768` simulation, `BI201769` curve usage, `RE200750` reading error. **Same code, two meanings:** `BI201764`/`BI201765` are also used by `StatementGenerationBillBatchMain` (INCMSSGD10) for percentage and validation errors; `BI201763` is used for "billing period locked" and for the `DAYSTOEMIT` parameter error.

Not verified: the real work-order types (the `ROELE...` codes appear only in comments; the real motive comes from `BALANCEUPM`), `BALANCEUPM` and `GRACEDAYS` values, attribute values per service, whether any batch moves the service to suspended after the work order.
