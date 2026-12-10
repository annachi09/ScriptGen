# OUC knowledge - New supply: work requests, quotation, infrastructure fee (gctm/ns)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. All tables below are in `OUC_ADMIN`.

## What it is

- A work request (WR) is a request for a new supply or connection, stored in `OUC_ADMIN.GCGT_NS_WORK_REQUEST` and moved through a configurable work-flow.
- It is **not** the commercial service request (`GCCOM_SERVICE_REQUEST`, see `enrolment_service_requests.md`).
- EWA changes the base flow mainly through the quotation, infrastructure fee and EAM interface classes under `ewaouc/domain/gctm/ns/`.

## Tables

| Table | Rows | Notes |
|---|---|---|
| `GCGT_NS_WORK_REQUEST` | 45,231 | PK `ID_WORK_REQUEST`. `COD_WORK_REQUEST`, `COD_TYPE` (-> `GCGT_NS_TYPE`), `COD_STATUS` (-> `GCGT_NS_STATUS`), `MODE_WR`, `ID_GRAPH` (current work-flow step), `ID_SECTOR_SUPPLY`, `ID_REQUEST_CUSTOMER`, `ID_OWNER_CUSTOMER`, `ID_WR_ASOC` (linked WR, e.g. the water and electricity WRs of the same project) |
| `GCGT_NS_WR_ATTRIBUTE` | 125,821 | WR attributes |
| `GCGT_NS_TYPE_ATTRIBUTES` | 83 | attributes per WR type |
| `GCGT_NS_REQUEST_BUDGET` | 31,977 | quotation: `ID_WORK_REQUEST`, `IMP_BUDGET`, `COD_STATUS`, `IND_APPROVED`, `IND_REBATE_APPROVED`, `ID_PAYMENT_FORM` |
| `GCGT_NS_INFRA_FEES` | 9,309 | infrastructure fee, linked to the WRs through `ID_WR_ELEC` and `ID_WR_WATER` |
| `GCGT_NS_INFRA_FEES_STATUS` | 6 | fee status catalog |
| `GCGT_NS_TYPE` | 27 | WR type catalog |
| `GCGT_NS_STATUS` | 71 | WR status catalog |
| `GCGT_NS_MODE_WR` | 2 | WR mode catalog |

## WR type codes
- Seen in code (`InfrastructureFeeHelper`): `TYPENS0100` (ENC), `TYPENS1001` (EMH), `TYPENS1004` (EAL), `TYPENS1005` (ESP). The other types and all labels are in `GCGT_NS_TYPE`.

## WR status codes
- Seen in code: `STATUS0043` quoted; `STATUS0065` pending quotation; `STATUS0E03` capital contribution (CC) prepared; `STATUS0E06` CC prepared meter-only; `STATUS0E05` CC paid; `STATUS0E07` CC paid meter-only; `STATUS0E08` work in progress; `STATUS0E09` pending customer action; `STATUS0E10` pending customer readiness; `STATUS0E11` EWCD water approval; `STATUS0E38` EWCD electricity approval; `STATUS0E39` supplies update; `STATUS0E52` meter installed; `STATUS0E53` cost estimation; `STATUS0E59` infrastructure fee check.
- Base codes seen in code: `STATUS0001` alta (registered); `STATUS0070` work award; `STATUS0098` cancel WR; `STATUS0099` WR closed.
- The full list is in `GCGT_NS_STATUS` (71 rows).
- Budget status `EVALST0004` = evaluation rejected.
- Fee status codes: `FEESTATU01` total payment; `FEESTATU02` first payment; `FEESTATU03` second payment; `FEESTATU04` third payment.

## Flow: request -> quotation -> infrastructure fee
1. **Request:** `nsNewWorkRequest` (`GcgtNsWorkRequestMaintenance`, `GcgtNsWorkRequestMaintenanceServlet`) creates the WR and starts its work-flow.
2. **Quotation:** `getInitialNewQuotation`, `calculateTotalQuotation`, `saveNewQuotation` produce the quotation in `GCGT_NS_REQUEST_BUDGET`. EWA's `EwaOucQuotationHelper.calculateBillingConcepts` and `EwaQuotationPaymentHelper` extend the base `QuotationHelper`.
3. **Rebates:** `saveRebatesService` and `approveRebatesService`.
4. **Rejection:** `EwaOucBudgetRejectAction` handles a rejected quotation.
5. **Fee creation:** `InfrastructureFeeHelper.createInfraestructureFee` inserts the fee in `GCGT_NS_INFRA_FEES` with status `FEESTATU02`. It can be a single payment (`IND_ONE_PAYMENT`) or up to three instalments (`FIRST_AMOUNT`, `SECOND_AMOUNT`, `THIRD_AMOUNT`).
6. **Fee payment:** `paidFeeAmount` adds to `PAID_AMOUNT`. When it reaches the first amount the status moves to `FEESTATU03`; when it reaches first plus second, to `FEESTATU04`. Each move calls `changeWorkRequestStatus`.
7. **WR step change:**
   - Fee at `FEESTATU04` and WR at `STATUS0E59` -> WR moves to `STATUS0E05` (paid), or `STATUS0E07` for meter-only.
   - Fee at `FEESTATU01` and WR at `STATUS0E10` -> WR moves to `STATUS0E11` for types `TYPENS1005` and `TYPENS0100`, to `STATUS0E38` for `TYPENS1001`, and to `STATUS0E39` for `TYPENS1004`.
8. **Card payments batch:** `EwaCreditCardPaymentsBatchMain` applies the same `FEESTATU04` + `STATUS0E59` check.
9. **EAM interface:** `EwaOucCreateProjectAction` sends the commercial project data to the EAM system, only if EAM is enabled.

## Web actions
- `/budgetGeneration`: `getInitialNewQuotation`, `calculateTotalQuotation`, `getWorkRequestMaterialInfoService`, `saveNewQuotation`.
- `/budgetDetail`: `NsGetQuotationByWr`, `NsGetMaterialByQuotation`, `GetChargeAccountByWorkRequest`.
- `/rebateBudget` (rebates); `/peopleSettlementsWRPayment`; `/gccomnotemaintenance`.
- Back-end WR operations in `GcgtNsWorkRequestMaintenanceServlet.services`: `nsNewWorkRequest`, `nsModifyWorkRequest`, `nsPrintWorkRequest`, `nsEndingTask`, `updateNsAttributes`.
- `ewaouc-web-client` has no controllers under `web/gctm/ns`.

## Not verified
- The labels of the type, status and fee-status codes (catalog tables).
- Whether `EwaOucQuotationHelper` and `EwaQuotationPaymentHelper` are in use. No other Java class references them, so selection may be by DB or runtime configuration.
- The `GCGT_WF_*` steps that move a WR between statuses (configured in the database).
