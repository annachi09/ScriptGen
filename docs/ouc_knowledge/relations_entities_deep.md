# OUC knowledge - Entity relations in depth: account, contract, supply, sector supply, measuring point, meter, offered/billing service, tariff

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Keys come from the PRE dictionary foreign keys; behaviour from the Java code. **Not DB-verified.** Row counts are from the PRE snapshot, not production. Complements `customer_data_model.md` (customer -> account -> contract -> contracted service -> sector supply -> supply and the status codes).

## The whole picture in one chain

```
customer  GCCD_RELATIONSHIP.ID_RELATIONSHIP
  -> account  GCCOM_PAYMENT_FORM (ID_PAYMENT_FORM, ID_CUSTOMER)
      -> contract  GCCOM_CONTRACT (ID_CONTRACT, ID_PAYMENT_FORM)
      -> contracted service (CS)  GCCOM_CONTRACTED_SERVICE (ID_CONTRACTED_SERVICE, ID_PAYMENT_FORM, ID_CONTRACT, ID_SECTOR_SUPPLY, ID_OFFERED_SERVICE, NISC)
            -> billing service  GCCOM_BILLING_SERVICE (ID_CONTRACTED_SERVICE, ID_FARE)  -> tariff  GCCOM_FARE
            -> offered service  GCCOM_COMPANY_OFFERED_SERVICE (ID_OFFERED_SERVICE)
            -> sector supply  GCCOM_SECTOR_SUPPLY (ID_SECTOR_SUPPLY, ID_SUPPLY, NISS)
                  -> supply  GCCOM_SUPPLY (ID_SUPPLY, ID_ADDRESS, ID_RELATIONSHIP)
                  -> measuring point (MP)  GCGT_RE_MEASUREMENT_POINT (ID_MEASURING_POINT, ID_SECTOR_SUPPLY, ID_METER)
                        -> device (meter)  GCGT_ME_DEVICE (ID_DEVICE, ID_POSITION)  via GCGT_WO_EQUIP_POSITION
```

## Part 1: sector supply, measuring point and meter (all `OUC_COMMON_ADMIN` unless noted)

| Table | Rows | Key columns |
|---|---|---|
| `GCCOM_SECTOR_SUPPLY` | 2,016,161 | PK `ID_SECTOR_SUPPLY`; `ID_SUPPLY`; unique `NISS` |
| `GCGT_RE_MEASUREMENT_POINT` | 982,750 | PK `ID_MEASURING_POINT`; `ID_SECTOR_SUPPLY`, `ID_METER`, `INSTAL_DATE` |
| `GCGT_WO_EQUIP_POSITION` | 1,633,942 | PK `ID_POSITION`; `ID_MEASURING_POINT`, `ID_SUPPLY`, `ID_SECTOR_SUPPLY`, `ID_ADDRESS`, `LAYOUT_DATE` |
| `OUCW_ADMIN.GCGT_ME_DEVICE` | 1,666,544 | PK `ID_DEVICE`; `ID_POSITION` |
| `GCCOM_CONTRACTED_SERVICE` | 4,568,944 | PK `ID_CONTRACTED_SERVICE`; `ID_SECTOR_SUPPLY`, `NISC` |

| Link | Join | FK | Cardinality |
|---|---|---|---|
| sector supply -> MP | `MP.ID_SECTOR_SUPPLY = SS.ID_SECTOR_SUPPLY` | `FK_RE_MEASUREM_SECTOR_SUPPL_01` | 1:N (non-unique index) |
| MP -> device, direct | `MP.ID_METER = DEVICE.ID_DEVICE` | `FK_RE_MEASUREM_ME_DEVICE_05` | non-unique index, so 1:N is not prevented; this is the device **currently** on the MP |
| MP -> device, via position | `DEVICE.ID_POSITION = EQUIP_POSITION.ID_POSITION` and `EQUIP_POSITION.ID_MEASURING_POINT = MP.ID_MEASURING_POINT` | `FK_ME_DEVICE_WOEQUIPPOS_010` (the position -> MP join has **no FK**, only an index) | a device has one current position; a position serves one MP |
| MP -> supply | `MP.ID_SECTOR_SUPPLY -> SS.ID_SUPPLY -> SUPPLY.ID_SUPPLY` (or `EQUIP_POSITION.ID_SUPPLY`, `FK_WOEQUIPPOS_SUPPLY_05`) | | supply 1:N sector supply 1:N MP |
| MP -> contracted service | `CS.ID_SECTOR_SUPPLY = MP.ID_SECTOR_SUPPLY` | `FK_CONTRACTED_SECSUPPLY_05` | N services and N MPs per sector supply. **A join through the sector supply: there is no row-level link between a service and a specific MP.** There is no `ID_SUPPLY` or contracted-service column on the MP |

