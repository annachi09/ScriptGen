# ScriptGen - architecture and round record

Read with `MEMORY.md`. The standing rules on how RJ works are in `CLAUDE.md` (workflow, schema-first, live
verification, restart line, Case 4 exclusions, own-module rule). This file is the "what is where, and what we
learned" record.

## What it is
Local FastAPI + vanilla JS web app (port 8420) for the EWA billing operations team. Reads the OUC SQL Server database
through a read-only login (tunnel or direct), detects billing / reading anomalies in 25+ menus and generates guarded
UPDATE / INSERT scripts plus rollback. It never writes to the source DB. Version in `VERSION` (1.1.0 on 2026-12-10).
Team copies install from GitHub Releases (`annachi09/ScriptGen`) with `ScriptGen.bat` and self-update.

## Where things are
| Piece | Where | Notes |
|---|---|---|
| Entry | `run_web.py` | uvicorn, no reload. Binds 0.0.0.0 (LAN teammates) unless `SCRIPTGEN_BIND_HOST`. |
| API | `web/server.py` (~8k lines) | Routes, `_OVERVIEW_COUNTERS`, query capture ("ℹ Query used"). New features -> `web/<feature>.py`. |
| SQL builders | `app/core/*.py` | One module per case. Build SQL text only; never execute. Dated comment blocks = primary record. |
| DB access | `app/db/mssql.py` | python-tds, `run_query`, `reuse_connection`. Only server/desktop call it. |
| Local store | `data/` (git-ignored) | users, sessions, config (encrypted secrets, DPAPI key), SQLite history / internal db. |
| UI shell | `web/static/index.html`, `app.js` (~14.6k lines) | New pages/features -> own `web/static/<page>.js` / `sg-<feature>.js`. |
| UI kit | `sg-std.js`, `sg-theme.css`, `navx.js` | 5-block page standard (`docs/UI_STANDARD.md`), menu groups/colours/icons. |
| Refresh | app.js `HX_REFRESH`, `hxRefreshPage` | One ⟳ button per page; re-runs the scan, restores filters. |
| Auto-load | app.js `HX_AUTO_PAGES`, `hxAutoLoaded` | First open of a page/tab clicks its Scan once. |
| Top tab cards / Overview | app.js `OVERVIEW_CARDS`, `overviewLive`, `SG_SCAN_COUNTERS` | A page scan pushes its count to the cards only if listed in `SG_SCAN_COUNTERS` (exact path match). |
| Access | `web/menu_access.py`, `release_menus.json` | Roles, per-user menus, release menu lock. |
| Updates / publish | `web/app_updates.py`, `web/app_publish.py` | GitHub Releases, backup + rollback, exit code 75 = restart. |
| Release text | `docs/release_about.md`, `web/release_text.py` | Section 1 About + credits (edit wording there), Section 2 What's new. Publish refreshes README marker blocks. |
| Batch DIFF DATES | `web/batch_jobs.py` | 20 NISS per round trip (`CHUNK_SIZE`), per-NISS fallback. |
| Schema cache | `docs/db_schema_reference.md` | Check before any GCCOM_/GCCB_/GCGT_ query. |
| Tools | `tools/smoke_check.py` | No-DB sanity pass. Not a unit-test suite. |
| Logs | `ScriptGen\logs\*.md` (outer folder) | One dated file per round. |

## Standing decisions (short)
- Scripts: plain statements only (no DECLARE / BEGIN / GO / transactions), guarded on the old value, audit columns
  stamped, rollback guarded on the new value, plain `'...'` literals (no `N'...'`).
- Every table shows "ℹ Query used"; every Overview card = the page's own headline number.
- No unit tests by default; verify live via `/api/query/run` in a signed-in browser session.
- Python change = restart; static-only = Ctrl+F5. `/api/server-info` (pid, started_at) confirms a restart.
- Big changes (>~5 files / new menu) -> suggest `/harness`.

## Lessons (things that bit us)
- Overview / tab cards drift from the page when they count their own copy of a query -> always call the page's own
  detect (2026-10-21, 2026-11-24).
