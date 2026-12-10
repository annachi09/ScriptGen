# OUC knowledge - Readings leftovers: load curves, net metering credits, water conservation, auto credit transfer, macrometering, reminders, Route App

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. The queries behind several batches live in the "query system", which is not in the checkout, so some "main tables" come from code or the PRE dictionary and not from SQL.

## Load curves (`re/curve`)
- Curve intervals are imported from a file (`curveImportFromFile`) or pulled from the MDM (`getMDMCurve`). They can be cancelled (`curveCancelInterval`) and reported (`curveReport`).
- Tables (`OUC_ADMIN`): `GCGT_RE_LOAD_CURVE_INTERVAL` (0 rows), `GCGT_RE_LOAD_CURVE_DATA` (0 rows). The PRE snapshot holds no curve data.

## Net metering credits
- Credits are tracked per contracted service. They are consumed or applied by the billing helpers, the annual closure (`GccomNetMeteringAnnualClosureHelper`) and the meter swap flow (see `device_management.md`). A credit can be transferred to another account (`GcgtTransferCreditToAnotherAccountHelper`).
- Tables (`OUC_ADMIN`): `GCGT_RE_NETMET_CREDIT` (1,617), `GCGT_RE_NETMET_CREDIT_DETAIL` (1,943), `GCGT_RE_NETMET_CREDIT_HIST` (3,222), `GCGT_RE_NETMET_CREDIT_READING` (2,524), `GCGT_RE_NETMET_CREDIT_STATUS` (5), `GCGT_RE_CREDIT_TRANSACTION` (3,895), `GCGT_RE_CREDIT_TRANS_DETAIL` (4,118), `GCGT_RE_CREDIT_TRANS_TYPE` (7), `GCCOM_BILL_NETMET_CREDIT` (0).
- Credit status codes seen in code: `EECSTA0001` generated; `EECSTA0002` partially applied; `EECSTA0003` applied.

## Water conservation: `EWAWCD001` and `EWAWCD002`
- `EWAWCD001` (`EWAWaterConservationBatchMain`) extracts customer, meter and consumption data for the run date. It writes a pipe-delimited file `CSS_EWCD_<yyyyMMdd>.txt` in the folder given by property `WATER_CONS_FILE_PATH`, with code values translated through an equivalence query.
- `EWAWCD002` has no Java class. It runs the external jar `ewcdtransfertool-1.0.2-RELEASE.jar`, presumed to transfer that file to the EWCD (the water conservation partner). The jar was not inspected.
- Queries `EWA_GCGT_RE_GET_WATER_CONSERVATION` and `EWA_GCGT_RE_GET_EQUIVALENCE` are in the query system; the underlying tables are unknown.

## `EWARED21` (`EwaAutoCreditTransferBatchMain`): NOT a net-metering batch
- It automatically transfers a customer's remaining credit balance to other accounts. It selects accounts using the days threshold in parameter `CREDTRF` and checks eligibility per account (pending bills, anomalies, rebilling, RCCS, work-order credit refund, outstanding balance). Eligible amounts are moved with `RemainingAmountHelper.transferCredit`.
- Tables (`OUC_ADMIN`): `GCCB_REMAINING_AMOUNT` (2,160,086), `GCCC_COMPLAINT_REFUND` (72,825), `GCCB_REMAIN_REFUND_TYPE` (3). Extraction query `EWA_AUTO_CREDIT_TRANSFER` is not in the checkout.
- Related: credits and refunds in `payments_cancel_credits_cash.md`; complaint refunds (types 3083 / 3084) in `customer_complaints_rccs.md`.

## Macrometering
- A macrometering area is a line code that groups measuring points. Operations: `newMacrometeringArea`, `modifyMacrometeringArea`, `deleteMacrometeringArea`, `mpMacrometAreaAssociation` (assigns measuring points to an area).
- Tables: `OUC_ADMIN.GCGT_RE_MP_LINE_CODE` (2), `OUC_ADMIN.GCGT_RE_MP_LINECODE_GEOENTITY` (0), `OUC_COMMON_ADMIN.GCGT_RE_MEASUREMENT_POINT` (982,750).

## `INCMSRED80` (`GcgtReAutoreadingReminderBatchMain`)
- Base batch, no EWA override. It sends an SMS (`MOENV00006`, letter type `TIPLET0272`) to each account returned by query `RE_GET_AUTOREADING_REMINDER_ACCOUNTS` (output columns `ID_PAYMENT_FORM`, `ID_DEVICE`, `ID_OFFERED_SERVICE`). It is a **reminder to submit a self-reading**.
- The query's tables were not visible (query not in the checkout).

## Route App JSON: `INCMSRED60` (`EwaGcgtReRouteAppProcessBatchMain`)
- Takes the unload data that the external Route App returned for each route and parses it as JSON (`EwaGcgtReJsonLoadRouteInputSS`). The JSON carries the itinerary ID, times and the measuring-point list with readings and findings. A malformed JSON is logged with **error -2**.
- For routes whose status is not `RUSTA00005` (finalized) it loads the readings through `GcgtReExternalUnloadData.unloadRoute` and then processes the findings.
- Tables: `OUC_COMMON_ADMIN.EWA_GCGT_RE_ROUTE_INTERFACE` (92,049; holds the JSON and the process-error flag), `OUC_COMMON_ADMIN.GCGT_RE_ROUTE` (104,608), `OUC_ADMIN.GCGT_RE_FINDINGS` (28), `OUC_ADMIN.GCGT_RE_FINDINGS_TYPE` (3), `OUC_COMMON_ADMIN.EWA_GCGT_RE_READING_SRC` (9,705,684), `OUC_COMMON_ADMIN.EWA_GCGT_RE_READING_HIST_SRC` (39,597,569) (the EWA reading-source tables).
- See also the load / unload batches `INCMSRED*` in `readings.md`.

## Not verified
- The underlying tables of the `EWAWCD001`, `EWARED21` and `INCMSRED80` queries.
- What the `ewcdtransfertool` jar sends and where.
- Scheduling and runtime property values.
