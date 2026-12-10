# OUC knowledge - Taxes, rounding and billing anomalies (gccom tax / anom)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Message texts of BI codes are in bundles that are not in the checkout, so only the raising class is given.

## Taxes and VAT (`OUC_ADMIN`)
| Table (PRE rows) | Columns / meaning |
|---|---|
| `GCCOM_TAX` (1) | `ID_TAX`, `TAX_CODE`, `COD_CONCEPT`, `TAX_RATE`, `TAX_LEVEL`, `TAX_TYPE`, `COD_TAX_UTIL_TYPE`, `EFFECTIVE_DATE`, `DUE_DATE` |
| `GCCOM_TAX_PERIOD` (2) | `ID_TAX`, `ID_CALCULATION_MODULE`, `INITIAL_DATE`, `DUE_DATE`, `VALIDATION_DATE`, `PRODUCTION_DATE` - which module calculates the tax and when |
| `GCCOM_TAX_PARAMETERS_BLOCK` (2), `GCCOM_TAX_CM_PARAMETER` (6) | rate/tier blocks and module parameters per tax period (same `SOURCE` convention as fares) |
| `GCCOM_TAX_UTILITY_TYPE` (2), `GCCOM_TAX_UTILITY_TYPE_GROUP` (3), `GCCOM_TAX_UTIL_TYPE_RELATION` (3) | tax concept groups; a concept carries `COD_TAXUTILTYPE_GROUP`; the relation table says which groups feed which tax type |
| `GCCOM_TAX_ON_TAXES` (0) | a tax whose base includes another tax |
| `GCCOM_SUPPLY_TAXDIST` (682,928) | `ID_SUPPLY`, `ID_TAX_DISTRICT`, `EFFECTIVE_DATE`, `DUE_DATE` |
| `GCCOM_TAXDISTRICT_TAXES` (506), `GCCOM_TAX_DISTRICT` (506) | |
| Exemptions | `GCCOM_TAXED_EXEMP_RELATION` (4: `ID_TAX`, `ID_BILLINGCLASS`, `ID_SECTOR`, `EXEMPTED_PERCENTAGE`, `EXEMPTION_REASON`), `GCCOM_EXEMPTION_CERTIFICATE` (0), `GCCOM_EXEMPTION_REASON` (6) |
| On the bill | `GCCOM_BILLING_CONCEPT` (`ID_TAX`, `CALCULATION_BASE`, `EXEMPTED_BASE`, `EXEMPTION_REASON_CODE`), `GCCOM_TAX_BILLINGCONCEPT` (links a charge to its tax row) |

PRE has one tax with two periods; the real VAT rate is not verified.

How the base is built (`GccomCMAmount.baseCalculateTax`): a calculated concept counts when (a) it is not itself a tax, is taxable (`IND_TAXABLE`) and its tax group is related to the tax's type, or (b) it is a tax listed as part of the base (tax on tax). In both cases the concept interval must overlap the tax interval; the base is prorated by days of overlap and summed. Then the exemption: base x (100 - exemption) / 100 (the exempted part is kept as `calculationBaseAppl`). Then the tax blocks are applied (`intervalApplyUpToTheLimit`). Usage-based tax classes (`GccomCMTaxTotalUsageCharge` etc.) need parameters `MAXIMUN`, `MINIMUN`, `FIX_CHARGE`; a missing one raises a "no sufficient data" anomaly.
A tax is skipped when: the concept is not taxable; its tax group is not related to the tax; dates do not overlap; the exemption is 100%; or (usage-based variant) the usage type is absent (a zero detail row is written).
Not verified: the query that decides which taxes enter the request (supply tax district, validity dates, exemption lookup).

## Rounding
- System parameter `DECIMALSIZ`: `VALUE1` = rounding concept code (AJREDON), `VALUE2` = previous-rounding concept code (AJREDONPRV), `VALUE3` = 1 activates.
- Decimals: `GCCOM_CURRENCY.CONCEPT_DEC` per concept, `BILL_DEC` for the bill; both half-up.
- Adjustment = bill total rounded at `BILL_DEC` minus the same total rounded at `CONCEPT_DEC`; it becomes a non-taxable, non-prorated concept (`calcularImporteAjusteRedondeo`).
- Previous adjustment: when active and not a simulation, the prior bill's adjustment is reversed with AJREDONPRV; stored in `GCCOM_PAYMENT_FORM.LAST_ADJ_RND` or `GCCOM_CONTRACTED_SERVICE.LAST_ADJ_RND`; set on conform, zeroed otherwise.
- Rebilling: adjustment computed on the new total minus the disputed bill's non-associated concepts.
- Errors: 13 (simulating rounding for prepayment, `GccomCalculator`), -3 and -16 (insert concept / detail, `GccomBillRoundingHelper`).