- A page scan doesn't update the top cards unless its endpoint is in `SG_SCAN_COUNTERS`; Bill Issuance Case 2 / 3
  are still missing because their page params can differ from the Overview defaults (2026-11-24, open).
- `N'...'` literals on varchar columns kill index seeks (implicit CONVERT) (2026-09-17).
- `TOP 1` with ties needs full tiebreakers; READING_DATE before ID_BILLING_PERIOD for "most recent" (2026-09-14/15).
- Case 4 (Unclassified) excludes Cases 1-3 by calling their builders; any change to 1-3 needs a Case 4 check.
- Taskbar icons rendered as filled blobs: navx line icons only get stroke styles under `.sidebar` (2026-12-09).
- Re-committing a file: use a fresh output filename (2026-12, from logs).
- The browser tool can't fill the ScriptGen login (local http address) - RJ signs in himself in the browser pane.
- `CONVERT(datetime, PERIOD_NAME)` gives day = month number ('11-November 2026' -> 2026-11-11): compare periods by whole
  months (`>= 1st of from`, `< 1st of next month`), never `<= 'yyyymm01'` (2026-12-10, Pending Bills).
- A correlated NOT EXISTS over all bills + notices per candidate bill times out in the app; compute the per-account MAX once
  in a CTE and compare (2026-12-10, Pending Bills).

## Round record (newest first)

### 2026-12-30 (17:15) - Fix Billing Campaign: tab Monthly Credit Wallet release
- RJ: "create new TAB monthly Credit Wallet release ... i want to know if a credit was already release (gccb_remaining, remaining
  amount, remain manage type and status) remember always use description. So add the account, how much is the remaining balance in
  subsidy wallet, what is the behaviour and when is the fix_day" + "no relation to the campaign table, use the
  EWA_GCCOM_SUBSIDY_WALLET as main table" + "only for the month ... credit is created on december".
- One row per wallet. Released = a GCCB_REMAINING_AMOUNT credit, manage type 2600RAMTYP "DD Offering Credit", created in the selected
  month (default current) and not Cancelled. Exact link: EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT.ID_REMAINING (28,258 / 28,258 same payment
  form, amount, month). 2700RAMTYP seasonal credit and other types are not wallet releases.
- Files: `app/core/wallet_release.py`, `web/wallet_release.py`, `web/static/sg-wallet-release.js`; route
  POST /api/fix-billing-campaign/wallet-release; tab in index.html, query owner + Refresh map in app.js, v2-map.js (v2 / v3).
- Live December: 50,976 wallets (Monthly Release 34,691, Oustanding + Monthly Release 10,225, Freeze 6,060); 10,326 released
  (12,788 credits, 593,942.585), 40,650 not; 1,401 with 26,169.176 of the credit still remaining. November: 11,772 released.
- Finding: every December release is type "Credit released" (customer, portal / mobile applyToDebt). "Monthly Credit released"
  (WALMOV0003): 18 in November ("reconcile wallet"), none in December. Freeze wallets also have releases (1,386).
- Correction (17:25, RJ: "check the GCCB_REMAINING_HISTORY first entry for that id remaining"): the first history entry of every
  wallet credit (Oct 976, Nov 14,516, Dec 12,790) is "New Credit" by /wallet/<account>/applyToDebt, also the 18 November credits
  labelled "Monthly Credit released" (label added by the manual "reconcile wallet"). No credit was created by a batch. The channel
  (MOBILE / EWA Portal / PORTAL) is only in the wallet movement ORIGIN.
- New route run live after the 17:15 restart: HTTP 200, 50,976 wallets, 10,328 released.
- Origin (17:26, RJ: "show the origin of the credit, add filter for the origin"): column + filter from the movement's ORIGIN. With an
  origin picked, amounts / cards / CSV count only that origin's credits. Release type = description of the movement's MOVEMENT_TYPE.
  "Created by" from the history was offered, not added (RJ: keep the movement table). Static only.
