# OUC / EWA - map of the whole repo and what is documented (CencoClaw, 2026-12-10)

Source: CencoClaw (Minsait AI, project ouc) reading the real repo. Counts come from file counts in `SW` and from `docs/data-model` and `oucewa-PRE/data.js`. Not DB-verified.

## Repository
| Folder | Contents |
|---|---|
| SW/incms-main | Base product backend, 8,293 Java files |
| SW/incms-web-client | Base web client, 651 Java files + 9,666 JS files |
| SW/oucw-main, oucw-web-client | Parallel fork of the product (4,678 and 394 Java files, 6,772 JS files) |
| SW/ewaouc-main | EWA backend layer (567 Java files) |
| SW/ewaouc-web-client | EWA web overlay (24 Java, 131 JS) |
| SW/ewaoucw-main, ewaoucw-web-client | EWA customizations on the OUCW fork (46 and 11 Java, 38 JS) |
| oucewa-PRE/data.js | PRE data-dictionary dump: 3,030 tables, 12 views, 28 procedures, 23 functions, 10 triggers |
| docs/ | poc-ewa-module-guide.md, domain-map/ (16 files), data-model/ (16 module folders) |
| tools/data-model | generator of the data-model docs |

## Tables per schema (data.js)
| Schema | Tables |
|---|---|
| SUPPORT_ADMIN | 1,069 |
| OUC_ADMIN | 947 |
| OUC_COMMON_ADMIN | 429 |
| OUCW_ADMIN | 213 |
| dbo | 179 |
| OUC_ARQ_ADMIN | 103 |
| OUC_INTER_ADMIN | 26 |
| CONV_ADMINIS | 23 |
| OUC_DEV_ADMIN | 16 |
| OUC_ARCHIVE | 11 |
| OUC_AUDIT, OUC_GENERICO | 5 each |
| OUC_REPORT | 4 |

## Data-model modules (core tables in brackets)
| Module | Purpose | Learned in this project |
|---|---|---|
| Readings (local, 9) | Readings, routes, cycles, readers, MP, anomalies | readings.md |
| Readings Mobile App (external, 6) | HHT and Route App integration data | mostly |
| Billing (local, 7) | Online and batch billing, items to bill, billing periods | billing.md |
| Payments and Collections (local, 9) | Collections, allocation, payment accounts, remittances, lots | payments.md |
| Debt Management (grouped, 12) | Unpaid groups, transitions, dunning, agencies, legal, bad debt | debt.md |
| Customer Service (local, 15) | Customer folder, complaints/RCCS, alerts, outages | customer_service.md (barely) |
| Enrolment and Contracting (local, 15) | SR, contracts, contracted services, supplies, owners, payment forms | partly |
| Accounting (local, 13) | GL, billing and collection movements, periods, ERP staging | no |
| Campaigns (local, 15) | Campaign definitions, segments, target population, actions | no |
| Device Management (local, 12) | Meter and device inventory, models, lots, centers | barely |
| Irregularities and Fraud (local, 14) | Lifecycle, qualification, quantification, billing | barely |
| Revenue Protection (grouped, 14) | Grouped with irregularities and fraud | no |
| Work Requests and New Services (local, 7) | Work requests, quotation, supplies, active contracts | no |
| Self-Service (external, 8) | eServices, external payments, self-readings, callbacks | barely |
| Operational Reports (external, 6) | Dashboard configuration; engine is external | no |
| Social Media (external, 4) | Social accounts and cases bridge | no |
| Contractors Settlement (not located, 0) | Not found in this checkout | n/a |

## Code areas under incms-main/.../isf/domain (file counts)
- **gctm** (technical, tables GCGT_*): re readings 281, me meters 94, ns new supply 231, wo work orders 196, wf workflow 103, ir irregularities 54, ca campaigns 52, ext MDM connectors for work orders 66, attr technical attributes 25, ad/st addresses and streets 35, token prepaid tokens 17, plus gt, am, igea, oms, util, vo (plumbing).
- **gccom** (commercial): root 446, cm calculation modules 121, invoice 116, anom billing anomalies 66, prices 45, authorization 43, tax 36, plus benefits, budgetplan, distribution, moveout, rate, curve, bisimul, annualplan, calendar, validation, subsidy, index, al.
- **gccb** (collections): bc payments 440, cl unpaid debt 115, lm letters 52, dist distribution and copies 23, br bank reconciliation (inferred from name) 16, acc, admin.
- **gccc** (customer care): cf customer folder 102, cs complaints 72, outage 13, sales, sm social, questionnaires, warning, crm, account, wf. Two EWA-only modules: generator rental and the Responder batch.
- **gcco**: sr 96, dep deposits 44, csc credit score 16, landlord 4.
- **gcacc**: common 26, services 37, coll 20, gl 20, town 11, erp, sim, vallist, aut.
- **gcge**: geographical 21, entity 14, interfaces (MDM) 8, mydash 6, messages, template, orgarea, geoidroutine, locks.
- **gcgc**: param 13, curr 11, udf 7, cal 4, dr, scr.
- Small areas: gcgt (ministry visibility, workflow set-on-hold, NAS address validators, credit transfer), gcpr printing 32, gclk locks, gcmtz time zones, grcmp incoming mailbox, arfm news, gcohs help directory, gcvcc version.
- Other packages: isf.batch.*, isf.interfase.* (external systems: erp, ewaapp, email, dd, ai, crm, dms, eam, ecl, ecm, fdb), isf.ws.*, isf.servlets.*.

## Learning plan (topics still to ask, in order)
1 Billing calc (cm, prices, tax, reactive, sanitary) - 2 Bill printing / series / INCMSSGD19-28 - 3 Balance and disconnection control, subsidies, net metering, prepayment, authorizations - 4 Billing anomalies + simulation - 5 Payments (cash, cheques, refunds, reversals, bank rec, remittances, agencies, deposits, credit score, installments) - 6 Debt (agencies, legal, GCSM state machine, door tags, dialer) - 7 Customer care (cf, RCCS, outage, warning, sales, CRM, generator rental, Responder) - 8 Enrolment (SR, contracts, supplies, owners, landlord, buncher, MOW) - 9 New supply (gctm/ns) - 10 Work orders + workflow - 11 Device management - 12 Readings remaining - 13 Irregularities/fraud/RP - 14 Campaigns - 15 Accounting/ERP - 16 Self-service, social, op reports - 17 Cross-cutting (param, geography, locks, printing) - 18 Batch framework + GCQS - 19 Web client - 20 DB areas (SUPPORT_ADMIN, dbo, INTER, CONV, ARCHIVE, AUDIT, ARQ, views/procs/triggers) - 21 term expansions and the 5000NOTEMP writer.
