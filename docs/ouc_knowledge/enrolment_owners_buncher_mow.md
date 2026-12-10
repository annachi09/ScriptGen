# OUC knowledge - Enrolment leftovers: supply owners, landlord agreements, account buncher, MOW requests

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. Tables are in `OUC_ADMIN` unless noted.

## Supply owners
- A supply owner is the customer who owns a supply, with from and to dates. Table `GCCOM_SUPPLY_OWNER` (718,700 rows): `ID_SUPPLY`, `ID_CUSTOMER` (-> `GCCD_RELATIONSHIP`), `COD_OWNER_TYPE`, `FROM_DATE`, `TO_DATE`. History: `GCCOM_SUPPLY_OWNER_HIST` (94,461). Type catalog: `GCCOM_SUPPLY_OWNER_TYPE` (6).
- Owner type codes (`CoConstants`): `OWNERTYP01` property; `OWNERTYP02` heirs; `OWNERTYP03` co-owner; `OWNERTYP04` mortgage; `OWNERTYP05` Ministry of Housing. The catalog has 6 rows, so one type is not named in code.
- Related: property-ownership complaint type 5005 (`customer_complaints_rccs.md`); `CheckValidSupplyOwnerAction`.

## Landlord agreements
- A landlord-tenant agreement says who is liable for a supply's contract. Operation `landlordAgreement` (`LandlordAgreementMaintenanceService`), no EWA override. The table prefix is **`GCCC_LND_*`**, not `GCCO_`.
- `GCCC_LND_RELATIONSHIP` (0 rows) is the agreement itself: `COD_TYPE`, `COD_STATUS`, `ID_CUSTOMER`, `ID_SUPPLY`, `START_DATE`, `END_DATE`, `IND_RESP_ACCEPTED`, `IND_EXEMPTION`. **Because it is empty, the landlord feature looks unused in the snapshot.**
- Catalogs: `GCCC_LND_MTYPE` (3), `GCCC_LND_MSTATUS` (5), `GCCC_LND_MPERIODS` (4), `GCCC_LND_PROCESS` (5), `GCCC_LND_TYPE_NOTIF` (15). `GCCC_LND_REL_PERIODS`, `GCCC_LND_HIST_STATUS`, `GCCC_LND_CS_HIST`: 0 rows.
- No landlord type or status codes in code (they are in the catalogs). `LandlordHelper` is called from account, contracted-service and SR code.

## Account buncher (`GCCOM_ACCOUNT_BUNCHER`)
- A buncher is a grouping account (`GCCOM_PAYMENT_FORM` with `IND_BUNCHER`) that gathers several accounts. The group receives the bills and notices of its members and can pay for them together.
- `GCCOM_ACCOUNT_BUNCHER` (24,849): `ID_PAYMENT_FORM_BUNCHER` (the group account), `ID_PAYMENT_FORM` (the member), `FROM_DATE`, `END_DATE`, `ID_EMPLOYEE`.
- Lots: `GCCOM_BUNCHER_LOT` (12,196), one lot per send: `SEND_DATE`, `TOTAL_REG`, `TOTAL_AMOUNT`, `PENDING_AMOUNT`, `FILE_URL`, `FILE_NUMBER`, `LETTER_TYPE`. `GCCOM_BUNCHER_LOT_DETAIL` (1,042,920) holds the member bills and notices in a lot.
- Types (`OUC_COMMON_ADMIN`): `GCCOM_BUNCHER_TYPE` (2), `GCCOM_BUNCHER_SENDDATE_TYPE` (2). Type codes are not in code.
- Operations: `assignAccounts`, `deassignAccounts` (`GccomAccountBunchersService`); `retrieveBuncherLotFile`; `buncherAccountSummary`, `buncherAccountSummaryOffline`. **Batch `INCMSSGD17`** (`GccbValuedRelationBatchMain`) uses the buncher lots.
- Assign rules (`BuncherAccountHelper.validateAccounts`): the group must have no pending remittances; a member must have a contracted service that is not cancelled (errors `CO003673` not contracted, `CO003674` cancelled); bank and card buncher accounts need over-the-counter members (`CC200594`); other errors: -4 already assigned, -5 prepaid account.
- Web: `/gcccaccountbunchercontroller` (`ccBuncherAccountCurrent`, `ccBuncherAccountHistoric`, `getCcBuncherAccountToLink`, `getPfCheckAssociatedBuncherAccount`, `executeAssignAccounts`, `executeDeassignAccounts`); `/gcccaccountbuncherdetailcontroller` (`ccGetBuncherLotByAccount`, `ccGetBuncherLotDetail`, `buncherAccountSummary`, `executeGccomRetrieveBuncherLotFile`, others).
- EWA has an `AccountHelper` shadow that differs from the base; what it changes for bunchers was not compared.

## MOW requests (external MOW system, integration code `MOW`)
- Request table: `OUC_COMMON_ADMIN.EWA_GCCOM_MOW_REQUEST` (123 rows): `ID_MOW_REQUEST`, `ID_SUPPLY`, `COD_EXCTARIFF`, `APPLICATION_DATE`, `ID_SR_IN` (the SR generated), `IND_PROCESSED`, `LAST_ERROR`, `RETRY_COUNT`, `IND_MIG`.
- Processing: `EwaOucMowHelper` creates a request row, then asynchronously generates a service-request modification (`generateSRModification`) for the supply's contracted service with the new `COD_EXCTARIFF` (see `enrolment_service_requests.md`). On success it sets `ID_SR_IN` and `IND_PROCESSED = true`. On failure it keeps the error text and increments `RETRY_COUNT`.
- **Retry batch `EWAMOWD01`** (`EwaGccomRetryMowRequestsMain`): retries all rows with `IND_PROCESSED = false`. `EwaOucMowHelper.isMowEnable` reads an enable property.
- Outbound: `EwaMOWInterfaceImpl.sendNewPremise` sends a new premise to MOW as XML (`EwaMowNewPremiseData`).
- A quick check in the DB: `IND_PROCESSED = 0` rows with `LAST_ERROR` show stuck MOW requests.

## Not verified
- What creates the incoming request rows (`createMowPremiseRequest`): the inbound trigger.
- The meaning of the `COD_EXCTARIFF` values and of the bunch type codes.
- What the EWA `AccountHelper` shadow changes for bunchers.
