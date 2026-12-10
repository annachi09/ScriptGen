# OUC knowledge - Payments part 1: registering a payment and allocating it to bills

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived (incms-main + PRE dictionary), **not DB-verified**. The agent did not check `ewaouc-main` for same-path shadows of the allocator classes (only `EntryHelper` is a shadowed gccb class on its closed list). Every payment-form / policy / lot code below is a Java constant: **meanings come from constant names, not from DB descriptions** (data.js has no row data for these lookups).

## Registration flow (`isf.domain.gccb.bc.OnlineCollectionHelper`)
- `processDirectPayment` builds the collection from `PaymentMethodStructure` and `PaymentDistributionStructure`; handles wire transfer via `GccbBankDeposit` and cheque details. The cashier cash movement goes to `GCCB_CASH_MOVEMENTS`.
- Private `processPayment` (about line 5066) posts it: for each distribution line with `AmountAllocated <> 0` it reads the bill (`GccomBill`) and its notice (`GccbNoticeBill` -> `GccbNotice`), calls `applyCollectionToBill` which writes one `GCCB_COLLECTION_NOTICE_BILL` row per bill.
- If parameter `CollectionConstants.FINESALLOW` has value1 or value2 = "1" it also generates late-payment-charge bills (`LatePaymentChargeHelper.generateLPCBillsForPayment`); skipped for good-will payments and when the billing cycle is `NO_STATEMENT`. Real value lives in the parameter table.
- If `AmountRemaining > 0` and the payment form is not credit allocation or EA credit use, `RemainingAmountHelper.createOverPaymentCredit` creates the **`GCCB_REMAINING_AMOUNT`** credit with status **`ESTSOB0001`** (`CRDT_STS_PENDING`). Credit type `CREDIT_WR` (`1800RAMTYP`) if `codWR` is a valid work request (`QuotationPaymentHelper.existsValidWorkRequest`); otherwise `getCreditType(...)` decides (not read).

## Payment forms (`GCCB_PAYMENT_MODE_TYPE`, 19 rows in PRE)
| Code | Java constant |
|---|---|
| `TIMOPA0001` | CASH_PAYMENT_FORM |
| `TIMOPA0002` | CHEQUE_PAYMENT_FORM |
| `TIMOPA0003` | CARD_PAYMENT_FORM |
| `TIMOPA0005` | WIRE_TRANSFER_PAYMENT_FORM |
| `TIMOPA0006` | CREDIT_ALLOCATION_PAYMENT_FORM |
| `TIMOPA0013` | EA_CREDIT_USE_PAYMENT_FORM |
| `TIMOPA0014` | GOOD_WILL_PAYMENT_FORM |
| `TIMOPA0015` | EA_CHECK_PAYMENT_FORM |
| `TIMOPA0016` | EA_TRANSFER_PAYMENT_FORM |
| `TIMOPA0017` | EFT_PAYMENT_FORM |
| `TIMOPA0019` | CHEQUE_AND_CASH_PAYMENT_FORM |
| `TIMOPA0022` | CASH_PAYMENT_FORM_ANTEL |
| `TIMOPA0026` | CARD_PINPAD_PAYMENT_FORM |
| `TIMOPA2000` | CHEQUE_PDC_PAYMENT_FORM |
`TIPMOV0001` (`PAYMENT_MODE_TYPE_PAYMENT`) is a movement type, not a payment form.

## Allocation to bills
- `PaymentAllocationHelper.getPaymentAllocator` returns `PriorityMatrixPaymentAllocator` when the rule's `ALLOC_POLICY` is `5000APOTYP`; any other policy -> `SequentialPaymentAllocator`.
- Rule from `GCCB_ALLOC_RULE` (3 rows in PRE) and `GCCB_ALLOC_RULE_DETAIL` (18). Missing rule = error **5567** (`ERR_ALLOCATION_RULE_NOT_EXIST`).
- `SequentialPaymentAllocator.allocate`: `BillFilterer.filterBills` removes bills not matching the rule details (`BILL_TYPE`, `ID_OFFERED_SERVICE`, `STATUS_GROUP`, `ID_PROVIDER`, `AGE`); `BillOrderer.orderBills` sorts by the policy comparator; `distribute` fills each bill up to `PENDING_AMOUNT` (bills with 0 pending skipped). If `strictAllocation` is false and money is left, the filtered-out bills are paid in `ByDueDateOnlyComparator` order; if true, leftover goes to the credit. The overload with `idReferenceDocument` also applies `filterBillsReference`.
- Policy codes (`GCCB_ALLOC_POLICY_TYPE`, 8 rows): `1000APOTYP` due date, `2000APOTYP` service type, `3000APOTYP` bill type, `4000APOTYP` group, `5000APOTYP` matrix, `6000APOTYP` notice number, `7000APOTYP` pending amount, `8000APOTYP` billing period.
- `PriorityMatrixPaymentAllocator`: map keyed by offered service, provider, bill type and remaining detail fields (key expression cut off in the read); value = `ORDER_NUMBER`. Priority also uses an aging bucket from `ExpirationDate`: 30 days per bucket, 0 for not yet due / no expiration date.