- Filter contracted services by `STATUS`. Index `IDX_GCCOM_CONTRACTED_SERVIC_12` is on `ID_SECTOR_SUPPLY, BILLING_CLASS, STATUS`.
- `BILLTRIGGER_SECSUPPLY` is a second link from a CS to a sector supply (see below).

### History and install dates
- Device installs: `OUCW_ADMIN.GCGT_ME_HIST_EQUIP_POSITION` (1,633,956): `ID_DEVICE`, `ID_POSITION`, `LAYOUT_DATE` (installed), `RAISING_DATE` (removed). `GcgtMeSetDeviceHelper.setHistoryTables` writes both dates and sets `RAISING_DATE` on removal.
- Device status: `OUCW_ADMIN.GCGT_ME_DEVICE_HIST` (5,640,875): `ID_DEVICE`, `ID_POSITION`, `COD_STATUS`, `STATUS_CHANGE_DATE`, `COD_MOTIVE` per change. On removal `GCGT_ME_DEVICE.ID_POSITION` is cleared.
- MP: `GCGT_RE_MEASUREMENT_POINT.INSTAL_DATE` is the MP install date. `GCGT_RE_MEASUREMENT_POINT_HIST` (6,076,684) keeps a **full snapshot of the MP row per change** (`ID_MEASURING_POINT_HIST`, `MODIF_DATE`, `ID_METER`, `ID_SECTOR_SUPPLY`, `STATUS`...), written by `GcgtReMeasurementPointHelper`. **Use it to get the meter that was on an MP at a past date.**
- **Most direct MP-to-meter history:** `OUC_COMMON_ADMIN.GCGT_RE_MEASURING_POINT_DEVICE` (1,633,781 rows): `ID_MEASURING_POINT`, `ID_DEVICE`, `INSTALLATION_DATE`, `REMOVAL_DATE` (added by CencoClaw as a correction to its first answer; see `contract_request_movein_flow.md`).
- Data-quality check worth running: `MP.ID_METER` and `DEVICE.ID_POSITION -> EQUIP_POSITION.ID_MEASURING_POINT` are set in different helpers, so a mismatch between the two paths would be an inconsistency. Not verified that they are always in sync.

## Part 2: offered service, billing service, tariff, billing triggers

| Table | Rows | Key columns and joins |
|---|---|---|
| `GCCOM_COMPANY_OFFERED_SERVICE` | 7 | PK `ID_OFFERED_SERVICE`; `SERVICE_TYPE` (-> `GCCOM_SERVICE_TYPE`), `ID_SECTOR`, `ID_COMPANY`, `IND_MAIN`, `IND_ADVANCE_BILLING`, `IND_ACTIVE`; `ID_PRIMARY_OFFERED_SERVICE` is a parent link. CS -> offered service: `FK_CONTRSERV_OFFEREDSERV_015`, 1:N. (**`GCCOM_OFFERED_SERVICE` does not exist in the dictionary.**) |
| `GCCOM_CONTRACTED_SERVICE` | 4,568,944 | `STATUS`, `BILLING_CLASS`, `BILL_TRIGGER`, `BILLTRIGGER_SECSUPPLY`, `BILLTRIGGER_DAY`, `ID_SECTOR_SUPPLY`, `ID_PAYMENT_FORM`, `COD_EXCTARIFF`, `FIRST_TARIF_DATE`, `FROM_DATE`, `END_DATE`, `DROP_DATE`, `NISC`. An account has many CS; a sector supply has many CS |
| `GCCOM_BILLING_SERVICE` | 4,568,945 | PK `ID_BILLING_SERVICE`; `ID_CONTRACTED_SERVICE` (`FK_BILLING_SER_CONTRACTED_S_02`), `ID_FARE`, `BILL_SERV_STATUS`, `COD_PERIODICITY`, `FIRST_BILL_DATE`, `IND_BILLING`. About 1:1 with the CS in practice (index not unique) |
| `GCCOM_FARE` | 30 | PK `ID_FARE`; `RATE_CODE`, `FARE_TYPE`, `NAME_TYPE`, `ID_SECTOR`, `IND_TOU`, `IND_SUBSIDY`, `IND_BLOCKED`. `BILLING_SERVICE.ID_FARE` -> fare: `FK_BILLING_SER_FARE_03` |
| `GCCOM_SEGMENT` | 443 | PK `ID_SEGMENT`; `SEGMENT_COD`, `NAME_TYPE`, `IND_ACTIVE`. `CS.BILLING_CLASS = SEGMENT.ID_SEGMENT` (`FK_CONTRSERV_SEGMENT_019`) |

