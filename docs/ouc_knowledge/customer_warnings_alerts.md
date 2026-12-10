# OUC knowledge - Customer service: warnings and alerts (gccc)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE dictionary snapshot, not production; all tables are in `OUC_ADMIN`.
Both flows run on the base INCMS code. `ewaouc-main` has no Warning* or Alert* classes in this flow (its only overlap is a shadowed `CoConstants` whose `WarningStatus` enum is identical to the base one).
Warnings are tied to outages: see `customer_outages_warnings.md`.

## Tables

| Table | Rows | Key columns |
|---|---|---|
| `GCCC_WARNING` | 151,788 | `ID_WARNING`, `WARNING_CODE`, `WARNING_TYPE`, `WARNING_STATUS`, `ID_CUSTOMER`, `ID_ACCOUNT`, `ID_ADDRESS`, `ID_SECTOR_SUPPLY`, `ID_OUTAGE`, `ID_CONTACT_INFO`, `CONTACT_INFO` |
| `GCCC_WARNING_ATTRIBUTES` | 1,180,566 | `ID_WARNING`, `COD_MASTER_ATTRIBUTE`, `ATTRIBUTE_VALUE` |
| `GCCC_WARNING_TYPE` | 7 | `COD_DEVELOP`, `OUTAGE_TYPE`, `COD_PROCESS` |
| `GCCC_WARNING_STATUS` | 4 | `COD_DEVELOP` |
| `GCCC_ALERTS` | 295,113 | `ID_ALERT`, `ALERT_TYPE`, `ID_CUSTOMER`, `ID_SEGMENT`, `IND_NOTIFIED`, `EXPIRATION_DATE`, `ID_EMPLOYEE`, `BANNER_TYPE` |
| `GCCC_ALERT_TYPE` | 29 | `COD_DEVELOP`, `IND_NOTIFIABLE`, `LETTER_TYPE`, `IND_ONLY_PUSH`, `IND_SIGNATURE` |
| `GCCC_ALERT_ENTITY` | 424,345 | `ID_ALERT`, `COD_REFERENCE`, `ID_ENTITY` |

## Warning flow (`newWarning`, `warningMaintenance`)

- Handled by `NewWarningService` and `WarningsHelper.newWarning`. The status depends on the request mode:

| Mode | Meaning | Status set |
|---|---|---|
| 1 | existing outage | `0003STAWAR` |
| 2 | new outage | `0002STAWAR` if OMS (outage management) is enabled, otherwise `0003STAWAR` |
| 3 | done, no outage | `0004STAWAR` |
| 5 | self-service | `0001STAWAR` |
| 4 | maintenance only (update attributes and contact) | unchanged |

- Warning status codes: `0001STAWAR` treatment; `0002STAWAR` pending outage generation; `0003STAWAR` done with outage; `0004STAWAR` done with no outage.
- The helper inserts the `GCCC_WARNING` row, generates `WARNING_CODE`, saves the attributes in `GCCC_WARNING_ATTRIBUTES`, and saves the contact info if it is valid with a name.
- Rejected with `CC000587` if another warning for the same sector supply (NISS) is already in `0002STAWAR`.
- Mode 2 creates an outage, unless an active outage of the same outage type already exists for that NISS; then the warning is linked to the existing outage.
- Warning types are rows in `GCCC_WARNING_TYPE`; their codes are not in the code, check the table.
- `warningMaintenance` allows only mode 4; any other mode on an existing warning fails with `CC100123`.
- Errors: `CC100120` create; `CC100121` save contact info; `CC100122` save attributes; `CC100123` bad mode in maintenance; `CC100124` update; `CC000566` warning not found; `CC100126` invalid NISS; `CC000587` pending warning exists.
- Web: `/warningsMaintenance/newWarning` and `/warningsMaintenance/warningMaintenance` in `WarningsMaintenanceController`.
- **The code has no notification step for warnings.** Only the contact info is stored.

## Alert flow (`AlertService`, `AlertHelper.doAlertBusiness`)

- Web (all in `AlertsController`, all go to the same `AlertService`): `/alerts/createNewAlert` -> `newAlert`; `/alerts/modifyAlert` -> `modifyAlert`; `/alerts/notifyAlert` -> `notifyAlert`.
- `newAlert`: creates a manual alert, type `ALTYP00000`, `IND_NOTIFIED` = false. No expiration date given -> `2999-12-31 23:59:59`.
- `modifyAlert`: updates customer, segment, description, expiration date and `IND_NOTIFIED` (null becomes false).
- `notifyAlert`: only sets `IND_NOTIFIED` = true. **It sends nothing.**
- Alert type codes (`AlertHelper.AlertType`): `ALTYP00000` to `ALTYP00020`, plus `ALTYP10005` and `ALTYP10006`. Examples: `ALTYP00001` bill reminder; `ALTYP00004` disconnection; `ALTYP00005` reconnection; `ALTYP00018` campaign banner.
- Errors: -10 (no `ID_ALERT`, also used for any database error); -11 (neither customer nor segment); -12 (both customer and segment); -13 (expiration date not after today). The -11/-12 checks do not apply to `notifyAlert`.

### Who gets notified when an alert is created (`newAlert`)
- **Push notification:** to the customer in `ID_CUSTOMER` (a `GCCD_RELATIONSHIP` id), only if `ID_CUSTOMER` is non-zero and notifications are enabled. A failure is logged and does not stop the process.
- **Letter:** generated only if the alert type has a `LETTER_TYPE` and the request has a customer and an account. The send service is resolved for the account.
- **CRM:** if CRM is enabled and the customer is a CRM customer, the alert is also sent to the CRM.
- **Push-only types:** if `IND_ONLY_PUSH` is true on the alert type, no `GCCC_ALERTS` row is inserted.
- **Segment alerts** (`ID_SEGMENT`) do not go through push, letter or CRM. They are only stored; what reads them afterwards was not covered.

## Not verified
- The names and values of the 7 warning types, 4 statuses and 29 alert types (they live in the tables).
- Whether notifications, OMS and CRM are enabled (runtime settings).
