# OUC knowledge - Payments and Collections

Source: CencoClaw (Minsait AI, project "ouc"), 2026-12-10. Code-derived; lookup rows NOT read (PFOSTS, ESTSC, channel descriptions); EWA `GCCB_PAYMENT_CHANNEL_TYPE` codes not found; the collections constants file has ~959 error codes (only a few quoted).

## Account, customer, contract (P1)
- **Account** `OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM`, PK `ID_PAYMENT_FORM`: `ID_CUSTOMER`, `PF_STATUS`, `REFERENCE`, `FORMATTED_ACC_NUM`, `COD_TYPE`, `ID_COLL_BY_ACCOUNT`, `ID_COLL_BY_CARD`, `COLLECTION_FORM_TYPE`, `IND_GROUP_BILLING`, `IND_BLOCKED`, `INDINVOICING`, `FIXED_AMOUNT`, `MAX_AMOUNT`, `AMOUNT_TYPE`.
  - `PF_STATUS`: `1000PFOSTS` active, `2000PFOSTS` inactive (inactive: notice generation skips the late-payment charge update and marks it for auto write-off).
  - `REFERENCE` = generated account number (`newAccountNumber`, or caller-supplied); starts as the current timestamp on creation. `FORMATTED_ACC_NUM` = `formatReference(reference)`. Batches log `REFERENCE`; the notice XML prints `FORMATTED_ACC_NUM`.
- **Customer** `OUC_COMMON_ADMIN.GCCD_RELATIONSHIP`, PK `ID_RELATIONSHIP`: `CUSTOMER_NAME`, `FULL_NAME`, `COD_CUSTOMER`, `DOC_TYPE`, `DOC_NUMBER`, `IND_DECEASED`, `IND_BLOCKED`; joins to the account via `GCCOM_PAYMENT_FORM.ID_CUSTOMER`. (Column is `CUSTOMER_NAME`, NOT `NAME`.)
- **Contract** `GCCOM_CONTRACT`: PK `ID_CONTRACT`, `ID_PAYMENT_FORM`, `STATUS`, `ID_ADDRESS`.
- **Contracted service** `GCCOM_CONTRACTED_SERVICE`: PK `ID_CONTRACTED_SERVICE`, `ID_CONTRACT`, `ID_PAYMENT_FORM`, `ID_SECTOR_SUPPLY`, `STATUS`, `NISC`, `ID_OFFERED_SERVICE`.
  `ESTSC00001` pending, `00002` active, `00003` pending to drop, `00004` drop, `00005` cancelled, `00006` drop with service providing, `00007` sleep (= suspended, validated by the maintenance team).

## Payments, receipts, channels
- **Payment** `OUC_ADMIN.GCCB_ONLINE_COLLECTION`, PK `ID_ONLINE_COLLECTION`: `ID_PAYMENT_FORM`, `COLLECTION_AMOUNT`, `COLLECTION_DATE`, `COD_PAYMENT_MODE_TYPE`, `COD_COLLECTION_STATUS_TYPE`, `PAYMENT_SOURCE`, `ID_LOT`, `ID_LOT_DETAIL`, `PAYMENT_NOTE_NUMBER` (receipt number).
  Collection status `TIESCO0001` active, `0002` cancelled, `0004` reallocated, `0005` transferred, `0006` bounced.
- Lots `GCCB_LOT`, `GCCB_LOT_DETAIL`. `PAYMENT_SOURCE` (FK `GCCB_LOT_DETAIL_TYPE`): `CANPAG0004` bank collection center, `0005` offline agency, `0006` third party, `0007` collection agency, `0009` / `0010` prepayment, `0012` energy assistance. `GCCB_PAYMENT_CHANNEL_TYPE` (7 rows) separate lookup, codes not found. Collection center `GCCB_COLLECTION_CENTER`.
- **Ledger** `GCCOM_ENTRY` (`ID_ENTRY`, `TYPE_ENTRY`, `AMOUNT`, `IND_DH`, `BALANCE`, `ID_NOTICE`, `ID_PAYMENT_FORM`; EWA shadows `EntryHelper`). **EWA movements** `EWA_GCCOM_ACCOUNT_MOVEMENTS` (`ID_BILL`, `ID_ONLINE_COLLECTION`, `ID_REMAINING`, `MOVEMENT_TYPE`).
- **Credit / overpayment** `GCCB_REMAINING_AMOUNT`: `ESTSOB0001` pending, `0002` managed.

