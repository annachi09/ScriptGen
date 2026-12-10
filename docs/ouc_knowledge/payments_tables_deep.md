# OUC knowledge - Payments in depth: customer payment, link to notices and bills, lots, credit, status codes

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. All tables are in `OUC_ADMIN`. Complements `payments.md`, `payments_allocation.md` and `payments_cancel_credits_cash.md`.

## Names that do NOT mean what they look like
- **`GCCB_PAYMENT` does not exist.**
- **`GCCB_PAYMENT_ACCOUNT` is not a customer payment.** In the code (`PaymentAccountHelper`) it is the collection entry for a **domiciled notice**, i.e. the draft sent to the bank (direct debit). No detail table for it was found.
- **The customer payment is `GCCB_ONLINE_COLLECTION`.**

## Tables and keys

| Table | Rows | Content |
|---|---|---|
| `GCCB_ONLINE_COLLECTION` | 19,853,645 | **the customer payment.** PK `ID_ONLINE_COLLECTION`. `ID_PAYMENT_FORM`, `COLLECTION_AMOUNT`, `COLLECTION_DATE`, `COD_PAYMENT_MODE_TYPE`, `COD_COLLECTION_STATUS_TYPE`, `ID_LOT`, `ID_LOT_DETAIL`, `IND_REMAINING`, `REVERSAL_DATE` |
| `GCCB_COLLECTION_NOTICE_BILL` | 66,690,567 | **the payment -> notice -> bill link**: `ID_ONLINE_COLLECTION`, `ID_NOTICE`, `ID_BILL`, `ID_PAYMENT_FORM`, `COLLECTION_AMOUNT`, `ACTIVE_IND`, `PAYMENT_DATE`, `COD_NOTICE_STATUS`, `COLLECTION_BILL_STATUS`, `ID_PAYMENT_ACCOUNT`, `SOLVE_TYPE`, `REALLOCATION_DATE` |
| `GCCB_PAYMENT_ACCOUNT` | 7,284,550 | domiciled-notice collection entry: PK `ID_PAYMENT_ACCOUNT`; `ID_PAYMENT_FORM`, `PAYMENT_ACCOUNT_AMOUNT`, `COD_PAYMENT_ACCOUNT_STATUS` (`GCCB_PAYMENT_ACCOUNT_STATUS`, 8 rows), `COD_COLLECTION_FORM_TYPE`, `ID_COLL_BY_ACCOUNT`, `ID_COLL_BY_CARD`. Links to notices through `GCCB_NOTICE_PAYMENT_ACCOUNT` |
| `GCCB_LOT` | 8,788,421 | `COD_LOT_STATUS`, `COLLECTION_AMOUNT`, processed counts and amounts, `ID_BANK_RECONCILIATION` |
| `GCCB_LOT_DETAIL` | 21,485,612 | `ID_LOT`, `DETAIL_AMOUNT`, `COD_DETAIL_TYPE`, `COD_LOT_DETAIL_STATUS`, `REFERENCE`, `ID_CONTRACTED_SERVICE`. `GCCB_ONLINE_COLLECTION.ID_LOT_DETAIL` points to it |
| `GCCB_CASH_MOVEMENTS` | 269,364 | cash: `ID_ONLINE_COLLECTION`, `ID_LOT_DETAIL`, `ID_CASHIER` |
| `GCCB_REMAINING_AMOUNT` | 2,160,086 | unapplied amount / credit (see below) |
| `GCCB_REMAINING_HISTORY` | 4,675,641 | `ID_ASSOC_REMAINING`, `USED_AMOUNT`, `SOLVE_TYPE`, `ID_BILL` |

