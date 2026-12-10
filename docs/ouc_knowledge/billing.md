# OUC knowledge - Billing

Source: CencoClaw (Minsait AI, project "ouc", "Ask the code"), 2026-12-10. Code-derived; labels are from Java constant names; **lookup rows (GCCOM_BILL_STATUS ...) were NOT read; batch schedules are not in the repo; message texts are in resource bundles not in the checkout.**

## Tables (B1)
- **Bill** `OUC_COMMON_ADMIN.GCCOM_BILL`, PK `ID_BILL`: `BILLING_STATUS` and `COLLECTION_STATUS` (both FK `GCCOM_BILL_STATUS.COD_DEVELOP`), `BILL_NUMBER`, `CYCLE_NUMBER`, `PHASE`, `BILL_TYPE`, `BILLING_TYPE`, `TOTAL_AMOUNT`, `PENDING_AMOUNT`, `ID_PAYMENT_FORM`, `ID_CONTRACTED_SERVICE`, `ID_BILLING_SERVICE`, `ID_BILLING_PERIOD`, `ID_ACCOUNTING_CYCLE`, `IND_ESTIMATED`, `IND_HAS_ANOMALOUS`, `IND_ONLINE`, `ID_REG_BILL` (self-reference used for rebilling).
- Status history `OUC_ADMIN.GCCOM_HIST_STATUS_BILL`: `ID_BILL`, `COD_STATUS`, `CHANGE_STATUS_DATE`, `COLLECTION_STATUS`, `PENDING_AMOUNT`.
- **Billing period** `OUC_COMMON_ADMIN.GCCOM_BILLING_PERIOD`, PK `ID_BILLING_PERIOD`: `PERIOD_NAME`, `ID_BILLING_CALENDAR` (FK `GCCOM_BILLING_CALENDAR`), `PERIOD_ORDER`, `PERIOD_DAYS`. Referenced by bills, items to bill, `GCGT_RE_READING.ID_BILLING_PERIOD`, `GCGT_RE_CYCLE.ID_BILLING_PERIOD`.
- **Accounting cycle** `OUC_ADMIN.GCACC_ACCOUNTING_PERIOD`, PK `ID_ACCOUNTING_PERIOD`: `YEAR`, `MONTH`, `FROM_DATE`, `TO_DATE`, `COD_STATUS`, `CLOSING_DATE`, `IND_PENDING_CLOSURE`. `GCCOM_BILL.ID_ACCOUNTING_CYCLE` points at it.
- **Billing cycle**: no table with that name - the code uses billing calendar + period + `CYCLE_NUMBER` on the bill.
- **Items to bill (ITB)** `OUC_ADMIN.GCCOM_ITEMS_TO_BILL`, PK `ID_ITEM_TO_BILL`: `ID_BILLING_SERVICE`, `STATUS`, `ID_BILLING_PERIOD`, `INI_DATE`, `END_DATE`, `BILLING_DATE`, `ID_BILL`.
- **Billing service** `GCCOM_BILLING_SERVICE`: ties a contracted service to a fare and a periodicity (`COD_PERIODICITY`).
- **Notices:** there is NO `GCCOM_NOTICE` table in the sources. Notices = `OUC_ADMIN.GCCB_NOTICE` (PK `ID_NOTICE`, FK `ID_PAYMENT_FORM`), `GCCB_NOTICE_BILL` (`ID_BILL`), and temporary `GCCOM_NOTICE_TMP` (`ID_BILL`, `ID_CONTRACTED_SERVICE`, `ID_PAYMENT_FORM`). Status column name not confirmed.

