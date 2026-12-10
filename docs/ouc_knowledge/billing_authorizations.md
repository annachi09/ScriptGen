# OUC knowledge - Authorizations (gccom/authorization)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**; message texts are not in the checkout.

Authorizations are **generic approval records attached to a business entity**, with levels and amount thresholds. For billing they apply only through the online-billing amount anomaly; the same engine also covers rebilling, installments, guarantees, write-offs, service requests, work requests, irregularities and RCCS.

## Tables (`OUC_ADMIN`, PRE rows)
| Table | Key columns |
|---|---|
| `GCCOM_AUTHORIZATION` (392,448) | PK `ID_AUTHORIZATION`; `ID_AUTH_TYPE`, `ID_AUTH_LEVEL`, `ID_ENTITY` (object authorized), `AUTH_STATUS`, `GENERATION_DATE`, `DUE_DATE`, `DETECTION_VALUE`, `ORIGINAL_AMOUNT`, `ID_AUTH_PARENT`, `ID_AUTH_CHILD`, `ID_RESP_EXEC`, `REJECT_MOTIVE`, `AUTH_COMMENT`, `ID_BUSSINESS_UNIT`, `COD_GROUP_TYPE` |
| `GCCOM_AUTHORIZATION_HIST` (807,917) | copy of the row at each change (`HIST_DATE`) |
| `GCCOM_AUTHORIZATION_BILL` (52) | `ID_AUTHORIZATION`, `ID_BILL` - bills held by an authorization |
| `GCCOM_AUTHORIZATION_TYPE` (36) | `ID_AUTH_TYPE`, `AUTHORIZATION_CODE`, `COD_MASTER_TYPE`, `RULE_TYPE`, `FROM_DATE`, `END_DATE`, `ID_BUSSINESS_UNIT` |
| `GCCOM_AUTHORIZATION_LEVEL` (91) | `ID_AUTH_TYPE`, `LEVEL_NUMBER`, `ID_RESPONSIBLE`, `DUE_DAYS`, `COD_GROUP_TYPE` |
| `GCCOM_AUTH_RULE_TYPE` (18) | `COD_DEVELOP`, `CLASS_NAME` (Java rule class) |
| `GCCOM_AUTH_RULE_PARAMETER` (27) | `COD_RULE`, `COD_ATTRIBUTE`, `ID_CURRENCY`, `IND_PRINCIPAL` |
| `GCCOM_AUTH_PARAMETER` (131) | `ID_AUTH_LEVEL`, `ID_RULE_PARAMETER`, `VALUE`, `COD_ATTRIBUTE` - the threshold per level |
| `GCCOM_AUTH_MASTER_TYPE` (12) | `COD_PROCESS`, `IND_BUSSINESS_UNIT` |
| `GCCOM_AUTH_PROCESS` (118) | `ID_AUTH_TYPE`, `INDIVIDUAL_PROCESS` |
| Lookups | `GCCOM_AUTHORIZATION_STATUS` (5), `_MOTIVE` (4), `GCCOM_AUTHORITY_TYPE` (1), `GCCOM_BUSINESS_AUTHORIZATION` (0) |
| `EWA_GCCOM_AUTHORIZATION_AUX` (5,480) | `ID_AUTHORIZATION`, `ENTITY_UTILITY`, `ID_BILLING_PERIOD` |

## What gets authorized
- Master type `xxxAUMASTY`: 001 service request, 002 RCCS, 003 rebilling, 004 massive rebilling, 005 installment, 006 massive OTC, 007 irregularity, 008 work request, **011 anomalous bills (billing amount rule)**; 3 of 12 rows unknown.
- Process codes `REFTYP`: 7500 individual rebilling, 7501 massive rebilling, 7503 CV massive, 7502 installment, 6600 RCCS, 6700 work request, 9920 service request, 2001 guarantee, 8100 unpaid group (debt write-off), 9020 anomalous bills.
- Rule classes (`gccom/authorization`): `GccomAnomalyOnlineBillingAmountAuthorizationImpl` (EWA copy `EwaGccomAnomalyOnlineBillingAmountAuthorizationImpl`), `GccomRebillingAmountRule...`, `GccomOTCRule...`, `GccomOTCLotsRule...`, `GccbDebtWriteOffRule...`, `GccbGuaranteeRule...`, `GccomInstallmentRule...`, `GccomCreditRefundRule...`, `GccomGoodWillRule...`, `GccomIRQuantificationRule...`, `GccomIRStatusRule...`, `GccoSRDebtRule...`, `GccoWRDebtRule...`, `GccoDownpaymentRule...`, `GccomCollectionFormTypeRule...`, `GccomSegmentRule...`, `GccomWFStatusRule...`, `GccomWRStatusRule...`, `GccomWorkRequestDiscountRule...` (all `...AuthorizationImpl`).
- Threshold attributes (`COD_ATTRIBUTE`): `ANOMAMOUNT` online billing amount, `REBAMOUNT` rebilling, `INSTAMOUNT` installment, `GUARAMOUNT` guarantee, `DEBTOFFAMO` debt write-off, `CREDREFAMT` credit refund, `MASSOTCAMO` massive OTC, `WRDISCAMOU` work-request discount, `QUANTAMOU`/`QUANTMIN` quantification max/min, `GENBILLTYP`.

