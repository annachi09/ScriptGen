# OUC knowledge - One-time charges (OTC)

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. All tables are in `OUC_ADMIN`. Row counts are PRE snapshot. Related: `billing_fare_structure.md` (OTC reuses the fare calculation-module structure), `contract_request_movein_flow.md` (move-in charges).

A one-time charge is a **catalog of charge types with priced periods**. Charges are created online by the process that needs them, or in bulk through a lot file, and become an **off-cycle bill** (`TIPFAC0004`).

## Tables and keys
| Table | Rows | Content |
|---|---|---|
| `GCCOM_CONCEPT_ASSOCCHARGETYPE` | 262 | Charge type. PK `ID_ONETIME_CHARGE`. `NAME`, `COD_CONCEPT_MASTER`, `ID_SERVICE_PROVIDER`, `BILLING_CYCLE`, `IND_MODIFY_PRICE`, `IND_OFFERED_ONLINE`, `ID_CURRENCY`, `EFFECTIVE_DATE`, `DUE_DATE`. Maintenance operations `newOTC`, `modifyOTC` |
| `GCCOM_ONETIME_PERIOD` | 254 | Priced period. PK `ID_ONETIME_PERIOD`. `ID_ONETIME_CHARGE`, `ID_CALCULATION_MODULE`, `INITIAL_DATE`, `DUE_DATE`, `VALIDATION_DATE`. Operations `newOTCPeriod`, `modifyOTCPeriod` |
| `GCCOM_ONETIME_CM_PARAMETER` | 255 | `COD_CALCULATION_MODULE_PARAM`, `PARAM_VALUE` |
| `GCCOM_ONETIME_PARAMETERS_BLOCK` | 12 | `FROM_RANGE`, `END_RANGE`, `BLOCK_TYPE`, `PRICE_VALUE` (same structure as a fare) |
| `GCCOM_ONETIME_RATE_AREA` (60), `GCCOM_CHARGE_USAGE_UNIT` (3) | | other |
| `GCCOM_ONETIME_ASSOC_REFERENCE` | 463,191 | **Bill link.** `ID_BILL`, `REFERENCE_TYPE`, `ID_REFERENCE`, `REF_AMOUNT`; ties the generated bill to its cause, for example `1600REFTYP` for a charge lot |
| `GCCOM_LOT_CHARGES_TOBILL` | 5 | Lot. PK `ID_LOT_CHARGE`, `COD_LOT`, `STATUS`, `BILLING_CYCLE`, `RECEPTION_DATE` |
| `GCCOM_CHARGES_TOBILL` | 102,936 | Charge in a lot. PK `ID_BILL_CHARGE`, `ID_LOT_CHARGE`, `STATUS`, `COD_CONCEPT`, `ID_CONTRACTED_SERVICE`, `ID_ACCOUNT`, `ID_ADDRESS`, `CHARGE_AMOUNT`, `PRICE_VALUE`, `BILLING_DATE` |
| `GCCOM_HIST_CHARGES_TOBILL` (326,771), `GCCOM_HIST_CHARGE_LOT` (0) | | history |
| `GCCOM_CHARGE_PROCESSING_STATUS` | 7 | status catalog |

Calculation module classes: `GccomCMOTC`, `GccomCMOTCbySSAtt`, `GccomCMOTCbyWRAtt`.
Lot status codes (`CHASTA`): `1000` loaded, `2000` pending process, `3000` processed, `4000` anomalous or error, `6000` in batch process.

## How an OTC is created
**Online:** class `GccomCalculateOneTimeCharge`, operations `calculateBillCharges`, `calculateOneTimeChargewithTaxes`, `calculateOneTimeChargewithoutTaxes`, `calculateOneTimeChargewithTaxesAndConformBilling`. `confirmOneTimeCharge` runs in `GccomConformOneTimeCharge`.
Callers: move-in charges (`MoveInService.createCharges`), deposits (`DepositsBillingHelper`), installment / debt transfer / budget plan helpers, net-metering annual closure, reconnection charge (`AutomaticReconnectionHelper`), irregularity quantification (`IrregularityBillingHelper`), work-request quotation (`EwaOucQuotationHelper`, `EwaOucWorkRequestHelper`), generator rental (`EwaGeneratorOtcBillingCalculationService`), sale orders (`CalculateOtcBySaleOrderService`).
Calculation: the charge is priced from the period and its CM, taxes are added by component, lines are returned. The `...AndConformBill` variant also conforms the bill.

## How it becomes a bill
`GccomConform` creates the bill as off-cycle (`TIPFAC0004`) through `calculateOneTimeChargewithtaxesAndConformBill`. The bill then follows the normal notice and collection chain. Links: `GCCOM_ONETIME_ASSOC_REFERENCE` and `GCCOM_BILLING_CONCEPT.ID_ONETIME_CHARGE`. Specific bill types: `TFGEN00004` fees, `TFGEN10006` deposit, `TFGEN30010` budget plan quota.

## Batches
- `INCMSBID20` (`GccomReceiveOTCLotFileMain`): receives and loads the lot file into `GCCOM_LOT_CHARGES_TOBILL` and `GCCOM_CHARGES_TOBILL`. The service `chargelotBilling` (`GccomChargelotBilling`) does the same for an online upload.
- `INCMSBID25` (`GccomOTCLotProcessBatchMain`, helper `GccomOTCLotProcessHelper`): takes lots from `GccomExtractorOTCLotHelper.lotChargeSearch`, sets them `6000CHASTA`, builds the request per lot or charge and runs `calculateOneTimeChargewithtaxesAndConformBill`. Lot becomes `3000CHASTA` when processed, `4000CHASTA` when anomalous or in error. Respects the contracted service billing lock (`CMLOCTY001`, entity `CMLOCEN001`). Bills are off-cycle (`TIPFAC0004`) linked with reference `1600REFTYP`.

## Not verified
- Which of the charge status codes 1000 to 6000 apply to the lot and which to the individual charge.
- The file format `INCMSBID20` reads.
- The labels of the 7 `GCCOM_CHARGE_PROCESSING_STATUS` rows.