## Bill status `ESTFAC....`
- Generation / invoicing: `0008` conformed (generated) - default set by `GccomConform`; `0031` pending approval (online billing, no cycle type); `0015` waiting for invoicing; `0016` waiting for final bill; `0012` in invoicing process (dispatch pending); `0005` invoiced (setter not found).
- Collection: `8801` collected, `8802` transferred debt, `8810` in budget, `8812` financed, `8814` sent.
- Claims / disputes: `0010` claimed; `0022` disputed and compliant or rejected; `0027` disputed and cancelled; `0028` disputed and rebilled; `0029` disputed and cancelled pending; `0030` complementary.
- Cancelled / rebilled: `0007` cancelled; `0017` cancelled and refund; `0018` cancelled pending; `0041` compensated; `0042` rebilled; `0050` rebilled for backdate; `0051` swapped.
- Unlabeled: `0002`, `0011`, `3001`.
- Flow: bills are created from items to bill by **INCMSBID10**, left at `ESTFAC0008`; `GccomDispatchCollHelper` moves a bill from 0008 / 0015 / 0016 to **0012** and creates a `GCCOM_NOTICE_TMP` row (`batchInvoicingProcess`); statement generation **INCMSSGD10** then ... (agent: "statement generation then moves them to ESTFAC0012").

## Notice status `ESTAVI....`
`0001` generated / pending collection, `0002` cancelled, `0003` paid or settled, `0004` past due, `0007` returned for insufficient funds, `0008` partially collected.

## Item-to-bill status `STTOBILL..` (`GCCOM_ITEMS_TO_BILL.STATUS`)
`01` pending, `02` waiting for another bill, `04` cancelled, `07` billed, `08` pending curve, `09` hierarchy in calculation. `00` ("processed" in some classes, "anomalous" in another) and `06` ("pending bill" vs "solved without billing") have conflicting names - check the lookup table.

## Billing batches (all take execution date YYYYMMDD)
| Id | Class | What it does |
|---|---|---|
| INCMSBID05 | GccomCalculationBatchMain | usage calculation per measurement point |
| INCMSBID07 | CurveUsageCalculationBatchMain | curve usage calculation |
| INCMSBID10 | GccomBillingBatchMain | billing; 2nd param 0 = `INCMSBID10_ITB` (items to bill), 1 = `INCMSBID10_ITBC` (calendar-type contracted services); the script runs both |
| INCMSBID02 | ResolveExpiredAnomaliesBatchMain | resolves expired anomalies |
| INCMSBID04 | GccomRetryUsageAnomaliesBatchMain | retries usage anomalies |
| INCMSBID90 | GccomRequeuedUsageAnomalyHierarchiesBatchMain | usage anomalies by hierarchy, modes 0, 1, 2 |
| INCMSBID15 | GccomBillingMassiveAnomalusBatchMain | massive anomalous billing and rebilling |
| INCMSBID40 | GccomBillingRebillingBatchMain | mass rebilling |
| INCMSBID45 | GccomTerminationNotBillBatchMain | termination not billed |
| INCMSBID25 | GccomOTCLotProcessBatchMain | one-time-charge lots |
| INCMSBID11 | GccomBudgetPlanQuotaEmissionBatchMain | budget-plan quota emission |
| INCMSBID30 | GccomNetMeteringAnnualClosureBatchMain | net metering annual closure |
| INCMSBID80 | GccomPrepaymentReminderBatchMain | prepayment reminders |
| INCMSSGD10 | StatementGenerationBillBatchMain | statement and notice generation |
| EWABIDB001 | EwaGccomBilllingStatisticBatchMain | billing statistics |
- Which batch calls `EwaGccomEmitStandardBillJAXB` (error `BI005019` "emit bill") was not found.

## How readings feed billing
1. Reading `1000STSRED` with `IND_USAGE_TO_CAL` set -> picked by usage calculation (INCMSBID05).
2. `UsageCalculationHelper` sets `4000STSRED`.
3. `GccomUsageCalculationHelper` sets **`5000STSRED`** on anomaly (the setter missing in the readings Q2).
4. Reading on a terminated service -> `8000STSRED`, `IND_USAGE_TO_CAL` off.
5. Non-metered service calculation sets `6000STSRED`.
6. Usage creates items to bill `STTOBILL01`.
7. INCMSBID10 bills them: in `GccomConform` item -> `STTOBILL07`, bill -> `ESTFAC0008`, reading -> `7000STSRED`.

