# OUC knowledge - Subsidies and benefits (gccom benefits + EWA subsidy)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Summary level: the inbound IGA message handler, the wallet activation caller, `INCMSCCD04` and `INCMSRMD400` were not traced in detail.

In EWA "subsidy" is **three separate mechanisms**:
1. **Benefits and beneficiaries** (base product): benefit definition + registered beneficiary + a calculation module that turns it into a credit on the bill.
2. **Exceptional tariff** (`COD_EXCTARIFF` on the contracted service): driven by requests from an external system called **IGA**.
3. **Subsidy wallet**: a per-account credit balance.

## Tables (PRE rows)
| Table | Key columns |
|---|---|
| `OUC_ADMIN.GCCOM_BENEFIT` (2) | PK `ID_BENEFIT`; `BENEFIT_TYPE`, `BENEFIT_SCOPE`, `APPLICATION_MODE`, `ID_RATE_ADJ`, `FROM_DATE`, `TO_DATE`, `IND_DOC_REQUIRED`, `IND_ADJ_BY_BENEF_DATES`, `ID_AGENCY`, `AGENCY_PAYMENT_TYPE`, `REFUND_TYPE`, `IND_ACTIVE` |
| `GCCOM_BENEFICIARY` (42,575) | PK `ID_BENEFICIARY`; `ID_BENEFIT`, `ID_PAYMENT_FORM`, `ID_CONTRACTED_SERVICE`, `FROM_DATE`, `TO_DATE`, `IND_PENDING_DOC`, `IND_ALERT`, `ALERT_DAYS`, `IND_ACTIVE`, `DROP_DATE`, `VALUE` |
| `GCCOM_BENEFIT_CONCEPT` -> `GCCOM_BENEFIT_CM` -> `GCCOM_BENEFIT_CM_PARAMETER` (42,575 each) | one chain per beneficiary: concept (`COD_CONCEPT`), its calculation module, its parameters (`COD_CALCULATION_MODULE_PARAM`, `PARAM_VALUE`, `SOURCE`); `GCCOM_BENEFIT_PARAM_BLOCKS` empty |
| `GCCOM_BENEFIT_DOC` (0) | `ID_BENEFIT`, `COD_DOCUM_TYPE`, `IND_MANDATORY` |
| `GCCOM_BENEFICIARY_SUBSIDY` (994,892) | the EWA ledger: `ID_PAYMENT_FORM`, `ID_BILL`, `ID_BILLING_PERIOD`, `YEAR`, `ID_BENEFIT`, `TOTAL_PERIOD_AMOUNT`, `APPLIED_PERIOD_AMOUNT`, `SUM_PENDING_AMOUNT`, `COUNT_BP`, `IND_REBILLING` |
| Lookups | `GCCOM_BENEFIT_TYPE` (5), `_SCOPE` (3), `_APPL_MODE` (2), `_REFUND_TYPE` (2), `_AG_PAYM_TYPE` (2) |
| `OUC_COMMON_ADMIN.EWA_GCCOM_SUBSIDY_REQUEST` (1.08M) | `ID_PAYMENT_FORM`, `ID_RELATIONSHIP`, `SUBSIDY_CODE`, `REASON`, `APPLICATION_DATE`, `ID_SUPPLY`, `ID_SR_OUT`, `ID_SR_IN`, `IND_PENDING`, `IND_PROCESSING`, `LAST_ERROR`, `RETRY_COUNT` |
| `EWA_GCCOM_SUBSIDY_INFORMATION` (214,712), `_HIST` (279,486) | `ID_PAYMENT_FORM`, `CPR_NO`, `IND_ACTIVE_CONTRACT`, `IND_RESIDENTIAL`, `IND_POOR_FAMILY`, address fields; history adds `IGA_CODE`, `ID_EXTERNAL_MESSAGE` |
| Wallet (0 rows in PRE) | `EWA_GCCOM_SUBSIDY_WALLET` (`ID_WALLET`, `ID_PAYMENT_FORM`, `IND_ACTIVE`, `BALANCE`), `_WALLET_HIST`, `_WALLET_MOVEMENT` (`MOVEMENT_TYPE`, `AMOUNT`, `ID_BILLING_PERIOD`, `ID_REMAINING`, `ID_NOTICE`), `_MOVEMENT_TYPE` |

