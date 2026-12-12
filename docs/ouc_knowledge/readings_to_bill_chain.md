# OUC knowledge - Readings in depth, part 2: from reading to usage to item-to-bill to bill

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code in `incms-main`; no EWA shadow of these classes was found. **Not DB-verified.** The selection queries are in the query system (not in the checkout), so two steps are inferred from indexes, not SQL. Row counts are from the PRE snapshot.

## The chain in one line

`capture (1000 / 9000)` -> **validation** -> `INCMSBID05 usage (4000)` -> **send to billing, ITB created (6000)** -> `INCMSBID10 bill (7000)`; anomalies hold a reading at `5000`, retried by `INCMSBID04` and resolved by `INCMSBID02`.

## 1. Validation on capture
- `GcgtReReadingHelper` stores the reading with `READ_STATUS = 1000STSRED` (available), or `9000STSRED` (pending verification) when validation is required.
- Validators: `GcgtReOnlineReadingValidationService` and the validators in `re/anom/`: high / low usage; lower reading; read period too long or too short; invalid or incorrect read date; number of equal readings; dial quantity; locked or inactive meter with non-zero usage; active meter with zero usage; no-read code.
- **Hold back:** a failing validator creates rows in `GCGT_RE_ANOMALOUS` and `GCGT_RE_ANOMALY` (`ID_READING`), and the reading goes to `5000STSRED`.

## 2. Usage calculation: batch `INCMSBID05`
- Class `GccomCalculationBatchMain`, using `GccomUsageCalculationHelper` and `UsageCalculationHelper`.
- Task retrieval: `MeasurementPointRegisterHelper.getMPForReading`, per sector supply, readings ordered per MP. **Only readings of type cycle (`TIPTL00003`), direct connection (`TIPTL00005`), move-out or cut-check ones start a pass.**
- `IND_USAGE_TO_CAL`: `MeasurementPointRegisterHelper.changeStatusDomain(ids, false)` sets it to false for the readings taken. Index `IDX_GCGT_RE_READING_04` on `READ_STATUS, IND_USAGE_TO_CAL` suggests the extraction filters on it (query not seen).
- Columns set (`UsageCalculationHelper`): `READING_USAGE` (usage from the meter); `CORRECTED_USAGE` with `CORRECTED_USAGE_UNIT`; **`READY_USAGE` with `USAGE_UNIT` = the billable usage**; `IND_ROLLOVER` when the meter turned over; `IND_NOT_USE_TO_ESTIMATE` when usage is negative or there was a rollover.
- Status: `READ_STATUS = 4000STSRED` (usage calculated). A copy of the previous row is written to `GCGT_RE_READING_HIST` first.

## 3. Anomalies and hold back
- Detected by `GccomAnomMeterPointHighUsage`, `GccomAnomMeterPointLowUsage` (and the rollover variant), and in `GccomSendToBillingControlHelper` at the moment of sending to billing.
- It inserts `GCGT_RE_ANOMALY (ID_READING, ID_ANOMALOUS)` and sets `READ_STATUS = 5000STSRED`, only for readings of the same MP as an anomaly, avoiding duplicates. **Held-back readings do not go to billing.**
- **`INCMSBID04`** (`GccomRetryUsageAnomaliesBatchMain`) retries retriable anomalies. **`INCMSBID02`** resolves expired anomalies. `GccomResolveAnomalousHelper` puts a resolved reading back to `4000STSRED`, or leaves it `5000STSRED`.

## 4. Send to billing (creates the item to bill, ITB)
- `GccomSendToBillingControlHelper.createItbAndChangeReadStatus`:
  1. builds the usage XML `GCCOM_ITEMS_TO_BILL_XML` (`GccomItemsToBillXml`);
  2. inserts **`GCCOM_ITEMS_TO_BILL`** (103,955,995 rows): `ID_BILLING_SERVICE`, `ID_XML`, `ID_BILLING_PERIOD`, `INI_DATE`, `END_DATE`, `BILLING_DATE`, `STATUS`;
  3. calls `changeReadingStatus`.
- ITB `STATUS` codes in code: `STTOBILL01` pending queue; `STTOBILL08` pending curve (tariffable MP); `STTOBILL02` waiting for another bill; `STTOBILL09` hierarchy being calculated; `STTOBILL04` cancelled.
- Reading status becomes **`6000STSRED`** (sent to bill); a copy goes to `GCGT_RE_READING_HIST`. If the contract is inactive and not billed, the reading takes a different status. Non-cycle readings sent with a cycle one take the cycle's `ID_BILLING_PERIOD`.

## 5. Billing: batch `INCMSBID10`
- Class `GccomBillingBatchMain`: takes ITBs through `GccomExtractorItemsToBill` and creates the bill (`GCCOM_BILL`).
- `GccomConform` sets `READ_STATUS = 7000STSRED` (billed) on the readings used (`READ_STATUS_BILLED`). Fraud billing (`GccomFraudBillingHelper`) uses `7001STSRED`.

## The link reading -> bill
1. Reading -> sector supply: `GCGT_RE_READING.ID_SECTOR_SUPPLY` (and `ID_MEASURING_POINT`).
2. Reading -> billing period: `ID_BILLING_PERIOD` (-> `GCCOM_BILLING_PERIOD`).
3. Sector supply -> contracted service: `GCCOM_CONTRACTED_SERVICE.ID_SECTOR_SUPPLY`.
4. Contracted service -> billing service: `GCCOM_BILLING_SERVICE.ID_CONTRACTED_SERVICE`.
5. Billing service -> ITB: `GCCOM_ITEMS_TO_BILL.ID_BILLING_SERVICE`.
6. ITB -> bill: `GCCOM_ITEMS_TO_BILL.ID_BILL` and `GCCOM_BILL.ID_BILLING_SERVICE`.
- **Reading -> ITB:** the item carries the readings **inside its XML** (`ID_XML`). There is **no direct `ID_READING` column** on the item, and `GCCOM_USAGES_ITEMSTOBILL` has 0 rows. So "which reading is behind this ITB" means reading the XML, or joining by billing period + sector supply.

## Useful for ScriptGen checks
- A reading stuck at `5000STSRED` has an open `GCGT_RE_ANOMALY` -> `GCGT_RE_ANOMALOUS`; an item stuck at `STTOBILL01/02/08/09` is waiting (queue, another bill, curve, hierarchy). See `billing.md` for the bill issuance side (0008 -> 0012 -> 0005).

## CORRECTION (2026-12-10, from the hierarchy answer)
The link table `OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL` **does exist** (119,755,722 rows): `ID_READING`, `ID_ITEM_TO_BILL`, `VALUE`, `PREV_VALUE`, `READY_USAGE`, `IND_ESTIMATE`, `READING_DATE`. The statement above that an item has no link to its readings other than the XML is wrong; the item has no `ID_READING` column, but this table ties them. See `billing_hierarchy_deep.md`.

## Not verified
- The exact filters of `getMPForReading` and `GccomExtractorItemsToBill`.
- Which of `1000`, `3000` or `4000` is the status at the start of each batch run; `3000STSRED` (processing) is defined but where it is set was not seen.
- Whether `ewaouc-main` runs this chain unchanged: no EWA override found, but batch scheduling is not in the repository.
