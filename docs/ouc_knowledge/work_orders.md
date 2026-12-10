# OUC knowledge - Work orders / field activities (gctm/wo)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. The DB labels of the status and type codes were not checked.

## What it is

- A field activity is a **work order (WO)**: a field task such as an installation, disconnection or meter job. It is generated from a service request, a work request or a work-flow action, then scheduled, assigned, executed, and resolved or cancelled. Stored in `GCGT_WO_FIELD_ACTIVITY`.
- **Schema:** the WO tables are in **`OUCW_ADMIN`**, not `OUC_ADMIN`. The exception is `GCGT_WO_CONNECTION_PREMISE`, in `OUC_COMMON_ADMIN`. Confirmed in `oucewa-PRE/data.js`.
- The base code is `incms-main`, with no EWA shadow of the WO core classes. EWA adds modules around the WO.

## Tables (`OUCW_ADMIN`)

| Table | Rows | Notes |
|---|---|---|
| `GCGT_WO_FIELD_ACTIVITY` | 1,472,862 | PK `ID_FIELD_ACTIVITY`. `COD_TIPOLOGY`, `COD_STATUS_DEVELOP`, `ID_WORK_GROUP`, `ID_PERSONNEL`, `ID_CENTER`, `ID_SECTOR_SUPPLY`, `ID_SUPPLY`, `ID_PAYMENT_FORM`, `ID_CONTRACTED_SERVICE`, `GENERATION_DATE`, `SCHEDULING_DATE`, `REQUEST_EXECUTION_DATE`, `MAXIM_EXECUTION_DATE`, `EXECUTION_BEGIN_DATE`, `RESOLUTION_DATE`, `IND_EXTERNAL`, `EXTERNAL_ID`, `COD_EXT_SYSTEM`, `IND_TO_BILL`, `IND_BILLED` |
| `GCGT_WO_ACTIVITY_STATUS` | 16 | status catalog |
| `GCGT_WO_ACTIVITY_STATUS_HISTOR` | 11,355,079 | status history |
| `GCGT_WO_TIPOLOGY` | 291 | work order type (typology) catalog |
| `GCGT_WO_TIPOLOGY_GROUP` | 28 | typology groups |
| `GCGT_WO_VISITS` | 1,289,090 | visits |
| `GCGT_WO_APPOINTMENT` | 24,758 | appointments |
| `GCGT_WO_TIME_SLOT` | 23,320 | time slots |
| `GCGT_WO_WORK_GROUP` | 449 | work groups |
| `GCGT_WO_PERSONNEL` | 699 | technicians |
| `GCGT_WO_TECHNICAL_CENTER` | 213 | technical centers |
| `GCGT_WO_FA_INTERRUPTION` | 243,445 | interruptions |
| `GCGT_WO_FA_CANCEL_MOTIVE` | 23 | cancel reasons |
| `GCGT_WO_FIELDACTIVITY_APPROVE` | 435,466 | orders pending approval |
| `GCGT_WO_DISPATCHING` | 0 | dispatching is empty in the snapshot |

## Type codes
- The type is `COD_TIPOLOGY`, a row in `GCGT_WO_TIPOLOGY`. The base code uses `WOTYPE0001` (small works), `WOTYPE0002`, `WOTYPE0003` (revise new premise), `WOTYPE0010`, `WOTYPE0021`, `WOTYPE0176`, `WOTYPE0177`, `WOTYPE0200` (all from `GcgtNsConstants`).
- The full list and labels are in the table, not in code.

## Status codes (`GcgtWoFieldActivitiesConstants`, column `COD_STATUS_DEVELOP`)

| Code | Meaning |
|---|---|
| `ACTSTA0001` | generated |
| `ACTSTA0003` | cancelled |
| `ACTSTA0004` | scheduled |
| `ACTSTA0005` | pending rescheduling |
| `ACTSTA0007` | assigned to technician |
| `ACTSTA0009` | in TPO (not looked up further) |
| `ACTSTA0010` | sent |
| `ACTSTA0011` | in execution |
| `ACTSTA0013` | impossible |
| `ACTSTA0014` | resolved |
| `ACTSTA0015` | impossible proposal |
| `ACTSTA0022` | redirected |
| `ACTSTA0023` | interrupted |
| `ACTSTA0024` | on field |
| `ACTSTA0025` | on external system |
| `ACTSTA0026` | approve pending (the same code is also the "partial resolved" constant) |

## Scheduling and dispatch
1. **Creation:** `fieldActivityCreate` (`GcgtFieldActivityCreateService`). In the base code it starts at `ACTSTA0001`. Other paths also create WOs: bulk generation from new supply (`GcgtNsGenerateMassiveWoService`) and the work-flow action `wfGenerateFieldActivity`.
2. **Slot search:** `searchSlots` (`GcgtWoSlotSearchService`) reads `GCGT_WO_TIME_SLOT` and `GCGT_WO_APPOINTMENT`.
3. **Assignment:** `GcgtWoFieldActivityAssignment.assignActivity` sets `ID_WORK_GROUP` and `ID_PERSONNEL`. Next status is `ACTSTA0007`, or `ACTSTA0010` (sent) if parameter `AUTOSEND` has `VALUE1 = 1` (`GccomParameterCache`; the actual value lives in the parameter table).
4. **De-assignment:** `deassignActivity` returns the order to `ACTSTA0004` and clears work group and technician.
5. **Resolve or cancel:** `resolveFieldActivity` (`GcgtWoResolveFieldActivityService`) -> `ACTSTA0014`; `cancelFieldActivity` (`GcgtWoCancelFieldActivityService`) -> `ACTSTA0003`.
6. **Billing:** `fieldActivityBilling` handles WO billing (`IND_TO_BILL` / `IND_BILLED`).
7. **Technical centers:** `technicalCenterMaintenance` (`GcgtWoTechnicalCenterService`).

## EWA additions (`ewaouc/domain/gctm/wo/` and `ewaouc/domain/responder/wo/`)
- MDM and EAM meter modules: `EwaOucMeterInstallMdmModule`, `EwaOucMeterInstallByReconnectMdmModule`, `EwaOucMeterInstallSyncMdmModule`, `EwaOucMeterUninstallMdmModule`, `EwaOucMeterInstallEAMWoModule`.
- Other: `EwaOucCancelFraudUsageWOModule`, `EwaOucFixSupplyReadings`.
- Responder modules (`responder/wo/`) for new supply, existing supply, disconnection, reconnection, meter installation, removal and replacement, and contract termination.
- These are work-flow modules attached through typology configuration in the database. Which typologies use them was not verified.

## Web actions
- `/newFieldActivity` (`NewFieldActivityController`): `getUpmbywf`, `getWoTipologyFeatures`, `fieldActivityCreate`, `gcgtWoObtainSs`, `getWoTipologyAttributesNew`, `gcgtWoGetDocumentsByEntity`.
- `/categoriesMaterials`: `getWoRebateType`, `getWoRebateMatData`.
- No Spring controller in the web client was found for resolve, cancel, slot search or assignment. A JS store calls `searchSlots` (URL not checked); these may be reached from other screens, such as the irregularities `SearchSlotsGridStore.js`.

## Not verified
- DB labels for status and typology codes, the value of `AUTOSEND`, and the typology configuration that selects the EWA modules.
