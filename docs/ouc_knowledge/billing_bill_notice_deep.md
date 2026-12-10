# OUC knowledge - Billing in depth: bill, bill lines, notice, balance and the batches from bill to final notice

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code- and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. Complements `billing.md`, `billing_calculation.md` and `billing_printing_numbering.md`; the reading side is in `readings_to_bill_chain.md`.

## Names that do NOT exist
- There is **no `GCCOM_BILL_NOTE`** and **no `GCCOM_NOTICE`**. The notice tables are `OUC_ADMIN.GCCB_NOTICE*`.
- Credit and refund notes are **bills of another `BILL_TYPE`** (`GCCOM_GENERABLE_BILL_TYPE`, codes `TFGEN*`), with `REFUND_NOTE_NUMBER` and `REFUND_NOTE_EMISSION_DATE` on the bill.

## Bill and its lines

| Table | Rows | Key columns |
|---|---|---|
| `OUC_COMMON_ADMIN.GCCOM_BILL` | 166,409,278 | PK `ID_BILL`. `BILLING_STATUS` and `COLLECTION_STATUS` (both -> `GCCOM_BILL_STATUS`, 37 rows); `BILL_TYPE` (`GCCOM_GENERABLE_BILL_TYPE`); `BILLING_TYPE` (`GCCOM_BILLING_TYPE`, 11 rows). Links: `ID_PAYMENT_FORM`, `ID_BILLING_SERVICE`, `ID_CONTRACTED_SERVICE`, `ID_BILLING_PERIOD`, `ID_ACCOUNTING_CYCLE`, `ID_REMAINING` (-> `GCCB_REMAINING_AMOUNT`, the credit balance). Amounts and dates: `TOTAL_AMOUNT`, `PENDING_AMOUNT`, `TAX_BILL_AMOUNT`, `NOTTAXBILL_AMOUNT`, `EXPIRATION_DATE`, `DISPATCH_COLL_DATE`. Flags: `IND_ESTIMATED`, `IND_HAS_ANOMALOUS`, `IND_ONLINE` |
| `OUC_ADMIN.GCCOM_BILLING_CONCEPT` | 470,061,713 | `ID_BILL`, `COD_CONCEPT`, `CONCEPT_AMOUNT`, `CONCEPT_PENDING_AMOUNT`, `ID_FARE`, `ID_TAX`, `ID_ONETIME_CHARGE`, `FROM_DATE`, `TO_DATE` |
| `GCCOM_BILLING_CONCEPT_DETAIL` | 643,571,522 | `ID_BILLING_CONCEPT`, `PRICE`, `CONSUM_TYPE`, `BLOCK_TYPE`, `UNIT` |
| `GCCOM_TAX_BILLINGCONCEPT` | 122,191,312 | taxes per concept. (`GCCOM_TAX*` tables are tax parameters) |
| `GCCOM_BILLED_USAGE` | 99,041,007 | `ID_BILL`, `USAGE_TYPE`, `USAGE`, `UNITS`, `ADJUST_USAGE` |

- `BILLING_TYPE` codes: `TIPFAC0001` cycle; `TIPFAC0002` out of cycle; `TIPFAC0004` off cycle; `TIPFAC0010` reference substitution.

## Bill, notice and balance

| Table | Rows | Content |
|---|---|---|
| `GCCB_NOTICE` | 64,025,984 | PK `ID_NOTICE`. `ID_PAYMENT_FORM`, `COD_NOTICE_STATUS` (`GCCB_NOTICE_STATUS`, 6 rows; `ESTAVI0004` overdue), `COD_NOTICE_TYPE` (2 types), `TOTAL_AMOUNT`, `PENDING_AMOUNT`, `OVERDUE_DATE`, `SEND_DATE` |
| `GCCB_NOTICE_BILL` | 164,718,133 | **the bill-to-notice link**: `ID_NOTICE`, `ID_BILL`, `NOTICE_BILL_AMOUNT`, `BILL_PENDING_AMOUNT`. One notice can group many bills |
| `GCCB_NOTICE_PAYMENT_ACCOUNT` | 69,449,881 | payments applied to a notice: `ID_NOTICE`, `ID_PAYMENT_ACCOUNT`, `NOTICE_PAYACCOUNT_AMOUNT` |
| `GCCB_NOTICE_COMPOSITION` | 63,987,381 | the printed or sent representation: `XML_NOTICE_DATA`, `PRINTING_STATUS`, `PDF_PATH` |
| `GCCOM_NOTICE_TMP` | 12,583 | pre-notice staging table (`1000NOTEMP` to `4000NOTEMP`; see `billing_notemp.md`) |

