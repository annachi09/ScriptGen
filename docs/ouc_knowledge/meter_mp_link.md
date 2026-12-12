# OUC knowledge - Meter <-> measuring point link: who writes it, install and uninstall

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot. Closes the gap in `relations_entities_deep.md` / `contract_request_movein_flow.md` ("which class links the meter to the MP at move-in"). Related: `device_management.md`, `work_orders.md`.

**Answer:** the move-in itself does not link a meter. The link is made by the device maintenance code in `oucw-main` (`GcgtMeSetDeviceHelper`, `GcgtReMeasurementPointHelper`), called from the oucw web client's device maintenance screen. The methods that call them in `incms-main` are commented out, and no live caller exists in `ewaouc-main`. **The EWA class that installs a meter at move-in could not be named** (it may be the oucw screen, a configured work-order module, or an external system).

## Tables written
| Table | Rows | Columns | Written by |
|---|---|---|---|
| `OUC_COMMON_ADMIN.GCGT_RE_MEASURING_POINT_DEVICE` | 1,633,781 | `ID_MEASURING_POINT`, `ID_DEVICE`, `INSTALLATION_DATE`, `REMOVAL_DATE` | `GcgtReMeasurementPointHelper.associateMeterToMeasurementPoint(idMP, idMeter, installationDate, usageList)`; also `NewEntitiesHelper` (oucw-main, line 3383) from entity messages |
| `OUCW_ADMIN.GCGT_ME_HIST_EQUIP_POSITION` | 1,633,956 | `ID_DEVICE`, `ID_POSITION`, `LAYOUT_DATE`, `RAISING_DATE` | `GcgtMeSetDeviceHelper.setHistoryTables(device, idPosition, codResponsible)`. `LAYOUT_DATE` = install date, `RAISING_DATE` = removal |

`associateMeterToMeasurementPoint` also: sets `MP.ID_METER` and `MP.INSTAL_DATE`; sets `MP.STATUS` to **`1000STAMPO`**, or **`2000STAMPO`** if the MP is locked; raises `ERR_SAME_DEVICE` if the same device is already open on the MP.

`GcgtMeSetDeviceHelper.setDevice` also creates the `GCGT_WO_EQUIP_POSITION` row (`GcgtWoEquipPositionMaintenance.newEquipPosition`), then sets `GCGT_ME_DEVICE.ID_POSITION` and `COD_STATUS = STATU00007` (installed) and writes `GCGT_ME_DEVICE_HIST`.

## When an install happens (live code, `oucw-main`)
- Operations `GcgtMeSetDevice`, `GcgtMeRemoveDevice`, `GcgtMeLockDevice`, `GcgtMeUnlockDevice` in `GcgtMeManagementEquipmentServlet.services`, all to `GcgtMeSetDeviceService`.
- Trigger: the oucw web client's device maintenance screen (`DevicesMaintenanceController`, store `GcgtMeSetDeviceStore`).
- Sequence in `setDevice`: (1) find or create the MP (`searchCreateMp` / `insertMeasurementPoint`); (2) if the device was on another MP, `disassociateMeterToMeasurementPoint` closes that link; (3) `associateMeterToMeasurementPoint` links meter to MP; (4) for a new device, `setDevice(device, newIdMp, idSupply, idSectorSupply, codResponsible)` creates position, device status and history.
- **Move-in and work orders:** the move-in field order only activates the CS (`servReqFOMoveInResolution`, `getDateReadingDevice`). `GcgtWoUpdateSsEquipmentModule` only closes non-metered equipment (`GCCOM_SS_EQUIPMENT`). The EWA modules `EwaOucMeterInstallMdmModule` and `EwaOucMeterInstallEAMWoModule` only sync to MDM / EAM and write none of these tables.

## What sets `REMOVAL_DATE` / `RAISING_DATE` on uninstall
- **`GCGT_RE_MEASURING_POINT_DEVICE.REMOVAL_DATE`:** `GcgtReMeasurementPointHelper.disassociateMeterToMeasurementPoint(idMP, idMeter, removalDate)` finds the open row (`findByIdmpDeviceAndRemovalDate`) and sets the date; it also clears `MP.ID_METER`. `disassociateOccMeterToMeasurementPoint` does the same for an occasional meter. `updateMeasuringPointDeviceEnd(idMP, removalDate)` also sets it.
- **`GCGT_ME_HIST_EQUIP_POSITION.RAISING_DATE`:** `GcgtMeSetDeviceHelper.removeDevice(idDevice, codRaisingMotive, codResponsible, idFieldActivity)` sets it to the removal date, clears `GCGT_ME_DEVICE.ID_POSITION` and `ID_METER_EQUIP`, sets status **`STATU00024` (removed)** or **`STATU00050` (delivered to customer)** if customer-owned, and updates the warehouse (`ID_CENTER`).

## Useful read-only checks (for ScriptGen, not built)
- Open link = `REMOVAL_DATE IS NULL` in `GCGT_RE_MEASURING_POINT_DEVICE`; an MP should have at most one open row (`ERR_SAME_DEVICE`).
- `MP.ID_METER` should match the open link's `ID_DEVICE`.

## Not verified
- Which EWA class or workflow step calls `GcgtMeSetDevice` for a move-in or a work order.
- Whether `ewaouc-main` and `oucw-main` share runtime classes (separate product lines in the checkout).
