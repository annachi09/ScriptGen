# OUC knowledge - Readings and Metering

Source: CencoClaw (Minsait AI, project "ouc", "Ask the code"), asked 2026-12-10 by RJ's session.
It answers from the OUC code repo (`ewaouc/SW`, `docs/data-model`). Treat as code-derived: **not yet checked against the live DB**
unless a line says "verified". Each entry says which question it came from.

## Reading status (Q1, 2026-12-10)
- Stored in `OUC_COMMON_ADMIN.GCGT_RE_READING.READ_STATUS` (varchar(10)); PK `ID_READING`.
- FK to `OUC_COMMON_ADMIN.GCGT_RE_READ_STATUS.COD_DEVELOP` (code descriptions live there; labels below are from Java constant names).
- Codes come from `GcgtReStateMachineMeasurements.java` (`isf/domain/gctm/re/`).

| Code | Java constant | Meaning |
|---|---|---|
| 0500STSRED | READING_PENDING_READ_STATUS | generated, waiting for the value |
| 0600STSRED | READING_PENDING_BACK_UP | pending backup |
| 1000STSRED | READING_AVAILABLE_STATUS | available for usage calculation and billing |
| 1500STSRED | READING_PENDING_CURVE | pending curve |
| 3000STSRED | READING_PROCESSING_STATUS | processing |
| 4000STSRED | READING_CALCULATED_USAGE_STATUS | usage calculated |
| 5000STSRED | READING_ANOMALOUS_USAGE_STATUS | anomalous usage |
| 6000STSRED | READING_SENT_TO_BILL_STATUS | sent to billing |
| 7000STSRED | READING_BILLED_STATUS | billed |
| 8000STSRED | READING_TERMINATED | terminated |
| 9000STSRED | READING_PENDING_VERIFICATION | **pending validation** |

Only 0500, 1000, 5000, 7000, 9000 transitions were confirmed in code by the agent; the others are declared, not traced.

### Flow (as traced)
1. Created at 0500STSRED.
2. MDM value arrives: `GcgtReReadingHelper.procesReadingFromMDM` -> 9000STSRED once the value exists.
   For a cycle reading (type `TIPTL00003`) the status changes only when no reading of the same NISS (sector supply) + billing period
   still lacks a value; then all that NISS's readings go to 9000STSRED. `updateFinalReadings` does the same when the last one arrives.
3. Pending validation (9000) -> 1000 in `GcgtReReadingHelper.updateReadingByItineraryCorrectness`, triggered by `confirmItineraryCorrectness`
   (route status RUSTA00016 -> RUSTA00005 closed):
   - reading has a value -> 1000
   - no value + no-read code -> 1000; by no-read code group: Estimate = `IND_ESTIMATE`=1; Zero consumption = `VALUE`=`PREV_VALUE`, `READING_USAGE`=0;
     Self-read or MDM = `IND_ESTIMATE`=1
   - no value, no code -> 1000 with `IND_ESTIMATE`=1
   - direct connection reading (`TIPTL00005`) -> 1000
   - in every case `IND_USAGE_TO_CAL` = 1
4. Billing later sets 7000STSRED.
- Route status RUSTA00016 has two names in code: "pending validation" (GcgtReReadingHelper, ChangeStatusRouteToPendValidationService) and
  "To reassign" (GcgtReStateMachineMeasurements, web client `ROUTE_IN_TO_REASSIGN_STAUTS`). Check `GCGT_RE_ROUTE_STATUS` for the real description.
- Web screens that touch 9000: `ManualReadingValidationFormController.js`, `RouteDetailReadingFormController.js` (manual correction can set a reading back to 9000; path not traced).

### Check in data
```sql
SELECT READ_STATUS, COUNT(*) FROM OUC_COMMON_ADMIN.GCGT_RE_READING GROUP BY READ_STATUS;
```
Readings in 9000STSRED whose route (`GCGT_RE_ROUTE.STATUS`) is still RUSTA00016 are waiting for route confirmation.

