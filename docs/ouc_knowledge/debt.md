# OUC knowledge - Debt Management (dunning, collections, disconnection)

Source: CencoClaw (Minsait AI, project "ouc"), 2026-12-10, question D1. Code-derived; state labels from Java constant names; batch schedules not in the repo; **real values of parameters `ORDERTYP`, `CLGRACEDYS`, `APPWRITEOF` live in the DB (not read)**; ESTIMP / ACTSTA descriptions not verified.

## Detection
- **`INCMSCLD15`** `GccbOverdueNoticeBatchMain`: selects notices in `OUC_ADMIN.GCCB_NOTICE` that are payable (`IND_CASHABLE=1`), type `TIPAVI0001`, not already `ESTAVI0004`, not pending a bank send (`IND_PAY_ACCOUNT_IN_PROGRESS` false), where `OVERDUE_DATE` + grace days < execution date. Sets `COD_NOTICE_STATUS = ESTAVI0004` (past due). Grace days = parameter `CLGRACEDYS` VALUE1. If parameter `FINESALLOW` is on and the account is not locked for late-payment charges, it generates the late-payment charge.
- **`INCMSCLD30`** `GccbIdentifyBillnotesForCollectionBatchMain`: takes notices with a pending amount overdue by `CLGRACEDYS` (query `CB_NOTICE_LIST_FOR_COLLECTIONS`); their bills must not already be in collections, billing + collection status not in the exempt group, pending amount > 0; resolves the state-machine context and attaches each bill to the account's collection group (creates one if none); if the account has a collection lock it only writes a warning. Errors `ERR_CANT_FIND_PARAM` 1334, `ERR_NO_COLL_CONTEXT_FOUND` 5659.

## Tables (`OUC_ADMIN`)
- `GCCB_COLL_UNPAID_GROUP` (one active group per account), PK `ID_GROUP`: `ID_PAYMENT_FORM`, `ID_CONTEXT`, `ID_SM_STATE`, `STATE_ENTRY_DATE`, `ACTIVATION_STATUS`, `IND_RESTART`, `RESTART_REASON`, `DEBT`, `NUM_EXPIRED_NOTICES`, `OLDEST_EXPIRED_BILL_DATE`, `GROUP_TYPE`, `IND_ACTIVE`.
- `GCCB_COLL_UNPAID_GROUP_BILL` (`ID_GROUP`, `ID_BILL`, `IND_TEMP_STOP`); `GCCB_COLL_TRANSITION_EVENT` (`ID_GROUP`, `ID_SM_STATE`, `TRIGGER_DATE`); `GCCB_COLL_GROUP_STATUS_HIST`; `GCCB_COLL_WORK_ACTIVITY` / `GCCB_COLL_WORK_SUBACTIVITY` (`WORK_TYPE`, `STATUS`, `ID_FIELD_ACTIVITY`, `ID_CONTRACTED_SERVICE`); `GCCB_COLL_RESTART_TYPE` (46 restart reasons); `GCCB_COLL_GENERATED_LETTERS`; `GCCB_BAD_DEBT_BILL`, `GCCB_COLL_AGENCY_BILL_ORDER` (0 rows in PRE).
- State machine: `OUC_ARQ_ADMIN.GCSM_STATE_DEFINITION`, `GCSM_CONTEXT`.

## Collection stages `ESTIMP....`
`1001` initial, `1002` before cut, `1003` cut, `1005` collection agency, `1006` verification of cut, `1007` legal management, `1008` removal (definitive cut), `1009` end, `1010` non-cuttable, `1011` doubtful bill, `1012` failed bill, `1013` agency recovered, `1014` power down.
- Activation status: `1000CACTST` no exception, `2000CACTST` stopped, `3000CACTST` activated. Group type: `1105BGRTYP` before cut, `1106BGRTYP` in cut.
- Restart reasons `CRESTY`: `1200` account active, `2200` collections exempt (unpaid-lock), `3000` inactive account, `4000` payment received, `5000` disputed charge, `6000` charge cancelled, `7000` charges in pay, `8000` request time exceeded, `3100` / `3200` disconnectable service not found / found, `3600` / `3700` force reconnect / force power up, `1800` no disconnectable contracted service.

