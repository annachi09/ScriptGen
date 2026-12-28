# ScriptGen memory - index

Project memory for ScriptGen. It lives in the repo (`docs/memory/`) so every session, from any machine, can read and
update it. Started 2026-12-10, replacing the old memory that sat outside the repo; that copy was not found on RJ's PC,
so the history below is rebuilt from `ScriptGen\logs\*.md` and `docs/DEVELOPMENT_NOTES.md`.

**How to use (every round):** read this file + `scriptgen_architecture.md` before starting. When a round changes real
behaviour, add one dated line under "Rounds" here and a fuller entry in `scriptgen_architecture.md` (see CLAUDE.md
"Documentation convention").

## Files
- `scriptgen_architecture.md` - how the app is built, standing decisions, lessons, open items, round-by-round record.
- `../ouc_knowledge/` - **what OUC / EWA is and how it works** (statuses, codes, batches, error codes, glossary), learned from CencoClaw 2026-12-10. Read `README.md` there first (it says how far to trust it). Use it before guessing a code, status or batch.

## Open items (keep current)
- Dunning readings (2026-12-28): WO 26436821 value 117,088 vs billed reading 177,089 to check with RJ.
- Hierarchy Networks (2026-12-21): restart + first Build pending; distribution reading rule (main - secondaries vs TIPTL00017 READY_USAGE) to confirm with RJ.
- OUC knowledge (2026-12-10): code-derived, not DB-verified; verify key lookup tables against the live DB; `5000NOTEMP`: no code writes it (see `billing_notemp.md`: it was set outside the code, so check `UPDATE_PROGRAM` / `UPDATE_USER` on those rows); `All About OUC` menu built 2026-12-10 (live Verify / Who sets NOTEMP? run pending); round 2 covered billing, payments, debt, customer service, enrolment, new supply, work orders, work-flow engine, devices, irregularities, campaigns, accounting, batch framework, readings extras (see `ouc_knowledge/README.md` open item 5 for what is still not learned). RIT / TNB / CSD / BOS / RS / EFTS / NISS / NISC have no expansion in the sources (`glossary_terms_usage.md`): ask the business. CencoClaw lessons: one topic per question; its Customer Service module has no CRM / questionnaires.
- DIFF DATES batch (multi-NISS, 2026-12-10): tested only on a stubbed DB - live comparison vs one-by-one still to do.
- Settings -> Updates: update / roll back not yet run end-to-end on a ScriptGen.bat install.
- Bill Issuance top tab cards: Case 2 / Case 3 scans don't push their count to the cards (not in `SG_SCAN_COUNTERS`).
- Bill Issuance "Refresh all cases" (2026-12-10): built, live run pending a signed-in browser session.
- Readings Hub (2026-12-10): built, live click-through pending a signed-in session; no Overview card by design. 2026-12-21: Reading Discrepancies merged in + Monthly readers tab - endpoints live after the restart (click-through of the real endpoints pending). Release menus still list `readingdiscrepancies` (it unlocks the Hub); the next publish may want `readingshub` added.
- Shared server / Docker deployment: parked (needs an always-on internal machine + IT approval).
- v1.0.0 / v1.1.0 release texts are still bullet-only on GitHub; the next Publish rewrites them ("Older releases" step) - check its step result.
- Memory: the old out-of-repo memory file (`scriptgen_architecture.md` in Claude's own folder) was never found.
- Pending Bills (2026-12-10): Round 1 + Round 2 verified live through the API (1,200 services at 22:15); 2b (point type, account services, bills already created, accounts held by another service - Nov 2,118) built, restart + page click-through pending. Next ideas: 0012 bills -> NOTEMP state / locks; 0015 accounts whose missing service is not Water / Elec (Rate 176, sanitary); account view (Round 3). Nov 2026 has 7,049 bills at 0015 - check if that period is still issuing.

## Rounds (newest first, one line each)
- 2026-12-28 Dunning: reading type / value / status per work order (GCGT_WO_FIELD_DEVICE -> GCGT_WO_READING_DEVICE.ID_READING); Termination script Out Of Cycle -> Disconnection. `app/core/dunning_readings.py`, `sg-dunning-readings.js`. Work orders without a meter now included (LEFT JOIN). Live-checked after the restart.
- 2026-12-21 (22:12) Hierarchy Networks: all 11,506 networks saved; batch panel (one connection, year chunks, live current period, pause / cancel / continue, networks list); meter number on readings; descriptions-not-codes rule + sg-ouc-lookups.js. Run #2 on old code - redo after restart.
- 2026-12-21 (22:00) Hierarchy Networks readings: first real run (27 electricity mains, Jan 2023-Dec 2026, 296,828 rows, 137 s); job now does structure first then one network at a time with per-network progress + Continue. Restart needed.
- 2026-12-21 (19:12) Hierarchy Networks: readings per billing period for listed mains (From / To, background, replace), hierarchy type + confirm for percentage mains, manual networks kept on refresh. Open: distribution != main - secondaries (MP 17: 12 vs 36).
- 2026-12-21 (18:41) Hierarchy Analysis tab Networks (difference billed to main): module 1130 mains + all secondaries saved in data/hierarchy_networks.db with a stable network_nr; incremental refresh (add missing, update status, keep unlinked). Next: readings per billing period per network. Restart + first Build pending.
- 2026-12-21 (17:31) Pending Bills names the anomaly: ITBANOM -> billing anomaly type (HOLDPREVBI / ERRTARIFF / ...), RDANOM -> reading anomaly types via GCGT_RE_ANOMALY_SET (most severe first); chips per type. Restart needed.
- 2026-12-21 (16:46) Monthly IBOS Reading (renamed from Monthly readers): month banner + "Excel report" (Summary per reader + All readings) / "Excel summary" (`web/monthly_reader_report.py`); month-switch race fixed. Report route needs a restart.
- 2026-12-21 Wrong Stuck in Hierarchy > Sanitary tab: script generator (sanitary ITB 09 -> 01 + rollback, `sg-wsh-sanitary-fix.js`); Known anomalies > Incorrect tariff grouped by service, one row per anomaly x compared service with its NISS. Live-checked after the 16:36 restart.
- 2026-12-21 Readings Hub: Reading Discrepancies merged in as tabs (hub / monthly / pending / unbilled / actreact, `SG_PAGE_ALIAS` keeps old links) + new tab Monthly readers (Route App JSON `EWA_GCGT_RE_ROUTE_INTERFACE.UNLOAD_DATA` via OPENJSON: per period readers -> itineraries (EXT_ROUTE_REF) -> meters, no-read code, estimated, comment). `app/core/monthly_readers.py`, `web/monthly_readers.py`, `sg-monthly-readers.js`.
- 2026-12-21 Anomalies Statistics tab 'Known technical anomalies', variant 1 SANWATUSG (23 pending): Sanitary ITB vs Water ITB of the same account+period; script copies the Water READY_USAGE total to the Sanitary READINGS_ITEMSTOBILL row + XML <consumption>, ITB 00->01, anomaly ESTAN00005. `app/core/known_anomalies.py`, `sg-known-anomalies.js`.
- 2026-12-20 (c) All About OUC redesign: `sg-ouc-kb.js/.css/-meta.js` - hero + journey + topic cards; topic pages with at-a-glance, workflow timeline, lifecycle SVG (from Atlas data by `note`), traps, chapters with labelled chips; `/api/ouc-knowledge/topics|topic`. Atlas unchanged (links call `oucKb.search`).
- 2026-12-20 (b) TNB 'RCCS created' column (cases 1/2/3/6, case 8 latest RCCS date); Dunning 'Termination due to non-payment' tab (kind=termination, 10 WO types, Overview card dunning_term_open); shared table bar `sg-tabletools.js` + `/api/export/xlsx` (CSV/Excel where missing, 'selected / filtered' count). Update scripts per page: waiting for RJ's fixes.
- 2026-12-20 Reports by e-mail (Settings > Reports: `web/reports.py` + `sg-reports.js`, Excel of a dashboard's rows, send now + daily time, SMTP from E-mail alerts) and Fix Billing Campaign paging (detect `offset`/`limit`, first 1000 rows then background stream, 'Show more' grid). Not live-tested yet.
- 2026-12-11 Menu v3 prototype: `/v3/` - same structure as v2 (loads /v2/v2-map.js), new look: area colour hero with tab cards + live counts (folds on scroll), dashboard Home (critical cards, worklist, area tiles). v2 take 2 (top bar + mega-menu, no sidebar) kept at `/v2/`. Classic has both links.
- 2026-12-10 Menu v2 prototype: `/v2/` (web/static/v2/) - new areas / tool names / descriptions over the unchanged classic app in an iframe; structure = data in `v2-map.js` (8 areas, 35 tools, 78 views); classic only gets a "Menu v2" link. Next: RJ reviews names / groups, then decide what moves into the classic menu.
- 2026-12-10 Pending Bills 2c: period tab Hierarchies + "View hierarchy" (main + all secondaries, which point is the problem and why: main anomalous / not calculated / terminated / ITB anomalous, or secondaries stuck / own reading once the main is billed).
- 2026-12-10 Pending Bills 2b: each missing service shows Main / Secondary / Normal (MP_TYPE; secondary -> its main + NISS), the account's services and the bills already created; new reason Normal point held in hierarchy; strip of accounts held by another service.
- 2026-12-10 OUC Atlas menu (RJ 22:31, "inside scriptgen"): new menu `oucatlas`, front end only: `web/static/sg-ouc-atlas-data*.js` + `sg-ouc-atlas.js` + `.css`; entity map, 11 flows, 12 state machines, codes, traps, batches, glossary, and a Present (slide show) mode. Data is curated from `docs/ouc_knowledge`; update both together. Needs a ScriptGen restart (`menu_access.py`). Also new notes: tariff structure, one-time charges, services, hierarchy, dunning; `GCCOM_READINGS_ITEMSTOBILL` (119.8M) corrects the item-to-reading note.
- 2026-12-10 OUC knowledge round 3 (CencoClaw, in depth, RJ 18:52): 7 table-level notes in `docs/ouc_knowledge/` - relations customer -> account -> contract -> service -> sector supply -> MP -> device (`relations_entities_deep`), account (`account_payment_form_deep`), move-in request flow, readings table + reading-to-bill chain, bill / notice, payments (`payments_tables_deep`). Key facts: a contracted service links to an MP only via the sector supply; ITB has no `ID_READING`; `GCCB_PAYMENT` does not exist (payment = `GCCB_ONLINE_COLLECTION`). Later the same evening 5 more notes: contract request types (29 SREQTYP codes), billing calendar / period / cycle, reading estimation, cancel / rebill chain (`GCCOM_RECL_REBILLED_BILL`), prepaid vs postpaid, fare selection, locks (`GCLK_LOCK`, `CMLOCTY*`), direct-debit link to the account. Notes are now written straight into the project folder (no download cards). Docs only, no code.
- 2026-12-10 Pending Bills Round 2: main page = graph of Water / Elec services with no bill per period + why (hierarchy, ITB anomalous, no reading, reading anomalous / not calculated, billed gap, terminated); period view lists the services; Overview card = services (1,202 live).
- 2026-12-10 OUC knowledge round 2 (CencoClaw, one topic per question): 37 deep-dive files in `docs/ouc_knowledge/` (billing calculation / tariffs / tax / printing / balance / subsidies / authorizations / NOTEMP, payments allocation / cancel / direct debit / EFT / remittances, debt agencies + state machine, customer data model / folder / complaints / outages / warnings + alerts / sales orders / generator + Responder, enrolment SR + owners / buncher / MOW, new supply WR, work orders, work-flow engine, devices, irregularities, campaigns, accounting ERP, batch framework, readings extras, glossary terms). README indexes them; the menu picks them up with no code change. CencoClaw stalled on CRM / questionnaires (outside its module list) and once for ~30 min (short questions then worked again).
- 2026-12-10 Pending Bills menu (Round 1): pending bills by billing period -> bills of a period, reason = bill status; RJ's query run as a faster equivalent (`app/core/pending_bills.py`, `web/pending_bills.py`, `sg-pending-bills.js`); Overview card.
- 2026-12-10 All About OUC menu: searchable notes (`docs/ouc_knowledge`) + read-only Verify against DB (lookup tables) + Who sets NOTEMP? (`web/ouc_knowledge.py`, `sg-ouc-knowledge.js`).
- 2026-12-10 Learned OUC from CencoClaw (Minsait AI) in 8 questions: readings, billing, payments, debt, customer service, glossary -> `docs/ouc_knowledge/*.md`.
- 2026-12-10 Readings Hub menu: lookup box + Reading Validation / Pending validation > 3 days (live count) / Accounts & readings cards (`sg-readings-hub.js`).
- 2026-12-10 Release text + README in two sections (About & credits, What's new); `docs/release_about.md`, `web/release_text.py`.
- 2026-12-10 Memory moved into the repo (`docs/memory/`); CLAUDE.md points here.
- 2026-12-10 Bill Issuance: page Refresh re-scans all 5 cases in turn (`sg-biss-refresh.js`).
- 2026-12-10 Standing rule: Understand -> Investigate -> Brainstorm -> Plan -> Confirm -> Implement -> Verify -> Document.
- 2026-12-10 Smoke check + "new code in its own module" rule; security (throttling, idle timeout, LAN warning);
  DIFF DATES batched queries; digest thresholds; History applied/verified; applog + diagnostics; share setup / what's new.
- 2026-12-09 Taskbar of opened menus; frequent menus + landing page; publish from Settings; GitHub README; admin
  password reset; direct-network skip tunnel; TNB Case 8 + three account fields; Sanitary TNB twice (moved to TNB);
  Reading Discrepancies case 3; Reading Validation IND_USAGE_TO_CAL; Stuck Hierarchy 10485394-301; SR merge.
- 2026-12-08 Bulk Checker tags / Reviewed / temp termination (+ revert); Overview Critical tick; sanitary subsidy rules;
  Bill Issuance fix-billing filter.
- 2026-12-06 Dunning menu; Sanitary menu reshuffle + subsidy checks; TNB Case 6; Wrong Bill Case 5; share cards +
  animated KPIs; expected rows on scripts; Bill Issuance notice 5003/5004.
- 2026-12-04 Settings -> Updates; deployment plan parked.
- 2026-12-03 Team launcher + auto-update + tunnel/DB alert; TNB Case 1 status/termination.
- 2026-12-02 Double ITB sanitary-only; Reading Validation sanitary RIT + XML.
- 2026-12-01 Hierarchy Analysis tab 2 (Distribution on Main coupled).
- 2026-11-29 Fix Billing Campaign: Cancellation tab.
- 2026-11-27 Uniform design (Billing Statistics look, sg-theme.css) + speed.
- 2026-11-26 Rebilling Monitor tabs 3 / 4; TNB Dashboard Case 1 rework + Case 2; info collapsed / Search / KPI cards.
- 2026-11-25 TNB Dashboard.
- 2026-11-24 Sanitary Status dashboard; Bill Issuance Case 1 top cards fix.
- 2026-11-23 Reprocess EFTS menu.
- 2026-11-22 Dev harness (`/harness`, guard hook).
- Before 2026-11-22: see `docs/DEVELOPMENT_NOTES.md` (full build log since 2026-09).

- **2026-12-21 UI standard - tab cards + buttons:** tab cards (navx.css) = label / big number (red >0, green 0) / `title` line, auto-fit row. Buttons: `web/static/sg-buttons.css` (loaded last) + `sg-buttons.js` (MutationObserver) - 8px radius, 32/28px, primary = Scan/Detect/Search-go/Generate, Query used = ghost, line icons from the label (refresh spins while disabled, CSV blue, Excel green), emoji dropped, "Export CSV" -> "CSV"; opt out `data-sg-btn="off"`. sg-tabletools Excel sits next to the page CSV. See UI_STANDARD.md section 6.

- **2026-12-21 Known anomalies case 2 WATERNOTBI + Menu v2/v3:** `app/core/known_waternotbi.py`, `/api/known-anomalies/waternotbi/{count,detect,generate}`, `sg-known-waternotbi.js` in `#kna-v2`; case switch + `window.sgKnown` in sg-known-anomalies.js (tab count = sum). Fix: Sanitary ITB 00->01, Water ITB 00->01 only when it is the single Water item of the period, anomaly ESTAN00005. Menu v2/v3 share `v2/v2-map.js` - every new menu/tab goes there (smoke_check `check_menu_v2_map`). dunning.js KIND_TEXT self-reference fixed (page was dead since 12-20).

- **2026-12-21 Bill Issuance case priority:** Case 5 (temp stops 5002/5003/5004NOTEMP) > 1 > 2 > 3 > 4 - every case removes the accounts of the cases before it (detect AND generate/release). Case 5 ids via light `build_case5_account_ids_query` (1.6 s) in server `_biss_case5_sql`; helpers `_biss_split`, `_biss_pf`. New cases must join this chain.

- **2026-12-21 Sanitary subsidy fix script:** Sanitary > Subsidized water, sanitary not subsidized now generates: sanitary GCCOM_BILLING_SERVICE.ID_FARE -> 10000000022 (W-SAN03) + GCCOM_CONTRACTED_SERVICE.COD_EXCTARIFF -> EXCTARIF01 Subsidy (live pairing W-SAN01=EXCTARIF06, W-SAN03=EXCTARIF01, W-SAN02=EXCTARIF00/07). `wrong_bill_subsidy_mismatch.build_fix_script`, POST /api/sanitary-status/subsidy-mismatch/generate.

- **2026-12-21 Known anomalies case 3 ERRTARIFF:** `app/core/known_errtariff.py`, `/api/known-anomalies/errtariff/{count,detect}`, `sg-known-errtariff.js` in `#kna-v3`; billing-class check vs the account's other contracted services (Rate 176 out, live vs ended). Read only.
