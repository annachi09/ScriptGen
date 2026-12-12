# OUC knowledge - Dunning in depth: from an overdue notice to a letter, a cut order and reconnection

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot. Base classes are in `incms-main`; EWA only extends `EwaOucUnpaidHelper` and the two `Ewa*` batches below. Related: `debt_state_machine.md` (engine, ESTIMP codes, activity classes), `locks.md`, `debt_agencies_clearing.md`.

**Idea:** the overdue path is a state machine on an "unpaid group" per account. The state is `ID_SM_STATE`, the next step is an event with a trigger date, and each state entry runs activities (letter, tag, cut order).

## Tables and keys (`OUC_ADMIN` unless noted)
| Table | Rows | Content |
|---|---|---|
| `GCCB_COLL_UNPAID_GROUP` | 558,018 | PK `ID_GROUP`; `ID_PAYMENT_FORM`, `ID_CONTEXT`, `ID_SM_STATE`, `STATE_ENTRY_DATE`, `ACTIVATION_STATUS`, `EXCEPTION_TYPE`, `IND_RESTART`, `RESTART_REASON`, `IND_ACTIVE`, `DEBT`, `NUM_EXPIRED_NOTICES`, `OLDEST_EXPIRED_BILL_DATE`, `IND_PENDING_RECONNECT_CHARGE`, `IND_PAID_RECONECT_CHARGE`, `DEBT_COLLECTION_AGENCY` |
| `GCCB_COLL_UNPAID_GROUP_BILL` | 8,023,874 | `ID_GROUP`, `ID_BILL`, `IND_TEMP_STOP` |
| `GCCB_COLL_TRANSITION_EVENT` | 301,289 | `ID_GROUP`, `ID_SM_STATE`, `EVENT_TYPE_ID`, `TRIGGER_DATE` = the next step and its date |
| `GCCB_COLL_GROUP_STATUS_HIST` | 17,989,900 | `ID_GROUP`, `HISTORY_DATE`, `ID_SM_STATE`, `DEBT`, `TRANSITION_REASON` |
| `GCCB_COLL_ACTIVITY_HISTORY` / `GCCB_COLL_GROUP_ENTRY_HIST` | 6,940,870 / 31,818,368 | activity runs / bill entry-exit |
| `GCCB_COLL_WORK_ACTIVITY` | 143,312 | `ID_GROUP`, `WORK_TYPE`, `STATUS`, `REQUESTED_DATE` |
| `GCCB_COLL_WORK_SUBACTIVITY` | 143,421 | `ID_CONTRACTED_SERVICE`, `ID_SECTOR_SUPPLY`, `ID_FIELD_ACTIVITY` (the work order), `STATUS`, `PERFORMED_DATE` |
| `OUC_COMMON_ADMIN.GCCB_EVENT_LETTERS` | 46,030 | `ID_LETTER_FORMAT`, `GENERATION_DATE`, `IND_EXPORTED`, `EXPORT_DATE`, `PRINTING_STATUS`, `ID_LOT` |
| `GCCB_COLL_GENERATED_LETTERS` | 349,005 | letters per state and geographic entity |
| State machine (`OUC_ARQ_ADMIN`) | | `GCSM_STATE_DEFINITION` (54), `GCSM_CONTEXT` (3), `GCSM_TRANSITION` (93), `GCSM_ACTIVITY_DEFINITION` (27), `GCSM_CTX_ACTIVITY_STATE` (41), `GCSM_STATES_BY_CONTEXT` (80) |

## Codes
- **State** (`UnpaidHelper`): `ESTIMP1001` initial; `1002` before cut; `1003` cut; `1005` collection agency; `1006` verification cut; `1007` legal management; `1008` removal; `1009` end; `1010` non-cuttable; `1014` power down; `1011`, `1012`, `1013` also appear in code (`1013` = ex-collection-agency). Numeric state ids and labels are in `GCSM_STATE_DEFINITION`.
- **Work type** (`GCCB_COLL_WORK_ACTIVITY_TYPE`, 11 rows): `TWKACT0001` non-pay remove; `0002` non-pay cut-in (used with reconnection); `0003` drop request; `0004` phone tag; `0005` door tag; `0006` dialer; `0007` verify; `1009` power down; `1010` power up.
- **Work activity status:** `ESTACT0001` requested, `0002` cancelled, `0003` performed.
- **Notice:** `ESTAVI0004` overdue.