## Bank, EFTS, autopay
- `GCCB_PAYMENT_ACCOUNT` (`COD_PAYMENT_ACCOUNT_STATUS`, `ACCOUNT_NUMBER`, `CARD_NUMBER`), `GCCB_REMITTANCE` (`COD_REMITTANCE_STATUS`); `GCCB_DOMICILED_*` have 0 rows in PRE.
- EWA EFTS: `EWA_GCCB_EFTS_INPUT` (`REFERENCE`, `MESSAGE_TYPE`, `MESSAGE`), `EWA_GCCB_EFTS_OUTPUT` (`REFERENCE`, `STATUS`), `EWA_GCCB_EXTERNAL_COLLECTIONS` (`ID_PAYMENT`, `ACCOUNT_NUMBER`, `PAID_AMOUNT`, `CHANNEL_ID`, `TRANSACTION_ID`, `IND_PROCESSED`, `IND_CONFIRMED`, `SOURCE_PAY`, `PAYMENT_NOTE_DATA`), `EWA_GCCB_EXT_PAYMENT_CONFIRMATION` (`TRANSACTION_ID`, `PAYMENT_NOTE_DATA`).
- Direct-debit fixed amount validation (`GccomPaymentFormHelper`): `CO310019` validation fail, `CO310020` has debt, `CO310021` signal not allowed, `CO310022` too few historical bills, `CO310023` drop status, `CO310024` eligibility fail.
- **"Fixed billing" / "fixed billing arrears": the agent found NOTHING in SW, docs or PRE `data.js`** (only the direct-debit fixed amount on the account). But production queries (seen in another CencoClaw chat, and ScriptGen) use `ewa_gccom_fixed_billing` / `ewa_gccom_fixed_billing_arrears` (`ID_FIXED_BILLING`, `ID_PAYMENT_FORM`) => those tables exist in the DB but are newer than the repo / PRE snapshot.

## Wallet (`OUC_COMMON_ADMIN`, all 0 rows in PRE)
- `EWA_GCCOM_SUBSIDY_WALLET` (`ID_WALLET`, `ID_PAYMENT_FORM`, `IND_ACTIVE`, `BALANCE`); `..._HIST` (`ID_WALLET`, `IND_ACTIVE`, `CHANGE_DATE`); `..._MOVEMENT` (`ID_WALLET`, `MOVEMENT_TYPE`, `AMOUNT`, `ID_BILLING_PERIOD`, `ID_REMAINING`, `ID_NOTICE`). Movement `WALMOV0001` credit, `WALMOV0002` debit.
- Batch **`EWASSWAL01`** `EwaGccomSubsidyWalletBatchMain`: runs only on the first day of a billing period; credits each wallet active as of that date and not yet credited for the period; amount = parameter `WALLETAMNT` VALUE1; credit is a remaining amount type `2500RAMTYP`, status `ESTSOB0001`. At notice generation `evalBalanceAndApplyToNotice` applies the balance.
- (Column check: another CencoClaw chat guessed `SUBSIDY_WALLET_BALANCE`; the documented column is `BALANCE`.)

## How a payment is applied
- Allocation via `GCCB_ALLOC_RULE` and `PaymentAllocationHelper`; also `ForceAllocation*` services and `DailyCreditAllocationBatchMain`.
- `OnlineCollectionHelper.getCollectionStatusAfterPayment`: bill `PENDING_AMOUNT` minus payment; if not 0, `COLLECTION_STATUS` unchanged (stays `ESTFAC0005`, or 8810 budget, 8812 installment, 8814 sent); if 0, `COLLECTION_STATUS` = `ESTFAC8801` (collected). Notice: `ESTAVI0003` paid / `ESTAVI0008` partially paid. Writes `GCCB_COLLECTION_NOTICE_BILL` and the notice history `GCCB_HCAL_NOTICE_STATUS`.

## Batches (all take the execution date)
| Id | Class | What it does |
|---|---|---|
| EWAEXTPAY01 | EwaCreditCardPaymentsBatchMain | takes unprocessed + confirmed `EWA_GCCB_EXTERNAL_COLLECTIONS` rows (query `EWA_GCCB_EXTERNAL_COLLECTIONS_NOT_PROCESSED_AND_CONFIRMED`) grouped by account; creates a lot (web-service file type) and processes the details; also infrastructure fee ("IF") and capital contribution ("CC") payments. Errors `ERR_NOT_EXIST_PAYMENT_CENTER` (-23), "Inconsistent payment information" (-1) |
| EWADDREM01 | EwaRemittanceMT104BatchMain | direct-debit remittance as EFTS MT104; responses read from `EWA_GCCB_EFTS_INPUT` by `REFERENCE`, param `PARTIALDDI` |
| EWADDREM02 | EwaRemittanceAutopayBatchMain | parses autopay payment-request files, posts to Autopay |
| INCMSRMD65 / 67 | EFTPaymentsFileReceptionMain / GccbEFTPaymentsFileProcessingBatchMain | EFT file reception / processing |
| INCMSRMD98 / 99 | GccbBankFilesReceptionMain / GccbBankFilesProcessorMain | bank files |
| INCMSRMD55 | GccbAgencyPaymentsFilesReceptionBatchMain | agency payment files, modes 0 (`_C`) and 1 (`_L`) |
| INCMSRMD30 | DailyCreditAllocationBatchMain | automatic credit application |
| INCMSRMD80 | GccbQuickPaymentUpdateMain | quick payment update |
| EWASSWAL01 | EwaGccomSubsidyWalletBatchMain | wallet credit |
Only the entry points of EWAEXTPAY01, EWADDREM01, EWADDREM02 were read; INCMSRMD* class names are from script files, classes not read.