## Statuses and levels
- **Status `xxxAUTHSTA`: 001 pending, 002 rejected, 003 approved, 004 resent, 005 cancelled.**
- `createAuthorization`: starts at level 1 for each type of the process. A pending or rejected authorization on the entity raises an error; an approved one returns -1 (nothing created). If the level's rule returns a detection value, a pending authorization is created with a due date, a history row, an alert and a bill association.
- Threshold: the rule compares the amount with `GCCOM_AUTH_PARAMETER.VALUE` of the level; for online billing the amount must be at least the value (query `GET_AUTHORIZATION_ANOM_ONL_BILL_AMT`).
- Approval: sets 003, writes history, cancels alerts, creates the next level if its rule also fires; otherwise if all are finished it moves the workflow step (`WFAUTHSTEP`). Resend sets 004 and re-checks the same level (maybe with a new amount). Rejection sets 002 with motive and comment.
- Who authorizes: `ID_RESPONSIBLE` and `COD_GROUP_TYPE` of the level; the work group's employees get the alert (message types `7600REFTYP` pending, `7601REFTYP` resolved, action type `0005ACTTYP`). Workflow users via `isWorkflowUserAuthorization`. Parameters `AUTHIDEMPL`, `BATCHIDEMP` give the system employees. Not verified: the profile/role check inside `aproveAuthorization`.

## How a bill waits before conform
- `GccomFacAnomOnlineBillingAmount` (EWA `EwaGccomFacAnomOnlineBillingAmount`) raises anomaly code **`AUTHAMOUNT`** when billing an item to bill (online billing or solving an exception). Nothing pending/rejected -> creates the authorization for the item's total amount; pending -> keeps the anomaly (`BI200003`, `BI200004` also declared); rejected -> resends with the new amount; approved -> no anomaly, billing continues.
- The item to bill stays unbilled and the anomaly stays in `GCCOM_ANOMALOUS` (ESTAN families, see billing_tax_rounding_anomalies.md) until approved.
- Different gate: an online bill without a cycle type is conformed at **`ESTFAC0031`** (pending approval), via `CVWFApproveBillService` (not read).
- Cancellation: `cancelAuthorizationByITB` and the `ChangeCancelAuthorizations` classes cancel (005) when the item to bill or entity goes away.

## Batch and web actions
- **`INCMSAUD01`** (`GccomAcceptDueAuthorizationsBatchMain`): selects authorizations pending (`001AUTHSTA`) whose `DUE_DATE` is reached (`findByDueDateAndStatus`) and **approves them automatically** with message `GE001247` - an unattended authorization is accepted when it falls due. Due date comes from `DUE_DAYS` of the level (not traced).
- Web actions (`GccomAuthorizationServlet.services`): `aproveAuthorization`, `rejectAuthorization`, `reSendAuthorization`, `validateAuthorization`, `cancelAuthorizationByITB`, `gccomValidateRejectAuth`, `newAuthorizationType`, `modifyAuthorizationType`. Workflow validation actions `ACTIWF0018` service request, `0019` work request, `0020` irregularity, `0021` RCCS; workflow action `PRNA200177`.

## Error codes
`GE001200` updating, `001201` verifying next levels, `001202` verifying finished, `001203` finishing workflow action, `001204` pending authorization exists, `001205` rejected exists, `001206` getting rule class, `001207` validating status, `001208` business unit, `001209` process, `001210` types, `001211` level, `001212` creating, `001213` creating news item, `001214` deactivating alert, `001215` creating history, `001230` rule validation, `001238` associating bills, `001242` rule, `001246` getting authorizations, `001254` cancelling CV bills, `001255` workflow authorization exists, `001258` approve or reject, `001259` resend, `001829` authorization required, `001836` rejected exists, `001837` approved exists, `001838` not found, `001839`-`001841` write-off debt level and business entry. Titles/messages: `GE001256` rejected title, `GE001257` accepted title, `GE001247` accepted by the batch. EWA: `GE200016`-`GE200018`, `EWAGE01204`-`EWAGE01207`, `EWAGE01270`.

Not verified: lookup rows (rule types, master types, motives), real threshold values and level responsibilities, how `DUE_DATE` derives from `DUE_DAYS`, the profile check on approval, whether authorizations apply to billing runs other than the online billing amount, the web screens.