## Batches, in order
1. **`INCMSCLD15`** (`GccbOverdueNoticeBatchMain`): sets `GCCB_NOTICE.COD_NOTICE_STATUS = ESTAVI0004` when `OVERDUE_DATE` is before the run date minus the grace days. Only invoice notices that are cashable and not already overdue.
2. **`INCMSCLD30`** (`GccbIdentifyBillnotesForCollectionBatchMain`): finds unpaid bills of overdue notices not yet in unpaid status; attaches each to the account's unpaid group (`GCCB_COLL_UNPAID_GROUP_BILL`) or creates a new group. A new group starts at `ESTIMP1001` and gets a transition event with a trigger date.
3. **`INCMSCLD05`** (`GccbExceptionDetectionBatchMain`): groups with a due event that should have an exemption (account lock `CMLOCTY010` / `CMLOCTY011`) and do not.
4. **`INCMSCLD35`**: `EwaGccbApplyTransitionEventsBatchMain` for EWA (`INCMSCLD35_TR`; base `_DR` also present). Moves groups whose `TRIGGER_DATE` is due: state change, history rows, activities of the new state run. A state is active only when parameter `ACTSTATE` says so for the context and state.
5. **`INCMSCLD10`** (`GccbCancelSubWorkActivitiesBatchMain`): tries to cancel final-cut work orders past their maximum date and still requested.
6. **`INCMSCLD20`** (`GccbIdentifyGroupsForContextChangeBatchMain`): restarts groups flagged for a context change.
7. **`INCMSCLD25`** (`EwaGccbIdentifyGroupsForRestartBatchMain`): EWA, identifies groups to restart.
8. **`INCMSCLD01`**, **`02`**: debt selection and base amount for the late payment charge (LPC).
9. **`INCMSCLD40`, `50`, `55`, `60`**: collection agency file steps (clearing, communication records, communications, file reception).
10. **`INCMSLMD01`** (`GccbLmLetterExportBatchMain`): exports pending letters to file (`IND_EXPORTED`).
11. **`INCMSLMD10`** (`GccbLmLetterJasperGenerationBatchMain`): PDFs of the exported letters.

## How the steps happen
- **Reminder letter:** a state activity class (`DelinquencyNotificationActivity`, uses parameter `NPDAYS`); letter type from `ALETTERTYP`. Other activities: `DoorTagActivity` (door-tag work order `TWKACT0005`), `BillMessageActivity` (message on the account), `AlertUnpaidEntryActivity`.
- **Cut order:** a state activity creates `GCCB_COLL_WORK_ACTIVITY` and its sub-activity with a field activity. Order type from parameter `ORDERTYP` per state and context. Before the order, `CutOffValidatorSingleton` and lock `CMLOCTY011` can stop it. `CollectionsFieldActivityCutPerformedModule` updates the activity when the work order is resolved.
- **Reconnection:** paying the debt restarts the group, and reconnection follows. `RECONNWO` = reconnection work type and target state per context; `RECCONCEPT` = the reconnection charge; `ACTAUTOREC` enables automatic reconnection (`AutomaticReconnectionHelper`). `CollectionsFieldActivityReconnectPerformedModule` and `ForceReconnectService` also handle it.

## Parameters that set the days
- `CLGRACEDYS`: days after the due date before a notice becomes overdue and enters unpaid.
- `MINSTAYDYS` (by context and state): minimum days in a state; the next event date = `STATE_ENTRY_DATE` + this value, or the run date if earlier (`RequiredUnpaidEventHelper`).
- `EXPBILLDYS`, `NUMDECLDDI`, `MINAMOUNT`, `MAXAMOUNT` also appear in this area (effect not traced).
- Actual values are in the parameter table, not in the code.

## Not verified
- Labels in `GCSM_STATE_DEFINITION` and the transition rules in `GCSM_TRANSITION`.
- What `EwaOucUnpaidHelper` and the two EWA batches change from the base.
- Which state creates the final cut order (depends on configured activities).
