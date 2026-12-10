# OUC knowledge - Glossary supplement: how RIT, TNB, CSD, BOS, RS, EFTS, NISS and NISC are used

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived. **None of these eight terms has an expansion in the code, comments, docs or data dictionary.** Only how each is used is known. The expansions must come from the business (EWA staff).

| Term | Expansion | How the sources use it |
|---|---|---|
| RIT | **not found** | does not appear anywhere under `SW/` or `docs/` (the search excluded the schema dump `oucewa-PRE/data.js`) |
| TNB | **not found** | used as a label. UI message "There are no TNB readings for RCCS account" (`application_en.properties`). `EwaTnbValidateRebillingAction` is a work-flow action for "TNB validation". Also used by `GcgtWoCreateWoByTNBResolutionModule` (base), `EwaModifyTnbReadsService` (EWA), and in the account search screens |
| CSD | **not found** | prefix in work-order descriptions in `EwaOucResolveNonMeasuredWoModule`, e.g. "CSD Non Measured Instalation (Non Measured Water)" and "CSD Meter Installation - Backdated". Also stripped from an attribute value in `GcgtWoCreateWoByTNBResolutionModule` |
| BOS | **not found** | UI labels only: "SS BOS" and "Excl.BOS" on the route management grid, "Excluded BOS" on the tariff selection form. (A Java `bos` variable is an output stream, unrelated) |
| RS | **not found** | in `AbstractIncmsDomain<RQ, RS>` it is a generic type parameter for the result type (`RS extends MIMEResult`), **not** a business term. No business meaning found |
| EFTS | **not found** | a system that receives messages. `EwaRemittanceMT104BatchMain` comments: "Transform file into several EFTS messages", "Save EFTS messages into filesystem", "Send EFTS messages"; error "Sending data to EFTS failed". `EwaOucDDBenefitHelper` notes EFTS messages are processed asynchronously. Connection class `EwaEftsConnectionHelper` |
| NISS | **not found** | a supply identifier: `GCCOM_SECTOR_SUPPLY.NISS` varchar(20), unique index `IDX_GCCOM_SECTOR_SUPPLY_08`. Request classes call it "NISS (String)"; `LockHelper` says "contracted service of NISS" |
| NISC | **not found** | a column on `GCCOM_CONTRACTED_SERVICE` (varchar(20), index `GCCOM_CONTRACTED_SERVICE_NISC`). Error messages write "NISC = <value>" next to the contracted service description |

- The data dictionary descriptions of the `NISS` and `NISC` columns are null.
- Working definitions to use in ScriptGen: **NISS** = identifier of a sector supply (supply point per service); **NISC** = identifier of a contracted service (see `customer_data_model.md`). Do not invent the full words.
- Related: the EFTS remittance and direct-debit flows are in `payments_direct_debit_files.md`, `payments_eft_returns.md` and `payments_ewa_remittances.md`.
