# OUC knowledge - Locks (GCLK_LOCK): what can be locked, lock types, what each blocks

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot. Related: `account_payment_form_deep.md` (account lock = `CMLOCEN006`), `debt_state_machine.md`, `billing_balance_control.md`.

`GCLK_LOCK` is the generic lock engine of the platform (schema `OUC_ARQ_ADMIN`). A lock is a row on a locked entity, with a type and a reason; each process checks the locks that concern it.

## Tables and keys
- **`GCLK_LOCK`** (341,154): PK `ID_LOCK`. Entity: `COD_TYPE_ENTITY_LOCKED`, `ID_ENTITY`. Type and reason: `COD_TYPE_LOCK`, `COD_MOTIVE_LOCK`. State: `IND_ACTIVE`, `TYPE_CREATION`. Dates: `DATE_INI_TS`, `DATE_END_TS`, `DATE_UNLOCK_TS`, `DATE_CANCEL_TS`. Release: `COD_MOTIVE_UNLOCK`, `DESCRIPTION_LOCK`, `DESCRIPTION_UNLOCK`. Users: `USER_LOCK`, `USER_UNLOCK`, `USER_ELIMINATE`.
- **`GCLK_LOCK_HIST`** (27,171,863): same columns with `IND_CANCELED` in place of `IND_ACTIVE`; a row per change.
- **Catalogs:** `GCLK_LOCKABLE_ENTITY` (8: `LOCKABLE_ENTITY_CODE`, `ENTITY_TABLE`, `ENTITY_TABLE_PK_COLUMN`); `GCLK_LOCK_TYPE` (21: `LOCK_TYPE`, `ENTITY_CODE`, `IMMEDIATE_LOCK`); `GCLK_LOCK_REASON` (74: `REASON_CODE`, `LOCK_TYPE`, `CREATION_TYPE`).

## Entity codes (`COD_TYPE_ENTITY_LOCKED`)
`CMLOCEN001` contracted service; `CMLOCEN006` account (`GCCOM_PAYMENT_FORM`); `CMLOCEN007` billing period; `CMLOCEN008` sector supply. `LockHelper` also has checks for bills, items to bill and NISS. The 8 catalog rows are not listed in the code.

## Lock types and what they block (callers of each check)
| Lock type | Entity | Blocks |
|---|---|---|
| `CMLOCTY001` billing | contracted service | billing in `GccomExtractorItemsToBill` (and calendar variant), `GccomOnlineBilling`, `GccomCalculateOneTimeCharge`, `GccomConceptsPreparation`, `GccomOTCLotProcessHelper`, `GccomCancelBillRebillingHelper` |
| `CMLOCTY002` usage | sector supply | reading registration (`ReadingsRegisterService`, `ReadingRegisterHelper`), usage estimation, anomaly resolution |
| `CMLOCTY015` billing period | `CMLOCEN007` | `GccomItemsToBosGenerationHelper`, `GccomNonMeteredServiceCalculate` |
| `CMLOCTY007` invoice | account | statement and notice generation (`GccomStatementCreationBatchMain`, `NoticeGenerationProcess`, BOS items) |
| `CMLOCTY016` emission | account | the same statement and notice generation |
| `CMLOCTY017` | account | statement file, notice XML, lot document regeneration, BOS unload |
| `CMLOCTY008` late payment charge (LPC) | account | `LatePaymentChargeHelper` |
| `CMLOCTY009` draft transaction | account | adding entries to a remittance (`GccbAddEntriesToRemittanceMainHelper`) |
| `CMLOCTY010` collection / exemption on unpaid | account | collection step changes (`ForceStepChangeService`, `GccbExceptionDetectionBatchMain`, `GccbIdentifyBillnotesForCollectionBatchMain`) |
| `CMLOCTY011` cut entry / exemption on cutoff | account | collection step changes and cutoff work-order generation (`GcgtWoGenerateActivityHelper`) |
| `CMLOCTY012` manual credit allocation | account | `ManualCreditAllocationHelper` |
| `CMLOCTY013` installment | account | `CreateInstallmentContractHelper` |
| `CMLOCTY014` debt transfer | account | `DebtTransferHelper` |
| `CMLOCTY218` | account | prepaid account validation (`ValidateAccountPrepaymentHelper`) |
| `CMLOCTY201`, `202`, `219` | | defined in `CoConstants.LockEntity` as autopay unpaid, direct-debit unpaid, exemption unpaid for PDC. What they block was not traced |

Account locks are checked by `AccountLockHelper`. **Service requests:** no SR check against `GCLK_LOCK` was found; the only SR use is that move-in creates an exemption lock.

## Reason codes (`COD_MOTIVE_LOCK`)
`CMLOCR0005`, `0016`, `0039`-`0048`, `0067` (benefit), `CMLOCR2001` (direct-debit unpaid), `2002` (autopay unpaid), `2085` (PDC). 74 reasons exist in `GCLK_LOCK_REASON`; the labels are in that catalog.

## Who creates and releases locks
- **Create:** code calls `AccountLockHelper.lockAccount` -> `AccountHelper.blockAccountByEntity` -> the platform `EntityLocks` module (framework jar, SQL not in the checkout). Move-in (`ServReqResolutionHelper.exemptionProcess`) creates a `CMLOCTY010` exemption for the account. `GcgtWfSetOnHoldService` / `GcgtWfSetOnHoldHelper` lock the account on hold. `GenerateUnpaidExemptionDDAction` and `BeneficiaryManagementServiceHelper` also create locks; `AccountHelper` creates the autopay lock.
- **Release:** `AccountLockHelper.unlockAccount`, called by `RemoveUnpaidExemptionAutopayAction`, `RemoveUnpaidExemptionDDAction`, `RefundEnergyAssistanceCreditsBatchMain`, `BeneficiaryManagementServiceHelper`.
- **Timed locks** start and end through `DATE_INI_TS` / `DATE_END_TS`. Batch **`INCMSLKD01`** (`ActivateDeactivateLocksBatchIncludeLogMultiThread`, extends a platform base class) activates and deactivates them.
- A manual lock gets `DATE_CANCEL_TS` and `USER_ELIMINATE` when it is deleted.

## Not verified
- What `CMLOCTY201`, `202`, `219` block.
- Contents of `GCLK_LOCK_TYPE` and `GCLK_LOCK_REASON` (labels, `IMMEDIATE_LOCK` values). ScriptGen can read them read-only (All About OUC -> Verify against DB, or `SELECT * FROM OUC_ARQ_ADMIN.GCLK_LOCK_TYPE`).
- Whether a web screen creates locks by hand.
- Idea (needs RJ's OK, not built): active locks per account / type from `GCLK_LOCK` (`IND_ACTIVE = 1`, `COD_TYPE_ENTITY_LOCKED = 'CMLOCEN006'`) to explain why an account is not billed or not collected.