## Bill errors
- `GccomConform` numeric: 3 no payment form; 12 error inserting the bill; 47 error updating bill status; 53 error changing status to anomalous; 67 bill XML class not found; 90 error setting reading status to billed; 92 error inserting billed usage; 93 address not normalized.
- `BI...`: `BI005000`..`BI005019` online billing steps (`BI005001` changing reading status, `BI005002` creating items to bill, `BI005003` usage calculation, `BI005011` changing item-to-bill status, `BI005015` anomaly detected, `BI005016` conforming the final bill, `BI005018` critical anomalies, `BI005019` emit bill); `BI201763` billing period locked for invoice; `BI001792`..`BI001794` bill / status not rebillable; `BI9100xx` batch errors (e.g. `BI910005` billing items to bill).
- INCMSBID10 log type `LOGTBI10`, numeric codes from -10 down (-10 item-to-bill processing, -12 concept preparation, -16 calculator).

## Bill issuance: ESTFAC0008 -> 0012 -> 0005, notices, NOTEMP (B2, 2026-12-10)
Answers the open point from B1: **INCMSSGD10 sets ESTFAC0012, INCMSSGD15 sets ESTFAC0005.** Schedules and extraction queries not read.

1. **`INCMSSGD10`** `StatementGenerationBillBatchMain` ("Bill's components search"): accounts from query `CB_GET_ACCOUNTS_FOR_INVOICING_BY_CS_AND_BP` (parameter `EMTCHGCOND` VALUE1). Per account runs `ConformedBillsExtractorHelper`; if the account passes, `createNoticeTmp` inserts a `GCCOM_NOTICE_TMP` row per bill (`COD_STATUS=1000NOTEMP`) and sets the bill to `ESTFAC0012`.
2. **`INCMSSGD15`** `GccomStatementCreationBatchMain` ("Statement Creation"): selects accounts with 1000NOTEMP rows (query `GCCOM_GET_NOTICE_TMP`), at most `SG15LIMIT` VALUE1 accounts per run; checks account locks; `changeStatusDomain` sets rows to `2000NOTEMP`; `NoticeGenerationHelper` + `NoticeGenerationProcess` create the real notice in `OUC_ADMIN.GCCB_NOTICE` (**status column `COD_NOTICE_STATUS`** = `ESTAVI0001`, notice type `TIPAVI0001`), add a `GCCB_NOTICE_BILL` row per bill, bill -> `ESTFAC0005`. Then `OnlineStatementProcessHelper.processStatement` builds notice XML + composition; bill and notice numbers are generated last (`generateBillAndNoticeNumber`).
3. **`INCMSSGD05`** `GccomPrenoticeDeleteBatchMain` ("Previous emission debug"): works on notice-tmp rows in 3000NOTEMP / 4000NOTEMP (delete logic not read; inferred cleanup).

### `GCCOM_NOTICE_TMP.COD_STATUS`
`1000NOTEMP` pending to invoice; `2000NOTEMP` ("generating notice" / "notice generated" - both names in code; set by INCMSSGD15); `3000NOTEMP` ("creating notice" / "notice generated"; set by `NoticeGenerationHelper` when it retrieves the bill list); `4000NOTEMP` cancelled (set when the bill is ESTFAC0007).
- **`5000NOTEMP`: the agent found NO 5000NOTEMP in the sources, but ScriptGen's Bill Issuance scripts (RJ's `UPDATE GCCOM_NOTICE_TMP` template, `5000NOTEMP` -> `1000NOTEMP`) use it. => it exists in the DB (probably an error / blocked state set outside the Java code or by data). OPEN: ask what sets 5000NOTEMP.**
- Columns assumed `ID_BILL`, `COD_STATUS` on `GCCOM_NOTICE_TMP` (COD_STATUS taken from Java trace text) - confirm with `INFORMATION_SCHEMA.COLUMNS`.