### Reading types seen
`TIPTL00003` = cycle reading; `TIPTL00005` = direct connection reading.

## Reading anomalies / validation rules (Q2, 2026-12-10)
- Detected in `GcgtReReadingExceptionsHelper.validateAnomalyReadings` (`isf/domain/gctm/re/anom/`). EWA does not override it; no EWA validators for these codes.
- A detected anomaly is inserted into `OUC_COMMON_ADMIN.GCGT_RE_ANOMALY`: `ID_ANOMALY` (PK), `ID_ANOMALOUS`, `ID_ANOMALY_PARAM`, `ID_READING`, `USAGE_TYPE`, `COD_ANOMALY_VALUE`.
- `GCGT_RE_ANOMALY_PARAM` switches an anomaly on per NISS; `GCGT_RE_ANOMALOUS` holds the case (`STATUS`, `MOTIVE`, `COD_GROUP`).
- Anomaly code `xxxxANMCOD` comes from `GcgtReAnomalyMaster.getAnomalyCode()`; master table `GCGT_RE_ANOMALY_MASTER` (columns not confirmed).

| Code | Validator class | Triggers when |
|---|---|---|
| 1800ANMCOD | GcgtReActiveMeterZeroUsageValidator | MP status `1000STAMPO` (active) and usage = 0 (skipped if contracted service pending to drop) |
| 1900ANMCOD | GcgtReDialDecimalQuantityValidator | value has more decimals than the meter's decimal dials |
| 2100ANMCOD | GcgtReHighLowReadUsageValidator | usage <= lower limit or >= upper limit |
| 2200ANMCOD | GcgtReInactiveMeterNonZeroUsageValidator | MP status not 1000STAMPO and usage <> 0 |
| 2300ANMCOD | GcgtReIncorrectReadDateValidator | reading date before previous date, or in the future |
| 2500ANMCOD | GcgtReLockedMeterNonZeroUsageValidator | MP status `2000STAMPO` (locked) and usage <> 0 |
| 2600ANMCOD | GcgtReMeterReadDialQuantityValidator | integer part of the value exceeds the meter's number of dials |
| 2700ANMCOD | GcgtReReadPeriodTooLongValidator | days since previous reading above the maximum |
| 2800ANMCOD | GcgtReReadPeriodTooShortValidator | days since previous reading below the minimum (cycle readings only) |
| 3200ANMCOD | GcgtReNumberOfEqualReadingsValidator | same value in the last N readings (skipped if pending to drop) |
| 3300ANMCOD | GcgtReLowerReadingValidator | current value < previous value (plain compare, no rollover handling, no threshold) |
| 0000ANMCOD | GcgtReGenericNoReadCodeValidator | no-read code maps to an anomaly master via query `GET_READ_CODE_ANOMALY` and the pair is not excluded in `GcgtReNoReadCodeNotAnMa` |
| 9003ANMCOD | GcgtReGenAnomalyWithoutReProvided | via a reading-unit (`ID_RU`) parameter lookup (not fully traced) |

- `2400ANMCOD` (invalid date): validator class exists but its dispatch is commented out -> not applied.
- `2100` high/low: usage vs `DAILY_AVG_USAGE / multiplier x days`; flagged if usage or expected usage is above the threshold, or usage negative.
  `COD_ANOMALY_VALUE` = `LOWUSAGEPERCENTREAD` or `HIGHUSAGPERCENTREAD`. Non-totalized readings only. On rollover (negative usage) it recomputes with the meter max value, or skips if the reading has no `ID_DEVICE`.
  A high-usage hit becomes an automatic work order only if usage >= 3 x expected (`checkReAnomalyValue`).
