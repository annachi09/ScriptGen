# OUC knowledge - Bill printing, statement files and invoice numbering

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. There are **no `GCCOM_INVOICE_*` tables**: the `gccom/invoice` package holds only XML bean classes; numbering lives in `GCCB_*`. Batch ids that exist: INCMSSGD19, 20, 25, 28 (no 21-24, 26, 27). The two "not generated" extraction queries are not in the checkout, so what makes a row "pending" is not verified. The schedule is not in the repo (numeric order only suggests the sequence). Upstream creation of the notice XML data is INCMSSGD15 (see billing.md).

## Batches (execution date is the only parameter)
| Batch / class | Input | What it does | Output / tables |
|---|---|---|---|
| `INCMSSGD19` `GenerateStatementUrlQRBatchMain` | query `GCCB_GET_NOTICE_COMPOSITION_QR_NOT_GENERATED` (`QR_LEVEL`, `TOTAL_AMOUNT`, `NOTICE_NUMBER`, `REFERENCE_DATA`, `OVERDUE_DATE`) | builds the QR / URL of the statement; class from `GCCB_BARCODE_TYPE.CLASS_NAME` (EWA: `BarcodeEWAImpl`) | inserts `GCCB_NOTICE_COMPOSITION_URL`, updates `GCCB_NOTICE_COMPOSITION` |
| `INCMSSGD20` `GenerateStatementXmlBatchMain` | query `GCCB_GET_NOTICE_COMPOSITION_ALL_NOT_GENERATED` | unmarshals stored `XML_NOTICE_DATA`; per send service writes the statement XML (`StatementFileWriter`); if `LETMANGR` is not the internal manager wraps the XML with pre/post strings; for an SMS send service also sends the SMS (`GccomDispatchCollHelper.sendSMS`); then notifies the ISN interface of the bill issue | XML file per notice under a folder chosen by `StatementAbsolutePath*` classes (route, client, office...); on failure generated files are deleted |
| `INCMSSGD25` `StatementToPrintJasperBatchMain` | files for the date in `DATA_PATH` | PDF with Jasper (`GccomStatementToPrintHelper`); template from parameters `INVOICEFMT` (by billing type, rate type, fare group) and `LETTFORMAT` | sets `GCCB_NOTICE_COMPOSITION.PDF_PATH`; moves processed file to `BACKUP_PATH` |
| `INCMSSGD28` `PackStatementBatchMain` | `ORIGIN_PATH`, `DESTINATION_PATH`, `SEPARATOR` | packs files: PDF `"1"`, PS `"2"`, or TXT pack `PACK_EXTERNAL_PRINT`; writes an `Indice_*.txt` index; creates the printing lot | inserts `GCPR_PRINTING_LOT` and `GCPR_PRINTING_LOT_HSTATUS` (status `0500PRLOST`); sets `ID_PRINTING_LOT`, `PRINTING_STATUS`, `PRINTING_LOT_POSITION` on `GCCB_NOTICE_COMPOSITION` |

`GCCB_NOTICE_COMPOSITION` other columns: `GENERATION_DATE`, `SENT_DATE`, `IND_NOT_GENERATED`, `IND_RESEND`, `XML_SS_IMAGE`, `NOTICE_PREPRINT_NUMBER`, `COLOUR_BILL`, `IND_PRINT_IN_CYCLE`. EWA builds the bill image XML in `EwaGccomEmitStandardBillJAXB` (query `EWA_BI_GET_INFORMATION_FOR_BILL_IMAGE`). Not verified: what sets `GENERATION_DATE` / `IND_NOT_GENERATED` after INCMSSGD20; `GCPR_PRINTING_LOT` has 0 rows in PRE.

## Series and numbering (`OUC_ADMIN`)
| Table (rows) | Meaning |
|---|---|
| `GCCB_SERIES` (454) | `ID_SERIES`, `SERIAL_NUMBER` (the next number), `INIT_SERIAL_NUMBER`, `EMISSION_YEAR`, `SERIES_TYPE`, `ID_SERVICE_PROVIDER`, `IND_PROVIDER_INCLUSION`, `IND_MONTH_INCLUSION`, `ID_HHT`, `IND_ACTIVE` |
| `GCCB_SERIES_GROUP` (476) | links a series to a group type |
| `GCCB_SERIES_GROUP_TYPE` (16) | group types |
| `GCCB_PARAM_SERIES_GROUP_TYPE` (19) | `BILLING_TYPE`, `BILL_TYPE`, `NOTICE_TYPE`, `LETTER_TYPE`, `COD_GROUP_TYPE` - decides which group a document belongs to |
| `GCCB_ACCOUNT_SERIES` (4.6M) | `ID_PAYMENT_FORM`, `ID_SERIES`, `SERIAL_NUMBER` - per-account counter |

