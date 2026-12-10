# OUC knowledge - Tariffs, block pricing, catalog prices, RS code (gccom prices / rate)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified** (lookup rows are database content, not in the sources). Row counts are from the PRE dump.

## Tables
| Table (PRE rows) | Key columns and meaning |
|---|---|
| `GCCOM_FARE` (30) | PK `ID_FARE`. `RATE_CODE`, `FARE_TYPE` (FK `GCCOM_FARE_TYPE`), `ID_SECTOR`, `ID_COMPANY`, `ID_CURRENCY`, `ID_OFFICIAL_FARE`. Flags `IND_COMPLEX_RATE`, `IND_SEASONAL`, `IND_BILLING_HELD`, `IND_SENT_TO_PRODUCTION`. Limits `MIN_USAGE_LIMIT`, `MAX_USAGE_LIMIT`, `MIN_DEMAND_LIMIT`, `MAX_DEMAND_LIMIT`. Units billed: `GCCOM_FARE_USAGE_UNITS` |
| `GCCOM_FARE_PERIOD` (166) | PK `ID_FARE_PERIOD`. `ID_FARE`, `FROM_DATE`, `END_DATE` (validity of one version of the fare), `ID_REVIEW`, `VALIDATION_DATE`, `PRODUCTION_DATE`, `IND_SEASON`, `ID_SEASON`; fare-level min/max charge `COD_MIN_CONCEPT`, `COD_MAX_CONCEPT`, `MIN_VALUE`, `MAX_VALUE` |
| `GCCOM_FARED_CONCEPT` (723) | PK `ID_FARED_CONCEPT`. `ID_FARE_PERIOD`, `COD_CONCEPT` (FK concept master), `IND_OPTATIVE` (optional concept), `ID_EXCLUSIVE_GROUP` (only one concept of the group can be contracted), `COD_PERIODICITY` |
| `GCCOM_FARE_CM` (723) | PK `ID_FARE_CM`. Links a fare concept to its module (`ID_CALCULATION_MODULE`), `ID_TOU_SCHEMA`, `ID_DH` (hour schema), `IND_MODIFY_PRICE` |
| `GCCOM_FARE_CM_PARAMETER` (544) | `ID_FARE_CM`, `COD_CALCULATION_MODULE_PARAM`, `PARAM_VALUE`, `SOURCE`. Single-value parameters: `THRESHOLD`, `MULTIPLICATOR`, `PRICE`, `MAXIMUN`, `MINIMUN`, `FIX_CHARGE`, `MINSTEPPY` |
| `GCCOM_FARE_PARAMETER_BLOCKS` (640) | PK `ID_FARE_PARAM_BLOCKS`. `ID_FARE_CM`, `CONSUM_TYPE`, `FROM_RANGE`, `END_RANGE` (numeric 18,6), `BLOCK_TYPE`, `PRICE_VALUE` (varchar 100), `SOURCE`, `NAME_TYPE` |
| `GCCOM_CONCEPTS_MASTER` (280) | PK `COD_DEVELOP` (the concept code). `CONCEPT_TYPE` (FK `GCCOM_CONCEPT_TYPE`), `ID_SECTOR`, `CALCULATE_ORDER`, `PRORATE_TYPE`, `IND_TAXABLE`, `IND_INFORMATIVE`, `IND_CREDIT_NOTE`, `IND_ESTIMABLE`, `IND_BONUS_APPLICATION`, `IND_PERIOD`, `GENERABLE_BILL_TYPE`, `REVENUE_CODE`, `COD_TAXUTILTYPE_GROUP`, `BASE_UNIT`, `PRICE_UNIT`, `COD_REG_CONCEPT` |

Flags in code: informative concept = excluded from the bill total; credit-note concept = negated; taxable concept = contributes to the tax base.

## Block (tiered) pricing
- Stored as one row per tier in `GCCOM_FARE_PARAMETER_BLOCKS`, per `ID_FARE_CM` and usage type (`CONSUM_TYPE`), range `FROM_RANGE`..`END_RANGE`, price `PRICE_VALUE`.
- Block type (`GCCOM_BLOCK_TYPE`, 5 rows; only two seen in code): `2000BLOTYP` = usage in the tier x price; `1000BLOTYP` = fixed value.
- Computation (`intervalApplyUpToTheLimit`): usage in tier = min(usage, END_RANGE) - FROM_RANGE. Negative usage keeps its sign. With proration the tier is prorated first. Each tier amount is rounded to the concept decimals and added; one detail row per tier in `GCCOM_BILLING_CONCEPT_DETAIL`.
- `SOURCE`: `CMPVS00001` = constant (`PRICE_VALUE` is the number); `CMPVS00002` = catalog price (`PRICE_VALUE` is the price code; first char `P` = catalog reference). Same convention in `GCCOM_FARE_CM_PARAMETER`. At contract level the copy is `GCCOM_CONTRACTED_BLOCK_PARAM`, so a contract can carry its own value.