## Work orders (field activities)
- Created by state-machine activities `GenerateWorkOrderActivity`, `GenerateFieldActivityActivity`. Order type from parameter `ORDERTYP` (VALUE1 unit, VALUE2 process, VALUE3 motive, VALUE4 work-activity type), keyed by state, context and water-service status.
- Services cut by state: `ESTIMP1002` / `1003` only electricity; `1006` electricity must be suspended; `1008` both services cut and the water meter hierarchy validated. If no service qualifies the group restarts with `1800CRESTY`.
- Field activity `OUCW_ADMIN.GCGT_WO_FIELD_ACTIVITY`, PK `ID_FIELD_ACTIVITY`: `COD_TIPOLOGY`, `COD_STATUS_DEVELOP`, `ID_PAYMENT_FORM`, `ID_CONTRACTED_SERVICE`, `ID_SECTOR_SUPPLY`, `ID_DEVICE`, `REQUEST_EXECUTION_DATE`, `MAXIM_EXECUTION_DATE`, `IND_PAID_DEBT`.
- Status `ACTSTA....`: `0001` generated, `0003` cancelled, `0004` scheduled, `0005` pending rescheduling, `0007` assigned, `0009` in TPO, `0010` sent, `0011` in execution, `0013` impossible, `0014` resolved, `0022` redirected, `0023` interrupted, `0024` on field, `0025` on external system, `0026` both "approve pending" and "partially resolved".
- Types: `FOCSDEME02` electricity meter stop, `FOCSDNET02` net metering; `FOCSDEME07` paired with `ROCSDEME07` (cut / reconnect pair - agent's reading). Outcome modules `CollectionsFieldActivityCutPerformedModule`, `...ReconnectPerformedModule`, `...DropPerformedModule`; cancel reason `DRTCS00002`.
- Reconnection: `AutomaticReconnectionHelper` (charge via parameters `RECCONCEPT`, `ACTAUTOREC`), `GenerateReconnectModule`; EWA adds `EwaForceReconnectService`.

## Batches
| Id | Class | What it does |
|---|---|---|
| INCMSCLD01 / 02 | DebtSelectionLPCBatchMain / BaseAmountCalculationBillingLPCBatchMain | select accounts, generate late-payment fines (`MULTAMOUNT`) and surcharges (`SURCHDAYS`); temp table `GCCB_TMP_LPC_BILL`; reference types `6100REFTYP` expired bill, `6200` payment, `6300` agreement |
| INCMSCLD05 | GccbExceptionDetectionBatchMain | stops groups for exemptions: unpaid-lock (`2200CRESTY`), unapplied credit in `GCCB_REMAINING_AMOUNT`, wrong collection (`ECOBER0001`) |
| INCMSCLD10 | GccbCancelSubWorkActivitiesBatchMain | cancels definitive-cut work orders requested and past max execution date; group restarted `8000CRESTY` |
| INCMSCLD15 | GccbOverdueNoticeBatchMain | notice past due (above) |
| INCMSCLD20 | GccbIdentifyGroupsForContextChangeBatchMain | re-evaluates context of groups restarted for context change (ref process `9600REFTYP`) |
| INCMSCLD25 | EwaGccbIdentifyGroupsForRestartBatchMain (EWA override) | restarts groups marked for restart (`9601REFTYP`), deactivates them if no debt remains |
| INCMSCLD30 | GccbIdentifyBillnotesForCollectionBatchMain | collection groups (above) |
| INCMSCLD35 (2nd param) | 0 `EwaGccbApplyTransitionEventsBatchMain`; 1 `INCMSCLD35_DR` disconnection requests; 2 `INCMSCLD35_TR` termination requests | executes state transitions + their activities (letters, work orders); a state takes part only if parameter `ACTSTATE` = 1 |
| INCMSCLD40 / 50 / 55 / 60 | | clearing file and collection-agency communication / reception |
| INCMSRMD200 / 300 | CancelInstallmentContractBatchMain / FinishInstallmentContractBatchMain | payment plans: `GCCB_INSTALL_CONTRACT_MASTER`, `GCCOM_CS_FINANCE`, `GCCOM_FINANCED_BILLS`; bills in a plan = `ESTFAC8812` (0 rows in PRE) |
| INCMSSGD12 / INCMSBID11 | GccomBudgetPlanRenewalBatchMain / GccomBudgetPlanQuotaEmissionBatchMain | budget plan: `GCCOM_BUDGET_PLAN`, `GCCOM_BUDGET_PLAN_QUOTA`; bills in a plan = `ESTFAC8810` (empty in PRE) |
- Letters / EWA guards: `EwaLetterLauncherActivity`, `EwaUnpaidsGuardConditionAND`.
- **Write-off:** no dedicated batch; auto write-off at notice generation for an inactive account (`NoticeGenerationProcess.applyAutoWriteOFF`), parameter `APPWRITEOF` (VALUE1=1 enables, VALUE2 max amount, VALUE3 min amount); runs only if balance within range; missing parameter = error 1311. Bad debt: `BadDebtHelper`.
- **Debt transfer:** `EwaDebtTransferOtherAccountActivity`, `DebtTransferGuarantorActivity`; rebilling raises `BI201811` for transfer errors.

## Error codes
`ERR_ID_GROUP_NOT_FOUND` 5653, `ERR_WRONG_PARAMETERS` 1569, `ERR_SQL_EXCEPTION` 9015, `CB200028` (water submeter connected, raised in ESTIMP1008); reconnection charge codes 1-6 (3 reading a parameter, 6 calculating the charge); field-activity performed modules code 3 (obtaining non-disconnectable contracted services).