- 17:24 the monthly batch ran (`EwaSubsidyWalletCreditBatchMain`): 2,452 credits, 81,413.872, all fix day 1, no Freeze wallets, type
  "Monthly Credit released", ORIGIN empty, status Pending. So the "no batch" finding above only holds before 17:24. Created on 30
  December for fix day 1: they count as December (creation date rule, not fix day).
  Confirmed, RJ 17:28: "we count them on when they are created so it will be december".
- Filters (18:20, RJ: "i need filter for behaviour and origfin and status"): labelled dropdowns Behaviour (new, same filter as the
  behaviour cards), Origin, Credit status, Fix day; they combine. Static only.
- Charts (18:25, RJ: "i want graphs not just card, for the whole month, make dashboard you know better"): `sg-wallet-release-charts.js` / `.css`,
  drawn from the rows already loaded (no extra query). Released per day by origin, released or not by behaviour, used vs remaining by origin,
  wallets by fix day, credit sizes; Amount / Credits switch, hover, "Show as table", click a bar = filter. New filter "Credit created" (day).
  Filter bar moved above the cards. With origin / credit status / created day picked, only the matching credits count.
  Checked live: every chart sums to the raw rows (15,548 credits, 689,979.239, remaining 120,966.352); light / dark / narrow. Static only.
- Verified: page with live rows from the module's SQL through /api/query/run (cards, filters, search, sort, detail, CSV, month), Python
  shaping with sample rows, smoke_check OK. Read only, no script.

### 2026-12-30 (15:15) - Search results style + flat taskbar
- RJ: "for the search, if the item is a sub menu or a card, make it different color, if the item is main menu make it bold.
  And always open the main page of that menu if it is a card or sub menu. then the windows type. the tabs looks bad and corny
  for the animation and color do something professional and modern". Picked style A (Windows 11, flat) from two previews.
- Search (`navx.js` / `navx.css`): one block per menu - the menu in bold, its matching tabs in light blue under it (the menu is
  listed even when only a tab matches); menus whose own name matches come first. A tab opens its menu on the first tab
  (`openMain`), even when the menu was left on another tab. A main menu hit still opens the menu as it was left.
- Menu v2 / v3 Ctrl+K search: same bold / blue / grouping / first tab. The shortcuts shown before typing (Recent, Top of the
  worklist) still go straight to their tab.
- Taskbar (`sg-taskbar.css` rewritten, `sg-taskbar.js`): one accent colour, plain line icons, .12s colour fade, scan = thin moving
  line; no tiles, gradients, glow, frosted bar, hover jump or spinning ring. Left aligned. Preview, drag, right-click,
  middle-click, Alt+1..9 and clock unchanged. Switching updates the buttons instead of rebuilding them.
- Bug fixed on the way: `polish.css` draws a round spinner on every `button.is-busy`, so it also showed on scanning tabs; the
  taskbar class is now `is-scanning`.
- Verified: real static files in a headless browser with a stubbed server - 16 menus with tabs each left on the last tab, then a
  sub menu hit opened the first tab in all 16; v2 / v3 search; light and dark. smoke_check OK. Running app serves the new files;
  not checked signed in with live data (browser session was not logged in).

### 2026-12-21 - Readings Hub: merge Reading Discrepancies + Monthly readers tab
RJ: "in the reading menu, create a new tab. Monthly readings from Readers ... EWA_GCGT_RE_ROUTE_INTERFACE.unload data ... re_route ...
re_cycle ... per billing period ... the reader and the meters he read ... no read code ... estimated ... the itinerary (ext_route_ref)"
-> "readings hub, also merge the 2" + include comments. Investigation live: one interface row per route (~2,470 / month, 24 readers),
ID_READER = route's reader, 0 invalid JSON; EXT_ROUTE_REF is on GCGT_RE_ROUTE_MASTER (not route / cycle); JSON has no NISS -> MP joins;
readingDate epoch ms UTC. Whole-month detail = 21,794 rows / ~16 s (transfer) -> summary first (1-2 s), meters per reader / itinerary /
search (< 2 s). Merge kept every element id so the moved tabs' code did not change; old page id handled by `SG_PAGE_ALIAS` + the
menu-access alias. Lesson: a page id is referenced in ~12 places (owner map, Overview cards, HX_REFRESH, HX_AUTO_PAGES, hxAutoKey,
menu access, release menus, v2-map, server report names, pending_bills fix_page) - grep the id before moving / merging a page.

