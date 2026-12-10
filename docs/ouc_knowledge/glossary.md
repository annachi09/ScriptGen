# OUC knowledge - Glossary, code families, error-code conventions

Source: CencoClaw (Minsait AI, project "ouc"), 2026-12-10, question G1. "expansion not in sources" = the repo does not spell it out.

## Terms
| Term | Meaning |
|---|---|
| EWA | **Bahrain Electricity and Water Authority.** `Ewa*` classes, `ewaouc.*`, `ewa.*` packages and `EWA_` tables are its customizations |
| INCMS | Indra's customer-management base product (`incms-*` projects) |
| OUC | the Onesait/Indra utility product line EWA runs; `ewaouc-*` is EWA's layer on it |
| OUCW | a parallel fork of the product (`oucw-*`); also schema `OUCW_ADMIN` (devices `GCGT_ME_*`, work orders `GCGT_WO_*`) |
| ISF | the Indra framework root (`isf.*` packages) |
| NISS | business code of a supply = `GCCOM_SECTOR_SUPPLY.NISS` (expansion not in sources) |
| NISC | business code of a contracted service = `GCCOM_CONTRACTED_SERVICE.NISC` (expansion not in sources) |
| Sector supply (SS) | the supply point per sector (electricity, water, sanitary, gas, non-utility); PK `ID_SECTOR_SUPPLY` |
| MP | measurement point `GCGT_RE_MEASUREMENT_POINT`; types `TIPEQM0001` normal, `TIPEQM0003` main of a hierarchy |
| Hierarchy | a main MP with child MPs (`ID_MAIN_MP`) |
| CS | contracted service |
| PF | payment form = the account (`GCCOM_PAYMENT_FORM`) |
| SR | service request `GCCOM_SERVICE_REQUEST` |
| WO / FA | work order / field activity `GCGT_WO_FIELD_ACTIVITY` |
| WR | work request in new supply (`gctm/ns`, `TYPENS` codes) |
| FOCSD / ROCSD | work-order type codes (e.g. `FOCSDEME02`); `FOCSDEME07` paired with `ROCSDEME07` = cut / reconnect pair (agent's reading); "CSD" expansion not in sources |
| ITB | item to bill `GCCOM_ITEMS_TO_BILL` (`STTOBILL..`) |
| RU | reading unit |
| HHT | handheld terminal `GCGT_RE_HHT` |
| BOS / iBOS | the handheld field app and its web service; flags `IND_BOS`, `IND_SENDED_TO_BOS`, `GCCOM_ITEMS_TO_BOS`; expansion not in sources |
| MDM | meter data management (external meter-data system) |
| AMR | automatic meter reading |
| EFTS | EWA bank messaging for transfers (MT104 direct debit); input table `EWA_GCCB_EFTS_INPUT`; expansion not in sources |
| LPC | late payment charge (fines + surcharges), `LatePaymentChargeHelper` |
| OTC | one-time charge |
| DD / DDI | direct debit |
| TNB | appears in `EwaModifyTnbReadsService`, `EwaTnbValidateRebillingAction`; expansion not in sources |
| RIT | **not found in the sources** |
| RS code | `GCCOM_RSCODE_CONFIGURATION.RSC_CODE`; expansion not in sources |
| BP | ambiguous: billing period in some classes, budget plan in others |
| Canuto | name of the e-mail / SMS communication process (`GccbCanutoProcess*`) |
| NOTEMP | status family of `GCCOM_NOTICE_TMP` |

## Schemas and table prefixes
- Schemas: `OUC_ADMIN`, `OUC_COMMON_ADMIN` business; `OUCW_ADMIN` devices + work orders; `OUC_ARQ_ADMIN` framework; `OUC_INTER_ADMIN` interface copies (ICCOM, ICGT); `OUC_AUDIT`, `OUC_ARCHIVE`, `OUC_REPORT`; `SUPPORT_ADMIN`, `CONV_ADMINIS` support and migration.
- Prefixes: `GCCOM` commercial (accounts, contracts, bills, SR); `GCGT` technical (Java area `gctm`, tables `GCGT_`: meters, readings, work orders, new supply, irregularities); `GCCB` collections and payments; `GCCD` customer data; `GCCC` customer care (complaints, alerts); `GCACC` accounting; `GCGE` external interfaces + messages; `GCSM` state machine (collection contexts/states); `GCLG` business log; `GCTS` translation; `GCXS` menu and sessions; `GCPR` activities; `GCKPI`, `GCDR` KPI and reports; `GCHS` archive; `GCOFF` offline execution; `GCMSG` messaging; `EWA_*` EWA-specific. (`GCSM`, `GCLG` live in `OUC_ARQ_ADMIN`.)

## Code families (`COD_DEVELOP` values)
- Status: `ESTFAC` bill, `ESTAVI` notice, `NOTEMP` notice-tmp, `STTOBILL` item to bill, `STSRED` reading, `RUSTA` route, `ESTCI` cycle, `STAMPO` MP, `PFOSTS` account, `ESTSC` contracted service, `SREQSTA` SR, `ACTSTA` field activity, `ESTAN` billing anomaly, `ANMSTA` usage anomaly, `ESTIMP` collection stage, `EREALB` rebilling activity, `TIESCO` online collection, `ESTSOB` remaining amount.
- Type: `TIPTL` reading type, `TIPFAC` billing type, `TFGEN` generable bill type, `TIPLET` letter type, `TIPEQM` MP type, `TIPAPC` entry type, `TPCONS` consumption type, `SREQTYP` SR type, `ACTTYP` action type, `TYPENS` work-request type, `CMLOCEN` / `CMLOCTY` lock entity / type, `REFTYP` reference type, `TIPDET` lot detail, `CANPAG` payment source.
- Code / reason / group: `ANMCOD` anomaly code, `NRDCOD` no-read code, `NORGRP` no-read group, `CRESTY` collection restart reason, `READSO` reading source, `STGTYP` statement type, `TYPBTG` bill trigger, `COMTYP` complaint type, `DISPMO` dispatch mode, `EXPTYP` / `EXPDATE` due-date types, `RAMTYP` remaining-amount type, `BILCLS` billing class / segment code, `ANMLEV` anomaly level, `ANMTYP` anomaly type.
- **Batch ids** follow `INCMS<area><type><nn>` or `EWA<area>...`; area letters: `RED` readings, `BID` billing, `SGD` statement generation, `CLD` collections, `RMD` payments and remittances, `LMD` letters. The same id is the log process name.

## Error-code prefixes
- Format: two or three letters + six digits; the first digit after the letters is often a severity / area block.
- Billing / commercial: `BI` billing (gccom, most common), `CO` contracting (SR, accounts, payment form, move-out), `BP` budget plan, `BE` beneficiaries / subsidies, `AP` annual plan and API, `GE` general (mostly gccom batches).
- Technical: `RE` readings, `WO` work orders, `IR` irregularities, `GT`, `PDA` equipment.
- Collections / customer care: `CB` collections, `CC` customer care (gccc), `EX`, `NE` (news), `SS`, `VL` (value lists), `UDF` (user-defined fields).
- Framework / EWA: `AC` accounting, `WF` workflow, `GC` general common, `AM` API manager, `ES`, `CA`, `EW` and `EWABI` (EWA customizations).
- `ERR_*` is a Java constant name, not a prefix; its value is a number or one of the coded strings. Negative numbers = local codes of a class; positive numbers like 1311 / 9117 = `CollectionErrorConstants`.
- **Message texts:** class resource bundles `<class name>Bundle` (`ResourceBundleT.getBundle`) - NOT in the checkout (only a few `*Bundle_en.java`). Collections go through `CollectionError`. Batch business logs: `OUC_ARQ_ADMIN.GCLG_LOG` (`LOGTBI10`-style log type, `ID_PROCESS`), `GCLG_LOG_DETAIL` (`LOG_CODE`, `ENTITY1`..`ENTITY10`, `DETAILS`), `GCLG_LOG_CODE` (538 code definitions with level + name); the text itself still comes from the bundles.
- **Lookup translations:** `GCTS_DICTIONARY` (`LOCALE`, `TEXT`, `SOURCE_TABLE`, `SOURCE_COLUMN`, 55,322 rows) holds the `*_XI18N` translations of the `NAME_TYPE` columns (inferred from `TranslationHelper`). `CONV_ADMINIS.EWA_LANG_DICT` (`obj_key`, `obj_text`, `obj_text_arab`, 15,873 rows) exists; not confirmed to hold error messages.
