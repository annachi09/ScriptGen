# OUC knowledge - Device management: meters and measuring equipment (gctm/me)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. Labels of the 50 status codes and 5 device types were not checked.

## What it is

- A device (meter or measuring equipment) is a row in `OUCW_ADMIN.GCGT_ME_DEVICE`: status in `COD_STATUS`, location in `ID_POSITION`. Same `OUCW_ADMIN` schema as the work orders.
- There is no EWA override of `gctm/me`. EWA only adds work-order modules that sync installs and removals to MDM (meter data system) and EAM (asset system).

## Tables

| Table | Rows | Notes |
|---|---|---|
| `OUCW_ADMIN.GCGT_ME_DEVICE` | 1,666,544 | PK `ID_DEVICE`. `SERIAL_NUM`, `BAR_CODE`, `ID_MODEL`, `COD_STATUS`, `COD_PROPERTY_TYPE`, `ID_POSITION`, `ID_CENTER` (warehouse), `ID_OWNER`, `LAST_VERIFICATION_DATE`, `IND_PREPAYMENT`, `WARRANTY_DATE` |
| `GCGT_ME_DEVICE_HIST` | 5,640,875 | device history |
| `GCGT_ME_DEVICE_ATTRIBUTE` | 8,230,384 | attributes |
| `GCGT_ME_DEVICE_MODEL` | 866 | models |
| `GCGT_ME_DEVICE_MARK` | 48 | makes |
| `GCGT_ME_DEVICE_TYPE` | 5 | device types |
| `GCGT_ME_STATUS` | 50 | status catalog |
| `GCGT_ME_LOT` | 207,097 | lots |
| `GCGT_ME_LOT_DEVICE` | 2,513,460 | devices in a lot |
| `GCGT_ME_CENTER` | 539 | warehouses / centers |
| `GCGT_ME_MASTER_DEVICE_SECTOR` | 3 | master device by sector |
| `GCGT_ME_MASTER_DEVICE_TYPE` | 1 | master device type |
| `OUC_COMMON_ADMIN.GCGT_ME_METER` | 0 | not used in the snapshot |

(All except the last are in `OUCW_ADMIN`.)

## Status codes (`GCGT_ME_STATUS`; the ones used in code)
- `STATU00006` available (also "pending placement"); `STATU00007` set (installed); `STATU00024` removed; `STATU00050` delivered to customer (used on removal when `COD_PROPERTY_TYPE` is customer-owned).
- `STATU00025` new device; `STATU00026` return; `STATU00029` booking; `STATU00001` lot registered; `STATU00034` to `STATU00041` are the material and lot statuses.
- Device types are rows in `GCGT_ME_DEVICE_TYPE` (5); no device type codes are in code.

## Install, uninstall and replace flow
1. **Install:** `GcgtMeSetDeviceHelper.setDevice` creates an equipment position for the measuring point (MP), supply and sector supply, sets `ID_POSITION` and `COD_STATUS = STATU00007` on the device, and writes `GCGT_ME_DEVICE_HIST`.
2. **Uninstall:** `removeDevice` clears `ID_POSITION` and `ID_METER_EQUIP`, sets `STATU00024` (or `STATU00050` if customer-owned) and returns the device to a warehouse (`ID_CENTER`).
3. **Trigger:** both are driven by work-order resolution (see `work_orders.md`). Base callers: `GcgtWoUpdateSsEquipmentModule`, `ServReqResolutionHelper`, `ModifyContractModule`.
4. **EWA install:** `EwaOucMeterInstallMdmModule` handles `ACTTYP0003`, `0103`, `0104`, `0019`, `0014`, `0020`, `0016`. `EwaOucMeterInstallByReconnectMdmModule` handles `ACTTYP0007` (reconnect). `EwaOucMeterInstallSyncMdmModule` runs the sync. They send the install to MDM only for MPs that are tele-controlled or tele-metered.
5. **EWA uninstall:** `EwaOucMeterUninstallMdmModule` handles `ACTTYP0004` and `ACTTYP0017`, with the same MDM condition.
6. **EAM:** `EwaOucMeterInstallEAMWoModule` sends the install data to EAM for active (`1000STAMPO`) measuring points.
7. **Replace:** an uninstall work order plus an install work order; `EwaOucMeterReplacementResponderWoModule` sends it to Responder (not traced).
8. **Swapped meters:** `gcgtMeSwappedMeters` (`GcgtMeSwappedMetersService`) corrects meters installed in the wrong place. It swaps `ID_POSITION` between the two devices, updates readings and billing items, and cancels backdated bills (`ESTFAC0051`) and net-metering credits.
9. MDM and EAM flows are active only if EWA configuration enables them (values not checked).

## Web actions
- `/gcgtMeSwappedMeters` (`GcgtMeSwappedMetersController`): `gcgtMeGetMeterSwapDevice`, `gcgtMeGetMeterSwapReadings`, `saveSwappedMeters`.
- No other Spring controller for device inventory was found, so lots, campaigns, warehouses and device maintenance are not exposed there. Their back-end operations are in `GcgtMeManagementEquipmentServlet.services`: `WareHouse`, `GcgtMeAltaCampanas`, `GcgtMeSearchDevice`, `meterProgramming`, `GcgtMeModifyModem`. `SetMasterDevice` is in the master-device servlet.

## Not verified
- Labels of the 50 status codes and 5 device types.
- Which work-order types trigger the EWA MDM and EAM modules (configured in the database).