- `2300`, `2700`, `2800` are skipped when the previous date is the sentinel `2999-12-31` (= no previous reading).
- Validation runs only if the reading is not direct connection (`TIPTL00005`) AND (no no-read code OR no-read code in group `3000NORGRP` OR value > 0).
- Thresholds: which anomalies apply = query `BI_GET_READING_EXCEPTION` over `GCGT_RE_ANOMALY_PARAM` (company, segment, sector, service rate type, NISS, billing period).
  Numeric limits = `getAnomalyParamValue` (query `BI_GET_ANOMALY_VALUE_DESC_BY_PARAM`) as `COD_ANOMALY_VALUE`: `HIGHUSAGPERCENTREAD`, `LOWUSAGEPERCENTREAD`, `USAGETHRESHOLDREAD`, `MAXNUMDAYBETWEENREAD`, `MINNUMDAYBETWEENREAD`, `MAXEQREAD`;
  values live in `GCGT_RE_ANOMALY_VALUE` tables (not read). Hard-coded in Java: `1000STAMPO`, `2000STAMPO`, the 2999-12-31 sentinel, the factor 3.
  Dial counts from `GcgtMeUsageTypeMeter` (apparently `OUCW_ADMIN.GCGT_ME_USAGE_TYPE_METER`).
- Anomaly level `3000ANMLEV` (USAGE_STOP) on a `GCGT_RE_ANOMALY_PARAM` row makes MDM reading processing throw an error.
- NOT verified by the agent: the paths it read call detection with `booSave=false` (checkReads, online validation, GcgtReCorrectMeterReadsHelper); the path that persists rows into `GCGT_RE_ANOMALY` was not located;
  where a reading is set to `5000STSRED` was not located (constant declared in GccomUsageCalculationService, GcgtReCorrectMeterReadsHelper, GcgtReValidateHierarchyHelper; the last assigns it at line 78).

## Reading unit, route, cycle (Q3, 2026-12-10)
Labels are from Java constant names; the `*_STATUS` lookup rows were NOT read by the agent.

- **Reading unit (RU)** = organisational unit that owns routes and readers (inferred: contractor / reading office). `OUC_COMMON_ADMIN.GCGT_RE_READING_UNIT`, PK `ID_RU`, cols `RU_CODE`, `RU_TYPE`, `ID_AREA`, `CONTRACT_NAME`, reader/HHT counts.
  Referenced by `GCGT_RE_ROUTE.ID_RU`, `GCGT_RE_ROUTE_SET.ID_RU`, `GCGT_RE_READER.ID_RU`, `GCGT_RE_HHT.ID_RU`.
- **Route master** `OUC_COMMON_ADMIN.GCGT_RE_ROUTE_MASTER` (`ID_ROUTE_MASTER`) = standing definition; measurement points attach via `GCGT_RE_MEASUREMENT_POINT.ID_ROUTE_MASTER` + `READ_SEQUENCE`.
- **Route (itinerary)** `OUC_COMMON_ADMIN.GCGT_RE_ROUTE`, PK `ID_ROUTE`: `ID_ROUTE_MASTER`, `ID_CYCLE`, `ID_RU`, `ID_READER`, `ID_HHT`, `STATUS` (RUSTA...), `PLANNED_READ_DATE`, `READING_DATE`, `DUE_DATE`, visited/total MP counters. = the per-cycle instance of a route master.
- **Cycle** `OUC_ADMIN.GCGT_RE_CYCLE`, PK `ID_CYCLE`: `ID_PERIODITY_CYCLE`, `INIT_DATE`, `END_DATE`, `STATUS`, `CYCLE_TYPE`, `ID_ROUTE_SET`, `ID_BILLING_PERIOD`, `ID_ACCOUNTING_CYCLE`. A route set (`GCGT_RE_ROUTE_SET`) groups routes under a cycle and belongs to an RU.
- **Links to NISS / billing period:** `GCGT_RE_MEASUREMENT_POINT.ID_SECTOR_SUPPLY`; `GCGT_RE_READING` carries `ID_ROUTE`, `ID_MEASURING_POINT`, `ID_SECTOR_SUPPLY`, `ID_BILLING_PERIOD`, `ID_ACCOUNTING_CYCLE`.
  **NISS = business code of the sector supply** = `OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY.NISS` (varchar(20)); `ID_SECTOR_SUPPLY` is only the internal numeric PK (CORRECTED by the agent in Q4; code comments say "NISS" where they pass ID_SECTOR_SUPPLY). A NISS can have several readings per billing period; code validates them together (`findByIdssAndIdbillingperiodAndNotIdreading`).