- **Account balance:** the pending amount of the account is the sum of `PENDING_AMOUNT` on bills and notices. A **credit balance** is kept in `GCCB_REMAINING_AMOUNT`.

## Bill status codes `ESTFAC*` (`BILLING_STATUS` and `COLLECTION_STATUS`; names are the code constants)

| Code | Meaning |
|---|---|
| `ESTFAC0008` | conformed (generated) |
| `ESTFAC0012` | in invoicing process / waiting for collection |
| `ESTFAC0015` | waiting for invoicing / in collection process |
| `ESTFAC0005` | invoiced |
| `ESTFAC8801` | collected |
| `ESTFAC0007` | cancelled |
| `ESTFAC0016` | waiting for final bill |
| `ESTFAC0017` | cancel and refund |
| `ESTFAC0018` | cancel pending |
| `ESTFAC0010` / `0022` / `0027` | claimed / claim rejected / claim cancelled |
| `ESTFAC0028` | disputed and rebilled |
| `ESTFAC0029` | disputed and cancel pending |
| `ESTFAC0030` | complementary |
| `ESTFAC0031` | pending approval |
| `ESTFAC0041`, `0050`, `0051` | compensated |
| `ESTFAC0042` | rebilled |
| `ESTFAC8802` / `8810` / `8812` / `8814` | transferred debt / true bill / financed / bill sent |

- The constants for `0012` and `0015` carry **two names in different classes**: check `GCCOM_BILL_STATUS` for the labels.

## Batches from bill to final notice
1. **`INCMSBID10`** (`INCMSBID10_ITB.sh`, `INCMSBID10_ITBC.sh` calendar): `GccomBillingBatchMain` takes items to bill and creates the bill. `GccomConform` sets `ESTFAC0008`, or `0030`, `0028`, `0031` for special cases.
2. **`INCMSSGD10`**: `StatementGenerationBillBatchMain` extracts the conformed bills per account (`ConformedBillsExtractorHelper`). Sets `ESTFAC0012` then `ESTFAC0015` and clears the account's `IND_INVOICING` flag. The condition parameter is `EMTCHGCOND`.
3. **`INCMSSGD15`**: `GccomStatementCreationBatchMain` and `NoticeGenerationProcess` process the `1000NOTEMP` and `2000NOTEMP` pre-notices and create `GCCB_NOTICE` and `GCCB_NOTICE_BILL`. They set the bill to `ESTFAC0005` with a new `COLLECTION_STATUS` (`ESTFAC8801` if already paid) and its `EXPIRATION_DATE`. They set the pre-notice to `3000NOTEMP`, or `4000NOTEMP` if cancelled.
4. **Print chain:** `INCMSSGD19` (`GenerateStatementUrlQRBatchMain`) creates the QR URL; `INCMSSGD20` (`GenerateStatementXmlBatchMain`) creates the XML; `INCMSSGD25` (`StatementToPrintJasperBatchMain`) renders the PDF; `INCMSSGD28` (`PackStatementBatchMain`) packs the statements and writes `GCCB_NOTICE_COMPOSITION`.
5. **Pre-notice cleanup:** `INCMSSGD05` (`GccomPrenoticeDeleteBatchMain`).

## Not verified
- Labels of the `ESTFAC` codes in `GCCOM_BILL_STATUS` (37 rows).
- What sets `COLLECTION_STATUS` after notice generation (passed in from the notice-generation parameters).
- Where `INCMSSGD10` creates the `1000NOTEMP` rows: `GccomDispatchCollHelper` writes them; its caller was not traced.