## Results to check in data
- `GCCB_COLLECTION_NOTICE_BILL` per bill: `COLLECTION_AMOUNT`, `ORIGIN_AMOUNT(_BCURR)`, `COD_NOTICE_STATUS`, `COLLECTION_BILL_STATUS`, `PAYMENT_DATE`, `IND_ACTIVE`.
- Notice status: `ESTAVI0003` paid, `ESTAVI0008` partially paid. Collection status: `ESTFAC8801` once `PENDING_AMOUNT` is 0.
- `GCCB_ONLINE_COLLECTION`: `COD_PAYMENT_MODE_TYPE`, `COD_COLLECTION_STATUS_TYPE`, `PAYMENT_SOURCE`. **`COD_COLLECTION_STATUS_TYPE`: `TIESCO0001` active, `0002` cancelled, `0004` reallocated, `0005` transferred, `0006` bounced.**
- Excess: `GCCB_REMAINING_AMOUNT`, type `*RAMTYP`, status `ESTSOB0001`.

## Lots and batches
- Lot statuses (`GCCB_LOT`, inferred from names): `ESTLOT0001` in preparation, `0002` pending process, `0003` processed, `0005` error, `0006` duplicated, `0007` cancel/stop, `0009` generated.
- Batches (`SW/ewaouc-main/scripts/bin/batch/*.sh`): `INCMSRMD30` `DailyCreditAllocationBatchMain`; `INCMSRMD55` runs `INCMSRMD55_C.sh` and `_L.sh` (not opened); `INCMSRMD56` `GccbGenerateExternalCollectionBatchMain`; `INCMSRMD57` `GccbGenLotsForExternalCollectionMain`; `INCMSRMD65` `EFTPaymentsFileReceptionMain`; `INCMSRMD67` `GccbEFTPaymentsFileProcessingBatchMain`; `INCMSRMD80` `GccbQuickPaymentUpdateMain`; `INCMSRMD98` `GccbBankFilesReceptionMain`; `INCMSRMD99` `GccbBankFilesProcessorMain`; `EWAEXTPAY01` `EwaCreditCardPaymentsBatchMain`; `EWADDREM01` `EwaRemittanceMT104BatchMain`; `EWADDREM02` `EwaRemittanceAutopayBatchMain`. (The `isf.batch.gccb.bc.*` classes are in incms-main; whether ewaouc-main replaces any was not checked.)
- Web actions (`OnlineCollectionServlet.services`): `forceAllocationPayment`, `forceAllocationQuickPayment`, `forceAllocationMultiplePayment`, `distributePaymentService`, `cancelCollection`, `cancelMultipleCollection`, `cancelExternalCollection`, `openSession`, `closeSession`, `manualCashMove`.

## Error codes (`CollectionErrorConstants`)
`1157` payment amount superior to remittance amount; `1317` payment account effective; `1484` payment account incorrect; `1490` payment form not card; `5564` payment form not exist; `5567` allocation rule not exist; `-23` payment center not exist. Message texts not in the checkout.

## Correction to earlier notes
`OnlineCollectionHelper` line 336 declares `INACTIVE_PAYMENT_FORM = "2000PFSTS"`, a different literal from the `2000PFOSTS` quoted earlier in payments.md. Which one the DB stores is unconfirmed - **use the lookup check (Verify against DB) to settle it.**

Not verified: lookup row values and descriptions, `getCreditType` outcomes, `ORDER_NUMBER` semantics beyond the matrix key, production content of `GCCB_ALLOC_RULE`, `FINESALLOW` value, `INCMSRMD55_C/_L`, whether any `INCMSRMD*` is scheduled in the EWA environment.