### Route status `GCGT_RE_ROUTE.STATUS`
| Code | Name in code | How reached |
|---|---|---|
| RUSTA00001 | Scheduled | `GcgtReScheduleHelper` |
| RUSTA00009 | In generation | `toInGeneration` <- `fromScheduledToGenerated` by batch `INCMSRED01` |
| RUSTA00010 | In generation BOS | `toInGenerationBOS` (BOS enabled) |
| RUSTA00003 | Generated | end of generation (setter not traced) |
| RUSTA00002 | Being read | `fromGeneratedToBeingRead` on action `RoutePrint` / `RouteDownLoad` (`GcgtReRouteStatusService`), only from RUSTA00003; also sets cycle to `ESTCI00004` |
| RUSTA00015 | Downloaded | `GcgtReExternalUnloadData.changeRouteStatusToDownloaded` |
| RUSTA00007 | Partially read | readings loaded but some pending (`GcgtReModifyRoute`, `updateRoute` for MDM) |
| RUSTA00016 | "Pending validation" in Java; "A Reasignar" in the web UI | all readings of the route in (`GcgtReModifyRoute`, `GcgtReExternalUnloadData`, `GcgtReReadingHelper.updateRoute`); can be forced by `ChangeStatusRouteToPendValidationService` |
| RUSTA00017 | Reassigned | `GcgtReAssignReaderHhtToRouteHelper` when reader/HHT reassigned |
| RUSTA00018 | Pending iBOS or batch validation | constants only (setter not traced) |
| RUSTA00005 | Closed (finished) | see below |

How a route reaches RUSTA00005 (closed):
- `confirmItineraryCorrectness` closes a route in RUSTA00016 and its 9000STSRED readings go to 1000STSRED (web action that calls it not found).
- Automatic estimation: batch **INCMSRED01** (`GcgtReGenerationReadingBatchHelper`) closes routes whose status is in group `RUGRP00006` (route without HHT) or `RUGRP00007` (with HHT) via `GCGT_RE_ROUTE_STA_GRP_REL`; only when parameter `indAutomaticEstimation` is on.
  Pending readings (0500, 9000, 0600) then go to 1000STSRED, estimated or zero-consumption by no-read code.
- Direct close: same batch closes a route if all readings are self-reads, or all non-metered while the read-non-metered parameter is off.
- Closing the last route of a cycle moves the cycle on (`fromReceivedToClosed(..., isLastRoute)`).

### Cycle status `GCGT_RE_CYCLE.STATUS`
`ESTCI00001` Defined, `ESTCI00002` Scheduled, `ESTCI00003` Generated, `ESTCI00004` Being read, **`ESTCT00005`** Received (declared with ESTCT, not ESTCI - check the DB), `ESTCI00006` Closed.

### Reading type `GCGT_RE_READING.READING_TYPE` (FK `GCGT_RE_READING_TYPE.COD_DEVELOP`)
`TIPTL00001` Installation, `TIPTL00002` Removal, `TIPTL00003` Cycle, `TIPTL00004` Control, `TIPTL00005` Direct connection (non-metered), `TIPTL00006` Out of cycle, `TIPTL00010` Disconnection, `TIPTL00011` Reconnection.
Type groups: `TIGTL00001` billable, `TIGTL00002` control. Only cycle readings (TIPTL00003) take part in the "all readings of the NISS + billing period" check that sets 9000STSRED.

