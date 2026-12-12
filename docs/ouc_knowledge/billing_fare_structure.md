# OUC knowledge - Tariff (fare) structure in depth: periods, concepts, calculation modules, blocks, tax

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. All tables are in `OUC_COMMON_ADMIN` unless noted. Row counts are from the PRE snapshot. Related: `billing_tariffs.md`, `billing_fare_selection.md` (how a fare is chosen), `billing_calculation.md`, `billing_subsidies.md`.

**A fare is a tree:** fare -> fare period (dates) -> fared concept (one billing concept) -> fare calculation module (CM) -> CM parameters and blocks. There is **no "price per unit", "fixed charge" or "subsidy" column on the fare.** Those live in the CM chosen for each concept and in its parameters.

## Tables and keys
| Table | Rows | Content |
|---|---|---|
| `GCCOM_FARE` | 30 | PK `ID_FARE`. Identity: `RATE_CODE`, `ID_OFFICIAL_FARE`, `FARE_TYPE` (-> `GCCOM_FARE_TYPE`, 4 rows), `ID_SECTOR`, `ID_COMPANY`, `ID_CURRENCY`. Limits: `MIN_USAGE_LIMIT`, `MAX_USAGE_LIMIT`, `MIN_DEMAND_LIMIT`, `MAX_DEMAND_LIMIT`. Flags: `IND_TOU`, `IND_SEASONAL`, `IND_COMPLEX_RATE`, `IND_SUBSIDY`, `IND_BLOCKED`, `IND_BILLING_HELD`, `IND_EXCEDED_THRESHOLD`, `IND_BOS_EXC`. `CONTR_END_DATE` |
| `GCCOM_FARE_PERIOD` | 166 | PK `ID_FARE_PERIOD`. `ID_FARE`, validity `FROM_DATE`, `END_DATE`, `VALIDATION_DATE`, `PRODUCTION_DATE`; season `IND_SEASON`, `ID_SEASON`, `ID_REVIEW` (-> `GCCOM_OFFICIAL_FARE_REVIEW`); `MIN_VALUE`, `MAX_VALUE` with concepts `COD_MIN_CONCEPT`, `COD_MAX_CONCEPT` |
| `GCCOM_FARED_CONCEPT` | 723 | PK `ID_FARED_CONCEPT`. `ID_FARE_PERIOD`, `COD_CONCEPT` (-> `GCCOM_CONCEPTS_MASTER`), `ID_EXCLUSIVE_GROUP`, `IND_OPTATIVE`, `COD_PERIODICITY` |
| `GCCOM_FARE_CM` | 723 | PK `ID_FARE_CM`. **The pricing rule of a concept**: `ID_FARED_CONCEPT`, `ID_CALCULATION_MODULE`, `ID_DH`, `ID_TOU_SCHEMA`, `IND_MODIFY_PRICE` |
| `GCCOM_FARE_CM_PARAMETER` | 544 | `ID_FARE_CM`, `COD_CALCULATION_MODULE_PARAM` (-> `GCCOM_CM_PARAMETER`, 184 rows), `PARAM_VALUE`, `SOURCE` (-> `GCCOM_CM_PARAM_DATASRC`) |
| `GCCOM_FARE_PARAMETER_BLOCKS` | 640 | **the tiers**: `ID_FARE_CM`, `CONSUM_TYPE`, `FROM_RANGE`, `END_RANGE`, `BLOCK_TYPE` (-> `GCCOM_BLOCK_TYPE`, 5 rows), `PRICE_VALUE`, `NAME_TYPE`, `SOURCE` |
| `GCCOM_FARE_GROUP` | 76 | `ID_FARE`, `COD_FARE_GROUP_DEF` (`GCCOM_FARE_GROUP_DEF`, 5 rows, `FARE_GROUP_TYPE` -> `GCCOM_FARE_GROUP_TYPE`, 3 rows) |
| `GCCOM_FARE_USAGE_UNITS` (54), `GCCOM_FARE_RATEAREAS` (26) | | `COD_UNIT`, `CONSUM_TYPE_GROUP` / `ID_RATE_AREA` |
| `GCCOM_CALCULATION_MODULE` | 152 | `ID_CLASS`, `CM_TYPE`, `INIT_DATE`, `END_DATE`, `IND_HOURLY_PRICES`, `IND_PREPAYMENT`. `GCCOM_CALCULATIONMODULE_CLASS` (111) gives the Java class through `NAME_CLASS` |

