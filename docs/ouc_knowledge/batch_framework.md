# OUC knowledge - Batch framework: how a batch runs, is logged and scheduled

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. The framework base classes (run loop, threading) are **not in the checkout** (they come from the framework jar), so the thread count and threading details are not verified. Row counts are from the PRE snapshot, not production.

## How a batch runs
- A batch is a Java class started by a shell script, `generic_batch.sh`. Each batch has a wrapper script (for example `EWARESP001.sh`) in `ewaouc-main/scripts/bin/batch/`. The wrapper calls:
  `generic_batch.sh <class> "<script>.sh" <YYYYMMDD> [param2] [-t tenant]`
- `generic_batch.sh`:
  1. sources `setEnv.sh` (defines `INCMS_HOME`, `JAVA_HOME`, `LOGS`, `BATCH_JVM_XMX`);
  2. requires `-t <tenant>` if `MODE_TENANT` is true;
  3. creates the folder `${LOGS}/<yyyymmdd>/<script>/`;
  4. runs `java -server -Xms1024m -Xmx${BATCH_JVM_XMX} -Dincms.log_dir=... -Disf.persistence.cache_enabled=true <class> <date> [param2]`.
  - Defaults can be overridden with the variables `vmMode`, `Xmx`, `Xms`, `arqv10CacheEnabled`, `extraOptions`.
- **Super-process chaining:** a script can set `SUPER_PROCESS` (becomes `-Darqincms.batch.superprocess=...`) and call `generic_batch.sh` several times in sequence. Example: `INCMSRED01.sh` runs `GcgtReReadingsGenerationBatchMain` twice, with extra parameter 0 and then 1. Composite scripts such as `INCMSICD10` simply call other scripts (see `accounting_erp.md`).
- `batch_template.sh` passes its arguments in a different order from `generic_batch.sh` (date first, class last). It looks out of date: do not copy it.
- **Class contract:** batch classes extend `BatchGenericRetrieveAndTreatMultiThread` or `AbstractBatchServiceForDateMultiThread`. `getProcessName()` returns the process code (for example `EWARESP001`).
- **Task retrieval:** `retrieveTasks(connection, session, date)` returns a list of tasks; `treatTask(connection, session, date, task)` is then called once per task. Other hooks: `executedTasks`, `executedAllTasks`, `nextExecucionParameters`. A task can be a date, an ID or a VO (the Responder batch returns one date; `INCMSCAD05` returns segment IDs).

## How execution is logged
- **Console files:** `<script>_<timestamp>.log` and `.err` under `${LOGS}/<yyyymmdd>/<script>/`.
- **Business log (DB), schema `OUC_ARQ_ADMIN`:**

| Table | Rows (PRE) | Content |
|---|---|---|
| `GCLG_LOG` | 1,302,139 | `ID_LOG`, `LOG_TYPE`, `PROCESS_DATE`, `ID_PROCESS`, `ID_USER`, `ID_COMPANY`. One row per batch run; `ID_PROCESS` is the task ID |
| `GCLG_LOG_DETAIL` | 12,998,571 | `ID_LOG`, `DETECTION_DATE`, `LOG_CODE`, `ENTITY1` to `ENTITY10`, `DETAILS` (truncated to 1,000 characters) |
| `GCLG_LOG_TYPE` | 180 | type catalog (for example `EWLOGRP001` for the Responder batch) |
| `GCLG_LOG_CODE` | 538 | one code per type and level |
| `GCLG_LOG_LEVEL` | 4 | level catalog |

- **Log levels** (`LogManager`): `COLOGL0001` OK; `COLOGL0002` warning; `COLOGL0003` error; `COLOGL0004` error without control.
- **Process catalogue:** `OUC_ARQ_ADMIN.GCBATCH_PROCESS_MASTER` (116 rows) holds `MODULE_NAME` and `COD_PROCESS`. `GCBATCH_LAUNCHCOND` (0 rows) holds launch conditions.
- **Module-specific control:** some modules add their own, e.g. `GCACC_CONTROL_BATCH` and the accounting period status in gcacc.

> **Useful for ScriptGen:** to see what a batch did on a day, query `GCLG_LOG` by `LOG_TYPE` and `PROCESS_DATE`, then `GCLG_LOG_DETAIL` by `ID_LOG` for level `COLOGL0003` (errors). `GCLG_LOG_TYPE` / `GCLG_LOG_CODE` give the meaning. This is code-derived: confirm the columns in the live DB first (schema-first rule).

## How a batch is scheduled
- No scheduler or cron configuration was found in the repository. The scripts are meant to be called by an **external scheduler** that supplies the date (and the tenant when required). Which scheduler EWA uses and the run times are **not verified**.
- `OUC_ARQ_ADMIN.GCOFF_TASK_SCHEDULE` (4,629,210 rows) is a **different** mechanism: it schedules servlet or service offline tasks (`SERVLET`, `SERVICE`, `PERIODICITY`, `TIME_START`, `SCHEDULE_STATUS_ID`). It is not for these shell batches. `PurgeGcoffTablesBatchMain` purges its tables.

## Return codes
- **0:** the Java process ended normally; the wrapper logs "ended successfully".
- **Non-zero N:** the wrapper logs "ended with errors with return code N" and "Batch with date ... could not be completed" to both `.log` and `.err`, then exits with N. Which Java conditions give which value is inside the framework jar (not verified).
- **1:** the wrapper's own exit when parameters are missing (usage message), when `INCMS_HOME` is missing, or when the tenant is required and not supplied.
- **Exit code 0 does not guarantee every record was processed.** Some batches (for example `EwaResponderRxCallsHelper`) catch errors, log them and return normally. Check `GCLG_LOG_DETAIL` for level `COLOGL0003`.

## Not verified
- Thread count and threading details (framework jar).
- Which external scheduler EWA uses, and run times.
- Which Java conditions produce which non-zero exit code.