## Billing anomalies raised during calculation (`OUC_ADMIN`)
| Table (rows) | Columns |
|---|---|
| `GCCOM_ANOMALOUS` (1.39M) | `ID_ANOMALOUS`, `ANOMALOUS_STATUS`, `ID_BILLING_SERVICE`, `ID_ITEM_TO_BILL`, `ID_BILL`, `BILLING_DATE`, `DETECTION_DATE`, `RESOLUTION_DATE`, `RESOLUTION_TYPE`, `IND_RECALCULATE`, `EXPECTED_AMOUNT` |
| `GCCOM_ANOMALOUS_HIST_STATUS` (24M), `GCCOM_ANOMALOUS_STATUS` (9) | history and lookup |
| `GCCOM_ANOMALY` (19) | `ANOMALY_COD`, `IND_SYSTEM_ANOMALY`, `COD_GROUP` |
| `GCCOM_BILL_ANOMALY_COMPANY` (56) | per company and sector |
| `GCCOM_ANOMALY_PARAM` (4,728) | `IND_DETECTABLE`, `IND_STOP_BILLING`, `ANOM_BILL_TYPE`, `LEVEL_ANOM_DEF_TYPE`, `ID_SEGMENT`, `ID_CONTRACTED_SERVICE` |
| `GCCOM_ANOMALY_GROUP` (6), `GCCOM_ANOMALY_MOTIVE` (29), `GCCOM_ANOM_RESOLUTION_TYPE` (15) | |

Code families: there is **no TIPAN***; the anomaly type is the `ANOMALY_COD` text code.
- **Status `ESTAN00001`..`00009`**: 01 pending without bill, 02 pending billed, 03 solved without billing, 04 solved and billed, 05 solved after review, 06 sent to batch resolution, 07 recalculating in batch, 08 resolved by batch recalculation, 09 exception during batch recalculation.
- `ANOM_BILL_TYPE`: `TFACA00000` billable, `00001` not billable, `00002` billable estimated. Priority: `TIPPRI0001` high, `0003` medium, `0002` low.
- Do not confuse `ESTAN` with `ANMSTA` (usage anomalies).
- `ANOMALY_COD` values in code (meaning from constant names): `OUTRAMOUNT` amount out of range; `NOSUFBIPER` insufficient billing period; `PRBIEXCEPT` previous anomalous service pending; `HOLDPREVBI` pending confirmation; `NOSUFDATFO` not enough data; `MXUS` maximum usage; `DMAX` maximum demand; `ZCUR` zero bill note; `INACTCONTS` inactive contracted service; `SEASONRATE`; `THRUSGEXC` usage threshold exceeded; `POORPWF`, `POORPWFGRP` poor power factor; `NMONTHSGRP`, `PERCVALGRP`; `DIFFDATES` different bill and read dates; `CURVEUSG`, `CURVEDMND`; `MASSPREVBI` pending previous hierarchy billing.
- Raised in `comprobarAnomalia`: returns 1 not billable, 2 billable, 3 billable estimated, 4 stop billing, 5 no anomaly. Six anomalies have a dedicated class, the rest go through `GccomDetectBillAnomalyHelper`. Detection is skipped when anomalies are ignored, or for temporary supplies unless the service is being dropped; "not enough data" is always checked. Check parameters: `MINBILLPER`, `MAXBILLPER`, `PRBILLSNUM`, `HIGHPERC`, `LOWPERC`, `MINDAYDROP`, `ZEROAMOUNT`, `ESTIMATUSG`, `NMONTHS`.

## Error codes
`BI5000xx` and the class that raises each: 500001/500002 module without usage types or usage type not found (`TotalUsageChargeParam`); 500003 one-time charge; 500004 bulk vs curve (`DifferentBulkAndCurve`); 500005, 500006, 500028-500031 concept preparation; 500007/500008 amount out of max/min; 500009/500010 usage out of limits; 500011/500012 maximum power; 500013/500014 amount out of limits; 500015 inactive contracted service; 500016-500018 insufficient period; 500019 anomalous service pending; 500020 pending confirmation; 500021 zero bill note; 500022/500023 base for a charge missing; 500024-500027 `GccomCalculator`; 500033/500034 `GccomUsageCalculationModule`; 500032 and 500035 declared, unused.

`BI1*` (names from constants): 100014-100030 master prices and curve loading (14 no index value, 17 master price not found, 19 different currency, 20-22 date/time/price format, 23 master price period, 25/26 minute and hour rules for curves, 27 override, 28 hole in values, 29 file validation, 30 erroneous curve code); 100037-100059 formulas (38 query system, 39 formula, 40 parentheses, 41 decimals, 42/43 variables, 44 not a number, 45 null value, 49 syntax, 50/51/137 request, 52-58 formula create/update/delete/exists/recalculate/insert, 59 invalid sale date); 100066-100112 index and variable maintenance (lock, insert, update, delete of index, daily, monthly, variable and formula values); 100115-100117 concept clone, master prices, master price values; 100119-100136 Reuters and BlueNext index feeds (FTP, file format, processing); 100161-100176 (161 no tariffable MP, 162 not calculated, 163 no TOU concepts, 164 concepts without schema, 165 curve interval size, 166 incomplete curve, 167 schema configuration, 168 bad schema on day, 169 fare not found, 170 save usage, 171 update aggregated usages, 172 update item-to-bill status, 173 date modified, 176 price); 110001-110004 flexible price attribute errors; 110010 incompatible currency.

Not verified: message texts; which `ANOMALY_COD` values exist in the 19 rows; the generic detector's exact rules; the tax request query. The BI5000xx class mapping comes from where each constant is used.