## Block types (`BLOCK_TYPE`, `GccomCalculationModuleDOMImpl`)
`1000BLOTYP` consumption with a fixed amount; `2000BLOTYP` consumption times price; `3000BLOTYP` amount times percentage; `4000BLOTYP` amount times fixed amount; `5000BLOTYP` quantity times price.

## Where each element is held
- **Fixed charge:** a CM class such as `GccomCMFixPrice`, `GccomCMFixPriceQuantity`, `GccomCMDomesticFixChargeByDiameterAndDwellingNumbers`, `GccomCMFixChargeWaterByConectionDiameter`. The amount is in `PARAM_VALUE` or in a block.
- **Usage tiers:** the `GccomCMTotalUsageCharge*` family (`...Param`, `...Limited`, `...HighRate`, `...LowRate`, `...MinParam` and others). The tier prices are the `GCCOM_FARE_PARAMETER_BLOCKS` rows of the CM (`FROM_RANGE`, `END_RANGE`, `PRICE_VALUE`).
- **Time of use:** `GccomCMTOU` with `ID_TOU_SCHEMA`.
- **Subsidy:** `GCCOM_FARE.IND_SUBSIDY` flags the fare; the amount comes from `GccomCMBeneficiarySubsidy` or `EWAGccomCMBeneficiarySubsidy` (EWA copy in `ewaouc-main/isf/domain/gccom/cm`) using the beneficiary data.
- **Tax:** `GCCOM_TAX` (1 row): `TAX_CODE`, `COD_CONCEPT`, `TAX_RATE`, `TAX_TYPE`, `TAX_LEVEL`, `EFFECTIVE_DATE`, `DUE_DATE`. A concept line carries `ID_TAX`. **`OUC_ADMIN.GCCOM_TAX_BILLINGCONCEPT` (122,191,312 rows)** links a tax line to its base line (`ID_BILLING_CONCEPT`, `ID_TAX_CONCEPT`). Tax modules: `GccomCMTaxAmount`, `GccomCMTaxTotalUsageCharge`, `GccomCMTaxAmountByUsage`. Tax blocks: `GCCOM_TAX_PARAMETERS_BLOCK` (2 rows) by `ID_TAX_PERIOD`.
- **EWA calculation modules:** `EWAGccomCMFixPriceForAdministrativeFee`, `EWAGccomCMExcessReactiveEnergy` (and the entrance variant), `EWAGccomCMRateChargeDiffCalculations`, `EWAGccomCMSanitaryChargeDiffCalculations`, `EWAGccomCMRateGarbageBagReduction`, `EWAGccomCMTotalUsageChargeDiffProrrate`.

## How a concept line is priced (`GccomConceptsPreparation`, `GccomConceptsDataPreparation`)
1. The fare period valid for the billing dates is found by query `GetBillingServiceFarePeriod`, from the billing service's `ID_FARE` and the period dates.
2. All fared concepts of that period are taken. Optional ones (`IND_OPTATIVE`) are included only if the contract asks for them.
3. For each concept, its `GCCOM_FARE_CM` gives the CM, instantiated from `GCCOM_CALCULATIONMODULE_CLASS.NAME_CLASS`. The CM reads its `GCCOM_FARE_CM_PARAMETER` and `GCCOM_FARE_PARAMETER_BLOCKS` rows.
4. The CM calculates and writes a line in `OUC_ADMIN.GCCOM_BILLING_CONCEPT` (`COD_CONCEPT`, `ID_FARED_CONCEPT`, `ID_FARE`, `CONCEPT_AMOUNT`, `CALCULATION_BASE`, `FROM_DATE`, `TO_DATE`).
5. Each block applied writes a `GCCOM_BILLING_CONCEPT_DETAIL` row (`PRICE`, `ORIGINAL_PRICE`, `BLOCK_TYPE`, `CONSUM_TYPE`, `UNIT`, `CALCULATION_ORDER`).
6. Tax lines are calculated on top of those lines.
7. The period's `MIN_VALUE` / `MAX_VALUE` are applied through the concepts `COD_MIN_CONCEPT` / `COD_MAX_CONCEPT`.
8. Contract-level overrides exist: `GCCOM_CONTRACTED_CONCEPT` and `GCCOM_CONTRACTED_BLOCK_PARAM`, both 0 rows in the snapshot.

## Not verified
- The meaning of `ID_DH` on `GCCOM_FARE_CM`.
- What each of the 152 modules does (only the main families were listed from class names).
- The exact rounding rules and how minimum / maximum are applied in code.