## Registration and approval
- `BeneficiaryManagementServiceHelper.saveBeneficiary`: benefit must not be global scope (`BENSC00001`); beneficiary dates inside the benefit validity; a beneficiary already holding the benefit is rejected; row inserted into `GCCOM_BENEFICIARY`; `IND_PENDING_DOC` from the benefit's required documents (`BeneficiaryDocumentationHelper.isPendingDoc`); for individual benefits of type bill adjustment or annual plan the concept and module parameters are saved; for offset type an offset is saved.
- EWA path `addBeneficiaryToPaymentForm`: beneficiary created from the account, valid until the benefit end date, no pending documents; `GCCOM_PAYMENT_FORM.ID_BENEFIT` points to the benefit.
- **No approval status or workflow** found for beneficiaries; the only gate is documentation: a bill adjustment is included only if documents are not required or none are pending (`GccomConceptsPreparation.validateBenefitPendingDoc`).
- Bulk load: `ImportBeneficiaryService`, actions N (insert), M (modify), D (delete).
- **Exceptional-tariff subsidy via IGA.** Outbound `EwaIGAInterfaceHelper.evalAccount` (system code IGA) sends 98 activation, 99 deactivation, 97 address change, 19 resend (when the poor-family flag is removed); residential accounts only, operation `SEND_ACTIVATION` / `SEND_DESACTIVATION` / `UPDATE`. Inbound `SubsidyHelper` (EWA: `EwaSubsidyHelper`): requests in `EWA_GCCOM_SUBSIDY_REQUEST` change `COD_EXCTARIFF` on the electricity, water and sanitary contracted services through automatic modification service requests, reason `SUBSIDY_FARE_MOD`. Subsidized accounts of the same customer first go to `EXCTARIF00`. Request reason 03 (customer deceased) with `EXCTARIF00` is special-cased. Not located: the code that inserts the inbound requests.

## How it is applied (`EWAGccomCMBeneficiarySubsidy`, a negative concept)
- Per-period credit = concept parameter `PRICE` x number of billing periods since the latest of: beneficiary start date, earliest contracted-service start date, 1 January of the year.
- Cap and carry-forward: credit capped by the total of concepts already calculated on the bill; the unapplied part carries forward in `SUM_PENDING_AMOUNT` within the same year; stored in `GCCOM_BENEFICIARY_SUBSIDY`.
- Rebilling: recalculated from the disputed bill's amount for the same concept. Simulated billing: recomputes, stores nothing.

## Code families
- Benefit type `BENTY`: 00001 bill adjustment, 00002 prepayment pay, 00003 offset, 00004 program, 00005 annual plan. Scope `BENSC`: 00001 global, 00002 collective, 00003 individual. Mode `BENAM`: 00001 recurrent, 00002 one-off. Refund `BENRT`: 00001 to agency, 00002 to customer. Agency payment `BENAP`: 00001 immediate, 00002 payment commitment.
- Exceptional tariff `EXCTARIF`: 00 none, 01 subsidy, 02 exceptional subsidy, 03 special tariff, 04 zero tariff, 05 distilled water, 06 non-subsidized.
- Wallet: movement type `WALMOV0001` credit, `WALMOV0002` debit; remaining-amount type `2500RAMTYP`, status `ESTSOB0001`.

## Batches
- `EWASSWAL01` (`EwaGccomSubsidyWalletBatchMain`): runs only on the first day of a billing period; credits each wallet that was active on that date and not yet credited for that period with parameter `WALLETAMNT VALUE1`; writes a `WALMOV0001` movement. At notice generation `evalBalanceAndApplyToNotice` applies the lower of the balance and the subsidized debt.
- `INCMSCCD04` (`GccomGenerateAlertFromBeneficiaryBatchMain`): generates alerts from beneficiaries (only the name was read). `INCMSRMD400` (`RefundEnergyAssistanceCreditsBatchMain`): "Benefits, Refunds to agency" (not read).

## Error codes
`BE000001`-`000008` benefit validation (invalid id, overlap, documents, dates); `BE000018`-`000020` create / modify / inactivate beneficiary; `BE000025` module parameter; `BE000030`, `000031` maintenance; `BE000032` date range; `BE000033` global scope not allowed; `BE000034` beneficiary already exists; `BE000035` database; `BE000036` delete; `BE000037`, `000038` rate adjustment; `BE000049`-`000052` beneficiary missing / in process / value not modifiable / not modified; `BE000053`-`000055` retrieving beneficiary, service or benefit; `BE200001` benefit configuration. Wallet helper: -1..-8, local codes without text. Subsidy request: `LAST_ERROR` text on the row (e.g. `NO_DATA`).

Not verified: message texts, the code that creates inbound subsidy requests, what activates a wallet (`changeWalletStatus` has no caller in the sources), `GCCOM_BENEFIT_*` lookup contents, `INCMSCCD04` / `INCMSRMD400` logic.

**Relevance to ScriptGen:** `GCCOM_BENEFICIARY_SUBSIDY` and `EWA_GCCOM_SUBSIDY_REQUEST` are the tables behind the Sanitary / subsidy checks (see the subsidy rules in DEVELOPMENT_NOTES).
