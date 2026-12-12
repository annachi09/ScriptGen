# OUC knowledge - Prepaid vs postpaid

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot. Related: `contract_request_types.md` (`SREQTYP018` / `019`), `device_management.md`, `billing_calculation.md`.

## What makes a contracted service prepaid
A contracted service (CS) is prepaid when its **offered service is flagged for advance billing**: `GccomContractedServiceHelper.isPrepaidService` returns `GccomCompanyOfferedService.IND_ADVANCE_BILLING`, read through `GCCOM_CONTRACTED_SERVICE.ID_OFFERED_SERVICE`. In EWA the old `GCCB_PREPAYMENT` table no longer exists.

## Flags and tables that hold it
- **Offered service:** `OUC_COMMON_ADMIN.GCCOM_COMPANY_OFFERED_SERVICE.IND_ADVANCE_BILLING` (7 rows). The flag that decides prepaid.
- **Service rate type** (`GCCOM_SECTOR_SUPPLY.SERVICE_RATE_TYPE`, catalog `GCCOM_SERVICE_RATE_TYPE`): `210TYSERRA` water prepaid, `220TYSERRA` electric prepaid, `230TYSERRA` gas prepaid, `240TYSERRA` prepaid telecontrol, `250TYSERRA` amount prepayment. Each is tied to an offered service (`ID_OFFERED_SERVICE`).
- **Sector supply:** `IND_ESTIMABLE` is forced to false for `240TYSERRA` / `250TYSERRA`, so prepaid readings are never estimated. A sector supply cannot be mixed with a different prepaid / postpaid sector supply of the same supply (errors `ERR_EXIST_OTHER_SS_PREPAIMENT`, `ERR_EXIST_PREPAIMENT`).
- **CS:** `GCCOM_CONTRACTED_SERVICE.COD_PREPAYMENT_SYSTEM` -> `GCCOM_PREPAYMENT_SYSTEM` (2 rows): `PRESYST001` Itron (external), `PRESYST002` internal (INCMS). `PrepaymentSystemFactory` reads the class from property `isf.util.gccom.prepayment_system`.
- **Meter:** `GCGT_ME_DEVICE.IND_PREPAYMENT`. The meter protocol (STS) decides whether it is a prepayment device (`GcgtMeStsTokenHelper.isPrepaymentDevice`).
- **Account:** `GCCOM_PAYMENT_FORM.AMORTIZATION_RATE`, `AMORTIZATION_AMOUNT`.
- **Tokens:** `GCGT_ME_TOKEN` (0 rows): `ID_DEVICE`, `ID_PAYMENT_FORM`, `ID_CONTRACTED_SERVICE`. Catalogs `GCGT_ME_TOKEN_MASTER`, `GCGT_ME_TOKEN_TYPE`.

## How prepaid is billed (`GccomPrePaymentHelper`)
- **Recharge:** `rechargingCalculate` computes the usage an amount buys, from the tariff. `rechargingConform` creates the bill of type **`TFGEN10028`** (recharge). `generateRechargeTokenByAmount` then creates the STS token.
- **Emergency:** `emergencyCalculateAndConform` creates **`TFGEN10029`**. `ERR_EMERGENCY_BILLS_UNPAID` (-15) blocks a new one while emergency bills are unpaid.
- **Initial balance:** `initialChargingCalculateAndConform` creates **`TFGEN10030`**.
- **Debt recovery:** the recharge calculation takes `totalDebt` as an input, so part of a recharge goes to existing debt; the amortization parameters set how much.
- Other: `rechargingConformAndInvoiceAll` and `invoice` invoice the pending bills. A reminder batch is `GccomPrepaymentReminderBatchMain` (process name and schedule not checked).

## `amortizationProcess` (MoveInService, only for CHANGE_TO_PREPAID)
- Validates with `GccomPaymentFormHelper.validateAmortization`: both rate and amount are required, each at least parameter `REPAYDEBT` (`VALUE1` for the rate, `VALUE2` for the amount).
- Sets `GCCOM_PAYMENT_FORM.AMORTIZATION_AMOUNT` and `AMORTIZATION_RATE` on the account.
- Where these two values are consumed at recharge was not traced.

## What changes when it switches
- **`CHANGE_TO_PREPAID` (`SREQTYP019`):** selectable only when the account has exactly one live main CS and is not in a payer bunch. Blocked if the collection form is `MOCOB00004` (company expenses). The old postpaid CS is moved out and a new prepaid CS is created. Execution date moves to the next day. Exemption is applied to the previous SR. `COD_PREPAYMENT_SYSTEM` is set. `amortizationProcess` runs.
- **`CHANGE_TO_POSTPAID` (`SREQTYP018`):** same selection rule. The billing service status of the old CS changes only when its rate type is prepaid. Execution date moves to the next day.
- **External prepayment (Itron):** `treatPrepaymentChangeHolder` sends the new contract and device association to the STS interface (`NEW_PREPAYMENT_CONTRACT`, `ASSOCIATE_DEVICE`).
- **SR cancel:** `ServiceRequestCancelHelper` has separate undo logic for CHANGE_TO_PREPAID.

## Not verified
- `IND_ADVANCE_BILLING` per offered service in the data (check read-only: `SELECT * FROM GCCOM_COMPANY_OFFERED_SERVICE`, 7 rows).
- Where `AMORTIZATION_RATE` / `AMORTIZATION_AMOUNT` are consumed in a recharge.
- Whether EWA uses Itron or the internal prepayment system (`GCGT_ME_TOKEN` has 0 rows in PRE, which suggests prepaid may be unused there).