### 2026-12-10 - Pending Bills menu, Round 1
RJ: "Create a new menu Pending bills ... group by each billing period ... click the billing period ... explanation why it is still
not billed ... we will build little by little ... use this query ... show first your design and plan". Design canvas (3 screens) ->
option B ("go"). Main page = one grouped scan (period x bill status, GROUPING SETS for right distinct counts), period view = its
bills (service, status + why, newest NOTEMP row, amount, dates, estimates on request). RJ's query timed out (> 120 s) -> equivalent with
a `noticed` CTE (latest noticed period per account). Defaults: January .. last month, 0007/0028/0010 left out, Billing fixes.
Live: Jan-Nov 2026 = 3,641 accounts / 9,767 bills. 15-min server cache shared with the Overview card. Restart needed.

### 2026-12-10 - Release text + README in two sections
RJ: "i want it to have 2 sections, the main cool description and credits of the app, then the updates added for the
revision" (README + GitHub Release text, option 1, "proceed"). One shared About text (`docs/release_about.md`);
`web/release_text.py` composes body = About, `---`, `<!-- sg:whats-new -->`, "What's new in vX.Y.Z"; Publish adds a
"Release text" step that also refreshes README's `sg:about` / `sg:whats-new` blocks before the commit; in-app notes
show only the What's new part (`app_updates._whats_new`); preview in the Publish panel; make_release.ps1 uses the CLI.
Older releases: RJ "i will publish and should update first and 2nd version" -> Publish step "Older releases" rewrites
every release without the marker once (`release_text.upgrade_body`, `app_publish._upgrade_older_releases`). Restart needed.

### 2026-12-10 - Memory moved into the repo
RJ: "find the memory.md" -> not on the PC (no `.claude\projects` on this machine; Claude's own folders can't be
shared with a session anyway) -> "ok go ahead, and do this for all future". Created `docs/memory/MEMORY.md` + this
file, rebuilt from the logs; CLAUDE.md's documentation convention now points here.

### 2026-12-10 - Bill Issuance Validator: Refresh re-scans all 5 cases
RJ: "bill issuance validator is not automatically refreshing the KPI cards when you press refresh, refresh should
refresh all cases". Cause: `HX_REFRESH.billissuance` only clicked the active tab's Scan. Fix (option 1 of 3, RJ: "go"):
`web/static/sg-biss-refresh.js` replaces that entry with a sequential run of all 5 Scan buttons, active tab first,
filters restored, tabs marked auto-loaded, button label "Case n · i/5". Sequential because Case 4 re-runs 1-3.
Verified: file served, hook in place in the running app. Live full run pending sign-in. Follow-up found: Case 2 / 3
scans still don't update the top tab cards (see Lessons).

### 2026-12-10 - Workflow rule
RJ: "make it a habit to follow a workflow, plan, brainstorm, investigate, confirm and implement". Added to CLAUDE.md:
Understand -> Investigate (read-only) -> Brainstorm -> Plan -> Confirm (wait for OK) -> Implement -> Verify ->
Document. Scales with size; big changes -> `/harness`.

### 2026-12-10 - Earlier the same day (from logs)
Smoke check + own-module rule; login throttling / idle timeout / sign-out-everywhere / LAN warning (`web/security.py`);
DIFF DATES batch 20-NISS round trips + progress bar (stub-tested only); digest per-case thresholds; History
applied / verified; rotating app log + diagnostics bundle; share connection setup + "What's new".

### 2026-11-22 to 2026-12-09
See the one-line list in `MEMORY.md` and the matching `ScriptGen\logs\<date>_<topic>.md` files for detail.

### Before 2026-11-22
`docs/DEVELOPMENT_NOTES.md` - the full build log from 2026-09.

