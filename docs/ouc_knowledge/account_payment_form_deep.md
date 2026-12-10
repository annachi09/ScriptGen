# OUC knowledge - The account (GCCOM_PAYMENT_FORM) in depth

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. The balance SQL is in the query system, which is not in the checkout.

## What it is
`OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM` is **the account** (1,639,317 rows). PK `ID_PAYMENT_FORM`. Customer -> account -> contract chain: see `relations_entities_deep.md`.

## Key columns
| Group | Columns |
|---|---|
| Customer | `ID_CUSTOMER` -> `GCCD_RELATIONSHIP.ID_RELATIONSHIP` (FK `FK_PAYMENTFORM_CUSTOMER_04`) |
| Number | `REFERENCE` (the account number, indexed), `LEGACY_NUMBER`, `FORMATTED_ACC_NUM` |
| Status | `PF_STATUS` -> `GCCOM_PAYMENTFORM_STATUS` (2 rows): **`1000PFOSTS` active, `2000PFOSTS` inactive**. `STATUS_DATE` = last change. History: `GCCOM_PAYMENT_FORM_HIST`. `GccomPaymentFormHelper.activateAccount` / `desactivateAccount` set it |
| Account type | `COD_TYPE` -> `GCCOM_PAYMENT_FORM_TYPE` (16 rows, with `COD_EXC_TARIFF`, `IND_VIP`). In code: `COD00` no special signal (default for accounts created by `ServiceRequestHelper`), `COD06` limited-income family, `COD07` limited-income family donated, `COD10` EWA own consumption. Others are in the catalog table |
| Collection method | `COLLECTION_FORM_TYPE` -> `GCCOM_COLLECTION_FORM_TYPE`: `MOCOB00001` bank, `MOCOB00002` card, `MOCOB00003` not domiciled, `MOCOB00004` company expenses. Details: `ID_COLL_BY_ACCOUNT` -> `GCCOM_COLLECTION_BY_ACCOUNT`; `ID_COLL_BY_CARD` -> `GCCOM_COLLECTING_BY_CARD` |
| Sending / due dates | `SEND_DATE_TYPE`, `SENDDATE_DAY`, `SENDDATE_MONTHS`; `EXPIRATION_DATE_TYPE`, `EXPIRATION_DATE_VALUE1/2`; `DISPATCHFORCOLLECT`, `DISPATCH_VALUE`, `DISPATCH_VALUE2` |
| Grouping ("bunch") | `IND_BUNCHER` = group account (with `BUNCHER_TYPE`, `FILE_FORMAT`, `LETTER_TYPE`); members in `GCCOM_ACCOUNT_BUNCHER`. `IND_GROUP_BILLS`, `NEXT_GROUP_DATE`, `GROUP_SEND_DAY`, `GROUP_SEND_DATE_TYPE` for grouped bills. `IND_GROUP_BILLING` is a separate flag |
| Flags | `IND_BLOCKED`, `INDINVOICING` (set while an invoicing run is on it), `IND_CONTRACTABLE`, `IND_LANDLORD`, `LEGAL_CASE`, `IND_NON_TERMINATE` |
| Other | `ID_CURRENCY`, `ID_COMPANY`, `ID_OFFICE`, `ID_GEO_ENTITY`, `ID_BENEFIT`; `FIXED_AMOUNT`, `MAX_AMOUNT`, `AMOUNT_TYPE` (fixed or maximum amount account) |

## Billing address and sending way: NOT on the account
`GCCOM_SEND_SERVICE` (5,777,196 rows): `ID_PAYMENT_FORM`, `ID_ADDRESS`, `SENDING_WAY_TYPE`, `EMAIL`, `SMS`, `FAX_NUM`, `ID_LANGUAGE`, `IND_PRINCIPAL`, `IND_ACTIVE`. Sending way seen in code: `MOENV00004` email, `MOENV00006` SMS. `IND_CUSTOMER_ADDRESS`, `IND_SUPPLY_ADDRESS`, `IND_CUSTOMER_MAIL`, `IND_CUSTOMER_SMS` say where the destination comes from.

## Everything that hangs off the account (by `ID_PAYMENT_FORM`)
- **Contracts and services:** `GCCOM_CONTRACT`, `GCCOM_CONTRACTED_SERVICE`, `GCCOM_CONTRACT_HIST`, `GCCOM_CONTR_SERVICE_HIST`.
- **Bills and notices:** `GCCOM_BILL`, `GCCB_NOTICE`, `GCCB_COLLECTION_NOTICE_BILL`.
- **Collections and credit:** `GCCB_ONLINE_COLLECTION`, `GCCB_PAYMENT_ACCOUNT`, `GCCB_REMAINING_AMOUNT`.
- **Deposits:** `GCCB_DEPOSIT` (371,473): `ID_PAYMENT_FORM`, `ID_CONTRACTED_SERVICE`, `STATUS`, `ID_GUARANTEE`. `GCCB_DEPOSIT_BILL` links a deposit to its bill.
- **Locks:** `OUC_ARQ_ADMIN.GCLK_LOCK` (341,154): `COD_TYPE_ENTITY_LOCKED`, `ID_ENTITY`, `COD_TYPE_LOCK`, `COD_MOTIVE_LOCK`, `IND_ACTIVE`, dates. **An account lock = `COD_TYPE_ENTITY_LOCKED = CMLOCEN006` with `ID_ENTITY = ID_PAYMENT_FORM`.** (`CMLOCEN001`, `CMLOCEN008` are other entity types.) History: `GCLK_LOCK_HIST` (27,171,863). `IND_BLOCKED` on the account is a separate flag.
- **Other:** `GCCOM_SERVICE_REQUEST.ID_ACCOUNT`, `GCCC_COMPLAINT.ID_ACCOUNT`, `GCCB_COLL_UNPAID_GROUP`, `GCCB_COLLDATA_PAYMENT_FORM` (collection data, `BANKRUPTCY_ID_ACCOUNT`).

## Balance
- **Debt:** `AccountHelper.getAccountBalance(idAccount, idContractedService)` runs query `CoAccountAndServiceBalance` and returns `getPendingAmount()`. Pending amount is by account, or by contracted service when `IND_BY_SERVICE` is set. Presumably the sum of `GCCOM_BILL.PENDING_AMOUNT`, but the SQL was not visible, so this is **unconfirmed**.
- **Per service type:** `CustomerAccountBalanceHelper.getBalancePerAccountAndServiceType` sums per contracted service and splits into ELECTRICITY, WATER, RATE, OTHER. OTHER = account total minus the sum of services.
- **Credit:** `AccountHelper.getAccountCreditRefund(idPaymentForm, indDeposit)` uses query `CoAccountCredits` = credit from `GCCB_REMAINING_AMOUNT`, with or without deposit credit.

## Not verified
- The SQL of the balance queries, and whether the balance is net of credit.
- Labels of account types, collection form types and lock types.
- Which `COD_TYPE` values are really used in the data.