### Why a bill stays before issuance
| Condition | Where checked | Result |
|---|---|---|
| reading % of the bill's route is below `DAYSTOEMIT` VALUE3 and planned read date + VALUE2 days is still ahead of the run date (only if VALUE3 > 0; parameter resolved by the geo entity of the bill's address) | `validateItinerary`, INCMSSGD10 | nothing invoiced for the account in that run; bill stays 0008; warning `BI2018001` in the business log |
| account is group billing, or its send-date type is `CODE_LAST_EMISSION_DATE`, and not every valid contracted service has a bill for the period | `statementProductionProcess` | bills go to `ESTFAC0015` (calendar-type / dropping services do not wait) |
| non-group account and not every contracted service has an item to bill, or pending items remain | same | bills go to 0015 |
| a move-out service request falls within `DAYSFINALB` days | `checkNearFinalBill`, `hasNearMoveOutServiceRequest` | bills go to `ESTFAC0016` |
| account has invoice lock `CMLOCTY007` or emission lock `CMLOCTY016` on entity `CMLOCEN006` | `AccountLockHelper` (check precedes the status change) | run fails with error **9117**; rows stay 1000NOTEMP, bill 0012 (retry on next run - inferred) |
| bill address has no `ID_GEO_ENTITY` | `GccomConform` | error 93 (address not normalized); bill never created at 0008 |
| payment form status `2000PFOSTS` (inactive) | `NoticeGenerationProcess` | does NOT block issuance; only skips the late-payment charge update and triggers auto write-off |
0015 / 0016 bills are put back into the lists on later runs (inferred).

### Error codes
- INCMSSGD10: 1 and 11 getting data; 2 extracting bills; 3 changing payment form status; 4 special rebilling check; 5 getting contracted services; 6 creating the notice; 9 move-out check; 10 schedule check; 13 log OK "bill waiting"; 14 process error. Parameter errors `BI201763` (DAYSTOEMIT), `BI201764` (percentage), `BI201765`, `BI440010`, `BI440020` (EMTCHGCOND), `BI440030`; warning `BI2018001`.
- INCMSSGD15: 3 notice generation, 4 XML generation, 6 OK; helper 1, 2 notice-tmp errors; NoticeGenerationHelper 3, 5, 7. INCMSSGD05: 1, 2.
- Collections `CollectionErrorConstants`: 9117 account locked for invoice, 9085 taxes on invoice, 1311 missing parameter, 5095 notice overdue date calculation, 1562 dispatch to collection, 1068 bill not found, 5703 notice not found.

## NOTEMP follow-up: what sets 5000NOTEMP, how to retry (B2b, 2026-12-10)
- Only **1000-4000 NOTEMP** exist in the repo (SW, scripts/sql, docs, tools, oucewa-PRE/data.js). **No code sets 5000NOTEMP.**
- `1000NOTEMP` pending to invoice - `GccomDispatchCollHelper.saveTemporalNoticeData`, called from `ConformedBillsExtractorHelper.createNoticeTmp` (INCMSSGD10); also inserted by `UPDATES_SWEEP_NUM_11.sql`.
- `2000NOTEMP` being processed - INCMSSGD15 via `GccomPrenoticeTreatmentHelper.changeStatusDomain`, only on rows that are 1000.
- `3000NOTEMP` processed - set by `NoticeGenerationHelper.retrieveBillList` (line 594) on 1000 and 2000 rows BEFORE the notice is built (so 3000 does not prove a notice exists), and by `OnlineStatementProcessHelper.updateNoticeTmp` after the notice XML is generated.
- `4000NOTEMP` cancelled - `NoticeGenerationProcess` when bill is ESTFAC0007, and `RebillingActivityHelper` for cancelled/rebilled bills.
- `INCMSSGD05` (`GccomPrenoticeDeleteBatchMain`) deletes rows in 3000 / 4000 NOTEMP (confirmed now).
- `COD_STATUS` on `OUC_ADMIN.GCCOM_NOTICE_TMP` has FK to `OUC_ADMIN.GCCOM_NOTICE_TMP_STATUS.COD_DEVELOP`; that table has **4 rows in the PRE snapshot**, so a 5th row must exist in production for 5000NOTEMP to be stored (PRE dictionary has structure + row counts, not values). Both tables have `UPDATE_USER` and `UPDATE_PROGRAM`.
  Not set by: INCMSSGD10, INCMSSGD15, NoticeGenerationProcess, NoticeGenerationHelper, ConformedBillsExtractorHelper, GccomPrenoticeDelete, RebillingActivityHelper. Likely a custom production change / outside script / code in generated persistence jars.
