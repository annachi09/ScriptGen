# OUC knowledge - Services in depth: offered service, service type, sector, service rate type, main / secondary

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Tables in `OUC_COMMON_ADMIN` unless noted. Row counts are PRE snapshot. Related: `contract_request_types.md`, `billing_fare_selection.md`, `billing_prepaid_postpaid.md`, `relations_entities_deep.md`.

A contracted service (CS) is a service instance on an account and contract. Which offered service it points to, and through it the sector, decides most of the differences.

## Tables and keys
- `GCCOM_COMPANY_OFFERED_SERVICE` (7), PK `ID_OFFERED_SERVICE`: `SERVICE_TYPE` (-> `GCCOM_SERVICE_TYPE`), `ID_SECTOR` (-> `GCCOM_SECTOR`), `ID_COMPANY`, `ID_PRIMARY_OFFERED_SERVICE`, `IND_MAIN`, `IND_SS_REQUIRED`, `IND_DEPOSIT`, `IND_ADVANCE_BILLING` (prepaid), `IND_ACTIVE`, `DISCONNECT_ORDER`, `ETP_SCRIPTING`.
- Service type (`GCCOM_SERVICE_TYPE`, 5 rows, class `ServiceType`): `TSERV00001` service, `00002` toll, `00003` deregulated, `00004` generic, `00005` installment, `00006` VAP (value-added), `00008` OTC.
- Sector (`GCCOM_SECTOR`, 5 rows, `SectorType`): **1 electricity, 2 gas, 3 water, 5 non-utility, 7 sanitary**.
- `OUC_ADMIN.GCCOM_OFFERED_SERV_FARE` (26): `ID_OFFERED_SERVICE`, `ID_FARE` = fares allowed for the service.
- `GCCOM_SERVICE_RATE_TYPE` (10): `COD_DEVELOP`, `ID_OFFERED_SERVICE`, `ID_SECTOR`, `GROUP_SRT`, `IND_DIRECT_CONNECTION`, `IND_TEMPORARY`, `IND_ACTIVE`, `COD_SRT_RETURN`. The sector supply carries it in `SERVICE_RATE_TYPE`; the offered service is derived from it.
- CS links: `GCCOM_CONTRACTED_SERVICE.ID_OFFERED_SERVICE`, `ID_PRIMARY_CONTRSERV`, `ID_RELATED_CS`, `ID_SECTOR_SUPPLY`.

## Service rate type codes (`ServiceRateType`)
- Electricity: `100TYSERRA` electric, `200` non-metered, `220` prepaid, `330` eventual, `340` eventual non-metered.
- Water: `120` water, `130` non-metered, `210` prepaid, `310` eventual, `320` eventual non-metered, `150` fire, `700` national water.
- Sanitary / sewer: `160` sewer, `140` sewer non-metered, `400` sanitary.
- Gas: `800` gas, `600` non-metered, `230` prepaid, `350` eventual, `360` eventual non-metered.
- Other: `240` prepaid telecontrol, `250` amount prepayment, `300` rate, `900` VAPS, `950` payment agreement.

## How CS differ by sector
- **Electricity, water, gas (metered):** need a sector supply with measuring point and meter. Activation by field order (`SERACT0003`) through the install work order. Fares by service rate type and billing class.
- **Non-metered rate types** (200, 130, 140, 600, eventual non-metered): no meter, billed by estimation methods.
- **Non-utility (5) and sanitary (7):** excluded from the place-type and segment-group validation (`SaveServiceActionService`) and from the pre-install check. Activation by scheduled date (`SERACT0004`) when no field order exists; a main service follows a holder-change rule (`ContractedServiceHelper.treatCSMoveInActivationMode`).
- **Prepaid** (`IND_ADVANCE_BILLING`): see `billing_prepaid_postpaid.md`.
- **Eventual** (310 to 360): temporary types, handled by `INSTALL_EVENTUAL`, `DATE_CHANGE_EVENTUAL`, `DISCONNECT_EVENTUAL`.

## Main, secondary, associated
- Main service = offered service with `ID_PRIMARY_OFFERED_SERVICE = 0` (`ContractedServiceHelper.isMainOfferedService`).
- The primary CS has `ID_PRIMARY_CONTRSERV` pointing to itself (`associateIdPrimaryContrServ`). A secondary CS points to the primary (`associateToPrimaryCS`). When a primary is created, existing secondary ones are re-pointed (`associateSecondaryCS`). `obtainAssociatedCSTo` returns the secondary CS of a primary.
- `ID_RELATED_CS` is a separate link; its use was not read.
- VAP services (`TSERV00006`) are value-added and have no segment.

## Adding a service
SR `ADD_SERVICE` (`SREQTYP002`) creates a new CS (`doNewMoveInCS`) as `ESTSC00001` with its billing service, under the existing contract and account. Allowed only after compatible earlier SRs (`checkCompatibilitySRType`). Activation by field order or scheduled date. Associated services follow the primary: `activateCSWithSecondary`, `changeAssociatedCSActivation` activate them together.

## Dropping a service
`dropContractedService` (move-out and related SRs) puts the CS in `ESTSC00003`, then `ESTSC00004`. A landlord CS goes to `ESTSC00007` (sleep). Dropping a main CS also drops its secondary ones (`dropSecondaryServices`, `forcedMoveOutProcess`). The billing service goes to `ESTSF00004` or `ESTSF00005`. The account is deactivated when no live service remains.

## Not verified
- The content of the 7 offered services and which sector and type each has.
- The use of `ID_RELATED_CS`.
- The values of `GROUP_SRT` and `COD_SRT_RETURN`.
