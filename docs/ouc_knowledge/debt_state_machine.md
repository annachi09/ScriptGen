# OUC knowledge - Debt: the unpaid-group state machine (GCSM_* / GCCB_COLL_*) and INCMSCLD35

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived (incms-main + ewaouc-main + PRE dictionary), **not DB-verified**. The engine class `StepAgent` (`isf.domain.gcsm`) is not in the checkout, so its internals are not verified. Row values of the `GCSM_*` tables are not in the dictionary, only row counts.

The debt state machine runs on generic `GCSM_*` tables (the machine itself, schema `OUC_ARQ_ADMIN`) and `GCCB_COLL_*` tables (group data). A time-driven batch, **INCMSCLD35**, moves each group and fires its activities.

## Group data (`OUC_ADMIN`)
- `GCCB_COLL_UNPAID_GROUP` (558,018 rows): state `ID_SM_STATE`, `ID_CONTEXT`, `STATE_ENTRY_DATE`; flags `ACTIVATION_STATUS`, `IND_ACTIVE`, `IND_RESTART`, `RESTART_REASON`; debt `DEBT`, `NUM_EXPIRED_NOTICES`, `OLDEST_EXPIRED_BILL_DATE`; other `GROUP_TYPE`, `DEBT_COLLECTION_AGENCY`, `IND_CLEARING`. **`ACTIVATION_STATUS`: `1000CACTST` no anomaly, `2000CACTST` stopped, `3000CACTST` activated.**
- `GCCB_COLL_UNPAID_GROUP_BILL`: the bills in each group.
- `GCCB_COLL_TRANSITION_EVENT` (301,289): `ID_TRANSITION_EVENT`, `ID_GROUP`, `EVENT_TYPE_ID`, `ID_SM_STATE`, `ID_CONTEXT`, `TRIGGER_DATE` - **one pending event per group**. Created by `RequiredUnpaidEventHelper.addEvents`; trigger date = state-entry date + parameter **`MINSTAYDYS`** (context and state), never earlier than the execution date.
- `GCCB_COLL_GROUP_STATUS_HIST` (17,989,900): each state change. `GCCB_COLL_ACTIVITY_HISTORY` (6,940,870): each activity run (`ID_GROUP`, `ACTIVITY_ID`, `EXECUTION_DATE`, `ENTITY_TYPE`, `ID_ENTITY`, `ID_SM_STATE`). `GCCB_COLL_GROUP_ENTRY_HIST` (31,818,368): entry/exit history of bills. `GCCB_COLL_MANUAL_TRANSITION` (62): allowed manual moves (`FROM_ID_SM_STATE`, `TO_ID_SM_STATE`, `REASON_TYPE`, `AUTORIZ_GROUP`). `GCCB_COLL_STATUS_RELATION`: 0 rows (the live mapping is `GCSM_STATUS_RELATION`).

