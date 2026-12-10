# OUC knowledge - Contract request in depth: the move-in flow (SREQTYP001) and what exists before it

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code-derived (`MoveInService.execute` in `incms-main`, no EWA shadow of it, and its helpers), **not DB-verified**. For SR types and statuses see `enrolment_service_requests.md`; for the keys see `relations_entities_deep.md`.

## Key idea
- **Supply, sector supply, measuring point and supply owner already exist before the move-in starts.** Move-in does not create them: it links them through the contracted service (CS) and the account. They are created by the new-supply / work-request flow in `gctm/ns` (`new_supply_work_requests.md`). No code in gccom (`MoveInService` and the entity helpers) creates or changes any of the four.
- The account is created **before** the move-in and only **activated** by it.

## What exists before the move-in

| Record | Created by | Status |
|---|---|---|
| `GCCOM_SUPPLY` | `GcgtNsSupplyHelper.insertNewSupply`, driven by `GcgtNsNewSupplyService` or work-request processing | `SUPPLY_STATUS` from the request, default `9999SSSTAT` (`SUPPLY_STATUS_BY_DEFECT` in `GcgtNsNewSupplyService`). Catalog `GCCOM_SUPPLY_STATUS` has 3 rows (not read) |
| `GCCOM_SECTOR_SUPPLY` | `GcgtSupplySectorHelper.insertNewSectorSupply`. The work-order module `GcgtWoNewSectorSupplyModule` can also create it on work-order resolution (`SECTORSUPPLYSTATUS` from the request) | `1000SSSTAT` (`PENDING_CONTRACT`), `2000SSSTAT` active, `3000SSSTAT` inactive, `6000SSSTAT` final cut / shut off. `GcgtNsSupplyMaintenance` also uses `ESTSS00002` (`SS_STATUS_CONTRACTED`). Catalog has 6 rows |
| `GCGT_RE_MEASUREMENT_POINT` | work-request flow, e.g. `WorkRequestNetworkMpMaintenanceHelper.createNewMp`, using `GcgtReMeasurementPointHelper.getDefaultDataMp` | `STATUS` (`GcgtReStateMachineMeasurements`): `0000STAMPO` non-existent; `1000STAMPO` active; `2000STAMPO` locked; `3000STAMPO` removed. Catalog `GCGT_RE_MEASURE_POINT_STATUS` has 4 rows. Initial value on creation not confirmed |
| `GCCOM_SUPPLY_OWNER` | `GcgtNsSupplyHelper.generateOwnerSupply(idCustomer, ownerType, idSupply, from, to)`, called from `GcgtNsFacilitiesHelper`, `GcgtNsPremiseMaintenanceHelper`, `GcgtNsWorkRequestHelper` | no status column; `COD_OWNER_TYPE` `OWNERTYP01`-`05` and `FROM_DATE` / `TO_DATE`. Only inserted if the same customer + supply + owner type is not already active |

## Move-in step by step (account, contract, contracted service, billing service)

1. **SR record.** `ServiceRequestWFHelper.newServiceRequest` inserts `GCCOM_SERVICE_REQUEST` with `SREQSTA001` (generated). `MoveInService` only loads it. It is a subprocess of the resolution work-flow and is in no `.services` file.
2. **Account `GCCOM_PAYMENT_FORM`** (created earlier):
   - A default account is created by `ServiceRequestHelper.createSRDefaultAccount` (EWA shadow) through `GccomPaymentFormHelper.addNewPaymentForm`, with `PF_STATUS = 2000PFOSTS` (inactive). An account can also be created through operation `newPaymentForm` (`GccomNewPaymentForm`).
   - **Activated by the move-in:** `ContractedServiceHelper.activateAccount` (EWA shadow) -> `GccomPaymentFormHelper.activateAccount` sets `PF_STATUS = 1000PFOSTS` (active). It runs only if the account is not already active and has at least one `ESTSC00001` or `ESTSC00002` contracted service whose offered service is not of type installment.