## How a payment is applied (`OnlineCollectionHelper`, `NoticeHelper`, `GccomInterfacesHelper`)
1. **Allocation:** `AllocationRuleManager` picks a rule (e.g. `DUE_DATE`, or `7000APOTYP` pending amount). `SequentialPaymentAllocator` or `PriorityMatrixPaymentAllocator` splits the amount over the notice-bill pairs. (Which rule is the default is configured in the allocation rule tables.)
2. `applyCollectionToBill` inserts `GCCB_COLLECTION_NOTICE_BILL` through `insertNoticeBill`.
3. `GCCB_NOTICE_BILL.BILL_PENDING_AMOUNT` drops (`NoticeHelper.substractFromNoticeBillPendingAmount`).
4. `GCCB_NOTICE.PENDING_AMOUNT` drops (`NoticeHelper.updateStatus`). Notice status becomes **`ESTAVI0003` settled** at zero, or **`ESTAVI0008` partially collected**. (`ESTAVI0001` generated; `ESTAVI0004` overdue.)
5. `GCCOM_BILL.PENDING_AMOUNT` drops (`GccomInterfacesHelper.updateBillStatus`). **`COLLECTION_STATUS` becomes `ESTFAC8801` (collected) when the pending amount reaches zero**, rounded to the currency. Otherwise it keeps its current value (`ESTFAC0005` invoiced, or an agreement, installment or budget status). A row is added to `GCCOM_HIST_STATUS_BILL`. When a paid bill is un-paid again, `paidReconectBill` is called.
6. The collection amounts feed the accounting aggregation (`GCACC_COLL_OPERATION_DETAIL`; see `accounting_erp.md`).

So a payment lowers the pending amount in **three places**: notice-bill, notice, bill. The audit trail is `GCCB_COLLECTION_NOTICE_BILL`.

## Unapplied amounts and credit: `GCCB_REMAINING_AMOUNT`
- PK `ID_REMAINING`; `ID_PAYMENT_FORM`, `TOTAL_AMOUNT`, `REMAINING_AMOUNT`, `COD_MANAGEMENT_TYPE`, `COD_MANAGEMENT_STATE`, `ID_ONLINE_COLLECTION`, `ID_PAYMENT_ACCOUNT`, `ID_CONTRACTED_SERVICE`. `GCCOM_BILL.ID_REMAINING` points here.
- **Creation:** `RemainingAmountHelper.createOverPaymentCredit` or `insertRemaining`, when the payment exceeds what is due, or on deallocation, reallocation or transfer.
- **Use:** `applyCredits` applies a credit to bills later; `DailyCreditAllocationBatchMain` can do it as a batch.
- `COD_MANAGEMENT_STATE`: `ESTSOB0001` pending; `0002` managed; `0003` annulled; `0004` unclaimed; `0005` pending work request.
- `COD_MANAGEMENT_TYPE` examples: `1100RAMTYP` goodwill; `1600RAMTYP` overpayment transfer; `1700RAMTYP` overpayment cheque; `1800RAMTYP` work request; `2000RAMTYP` advance pay; `2200RAMTYP` finance; `2300RAMTYP` budget plan.
- Credit from deallocation: for fee and deposit bills (`TFGEN00004`, `TFGEN10006`) the credit becomes type `1800RAMTYP`.

## Other status codes
- **Collection (payment) status** `GCCB_ONLINE_COLLECTION.COD_COLLECTION_STATUS_TYPE`: `TIESCO0001` active; `0002` cancelled; `0004` reallocated; `0005` transferred; `0006` bounced.
- **Payment account** `COD_PAYMENT_ACCOUNT_STATUS`: `ESTAPU0001` to include; `0002` included; `0003` sent; `0004` paid; `0006` annulled.
- **Lot** `COD_LOT_STATUS`: `ESTLOT0001` in preparation; `0002` process pending; `0003` processed; `0007` cancelled or stopped.
- **Cash:** `ESTCAJ0001` open; `0002` closed.

## Not verified
- Labels of the codes in the catalog tables.
- `ESTAPU0005` and the remaining lot statuses.
- Which allocation rule applies by default (configured in the allocation rule tables).