## Machine definition (`OUC_ARQ_ADMIN.GCSM_*`, PRE rows)
- States: `GCSM_STATE_DEFINITION` (54: `STATE_ID`, `NAME`, `ENTITY_TYPE_ID`), `GCSM_STATES_BY_CONTEXT` (80), `GCSM_CONTEXT` (3), `GCSM_CONTEXT_RESOLVERS` (3), `GCSM_CTX_RESOLVERS_PRIORITY` (3).
- Transitions: `GCSM_TRANSITION` (93: `FROM_STATE_ID`, `TARGET_STATE_ID`, `GUARD_CONDITION_ID`, `REQUIRED_EVENT_TYPE_ID`, `CONTEXT_ID`).
- Guards: `GCSM_GUARD_CONDITION_DEF` (111), `GCSM_CONDITION_VARIABLES` (189), `GCSM_GUARD_CONDITION_IMPL` (0).
- Events: `GCSM_EVENT_TYPE` (2), `GCCB_COLL_EVENT_TYPE` (2), `GCSM_TIME_EVENT_REQUIREMENT` (0).
- Activities: `GCSM_ACTIVITY_DEFINITION` (27: `ACTIVITY_ID`, `DEFAULT_IMPLEMENTATION` = the class, `NAME`), `GCSM_ACTIVITY_VARIABLES` (4); binding to states `GCSM_CTX_ACTIVITY_STATE` (41, with `PRIORITY` and `EXECUTION_MOMENT`). `GCSM_ACTIVITY_IMPL`, `GCSM_ACTIVITY_STATE`, `GCSM_ACTIVITY_TRANSITION`, `GCSM_CTX_ACTIVITY_TRANSITION` have 0 rows: **in this snapshot activities are bound to states only.**
- **State code mapping:** `GCSM_STATUS_RELATION` (71: `ID_CONTEXT`, `ID_SM_STATE`, `EXTERNAL_STATUS`) - this is where the `ESTIMP*` code of a state comes from (`UnpaidHelper.getCollectionState`).
- Other: `GCSM_MANUAL_TRANSITION` (62, matches `GCCB_COLL_MANUAL_TRANSITION`), `GCSM_STATEFULL_ENTITY_TYPE` (1), `GCSM_MODULE` (1), `GCSM_IMPLEMENTATION` (6), `GCSM_SEMANTIC` (62).

## The batch that fires transitions: INCMSCLD35
| Batch id | Index | Class | Extractor (query) |
|---|---|---|---|
| `INCMSCLD35` | 0 | EWA `ewaouc.batch.gccb.cl.EwaGccbApplyTransitionEventsBatchMain` | `EwaGccbExtractorTransitionEvents` (`EWA_CB_GET_STATE_TRANSITION_GROUPS`) |
| `INCMSCLD35_DR` | 1 | base `isf.batch.gccb.cl.GccbApplyTransitionEventsBatchMain` | `GccbExtractorDiscRequestTransitionEvents` (`CB_GET_STATE_DISC_REQ_TRANSITION_GROUPS`) - groups with a disconnection-request event |
| `INCMSCLD35_TR` | 2 | EWA class | `EwaGccbExtractorTermRequestTransitionEvents` (`EWA_CB_GET_STATE_TERM_REQ_TRANSITION_GROUPS`) - termination-request events |
The script passes the extractor index as last argument.
- Selection: groups with an event whose `TRIGGER_DATE` is on or before the run date (Javadoc); group not marked for restart, not stopped (`2000CACTST`), not bankrupt; the EWA extractor passes the execution date, the "before cut" states and a limit flag (from parameter **`GRACEDAYS` value2**); keeps only states whose parameter **`ACTSTATE`** (context and state) has value1 = "1". SQL not in the checkout.
- Per group: re-read, skip if its state or context no longer matches the event; fill `ID_DELINQUENCY_ADDRESS` from a bill if empty; `UnpaidHelper.getTransitionParameters`; `StepAgent.step` tries the transition, evaluates guards, runs the activities bound to the states it reaches; returns the visited states (cut-off signal `CUTOFF_EXECED` = -99999 is treated as "no steps"); `UnpaidHelper.processTransitionStepsTaken` updates the group: recalculates collection_status on group and bills, inserts a `GCCB_COLL_GROUP_STATUS_HIST` row, deletes the fired event and registers the next one, sets `ID_SM_STATE` and `STATE_ENTRY_DATE`, moves `ACTIVATION_STATUS` from `3000CACTST` to `1000CACTST`, applies a restart if the machine info requires it. At the end: letter statistics written and unconsolidated `GCCB_COLL_GROUP_ENTRY_HIST` rows deleted (except those for the "cancel budget plan" motive).
- Log type `EWALGTCL07`; codes **-33** transition succeeded, **-34** failed, **-58** not applicable, **-59** collection lock, **-60** cut lock.

