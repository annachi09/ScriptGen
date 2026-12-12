# OUC knowledge - Reading estimation: when it happens, how, and how an estimate is marked

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot. Related: `readings_tables_deep.md`, `readings_to_bill_chain.md`.

Estimation is done by `UsageEstimationHelper` (`isf.domain.gccom`, no EWA override) and the module classes in `isf.domain.gccom.cm`. It runs only when no usable real reading exists.

## When the system estimates
1. **Flagged at read time.** When a reading is closed with no value, `GcgtReGenerationReadingBatchHelper` looks up the no-read code group (`GCGT_RE_NO_READ_CODE` -> `GCGT_RE_NO_READ_CODE_GRP`):
   - `NRC_GRP_NO_READ_TO_ESTIMATE` sets `IND_ESTIMATE = true`.
   - `NRC_GRP_NO_READ_TO_SELF_READ` also sets `IND_ESTIMATE = true`.
   - `NRC_GRP_NO_READ_ZERO_CONSUMTION` is **not** estimated: it copies `PREV_VALUE` into `VALUE`, sets `READING_USAGE = 0`, `IND_ESTIMATE = false`.
2. **Usage calculation (`INCMSBID05`).** `GccomUsageCalculationHelper` calls `UsageEstimationHelper.estimateUsage` for readings that need estimating. `UsageCalculationHelper` writes `IND_ESTIMATE = true`, `READ_STATUS = 4000STSRED`, `ID_ESTIMATION_PROGRAM`, and deletes the related `GCCOM_ITEMS_TO_BOS`.
3. **During billing.** `UsageEstimationHelper.estimateUsagesFromBWI` runs when the billing run has no real consumption (`BillingWorkitem.getVRealConsumptions`). Online billing (`GccomOnlineBilling`) and the simulation (`EstimateUsageForSimulationService`) use the same helper.
4. **Non-metered move-out.** `ServReqResolutionHelper` creates a reading with `VALUE = 0`, `IND_ESTIMATE = true`, `READ_STATUS = 1000STSRED`, plus `READY_USAGE` and `ID_ESTIMATION_PROGRAM`, from `GenerateNonMeteredEstimationReadForMoveOutService`.

## When it does not estimate, or returns zero
- **Not estimable:** `GccomAnomSectorSupplyNoEstimable` raises a max-level anomaly when `GCCOM_SECTOR_SUPPLY.IND_ESTIMABLE` is false. The reading is held back as an anomaly.
- **Zero estimate (`checkZeroEstimation`):** the reading date is inside a locked period (`checkIfLockedReadingDate`) and no pending-drop contracted service exists; or the CS is already dropped (`checkIfDropContractedService`).
- **History exclusion:** readings with `IND_NOT_USE_TO_ESTIMATE = true` are not used as history. Set when usage is negative or the meter rolled over.

## What data it uses
- **Module order:** parameter `PROGESTUSG` returns up to 5 `ID_CALCULATION_MODULE` values (`VALUE1`..`VALUE5`). Key = MP type, service rate type, sector supply type, billing class, invisible-loss flag. **The first module that returns a value wins**; `getLastEstimationModuleUsed` returns the one used.
- **Module classes:**
  - `GccomLastCycleEstimationUsage` - last cycle.
  - `GccomLastYearEstimationUsage`, `GccomYearEstimationUsage` - last year; `GccomLastYearRealUsageEstimationUsage` - real usage of last year.
  - `GccomThreePeriodEstimationUsage` - three periods.
  - `GccomStandardTableEstimationUsage` - standard value per billing class.
  - `GccomNonMeteredSecondaryEstimationUsage` - secondary non-metered services.
  - `GccomNonEstimableUsage` - returns "not estimable".
- **Data read:**
  - Past real usages of the MP or sector supply from `GCGT_RE_READING`, via queries `BI_GET_MP_USAGES_TO_ESTIMATE_PERIOD` and `BI_GET_SS_USAGES_TO_ESTIMATE_PERIOD` (not in the checkout).
  - `GCCOM_STAND_USAGE` (13 rows): `ID_SEGMENT`, `CONSUM_TYPE`, `USAGE_VALUE`, `INITIAL_DATE`, `END_DATE`.
  - `GCCOM_ESTIMATION_SEASON` (12 rows): `MONTH`, `FACTOR`.
  - The MP nature and the billing days (INIT and END dates).

## How an estimate is marked in the tables
- `GCGT_RE_READING.IND_ESTIMATE = true` marks the reading as estimated.
- `ID_ESTIMATION_PROGRAM` -> `GCCOM_CALCULATION_MODULE` says which module produced it.
- `READING_USAGE`, `CORRECTED_USAGE`, `READY_USAGE` hold the estimated usage. `VALUE` can be zero or the previous value (the estimate sets usage, not the meter reading).
- `READ_STATUS` is `1000STSRED` or `4000STSRED` as above. **There is no estimate-specific status code, and `READING_SOURCE` has no estimated code either.**
- `IND_NOT_USE_TO_ESTIMATE` keeps a bad reading out of future estimates.
- `GCCOM_BILL.IND_ESTIMATED` and `GCCOM_BILLING_CONCEPT.IND_ESTIMATED` carry the flag to the bill and its lines.

## Not verified
- `PROGESTUSG` values per MP type and billing class (in the parameter table).
- The exact SQL of the history queries.
- Which `NRC_GRP_*` each no-read code maps to in `GCGT_RE_NO_READ_CODE_GRP`.
