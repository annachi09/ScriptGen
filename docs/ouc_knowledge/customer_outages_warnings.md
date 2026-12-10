# OUC knowledge - Customer service: outages and warnings (gccc)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Status and type lookup rows are not in the dictionary; meanings come from Java constant names.

## What it is

- An outage is a record in `GCCC_OUTAGE` that moves through a work-flow, carries the affected supply points, and can trigger field orders and customer letters or SMS.
- **No code links outages to billing**, and there is no foreign key between outages or warnings and complaints.

## Tables (`OUC_ADMIN`)

| Table | Rows | Content |
|---|---|---|
| `GCCC_OUTAGE` | 147,622 | `ID_OUTAGE`, `OUTAGE_CODE`, `OUTAGE_TYPE`, `OUTAGE_STATUS`, `ID_ADDRESS`, `FROM_DATE`, `END_DATE`, `ID_GRAPH` and `ID_RESPONSIBLE` (work-flow), `ID_BUSINESS_UNIT` |
| `GCCC_OUTAGE_AREA_DETAIL` | 483,818 | affected areas, one row per `ID_SECTOR_SUPPLY`, `ID_MP_CENTRALIZATION`, `ID_CONNECTION` or `ID_GEO_ENTITY` |
| `GCCC_OUTAGE_ATTRIBUTES` | 1,153,967 | outage attributes |
| `GCCC_OUTAGE_TYPE_ATTRIBUTES` | 32 | attributes per type |
| `GCCC_OUTAGE_OT` | 145,613 | field work orders (`ID_FIELD_ACTIVITY` -> `GCGT_WO_FIELD_ACTIVITY`) |
| `GCCC_OUTAGE_TYPE` | 9 | `COD_PROCESS`, `ID_SECTOR`, `IND_MANUAL`, `IND_NOTIFY_WARNINGS`, `IND_NOTIFY_AREA`, `COD_EXTERNAL` |
| `GCCC_OUTAGE_STATUS` | 30 | status lookup |
| `GCCC_WARNING` | 151,788 | customer-reported or detected incidents tied to an outage: `ID_OUTAGE`, `ID_SECTOR_SUPPLY`, `ID_ACCOUNT`, `ID_CUSTOMER`, `WARNING_STATUS` |
| `GCCC_WARNING_TYPE` / `GCCC_WARNING_STATUS` | 7 / 4 | lookups |

## Key codes (Java constants)

- `CoConstants.OutageStatus`: `OUTAGST001` generated; `OUTAGST002` in process; `OUTAGST003` solved incomplete; `OUTAGST004` solved; `OUTAGST005` cancelled. `OUTAGST027` and `OUTAGST028` are also used in code, and the lookup has 30 rows.
- Type codes use the `OUTAGTY*` prefix; `OUTAGTY015` = scheduled water outage.
- Work-flow module for outages: **`MODULE0012`** (`WfModules.OUTAGE`). Parameter `OUTAGNOTIF`.

## Web actions (`OutageServlet`)

- Outages: `createOutage`, `outageManagement`, `generateOutageCommunicationOffline`, `loadOutageAffectedCustBySS` (affected supplies loaded from an Excel file).
- Warnings: `newWarning`, `warningMaintenance`, `getWarningRelatedOutages`, and the `getWarning*Attributes` actions.

## Handling flow

1. **Creation:** `createOutage` requires `FROM_DATE` not after `END_DATE` (`CC000570`). It is refused when the outage management system (OMS) is enabled (`CC000569`); then outages are created through the OMS (`OmsHelper`) and external messages come in through `OutageExternalMessageInImpl`. A new warning in "new outage" mode on a valid sector supply can also create the outage. Without the OMS, `OutageHelper.newOutage` creates the outage, its areas and its attributes.
2. **Work orders:** `manageWorkOrders` creates field orders from the work-flow typology for module OUTAGE, recorded in `GCCC_OUTAGE_OT`.
3. **Communication:** `generateOutageCommunicationOffline` calls `GenerateCommunicationHelper.generateAutomaticLetterAction` for module OUTAGE and writes a task log. The EWA shadow of that helper adds outage SMS (query `EWA_GET_OUTAGE_LETTER_TYPE`, de-duplication by phone); it was not opened.
4. **Cancel:** `OutageHelper.cancelOutage`. EWA's `EwaOucSaveCancelWFService` calls it when a work-flow of module OUTAGE is cancelled.

## Error codes

`CC000567` area check; `CC000568` duplicated area; `CC000569` OMS enabled; `CC000570` date check; `CC100104` error creating the outage.

## Batches

- No outage-named batch was found among the INCMS/EWA scripts. The offline communication is a service with its own task log; what schedules it is not known.
- The EWA responder helper (`ewaouc.batch.gccc.responder`) reads a `TIME_OUTAGE` field from the customer outage SOAP service into `EWA_GCCC_RESPONDER_RX_CALLS`, which has 0 rows in PRE. Its batch id was not traced.

## Effect on billing and complaints

- **Billing:** no outage reference in the gccom billing classes or gccb collections; no automatic billing adjustment from an outage.
- **Complaints:** the outage reaches customers through `GCCC_WARNING` (account, customer, sector supply), not through `GCCC_COMPLAINT`. A `WarningComplaintServlet` class exists, but no `.services` entry for it was found.

## Not verified

- The outage status and type lookup rows.
- How the work-flow graph is chosen per outage type.
- Whether the OMS is enabled at EWA (a property of `OmsHelper`, not in the checkout).