## OUC domain knowledge (2026-12-10)
- Folder `docs/ouc_knowledge/` (README + readings / billing / payments / debt / customer_service / glossary). Source: CencoClaw (Minsait AI, project `ouc`) reading the real OUC repo; code-derived, labels from Java constants, not DB-verified.
- Key facts that change how ScriptGen is read: reading `9000STSRED` = pending validation, cleared by `routesFinalizationByIds` (route RUSTA00016 -> 00005); NISS = `GCCOM_SECTOR_SUPPLY.NISS` (not the PK); bill 0008 -> 0012 (INCMSSGD10) -> 0005 (INCMSSGD15); retrying issuance = reset `GCCOM_NOTICE_TMP` to 1000NOTEMP; `5000NOTEMP` is never set by the code (open question); EWA = Bahrain Electricity and Water Authority.
- Lessons: the CencoClaw chat drops answers if the browser pane is minimized; ask one topic per question (a 5-part question never returned); an old chat of the same tool guessed answers when its repo was empty.
- **OUC Atlas menu (2026-12-10)**: pure front end, no API. `sg-ouc-atlas-data.js` / `-data2.js` / `-data3.js` fill `window.OUC_ATLAS` (journey, graph, machines, flows, codes, traps, batches, glossary); `sg-ouc-atlas.js` builds the page lazily into `#atlas-root` on the first click of `.nav-item[data-page="oucatlas"]` (also when `#page-oucatlas` gets `is-active`). One SVG `graph()` renderer serves the entity map and the state machines; `flowView()` is the stepper; `present()` builds a full-screen slide show from the same data. Links back into All About OUC by clicking its nav item and firing `input` on `#ouckb-q`. New menu ids must be in `navx.js` (name, desc, icon, group) and `web/menu_access.py` (`MENU_IDS`, `MENU_LABELS`).
- **All About OUC menu (2026-12-10)**: `web/ouc_knowledge.py` parses `docs/ouc_knowledge/*.md` (cached by mtime) and serves search; "Verify against DB" reads 13 lookup tables (`COD_DEVELOP`/`NAME_TYPE`, schema found via `INFORMATION_SCHEMA`) and shows real descriptions beside each code; "Who sets NOTEMP?" groups `GCCOM_NOTICE_TMP`. Editing the notes updates the menu without a restart. Lookup tables named by CencoClaw but absent from `db_schema_reference.md` (`GCCOM_BILL_STATUS`, `GCGT_RE_ROUTE_STATUS`, ...) may not exist - the page says "not found" rather than failing.

### Round 2026-12-20 - Reports by e-mail + FBC paging
Reports: `web/reports.py`, `web/static/sg-reports.js`, admin routes `/api/reports*`; sources registered in server.py after `alerts.register_digest_counters`. Excel = the page's rows (not charts). FBC detect has `offset`/`limit`; app.js streams pages after the first 1000. Open items: live-test both; Overview cards have no "e-mail" link yet; dashboards without row data (bill issuance 2/4, incorrect billing period, wrong bill 2/4) are not report sources.