## How a price changes over time
- Each `GCCOM_FARE_PERIOD` row is valid `FROM_DATE`..`END_DATE`. A billing interval that crosses a change is split into one calculation per fare period (`BillingServiceData` with initial and end fare date). To go live a period needs `VALIDATION_DATE` and `PRODUCTION_DATE`; seasonal fares use `ID_SEASON`. The query that picks fare periods is not in the checkout (selection rule not verified).
- Catalog prices: `GCCOM_MASTER_PRICES` (73) and `GCCOM_MASTER_PRICES_VALUES` (19,184). A price has `COD_PRICE` (unique per currency) and a class. Value rows: `INIT_DATE`, `END_DATE`, `VALUE_PRICE`, `IND_CURRENT`. `PriceRepositoryHelper` returns values valid in the interval; with several values and the system parameter for intermediate prices on, the concept is cloned and split at the value dates, otherwise the last value is used.
- Price classes `PRCLS000xx`: 00001 fixed, 00002 reference (formula, values already stored), 00003 formula resolved at billing, 00004 curve, 00005 and 00006 resolved in the module, 00008 flexible by contracted attributes (errors BI110001..BI110004 for missing attributes). Classes 4, 5, 6 are resolved inside the calculation module, not by the helper.
- Indexation: if the concept has an index value, each price is multiplied by it and rounded to the index decimals (tables `GCCOM_PR_INDEX_*`, formulas `GCCOM_PR_FORMULA`).
- Errors: `BI100115` concept clone, `BI100116` and `BI100117` master prices.

## Code families
- Concept type `TPCONC` (`GCCOM_CONCEPT_TYPE`, 34 rows): 0002 energy, 0003 power, 0004 tax, 0005 discount adder, 0007 equipment rental or fixed price, 0008 energy complement, 0009 benefit, 0011 fees (rights), 0014 second tax type, 1005 deposit, 1006 capital, 1007 interest.
- Usage type `TPCONS` (`GCCOM_CONSUM_TYPE`): 0001 active energy, 0002 reactive, 0003 total demand, 0004 power excess, 0005 gas, 0006 water, 0007 internal network loss, 0008 sewer (sanitary base), 0014 demand on-peak, 0016 demand shoulder, 0017 demand off-peak, 0023 demand kVA, 0024 demand kW, 0025 high rate, 0026 low rate, 0027 water heating, 0028 common, 0203 power factor, 1010 injected energy, 1011 net metering, 1012 excess or credit usage. Seen without a name: 0012, 0020-0022, 0094-0099, 0148, 0162, 0163.
- Fare type `GCCOM_FARE_TYPE`: only codes in Java are `TIPTAR0002`-`0004` (electricity basic, access, deregulated) and `0006`-`0008` (gas). The values EWA really uses are database content.
- Proration `1000PROTYP`..`4000PROTYP` (`GCCOM_PRORATE_TYPE`, 4 rows).

## EWA RS-code configuration (`OUC_COMMON_ADMIN.GCCOM_RSCODE_CONFIGURATION`, 3,533 rows)
- Columns: `ID_SEGMENT` (FK `GCCOM_SEGMENT`), `ID_SECTOR`, `NATIONALITY` (FK `GCCOM_GEO_COUNTRY`), `EXCEPTIONAL_TARIFF` (FK `GCCOM_EXCEPTIONAL_TARIFFS`), `RSC_CODE`, `RSC_CODE_DESC`, `CODE_RSCODE_DESC`, `RATE_TYPE` (FK `GCCOM_RSCODE_RATE_TYPE`), `RATE_VALUE`, `IND_RATE_MIN_VALUE`, `RATE_MIN_VALUE_AMOUNT`, `IND_REDUCED`. No primary key in the dictionary.
- Lookup: `EWAGccomCMRateChargeDiffCalculations` looks it up by segment, sector and the customer's nationality (the customer comes from the payment form). The segment is the billing class of the contracted service, unless the billing-service history has a different one at the period end date (query `EWA_GET_BSH_BY_ID_BS_END_DATE`). `GccomBillingBatchMainCache.getRscodeConfiguration` caches the result and takes the first matching row.
- Charge by `RATE_TYPE`: `0001EWARRT` fixed = `RATE_VALUE` x period and proration factors; `0002EWARRT` percentage = `EWAGPLAGRE` (lease agreement) x `RATE_VALUE` / 100, with minimum `RATE_MIN_VALUE_AMOUNT` when `IND_RATE_MIN_VALUE`; `0003EWARRT` personalized = uses `EWAGPMUNCH` (municipality charge). A null global parameter raises a "not enough data" billing anomaly.
- Gaps: the Java lookup passes only segment, sector, nationality (so `EXCEPTIONAL_TARIFF` is not part of the key); no null check seen on `RATE_TYPE` when no row matches, so a missing configuration row may fail instead of raising a clean anomaly (not verified).

Not verified: lookup rows (concept types, usage types, fare types, `GCCOM_BLOCK_TYPE`), the fare-period selection query, the EWA `GCCOM_FARE` content, the SQL behind `findByIdSegmentIdSectorNationality`.
