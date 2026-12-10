# OUC knowledge - Customer folder (carpeta cliente, gccc/cf)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. The SQL of the `CF_CC_*` and `PF_CC_*` named queries is not in the checkout, so the exact tables behind bills, payments, debt and readings are not confirmed.

## What it is

- The single-customer screen where an agent sees a customer's accounts, bills and balance in one place and opens detail screens from it.
- It is not one entity. A header screen assembles the customer data. The detail screens open from it as HTML reports driven by named queries.

## Screens

- Menu item "carpeta cliente" opens `CustomerFolderViewport` (`gccc/customer/customerfolder`). It wraps `clientedetailcontainer` (`view/cliente/DetailContainer.js`) and `clientedetail` (`view/cliente/Detail.js`).
- Header (`clientedetail`): customer, document number, phone, address, email, account, an accounts combo and a bills combo.
- Related screens: `AccountSummaryViewport` (account summary), `SupplyFolderViewport` (gcgt, the supply folder), `CustomerDetailController` at `/customerDetail` (Spring), `HistoricalPaymentDataController`, invoice query, customer indicators popup.
- Detail views open in an iframe, chosen by a view key in `DetailContainer`: `CB_CREDIT_DETAIL`, `ACCOUNT`, `CF_CC_ACCOUNT_DETAIL`, `CF_CC_BILL_NOTES`, `ACCOUNT_SUMMARY`, `PF_CC_SECTOR_SUPPLY_DETAIL`, `PF_CC_SUPPLY_DETAIL`.
- These are named queries, not Java services. Other folder queries: `CF_CC_RATE_DETAIL`, `CF_CC_RATE_ADJ_DETAIL`, `CF_CC_CONTRACT_SERVICE_DETAIL`, `CF_CC_FIELD_ORDER_DETAIL`, `CF_CC_ACTIVITY_TO_DO_DETAIL`, `CF_CC_ACCOUNT_BASIC_DATA`, `CF_CC_CUSTOMER_ACCOUNT_BALANCE`, `CF_CC_CUSTOMER_ACCOUNT_SUMMARY`.

## Web actions (`isf.servlets.gccc.cf.CustomerFolderServlet.services`)

| Group | Actions |
|---|---|
| Header and customer | `getCustomerInfo` (`GetCustomerInfoService`; `getCustomerData` is the older version), `getCustomerBalance` (`CustomerAccountBalanceService`), `getCustomerIndicators` (`CustomerIndicatorsService`), `quickUpdate`, `custommaintenance`, `SearchCustomer`, `searchAccountCustomer`, `exportSearchAccountCustomer`, `blockedClient` |
| Alerts | `newAlert`, `modifyAlert`, `notifyAlert` |
| Contacts | `newCommunication`, `endCommunication`, and the communication pool actions |
| EWA additions | `ewaSearchAccountCustomer` (`EwaSearchAccountCustomerService`) |
| EWA dashboard | `generateMetabaseJwtUrl` -> `EwaMetabaseDetailService` (a Metabase dashboard link). It is registered in the gccb servlet `EwaCollectionMttoServlet.services`, not in the customer-folder servlet. |

- The same servlet also hosts task and service-object maintenance, outside this scope.

## Tables and queries it reads

- Header (queries `CQ_CUSTOMER_SHORT_DATA_*`): `GCCD_RELATIONSHIP` (customer, account manager `GCCB_EMPLOYEE`), `GCCOM_PAYMENT_FORM` with `GCCOM_PAYMENT_FORM_TYPE` and `GCCOM_PAYMENTFORM_STATUS`, `GCCOM_ACCOUNT_BUNCHER` (grouped accounts), `GCCOM_SEND_SERVICE` (preferred sending way), address by account (`CQ_CUSTOMER_SHORT_DATA_ADDRESS_*`), account locks (`ACCOUNT_LOCK_BY_CUSTOMER`).
- Balance and debt: `AccountHelper.getAccountBalance`, `getNotAppliedAmounts`, `getNotAppliedExternalPayments`, `getAccountCreditRefund`. These are the gccb credits and payments data.
- Bills: `ContractedServiceHelper.getBillsList` and the `CF_CC_BILL_NOTES` query.
- Other cases: the account indicators use `CC_ACCOUNT_INDICATOR_*` queries (service `AccountIndicatorsHelper`). The split is: complaints (RCCS), service requests (SR), work requests (WR), field orders (FO), irregularities (IR), business processes (BP) and pending PDCs.
- Readings: only the `pfCcReadingDetailMdmMsg` action in `CustomerDetailController`, which shows the reading message from the meter data system. No readings table read by the folder was found in the Java code.

## Service classes (`isf.domain.gccc.cf.cm`, base only)

- `GetCustomerInfoService` + `GetCustomerInfoServiceHelper`
- `GetCustomerDataService` + `GetCustomerDataServiceHelper`
- `CustomerAccountBalanceService` + `CustomerAccountBalanceHelper`
- `CustomerIndicatorsService`, `CustomerHelper`, `AccountIndicatorsHelper`
- `RelManagerService` (maintenance), `LockCustomerAccount`
- In `isf.domain.gccc.cf`: `AlertService` + `AlertHelper`, `NewCommunicationService` + `EndCommunicationService`.

## Not verified

- Whether the EWA `EwaGetCustomerInfoService` replaces the base service. Its wiring is not visible in the workspace.
- The SQL behind the `CF_CC_*` and `PF_CC_*` queries.
- Which of these queries feed bills, payments or readings in the EWA environment.