### Not verified (agent)
Descriptions in the lookup tables; setters of RUSTA00003 / RUSTA00018; route status changes by `EwaGcgtReExternalUnloadData` and Route App batch **INCMSRED60**; batch schedules (not in the repo).

### Batches seen so far
`INCMSRED01` (route generation + automatic estimation/close), `INCMSRED60` (Route App route status changes).

## Measurement points, meters, readers, no-read codes (Q4, 2026-12-10)
- **MP** = the point where a sector supply is read. **Device** `OUCW_ADMIN.GCGT_ME_DEVICE` (PK `ID_DEVICE`; `SERIAL_NUM`, `COD_STATUS`, `ID_MODEL`, `BAR_CODE`, `IND_PREPAYMENT`) = physical device; `OUC_COMMON_ADMIN.GCGT_ME_METER` (PK/FK `ID_DEVICE`; `NUM_WHEELS`, `PHASE`, voltage/intensity codes) = meter data. **Reader** = person reading a route; **HHT** = handheld terminal assigned to a route.
- `OUC_COMMON_ADMIN.GCGT_RE_MEASUREMENT_POINT`, PK `ID_MEASURING_POINT`: `ID_SECTOR_SUPPLY` (NISS link), `ID_METER` (FK `GCGT_ME_DEVICE.ID_DEVICE`), `STATUS` (FK `GCGT_RE_MEASURE_POINT_STATUS`), `ID_ROUTE_MASTER`, `READ_SEQUENCE`, `MP_TYPE`, `ID_MP_NATURE`, `ID_MAIN_MP`, `ID_MP_CENTRALIZATION`.
- `OUC_COMMON_ADMIN.GCGT_RE_MEASURING_POINT_DEVICE` (`ID_MEASURING_POINT`, `ID_DEVICE`) - known only from FKs. History of MP/meter pairings: `GCGT_RE_MEASUREMENT_POINT_HIST` (has `ID_METER`).
- `OUCW_ADMIN.GCGT_ME_USAGE_TYPE_METER`: by `ID_DEVICE` + `COD_USAGE_TYPE`; `ID_LAST_READING`, number of dials/decimals, multiplier.
- `OUC_COMMON_ADMIN.GCGT_RE_READER`: PK `ID_READER`; `READER_CODE`, `NAME`, `READER_STATUS`, `ID_RU`, `ID_EMPLOYEE`, `LOGIN`. `OUC_ADMIN.GCGT_RE_HHT`: PK `ID_HHT`, FK `ID_RU`. `GCGT_RE_ROUTE.ID_HHT` / `ID_READER` assign them. Class `GcgtReHhtManagementService`.
- Each reading carries `ID_MEASURING_POINT`, `ID_DEVICE`, `ID_SECTOR_SUPPLY`.

### MP status `GCGT_RE_MEASUREMENT_POINT.STATUS` (labels from Java constants)
`1000STAMPO` Active, `2000STAMPO` Locked, `3000STAMPO` Removed, `0000STAMPO` Non-existent.
Anomaly 2200 = not active and usage <> 0; 2500 = locked and usage <> 0; 1800 = active and usage = 0.

### No-read codes `GCGT_RE_READING.NO_READ_CODE` (FK `GCGT_RE_NO_READ_CODE.COD_DEVELOP`)
`0000NRDCOD` Not visited, `0431` Direct connection, `0432` Telemetered, `0433` set by work-order field-activity app resolution, `0437` Estimated by MDM, `0438` MDM reading value missing,
`0443` MDM invalid MP, `0444` MDM invalid device, `0445` MDM device and MP incoherent, `0446` MDM reading already updated, `0447` MDM invalid date, `0449` MDM incompatible usage type, `0452` MDM missing readings, `0500NRDCOD` Self-reader (all suffix `NRDCOD`).
Groups (NORGRP): `1000NORGRP` no reading - estimate; `2000NORGRP` no reading - wait for self-read; `3000NORGRP` real reading with a code - processed (only this group, blank code, or value>0 lets anomaly validation run);
`4000NORGRP` zero consumption (VALUE=PREV_VALUE, READING_USAGE=0); `5000NORGRP` MDM; `7000NORGRP` obsolete-meter incident (UsageCalculationHelper).
Mapping code->group = Java class `GcgtReNoReadCodeGrp` (table not confirmed). `GcgtReNoReadCodeNotAnMa` excludes specific anomalies per no-read code.

