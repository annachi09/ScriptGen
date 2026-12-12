# OUC knowledge - Contract request (service request) types: what each does to account, contract and contracted service

Source: CencoClaw (Minsait AI), 2026-12-10, round 3. Code-derived, **not DB-verified**. Complements `enrolment_service_requests.md` and `contract_request_movein_flow.md`.

**Where the mapping lives:** the type -> processing class mapping is NOT in the code. It is in `GCCOM_SERVREQUEST_TYPE.IMPLEMENT_CLASS` and `REQUEST_CLASS`, loaded by `ServiceRequestCatalogSimpleObjectPoolImpl`. The table has 26 rows; the enum `CoConstants.ServiceRequestType` (EWA copy) has 29 codes. The table rows were not visible. The "does" column below comes from code paths that branch on each type; "(name)" = inferred from the name only.

CS = contracted service. Statuses: `ESTSC00001` created, `00002` active, `00003` pending to drop, `00004` dropped, `00007` sleep (landlord). Billing service `ESTSF00004/5` = dropped. Account `1000PFOSTS` active, `2000PFOSTS` inactive.

| Code | Name | What it does |
|---|---|---|
| `SREQTYP001` | MOVE_IN | Creates the contract if none exists, and a new CS `ESTSC00001` with its billing service. Account -> `1000PFOSTS`. CS -> `ESTSC00002` when the field order resolves. `MoveInService` |
| `SREQTYP008` | MOVE_IN_TENANT | Like move-in, for a tenant. The previous holder's main CS is moved out; associated services are not forced out |
| `SREQTYP009` | MOVE_IN_SINGLE | Move-in variant (name only); shares the move-in activation rules |
| `SREQTYP203` | MOVE_IN_SINGLE_BACK | Backdated move-in single: `ServReqResolutionHelper.moveInBackDated` |
| `SREQTYP003` | HOUSE_MOVING | Move-in at the new address plus move-out of the old CS; move-in activation rules |
| `SREQTYP004` | MOVE_OUT | `MoveOutService`: CS -> `ESTSC00003` (pending to drop) then `ESTSC00004` (drop). A landlord CS -> `ESTSC00007` (sleep). Billing service -> `ESTSF00004` or `ESTSF00005`. Account -> `2000PFOSTS` once no live service remains (`dropCSAccountStatus`), with optional deposit refund and credit application. Contract status recalculated |
| `SREQTYP206` | MOVE_OUT_BACK | Backdated move-out, same handler (`moveOutBackDated`) |
| `SREQTYP023` | MOVE_DUE_TO_NON_PAYMENT | EWA addition. Treated as a move-out, including in the deposit refund |
| `SREQTYP015` | DISCONNECT_EVENTUAL | Terminates an eventual (temporary) service through `MoveOutService` |
| `SREQTYP002` | ADD_SERVICE | Adds a new CS under the existing contract and account. Activation by field order (`SERACT0003`) or by scheduled date (`SERACT0004`) when there is no field order |
| `SREQTYP007` | RECONNECT | `ReconnectService` extends `MoveInService`. `doReconnectCS` reactivates the existing CS; no new CS |
| `SREQTYP012` | NAME_CHANGE | New CS created directly as `ESTSC00002` (`doJustMoveInNameChange_CS`). The old account is deactivated |
| `SREQTYP017` | CHANGE_CONTRACT_HOLDER | New holder takes over: move-out of the old holder's CS plus move-in. The old account is deactivated |
| `SREQTYP201` | CHANGE_CONTRACT_HOLDER_NAME | Holder name change; move-in activation rules |
| `SREQTYP022` | DISCONNECTED_CHANGE_HOLDER | Holder change on a disconnected supply. `getSolvedStatus` checks the previous holder's debt before marking the SR solved |
| `SREQTYP204` | CHANGE_CONTRACT_HOLDER_NAME_BACK | Backdated `201` |
| `SREQTYP205` | CHANGE_CONTRACT_HOLDER_BACK | Backdated `017` |
| `SREQTYP101` | SUBROGATION | Subrogation of the contract; validated in `ServReqPremiseHelper` and `EnrolmentServiceHelper`. Execution not read |
| `SREQTYP020` | CONTRACT_MODIFY | Modifies the CS and its data (`ManagementContractService`) |
| `SREQTYP005` | FACILITIES_MODIFY | Modifies the CS for facilities. Mandatory work-order check (`CheckOTMandatoryAction`, `EwaCheckOTMandatoryAction`) |
| `SREQTYP006` | CHANGE_TO_METERED | Modifies CS and tariff to metered (contract-modify path) |
| `SREQTYP010` | CHANGE_TO_NON_METERED | Same, to non-metered |
| `SREQTYP011` | CHANGE_TO_NET_METERING | Same, to net metering. `EwaModifyContractAction` |
| `SREQTYP202` | AUTO_MODIFICATION | EWA automatic modification, no customer action. `ServiceRequestHelper.newAutoModificationServiceRequest` and `generateSRModification` use it (the MOW exceptional tariff change) |
| `SREQTYP018` | CHANGE_TO_POSTPAID | Same holder, CS switched to postpaid. Execution date moved to the next day |
| `SREQTYP019` | CHANGE_TO_PREPAID | Same, to prepaid, then runs `amortizationProcess` |
| `SREQTYP013` | INSTALL_EVENTUAL_NONMETER | Eventual non-metered service; move-in activation rules |
| `SREQTYP014` | INSTALL_EVENTUAL | Eventual service install (`GccoSRTemporaryMoveInModule`) |
| `SREQTYP021` | DATE_CHANGE_EVENTUAL | Changes the dates of an eventual service (`doDateChangeCS`) |
| `SREQTYP016` | NEW_DEPOSIT | No code branches on it. Deposits are created by `gcco/dep`, not by this SR type's handler |

## Common rules
- **Processed as a move-out:** MOVE_OUT, MOVE_OUT_BACK, MOVE_DUE_TO_NON_PAYMENT, DISCONNECT_EVENTUAL. `servReqisMoveOut` is true only for `004` and `206`.
- **Activation by field order (`SERACT0003`):** types `001`, `009`, `203`, `003`, `013`, `012`, `008`, `201`, `204`, `017`, `205`, `018`, `019`, `022`. Non-utility and sanitary services use a scheduled date when there is no field order.
- **Forced move-out:** a new holder's SR can force a move-out of the previous holder's CS (`forcedMoveOutProcess`). Associated services are forced out unless the type is a holder or name change.
- **Pre-condition:** `ServiceRequestHelper.checkCompatibilitySRType` blocks a new SR when an incompatible SR is already pending on the same supply or account.

## Not verified
- The classes in `IMPLEMENT_CLASS`, and which of the 29 codes are active in `GCCOM_SERVREQUEST_TYPE` (`IND_ACTIVE`).
- Execution of SUBROGATION, CONTRACT_MODIFY, FACILITIES_MODIFY and the metered / net-metering changes beyond the checks above.
- ScriptGen can check the lookup read-only: `SELECT * FROM GCCOM_SERVREQUEST_TYPE` (26 rows expected vs 29 codes).
