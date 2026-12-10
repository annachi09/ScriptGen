# OUC knowledge base (ScriptGen) - "All About OUC"

Learned from **CencoClaw** (Minsait's AI, https://cencoclaw.cencoapps.com, project `ouc`, "Ask the code"), sessions of 2026-12-10, signed in by RJ.
CencoClaw reads the real OUC repo (`ewaouc/SW`, `docs/data-model`, `oucewa-PRE/data.js`), so answers are code-derived.
Every `.md` in this folder shows up in the All About OUC menu automatically (no code change needed).

## Round 1 - overview files (8 questions)

| File | Module |
|---|---|
| `readings.md` | Readings and Metering: reading status, anomalies 1800-3300ANMCOD, routes / cycles / RU, MP + no-read codes, load/unload batches INCMSRED* |
| `billing.md` | Billing: bill / notice / ITB statuses, INCMSBID* + INCMSSGD* batches, issuance 0008->0012->0005, NOTEMP, rebilling, hierarchy |
| `payments.md` | Payments and Collections: account, payments, lots, EFTS / autopay, wallet, INCMSRMD* / EWA* batches |
| `debt.md` | Debt Management: INCMSCLD*, collection stages ESTIMP, work orders, write-off, payment plans |
| `customer_service.md` | Customer Service: SR types / status, tariff / RS code, irregularity SMS, letters |
| `glossary.md` | terms, schema / table prefixes, code families, error-code prefixes |

## Round 2 - deep dives (one topic per file)

| File | Topic |
|---|---|
| `map.md` | module map: what each module is and what is still not covered |
| `billing_calculation.md` | how a bill is calculated |
| `billing_tariffs.md` | tariffs and rates |
| `billing_tax_rounding_anomalies.md` | tax, rounding, billing anomalies (ESTAN00001-00009) |
| `billing_printing_numbering.md` | bill printing and numbering (no separate fiscal number) |
| `billing_balance_control.md` | balance control |
| `billing_subsidies.md` | subsidies |
| `billing_authorizations.md` | authorizations (INCMSAUD01 auto-approves at DUE_DATE) |
| `payments_allocation.md` | how payments are allocated |
| `payments_cancel_credits_cash.md` | payment cancellation, credits, cash |
| `payments_direct_debit_files.md` | direct-debit files (INCMSRMD98/99 are enrolment files) |
| `payments_eft_returns.md` | EFT returns INCMSRMD65 / 67 / 80 |
| `payments_ewa_remittances.md` | EWA remittances EWADDREM01 / 02, EWAEXTPAY01 |
| `debt_agencies_clearing.md` | collection agencies: sending (INCMSCLD40 / 50) |
| `debt_agencies_return.md` | collection agencies: return (INCMSCLD55 / 60) |
| `debt_state_machine.md` | debt state machine, GCSM_*, INCMSCLD35, ESTIMP1001-1014 |
| `customer_data_model.md` | customer -> account -> contract -> contracted service -> sector supply -> supply keys and status codes (ESTCO, ESTSC, *SSSTAT, *PFOSTS) |
| `customer_folder.md` | customer folder (carpeta cliente): screens, web actions, tables read |
| `customer_complaints_rccs.md` | complaints / RCCS: GCCC_COMPLAINT, COMPLST*, work-flow, registration flow |
| `customer_outages_warnings.md` | outages and warnings: GCCC_OUTAGE, OUTAGST*, OMS |
| `customer_sales_orders.md` | sales orders: GCCC_SALE_ORDERS (0 rows in PRE), one-time charges |
| `customer_warnings_alerts.md` | warnings (GCCC_WARNING, 0001-0004STAWAR) and customer alerts (GCCC_ALERTS, ALTYP*) |
| `customer_generator_responder.md` | generator rental (EWA_GCCC_GENERATOR_EVENT) and the Responder Rx Calls batch EWARESP001 |
| `enrolment_service_requests.md` | service requests (enrolments): GCCOM_SERVICE_REQUEST, SREQTYP*, SREQSTA* |
| `enrolment_owners_buncher_mow.md` | supply owners, landlord agreements, account buncher, MOW requests (EWAMOWD01) |
| `new_supply_work_requests.md` | work requests (GCGT_NS_*), quotation, infrastructure fee, STATUS0E* |
| `work_orders.md` | work orders / field activities (OUCW_ADMIN GCGT_WO_*), ACTSTA* statuses, assignment |
| `workflow_engine.md` | work-flow engine GCGT_WF_*, MODULE00xx codes, how a step changes |
| `device_management.md` | meters and devices (GCGT_ME_*), STATU000xx, install / uninstall, MDM / EAM |
| `irregularities_fraud.md` | irregularity and fraud cases (GCGT_IR_*), ESRRE* statuses, EWAIRR002 |
| `campaigns.md` | campaigns (GCGT_CA_*), INCMSCAD01 / 05, segment and target statuses |
| `accounting_erp.md` | accounting interface GCACC_*, INCMSICD01-70, what INCMSICD70 sends to the ERP |
| `readings_extras.md` | load curves, net metering credits, water conservation EWAWCD001/002, EWARED21 (auto credit transfer), macrometering, INCMSRED80, Route App INCMSRED60 |
| `batch_framework.md` | generic_batch.sh, batch classes, logging GCLG_LOG / GCLG_LOG_DETAIL, scheduling, return codes |
| `billing_notemp.md` | NOTEMP statuses of GCCOM_NOTICE_TMP and the answer to "who writes 5000NOTEMP" (no code does) |
| `glossary_terms_usage.md` | RIT, TNB, CSD, BOS, RS, EFTS, NISS, NISC: no expansion in the sources, how each is used |

## Round 3 - in depth: relations, contract request, readings, billing, payments, account (RJ, 18:52)

Table-level notes: keys, columns, row counts (PRE snapshot), codes. Start with `relations_entities_deep.md`.

| File | Topic |
|---|---|
| `relations_entities_deep.md` | the whole chain customer -> account -> contract -> contracted service -> billing service -> tariff -> sector supply -> supply / measuring point -> device; join keys, cardinalities, history tables. **A contracted service links to a measuring point only through the sector supply.** |
| `account_payment_form_deep.md` | the account `GCCOM_PAYMENT_FORM`: columns, status, type, collection method, group ("bunch"), sending way (`GCCOM_SEND_SERVICE`), deposits, locks (`CMLOCEN006`), balance |
| `contract_request_movein_flow.md` | move-in request `SREQTYP001` step by step: what exists before, what it creates (account, contract, contracted service, billing service), status changes |
| `readings_tables_deep.md` | `GCGT_RE_READING` (127.9M rows): previous + current reading in one row, `TIPTL*` / `READSO` / `STSRED` codes, writers, history |
| `readings_to_bill_chain.md` | reading -> validation -> usage (`INCMSBID05`) -> send to billing -> `GCCOM_ITEMS_TO_BILL` -> bill (`INCMSBID10`); anomalies and retries. ITB has no `ID_READING` (readings travel in XML) |
| `billing_bill_notice_deep.md` | `GCCOM_BILL` (166M) + billing concepts, notices `GCCB_NOTICE*`, `ESTFAC*` statuses, batch sequence `INCMSBID10` -> `INCMSSGD*` |
| `payments_tables_deep.md` | payment `GCCB_ONLINE_COLLECTION` -> `GCCB_COLLECTION_NOTICE_BILL` -> notice / bill; lots, cash, credit `GCCB_REMAINING_AMOUNT`, status codes. `GCCB_PAYMENT` does not exist; `GCCB_PAYMENT_ACCOUNT` is the direct-debit entry |

Name corrections found in round 3 (the agent guessed first, then corrected): offered service is `GCCOM_COMPANY_OFFERED_SERVICE`; tariff is `GCCOM_BILLING_SERVICE.ID_FARE` -> `GCCOM_FARE`; meter-to-MP link is `GCGT_RE_MEASURING_POINT_DEVICE`; `GCCOM_BILL_NOTE`, `GCCOM_NOTICE`, `GCCB_PAYMENT` do not exist.

Round 3 gaps: the class that links the meter to the MP at EWA move-in was not traced; balance SQL (`CoAccountAndServiceBalance`) is not in the checkout; default allocation rule is configured in tables. Not yet asked: contract request types beyond move-in (move-out `SREQTYP004`, change holder, add / drop service, reconnect), fare selection at contract creation, billing period / calendar tables, estimation of readings, prepaid vs postpaid, cancel / rebill chain.

## How reliable is it (read before trusting)
- Answers are **code-derived, not DB-verified**: labels come from Java constant names; the lookup rows (`*_STATUS` tables, `NAME_TYPE`) were never read by the agent. In ScriptGen the DB can confirm them read-only (All About OUC -> Verify against DB).
- The agent's workspace is not always the full repo (in an older chat it said the repo was empty and guessed; those guessed answers - e.g. a `LIMIT 50` query - were wrong for SQL Server). Everything here came from runs where it **did** read files.
- Batch schedules and message texts are **not in the repo**. PRE `data.js` holds structure + row counts, not row values.
- It corrected itself once: NISS is `GCCOM_SECTOR_SUPPLY.NISS`, not `ID_SECTOR_SUPPLY` (Q4).
- Round 2 files carry their own "Not verified" lists. Several tables have 0 rows in PRE (sales orders, agency path, Responder Rx calls), so those features may be unused at EWA.
- Settled by the code: the account-inactive code is `2000PFOSTS` (7 places); `2000PFSTS` is a one-off in `OnlineCollectionHelper` line 336.
- Where the agent could not decide (two names for one code, e.g. `COMPLST005`, `COMPLST021`), both names are written down.

## How to learn more from CencoClaw (lessons)
- One topic per question. Broad or multi-part questions are silently dropped after 5-6 minutes.
- Its "Customer Service" module covers only: customer folder, RCCS complaints, warnings and alerts, outages, generator rental and the Responder Rx Calls batch. CRM and questionnaires got no answer (outside its scope, or it stalled).
- If the last message in the chat is still yours after about 5 minutes, re-ask a smaller question; if that fails too, open a fresh "Ask the code" chat.

## Open items
1. `5000NOTEMP`: confirmed that **no code writes or reads it** (`billing_notemp.md`). Use "Who sets NOTEMP?" in the menu to see `UPDATE_PROGRAM` / `UPDATE_USER` on those rows, then ask whoever owns that program or user.
2. `RIT`, `RS`, `TNB`, `CSD`, `EFTS`, `BOS`, `NISS`, `NISC` have no expansion anywhere in the sources (`glossary_terms_usage.md`): ask the business.
3. `ewa_gccom_fixed_billing*` tables exist in the DB but are not in the repo / PRE snapshot.
4. Verify the key code tables against the live DB (Verify against DB). Newly added to check: `GCCOM_CONTRACT_STATUS` and `GCCOM_CONTRACT_SERV_STATUS` (6 rows vs 7 codes), `GCCOM_SECTOR_SUPPLY_STATUS` family, `GCCOM_SUPPLY_STATUS`.
5. Still not learned: self-service / social media / operational reports (gcge), cross-cutting areas (param framework, geography, locks, messages, GCQS), web client (ExtJS, menu generation), DB areas (SUPPORT_ADMIN, OUC_INTER_ADMIN, CONV_ADMINIS, archive, audit), billing leftovers (net metering billing, prepayment, annual plan, reactive/sanitary detail), payments leftovers (agency collections INCMSRMD56/57, INCMSRMD20 remittance close, deposits, credit score, installments), debt leftovers (legal cases, door tags, dialer), the other domain-map areas CencoClaw listed but did not read (gcgc, gcgt, gcmtz, arfm, gclk, grcmp, gcohs, gcvcc), and the print / document batches (gcpr).
6. Gaps found while learning: irregularity -> final invoice step not traced (`irregularities_fraud.md`); where the INCMSICD15 / 40 / 20 / 50 files go (`accounting_erp.md`); what creates incoming MOW requests; the real column definitions of the Responder RX table (assumed).
7. Useful read-only DB checks that came out of the notes: batch run log by `GCLG_LOG` / `GCLG_LOG_DETAIL` (`batch_framework.md`); stuck MOW requests `IND_PROCESSED = 0` (`enrolment_owners_buncher_mow.md`); rows at `5000NOTEMP` (`billing_notemp.md`).