### Meter change flow (what was confirmed)
- Install / removal create readings `TIPTL00001` / `TIPTL00002`; `GcgtReReadingHelper` treats them specially.
- Work-order side: EWA module `EwaOucMeterUninstallMdmModule` handles activity types `ACTTYP0004` (meter uninstall) and `ACTTYP0017` (uninstall with control); finds the MP (from the field activity or `GCGT_RE_MEASUREMENT_POINT_HIST`); if MP nature is tele-controlled / tele-metered it generates the MDM communication.
- `GcgtMeSwappedMetersHelper.swapMeters` swaps two meters between two MPs (records in `GCGT_ME_SWAPPED_METERS`): cancels anomalies, bills and net-metering credits, changes readings, re-emits billing, updates `ID_METER` on both MPs - a correction for wrongly assigned meters, not a normal replacement.
- Generic install handler that creates the installation reading was not found (handlers by name are in `oucw-main`, the parallel product line).

## External reading load / unload, HHT, Route App, MDM (Q5, 2026-12-10)
OUC side only; the Route App and iBOS web services are not in the repo; **batch schedules are not in the repo**. Message texts are in resource bundles not in the checkout.

### Unload (generating route files)
| Batch / class | What it does | Files / tables | Status effect |
|---|---|---|---|
| `INCMSRED01` `GcgtReReadingsGenerationBatchMain` (2nd param 0 = routes, 1 = cycles; process `INCMSRED01_R` / `_C`) | generates readings per route/cycle | params `READLOCKED`, `READNONMET` (1-3), BOS enabled | route RUSTA00001 -> 00009 (00010 if BOS); readings start 0500STSRED (or 1000 in some cases); routes with only self-reads / non-metered close directly |
| `INCMSRED10` `GccomItemsToBosGenerationBatchMain` | items to send to the handheld (BOS) app | `GCCOM_ITEMS_TO_BOS` | none seen |
| `INCMSRED20` `GcgtReConfigDBGenerationForBOSBatchMain` | config DB for BOS | params `PATH_SOURCE_CONF_DB`, `FILE_PATH_CONF`, `FTP_PATH_CONF` | none |
| `INCMSRED30` `GcgtReBusinessDBGenerationForBOSBatchMain` (helper `GcgtReBOSDataGenerationHelper`) | one SQLite file per route, copied to route + FTP paths | `PATH_SOURCE_BUSINESS_DB`, `FILE_PATH_ROUTE`, `PATH_BACKUP_DB`, `FTP_PATH_ROUTE` | route RUSTA00009 -> **RUSTA00003 (Generated setter found)** |
| iBOS web-service `GcgtReExternalLoadData` (`login`, `getPendingRoute`, `getPendingRouteZip`, `getRoutes`, `getVersion`) | serves route packages + app versions | `FILE_PATH_UNLOAD_DATA`, `FILE_PATH_VERSION` | none itself; `RoutePrint` / `RouteDownLoad` (`GcgtReRouteStatusService`): RUSTA00003 -> 00002, cycle -> ESTCI00004 |