- Group types in code: `1000SRGRTY` in cycle, `1030SRGRTY` by request, `1040SRGRTY` notice, `1150SRGRTY` accounting file.
- **When assigned:** at the end of INCMSSGD15 (`generateBillAndNoticeNumber`), not in the billing batch. Bills first, then notices; notices sorted by notice type, dispatch date, company.
- **Bill number** (`GCCOM_BILL.BILL_NUMBER`, `NumberSequentialHelper.getSerialNumberForBilling`): account `REFERENCE` + yy + MM + series type + 4-digit counter from `GCCB_ACCOUNT_SERIES` (row created if missing). Series chosen by bill type and billing type via query `CB_NUMBERSEQ_GET_BILL_SERIES_GROUP`.
- **Notice number** (`GCCB_NOTICE.NOTICE_NUMBER`, `getSerialNumber`): yyyy (+ MM if `IND_MONTH_INCLUSION`) (+ provider company code if `IND_PROVIDER_INCLUSION`) + `SERIES_TYPE` + HHT serial if the series has an HHT + 10-digit zero-padded counter from `GCCB_SERIES.SERIAL_NUMBER` (read with row lock `updlock`, then incremented). No series for the year and no HHT = previous year's series copied (`restartSerie`).
- Not found: a separate fiscal invoice number. `GCCOM_BILL.CUSTOM_BILL_NUMBER` exists but no code sets it. Payment reference and barcode: `GCCB_REFERENCE_DOCUMENT`, `GCCB_REF_DOC_BILL`, `GCCB_REF_DOC_BARCODE`.
- Observation: account series are created with `INIT_SERIAL_NUMBER`, but the first number returned uses `GCCB_SERIES.SERIAL_NUMBER` (not checked against data).

## Invoice copies (`gccb/dist`, `domain/gccb`)
- Services: `getInvoiceCopy`, `sendMassiveInvoiceCopy`, `sendInvoiceEmail`, `getCollectionLetterCopy`.
- Print type `MODTYP0001` original, `0002` copy, `0003` duplicate. Copies/duplicates use online templates `Online_Copie` and `Online_Duplicate`. An original is marked as generated on the composition.
- Register `GCCB_INVOICE_COPY_REGISTRY` (430,191 rows): `ID_PAYMENT_FORM`, `ID_NOTICE`, `COPY_DATE`, `COPY_EMPLOYEE`, `COPY_TYPE`, `SEND_EMAIL`.

## Code families
- Printing lot `xxxxPRLOST` (`GCPR_PRINTING_LOT_STATUS`, 11 rows): 0500 generated/pending, 1000 printed, 1500 assigned, 5000 repart, 6000 manual or recycled (code uses both names), 7000 finished; 4 other rows unknown.
- Document type `DOCTYP`: 2000DOCTYP letter, 4000DOCTYP buncher.
- Letter types `TIPLET`: 0018 invoice, 0150 credit note, 0305 cover lot. Debit-note bill type `TFGEN10025`.
- Print/send configuration: `GCCOM_PRINT_TYPE` (3), `GCCOM_STATEMENT_GENERATE_TYPE` (3), `GCCOM_SEND_SERVICE_CONF` (49), `GCCOM_SEND_SERVICE`, `GCCB_SEND_SERVICE_LETTER`, `GCCOM_PRINT_FORM_BILL`.

## Error codes
- INCMSSGD19: `BI900222` reading compositions, `BI900224` no QR (warning), `BI900225` no QR, `BI900226` inserting URL, `BI900227` updating composition, `BI900228` OK.
- INCMSSGD20: log codes 1 success, 2 error, 3 waiting. INCMSSGD25: 1 file generated, 2 failed; `BI201790` print statement. INCMSSGD28: correct package / error creating package (constants named, values not read).
- Numbering (`CollectionErrorBundle`): 9100 group not found, 9101 series configuration not found, 9102-9104 series for copy not found (cycle, request, notice), 9105 HHT without code, 9106 reading HHT, 9107/9108 series or letter series not found, 9140 account not found, 9141 account series not found.
- Copies: `CB500000` inserting copy history, `CB200015` / `CB200016` mass send OK / not OK, `CB200017` business log not created, `CB200021` no e-mail for the send service. Notification: `BI401805`, `BI401806`.

Not verified: the two extraction queries, real property values (paths, formats), the active series group configuration, any EWA-specific fiscal numbering rule.
