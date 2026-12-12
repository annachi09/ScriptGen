# OUC knowledge - Bill cancellation and rebilling chain

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot. Related: `billing_bill_notice_deep.md`, `payments_tables_deep.md`, `billing_notemp.md`.

**`GCCOM_BILL` has no `ID_BILL_REPLACED` column.** Original and replacement are linked through `OUC_ADMIN.GCCOM_RECL_REBILLED_BILL`.

## Link tables and keys
| Table | Rows | Content |
|---|---|---|
| `GCCOM_RECL_REBILLED_BILL` | 768,481 | PK `ID_REC_REB_BILL`. `ID_RECLAIMED_BILL` = original (cancelled or disputed) bill; `ID_REBILLED_BILL` = replacement; `ID_CREDIT_NOTE_BILL` = credit note bill; `ID_REBILLING_ACTIVITY`. For a substitute type (`TIPREF0004`, mass `TIPREF0005`) that is cancelled, the credit note is in `ID_CREDIT_NOTE_BILL` and `ID_REBILLED_BILL` is null |
| `GCCOM_REBILLING_ACTIVITY` | 289,934 | PK `ID_REBILLING_ACTIVITY`. `REB_ACTIVITY_STATUS`, `REB_ACTIVITY_TYPE`, `ID_RECLAMATION`, `ID_CUSTOMER`, `BILLS_NUMBER`, `AFFECTED_AMOUNT`, `DIVERGENT_AMOUNT`, `IND_COMPLEMENTARY`, `REASON_TYPE`, `BATCH_NAME`, `SELECTED_FROM_DATE`, `SELECTED_TO_DATE` |
| `GCCOM_HIST_STATUS_BILL` | 599,644,517 | each bill status change: `ID_BILL`, `COD_STATUS`, `COLLECTION_STATUS`, `PENDING_AMOUNT` |
| other links | | `GCGT_RE_READING.ID_REBILLING_ACTIVITY` marks readings created by the rebilling (source `0010READSO`); `GCCOM_ITEMS_TO_BILL.ID_REPLACED_ITEM_TO_BILL` = the item a new item replaces; `GCCOM_BILL.ID_REG_BILL` exists, meaning not read |

`GCCOM_BILL.BILLING_TYPE`: `TIPFAC0005` rebilling, `TIPFAC0006` rectification complementary, `TIPFAC0011` credit note.

## Bill status codes in this flow (`BILLING_STATUS`)
- `ESTFAC0010` reclaimed (disputed)
- `ESTFAC0027` reclaimed and cancelled; `0029` disputed and cancel pending; `0022` reclaim rejected
- `ESTFAC0028` disputed and rebilled: the original gets it once the rebill is done, and the new rebill bill is created with it too
- `ESTFAC0030` complementary (supplemental billing)
- `ESTFAC0042` rebilled (seen only as a constant)
- `ESTFAC0007` cancelled / annulled, set by `annulInvoice`
- `ESTFAC0008` conformed (normal bills)
- `ESTFAC0031` pending approval (online bills outside a cycle)
- `ESTFAC0041`, `0050`, `0051` compensated

## Rebilling activity status (`REB_ACTIVITY_STATUS`, `EREALB*`)
`0001` reclaimed, `0002` rejected, `0003` rebilled, `0004` complementary, `0005` batch recalculate, `0006` batch rebilling in progress, `0007` cancelled, `0008` anomalous, `0009` substitutive.

## What happens to the notice
`PaymentsBillingInterfaceHelper.annulInvoice` and `NoticeHelper.updateNoticeByBillCancellation`:
- `GCCB_NOTICE_BILL.BILL_PENDING_AMOUNT` and `NOTICE_BILL_AMOUNT` -> 0.
- `GCCB_NOTICE.TOTAL_AMOUNT` and `PENDING_AMOUNT` drop by the bill's amounts.
- If the notice has no other bill: `COD_NOTICE_STATUS` -> cancelled, `PENDING_AMOUNT` -> 0 (a history row is written first).
- If the notice was still a pre-notice (`GCCOM_NOTICE_TMP`): set to **`4000NOTEMP`**.

## What happens to payments (`adjustPayments`)
- The `GCCB_COLLECTION_NOTICE_BILL` row gets `REALLOCATION_DATE`, `SOLVE_TYPE = 2400RASTYP`, `REALLOCATION_REASON = "Rebilling"`.
- The amount is re-applied to the replacement bill if there is one; otherwise it becomes credit in `GCCB_REMAINING_AMOUNT` (`createOverPaymentCredit`, or the cancel-installment variant).
- Installment or budget-plan bills take a separate path (`installmentBillCancelled`, budget-plan status change). Financed or transferred bills (`ESTFAC8812`, `ESTFAC8802`) are handled differently in `adjustPayments`.

## Who does it
- `RebillingActivityTreatmentService` cancels the disputed bill and creates the new one.
- `RebillingActivityHelper`: `GccomReclRebilledBill` insert, credit note id, activity status.
- `GccomConform` creates the new bill, sets the disputed bill to `ESTFAC0028`, inserts `GCCOM_RECL_REBILLED_BILL`.
- **Batches:** `INCMSBID40` (`GccomBillingRebillingBatchMain`) = mass rebilling via `GccomExtractorMassiveRebillingBatch`; `INCMSBID45` (`GccomBillingRebillActBatchMain`) = loads the batch rebilling activities. Parameters `REBILLAUT`, `REBILLMIG`.

## Not verified
- Meaning of `GCCOM_BILL.ID_REG_BILL`.
- Whether `ESTFAC0042` is still set.
- Labels of `REB_ACTIVITY_TYPE` codes other than `TIPREF0004` / `0005`.
