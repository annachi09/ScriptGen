# OUC knowledge - Readings in depth, part 1: the reading table, codes, writers, history

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code-derived and dictionary-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. Compare with `readings.md` (overview, anomalies, routes) and `readings_extras.md`.

## The reading table
- **`OUC_COMMON_ADMIN.GCGT_RE_READING`** (127,920,378 rows), PK `ID_READING`.
- **The previous and the current reading sit in the same row.** There is no separate previous/current table.

### Key columns
- **Links:** `ID_MEASURING_POINT` (-> `GCGT_RE_MEASUREMENT_POINT`), `ID_DEVICE` (-> `OUCW_ADMIN.GCGT_ME_DEVICE`), `ID_SECTOR_SUPPLY`, `ID_ROUTE` (-> `GCGT_RE_ROUTE`), `ID_BILLING_PERIOD` (-> `GCCOM_BILLING_PERIOD`), `ID_ACCOUNTING_CYCLE` (-> `GCACC_ACCOUNTING_PERIOD`), `ID_ESTIMATION_PROGRAM` (-> `GCCOM_CALCULATION_MODULE`), `ID_REBILLING_ACTIVITY`.
- **Previous and current:** previous = `READING_PREV_DATE` + `PREV_VALUE`; current = `READING_DATE` + `VALUE`. `ID_LAST_READING` points to the previous reading row (`FK_READING_READING_01`). Times are in `READING_PREV_TIME_TS` and `READING_TIME_TS`. `GCGT_RE_READING_RELATION` (6,903,176 rows) relates two readings (`ID_READING_PARENT` / `ID_READING_CHILD`).
- **Usage:** `USAGE_TYPE` (-> `GCCOM_CONSUM_TYPE`), `READING_USAGE`, `CORRECTED_USAGE` (with `CORRECTED_USAGE_UNIT`), `READY_USAGE`, `IND_USAGE_TO_CAL` (usage still to be calculated), `IND_NEGATIVE_USAGE`, `IND_ROLLOVER`, `IND_TOTALIZED`.
- **Flags:** `IND_ESTIMATE` (estimated), `IND_SELF_READ` (self-reading), `NO_READ_CODE` (-> `GCGT_RE_NO_READ_CODE`, 146 rows), `TELEMETERED_RQ`.
- **Index worth knowing:** `IDX_GCGT_RE_READING_09` on `ID_BILLING_PERIOD, ID_SECTOR_SUPPLY` is the access path for "readings of a billing period".

## Codes

**`READING_TYPE`** (`GCGT_RE_READING_TYPE`, 16 rows), codes seen in code: `TIPTL00001` installation; `00002` removal; `00003` cycle; `00004` control; `00005` direct connection; `00006` out of cycle; `00007` adjustment; `00010` disconnection; `00011` connection; `00017` distribution adjustment.

**`READING_SOURCE`** (`GCGT_RE_READING_SOURCE_TYPE`, 27 rows; enum `ReadingSource`): `0001READSO` mobile app; `0002READSO` roadmap; `0003READSO` telemeasured (MDM); `0004READSO` work order; `0005READSO` self-reading; `0006READSO` contract termination; `0007READSO` ad hoc; `0008READSO` back office; `0009READSO` anomaly; `0010READSO` rebilling; `0011READSO` to `0025READSO` cover confirm, correct, usage calc, billing and similar; `9999READSO` unknown.

**`READ_STATUS`** (`GCGT_RE_READ_STATUS`, 12 rows; constants in `GcgtReStateMachineMeasurements`):

| Code | Meaning |
|---|---|
| `0500STSRED` | pending read |
| `0600STSRED` | pending backup |
| `1000STSRED` | available |
| `1500STSRED` | pending curve |
| `3000STSRED` | processing |
| `4000STSRED` | usage calculated |
| `5000STSRED` | anomalous |
| `6000STSRED` | sent to billing |
| `7000STSRED` | billed |
| `7001STSRED` | fraud billed |
| `8000STSRED` | terminated |
| `9000STSRED` | pending verification |

- **Estimated** has no source code: it is `IND_ESTIMATE = true` plus `ID_ESTIMATION_PROGRAM`.
- **Anomaly:** `GCGT_RE_ANOMALY.ID_READING` (4,787,025 rows) points to the reading and to `GCGT_RE_ANOMALOUS` (3,372,416, by `ID_ANOMALOUS`). `GCGT_RE_ANOMALOUS` holds `ID_MEASURING_POINT`, `STATUS`, `ANOMALY_DATE`, `RESOLUTION_DATE`.

## How a reading row is created (several writers, none exclusive)
- **Generation:** `GcgtReGenerationReadingBatchHelper` (batch `INCMSRED01`) creates the next reading row for each MP and route. It sets `ID_LAST_READING`, `PREV_VALUE`, `READING_TYPE`, `READ_STATUS`, `IND_ESTIMATE`, `IND_SELF_READ`.
- **Capture:** `GcgtReReadingHelper` sets `READING_AVAILABLE` (`1000STSRED`) or pending validation. For telemetered reads it sets the source to telemeasured and sets `IND_ESTIMATE` for estimated ones.
- **Route App:** `INCMSRED60` (`EwaGcgtReRouteAppProcessBatchMain`) loads the route JSON through `GcgtReExternalUnloadData.unloadRoute` (see `readings_extras.md`).
- **EWA source flags:** `EWA_GCGT_RE_READING_SRC` (9,705,684 rows): `ID_READING`, `IND_HHT`, `IND_MDM`, written by `ReReadingSourceHelper`. `EWA_GCGT_RE_READING_MDM_SEQ` (27,827,674): `ID_READING`, `SEQ_ID`.
- **Other writers:** `GcgtReCorrectMeterReadsHelper`, the rebilling and adjustment helpers, `UsageEstimationHelper` and `GccomUsageCalculationHelper` also insert reading rows.

## History
- `GCGT_RE_READING_HIST` (165,108,308): one row per modification (`ID_READING`, `MODIFICATION_DATE`, `MODIFICATION_USER`, `READ_STATUS`, `READING_SOURCE`).
- `GCGT_RE_READING_SOURCE_HIST` (25,167,932): what a source parameter changed on a reading.
- `EWA_GCGT_RE_READING_HIST_SRC` (39,597,569): the EWA flag history.

## Not verified
- Labels in the catalog tables.
- Exactly which writer creates each reading type in an EWA run.
- The exact code that sets the self-reading source `0005READSO` (the `IND_SELF_READ` flag was seen set; the source assignment was not traced).