- **Query to run in the DB to find who writes 5000NOTEMP (suggested by the agent; not yet run):**
```sql
SELECT s.COD_DEVELOP, s.COD_USER, s.NAME_TYPE, t.UPDATE_PROGRAM, t.UPDATE_USER, COUNT(*) AS NUM_ROWS, MAX(t.UPDATE_DATE) AS LAST_UPDATE
FROM OUC_ADMIN.GCCOM_NOTICE_TMP_STATUS s
LEFT JOIN OUC_ADMIN.GCCOM_NOTICE_TMP t ON t.COD_STATUS = s.COD_DEVELOP
GROUP BY s.COD_DEVELOP, s.COD_USER, s.NAME_TYPE, t.UPDATE_PROGRAM, t.UPDATE_USER
ORDER BY s.COD_DEVELOP;
```
### Retry rule (matches ScriptGen's Bill Issuance script)
- INCMSSGD15 only picks `1000NOTEMP` (query `GCCOM_GET_NOTICE_TMP` and `changeStatusDomain` filter on it) => resetting to 1000NOTEMP is the retry path; 2000 / 3000 are not picked up.
- Before resetting (avoid double issue): bill must still be `ESTFAC0012` (0005 = notice already exists); no row in `GCCB_NOTICE_BILL` for it; no invoice lock `CMLOCTY007` / emission lock `CMLOCTY016` on the account (else error 9117 before any status change). Fix the cause first (errors 3, 4 and Collections codes are in the business log).
- If the row is gone (INCMSSGD05 deletes 3000/4000): bill can sit at 0012 with no tmp row -> the row must be RE-INSERTED. Pattern: `SW/ewaouc-main/scripts/sql/UPDATES_SWEEP_NUM_11.sql` (bills ESTFAC0015 in an ended billing period -> 0012 + insert 1000NOTEMP with mode `DISPMO0001`; skips accounts with pending anomalies, readings TIPTL00003 / 00005 not in 7000 / 8000STSRED, or a row in `gccom_account_buncher`). Written for 0015 bills, not for resetting 5000.
- No backend service resets a notice-tmp row; only caller of `updateStatusPrenotice` is the cancellation in `NoticeGenerationProcess` (web screens not searched).

## Rebilling, items to bill, hierarchy, double ITB (B3, 2026-12-10)
Lookup rows and `BI_*` extraction queries not read. Rebilling is NOT an `ID_REG_BILL` mechanism.