## `ESTIMP` codes (meanings from Java constant names in `UnpaidHelper` and `GcaccConstants`; names in `GCSM_STATE_DEFINITION` unavailable)
`ESTIMP1001` initial state; `1002` before cut; `1003` cut; `1004` not referenced in Java; `1005` collection agency; `1006` cut verification; `1007` legal management (`IMPAGADOS_JURIDIC_MAN_STATE`); `1008` removal; `1009` end of unpaid; `1010` not cuttable; `1011` `DOUBT_BILL_STATUS` (accounting bill status); `1012` `FAIL_BILL_STATUS` (accounting bill status); `1013` `EX_AG_RECOBRO` ex-collection agency; `1014` power down.

## Activity classes (`isf.domain.gccb.cl`, each extends `UnpaidAbstractActivity`; 37 classes, 27 rows in `GCSM_ACTIVITY_DEFINITION`)
- **Letters/messages:** `LetterLauncherActivity` (information letter), `EwaLetterLauncherActivity` (EWA variant), `LetterLandlordLauncherActivity`, `GuarantorLetterLauncherActivity`, `GenerateLetterGroupedActivity`, `DelinquencyNotificationActivity` (delinquency letter to interested parties + landlord letter), `NonpayActionDoneActivity` (landlord letter after the action), `BillMessageActivity` (message on the account, `GCCB_PAYMENT_FORM_MESSAGE`), `AlertUnpaidEntryActivity` (alert/news on entering unpaid; inferred).
- **Field and work orders:** `GenerateWorkOrderActivity` (cut order `ORDERTYP`), `GenerateFieldActivityActivity`, `NonpayActionRequestActivity` (cut-in order if the account has a landlord, otherwise a disconnect order), `DoorTagActivity`, `CancelWorkActivityActivity`.
- **Contact and dialer:** `PredictiveDiarlerActivity` (creates `GccbCollWorkActivity`), `PhoneTagRequestActivity` (dialer file / service list to cancel), `OutboundContactActivity`.
- **Agency, legal, clearing:** `CollectionAgencyCollectActivity` (send to agency), `CollectionAgencyCancelActivity` (withdraw), `OverCollectionAgencyLimitActivity` (debt reaches `MAXAMOUNT` -> complaint), `LegalCaseActivateActivity` (`GCCOM_PAYMENT_FORM.LEGAL_CASE = true`), `LegalCaseDesactivateActivity` (false), `DebtAnalysisDepartmentActivity` (to-do for legal), `GenerateClearingDataActivity` (clearing row type 1).
- **Debt, services, accounts:** `DebtTransferGuarantorActivity`, `DebtTransferOtherAccountActivity`, `EwaDebtTransferOtherAccountActivity`, `CreditTickActivity` (credit-score tick), `CancelBudgetPlanActivity` (inferred), `ChangeContextActivity` (marks the group for restart), `DropServiceActivity`, `DropAllServiceByAccountActivity`, `CloseServiceActivity`, `DropAccountRequestActivity`, `ServiceTerminationRequestActivity` (closure of the VAP service + drop of the contracted service), `GenerateSRPostPreActivity` (SR to change postpaid to prepaid).
- Which of the 37 are bound in EWA is not verified; `EwaLetterLauncherActivity` and `EwaDebtTransferOtherAccountActivity` are not wired in the code read; `GCSM_ACTIVITY_IMPL` has 0 rows so any override would come from `DEFAULT_IMPLEMENTATION`.

Not verified: `StepAgent` internals, the extractor SQL, state and activity names and bindings in production (only row counts in PRE), the meaning of `ESTIMP1004`.

**ScriptGen relevance:** `GCCB_COLL_UNPAID_GROUP.ID_SM_STATE` + `GCSM_STATUS_RELATION.EXTERNAL_STATUS` give the `ESTIMP*` code of a debt group; `GCCB_COLL_TRANSITION_EVENT.TRIGGER_DATE` tells when the next move fires; INCMSCLD35 is the batch that moves it.