### Round 2026-12-20 (b)
Shared table bar `web/static/sg-tabletools.js` (counts + CSV/Excel where missing, Excel via `/api/export/xlsx`, captures the page's own CSV). Dunning has `kind` (termination tab). TNB RCCS created column. Open items: update-script per page (RJ to give fixes); TNB cases 4/5/7 RCCS date rule; live-test everything from 2026-12-20.
Follow-up same day: rule "wherever a TNB RCCS is shown, show its creation date". Cases 4/5 = RCCS linked to the reading (GCCC_RELATION_ENTITY) else latest on the supply's accounts; case 7 = latest on the account; cases 2/6 other-RCCS dates. `app/core/tnb_rccs_lookup.py`. Update scripts on report pages: only when RJ asks, page by page.

### Round 2026-12-20 (c) - All About OUC redesign
`sg-ouc-kb.js` replaces `sg-ouc-knowledge.js` on the page (old file kept, not loaded). Topic pages pull Atlas drawings by `note`. A new note in docs/ouc_knowledge appears automatically (group by file-name prefix in `ouc_knowledge.GROUPS`; add an icon + plain line in `sg-ouc-kb-meta.js`). Open item: RJ to see it live.

- **2026-12-21 UI standard - tab cards + buttons:** tab cards (navx.css) = label / big number (red >0, green 0) / `title` line, auto-fit row. Buttons: `web/static/sg-buttons.css` (loaded last) + `sg-buttons.js` (MutationObserver) - 8px radius, 32/28px, primary = Scan/Detect/Search-go/Generate, Query used = ghost, line icons from the label (refresh spins while disabled, CSV blue, Excel green), emoji dropped, "Export CSV" -> "CSV"; opt out `data-sg-btn="off"`. sg-tabletools Excel sits next to the page CSV. See UI_STANDARD.md section 6.

- **2026-12-21 Known anomalies case 2 WATERNOTBI + Menu v2/v3:** `app/core/known_waternotbi.py`, `/api/known-anomalies/waternotbi/{count,detect,generate}`, `sg-known-waternotbi.js` in `#kna-v2`; case switch + `window.sgKnown` in sg-known-anomalies.js (tab count = sum). Fix: Sanitary ITB 00->01, Water ITB 00->01 only when it is the single Water item of the period, anomaly ESTAN00005. Menu v2/v3 share `v2/v2-map.js` - every new menu/tab goes there (smoke_check `check_menu_v2_map`). dunning.js KIND_TEXT self-reference fixed (page was dead since 12-20).

- **2026-12-21 Bill Issuance case priority:** Case 5 (temp stops 5002/5003/5004NOTEMP) > 1 > 2 > 3 > 4 - every case removes the accounts of the cases before it (detect AND generate/release). Case 5 ids via light `build_case5_account_ids_query` (1.6 s) in server `_biss_case5_sql`; helpers `_biss_split`, `_biss_pf`. New cases must join this chain.

- **2026-12-21 Sanitary subsidy fix script:** Sanitary > Subsidized water, sanitary not subsidized now generates: sanitary GCCOM_BILLING_SERVICE.ID_FARE -> 10000000022 (W-SAN03) + GCCOM_CONTRACTED_SERVICE.COD_EXCTARIFF -> EXCTARIF01 Subsidy (live pairing W-SAN01=EXCTARIF06, W-SAN03=EXCTARIF01, W-SAN02=EXCTARIF00/07). `wrong_bill_subsidy_mismatch.build_fix_script`, POST /api/sanitary-status/subsidy-mismatch/generate.

- **2026-12-21 Known anomalies case 3 ERRTARIFF:** `app/core/known_errtariff.py`, `/api/known-anomalies/errtariff/{count,detect}`, `sg-known-errtariff.js` in `#kna-v3`; billing-class check vs the account's other contracted services (Rate 176 out, live vs ended). Read only.

### 2026-12-28 (12:06) - Dunning: reading of each work order + termination reading type script
- RJ: "for the dunning, can we link the WO with the reading, i want to see the reading type and the value and status, both
  termination and disconnection" + "implement, and do an update script in termination, if the reading is out of cycle change it
  to disconnection."
- Link = real key: GCGT_WO_FIELD_ACTIVITY -> GCGT_WO_FIELD_DEVICE (ID_FIELD_ACTIVITY) -> GCGT_WO_READING_DEVICE (ID_FIELD_DEVICE)
  -> GCGT_RE_READING (ID_READING). Live, 91 days: 4,828 / 4,828 resolved metered WOs have a reading. Written when the WO is resolved.
- `app/core/dunning_readings.py` (second query, joined in Python so a WO is never repeated), `/api/dunning/detect` body
  `readings: true` (page only; Overview cards and e-mail reports skip it). Columns Reading type / value / status / date, 2 filters, CSV.
- Termination: `sg-dunning-readings.js` + `POST /api/dunning/reading-type/generate`: READING_TYPE TIPTL00006 -> TIPTL00010 for the
  ticked rows (else rows shown), re-read live, rollback, both in History. New KPI "Reading Out Of Cycle" (tab only).
- Live 30 days: disconnection 3,082 WOs, 1,671 readings, all Control / Available. Termination 1,377 WOs, 883 readings on 879 WOs;
  631 WOs / 634 readings Out Of Cycle (423 Billed, 81 Terminated Not Billed, 78 Anomalous, 30 Sent to bill, 22 Available).
- The type follows the WO type (all history): FOCSDWME28 always Disconnection; ROCSDEME28 / FOCSDEME28 / FOCSDWME41 always Out Of
  Cycle, so new ones keep coming until the WO configuration changes.
- Seen: WO 26436821 noted 117,088 but the billed reading 1051099246 is 177,089 (possible typo) - for RJ to check.
- 2026-12-28 (12:37) RJ "add them": work orders without a meter (non measured water, FOCSDWNM08 / 28) are now listed and counted (GCGT_ME_DEVICE LEFT JOIN) on both tabs and Overview cards. Live 30 days: 3,082 -> 3,101 and 1,377 -> 1,662.
- Verified live after the 12:42 restart: both tabs with readings, 'Not measured' rows, and the generate route (636 readings, 2 UPDATEs,
  rollback with the same 636 ids). Script not executed on the DB. smoke_check OK.

- **2026-12-28 Known anomaly WATERNOTBI renamed "SANITARY - H2O notbilled" + new rule:** RJ: only cases where Water and Sanitary have the same billing period and billing date, Water billed (STTOBILL07), Sanitary not, with the pending anomaly. Live 258 pending -> 47 listed, 24 accounts. 23 accounts have two Sanitary items for the same date: only the one closest to the billed Water item id is released (Sanitary ITB 00->01 + anomaly ESTAN00005); duplicates: see below. Count and list share `known_waternotbi._core()`; `VARIANT.rule` = 2 makes the page ask for a restart when the server is old. Route names / keys unchanged (`waternotbi`). Follow-up (RJ, 15:19, his query): Water <-> Sanitary link = Sanitary contract BILLTRIGGER_SECSUPPLY -> Water sector supply, Sanitary contract status ESTSC00002 / 03 / 07, same account kept as a guard; live result unchanged (47). Cancelled never counts (RJ "do not consider cancelled ones"): items STTOBILL04, bills ESTFAC0007, contracts ESTSC00005 left out; live still 47. Duplicates (RJ 15:30 "if there exist a billed itb covering the period of the not billed, cancel the ITB and the anomaly"): billed Water INI/END contains the duplicate -> Sanitary ITB + extra covered Water ITB 00 -> 04, anomaly ESTAN00005. Live 23 = 20 covered (14 carry usage above the billed Water, 307.319 in total: tickable, NOT pre-ticked) + 3 not covered by one day (1101507281, 1101507323, 1101532750: listed, no script). Readings are not touched. Which one is kept (RJ 15:31 "if sanitary is both anomalous and having same ending date, cancel the one where the period will be covered by the other one"): longest period kept, same period -> closest to the billed Water id. Final live split: 24 release, 23 cancel (14 with usage above the kept / billed Water, 307.319 in total, NOT pre-ticked), 20 extra Water items cancelled with them, 0 uncovered; the 3 earlier "not covered" accounts now release the 06-09 item (126.895 each) and cancel the 06-10 one, their extra Water item is not covered by the billed Water and stays. `VARIANT.rule` = 4.

- **2026-12-28 Known anomalies card "Water not billed yet" (the other WATERNOTBI):** RJ "2 cards, the 47 and the rest". `app/core/known_waterpending.py`, `/api/known-anomalies/waterpending/{count,detect,generate}`, `sg-known-waterpending.js` in `#kna-v4`, Overview / report key `known_waterpending`. Defined as the exact complement of `known_waternotbi` (47 + 211 = 258). Reason = the anomaly pending on the Water item: OUTRAMOUNT 105, HOLDPREVBI 42, ERRTARIFF 40, OUTMXMAX 22, none 2 (only these get a script: Water + Sanitary ITB 00 -> 01, anomaly ESTAN00005). Finding: 40 of the 42 HOLDPREVBI have the previous Water bill at ESTFAC0012 (in process, not issued), and none of the other 169 does -> get that bill issued first (Bill Issuance Validator).

- **2026-12-28 Private repository:** RJ "i will make scriptgen private, add a config for github token we will add it on the app, so it will still allow download". Settings > Updates > GitHub access (admins; `web/github_access.py`, `sg-github-access.js`, GET/POST/DELETE `/api/updates/github`, POST `/test`): tested with GitHub before saving, never returned to the page. ONE store for app and launcher = `data/github_token.dpapi` in PowerShell ConvertFrom-SecureString format (DPAPI, no entropy: `crypto.dpapi_plain`); the saved file wins over env SCRIPTGEN_GITHUB_TOKEN; launcher re-reads it on every (re)start. Share setup file can carry it (`include_github`). Only the repo OWNER can make a fine-grained token for a personal repo -> RJ makes one read-only (Contents) token and shares it. Order: publish + everyone updates while public, share the file, then switch to private (TEAM_SETUP.md). Don't name files *token* - app_publish refuses them.

- **2026-12-28 Bill Issuance Case 1.5 (previous period held, other service billed next period):** `app/core/bill_issuance_case15.py`, `/api/bill-issuance/case15/{detect,generate}`, `sg-biss-case15.js` in `#biss15-root` (tab `data-biss-sub="case15"`), Overview / digest / report key `billissuance_case15`. Row = account + period P with held cycle bills (ESTFAC0015, or ESTFAC0012 with a 5000 / 5002-5004NOTEMP notice) while another live service has no bill in P and its next bill is in P+1 (example 1103113674: first Water / Sanitary bills 28-Sep..30-Oct carry November, October never completes). Priority now Case 5 > 1 > 1.5 > 2 > 3 > 4 (`_biss_case15_sql`). Script: held notices -> 1000NOTEMP; waiting bills INSERT GCCOM_NOTICE_TMP (id NEXT VALUE FOR OUC_ADMIN.SEC_GCCOM_NOTICETMP1, COD_MODE DISPMO0001, OPTIMIST_LOCK 1, as INCMSSGD10 writes it) then GCCOM_BILL 0015 -> 0012; rollback included. Checks keep a row unticked: a service with no bill in P or later, open items to bill up to P, next bill starting after P, another unissued bill of P. Live: 1,691 periods, 1,038 accounts already in Case 5 / 1 -> 652 rows (649 accounts), 497 ready (83 mixed, 404 all invoicing, 10 all waiting), 155 to check. Facts: 5000NOTEMP is written by `ewaouc.batch.gccom.EwaGccomStatementValidationBatchMain`; no ESTFAC0015 bill has a GCCOM_NOTICE_TMP row. UPDATE 22:48 (RJ "the other remaining service is already waiting for other service on the next billing period or up to +3"): the other service's next bill must be in P+1..P+3 AND still ESTFAC0015 or ESTFAC0008 (Generated - 1103113674's November bills are 0008, so 0015 alone would drop RJ's own example); already invoicing / issued does not count. Live now 653 rows (650 accounts), 509 ready, 144 to check; 626 at +1, 23 at +2, 4 at +3. Filters: later bill status, periods ahead.

- **2026-12-28 WATERNOTBI cards reworked (22:49):** RJ "it is confusing i need to know which ones i can fix with scripts". `app/core/known_waternotbi_page.py` merges both scans: card "SANITARY - H2O notbilled" = ONLY script-fixable, groups release 24 / cancel 9 / both 2 (all ticked, 35) / decide 14 (usage never billed, not ticked); card "Work needed first" = no script, 219, "What to do first" as first column. One scan + cache for both (`_known_wnb_scan`), one generate route (waterpending/generate removed). Version 5 makes an old server ask for a restart. Supersedes the page descriptions of the two WATERNOTBI notes above (rules unchanged).
