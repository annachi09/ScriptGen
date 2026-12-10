# OUC knowledge - Enrolment / contracting: service requests (SR) (gcco/sr + gccom)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. The labels in the DB catalog tables and which codes are actually used in the data were not checked.

## What it is

- An enrolment is a **service request (SR)**: one customer request, such as a move-in or move-out, that goes through work-flow steps until it is solved or cancelled.
- All SRs live in one table, `OUC_COMMON_ADMIN.GCCOM_SERVICE_REQUEST`. The work-flow is handled in `gcco/sr` and the commercial execution in `gccom`. There is no `GCCO_*` table.

## Tables

| Table | Rows | Notes |
|---|---|---|
| `OUC_COMMON_ADMIN.GCCOM_SERVICE_REQUEST` | 562,284 | PK `ID_SERVREQ`. `SERVREQ_TYPE`, `SERVREQ_STATUS`, `ID_ACCOUNT` (-> `GCCOM_PAYMENT_FORM`), `ID_SUPPLY`, `SR_CODE`, `LINKED_SERVREQ`, `CANCEL_REASON`, `SCHEDULED_DATE`, `CREATION_SR_DATE`, `ID_GRAPH` (current work-flow step) |
| `OUC_COMMON_ADMIN.GCCOM_SERVREQUEST_TYPE` | 26 | type catalog, referenced by `SERVREQ_TYPE` |
| `OUC_ADMIN.GCCOM_SERVREQUEST_STATUS` | 31 | status catalog, referenced by `SERVREQ_STATUS` |
| `OUC_ADMIN.GCCOM_SERVREQ_CANCEL` | 7 | cancel reasons |
| `OUC_COMMON_ADMIN.GCCOM_SERV_REQ_INFO` | 4,668 | extra SR information |
| `OUC_ADMIN.GCCOM_SERVREQ_ECONOMICAL` | 129,640 | deposits and fees on the SR |
| `OUC_COMMON_ADMIN.GCCOM_SERVREQ_FIELDORDER` | 407,930 | field orders linked to the SR |
| `OUC_COMMON_ADMIN.GCCOM_CONTRACTED_SERVICE` | 4,568,944 | contracted services (see `customer_data_model.md`) |
| `OUC_COMMON_ADMIN.GCCOM_CONTRACT` | 1,553,431 | contracts |

## SR type codes (`ServiceRequestType`, EWA `CoConstants`)

- **Move and holder changes:** `SREQTYP001` move-in; `SREQTYP004` move-out; `SREQTYP003` house moving; `SREQTYP008` move-in tenant; `SREQTYP009` move-in single; `SREQTYP017` change contract holder; `SREQTYP012` name change; `SREQTYP022` disconnected change holder; `SREQTYP101` subrogation.
- **Service changes:** `SREQTYP002` add service; `SREQTYP005` facilities modify; `SREQTYP020` contract modify; `SREQTYP007` reconnect; `SREQTYP016` new deposit; `SREQTYP006` change to metered; `SREQTYP010` change to non-metered; `SREQTYP011` change to net metering; `SREQTYP018` change to postpaid; `SREQTYP019` change to prepaid.
- **Eventual services:** `SREQTYP013` install eventual non-meter; `SREQTYP014` install eventual; `SREQTYP015` disconnect eventual; `SREQTYP021` date change eventual.
- **EWA addition:** `SREQTYP023` move due to non-payment.
- **Other:** `SREQTYP201` to `SREQTYP206` cover auto-modification and "back" variants.

## SR status codes (`ServiceRequestStatus`)

- **Core:** `SREQSTA001` generated; `002` pending resolution; `003` solved; `004` cancelled; `005` in hold.
- **Pending steps:** `006` pending services; `007` pending field orders; `008` pending fees/deposits; `009` pending confirmation; `011` pending online billing; `012` pending modify contract; `013` pending simulated billing; `016` pending collection; `017` pending billing.
- **Move-out and rate:** `018` move-out billing; `019` pending final letter; `020` rate customization; `021` debt transfer.
- **Mandatory work order:** `101` mandatory OT (work order); `102` mandatory OT pending; `103` modify contract.
- **Review and resolution:** `201` to `209`, from verification and dictamen through readings review and rebilling to resolved final, resolved rejected and pending auto-confirm.

## Web actions

- Base `/wfSelectServices` (`WFSelectServicesController`): `getServiceAction`, `saveServicesList` (both call `SRUtilitiesServlet`), `getServiceAccount`, `getServicesRateType`, `srValidateSupplyRate`, `getOTData`.
- EWA adds `/wfSelectServices/ewaSaveServicesList`, `/wfSelectServices/ewaCoGetNonWaterReason` (`EwaWFSelectServicesController`) and `/nsSrSummary/ewaWfSrSummary` (`EwaWfSrSummaryController`).
- Other step controllers under `web/gcgt/contractprocesssteps/`: `selectsupply`, `selectdepositsandfees`, `selectworkorders`, `selecttariffcustomization`, `billingonlinesimulated`, `modifycontract`, `confirmcontractprocess`.
- Back-end operations in `SRUtilitiesServlet.services`: `newSRWorkFlow`, `updateSRActionStatus`, `saveConfirmAction`, `getEconomicalAction`, `saveEconomicalAction`, `getFieldOrderAction`, `saveFieldOrderAction`, `getSupplySelectionAction`, `saveSupplySelectionAction`, `managementContract`, `getcontractPrint`, `createMassiveSrService`.

## Not verified
- Which work-flow steps each SR type goes through (configured in the `GCGT_WF_*` tables, not in code).
- The catalog labels and which codes are really in use.