3. **Contract `GCCOM_CONTRACT`:** `MoveInService.createContract` -> `ContractHelper.resolveContractGeneration` finds the existing contract for the address and holder, or creates one (`ContractHelper.newContract`). Status on creation `ESTCO00001` (pending) (`COD_NEW_CONTRACT_ESTATUS`). `newContract` also gives the customer the contract-holder profile (`RelationshipProfileHelper.newRelationshipProfile`). `ContractHelper.recalculateContractStatusAndHist` later recalculates the contract status from its services (`ESTCO00001`-`00007`, mirroring `ESTSC`).
4. **Contracted service `GCCOM_CONTRACTED_SERVICE`:** `ContractedServiceEntity.doNewMoveInCS`, called from `MoveInService.treatContractedService` once per CS in the request.
   - `STATUS = ESTSC00001` (pending) unless the request supplies one. The same call writes a status history row (`GccomContractedServiceHelper.generateCSStatusHist`) and links the SR to the sector.
   - `ContractedServiceHelper.treatCSMoveInActivationMode` (EWA shadow) sets `ACTIVATION_MODE`: **`SERACT0003`** (field order) for move-in types; **`SERACT0004`** (scheduled date) when there is no field order (date from the scheduled date; non-utility and sanitary services use this check).
   - **Activation to `ESTSC00002` happens later**, in `ContractedServiceHelper.contractedServiceActivation`, once the field order is resolved: `ServReqResolutionHelper.servReqMoveInResol` calls it and it sets `FROM_DATE`.
   - A name change creates the CS directly as `ESTSC00002`. Reconnections use `doReconnectCS`.
5. **Billing service `GCCOM_BILLING_SERVICE`:** `ContractedServiceEntity.createBillingService` (uses `BillingServiceEntity`) right after the CS. It carries `ID_FARE`, `COD_PERIODICITY` and the status from the request: **`ESTSF00008`** pending activation, **`ESTSF00009`** pending first billing. When the CS is activated, `contractedServiceActivation` sets `FIRST_BILL_DATE` to the activation date and the billing service to `ESTSF00009`.
6. Later in the same `execute`: `createCharges` creates deposits, fees and charges; `updateSRDocument` updates the SR document. The SR normally ends `SREQSTA003` (solved) (`ServReqResolutionHelper.getSolvedStatus`); the exact status depends on the work-flow step.

## During or after the move-in
- **Link to the supply:** the CS links to the supply only through `GCCOM_CONTRACTED_SERVICE.ID_SECTOR_SUPPLY` (the sector supply's `ID_SUPPLY`). The SR links through `ID_SUPPLY`. The account and the supply are linked through the CS (`ID_PAYMENT_FORM`) and the sector supply.
- **Sector supply to active:** on a first move-in it can still be `1000SSSTAT`. It moves to `2000SSSTAT` through `GcgtWoUpdateSectorSupplyStatus`, a work-order module attached to the field order, for the current CS's sector supply and its associated services' sector supplies. `GcgtReMeasurementPointHelper.changeSsStatus` can also set it (e.g. `6000SSSTAT` on final cut); it clears `DISCONNECT_DATE` when it sets active.
- **Measuring point and meter:** `GcgtReMeasurementPointHelper.associateMeterToMeasurementPoint` sets `MP.ID_METER` and `INSTAL_DATE`, sets `STATUS = 1000STAMPO` (or `2000STAMPO` if the MP is locked), and inserts into `GCGT_RE_MEASURING_POINT_DEVICE`.
  - **No live caller of it was found in `incms-main` or `ewaouc-main`.** The calls in `GcgtMeSetDeviceHelper` are commented out; the live callers are in `oucw-main` (the separate OUCW product).
  - So **which class links the meter to the MP at an EWA move-in is not traced**. It is probably done by the field-order resolution configured in the database (work-order modules: see `work_orders.md`, `device_management.md`).

## Correction to the relations note
- There is a dedicated link table **`OUC_COMMON_ADMIN.GCGT_RE_MEASURING_POINT_DEVICE`** (1,633,781 rows): `ID_MEASURING_POINT`, `ID_DEVICE`, `INSTALLATION_DATE`, `REMOVAL_DATE`. It is **the most direct source for MP-to-meter install history** (better than `GCGT_ME_HIST_EQUIP_POSITION` or `GCGT_RE_MEASUREMENT_POINT_HIST` for that question).

## Not verified
- Labels of the supply, sector supply and MP status codes; the initial MP status on creation.
- The class that associates the meter with the MP at move-in in the EWA stack.
- What sets the initial billing-service status (`ESTSF00008` / `ESTSF00009`): found only as a passed-in value.
- How `MoveInService` is started (subprocess of the resolution work-flow).
