# OUC knowledge - Campaigns (gctm/ca)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. Row counts are from the PRE snapshot, not production. All tables are in `OUC_ADMIN`. There is no EWA override of `gctm/ca`.

## What it is

- A campaign is a targeted action programme. A population (the public objective, PO) is segmented by conditions and an action is run for each target.
- Actions: outgoing communication, work order, letter to the customer, letter to the account, customer alert, email, annual plan, bill message.
- Stored in `GCGT_CA_CAMPAIGN`, with its segments and target objects in the tables below.

## Tables

| Table | Rows | Notes |
|---|---|---|
| `GCGT_CA_CAMPAIGN` | 295 | PK `ID_CAMPAIGN`. `COD_CAMPAIGN_TYPE`, `ID_SECTOR`, `INITIAL_DATE`, `END_DATE`, `IND_BATCH_SEGMENTATION`, `IND_BATCH_PROCESS`, `BUDGET` |
| `GCGT_CA_CAMPAIGN_HISTORIC` | 667 | status history |
| `GCGT_CA_CAMPAIGN_STATUS` | 4 | status catalog |
| `GCGT_CA_CAMPAIGN_TYPE` | 16 | type catalog |
| `GCGT_CA_SEGMENT` | 293 | `ID_CAMPAIGN`, `COD_SEGTYPE`, `COD_ACTION`, `STATUS`, `IND_ACTIVE`, `MAX_OBJECTIVE_PUBLIC`, `ACCIONED_PUBLIC`, `BUDGET`, `INCURRED_COST` |
| `GCGT_CA_SEGMENT_HISTORIC` | 1,013 | segment history |
| `GCGT_CA_SEGMENT_STATUS` | 6 | segment status catalog |
| `GCGT_CA_SEGMENT_TYPE` | 4 | segment type catalog |
| `GCGT_CA_OBJECTIVE_PUBLIC` | 271,009 | targets: `ID_SEGMENT`, `COD_STATUS`, `ID_RELATIONSHIP`, `ID_PAYMENT_FORM`, `ID_CONTRACT`, `ID_CONTRACTED_SERVICE`, `ID_MEASURING_POINT`, `ID_DEVICE`, `ID_SUPPLY`, `ID_SECTOR_SUPPLY` |
| `GCGT_CA_OBJPUBLIC_STATUS` | 5 | target status catalog |
| `GCGT_CA_SEG_ACTION` | 235,357 | actions generated for a segment |
| `GCGT_CA_SEG_OBJ_PUBLIC` | 16,391 | segment to target link |
| `GCGT_CA_ACTION_TYPE` | 9 | action types |
| `GCGT_CA_OBJECT_TYPE` | 16 | object types |
| `GCGT_CA_COMMUNICATION` | 3 | communications |

## Status and type codes (`CampaignConstants`, `SegmentConstants`)

- **Campaign status:** `0001CAMSTA` generated; `0002CAMSTA` pending segmentation confirmation; `0003CAMSTA` pending segmentation; `0011CAMSTA` segmented; `0005CAMSTA` pending process confirmation; `0010CAMSTA` pending process; `0006CAMSTA` processed; `0009CAMSTA` ended. The code names 8 statuses but `GCGT_CA_CAMPAIGN_STATUS` has 4 rows, so the table may not cover all of them (not checked).
- **Segment status:** `0001SEGSTA` pending authorization; `0002SEGSTA` pending generate PO; `0003SEGSTA` PO generated; `0004SEGSTA` in progress; `0005SEGSTA` cancelled; `0006SEGSTA` processed.
- **Segment type:** `0001SEGTYP` customer level; `0002SEGTYP` account level; `0003SEGTYP` sector-supply level; `0004SEGTYP` annual plan; `0005SEGTYP` payment chain; `0006SEGTYP` programs level.
- **Target status:** `0001OBJPST` generated; `0002OBJPST` released; `0003OBJPST` processed; `0004OBJPST` pending process; `0005OBJPST` failed; `0006OBJPST` discarded.
- Campaign type (`COD_CAMPAIGN_TYPE`) values are in `GCGT_CA_CAMPAIGN_TYPE` (16 rows); no type codes in code.

## How a campaign runs
1. **Definition:** `saveCampaign` (`SaveCampaignService`) creates the campaign; `saveSegment` creates each segment with its conditions, attributes and action arguments.
2. **Segmentation:** `calculateSegment` (`CalculateSegmentService`) builds the target population into `GCGT_CA_OBJECTIVE_PUBLIC`. Targets can also be loaded with `importObjPub` or `importObjPubOffline`, and maintained with `manualMaintenancePubObj`.
3. **Status changes:** `changeStatus` and `changeStatusSegment`; `cancelCampaign` and `annulCampaign`.
4. **Release:** `releaseObjPub` sets targets to `0002OBJPST`. **Only released targets are processed.**
5. **Processing: batch `INCMSCAD01`** (`GcgtCaCampaignProcessBatchMain`) takes campaigns pending processing whose start date is at most the run date plus `CMPNUMDP` days. For each active segment it runs the segment action on the released targets.
6. **Results:** targets are marked processed (`0003OBJPST`) and the target-to-action and campaign-to-action links are inserted. The campaign becomes "in process" if some targets were saved, or "ended" if all were treated.
7. **Closing: batch `INCMSCAD05`** (`GcgtCaCampaignCloseProcessBatchMain`) finds in-process segments with no pending targets and sets them to `0006SEGSTA` (processed). Its class comment is a copy of `INCMSCAD01`'s, so its purpose was taken from its code.
8. Parameter `CMPNUMDP` lives in the parameter table (value not checked). Both scripts are in `ewaouc-main/scripts/bin/batch/`.

## Web actions (`incms-web-client`, `web/gcca`)
- `/campaignCreation`: `saveCampaign`, `calculateSegment`, `deleteSegment`, `caGetCampaign`, `caGetConditionSegment`.
- `/cASegment`: `saveSegment`, `calculateSegment`, `loadSegmentValueService`, `caGetSegment`, `caGetCampaignBudget`, `chartObjPubStatusBySegment`, `chartActionStatusBySegment`.
- `/campaignManagement`: `changeStatus`, `changeStatusSegment`, `releaseObjPub`, `deleteSegment`, `uploadFile`, `manualMaintena...` (name cut off in the answer), `widgetStatusPublicObjective`, `caGetCampaigns`.
- `/campaignHistoric`: `caGetDataCampaignHistoric`, `caGetDataSegmentHistoric`. `/gccaCampainDash`: `gccaGetCampaignDashboardData`.
- Back-end (`CampaignServlet`, `MaintenanceCampaignServlet`): `processCampaign`, `cancelCampaign`, `annulCampaign`, `insertActionArgument`, `insertAttributeCampaign`, `relOperatorAttributeMaintenance`.

## Not verified
- Labels of campaign type, action type and status codes (catalog tables).
- Which action type maps to which generator class (letter, SMS, email...).
- Whether the batches are scheduled in this environment.