### Rebilling (cancel + rebill) - tables `OUC_ADMIN`
- `GCCOM_REBILLING_ACTIVITY`: `ID_REBILLING_ACTIVITY`, `REB_ACTIVITY_STATUS`, `REB_ACTIVITY_TYPE`, `REASON_TYPE`, `BATCH_NAME`, `IND_COMPLEMENTARY`.
- `GCCOM_REB_ACTIVITY_INFORMATION`: `ID_BILL`, `REB_DN_STATUS`, `IND_RECALCULATE`, `IND_USG_MODIF`.
- `GCCOM_RECL_REBILLED_BILL`: `ID_RECLAIMED_BILL` (original), `ID_REBILLED_BILL` (new), `ID_CREDIT_NOTE_BILL`, `ID_REBILLING_ACTIVITY`.
- `GCCOM_BILL.ID_REG_BILL` = separate self-reference (set by `PaymentsBillingInterfaceHelper.updateRegBill`; "regularization" - inferred from the name). `GCGT_RE_READING.ID_REBILLING_ACTIVITY` = activity that modified the reading.
- Original bill -> `ESTFAC0010` (claimed), then by `REB_DN_STATUS`: `EREALB0002` rejected -> back to previous status via `ESTFAC0022`; `EREALB0003` rebilled -> `ESTFAC0028`, `ESTFAC0042` when the activity closes; `EREALB0004` complementary -> `ESTFAC0030`; `EREALB0007` cancelled -> `ESTFAC0007` (its `GCCOM_NOTICE_TMP` row -> 4000NOTEMP) or `ESTFAC0029` then `0027`; on close the final status or `ESTFAC0041` (compensated); `ESTFAC0050` / `0051` = compensated variants for backdated / swapped rebilling. Other codes: `EREALB0005` batch recalculate, `0008` anomalous, `0009` substitutive.
- New bill billing type: `TIPFAC0005` cancel and rebill, `TIPFAC0010` substitutive, `TIPFAC0006` rectifying complementary, `TIPFAC0011` credit note; set to `ESTFAC0008` when the activity closes.
- Services: `RebillingActivityCreationService`, `RebillingActivityTreatmentService`, `AcceptRebillingActivityService`, `CloseRebillingActivityService`. Parameters `REBILLAUT`, `REBCOMPENS`, `REBILLMIG`. Batch **INCMSBID40** `GccomBillingRebillingBatchMain` (each task own transaction; failed activity retried next run).
- Errors: `BI001792` bill status, `BI001793` bill type, `BI001794` billing type not rebillable; `BI001805` unpaid bills; `BI001806` / `BI001807` missing parameters; `BI201808` readings changed during treatment; `BI201810` creating the activity, `BI201811` transferring debt and credit, `BI201812` treating the rebilling. Conform codes 18 insufficient data to rebill, 23 rebilled relation, 24 / 26 setting rebilled status.

### Items to bill (`GCCOM_ITEMS_TO_BILL`) and why they stick
- `GccomSendToBillingControlHelper` creates an ITB with start status: `STTOBILL08` pending curve (tariffable points waiting for a curve); `STTOBILL01` pending to enqueue; `STTOBILL02` waiting for another bill; `STTOBILL09` hierarchy in calculation (secondary/child MP, unless its billing service is pending drop). Link to readings: `GCCOM_READINGS_ITEMSTOBILL` (`ID_READING`, `ID_ITEM_TO_BILL`).
- `STTOBILL09` stays until the main point's reading is processed (`GccomUsageCalculationHelper.evaluateAndUpdateReading`); `GccomUsgDistribution` also creates copies in 09 when distributing usage.
- `STTOBILL06`: `GccomCheckBillingExceptionHelper` sets it for ITBs kept pending when resolving a billing exception; ITBs of inactive contracts are cancelled to `STTOBILL04` instead (readings marked `INACTIVE_CONTRACT_NOT_BILLED`); `GccomBillingHelper` treats 06 as "solved without billing". `STTOBILL00`: "processed" in some classes, "anomalous" in one - check the lookup.
- **Billing anomalies** `OUC_ADMIN.GCCOM_ANOMALOUS` (`ID_ITEM_TO_BILL`, `ID_BILL`, `ID_BILLING_SERVICE`, `ANOMALOUS_STATUS`, `BILLING_DATE`): `ESTAN00001` pending, `00002` pending-billed, `00003` solved without billing, `00004` solved and billed, `00005` solved after review, `00006` sent to batch resolution, `00007` recalculating in batch, `00008` resolved by batch recalculation, `00009` exception during batch recalculation. **INCMSBID15** processes 00006, 00008 and system anomalies.
- **Usage anomalies** (different table) `OUC_COMMON_ADMIN.GCGT_RE_ANOMALOUS` (type `1000ANMTYP`, level `3000ANMLEV`): `1000ANMSTA` pending, `2000` resolved, `3000` pending review, `4000` reviewed, `5000` resolved automatically, `6000` used by the retry batch.
  **INCMSBID04** `GccomRetryUsageAnomaliesBatchMain`: sets anomalous readings 5000STSRED -> 1000STSRED with `IND_USAGE_TO_CAL=1` so usage is recalculated. Errors `BI201776` / `BI201777` error / OK, `BI201778` reading not 5000STSRED, `BI201779` anomaly has a work order or a letter event.

