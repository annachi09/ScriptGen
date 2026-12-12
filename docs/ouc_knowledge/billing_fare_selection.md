# OUC knowledge - How a fare (tariff) is chosen for a billing service, and where it changes later

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot. The selection queries are in the query system, which is not in the checkout. Related: `billing_tariffs.md`, `relations_entities_deep.md`, `contract_request_types.md`.

**A fare is not derived automatically when the billing service is created.** It is a choice made in the service-request (SR) selection step, filtered by rules, and stored on `GCCOM_BILLING_SERVICE.ID_FARE`. The EWA code does not change the selection, only the billing-service parameters afterwards.

## How a fare is chosen at move-in or add-service
1. **Candidate fares (`EnrolmentServiceHelper`):** most types use query `CoSrServiceFares(idSupply, idAddress, idCurrency)`. `CHANGE_TO_PREPAID` / `CHANGE_TO_POSTPAID` use `CoSrServiceFaresBySrt(idSectorSupply, serviceRateType, idCurrency)`. SQL not visible.
2. **Offered service -> fare:** `OUC_ADMIN.GCCOM_OFFERED_SERV_FARE` (26 rows): `ID_OFFERED_SERVICE`, `ID_FARE`. The offered service comes from the service rate type: `GCCOM_SERVICE_RATE_TYPE.ID_OFFERED_SERVICE`; the rate type from `GCCOM_SECTOR_SUPPLY.SERVICE_RATE_TYPE`.
3. **Billing class (segment) -> fare:** `OUC_ADMIN.GCCOM_RATE_BILLING_CLASS` (3,970 rows): `ID_SEGMENT`, `ID_FARE`.
   - `ManagementContractServiceHelper` requires the pair (CS `BILLING_CLASS`, `ID_RATE`) to exist here, otherwise raises **`ERR_FARE_BILLING_CLASS`**. A main service of type VAP is excluded (no segment).
   - The segment (`GCCOM_SEGMENT`, 443 rows) comes from the SR document, or by default from `GCCOM_SECTOR_SUPPLY.ID_BILLING_CLASS`.
   - `GCCOM_SEGMENT_GROUP_PLACE` (262 rows) links a place type (`GCCOM_PLACE_TYPE`, 259) and a segment group (`GCCOM_SEGMENT_GROUP_TYPE`, 24) to a segment; it validates the choice for non-utility and sanitary services.
4. **Attribute rules:** `validateRateAttributes` compares supply attributes with `OUC_ADMIN.GCCOM_RATE_ATTRIBUTES` (`ID_FARE`, `COD_ATTRIBUTE`, `MIN_VALUE`, `MAX_VALUE`, `ATTRIBUTE_VALUE`), read by query `CoGetRateAttributesGroupByCodAttribute`. **0 rows in the snapshot.**
5. **Exceptional tariffs:** `GCCOM_RATE_EXCEPTIONAL_TARIFFS` (29 rows: `ID_FARE`, `COD_EXCTARIFF`) restricts which fares fit an exceptional tariff.
   - For tenant and holder-change types, if the old fare is not in the list for the account's default `COD_EXCTARIFF`, the fare is **reset to 0** and must be chosen again. Same reset for CHANGE_TO_POSTPAID / PREPAID.
   - `GCCOM_EXCEPTIONAL_TARIFFS` (10 rows) is the catalog; `GCCOM_PAYMENT_FORM_TYPE.COD_EXC_TARIFF` gives the default per account type.
6. **Selection and storage:** the user or SR document supplies `ID_FARE` (`billingServiceRequest.getIdFare`). `ContractedServiceEntity.createBillingService` and `BillingServiceEntity` store it in `GCCOM_BILLING_SERVICE.ID_FARE`. Rate customization step: `saveRateCustomizationAction` (`GccoSRSelectTariffCustomization`). **Currency check:** `GCCOM_PAYMENT_FORM.ID_CURRENCY` must equal `GCCOM_FARE.ID_CURRENCY`.
7. **RS code:** `OUC_COMMON_ADMIN.GCCOM_RSCODE_CONFIGURATION` (3,533 rows): `ID_SEGMENT`, `EXCEPTIONAL_TARIFF`, `RSC_CODE`, `RSC_CODE_DESC`, `RATE_TYPE`, `RATE_VALUE`, `IND_RATE_MIN_VALUE`. `GCCOM_RSCODE_RATE_TYPE` (3 rows) is the catalog for `RATE_TYPE`. Chosen by segment, sector and the customer's nationality (`GCCD_RELATIONSHIP.NATIONALITY`) via `GccomBillingBatchMainCache.getRscodeConfiguration`. `EwaBillingServiceHelper` (EWA) reads it when saving billing service attributes; if `RATE_TYPE` is not `FIX_CHARGE` it synchronizes attribute parameters (`sincronizeAttributeParameter`). `EWAGccomCMRateChargeDiffCalculations` uses it for the rate charge difference. The expansion of "RS" is not in the code.

## Where the fare is changed later
- **Management of contract** (`managementContract`, `ManagementContractServiceHelper.manageContract`) for SR types CONTRACT_MODIFY, CHANGE_TO_METERED, CHANGE_TO_NON_METERED, CHANGE_TO_NET_METERING, FACILITIES_MODIFY. It compares `GCCOM_BILLING_SERVICE.ID_FARE` with the new `ID_RATE`.
- **History before the change:** a snapshot is written to `OUC_ADMIN.GCCOM_BILLING_SERVICE_HIST` (3,113,456 rows: `ID_BILLING_SERVICE`, `ID_FARE`, `FROM_DATE`, `END_DATE`, `COD_MODIFY_MOTIVE`, `ID_EMPLOYEE`). For corrections it writes `GCCOM_BILLING_SERVICE_CORR` (34,442).
- **Prepaid / postpaid switch:** fare list rebuilt by service rate type.
- **Account type change** (`GccomPaymentFormHelper.modifyRscCode`, when `COD_TYPE` changes): calls `manageContract` to adjust the CS.
- **Automatic modification:** `SREQTYP202` (AUTO_MODIFICATION, MOW exceptional tariff) generates the SR via `newAutoModificationServiceRequest`.

## Not verified
- SQL of `CoSrServiceFares` and `CoSrServiceFaresBySrt`.
- Whether the `GCCOM_OFFERED_SERV_FARE` and `GCCOM_RATE_BILLING_CLASS` joins are exactly as described (the code only shows them used by the checks above).
- The expansion / meaning of RS.
- Useful read-only DB check: fare history of one service = `GCCOM_BILLING_SERVICE_HIST` by `ID_BILLING_SERVICE`, ordered by `FROM_DATE`.
