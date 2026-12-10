# OUC knowledge - Billing calculation (gccom/cm)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Classes marked "inferred" were not opened by the agent (description from the class name only).

## Part 1 - the calculation-module chain

### How a concept gets its module
- Fare structure: `GCCOM_FARE_PERIOD` = a tariff period of a fare; `GCCOM_FARED_CONCEPT` = the concepts billed in that period.
- Link to the module: `GCCOM_FARE_CM` links a fare concept to its module (`ID_CALCULATION_MODULE`, `ID_TOU_SCHEMA`). Module parameters: `GCCOM_FARE_CM_PARAMETER`. Price blocks: `GCCOM_FARE_PARAMETER_BLOCKS`.
- Module definition: `GCCOM_CALCULATION_MODULE` (152 rows in PRE) has `ID_CLASS` and `CM_TYPE`. `ID_CLASS` points to `GCCOM_CALCULATIONMODULE_CLASS.NAME_CLASS` (111 rows).
- Class loading: the class is created by name from package `isf.domain.gccom.cm` (`GccomCalculator.PATH_CLASES_MC`). EWA classes sit in the same package inside `ewaouc-main`, so they load the same way.
- Other sources of modules: taxes `GCCOM_TAX_PERIOD.ID_CALCULATION_MODULE`; rate adjustments `GCCOM_RATE_ADJUSTMENT_CM`; other concepts `GCCOM_CONCEPT_CM` (`CONCEPT_CODE`, `ID_CALCULATION_MODULE`).
- Only `CM_TYPE` value found in code: `TIPOMC0015` (time-of-use).

### Chain for one billing service (`GccomCalculator.procesar`)
1. Pre-check of aggregated usage anomalies.
2. Tariff concepts: for each fare period in the billed interval, the concepts of `GCCOM_FARED_CONCEPT` run in order; then that period's min/max concepts (`GccomCMMaximunMinimun`).
3. One-time charges (`GccomCMOTC*`).
4. Rate adjustments.
5. Discard concepts: concepts of type `TPCONC0005` are re-added.
6. Taxes, last (`TaxHelper`; tax concepts `CALCULATE_ORDER` 1000).
7. Totals, then the rounding adjustment (`calcularImporteAjusteRedondeo`).
8. "Hold previous billing anomaly" check.

Per concept: a concept with a fixed amount does not run its module; the result is rounded to the concept decimals; credit-note concepts are negated; informative concepts are excluded from the total. **Any anomaly stops the rest of the chain.**
Order inside a phase = the order the concepts arrive in the request. `GCCOM_CONCEPTS_MASTER.CALCULATE_ORDER` exists but it was not verified that the request is sorted by it.

### Module classes (`isf.domain.gccom.cm`)
- Base: `GccomCalculationModuleDOMImpl` holds constants: block types `1000BLOTYP` fixed amount, `2000BLOTYP` consumption x price; proration types `1000PROTYP`..`4000PROTYP`. `GccomCMAmount` has 40 subclasses; `GccomUsageCalculationModule` 56; `GccomTaxUsageCalculationModule` is the tax variant.
- Usage and block pricing - energy: `TotalUsageCharge` (read; prices `TPCONS0001`), `TotalUsageChargeParam`, `Limited`, `Total`, `HighRate`, `LowRate`, `CommonAreas`, `WaterHeating`, `UniqueStepApp`, `UniqueStepParam`, `MinParam`, `WithHoursByDemandSteps`, `DiffProrrate`, `3PeriodUsageCharge`. Water: `WaterTotalUsage`, `WaterTotalUsageWithDwellingUnits`. By size/elevation: `ElevationBlock`, `MeterSizeBlock`, `MinimumByBlockWaterUsage`. Also `UsageInParameter`, TOU. Gas: `GasFirmUsage`, `GasInterruptibleUsage`, `GasFirmPlusInterruptibleUsage`, `GasTotalUsage`, `PenaltyGasUsageMinusDemandByDays`.
- Fixed charges (inferred): `FixPrice`, `FixPriceNoMonth`, `FixPriceQuantity`, `ProgressiveFixCharge`, `VariablePrice`, `VariableChargeBySewerType`, Domestic/NonDomestic `FixChargeBy...` (diameter, dwelling units), `FixChargeWaterByConectionDiameter`, `FixChargeFireByConectionDiameter`, `FixChargeByDisconnectionType`, `FixChargeByWorkersNumber`, `FixContractedPower`, `BonusToFixChargeByDwellingNumbers`.
- Demand and power (inferred): `ContractedDemandByPrice`, `MaximunDemandKVA`, `RatchetDemand`, `RatchetTotalDemand`, `TotalDemandFixAmount`, `3PeriodDemand`, `PriceByADMD`, `WeldingNamePlateKVA`.
- Power factor and reactive: `PowerFactor`, `PowerFactorSurcharge`, `PowerFactorPenaltyChargeOverDemand`. **EWA:** `EWAGccomCMExcessReactiveEnergy` and `...ForEntrance` (both read).
- Min/max: `MaximunMinimun`.
- Percentages, bonuses, adjustments: `PercentageByConceptGroup(Param)`, `PercentageByCheck`, `BonifAmountWithMaxMin`, `BonifPercByConceptGroupWithMaxMin`, `BonifPerdidasInvisibles`, `BonifTotalUsageCharge`, `BonusDisc`, `AdjustmentAmount`, `AdjAnnualPlanByAmount`, `AdjAnnualPlanDiscount`, `RegularizationByAmount`, `ACHeatingAdj`, `BeneficiarySubsidy` + EWA `EWAGccomCMBeneficiarySubsidy`.
- Taxes: `TaxAmount` (read; parameters `MAXIMUN`, `MINIMUN`, `FIX_CHARGE`), `TaxAmountByUsage`, `TaxAmountUniqueStepApp`, `TaxTotalUsageCharge`, `GasTaxTotalUsageCharge`.
- One-time and contract events (inferred): `OTC`, `OTCbySSAtt`, `OTCbyWRAtt`, `NewSupply`, `DepositBySupply`, `DepositExtension`, `DiameterChange`, `SiteChange`, `RightsConnectionByDwellingUnitsAndDiameter`, `WoDisconnectionFee`.
- Late payment and finance (inferred): `LPC`, `LPCFixCharge`, `LatePaymentChargeFines`, `LatePaymentChargeSurcharges`, `InstallmentInterest`, `InstallmentPrincipal`.
- Prepayment by block (inferred): `PrePaymentByBlock`, `ActivePrePaymentByBlock`, `GasPrePaymentByBlock`, `PowerPrePaymentByBlock`, `WaterHeatingPrePaymentByBlock`, `WaterVolumePrePaymentByBlock`.
- Net metering (inferred): `NetMeteringAmount`, `NetMeteringConsumption`, `NetMeteringAnnualClosure`.
- **Other EWA modules:** `EWAGccomCMRateChargeDiffCalculations` (read; prices from the RS-code configuration), `EWAGccomCMSanitaryChargeDiffCalculations` (read), `EWAGccomCMTotalUsageChargeDiffProrrate`, `EWAGccomCMRateGarbageBagReduction`, `EWAGccomCMFixPriceForAdministrativeFee`.
- Not modules (same folder, helpers/special cases): `GccomBackDateUsage`, `GccomEstimated`, `GccomLastCycleEstimationUsage`, `GccomBCC`.

Not verified: which classes are registered in `GCCOM_CALCULATIONMODULE_CLASS` (rows not read), `CM_TYPE` values other than `TIPOMC0015`, concept ordering.