### Hierarchy
- Main MP (`MP_TYPE` `TIPEQM0003`) with child points linked via `GCGT_RE_MEASUREMENT_POINT.ID_MAIN_MP`; normal point `TIPEQM0001`. A hierarchy distributes the main usage to the children.
- Validation errors `GcgtReValidateHierarchyHelper`: `RE400058` (supply has pending billing anomalies), `RE400059`, `RE400060`, `RE400096`, `RE400099`.
- **INCMSBID90** `GccomRequeuedUsageAnomalyHierarchiesBatchMain`, 2nd param: `0` = `INCMSBID90_C` resolves usage anomalies of child points; `1` = `INCMSBID90_M` resolves the main point's anomaly only when no child anomalies are pending (if main reading estimated -> anomaly `8600ANMCOD` "Estimated Supply in Hierarchy"); other = `INCMSBID90_N` normal points via `getAnomalousToSolveListBI90`. Shell script runs 0, 1, then 2. Errors `BI009001`..`BI009007` (`BI009002` resolve error, `BI009005` child lookup).
- **Stuck hierarchy** = a child anomaly keeps the main one waiting.

### Double ITB, wrong billing period, wrong consumption
- Double ITB: a corrected reading (`GcgtReCorrectMeterReadsHelper`) creates a replacement ITB with `ID_REPLACED_ITEM_TO_BILL`; the original should become `STTOBILL04` (code looks for active replacements via `findByIdReplacedItemToBillNotSttobill04`). Duplicate = original and replacement both active. No dedicated duplicate-ITB check found.
```sql
-- STTOBILL04 = cancelled. NOT always a defect: replacements and hierarchy copies can legitimately exist.
SELECT ID_BILLING_SERVICE, ID_BILLING_PERIOD, COUNT(*) AS NUM_ITB, MIN(ID_ITEM_TO_BILL) AS FIRST_ITB, MAX(ID_ITEM_TO_BILL) AS LAST_ITB
FROM OUC_ADMIN.GCCOM_ITEMS_TO_BILL WHERE STATUS <> 'STTOBILL04'
GROUP BY ID_BILLING_SERVICE, ID_BILLING_PERIOD HAVING COUNT(*) > 1;
```
- Wrong billing period: no correcting service found; only `BI2018038` billing period does not exist, `BI201763` locked for invoice, `CO200039` wrong period in SR resolution. The ITB billing period is also written onto the readings if they differ.
- Wrong consumption: fixed by correcting readings (`correctMeterReads`) -> replacement ITB + rebilling activity. Production fixes: `ewaouc-main/scripts/sql/UPDATES_SWEEP_NUM_*.sql` - SWEEP 3 sets `VALUE=PREV_VALUE` for meter rollover between -1 and -4; SWEEP 4 adjusts overlapping reading dates; SWEEP 9 converts `TIPEQM0003` points without children to `TIPEQM0001`; SWEEP 10 closes anomalies that already have a cycle bill in the period (`ESTAN00005`).
