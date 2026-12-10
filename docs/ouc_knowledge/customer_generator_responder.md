# OUC knowledge - Customer service: generator rental and the Responder Rx Calls batch (EWA)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot (`oucewa-PRE/data.js`), not production; to get current values run `SELECT COUNT(*) FROM OUC_ADMIN.<table>`.

## Generator rental (EWA only)

- Each rental event is tied to an RCCS complaint through `ID_COMPLAINT` (FK `FK_EWAGCCCGENEVENT_COMPLAINT`). There is no "contract" table for this module.
- All three tables are in `OUC_ADMIN`. Audit columns `CREATE_DATE`, `UPDATE_DATE`, `UPDATE_USER`, `UPDATE_PROGRAM`, `OPTIMIST_LOCK` are on all of them and left out below.

| Table | Columns | Rows (PRE) |
|---|---|---|
| `EWA_GCCC_GENERATOR_EVENT` | `ID_GEN_EVENT`, `ID_COMPLAINT`, `EVENT_NAME`, `CONNECTION_DATE`, `CONNECTION_HOUR`, `DISCONNECTION_DATE`, `DISCONNECTION_HOUR`, `DAYS_RENTED` | 27 |
| `EWA_GCCC_GEN_RENTAL_DTL` | `ID_GEN_RENT`, `ID_GEN_EVENT`, `GENERATOR_TYPE`, `OPER_HOURS`, `STANDBY_HOURS` | 46 |
| `EWA_GCCC_GENERATOR_TYPE` | `COD_DEVELOP`, `COD_USER`, `NAME_TYPE`, `NAME_TYPE_XI18N` | 7 |

- One event has many rental detail rows (one per generator), joined by `ID_GEN_EVENT`. `GENERATOR_TYPE` points to the type catalog.
- The `ID_*` columns and `GENERATOR_TYPE` are NOT NULL. Whether `EWA_GCCC_GEN_RENTAL_DTL.ID_GEN_EVENT` has an FK was not checked.

### Who writes and reads them
- **Writer:** only `EwaSaveGeneratorRccsService`, which calls `EwaSaveGeneratorRccsServiceHelper` (`ewaouc/domain/gccc/generator/`).
  - Event table: `saveOrUpdateGenEvent` inserts (`insertAll`) or updates `EwaGcccGeneratorEvent`.
  - Detail table: the helper inserts, updates or deletes (`deleteBatch`) `EwaGcccGenRentalDtl`.
- **Type table:** only read (`EwaGeneratorType.read` in the helper; `EwaGeneratorOtcBillingCalculationService` does `findByFindAll`). No code writes it; it may be filled by SQL scripts or a parameter screen (not checked).
- **Billing:** `EwaGeneratorOtcBillingCalculationService` (`.../generator/billing/`) only reads the event and detail tables. It does not write them. The name says the generator is billed as a one-time charge (OTC).
- **Web path:** `EwaGeneratorInformationFormController.js` -> `EwaSaveGeneratorRccsStore.js` -> posts to `generatorData/ewaSaveGeneratorRccs` (`EwaGeneratorDataController.java`). Action `ewaSaveGeneratorRccs` is registered in `ewaouc.servlets.gccc.generator.EwaSaveGeneratorRccsServlet.services`.

## Responder Rx Calls batch: `EWARESP001`

- **What:** each run pulls incoming Responder calls (Responder is the outage system, interface code `RESP`) and inserts any new `CALL_ID` into `OUC_ADMIN.EWA_GCCC_RESPONDER_RX_CALLS`. Rows in PRE: 0.
- **Class:** `ewaouc.batch.gccc.responder.EwaResponderRxCallsBatchMain` (multithreaded). **Script:** `ewaouc-main/scripts/bin/batch/EWARESP001.sh` (and `.bat`), run as `generic_batch.sh <class> EWARESP001.sh <date YYYYMMDD>`. **Log type:** `EWLOGRP001` via `EwaResponderRxCallsBatchLog`.

### Steps
1. `retrieveTasks` returns one task: the execution date passed to the script.
2. `treatTask` calls `EwaResponderRxCallsHelper.sendGetRXCalls(date)`.
3. `EwaResponderHelper.getRXCalls` builds a SOAP request, operation `GetRXCalls`, element `lastReceived`, with the execution date as value.
4. `EwaRESPInterface` (system `RESP`) sends it via `callInterfaceOperation("SEND_GET_RX_CALLS")`.
5. The helper parses each `b:CustomerCall` element of the response.
6. For each call it reads `EwaGcccResponderRxCalls` by `CALL_ID`. No row -> insert. Row exists -> nothing (existing rows are **never updated**).
7. On success `logBusiness.generateLogOk` writes the log entry.

### `EWA_GCCC_RESPONDER_RX_CALLS` (schema inferred, not confirmed)
- Key: `CALL_ID` numeric(15,0) NOT NULL (`PK_EWA_GCCC_RESPONDER_RX_CALLS`). `INCIDENT_ID` numeric(15,0) nullable.
- Address: `BLOCKNO`, `BUILDING`, `FLAT`, `STREET`, `REGIONNAME` varchar(100). `INCIDENT_STATUS` varchar(100). `CALL_CAUSE` varchar(500).
- Customer: `CUSTOMERNAME` varchar(200), `CUSTOMER_ACCOUNT` varchar(50).
- Times (datetime2): `TIME_OUTAGE`, `TIME_RECEIVED`, `TIME_RESTORED`.
- Audit columns NOT NULL. The `OUC_ADMIN` schema is inferred from the other `EWA_GCCC_*` tables.

### Errors
- `sendGetRXCalls` catches `BusinessRuleException`, XML parse, `SQLException`, `ParseException`, `IOException`. It only logs with `LOG.info` and returns false: no OK log entry, but the batch is **not failed or retried**.
- A missing XML tag or empty field raises `NullPointerException` or `NumberFormatException`; these are not caught there and propagate out of `treatTask`.
- `EwaResponderHelper`: `BusinessRuleException` -9 (`ERR_CREATE_SOAP_MESSAGE`, SOAP request cannot be built); -7 (`ERR_RECONNECT_CUSTOMER_FIELDS`, date cannot be converted; the constant is named for the reconnection flow and reused here).
- `EwaRESPInterface`: `K_ERR_OPER_NOT_EXISTS` for an unknown operation (numeric value not read).

## Not verified
- Message texts of `EWLOGRP001`. Its bundle is declared as `ewaouc.batch.gccb.bc.autopay.EwaResponderRxCallsBundle` (looks copied from the autopay batch) and no such bundle file was found.
- The RESP endpoint URL and the schedule (runtime configuration).
- How `EWA_GCCC_GENERATOR_TYPE` is filled; the actual column definitions of the Responder table (assumed).
- The outage notes mention a `TIME_OUTAGE` field read from the customer outage SOAP service: that is this batch (see `customer_outages_warnings.md`).