### Load (readings coming back)
| Id / class | What it does | Tables / status effect |
|---|---|---|
| `INCMSRED60` `EwaGcgtReRouteAppProcessBatchMain` (log type `RE000660`) | processes JSON from the external Route App: picks rows with `IND_PROCESS` null from `OUC_COMMON_ADMIN.EWA_GCGT_RE_ROUTE_INTERFACE` (`ID_ROUTE`, `ID_READER`, `UNLOAD_DATA`, `IND_PROCESS`, `PROCESS_DATE`, `IND_PROCESS_ERROR`, `AUX_DATA`, `FILE_NAME`), calls `GcgtReExternalUnloadData.unloadRoute`, `processFindings`, `ReReadingSourceHelper.processAllReadings` | route already RUSTA00005 is skipped; success: `IND_PROCESS` set, `AUX_DATA` cleared; failure: `IND_PROCESS_ERROR=1`, error text in `AUX_DATA` |
| `GcgtReExternalUnloadData.unloadRoute` / `processRoute` | applies route data | accepted route statuses RUSTA00002, 00007, 00015, 00018 (others -> error -6); full upload sets route RUSTA00016; pending 0500 non-self-read non-telemetered readings -> 9000STSRED, also 0600 telemetered; partial upload only regenerates the business DB |
| `changeStatusRoute` / `returnRoute` | app returns a route unprocessed | RUSTA00002 -> 00003 (else error -4) |
| `EWAPRED01` `EwaGcgtCheckMDMReadingsBatchMain` (log `LOGTPRE01`: 1 ok, 2 ko, 3 task-list error, 4 failed to save) | MDM reading-quality check for routes near cycle end; inserts into `GCGT_RE_MDM_READING_QUALITY`, sets `GCGT_RE_ROUTE.QUALITY_CHECK=1`; skips contracted services ESTSC00004 / 00005 | params `MDMGETREAD` (days before cycle end, per cycle type + RU), `READINGMDM`; no route/reading status change |
| `MDMGetReadingHelper` / `MDMGetReadingService.getMDMReading` | receives MDM readings -> `procesReadingFromMDM` | cycle reading with value 0500 -> 9000STSRED; route -> RUSTA00007 or 00016 |
| `INCMSRED40` `GcgtReReadingsAMRBatchMain`; `INCMSRED45` `GcgtReRequestCurveReadingsMDMBatchMain` ("Send Curve Readings Request MDM") | AMR reading generation; MDM curve requests | not traced |
| `routeSheetImportFile` (`RouteSheetImportFileService`, helper `RouteSheetImportFileHelper`) | manual file import into a route sheet | uses 0500STSRED and 1000STSRED; errors `RE200053`..`RE200065` |
| web actions `manageReads`, `correctMeterReads` in `GcgtReReadingServlet.services` | reading maintenance / manual validation | |
| **`routesFinalizationByIds`** (`GcgtReRoutesFinalizationByIdsService`) | calls `confirmItineraryCorrectness` then `verifyCloseCycle` | **= the web action that moves RUSTA00016 -> 00005 and its 9000STSRED readings -> 1000STSRED** (answers the open point of Q3) |

### Error codes
- `GcgtReExternalUnloadData`: -1 mapper, -2 JSON, -3 status, -4 old status, -5 login, -6 route status, -7 terminal (TPL) not matching the route's HHT, -8..-11 reading / value / data / date, -12..-14 anomalous and anomaly, -15 self-read, -16 route, -17 findings, -18 photo, -19 itinerary minimum coverage, -20 not the latest app version.
- `INCMSRED60`: -2 invalid JSON structure.
- MDM response errors: category 1 or 3 -> `RE200037`; 4, 5, 7 -> `RE200038`; 2 -> `RE200039`; `RE200040`..`RE200048` = invalid MP / device / date / usage type, mapped to no-read codes 0443..0449.
- Caveat: `EwaGcgtReExternalUnloadData` is a full EWA copy that sets readings to 1000STSRED instead of 9000STSRED; found used only to list routes (`getRouteToProcess`); INCMSRED60 runs the base `isf.domain.gctm.re.GcgtReExternalUnloadData`.
