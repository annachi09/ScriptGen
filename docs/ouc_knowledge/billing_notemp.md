# OUC knowledge - Notice temp status codes (`GCCOM_NOTICE_TMP`, `*NOTEMP`) and who writes `5000NOTEMP`

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. The catalog `GCCOM_NOTICE_TMP_STATUS` has 4 rows in PRE; its row contents were not visible, so the list below comes from Java constants.

## The answer to the open question: who writes `5000NOTEMP`?

- **Nothing in the checkout writes or reads `COD_STATUS = '5000NOTEMP'`** on `OUC_ADMIN.GCCOM_NOTICE_TMP`. The string appears nowhere in `SW/` (Java, SQL, XML, properties, scripts, JS), `docs/` or `oucewa-PRE/data.js`.
- The catalog has 4 rows, which fits the four codes the code uses (`1000NOTEMP` to `4000NOTEMP`).
- So if `5000NOTEMP` is in the data, it was written **outside this code**: a manual update, a script or a data migration that is not in the repository. Not verified: whether any process writes it at runtime from values read from the DB. Every `setCodStatus` found takes a constant, except `updateStatusPrenotice`, whose only caller passes `4000NOTEMP`.
- **Nothing filters on `5000NOTEMP`.** Rows with that code are ignored by the notice-generation and prenotice-delete code (see "What reads the status").

### Check it in the DB (read-only; ScriptGen's "Who sets NOTEMP?" button does a version of this)
```sql
SELECT * FROM OUC_ADMIN.GCCOM_NOTICE_TMP_STATUS;
SELECT TOP 20 * FROM OUC_ADMIN.GCCOM_NOTICE_TMP WHERE COD_STATUS = '5000NOTEMP';
```
The audit columns `UPDATE_PROGRAM` and `UPDATE_USER` on those rows should show what wrote them.

## Codes the code does use

| Code | Meaning | Written / read by |
|---|---|---|
| `1000NOTEMP` | pending to invoice | `GccomDispatchCollHelper`, `NoticeGenerationProcess` (line 1617), `NoticeGenerationService`. `ewaouc-main/scripts/sql/UPDATES_SWEEP_NUM_11.sql` inserts rows into `gccom_notice_tmp` with this code: the only SQL that writes the column |
| `2000NOTEMP` | generating notice (called `STATUS_GENERANDO_AVISO` in `NoticeGenerationService` / `NoticeGenerationHelper`; "generated" in `GccomPrenoticeTreatmentHelper` line 247 and a comment in `GccomStatementCreationBatchMain` line 215) | |
| `3000NOTEMP` | notice generated | written by `OnlineStatementProcessHelper` (line 276), `NoticeGenerationService`, `NoticeGenerationHelper` (line 602). `GccomPrenoticeDelete` / `GccomPrenoticeDeleteBatchMain` call it `CREATING_NOTICE_STATUS_TAG_NAME` and select it for deletion |
| `4000NOTEMP` | cancelled or annulled | written by `NoticeGenerationProcess` (line 957) through `updateStatusPrenotice`, and by `GccomDispatchCollHelper` (line 344); also used by `RebillingActivityHelper` and `GccomPrenoticeDelete` |

- The labels for `2000NOTEMP` and `3000NOTEMP` differ between classes; check the catalog table for the real meaning.

## What reads the status
- `GccomPrenoticeDelete` and `GccomPrenoticeDeleteBatchMain` (`findByCodStatusAndCodStatus`) read only `3000NOTEMP` and `4000NOTEMP`.
- `NoticeGenerationService` and `NoticeGenerationHelper` read `2000NOTEMP` and `1000NOTEMP`.
- `GccomPrenoticeTreatmentHelper` reads `1000NOTEMP`.
- Other readers look up notices by bill or payment form (`findByIdBill`, `findByIdPaymentFormAndIdBillArray`) and do not filter on status: `OnlineStatementProcessHelper`, `RebillingActivityHelper`, `CreateInstallmentContractHelper`, `ConformedBillsExtractorHelper`.

## How this ties to the rest
- Bill issuance 0008 -> 0012 -> 0005 and the NOTEMP states are described in `billing.md` and `billing_printing_numbering.md`.
- In ScriptGen this explains why a notice stuck at `5000NOTEMP` never moves by itself: no batch picks it up. Any fix has to be a guarded UPDATE.
