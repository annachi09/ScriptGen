# OUC knowledge - Work-flow engine (GCGT_WF_*)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. All tables are in `OUC_ADMIN`.
The engine runs complaints, service requests, work requests, irregularities and outages. The graph, step and action rows are configured in the database, so what each object type really goes through is **not in the code**.

## What it is

- The work-flow engine runs a business object through a **graph of steps**. Each step has actions and a responsible group. The current state of every object is kept in `GCGT_WF_*`.
- Core code: `incms-main/.../isf/domain/gctm/wf/`. **No EWA override of the engine.** EWA only adds `EwaGcgtWfLaunchActionHelper` and `EwaFeeCancellation`, and shadows `GenerateCommunicationHelper`.

## How the pieces fit

| Piece | Table (rows) | What it holds |
|---|---|---|
| Module | `GCGT_WF_MODULE` (6) | the type of business object that has a work-flow; names its notification, alarm and filter classes and the entity table, field and panel it maps to |
| Graph | `GCGT_WF_STEP_GRAPH` (283) | a work-flow definition for a module: `FIRST_STEP`, `COD_MODULE`, `EXPIRATION_DAYS` |
| Graph choice | `GCGT_WF_MODEL_ASOC` (939) | links a graph to selection criteria (`CRITERIA_CODE`) with `INIT_DATE` and `END_DATE`. The object stores its graph in `ID_GRAPH` |
| Step | `GCGT_WF_STEP` (292) | catalog of steps (`COD_MODULE`, `STEP_GROUP`) |
| Step model | `GCGT_WF_STEP_MODEL` (3,381) | allowed transitions inside a graph, `CURRENT_STEP` -> `NEXT_STEP`. Flags: `IND_AUTOMATIC` (moves by itself), `IND_VALIDATE` (checks mandatory actions), `IND_IS_MANUAL`, `IND_CANCEL` |
| Action | `GCGT_WF_ACTION` (288) | catalog: `ACTION_TYPE`, `PROCESS_TYPE`, `PROCESS_NAME` (names the Java action class to run) |
| Step action | `GCGT_WF_STEP_ACTION` (2,731) | assigns actions to a step within a graph: `IND_ORDER`, `IND_MANDATORY`, `IND_AUTOMATIC`, `RE_EXECUTABLE` |
| Responsible config | `GCGT_WF_STEP_GRAPH_CONF` (2,421) | per step and graph: group type (`COD_GROUP_TYPE`), `EXPIRATION_DAYS`, `WARNING_DAYS` |
| Responsible per object | `GCGT_WF_ENTITY_RESPONSIBLE` (1,807,572) | office, employee, dates, `COD_CURRENT_STEP` |
| Current activity | `GCGT_WF_CACTIVITY` (3,228,395) | current activity of each object: step, step status, actions and action status |
| Past activity | `GCGT_WF_PACTIVITY` (22,274,308) | past activity |
| Step history | `GCGT_WF_CHANGE_STEP` (5,604,066) | `PREVIOUS_STEP`, `CURRENT_STEP`, `CHANGE_DATE_TS`, `CHANGE_STATUS` |

## How a step is changed (`wfChangeStep` -> `GcgtWfWorkflowInterface.changeStep` -> `GcgtWfStepManagerHelper`)
1. The next step code is resolved for the module. If empty or unknown, nothing happens and the call returns false.
2. The object is registered for concurrency control.
3. The transition must exist in `GCGT_WF_STEP_MODEL` for the current graph, current step and next step; otherwise `ERR_CHANGE_NOT_EXISTS`.
4. The user's permission on the step is checked and the exit conditions are evaluated (`ERR_CONDITION_EXIT` if they fail).
5. Unless the call is forced, or the next step is in the cancelled group, mandatory actions on the current step must be done; otherwise `ERR_ACTION_MANDATORY`.
6. The change is recorded in `GCGT_WF_CHANGE_STEP`; the current activity moves to the past activity; the actions of the new step are created from `GCGT_WF_STEP_ACTION`; the responsible is reassigned from `GCGT_WF_STEP_GRAPH_CONF`. (Step 6 was inferred from the tables and code, not traced line by line.)
7. `GcgtWfAutomaticProcessHelper` then runs any automatic transitions and actions. Other operations: `wfCancelStep` (cancel) and `wfLaunchAction` (run an action).
- The 13 error codes the engine can return are in `GcgtWfConstants` (not listed).

## Module codes (`WfModules` in `WfConstants`)

| Code | Object |
|---|---|
| `MODULE0000` | internal processes of the work-flow |
| `MODULE0001` | work request (gctm/ns) - see `new_supply_work_requests.md` |
| `MODULE0002` | dereg request (`NewDesregRequestService`, gccom/dr) |
| `MODULE0003` | irregularity (gctm/ir) - see `irregularities_fraud.md` |
| `MODULE0010` | activity: covers PQRS and RCCS cases, so **customer complaints use this module** - see `customer_complaints_rccs.md` |
| `MODULE0011` | service request (gcco/sr) - see `enrolment_service_requests.md` |
| `MODULE0012` | outage (gccc/outage) - see `customer_outages_warnings.md` |
| `MODULE0005` | not in `WfModules`; used in the work-order code for field-activity status (`GcgtWoUpdateActivityStatusHistory`) and in `GcgtWfActionManagerHelper` |

- The 6 rows in `GCGT_WF_MODULE` are the modules actually configured; which ones was not checked.
- Work orders have their own statuses (`ACTSTA*`); the code only references `MODULE0005` for them, so it is **not confirmed that they run a full work-flow**.

## Web actions (`web/gctm/wf`)
- `/nsWrSummary`, `/wfSupplyContractTermination`, `/wfSupplyDeactivation`.
- Back-end (`GcgtWfManagementServlet.services`): `wfChangeStep`, `wfCancelStep`, `wfLaunchAction`, `wfActionPermission`, `wfActionMandatory`, `wfGenerateFieldActivity`, `wfInsertComment`, `wfNewStepGraph`, `wfStepModelMaintenance`, `wfStepActionMaintenance`.

## Not verified
- The contents of the graph, step and action catalog rows (configured in the database).
- The exact order of the history and activity writes inside `changeStep`.
