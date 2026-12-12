# OUC knowledge - Hierarchy (main and child measuring points) in depth

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code-derived, **not DB-verified**. Related: `billing.md` (hierarchy section), `readings_to_bill_chain.md`, `meter_mp_link.md`.

The hierarchy lives on the measuring point (MP): a child MP points to its main MP through `GCGT_RE_MEASUREMENT_POINT.ID_MAIN_MP`. The type is in `MP_TYPE`.

## MP types
`TIPEQM0002` secondary (child), `TIPEQM0003` principal (main), `TIPEQM0004` control, `TIPEQM0005` principal coupled. **`TIPEQM0001` is not seen in code** (earlier notes called it "normal"; that meaning is a guess).

## Distribution of main usage to children (`isf.domain.gccom.distribution`)
`GccomUsgDistribution` is the base class; the module interface `GccomUsgDistributionModule` returns a type through `getDistributeType`:
- `DT_MOTHER_USG_TO_SON` (1): `GccomUsgDistLineal`, `GccomUsgDistProportional` give the main usage to the children. The main's remainder is its own consumption.
- `DT_PRINCIPAL_USG` (2): `GccomUsgDistBillPrincipal`, `GccomUsgDistPercentageOfAssociation` bill the usage on the main.
- `DT_DO_NOT_DISTRIBUTE` (3): no distribution.
- `GccomUsgDistPrincipalWithoutConsumption`: a main with no consumption.
- `getActiveSons` reads the active children with queries `GET_MP_SON_COUNT_FOR_DISTR`, `BI_IS_MP_ACTIVE_SON`. The main uses `GET_MP_MAIN_COUNT_FOR_DISTR`, `BI_IS_MP_ACTIVE_MAIN`.
- Distribution writes the child's `READY_USAGE` in its items to bill and writes reading rows with source usage-distribution. The child's item XML is copied and edited in `modifyXmlToBill`.
- `recalculate(idMeasuringPoint, idBillingPeriod)` redoes a distribution.
- Not found: which parameter or MP attribute selects the module for each MP.

## Batch `INCMSBID90` (`GccomRequeuedUsageAnomalyHierarchiesBatchMain`)
The script runs it with a date and a mode: mode 0, then mode 1. Mode 2 is not run by the script.
- **Mode 0** (process `INCMSBID90_C`, children): takes pending usage anomalies on child MPs and resolves them (`resolveAnomalousUsageByMpHierarchies`).
- **Mode 1** (process `INCMSBID90_M`, parents): takes the main MPs' usage anomalies, only those with **no pending anomaly in their children** (`getChildAnomalous` empty). Resolves them (`resolveAnomalousUsageByMpHierarchiesMain`). If the anomaly comes from an estimated reading, it is handled as anomaly code `8600ANMCOD`.
- **Mode 2** (process `INCMSBID90_N`, normal): non-hierarchy anomalies through `GccomRetryUsageAnomaliesHelper`, resolved the same way as parents.
- Resolved anomalies get `2000ANMSTA`.

## Why an item stays at `STTOBILL09` ("hierarchy in calculation process")
- **Set by:** `GccomSendToBillingControlHelper` when the item's billing service is secondary (a child) and the contract is not being cancelled, unless the billing service is pending drop. `GccomUsgDistribution` also creates new `STTOBILL09` items when it copies an item for a child.
- **Why it waits:** for the main MP to be calculated and distributed, so the child's usage is known. The billing extractor takes only pending items (`STTOBILL01`).
- **Cleared by:** `GccomUsageCalculationHelper.evaluateAndUpdateReading` deletes the `STTOBILL09` item, its XML and its `GCCOM_READINGS_ITEMSTOBILL` rows, then updates its readings, so the child is recalculated with the main's data.
- The anomaly `GccomFacAnomPendingPrevHierarchyBilling` can also hold an item whose previous hierarchy is not billed.
- **Why it can stay:** a pending usage anomaly on a child or on the main (`6000ANMSTA` or `1000ANMSTA`) keeps the chain waiting. `INCMSBID90` mode 0 then mode 1 clear those anomalies.

## Error codes (message texts are not in the repository)
- `RE4000xx` hierarchy validation (`GcgtReValidateHierarchyHelper` unless noted): `RE400057` hierarchy error (`GcgtReHierarchiesMPHelper`); `RE400058` the supply has an anomalous reading; `RE400059` the hierarchy cannot be included (the main has no cycle reading, or an older period than the supply's billed reading); `RE400060` cannot be included in the supply; `RE400096` incompatible method; `RE400099` incompatible sector; `RE400097` MP nature incompatible with the device read mode; `RE400098` MP nature incompatible with the main MP's nature.
- `BI0090xx` (`GccomRequeuedUsageAnomalyHierarchiesHelper`): `BI009001` anomaly resolved OK; `002` resolve error; `003` error getting the MP; `004` error getting the usage anomalies; `005` error getting the anomalies of the principal's hierarchies; `006` error retrieving reading data; `007` error resolving the usage anomaly.

## CORRECTION to the reading-to-bill answer
There **is** a direct link: `OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL` (119,755,722 rows) with `ID_READING`, `ID_ITEM_TO_BILL`, `VALUE`, `PREV_VALUE`, `READY_USAGE`, `IND_ESTIMATE`, `READING_DATE`. The earlier statement "readings are only inside the item's XML" was wrong. `readings_to_bill_chain.md` and the Atlas were updated.

## Not verified
- Which parameter picks the distribution module per MP.
- Other releases of `STTOBILL09` (may be in query-system code not seen).
- The meaning of `TIPEQM0001`.
