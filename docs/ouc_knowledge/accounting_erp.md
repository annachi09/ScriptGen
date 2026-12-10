# OUC knowledge - Accounting and ERP interface (gcacc, INCMSICD batches)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. Tables are in `OUC_ADMIN`. Scripts are in `ewaouc-main/scripts/bin/batch/`.

## What it is

- The accounting interface turns billing and collection movements into GL (general ledger) accounting documents and sends them to the ERP.
- EWA customises **only the last step, the send** (`INCMSICD70`). Everything before it is base code.

## Tables

| Table | Rows | Role |
|---|---|---|
| `GCACC_BILLING_DOC` | 60,458,805 | billing documents |
| `GCACC_BILLING_MOV` | 141,527,286 | billing movements |
| `GCACC_COLL_OPERATION_DEF` | 144 | collection operation definitions |
| `GCACC_COLL_OPERATION_DETAIL` | 52,057,686 | collection movements |
| `GCACC_GL_DOCUMENT` | 12,875 | aggregated GL documents |
| `GCACC_GL_DOCUMENT_DET` | 131,641 | detail lines of GL documents |
| `GCACC_FILE_GL_HEADER` | 76 | header of a GL file |
| `GCACC_FILE_GL_DOCUMENT` | 12,876 | documents to send, with `SEND_STATUS`, `SEND_DATE`, `IND_RESEND` |
| `GCACC_FILE_GL_DETAIL` | 144,415 | debit and credit lines to send |
| `GCACC_ACCOUNTING_PERIOD` | 943 | accounting periods |
| `GCACC_CONTROL_BATCH` | 8,487 | batch control per period |
| `GCACC_GROUP_CONF_APPLIED` | 563 | group configuration applied |
| `GCACC_GROUP_CONF_APPLIED_DET` | 23,642 | detail of the above |

## INCMSICD batches

| Batch | What it does |
|---|---|
| `INCMSICD01` | bill update accounting period: opens the next period and closes the current one, based on parameter `ACPRIODDAY` |
| `INCMSICD02` | the same for collections; on close it triggers the pending-collection report |
| `INCMSICD05` | loads the group customer file sent by the ERP into `GCCB_GROUP_CUSTOMER` |
| `INCMSICD06` / `INCMSICD65` | block / unblock the accounting period |
| `INCMSICD09` | reverts the aggregation: mode 1 (billing); mode 2 (collections) runs as `INCMSICD29` |
| `INCMSICD10` | runs `INCMSICD09`, then `INCMSICD10_AGG`, which groups billing movements into GL documents |
| `INCMSICD15` | creates the billing GL file |
| `INCMSICD19` | reverts the town taxes |
| `INCMSICD20` | runs `INCMSICD19`, then `INCMSICD20_FILE`, which generates the town taxes file for the ERP |
| `INCMSICD30` | runs `INCMSICD29`, then `INCMSICD30_AGG`, which groups collection movements into GL documents |
| `INCMSICD40` | creates the collections GL file |
| `INCMSICD45` | loads the bank statement movement files sent by the ERP, to apply to debt |
| `INCMSICD50` | generates the RRL (Recaudacion a Liquidar) file for the ERP to offset its accounts |
| `INCMSICD55` | `GcaccUpdateFileGlDetailMainProcess` (no description found in code) |
| `INCMSICD60` | runs four sub-batches: `_CL` cleans pending collection documents; `_PC` produces the pending-collection Excel report and emails the addresses in `ACCMPYBTCH`; `_CV` collection validation; `_DV` debt validation |
| `INCMSICD70` | **sends the documents to the ERP**. The only batch EWA customises (`EwaGcaccAccountingInterfaceMainProcess`) |

- `INCMSICD07` and `INCMSICD08` exist only in `incms-main`, not in `ewaouc-main`.

## What goes to the ERP (`INCMSICD70`)

- **Selection:** `GCACC_FILE_GL_DOCUMENT` rows with `SEND_STATUS = ACFIST0002` (pending send), or `ACFIST0003` (error from a non-restrictive validation), or `IND_RESEND = 1`.
- **Preconditions:** an active accounting period for the process. Automatic accounting (`GcaccAutomaticAccHelper.checkAutomaticAccounting`) can also let it run.
- **Validations:** collection and debt validation restrictiveness comes from parameter group `PARAM_CONF_VALIDATIONS` (values live in the parameter table).
- **Message:** one SOAP/XML message per document, operation `Z_OUC_INBOUND_ACCOUNTING`, to system `ERP` (`EwaERPInterface`). Header: `PSTNG_DATE` (posting date), `DOC_TYPE`, `HEADER_TXT`. Each `ITEMS/item`: `ITEMNO_ACC`, `GL_ACCOUNT`, `POSTING_KEY`, `COSTCENTER`, `PROFIT_CTR`, `TAX_CODE`, `AMT_DOCCUR` (4 decimals). Debits are added first, then credits.
- **Authentication:** HTTP Basic, username and password class properties encoded in Base64 (`EwaErpHelper`).
- **Result:** a null response is success; the document gets `SEND_DATE` and `ACFIST0004` (sent), or `ACFIST0005` (sent with errors) if it was sent from `ACFIST0003`. A non-null response is logged as an error against the document and the document is not marked sent. **After the first error the batch stops sending further documents.**
- **File-based extras:** the town taxes file (`INCMSICD20_FILE`) and the RRL file (`INCMSICD50`). Where they are written and how they reach the ERP was not traced.

## Not verified
- Where the `INCMSICD15` and `INCMSICD40` outputs go (the GL file tables are populated, then `INCMSICD70` sends).
- The ERP endpoint and credentials (runtime configuration).
- Labels of the `ACFIST` codes; only `ACFIST0002` to `ACFIST0005` were seen.
