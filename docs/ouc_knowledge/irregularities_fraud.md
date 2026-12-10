# OUC knowledge - Irregularities and fraud (gctm/ir)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, which holds almost no data for this module (quantification tables have 0 rows), so real data cannot be seen there. All tables are in `OUC_ADMIN`.

## What it is

- An irregularity case is a suspected fraud or tampering at a supply (a meter or connection problem). It is investigated, qualified, quantified (the amount to charge) and then billed.
- Stored in `GCGT_IR_IRREGULARITY` and moved through a work-flow (`ID_GRAPH`, `COD_STATUS`). There is no EWA override of the `gctm/ir` classes.
- **Not to confuse with:** `EwaGccomIrregularitiesBatchMain` (batch **`EWAIRR002`**) is a separate EWA concept in gccom, built on `ID_IRREGULARITY_EVENT`. It creates a work order from an irregularity event and sends the customer an SMS or mobile notification. It does **not** use `GCGT_IR_IRREGULARITY`. Not analysed in detail.

## Tables

| Table | Rows (PRE) | Notes |
|---|---|---|
| `GCGT_IR_IRREGULARITY` | 4 | PK `ID_IRREGULARITY`. `IR_CODE`, `IRREGULARITY_TYPE`, `QUALIFICATION_TYPE`, `QUALIFICATION_SUBTYPE`, `COD_STATUS`, `ID_GRAPH`, `ID_ADDRESS`, `ORIGIN_TYPE`, `F_DETECTION`, `F_REVIEW`, `F_CLOSE_EXPEDIENT`, `VALORACION_ECONOMICA`, `ID_SPREAD_BILLING` |
| `GCGT_IR_IRREGULARITY_ATTR` | 39 | attributes |
| `GCGT_IR_SECTOR_SUPPLY` | 4 | supplies affected |
| `GCGT_IR_TYPE` | 13 | type catalog |
| `GCGT_IR_QUALIFICATION` | 4 | qualification catalog |
| `GCGT_IR_STATUS` | 13 | status catalog |
| `GCGT_IR_STATUS_LIST` | 18 | status history per case |
| `GCGT_IR_QUANTIFY` | 0 | quantification |
| `GCGT_IR_QUANTIFY_CONCEPTS` | 0 | charge concepts (`ID_ONETIME_CHARGE`) |
| `GCGT_IR_QUANTIFY_CONSUM` | 0 | consumption |
| `GCGT_IR_REVIEW` / `GCGT_IR_LIST_REVIEW` | 0 / 0 | reviews |
| `GCGT_IR_COMMENT` | 0 | comments |
| `GCGT_IR_BILLING_TYPE` | 2 | billing type catalog |

## Type and status codes
- Status codes seen in code: `ESRRE00001` presumed irregularity (the initial status); `ESRRE00004` in process; `ESRRE00010` cancelled; `ESRRE00025` solved. The other ~9 codes are in `GCGT_IR_STATUS`.
- Type and qualification codes (`IRREGULARITY_TYPE`, `QUALIFICATION_TYPE`) are not in code; they are in `GCGT_IR_TYPE` and `GCGT_IR_QUALIFICATION`.
- Quantification type `QNTFTYP003` = "resolution", the final quantification.

## Flow from detection to billing
1. **Detection and creation:** `GcgtIrIrregularityModify` (`GcgtIrIrregularityHelper.altaIrIrregularity`) inserts the case with `ESRRE00001`, generates `IR_CODE` and creates the responsible party. A case can also arrive from MDM through `newMDMirregularity`.
2. **Qualification:** `GcgtIrQualificationModify` sets qualification type and subtype.
3. **Review and field activity:** `GcgtIrGenerationReview` and `GcgtIrListReviewModify` handle reviews. `GcgtIrIrregularityFieldOrderService` generates the work order (see `work_orders.md`). `GcgtIrFieldActivityModify` moves the case to `ESRRE00004`.
4. **Work order end:** `GcgtIrEndFieldActivityModule` moves it to `ESRRE00025` when the work order ends, if the case is still `ESRRE00004`.
5. **Quantification:** `GcgtIrManageQuantificationService` saves `GCGT_IR_QUANTIFY` with concepts (`ID_ONETIME_CHARGE`) and consumption. Only one quantification per type per case.
6. **Amount calculation:** `GcgtIrGetCalculateResultOtc` and `IrregularityBillingHelper` calculate the one-time charge (OTC) through `GccomCalculateOneTimeCharge`.
7. **Authorization:** `GccomIRQuantificationRuleAuthorizationImpl` checks the final (`QNTFTYP003`) quantification against the attributes `QUANTAMOU` (max) and `QUANTMIN` (min) of the authorization type (see `billing_authorizations.md`).
8. **Billing link:** `ID_SPREAD_BILLING` on the case links the billing simulation; `disassociateIrrSimulation` clears it.
9. **Account link:** `GcgtIrAssociatePaymentFormService` associates the case to an account.
10. **Cancel:** `cancelIrregularity` sets `ESRRE00010`.

**Gap:** the step that issues the final invoice was **not found**. Everything up to the OTC calculation and the authorization is traced; the step that turns the quantification into a bill is not.

## Web actions
- `/irregularityManagement`: `irIrregularitySearch`, `irGetIrregularityById`, `gcgtIrIrregularityModify`, `irRelatedFieldActivity`, `IrNewSsForIrregularity`, `irGetSsByAddressAndSector`, others.
- `/quantificationMaintenance`: `irPrepareToQuantification`, `irGetQuantifyData`, `gcgtIrManageQuantification`, `gcgtIrGetCalculateResultOtc`, `billGetFareByIdIrregularity`, `disassociateIrrSimulation`.
- `/qualification`: `irQualificationType`, `irQualification`, `qualificationModify`, `irQualificationSubType`.
- `/reviewCalendar`: `irGetReview`, `irReviewList`, `gcgtIrGenerationReview`, `gcgtIrListReviewModify`.
- `/irregularitiesSearch`: `irSearchIrregularities`, `wfTrafficLights`.
- `/commentManagement`: `irComment`, `irCommentModify`.

## Related in other notes
- Fraud complaint types 5163 / 5164 and statuses `COMPLST154` / `155` (fraud work-order generation, billing fraud usage): `customer_complaints_rccs.md`. Work-flow module `EwaOucCancelFraudUsageWOModule`: `work_orders.md`.

## Not verified
- Labels of type, qualification and status codes, and the case life-cycle (work-flow steps in `GCGT_WF_*` are configured in the database).