- Fare structure: `GCCOM_FARE_CM` (723, fare -> calculation modules via `ID_FARED_CONCEPT`, `ID_CALCULATION_MODULE`), `GCCOM_FARED_CONCEPT` (723), `GCCOM_FARE_GROUP` (76), `GCCOM_FARE_PERIOD` (166), `OUC_ADMIN.GCCOM_OFFERED_SERV_FARE` (26, offered service -> allowed fares).
- Exceptional tariff: `CS.COD_EXCTARIFF` -> `GCCOM_EXCEPTIONAL_TARIFFS.COD_DEVELOP` (10 rows); `GCCOM_RATE_EXCEPTIONAL_TARIFFS` (29) links it to fares.
- Bills: `GCCOM_BILL.ID_BILLING_SERVICE` -> billing service; `GCCOM_BILL.ID_OFFERED_SERVICE` -> offered service.
- **Rate assignment:** the tariff is **not** a column on the CS. It is `GCCOM_BILLING_SERVICE.ID_FARE`, reached through `ID_CONTRACTED_SERVICE`. The sector supply also has `SERVICE_RATE_TYPE` and `ID_BILLING_CLASS` (`GCCOM_SERVICE_RATE_TYPE`, 10 rows, linked to an offered service). The code that **chooses** the fare when a contract is created was not traced; base rate-selection rules are in the query system (not in the checkout). Java sets `ID_FARE` from the contract data (work request, SR).

### CS columns that drive billing
- `STATUS` -> `GCCOM_CONTRACT_SERV_STATUS` (6 rows): `ESTSC00001` pending; `00002` active; `00003` pending to drop; `00004` drop; `00005` cancelled; `00006` drop with service providing; `00007` sleep (validated as suspended).
- `BILL_TRIGGER` -> `GCCOM_BILLING_TRIGGER_TYPE` (3 rows; the code defines four): `1000TYPBTG` scheduled (billing day); `2000TYPBTG` reading; `3000TYPBTG` associated to the sector supply; `4000TYPBTG` based on. Which of the four is missing in the table was not checked.
  - `BillingTriggerHelper` recalculates the trigger on move-in and move-out using `GCCOM_BILLING_TRIGGER_RULE` (26 rows: `SERVICE_RATE_TYPE`, `PRIORITY`, `BILL_TRIGGER`); **the first matching row wins**.
- `BILLTRIGGER_SECSUPPLY`: a second sector-supply link (`FK_CONTRSERVIC_SECTORSUPPL_07`), used when the trigger is "associated" or "based on" another sector supply whose measuring-point reading triggers the bill. For `4000TYPBTG`, `RebillingActivityTreatmentService` finds CS by this column.
- `BILLTRIGGER_DAY`: the next date for a scheduled trigger (`1000TYPBTG`). `GccomUsageCalcAndBillingForCSHelper` loops while it is on or before the run date; move-in / move-out checks whether it is in the past.
- `BILLING_CLASS` = the segment; billing uses it for fare selection (UI `TariffSelectionSearchForm`).
- Dates: `FIRST_TARIF_DATE`, `FROM_DATE`, `END_DATE`, `DROP_DATE` = first billed date, start and end of the service, drop date; the billing service adds `FIRST_BILL_DATE`.
- History: `GCCOM_CONTR_SERVICE_HIST` (0 rows in PRE). No snapshot history of fare changes in the tables checked.

## Not verified
- The fare selection rules; which rows the billing batch really picks (the query is in the query system).
- Labels of the `ESTSC` and trigger codes in the DB; which trigger value is missing from the 3-row table.
- Whether `MP.ID_METER` and `EQUIP_POSITION` are always in sync.
