# OUC knowledge - Direct debit / card collection on the account: tables, validation, enrolment, cancellation

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot. Related: `account_payment_form_deep.md`, `payments_direct_debit_files.md`, `payments_eft_returns.md`, `payments_ewa_remittances.md`, `customer_complaints_rccs.md`.

`GCCOM_PAYMENT_FORM.COLLECTION_FORM_TYPE` says how an account is collected; the bank or card details live in separate tables. **Neither detail table has a status column.** The enrolment / cancellation state is held by an RCCS case and a staging table.

## Account side
- `GCCOM_PAYMENT_FORM`: `COLLECTION_FORM_TYPE` = `MOCOB00001` bank, `MOCOB00002` card, `MOCOB00003` not domiciled, `MOCOB00004` company expenses. `ID_COLL_BY_ACCOUNT` -> bank details; `ID_COLL_BY_CARD` -> card details. `FIXED_AMOUNT`, `MAX_AMOUNT`, `AMOUNT_TYPE` set a fixed or maximum debit.
- **`OUC_ADMIN.GCCOM_COLLECTION_BY_ACCOUNT`** (416,842): PK `ID_COLL_BY_ACCOUNT`; `ID_BRANCH` (-> `GCCOM_BRANCH` 61 rows -> `GCCOM_AGENCY` 32 rows), `ACCOUNT_NUM`, `ACCOUNT_TYPE` (-> `GCCOM_BANKACCOUNT_TYPE`, 2 rows), `ACCOUNT_FORMAT_TYPE`, `ACCOUNT_PREFIX`, `ACCOUNT_PRESENTATION`, `ID_COUNTRY`, `ID_CURRENCY`, `BIC`, `HOLDER`, `HOLDER_CPR`, `FIXED_DAY`, `REFERENCE_NUMBER`, `REGISTRATION_DATE`, `IND_PAYACC_GROUP`, `EXTERNAL_REFERENCE`, `BENEFIT_PHONE`.
- **`OUC_ADMIN.GCCOM_COLLECTING_BY_CARD`** (21,489): PK `ID_COLL_BY_CARD`; `CARD_NUM`, `CARD_NUM_ENCRYPT`, `EXPIRE_DATE`, `CARD_HOLDER`, `HOLDER_CPR`, `CARD_TYPE`, `ID_CUSTOMER`, `FIXED_DAY`. (Sensitive: do not query or copy these columns into notes or chats.)
- **History:** `OUC_COMMON_ADMIN.GCCOM_HIST_PAYMENT_FORM` (3,462,094): `COLLECTION_FORM`, `ACCOUNT_NUM`, `CARD_NUM`, `COD_REASON`. `TYPEHPF001` = change of payment method.
- **Account format** (`ACCOUNT_FORMAT_TYPE`): `CODFAC0001` IBAN, `CODFAC0002` BIC/SWIFT, `CODFAC0003` other, `CODFAC0004` phone number.

## Bank account validation
- Digits: `FormatAccountHelper.validateAccountNum` requires digits only (`ERR_CODE_ACCOUNT_NUM_NO_DIGIT`).
- Format and check: `validateBankAccount` reads the agency's format (`GCCB_ACCOUNT_FORMAT_VALUES`), then the country's properties (`GCCB_COUNTRY_BANK_ACC_PROP`). When `VALIDATE_DC` is set it runs the validation class configured there (an `IBankAccountValidator`).
- IBAN: `BankAccountUtils` builds IBAN and BIC and does the modulo-97 check.

## Enrolling a direct debit (EWA)
1. **Staging:** `GccomPaymentFormHelper.modifyOverCounterTODirectDebit` creates an RCCS case of type **`4102COMTYP` DIRECT_DEBIT_SET_UP**. Related: `4103COMTYP` request, `4105COMTYP` cancel, `5108COMTYP` cancellation.
2. **Temporary row:** `OUC_COMMON_ADMIN.GCCOM_COLL_BY_ACCOUNT_TMP` (256,498): `ID_PAYMENT_FORM`, `ID_COMPLAINT_GEN`, `ID_COMPLAINT_MOD`, `ID_SERVREQ_GEN`, the account data above, `FIXED_AMOUNT`, `MAX_AMOUNT`, `AMOUNT_TYPE`, `IND_PROCESSED`.
3. **Validation on RCCS creation** (`GccomValidationHelper`): `4102COMTYP` is rejected if a pending cancel case exists (`DD_EXISTING_CANCEL`), if the customer is a legal case, or for a bunch violation. `4103COMTYP` is rejected if the account is already domiciled (`DomiciledHelper`).
4. **Send to bank:** workflow action `SendBankAccountDataAction` -> `AccountInterfaceHelper` -> `EwaDDInterfaceImpl.sendBankAccountData`. System DD, operation `SEND_BANK_DATA`, EFTS message. The response must contain ACK, otherwise `ERR_EFTS_SEND_FAILED`. EFTS tables: `EWA_GCCB_EFTS_INPUT` (15,359,864 rows), `EWA_GCCB_EFTS_OUTPUT` (0 rows).
5. **Activation:** `GccomPaymentFormHelper.insertCollectionToCollecionTmp` and `changeCollectionMethod` apply the staged data: the account gets the new `ID_COLL_BY_ACCOUNT` and `COLLECTION_FORM_TYPE`, and the staging row is set to `IND_PROCESSED = true`. (Which workflow step triggers this after the bank answers was not traced.)

## Cancelling
- **Normal:** `CancelBankAccountDataAction` -> `EwaDDInterfaceImpl.cancelBankAccountData`, operation `CANCEL_BANK_DATA`, same ACK check.
- **Forced:** `cancelPrevDirectDebitIfExistsByIdComplaint` and `...ByIdServreq` run when a new debit or SR replaces an old one. For a bank account they send a forced cancellation, then set `COLLECTION_FORM_TYPE` to `MOCOB00003` through `changeCollectionMethod`. A new `sendBankAccountData` also cancels the previous debit first.
- **Cancelling the RCCS:** `GcccArModifyStatusAR` sets the staging row `IND_PROCESSED = true` when the `4102COMTYP` case is cancelled. Action `EwaOucDDCancelCollByAccTmp` (`cancelDd`) cancels the staging rows for a benefit debit.
- **Debit remittance:** `EwaRemittanceMT104BatchMain` transforms the DD file into EFTS messages and sends them.

## Not verified
- The workflow step that applies the staged data after the bank confirms.
- The EFTS message content and the status values of `EWA_GCCB_EFTS_OUTPUT`.
- The validation class configured per country (`GCCB_COUNTRY_BANK_ACC_PROP`).
