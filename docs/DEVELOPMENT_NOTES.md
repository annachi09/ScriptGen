# ScriptGen - development notes

> The full build log, moved out of the README so the GitHub landing page stays readable. Newest work is in `..\logs\*.md` on the developer copy.


A tool that connects to a SQL Server database, lets you edit query results directly in a grid, and
generates a review-ready `UPDATE` script from whatever you changed. It can also snapshot query
results into a local SQLite database, and (optionally) call Google's free-tier Gemini API to
suggest or optimize SQL.

This tool never runs `UPDATE`/`INSERT`/`DELETE` against your source database itself — it only
*generates* the script for someone with write access to review and run. That fits the read-only
account (`ouc_read_only`) this was built around.

## Web + desktop, one codebase (current rework in progress)

ScriptGen is being moved from a Tkinter-only desktop app to a browser-based UI (FastAPI backend +
plain HTML/CSS/JS frontend, styled with a dark sidebar / light content look) that runs two ways
from the exact same code:

- **As a real website** — `uvicorn web.server:app`, reached over the network by you and a few
  teammates, each with their own login.
- **As the desktop app** — `python desktop_launcher.py` (what `ScriptGen.exe` runs once `build.bat`
  is updated to point at it) opens that same UI in a native window via `pywebview` — no browser
  chrome, launches like any other desktop app, but it's the identical frontend and backend.

Only the launch shell differs; the SQL-generation logic (`app/core/*`, unchanged) and the DB access
layer (`app/db/mssql.py`, unchanged) are shared by both. **This is a multi-phase rebuild, not a
one-shot rewrite** — here's where it actually stands:

**Done (Phase 1):** login (see "Web login accounts" below), the **Workspace** page (run a query,
edit the grid, key-column picker with Auto-detect, live SQL Preview, the WHERE-clause
original-value guard, the Format button), the **Script** page (Generate Update/Rollback Script,
Copy, Download .sql), and a **History** page (every script generated here or in the desktop app on
this machine — who/when/table/statement count, full script text on demand, with a "Show
everyone's" toggle so a teammate's generated script is one click away too).

**Done (Phase 2 — the web UI now has everything the desktop app has, except where noted):**
- **Settings** page — the web equivalent of the desktop Config dialog: add/edit/delete/test any
  number of named SQL Server connections and switch which one is active (the Environment switcher,
  folded in here rather than kept as a separate Tools-tab item), plus the Gemini model/API key/
  enabled toggle with its own Test Key button. The one-shared-connection limitation earlier phases
  had is gone — connections work exactly like the desktop app's multi-connection support now.
- **Tools** page — Saved Queries (save/load/delete, separate from the rolling Recent-queries menu),
  Validate Target Schema (query columns + key columns vs. the table's actual `INFORMATION_SCHEMA`
  columns), and the Snapshot Diff Viewer (export the current result to the internal SQLite db,
  then diff any two exported snapshots by key column).
- **AI Assist** page — Suggest / Optimize / Explain on the Workspace query (with an "Apply to
  Workspace query" button when a suggestion returns SQL), and a natural-language → WHERE clause
  builder. The Script page also got an **🤖 AI Review** button — a second opinion on the generated
  script itself, same as desktop.
- **Dashboard** page — modernized KPI cards (rows/columns/numeric/categorical/empty/NULL counts,
  plus **duplicate row count** and an overall **completeness %**), each with a colored top-accent
  bar and icon that follows the metric's meaning (blue=numeric, amber=categorical, red=empty/NULLs,
  purple=duplicates, green=completeness) rather than decorative rank. A **Data Quality** card
  surfaces plain-language observations synthesized from the stats already computed — likely key
  columns (100% unique), constant columns (1 distinct value), high-NULL columns (>30% NULL), and
  numeric columns with statistical outliers — as clickable-nothing, just-informative chips, no
  extra query. The per-column stats table gained **Median**, **Unique %**, and **Outliers**
  (values outside the Tukey IQR fence, Q1-1.5×IQR to Q3+1.5×IQR) columns, a visual completeness bar
  per row instead of a bare Non-null/Null pair, a kind badge (numeric/categorical/empty), and
  click-to-sort column headers (CSV export includes all the new fields too). Histogram, Correlation
  (now also labels the Pearson r as "strong/moderate/weak/negligible positive/negative", not just
  the bare number), a new **Quartiles** box-and-whisker chart (one row per numeric column, drawn
  from the SAME min/P25/median/P75/max/outlier-count stats the table already has — no extra
  request), and Trend History now sit in a responsive 2-column grid instead of one long stack — all
  still drawn with plain `<canvas>`, no charting library.
- A **light/dark theme toggle** (🌗 button above Sign out) for the web UI's content area, persisted
  per-browser — a feature the desktop app already had that didn't exist in Phase 1's web rebuild.
- **Error toasts render as a distinct notification popup, top-left** (`showToast(message, true)` in
  `web/static/app.js`) — different position, size, border-left accent, slide-in animation, longer
  on-screen time, and a ⚠️ prefix from a success toast, which still renders bottom-center as before.
  This applies everywhere `showToast` is called across the app, not just Diff Date Anomaly (where
  the request to change it came from).

**Deliberately deferred, not forgotten:** the desktop Dashboard's **Export Dashboard PDF** button
(bundles every chart into one multi-page PDF via matplotlib) has no web equivalent yet — the web
Dashboard's charts are plain canvas, not matplotlib figures, so reusing that exact code isn't a
small change; CSV export of the stats table covers the same data in the meantime. Excel export of
Workspace results (desktop has CSV *and* Excel; web has CSV only) is the other small gap. **The old
Tkinter desktop app (`app/ui/*`, `main.py`) still has all of this and keeps working exactly as
before** — it isn't being deleted, just superseded now that the web UI has reached near-parity.

166 backend unit/integration tests (see "Running the tests yourself") plus a full
login→run query→edit→Settings→Tools→AI Assist→Dashboard→theme-toggle walkthrough verified
end-to-end in a real headless browser (Playwright), console-error-free.

### Running the web version

```
pip install -r requirements.txt
uvicorn web.server:app --host 0.0.0.0 --port 8420
```

**Or, more simply**: `python run_web.py` does the same thing but on a fixed port (8420) and
automatically opens it in your default browser once the server is up - no separate `uvicorn`
command to remember, no manually typing the URL. Package it as a standalone `ScriptGen-Web.exe`
with `build_web.bat` (see that file's header for how it differs from `build.bat` and
`build_web_desktop.bat`, the other two packaging options for the Tkinter app and the
pywebview-native-window wrapper respectively).

**RJ, 2026-09-14: "i want to share my local to my teammate ... we are on the same network."**
`run_web.py` binds `0.0.0.0` (every network interface), not just `127.0.0.1`, so it's reachable
from other machines on the same LAN out of the box - it auto-detects this machine's own LAN IP and
prints a second URL (`A teammate on the same network can also reach it at: http://<your-lan-ip>:8420/`)
right alongside the `127.0.0.1` one it opens for you. See "Sharing on your local network" below for
the one Windows Firewall step this usually needs the first time.

**Restarting doesn't always restart.** `run_web.py` binds that FIXED port on purpose (so a
bookmark/shortcut keeps working across restarts) — but if port 8420 is already held by an earlier
ScriptGen process you forgot was still running (an old console window, a background process), a
new launch silently just opens a browser tab to that OLD process instead of starting a fresh one.
Every code change will look like it "didn't take" in that case, no matter how many times you
re-launch. To tell the two apart, both the **login screen** and the **sidebar** show a small
"Server started ..." line (from the unauthenticated `GET /api/server-info`) — if that timestamp
doesn't move after you restart, an old process is still running: close every ScriptGen/Python
console window (check the taskbar for ones you forgot about), or find and stop whatever is on the
port with `netstat -ano | findstr 8420` then `taskkill /PID <pid> /F`, and launch again.

First launch with no `data/web_users.json` yet creates one `admin` account with a random generated
password, printed to the console and written once to `data/web_admin_first_run.txt` (deleted
automatically after the first successful login — copy the password out before then). Add real
teammate accounts from a terminal on the machine running the server:

```
python -m web.manage_users add <username>          # prompts for a password and a role
python -m web.manage_users set-password <username>
python -m web.manage_users role <username> <admin|editor|viewer>
python -m web.manage_users deactivate <username>
python -m web.manage_users activate <username>
python -m web.manage_users remove <username>
python -m web.manage_users list
```

**Or from the browser**: any admin account can manage users from **Settings > Users** — add, change
role, deactivate/reactivate, reset password, or delete, without touching a terminal. Every account
has a role (least-privilege, enforced server-side on every request, not just hidden in the UI):

- **Viewer** — run queries, browse results/Dashboard/history, AI Explain. Can't generate or save
  any script, can't export snapshots.
- **Editor** (the default for new accounts) — everything Viewer can, plus generate Update/Rollback/
  Date-Anomaly-correction scripts, export snapshots, and the rest of AI Assist. Can't touch
  connections, AI settings, or other users' accounts.
- **Admin** — everything, plus manage DB connections, the AI (Gemini) key/model, and other users.

**Settings > Menu Access (admin only)** — a checkbox grid (page × role) controlling which sidebar
pages each role's nav shows at all, separate from the permission matrix above. Nothing changes until
an admin opens this panel and saves: with no saved config, every role sees every page, same as
before this existed. **This hides a nav button, it does not gate anything new** — every route behind
a hidden page still enforces the exact same `require_editor`/`require_admin` check it always did, so
hiding, say, Batch from Viewer is purely decluttering their sidebar, not a way to actually restrict
what Viewer could do if they hit that page's API directly (they already couldn't generate a script
there — see the role matrix above). Admin's own **Settings** checkbox is permanently locked checked
— there'd be no way back into this panel for anyone if an admin could hide it from admin. A change
takes effect for each affected user on their next login or page refresh, not live mid-session.
Backed by `web/menu_access.py` / `GET`+`PUT /api/config/menu-access`, stored in its own
`data/web_menu_access.json` (separate file from `web_users.json`, no CLI equivalent yet — browser
only).

A new account an admin creates starts with a temporary password and `must_change_password` set -
the person is walked through setting their own real password on first login rather than the admin
permanently knowing it. Deactivating (not deleting) is the normal way to revoke someone's access -
their username stays attached to whatever they generated in Script History; a real delete is still
available separately for cleaning up a genuine mistake. You can't deactivate, delete, or demote
yourself, and you can't deactivate, delete, or demote the last remaining active admin - see
`web/auth.py`'s module docstring for the full reasoning.

**Read this before putting it on a network reachable by others:** `--host 0.0.0.0` above makes it
reachable from other machines, but by default this serves plain **HTTP**, not HTTPS — login
passwords and the session cookie would cross the network unencrypted. Fine for `127.0.0.1`
(yourself only) or a fully trusted, already-encrypted network path (e.g. everyone's already on a
VPN); for anything else, put it behind a reverse proxy with a real TLS certificate (nginx/Caddy) or
tunnel it through the same kind of locked-down VPN the DB tunnel already uses, before handing the
URL to teammates. Also note that SQL Server connections (Settings page) are **server-side and
shared** — same `data/config.json` mechanism as the desktop app, same file on disk — so switching
the active connection in Settings changes it for everyone using this server, not just you; a web
login here only gates access to the *tool*, it does not carry its own per-person DB credentials.
See `web/auth.py`'s docstring for why that's a deliberate, different trust model from the desktop
app's one-person-one-machine one.

#### Sharing on your local network (2026-09-14)

`python run_web.py` already binds every network interface (`0.0.0.0`), so a teammate on the same
LAN can open the URL it prints (e.g. `http://192.168.1.42:8420/`) in their own browser - no config
change needed. Two things to check the first time:

1. **Windows Firewall.** The first time the server actually gets a connection attempt from another
   machine, Windows may show "Windows Defender Firewall has blocked some features of this app" -
   click **Allow access** (at least for **Private** networks; only tick Public if you know this
   network is trusted). If that prompt never appeared, or you dismissed it as Block, add the rule
   yourself from an **Administrator** PowerShell:
   ```
   New-NetFirewallRule -DisplayName "ScriptGen Web" -Direction Inbound -LocalPort 8420 -Protocol TCP -Action Allow
   ```
2. **A login for your teammate.** They authenticate with their own ScriptGen account, not yours -
   add one from **Settings > Users** (or `python -m web.manage_users add <username>` on this
   machine) rather than sharing your own credentials. They never see the SQL Server connection
   password either way - every query runs server-side on your machine, exactly as the "server-side
   and shared" note above describes; their login only gates the *tool*, and the active DB connection
   is still one shared setting for everyone on this server.

This is still plain HTTP on a LAN, not the internet - fine for a trusted office/home network per the
caveat above, but don't port-forward this through your router to the public internet without putting
TLS in front of it first.

### Running the desktop version

```
pip install -r requirements.txt
python desktop_launcher.py
```

Opens the same UI in a native window (via `pywebview`, using the OS's built-in WebView2/Edge
runtime on Windows — nothing extra to install). **This needs to be verified on an actual Windows
machine** — same caveat this README has always had for the `.exe` build itself and for testing the
live DB tunnel: the sandbox this was built in has no Windows GUI to test a native webview window
against. If `pywebview`'s window doesn't open cleanly, running `uvicorn web.server:app` and opening
`http://127.0.0.1:<port>/` in a normal browser exercises the identical UI/backend as a fallback
while that gets sorted out.

## What's in this v1 (the Tkinter desktop app, `main.py`)

- Connect to SQL Server (tested against `localhost:1433` via your local tunnel), with support for
  **multiple named connections** (e.g. a local tunnel plus a staging/prod-readonly entry) that you
  can add, delete, and switch between from Settings or the Tools tab's Environment switcher.
- Run a SQL query, see results in an editable grid, with **SQL keyword/string/number/comment
  syntax highlighting** in the query editor as you type.
- Edit any cell, then generate an `UPDATE` script for just the rows/columns you changed, with a
  `BEGIN TRANSACTION` / commented `COMMIT`/`ROLLBACK` wrapper. Every statement also stamps three
  **audit columns**: a mandatory Jira/ticket number you enter (`update_program`), `update_date`
  (`GETDATE()`, computed when the script actually runs, not when it was generated), and
  `update_user` (`'RMA'`) — see "Generated script format" below.
- **Pick exactly which column(s) go in the `WHERE` clause** with a stack of toggle chips, in a
  resizable left-sidebar panel, built from the query's actual columns — no typing column names by
  hand. Primary key auto-detection (via `INFORMATION_SCHEMA`) pre-selects the right chip(s) when
  it can find one; a clear warning shows if nothing is selected (full-row match).
- **Edited cells are highlighted right in the grid** as you type — the specific field you changed
  gets an amber tint, and that row's number gets a blue tint, so you can see at a glance exactly
  what will end up in the generated script before you even open the Script tab. The generated
  script itself notes which column(s) changed on each `UPDATE`, e.g.
  `-- Row 3: changed column(s): amount, status`.
- **A live "🔗 SQL Preview" column sits right next to the results grid**, row-synced with it: the
  moment a row has an edit, that row's own `UPDATE` statement appears right beside it — no need to
  click Generate Update Script first just to see what a change will produce. It updates live as you
  edit, pick key column(s), or change Target schema/table/Jira #. This is a live preview, not the
  reviewable output — Generate Update Script (Script tab) is still the actual thing you copy/save
  to hand off, with the full transaction wrapper and per-column `-- was:` comments this preview
  skips for space.
- **Cancel** button next to Run Query for a long-running query — the app can't truly abort a query
  mid-flight, but Cancel invalidates it so a slow query's result can never land on top of a newer
  one you've since run.
- A **🛠 Tools** sidebar tab with six standalone tools: **Saved Queries** (named, kept until you
  delete them), **Validate Target Schema** (catches a typo'd column/table before the generated
  script does), **Rollback Script** (the exact reverse of the last Update Script), **Snapshot Diff
  Viewer** (added/removed/changed rows between two exported snapshots), **Script History** (every
  Update/Rollback script generated on this machine — desktop or web — with who/when/table/statement
  count and the full text on demand; see below), and the **Environment** switcher mentioned above.
  See "The Tools tab" below.
- A **🩹 DIFF DATES Anomaly** page (desktop tab and web page — same underlying logic in
  `app/core/date_anomaly.py`) for the "Diff Date System" correction workflow. The web page is split
  into a small top-of-page sub-nav — **Single NISS** (Detect/Resolve/Generate, items 1-3 below),
  **Batch**, **Detect All**, and **History** — rather than one long scroll of every function stacked
  on top of each other; each tab shows one function's cards at a time (desktop keeps its own
  existing single-scroll layout, unchanged).
  1. **Detect** — enter a NISS + **billing period floor** (only readings with
     `ID_BILLING_PERIOD` greater than this number are considered, in both the anomaly search and
     the "correct date" lookup below; leave it at `0` to consider every billing period for that
     NISS). Finds every reading stuck at `READ_STATUS = 6000STSRED` and the one correctly-billed
     (`7000STSRED`) reading above that floor to source the fix date from. Detect also runs a
     best-effort **account/offered-service/contract-status lookup** for the NISS
     (`date_anomaly.build_niss_account_query` — `GCCOM_SECTOR_SUPPLY` → `GCCOM_CONTRACTED_SERVICE`
     → `GCCOM_PAYMENT_FORM`, `TOP 1`), shown in the summary line and never blocking Detect if it
     can't resolve (e.g. no matching contracted-service row). Also records this NISS to
     **Analysis History** (see below) and shows a plain-language **case explanation** — what's
     wrong and, once known, what's being fixed. A separate **🤖 Analyze with AI** button (enabled
     once Detect has run) is an optional Gemini second opinion on top of that deterministic
     explanation — pulls the NISS/threshold/anomaly/resolve state straight from the server-side
     session, no re-entry needed (`POST /api/date-anomaly/explain-ai`). Its context now includes
     the account/offered-service/contract-status found above, plus a per-reading list (billing
     period, reading date, reading type — capped at 25 rows) instead of only aggregate counts, so
     the AI's response is grounded in this specific case rather than reading like a generic
     template. Detect also counts the **distinct `ID_BILLING_PERIOD` values** among this NISS's
     anomalous readings (`billing_period_count`); when that count is **more than 1**, the whole
     results table is highlighted orange (row background + a left accent bar) — a NISS whose
     anomalous readings span more than one billing period is worth a second look before
     correcting. The same highlighting and count apply to Detect All's and Batch's results tables
     too, computed the same way for each.
  2. **Resolve Bill Links** — maps each anomalous reading to its `GCCOM_ITEMS_TO_BILL` /
     `GCCOM_ITEMS_TO_BILL_XML` rows. A single reading can legitimately map to **more than one**
     item-to-bill row (e.g. separate energy/demand billing items generated off the same reading) —
     every item-to-bill id found is corrected, not just the first one seen for a reading.
  3. **Generate Correction Script** — produces a reviewable six-part script:
     1. `GCGT_RE_READING.READING_PREV_DATE` (always, per anomalous reading)
     2. `GCCOM_ITEMS_TO_BILL.INI_DATE` (note: no "T" — `INIT_DATE` doesn't exist on that table)
     3. `GCCOM_ITEMS_TO_BILL.STATUS`: advances any item-to-bill row still at `STTOBILL00` to
        `STTOBILL01` — its own statement, separate from the INI_DATE update, so INI_DATE always
        gets fixed unconditionally while the status transition only fires when the row is
        confirmed still pending (protects against reverting an item that's already moved further
        along in its billing lifecycle)
     4. the `initDate`/`readingFromDate` nodes inside `XML_TO_BILL`
     5. cancelling any OPEN `OUC_ADMIN.GCCOM_ANOMALOUS` record for an item-to-bill this correction
        touches, by setting `ANOMALOUS_STATUS = ESTAN00005` (cancelled) — filtered from
        `ANOMALOUS_STATUS IN (ESTAN00009, ESTAN00001)`. **Note:** `GCCOM_ANOMALOUS`'s status
        column is `ANOMALOUS_STATUS`, not `STATUS` — `STATUS` only exists on
        `GCCOM_ITEMS_TO_BILL`; confirmed against the real schema after a live "Invalid column
        name" error.
     6. **non-cycle reading cleanup** — for any anomalous reading whose `READING_TYPE` is the
        non-cycle `TIPTL00011` type (analyst-supplied rule, same "not TIPTL00003/TIPTL00005"
        non-cycle framing the Detect All `ALL_CYCLE` column already uses, narrowed to specifically
        `TIPTL00011`): a single `DELETE FROM OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL WHERE ID_READING
        IN (...)` plus a single `UPDATE GCGT_RE_READING SET READ_STATUS = '1000STSRED',
        IND_USAGE_TO_CAL = 0 WHERE ID_READING IN (...)`, covering every matching id in one
        DELETE/UPDATE pair (not one statement per id, unlike Parts 1-5) so the normal billing
        cycle can reprocess those readings from scratch. This is the one place in the whole app
        that emits a `DELETE` — every other correction here is a status-flip `UPDATE`, by design
        (see `app/core/date_anomaly.py`'s module docstring). Applies uniformly across Single NISS,
        Batch, and Detect All's Generate-for-Selected (which delegates to Batch) — see
        `date_anomaly.READING_TYPE_ORPHAN_USAGE` for the constant and full rationale.

     A part with nothing to do (e.g. no item still at `STTOBILL00`, or no `TIPTL00011` readings)
     simply contributes no
     statement — that's the normal case, not a warning. A **Clean script** checkbox strips every
     comment line (header, per-statement labels, the case explanation, footer reminders), leaving
     just the bare `UPDATE`/`DELETE` statements — same statement content either way, just
     without the annotations. There is deliberately no `BEGIN TRANSACTION` / `COMMIT`/`ROLLBACK`
     wrapper on this script (removed per explicit analyst request) — each statement runs and
     commits on its own, autocommit-style; wrap it yourself if you want transactional
     all-or-nothing behavior. Everything is logged to Script History like any other generated
     script (using whatever clean/non-clean text was actually generated).

     A **"Lowest billing period only (if multiple)"** checkbox sits next to Clean script on this
     card (and its Batch-tab / Detect-All-Generate-Cleanup-Script equivalents — see items 4 and 6
     below; all three ultimately drive the same `date_anomaly.lowest_billing_period_rows()`
     helper). When checked and a NISS's anomalous readings do span more than one
     `ID_BILLING_PERIOD`, the script is narrowed to correct only the reading(s) from the
     **earliest** of those billing periods — readings from later periods are left untouched
     entirely (no statement for them at all, not even a skipped/no-op one). `billing_period_count`
     in the response/summary still always reports the **full**, unfiltered count (so you can still
     see "this NISS actually had 3 periods" even though the script only touched 1) — filtering
     happens one level up, before the id lists ever reach `build_correction_script()`, which
     otherwise only sees flat reading ids and can't itself tell which period a given id came from.
     When checked but the NISS turns out to have only one billing period, the option is a no-op
     (nothing to narrow) and no note about it appears in the script. When it does narrow something,
     the header gains an explicit `-- SCOPED TO LOWEST BILLING PERIOD ONLY` comment naming how many
     of the total anomalous readings were included, so the narrowing is never silent even under
     Clean script's normal comment-stripping (Clean script still strips it like every other header
     line — the note is for the reviewable, non-clean version).
  4. **Batch / Multi-NISS Processing** (web only) — paste in a list of NISS (one per line or
     comma-separated) plus a shared billing-period floor, Jira/program #, and the same **Clean
     script** option, and it runs Detect → Resolve → Generate for every one of them **in the
     background**: `POST /api/date-anomaly/batch/start` returns a job id almost immediately (see
     `web/batch_jobs.py`), and the page polls `GET /api/date-anomaly/batch/{job_id}` every ~1.5s
     for progress instead of blocking on one long request — safe for a NISS list large enough to
     take minutes against a real tunnel-hopped DB. Each NISS succeeds or fails independently (no
     anomalies found, no correctly-billed reading to source the date from, or a connection error
     don't stop the rest of the batch); the per-NISS status table includes a **Non-cycle reset**
     column for Part 6's count and a **Billing periods** column (`billing_period_count`) — a row
     is highlighted orange, same as Single NISS, when that NISS's anomalous readings span more
     than one billing period. The same **"Lowest billing period only"** checkbox from Single NISS
     is available here too (`lowest_billing_period_only` on `POST /api/date-anomaly/batch/start`,
     threaded through `BatchJob`/`_process_one_niss` in `web/batch_jobs.py`) — applies
     independently per NISS in the run, so a batch can correctly narrow one multi-period NISS while
     leaving a single-period NISS in the same run untouched; the per-NISS status table marks a
     scoped row with a small 🔽 note next to its status when that NISS both had more than one
     billing period and was actually narrowed. The result is a per-NISS status table plus one combined,
     downloadable `.sql` file where each NISS keeps its own self-contained script (no
     `BEGIN TRANSACTION` / `COMMIT`/`ROLLBACK` wrapper — statements run and commit on their own,
     autocommit-style), so any one NISS can still be reviewed and run independently of the
     others (the clean option, when checked, strips the WHOLE combined document — including the
     per-NISS summary lines — not just each embedded script). **Copy/Download the combined script
     from two places**: the usual card-header pair (same spot as every other script-output card in
     this app) and a second identical pair right above the script itself — added because the header
     pair sits above the NISS list/results table, easy to lose track of on a long run; both stay
     **disabled with a "Run a batch first" tooltip** until a job actually has a script to hand back,
     rather than looking clickable with nothing behind them. The job keeps running even if you
     navigate away or close the tab — reopen the page and pick it from the **Recent runs** dropdown
     (`GET /api/date-anomaly/batch/jobs`, scoped to your own runs) to reattach, or **Cancel** an
     in-flight run (`POST /api/date-anomaly/batch/{job_id}/cancel` — stops before the next NISS,
     doesn't interrupt one already in flight). Requires the editor role or higher (same gate as the
     single-NISS Generate step); a job is visible only to whoever started it, or an admin. Jobs are
     in-memory only — a server restart loses any job history, same trade-off as the rest of this
     app's per-session state (see `web/session_store.py`). A **🤖 Analyze with AI** button next to
     Copy/Download (enabled once a job has at least one result) asks Gemini to summarize the run as
     a whole — how many NISS succeeded/failed and any pattern across the failures — since batch has
     no per-row selection the way Detect All does (`POST /api/date-anomaly/batch/{job_id}/explain-ai`).
  5. **Analysis History** — every NISS run through Detect (single-NISS or batch) is recorded to a
     local SQLite table (`app/db/date_anomaly_history.py`, same db file as Script History and
     snapshots), including ones that never made it to Generate (Detect found nothing, or the
     analyst stopped to review after Resolve). One row per analysis pass — recorded at Detect with
     whatever's known then, refined in place as Resolve/Generate add more (batch instead records
     once with everything already known, since it runs the whole pipeline in one uninterrupted
     pass). `GET /api/date-anomaly/history` (`mine_only=true` by default, same convention as
     `/api/history`) lists them; the web page's card 5 and the desktop tab's card 4 both show a
     refreshable table you can click/double-click into for the full case explanation.
  6. **Detect All Pending Anomalies** (web only, its own sub-nav tab) — a system-wide scan,
     independent of any one NISS: **Detect All** runs a lookup over every `OUC_ADMIN.GCCOM_ANOMALOUS`
     row whose `ID_PRINCIPAL_ANOMALY` is a "Diff Date System" type (`202` or `201`) and whose
     `ANOMALOUS_STATUS` is still open (`ESTAN00009`/`ESTAN00001`), ordered by `DETECTION_DATE`.
     Before the scan runs, the `ID_PRINCIPAL_ANOMALY` column name itself is checked against
     `INFORMATION_SCHEMA` — if it doesn't actually exist on `GCCOM_ANOMALOUS` you get a clear
     "column not found" error instead of a raw DB exception. The scan is also capped at the first
     1,000 open anomalies (`TOP` in the query — this is the one Date Anomaly query with no NISS to
     naturally scope it down); if the result hits that cap the summary line says so, since the list
     may not be complete.

     The results table shows **descriptions, not raw codes**: the anomaly type is looked up against
     `GCCOM_BILL_ANOMALY_COMPANY.DESCRIPTION` (plus its own short code, `ANOMALY_COD`, shown
     alongside it) and the anomaly status against `GCCOM_ANOMALOUS_STATUS.NAME_TYPE` — both keyed by
     the codes on `GCCOM_ANOMALOUS` (`ID_BILL_ANOM_COMP`/`COD_DEVELOP` respectively) and both LEFT
     JOINed, so a code with no matching lookup row still shows the raw code instead of a blank cell.
     Each row is also enriched with **Account** (`GCCOM_PAYMENT_FORM.REFERENCE`), **Supply/NISS**
     (`GCCOM_SECTOR_SUPPLY.NISS`), **Offered service** (`GCCOM_CONTRACTED_SERVICE.ID_OFFERED_SERVICE`)
     and **Contract status** (`GCCOM_CONTRACTED_SERVICE.STATUS`), via the join chain
     `GCCOM_BILLING_SERVICE → GCCOM_CONTRACTED_SERVICE → GCCOM_PAYMENT_FORM` /
     `GCCOM_SECTOR_SUPPLY`, matched on `GCCOM_BILLING_SERVICE.ID_BILLING_SERVICE = GCCOM_ANOMALOUS.
     ID_BILLING_SERVICE` (its own column — **not** the same as `ID_ITEM_TO_BILL`) — again LEFT
     JOINed, so a row whose billing-service chain doesn't resolve still surfaces with blank
     enrichment cells rather than disappearing from the list. An **All cycle?** column reports
     whether every reading linked to the item (via `GCCOM_READINGS_ITEMSTOBILL`) is a "cycle"
     reading type (`TIPTL00003`/`TIPTL00005`) — a correlated `EXISTS` check against
     `GCGT_RE_READING`, per the analyst's own supplied query. **Unverified against the live schema
     like the rest of this enrichment**: `GCCOM_ANOMALOUS` has no `ID_READING` of its own, so this
     reuses the same reading↔item-to-bill bridge table the rest of this module already relies on —
     see `date_anomaly.CYCLE_READING_TYPES`'s comment if a row's All Cycle value looks wrong. A
     **Billing periods** column reports the count of distinct `ID_BILLING_PERIOD` values among the
     item's linked readings (same `GCCOM_READINGS_ITEMSTOBILL`/`GCGT_RE_READING` join, a correlated
     `COUNT(DISTINCT ...)` instead of `EXISTS`) — a row with more than 1 is highlighted orange, same
     convention as Single NISS and Batch.

     **A mini dashboard sits above the results table**, reacting live to whatever's currently
     filtered/visible (not the raw unfiltered scan): a KPI row (rows shown, how many need a status
     advance, distinct offered services, distinct accounts) plus two small bar charts — **by
     offered service** and **by anomaly type** (top 8 each, the rest folded into an "Other" bar) —
     reusing the same canvas bar-chart helper as the Dashboard page's histogram, so this doesn't
     introduce a second charting library. Unlike that single-hue histogram, these two breakdown
     charts use **one color per category** (a fixed palette, with a light/dark-theme variant, and
     "Other"/"(none)" always rendered in neutral gray) plus a **legend** under each chart, since here
     color is standing in for a real distinct category rather than a continuous distribution —
     hovering a bar shows a tooltip with its exact count, and **clicking a bar (or its legend entry)
     filters the table to that value** and scrolls it into view; clicking "Other" or "(none)" instead
     shows a toast pointing at the dropdown filter, since those bars fold together multiple values
     with nothing single to filter to.

     A **filter row** above it narrows the table (and therefore the dashboard) by a free-text
     **Search** box (matches account, supply/NISS, or item-to-bill ID, live as you type), **offered
     service**, **anomaly type**, **needs status advance** (yes/no/all), **all cycle** (yes/no/
     all — a row whose ALL_CYCLE came back unknown/null matches neither "Yes only" nor "No only",
     same as an unresolved lookup value elsewhere on this page), and **multi billing period**
     (yes/no/all — "Multiple periods only" keeps rows with `billing_period_count > 1`, "Single
     period only" keeps rows with a count of `0`/`1`; a null/unknown count, like an unresolved All
     Cycle value, matches neither of the two narrowed options, only "all") — the last one is a
     quick way to isolate exactly the rows the orange highlighting is calling out, e.g. before
     checking them and using the **Lowest billing period only** option below when generating. A
     selection made before
     filtering stays selected even if a filter then hides that row (matching how most filter+select
     UIs behave) — **Select all** only ever affects the rows currently visible. The **"Needs status
     advance" KPI card is itself clickable** as a shortcut for that same filter — click it to jump
     straight to the "yes only" view (it highlights while active), click again to clear it. Filters
     and the dashboard are populated from the full scan result client-side (no extra server
     round-trip), so switching filters is instant. An **⬇ Export CSV** button next to Detect All
     downloads whatever's currently visible (i.e. respecting the active filters/search) as a CSV,
     mirroring the Dashboard page's own CSV export — built entirely client-side (`Blob`, temp
     `<a download>`), no server round-trip. A sibling **⬇ Export Excel** button downloads the same
     visible rows as a real `.xlsx` workbook instead: a browser can't write that binary format on
     its own, so this one round-trips through `POST /api/date-anomaly/detect-all/export-xlsx`,
     which builds the workbook server-side with `openpyxl` (already a project dependency —
     `requirements.txt` had it earmarked for exactly this: "`.xlsx` export for the results grid /
     Dashboard stats table") — bold header row, sized columns, one frozen header row, same 11
     columns as the CSV in the same order. Deliberately **not** a client-side JS Excel library:
     this app doesn't load any external CDN scripts (the breakdown charts above reuse the app's
     own canvas helper for the same reason), so adding one just for this one button would be a new
     dependency for a feature `openpyxl` already covers server-side. `require_login` only (same
     as every other read-only export on this page) — the endpoint takes the exact rows the caller
     already has on screen (whatever Detect All's own filters left visible) rather than
     re-deriving Detect All's filter logic a second time on the server.

     Results land in a checkbox table — select individually, or **select all** (visible rows only)
     — then, in the **Generate Cleanup Script** card below, **Generate Script for Selected** runs
     the **full original correction** (same as Single NISS/Batch: `READING_PREV_DATE`, `INI_DATE`,
     `XML_TO_BILL`, the `GCCOM_ITEMS_TO_BILL.STATUS` transition, cancelling the matching open
     `GCCOM_ANOMALOUS` record(s), and Part 6's non-cycle `TIPTL00011` reading cleanup) for each
     selected row's own **Supply/NISS** (already known from
     the billing-service enrichment above — no separate lookup needed). Concretely, it collects the
     distinct NISS values across the checked rows, switches you to the **Batch** tab, fills in its
     NISS list/Jira-program #/Clean-script/**Lowest-billing-period-only** toggles from what you
     just set on Detect All, and starts a normal background batch run there — so results, polling,
     and the combined script all show up exactly where a manual Batch run's would. Rows with no known Supply/NISS (a billing-service
     chain that didn't resolve) are skipped with a toast saying how many were left out, since the
     full correction can't run without a NISS to key off of. Requires the editor role or higher
     (same gate the Batch tab itself enforces).

     A narrower "just the bookkeeping" script generator (`GCCOM_ITEMS_TO_BILL.STATUS` +
     `GCCOM_ANOMALOUS` cancel only — no `READING_PREV_DATE`/`INI_DATE`/`XML_TO_BILL`) still exists
     server-side (`POST /api/date-anomaly/detect-all/generate`, `date_anomaly.build_cleanup_script`)
     but the Generate button above no longer calls it, per explicit request to make Detect All fix
     everything rather than just the anomaly bookkeeping — it's available for a future round to wire
     back in as an explicit "quick cleanup only" option if that's ever wanted again.

     A **🤖 Explain Selected** button sits next to Generate, enabled only when **exactly one** row
     is checked — it sends that row's account/supply/service/status/anomaly context to AI Assist
     (Gemini) and shows a plain-English second opinion on what the finding likely means and whether
     the bulk-cleanup action looks appropriate for it, flagging anything unusual before you include
     it in a run. Requires the Gemini key to be configured (Settings → AI Assist), same as the
     Suggest/Optimize/Explain/Review AI actions elsewhere in the app; it only reads/explains, it
     never mutates anything, so any logged-in role can use it.

     **Schema history**: `ID_PRINCIPAL_ANOMALY` (originally supplied as the typo "id_principal_
     anomlay") and its type-id values were corrected once already — the type ids were first guessed
     as `10000000026`/`201` from an early example query, then corrected by the analyst to the real
     values `202`/`201`. The billing-service enrichment join was also corrected: it was first
     guessed as joining on `ID_ITEM_TO_BILL`, but `GCCOM_ANOMALOUS` has its own separate
     `ID_BILLING_SERVICE` column, which is the real join key. `GCCOM_ANOMALOUS_STATUS`'s
     description column was first guessed as `DESCRIPTION`; the real column is `NAME_TYPE`.
     `GCCOM_BILL_ANOMALY_COMPANY.DESCRIPTION`/`ANOMALY_COD` and every other column in the
     enrichment chain were confirmed correct on the first pass. All of the above came from the
     analyst pasting back a corrected, working query after hitting a real error — the same pattern
     this project has hit before (`INIT_DATE`→`INI_DATE`, `STATUS`→`ANOMALOUS_STATUS`): treat any
     not-yet-exercised column name in this area as still worth a second look if something looks off.

  See `app/core/date_anomaly.py` for the query/XML-patch logic and its documented assumptions
  (notably that `GCCOM_ITEMS_TO_BILL_XML.ID_XML` matches `GCCOM_ITEMS_TO_BILL.ID_ITEM_TO_BILL` —
  unverified against a live schema, flagged clearly if it's wrong when run for real).
- A **🗂️ Hierarchy Analysis** page (web only, own nav item — logic in `app/core/hierarchy_
  analysis.py`) — **draft, pending the analyst's own try-it-out pass**. A metering "hierarchy" is a
  group of `GCGT_RE_MEASUREMENT_POINT` rows that share one parent (a child's `ID_MAIN_MP` points at
  the parent's `ID_MEASURING_POINT`); within a hierarchy, one measuring point is the "primary" — the
  point whose own reading is what actually gets taken, then distributed (`PERC_DIST`) across the
  rest of the hierarchy. This page answers "which primaries, across the **whole database**, still
  have a not-yet-billed reading" — the same system-wide-scan shape as Detect All, applied to
  hierarchy readings instead of Diff Date anomalies.
  0. **Overview dashboard** — a small "Overview" card sits above the main table (hidden until a scan
     has run), recomputed from whatever's currently visible/filtered rather than the full unfiltered
     scan: pending primaries shown, total secondaries, average secondaries per primary, and distinct
     billing periods in view, plus a second strip breaking that same visible set down by
     `CALC_MODULE_TYPE` (a row with no resolved type is grouped under "Unclassified" rather than
     dropped, so the strip's counts still sum to the total). Same "recompute from the visible set"
     convention `hierRenderKpiRow` already used for the table's own KPI row — this is a second,
     purely additive summary, not a replacement for it.
  1. **🔍 Detect Pending Primaries** — `POST /api/hierarchy-analysis/detect` runs
     `hierarchy_analysis.build_pending_primaries_query()`: every primary (`MP_TYPE IN
     ('TIPEQM0003','TIPEQM0005')` — Principal / Principal acoplado, per `GCGT_RE_MP_TYPE`; `STATUS
     IN ('1000STAMPO','2000STAMPO')` — Active / Disconnected only, per `GCGT_RE_MEASURE_POINT_
     STATUS`) with at least one reading, for a billing period **after `MIN_BILLING_PERIOD`
     (`10000000193`)**, in a not-yet-billed status (`READ_STATUS IN
     ('1000STSRED','5000STSRED','6000STSRED')` — Available/Anomalous/Sent to Bill) for a Cycle or
     Distribution reading (`READING_TYPE IN ('TIPTL00003','TIPTL00017')`) — narrowed via
     `ROW_NUMBER() OVER (PARTITION BY ID_MEASURING_POINT ORDER BY ID_BILLING_PERIOD ASC)` to just
     the **earliest** (of the periods left after the floor) pending billing period per primary, same
     "oldest first" framing as DIFF DATES Anomaly's own lowest-billing-period option. The floor is
     applied inside the reading `JOIN`'s `ON` condition (alongside the status/type filters), not the
     outer `WHERE`, so it can change WHICH reading counts as a primary's earliest pending one, not
     just hide rows after the fact. Each row also carries `SECONDARY_COUNT` — a correlated
     `(SELECT COUNT(*) FROM GCGT_RE_MEASUREMENT_POINT c WHERE c.ID_MAIN_MP = mp.ID_MEASURING_POINT)`
     — how many child measuring points report to that primary (any type/status, not otherwise
     filtered) — and `CALC_MODULE_TYPE`, a `LEFT JOIN` to `GCCOM_CALCULATION_MODULE` on the primary's
     own `ID_CALCULATION_MODULE`, giving that raw code a human label (live-confirmed: `1130` =
     "Hierarchy - Difference billed to the main supply", `1150` = "Hierarchy - Percentage of
     association between Primary and Secondary"). Also carries **`SECONDARIES_NOT_SENT_COUNT`**
     (task, 2026-09-11, confirmed via AskUserQuestion + a follow-up correction) — another correlated
     subquery: of this primary's secondaries, how many still count as "not sent to bill yet"? A
     secondary counts if EITHER it has a Cycle/Distribution reading above `MIN_BILLING_PERIOD` whose
     `READ_STATUS` is `1000STSRED`/`5000STSRED` (Available/Anomalous — `SECONDARY_NOT_SENT_STATUSES`,
     deliberately narrower than `PENDING_READ_STATUSES`: a secondary already at `6000STSRED` Sent to
     Bill counts as handled here, unlike a *primary* at that status, which still counts as pending)
     **OR** it has no Cycle/Distribution reading at all above the floor (per the analyst's own
     follow-up — a secondary with nothing captured yet obviously isn't sent either). When this count
     is **0**, every secondary is already sent-to-bill-or-further, meaning the primary's own pending
     reading is the *only* thing left to fix in that whole hierarchy — those rows get a distinct
     **green** `.row-primary-only` highlight (reassurance, not a warning, unlike this page's other row
     colors) plus a **Sec. Not Sent** column, a **Primary-only** filter checkbox next to the other
     filters, and a "Primary-only fixes" KPI card — both exports carry the column too. `LEFT JOIN`s to
     `GCGT_RE_MP_TYPE`/`GCGT_RE_
     MEASURE_POINT_STATUS`/`GCCOM_BILLING_PERIOD`/`GCGT_RE_READING_TYPE`/`GCCOM_CALCULATION_MODULE`
     add human-readable `MP_TYPE_DESC`/`MP_STATUS_DESC`/`BILLING_PERIOD_DESC`/`READING_TYPE_DESC`/
     `CALC_MODULE_TYPE` columns, shown in the table as a tooltip and parenthetical next to each code
     (also included in both exports). A schema pre-check on `MP_TYPE`
     (mirroring Detect All's own `ID_PRINCIPAL_ANOMALY` check) fails clearly instead of a raw
     "Invalid column name" if that column ever doesn't exist. Capped at `TOP (1000)`
     (`HIERARCHY_DEFAULT_LIMIT`) with the same `possibly_truncated` flag Detect All uses, since this
     is another query with no natural per-call scope. A **Search** box (NISS/measuring point) plus
     **Read status**/**Reading type**/**MP status**/**Billing period** dropdown filters narrow the
     table client-side, same convention as Detect All's filter row (billing-period options are sorted
     numerically, not lexically, since the ids are large numbers); a KPI row above the table (pending
     primaries shown, distinct NISS, anomalous reads, oldest billing period) reflects whatever's
     currently visible. Rows whose `READ_STATUS` is `5000STSRED` (Anomalous) get the same orange
     row-highlight Diff Date's multi-period rows use (`.row-multi-period`) — different condition, same
     "needs a second look" visual intent, so no new CSS was added for it. **★ Ready Usage**
     (`READY_USAGE`) is the analyst's own most-important field on this page — bolded in both the main
     table and both exports, and leads the Overview dashboard's KPI row (`Total ready usage`, summed
     over whatever's currently visible) ahead of the structural counts next to it.
  2. **🔗 drill-down** — clicking a row's 🔗 button calls `POST /api/hierarchy-analysis/detail`
     (`hierarchy_analysis.build_hierarchy_detail_query`), the analyst's own day-to-day query kept
     near-verbatim (parameterized on the id: `WHERE ID_MAIN_MP = :id OR ID_MEASURING_POINT = :id`) —
     every member of that hierarchy (the primary's own row plus any children pointing at it), opened
     in a **Hierarchy Detail** card below the main table. The frontend always sends the clicked row's
     own `id_billing_period` along with the request, so children are scoped to that **same billing
     period** the primary was flagged pending in (`AND r.ID_BILLING_PERIOD = ...` added to the
     reading `LEFT JOIN`'s `ON` condition, not the outer `WHERE`, so a child with no reading in that
     period still surfaces with blank reading columns) — leave `id_billing_period` off the request to
     see a hierarchy's full reading history across every period instead. Same `GCCOM_BILLING_PERIOD`/
     `GCGT_RE_READING_TYPE` `LEFT JOIN`s as the main list add `BILLING_PERIOD_DESC`/
     `READING_TYPE_DESC` here too, and `★ Ready Usage` (bolded) is shown alongside `Value`. Its own
     "Primary?" column is derived client-side from `MP_TYPE IN ('TIPEQM0003','TIPEQM0005')` (the
     corrected definition), not from the `IND_DIST_PPAL` column this particular query still happens to
     return. Its `STATUS <> '3000STAMPO'` outer exclusion is unchanged — that's the analyst's own
     day-to-day query as already used, not part of the pending-primaries correction.

     A member (supply) whose own `READ_STATUS` isn't in `HIER_BILLED_READ_STATUSES`
     (`7000STSRED`/`7001STSRED` — "Facturada"/"UAU - Billed", both literally named "Billed" on
     `GCGT_RE_READ_STATUS`; `8000STSRED` "Terminated Not Billed" is also included here, per the
     analyst's own direction to treat it the same as billed for this purpose despite its name — it's
     a closed/resolved state, not one that still needs a second look; a member with no reading at all
     in scope, from the query's `LEFT JOIN`, still counts as needing attention) gets a distinct red
     `.row-not-billed` highlight — separate from `.row-multi-period`'s orange, since "not billed" is
     a stronger signal and the two can otherwise coexist on the same row elsewhere in the app.
     Not-billed members are **always sorted to the top** of the table (a stable sort — the query's
     own primary-then-children order is preserved within each of the two groups), and a **Not billed
     only** checkbox above the table narrows the same in-memory result set to just those rows without
     re-fetching. This mirrors `date_anomaly.READ_STATUS_BILLED = "7000STSRED"` but also includes
     `7001STSRED`/`8000STSRED`, since this check answers "does this supply still need attention"
     rather than `date_anomaly`'s narrower "find the correctly-billed baseline reading" use of that
     constant — treat these two additions as assumptions worth a second look, not confirmed rules.
  3. **⬇ Export CSV / ⬇ Export Excel** — same pattern as Detect All's own two export buttons: CSV
     is a client-side `Blob`, Excel round-trips through `POST /api/hierarchy-analysis/export-xlsx`
     (`openpyxl`, bold header, sized columns, frozen header row) since a browser can't write that
     binary format itself. Both export whatever's currently visible (filters/search applied), not
     the full unfiltered scan.

  **Reading history popup** — a "📖 Readings" button on each Hierarchy Detail row (task #143) opens
  `POST /api/hierarchy-analysis/reading-history`, which runs `hierarchy_analysis.build_reading_
  history_query` — an adaptation of the analyst's own pasted draft query, confirmed after two rounds
  of review (2026-09-11). Filters directly on `r.ID_SECTOR_SUPPLY` (no join to `GCCOM_SECTOR_SUPPLY`
  needed — that FK already sits on `GCGT_RE_READING` itself), keeps the analyst's own `ID_BILLING_
  PERIOD > 10000000130` floor (`READING_HISTORY_MIN_BILLING_PERIOD` — a *different* number from the
  Detect-primaries floor's `MIN_BILLING_PERIOD = 10000000193`, don't conflate the two) and `READING_
  TYPE <> 'TIPTL00004'` exclusion, and returns `BILLING_PERIOD, ID_READING, READING_TYPE, USAGE_TYPE,
  READ_STATUS, PREV DATE, READING_DATE, PREV_VALUE, VALUE, READING_USAGE, READY_USAGE, IND_ESTIMATE`,
  newest billing period first. `READING_USAGE` stands in for the "READING_VALUE" the analyst
  originally named — no such column exists on `GCGT_RE_READING` (confirmed live against all 55 of its
  columns) — and the analyst did not object to the substitution once flagged. The popup itself
  highlights (blue, `.row-checking-period`) whichever row's `BILLING_PERIOD` matches the Hierarchy
  Detail row it was opened from — the analyst's own follow-up ask ("highlight the reading in the pop
  up window when we click it from the details"), handled entirely client-side in `app.js`, not a SQL
  change. **Not yet live-verified against the tunnel DB** — `web/server.py` and `app/core/hierarchy_
  analysis.py` changes need a server restart to take effect (see run_web.py's own note on this); flag
  for a fresh live-verify pass once the app is restarted.

  **Collapsible sidebar** — the left nav (`#sidebar`) can be collapsed to an icon-only rail via the
  `«` button in the sidebar header, reclaiming horizontal space for wide tables like this page's own
  Hierarchy Detail drill-down. Collapsing adds an `.is-collapsed` class that hides labels (`display:
  none` on `.brand-text`, `.nav-label`, `.btn-label`, etc. — see `styles.css`) while each nav button's
  existing `title` attribute becomes a hover tooltip. State persists across reloads via
  `localStorage["scriptgen_sidebar_collapsed"]`, mirroring the existing `initTheme()` /
  `#theme-toggle-btn` pattern in `app.js` (an IIFE applies the saved state on load; the click handler
  toggles + persists). Live-verified 2026-09-11: collapse, expand, and reload-persistence all confirmed
  against the running app.

  **KNOWN ASSUMPTIONS — confirmed live against the tunnel DB (2026-09-11)**, and the "primary"/MP-
  status rules below are the analyst's own corrections to an earlier draft of this feature (which
  had guessed `IND_DIST_PPAL = 1` and a `STATUS <> '3000STAMPO'` exclusion instead) — see
  `app/core/hierarchy_analysis.py`'s module docstring for the full detail behind each one:
  "primary" = `MP_TYPE IN ('TIPEQM0003','TIPEQM0005')` pulled from the `GCGT_RE_MP_TYPE` lookup, per
  the analyst's own direction to use that lookup rather than `IND_DIST_PPAL` (a cross-tab check had
  shown `IND_DIST_PPAL = 1` isn't 1:1 with `MP_TYPE = 'Principal'` — the analyst's correction settles
  which one actually governs); `MP_STATUS_ALLOWED = ('1000STAMPO','2000STAMPO')` pulled from
  `GCGT_RE_MEASURE_POINT_STATUS`, per the analyst's own direction to keep only Active and
  Disconnected measuring points — an allow-list, replacing the earlier draft's exclude-only-Inactive
  rule (and now also excluding `'0000STAMPO'` "Inexistente", which that earlier rule did not); the
  three `READ_STATUS` codes (`GCGT_RE_READ_STATUS`: 1000STSRED "Disponible", 5000STSRED "Consumo
  Anómalo", 6000STSRED "Enviado a Facturar"); the two `READING_TYPE` codes (`GCGT_RE_READING_TYPE`:
  TIPTL00003 "Cycle", TIPTL00017 "Distribution" — a **different** pair from `date_anomaly.
  CYCLE_READING_TYPES`, which answers an unrelated question). `build_hierarchy_detail_query` (the
  analyst's own drill-down query) is untouched by this correction — it keeps its original `STATUS <>
  '3000STAMPO'` exclusion, since that's the analyst's own day-to-day tool as already used, not part
  of the pending-primaries scan being corrected here. `MIN_BILLING_PERIOD = 10000000193` is a later
  analyst-supplied cutoff with no stated reasoning beyond the number itself — treat it as a business
  decision ("don't chase pending periods this old"), not a schema fact, and revisit if it ever needs
  to move. `SECONDARY_COUNT` counts children of ANY type/status (not filtered to `PRIMARY_MP_TYPES`/
  `MP_STATUS_ALLOWED` — those only gate which rows qualify as a *primary*, not which children count).
  `CALC_MODULE_TYPE` only had two live values in the tunnel DB's `ID_CALCULATION_MODULE` distribution
  (`1130`, `1150`) out of ~980K rows sampled — the `GCCOM_CALCULATION_MODULE` lookup isn't restricted
  to those two, so any other code that shows up still resolves. Treat this whole feature as a draft
  until the analyst tries it for real — same "not yet exercised, worth a second look" stance the
  Detect All schema-history note above takes.
- **Script History**: every script this tool generates (desktop or web) is logged to the same local
  SQLite db as snapshots — who generated it, when (UTC), update vs. rollback, target table, Jira/
  program #, and statement/warning counts, plus the full script text on demand. It's a record of
  what was *generated*, never of anything actually run — ScriptGen has no way to know that. Useful
  for "what did I actually hand off for JIRA-4821 last week" without having kept the .sql file.
- A **Dashboard** window (opens separately, doesn't block the main one) with a KPI card row (rows,
  columns, numeric/text/empty column counts, total NULLs), a searchable per-column summary table
  you can export to CSV/Excel, a histogram for any numeric column, a bar chart of top values for
  any text column, a **Correlation** tab (scatter plot + Pearson r between any two numeric
  columns), and a **Trend History** tab that plots row count over time for a table once you've
  exported two or more snapshots of it — plus a one-click **Export Dashboard PDF** that bundles
  every chart currently on screen into one multi-page PDF.
- **⬇ Export** menu on the results grid: **CSV**, **Excel (.xlsx)** (bold header row, frozen,
  auto-sized columns), or straight to a **new table in the internal SQLite DB** — same snapshot
  mechanism as File > Export Result to Internal DB, just reachable in one place next to the grid.
  Browse and reload past snapshots from File > Browse Snapshots...
- A **Recent** menu next to Run Query remembers your last 15 queries (persisted across launches)
  so you can pull one back up without retyping it.
- **AI Assist** page backed by Gemini's free tier (bring your own free API key, pasted/saved/
  tested right there on the page): Suggest / Optimize / Explain on the current query, plus a
  **natural-language → WHERE clause builder** ("only rows updated in the last 30 days" → a pasted-
  in WHERE clause). The **Script** page also has an **AI Pre-Flight Review** button — a second,
  independent opinion on the generated script itself (risky WHERE clauses, suspicious SET values),
  explicitly framed as a second opinion, not a substitute for your own review.
- A Config dialog for all of the above — connection details (with the New/Delete/Set-Active
  connection picker), timeout, and the AI key — with a **Test Connection** button.
- A modern, web-app-style desktop UI: a slim top bar plus a left sidebar (Workspace / Script /
  AI Assist / Tools / Dashboard) instead of one big stacked form, with a one-click light/dark
  theme toggle (ttkbootstrap).

Not in v1 (by design, see the "Scope decisions" section): Oracle support, multi-table joins in
the script generator, and executing scripts from inside the app. These are straightforward
follow-ups once the core workflow is confirmed to fit how you actually work.

## Why there's no "downloads drivers on first run" step

The original ask was for the app to auto-download its DB drivers on execution. I built it a
different way that gets you the same outcome — nothing to install — more reliably: the SQL
Server driver (`python-tds`, imported as `pytds`) is **pure Python with zero compiled
extensions**, so `pip install` never needs a C compiler and nothing needs a separate ODBC driver
or Oracle Instant Client install. It's baked into the `.exe` at build time, so there is nothing to
fetch over the network when you run the app. Given you're connecting through a local tunnel —
which often means a locked-down network — that seemed safer than having the app try to reach the
internet for a driver download at launch and fail if that network can't reach it. (An earlier
draft used `pymssql` instead, which bundles a *compiled* FreeTDS binding; on a machine where
`pip` couldn't find a prebuilt wheel for the installed Python version, it fell back to building
from source and failed without VC++ build tools present. `python-tds` sidesteps that entirely.)
If you'd genuinely rather have a first-run downloader, say so and I'll add one back in.

## Project layout

```
main.py                     Tkinter desktop app entry point (legacy - still full-featured, see above)
desktop_launcher.py          web-UI-in-a-native-window entry point (pywebview) - the .exe's new target
app/config.py                connections (multi-, with add/remove) + AI settings + recent/saved queries, load/save, encrypted password/key at rest
app/utils/dotenv_lite.py     dependency-free .env loader (SCRIPTGEN_DB_PASSWORD/SCRIPTGEN_AI_API_KEY) - see "Version control (git)" above
.env.example                 template for the two optional secrets above - copy to .env (gitignored), never commit the real one
app/db/mssql.py              SQL Server access (python-tds), connection test, PK lookup, INFORMATION_SCHEMA column lookup (schema validation)
app/db/internal_store.py     SQLite snapshot export/list/load
app/db/script_history.py     SQLite audit trail of generated scripts (who/when/table/kind/text) - shared by desktop + web
app/core/sql_format.py       Python value -> T-SQL literal formatting
app/core/sql_pretty.py       query editor's "Format" button - reindent/prettify via sqlparse
app/core/diff_engine.py      original vs. edited grid -> list of changed cells per row
app/core/script_generator.py changed cells -> UPDATE + rollback statements (WHERE guarded on changed columns' original values), audit-column stamping, script header/footer
app/core/snapshot_diff.py    two independent snapshot exports -> added/removed/changed rows (Snapshot Diff Viewer)
app/core/schema_check.py     query/key columns vs. a live table's actual columns (Validate Target Schema)
app/core/ai_assist.py        Gemini API calls (suggest / optimize / explain / NL-WHERE builder / script review / test key)
app/core/stats.py            per-column summary stats + histogram bucketing + KPI rollup + Pearson correlation for the Dashboard
app/core/hierarchy_analysis.py system-wide scan for pending PRIMARY meter hierarchies + drill-down + reading-history popup
app/core/bill_issuance_validator.py system-wide scan for accounts whose next Electricity/Water bill is stuck (ESTFAC0015) behind a Rate (176) bill still being issued (see "Bill Issuance Validator" below)
app/core/bulk_checker.py     Bulk Checker: pending bulk-account search + bill drill-down queries - ported from the standalone EWA Bulk Checker project (see "Bulk Checker" below)
app/db/bulk_checker_db.py    Bulk Checker's local collaboration state: per-account notes, shared saved searches, Trend search history (all in the shared internal SQLite db)
app/ui/*                     Tkinter desktop UI (legacy) - main window, Config dialog, Dashboard window, theme
web/server.py                 FastAPI app: login/session, query/format, key lookup, grid diff, script generation, history routes - all built on app/core + app/db, unchanged
web/auth.py                   web login accounts (bcrypt) - separate from the DB connection, see "Web login accounts" above for why
web/manage_users.py           `python -m web.manage_users` CLI for adding/removing web login accounts
web/menu_access.py            per-role sidebar visibility config (Settings > Menu Access) - a UX/declutter layer on top of web/auth.py's real role gates, not a second permission system
web/session_store.py          per-session in-memory query state (the "original rows" a diff compares edits against)
web/static/                   the frontend itself: index.html, styles.css, app.js (no build step, no framework)
tests/test_diff_and_script.py  48 unit tests for the diff/script/rollback/audit-column/identifier-quoting/WHERE-guard logic (no DB needed)
tests/test_stats.py          17 unit tests for the Dashboard's stats/histogram/KPI/correlation logic (no DB needed)
tests/test_snapshot_diff.py  5 unit tests for the Snapshot Diff Viewer's row-matching logic (no DB needed)
tests/test_schema_check.py   5 unit tests for the Validate Target Schema logic (no DB needed)
tests/test_ai_assist.py      6 unit tests for ai_assist's offline code paths (no network needed)
tests/test_config.py         14 unit tests for recent/saved queries + multi-connection add/remove
tests/test_sql_pretty.py     5 unit tests for the query editor's "Format" button (sql_pretty)
tests/test_script_history.py 8 unit tests for the script-history audit trail (app/db/script_history.py)
tests/test_web_api.py        58 integration tests for the FastAPI backend (auth, session gating, query/diff/script/history/config/queries/schema/snapshot/AI/dashboard routes) via FastAPI's TestClient
tests/smoke_launch.py        headless GUI smoke test for the Tkinter desktop app (used during its development)
build.bat                    Windows build script -> dist/ScriptGen.exe (still builds the Tkinter app until it's repointed at desktop_launcher.py)
requirements.txt             pinned dependencies (Tkinter-desktop and web-stack sections both marked)
```

## Version control (git)

This project is tracked in git as of 2026-09-12. `.gitignore` already excludes everything that
shouldn't be committed: `data/` (config, encryption keys, the internal SQLite db, `web_users.json`,
`web_admin_first_run.txt`), `.venv/`, `build/`/`dist/`, `__pycache__/`/`*.pyc`, `.pytest_cache/`,
`exports/`, `.env`/`*.key`, and common editor/OS cruft. None of that should ever show up in `git
status` as untracked-but-wanted or, worse, staged — if it does, stop and check before committing.

Cloning fresh (or setting up a new machine)? Copy `.env.example` to `.env` and fill in
`SCRIPTGEN_DB_PASSWORD`/`SCRIPTGEN_AI_API_KEY` (or set them as real environment variables instead) —
both optional, see "Security note on stored credentials" below for the full reasoning. Then the
normal `pip install -r requirements.txt` + `python run_web.py` (or `python main.py` for the legacy
desktop app) from "Building the .exe" / "Using it" below.

## Building the .exe (must be done on Windows)

PyInstaller builds a Windows `.exe` only when run *on* Windows, so this last step has to happen
on your machine, not in the cloud sandbox this was developed in. Everything up to that point —
all the logic (89 unit tests) and a full headless GUI smoke test that exercises every feature
described in this README, including the Dashboard — has already been run and is passing. Note the
app now bundles `ttkbootstrap`, `matplotlib`, and `openpyxl` (for the modern theme, the
Dashboard's charts/PDF export, and Excel export), so both the `pip install` step and the build
itself take noticeably longer than a bare-bones Tkinter app, and the resulting `.exe` is bigger.

1. Copy this whole folder to your Windows machine (e.g. into `C:\MISC_RMA\ClaudeDev\ScriptGen`).
2. Make sure Python 3.11+ is installed and on `PATH` (`python --version` in a terminal).
3. Double-click `build.bat`, or run it from a terminal in this folder.
4. When it finishes, `dist\ScriptGen.exe` is your standalone app. Copy that one file anywhere —
   it doesn't need the rest of the folder or a Python install to run.

The first time `ScriptGen.exe` runs, it creates a `data\` folder next to itself with:
- `config.json` — your connection settings (seeded with the tunnel connection you gave me) and
  AI settings
- `scriptgen.key` — the local encryption key for the stored password/API key (see security note
  below)
- `scriptgen_internal.db` — the SQLite file that snapshots get exported into

## Using it

The window is laid out like a web app: a slim top bar (title, connection status, Test
Connection, Settings, theme toggle), and a left sidebar. Sidebar navigation swaps four pages on
the right — **Workspace**, **Script**, **AI Assist**, **Tools** — but the sidebar's **WHERE
clause key** panel, **Target schema/table**, **Jira/Program #**, **Generate Update Script**
button, and **Dashboard** entry stay put no matter which page you're on, since you'll often want
to jump to Script and back without losing your key-column picks. Drag the thin divider between
the sidebar and the content area left/right to resize it — handy if you're working with long
column names.

1. Launch `ScriptGen.exe`. The default connection (`localhost:1433`, user `ouc_read_only`) is
   pre-filled.
2. **Make sure your tunnel is open**, then click **Test Connection** (top bar, or Connection menu)
   to confirm. This has to be tested from your machine — the cloud sandbox that built this has no
   route to your tunnel.
3. On the **Workspace** page: type a query, hit **Run Query** (or F5). Results land in the grid
   below the editor. Every query you run (even one that fails) is remembered in the **🕘 Recent**
   menu next to Run Query, up to the last 15 — click one to drop it back into the editor. Click
   **🪄 Format** any time to reindent/prettify whatever's in the editor — one column/clause per
   line, keywords upper-cased — purely cosmetic (it never changes what the query does, only how it
   reads); it's a manual click, not automatic-on-every-keystroke, so it never fights with what
   you're mid-typing.
4. Double-click any cell to edit its value. Type the literal text `NULL` in a cell to set that
   column to SQL `NULL` for that row (see "Editing conventions" below). As you edit, the cell you
   changed gets an amber highlight and that row's number gets a blue highlight, so it's obvious at
   a glance which rows/fields will end up in the generated script — and that row's own `UPDATE`
   statement appears live in the **🔗 SQL Preview** column to the left of the grid, so you don't
   have to click Generate Update Script just to see what an edit will produce. Drag the divider
   between the two to resize either one.
5. In the sidebar's **WHERE clause key** panel: click the chip(s) for whichever column(s) uniquely
   identify a row (these become the `WHERE` clause). **Auto-detect Key** looks up the table's
   actual primary key and pre-selects the right chip(s) for you; pick by hand for a view or a
   table with no PK. **Select All** / **Clear** are there for the full-row match case. **Target
   schema** / **Target table**, just below the chips, are auto-filled from the query's `FROM`
   clause; correct them by hand for a multi-table query.
6. Fill in **Jira / Program #** in the sidebar (defaults to the placeholder `JIRAXXXX` — it's
   required, and gets stamped into every statement as `update_program`; see "Generated script
   format" below). Click **Generate Update Script**. This switches you to the **Script** page,
   which shows one `UPDATE` per changed row — each preceded by a comment naming which column(s)
   changed on that row — wrapped in a transaction, with warnings inline for any row that couldn't
   be matched by a reliable key.
7. On the Script page: **Copy Script** or **Save Script As...** to hand it off. Click
   **Review This Script** for a second, independent AI opinion on the script before you do —
   see "AI Assist" below.
8. **File > Export Result to Internal DB...** saves the current grid as a named, timestamped
   snapshot in the local SQLite file. **File > Browse Snapshots...** lists and reloads them back
   onto the Workspace page (read-only view — editing a loaded snapshot won't generate a script
   against the live table). Exporting the same table's result more than once is also what powers
   the Dashboard's Trend History tab (see below). Need the raw data instead? The **⬇ Export** menu
   in the Results header on the Workspace page writes the current grid (with your edits) to a
   **CSV** file, an **Excel workbook**, or a **new table in the internal DB** — pick whichever fits.
9. Click **Dashboard** in the sidebar (or View menu > Open Dashboard...) to open a separate
   window with a per-column summary table and charts for the current result — see "Dashboard"
   below. It's a snapshot of the grid at the moment you open it, not live-updating. The sidebar
   entry is disabled until you've run a query.
10. The **AI Assist** page holds the Gemini-backed suggest/optimize panel — see "AI Assist" below.

### Editing conventions (read before trusting a generated script)

- A cell is only counted as "changed" if its text differs from what was originally loaded.
- Typing `NULL` (any case) into a cell sets that column to SQL `NULL`. There's no separate way to
  set an *empty string* vs `NULL` in this text-grid v1 — an empty cell is treated as the string
  `""`, not `NULL`, unless the original value was already `NULL`.
- The generator does its best to keep numbers unquoted and dates/strings correctly typed based on
  the *original* value's type — a value that started as an `int` is parsed back to `int`, etc. If
  that parsing fails (e.g. you typed letters into a numeric column), it falls back to a quoted
  string literal, which is always valid SQL but may not be what you meant — check the preview.
- **Multi-table queries**: the target-table detection only looks at the first table named after
  `FROM`. If your query joins multiple tables, set **Target schema/table** by hand to whichever
  table you actually want to update, and make sure the **Key column(s)** you pick actually belong
  to that table.
- **No primary key**: if a table has no PK (or you clear the Key column(s) field), the `WHERE`
  clause falls back to matching on every original column's value. The script is generated with a
  loud comment warning about this — if the table has duplicate rows, that statement could update
  more than one row. Review before running.

### Generated script format

Every `UPDATE` statement (forward AND rollback) looks like this:

```sql
-- Row 1: changed column(s): name, age
UPDATE dbo.Accounts
SET name = N'Alicia',  -- was: N'Alice'
    age = 31,  -- was: 30
    update_program = N'JIRA-4821',
    update_date = GETDATE(),
    update_user = N'RMA'
WHERE id = 1 AND name = N'Alice' AND age = 30;
```

Each changed column gets its own `SET` line with an inline `-- was: <original value>` comment, so
a reviewer can see exactly what's changing without cross-referencing the grid. Three fixed audit
columns are appended to every statement: `update_program` (the Jira/ticket number you entered in
the sidebar — required, defaults to the obviously-fake placeholder `JIRAXXXX` so it's impossible
to miss if you forget to fill it in), `update_date` (`GETDATE()`, computed by SQL Server itself
when the script actually runs — not by this app at generation time, since those can be hours or
days apart), and `update_user` (`'RMA'`, fixed by convention). This assumes the target table
actually has `update_program` / `update_date` / `update_user` columns; if it doesn't, remove those
three lines by hand before running, or say the word and I'll make the audit columns configurable
per table.

**The `WHERE` clause always includes the ORIGINAL value of every column being changed**, not just
the key column(s) — `WHERE id = 1 AND name = N'Alice' AND age = 30`, above, not just `WHERE id =
1`. This is a lightweight optimistic-concurrency guard: it makes the statement only fire against a
row that still holds the exact value it was generated from, so if something else already changed
`name` or `age` on that row between "you ran the query" and "someone runs this script," the
statement matches zero rows instead of silently overwriting whatever's there now (and the row
count SQL Server reports after running it will visibly come up short, which is your signal to go
look rather than assume it worked). The rollback script gets the same guard in the other
direction — it checks the value is still what the *forward* script set it to before restoring the
original. A column that's already part of the key predicate (the unusual case of editing the key
column itself) isn't checked twice.

**Table/column names are left unquoted** when that's safe (plain letters/digits/underscore, not a
SQL Server reserved word) — `UPDATE gccom_payment_form`, not `UPDATE [gccom_payment_form]` — so
the script reads like ordinary hand-written SQL. A name only falls back to `[bracket]` quoting
when leaving it bare would actually break the script: it has a space or other special character,
starts with a digit, or collides with a reserved word (a column named `user` or `key`, say). This
is a plain identifier-formatting decision, not something you need to configure per table —
`quote_ident()` in `app/core/sql_format.py` makes the call automatically for every name.

### The Tools tab

Five standalone tools, each in its own card:

- **Environment** — switch which saved connection is active without opening Settings; **Manage
  Connections...** opens the same picker Settings uses (see "Multiple connections" below).
- **Saved Queries** — unlike the Recent menu (a rolling history of your last 15 queries, no
  matter what), a saved query is named on purpose and stays until you delete it. **Save Current
  Query As...** prompts for a name; select a row and **Load Selected** / **Delete Selected**.
- **Validate Target Schema** — checks that the current query's columns (and any key column(s)
  you've picked) actually exist on **Target schema/table**, so a typo surfaces here instead of
  when someone tries to run the generated script against production.
- **Rollback Script** — the exact reverse of the last Update Script you generated: restores every
  changed cell to its original value, re-stamped with the same Jira/program # and its own fresh
  `update_date`/`update_user`. Generate the forward script first (sidebar > Generate Update
  Script), then come back here — meant to be saved *alongside* the forward script, not instead of
  it, so whoever has write access has an undo path ready before they run anything. If a key column
  itself was one of the edited cells, the rollback's `WHERE` correctly matches on the *new*
  (post-forward-script) value, not the original one.
- **Snapshot Diff Viewer** — pick two exported snapshots (File > Export Result to Internal DB, or
  the grid's ⬇ Export menu) of the same table/query, an optional comma-separated key column list
  (blank = match on the full row), and **Compare** to see which rows were added, removed, or
  changed between them.

### Multiple connections

Settings > Database Connection now has a connection picker at the top: **+ New** adds another
named connection (e.g. `staging`, `prod-readonly`) starting from a blank form; **Set Active**
makes the one currently shown the app's active connection; **Delete** removes it (refuses to
delete whichever connection is currently active — switch to another one first). Switching which
connection you're editing in the picker auto-saves your in-progress edits for the one you're
leaving, so browsing between connections doesn't silently discard changes; nothing is written to
disk until you click the dialog's own **Save**. The Tools tab's **Environment** card is a faster
day-to-day way to flip the *active* connection once you've got more than one set up here.

### Dashboard

Opens in its own window (you can keep the main window open behind it), with three tabs:

**Overview**

- A summary bar: how long the query took, when the Dashboard was generated, and the guessed
  source table.
- A row of **KPI cards**: row count, column count, numeric/text/empty column counts, and total
  NULLs across the whole result — the one-glance version before you drill into anything.
- A per-column table: type (numeric/text/empty), non-null count, null count, distinct count, and
  either min/max/mean (numeric columns) or the most common value and its count (text columns).
  There's a **Filter** box above it (handy once a result has a lot of columns) and an
  **⬇ Export Stats** menu (CSV or Excel).
- **Numeric Distribution**: pick any numeric column from the dropdown to see a histogram (12
  equal-width buckets computed in plain Python, no numpy).
- **Category Breakdown**: pick any text column from the dropdown to see a horizontal bar chart of
  its top 8 most common values.
- Both charts have a **💾 Save Chart PNG** button next to the column dropdown.

**Trend History**

If this result's source table has two or more snapshots already exported (File > Export Result to
Internal DB...), this tab plots row count over time for that table — a quick "is this table
growing/shrinking" view, built entirely from data the snapshot feature was already collecting, plus
a list of the matching snapshots and their row counts. With fewer than two matching snapshots (or
no detected source table), it explains that instead of drawing an empty or single-point chart.

**Correlation**

Pick any two numeric columns from the **X**/**Y** dropdowns to see a scatter plot and their
Pearson correlation coefficient (`-1` to `1`, with a plain-English strength/direction label like
"strong positive" or "weak negative"). Needs at least 2 numeric columns in the result; rows with a
non-numeric or missing value in either column are skipped rather than breaking the calculation.

**Export Dashboard PDF**

The **⬇ Export Dashboard PDF...** button in the summary bar bundles every chart currently built
for this result (Numeric Distribution, Category Breakdown, Trend History, Correlation — whichever
of those actually apply) into one multi-page PDF, so you can hand the whole picture to someone
else without screenshotting every tab.

The Dashboard is a read-only snapshot of whatever was in the grid when you clicked the button —
editing cells or re-running the query afterward won't update an already-open Dashboard window;
open a fresh one to see current numbers.

### Light / Dark theme

Click the 🌙/☀ button in the top-right of the header, or **View > Toggle Light / Dark Theme**.
The choice is saved to `config.json` and remembered next launch. Dark mode uses ttkbootstrap's
`sandstone-dark` theme specifically because its muted, warm-gray "secondary" color keeps hint and
status text (like the "double-click a cell to edit" label) readable — most other ttkbootstrap
dark themes map that same slot to a bright magenta/purple accent instead.

### AI Assist (optional)

The app ships with a default Gemini API key and model already filled in (same treatment as the
read-only DB tunnel password below — see "Security note on stored credentials") — on first launch,
or on upgrading an older `data/config.json`, AI Assist just works with no setup. If you'd rather
use your own key:

1. Get a free API key at [aistudio.google.com/apikey](https://aistudio.google.com/apikey) (no
   credit card required for the free tier).
2. Paste it right on the **AI Assist** sidebar page, in the **Gemini API key** box at the top —
   click **Save**, then **Test Key** to confirm it actually works before you rely on it (this does
   the same thing as Connection menu > Configure... > **AI (Gemini)** tab, which is still there
   too — the two stay in sync, so use whichever's more convenient). Saving your own key replaces
   the shipped default; it's never touched or overwritten once you've set one.
3. Type what you want (e.g. "add a filter for the last 30 days") and click **Suggest**, click
   **Optimize Current Query** to have it review what's already in the editor, or click
   **Explain Current Query** for a plain-English walkthrough of what a query does (useful for a
   query you inherited, or before you trust one enough to build an UPDATE script off it). Click
   **Insert Into Query Editor** to accept a Suggest/Optimize result — this switches you back to
   the Workspace page with it dropped into the SQL box (Explain doesn't offer this, since its
   output is prose, not a query to run).
4. Lower on the same page, **Build a WHERE clause from plain English**: describe which rows you
   want (e.g. "only rows updated in the last 30 days") and click **🔎 Build WHERE Clause**. It uses
   your last query result's columns as context when there is one. **📋 Copy** puts just the clause
   on the clipboard; **↩ Append to Query as WHERE** drops a literal `WHERE <clause>` onto the end
   of the query editor — always review it (and adjust for parentheses/AND if you're combining it
   with an existing `WHERE`) before running.
5. On the **Script** page, after generating a script, **🤖 Review This Script** sends the
   *generated script itself* (not the source query) back to Gemini for a short, independent risk
   read — WHERE clauses that might not uniquely identify a row, SET values that look like the
   wrong type, anything that looks like it could touch more rows than intended. It's a second
   opinion, explicitly not a substitute for reviewing the script yourself.
6. The free tier has a rate limit; if you hit it, the app tells you rather than hanging.
7. Every AI Assist call (Suggest/Optimize/Explain/Review, the NL-WHERE builder, and both Diff Date
   Anomaly "Analyze with AI" buttons) caps Gemini's response at `maxOutputTokens: 2048`
   (`app/core/ai_assist.py`'s `_call_gemini`) — raised from an original `1024` after longer,
   richer prompts (particularly Single NISS's enriched case context) started getting cut off
   mid-sentence. If a response still looks truncated, that cap — not a display/layout bug — is
   the first thing to check.

## Bulk Checker

Added 2026-09-12, ported from a standalone project (EWA Bulk Checker) into ScriptGen as its own
sidebar page, per RJ's request - "add it as new menu, implementation is the same". Finds bulk
accounts (`GCCOM_ACCOUNT_BUNCHER` groupings) that don't have a generated lot/file yet for a billing
cycle, and drills into one bulk account to see every underlying bill for that cycle. Uses the same
SQL Server connection as the rest of the app - no separate login, no separate connection config.

Two queries, both RJ's own analyst-supplied SQL from the source project, copied over unchanged in
shape/logic (see `app/core/bulk_checker.py`'s module docstring for the one real technical
difference: the source project used pytds's own `%s` bind-parameter substitution, this port inlines
each value via `sql_format.format_sql_literal` instead, matching every other `app/core` module's
convention, since `app.db.mssql.run_query` doesn't take query parameters):

- **Pending bulks search** (`build_pending_bulks_sql`) - one row per bulk account for a billing
  cycle (date range + billing period), with a status filter: **All**, **Pending** (no lot/file
  generated yet), **Generated** (a lot/file already exists), **Missing bill** (at least one
  contracted service under the bulk has no bill at all this period), **In invoicing** (a bill
  exists but hasn't been picked up into a sent lot yet).
- **Bill detail drill-down** (`build_bill_detail_sql`) - every bill under one bulk account for the
  same cycle, with its own filter: **All**, **Pending** (bill exists, not yet in a sent lot),
  **Missing** (no bill generated at all).

The page (Search card, Results grid with a status filter/search box/CSV+Excel export, per-account
Notes via a 📝 button, and the Bills drill-down card) lives in `web/static/index.html` /
`web/static/app.js` under `#page-bulkchecker` / the `bc*` functions, reusing the app's existing
`.card`/`.data-grid`/`.kpi-row`/`.hier-reading-modal-overlay` CSS rather than the source project's
own separate stylesheet. Notes (`STATUS_OPEN`/`being_handled`/`resolved` + free text per account per
billing period, any signed-in user can set) live in `app/db/bulk_checker_db.py`, a new set of tables
in ScriptGen's one shared internal SQLite db (same file every other `app/db` module writes to - see
that module's own docstring for why this project doesn't introduce three more standalone `.db`
files the way the source project did).

Live-verified against the real tunnel DB (2026-09-12): 242 real bulk accounts, 64 real bills for
one drilled-down account, notes persistence, and both export paths all confirmed working. That pass
also caught a real bug - the Outstanding KPI always summed to 0 because SQL Server money/decimal
columns come back from pytds as `decimal.Decimal`, and the original `isinstance(..., (int, float))`
check silently excluded every real value. Fixed in `web/server.py` (`bulk_checker_search`) by adding
`decimal.Decimal` to that isinstance check - written but not yet re-verified live pending a restart.

**Round 2 (2026-09-12, same day, before the restart above)** - RJ: "in the bulk bills drill down,
add a link again to open readings same as the hierarchy checker, also add filters and a quick
summary of the status... make the design better, in the billing period dropdown display id and
description only, in the date only month and year should be pickable as its always on first":
- **Readings link on each bill row.** `build_bill_detail_sql` now also selects `ss.ID_SECTOR_SUPPLY`
  so the Bills drill-down table can offer the exact same reading-history popup Hierarchy Analysis
  uses - same `/api/hierarchy-analysis/reading-history` route, same `hierRenderReadingModal`/
  `#hier-reading-modal-overlay`, not a duplicate. The column itself is hidden from the table/export
  (`BC_DETAIL_HIDDEN_COLUMNS`) since it's only there to key the popup lookup.
- **Status summary + click-to-filter, replacing the old dropdown.** The Bills drill-down now always
  fetches the full unfiltered bill list once (`bill_filter: "all"`), then computes Done (has a bill
  AND a file number) / Pending (has a bill, no file number yet) / Missing (no bill at all) counts
  and lets you click a summary card to filter the table to that status - click again to clear
  (`bcRenderDetailKpiRow`/`bcClassifyDetailRow`, same `.kpi-card-clickable`/`.is-active` pattern
  Detect All's "Needs status advance" card already used). The old `<select>` filter (which re-fetched
  from the server on every change) is gone.
- **Billing-period dropdown** now shows only `{id} — {DESCRIPTION}` (falling back to `PERIOD_NAME`
  if description is blank) instead of the first two arbitrary columns, and clicking a period also
  auto-fills the date pickers from that period's own `INITIAL_DATE`.
- **Date pickers are month-only** (`<input type="month">`, labeled "Cycle start/end month") since a
  billing cycle always starts on the 1st - `bcMonthToDate`/`bcDateToMonth`/`bcNextMonth` convert
  between the `"YYYY-MM"` picker value and the full `"YYYY-MM-01"` ISO date the backend expects.

**Live-verified 2026-09-13** against the tunnel DB after a restart (PID 27780): Outstanding KPI now
non-zero (6,926,433 for a real 248-row search - decimal fix confirmed), month pickers, billing-period
dropdown (id + description, auto-fills dates), detail status KPI cards + click-to-filter, and CSV/
Excel export all working as built.

**Bug found and fixed during that same live-verify session: the Readings button opened the reading-
history modal but nothing appeared on screen.** Root cause: `#hier-reading-modal-overlay` was still
physically nested inside `<section class="page" id="page-hierarchy">` in `index.html` - fine when
opened FROM the Hierarchy Analysis page (that section is the active one then), but Bulk Checker's
Bills drill-down opens the exact same shared element from a DIFFERENT page. `.page:not(.is-active)`
is `display:none`, and a `display:none` ancestor collapses a descendant to a 0×0 box no matter that
the descendant itself is `position: fixed` with `inset: 0` - fixed positioning escapes the normal
document flow, not the ancestor's own display. The API call and DOM update (title, 110+ reading rows)
both worked correctly every time; only the paint was affected, which is why it wasn't obvious from
the network tab. Fixed by moving the modal's markup out of `#page-hierarchy` to be a direct sibling
of every `.page` section (just before `</main>`), so it renders regardless of which page opened it.
Re-verified both call sites after the fix: Hierarchy Analysis's own Detail drill-down (still works,
no regression) and Bulk Checker's Bills drill-down (now actually visible, 110-156 real reading rows
confirmed in a live screenshot). This was a static-file-only fix - no Python changed, no restart
needed, just a browser refresh.

**Round 3 (2026-09-13)** - RJ pasted a large generic "bulk billing dashboard" feature roadmap and
asked for (1) single-account analysis and (2) "implement" from that list. Most of the 25-item
roadmap is written for a different kind of system (imports, multi-currency/branch, its own RBAC,
notifications, scheduled reports, async job queues, dark mode, API versioning) that doesn't fit
this tool - a read-only lookup against one SQL Server connection plus a small local SQLite
collaboration db, already inside ScriptGen's own single RBAC. Confirmed the scope with RJ first;
built the realistic subset instead of the full list:
- **Analyze One Account** - a standalone lookup box (new card above Results) that opens the Bills
  drill-down for one typed-in account number directly, without running the bulk search first. Reuses
  the same cycle-date/billing-period fields; `bcRunSingleAccountLookup` in `app.js`.
- **Interactive KPI cards.** The Results KPI row's Pending/Missing bill/In invoicing cards are now
  click-to-filter (`kpi-card-clickable`/`is-active`, same pattern as the Bills-detail summary above
  and Detect All's "Needs status advance" card) - click one to set that status filter and rerun,
  click again to clear. Total/Outstanding have no matching single-status filter so stay plain.
- **Sortable columns**, Results and Bills-detail tables both - click a header to sort, click again to
  reverse, same `.stats-table-th-sortable`/`.stats-table-sort-arrow` CSS and comparator
  (`_hierCompareValues`) Hierarchy Analysis already uses (task #153), just re-wired after every
  render since these two tables rebuild their `<thead>` from dynamic SQL columns instead of using a
  static one.
- **Amount-range filter** (`bc-amount-min`/`bc-amount-max`) on the Results table, filtering the
  already-loaded `pending_amount` column client-side, same as the existing text search box.
- **Saved Searches wired to the UI.** The CRUD routes below existed since round 1 with no frontend -
  now there's a "💾 Saved searches ▾" dropdown (load/delete) and a "💾 Save current as…" button in
  the Search card.
- **Trend / vs-previous-period context.** After a full (`status_filter=all`) search, a small line
  under the KPI row compares this billing period's Total/Outstanding against the nearest lower
  billing period ScriptGen has ever fully searched (`GET /api/bulk-checker/trend`, previously built
  but unused). Deliberately NOT an "aging"/days-overdue metric - nothing in the analyst-supplied
  queries defines a due date, so rather than invent one, this compares by billing period number and
  says so in the label instead of implying a calendar guarantee.

Explicitly out of scope, and why: RBAC/notifications/scheduled reports/async job queues/API
versioning/dark mode/duplicate detection/data-quality dashboard don't fit a single-connection
read-only internal tool with no import pipeline; bulk multi-select actions and an "aging" dashboard
were skipped because there's no write-back workflow or due-date concept in the underlying analyst
SQL to build them on honestly.

**Backend routes now fully wired to the frontend** (built in round 1, left unwired until this round):
- `GET/POST/DELETE /api/bulk-checker/saved-searches` - Saved Searches dropdown above.
- `GET /api/bulk-checker/trend` - Trend context line above.

**Still backend-only, no frontend UI** (out of scope for this round - no clear UI need identified
yet):
- `POST /api/bulk-checker/bulk-detail` - the same bill-detail query run once per selected account
  and concatenated, so several accounts can be exported together (`bulk_checker.MAX_BULK_ACCOUNTS`
  = 50 at a time).

**Not yet live-verified** against the tunnel DB - the query text was ported and unit-tested
(`tests/test_bulk_checker.py`, SQL-text-only, no DB) but needs a real run through the UI once the
local server is restarted (Python changes - `web/server.py`, `app/core/bulk_checker.py`,
`app/db/bulk_checker_db.py`, `web/menu_access.py` - need an actual process restart to take effect;
the static `index.html`/`app.js` changes don't).

## Performance notes

### DIFF DATES Anomaly Batch: connection reuse + live progress/rate (2026-09-13)

RJ reported the Batch/Multi-NISS page on the DIFF DATES Anomaly tab felt slow and asked for a
different approach, plus a progress readout (processed/pending/percent/items-per-second).

**Root cause.** Every NISS in a batch runs ~6 queries (detect, correct-date, item-to-bill, XML
lookup, anomalous, item-status), and `app/db/mssql.py`'s `run_query`/`get_table_columns` opened
and closed a brand-new SQL Server connection for *every single call*. That's the right default
for every other page's one-off queries, but RJ connects through a local tunnel, so the connection
**handshake** - not the query itself - dominates. A 50-NISS batch was paying that handshake cost
roughly 300 times over.

**Fix - share one connection per batch job.** `app/db/mssql.py` gained
`reuse_connection(conn_cfg)`, a context manager (built on `threading.local()`, since each batch
job runs on its own background thread) that opens one connection and makes every
`run_query()`/`get_table_columns()` call on that thread transparently reuse it for the life of the
`with` block - `web/batch_jobs.py`'s per-NISS query call sites needed zero changes. It self-heals
too: if the tunnel drops mid-batch, a cheap `SELECT 1` health check tells a merely-slow connection
from a genuinely dead one, and only a dead one triggers a single reconnect-and-retry instead of
failing every remaining NISS in the batch. `web/batch_jobs.py`'s `_run_batch` now wraps the whole
job (the up-front audit-column schema check plus the entire per-NISS loop) in
`with mssql.reuse_connection(conn_cfg):`.

**Progress + rate reporting.** `BatchJob` gained `started_at_utc`/`finished_at_utc` timestamps
(set when the background thread actually starts running, and when it reaches a terminal status),
both exposed through `to_public_dict()`. The frontend (`app.js`) computes elapsed time,
processed/pending counts, percent complete, and items-per-second from those timestamps plus the
existing `processed`/`niss_total` fields - no new server-side math needed. The Batch tab now shows
a thin progress bar plus a 4-card KPI strip (Processed / Pending / Complete % / Rate) that appears
once the job actually starts and updates on every poll.

**Test coverage.** New `tests/test_mssql_reuse.py` (7 tests) covers `reuse_connection` in
isolation: normal reuse across many queries, the self-healing reconnect-and-retry path, that a
genuinely bad query on a healthy connection is *not* retried, and that the non-reused path is
unchanged. `tests/test_batch_jobs.py` gained two tests for the new timestamp fields. Every
existing batch integration test in `tests/test_web_api.py` fakes `mssql.run_query`/
`get_table_columns` wholesale but never touched `mssql.reuse_connection` directly - since
`_run_batch` now calls it directly, those tests needed a `reuse_connection` no-op stand-in
(`_noop_reuse_connection`) added alongside each of the three batch-fixture monkeypatch sites, so
they never attempt a real connection to the fake test config's `"localhost"`.

**Live-verify this one after your next restart** - `app/db/mssql.py` and `web/batch_jobs.py` are
Python files, so the connection-reuse speedup needs a fresh server process before it's testable
against the real tunnel DB.

### Detect All / Single NISS: clearer "Needs status advance" label, and a real removal-vs-reconnection breakdown for "All cycle" (2026-09-13)

RJ flagged that "Needs status advance" wasn't clear, and asked whether the "All cycle" filter's
"No" means only removal-type readings, or reconnection readings too - then asked for the actual
breakdown to be implemented, in both Single NISS ("individual") and Detect All.

**"Needs status advance" -> renamed and explained.** This flag means an item-to-bill's
`GCCOM_ITEMS_TO_BILL.STATUS` is still `STTOBILL00` ("pending") and hasn't been advanced to
`STTOBILL01` yet - Generate Cleanup Script performs that one-time move for whatever's checked. The
column header, filter label, filter options, and the KPI card are all reworded to say this
directly ("Status still pending (STTOBILL00)?" / "Billing status still pending?") instead of the
unexplained "Needs status advance", with a full tooltip for anyone who wants the exact mechanics.

**"All cycle" "No": confirmed live, not guessed.** Queried `OUC_COMMON_ADMIN.GCGT_RE_READING_TYPE`
directly through the app's own Workspace query runner (server restarted and reachable by then) -
the full table, all 16 rows:

| Code | Meaning | | Code | Meaning |
|---|---|---|---|---|
| TIPTL00001 | Installation | | TIPTL00010 | Disconnection |
| TIPTL00002 | **Removal** | | TIPTL00011 | **Reconnection** |
| TIPTL00003 | Cycle | | TIPTL00012 | Prepayment |
| TIPTL00004 | Control | | TIPTL00014 | Prepayment Control |
| TIPTL00005 | Direct Connection | | TIPTL00015 | Net Adjustment |
| TIPTL00006 | Out Of Cycle | | TIPTL00016 | Credit Adjustment |
| TIPTL00007 | Usage Adjustment | | TIPTL00017 | Distribution |
| TIPTL00009 | Off Season Adjustment | | TIPTL00018 | Sale of Water |

`CYCLE_READING_TYPES` (what makes `ALL_CYCLE = 1`) is `TIPTL00003`/`TIPTL00005` - Cycle and Direct
Connection only. So the answer to RJ's question: **"No" includes Reconnection (TIPTL00011) just as
much as Removal (TIPTL00002)** - it's a catch-all across the other 14 codes above, never scoped to
just one. Side-finding worth flagging: `READING_TYPE_ORPHAN_USAGE` (TIPTL00011), the code Part 6's
own cleanup rule already singles out for special handling, turns out to actually be the
**Reconnection** type by this lookup - its "orphan usage" name in the code was always just this
module's own functional label for what Part 6 does with it, not its real business meaning.

**The actual breakdown, implemented, both places RJ asked for it:**
- *Single NISS* (`app/core/date_anomaly.py`'s `build_detect_query`) - each anomalous reading now
  gets a `READING_TYPE_DESC` column via a `LEFT JOIN` to `GCGT_RE_READING_TYPE`, plus an
  `IS_CYCLE_READING` bit. The Detect table's new "Reading Type" column shows the real word
  ("Removal", "Reconnection", "Cycle", ...) per reading, with a non-cycle one visually flagged
  (orange `.badge-noncycle` pill).
- *Detect All* (`build_detect_all_anomalies_query`) - a new `NON_CYCLE_READING_TYPES` column, a
  correlated subquery (`STUFF` + `FOR XML PATH` - the broadly-compatible SQL Server string-concat
  idiom, not `STRING_AGG`, since the SQL Server version here isn't confirmed to be 2017+) that
  lists the *actual* distinct non-cycle type name(s) linked to that item, comma-separated (e.g.
  "Removal, Reconnection"), blank when All Cycle is Yes. Shown as a new "Non-cycle type(s)" table
  column (same orange pill styling) and included in both the CSV and the server-built `.xlsx`
  export.

Server-side change this time (`app/core/date_anomaly.py`, `web/server.py`), not just static files -
**needs a server restart** before the new columns are live-testable, same as the batch fix above.
Tests: `tests/test_date_anomaly.py` gained coverage for both new query shapes; `tests/test_web_api.py`
gained `test_date_anomaly_detect_includes_reading_type_description`,
`test_date_anomaly_detect_all_returns_non_cycle_reading_types`, and a
`..._blank_when_column_missing` degrade-gracefully counterpart, plus the existing xlsx-export
shape tests were updated for the renamed/added columns.

### DIFF DATES correction script: strip the removed reading's own `<reading>` block from XML (2026-09-13)

RJ: "in the update of the xml for diff date, we need to remove the section of the non cycle that
we are removing sample: `<reading><idReading>1045434621</idReading></reading>` but only for the
idReading that we are deleting in reading item to bill."

Part 6 of `build_correction_script` already `DELETE`s a non-cycle (Reconnection/`TIPTL00011`)
reading's `GCCOM_READINGS_ITEMSTOBILL` link and resets the reading itself. What it didn't do until
now: once that link is gone, the reading no longer belongs to the bill, but its own
`<reading><idReading>...</idReading></reading>` block was still left sitting in
`GCCOM_ITEMS_TO_BILL_XML.XML_TO_BILL` - the XML and the relational data would disagree about which
readings the bill actually covers.

**New:** `remove_reading_nodes(xml_text, id_readings)` in `app/core/date_anomaly.py` - parses the
XML (same namespace-agnostic-by-local-name approach as `patch_xml_dates`), finds every `<reading>`
element whose `<idReading>` child matches one of the given ids, and removes *only those* from the
tree (every other `<reading>` block, including ones for readings that stay linked, is left
untouched). Matches by string comparison (an id might come back from the DB driver as int, string,
or Decimal - a strict type check would silently match nothing). Standard-library `ElementTree` has
no `.getparent()` like lxml does, so a parent map is built up front to actually detach a matched
element from its enclosing node.

**Wired into Part 4, not a separate step:** `build_correction_script` now computes `orphan_ids`
(Part 6's list) up front, maps each one to the item-to-bill/XML document(s) it's linked to (via the
same pre-deletion `item_to_bill_map` Part 2 already uses - the `DELETE` hasn't run yet at
script-generation time), and for any XML document affected, strips the matching `<reading>`
block(s) on the *same* parsed tree `patch_xml_dates` already patched the dates on - so each
`GCCOM_ITEMS_TO_BILL_XML` row still gets exactly one `UPDATE`, not two competing ones. The
statement's own comment says what happened either way, e.g. `-- XML 500: updated node(s): initDate,
readingFromDate; removed <reading> node(s) for id_reading [101]`. If an orphan reading's `<reading>`
block isn't actually found in its XML (shouldn't normally happen, but data doesn't always agree
with itself), that's surfaced as a warning rather than silently doing nothing.

No caller changes needed - `web/server.py`, `web/batch_jobs.py`, and the desktop app's
`app/ui/main_window.py` already pass `item_to_bill_map`/`orphan_usage_id_readings` into
`build_correction_script` (see the earlier Part 6 round), so this activates automatically
everywhere a correction script is generated: Single NISS, Batch, and Detect All's
Generate-for-Selected (which delegates to Batch).

Tests: `tests/test_date_anomaly.py` gained 8 unit tests for `remove_reading_nodes` in isolation
(matching one/multiple ids, string-vs-type matching, unmatched ids left alone, malformed XML,
namespaced XML, independence from `patch_xml_dates`) plus 3 integration tests through
`build_correction_script` itself (the matching reading's block disappears while a sibling one
survives; an orphan reading linked to a *different* item's XML doesn't touch this one; a missing
expected `<reading>` block surfaces as a warning).

Two more things were fixed after early testing showed the app feeling laggy, both around loading
query results into the grid (and the freeze that caused right after):

- **Column auto-sizing.** Every query run used to call tksheet's built-in "size columns to fit
  their content" routine, which measures every cell in every row through a real Tk font-metrics
  call - on a few hundred/thousand-row result that's a few hundred milliseconds to multiple
  seconds, running synchronously on the UI thread (nothing to background - the grid can't be
  shown until it's done), which is what made both "run a query" and "the app in general right
  after" feel slow. It's replaced with a much cheaper estimate: one reused, hidden canvas text
  item (the same trick tksheet uses internally, just applied more sparingly) measuring a capped,
  evenly-spaced sample of up to 300 rows per column instead of all of them. Measured in testing:
  a 20,000-row/20-column result went from ~2.8s to ~0.2s. Typing a longer value into a cell later
  still grows that column to fit, same as before - the cap only applies to the initial sizing.
- **Matplotlib's import cost.** The Dashboard's charts use matplotlib, whose import alone can
  take half a second or more. It used to be imported the moment the app started (whether or not
  you ever open the Dashboard), delaying the window's first appearance every single launch.
  It's now imported lazily, the first time you actually open a Dashboard.

If it's still slow on your machine after pulling this update, the next thing worth trying is
switching `build.bat` from `--onefile` to `--onedir` - onefile re-extracts the whole bundled app
to a temp folder on every launch (and antivirus tools often rescan that on-launch extraction),
which can make startup noticeably slower with matplotlib/ttkbootstrap's larger payload; onedir
trades "one .exe you can copy anywhere" for "a folder you copy as a whole" in exchange for
skipping that per-launch extraction. Say the word and I'll make that switch.

### DIFF DATES correction script: fixed a real bug - the XML UPDATE was targeting the wrong row (2026-09-13, same day)

RJ caught this live: "you are updating using id_item_to_bill, you need to get first the id_xml
from gccom_item_to_bill and update with that id." He was right, and it was a real, pre-existing
bug, not just a wording issue.

**What was wrong:** since the very first Diff Date Anomaly round, `date_anomaly.py` assumed
`GCCOM_ITEMS_TO_BILL_XML.ID_XML` was the SAME value as `GCCOM_ITEMS_TO_BILL.ID_ITEM_TO_BILL` - the
functional spec's original example query filtered `ID_XML` directly by a value already known to be
an item-to-bill id, with no join shown, so that was the working assumption (flagged from day one as
unverified). It was wrong. The real schema (confirmed in `docs/db_schema_reference.md`'s live FK
list) has `GCCOM_ITEMS_TO_BILL.ID_XML -> GCCOM_ITEMS_TO_BILL_XML.ID_XML` - a real foreign-key column
on `GCCOM_ITEMS_TO_BILL` that has to be looked up first. Every `UPDATE ... WHERE ID_XML = ...` this
tool ever generated was targeting the wrong row (or no row at all) whenever an item's real `ID_XML`
differs from its own `ID_ITEM_TO_BILL` - which, going by the item ids seen in testing so far, looks
like the normal case, not an edge case.

**Fix:** a new `build_item_xml_id_query(id_item_to_bills)` in `app/core/date_anomaly.py` runs
FIRST - `SELECT ID_ITEM_TO_BILL, ID_XML FROM GCCOM_ITEMS_TO_BILL WHERE ID_ITEM_TO_BILL IN (...)` -
and its result (`item_to_xml_map: dict[item_id] -> real id_xml`, skipping any NULL `ID_XML`) feeds
`build_xml_lookup_query` instead of the item ids themselves. `build_correction_script` gained a new
`item_to_xml_map` parameter and Part 4 now resolves each item-to-bill id's real `ID_XML` through it
before touching `GCCOM_ITEMS_TO_BILL_XML` at all - an item with no `ID_XML` (NULL column) or whose
`ID_XML` has no matching row gets a warning and no Part 4 statement, instead of a guess. Wired into
all three surfaces that build a correction script: `web/server.py` (Single NISS resolve/generate),
`web/batch_jobs.py` (Batch, and Detect All's Generate-for-Selected which delegates to it), and the
desktop app's `app/ui/main_window.py`. 5 new tests in `tests/test_date_anomaly.py` (the new query
builder, and a dedicated case proving the UPDATE targets the real `ID_XML` - 9001 - not the item id
- 500 - plus the two "can't resolve" warning paths); `tests/test_web_api.py`'s Date Anomaly fixtures
updated to answer the new lookup query (defaulting item id == id_xml so existing tests didn't need
rewriting, since the fixture's whole point is to isolate what each test is actually checking).

**Also added, same message:** a finer non-cycle breakdown filter on the Detect All page - "Cycle
reads only" became "Cycle / non-cycle composition" with four new options (Removal only,
Reconnection only, both, or neither) alongside the existing Cycle-only/any-non-cycle choices -
substring-matched against the existing `non_cycle_reading_types` column text, no new query needed.

### DIFF DATES correction script: fixed a second real bug - the "correct date" could be the wrong reading when two tie on billing period (2026-09-14)

RJ caught this live too, on NISS `20022221-101`: "why detected the correct date as 2026-03-09
00:00:00 where it should be 26/03/2026."

**What was wrong:** `build_correct_date_query` picks the single reference date to apply to every
anomalous reading via `SELECT TOP 1 ... ORDER BY r.ID_BILLING_PERIOD DESC` - but that `ORDER BY` has
no tiebreaker. When more than one reading shares the same (highest) `ID_BILLING_PERIOD` and is also
`READ_STATUS = 7000STSRED` (correctly billed), SQL Server's `TOP 1` can return *either* one - there's
no guaranteed order for ties. Confirmed live: NISS `20022221-101`'s billing period `10000000232` had
TWO correctly-billed readings - one Removal-type (`TIPTL00002`) dated 2026-03-09, and one Cycle-type
(`TIPTL00003`) dated 2026-03-26 (the anomalous reading itself is also Cycle-type) - and the query was
returning the earlier, wrong one.

**Fix:** added `r.READING_DATE DESC, r.ID_READING DESC` as secondary/tertiary sort keys, so "the most
recent correctly-billed reading" (the spec's own wording) means literally the reading with the latest
`READING_DATE` among the tied rows, with `ID_READING` as a final purely-deterministic tiebreak if even
the date ties. No caller changes needed - every surface (Single NISS, Batch, desktop) calls this one
query builder. New test in `tests/test_date_anomaly.py` asserting the full `ORDER BY` clause.

**Worth flagging:** this bug could have silently applied the wrong correct-date to any NISS whose
correctly-billed history happens to have two readings tied on the same billing period - not just
`20022221-101`. Any correction script generated before this fix, for a NISS where that's possible,
is worth a second look.

### DIFF DATES correction script: fixed a third real bug - billing-period-first sort skipped a later, correctly-billed removal reading (2026-09-15)

RJ caught this live too, on NISS `10328684-101`: "we did not consider billed removal reading as
correct previous billed reading, the correct date should be 30/07/2026."

**What was wrong:** the 2026-09-14 fix above sorted `ORDER BY r.ID_BILLING_PERIOD DESC, r.READING_DATE
DESC, r.ID_READING DESC` - billing period first, date only as a tiebreaker *within* the same period.
That assumes `ID_BILLING_PERIOD` always increases with `READING_DATE`, which isn't true across a
removal/reinstall: confirmed live, this NISS's billing period `10000000235` held a billed Removal
reading dated **2026-07-30**, while the higher-numbered period `10000000236` held a billed Cycle
reading dated only 2026-07-22. Sorting by billing period first picked period 236's earlier-dated
reading over period 235's later, correctly-billed removal - the opposite of "most recent."

**Fix:** flipped the sort priority to `ORDER BY r.READING_DATE DESC, r.ID_BILLING_PERIOD DESC,
r.ID_READING DESC` - `READING_DATE` is now the primary key, matching "most recent correctly-billed
reading" literally, with billing period and reading id kept only as tiebreakers for same-date ties
(preserves the 2026-09-14 fix's own case). Verified live both ways: the old order returned
2026-07-22 (wrong), the new order returns 2026-07-30 (RJ-confirmed correct). No caller changes
needed - same shared query builder. Test updated in `tests/test_date_anomaly.py`.

**Worth flagging:** same caveat as the 2026-09-14 fix - any correction script generated before this
one, for a NISS whose recent billing periods aren't in strict date order (removals/reinstalls are
the known trigger), is worth a second look.

## Bill Issuance Validator (new, 2026-09-15)

New top-level page (sidebar: **Bill Issuance Validator**, 🧾). Finds accounts whose next
Electricity/Water bill is stuck behind a Rate bill still being put to collection - a real,
recurring billing-pipeline bottleneck, not a data-quality bug like DIFF DATES Anomaly.

**RJ's own starting query and rules** (verbatim, 2026-09-15):

```sql
select distinct pf.id_payment_form, pf.reference, nt.update_date
from gccom_notice_tmp nt
join gccom_bill b on b.id_bill = nt.id_bill
join gccom_payment_form pf on pf.id_payment_form = b.id_payment_form
where nt.cod_status = '5000NOTEMP'
  and b.billing_status = 'ESTFAC0012'
order by nt.update_date;
```

"base on this, I wan to get all records where it has only 1 recored for the billing period and the
id_offered_service is 176, and using the same id_payment_form, check the table gccom_bill with
id_offered_service = 1 or 19 and the billing_period is 1 more than our bill with 176 id_offered
service, next the status of the bill on the + 1 id_billing_period should be ESTFAC0015."

**What each code means**, confirmed live against `GCCOM_BILL_STATUS` and
`GCCOM_COMPANY_OFFERED_SERVICE` before building anything: `ESTFAC0012` = "En proceso de puesta al
cobro" (bill still being issued); `ESTFAC0015` = "En espera de otros servicios" (bill waiting on
another service's bill) - literally the system's own "I'm stuck on a dependency" flag; offered
service `176` = "Rate", `1` = "Electricity", `19` = "Water".

**The full chain** (`app/core/bill_issuance_validator.build_stuck_bills_query`): start from RJ's own
query (pending notice + bill still issuing), narrow to accounts whose billing period has **exactly
one** `GCCOM_BILL` row and that row is the Rate (176) bill, then look up the SAME account's
Electricity/Water bill for the **next** billing period (`+1`) and keep only the ones still sitting
at `ESTFAC0015`.

**No duplicates (RJ, 2026-09-15): "i dont want duplicates, if you find ele, stop otherwise if it is
not found check water."** An account whose next period has BOTH Electricity and Water stuck used to
surface as two rows; it now surfaces as exactly one, via `ROW_NUMBER() OVER (PARTITION BY account,
period ORDER BY <Electricity first>)` keeping only rank 1 - Electricity wins whenever it's itself
one of the stuck rows, Water only shows up when Electricity isn't.

**Verified live:** of ~3,800 accounts matching RJ's own starting query, ~880 have exactly one bill
in their period and it's a Rate bill, and (after the Electricity-first dedupe) ~593 rows - one per
account, zero duplicates - match the full chain: 576 Electricity-preferred, 17 fell back to Water.
Exact counts drift slightly run to run (live production data), the one-row-per-account shape is
what's guaranteed.

**Page:** a single **Scan for Stuck Bills** button runs the query system-wide (capped at 2,000 rows,
`BILL_ISSUANCE_DEFAULT_LIMIT`), a KPI row summarizes accounts blocked / Electricity blocked / Water
blocked (Electricity OK), the table is click-to-sort on every column (same convention as Hierarchy
Analysis), and **Export CSV** downloads whatever's currently sorted/visible. No filters or drill-down
yet - the flat result set already carries both the blocking (Rate) bill and the blocked (next-period)
bill's ids - happy to add either if it turns out to be needed day-to-day.

**API:** `POST /api/bill-issuance/detect` (stateless, same shape as `/api/hierarchy-analysis/detect`
- no request body, re-runs the query fresh every call). Menu id `billissuance`, same per-role
visibility control as every other page (Settings > Menu Access).

**Restructured into an in-page sub-nav (2026-09-15):** the page now opens with a tab bar (same
`.da-subnav` idiom as DIFF DATES Anomaly), with the feature above living under **Case 1 - Prev Month
Rate Only**, to make room for further account-level "billing didn't complete cleanly" patterns.

### Case 2 - Terminated Account Period Mismatch (new 2026-09-15, redesigned 2026-09-16/17)

RJ's own follow-up request (verbatim): accounts where every `GCCOM_CONTRACTED_SERVICE` row is
Terminated, but the account still has bills whose `ID_BILLING_PERIOD` doesn't agree with each other.
RJ's own worked example, account `342702`: 3 such bills - 2 at period 236 (Water, Sanitary), 1 at
period 237 (Electricity).

**Redesign (2026-09-16/17), RJ's own words:** "mostly this will be the final bill for each service,
so we need to be sure that all service has bills in invoicing status, having the same billing date as
the termination date, or the bill is in status invoiced but also have the same termination date as
the billing date of gccom_bill... I need a filter for this cases where the bill is already invoiced
and having same termiantion date." Plus: "the idea is i only want to see the accounts, maybe its a
drill down to show the bills... the filter is for me to know the cases where it is complete only that
the other service bills are already invoiced." Three business-rule decisions confirmed with RJ:
termination date = `GCCOM_CONTRACTED_SERVICE.END_DATE` (confirmed live - matches a real terminated
service's bill `BILLING_DATE` exactly; `DROP_DATE` does not, it trails by ~1 day); target period =
`MAX(ID_BILLING_PERIOD)` among the account's own matched final bills; and the UI groups by account
(one row per account) with a drill-down for per-service detail and a Complete/Needs-action filter.

**The query** (`app/core/bill_issuance_validator.build_terminated_period_mismatch_query`): for every
Terminated service (optionally scoped to the last `days_back` days by `END_DATE` - 60 by default),
find its own final bill - the `GCCOM_BILL` row for that same service (joined on
`ID_CONTRACTED_SERVICE`, not `ID_PAYMENT_FORM`+`ID_OFFERED_SERVICE`) dated exactly its termination
date and either invoicing (`ESTFAC0012`) or invoiced (`ESTFAC0005`). A service with no such bill at
all is itself flagged `NEEDS_UPDATE` (nothing to align, but worth investigating). Target period is
`MAX(ID_BILLING_PERIOD)` among an account's matched final bills; `ACCOUNT_HAS_ISSUE` rolls that up
per account for the Complete filter. Only accounts where every service is Terminated are returned.
`web/server.py` groups the per-service rows into one object per account for the UI.

**Performance note - a real, significant bug found and fixed this round.** Every shape of this query
(the original UNION/NOT EXISTS version, and two different rewrites of the 2026-09-17 redesign,
including one already joining on the correctly-indexed `ID_CONTRACTED_SERVICE`) timed out at the
app's 120s cap. The cause wasn't the query shape at all: `app/core/sql_format.py`'s
`format_sql_literal` rendered every string literal as `N'...'` (nvarchar), but every status/code
column this app filters on (`GCCOM_BILL.BILLING_STATUS`, `GCCOM_CONTRACTED_SERVICE.STATUS`, etc. -
confirmed live via `sys.columns`) is plain `varchar`. Comparing a `varchar` column to an `N'...'`
literal makes SQL Server implicitly `CONVERT()` the column to compare them, which silently disables
index seeks on every index leading with that column - regardless of how well-designed the join
otherwise is. Fixed by changing `format_sql_literal` to emit plain `'...'` (safe either way - it
still matches correctly against genuinely `nvarchar` columns, it just doesn't force a conversion on
the `varchar` ones this app actually has). This is a **project-wide fix**: every query builder that
goes through `format_sql_literal` benefits, not just this one - it's the most likely real cause behind
other slow/timing-out queries in this app (see the DIFF DATES Batch performance task). Live-confirmed
before/after on the exact same query shape: `N'...'` literals - 120s timeout; plain `'...'` literals -
~6-8s.

**Verified live** (60-day default window, 2026-09-17): a 6-month window returned 94,218 terminated-
service rows across 27,166 accounts, 16,138 of them needing action, in ~8s. The 60-day default keeps
a normal scan well under the row cap so results aren't truncated mid-account; RJ can widen the lookback
via the UI dropdown (14/30/60/180 days or All time) or the API's `days_back` param. Exact counts drift
run to run since this is live production data.

**Page (Case 2 tab):** **Scan for Mismatches** runs the query (capped at 2,000 rows,
`TERMINATED_PERIOD_DEFAULT_LIMIT`), a KPI row summarizes accounts/bills involved and how many need an
update, the table is click-to-sort with orange-highlighted rows for `NEEDS_UPDATE = Yes`, and
**Export CSV** downloads whatever's currently sorted/visible. A **Generate Update Script** button
(one `UPDATE GCCOM_BILL SET ID_BILLING_PERIOD = <target>` + audit-column statement per bill needing
it, same header/footer/clean-script conventions as DIFF DATES Anomaly's correction scripts) re-runs
the detection query fresh right before generating rather than trusting the last scan - checking
specific rows in the table scopes the script to just those accounts; leaving nothing checked
generates for every flagged account. Every generated script is recorded to Analysis History
(`script_history.KIND_BILL_ISSUANCE`), same as every other script this app produces.

**API:** `POST /api/bill-issuance/case2/detect` (stateless, no request body) and
`POST /api/bill-issuance/case2/generate` (`id_payment_forms: string[]` to scope, empty = every
flagged account; `program`, `clean` - Editor/Admin only, same `require_editor` gate as every other
Generate route).

**Further scoping + design pass (2026-09-17, later same day).** RJ, verbatim: "for the invoicing
validator the color is not good, make it more modern design, also we are only checking where the
accounts exists in gccom_notic_tmp where it is in status pending validation, add the filters and
sort." Three changes:

- **Business-rule scoping.** `build_terminated_period_mismatch_query`'s `terminated_services` CTE
  now requires an `EXISTS` match against `GCCOM_NOTICE_TMP` for the same account with
  `COD_STATUS = '5000NOTEMP'` - confirmed live via `GCCOM_NOTICE_TMP_STATUS` that this code means
  "For validation", the same "pending" status Case 1 already keys off. `GCCOM_NOTICE_TMP` has its
  own `ID_PAYMENT_FORM` column with a supporting index (`IDX_GCCOM_NOTICE_TMP_02` on
  `(ID_PAYMENT_FORM, COD_STATUS)`), so this is a plain indexed `EXISTS`, not a join through `ID_BILL`
  like Case 1 needs. This is a real scoping rule, not cosmetic: live-confirmed on the 60-day window,
  9,593 terminated accounts narrows to 1,217 with a pending-validation notice - most terminated
  accounts have nothing pending review at all.
- **Modernized colors, scoped to this page.** The "How this works" banners on both Case 1 and Case 2
  moved from the shared `.warning-banner` (an olive/amber "caution" look that was a semantic mismatch
  for a purely informational callout) to a new `.biss-info-banner` in the app's own accent blue.
  Case 2's "Needs action" row highlight moved off `.row-multi-period` (borrowed from an unrelated Date
  Anomaly concept, a heavier/muddier orange) onto a new dedicated `.row-needs-action` class - same
  lighter-pastel-background + colored-left-border shape as the app's other semantic row classes
  (`.row-not-billed`, `.row-checking-period`, `.row-primary-only`), in amber to match the KPI card's
  own "Accounts needing action" styling. Both cases' KPI cards got the Dashboard's colored top-accent-
  bar treatment (amber for needs-action, green for complete, blue for services/electricity/water).
- **Search filter.** Case 2 already had sortable column headers; added a plain substring search box
  (`#biss2-search`, filters by account reference) alongside a proper 3-way status filter (see below)
  - same client-side, re-query-free convention as Detect All's own search box.
- **Status filter.** The old single "Show Complete accounts too" checkbox became a `#biss2-status-
  filter` dropdown: Needs action only (default) / Complete only / All - RJ's own words, "I need to
  have a filter to see the complete one, or to see only the ones with missing."

**A real false-positive found and fixed the same day.** RJ flagged account `1076362704`
(`ID_PAYMENT_FORM` 3134) as wrongly included, verbatim: "where there is no bill in notice tmp with
status pending validation and bill is in status invoicing." Investigated live: the account DOES have
a `GCCOM_NOTICE_TMP` row with `COD_STATUS = 5000NOTEMP` - but that notice's own linked bill
(`nt.ID_BILL` -> `GCCOM_BILL` 1072467931) is `ESTFAC0007` ("Anulada" / voided), not `ESTFAC0012`
(invoicing). A pending-validation notice pointing at a bill that's since been voided isn't a live
"needs review" signal. Fixed by joining `GCCOM_NOTICE_TMP` to `GCCOM_BILL` on `ID_BILL` and requiring
the linked bill still be `ESTFAC0012` - the same combined "notice pending + bill invoicing" pattern
Case 1 already uses, just not carried over to Case 2's first pass. Live-confirmed: narrows the 60-day
window further, from 1,335 accounts (notice-status-only) to 1,064 (notice + bill still invoicing);
account 3134's own match count against the tightened check is 0.

**Row redesign + account copy button (2026-09-13, same-day follow-up).** RJ, verbatim: "its difficult
to copy the account, also can you use a different look and feel, a modern one where each row is
clearly recognized the design is so bad." The previous design toggled the account's row open/closed
on click of the number itself, with no way to grab just the account for pasting elsewhere - and the
row highlight was a single flat amber wash across every cell, easy to lose track of where one row
ended and the next began. Redesign, scoped entirely to `#biss2-table` (Case 1 and every other
`.data-grid` in the app keep their previous look):

- **Copy button.** Each account number now has its own copy button (`.biss2-copy-btn`) next to it -
  `biss2CopyAccount()` tries `navigator.clipboard.writeText()` first, falls back to a hidden-textarea
  `execCommand("copy")` if that's unavailable or denied (some embedded/kiosk browser contexts block
  the async Clipboard API outright even for a genuine click), and flashes a checkmark/X on the button
  itself for 1.2s as feedback. `stopPropagation()` keeps the click from also triggering row-expand.
- **Real per-row separation.** Rows get their own bottom border, generous padding, and a hover
  background instead of relying purely on a background-color wash to read as distinct rows.
- **Status pills.** Plain "Needs action"/"Complete" text became rounded pill badges
  (`.biss2-status-pill`, amber/green) matching the KPI cards' own colors, both in the account rows and
  ("Needs update"/"OK") in the per-service drill-down rows.
- **Monospace account number.** `.biss2-account-num` uses a monospace font stack so the digits are
  easier to scan and compare at a glance.

Live-verified in-browser: toggling a row's expand/collapse still works via the account number or the
chevron, is fully decoupled from the copy button, and the copy button's clipboard-write/fallback/visual
-feedback logic all run correctly (confirmed via DOM inspection - the automated browser tool's own
script-dispatched clicks don't carry real user-activation, so clipboard permission is denied in that
harness specifically; a genuine mouse click from RJ carries user-activation and should succeed via the
primary `navigator.clipboard.writeText()` path in a normal browser tab).

**Real bug fixed: exact-datetime join was silently mis-flagging most accounts (2026-09-13, same
day).** RJ flagged account REFERENCE `1059650711`, verbatim: "check account 1059650711, it has all
the service bill on the termination date, by the way we need cycle bills TFGEN0001 something in
bill_type of gccom_bill, the only issue is that it is in a different billing period and its already
issued, so this account should be marked ok, then tagged as complete with other bill invoiced in
another billing period." Investigated live and found two compounding issues:

- **The final-bill join compared full datetimes, not just dates.** `GCCOM_CONTRACTED_SERVICE.END_DATE`
  can carry a non-midnight time-of-day component (this account's Rate/176 service: `2026-08-30
  19:45:30`), while `GCCOM_BILL.BILLING_DATE` is always midnight - so the old `b.BILLING_DATE =
  ts.END_DATE` equality could never match that service's real final bill at all. Confirmed this isn't
  a one-off: ~59% of Rate/176 terminations in a 60-day sample carry a non-midnight `END_DATE`. Fixed
  by comparing DATE only, via a `>=` / `< DATEADD(DAY, 1, ...)` range on the un-wrapped
  `BILLING_DATE` column rather than a `CAST()` on it - keeps any index on `BILLING_DATE` sargable,
  the same lesson as the earlier `N'...'`-literal performance fix.
- **An already-invoiced bill in a different period isn't a live problem.** Once date-matched, this
  account's Rate service's real final bill (period 236) turned out to already be
  `BILL_STATUS_INVOICED` (`ESTFAC0005`) while the account's other 3 services landed at period 237
  (still `BILL_STATUS_ISSUING`/`ESTFAC0012`). RJ's own call: an already-issued bill has gone out to
  the customer and "correcting" its period now would be pointless - and the generated UPDATE script
  could never safely have targeted it anyway. `NEEDS_UPDATE` now only fires on a period mismatch when
  the bill is still `ESTFAC0012` (not yet finalized); an already-`ESTFAC0005` bill in a different
  period is accepted as-is.
- **Added a `BILL_TYPE = 'TFGEN00001'` requirement** to the final-bill match per RJ's explicit ask
  (`GCCOM_BILL.BILL_TYPE`, confirmed live via `OUC_ADMIN.GCCOM_GENERABLE_BILL_TYPE`: `TFGEN00001` =
  "Contracted Service Bill", the regular/cycle type, vs. ~13 other `TFGEN1xxxx` one-off charge types
  like deposits and reconnection fees) - a defensive correctness fix so a one-off charge bill sharing
  the termination date can't be mistaken for the real final bill.

**Live-confirmed impact, same 60-day window:** total account count is unchanged (963 - the
notice-pending scoping wasn't touched), but the Complete/Needs-action split flips dramatically: from
946 needing action / 17 Complete to **344 needing action / 619 Complete**. The exact-datetime bug
alone was silently mis-flagging the large majority of these accounts - not because their billing was
actually broken, but because the query itself couldn't see their real final bill. Account 1059650711
itself: all 4 services now show `NEEDS_UPDATE = 0`, confirmed live.

## Bill Issuance Validator Case 2: missing Rate bill -> anomaly INSERTs (2026-09-30)

RJ: "For Case 2, I need a new update script for those account that needs
action, if the problematic bill is rate and no bill found we need to insert
anomaly AND DETECTED ANOMALY" (RJ supplied both INSERTs).

- Case 2's Generate script now also covers flagged services with
  ID_OFFERED_SERVICE 176 (Rate) and no bill on the termination date
  (previously skipped with a warning). Per such service:
  `DECLARE @ID_ANOMALOUS_n = NEXT VALUE FOR OUC_ADMIN.SEC_GCCOM_ANOMALOUS1` (RJ corrected the schema from OUC_COMMON_ADMIN),
  then RJ's `GCCOM_ANOMALOUS` INSERT and his `GCCOM_DETECTED_ANOMALY`
  INSERT (which uses @ID_ANOMALOUS_n). Program `MISSING_RATE_BILL_TERRMI`,
  user `RMA`. Run the script as one batch.
- Filled values: ID_BILLING_SERVICE = latest
  `OUC_COMMON_ADMIN.GCCOM_BILLING_SERVICE` row for the Rate contracted
  service; BILLING_DATE and DETECTION_DATE = termination date
  (`GCCOM_CONTRACTED_SERVICE.END_DATE`, date part); LAST_BILLING_DATE =
  BILLING_DATE of the service's latest **Invoiced (ESTFAC0005)** bill dated
  on/before the contract END_DATE, not a Credit Note (TIPFAC0011) - RJ
  follow-up: "only up to the contract end date, where status is invoiced",
  **plus 1 day** (RJ, same day: "the last_billing_date should be + 1";
  e.g. last invoiced bill 2026-08-31 -> LAST_BILLING_DATE '2026-09-01').
  Live: accounts 120753 / 149009 went from 2026-09-30 (Compensated bills
  after termination) to 2026-08-31.
- Billing service: the non-Cancelled one is preferred (BILL_SERV_STATUS
  ESTSF00000 = Cancelled). Live: 43 contracted services have 2 billing
  services, all Sanitary (190), e.g. contracted service 20821455 (account
  110239292): 20821439 Cancelled + 21020899 Drop -> 21020899.
- Warnings in the script header: no Invoiced previous bill
  (LAST_BILLING_DATE NULL) or no billing service (skipped).
- Detect query now also returns ID_CONTRACTED_SERVICE. Live 2026-09-30: 134
  Rate services with no bill in the default 60-day window.
- Response has `anomaly_count`; the toast shows it.
- **Billing-service status + revert (same day):** "add an update of the
  billing_service status to status ESTSF00004 from status ESTSF00005, then
  at the end ... create a revert script". Per Rate service whose billing
  service is Drop (ESTSF00005), before its INSERTs:
  `UPDATE ... GCCOM_BILLING_SERVICE SET BILL_SERV_STATUS = 'ESTSF00004'`
  (Pending to drop) + audit columns `WHERE ID_BILLING_SERVICE = n AND
  BILL_SERV_STATUS = 'ESTSF00005'`. At the very end, one revert UPDATE
  (all moved ids -> back to ESTSF00005, program `..._REVERT`, only where
  still ESTSF00004), wrapped in `/* ... */` so running the whole script
  never executes it; clean mode keeps it. Live: 70 of 132 Rate billing
  services are Drop, 62 already Pending to drop (untouched).
- **Sub-tabs (same day):** "create sub tab for the known combination of
  case 2: 1. Accounts with missing rate bill, 2 is accounts needing action
  period mismatch, 3 accounts already complete" (+ All). Each tab shows its
  count, is the table's primary filter (the Status dropdown only shows on
  All), and drives Generate: nothing selected = every account on the tab;
  `mode` = `missing_rate` (anomaly INSERTs + COD_PERIODICITY fix only) or
  `period_mismatch` (period UPDATEs only); Complete has nothing to
  generate. Live 2026-09-30 (60-day window): Missing Rate 133, period
  mismatch 0, complete 0, All 134.
- **COD_PERIODICITY fix (same day):** "add another script only if the
  GCCOM_BILLING_SERVICE.COD_PERIODICITY is null" - after a service's two
  INSERTs, when its billing service's COD_PERIODICITY is NULL, RJ's
  `UPDATE oucewa.OUC_COMMON_ADMIN.GCCOM_BILLING_SERVICE SET COD_PERIODICITY
  = 'TIPER00001' WHERE ID_BILLING_SERVICE = n and COD_PERIODICITY is null;`
  is added. Live 2026-09-30: 45 of the 134 Rate billing services are NULL
  (e.g. 1005711 / account 120753), 89 already TIPER00001.
- **Missing-bill indicator + filter (same day):** "an indicator to see
  immediately what is the missing bill ... a filter on which bill is
  missing". Each Case 2 account now carries `missing_services` (offered-
  service names with no final bill, e.g. ["Rate"]); the table has a
  "Missing Bill" column of pills (Rate in red - the one Generate adds the
  anomaly INSERTs for; others amber), the drill-down names the missing
  bill, a "Missing bill:" dropdown (built from the scan, with counts)
  filters by it, and the CSV has `missing_bills`. Live 2026-09-30: 134 of
  the 135 missing-bill accounts are missing the Rate bill.

## Bill Issuance Validator: case priority / no overlap (2026-09-30)

RJ: "what is in case 1 should not be in 2, 3, 4, and case 4 should not have
case 1, 2, 3". An account belongs to the FIRST case that flags it:
Case 1 (Stuck Bills + New Contract Match) > Case 2 > Case 3 > Case 4.

- Case 2 detect AND generate drop accounts in Case 1 (`_biss_case1_ids`);
  the response carries `excluded_case1_accounts` (shown on the summary).
- Case 3 detect drops accounts in Case 1 or Case 2 (`_biss_case2_ids`, all
  time); response `excluded_higher_case_accounts`.
- Case 4 already excluded Case 1 + New Contract Match + Case 2 (all time) +
  Case 3 - unchanged.
- Live 2026-09-30: Case 1 0, New Contract Match 0, Case 2 134 (60 days) /
  138 (all time), Case 3 0, Case 4 304 - no overlaps today; the rule now
  holds structurally for when Case 1 / 3 have rows again.

## Bill Issuance Validator Case 3: All Contract Status - Bills Complete (2026-09-14)

RJ, verbatim: "for the third case of bill issuance validator we will call it 'All Contract Status -
Bills Complete', add filters and dashboards as well ... here is the query to detect them, you can
always optimize, provided that it will give us the same result", followed by his own working SQL
(one hardcoded billing period, `10000000237`). Unlike Case 1 and Case 2, this case is
**read-only/informational** - it finds accounts where billing is already complete for a period, so
there's nothing to generate an UPDATE script for.

**What it finds.** Per account (scoped to accounts with a pending notice on a still-invoicing bill -
the same `GCCOM_NOTICE_TMP`/`ESTFAC0012` gate Case 1 and Case 2 both use), compares the account's
total contracted-service count across every non-deleted status (`ESTSC00002` Vigente/Active,
`ESTSC00007` Suspendido/Suspended, `ESTSC00003` "Baja pendiente de facturar", `ESTSC00004`
Baja/Terminated - confirmed live via `GCCOM_CONTRACT_SERV_STATUS`) to its count of still-invoicing
cycle bills (`BILL_TYPE = 'TFGEN00001'`, `BILLING_STATUS = 'ESTFAC0012'`) for ONE billing period.
When the two counts are exactly equal, nothing's missing for that account in that period - "Bills
Complete." `WITH_ACTIVE_CONTRACT` is `YES` when the account still has any non-Terminated service,
`NO` when every service is already Terminated (RJ's own CASE expression, unchanged).

**"Repeat this for all the billing period of 2026 ... 1 by 1 to obtain the correct result."**
Confirmed live via `GCCOM_BILLING_PERIOD`: 2026 is exactly 12 periods (IDs `10000000229`-
`10000000240`, one per calendar month, no gaps/overlap). Rather than hardcode those 12 IDs or
literally loop/UNION the query 12 times, `build_bills_complete_query` widens the single `WHERE
B.ID_BILLING_PERIOD = <one id>` filter to a live subquery against `GCCOM_BILLING_PERIOD` itself
(`WHERE YEAR(INITIAL_DATE) = 2026`), keeping the bill subquery's own `GROUP BY ID_PAYMENT_FORM,
ID_BILLING_PERIOD` unchanged. This is mathematically identical to running the original query once
per period and UNIONing the results - the GROUP BY already partitions bill counts strictly by
(account, period), and `GCCOM_CONTRACTED_SERVICE` carries no period column at all, so widening the
period filter can only ever add more (account, period) combinations to check, never change what
"equal" means for any one of them. **Verified live (2026-09-14):** a literal translation of RJ's own
query shape (`WHERE ... IN (12 real 2026 period ids)`) and this module's optimized rewrite returned
byte-for-byte identical rows against the real tunnel DB.

**Optimization** (RJ's own explicit permission - "you can always optimize, provided that it will
give us the same result"): RJ's own `cs` subquery aggregates `GCCOM_CONTRACTED_SERVICE` with no
account scoping first - confirmed live, that's 4,620,339 rows, most of the table, before any join
narrows it down. Since the final result can only ever include accounts that already passed the
pending-notice gate AND have a matching period bill (confirmed live: 2,960 such accounts, against a
table with millions of contracted-service rows), `build_bills_complete_query` computes the
pending-notice account set and the per-period bill counts FIRST, then aggregates
`GCCOM_CONTRACTED_SERVICE` only for that already-narrow account list - same "filter before you
aggregate a huge table" lesson as Case 2's own `account_status` CTE. Confirmed live: only 1 account
in the real 2026 dataset (as of 2026-09-14) currently satisfies the full "Bills Complete" condition
- the equality is a narrow filter by design, most accounts with a pending notice still have services
whose bill count doesn't yet match.

**UI.** New "Case 3 - All Contract Status - Bills Complete" sub-nav tab, flat one-row-per-
(account, period) table (an account can appear more than once if more than one 2026 period is
already complete for it), sortable columns, a client-side account-number search box, a KPI row
(row count, distinct accounts, count with an active contract), and two server-side filters (billing
period dropdown - populated live from `GCCOM_BILLING_PERIOD` - and With Active Contract YES/NO)
that re-scan on demand, same idiom as Case 2's own look-back dropdown. `POST
/api/bill-issuance/case3/detect` and `GET /api/bill-issuance/case3/billing-periods` (the period
dropdown's own lookup) are both read-only/`require_login`, no `require_editor` needed since this
case never writes anything.

## Bill Issuance Validator Case 2: split "needs action" into missing-bill vs period-mismatch (2026-09-14, same day)

RJ, verbatim: "you did not add the filter to see the ones that need action where the bill is
missing." The existing "Needs action" status filter already existed but conflated two different
reasons a service can be flagged (see `build_terminated_period_mismatch_query`'s own `flagged` CTE):
`ID_BILL IS NULL` (no bill at all was found dated the service's termination date - nothing for the
Generate button to correct, needs manual investigation) and a bill that WAS found but its
`ID_BILLING_PERIOD` disagrees with `TARGET_PERIOD` while still `ESTFAC0012` (the Generate button's
UPDATE script fixes this one automatically). No query change was needed - `ID_BILL` was already in
the result set - only the account-grouping and UI needed to surface the distinction that was already
sitting in the data.

**What changed:** `_case2_group_rows_by_account` (`web/server.py`) now computes a per-service
`reason` (`"missing_bill"` / `"period_mismatch"` / `null`) and rolls it up into two new account-level
counts, `missing_bill_count` and `period_mismatch_count` (they always sum to the existing
`needs_update_count`, kept unchanged for backward compat). The detect route also returns a new
`accounts_with_missing_bill` summary count. The Case 2 status-filter dropdown gained two options -
**"Needs action - bill missing"** and **"Needs action - period mismatch"** - alongside the original
"Needs action (all reasons)" / "Complete only" / "All", plus a new "Accounts with a missing bill" KPI
card and an updated scan summary line. CSV export now includes both new count columns. 3 new/updated
tests in `tests/test_web_api.py` confirm the split against the existing Case 2 fixture data (one
account with 1 missing-bill + 2 period-mismatch services, another with only a period mismatch).

## Bill Issuance Validator Case 1: widen next-period match to up to 11 periods ahead (2026-09-14, same day)

RJ, verbatim: "enhancing Case 1, I found cases that the next water or ele bills can be up to 11
billing period ahead of the rate bills, and they are valid. So can you include them if the next
bill of water and rate is up to 11 billing period ahead, then add a column on how much months and
then a filter as well, i noticed that the excel download is also missing."

**The bug:** `build_stuck_bills_query`'s `matched` CTE only ever checked `PERIOD_RATE + 1` - the
immediate next billing period - for a stuck Electricity/Water bill. **Live-confirmed this round:
that exact-next-period version currently finds ZERO accounts against real data.** Widening the
join to a range, `PERIOD_RATE + 1` through `PERIOD_RATE + 11`, finds **74** accounts - live
distribution: 47 at 2 periods ahead, 12 at 3, 9 at 4, and a scattered tail out to 10. Real
operations can leave Water/Electricity billing lagging the Rate bill by several months, not just
one - every one of those is still a genuine `ESTFAC0015` ("En espera de otros servicios") bill,
the exact same defining status the whole tool is keyed off, so widening the range doesn't relax
what counts as "stuck," it just stops assuming the lag is always exactly 1 period.

**Fix:** the range is now `PERIOD_RATE + 1 .. PERIOD_RATE + max_periods_ahead`
(`max_periods_ahead` defaults to the new `NEXT_PERIOD_MAX_AHEAD_DEFAULT = 11`, RJ's own confirmed
number, and is a real parameter - `/api/bill-issuance/detect?max_periods_ahead=N` - for future
tuning without a code change). A new `PERIODS_AHEAD` column (`ID_BILLING_PERIOD - PERIOD_RATE`) is
computed per match and carried through to the API/UI. The existing "no duplicates, Electricity
first" dedupe rule (RJ, 2026-09-15) still applies but is now ordered by closest period first, then
Electricity-before-Water only as a same-period tiebreak - an account with more than one qualifying
period surfaces its nearest one, not an arbitrary one.

**UI:** new **Months Ahead** column, plus a client-side **min/max** filter (two number inputs,
defaulting to the full 1-11 range) over the already-fetched rows - narrowing it doesn't re-query.
A new **Avg. months ahead** KPI card. The info banner text was updated to describe the range instead
of "next" (singular).

**Also fixed same round:** Case 1 had no Excel export (RJ: "i noticed that the excel download is
also missing") - Case 2/3 also only have CSV, but RJ flagged Case 1 specifically here. Added a new
`POST /api/bill-issuance/export-xlsx` route (identical pattern to Detect All's own
`export-xlsx` - the frontend sends back whatever rows are currently visible after the Months-Ahead
filter, server turns them into a real `.xlsx` via `openpyxl`) and an **Export Excel** button next
to the existing Export CSV one.

## Case 1: search-by-account-number box (2026-09-14, same day)

RJ, verbatim: "add an option for all to filter by account number" - Case 2/3/4 all already had a
"Search account #..." box; Case 1 was the odd one out (it only had the Months Ahead min/max filter).
Added `#billiss-search`, wired into `billissVisibleIndices()` the same way as every other Case's own
search box - client-side substring match on `reference`, skipped when the Export All checkbox's
`ignoreFilters` is set. All four Bill Issuance Validator tabs now filter by account number
consistently. Frontend-only change (`index.html`/`app.js` serve fresh per request - no restart
needed), live-verified the element renders and is wired correctly.

## Case 2: standalone "Missing bill only" checkbox (2026-09-14, same day)

RJ, verbatim: "add additional filter on case 2, check box to say with missing bill or not." The
Status dropdown already had a dedicated "Needs action - bill missing" option (from the earlier
same-day round), but RJ asked for a quick checkbox specifically. Added `#biss2-missing-bill-only` as
a standalone checkbox that **ANDs** on top of whatever the Status dropdown already shows - e.g.
"All" + checked narrows to every account (complete or not) that has a missing bill, a distinct
combination the dropdown alone couldn't express.

## Bill Issuance Validator Case 4: "Unclassified" (2026-09-14, same day)

RJ, verbatim: "now, create a 4th case, 'Unclassified' those that are pending validation in notice
TMP, and not in case 1, case 2, case 3, and any other case that we will add in the future. Make it
look like case 2, where there is a drill down on the bills and just showing the accounts on the row
and option to copy and export to excel."

**Design:** rather than re-encoding Case 1/2/3's own business rules a second time here (which would
silently drift the moment any of those Cases' own logic changes), the new `POST
/api/bill-issuance/case4/detect` route calls `build_stuck_bills_query`, `build_terminated_period_
mismatch_query`, and `build_bills_complete_query` directly - each **unlimited** (`limit=None`) - to
get every Case's own real account-ID set, then excludes any account already in one of those sets
from `build_unclassified_query`'s general "pending validation" universe (the new query builder in
`app/core/bill_issuance_validator.py`: same NOTICE_TMP/ESTFAC0012 gate every other Case already
uses, one row per currently-issuing bill). This guarantees Case 4 can never disagree with what Case
1/2/3 actually flag, and a future Case 5 only needs its own account-ID set added to the same
exclusion list - nothing else changes. Confirmed live (2026-09-14) before writing any code: 2,940
total pending accounts; 74 in Case 1; 645 in Case 2 (all-time); 2 in Case 3 (2026) - each unlimited
query ran in ~1-1.6s, so a full Case 4 scan costs a few seconds per click.

**UI:** new **Case 4 - Unclassified** sub-nav tab, styled like Case 2 per RJ's own instruction - one
row per account (no select-all/checkbox column and no Generate button, unlike Case 2, since
Unclassified is read-only/informational: every account here needs its own manual investigation).
Click an account to expand a drill-down of its pending bills; a dedicated **📋** button copies the
account number. Search box, a KPI row (account/bill counts plus how many accounts each of Case
1/2/3 excluded), **Export CSV** (client-side) and a new **Export Excel** button (`POST
/api/bill-issuance/case4/export-xlsx`) - Case 4 got Excel from day one since RJ's own request
explicitly asked for it, unlike Case 2/3 which still only have CSV.

## Every export gets an "Export all rows" option (2026-09-14, same day)

RJ, verbatim: "also the excel export, i need it to have an option to download all, or download only
selected across all this project." Clarified scope with RJ up front: "selected" means whatever rows
the current search/filters already show (the existing default behavior on every export button in
the app), and "all" means every row from the last scan, ignoring filters - not a new per-row
checkbox-selection UI.

Every CSV/Excel export button across the whole app now sits next to a small **Export all rows**
checkbox (unchecked by default, so existing behavior is unchanged unless RJ opts in): Bill Issuance
Case 1/2/3/4, Detect All (date anomaly), Hierarchy Analysis, and Bulk Checker's Results and Detail
tables. Implemented by adding an `ignoreFilters` parameter to each table's own `*VisibleIndices()`
filter helper (skips every filter/search check but keeps the current sort when `true`) and wiring
each export handler to read the new checkbox. No backend changes were needed - every `/export-xlsx`
route already just turns whatever rows the frontend sends into a workbook, so "Export all" simply
means more rows in the same request.

## Real bug fixed: Case 1 missed accounts blocked by a coexisting non-cycle bill (2026-09-14, same day)

RJ asked why account REFERENCE 1100068871 wasn't showing up in Case 1. Investigated live:
1100068871's Rate (176) bill genuinely has a stuck next-period Electricity bill (ESTFAC0015) - exactly
the pattern Case 1 is supposed to catch - but it was filtered out earlier by the "Rate bill must be the
ONLY bill in its period" check (`period_counts`/`pc.BILL_COUNT = 1`), because a **Deposito** bill
(`BILL_TYPE` `TFGEN10006`, already invoiced) happened to share that same billing period. `period_counts`
was counting every bill regardless of type/status, so a one-off charge bill unrelated to the cycle-
billing dependency this tool is actually about could wrongly disqualify a real match.

RJ's own fix direction, verbatim: "we only check TFGEN0001 and in status INVOICING for case 1." `period_
counts` in `build_stuck_bills_query` now only counts bills that are BOTH the cycle bill type
(`BILL_TYPE = 'TFGEN00001'`) AND still invoicing (`BILLING_STATUS = 'ESTFAC0012'`) - the same
distinction Case 2/3 already learned to make, just never carried back into Case 1 (which was built
earlier). Live-confirmed before the fix: 1,714 candidate accounts (pending notice + issuing Rate bill)
were disqualified purely by a coexisting non-cycle bill; scoping by `BILL_TYPE` alone raised Case 1's
own unlimited match count from 74 to 1,272 in that same check. After the server restarted with the real
fix (`BILL_TYPE` + `BILLING_STATUS` both scoped) live, `/api/bill-issuance/detect` now returns **1,359**
matches (well under the 2,000 row cap, not truncated), and account 1100068871 is in that result with
exactly the expected next-period bill (Electricity, period 237, ESTFAC0015, 1 period ahead).

## Case 1: "New Contract Match" (2026-09-14, same day)

RJ, verbatim (with his own exact SQL template): "incorporate in case 1, the existing case 1 is ok,
now i only want to add the case that its is only rate which is in pending validation notice_tmp and
invoicing gccom_bill, the contract start (from_date) of gccom_contracted service is same as
last_billing_date of gccom_bill, see this example query but i did not check that it is the only
bill in pending validation":

```sql
select pf.reference, b.id_bill, b.billing_status, t.COD_STATUS, b.LAST_BILLING_DATE,
  b.billing_date, cs.FROM_DATE, cs.STATUS, b.bill_type
from OUC_COMMON_ADMIN.gccom_bill b
  join OUC_ADMIN.GCCOM_NOTICE_TMP t on t.id_bill = b.id_bill
  join GCCOM_CONTRACTED_SERVICE cs on cs.ID_CONTRACTED_SERVICE = b.ID_CONTRACTED_SERVICE
  join gccom_payment_form pf on pf.id_payment_form = b.ID_PAYMENT_FORM
where b.BILLING_STATUS = 'ESTFAC0012'
  and t.COD_STATUS = '5000NOTEMP'
  and b.LAST_BILLING_DATE = cs.FROM_DATE
  and bill_type = 'TFGEN00001'
  and cs.status = 'ESTSC00002'
  and cs.ID_OFFERED_SERVICE = 176;
```

**Not a new numbered Case** - RJ was explicit that Case 1 itself is unchanged; this is a second,
independent detection pattern living in the same Case 1 tab. It shares no logic with the existing
Stuck Bills query (no next-period Electricity/Water lookup at all) - it instead catches a brand-new
contract whose very first cycle bill is still pending: a Rate (176) bill still invoicing
(`ESTFAC0012`) with a pending notice (`5000NOTEMP`), where the account's contract is still Active
(`ESTSC00002`) and its own **start date** (`GCCOM_CONTRACTED_SERVICE.FROM_DATE`) exactly equals this
bill's `LAST_BILLING_DATE`.

**RJ's own explicit caveat, fixed:** "i did not check that it is the only bill in pending
validation... add a filter for this cases." His example query can multi-match an account that has
more than one bill currently pending validation. Added a `pending_counts` CTE - `COUNT(*)` of every
`GCCOM_NOTICE_TMP` row still `COD_STATUS = '5000NOTEMP'` for that account (any billing period, via
the linked bill's own `ID_PAYMENT_FORM`) - and require exactly 1: this Rate bill's own pending
notice must be the *only* one on the account right now. Deliberately a different uniqueness scope
than the existing Stuck Bills query's own `period_counts` (which counts bills sharing one billing
period, not every pending notice on the account).

**New:** `build_new_contract_match_query(limit=...)` in `app/core/bill_issuance_validator.py`, new
route `POST /api/bill-issuance/case1/new-contract-match/detect` (`require_login`, stateless - same
"every call re-runs the query fresh" pattern as every other detect route). New **New Contract
Match** card under the Case 1 tab (below Generate Release Script) - a flat, read-only table (no
drill-down, no Generate button, same pattern as Case 3) with search, KPI row, sortable columns, and
CSV export with an Export-all-rows checkbox.

**Live-verified after restart:** 656 matches against the real DB (well under the 2,000 row cap).
Also spot-checked the uniqueness fix's actual impact: running RJ's own raw query (no `pending_counts`
filter) returns 706 - confirming the fix correctly excludes 50 accounts that had more than one bill
pending validation, exactly the false-positive case RJ flagged.

## Real bug fixed: New Contract Match wasn't excluded from Case 4 "Unclassified" (2026-09-14, same day)

RJ, after the above shipped and was live-verified, asked directly: "was this new rule considered in
case for unclassified?" It was not. Case 4's `case4/detect` route excludes an account from
"Unclassified" only if it appears in Case 1's Stuck Bills, Case 2's, or Case 3's own account sets -
New Contract Match (a same-tab addition to Case 1, not a new numbered Case) was never added to that
exclusion list, so all 656 accounts it matches were silently still showing up as Unclassified even
though Case 1 now explains them.

**Fix:** `bill_issuance_case4_detect` now also calls `build_new_contract_match_query(limit=None)` and
unions its account set into `excluded_ids`, same as Case 1/2/3. Response gained a
`new_contract_match_account_count` field, and the Case 4 KPI row gained a matching "Excluded - New
Contract Match" card, alongside the existing Case 1/2/3 cards.

**Takeaway documented in both the module comment and the route's own docstring:** any *future*
addition to the Case 1 tab - numbered Case or not - needs this same manual step: add its own
account-ID set to `excluded_ids` in `bill_issuance_case4_detect`. Case 4's own exclusion list does
not update itself just because a query builder exists elsewhere in the module.

## Real bug fixed: New Contract Match matched a Rate bill sharing its period with another bill (2026-09-14, later same day)

RJ, checking a specific account: "check 1102978994, it is wrong, i explicitly told you that it
should only be rate bill for that specific billing period." Investigated live: account 1102978994's
billing period `10000000236` actually has **three** bills - a Water (19) cycle/invoicing bill, the
Rate (176) cycle/invoicing bill New Contract Match wrongly matched, and a `TFGEN10006` ("Deposito",
a one-off charge type, already invoiced) bill. `build_new_contract_match_query` had an account-level
uniqueness check (`pending_counts` - only one pending notice on the whole account) but **no
period-level check at all** - unlike Case 1's own Stuck Bills query, which already learned (see the
1100068871 fix above) that a Rate bill must be the *only* cycle+invoicing bill in its own specific
billing period.

**Fix:** added a `period_counts` CTE to `build_new_contract_match_query` - identical shape to Stuck
Bills' own (`BILL_TYPE = 'TFGEN00001' AND BILLING_STATUS = 'ESTFAC0012'`, grouped by
`ID_PAYMENT_FORM, ID_BILLING_PERIOD`) - and require `BILL_COUNT = 1` alongside the existing
`PENDING_COUNT = 1` check. Same proven pattern reused rather than inventing a new one, for
consistency and correctness confidence.

## Case 1: Stuck Bills + New Contract Match merged into one table (2026-09-14, later same day)

RJ, verbatim: "I wanted the 2 cases merged in 1 table, maybe you can do union but there will be
clear identifier of the case that i can use to filter." The two patterns were previously two
separate cards/tables in the Case 1 tab; they're now one table (`#billiss-table`) with a **Pattern**
column and filter (`stuck_bill` / `new_contract`).

**Design:** merged in Python at the route layer (`bill_issuance_detect` in `web/server.py`), not a
raw SQL `UNION` - each query builder (`build_stuck_bills_query`, `build_new_contract_match_query`)
stays the single source of truth for its own business rule, matching Case 4's own "call the existing
builder, don't re-derive it" convention. Common columns (account, notice-updated date, bill,
period) are populated for both patterns; pattern-specific columns (Next Bill/Service/Next
Period/Months Ahead/Next Status for Stuck Bill; Bill Status/Last Billing Date/Contract Start/
Contract Status for New Contract Match) are blank on rows where they don't apply and render as "-".

Response gained `stuck_bill_count` and `new_contract_match_count` alongside the merged `rows`.
**Generate Release Script** now re-runs both queries fresh and releases every bill from either
pattern (still one `UPDATE ... WHERE id_notice_tmp IN (...)` statement). The **Excel export**
gained a Pattern column plus the four New Contract Match-only columns.

## Real bug fixed: New Contract Match could double-detect a Stuck Bill account (2026-09-15)

The merged table surfaced something the two separate tables had been hiding: account 1102980263
appeared as BOTH a Stuck Bill row and a New Contract Match row. RJ asked why, then gave the fix
direction himself: "for contract match, there should no bill on the succeeding cycles which is in
waiting for other services as it is already covered by stuck bill."

**Investigated live:** the account's Rate bill (1072985046, period 236) is genuinely both - it's
the account's only pending-validation Rate bill (satisfies New Contract Match) AND it's blocking
that same account's Electricity bill (1075198521, period 237, `ESTFAC0015` "En espera de otros
servicios") one period later (satisfies Stuck Bill independently). Not a bug in either query on its
own - the two patterns model the same underlying notice from two different angles, and both were
genuinely true here.

**Fix:** added a `NOT EXISTS` check to `build_new_contract_match_query` - no bill on the same
account with a LATER `ID_BILLING_PERIOD` than the matched Rate bill's own period is currently
`ESTFAC0015`. Deliberately broader than an exact mirror of Stuck Bill's own scan (which only checks
Electricity/Water within the next 11 periods) - RJ's own words state the general principle, not a
scoped one, so any `ESTFAC0015` bill on the account in a later period disqualifies the match,
regardless of service or how far ahead - New Contract Match defers to Stuck Bill whenever that
overlap exists, rather than flagging the same root cause twice.

**Live-verified:** 12 of 674 candidate matches are excluded by this filter, including both of Case
1's own current Stuck Bill accounts (1102980263 and 1102980503) - exactly the overlap RJ flagged.

The old standalone New Contract Match card/table is gone from the UI. The standalone API route
(`POST /api/bill-issuance/case1/new-contract-match/detect`) is unchanged and still callable
directly - Case 4 "Unclassified" still calls the query builder function directly, not through this
route or the merged `/detect` route.

## Every filterable table now shows how many rows the current filters hid (2026-09-15)

RJ: "for case 2, if i filter, i want to see how many rows filtered, do this also for all of the
project." A shared `renderFilteredCount(elId, shownCount, totalCount)` helper in `app.js` is now
called from the end of every filterable table's own `RenderTable()` function - which already runs
on both a fresh detect AND every filter/search change, so it always reflects the live filter state
without any new event wiring. Writes into a small `<div class="hint-text" id="X-filtered-count">`
placed right under each table's existing summary line; blank when no filter is actually narrowing
the rows (so the common unfiltered case isn't cluttered with a redundant "N of N").

Covers every filterable table in the app: Case 1 (`#billiss-filtered-count`), Case 2
(`#biss2-filtered-count`), Case 3 (`#biss3-filtered-count`), Case 4
(`#biss4-filtered-count`), Hierarchy Analysis (`#hier-filtered-count`), and Detect All
(`#da-cleanup-filtered-count`). Bulk Checker was left out - its search is a server-side query, not
a client-side filter over an already-fetched row set, so there's no "filtered out" count to show.

## Case 2: generated script now also updates GCCOM_ITEMS_TO_BILL (2026-09-15)

RJ, verbatim: "we need to also update GCCOM_ITEMS_TO_BILL in the script generated: update
GCCOM_ITEMS_TO_BILL set ID_BILLING_PERIOD = :billing_period where id_bill = :ID_BILL, similar to
how we are doing now gccom_bill." Confirmed live (`INFORMATION_SCHEMA.COLUMNS`) that
`OUC_ADMIN.GCCOM_ITEMS_TO_BILL` has its own `ID_BILL`/`ID_BILLING_PERIOD`/`UPDATE_DATE`/
`UPDATE_PROGRAM`/`UPDATE_USER` columns, same shape as `GCCOM_BILL`'s own audit columns.

**Fix:** `build_terminated_period_fix_script` now emits TWO `UPDATE` statements per bill -
`GCCOM_BILL` (unchanged) and a new `GCCOM_ITEMS_TO_BILL` one, same `SET ID_BILLING_PERIOD =
target`, same audit columns, same defensive `WHERE ID_BILL = id AND ID_BILLING_PERIOD <> target`
guard as the existing statement. A bill with `id_bill = None` (no matching final bill) is still
skipped for both tables, same as before.

`TerminatedPeriodFixScript.update_count` stays "bills affected" (what the UI shows, e.g. "3
bill(s)") - a new `statement_count` field is the actual raw SQL statement count, now 2x
`update_count` since each bill touches both tables. Kept as two separate fields rather than
`update_count` silently doubling, so the frontend's own "N bill(s)" wording doesn't change meaning.

## Overview home dashboard (2026-09-23)

RJ, verbatim: "for the whole scriptgen, create a dashboard for all our menu, bulk checker,
diffdates, bill validator, etc.. i want a good dashboard with modern graphs, pie chart, up to you
make it look good and functional, also when the graph or dashboard is clicked it will redirect you
to the details/menu."

New "Overview" page (`data-page="overview"`, `🏠`) is now the app's default landing page - a single
screen aggregating a live/local snapshot of every other menu, so an analyst logging in sees what
needs attention before picking a page. It is a separate feature from the existing "Dashboard" tab
(that one stays scoped to ad-hoc query results/snapshots; Overview is scoped to the app's own
menus) - confirmed no naming collision by grepping the existing "dashboard" routes before building.

**Backend:** new `GET /api/overview/stats` route in `web/server.py`. Returns:
- `script_kind_counts` / `script_total` / `script_trend` - from the existing local
  `script_history.list_history()` (every user's entries, last 1000), bucketed by kind label and by
  day for the last 14 days. No live DB query needed for this part.
- `live` - one count per area (`dateanomaly`, `hierarchy`, `billissuance_case1/2/3`), each its own
  live query reusing the exact same builder functions their own pages already call
  (`date_anomaly.build_detect_all_anomalies_query`, `hierarchy_analysis.build_pending_primaries_
  query`, `bill_issuance_validator.build_stuck_bills_query` + `build_new_contract_match_query`
  (summed, matching Case 1's merged table), `build_terminated_period_mismatch_query` (grouped via
  the existing `_case2_group_rows_by_account`, counting incomplete accounts), `build_bills_complete_
  query`). Each area is wrapped in its own `try/except` so one slow/unreachable query renders `null`
  (shown as "—") instead of blanking the whole page - same resilience pattern Case 4 "Unclassified"
  already uses internally. Case 4 itself is deliberately NOT included (it already re-runs Cases 1-3's
  queries a second time internally; including it here would roughly double this route's live-query
  cost for a metric other cards already cover).
- `bulk_checker_search_count` - cheap local count from `bulk_checker_db.list_search_history()`.
- `has_connection` - whether a DB connection is configured at all; the frontend shows "Connect a
  database" in place of the live cards when this is false rather than five "—"s.

**Frontend:** `web/static/app.js` adds `OVERVIEW_CARDS` (one clickable card per area, each mapped to
its nav page + optional sub-nav tab via `overviewNavigateTo`), a categorical pie chart of `script_
kind_counts` (script activity by type), and a 14-day bar trend of script activity - both built on
the app's existing hand-rolled canvas chart system (`_canvasColors`, `_categoricalColor`,
`_chartTooltip`, `drawBarChart`), since this app has zero external JS dependencies by design and
that wasn't going to change for one page. New `drawPieChart`/`_bindPieInteractivity` pair added
alongside the existing `drawBarChart`/`_bindChartInteractivity` pair, same shape: hover tooltip,
click-to-navigate (clicking a card, a pie slice, or its legend swatch all call `overviewNavigateTo`,
which clicks the target nav button and, for Bill Issuance/DIFF DATES, the right sub-nav tab too).
`loadOverview()` is called once from `showApp()` so the page has data the moment login/session-
restore lands on it, and again from the nav click handler when the user returns to it.

Registered as a new menu id: `"overview"` prepended to `MENU_IDS`/`MENU_LABELS` in `web/menu_
access.py`. Existing saved per-role menu configs are unaffected by default (a role with a
previously-customized list won't show it until an admin re-saves via the Menu Access panel and
checks it - same trade-off already documented in that module's own docstring for any future menu
addition); a fresh install or an unmodified role sees it immediately since `default_access()` always
returns every `MENU_IDS` entry.

RJ, follow-up: "i want the dashboard to be the first thing to open, and on first open to pre load
the data, and an option to refresh." Overview was already the first page rendered (its `<section>`/
nav button are the only ones marked `is-active` in the static HTML) and already pre-loaded its data
on login/session-restore (`loadOverview()` from `showApp()`) - both were already in place from the
initial build. Added: a `🔄 Refresh` button in the page header (`#overview-refresh-btn`) that re-
calls `loadOverview()` on demand, disables itself and shows "Refreshing…" while in flight, and a
`#overview-last-updated` timestamp next to it. A manual refresh no longer blanks the cards to a
"Loading…" placeholder first (only the very first load does that) - it just swaps the numbers in
place once the new data lands, so re-clicking Refresh doesn't flash the page empty.

RJ, follow-up: "i like it to be grouped base on the menu." `OVERVIEW_CARDS` entries now carry a
`group` field (the sidebar menu area each card belongs to), and `overviewRenderCards` renders one
titled `.overview-group` section per distinct group, in first-appearance order, instead of one flat
grid - so Bill Issuance Validator's Case 1/2/3 read as one "Bill Issuance Validator" section (each
case's card label shortened to just "Case 1"/"Case 2"/"Case 3" since the group heading now carries
the tool name) rather than 3 cards mixed flatly with DIFF DATES/Hierarchy/Bulk Checker/History.

Also found and fixed while live-verifying this: Overview's own nav button and page were getting
hidden by a stale Menu Access config saved before "overview" existed (see `web/menu_access.py`'s
`ALWAYS_VISIBLE_MENU` - every role's saved config now always keeps it, both on load and on save) -
this is what was actually causing "i want the dashboard to be the first page" to not take effect
even after the page markup itself was already correct.

RJ, follow-up: "i am more interested on the data not on the number of runs." Both Overview charts
were plotting `script_kind_counts`/`script_trend` - how many times someone clicked Generate, a usage
metric - not the actual backlog. Both now plot `stats.live` instead (the exact same live counts the
cards already show, no backend change needed): the pie ("Open Items by Area") shows DIFF DATES
Anomaly / Hierarchy Analysis / Bill Issuance Validator (its 3 cases summed) as a proportion of the
whole; the bar ("Bill Issuance Validator — By Case") breaks that Bill Issuance slice down into Case
1/2/3, since that's the one area with real internal structure worth a second look. `script_kind_
counts`/`script_trend` are still returned by `/api/overview/stats` and still used by History's own
page - just no longer charted on Overview. Bulk Checker and History itself stayed off both charts on
purpose (their only available count - local search/script runs - is exactly the "number of runs"
RJ said he didn't want charted); their exact numbers are still right there on their own cards.

## Case 2: CSV export now includes bill/status detail (2026-09-14, same day)

RJ, verbatim: "for case 2, i need the bills and status to be included in the export, now it only
gives me the account and service count." The CSV export (`#biss2-export-csv-btn`, client-side, no
backend route) was account-level only (`service_count`, `needs_update_count`, etc.) - the actual
per-service bill id/billing period/status detail lived in `acct.services[]` and was only ever shown
in the UI's own drill-down, never exported.

Added four joined-string columns built from each account's `services` array - `offered_services`,
`bills`, `billing_periods`, `billing_statuses` - same "row per account, bill-level detail as
semicolon-joined columns" convention Case 4's own CSV export already uses. The four new columns are
**positionally aligned** (not independently filtered): a service with no matching bill (the
"missing bill" case) still gets a slot in every column (`(none)` / `-`) so the Nth entry always
refers to the same service across all four columns, rather than one column silently dropping an
empty value the others keep and drifting out of sync.

## Case 1: "Generate Release Script" (2026-09-14, same day)

RJ, verbatim (with his own exact SQL template): "for case 1, create script for all detected,
'Generate Release script' this is the script: `update gccom_notice_tmp set cod_status =
'1000NOTEMP', update_date = getdate(), update_user = 'RMA', update_program = 'VALIDATION
RELEASE_TERMINATED' where id_notice_tmp in ( select nt.id_notice_tmp from gccom_notice_tmp nt join
gccom_bill b on b.id_bill = nt.id_bill where nt.cod_status = '5000NOTEMP' and b.billing_status =
'ESTFAC0012' and b.id_bill in ( <all the rate bills detected here>)) and cod_status =
'5000NOTEMP';`"

**What it does:** releases the pending-validation notice (`GCCOM_NOTICE_TMP.COD_STATUS`
`5000NOTEMP` "For validation" → `1000NOTEMP` "Pendiente de generar factura", both confirmed live
via `GCCOM_NOTICE_TMP_STATUS`) for every currently detected Rate bill's own blocking notice. Does
**not** touch `GCCOM_BILL` itself - only `GCCOM_NOTICE_TMP`. RJ's own exact template shape is
preserved: ONE `UPDATE` statement with an `ID_NOTICE_TMP IN (...)` subquery (not one statement per
bill, unlike Case 2's own Generate script), keeping both of his `COD_STATUS = '5000NOTEMP'` guards
verbatim - the outer one makes re-running the script against an already-released notice a safe
no-op, same "only touch if still in the state we expect" convention every other correction script
in this app already follows.

**New:** `build_release_notice_script(bill_ids, ...)` in `app/core/bill_issuance_validator.py`.
`program`/`user` are real, overridable parameters (same shape as every other `build_*_script`
function here) but default to RJ's own literal values (`VALIDATION RELEASE_TERMINATED` / `RMA`) so
the out-of-the-box script matches his template byte-for-byte - unlike every other Generate script's
`program` default (`JIRAXXXX`, a per-run Jira placeholder), these were given as a fixed template
for this one action, not something to fill in.

New route `POST /api/bill-issuance/generate-release` (`require_editor`) re-runs
`build_stuck_bills_query` fresh right before generating - the same "re-verify at generate time"
pattern every other Generate route in this app already uses - and releases every `ID_BILL_RATE`
from that fresh scan (optionally narrowed via `id_bill_rates`, though the current UI always acts on
everything detected, matching RJ's own "for all detected" request). Recorded to script history the
same way as every other generated script.

**Updated (2026-09-14, later same day, table-merge round):** now also re-runs
`build_new_contract_match_query` fresh and releases every matched bill from *either* pattern - see
"Case 1: Stuck Bills + New Contract Match merged into one table" below.

**UI:** new **Generate Release Script** card under Case 1's Stuck Bills table - Program/User text
inputs (pre-filled with RJ's own literal defaults), a Clean-script toggle, Generate/Copy/Download
buttons, matching Case 2's own Generate card layout. No row-selection checkboxes on Case 1's table
(unlike Case 2/4) - RJ's request was "for all detected", not a per-row pick, so Generate always acts
on the full current scan.

## Real bug fixed: query timeouts crashed as a bare 500 (2026-09-16)

RJ reported timeouts while scanning Bill Issuance Validator's Case 2 (a heavier query - UNION +
window functions - over a tunneled connection). Root cause: `app/db/mssql.py`'s `run_query` /
`get_primary_key_columns` / `get_table_columns` only caught `pytds.Error` around the actual
EXECUTE/FETCH call. A query that times out mid-flight raises a plain `OSError`/`TimeoutError`
instead (same class of exception `_connect` already handles at connect time) - not a `pytds.Error`
- so it slipped past both that `except` clause AND `web/server.py`'s own `except mssql.
ConnectionError_` handlers, and came back to the browser as a bare, detail-less 500 instead of a
clear "query timed out" message.

**Fix:** every EXECUTE/FETCH call site now catches `(pytds.Error, OSError)` (the same tuple
`_connect` already used), via a new `_friendly_query_error()` helper that gives a specific
"timed out after Ns - raise the connection Timeout in Settings > Connections, or narrow the
query" message when the underlying error looks timeout-shaped. Also bumped the default
`ConnectionConfig.timeout_seconds` for brand-new connections from 10 to 30 - existing saved
connections keep whatever value they already have, so raise it yourself in Settings > Connections
if a specific heavier query (Case 2, Hierarchy Analysis, Detect All) still needs more room.

New `tests/test_mssql.py` (7 tests, monkeypatched fake connection/cursor - no real DB needed)
locks in that a `TimeoutError`/plain `OSError` during query execution now wraps as
`ConnectionError_` with a helpful message, same as a genuine `pytds.Error`.

## Incorrect Billing Period (new menu, 2026-09-23)

RJ, verbatim, own SQL (RATE INCORRECT BILLING PERIOD):

    select AN.ANOMALOUS_STATUS, rr.id_billing_period, cs.ID_OFFERED_SERVICE, an.ID_ANOMALOUS,
           AN.ID_BILLING_SERVICE, ss.niss, an.last_billing_date, an.billing_date,
           itb.id_item_to_bill, ITB.ID_BILLING_SERVICE, itb.status, rr.id_reading, rr.read_status,
           rr.reading_type, rr.READY_USAGE, rr.READING_PREV_DATE, rr.READING_DATE, ss1.niss,
           BS1.ID_BILLING_SERVICE
    from GCCOM_ANOMALOUS an
      join GCCOM_BILLING_SERVICE bs on bs.ID_BILLING_SERVICE = an.ID_BILLING_SERVICE
      join GCCOM_CONTRACTED_SERVICE cs on cs.ID_CONTRACTED_SERVICE = bs.ID_CONTRACTED_SERVICE
      join GCCOM_SECTOR_SUPPLY ss on ss.ID_SECTOR_SUPPLY = cs.ID_SECTOR_SUPPLY
      left join GCCOM_ITEMS_TO_BILL itb on itb.ID_ITEM_TO_BILL = an.id_item_to_bill
      left join GCCOM_READINGS_ITEMSTOBILL rit on rit.id_item_to_bill = itb.id_item_to_bill
      left join GCGT_RE_READING rr on rr.ID_READING = rit.id_reading
      left join GCCOM_SECTOR_SUPPLY ss1 on ss1.ID_SECTOR_SUPPLY = rr.ID_SECTOR_SUPPLY
      left join GCCOM_CONTRACTED_SERVICE cs1 on cs1.id_Sector_SUPPLY = RR.ID_sECTOR_SUPPLY
                AND RR.READING_DATE = CS1.END_DATE
      LEFT JOIN GCCOM_BILLING_SERVICE BS1 ON BS1.ID_CONTRACTED_SERVICE = CS1.ID_CONTRACTED_SERVICE
    where an.LAST_BILLING_DATE > an.BILLING_DATE
      and ANOMALOUS_STATUS not in ('ESTAN00004', 'ESTAN00005', 'ESTAN00008', 'ESTAN00003');

Finds open `GCCOM_ANOMALOUS` records whose `LAST_BILLING_DATE` has drifted past `BILLING_DATE`.
Follow-up, same message: "Group it with id_offered_service, and can be filtered with ID_OFFERED_
SERVICE description", and the correction script:

    update GCCOM_ANOMALOUS SET UPDATE_DATE=GETDATE(), UPDATE_USER='RMA',
    UPDATE_PROGRAM='RATE_INCORRECT_BILLPERIOD', ANOMALOUS_STATUS = 'ESTAN00005'
    where ID_ANOMALOUS in ("ID_ANOMALOUS HERE") and ANOMALOUS_STATUS in ('ESTAN00001', 'ESTAN00009');

"and can generate script base on the selected anomalies from the list only."

**New module:** `app/core/incorrect_billing_period.py` - `build_detect_query()` reproduces RJ's
join chain verbatim (only additions: a `GCCOM_PAYMENT_FORM.REFERENCE` LEFT JOIN for the account
number, and `GCCOM_COMPANY_OFFERED_SERVICE.NAME_TYPE` for the offered-service description - same
lookup table `bill_issuance_validator.py` already uses for this). Several of RJ's own column names
collide once actually run (`AN`/`ITB`/`BS1` all have their own `ID_BILLING_SERVICE`; `SS`/`SS1` both
have `NISS`) - each gets its own alias (`ANOMALY_BILLING_SERVICE`/`ITEM_BILLING_SERVICE`/`NEXT_
BILLING_SERVICE`, `NISS`/`NISS_AT_READING`) so this app's `dict(zip(columns, row))` row-shaping
doesn't silently collapse one onto another. `build_correction_script(anomaly_ids, ...)` emits RJ's
exact UPDATE as ONE batched statement over an analyst-picked `IN (...)` list - same one-statement
shape as `bill_issuance_validator.build_release_notice_script`, including RJ's own fixed
`UPDATE_PROGRAM`/`UPDATE_USER` template as the real (not `JIRAXXXX`-placeholder) defaults, same
precedent as that function's own `RELEASE_SCRIPT_DEFAULT_PROGRAM`/`USER`.

**New web routes:** `POST /api/incorrect-billing-period/detect` (stateless, re-runs fresh every
call; groups rows by `ID_OFFERED_SERVICE` via a new `_group_rows_by_offered_service` in
`web/server.py`, same "one function per grouping" convention as Case 2's own `_case2_group_rows_by_
account`) and `POST /api/incorrect-billing-period/generate` (re-runs detect fresh, keeps only the
rows whose `ID_ANOMALOUS` was in the analyst's selection - RJ: "generate script base on the selected
anomalies from the list only" - there is deliberately no "nothing selected = act on everything"
default here, unlike Case 2's own generate route).

**New menu:** `"incorrectbillingperiod"` added to `MENU_IDS`/`MENU_LABELS` in `web/menu_access.py`
and a new nav item/page in `index.html`, between Bill Issuance Validator and Bulk Checker. One flat
table (`#ibp-table`) with a group-divider row (`.ibp-group-row`) inserted wherever the offered
service changes - same select-all-visible/search/filter machinery the Detect All table already uses,
just without a second nested table - plus an offered-service filter dropdown (RJ's own "filtered
with ID_OFFERED_SERVICE description" ask) and the usual checkbox-select → Generate → Copy/Download
script flow. Existing saved Menu Access configs won't show this new menu automatically (same
documented trade-off `ALWAYS_VISIBLE_MENU`'s own comment already covers for a *new* menu id - this
one isn't force-included since, unlike Overview, it isn't the app's landing page) - an admin may
need to re-check it in Settings → Menu Access the first time.

## Futuristic full-app redesign (2026-09-23)

RJ, on Overview: "the overview does not look good, make it more futuristic, use graphs and pie
cjart that are very moder like half moon loading, make it look futuristic, the whole theme of this
application" — then picked **"Full app-wide redesign"** over an Overview-only or Overview+shared-
tokens scope, so this round is a CSS-token/shared-component reskin rather than a one-page change.

**Why tokens+components, not a per-page rewrite**: nearly every page is already built from the same
handful of classes (`.card`, `.btn`, `.nav-item`, `.data-grid`, `.sidebar`). Changing those classes
and the CSS custom properties they read from cascades the new look to every existing and future
page for a small, auditable diff in `web/static/styles.css` — the alternative (touching each page's
own markup) would have meant re-doing this for Workspace, Script, History, Dashboard, DIFF DATES,
Hierarchy, Bill Issuance, Bulk Checker, and Incorrect Billing Period individually.

**Token additions** (`:root` and `:root[data-theme="dark"]`): `--accent-2` (a cyan complement to
the existing indigo `--accent`), `--gradient-accent` (indigo→cyan), `--glow-accent` (a soft outer
glow used on hover/active states). Dark mode also got a richer "deep space" palette (`--content-bg:
#0c0e17`, `--card-bg: #161829`, etc., replacing the old flat dark greys) plus a radial-gradient
atmosphere glow behind `.content` in dark mode only (light mode stays flat/clean on purpose — the
glow effect reads as murky rather than futuristic on a white background).

**Component changes**: `.card` gets a thin gradient bar across its top edge and a soft glow on
hover; `.btn-primary` fills with the indigo→cyan gradient instead of a flat color; `.nav-item.is-
active` gets a gradient wash plus a glowing left-edge bar instead of a flat highlight; `.sidebar`
gets the same layered radial-gradient glow treatment the login screen already had; `.data-grid
thead th` gets a subtle gradient tint. One bug caught and fixed before it shipped: an early draft
added `overflow: hidden` to `.card` to keep the new top gradient bar's corners rounded, but
`.dropdown-menu` (e.g. Workspace's "Recent" query list) is an absolutely-positioned child that
pops *outside* its `.card`'s bounds — that would have clipped every dropdown living inside a card.
Fixed by rounding only the gradient bar's own top corners instead of clipping the whole card;
re-verified live afterward that the Workspace "Recent" dropdown still renders unclipped.

**The literal "half moon" ask**: added `drawGaugeChart()` to `web/static/app.js` (right after the
existing `drawPieChart`/`_bindPieInteractivity` pair, same `options.colors`/`options.onSliceClick`
contract, so it's a drop-in swap) — a speedometer-style ring spanning only the top 180°, each
category drawn as a rounded-cap arc segment sized to its share of the total, with the running total
printed in the center. Its own `_bindGaugeInteractivity` does ring-band hit-testing (distance from
center within half the stroke width, not "anywhere inside the radius" like the full-pie version)
so hover/click still work per segment. Overview's `overviewRenderPie()` now calls `drawGaugeChart`
instead of `drawPieChart` for the "Open Items by Area" chart; the `#overview-pie-canvas` element's
height dropped from 240 to 150 to match the half-circle's aspect ratio instead of wasting the
bottom half of a square canvas on empty space.

**Live-verified** (browser, both themes): Overview's gauge renders correctly in light and dark
mode with the real tunnel DB's live counts (963 total open items across DIFF DATES/Hierarchy/Bill
Issuance, matching the cards' own numbers exactly); Workspace's card/button/nav styling picked up
the new look with no layout breakage; the dropdown-clipping fix above was confirmed live, not just
reasoned about.

**Not done in this round**: no other chart type (bar/line/scatter/histogram/boxplot) was converted
to the gauge style — those stay as-is since RJ's ask was specifically about Overview's own pie/
trend charts. Revisit if the futuristic treatment should extend to Dashboard's or DIFF DATES
Detect All's charts too.

## Reading Validation/Modif (new menu, 2026-09-23)

RJ, verbatim, own SQL (parameter placeholders are RJ's own `:PARAMn` bind-
style syntax - `:PARAM0` = the sector supply id, the other four are an
optional measuring-point/device narrowing pair each):

    SELECT
        1 AS ind_detail, r.id_sector_supply, r.id_measuring_point, r.id_reading,
        r.id_device, MOD.model_name, d.serial_num AS company_meter_num,
        rtype.description AS reading_type, r.reading_prev_date, r.reading_date,
        r.reading_time_ts, r.usage_type AS usage_code, consum.name_type AS usage_name,
        st.description AS read_status, r.prev_value, r.VALUE AS reading,
        u.name_type AS reading_unit, cu.name_type AS corrected_unit,
        bu.name_type AS bill_unit, r.reading_usage AS metered_usage, r.corrected_usage,
        r.ready_usage AS bill_ready_usage, r.ind_estimate, r.ind_negative_usage,
        bp.description as billing_period, ss.niss, ss.id_sector_supply, ss.id_supply,
        COALESCE(..., R.UPDATE_USER) AS UPDATE_USER,
        (a correlated subquery against OUC_COMMON_ADMIN.GCCOM_READING_FACTOR) AS POWER_FACTOR,
        CASE WHEN r.ID_REBILLING_ACTIVITY IS NOT NULL THEN 1 ELSE 0 END AS IND_MODREB,
        rr.name as reader_name, rst.NAME_TYPE as reading_origin, e.name as digitizer
    FROM gcgt_re_reading r
    inner join gcgt_re_reading_type rtype on rtype.cod_develop = r.reading_type
    inner join gccom_consum_type consum on consum.cod_develop = r.usage_type
    inner join gcgt_re_read_status st on st.cod_develop = r.read_status
    left join GCGT_RE_READING_SOURCE_TYPE rst on rst.COD_DEVELOP = r.READING_SOURCE
    left join gccom_sector_supply ss on ss.id_sector_supply = r.id_sector_supply
    left join gcgt_me_device d on d.id_device = r.id_device
    left join gcgt_me_device_model MOD on MOD.id_model = d.id_model
    left join gccom_units u/cu/bu on ... (reading/corrected/bill unit lookups)
    left join gccom_billing_period bp on bp.id_billing_period = r.ID_BILLING_PERIOD
    left join gcgt_re_route rt on rt.id_route = r.ID_ROUTE
    left join gcgt_re_reader rr on rr.ID_READER = rt.ID_READER
    left join gcxs_users_shadow usd on CONVERT(varchar(10), usd.USER_ID) = r.UPDATE_USER
    left join (select ... max(reading_date) ... group by id_device) t on t.id_device = r.id_device
    left join gccb_employee e on e.id_employee_cb = r.digitizer
    WHERE (r.id_sector_supply = :PARAM0)
      AND ((0 = :PARAM1) OR (r.id_measuring_point = :PARAM2))
      AND ((0 = :PARAM3) OR (r.id_device = :PARAM4))
      AND (consum.ind_load_curve is null or consum.ind_load_curve = 0)
    ORDER BY r.reading_date DESC, T.max_date DESC, r.reading_time_ts desc, d.comp_serial_num desc, r.usage_type

(see `app/core/reading_validation.py`'s own module docstring for the full,
un-abbreviated version - the README copy above is trimmed for length.)

Every reading recorded for one sector supply - "we will filter primarily
by sector supply or GCCOM_SECTOR_SUPPLY.NISS, it will show all the
readings. Add filter on billing period, reading date from and to,
reading_type, reading status, consumption types" - plus, separately:
"we will add a search by account, which will lead to create 2 tabs, we
expect to have 1 or 2 niss for this, either water or electricity when
searching by account".

**New module:** `app/core/reading_validation.py` - `build_readings_query()`
reproduces RJ's join chain, the UPDATE_USER COALESCE lookup, and the
correlated POWER_FACTOR subquery verbatim (including that subquery's own
odd correlated reference to the outer alias inside its inner MAX() -
left as-is rather than "corrected", same standing rule this app follows
for every analyst-supplied query). Two changes from RJ's original, both
mechanical: (1) RJ's `:PARAMn` bind-style optional filters become this
app's usual "only add the AND clause when a value is actually given"
convention, since this app builds inline literal SQL text rather than
binding parameters; (2) `ss.id_sector_supply` is aliased `SS_ID_SECTOR_
SUPPLY` - RJ's own SELECT list has both it and `r.id_sector_supply`
unaliased, which is harmless in SSMS but would silently collapse into
one column under this app's `dict(zip(columns, row))` row-shaping (same
fix already applied to Incorrect Billing Period's own duplicate ID_
BILLING_SERVICE/NISS columns). `build_account_niss_query()` is new (not
part of RJ's pasted SQL) - the account -> NISS lookup behind "search by
account", walking PAYMENT_FORM -> CONTRACTED_SERVICE -> SECTOR_SUPPLY
forward from an account (same chain date_anomaly.py's own build_niss_
account_query already walks backward from a NISS), returning one row per
distinct sector supply with its offered-service description so each
tab can be labeled "Water"/"Electricity" instead of a bare service code.

**New web routes:** `POST /api/reading-validation/detect` (accepts
either `id_sector_supply` directly or a `niss` to resolve first via a
small lookup query - same "generic lookup, no core builder needed"
convention as `bill_issuance_case3_billing_periods`; optional `id_
measuring_point`/`id_device` narrow further, matching RJ's own :PARAM1-4)
and `POST /api/reading-validation/search-account` (account -> the
supplies for its own tabs, deduped by ID_SECTOR_SUPPLY). Both `require_
login` only - read-only Phase 1.

**New menu:** `"readingvalidation"` in `MENU_IDS`/`MENU_LABELS`, nav item
between Hierarchy Analysis and Bill Issuance Validator. Billing period,
reading type, read status, and consumption type filters are populated
dynamically from the distinct values in whatever the detect call
returned (same convention as Incorrect Billing Period's offered-service
filter) and applied **client-side**, along with the reading-date-range
and free-text search, rather than as extra server round-trips - one
supply's own reading history is never large enough to need that, and it
keeps every filter change instant. Columns are click-to-sort, reusing
`hierWireSortableHeaders`/`_hierCompareValues` as-is (both were already
written generically despite their `hier`-prefixed names).

**Phase 1 scope only** (RJ: "this is the main query for now") - display,
filter, sort, CSV export. No UPDATE/MODIF capability yet despite the
menu's own name; that's a deliberately separate, later round, same
incremental-rounds pattern every other menu in this app was built in.

### English-only descriptions, detail toggle, zebra striping, reading chain (2026-09-23)

RJ, verbatim: "try to show always english description, you can use table
GCTS_DICTIONARY with LOCALE = 'EN', also for reading validation, add
option to show all details or only important details, initially to show
only important details ... then use alternating colors for each row
(again i want modern design), each reading is being referenced by
id_reading and id_last_reading, so the id_reading of a row, is the
id_last reading of the next row, i want you to show this relation, by
hilighting the reference if a row is clicked, same with the reading
date, is referencing with a prev reading date, and value reference from
a prev_value of the previous row".

**English-only descriptions.** Every `/*i18n*/`-marked column in RJ's
original query (`reading_type`, `usage_name`, `read_status`, `reading_
unit`, `corrected_unit`, `bill_unit`, `billing_period`) now `LEFT JOIN`s
`GCTS_DICTIONARY` filtered to `LOCALE = 'EN'`, same pattern `bulk_
checker.build_bill_detail_sql` already established (`d.id = <col>.
NAME_TYPE_XI18N AND LOCALE = 'EN'` -> `d.TEXT`). The exact XI18N
companion column on each lookup table was confirmed **live**, via this
app's own Workspace page (`INFORMATION_SCHEMA.COLUMNS`) against the
tunnel DB - not assumed - since only two of the seven
(`GCCOM_CONSUM_TYPE.NAME_TYPE_XI18N`, `GCCOM_BILLING_PERIOD.PERIOD_NAME_
XI18N`) were already documented in `docs/db_schema_reference.md`. Every
join is a `LEFT JOIN` (never `INNER`) and every selected column is
`COALESCE(dict.text, original)`, so a reading with no matching
`GCTS_DICTIONARY` row still shows its native-locale text instead of
going blank. One wrinkle: `GCCOM_BILLING_PERIOD` has no `DESCRIPTION_
XI18N` companion at all, only `PERIOD_NAME_XI18N` - confirmed live - so
`billing_period`'s English lookup is keyed off that column even though
the value actually selected is still `bp.description`.

**Reading chain.** `r.id_last_reading` (a real, self-referencing FK -
`GCGT_RE_READING.ID_LAST_READING -> GCGT_RE_READING.ID_READING`,
confirmed via `docs/db_schema_reference.md`) is now selected, purely so
the frontend can compute the chain client-side; it was not in RJ's
original SELECT list at all and is never shown as its own column.

**Detail level: important/medium/full (revised same day, 2nd round).**
RJ's first ask was a two-way "important details only vs all details"
toggle; a follow-up message replaced it with three tiers: "we will have
3 option for the detail, the full option, medium option (what we
display now by defualt) and important detail which will be: [RJ's own,
smaller, explicit column list]". `web/static/app.js`'s `RV_COLUMN_DEFS`
now tags every column with a `tier` (`"important"`, `"medium"`, or
`"full"`) instead of a boolean - a column shows at its own tier and
every wider one, so "important" is a strict subset of "medium", which is
a strict subset of "full". "medium" is exactly the column set this page
already defaulted to before this round (unchanged default, per RJ's own
"what we display now by defualt"); "important" is RJ's new, smaller,
verbatim-ordered list (niss, id_reading, company_meter_num, reading_
type, reading_prev_date, reading_date, usage_name, read_status, prev_
value, reading, metered_usage, corrected_usage, bill_ready_usage, ind_
estimate, billing_period); "full" is everything, including the columns
that were "all details"-only under the old two-way toggle (reading_
time_ts, update_user, power_factor, ind_modreb, reader_name, reading_
origin, digitizer). The three-way control is now a radio group ("Detail:
Important / Medium / Full") instead of a checkbox. The table header
itself is rebuilt on every render (`rvRenderTableHeader`) rather than
static HTML, since the column set changes with the tier - same "rebuild
+ rewire each render" approach Bulk Checker's own dynamic-column tables
already use, instead of the old wire-once `hierWireSortableHeaders` call
this table used before it had a variable column set. CSV export also
now follows whichever tier is currently showing.

**Zebra striping.** Plain CSS `:nth-child(even)` on `#rv-table tbody`,
scoped to that one table id (`styles.css`) so no other `.data-grid` in
the app is affected, with a dark-theme variant alongside it (same
scoping convention Case 2's own `#biss2-table` redesign used).

**Click-to-highlight chain, with distinct colors per RJ's follow-up**
("change the row color for the referencing rows, and a different color
for readings and dates"). Clicking a row (`rvApplyChainHighlight` in
app.js) looks up, via an `id_reading -> row` map built on every load
(`rvRowByIdReading`): the row this one chains *from* (whose `id_reading`
equals the clicked row's `id_last_reading`) and the row that chains
*from* this one (whose `id_last_reading` equals the clicked row's
`id_reading`). Three separate colors, chosen to read distinctly against
each other and against zebra striping (`styles.css`):
- the clicked row itself (`rv-row-selected`) - indigo/accent, the app's
  usual selection color;
- the referencing/referenced row on the other end of the chain
  (`rv-row-linked`) - violet, deliberately a different hue from both the
  selection color and the two cell colors below;
- the `reading_date`/`reading_prev_date` cell pair (`rv-cell-linked-
  date`) - amber;
- the `reading`/`prev_value` cell pair (`rv-cell-linked-value`) - teal/
  green.

Clicking the same row again clears the highlight.

**Two reference modes (4th round).** RJ: "add a new referencing mode,
the first mode is what we have now which is by id reading and id_last
reading, the new referencing mode is by row order, the idea is the
first row is referencing to its lower row that it is following, for
example row 1 reading prev date and prev value, references row 2
reading date and value, make this a toggle a radio button ... by
default will be the id reading and id_last reading mode". A second
radio group ("Reference mode: ID Reading / ID Last Reading" vs "Row
Order") now sits above the table, defaulting to the original FK-based
mode. `rvFindChainRows(selRow)` in app.js picks how the linked "prev"/
"next" row is found:
- **ID Reading / ID Last Reading** (default, unchanged): the real
  `ID_READING`/`ID_LAST_READING` chain, via `rvRowByIdReading` - a data
  relationship, independent of how the table happens to be sorted or
  filtered.
- **Row Order**: purely positional - whichever `<tr>` is physically the
  next sibling below the clicked row *in the currently rendered table*
  is treated as the row the clicked row's `reading_prev_date`/`prev_
  value` refer to, and the row directly above is treated as the row
  that refers to the clicked one. This is a plain DOM-sibling lookup
  (`selRow.nextElementSibling`/`previousElementSibling`), not a data
  lookup, so it automatically respects whatever sort or filter is
  currently active, and needs no server round-trip.

Both modes share the exact same cell-highlighting logic once `prevTr`/
`nextTr` are found - only how those two rows are located differs.

### Inline editing + Generate Update Script (2026-09-25)

RJ: "on the same reading update menu, I want to be able to update the
following columns reading prev date, reading date, reading_type (make
it as dropdown, and in the update script you will use the id not the
description), prev_value, value, reading_usage, corrected_usage, ready
usage. Only this columns. Any update in the dates and reading values
(the one we have referencing) should reflect on the referenced value
... once the values are update, we will generate an update script for
GCGT_RE_READING, with the updated values, in the where clause, we need
to put the original values."

**Editable columns.** Exactly the eight RJ named - `app/core/reading_
validation.py`'s `EDITABLE_COLUMNS` maps each UI column key to the real
GCGT_RE_READING column name and a coercion "kind":

| UI column        | DB column          | kind     |
|-------------------|---------------------|----------|
| reading_prev_date | READING_PREV_DATE   | datetime |
| reading_date      | READING_DATE        | datetime |
| reading_type      | READING_TYPE        | code     |
| prev_value        | PREV_VALUE          | decimal  |
| reading           | VALUE               | decimal  |
| metered_usage     | READING_USAGE       | decimal  |
| corrected_usage   | CORRECTED_USAGE     | decimal  |
| bill_ready_usage  | READY_USAGE         | decimal  |

Every other column stays read-only. Editable cells get a light-blue
background (`rv-cell-editable` in styles.css) so they're visually
distinct before any edit is made.

**Reading Type is a dropdown, keyed by code, not description.**
`build_readings_query` now also selects `r.reading_type AS reading_
type_code` (the raw code) alongside the existing translated `reading_
type` description column - the dropdown (populated once per session
from the new `build_reading_types_query()` / `GET /api/reading-
validation/reading-types`) is keyed by that raw code, and it's the raw
code that travels into the diff/update script, per RJ's own "use the id
not the description". Selecting a new option also updates the row's
display description in-memory so the two stay in sync visually.

**Cascading edits.** Only the four columns RJ called "the one we have
referencing" cascade - `reading_prev_date`, `reading_date`, `prev_
value`, `reading` (matching `app/core/reading_validation.py`'s
`CASCADING_COLUMNS`); `reading_type` and the three usage columns never
cascade. `rvCascadeEdit` in app.js reuses `rvFindChainRows` - the exact
same function the click-to-highlight feature already uses - so a
cascade follows whichever **reference mode** (ID Reading/ID Last
Reading, or Row Order) is currently selected, matching both of RJ's own
examples ("if by row ... it should affect the upper row" / "by
reference of id_last reading ... the next upper row should have..."):
editing a row's `reading_prev_date`/`prev_value` updates the linked
row's `reading_date`/`reading` to match, and editing a row's `reading_
date`/`reading` updates the linked row's `reading_prev_date`/`prev_
value` to match - a single hop, not a chain of further cascades.
(`rvFindChainRows` itself was generalized in this round to read the
id_reading off whichever row element is passed to it, rather than only
the globally-clicked one, so it could be reused for editing any row,
not just the currently-highlighted one.)

**Dirty tracking.** `rvOriginalByIdReading` snapshots every editable
column's value per row at load time; `rvDirtyIds` is recomputed after
every edit by comparing current vs. snapshot (a cell edited back to its
original value un-marks the row). A dirty row gets a left accent bar and
its editable cells get a warm highlight; a "N row(s) with pending edits"
line and the Generate button track `rvDirtyIds.size`. "Reset edits"
restores every row to its snapshot.

**Generate Update Script.** `POST /api/reading-validation/generate-
script` (require_editor, same permission tier as the generic `/api/
script/generate`) takes the dirty rows' `{id_reading, edits: [{column,
old_value, new_value}]}` and builds `diff_engine.RowChange`/`CellChange`
objects directly (Reading Validation keeps its own separate result set
from the last `/detect` call, not the single shared Workspace
`QueryState` the generic script route depends on, so this builds
`RowChange`s from what the frontend posts instead of reusing that
session-bound endpoint) - then calls the SAME `script_generator.
generate_update_script`/`generate_rollback_script` every other menu's
"Generate Script" button already uses. That gets RJ's own requirement
for free: `build_update_statements`' WHERE clause already guards every
changed column on its **original** value (`_where_predicate_with_
changed_columns`), on top of the `ID_READING` key - exactly "in the
where clause, we need to put the original values" - and stamps the
usual `update_program`/`update_date`/`update_user` audit columns. Each
value is coerced server-side via `reading_validation.coerce_edit_value`
(decimal/datetime/raw-code, mirroring `diff_engine.coerce_edited_value`
but scoped to this page's fixed, known column set) before being handed
to `sql_format.format_sql_literal`, so numbers and dates come out of the
generated script correctly typed (unquoted numbers, `'YYYY-MM-DD ...'`
date literals) rather than as quoted strings. Generated scripts are also
recorded in Script History (`table_name="GCGT_RE_READING"`), same as
every other script-generating menu.

### Modified-cell highlighting, date display, auto-calculated usage (2026-09-25 follow-up)

RJ: "make the values that are updated to be know, maybe make it bold and
change the color to mark it as modified. Also the dates, remove the
:0000, then the corrected usage, reading usage and ready usage should
automatically be updated as well if you change the value. for reading
usage, it is equal to the value - prev_value, for [corrected usage and
ready usage] it is equal to the value - prev value, multiplied by the
multiplier column in gcgt_me_usage_type meter using the id_device of
the re_reading and the usage_type."

**Per-cell modified marker.** `rv-row-dirty` already tinted a whole row
that had ANY pending edit; this round adds a per-CELL marker
(`rv-edit-dirty` in styles.css, set in `rvRenderTable`/`rvRenderCell`)
that bolds and re-colors only the specific input/select whose value
differs from `rvOriginalByIdReading`'s snapshot for that column - so on
a dirty row you can tell at a glance exactly which field(s) changed, not
just that the row has some edit somewhere.

**Dates display without the midnight time-of-day.** Every `reading_
prev_date`/`reading_date` in this app's real data is a midnight
timestamp, so `app.js`'s new `rvStripMidnightTime` strips a trailing
`" 00:00:00"` off both columns once, at row-ingestion time (`rvSetRows`)
- not just at render time - so the stripped string is also what ends up
in the original-value snapshot, the cascade, and what's ultimately sent
to `/api/reading-validation/generate-script` as `old_value`/`new_value`.
A row with a genuine non-midnight time (none seen in this app's own
data) is left untouched, since the strip only matches an exact
`" 00:00:00"` suffix; `coerce_edit_value`'s existing date-only fallback
format already parses the stripped `"YYYY-MM-DD"` string back correctly
server-side, no backend change needed for this part.

**Usage multiplier.** `build_readings_query` now also LEFT JOINs
`GCGT_ME_USAGE_TYPE_METER` (RJ's own "gcgt_me_usage_type meter" -
live-confirmed via this app's own Workspace `INFORMATION_SCHEMA.COLUMNS`
query against the tunnel DB, 2026-09-25) on `(ID_DEVICE, COD_USAGE_TYPE)`
matched to the reading's own `id_device`/`usage_type`, selecting its
`MULTIPLIER` column as `usage_multiplier`. Live-confirmed 1:1 (no
fan-out) against several real readings before wiring it in.

**Auto-calculated usage columns.** `app.js`'s `rvRecalcUsage(row)`
recomputes all three usage columns from the row's current `reading`/
`prev_value`/`usage_multiplier` whenever `reading` or `prev_value`
changes - by direct edit (the table's `change` listener) or by cascade
propagation onto a linked row (`rvCascadeEdit`), matching RJ's "should
automatically be updated as well if you change the value" for BOTH
paths:
- `metered_usage = reading - prev_value`
- `corrected_usage = bill_ready_usage = (reading - prev_value) * usage_multiplier`

A missing/non-numeric multiplier falls back to `1` (no scaling) rather
than blanking the usage columns. The three usage columns stay editable
by hand too (RJ never asked to lock them) - a manual edit simply gets
overwritten the next time `reading`/`prev_value` changes again, same as
any other cascade-driven field.

## TNB CYCLE/DISC Analysis (2026-09-25)

RJ: "display all re_reading, which have a cycle reading and a
disconnection reading having the same reading date and one of them is in
status Terminated not billed. this will be 1 row grouped by id_sector
supply ... NISS, BILLING PERIOD IN WORDS, details of cycle ... now same
columns for Disconnection reading. Add the filters by billing period and
niss".

- **Query:** `app/core/tnb_cycle_disc.py` - `build_tnb_cycle_disc_query()`.
  Codes live-confirmed against the tunnel DB: Cycle = `TIPTL00003`,
  Disconnection = `TIPTL00010`, Terminated Not Billed = `8000STSRED`.
- **Shape:** one row per cycle/disconnection pair, cycle columns (`c_*`)
  and disconnection columns (`d_*`) side by side: ID Reading, Reading
  Type, Prev. Date, Reading Date, Prev. Value, Value, Reading Usage,
  Corrected Usage, Ready Usage, Read Status. Headline columns: NISS,
  Billing Period (English, via GCTS_DICTIONARY), Usage.
- **Ready usage condition (added same day):** at least one of the cycle
  or disconnection must have a non-zero READY_USAGE (NULL counts as
  zero); the partner may be zero. Live: 3,773 pairs across 3,679
  supplies, scan ~13s.
- **In Contract indicator:** `in_contract` = 1 when any non-cancelled
  (`STATUS <> 'ESTSC00005'`) row in
  `OUC_COMMON_ADMIN.GCCOM_CONTRACTED_SERVICE` for the same
  `ID_SECTOR_SUPPLY` has `FROM_DATE <= reading_date` and `END_DATE`
  empty or `>= reading_date`. Shown as a Yes/No column with its own
  filter. Live: 53 of the 3,773 pairs are outside any contract.
- **Matching:** same `id_sector_supply` + same `reading_date` + same
  `usage_type`. usage_type stops multi-register electricity supplies
  (kWh + kW demand) from cross-joining every cycle with every
  disconnection. Live: 5,567 pairs across 5,368 supplies, so a few
  supplies have more than one row (several registers, or the pattern on
  another date).
- **Performance:** a `tnb` CTE first narrows to the (supply, date,
  usage_type) keys with a TNB cycle/disconnection reading, then joins
  both readings: about 23s live, down from about 46s for the naive
  self-join.
- **Route:** `POST /api/tnb-cycle-disc/detect` (require_login, read-only)
  returns `{rows, count, supply_count}`.
- **Page:** menu id `tnbcycledisc`. Scan once, then filter client-side by
  Billing Period (newest first; matches the row's period or either
  side's own period), NISS (partial match) and "TNB side" (either /
  cycle / disconnection / both). Sortable columns, CSV export of the
  filtered rows, and a red status cell on whichever side is TNB.
- **Menu Access fix (same day):** after the first restart the page didn't
  show. RJ's saved Menu Access config predated the new id, and the old
  rule kept unknown ids hidden. `web/menu_access.py` now saves
  `known_ids` alongside each config: any page added after the last save
  appears for every role automatically, while a page the admin saw and
  unticked stays hidden. Configs saved before this change are treated as
  knowing every id except those in `MENU_IDS_ADDED_BEFORE_TRACKING`.

## Hierarchy Analysis: "Period Billed" column (2026-09-27)

RJ: "add a new column saying if the period is already billed or not ...
connect to gccom_contracted_service using id_sector_supply ... not
cancelled and the reading_date is within the from_date and end_date ...
connect it to gccom_bill ... the reading prev_date ... equal or +1 will
be the last_billing_date ... and the reading_date is equal to the
billing_date ... bill_type should be TFGEN0001 (similar)". Add a filter.

- `hierarchy_analysis._period_billed_expr` adds `PERIOD_BILLED` (1/0) to
  `build_pending_primaries_query`, computed on the outer query (once per
  shown primary): EXISTS a `GCCOM_CONTRACTED_SERVICE` on the same
  `ID_SECTOR_SUPPLY`, `STATUS <> 'ESTSC00005'` (Cancelled), `FROM_DATE <=
  READING_DATE` and `END_DATE` empty or `>= READING_DATE`, with a
  `GCCOM_BILL` where `BILL_TYPE = 'TFGEN00001'`, `BILLING_DATE =
  READING_DATE` and `LAST_BILLING_DATE` = `READING_PREV_DATE` or +1 day
  (all compared as dates).
- "TFGEN0001" doesn't exist in the DB; `TFGEN00001` is the real code (the
  main bill type, 165M rows) - that's what's used.
- Page: "Period Billed" column (Yes in red), "Period billed" filter
  (All/Yes/No), a KPI card, and the column in the CSV export.
- Live 2026-09-27: 75 of the 1,000 pending primaries already had a
  matching bill; the check adds ~5s to the scan.

## Hierarchy Analysis: page redesign (2026-09-27)

RJ: "change the layout it is confusing, also the colors and KPI, i want
it to be modern, using gauge meter style ... the reading and details, i
want it to be a popout ... that can be maximized. the filters are not
organized, by default the information about the functionality should be
collapsed". Front-end only (index.html / app.js / styles.css, all new
classes prefixed `hx-`); no server or query changes.

- **About this page** - the old subtitle, draft-warning banner and color
  legend now live in one `<details>` that starts collapsed.
- **Command bar** - Detect, the result summary + filtered count, and an
  Export menu (CSV / Excel / "include rows hidden by filters").
- **Dashboard** - three SVG semicircle gauges with needles: Period
  already billed %, Primary-only fixes %, Anomalous reads %. Clicking a
  gauge toggles its filter (highlighted "filtering"). Stat tiles: total
  ready usage (accent tile), pending primaries, distinct NISS,
  secondaries (+avg), oldest period. Calc-module split is one stacked bar
  with a legend. All recomputed from the visible rows.
- **Filters** - collapsible panel with a grid of labelled fields, a
  segmented All / Billed / Not billed control for Period billed, a
  toggle switch for Primary-only, an active-filter count badge, and
  Clear in the panel header.
- **Table** - reordered to NISS, Measuring point (+main MP), Billing
  period, Read status, Period, Ready usage first. Status and Period are
  colored pills; primary-only rows get a green left accent, anomalous an
  amber one; sticky header with its own scroll. Clicking a row opens its
  detail.
- **Pop-outs** - Hierarchy Detail is now a modal (summary stats: members,
  not billed, ready usage, period billed) instead of a card at the bottom
  of the page; 📖 Readings opens the reading history on top of it. Both
  have a maximize/restore button (⤢), close on ✕, backdrop click or Esc
  (Esc closes the top-most first), and lock page scroll while open. The
  reading-history pop-out is shared with Bulk Checker, which gets the
  same maximize button.

## Temp Dashboard (2026-10-11)

RJ: "create a new menu temp dashboard, optimize and use the query that i will give
you, I want to get all account where there is reading for them". Menu id
`tempdashboard`, `app/core/temp_dashboard.py`, `/api/temp-dashboard/detect`
(billing period default 10000000238, optional single account, 5-min timeout).
Source support_admin.ddi_new_offering WHERE BILL_AMOUNT_OCT IS NULL; flags
WITH_ELE / WITH_READING_ELE / WITH_WATER / WITH_READING_WATER over active services
(status not ESTSC00001/4/5), readings READ_STATUS <> 0500STSRED, READING_TYPE IN
(TIPTL00003, TIPTL00005). Optimized: 4 correlated EXISTS per row -> services and
the period's readings read once, flags = MAX() per account (same answer). One row
per account. FIX flagged to RJ: his WITH_READING_WATER block used
id_offered_service = 1 (copy of the Electricity block) - uses 19 here.
Page: KPI cards (all / with a reading / no reading / with Electricity / Electricity
reading / with Water / Water reading) filter + tint rows; default view = with a
reading; table shows the first 2,000 rows, Copy accounts / CSV export cover all.
Live 2026-10-11: the app login (ouc_read_only) gets "SELECT permission was denied on
SUPPORT_ADMIN.ddi_new_offering" -> RJ: "replace table to EWA_DDI_ELIGIBILITY"
(OUC_COMMON_ADMIN, same columns, readable). There "no October bill" is 0, never NULL
(0 NULL / 56,883 zero / 166,674 rows), so the filter is ISNULL(BILL_AMOUNT_OCT,0) = 0.
Full run: 56,883 accounts, 35,148 with a reading (Electricity 31,180 of 56,857;
Water 34,563 of 56,794), ~15.5s; account 1099311910 = YES/NO/YES/NO.
Same day: ELE_BILLED / WATER_BILLED columns. RJ: "i am saying read_status =
'7000STSRED'" - billed = the service's sector supply has a reading of the same
period and reading types (TIPTL00003/TIPTL00005) with READ_STATUS = 7000STSRED
(`rb` CTE; replaces a first GCCOM_BILL-based version).
KPI cards "Electricity / Water read, not billed"; rows amber when read but not billed.
Same day: RJ "to consider with reading, the read_status should be '5000STSRED',
'7000STSRED',6000STSRED" - WITH_READING_* now READ_STATUS IN (5000 Consumo Anomalo,
6000 Enviado a Facturar, 7000 Facturada) instead of <> 0500STSRED (`READING_STATUSES`).
Same day: RJ "add filters, with reading ele, not billed ele, with reading water, not
billed water or both" - filter row has an Electricity and a Water dropdown (Any / With
reading / Read, not billed / Billed / No reading) and Match = Both (AND) / Either (OR);
combined with the KPI card and search; Copy / CSV follow the filters. Clear resets.
Same day: RJ "change it bill_amount_set is null then main focus for now is billing
period september" - source filter now BILL_AMOUNT_SET (`BILL_AMOUNT_COLUMN`), default
period 10000000237 (9-September 2026). Live: BILL_AMOUNT_SET has 0 NULLs / 3,248 zeros,
so the filter stays ISNULL(BILL_AMOUNT_SET, 0) = 0 (covers "is null" + stored zeros).
Same day: RJ "let's focus on this accounts for now" (387 accounts). The Account box is
now a textarea: paste accounts (one per line / comma / space, an "account" header is
ignored); `temp_dashboard.parse_accounts` -> `AND o.ACCOUNT IN (...)`. The route returns
`requested_accounts` + `not_found`; the summary lists pasted accounts that came back
missing. A pasted list switches the KPI view to All; the list is remembered per browser.
Live, September (10000000237), the 387: all in EWA_DDI_ELIGIBILITY with BILL_AMOUNT_SET 0;
376 with a reading / 11 without; Electricity read 337, billed 220, read-not-billed 117;
Water read 362, billed 157, read-not-billed 205; 79 have no September bill in GCCOM_BILL.
Same day: RJ "allow to add multiple account filter same as what i pasted" - the
filter-row Search is a textarea too: one value = contains search, several pasted
accounts (line / comma / space, "account" header ignored) = exact list filter on the
loaded rows; shows "N accounts pasted - M not in results" (hover lists the missing).
Clear also empties it. Combines with the KPI card and the Electricity / Water filters.

### Temp Dashboard tab 2: "SANITARY not Match Water Status" (2026-10-12)

RJ: "in ITEMS_TO_BILL it has 2 or more record with the same END DATE AND INI DATE, and
the status of our target is not billed, and then using the same reading item to bill get
the water item to bill, using the billing service and id offered service from gccom
contracted service, the water should be billed already for that billing period and ini
date and end date".
- The page now has a sub-nav: "Accounts & readings" (tab 1, unchanged) and this tab.
- Query `temp_dashboard.build_sanitary_mismatch_query(bp)`, route
  `POST /api/temp-dashboard/sanitary-mismatch` (default period 10000000237, September):
  - target: Sanitary item (offered service 190 via GCCOM_BILLING_SERVICE ->
    GCCOM_CONTRACTED_SERVICE), STATUS <> STTOBILL07, whose billing service has >= 2
    items with the same INI_DATE + END_DATE (GROUP_COUNT; GROUP_ITEMS lists them);
  - water: item sharing a reading with it (OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL), offered
    service 19, STTOBILL07, same ID_BILLING_PERIOD, INI_DATE, END_DATE;
  - Mismatch = no Billed Sanitary item in the group (SAN_BILLED_IN_GROUP = 0).
- ITB statuses (live GCCOM_ITEMS_TO_BILL_STATUS): 00 Anomalous, 01 Pending, 04 Cancelled,
  05 Modified consumption, 06 Resolved without billing, 07 Billed, 08 Sent to curve
  aggregation, 09 Hierarchy in calculation.
- Page: KPI cards All / Mismatch (default) / Sanitary twin billed / one per status; rows red
  for mismatch, green otherwise; search accepts a pasted NISS / account / ITB list; Copy
  NISS + CSV export follow the filters. Auto-runs the first time the tab is opened.
- Live September: 1,070 not-billed Sanitary items with a Billed Water twin, 3.5s; 1,064
  already have a Billed Sanitary twin (939 Cancelled + 123 Modified consumption + 2
  Anomalous); **6 items / 3 NISS mismatch**: 10393601-701 and 10429834-701 (both items
  Cancelled, Water billed), 10519469-701 (both items Anomalous, Water billed).
- Same day, RJ "forget about cancelled, only status 0000": target = STTOBILL00 (Anomalous)
  only (`ITB_TARGET_STATUS`), and Cancelled (STTOBILL04) items are left out of the
  same-INI/END group count (`ITB_CANCELLED`). Default view = All. Live September: 4 items /
  3 NISS, 1.2s - 10519469-701 (2 Anomalous, no Billed Sanitary = mismatch, Water bill
  1074848753); 10555477-701 and 10651672-701 (1 Anomalous + 1 Billed Sanitary twin).

### Wrong Bill Case 1 rebilling: only Invoiced bills, Water first (2026-10-14)

RJ: "double itb is working in my system but the one from high bill sanitary cannot be
processed by my system if i insert it". Both use the same insert
(`double_itb.rebilling_insert_lines`); the live comparison of the tagged activities
showed the difference is the data:
- Every processed DOUBLE ITB activity held **Invoiced** bills (real BILL_NUMBER,
  EXPIRATION_DATE, COLLECTION_STATUS). The High Sanitary ones held freshly **Generated**
  bills (BILL_NUMBER = ID_BILL, no expiry / collection status); the 2026-10-09 ones
  were rejected (ESTREF0003) and their bills ended Cancelled.
- DOUBLE ITB inserts the Water bill first and the Sanitary second; High Sanitary
  inserted the Sanitary first.
Fix in `unusual_sanitary.build_rebilling_script`: `REBILLABLE_STATUSES` = Invoiced
(ESTFAC0005) only - an activity with any non-invoiced bill (Generated ESTFAC0008 etc.)
is skipped with a warning ("rebill after invoicing"; reverses the 2026-10-09 "even
generated" rule); info rows now Water bill(s) first, Sanitary last.
Activities 21296002-21296011 (inserted 2026-10-14 17:12, In process, 20 Generated
bills set to Disputed) were given a by-hand rollback (bills back to ESTFAC0008).

### Overview audit: every card = its page's headline number (2026-10-21)

RJ: "make sure all overview aligns with its real application in the menu". Each card's
count was compared live with the number its page shows after Scan:
- Matched already: DIFF DATES (1), Hierarchy (812), Bill Issuance Case 1 (161) / Case 4 (513),
  Incorrect Billing Period (24), TNB Cycle/Disc (2,375), Disconnection TNB (5,144), Wrong Stuck
  (both tabs), Wrong Bill Cases 2-4 (5 / 176 / 11), Anomalies Statistics (4,684 / 2,498),
  Pending SR (37).
- Fixed: Bill Issuance Case 2 / Case 3 (page exclusions - see below); Rebilling Monitor (card
  counted only ScriptGen-tagged open activities, 3, while the page's main tab shows all open
  activities, 2,511 -> card now = `rebilling_monitor_open` count and opens that tab); DOUBLE ITB
  (card showed "needs rebilling", page headline is anomalous items -> same as page); Wrong Bill
  Case 1 (card ran the raw query, page uses `alerts.detect_unusual_sanitary` -> page function).
- Added cards for menus built after the Overview: Reading Discrepancies (pending validation
  > 3 days) and FIX BILLING CAMPAIGN 2026 (campaign customers). Both also feed the daily digest.
- Rule: every counter in `_OVERVIEW_COUNTERS` calls the page's own detect function and returns
  the field the page's summary leads with - never a separate query.

### Overview Bill Issuance cards = page numbers; "Query used" for parallel queries (2026-10-21)

- RJ: "why in the overview there is 600++ but when i check detail it is only 9?" - live:
  Overview Case 3 = 677 raw rows; the Case 3 page removes the 668 accounts already in Case 1 /
  Case 2 -> 9. `_ov_biss2` / `_ov_biss3` now call `bill_issuance_case2_detect` /
  `bill_issuance_case3_detect` directly, so the card shows the page's own number (Case 2 also
  gains the Case 1 exclusion it was missing).
- RJ: "the query info is still not there" - the button was there, but its popup said "No query
  has run": queries run through `_run_queries_parallel` (Bill Issuance cases, several Overview
  cards) execute in worker threads, which did not inherit the capture context. Workers now run
  in `contextvars.copy_context()`, so those statements are captured too.

### DOUBLE ITB tab 2: Double ITB - Sanitary only (2026-10-24)

RJ: "in the double itb menu, add a new tab, double ITB sanitary only (means the water is ok, but
still have in sanitary)". The main list only scans Water / Electricity (a Sanitary duplicate only rides
along as the twin of a Water duplicate), so a Sanitary duplicate whose Water is fine never showed.
- `POST /api/double-itb/sanitary-only` -> `double_itb.build_sanitary_only_query()`: a Sanitary (190)
  item to bill Anomalous (STTOBILL00) with a Billed (STTOBILL07) twin on the same billing service and
  the same INI_DATE / END_DATE; Water = the Water (19) service of the same payment form and the same
  supply (GCCOM_SECTOR_SUPPLY.ID_SUPPLY); kept only when that Water has NO Anomalous item for those
  dates. Shows ready usage / needs rebilling, reading types, the Water NISS and its items for the dates.
- Page: DOUBLE ITB now has tabs "Water & Electricity" (existing) and "Double ITB - Sanitary only":
  KPI cards (duplicates + accounts, needs rebilling, zero usage, water billed, water not billed / no
  water), billing-period and reading-type cards, all click-to-filter; search, copy accounts, CSV.
- Read-only list for now (no fix script on this tab). Restart needed (new route), then Ctrl+F5.

### run_web.py restarts automatically (2026-10-23)

RJ: "why we cannot auto close the pid now? before it is not a problem". run_web.py now restarts
instead of reattaching: if port 8420 is busy it asks that server for its PID (`/api/server-info`,
unauthenticated), stops ONLY that ScriptGen process (`taskkill /PID <pid> /F`), waits for the port to
free, and starts a fresh server with the current code. Something else on the port (no ScriptGen
server-info answer) is never killed - the old "already running" message is shown instead.
`python run_web.py --attach` keeps the old behaviour (just open the running one).
Note: the packaged ScriptGen-Web.exe gets this only after rebuilding with build_web.bat.

### FIX BILLING: cycle readings only, highest date per account + subsidy tab moved (2026-10-23, later)

RJ: "only consider cycle readings, and should only be by account, mostly will have water and
electricity, get the highest per account to show only 1 record per account also merge here as new
tab the tmp dashboard for unbilled subsidized".
- Subsidized - planned billing: readings limited to Cycle (TIPTL00003). The account's PLANNED BILLING
  DATE = the highest planned date (reading date + 3) of its cycle readings; Electricity planned and
  Water planned are shown as separate columns. Day bars use that date. Live: 166,819 accounts with a
  cycle reading, 166,364 fully billed, 455 with a not-billed cycle reading, dates 08-19 .. 10-03.
- Temp Dashboard "Subsidized, bill not generated" moved to FIX BILLING CAMPAIGN 2026 as tab 3 (same
  ids, same route `/api/temp-dashboard/subsidy-missing-bill`; Query used / Refresh now filed under
  FIX BILLING). Removed from Temp Dashboard.
- Restart needed (query change), then Ctrl+F5.

### FIX BILLING CAMPAIGN tab 2: Subsidized - planned billing (2026-10-23)

RJ: "for all the subsidized account, i want to see the planned billing date on their readings for
September 2026, make KPI" + "tell me if it has subsidy wallet and how much and the behaviour in
description" + "use GCGT_RE_READING.reading_date +3".
- FIX BILLING CAMPAIGN 2026 now has tabs: **Campaign requests** (existing) and **Subsidized - planned
  billing**. `POST /api/fix-billing-campaign/subsidy-planned` ->
  `fix_billing_campaign.build_subsidy_planned_query(billing_period)` (default 10000000237 = Sept 2026).
- Subsidized = active service on a Bahraini First Account tariff (E-D2 10000000003, W-D2 10000000004,
  E-D2-NM 10000000006 - same rule as the Temp Dashboard subsidy tab). Readings = GCGT_RE_READING of
  those services' supplies in the period. **Planned billing date = READING_DATE + 3 days.**
  Billed = 7000STSRED / 7001STSRED.
- One row per account: tariffs, readings, first / last planned billing date, earliest planned date of a
  not-billed reading, billed / not billed counts, every reading (reading date -> planned date, status,
  type), subsidy wallet id / amount / behaviour description.
- KPIs (click = filter): accounts, with / without reading, all billed, has not-billed reading, planned
  date passed but not billed, not billed planned today or later, with / without wallet (+ amount).
  Day bars (first planned date per account, red = not billed), wallet-behaviour and tariff cards.
- Live 2026-10-23: 166,833 accounts, 160,003 fully billed, 6,824 with a not-billed reading (all past
  their planned date), 21,974 with a wallet (2,535,511.619). ~52 s. Restart needed (new route).

### FIX BILLING CAMPAIGN: payment day filter (2026-10-25)

RJ: "we added paymentday in the credit wallet and the rccs attribute, and the request in external
messages in is deductionDay ... i need a filter for those with payemnt day (deductionDay on the
request) and the paymentday in the wallet table is null".

- Live schema: wallet payment day = `EWA_GCCOM_SUBSIDY_WALLET.FIXED_DAY`; RCCS attribute =
  `GCCC_COMPLAINT_ATT` `RCCSDEDDAT`; request = JSON `$.deductionDay`.
- New columns: Payment day (FIXED_DAY) in the wallet group, deductionDay in the request group,
  Deduction day (RCCSDEDDAT) in the RCCS group.
- New scope `day_no_wallet_day` ("Requests - deductionDay set, wallet payment day NULL"): request
  has a deductionDay, the wallet exists, `FIXED_DAY IS NULL`. Plus a clickable KPI card with the
  same rule (works on any scope). Python change - restart needed.
- Live 2026-10-25 (credit requests since 10-16): 24,603 requests, 14,908 with deductionDay,
  14,843 of them have a wallet, **14,377 with FIXED_DAY NULL**, 65 have no wallet; where FIXED_DAY
  is filled it always equals deductionDay. Note: 11,001 of the 14,908 have no noBankAmount in the
  request.

### New menu: Billing Statistics (2026-11-04)

RJ: "create a new Dashboard, Billing Statistics. Focused on accounts. counting how many by Billing
Status, add filter and KPI. lets have November 2026 (use the current date to determine which billing
period is displayed), also have a quick card for Subsidized, normal customer, and ones enrolled in
fixed billing using table ewa_gccom_fixed_billing. Will be good to have also some category per
tariff and per signal in GCCOM_PAYMENT_FORM. By default lets focus on Service bills, but there will
be filter of other bill type." + "make very good dashboard good color modern".

- Files: `app/core/billing_stats.py`, route `POST /api/billing-stats/detect`
  (`{billing_period: null = today's period, bill_types: ["TFGEN00001"] | [...] | ["ALL"]}`),
  `web/static/billingstats.js` + `billingstats.css`, nav item / page `billingstats`, menu id in
  `web/menu_access.py`, Overview card `billingstats` (= distinct accounts, Service bills, current
  period - kept out of the daily digest, it is not an anomaly).
- Live schema used (checked 2026-11-04): current period = `GCCOM_BILLING_PERIOD` with today between
  `INITIAL_DATE` / `END_DATE` (10000000239 "11-November 2026"); bill types = `GCGT_ATTRIBUTE_VALUES`
  master `GENBILLTYP` (TFGEN00001 Service); statuses = `OUC_ADMIN.GCCOM_BILL_STATUS`; tariff =
  `GCCOM_BILLING_SERVICE.ID_FARE` -> `GCCOM_FARE.RATE_CODE`; signal = `GCCOM_PAYMENT_FORM.COD_TYPE`
  (COD00..COD14, no description table found - codes shown); fixed billing =
  `OUC_ADMIN.EWA_GCCOM_FIXED_BILLING` `IND_ACTIVE = 1` (45,565 rows live, all active, enrolled
  2026-10-18 .. 11-02); subsidized = active service on E-D2 / W-D2 / E-D2-NM (same rule as FIX
  BILLING tabs).
- Counting: one SQL row per combination (status set, tariff set, signal, subsidized, fixed) with
  DISTINCT accounts, so totals count each account once; a status / tariff bar counts the accounts
  having that status / tariff.
- Page: gradient hero with the period badge, sticky filter bar (period, customer, fixed billing,
  tariff, signal, bill-type chips - Service default, status chips), KPIs (accounts, bills, billed
  amount, pending amount, statuses), 3 segment cards (Subsidized / Normal / Fixed billing - click to
  filter), status bars + donut, tariff and signal bars, status x segment heat table, CSV export.
- New route + new menu - restart needed, then Ctrl+F5.
- Live 2026-11-04 (November, Service bills): 441,718 accounts in 613 combinations, 166,269
  subsidized, 45,446 fixed billing enrolled; ~30 s (per-account status / tariff lists built with
  grouped STRING_AGG - the first correlated version ran > 2 min).
- RJ 2026-11-04 (later): "i want the status filter at the top, and by default filtering Invoiced
  only" - Bill status chips are now the first row of the filter bar, plus an "All statuses" chip;
  default (and Clear filters / period or bill-type change) = Invoiced (ESTFAC0005) only. Overview
  card follows: accounts with an Invoiced Service bill in the current period.
- Also 2026-11-04: `data/config.json` got corrupted ("Extra data" -> every DB call 500) when
  parallel queries rewrote the recent-queries list at the same time. File repaired (recent queries
  list cleared); `app/config.py` `save_config` now writes a temp file under a lock and swaps it in
  atomically, `load_config` retries a read that races the swap.

### Bill Issuance Validator: 5002NOTEMP check + "Temp Stop PCAL" view (2026-11-08)

RJ: "in the bill issuance validator can you check if we consider 5002NOTEMP on all tabs, what is
the effect, is there any?" -> "ok proceed with recommendation".

- Finding (live 2026-11-08): no tab used 5002NOTEMP ("Temp Stop PCAL" in
  `OUC_ADMIN.GCCOM_NOTICE_TMP_STATUS`). Every Case gates on 5000NOTEMP "For validation" on an
  Invoicing (ESTFAC0012) bill. On Invoicing bills: 5000 = 13,314 notices / 7,009 accounts;
  5002 = 73,550 notices / 43,537 accounts (November Service bills, set by the bill batch Nov 1-3;
  90 accounts have both).
- Effect if 5002 were added to the gate (each tab's own query re-run): Case 1 +1, New Contract
  Match +36, Case 2 no change, Case 3 ~206 -> ~41,604, Case 4 ~921 -> ~2,933. The Case 3 / release
  scripts would also flip PCAL temp stops to 1000NOTEMP.
- Decision: Cases 1-4 unchanged (5000NOTEMP only). New tab **⏸ Temp Stop PCAL (view only)**:
  `bill_issuance_validator.build_temp_stop_pcal_query()`, route `POST /api/bill-issuance/pcal/detect`
  (~11 s), file `web/static/biss_pcal.js`. One row per account: notices, bills, bill amount,
  billing period(s), bill type(s), first / last notice update, "Also pending validation" (has a
  5000NOTEMP notice too). KPIs, search + period / bill type / also-pending filters, pages of 300,
  filtered CSV. No generate / release button on purpose.
- Overview card `billissuance_pcal` = accounts listed (kept out of the daily digest).
- **Superseded the same day** - RJ: "incorporate them as 1" (chose "detect both, release both"):
  - `PENDING_NOTICE_STATUSES = ("5000NOTEMP", "5002NOTEMP")` / `PENDING_NOTICE_IN` in
    `bill_issuance_validator.py`; every Case gate (Case 1 stuck bills + New Contract Match,
    Case 2, Case 3, Case 4) uses `COD_STATUS IN ('5000NOTEMP', '5002NOTEMP')`.
  - Release scripts (Case 1 release, Case 2 / 3 release-complete) move BOTH statuses to
    1000NOTEMP (inner + outer guards).
  - The view-only Temp Stop PCAL tab, its route and Overview card were removed
    (`web/static/biss_pcal.js` is no longer loaded; `build_temp_stop_pcal_query` kept, unused).
  - Expected counts (live 2026-11-08 measurement above): Case 1 +1, New Contract Match +36,
    Case 2 unchanged, Case 3 ~41.6k, Case 4 ~2.9k. UI texts now say "5000NOTEMP / 5002NOTEMP".
  - Python change - restart needed, then Ctrl+F5.

### FIX BILLING CAMPAIGN 2026: main table = EWA_GCCOM_FIXED_BILLING (2026-11-09)

RJ: "give me the simple query used for Customers by type" -> "let's redo this the main table will be
ewa_gccom_fixed_billing" -> "apply this to the dashboard".

- Campaign tab rows = `OUC_ADMIN.EWA_GCCOM_FIXED_BILLING` with `IND_ACTIVE = 1` (one row per
  enrolled account, 49,269 live) instead of one row per account + RCCS request. Each account shows
  its LATEST successful `/mobileapp/complaint` request (`#m.RN = 1`) and that request's RCCS (newest
  complaint when the reference exists twice for the account - 5 accounts were double counted).
  The creditAmount filter no longer applies (the enrolment decides who counts).
- New columns: FB_ENROLLMENT_DATE, FB_MONTHLY_AMOUNT, FB_FROM_PERIOD, FB_TO_PERIOD,
  FB_WITHDRAWAL_DATE, ACC_RCCS_COUNT (distinct RCCS of the account's successful requests - feeds the
  "Multi RCCS" marker), HAS_REQUEST. Table group "Fixed billing (EWA_GCCOM_FIXED_BILLING)".
- Live 2026-11-09 (29 s): No Bank 31,936 · Direct Debit Request 9,223 · Benefit 8,077 · Other 33
  (latest request has another / empty type) · 4,274 accounts with 2+ RCCS · 0 without a request.
  Same numbers as the standalone "Customers by type" query.
- Cache key renamed `detectfb` so the old request-based cache is not shown. Overview card = 49,269.
- Python change - restart needed, then Ctrl+F5.

### FIX BILLING CAMPAIGN 2026: faster queries, last-data cache, idle background refresh (2026-11-08)

RJ: "optimize FIX BILLING CAMPAIGN 2026, also try to have a cache of the last data loaded, and try
to slowly load the data at the background when in rest mode".

- Measured live before: Campaign 61 s (SQL 53 s, 49,046 rows), Subsidized planned 35 s,
  BFA categories 67 s (SQL 60 s, 167k rows).
- Root causes + fixes (`app/core/fix_billing_campaign.py`):
  - `GCGE_EXTERNAL_MESSAGES_IN` = ~123M rows, clustered PK on ID_SEQ, **no date index**, so
    `CREATE_DATE > since` scanned the whole table (8-40 s). `_msg_floor_sql()` binary-searches the
    first ID_SEQ on/after since - 2 days (~27 PK seeks, 2 ms) and the scan starts there: 0.4 s, same
    57,132 messages, 0 matching rows below the floor.
  - JSON parsed once per message with `OPENJSON ... WITH` (was 9 x ISJSON/JSON_VALUE per row).
  - Parsed account / RCCS are `varchar` (JSON_VALUE gave nvarchar, which forced an implicit
    conversion of `GCCOM_PAYMENT_FORM.REFERENCE`, `GCCC_COMPLAINT.COD_REF_COMPLAINT`,
    `EWA_DDI_ELIGIBILITY.account` - all varchar - and turned seeks into scans).
  - Same floor + OPENJSON in the BFA categories query.
  - Live after: Campaign 30.7 s end-to-end (same 49,046 rows), BFA 37 s (167k rows). The planned
    tab (readings) is unchanged at ~35 s.
- Last-data cache (`web/server.py`, `_fbc_cached`): every result is stored as
  `data/cache/fbc_<kind>_<hash>.json.gz` (survives restarts) + in memory. Requests take
  `cache: "prefer"` (last loaded result, instant) or `"refresh"` (run + store). The FIRST load of
  each tab in a browser session uses prefer; Scan / Refresh run the query. The Campaign cache is
  keyed on `since` only (the scope filter is applied after), so changing the Scope is instant.
  Summaries say "📦 last loaded <date time> (cached - Scan / Refresh to reload)" or "loaded in Xs at
  <time>". A cache hit still fills "ℹ Query used". `GET /api/fix-billing-campaign/cache-status`
  lists the cached sets and their age.
- Idle background refresh (`web/static/fbc_idle.js`): after 90 s without mouse / keyboard / scroll,
  every 20 s it refreshes ONE stale data set (older than 15 min: Campaign, Subsidized planned, BFA
  categories in turn) with the tab's current parameters, never while another request is running.
  Data you are looking at is not replaced; a "🔄 Newer data loaded in the background at HH:MM -
  click to show it" link appears next to that tab's summary (instant load from the cache).
- Python change - restart needed, then Ctrl+F5.

### Bill Issuance Validator Case 5: refresh, clickable cards, coloured main issue (2026-11-08)

RJ: "case 5 refresh is not working. also selecting cards does not filter. Make main issue colorful
or maybe with its own colors same as its card".
- Refresh: the page Refresh looked for `#biss5-detect-btn`; Case 5's button is `#bis5-detect-btn`
  (fixed in HX_REFRESH). The tab's own first-open scan no longer races the app auto-load.
- KPI cards are filters (click again = off): Accounts held (= all), Can be released, Ready + no
  data issue, Services incomplete, Commercial, Rate only, No data issue. Active card highlighted,
  others dimmed; Clear filters resets it.
- One fixed colour per main issue (`ISSUE_COLORS` in biss_pcal.js), used by the issue bars, the
  Main issue pill in the table, the row's left edge and the check icons; "No data issue" = green.
- Verified in the browser: Refresh re-scans; "Services incomplete" / "Can be released" filter the
  table. Live now: 16 accounts left with 5002NOTEMP, all with services incomplete (the ready ones
  were released). Static change - Ctrl+F5.

### Bill Issuance Validator Case 2: "Services needing a period update" card fixed (2026-11-08)

RJ (screenshot): "the cards are not updated when refreshed" - the card showed 79 while its tab
"Needs action - period mismatch" showed 0 rows. Checked live (6 months): 77 accounts, 79 services
with a MISSING final bill, 0 with a period mismatch. The card summed `needs_update_count`, which
counts missing bills too. It now sums `period_mismatch_count` of not-complete accounts (same rule as
the tab), and its KPI filter matches the tab. The 77 "missing bill" accounts are 75 on the Missing
Rate bill tab + 2 missing a non-Rate bill (All tab, Status "Missing bill"). Also: the page Refresh
button on Case 5 now clicks `#bis5-detect-btn`. Static change - Ctrl+F5.

### Bill Issuance Validator: Case 5 - Temp Stop PCAL analysis (2026-11-08)

RJ: "create a case 5 and analyze what is wrong with this cases: select * from GCCOM_NOTICE_TMP nt
join gccom_payment_form pf ... where COD_STATUS = '5002NOTEMP'".

- Live findings (2026-11-08):
  - 5002NOTEMP "Temp Stop PCAL" was created by user `pcal` (program "invoicing delayed") on
    2026-10-01. The bill batch stamped it only on bills CREATED 22 Oct - 3 Nov (none from Nov 4).
  - The stop is account-level: in that window an account is fully held or not (57 mixed).
  - Held mix: E-C1 + RATE (commercial) ~22.8k accounts, RATE only ~12.6k, E-D1 + RATE ~2k,
    water C1/D1 + sanitary ~1.5k, Bahraini first account only ~130.
  - Rate-only: ~12.3k accounts whose ONLY contracted service is the Rate (176) - no electricity /
    water; ~88% of all such accounts are held. ~4.1k Rate bills are 0 / negative.
  - Amounts vs the previous period are normal for most bills (electricity avg 166.6 vs 167.3), so it
    is not a general price-calculation error.
- `build_case5_temp_stop_query()` + `case5_main_issue()` / `CASE5_ISSUES`, route
  `POST /api/bill-issuance/case5/detect` (~23 s), UI in `web/static/biss_pcal.js` (tab
  "Case 5 - Temp Stop PCAL"). One row per held account with checks (count of held bills hitting
  each): also 5000NOTEMP, service not active, rate only, zero/negative amount, amount >= 2x or
  <= half of the previous invoiced bill, no previous bill, two active services of the same type,
  contracted service in `dbo.pcal_cs_change`, estimated. Main issue = first match in that order.
- Live distribution (39,494 accounts): no data issue 19,314 (17,311 commercial), rate only 12,346,
  zero/negative 5,192, amount jump 982, service not active 908, PCAL cs change 469, estimated 120,
  no previous bill 78, also 5000 77, duplicate service 8.
- UI: KPIs, clickable main-issue bars, search / segment / check filters, pages of 300, filtered
  CSV. Overview card `billissuance_case5` (in the digest).
- Python change - restart needed, then Ctrl+F5.
- RJ 2026-11-08 (later): "i want to know if they can be released, checking the service and the bill
  generated are complete":
  - Per account, billable services for the held period = contracted services Active / Suspended /
    Terminating, or Terminated with END_DATE on/after the period start, and FROM_DATE by the period
    end. A service is billed when it has a cycle bill (TFGEN00001) of that period in Invoicing
    (ESTFAC0012) or Invoiced (ESTFAC0005). Columns SERVICES, SERVICES_BILLED, MISSING_SERVICES
    (e.g. "Water (no bill), Sanitary (no bill)", "Rate (ESTFAC0015)"), RELEASE_READY.
  - Live: 39,477 of 39,494 accounts can be released (all services billed); 17 are incomplete
    (missing electricity / water / sanitary bill, or a Rate bill still ESTFAC0015 / ESTFAC0008).
  - UI: "Can be released" + "Services billed" columns, KPIs (can be released, ready + no data issue,
    services incomplete), Release filter (ready / ready + no data issue / incomplete).
  - **Generate release script** for the ready accounts in the current view: reuses
    `POST /api/bill-issuance/release-complete` with `case: "case5"` (re-runs Case 5 live, keeps only
    accounts still ready) and `build_release_by_account_script` (5000NOTEMP / 5002NOTEMP ->
    1000NOTEMP on Invoicing bills, chunks of 1000 accounts). Shown with Copy / Download, never run.

### New navigation: sidebar search + favorite tiles + spaces, tabs as cards (2026-11-18)

RJ: "make the menu better ... modern with the latest trend" -> picked sidebar "A + C" and, for the tabs
inside pages, "option 3: each tab is a small card showing its count and a short label".

- `navx.js` + `navx.css` (static, loaded after app.js):
  - **Search** at the top of the sidebar (Ctrl+K from anywhere): finds menus and the tabs inside them
    ("h2o" -> SR Quick FIX › Sanitary Anomaly - H2O Pending); arrows + Enter or click opens it (same
    navigation as the Overview cards).
  - **Favorite tiles**: the ★ favorites (per user, server-side) as tiles with their live count; the
    "★ only" toggle sits next to the Favorites title.
  - **Spaces**: All / Billing / Readings & MP / Stats / Tools (`SPACE_OF` map; Overview always shown;
    choice remembered per browser). Applied on top of role menu access and favorites-only.
  - **Live badge** on each menu = sum of its Overview counters (`overviewLive`), refreshed as the counters load.
  - **Tabs as cards**: every `.da-subnav` becomes a grid of cards - tab name, live count (the Overview
    counter whose subAttr/subValue is that tab) and the counter's description, accent color per card.
    Wrong Bill keeps its own count badges.
- Checked live: Bill Issuance tabs show 315 / 220 / 3 / 745 / 8; search "h2o" + Enter opened SR Quick FIX
  on the H2O tab. Static change - Ctrl+F5.
- RJ 2026-11-18 (later): "remove the favorites with big icons, and make the main menus bigger and looking
  better" - favorite tiles removed (the ☆ stars on each menu and the "★ only" toggle, now at the end of the
  spaces row, stay). Menu items: 44px rows, 14.5px text, each icon in a 32px rounded chip, hover lift,
  active item = indigo gradient + left accent bar + highlighted icon chip.
- RJ 2026-11-18 (later): "the menu text before is better, what i want you to design better is this.. make it
  appealing its so badly grouped" (the spaces chips) - menu-item restyle reverted; the spaces are now one
  segmented switcher (5 equal cells: icon + short label - All / Billing / Reads / Stats / Tools - in a rounded
  track, active cell lit) with a caption line "Billing · 9 menus"; the favorites-only toggle is a ☆ / ★ icon
  inside the search bar.
- RJ 2026-11-18 (later): "rename the menus with same format of upper and lower case, best practice and
  industry level quality also try to be creative with the favorite and the numbers in the menu, make it
  smaller maybe":
  - **Names** - one Title Case style, acronyms kept (AI, ITB, MP, SR, TNB), plural nouns for list pages, no
    slashes / caps-lock: Diff Dates Anomalies, Reading Validation, TNB Cycle & Disconnection, Stuck Hierarchy
    ITBs, TNB Disconnections, Double ITBs, Wrong Bills, Anomaly Statistics, Pending Service Requests,
    Fix Billing Campaign 2026, SR Quick Fix. Source: `MENU_NAMES` in navx.js (applied to the sidebar, search
    and favorites) and `MENU_LABELS` in web/menu_access.py (Settings → Menu Access) - keep both in sync.
  - **Pinned favorites** - starred menus move into a gold "★ Pinned" group right under Overview, stay
    visible in every space, carry a small glowing gold dot on their icon, and return to their original place
    when un-starred. The ☆ only shows on hover.
  - **Badges** - mini pills (9.5px, 15px high), compact numbers (1.2k / 12k / 1.2M, full number on hover),
    with a severity dot: red ≥ 100, amber > 0.
- RJ 2026-11-18 (later): "when i hover on the menu, add a small description of what it is doing, make it
  user friendly" - hovering a menu (after ~0.4 s, then instantly while moving between menus) shows a dark
  hover card beside the sidebar: icon + name, one plain-language line (`MENU_DESC` in navx.js - add one for
  every new menu), the live "N open right now" count with its severity dot, "★ Pinned" and a pin/unpin hint.
  The browser's own title tooltip is removed (the line is kept as `aria-description`). Static only - Ctrl+F5.
- RJ 2026-11-18 (later): "implement c and big ICONS for D when collapsed" (picked from 4 mockups):
  - **C - grouped, collapsible sections**: the spaces switcher is gone; menus sit under 5 group headers
    (Workspace / Billing / Readings & MP / Statistics / Help & Admin - `GROUPS` + `GROUP_OF` in navx.js).
    Click a header to open / close it (▾ rotates); closed groups are remembered per browser
    (`scriptgen_nav_closed`). A header shows its menu count, or - when closed - the group's total open
    count in red. The group holding the open page re-opens itself. Pinned favorites stay in their own group
    under Overview; headers of groups with no visible menu (role access) are hidden.
  - **D - collapsed sidebar = icon rail**: 24px icons in 46px rows (hover grows them a little), all
    menus visible even from closed groups, group headers become thin divider lines, the hover card shows
    the name + description. The « / » button is bigger and easier to see in both states.
  - Fix: in the collapsed rail the menu rows were squeezed (flex-shrink) - now fixed height.
  - RJ 2026-11-18 (later) "we lost the grouping?": with "favorites only" (★ in the search bar) ON, every
    visible menu was a favorite, so all sat in Pinned and the groups looked gone. In that mode favorites are
    now shown inside their groups (no Pinned block); empty groups stay hidden. Also: any show / hide of a menu
    (role access after login) re-runs the layout (MutationObserver).
  - Static only - Ctrl+F5.

### MP Tools - TMP Activate MP: Available readings get IND_USAGE_TO_CAL = 1 (2026-11-18)

RJ: "for the mp tools first tab, also allow to update the reading when status is available to make sure that
ind usage to cal = 1". The scan now also lists, per MP, its **latest** Available (1000STSRED) reading when
its IND_USAGE_TO_CAL is not 1 (NULL counts as not 1). Only the latest: live, MP 393444 (NISS 10156214-101)
has 11 Available readings back to 2016, all with 0 - flagging all of them would recalculate old history.
The script gets step `1b) UPDATE GCGT_RE_READING SET IND_USAGE_TO_CAL = 1 WHERE READ_STATUS = '1000STSRED'
AND ISNULL(IND_USAGE_TO_CAL,0) <> 1 AND ID_READING IN (...)` (readings are still not in the revert, as
before). New KPI card "Available, usage-to-calc ≠ 1"; each reading in the table shows its status.
Live check: 10156214-101 -> reading 1048938623 (2026-10-28, IND 0); 10084569-301 -> calculated reading
1049772747 as before. Python + static change - restart needed.

### Bulk Checker - Analyze pop-up summary (2026-11-19)

RJ: "when i press analyze and the pop up open, i want to see the main information on the top, like next group
date, no. of accounts, no. of service, no. pending (like statistics/kpi)". `bcRenderDetailSummary()` adds a
strip above the status cards (same detail rows, no extra query): Bulk + billing period, Next group date (red
when in the past, "n different dates" if several), Accounts (distinct sub-accounts), Services (distinct
contracted services), Bills (distinct bills + total amount), Pending (billed, not in a file), No bill, Done %
(+ files). Live: bulk 1075821494 -> 2026-12-01, 133 accounts, 519 services, 513 bills / 84,928.8, 513
pending, 6 no bill, 0% done. Static only - Ctrl+F5.
- RJ (later): "also display the description not the code, like the bill type". `build_bill_detail_sql` now
  returns BILL_TYPE as its description (GCCOM_GENERABLE_BILL_TYPE, e.g. TFGEN00001 = "Service"), a new
  BILLING_TYPE (GCCOM_BILLING_TYPE: In cycle / Out of cycle), BILLING_PERIOD (period name), contract_status
  (GCCOM_CONTRACT_SERV_STATUS: Active / Pending termination / Suspended ...), all via GCTS_DICTIONARY EN. The
  codes stay as BILL_TYPE_CODE / BILLING_STATUS_CODE / CONTRACT_STATUS_CODE (+ ID_BILLING_PERIOD) for the
  CSV / Excel export, hidden in the pop-up. Dropped the duplicate dispatch_coll_date (= invoice_date).
  Python change - restart needed.
- RJ (later): "its invoiced and shows under not invoiced in the card kpi". The old "Pending (billed, not
  invoiced)" card meant "has a bill but no FILE_NUMBER", so Invoiced bills waiting for their file landed there.
  `bcClassifyDetailRow` now has 4 states: Done (has FILE_NUMBER) / Invoiced, waiting for file
  (BILLING_STATUS_CODE = ESTFAC0005, falls back to bill_status text "Invoiced" before the restart) / Billed,
  not invoiced / Still no bill. Cards, summary strip (new "Invoiced" + "Not invoiced" tiles) and row colours
  follow the same split (Invoiced = blue `invoicing` colour).
- RJ ("all agree") - table redesign in the pop-up:
  - **By account (default)**: one header row per sub-account with services / bills / NISS / amount and status
    pills; accounts with problems first (No bill > Not invoiced > Invoiced > Done). Click to open/close;
    problem accounts open by default when there are 15 accounts or fewer. Expand all / Collapse all.
  - **Flat** toggle (the old one-row-per-bill table).
  - **Columns ▾** chooser: 9 default columns (Sub account, NISS, Bill type, Bill number, Bill status, Billing
    period, Total amount, File number, Contract status), Default / All buttons; codes stay hidden.
  - **Comfortable / Compact** density; per-column filter row (+ Clear filters); sticky header and key column.
  - Click a bill row -> side drawer with every column of that row (codes included).
  - View / density / columns remembered per browser (`localStorage scriptgen_bc_detail_view`). Exports
    unchanged (all columns, current filters).
  Static only - Ctrl+F5 (Billing period / Contract status columns appear after the earlier Python restart).

### Bulk Checker pop-up - bill-status colours + bill cards per account (2026-11-19)

RJ: "i dont like the format of the details of per account make something better. what is important for me is to
know the bill status, make the color different for each status".
- One colour per bill status (list read live from GCCOM_BILL_STATUS + GCTS_DICTIONARY EN, 37 statuses):
  Invoiced blue, Invoicing cyan, Generated violet, Additional generated purple, Pending approval yellow,
  Waiting for other services amber, Waiting for final bill orange, Sent teal, Paid green, Compensated lime,
  Cancelled grey, Disputed* rose, Rebilled* indigo, debt-management statuses dark red, No bill red; any other
  status gets a stable colour. `bcBillStatusColor()` / `BC_BILL_STATUS_COLORS` in app.js.
- **Bill status legend** above the table with counts per status - click one to show only those bills.
- **By account**: header shows the account, services / bills / amount, a colour bar of its bill-status mix and
  a chip per status with its count. Opening it shows each bill as a card led by a solid bill-status badge, then
  bill number + bill type / billing type / period, NISS + contract status, invoice date, file ("not in a file"
  in amber), amount, Readings. Click a card for the full-detail drawer.
- **Flat** view: the Bill status cell is the coloured chip and the row's left edge takes the status colour.
  Columns / column filters now only show in Flat view.
Static only - Ctrl+F5. Live: bulk 1075821494 -> Generated 513, No bill 6.
- RJ (later): "if all bills for the account are created, status should be complete, if its complete tell which
  is the status of the bill, or its missing, then for this cases, show the contract status and to and from
  date". Each account header now starts with a verdict: green **Complete** (every service has a bill) + "all
  bills <status>" (or "bills in n statuses"), or red **Missing · n of m** (services without a bill). Missing
  accounts sort first. A "No bill" card shows NISS, **Contract status** and **Contract from → to**
  (Contract_start / Contract_end, "open" when no end date) instead of invoice date / file.

### Sidebar - bold main menu, smaller sub menu (2026-11-19)

RJ: "make the menus bold, and the sub menu smaller than the main menu". navx.css: section headers (Monitor,
Billing fixes, ... and Pinned) are now 13.5px / 700 in near-white with a slightly bigger icon chip; the pages under
them are 12px / 500 (active 600), 14px icons, indented under their section. Collapsed rail unchanged. Static only -
Ctrl+F5.

### Built-in SSH tunnel + Settings regrouped (2026-11-19)

RJ: "can you do the ssh tunnel inside of you, add also the settings of ssh in the settings, group all settings
in one menu in nice way and modern".
- `app/core/ssh_tunnel.py` (paramiko, added to requirements.txt - run_dev.bat installs it): local port forward
  `127.0.0.1:<local_port> -> SSH server -> <SQL Server host>:<port>`, password or private-key (OpenSSH / PEM)
  login, keep-alive, auto-reconnect with back-off, refuses to start when the local port is already taken
  (e.g. MobaXterm still running). Auto-starts with ScriptGen when "Use the built-in tunnel" + "Open
  automatically" are ticked; stopped on shutdown. RJ "is it auto start and auto retry?": the startup connect
  is retried too (10 s, 20 s, 40 s, then every 60 s - status "Retrying…" with the reason) until it connects,
  the setting is switched off or Stop is pressed; once up, a dropped connection reconnects by itself (5 s
  back-off doubling to 60 s, status "Reconnecting…").
- RJ (later): "Could not reach localhost:1433 within 120s ... maybe because the tunnel is open externally, so
  ... check first if tunnel is running already then if not do its own tunnel, same thing if it lost tunnel
  connection, it will trigger a retry on its own". `ssh_tunnel.supervise()` (started at ScriptGen startup)
  replaces the one-off auto start - every 15 s: our tunnel up -> fine (watcher reconnects drops); local port
  already open by another program -> probe the DB through it (10 s login, re-checked once a minute when
  healthy): answers = "Using external tunnel", no answer = "External tunnel not answering" (close it so
  ScriptGen can take the port); port free -> open our own (retry 15 s .. 60 s). So when MobaXterm is closed or
  its tunnel dies and frees the port, ScriptGen takes over by itself. The "Could not reach ..." DB error now
  says what the tunnel is doing (built-in up / reconnecting / external not answering / ...).
- `SshConfig` in app/config.py (`config.ssh`, password / key passphrase encrypted like the other secrets).
- Routes: `GET/POST /api/settings/ssh`, `POST /api/settings/ssh/test` (login + opens a channel to the DB
  host through SSH, then disconnects), `GET /api/ssh/status`, `POST /api/ssh/start|stop` (admin).
- Settings page rebuilt (web/static/settings.js): status strip (Database / SSH tunnel / AI Assist / E-mail
  alerts, click = jump), left section nav (Personal: My account · Connectivity: Database, SSH tunnel ·
  Services: AI Assist, E-mail alerts · Access: Users, Menu access), one panel at a time (remembered), admin
  sections hidden for non-admins. SSH panel: route diagram (This PC -> SSH server -> SQL Server), SSH server
  and forwarding field groups, Test / Save / Start / Stop, live status pill.
- The DB connection keeps pointing at localhost:1433 (or the chosen local port). Python + static change +
  new package - restart with run_dev.bat.

### App standard: menu sections with colours + page template kit (2026-11-19)

RJ: "suggest for me to better organize our script gen, the menus and the contents, maybe we can make something
standard across the application" -> "ok proceed and maybe colors to main menu and some icon". See
`docs/UI_STANDARD.md`.
- Sidebar regrouped by job: Monitor (sky) / Billing fixes (amber) / Reading fixes (emerald) / Quick fixes
  (violet) / Lookup & SQL (indigo) / Admin & help (slate) - each section label has a coloured icon chip, its
  menu icons and the active bar use the section colour (`--grp`); the collapsed rail shows a coloured tick
  per section.
- New `web/static/sg-std.js` (`window.sgStd`: scanMeta, kpis, pill, scriptPanel, selection) + `.sg-kpi` /
  `.sg-pill` styles in navx.css - the shared pieces of the 5-block page template. Pages move to it one by
  one (pilot next: Double ITBs). Static only - Ctrl+F5.

### Double ITB - Sanitary only: fix script (2026-11-19)

RJ: "for double itb why we dont have update script for sanitary tab? we need do the same as what we have in
water". The Sanitary-only tab now has row checkboxes (+ select all shown) and a "Generate Fix Script" card
(user / program `DOUBLE_ITB_SAN` / creation user / batch / clean, copy / download, rollback). It calls the same
`/api/double-itb/generate` (re-reads live; rows no longer Anomalous with a Billed twin are left out).
`build_fix_script` for a Sanitary (190) duplicate = the Sanitary side of a Water duplicate:
1. duplicate Sanitary ITB STTOBILL00 -> STTOBILL04;
2. NEW: its own open GCCOM_ANOMALOUS (ESTAN00009 / 00001) -> ESTAN00005 (before-state read live as
   `SELF_ANOM_STATES`, put back by the rollback);
3. its readings -> 7000STSRED;
4. ready usage > 0 -> rebilling activity for the Billed Sanitary twin's bill, bill -> ESTFAC0010.
Python + static change - restart needed.

### MP Tools - TMP Activate MP: "Detect all" (2026-11-18)

RJ: "for MP tools, create a detect all button, here we will find all Inactive mp where there is a reading in
status available or calculated usage". New "🔎 Detect all" button + window dropdown (readings of the last 3 / 6
(default) / 12 months, or any date) next to Scan. `build_detect_all_query(since_months)`: reading-first CTE of
Inactive (3000STAMPO) MPs with a 1000STSRED / 4000STSRED reading in the window (TOP 3,000 MPs), then the same
columns / reading rows as the normal scan, so the script (steps 1, 1b, 2, 3, 4 + revert) is unchanged.
Generate re-scans just the selected MPs (MAX_INPUTS raised 300 -> 3,000). Why the window: live, 26,075
Inactive MPs have an Available reading (85,425 readings, most years old) and 617 a Calculated-usage one; last
6 months = 1,262 MPs (48 calculated readings, 988 latest Available readings with IND_USAGE_TO_CAL <> 1, 291
secondary MPs) in ~6 s. Python + static change - restart needed.

### SR Quick Fix - Sanitary Anomaly H2O Pending: "Detect all cases" (2026-11-18)

RJ: "for SR QUICK FIX the detect all cases will find GCCOM_ANOMALOUS which is not solved having WATERNOTBI and
has ID_SERVREQ". The placeholder sub-tab now scans system-wide: unresolved GCCOM_ANOMALOUS (not ESTAN00003 /
00004 / 00005 / 00008) whose principal anomaly is `WATERNOTBI` (GCCOM_BILL_ANOMALY_COMPANY 10000000036, "Water
Service Anomaly") and ID_SERVREQ is filled (`build_sanh2o_anomalies_query(..., detect_all=True)`, routes take
`mode: "all"`). The query is now anomaly-driven with a LEFT JOIN to the SR, so an anomaly whose ID_SERVREQ has
no SR row still shows ("no SR row"). Results, selection and the script (resolve -> ESTAN00005 + readings' ITBs
STTOBILL00 -> 01, water + sanitary, rollback) are shared with "By SR code" - the table / script cards now sit
under both sub-tabs. Live 2026-11-18: 2 cases - SR0020758165 anomaly 1432265 (ESTAN00001) and SR0020756555
anomaly 1427547 (ESTAN00009). Python + static change - restart needed.

### Sidebar - professional redesign (2026-11-18)

RJ: "i dont like the menu its too big the text looks like not done professionally ... remove also the numbers
... and the yellow dot indicator, please redesign it in a very good one industry standard". Sidebar now in
the Linear / Vercel / GitHub style (last block of navx.css + `ICONS` in navx.js):
- Emoji icons replaced by one consistent line-icon set (inline SVG, Lucide-style, 16px, stroke currentColor);
  search results and hover card use the same icons. New menus: add an entry to `ICONS` (falls back to emoji).
- Rows 32px, 13px / weight 450 text, muted slate colour; hover = faint wash; active = light wash + 2px accent
  bar on the left, white text. Collapsed rail = 40px rows, 20px icons.
- Section labels in sentence case (11.5px, muted), chevron only on hover / when closed; "Pinned" uses the
  same style.
- Removed: all counts in the menu (item badges and group counts), the gold dot on favourites, the count and
  pin hint in the hover card. The ☆ shows only on hover. Static only - Ctrl+F5.

### MP Tools - TMP Activate MP: secondary MP temporarily Normal (2026-11-18)

RJ: "add an additional update in case the reading is in status available, or id_device is null and the mp type
is secondary, we need to temporarily make it as a normal measuring point ... set it id_main_mp to null, change
mp_type to 00001 normal, do not forget the revert". GCGT_RE_MP_TYPE (live): TIPEQM0001 Normal, TIPEQM0002
Secondary, TIPEQM0003 Main. For a selected MP with MP_TYPE TIPEQM0002 and a scanned reading that is Available
or Calculated usage (it becomes Available in step 1) or has GCGT_RE_READING.ID_DEVICE NULL:
- Step 4: `UPDATE GCGT_RE_MEASUREMENT_POINT SET ID_MAIN_MP = NULL, MP_TYPE = 'TIPEQM0001' WHERE
  ID_MEASURING_POINT = x AND MP_TYPE = 'TIPEQM0002' AND ID_MAIN_MP = <scanned main>`.
- Revert: `SET MP_TYPE = 'TIPEQM0002', ID_MAIN_MP = <original main> WHERE ID_MEASURING_POINT = x AND
  MP_TYPE = 'TIPEQM0001' AND ID_MAIN_MP IS NULL` (placed after the status revert, which is guarded on
  UPDATE_PROGRAM). The table shows "Secondary -> temporarily Normal (main MP n)". Live example:
  NISS 10577056-301, MP 771257 (main 97774), reading 1049663817 Calculated usage, no device.
  Python + static change - restart needed.

### New menu: MP Tools - tab 1 "TMP Activate MP" + favorite menus per user (2026-11-18)

RJ: "create a new menu MP Tools, on the first tab.. add TMP ACTIVATE MP, here we will find if there is a
reading in calculated usage status (GCGT_RE_READING) using ID_MEASURING point or NISS of
GCCOM_SECTOR_SUPPLY. we will update 3 tables ... then you have to give the revert updates for only the
Measuring point table and mp_STATUS_HIST to its original status" + "i also want an option to add favorite
menus and saved by user and option to show only favorites".

- Live codes (2026-11-18): GCGT_RE_READ_STATUS 4000STSRED Calculated usage, 1000STSRED Available. MP table
  `OUC_COMMON_ADMIN.GCGT_RE_MEASUREMENT_POINT.STATUS` with GCGT_RE_MEASURE_POINT_STATUS 0000STAMPO
  Non-existent / **1000STAMPO Connected (active)** / 2000STAMPO Disconnected / **3000STAMPO Inactive**
  (RJ's "3000 -> 10000" = 3000STAMPO -> 1000STAMPO). History `OUC_COMMON_ADMIN.GCGT_RE_MP_STATUS_HIST`
  (ID_STATUS, END_DATE null = open row). Example: NISS 10084569-301, MP 735693 Inactive, open hist
  21044794 Inactive, reading 1049772747 4000STSRED IND_USAGE_TO_CAL 0.
- `app/core/mp_tools.py`: `parse_inputs` (digits = MP id, `xxxxx-nnn` = NISS), `build_detect_query`
  (MP + open hist row + readings in 4000STSRED), `build_activate_script`:
  1. readings 4000STSRED -> 1000STSRED, IND_USAGE_TO_CAL = 1;
  2. MP 3000STAMPO -> 1000STAMPO; 3. open hist row (END_DATE NULL) 3000STAMPO -> 1000STAMPO;
  each guarded on the old status, stamped UPDATE_DATE / USER / PROGRAM (default `TMP_ACTIVATE_MP`).
  **Revert = MP + MP_STATUS_HIST only** back to 3000STAMPO, only rows this program set. Clean-script option.
- Routes `POST /api/mp-tools/tmp-activate/detect`, `/generate` (editor, re-scans live); history kind
  `mp_tmp_activate` + revert. Menu id `mptools`, page `mptools.js`, Overview card (no count - input driven).
- **Favorite menus**: ☆ next to every sidebar item (shown on hover; ★ = favorite) toggles it; "☆ Show
  favorites only" at the top of the menu hides every non-favorite (Overview always stays). Saved per user
  on the server: `GET/PUT /api/account/favorites` -> `data/web_favorites.json`, encrypted like
  web_users.json (`web/favorites.py`). Works on top of the role menu access.
- Python change - restart needed, then Ctrl+F5.

### Enter = Scan / Search on every page (2026-11-17)

RJ: "for all search in this project, i want enter to trigger scan or search right now i need to press scan".

- One document-level `keydown` handler in `app.js`: Enter in an input / select (or Enter without Shift
  in a list textarea - Shift+Enter = new line) clicks the nearest visible Scan / Search / Load button,
  looked up from the field outwards to its `.card` (so a field beside its own button gets that one:
  Reading Validation NISS -> Search, account -> Search by account).
- Not triggered: SQL editor, live client-side filters (`*filter*`, `*-search`, FIX BILLING date / credit
  ranges - they filter as you type, no re-scan), script fields (program / user), forms (login, settings,
  users), grid edit cells, the DIFF DATES batch NISS list, and fields whose own handler already handles
  Enter (`defaultPrevented`: SR Quick FIX boxes, Bulk Checker single account).
- Checked live: Reading Validation NISS + Enter -> "105 reading(s) found". Static change - Ctrl+F5.

### SR Quick FIX tab 2: "Sanitary Anomaly - H2O Pending" (2026-11-17)

RJ: "add a new tab SANITARY ANOMALY - H20 Pending, here the first tab, i will provide with SR CODE, you
will list the anomalies (GCCOM_ANOMALOUS) that is linked to the SR which is not resolved. The update script
is to resolve the anomaly and get the reading of the anomaly, then using the reading get the ITB that is in
status 00 anomalous, update it to status 01, here we will expect both for water and sanitary. next tab is
to detect all cases, i will give you the anomaly type later".

- Live statuses (GCCOM_ANOMALOUS_STATUS / GCCOM_ITEMS_TO_BILL_STATUS, EN): resolved = ESTAN00003 Solved
  without billing, 00004 Solved billed, 00005 Solved after review, 00008 Resolved billed by batch; not
  resolved = 00001 / 00002 / 00006 / 00007 / 00009. STTOBILL00 Anomalous, STTOBILL01 Pending.
- Sub-tab **By SR code**: SR codes (both formats seen live: `R2026083158022`, `SR0020755977`) ->
  `build_sanh2o_anomalies_query` (unresolved anomalies with SR type / status, anomaly type / status,
  account, service) -> `build_sanh2o_links_query` (anomaly ITB -> its readings -> every ITB of those
  readings, water + sanitary, with status). Live example SR0020755977: anomaly 1430849 ESTAN00001 (Charge
  exceed limit, water) -> reading 1049702478 -> ITB 1042693258 water STTOBILL00 (-> 01) + 1042693259
  sanitary already STTOBILL01.
- Script (`build_sanh2o_script`): anomalies -> ESTAN00005 (guard: still not resolved); the ITBs still
  STTOBILL00 -> STTOBILL01 (explicit ids, guard STATUS = STTOBILL00); stamps with UPDATE_PROGRAM
  (default `SAN_H2O_PEND`, editable) / UPDATE_USER. Rollback: each anomaly back to its scanned status and
  the ITBs back to 00, only where this program set them. Clean-script option. History kind
  `sr_sanitary_anomaly_h2o_pending` + generated rollback.
- Routes `POST /api/sr-quick-fix/san-h2o/detect`, `/generate` (editor; re-scans live). UI `srq_sanh2o.js`.
- Sub-tab **Detect all cases**: placeholder until RJ gives the anomaly type.
- Python change - restart needed, then Ctrl+F5.

### Reading Validation/Modif: Sent-to-bill readings also update reading-items-to-bill + ITB XML (2026-11-17)

RJ: "if the reading modified is sent to bill, we need to also update the value in reading items to bill
using the id reading, also the consumption in the item to bill xml should be update, and ... for water
we also need to update the sanitary reading item to bill and xml".

- `POST /api/reading-validation/generate-script` now checks the edited readings live
  (`reading_validation.build_sent_to_bill_links_query`). For a reading in **6000STSRED (Sent to bill)**
  the script also gets (`build_sent_to_bill_sync`):
  - `UPDATE OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL SET <edited VALUE / PREV_VALUE / READY_USAGE /
    READING_DATE> ... WHERE ID_READING = x` - a water reading has a row for its water ITB AND its
    sanitary ITB, so sanitary is covered.
  - `UPDATE OUC_ADMIN.GCCOM_ITEMS_TO_BILL_XML SET XML_TO_BILL = ...` for every linked ITB (water +
    sanitary): the `<consumption>` of the `<consumptionType>` whose `<codConsumptionType>` = the reading's
    `USAGE_TYPE` gets `+ (new READY_USAGE - old READY_USAGE)`. Live check: `<consumption>` = SUM(READY_USAGE)
    of the ITB's readings of that usage type (30-reading electricity ITB 1042501273: TPCONS0001 -257420,
    TPCONS0002 189410), so a delta keeps the other readings' share. Text-level patch - the rest of the XML
    is unchanged. Guarded `AND XML_TO_BILL = <XML as it was>` so running the script twice can't add the
    difference twice.
  - All stamped UPDATE_DATE / UPDATE_USER / UPDATE_PROGRAM.
- RJ 2026-11-17 (later): "no for xml and the reading item to bill lets just update the consumption" -
  only the consumption is synced: `GCCOM_READINGS_ITEMSTOBILL.READY_USAGE` and the XML `<consumption>`.
  VALUE / PREV_VALUE / READING_DATE and the XML dates are never touched (`RIT_SYNC_COLUMNS = ("READY_USAGE",)`);
  editing only dates or values without a READY_USAGE change adds nothing beyond GCGT_RE_READING.
- Rollback (kind = rollback) puts back the reading-item-to-bill values and the XML exactly as they are
  live when generated - generate the rollback together with the update, before running it.
- RJ 2026-11-17 (later): "the prev date and reading date displayed is cut, also freeze the horizontal
  scroll and the headers of the list" + "also add option for clean script":
  - Date edit boxes keep `min-width: 21ch` (values / usages 11ch) so they are never cut.
  - The readings table scrolls inside its own box (`.rv-grid-wrap`, max 72vh): horizontal scrollbar
    always on screen, header row sticky, first column frozen while scrolling sideways.
  - "Clean script (no comments)" tick box next to Generate: `clean: true` -> `_strip_sql_comments`
    drops every whole-line `--` comment (notes still shown in the toast). Static + Python change.
- RJ 2026-11-17 (later): "for sent to bill we need update the readings and reading dates same for the
  billed one, the consumption is just for reading item to bill and xml":
  - GCGT_RE_READING: every edited column (reading values, dates, usages, type) for Sent to bill and
    Billed alike (unchanged - the main UPDATE never depended on the status).
  - Consumption sync (RIT `READY_USAGE` + XML `<consumption>`) now runs for **6000STSRED Sent to bill and
    7000STSRED Billed** (`SYNC_READ_STATUSES`); other statuses: reading only.
- RJ 2026-11-17 (later): "dont update if uau is affected give a warning" - before generating, the edited
  readings' READ_STATUS is checked live (`build_read_status_query`); any **7001STSRED (UAU - Billed)**
  reading is left out of the whole script (no GCGT_RE_READING / RIT / XML statement). The script starts
  with `-- WARNING: reading(s) ... are UAU - Billed ...`, the response carries `warning` / `uau_readings`,
  and the page shows a red warning toast. If every edited reading is UAU, nothing is generated (400 with
  the warning).
- Readings in any other status (e.g. 7000STSRED Billed) keep the old behaviour (GCGT_RE_READING only).
  Notes (no XML, consumption type not found, ...) are added as `-- NOTE:` lines at the end.
- Python change - restart needed.
- RJ 2026-11-18: "i want to also be able to update the status, show me dropdown also to choose and the
  ind_usage_to_cal, show it i want to update it also, the space between prev date and reading date is too
  huge":
  - **Read Status** is now an editable dropdown (every GCGT_RE_READ_STATUS, English description + code
    prefix, e.g. "Calculated usage (4000)"); the script sets `READ_STATUS = '<code>'` with the original
    code in the WHERE guard. New route `GET /api/reading-validation/read-statuses`
    (`build_read_statuses_query`); the readings query now also returns `read_status_code`.
  - **Usage To Calc** (`IND_USAGE_TO_CAL`, live-checked on GCGT_RE_READING) is a new important column,
    editable as a 0 / 1 dropdown.
  - Both are in `EDITABLE_COLUMNS` (server) / `RV_EDITABLE_COLUMNS` (app.js); dropdown columns share one
    `RV_CODE_DROPDOWNS` map (reading type + read status). Rollback, reset, dirty highlight and the UAU check
    work the same. Neither cascades along the reading chain or triggers the RIT/XML consumption sync.
  - Dates: the date boxes no longer reserve 21ch (dates show without the midnight time) - they size to their
    own text (`field-sizing: content`, min 10.5ch) with tighter cell padding.
  - Python + static change - restart needed.

### Reading Validation: Sent-to-bill sync now covers dates and values, water + sanitary (2026-11-18)

RJ: "why the reading modify is not updating the Reading item to bill and xml when it is sent to bill check
10156214-301" + "also the sanitary". Cause (script history #373): only READING_DATE of Sent-to-bill reading
1049305774 was changed (2026-10-24 -> 2026-10-28) and the sync ran only for READY_USAGE changes, so nothing
was added. Now, for a reading in 6000 Sent to bill / 7000 Billed (UAU still excluded):
- `GCCOM_READINGS_ITEMSTOBILL`: READING_DATE, VALUE, PREV_VALUE, READY_USAGE (`RIT_SYNC_COLUMNS`, all
  live-checked columns) on every RIT row of the reading - the water ITB and the sanitary ITB.
- `GCCOM_ITEMS_TO_BILL`: INI_DATE (= prev date), END_DATE and BILLING_DATE (= reading date), only where they
  still hold the reading's old date (live: ITB 1042261498 = 2026-10-25 / 2026-10-24 / 2026-10-24).
- `GCCOM_ITEMS_TO_BILL_XML`: consumption as before, plus `<readingFromDate>` / `<readingToDate>` in the
  reading's `<consumptionType>` block and the header `<initDate>` / `<endDate>` / `<billingDate>` when they
  still hold the old date (`patch_xml_dates`; mapping checked on several Sent-to-bill readings).
- A change to READING_PREV_DATE now also triggers the sync (`SYNC_TRIGGER_COLUMNS`). Rollback puts every
  part back, guarded on the new values. Python change - restart needed.

### No BEGIN TRANSACTION in any generated script (2026-11-18)

RJ: "in all the script being generated, remove begin transaction it creates problem when commiting".
The last place still emitting it was the shared `app/core/script_generator.py` (`generate_update_script` /
`generate_rollback_script` - Workspace, Reading Validation and every page built on them): the
`BEGIN TRANSACTION;` header and the `-- COMMIT / ROLLBACK TRANSACTION` footer are gone, statements run and
commit on their own. Every other generator (DIFF DATES, Bill Issuance, SR Quick Fix, MP Tools, Double ITB,
...) already had no wrapper - checked by searching the whole project. Python change - restart needed.

### FIX BILLING CAMPAIGN: wallet payment day (FIXED_DAY) panel (2026-11-17)

RJ: "get me all no bank and there is no fixed day in the table ewa subsidy wallet" + "add it in the
dashboard to show the fix day in the details from the ewa subsidy wallet".

- Live answer (`EWA_GCCOM_SUBSIDY_WALLET.FIXED_DAY`): **0 No Bank customers have a NULL payment day** -
  all 32,684 No Bank customers have it set (same with the RCCS-only check: every active wallet whose
  4103 RCCS has a filled RCCSNOBAMT has FIXED_DAY). The 17,492 NULL days are Direct Debit Request
  (9,338), Benefit (8,127) and Other (27). Existing KPI / filter "No Bank, wallet payment day NULL" = 0.
- New dashboard panel "📅 Wallet payment day" (under the KPI cards): table per RCCS group - payment day
  set / NULL / no wallet - plus a list of days (Day 1 ... Day 27, NULL) with counts; click a day to filter
  the customers table (click again to clear; follows all other filters). `fbcF.fday`, `fbcFdayKey`.
  The table column "Payment day (wallet FIXED_DAY)" was already there.
- Static change - Ctrl+F5.

### Security: all secrets and users encrypted at rest (2026-11-17)

RJ: "for now encrypt all api keys, ai keys and all password and users".

- Before: the DB password, Gemini key and SMTP password were already Fernet-encrypted fields and web
  login passwords bcrypt-hashed, BUT the Fernet key sat in plain text in `data/scriptgen.key` next to
  them (copying the folder copied the secrets), and `config.json` / `web_users.json` showed every
  username, role, e-mail recipient and password hash in clear.
- Now (`app/utils/crypto.py`):
  - `data/scriptgen.key` (master key) and `data/web_session.key` (login-cookie key) are wrapped with
    **Windows DPAPI** (`DPAPI1:` prefix, ctypes, no new package) - only the same Windows user on the same
    PC can unwrap them.
  - `data/config.json` and `data/web_users.json` are encrypted **as whole files** (`SGENC1:` prefix):
    DB / SMTP usernames, recipients, saved / recent queries, every login's username, role and bcrypt
    hash. Secret fields inside stay individually encrypted as before; login passwords stay bcrypt.
  - Automatic migration: the first start after the update wraps the existing key and rewrites the two
    files encrypted - no re-entry of passwords, no lost users.
  - If an encrypted file or key can't be opened (other Windows user / PC), the app stops with a clear
    `SecretStoreError` instead of silently creating new empty settings (which would wipe the users).
  - `python -m app.utils.crypto status` shows what is protected; `python -m app.utils.crypto export-key`
    prints the master key for moving to another PC / Docker (`SCRIPTGEN_MASTER_KEY`, see `.env.example`).
- Hardcoded secrets removed from source elsewhere in the workspace: `EWA_BulkChecker/app/config.py` (DB
  password -> `BULKCHECKER_DB_PASSWORD` / `SCRIPTGEN_DB_PASSWORD`) and the old copy
  `Claude outputs/ScriptGen-1/scriptgen/app/config.py` (DB password + Gemini key -> env).
- Not encrypted: `scriptgen_internal.db` (script / analysis history, no secrets), `web_menu_access.json`
  (role -> menu list only).
- Python change - restart needed.

### New menu: SR Quick FIX - tab 1 "SR Incorrect Billing Period" (2026-11-09)

RJ: "create new menu, SR Quick FIX. on the first tab, lets add SR INCORRECT BILLING PERIOD, here, I
will provide you with the account, and you need to find the sent to bill water and or electricity
which usually has a reading value lower than the previous reading ... create an update script like
the following and we expect it will affect sanitary also, JIRA update program will be INC_BP".

- Input: one or more accounts (or **All candidates** = system-wide scan). Readings = account ->
  `GCCOM_PAYMENT_FORM` -> contracted services 1 (Electricity) / 19 (Water) -> sector supply ->
  `GCGT_RE_READING` with READ_STATUS 6000STSRED (Sent to bill), ID_BILLING_PERIOD > 10000000230
  (RJ's example floor, editable). Each reading shows its item-to-bills (status, open ESTAN00001
  anomalies, all anomalies, how many readings share the ITB).
- Pre-selected = VALUE < PREV_VALUE with a non-positive usage. Lower value with a positive usage
  is flagged ⚠ (meter rollover) and not pre-selected.
- Live facts (2026-11-09): a water reading links to the water AND the sanitary ITB
  (reading 1049334074 -> ITB 1042568021 water + 1042568025 sanitary, 1 open anomaly each), so
  RJ's subquery covers sanitary. A multi-register electricity meter shares one ITB across ~30
  readings (1049715095 -> ITB 1042501273) and its anomaly can be ESTAN00009 - the page says
  "shared ×N" and "not changed by the script" (RJ's template only resolves ESTAN00001).
  System-wide scan: 147 lower-than-previous readings in ~2.3 s.
- Script (`sr_quick_fix.build_fix_script`) = RJ's 3 UPDATEs, plus UPDATE_DATE / UPDATE_USER /
  UPDATE_PROGRAM (default `INC_BP`, user `RMA`): reading -> 7000STSRED, VALUE = PREV_VALUE,
  READING_USAGE = READY_USAGE = CORRECTED_USAGE = 0 (guard 6000STSRED); anomalies ESTAN00001 ->
  ESTAN00005; ITBs STTOBILL00 -> STTOBILL04 (via `GCCOM_READINGS_ITEMSTOBILL`). Rollback restores
  each reading's scanned VALUE / usages and reopens what this program changed (guard
  UPDATE_PROGRAM). Both saved in History (`sr_incorrect_billing_period` + generated rollback).
- Routes: `POST /api/sr-quick-fix/incorrect-bp/detect`, `POST /api/sr-quick-fix/incorrect-bp/generate`
  (editor; re-scans live and keeps only readings still Sent to bill). Menu id `srquickfix`,
  page `srquickfix.js`, Overview card `srquickfix_incbp` (system-wide candidates, in the digest).
- Python change - restart needed, then Ctrl+F5.
- RJ 2026-11-12: "we need to make sure that the reading is anomalous in GCCOM_ANOMALOUS or
  RE_ANOMALOUS and the anomaly has id_SERVREQ to be qualified on this and the anomaly is incorrect
  billing period":
  - Live schema: `GCCOM_ANOMALOUS.ID_SERVREQ` and `GCGT_RE_ANOMALOUS.ID_SERVREQ` both exist. Billing
    anomaly type = `ID_PRINCIPAL_ANOMALY` -> `GCCOM_BILL_ANOMALY_COMPANY`; "Incorrect billing period"
    = `ANOMALY_COD = 'ERRPERIOD'`. Reading anomalies (reading -> `GCGT_RE_ANOMALY.ID_READING` ->
    `GCGT_RE_ANOMALOUS`, type via `GCGT_RE_ANOMALY_PARAM` -> `GCGT_RE_ANOMALY_MASTER`) have **no**
    incorrect-billing-period code; the SR-linked ones on these readings are 3300ANMCOD "Lower reading
    than the previous one" / 2800ANMCOD "Reading period very short".
  - `sr_quick_fix.build_sr_anomalies_query` lists every SR-linked anomaly of the readings from both
    tables (type, status, SR code / type / status). A reading **qualifies** when one of them is an
    ERRPERIOD billing anomaly with ID_SERVREQ (`is_qualifying`; `RE_QUALIFYING_CODES` is empty until a
    reading-anomaly code is named). Pre-selected = qualified + lower than previous + not a rollover.
    Non-qualified readings are greyed out and cannot be ticked; `/generate` drops them server-side.
  - Live (system-wide lower-than-previous, 147 readings): 8 readings qualify - all ERRPERIOD
    ESTAN00001 on SRs of type "Change of Tenant (Backdated)" (SREQTYP205), each also with an SR-linked
    3300ANMCOD reading anomaly on the same SR. Reading 1049334074 (earlier example) has no SR-linked
    anomaly, so it no longer qualifies.
  - New column "SR anomalies (qualifies?)", KPIs Lower than previous / Qualified / Lower but not
    qualified; the script comment shows the SR code. Overview card = qualified count.
  - Python change - restart needed, then Ctrl+F5.
- RJ 2026-11-12 (later): "no need for re anomaly, i want you to display the SR and the type of SR and
  status also only unresolved SR":
  - Reading anomalies (GCGT_RE_ANOMALOUS) removed. `build_sr_anomalies_query` now returns only
    ERRPERIOD `GCCOM_ANOMALOUS` rows whose SR is **unresolved** - status not in
    `SR_RESOLVED_STATUSES` = SREQSTA003 Solved, SREQSTA004 Cancelled, SREQSTA203 End not applicable,
    SREQSTA207 Resolved final, SREQSTA208 Resolved, reject rebill (live `GCCOM_SERVREQUEST_STATUS`).
    SR type / status in English via `GCCOM_SERVREQUEST_TYPE` / `GCCOM_SERVREQUEST_STATUS` + GCTS_DICTIONARY.
  - Table columns **SR** (SR_CODE; hover = ID_SERVREQ, created date, anomaly ids), **SR type**,
    **SR status** (one line per distinct SR).
  - Live: the same 8 readings qualify, 6 SRs, all "Change of Tenant (Backdated)" in status
    "Move Out Billing" (SREQSTA018). ~1.3 s.
  - Python change - restart needed, then Ctrl+F5.
- RJ 2026-11-12 (later): "we only need the one with SR, the rest remove, also I am expecting 1 SR only
  for each account, if there are multiple sector supply involve, add it as a sub data":
  - Only qualified readings are returned (`/detect` drops the rest; `scanned_count` = how many sent-to-bill
    readings were looked at).
  - **Account fix found live:** the old account -> contracted service -> sector supply -> reading join put
    a reading under every account that ever had a contract on that supply (change of tenant: the 8
    readings showed under 65 accounts). `build_readings_query` is now driven by the anomaly: reading ->
    ERRPERIOD anomaly on an unresolved SR -> `AN.ID_BILLING_SERVICE` -> contracted service -> payment form
    = the account. The reading's own service (1 / 19) comes from the account's contract on the reading's
    supply (OUTER APPLY). SR details are matched to that same account. Result: 8 readings, 6 accounts,
    exactly 1 SR each; 2 accounts have 2 sector supplies (electricity + water).
  - The SR readings are VALUE 0 with a wrap-around usage (e.g. 67056 -> 0, usage 932944), so the earlier
    "rollover" exclusion is dropped: every qualified reading lower than previous is pre-selected.
  - UI: one row per account (SR, SR type, SR status, supplies / readings / selected; account checkbox
    selects all its readings; ⚠ if more than 1 SR). ▸ opens the sector supplies (NISS + service) with
    their readings as sub rows. KPIs: Accounts with SR, SRs, Sector supplies, Readings, Lower than
    previous, With sanitary, Accounts with >1 SR, Selected. Overview card = accounts with an SR.
  - Python change - restart needed, then Ctrl+F5.

### Billing Statistics: tab 2 "Operations" (2026-11-04)

RJ: "on the same, create a second tab, for operations: [bill_data / notice_data / event_data /
payment_data query] ... i want you to optimize, maybe limit id_letter event to be > 75938612".

- Tabs on the page: **Accounts by status** (unchanged) / **Operations**. Operations loads on first
  open; From / To dates (default = start of today's billing period -> today), Load, Export CSV;
  Refresh in the hero reloads the active tab.
- Per day: bills invoiced (`GCCOM_BILL` ESTFAC0005), notices sent (`GCCB_NOTICE` ESTAVI0003),
  e-mail / SMS letters generated + sent (`GCCB_EVENT_LETTERS` x `GCCB_SS_EVENT_LETTER`
  MOENV00004 / MOENV00006, sent = `IND_COMMUNICATE = 0` as in RJ's query), payments received +
  processed (`EWA_GCCB_EXTERNAL_COLLECTIONS` IND_CONFIRMED / IND_PROCESSED). KPI cards with sent %
  and processed %, per-day bars, daily table with totals.
- `billing_stats.build_operations_query(d1, d2)`, route `POST /api/billing-stats/operations`
  (300 s timeout). Optimisations:
  - Instead of the fixed `ID_LETTER_EVENT > 75938612`, the query finds the floor itself: it steps
    back from MAX(ID) in PK blocks until the block is older than the From date (-3 days margin).
    For Nov 1-4 that floor was 82,296,642 (tighter than 75,938,612; works for any date range).
    Same trick on `EXTERNAL_COLLECTIONS.ID_PAYMENT` (PAYMENT_DATE has no index).
  - Each source is staged in a temp table with range date predicates + `OPTION (RECOMPILE)`.
  - Live timings: payments 79 s -> < 1 s, events 59 s -> ~1 s; whole tab ~70 s (notices ~34 s,
    send-service rows ~30 s are what's left - no date index on those tables).
- Bug fixed from the original SQL: `COUNT(CASE ... ELSE 0 END)` counts every row (0 is not NULL),
  so generated = sent. Now `SUM(CASE ... THEN 1 ELSE 0 END)`.
- New route - restart needed (`run_dev.bat`), then Ctrl+F5.
- RJ 2026-11-04 (later): "remove this: BILL_NUMBER, ACCOUNT_NUMBER" - bills invoiced and notices
  sent removed (query, KPIs, charts, table, CSV). That also drops the slowest step (notices ~34 s).
  The send-service scan now uses the exact ID window of the events in range (MIN/MAX of #ev)
  instead of the probe floor with its 3-day margin.

### Billing Statistics: faster + quick-view tabs (2026-11-04)

RJ: "the billing statistics is not working timing out, better optimize please. also i want easy
filtering (maybe pre defined tab, like fix billing, normal, etc...)".

- Bill status filter now runs in SQL (`statuses`, default Invoiced; "All statuses" = every bill of
  the period, slower). Clicking a status chip re-queries. Status / bill-type chip counts = bills,
  from one light `GROUP BY BILL_TYPE, BILLING_STATUS` (`build_summary_query`), replacing the
  `COUNT(DISTINCT)` per bill type.
- Subsidized check only probes the accounts found (was every BFA contracted service in the DB);
  temp tables indexed; `OPTION (RECOMPILE)`.
- Server cache 10 min per (period, bill types, statuses); lookups / current period cached per day.
  Refresh button forces a re-run. A cache hit still fills "ℹ Query used".
- Quick-view tabs at the top of the filter bar, each with its account count: All accounts, Fixed
  billing, Not on fixed billing, Subsidized, Subsidized + fixed, Subsidized not fixed, Normal,
  Normal + fixed (they set the Customer + Fixed billing filters).
- Python change - restart needed, then Ctrl+F5.
- Live 2026-11-04: stats query (November, Service, Invoiced) 6.3 s; the bill type x status summary
  26 s on first load (then cached 10 min).
- RJ 2026-11-04: "show the description only of the tariff and signal and i want to be able to
  change the billing period but by default will be by the current day":
  - Tariff = `GCCOM_FARE.NAME_TYPE` (e.g. "Domestic - Bahraini First Account"; E-D2 and W-D2 share
    that name so they count as one); signal = `OUC_COMMON_ADMIN.GCCOM_PAYMENT_FORM_TYPE.DESCRIPTION`
    by `COD_DEVELOP = COD_TYPE` (e.g. "6 - Limited Income Family"). Codes are no longer shown.
  - Billing period picker is now the first control of the filter bar on both tabs, default = the
    period covering today. On Operations, picking a period sets From / To to the period's dates
    (To capped at today); the dates can still be changed by hand. `POST /api/billing-stats/operations`
    takes `billing_period`; the period list (with dates) is shared and cached per day.
- RJ 2026-11-04: "add a last table to list the account and I want to download only the filter
  account" + "base on the filters only" - **Accounts** table at the bottom of the Accounts tab.
  - `POST /api/billing-stats/accounts` runs `build_stats_query(..., per_account=True)` (one row per
    account, ACCOUNT = `GCCOM_PAYMENT_FORM.REFERENCE`, cached 10 min like the stats) and applies the
    page filters server-side: period, bill types, statuses (SQL), quick view (customer + fixed
    billing), tariff, signal, account search. Pages of 200 (Prev / Next).
  - "Download filtered accounts" = same request with `csv: true` -> CSV of every filtered account
    (ACCOUNT, BILL_STATUS names, TARIFF, SIGNAL, SUBSIDIZED, FIXED_BILLING, BILLS, amounts).
  - The filter-bar export is renamed "Export summary CSV" (grouped combinations).
  - Python change - restart needed, then Ctrl+F5.

### FIX BILLING CAMPAIGN: tab "Bahraini First Account categories" (2026-11-01)

RJ: "add a new tab with 3 category Bahraini first account under fix billing, bahraini first account
not under fix billing and, others that are not in the first 2 category, add a tick box if bill is
generated (in status invoicing) for the November billing period (or the period selected)".

- `fix_billing_campaign.build_bfa_categories_query(billing_period, since)`, route
  `POST /api/fix-billing-campaign/bfa-categories` (300s timeout).
  - Bahraini First Account = active contracted service on tariff E-D2 / W-D2 / E-D2-NM
    (`SUBSIDY_FARES`, same rule as the Subsidized tabs).
  - Under fix billing = successful campaign request (empty RESPONSEHEADER, creditAmount, after
    the date) - same rules as the Campaign tab.
  - Categories: 1 BFA + campaign, 2 BFA without campaign, 3 campaign accounts that are not BFA.
  - Bill generated = `GCCOM_BILL` of the period with `BILLING_STATUS = 'ESTFAC0012'` (Invoicing);
    count, bill numbers, amount, billing date shown. Period default 10000000239 = 11-November 2026
    (dropdown Sep-Dec 2026).
- UI: category KPI cards (click to filter, each shows how many have an Invoicing bill and %),
  ticks "Bill generated (Invoicing)" / "Bill NOT generated", search, copy accounts, CSV.
- Speed: the bills step filters period + Invoicing status first (~30 ms; all bills of the period
  was ~33 s), the requests are copied then JSON-parsed (~32 s + ~22 s). Whole tab ~107 s live.
- Live 2026-11-01, November: BFA under fix billing 43,841 (1 with an Invoicing bill), BFA not
  under fix billing 123,076 (3), others 59 (7) - November billing has barely started.
- New route - restart needed.
- RJ 2026-11-01 (later): "why others are low, i suppose other tariffs will fall under this
  category" -> **Others = every other account**: active service (status not Pending /
  Terminated / Cancelled) on any non-BFA tariff, plus campaign accounts that are not BFA. Tariffs
  shown as `GCCOM_FARE.RATE_CODE`. Live: 461,087 active accounts = 166,913 BFA + 294,174 Others
  (20 Others with a November Invoicing bill).
- Category cards always show SQL totals over all accounts (`CAT1..3_TOTAL/_GEN`, route `totals`).
  To keep the browser light, Others rows are only listed when they have an Invoicing bill or a
  campaign request; tick **List all Others (re-scan)** to list all ~294k (`include_all_others`).
- RJ 2026-11-01: "inside i want the 3 filter i mentioned" - a **Category** row in the filter bar
  with one tick per category (all ticked by default; any combination). Clicking a card ticks only
  that category; "All accounts" card / Clear filters ticks all 3. Static change (Ctrl+F5).

### FIX BILLING CAMPAIGN: Customers filter no longer times out (2026-11-01)

RJ: "can you make it faster, using the filter it times out and never give result".

- Cause (measured live): with a scope condition in the WHERE (e.g. cancelled + wallet) SQL Server
  chose a much worse plan - still running after 120s and hitting the timeout - while the same
  query without it ("all") returns in ~50s.
- Fix: `build_query` always runs the "all" shape; the scope is applied afterwards in Python
  (`fix_billing_campaign.scope_match`, same rules as before) in `/api/fix-billing-campaign/detect`.
  Every Customers option now takes the same time as "All requests" (~50s live).
- Python change - restart needed.

### FIX BILLING CAMPAIGN: "Cancelled RCCS - with a wallet" scope (2026-11-01)

RJ: "i want a filter for all with cancelled rccs and with wallet". New Customers option
`cancelled_with_wallet` (server side: `c.COD_STATUS_COMPLAINT = 'COMPLST001' AND` wallet exists) -
Scan returns only those rows (live: 4,312), so the whole dashboard is about them; it ticks
"Include cancelled RCCS" automatically. The KPI card "Wallet with cancelled RCCS" stays for
filtering inside any scope. Python change - restart needed.

### FIX BILLING CAMPAIGN: cancelled RCCS included by default + "Wallet with cancelled RCCS" filter (2026-11-01)

RJ: "why the dashboard is showing less, yet i have 43k in the subsidy wallet" -> cause: cancelled
RCCS (COMPLST001) were hidden by default (~4.1k wallets). RJ: "include it but add a filter, i want
to see them".

- "Include cancelled RCCS" is now ticked by default (untick to hide them as before).
- New KPI card / filter **Wallet with cancelled RCCS** (wallet exists + RCCS Canceled).
- Summary shows requests, accounts, wallets, cancelled RCCS (with a wallet) and Multi RCCS accounts.
- Route: `main_count` = every row (Overview card), new `wallet_cancelled`. Python change - restart.
- Live 2026-11-01: 43,567 successful requests / 43,387 accounts / 43,260 wallets (table has
  ~43.23k); 4,343 cancelled RCCS, **4,312 of them with a wallet** (card click verified:
  "Showing 4312 of 43567"). Every wallet's account has a successful credit request since 10-16.

### FIX BILLING CAMPAIGN: all successful requests + "Multi RCCS" marker (2026-10-29)

RJ: "ok change it, i want to see all successful in messages in, and the account, then just add a
marker if there are multi rccs for the account".

- Campaign tab shows every successful request (one row per account + RCCS, cancelled hidden unless
  ticked) again - no more 1-RCCS-only restriction.
- New column **Multi RCCS** (right after Account): "⚠ n RCCS" when the account has 2+ RCCS (same
  cancelled rule); new KPI card "Accounts with more than 1 RCCS" filters them and groups each
  account's rows together. `RCCS_N` is in both CSVs.
- The "Multi RCCS accounts" tab (2026-10-28) was removed (HTML deleted, its JS kept commented out).
- Route `main_count` = successful requests / RCCS without cancelled (Overview card
  "FIX BILLING CAMPAIGN 2026 successful requests"); `multi_accounts` = accounts marked.
  Python change - restart needed.
- Live (2026-10-29): 5 accounts marked by default (180 with cancelled ticked) - see examples
  1047371404, 1049785353, 1059103414, 1067160984, 1069788949 (second RCCS on 10-25 10:02-10:04).

### FIX BILLING CAMPAIGN: sticky filter bar + credit from wallet movement (2026-10-28)

RJ: "make the horizontal filter always visible and accessible, also for the credit amount we will get
it from the wallet movement table connecting the original wallet table, select * from
EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT where id_wallet =546 and MOVEMENT_TYPE = 'WALMOV0001'".

- Filter bars (search, cancelled tick, date-time / credit range, selection) on the Campaign and Multi
  RCCS tabs are shown from the start and pinned (`.fbc-sticky-filters`, sticky inside `#content`).
  Static change (Ctrl+F5).
- Credit = `EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT.AMOUNT`, `MOVEMENT_TYPE = 'WALMOV0001'`, joined on
  `ID_WALLET` of the account's wallet (`WALLET_CREDIT_AMOUNT`, `WALLET_CREDIT_DATE`). Used for the
  credit column, credit range filter, wallet widget / range buckets / behaviour sums, and the check
  "Wallet credit (WALMOV0001) <> RCCS credit amount" (was the live balance). Balance stays a column.
  Python change - restart needed.
- Live: 32,023 wallets, every one has exactly 1 WALMOV0001; 486 wallets' balance already differs from
  the credit (WALMOV0002 movements, 505 rows). Total credit 3,616,737.238 vs balance 3,574,117.229.

### FIX BILLING CAMPAIGN: 1 account / 1 RCCS, Multi RCCS tab, cancelled tick, date-time + credit range (2026-10-28)

RJ: "for fix bill campaign, i only want to see 1 account and 1 rccs, only the successful request,
create a 3rd tab for those with multi rccs, for both remove the cancelled by default but add a tick
button to include them, i also want to have date and time filter and range filter".

- Query: one row per (account, RCCS) = its latest successful request (`RN_RCCS = 1`).
- Campaign tab: accounts with exactly 1 RCCS. New tab **Multi RCCS accounts**: accounts with 2+
  RCCS, one row per RCCS, grouped per account (shared Scan; copy accounts, CSV).
- Both tabs: cancelled RCCS (`GCCC_COMPLAINT_STATUS` COMPLST001 "Canceled" -
  `fix_billing_campaign.CANCELLED_RCCS_STATUS`) left out of the rows and of the RCCS count per
  account by default; "Include cancelled RCCS" tick brings them back (an account can then move tabs).
- Both tabs: Request from / to (date + time, on the request CREATE_DATE) and Credit from / to.
- Removed: "Latest request per account only" tick, Latest / Requests columns (not needed any more).
- Route returns `main_count` / `multi_accounts` (page defaults); Overview card = `main_count`
  ("FIX BILLING CAMPAIGN 2026 accounts (1 RCCS)"). Python change - restart needed.
- Live 2026-10-28 (successful credit requests since 10-16): 32,245 RCCS / 32,065 accounts, 3,713
  cancelled RCCS; 180 accounts have 2+ RCCS with cancelled included but only **5** without
  (3,538 accounts have only cancelled RCCS and drop out by default).

### FIX BILLING CAMPAIGN: only successful requests (2026-10-25)

RJ: "only messages_in and responseheader is not an error : InCMS-BL-SS000009. Invalid system
configuration detected: Wallet already exists for that account."

- `fix_billing_campaign.REQUEST_OK_SQL`: a request is kept only when
  `GCGE_EXTERNAL_MESSAGES_IN.RESPONSEHEADER` is empty. Every filled header live is an InCMS-BL error
  (wallet already exists, DD process on going, deadlocks, CB100009 ...). Applied to the campaign
  table and the Duplicate RCCS tab. Python change - restart needed.
- Live 2026-10-25: 25,645 successful requests / 25,455 accounts (about 100 error requests dropped);
  25,405 with a creditAmount and **every one of them has its RCCS in GCCC_COMPLAINT**.
  1071736746 now = 1 row (04:55, RCCS1791910892) - its 4 later requests were "Wallet already exists".
- Re-count on this base (rows = requests with credit): deductionDay set + wallet payment day NULL
  11,310; No Bank 14,051, of which 9,615 with wallet payment day NULL; 9,693 No Bank requests have
  no deductionDay.

### FIX BILLING CAMPAIGN: one row per MESSAGES_IN request (2026-10-25)

RJ: "the main table will be the MESSAGES_IN, check this account it has multiple rccs but why we only
show it once? 1071736746".

- Cause: `#m` kept only the latest request per account (`RN = 1`). Now every
  `GCGE_EXTERNAL_MESSAGES_IN` '/mobileapp/complaint' request is a row (each matched to its own RCCS);
  new columns Request date, Latest (`IS_LATEST` / `REQ_SEQ`, 1 = latest), Requests (account).
- Checkbox "Latest request per account only" brings back the old one-row-per-account view.
  Copy accounts de-duplicates. Overview card renamed "FIX BILLING CAMPAIGN 2026 requests" (= the
  page's count). Python change - restart needed.
- Live: 25,743 requests / 25,434 accounts since 10-16 (25,495 with a creditAmount).
  1071736746 = 5 requests: 04:55 RCCS1791910892 (complaint 21453243, deductionDay 27, no noBank)
  then 4 requests 12:44-19:09 all RCCS1792311508 (noBank 54, no deductionDay) - RCCS1792311508
  does **not exist in GCCC_COMPLAINT**, so those 4 rows show "Request without RCCS".
- Note: the other tabs that read the requests (Duplicate RCCS) still use the latest per account.

### FIX BILLING CAMPAIGN: "No Bank - wallet payment day NULL" filter (2026-10-25)

RJ: "another filter, no bank with no paymentDAy in credit wallet table".

- Scope `nobank_no_wallet_day` + KPI card: RCCS group "No Bank" (4103COMTYP with a No Bank Amount -
  RCCS attribute RCCSNOBAMT when the RCCS is found, else the request's noBankAmount; same rule as
  `category()`), wallet exists, `FIXED_DAY IS NULL`. Python change - restart needed.
- Live 2026-10-25 (credit requests since 10-16): 14,014 No Bank, 13,933 with a wallet,
  **9,617 with FIXED_DAY NULL** (none of them has a deductionDay in the request), 81 without a wallet.

### FIX BILLING CAMPAIGN: row selection + export selected, payment day columns (2026-10-25)

RJ: "add to export only selected rows, also add select in current page, select all filtered" /
"add the paymentDay also in the result".

- Checkbox column (header box = current page), buttons "Select current page" (rows shown, max
  3,000), "Select all filtered" (every row matching the filters, beyond the 3,000 shown), "Clear
  selection" + counter. Selection survives filter/sort changes; a new Scan clears it.
- "Export CSV (filtered)" (as before) and new "Export selected (n)" ->
  `fix_billing_campaign_2026_selected.csv`.
- Payment day shown three ways in the table and both CSVs: request `deductionDay` (the request JSON
  has no `paymentDay` key - checked live), wallet `FIXED_DAY`, RCCS attribute `RCCSDEDDAT`.
- Static change only (Ctrl+F5); the payment-day columns need the restart from the filter change.

### Temp Dashboard tab: Duplicate RCCS (2026-10-25)

RJ: "Duplicate RCCS, this will be the ones that we use in FIX Billing campaign, vs the one from the
non campaign.. list them down with the dates. the idea is they have same cod_complaint".

- `temp_dashboard.build_duplicate_rccs_query()`: campaign RCCS = reference of the FBC 2026 requests
  (`GCGE_EXTERNAL_MESSAGES_IN`, `/mobileapp/complaint`, since 2026-10-16, same JSON parsing as FBC).
  Lists every `GCCC_COMPLAINT` whose `COD_REF_COMPLAINT` is such a reference and exists 2+ times.
  Role per complaint: CAMPAIGN (account's latest request), CAMPAIGN (older request), NON-CAMPAIGN.
  Dates: RCCS created / updated, campaign request date, account's latest request date.
- Route `POST /api/temp-dashboard/duplicate-rccs` (new route - restart needed).
- UI groups rows per RCCS (alternate shading), pair-kind cards (Campaign vs Non-campaign /
  vs older request / on 2+ accounts), status cards, search, copy RCCS, CSV, "ℹ Query used".
- RJ 2026-10-25 (later): "the main rccs is the campaign, but the duplicationg should be non
  camapaign" - only references with a NON-CAMPAIGN complaint are kept (campaign-vs-campaign
  collisions, 268 refs, dropped). UI: MAIN (campaign) vs DUPLICATE (non-campaign).
- Live 2026-10-25: 4 references / 8 complaints. Every duplicate is 3084COMTYP "Resolved
  (Applicable)" created before the campaign complaint (2026-02-23, 10-04, 10-07, 10-14).

### Temp Dashboard tab: Sanitary - last bill date > billing date (2026-10-24)

RJ: "find me all sanitary service bill where the last bill date is > billing date, show me status
billing period account bill number and bill amount and pending amount".

- `temp_dashboard.build_sanitary_last_bill_date_query()`: `GCCOM_BILL` with `ID_OFFERED_SERVICE = 190`
  and `LAST_BILLING_DATE > BILLING_DATE`, plus account (payment-form REFERENCE), NISS, status
  (English, `OUC_ADMIN.GCCOM_BILL_STATUS`), billing period description, days between the two dates,
  `TOTAL_AMOUNT` and `PENDING_AMOUNT`. Read-only, no script.
- Route `POST /api/temp-dashboard/sanitary-last-bill-date` (new route - server restart needed).
- UI: KPI cards (bills / with pending / nothing pending / negative amount), status and billing-period
  cards (click to filter), search, copy accounts, CSV export, "ℹ Query used".
- Live 2026-10-24: 139 bills / 95 accounts (Invoiced 112, Rebilled 12, Invoicing 11, Cancelled 4);
  14 with a pending amount (total pending 265.730); April 2026 period has the most (61).

### Temp Dashboard tab 6: RCCS list check (2026-10-22)

RJ: "extract details for me for the following excel ... use rccs and account, give me the
id_complaint, status, id_wallet" + "add for me the wallet amount and generate a temp dashboard".
- New tab **RCCS list check**: paste rows from Excel (header RCCS / ACCOUNT, optional COMMENTS or
  REASON). `POST /api/temp-dashboard/rccs-list` -> `temp_dashboard.parse_rccs_list` +
  `build_rccs_list_query`: complaint matched on COD_REF_COMPLAINT **and** ID_ACCOUNT = the
  account's payment form (GCCOM_PAYMENT_FORM.REFERENCE), status (EN), type, plus the subsidy
  wallet (ID_WALLET, BALANCE = wallet amount, behaviour). One result row per pasted row, same
  order, duplicates kept; unmatched rows get a note (SR... reference, RCCS on another account, ...).
- Dashboard: KPI cards (rows, matched, not found, with wallet + amount, matched without wallet,
  duplicate rows, total wallet amount), status x comment matrix (rows + wallet amount), wallet
  behaviour cards with %. Everything clicks to filter; search; copy accounts; CSV export.
- Pre-filled from `web/static/data/rccs_list_default.txt` = CANCEL_RCCS_NBB_BENIFIT (189 rows:
  RCCS, account, comment only - no CPR / mobile). "Default list" puts it back.
- Restart needed (new route), then Ctrl+F5.

### FIX BILLING CAMPAIGN: credit-behaviour KPI cards (2026-10-21)

RJ: "in the kpi, i want to also filter and see the percentage of the credit behaviour". The
wallet widget's behaviour line is now a stacked bar + one card per behaviour (Freeze red,
Monthly Release green, Outstanding + Monthly Release amber) with % of wallets, count and
credit total. Click = filter the whole page (dashboard + table), click again = clear. The %
is counted with every other filter applied except the behaviour one. Static change (Ctrl+F5).

### "Query used" filed per menu + tab (2026-10-21)

RJ: "the query used should be distributed on specific menu. like for rebilling only show
rebilling". Before, a query was filed under whatever page was open when the call FINISHED, so
slow scans, auto-refresh and background loads (Overview counters, billing-period lists) leaked
into other menus. Now `SG_ENDPOINT_OWNER` (app.js) maps every endpoint to its own menu + tab
(e.g. `/api/rebilling-monitor/open` -> Rebilling Monitor / Open rebillings,
`/api/rebilling-monitor/detect` -> the tagged tab), decided when the call starts. Generic
endpoints (Query workspace) still use the page that was open. Static change only (Ctrl+F5).

### FIX BILLING CAMPAIGN: driven by the requests, not EWA (2026-10-21)

RJ: "revise fix billing campaing, let's not fully rely on EWA_DDI_ELIGIBILITY, should be
mostly from external messages_in".

- Base = the `/mobileapp/complaint` requests in `GCGE_EXTERNAL_MESSAGES_IN` (latest per JSON
  `idAccount` since the date, only with a creditAmount). One row per request account.
- Payment form = `GCCOM_PAYMENT_FORM.REFERENCE = idAccount`; wallet and RCCS are joined on it.
- `EWA_DDI_ELIGIBILITY` is LEFT JOINed for info only: new `IN_EWA` flag (YES/NO) and the EWA
  values as `EWA_*` columns (shown by the "EWA columns" toggle, grouped "EWA_DDI_ELIGIBILITY (info)").
- Scopes: All requests / in EWA / NOT in EWA / with a wallet / without a wallet (default All).
- New KPI "Not in EWA_DDI_ELIGIBILITY"; new check "Account not found (no payment form)";
  "Wallet without request" dropped (every row has a request now).
- Live 2026-10-21 (since 2026-10-16): 14,799 rows = 14,799 accounts, all with a payment form,
  4 not in EWA, 132 without a wallet, 14,790 with the RCCS found.
- `fix_billing_campaign_2026_single_query.sql` (workspace root) revised the same way.

### FIX BILLING CAMPAIGN: no 60k cap + fast search (2026-10-21)

RJ: "do not limit top 60k, we are expecting 163k customers ... also the search is very slow".
- `TOP 60000` removed from the final SELECT (`ROW_CAP = 0`); every account comes back, so
  KPIs / donut / matrix / checks / Export CSV cover all accounts. The table still DRAWS only the
  first 3,000 filtered rows (Export has all). "All eligible" option relabelled.
- server.py: `GZipMiddleware` (responses > 50 KB) so ~163k rows travel compressed.
- Search: terms parsed once per keystroke (was once per row per pass), each row's search text
  built once (`r._hay`), a pasted list of > 20 values is an exact Set lookup on account /
  payment form / RCCS / wallet, and typing is debounced (250 ms, was a full re-render per key).
- Bug found while load-testing: the wallet widget's `Math.max(...balances)` overflows the call
  stack above ~120k rows -> replaced with a reduce.
- Measured in the browser with the live rows replicated to 171,780: no search 1.2 s (table
  draw), one account 0.2 s, 300 pasted accounts 0.5 s.

### "ℹ Query used" on every result table (2026-10-21)

RJ: "i remember i told you to always add the query used in the information for all our
tables in this project, now we dont have it add it as secondary info for all".
- server.py: `mssql.run_query` is wrapped once at start-up; every SQL text sent during an
  `/api/...` request is captured (contextvar) and kept per browser session + endpoint
  (latest call, up to 20 statements). Response header `X-SG-Query-Count`.
  `GET /api/query-log?path=...` returns it. Nothing about the SQL itself changes.
- app.js: `api()` remembers which endpoints ran SQL while each page / tab was open; every
  card that holds a table gets an "ℹ Query used" button (card header) that opens a popup with
  the endpoint, run time and every statement (Copy button). Before the first Scan it says so.
- Not covered: work done in background jobs (DIFF DATES batch, Bulk Checker prefetch) -
  those run outside the request.
- Standing rule for new menus: nothing extra needed - any table card gets the button and any
  route that uses `mssql.run_query` is logged automatically.
- FIX BILLING CAMPAIGN query rendered for RJ: `fix_billing_campaign_2026_query.sql` (workspace root).

### FIX BILLING CAMPAIGN: the 3 RCCS groups + hollow chart (2026-10-18)

RJ: "very important to group the RCCS, 4103 will be no bank or Benefit, if no bank is null
it is benefit, if with nobank it is classified as no bank, 4102 is classified as direct debit
request, this are the 3 main types, maybe use a pie graph or something better futuristic or a
hollow chart".
- `fix_billing_campaign.category(row)` (+ `fbcCategory` in app.js, same rule):
  4102COMTYP -> **Direct Debit Request**; 4103COMTYP -> **No Bank** when the no-bank amount is
  filled, else **Benefit**. No-bank amount = RCCS attribute RCCSNOBAMT; when no RCCS was found,
  the request's noBankAmount. Anything else -> Other. Row field `category`.
- Section 1 now: a donut (hollow) chart of customers per group (glowing arcs, centre = total
  or the selected group; arcs / legend click-to-filter) + one card per group (count, %, wallet
  credit, RCCS status mini breakdown) - the 3 groups always shown, even at 0. Type x status
  section and the table use the groups too (new "RCCS group" column, also in the CSV).
- Live 2026-10-18 (11,238 customers): No Bank 6,558, Benefit 4,680, Direct Debit Request 0
  (no 4102 requests since 2026-10-16).

- KPI "RCCS with more than 1 account" (RJ: "add a kpi for more than 1 account in an rccs
  number"): app.js `fbcMarkShared` counts distinct accounts per RCCS reference (latest
  request per account) -> row fields `rccs_accounts` / `rccs_other_accounts`. KPI strip under
  section 1: shared RCCS count + accounts involved (click = filter, rows sorted by RCCS so
  each RCCS's accounts sit together), plus "Request without RCCS" and "Customers with
  issues". Table RCCS group has an "Accounts on RCCS" column (red pill when > 1, tooltip
  lists the other accounts). Live 2026-10-18: 259 RCCS shared by 524 accounts.

- Fix (RJ: "why we are showing 4 records when we are suppose to show 2 records only.. see
  RCCS1791899179"): one RCCS reference exists as one GCCC_COMPLAINT per account (live:
  RCCS1791899179 = complaint 21451677 / account 1058800143 and 21451678 / 1052964028). The
  RCCS join used the reference only, so each of the 2 accounts picked up both complaints
  (2 x 2 = 4 rows). `#c` now keeps ID_ACCOUNT and the final join is reference AND
  `c.ID_ACCOUNT = e.id_payment_form`. Live check: rows = distinct accounts (11,097 = 11,097);
  the old join produced 11,638 (541 duplicates). The shared-RCCS KPI is unaffected (it
  already counted distinct accounts).

### All menus: tables scroll in their own window + fixed headers (2026-10-18)

RJ: "for all the menu, should be separate scroll to the detail window, also all table
headers should be fixed when scrolling". polish.css: every `.grid-wrap` (all result
tables, incl. hx-grid and modal bodies) is its own scroll box, height viewport-relative
`max(380px, 100vh - 230px)` (modals 70vh), `overscroll-behavior: contain`; the whole
`<thead>` is sticky (so 2-row grouped headers like FIX BILLING / TNB keep both rows) with an
opaque background and a shadow under the last header row. Verified: FIX BILLING table
scrolled 2,000px - both header rows stay at the top of the box.

Follow-up (RJ: "the menu on the left, i want it to have its own scroll bar and the details
on the right to not have a scroll, the scroll will only show if the detail ... is not enough
to show"): the app shell is pinned to the window height (html/body no longer scroll). The
sidebar's menu list (`.nav`) scrolls on its own between the brand/profile at the top and the
Theme / Sign out / status block at the bottom; the right-hand `.content` area has its own
scrollbar that only appears when the page is taller than the window. Verified: document
height = window height, nav 670px visible of 1,212px, content scrolls independently.

FIX BILLING CAMPAIGN section 2 redesigned (RJ: "the table 2 looks bad, all are not properly
proportioned"): one full-width stacked bar per type (segment = share of customers, label +
% inside, click = filter) above a fixed-layout table with equal status columns (colgroup:
type 18%, statuses share 70%, total 12%) showing count + % of the type per cell; consistency
checks moved to a full-width panel in columns.

### New menu: FIX BILLING CAMPAIGN 2026 (2026-10-18)

RJ: "create new menu FIX BILLING CAMPAIGN 2026: ... dashboard for customers
EWA_DDI_ELIGIBILITY, connect it with the wallet EWA_GCCOM_SUBSIDY_WALLET using payment
form ... show me the credit amount for each customer and the cod behavior in description,
also find the linked RCCS, and request using ... GCGE_EXTERNAL_MESSAGES_IN WHERE REQUESTURL =
'/mobileapp/complaint' AND CREATE_DATE > '2026-10-16'; then from complain attribute
(GCCC_COMPLAINT.COD_REF_COMPLAINT) show me 4 attributes, CREDITAMT, NOBANK AMT, creditUSage,
deduction amount".

- `app/core/fix_billing_campaign.py`, route `POST /api/fix-billing-campaign/detect
  {scope, since}`, menu id `fixbillingcampaign`.
- Links (verified live): wallet `ID_PAYMENT_FORM = EWA.id_payment_form`; COD_BEHAVIOUR
  described by GCGT_ATTRIBUTE_VALUES of master attribute RCCSCRDUSG (RCCSCRDU01 Freeze,
  02 Monthly Release, 03 Oustanding + Monthly Release); request JSON `idAccount` =
  EWA.account (latest request per account after `since`, JSON_VALUE only when ISJSON);
  RCCS = request `rccsReference` (fallback RESPONSEENTITY) = GCCC_COMPLAINT.COD_REF_COMPLAINT;
  attributes from GCCC_COMPLAINT_ATT: RCCSCRDAMT Credit Amount, RCCSNOBAMT No Bank Amount,
  RCCSCRDUSG Credit Usage, FIXAMTYP Fixed Amount = the deduction amount (request
  deductionAmount 9.0 -> FIXAMTYP 9.000000). CPR / IBAN / phone in the JSON are not read.
- `shape_row` flags: request without RCCS, wallet without request, request without
  wallet, wallet balance <> RCCS credit, request credit / no-bank / deduction <> RCCS
  attribute, wallet behaviour <> RCCS credit usage (tolerance 0.001).
- Live 2026-10-18 (scope campaign): 10,850 customers in ~15s - 10,688 fully linked,
  wallet credit 1,222,672.539, 689 with issues (request credit <> RCCS 532, wallet <> RCCS
  520, deduction 229, no-bank 178, request without wallet 161, without RCCS 33).
- UI: boxed sections (Overview hero + KPI tiles; Wallet behaviour / RCCS status /
  request type; credit ranges; consistency checks - all click-to-filter) and a table with
  coloured column groups Customer | Subsidy wallet | Request | RCCS | Checks (+ optional
  all EWA columns). Copy accounts, Export CSV.
- Same day, RJ: "exclude all where in the request, there is no CreditAmount" - every
  scope now keeps only customers whose latest request has a `creditAmount` (null / empty
  excluded, an explicit 0 stays). Live: 40 requests had none, 117 had 0. Customers with a
  wallet but no request drop out too (they have no request credit).
- Layout v2 (same day, RJ: "for third table for json, just show 1 column for JSON and just
  display, request CREDIT, NO_BANK, DEDUCTION ... I am more focused on the Type and number
  of customer. wallet credit can be one widget"): dashboard is now (1) type cards - all
  customers + one card per request complaintType with customer count, %, wallet credit and
  RCCS-status mini breakdown - next to ONE wallet-credit widget (total BHD, customers,
  average, max, RCCS CREDITAMT, range strip, behaviour); (2) Type x RCCS status matrix of
  customer counts (cells / headers filter) + consistency checks. KPI tiles, behaviour /
  status / range panels removed. Table: Type moved to the Customer group; the Request group
  is now JSON | CREDIT | NO_BANK | DEDUCTION - the JSON button opens the raw REQUESTENTITY
  in a popup, fetched on demand by `GET /api/fix-billing-campaign/request/{id_seq}`
  (`fix_billing_campaign.build_request_json_query`) so the scan stays small.

### Temp Dashboard tab 5: "DDI eligibility × complaints" (2026-10-18)

RJ: "create new temp dashboard with all this customer select * from EWA_DDI_ELIGIBILITY,
connect to gccc_complaint, with complaint type 4102COMTYP and 4103COMTYP".

- Source `OUC_COMMON_ADMIN.EWA_DDI_ELIGIBILITY` (153,236 rows, one per id_payment_form),
  joined to `OUC_ADMIN.GCCC_COMPLAINT` on `ID_ACCOUNT = id_payment_form` (verified live:
  ID_ACCOUNT is the payment form id). Types by `GCCC_COMPLAINT_TYPE.COD_DEVELOP`:
  4102COMTYP Direct Debit Set Up, 4103COMTYP Internal - Direct Debit Request. Status names
  from GCCC_COMPLAINT_STATUS + GCTS_DICTIONARY.
- `temp_dashboard.build_ddi_complaint_query(scope)` (#temp batch, ~10s live): every EWA
  column + N_COMPLAINTS / N_4102 / N_4103, first complaint date, latest complaint (ref,
  type, status, dates) and the latest status per type. Scope `with` (default, ~40k rows) /
  `without` / `all` (both capped at `DDI_ROW_CAP` 50,000); totals always for the full table.
- Route `POST /api/temp-dashboard/ddi-complaints {scope}`.
- UI: KPI cards (with / without complaint, only 4102, only 4103, both, more than 1),
  status bars (latest overall, latest 4102, latest 4103) - click-to-filter; multi-value
  search; Copy accounts; Export CSV (all filtered rows; table draws the first 3,000).

### Rebilling Monitor main tab: "Open rebillings" (2026-10-18)

RJ: "in the rebilling monitor, the existing will be moved to 2nd tab, add a main tab to
show all rebilling that are not closed, i want it to have KPI, type and status. and aging
and by period".

- Tab 1 **Open rebillings** (new, default): every `GCCOM_REBILLING_ACTIVITY` not Rejected
  (ESTREF0003) / Rebilled (ESTREF0004), whoever created it. Tab 2 **ScriptGen-tagged** is
  the old page, unchanged.
- `rebilling_monitor.build_open_query()` - #temp batch (open activities, then one grouped
  pass over `GCCOM_REB_ACTIVITY_INFORMATION` -> bills/account/amount/latest billing period);
  status / type / reason in English via GCCOM_REB_ACTIVITY_STATUS / _TYPE /
  GCCOM_REB_REASON_TYPE + GCTS_DICTIONARY. Live 2026-10-18: 2,510 rows in 3.5s
  (correlated OUTER APPLY version took 109s).
- Route `POST /api/rebilling-monitor/open` adds `aging` (`AGING_BUCKETS`: 0-7, 8-30, 31-90,
  91-180, 181-365 days, over 1 year) and `source` (ScriptGen tag, if any).
- Dashboard: KPI cards (all open, Pending, In process, >30 / >90 days, >1 year, no bills
  attached, created by ScriptGen), type x status matrix, aging bars, reason bars (top 12),
  by-period columns stacked by status (switch: created month / bills' billing period - most
  massive activities have no bills, so created month is the default). Everything is
  click-to-filter and combines; search box takes many pasted values. Copy activity ids,
  Export CSV (all filtered rows; the table draws the first 3,000).
- Layout v2 (same day, RJ: "the layout of the pending rebilling is not good, you can do
  better"): hero band (total, Pending / In process split bar, median age, oldest, created
  in the last 30 days); compact one-row KPI tiles with % meter; type x status as stacked
  bars per type (legend clickable); aging as green->purple columns; period chart with
  year separators, square-root bar scale and a Created month / Bills' billing period
  toggle; all reasons in a two-column list; table rows no longer all-red - status and
  aging shown as coloured pills instead.
- Rebilling state + anomalies (same day, RJ: "i want to see the state of the rebilling, or
  if there is anomalous on the reb activity information, also maybe better to have visible
  separator or boxes"): `build_open_query` now also counts each activity's bill lines per
  `GCCOM_REB_ACTIVITY_INFORMATION.REB_DN_STATUS` (GCCOM_REB_DELIVERY_NOTE_STATUS:
  EREALB0001 Disputed ... 0008 Anomalous in batch rebill process, 0009 Substitutive
  Rebilling) and takes the anomaly reason from the latest `GCCOM_REB_STATUS_HISTORY.COMMENTS`
  (REB_STATUS EREALB0008) of each still-anomalous line, plus activity PROCESSING_INFO.
  `rebilling_monitor.shape_open_row` derives a per-activity **rebilling state** (worst line
  wins: Anomalous > Batch recalculation > Substitutive rebilling > Partly rebilled >
  Disputed - waiting > Compliant > Cancelled lines; none = No bill lines). Live 2026-10-18:
  88 activities with anomalous lines (NOSUFDATFO Lacks Data 75, DIFFDATES 8, OUTRAMOUNT 5,
  OUTMXMAX 3); query still ~3s.
  UI: numbered, boxed sections (1 Overview, 2 Rebilling state & anomalies, 3 Distribution,
  4 Activities) on a tinted background; new "Anomalous bill lines" KPI; panels Rebilling
  state / Anomaly reasons (code chip + text) / Bill lines by status - click to filter; table
  columns Rebilling state, Bill lines, Anomaly reason, Processing info; anomalous rows red.

### Reading Discrepancies tab 2: "Unbilled readings" dashboard (2026-10-16)

RJ: "add a new tab, unbilled readings per billing period that i can check all. idea is
direct connection/distribution/removal/cycle/disconnection that are not billed or
terminated not billed or uau billed" + "make a good dashboard".
- Reading types: TIPTL00003 Cycle, TIPTL00005 Direct Connection, TIPTL00017 Distribution,
  TIPTL00002 Removal, TIPTL00010 Disconnection. Unbilled = status NOT Billed 7000STSRED /
  UAU - Billed 7001STSRED / Terminated Not Billed 8000STSRED, written as an explicit IN list
  of the other 9 statuses (0500/0600/1000/1500/3000/4000/5000/6000/9000STSRED) - the NOT IN
  version scanned GCGT_RE_READING and did not finish live.
- `reading_discrepancies.build_recent_periods_query`, `build_unbilled_summary_query` (counts
  per period x type x status + older than 7 days) and `build_unbilled_detail_query` (#temp,
  TOP 20,000 oldest first, account + supply). Routes `GET /api/reading-discrepancies/periods`,
  `POST /api/reading-discrepancies/unbilled` {billing_period | null = last 6 months,
  reading_types}.
- Dashboard: billing-period picker (latest period selected, or "All - last 6 months"),
  reading-type toggle chips, KPI cards (All / > 7 days / one per type), a type x status
  heat matrix and per-period bars - every card / matrix cell / header / bar filters the
  table. Table: check-all + per-row checkboxes, sortable, search takes a pasted list;
  Copy accounts / Copy reading ids / Export CSV use the checked rows (or all visible).
  Cards and matrix count ALL unbilled readings even when the table hits the 20,000 cap.
- Live 2026-10-16 (direct SQL): September 2,266 unbilled (Cycle 1,562, Removal 368, Direct
  Connection 278, Distribution 38, Disconnection 20), summary 1.5s, detail 5s; last 6 months
  821 / 988 / 1,239 / 1,477 / 2,266 / 73,506 (October = current period).
- Same day: the auto-scan on October (73,506 open readings, 20,000-row table) ran > 3 min and
  the tunnel dropped. Changes: the picker opens on the latest CLOSED period (index 1), the
  table cap is 5,000 rows, and the account lookup runs once per supply (#acc) instead of
  once per reading. Cards / matrix still count everything.

### Temp Dashboard tab 4: "Water vs Sanitary status" (2026-10-14)

RJ: "find me cases of account where the water service is active but the sanitary is
pending termination, or another case where the water is cancelled, but the sanitary is
pending".
- GCCOM_CONTRACT_SERV_STATUS (live): ESTSC00001 Pending, 00002 Active, 00003 Pending
  termination, 00004 Terminated, 00005 Cancelled, 00007 Suspended.
- Case A = Water (19) Active + Sanitary (190) Pending termination; Case B = Water
  Cancelled + Sanitary Pending.
- Pairing: by payment form only 1 pair existed (all Case B), so Water and Sanitary are
  paired by premise - same NISS base (part before '-', e.g. 10058403-301 / -701).
  Columns SAME_ACCOUNT and SAN_ACCOUNT_ACTIVE_WATER separate real mismatches from tenant
  changes. `temp_dashboard.build_water_sanitary_status_query` (#temp batch), route
  `POST /api/temp-dashboard/water-sanitary-status`.
- Page: KPIs All / A / B / Same account / Sanitary account without active Water; search
  takes pasted accounts / NISS; Copy accounts + CSV; auto-scans on first open.
- Live 2026-10-14 (~30s): 157 pairs - Case A 6 (all on different accounts, none of the
  Sanitary accounts has an active Water), Case B 151 (1 on the same account: 1103003701,
  NISS 10058403; 144 Sanitary accounts without active Water).
- **2026-10-15 correction** - RJ: "this last one that we did is wrong. Look i want for same
  account and the supply of water and sanitary is the same. I want to get Case A =
  Sanitary is Pending Termination, but water is active, Case B = Water is cancelled and
  Sanitary is Pending". The NISS-base pairing across accounts is dropped: Water and
  Sanitary must be on the SAME payment form AND their sector supplies must share
  GCCOM_SECTOR_SUPPLY.ID_SUPPLY (live: 10221619-301 / 10221619-701 -> ID_SUPPLY 221619).
  Columns: Case, Account, Supply (ID_SUPPLY), Sanitary NISS / status / from / drop, Water
  NISS / status / from / drop, contract ids. KPIs All / A / B. Plain query, ~4s.
  Live 2026-10-15: Case A 0, Case B 1 (account 1103003701: Sanitary 10058403-701 Pending
  from 2026-09-20, Water 10058403-301 Cancelled, from 2026-08-11).

### Wrong Bill Case 1: Generated bills get a correction, Invoiced bills a rebilling (2026-10-14)

RJ: "for high bill case, if the bill is still in generated status, the correction is to
update the XML of both water and sanitary, cancel the SANITARY bill and change the ITB
status to pending for it to be billed again, only when the bill is in generated state, no
rebilling needed. Rebilling is only when it is invoiced".
- `unusual_sanitary.build_rebilling_script(rows, fix_rows=...)`: Sanitary bill
  ESTFAC0008 Generated -> correction block; Invoiced (all bills ESTFAC0005) -> rebilling as
  before (Water first); anything else skipped with a warning.
- Correction (`build_generated_fix_blocks`, data from
  `build_generated_fix_context_query`: Sanitary item -> reading rows -> Water item on the
  same reading on the Water bill of the same payment form / period / billing date, plus
  both XMLs' current `<consumption>` and node count):
  1. Sanitary GCCOM_READINGS_ITEMSTOBILL row = Water row of the same reading (PREV_VALUE,
     VALUE, READY_USAGE, IND_ESTIMATE, READING_DATE) - the cause in every case seen
     (Sanitary PREV_VALUE > VALUE -> rollover ~99,999);
  2. Sanitary AND Water XML `<consumption>` = Water reading rows' READY_USAGE (REPLACE of
     the single node; the XMLs' own sectorSupplyId / idContractedService /
     idBillingService untouched; skipped with a warning if not exactly 1 node);
  3. Sanitary bill ESTFAC0008 -> ESTFAC0007 Cancelled (Water bill untouched);
  4. Sanitary item to bill STTOBILL07 -> STTOBILL01 Pending.
  Every statement guarded by the value it expects; rollback generated too.
- Route `/api/unusual-sanitary/rebilling` and the 7 AM alert e-mail both pass the
  correction rows. Script History records rebilling + correction counts.
- Live: the 10 activities 21296002-21296011 were rejected in the application and the
  by-hand revert script was run; all 10 Sanitary items were re-billed today with the right
  usage (new bills 1076909315-1076909324, amounts 0-0.31 instead of ~15,500). Their Water
  XMLs still show the rollover `<consumption>` (e.g. 99999.0); the Water bills were not
  affected. The new context query returns the expected rows on them (~1s).

### Reading Discrepancies menu (2026-10-13)

RJ: "create another menu, Reading Discrepancies, first tab show all reading which is
still pending validation yet the reading date is already past 3 days from today. Show
Account, Supply, Read_status, Billing period, reading_type, prev_value, value,
reading_usage, ready_usage. Show for the past 6 months only add the usual export, then
create update to change the status of RE_READING from pending validation to available,
and set ind_usage_to_cal = 1".
- Menu id `readingdiscrepancies` (🔍), auto-scans on open; module
  `app/core/reading_discrepancies.py`; routes `POST /api/reading-discrepancies/
  pending-validation` and `POST /api/reading-discrepancies/generate` (editor).
- Codes (live GCGT_RE_READ_STATUS): 9000STSRED "Pending validation", 1000STSRED
  "Disponible" (Available). Column `GCGT_RE_READING.IND_USAGE_TO_CAL`.
- Filter: READ_STATUS 9000STSRED, READING_DATE < today - 3 days and >= today - 6 months.
  Speed: a READ_STATUS / GETDATE() filter on GCGT_RE_READING scanned the table (43s ->
  120s timeout); now Python computes the window, a first query lists the billing periods
  overlapping it, and the main query uses literal period ids + dates into a #temp table
  (~3s). Account = REFERENCE of the supply's contracted service (active first).
- Columns: Account, Supply (NISS), Reading, Read status, Billing period, Reading type,
  Prev date, Reading date, Days, Prev value, Value, Reading usage, Ready usage, Usage to
  cal. KPIs: All / Older than 7 days / one per billing period. Search accepts a pasted
  list; Copy accounts + CSV export follow the filters.
- Script (checked rows; scan re-run server-side, only still-pending readings kept):
  `UPDATE GCGT_RE_READING SET READ_STATUS = '1000STSRED', IND_USAGE_TO_CAL = 1,
  UPDATE_USER/PROGRAM/DATE ... WHERE ID_READING IN (...) AND READ_STATUS = '9000STSRED'`
  in chunks of 1,000; rollback puts 9000STSRED + each reading's previous IND_USAGE_TO_CAL
  back (only where still 1000STSRED). Both recorded in Script History (new kind
  `reading_pending_validation_release`).
- Live 2026-10-13: 328 readings (6 in September 2026, 322 in October 2026), all Cycle,
  all with IND_USAGE_TO_CAL already 1, every one with an account; ~3s.

### Temp Dashboard tab 3: "Subsidized, bill not generated" (2026-10-12)

RJ: "show all account which are subsized, (the tariff is bahraini first account for water
or electricity), where they have already atleast 6 bill which is cycle and not rebilled,
and credit note for the service. mainly those where the September bill is still not
generated for all the services of the account".
- Subsidized tariffs (live GCCOM_FARE, IND_SUBSIDY = 1, "Domestic - Bahraini First
  Account"): 10000000003 E-D2, 10000000004 W-D2, 10000000006 E-D2-NM (net-metering).
  Read from the service's current GCCOM_BILLING_SERVICE.ID_FARE.
- Qualifying service: active (STATUS not ESTSC00001/4/5), >= 6 GCCOM_BILL rows with
  BILL_TYPE TFGEN00001 (cycle), BILLING_STATUS not ESTFAC0042 Rebilled / ESTFAC0007
  Cancelled, BILLING_TYPE not TIPFAC0011 Credit Note.
- Per account: every active service; "billed" = a bill in the period with the same
  status / credit-note exclusions. Only accounts with at least one unbilled service are
  returned: NONE (no service billed, main focus, default view) or PARTIAL.
- `temp_dashboard.build_subsidy_missing_bill_query`, route
  `POST /api/temp-dashboard/subsidy-missing-bill` (5-min timeout). Columns: missing /
  billed services, subsidized tariff with its cycle-bill count, last cycle period.
- Live September (10000000237): 161,381 qualifying accounts; 116 missing a bill - **25
  with no service billed**, 91 partial (55 of them only Electricity missing); ~110s.
- Same day, RJ "we need to consider that there is a reading that is either anomalous or
  available or sent to bill (cycle, distribution or direct connection) ... that is not
  yet billed": the account must also have a reading of the period on one of its active
  services with READ_STATUS 5000STSRED Anomalous / 1000STSRED Available / 6000STSRED Sent
  to bill and READING_TYPE TIPTL00003 Cycle / TIPTL00017 Distribution / TIPTL00005 Direct
  Connection. New column "Not-yet-billed readings" (service: reading id status / type).
- Speed-up: the CTEs were re-evaluated per reference (timed out at 120s). Now a temp-table
  batch (#sub, #svc, #miss, #cyc, #rdp - session-local tempdb, nothing written to OUC):
  accounts missing a bill first, then cycle bills + readings only for them. ~22s.
  The "all qualifying accounts" total is replaced by "Missing a bill (any reading)".
- Live September after the change: 103 accounts missing a bill, **43 with a not-yet-billed
  reading - 17 no service billed, 26 partial**. Every reading found is on a service that
  has no bill. Readings: Anomalous/Cycle 28, Available/Cycle 20, Anomalous/Direct
  Connection 7, Sent to bill/Cycle 5, Sent to bill/Direct Connection 3, Sent to
  bill/Distribution 2.
- Same day, RJ "add a column, telling me which is the latest invoiced period for the
  account, initially check electricity, if no ele, check water, if no water check rate":
  OUTER APPLY over the account's active Electricity (1) / Water (19) / Rate (176)
  services - latest ID_BILLING_PERIOD of an Invoiced (ESTFAC0005), non-credit-note bill,
  taking the first service in that order that has one. Columns "Latest invoiced period"
  (GCCOM_BILLING_PERIOD.DESCRIPTION) + "Invoiced from" (which service). Live: of the 40
  accounts, latest invoiced ranges April -> August 2026; 2 come from Water (no invoiced
  Electricity bill).
- Same day, RJ "i need to show description of the period not the id": "Last cycle period"
  now shows GCCOM_BILLING_PERIOD.DESCRIPTION (e.g. "7-July 2026") instead of the id;
  "Latest invoiced period" already showed the description.
Equivalence proven on 300 real payment forms (GCCOM_PAYMENT_FORM sample, same
logic): original 28.8s vs optimized 6.0s, 0 flag differences in 1,200 flags; the
Water-reading fix changes 110 of 300 rows (as given: 266 YES = same as Electricity;
fixed: 178 YES).

## Pending Service Request menu + Overview card (2026-10-09)

RJ's query kept as given (`app/core/pending_service_request.py`,
`/api/pending-sr/detect`, menu id `pendingsr`): SRs of responsible employees
10000000620 / 10000008456 with a GCGT_WF_PACTIVITY comment LIKE '%JIRA%', status not
SREQSTA207/003/004/203, status in English, first JIRA comment. Added columns only
(same rows): CREATION_SR_DATE, AGE_DAYS, SERVREQ_STATUS, SERVREQ_TYPE, responsible
employee. Page: one KPI card per status (own colour, rows tinted the same), "Older
than N days" card (default 30, rows red), search, Jira number parsed from the
comment ("Jira 19097", "CLEWAOUCEA-18781", "18589 Jira"), copy SR codes, CSV.
Overview card (group "Service Requests") + Overview counter + daily digest section.
Live: 33 SRs (~2.6s) - Pending Resolution 12, Move Out Billing Type Selection 11,
Pending Work Order Generation 6, Pending Confirmation 2, Pending Services Selection 1,
Review reading 1; 12 older than 30 days, oldest 51 days.

## Four new features: Rebilling Monitor, script history everywhere, rollback scripts, daily digest (2026-10-09)

RJ asked for suggestions and picked all four.

1. **Rebilling Monitor** (new menu `rebillingmonitor`, `app/core/rebilling_monitor.py`,
   `/api/rebilling-monitor/detect`): every GCCOM_REBILLING_ACTIVITY with a ScriptGen
   DESCRIPTION tag ('AUTO REBILLING DOUBLE ITB', 'WRONG-SANITARY HIGH BILL' - add new
   tags to `TAGS`), status in English, bills inside with their current status, account,
   age in days. KPI cards (All / Open / Stuck / Pending / In process / Rebilled /
   Rejected) filter the table and tint the rows; "Stuck" = open longer than the
   "Stuck after (days)" box (default 3). Overview card + Overview counter = open count.
   Live first run: 4 tagged activities already exist (~1.4s).
2. **Script history for all menus**: DOUBLE ITB, High Sanitary rebilling and the
   Bill Issuance release cards now record to the local script history too
   (`_record_script` in server.py; new kinds in `app/db/script_history.py`); the
   History page shows readable kind names.
3. **Rollback scripts**: DOUBLE ITB and High Sanitary rebilling return `rollback_sql`
   next to the fix (shown in a "↩ Rollback script" panel with Copy / Download, saved
   to history, and attached to the alert e-mail as `_ROLLBACK.sql`). The fix's live
   re-check now also captures the before-states (`READING_STATES`, `ANOM_STATES` as
   `id:STATUS` lists; bill statuses). Every rollback UPDATE only touches rows still in
   the status the fix set. Rebilling rows are deleted by DESCRIPTION tag + customer +
   still In process (ESTREF0002) - once the batch processed an activity it is never
   deleted (`double_itb.rebilling_rollback_lines`). Verified live on DOUBLE ITB
   1040620522: readings were 6000STSRED, anomaly 1380273 was ESTAN00009.
4. **Daily digest e-mail** (`web/alerts.py run_daily_digest`): at the same send hour,
   one e-mail with every Overview counter that has cases (anomaly statistics left
   out - always large), incl. open ScriptGen rebillings. Once a day; nothing open = no
   e-mail; errors retried on the alert cadence. "📬 Send daily digest now" on the
   Wrong Bill Case 1 alert card (`/api/alerts/digest/send-now`, always sends).
   Same day, RJ: "email is so bad ... send something similar as our dashboard with
   colors and formatting" -> the digest is now an HTML e-mail (`build_digest_html`,
   plain text kept as fallback): dark gradient header with the total, 3 KPI cards
   (total / areas with cases / all clear), areas grouped like Overview (Wrong Bill,
   Billing fixes, Bill Issuance, Hierarchy, TNB) each with icon, coloured left border,
   count and a proportional bar, green "All clear" chips, amber box for areas that
   couldn't be counted, "Open ScriptGen" button. Table layout + inline styles only so
   Outlook renders it. "👁 Preview digest" (`/api/alerts/digest/preview`) shows the
   layout with sample numbers without sending.

## Wrong Bill Case 1 - automatic rebilling script (2026-10-09)

RJ: "for wrong bill, case 1 high sanitary, automatically generate a rebilling
activity, same as double itb criteria, get the water bill and add both in the
same rebilling activity, generate script for insert and monitoring,
description should be 'WRONG-SANITARY HIGH BILL'".

- New "Generate Rebilling Script" card under the Case 1 table; every detected
  bill starts checked. One activity per Sanitary bill holding the Sanitary bill
  + the account's Water bill(s) of the same billing period / billing date.
- The insert is shared with DOUBLE ITB: `double_itb.rebilling_insert_lines`
  (ESTREF0002 In process, TIPREF0005, REBRES003, info rows in EREALB0005 when
  batch, bills -> ESTFAC0010 Disputed). DOUBLE ITB now calls the same function
  (output unchanged). `double_itb.followup_block(description)` adds the /* */
  monitoring query to both scripts.
- `/api/unusual-sanitary/rebilling` re-reads the bills live
  (`unusual_sanitary.build_rebilling_context_query`): customer, Water bill(s),
  and any OPEN rebilling activity already holding one of the bills -> skipped
  with a warning. Bills not Invoiced (ESTFAC0005) get a warning line.
- Live 2026-10-09: 2 detected bills (accounts 1103110209, 1103126171), each with
  1 Water bill, both still ESTFAC0008 Generated, no open rebilling; context
  query ~1.2s. RJ (same day): "yes rebill now, even generated" -> Generated
  (ESTFAC0008) is rebilled like Invoiced, no warning (`REBILLABLE_STATUSES`).
- The 7 AM alert e-mail (web/alerts.py) now carries the rebilling script for
  every detected bill (RJ: "when you send the email, add the script"):
  attached as `wrong_sanitary_high_rebilling_<date>.sql` and pasted at the end
  of the body. Default user/program/creation user, batch on, live re-check;
  if the script fails the mail still goes out with a note.

## KPIs reset when a scan finds nothing (2026-10-08)

RJ: "for wrong stuck in Hierarchy itb, if you refresh or scan, it should reload
the KPI, now nothing is detected but KPI numbers are still the same". Several
menus only redrew their dashboard `if (rows.length)`, so an empty scan left
the previous numbers. New `hxZeroDashboard(id)` keeps the tile labels, sets
the values to 0 and removes the gauges/split bar. Applied to Wrong Stuck in
Hierarchy (always redraws now), Incorrect Billing Period, TNB Cycle/Disc,
Wrong Billed Consumption, Wrong Bill Case 1 + 3, DOUBLE ITB, Disconnection TNB
and Reading Validation.

Generate clears the old script first (same day, RJ: "in all generate script
functionality, always clean the old ones before generating new one,
specifically in the double ITB"): a capture-phase listener (`SG_GEN_OUTPUTS`
in app.js) wipes the script output + summary of every Generate button (Script,
DIFF DATES single/cleanup, Reading Validation, Wrong Stuck, DOUBLE ITB, Bill
Issuance Case 1/2 + release cards, Incorrect Billing Period) before the page's
own handler runs, so a failed generate never leaves an old script to copy.
Copy/Download refuse while the output holds the "cleared" placeholder. DOUBLE
ITB also clears its script on every re-scan. DOUBLE ITB filters: reading type
on its own row, segmented filters wrap instead of overlapping.

DOUBLE ITB rebilling tag (same day): every GCCOM_REBILLING_ACTIVITY the fix
inserts gets DESCRIPTION = 'AUTO REBILLING DOUBLE ITB' (`double_itb.REB_DESCRIPTION`),
and when the script contains any rebilling it ends with a /* */ follow-up query
(`build_followup_query`): activities with that description whose status is not
ESTREF0003 Rejected / ESTREF0004 Rebilled, with ID_REBILLING_ACTIVITY,
CREATE_DATE and the status in English (GCCOM_REB_ACTIVITY_STATUS +
GCTS_DICTIONARY). /* */ so the "clean" option keeps it. Verified live (runs in
~2s; 0 tagged rows before the first run).

Bill Issuance Case 2 (same day): a KPI that has its own sub-tab switches to it
(Complete -> Complete tab + release card, Services needing update -> Period
mismatch); the All tab's Generate splits complete accounts (release script)
from the rest (update script).

## Bulk Checker: 5-min cache, "no file for most accounts" default, pop-out bills; KPI-coloured rows app-wide (2026-10-07)

RJ: "allow up to 5 mins, try to cache the data so that it loads in the
background, prioritize getting data without the file number ... by default
show the one with no file number for most of the accounts ... if i click on
a bulk account, i want it to be a pop out window ... add also measuring point
type on the reading" and "i want the rows also highlighted by the same color
of its kpi".

- **5-minute timeout** - `mssql.run_query(..., timeout_seconds=300)` (per call,
  global setting untouched).
- **Server cache** - `/api/bulk-checker/search` runs the unfiltered query once
  per (billing period, from, to), keeps it 30 min, and applies the status
  filter in Python (`bulk_checker.row_matches_status`, mirrors each SQL clause).
  KPI / filter clicks are instant. ⟳ Refresh sends `refresh: true` to reload
  from the DB. Response adds `filter_counts`, `total_row_count`, `from_cache`,
  `cached_at`; KPI counts are over the whole cached set.
- **Background load** - 4 s after sign-in (and when the page opens) the app
  picks the billing period for the current month and runs the search quietly
  (no global loading pill), so the page is ready when opened.
- **New default filter `nofile_majority`** - "No file for most accounts":
  sub-accounts with a file < half of the bulk's sub-accounts
  (`accounts_with_file * 2 < total_accounts`). A bulk with a few sub-accounts
  already in a file is NOT treated as done. New KPI card (teal).
- **Bills pop-out** - clicking a bulk opens its bills in a modal (same hx-modal
  as Hierarchy Detail, maximize + Esc); 📖 Readings opens on top of it.
- **MP type on readings** - reading-history popup gets an "MP Type" column:
  `GCGT_RE_MEASUREMENT_POINT.MP_TYPE` via the reading's `ID_MEASURING_POINT`,
  described by `GCGT_RE_MP_TYPE` (code on hover).
- **Rows coloured by their KPI** - `polish.css` colour rules are now keyed on
  `[data-kpi]` alone, so a card and a row tagged `tr.kpi-tint[data-kpi=...]`
  (not `kpi-row` - that's the KPI card grid class; reusing it broke the tables)
  (via `kpiRowTag`) share one colour. Applied to Bill Issuance Case 1/2/3,
  Bulk Checker results + bills pop-out, DIFF DATES Detect All (status still
  pending). Stuck Bill is now orange so it differs from Electricity (yellow).

## Bill Issuance Validator - Case 2 / Case 3 release script for complete accounts (2026-10-04)

New **Release Script — Complete Accounts** card in the Case 2 and Case 3 tabs, built on RJ's own template:
`UPDATE GCCOM_NOTICE_TMP SET COD_STATUS='1000NOTEMP', UPDATE_DATE=GETDATE(), UPDATE_USER='RMA', UPDATE_PROGRAM='VALIDATION RELEASE_TERMINATED' WHERE ID_NOTICE_TMP IN (SELECT t.ID_NOTICE_TMP FROM GCCOM_NOTICE_TMP t JOIN GCCOM_BILL b ON b.ID_BILL=t.ID_BILL AND t.ID_PAYMENT_FORM IN (...) AND t.COD_STATUS='5000NOTEMP' AND b.BILLING_STATUS='ESTFAC0012') AND COD_STATUS='5000NOTEMP'`.

- Route `POST /api/bill-issuance/release-complete` (editor): re-runs the case's detect with the last scan's scope and keeps only complete accounts (Case 2: `complete = true`; Case 3: every row is complete by definition). Requested ids no longer complete are left out and reported.
- Case 2: checked complete accounts, or every complete account. Case 3: the searched/visible accounts, or all with the current period / active-contract filters.
- Builder: `bill_issuance_validator.build_release_by_account_script` (chunks of 1000 ids, clean option, Program/User editable). The outer `COD_STATUS='5000NOTEMP'` guard makes a re-run a no-op. Script is shown only, never executed.

## DOUBLE ITB - fix script (2026-10-05)

Row checkboxes + select-all and a **Generate Fix Script** card. Route `POST /api/double-itb/generate` (editor) re-reads the selected Anomalous items (`double_itb.build_fix_context_query`: billed twin, its bill + status, customer, summed READY_USAGE, reading ids) and `build_fix_script` writes, per item:
1. `GCCOM_ITEMS_TO_BILL.STATUS` STTOBILL00 -> **STTOBILL04** (Cancelled) for the duplicate (Anomalous) item;
2. its readings (GCCOM_READINGS_ITEMSTOBILL) -> `GCGT_RE_READING.READ_STATUS = 7000STSRED` (Facturada / Billed);
3. if ready usage > 0: RJ's `GCCOM_REBILLING_ACTIVITY` INSERT (ESTREF0004 / TIPREF0004 / REBRES003, ID_CUSTOMER = the billed bill's payment-form customer, INITIAL_CREATION_DATE = today, CREATION_USER editable, default 10000008456) + `GCCOM_REB_ACTIVITY_INFORMATION` for the billed twin's bill, linked through `@ID_REB_n` (sequence SEC_GCCOM_REBILLINGACTIVITY1). "Process by batch" (default on) puts the bill note in **EREALB0006** (En Proceso Recalculo Batch) instead of EREALB0001 (Reclamado). Warns when the bill is not Invoiced (ESTFAC0005).
User/program default RMA / DOUBLE_ITB for every statement.
2026-10-06 (i): a GCGT_RE_ANOMALOUS -> 5000ANMSTA step was added then **reverted** at RJ's request ("we are ok now we dont need it") - the script does not touch reading anomalies.
2026-10-06 (h): open GCCOM_ANOMALOUS (ESTAN00009/00001 -> ESTAN00005) are now cancelled for **every** Sanitary item of the group (the kept/Pending one and the cancelled ones), one `UPDATE ... WHERE ID_ITEM_TO_BILL IN (...)`, in both the "Billed Sanitary exists" and "keep one" cases.
2026-10-06 (g): confirmed by RJ - the Water duplicate's reading is still set to Billed even when it is shared with the kept (Pending) Sanitary item: "the reading is only for water and sanitary follows billing of water, as long as the ITB of sanitary is there, it will bill". No change to the script.
2026-10-06 (f): Reading type fix - **Removal = TIPTL00002 (red)** and **Disconnection = TIPTL00010 (orange)** are separate types/buttons. Sanitary duplicates of a Water row: the context query now also returns `SAN_GROUP_IDS` = every Anomalous Sanitary item of the same Sanitary billing service + INI/END dates. If a **Billed (STTOBILL07)** Sanitary item exists -> all of them are cancelled (STTOBILL04). If **not** -> keep ONE (prefers one not sharing the cancelled Water duplicate's reading, else the lowest id): STTOBILL00 -> **STTOBILL01** (Pending) + its open GCCOM_ANOMALOUS (ESTAN00009/00001) -> **ESTAN00005**; the other(s) -> STTOBILL04, so one Sanitary item remains for those dates. Live: of 51 Water duplicates, 31 have a Billed Sanitary item, 5 have none (e.g. 1039475636: Sanitary 1039475589 kept/Pending, 1039475639 cancelled), 15 have no Sanitary item.
2026-10-06 (e): Service filter (All / Water / Electricity buttons) + **Reading type sent to bill** column and filter (READING_TYPES = distinct GCGT_RE_READING_TYPE descriptions of the anomalous item's readings): colour-coded pills - Cycle blue, **Removal (Disconnection, TIPTL00010) red** (row also gets a red left edge), Direct Connection green, Distribution purple. Live mix of anomalous-item readings: Cycle 82, Distribution 47, Disconnection 16, Direct Connection 10.
2026-10-06 (d): bill notes (`REB_DN_STATUS`) inserted with **EREALB0005** (Recalculado Batch) when "Process by batch" is on (was EREALB0006).
2026-10-06 (c): rebilling activity now inserted **In process** (`ESTREF0002`, En tratamiento) with type **Massive substitutive** (`TIPREF0005`).
2026-10-06 (b): main query lists **Water and Electricity only** (`cs.ID_OFFERED_SERVICE IN (1, 19)`), new column = the Sanitary duplicate ITB of a Water row. For a **Water** duplicate the Sanitary Anomalous item to bill sharing its reading (GCCOM_READINGS_ITEMSTOBILL) is cancelled too, and the rebilling activity carries **2 information rows** (Water bill + Sanitary bill = the Billed Sanitary item with the same INI/END dates), `BILLS_NUMBER` = number of bills, both bills -> Disputed. Electricity: 1 bill. Verified live on ITBs 1040620522 / 1040358340 / 1040358346 (Sanitary twin + billed Sanitary bill found for all three).
2026-10-06: the rebilling activity is inserted as **Pending** (`ESTREF0001`, was ESTREF0004) and the billed twin's `GCCOM_BILL` is then set to **Disputed** (`ESTFAC0010`, guarded `<> ESTFAC0010`).

## Wrong Bill Case 3 - checks merged from the analyst query (2026-10-05)

Compared with the analyst's query (water CREATE_DATE >= 2026-09-10 scope): the current query was more accurate (the analyst query has no status/type filter - +396 cancelled/rebilled/credit-note bills - and relies on the water contract's COD_EXCTARIFF to drop subsidy customers). Kept the current logic and added its three useful checks to `wrong_bill_sanitary_zero.build_query`:
- a SANITARY concept must exist (drops SCFEE-only fee-refund bills);
- premise still connected (`EWA_GCGT_NS_SANITARY_PREMISE`, TO_DATE NULL, ACTION_TYPE 'Connected');
- no Zero/Subsidy fare (21/22) in `GCCOM_BILLING_SERVICE_HIST` with END_DATE >= billing date.
Live, period 10000000238: 131 -> 130 bills (only the fee-refund bill 1075851901 dropped), 7.6 s.

## Bulk Checker totals, "all billed, no file" filter, global loader, modern KPIs (2026-10-05)

- Bulk Checker search: BILLAGG now also returns per-bulk `total_services`, `missing_services` (services with no bill this period) and `total_accounts` (sub-accounts). The route sums them once per bulk (`total_services`, `missing_services`, `total_accounts`, `bulk_count`) and counts `complete_no_file_count` = bulks with no file yet whose every service already has a bill. New KPI cards: Total accounts, Total services, Services missing a bill, All billed - no file yet (clickable). New status filter `complete_no_file` ("All services billed, file not generated") in the dropdown and `bulk_checker.STATUS_FILTERS`.
- Global loading indicator (`sgLoader` in app.js, driven by every `api()` call): animated top bar, a floating "Loading data… Ns" pill, and a spinner on the button that started the request. Background polling (job status/progress) and Overview's per-card counts are ignored.
- KPI cards restyled app-wide (polish.css): colour per meaning (`--kpi-c` by `data-kpi`), icon tile, label on top, large value, soft gradient + glow, hover lift, clear active state.

## Auto-load on open (2026-10-04)

Opening a menu or case tab (from the sidebar or an Overview card) now runs its Scan automatically the first time (`hxAutoRun` in app.js, reusing `HX_REFRESH`'s button map). Later visits keep the loaded data (use Refresh to re-run); a manual Scan also counts as loaded. Overview's "open page + pick tab" only loads the tab it lands on. Covers: Bill Issuance Cases 1-4, DIFF DATES Detect All, Hierarchy, TNB, Wrong Stuck (both tabs), DOUBLE ITB, Wrong Billed Consumption (after its periods load), Disconnection TNB, Incorrect Billing Period. Wrong Bill and Anomalies Statistics already auto-loaded. Not auto: pages that need an input first (Workspace, Reading Validation, DIFF DATES single/batch, Bulk Checker).

## Case 1 row selection + query in every "How this works" (2026-10-04)

- Bill Issuance Validator Case 1: checkbox per row + select-all header (selects every row the current filters show). **Generate Release Script only uses checked bills** (sent as `id_bill_rates`, re-verified server-side); Generate stays disabled until something is checked. Selection is kept across sort/filter, cleared on a new Scan.
- `web/static/queryhints.js`: every menu / case's "ⓘ How this works" panel now has a **🧾 Query** block - explanation, parameters, source builder, Show SQL and 📋 Copy query. Content comes from the Query library (`docs-queries.js`), so there is one copy to maintain. 23 blocks across Wrong Bill 1-4, Bill Issuance 1-4 (+ New Contract Match), DIFF DATES (Single, Detect All), Wrong Stuck (both tabs), Anomalies Statistics, TNB, Disconnection TNB, DOUBLE ITB, Hierarchy, Reading Validation, Incorrect Billing Period, Wrong Billed Consumption, Bulk Checker.

## Bill Issuance Validator Case 2 - missing Rate LAST_BILLING_DATE fallback + NISS export (2026-10-04)

- Missing-Rate anomaly INSERT: LAST_BILLING_DATE = day after the last invoiced bill (unchanged); when no such bill exists in GCCOM_BILL it now falls back to `GCCOM_BILLING_SERVICE.FIRST_BILL_DATE` of the Rate service's billing service (same billing service used in the INSERT). The script comments which source was used.
- Case 2 detect query now returns each service's NISS (GCCOM_CONTRACTED_SERVICE.ID_SECTOR_SUPPLY -> GCCOM_SECTOR_SUPPLY.NISS); the CSV export has `niss` (account) and `service_niss` (per service, aligned with the other per-service columns).

## Anomalies Statistics - billing severity + compact dashboard (2026-10-04)

- Billing anomalies now carry a **Severity** like reading anomalies, from their detected details (GCCOM_DETECTED_ANOMALY -> GCCOM_ANOMALY_PARAM): **Blocking** = any detail with `IND_STOP_BILLING = 1`; **Non-billable** = `ANOM_BILL_TYPE = TFACA00001` (GCCOM_ANOM_BILL_TYPE) without stop billing; **Warning** = `TFACA00000`. Live 2026-10-04: 20,171 Blocking, 646 Non-billable, 0 Warning (an anomaly with mixed details counts as Blocking).
- Billing charts are now coloured by severity (same as reading); Status (Pending / after batch) is its own donut + filter. Records have a Severity column.
- Layout: compact 4-column dashboard (fits one screen), then a **Details** section with the larger Records table, Types summary and Types × age heatmap.

## Anomalies Statistics menu (2026-10-03)

RJ: "create new menu anomalies statistics, 2 parts billing anomaly and
reading anomaly ... only status 000001 and 00009, pending and pending after
batch" + "show it nicely with graphs and everything, suggest and implement"
+ "show the types as well".

- **Scope**: Billing = `OUC_ADMIN.GCCOM_ANOMALOUS` with ESTAN00001 (Pending
  without billing) / ESTAN00009 (Pending after batch). Reading =
  `GCGT_RE_ANOMALOUS` with 1000ANMSTA (Pending to resolve) - its status
  table has no ESTAN codes and no "after batch" state (statuses live:
  1000 Pending, 2000 Resolved, 3000 Calculated pending review, 4000 Solved
  after review, 5000 Auto-resolved, 6000 Sent to batch).
- **Backend** `app/core/anomaly_stats.py`; routes `GET /api/anomaly-stats/billing`
  (one query, ~7s, ~21k rows) and `GET /api/anomaly-stats/reading` (headers
  / details / services in parallel, ~3s; one combined query took 43s).
  Types: billing = GCCOM_BILL_ANOMALY_COMPANY grouped by ANOMALY_COD,
  category = GCCOM_ANOMALY.COD_GROUP; reading = GCGT_RE_ANOMALY_MASTER via
  GCGT_RE_ANOMALY_PARAM, severity = ANOMALY_LEVEL (Warning / Stop Billing /
  Blocking), main type = most severe detail.
- **Front-end** `web/static/anomstats.js` (no library): KPI tiles; detected
  per day (30 d) / per week (26 w) stacked by status/severity; anomaly
  types ranking (with share %); status/severity and service donuts; age
  buckets; billing period; category (billing) or reading type + group
  (reading); types x age heatmap; types summary table (CSV); records list
  (sort, copy accounts, CSV). Every bar / slice / cell / KPI / row is a
  cross-filter (chips to remove). Reading: Main type vs Every type toggle.
- Billing period = the item-to-bill period; ~13k billing anomalies have no
  item to bill ("No item to bill"). Deriving it from BILLING_DATE was
  checked and does not match the item-to-bill period, so it is not guessed.
- Overview: cards `anomstats_billing` / `anomstats_reading` (COUNT queries).
- Live 2026-10-03: billing 21,333 open (HOLDPREVBI 17,859); reading 7,753
  open (3,540 Blocking, 4,212 Stop billing; 11,081 details, 29 types).

## Visual polish + Documentation menu (2026-10-02)

RJ: "do more aesthetic modifications, make it industry standard and good
design and practice, add documentation menu, and technical specifications,
make the main queries readily available in the documentation and do
examples". RJ chose: polish with the SAME layout (no regrouping), docs with
user guide + technical specs + query library, and a hand-written query copy.

- **`web/static/polish.css`** (loaded after `styles.css`; delete its `<link>`
  in `index.html` to go back): one flat accent colour, no glows/gradients,
  4px spacing grid, 34px controls (28px small), 8/10px radius, calm tables
  (light header, horizontal rules, hover row, tabular numbers), visible
  keyboard focus ring, thin scrollbars, `prefers-reduced-motion`, print
  styles, light + dark tokens. Font stack Segoe UI Variable / Segoe UI
  (no external font - works offline/LAN).
- **Documentation menu** (`documentation` menu id, nav item above Tools):
  - `docs-content.js` - user guide (one entry per menu) + technical
    specifications (architecture, stack, security, performance, database
    reference with status/type codes, conventions, operations).
  - `docs-queries.js` - query library: 21 main queries grouped by menu, each
    with purpose, source builder, parameters, highlighted SQL (Copy, Open in
    Workspace, Download .sql) and a real example (2026-10-02 rows, accounts /
    NISS masked). **Hand-written copy - update the entry when a builder in
    `app/core` changes** (each entry names its builder).
  - `docs.js` - renderer: tabs, search across guide/specs/queries, table of
    contents, "Open menu" links.

## Query optimization round (2026-10-02)

RJ: "optimize all the queries in this project without losing the function /
breaking the result". Baseline measured live per menu (Overview counters, one
at a time): Bill Issuance Case 4 14.2s, TNB Cycle/Disc 7.2s, Wrong Bill Case 2
6.6s, Bill Issuance Case 1 6.1s, Disconnection TNB 4.1s, Hierarchy 3.8s, the
rest 1-3.4s. Changes (no query logic changed):

- **READ UNCOMMITTED on every connection** (`app/db/mssql._connect`) = WITH
  (NOLOCK) on every table of every query, including Workspace queries. The
  login is read-only, so the app never needs shared locks; it no longer
  waits behind (or blocks) the billing system's writes. Live A/B on TNB
  Cycle/Disc: same 2,300 rows (order-independent fingerprint), ~1s faster.
- **Independent queries run in parallel** (`web/server._run_queries_parallel`,
  one connection per worker thread):
  - Bill Issuance Case 1 detect / release script / Overview card: Stuck Bills
    and New Contract Match together.
  - Bill Issuance Case 2 detect + generate, Case 3 detect: the main query and
    the higher cases' exclusion queries in one batch.
  - Bill Issuance Case 4: all five queries at once (wait = slowest one).
  - DIFF DATES single NISS: detect + correct-date together.
  - Wrong Bill Case 4: one scan per ticked period, max 3 at once.
  - Wrong Billed Consumption job: 3 ID-range chunks at once
    (`wbc_jobs.PARALLEL_CHUNKS`); rows merged and sorted as before.
- **Tried and rejected**: driving TNB Cycle/Disc from the disconnection side
  (same rows, 52s vs 7s) - the existing `tnb` CTE plan is kept.
- **Verified after restart (2026-10-02, PID 13224)** - every Overview count
  identical to the morning baseline; app connections report isolation
  level 1 (READ UNCOMMITTED). Before → after: Bill Issuance Case 4 14.2s →
  4.1s, Case 1 6.1s → 4.0s, TNB Cycle/Disc 7.2s → 6.3-6.6s (first run
  after restart 34.6s = plan compile / cold cache), DIFF DATES 1.3s → 1.0s,
  Hierarchy 3.8s → 3.5s; others within noise. The hand-written Query library
  SQL was also run live: all 16 runnable entries execute and reproduce the
  app's counts (e.g. Bill Issuance Case 1: Stuck 424 + New Contract Match
  2000 = 2424).
- Wrong Bill Case 4 period scan: ~9s alone; it ran 89s once while the
  Overview was loading every counter at the same time (DB contention).

## Wrong Bill - Case 4: First bill regularized (2026-10-02)

Tab **Case 4** in Wrong Bill (`app/core/wrong_bill_first_regularized.py`,
route `POST /api/wrong-bill/first-regularized/detect`, body
`{billing_periods: [...]}` - empty = current period).

- **Flags** the first bill of a contracted service - `LAST_BILLING_DATE`
  is the same day as `GCCOM_CONTRACTED_SERVICE.FROM_DATE` - on Electricity
  (1) / Water (19) / Sanitary (190), carrying a regularization concept
  `REGAGUA`, `REGCC210`, `REGCC220` or `REGSANT` with `CONCEPT_AMOUNT <> 0`.
- **Regularized bills** = `GCCOM_BILL` rows with `ID_REG_BILL` = the first
  bill. Credit notes (TIPFAC0011) and Cancelled / Rebilled (ESTFAC0007 /
  ESTFAC0042) are excluded on both sides. "Other CS" = the regularized bill
  is on another contracted service (live: all of them - the previous
  contract).
- **UI**: period checkboxes (max 12); a "By billing period" summary (count,
  accounts, per service, regularized bills, reg. amount) - click a period to
  drill down; one row per first bill with ▸ to expand its regularized bills;
  filters (search, period, service, status, Other CS / none found), KPIs,
  copy accounts / NISS / ID_BILL, CSV export (one line per regularized bill).
- **Performance**: 3 steps - (1) per-period ID_BILL window holding ~98.5% of
  the period's bills (index-only, ~5s for 4 periods); (2) per period, the
  flagged ID_BILLs: PK range scan + the ~1.5% outside the window via the
  period index (~6s Oct 2026, ~17s Aug 2026); (3) detail for those ids in
  chunks of 1,000 (~1s). One combined statement timed out (>120s).
- Live 2026-10-02: 10-October 2026 = 14 bills, 8-August 2026 = 204.
- **Creation-date scope** (RJ: "I want to also see the cases for the latest
  7 days"): `date_from` / `date_to` on GCCOM_BILL.CREATE_DATE (max 92 days,
  any billing period; ticked periods = AND). The "📅 Last 7 days" button
  fills today-6 → today and scans. Uses the Case 3 ID_BILL probe window
  (CREATE_DATE is not indexed): ~1.5s. Live 2026-09-25 → 10-02 = 0 cases;
  the latest ones were created 20-23 Sep (14 days back = 19 cases).
- Overview: critical card `wrongbill_case4` (current period).

## Wrong Bill - Case 3: Sanitary 0 while water consumed (2026-10-01)

Tab **Case 3** in Wrong Bill (`app/core/wrong_bill_sanitary_zero.py`, route
`POST /api/wrong-bill/sanitary-zero/detect` with `id_billing_period` OR `date_from`/`date_to`;
empty body = current billing period). Also a Critical card on Overview (current period).

- Sanitary (190) bill whose billing service `ID_FARE NOT IN (10000000021 Sanitary Zero tariff,
  10000000022 Sanitary Charges Subsidy)` (live this leaves 10000000020 W-SAN01 Sanitary Charges),
  not a credit note, not Cancelled/Rebilled, with its `SANITARY` concept amount **0 or missing**
  (RJ confirmed: the 0 charge is what makes it wrong).
- Same account's Water (19) bill(s) with the same ID_BILLING_PERIOD + BILLING_DATE, same exclusions,
  with `CONCSMO003` Water consumption CONCEPT_AMOUNT sum **> 0** (CALCULATION_BASE is empty live).
- Filters: search, bill status, billing date, Sanitary concept (present 0 / missing). KPIs: concept
  missing vs present 0, already invoiced; tiles; status split. Copy account / NISS per row, Copy
  accounts (all shown), CSV. Date range max 92 days.
- Live 2026-10-01: period 10000000238 (10-October 2026) = 189 bills, ~8s.
- **Concept-level tariff (RJ round 3, bill 10683144082608010032):** that bill's billing service is
  fare 20 today but its SANITARY concept was billed on fare 22 (Subsidy). The SANITARY concept's
  `ID_FARE` must now also be outside 21/22. The billing-service fare stays as a pre-filter (a
  concept-only version read every sanitary bill and timed out at 120s). Period 236: 228 bills,
  ~18s, that bill gone. New columns FARE_SOURCE / BILLING_SERVICE_FARE; period selection is now
  checkboxes (✕ None to untick all).
- **Scope (RJ round 2):** several billing periods (multi-select, max 12) AND/OR a bill **creation
  date** range (GCCOM_BILL.CREATE_DATE, max 92 days); nothing picked = current period. CREATE_DATE
  has no index (plain filter >45s), so the query first finds the ID_BILL window with ~2,000
  primary-key probes (ID_BILL grows with creation time), then filters CREATE_DATE exactly inside it.
  The route runs `build_id_range_query()` first and passes ID_FROM/ID_TO into the main query as
  literals - with the window as an inline CTE the full query (with lookup joins) lost the seek and
  timed out at 120s live; with literals: ~5s range + ~5.5s main.
  Live: created 2026-09-24..30 = 328 bills over 7 billing periods. Route body:
  `{billing_periods: [...], date_from, date_to}`. New "Created" column.

## Bill Issuance Case 2: Cancelled services count as closed (2026-10-01)

Account 1100511482 was missing from Case 2: Rate (176) + Electricity (1) are Terminated (ESTSC00004)
but Water (19) + Sanitary (190) are **Anulado / Cancelled (ESTSC00005)**, and the "every service
Terminated" rule counted anything not ESTSC00004 as still active. `ACTIVE_COUNT` now ignores both
ESTSC00004 and ESTSC00005 (`CANCELLED_SERVICE_STATUS`). Impact (60-day window): 296 → 297 accounts,
only this one added; it lands in **Complete** (Rate bill 1075336569 Invoiced + Electricity bill
1075342996 Invoicing, both period 10000000237).

## Overview: every menu, counts loaded per card (2026-10-01)

RJ: "show also case 4 in the overview for bill validation, and all that we have created".
`/api/overview/stats` no longer runs detection queries; each card calls
`GET /api/overview/count/{key}` (see `_OVERVIEW_COUNTERS` in web/server.py), 4 at a time, and its
number appears as soon as it's ready (pulsing "…" while loading, "—" with the error as tooltip on
failure). Groups: Critical (Wrong Bill Case 1 + 2), DIFF DATES, Hierarchy Analysis, Bill Issuance
Validator (Case 1–4), Billing anomalies (Incorrect Billing Period, DOUBLE ITB needing rebilling,
Wrong Billed Consumption = "Open", no count), Hierarchy & readings (Wrong Stuck Primary + Sanitary
tab, Reading Validation = "Open"), TNB / Disconnection, Bulk Checker, History. Cards for menus a role
can't see are hidden. The gauge sums counts per group; the bar chart shows Bill Issuance Case 1–4.

## Wrong Bill - Case 2: % distribution primary with a metered secondary (2026-10-01)

Tab **Case 2** in the Wrong Bill menu (`app/core/wrong_bill_perc_dist.py`, route
`POST /api/wrong-bill/perc-dist/detect`).

- Primary: GCGT_RE_MEASUREMENT_POINT with ID_CALCULATION_MODULE = **1150** (Percentage of association
  between Primary and Secondary), STATUS not Inactive (3000STAMPO).
- Flagged when a secondary (ID_MAIN_MP = primary, STATUS not Inactive) has a **current device** in
  GCGT_RE_MEASURING_POINT_DEVICE (REMOVAL_DATE IS NULL). Serial from OUCW_ADMIN.GCGT_ME_DEVICE.
- One row per primary; ▸ expands every non-inactive secondary (metered ones highlighted).
  Σ % = primary PERC_DIST + secondaries' PERC_DIST.
- Filters: search (MP ids, NISS, account, device, serial), primary status, metered secondary type,
  Σ % = / ≠ 100, primary has device. KPIs: Σ % ≠ 100, primary has device, metered plain Secondary
  (TIPEQM0002); tiles for primaries / metered / active secondaries / Principal acoplado / accounts.
  CSV = one line per secondary with its primary's columns. Expand all / Collapse all.
- **Main coupled (TIPEQM0005) secondaries don't flag** (RJ: expected to have a meter); they still
  appear in the details, not highlighted. Types/statuses/calc module in English via GCTS_DICTIONARY
  (LOCALE 'EN'; stray ’ stripped from "Maincoupled").
- Live 2026-10-01: 2 primaries (1935, 181478), 10 metered Secondary points, all Connected.
  (Before the Main coupled exclusion it was 984 primaries / 1,202.)

## Wrong Bill menu - Case 1: Unusual high Sanitary + daily e-mail alert (2026-09-30)

Menu 🚨 **Wrong Bill** (menu id `wrongbill`) with one tab per case; each tab shows its count badge
(red when > 0, green when 0). All tabs are scanned on the first visit so every badge fills in.
To add a case: a `.da-subnav-btn[data-wb-sub=caseN]` with a `[data-wb-count=caseN]` badge, a
`.da-subpage[data-wb-sub=caseN]`, an entry in `WB_TABS` (app.js) and in `HX_REFRESH.wrongbill`.
Case 1 is also the first, red **Critical** card on Overview (pulses when the count is above 0).

- **Query** (`app/core/unusual_sanitary.py`, RJ's SQL): bills with `ID_BILLING_PERIOD > 10000000228`
  that have a `SANITARY` billing concept, are not Rebilled (ESTFAC0042) / Cancelled (ESTFAC0007), and
  `TOTAL_AMOUNT > 14158`. `BASE = TOTAL_AMOUNT / 0.155`. NISS comes from the Water (19) contracted service.
- **Water comparison** (RJ round 2): only kept when the sanitary bill's TOTAL_AMOUNT is **greater than
  the Water bill** found by the same `GCCOM_BILL.ID_PAYMENT_FORM`, same `ID_BILLING_PERIOD` and
  `BILLING_DATE`, on a Water (19) contracted service, not a credit note (TIPFAC0011), not
  Cancelled/Rebilled. Several Water bills are summed; no Water bill = excluded. Extra columns:
  WATER_ID_BILL, WATER_BILL_COUNT, WATER_TOTAL_AMOUNT, SANITARY_MINUS_WATER. Live 2026-09-30: 0 rows
  (the only 2 bills > 14,158, account 1040244947, are below their water bills), ~2.7s.
- **Page**: Scan, tiles, search / billing period / status filters + Clear, sortable table, CSV export,
  and a "Daily e-mail alert" panel (status, last attempts, **Check & send e-mail now**).
- **E-mail alert** (`web/alerts.py`): a background thread started with the server. From
  `send_hour` (default 7:00 local) it runs the query every `retry_minutes` (default 15) until that
  day's e-mail is **sent** successfully (once per day). No cases → nothing sent, it keeps checking that day.
  Errors (tunnel down, SMTP failure) are logged and retried. Every attempt is logged in the internal
  SQLite table `_scriptgen_alert_log`. The e-mail tells RJ to review and apply rebilling ASAP and
  attaches the cases as CSV. **Only runs while ScriptGen is running.**
- **Settings › Email alerts** (admin): SMTP host/port/TLS/username/password/from, recipients
  (default dev.rj.magdurulan@gmail.com; rjmagdurulan@indracompany.com), enabled, start hour, retry
  minutes, **Send test e-mail**. The password is Fernet-encrypted in `data/config.json`
  (or set env `SCRIPTGEN_SMTP_PASSWORD`). Gmail: smtp.gmail.com, 587, TLS, Google App password.
- **Routes**: `POST /api/unusual-sanitary/detect`, `GET /api/alerts/unusual-sanitary/status`,
  `POST /api/alerts/unusual-sanitary/send-now` (editor), `GET/POST /api/settings/email`,
  `POST /api/settings/email/test` (admin).

## Wrong Billed Consumption (2026-09-27)

RJ: cases where the billed consumption in READING_ITEMS_TO_BILL isn't
the READY_USAGE in GCGT_RE_READING ((VALUE - PREV_VALUE) x MULTIPLIER from
GCGT_ME_USAGE_TYPE_METER by id_device + usage type); cycle readings only,
readings from Feb 2023. Example given: reading 1046340065 - READY_USAGE
4452 (57236 -> 61688) but billed 7799 from PREV_VALUE 53889.

- **Query:** `app/core/wrong_billed_consumption.py`. Billed usage is
  summed per (ID_READING, ID_ITEM_TO_BILL) from
  `OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL` and compared to the reading's
  READY_USAGE (tolerance 0.001). Per item to bill, not per reading: water
  readings are billed on both the water and the sanitary item with the
  full usage, so a per-reading sum doubled them (272,455 false positives
  in one period vs 2,267 real mismatches per item).
- Extra columns: EXPECTED_READY_USAGE = (VALUE - PREV_VALUE) x MULTIPLIER
  (missing multiplier = 1) with an "Off formula" flag, the link row's own
  BILLED_PREV_VALUE / BILLED_VALUE (red when they differ from the
  reading's), DIFFERENCE = billed - ready.
- **One billing period per scan** (~24s each on the tunnel; all periods
  at once exceeds the 120s timeout). `GET
  /api/wrong-billed-consumption/billing-periods` (Jan 2023 -> next month,
  newest first) + `POST /api/wrong-billed-consumption/detect
  {id_billing_period}`.
- **Page:** menu id `wrongbilledconsumption`, hx design: period picker +
  Scan, gauges (over-billed, billed from a different start, reading off
  formula), tiles (net / over / under difference, readings, NISS), usage
  split, filters (search, usage type, read status, Over/Under), table
  capped at 2,000 rendered rows (CSV has all), CSV export, ⟳ Refresh.
- Live 2026-09-27, September 2026 (before the bill condition below):
  2,267 mismatches (1,306 over-billed, 460 billed from a different start,
  45 readings off formula). Largest were meter rollovers.
- **Bill condition (same day):** "check the GCCOM_BILL of ITEMS_TO_BILL,
  it should be in status invoiced or generated, not rebilled. the
  billing_type should not be credit note". Item to bill ->
  `GCCOM_ITEMS_TO_BILL.ID_BILL` -> `OUC_COMMON_ADMIN.GCCOM_BILL` with
  `BILLING_STATUS IN ('ESTFAC0005' Invoiced, 'ESTFAC0008' Generated)`
  and `BILLING_TYPE <> 'TIPFAC0011'` (Credit Note); items with no bill
  drop out. New columns: Bill, Bill Status, Billing Type (English via
  OUC_ADMIN.GCCOM_BILL_STATUS / GCCOM_BILLING_TYPE), ITB status. Live,
  September 2026: 2,267 -> 42 rows (all Invoiced; 35 In cycle, 7
  Substitutive Rebilling), ~22s, RJ's example still included.
- **Rendering:** the table now shows 100 rows per page with a pager
  (was up to 2,000 at once) and the search box waits 250ms after typing
  before re-filtering.
- **MP type (same day):** "add the filter and column for MP_TYPE, the
  filter will be a check box which is by default only NORMAL". Joins
  `r.ID_MEASURING_POINT` -> `OUC_COMMON_ADMIN.GCGT_RE_MEASUREMENT_POINT.MP_TYPE`
  -> `GCGT_RE_MP_TYPE` (English via GCTS_DICTIONARY): TIPEQM0001 Normal,
  0002 Secondary, 0003 Main, 0004 Control, 0005 Main coupled. The scan
  returns every type; the checkboxes (Normal only by default, plus "no MP
  type") filter on the page, so ticking another type needs no re-scan.
  Clear resets to Normal only; Refresh keeps the ticks; CSV carries
  ID_MEASURING_POINT / MP_TYPE / MP_TYPE_DESC. Counts in the summary line
  are for all MP types.
- **Billed read status + BILLED_CONSUMPTION (same day):** "read_status
  should only be billed" -> `r.READ_STATUS = '7000STSRED'` (Billed;
  7001STSRED "UAU - Billed" not included). New column BILLED_CONSUMPTION
  per bill (RJ's query): `SUM(CALCULATION_BASE)` from
  `OUC_ADMIN.GCCOM_BILLING_CONCEPT` + `_DETAIL` where
  `COD_CONCEPT IN ('CONCSMO003','CC210')`, via OUTER APPLY on the row's
  ID_BILL. Shown red when it differs from READY_USAGE. Example reading
  1046340065: bill 1073781052 -> 7799 (ready usage 4452).
- **Grouped rows (same day):** "group it by sector supply and
  reading_type and items_to_bill, for example 10005514-301, should only
  show 1 record where the usage should be sum". One row per (sector
  supply, reading type, usage type, item to bill); READY_USAGE and the
  billed usage are both summed and the mismatch test (> 0.001) runs on
  the sums (HAVING). Usage type is in the key so water sums on its own and
  electricity's active / reactive / power usages are never added together.
  10005514-301, August 2026: readings 1045145278 + 1045146343 on item
  1037750522 -> one row (17,382 ready vs 196,078 billed). New columns:
  Meters ("N summed" pill; hover = per-reading prev -> value = ready |
  billed prev -> value = billed), Readings (ID_READINGS list).
  Prev/Value/Multiplier/Billed Prev/Billed Value only show for
  single-meter rows. MP type becomes "Mixed" when the meters differ; the
  MP checkboxes keep a row when any of its meters' types is ticked.
- **Simplified definition (2026-09-28):** "to make it simpler, lets just
  compare base on the readings, and base on the calculation base remove
  the other unnecessary". Now one row per (sector supply, usage type,
  bill): SUM of the readings' own READY_USAGE vs the bill's
  SUM(CALCULATION_BASE) for CONCSMO003 + CC210; flagged when they differ
  by > 0.001 (DIFFERENCE = calculation base - ready usage). Only bills of
  the NISS's OWN contracted service (GCCOM_BILL.ID_CONTRACTED_SERVICE ->
  GCCOM_CONTRACTED_SERVICE.ID_SECTOR_SUPPLY = reading's) - 10005514-301
  had been linked to a bill of another supply's service (20711448), which
  produced a false 196,078. Bills with no consumption-concept line are
  left out. Removed: READINGS_ITEMSTOBILL usage / prev / value, the
  formula "expected" and "off formula" flag, bill status / billing type
  columns (still filtered: Invoiced/Generated, not Credit Note).
  Only Active Energy (TPCONS0001) and Water (TPCONS0006) readings are
  compared - Reactive (TPCONS0002) and Injected (TPCONS1010) were being
  flagged against the consumption base by the thousand. Live, August 2026
  (~57s): 1,023 active-energy + 12,800 water rows; 11,098 of the water
  rows are READY_USAGE 0 with a calculation base > 0 (looks like
  estimated/average billing on a zero reading), and some are fractional
  (1 vs 0.97).
  Columns in RJ's order: NISS, Read Status, Usage Type, Prev Value, Value,
  Reading Usage, Corrected Usage, Multiplier, Ready Usage, Contracted
  Service, Bill, Item To Bill, Calculation Base, Difference; then MP type,
  period, readings, date.

### Rework: bill-centric three-way comparison (2026-09-28) - CURRENT

RJ: "we start with GCCOM_BILL and GCCOM_CONCEPT_DETAIL, we sum the
calculation base for the concept given, then with the same ID_BILL, we
connect to ITEMS_TO_BILL, then reading_items_to_bill ... then we get the
id_reading, and sum it with the ready usage, so 3 source of ready usage we
are comparing ... we start always with the current billing period".
Replaces every reading-centric definition above.

- Per bill of the period (`GCCOM_BILL.ID_BILLING_PERIOD`; Invoiced/
  Generated, not Credit Note):
  1. CALCULATION_BASE = SUM(`GCCOM_BILLING_CONCEPT_DETAIL.CALCULATION_BASE`)
     for COD_CONCEPT CONCSMO003 / CC210;
  2. RIT_READY_USAGE = SUM(`GCCOM_READINGS_ITEMSTOBILL.READY_USAGE`) over
     the bill's items to bill (`GCCOM_ITEMS_TO_BILL.ID_BILL`);
  3. READING_READY_USAGE = SUM(`GCGT_RE_READING.READY_USAGE`) of the
     distinct readings behind those links.
  Sources 2 and 3 count only Active Energy (TPCONS0001) and Water
  (TPCONS0006) readings - otherwise electricity bills summed reactive /
  power readings too (one 50k-bill chunk: 464 rows, 442 of them that
  artefact; restricted: 31 rows, ~5s per chunk, ~3 min per period).
  Listed when any two differ by > 0.001; DIFF_CALC_VS_RIT,
  DIFF_CALC_VS_READING, DIFF_RIT_VS_READING columns.
- The period picker defaults to the CURRENT period (today inside
  INITIAL_DATE..END_DATE, `IS_CURRENT` from the periods query).
- **Chunked background scan** (`web/wbc_jobs.py`): September 2026 has
  1,693,261 bills and the calculation-base sum alone took ~115s as one
  query, so the period is split into chunks of 50,000 bills each - chunk
  starts = every 50,000th ID_BILL of the period (`build_bill_boundaries_query`,
  ~1.6s; fixed-width id ranges were lopsided: one 100,000-wide range held
  only 14 bills) - run on a background thread
  with one reused connection. `POST /api/wrong-billed-consumption/detect`
  returns a job id; `GET /api/wrong-billed-consumption/jobs/{id}` gives
  progress (rows when finished); `POST .../jobs/{id}/cancel`. Page shows a
  progress bar + Cancel. Rows capped at 50,000. In-memory: a server restart
  drops the job.
- Filters: search (NISS, bill, reading, item to bill), usage type, bill
  status, MP type checkboxes, Mismatch (Calc > ITB / Calc < ITB / ITB ≠
  Reading). CSV has all three sources and differences.

## ⟳ Refresh on every menu (2026-09-27)

RJ: "add a refresh in all menu, this will refresh the data using the same
filters". Front-end only (`hxInstallRefreshButtons` / `hxRefreshPage` in
app.js).

- A ⟳ Refresh button sits top-right of every page header (Overview keeps
  its own existing 🔄 Refresh).
- On click it snapshots the page's filter controls (inputs/selects with
  an id, plus hx segmented controls; table cells, modals, select-all
  boxes, Jira/program/audit-user fields are skipped), re-runs the page's
  own scan (`HX_REFRESH` map; for tabbed pages the ACTIVE tab's scan),
  waits until that scan's button is re-enabled and no `api()` call is in
  flight (`_apiInflight` counter), then restores any control the scan
  reset, firing its own input/change handlers so the page re-filters the
  same way a manual change would.
- Search-driven pages (Workspace query, Reading Validation supply, DIFF
  DATES single NISS, Bulk Checker) re-run the same search.
- Verified live: Hierarchy (Period billed + Primary-only + search kept, 58
  rows before/after) and DOUBLE ITB (billing period + Needs rebilling
  kept, 21 rows before/after).

## DOUBLE ITB (2026-09-27)

RJ: GCCOM_ITEMS_TO_BILL with 2+ records on the same ID_BILLING_SERVICE,
one Billed and one Anomalous, sharing INI_DATE and END_DATE; show NISS,
billing period and ITB details; link the anomalous one to the readings
and show its READY_USAGE; flag it for rebilling when that isn't zero.

- **Query:** `app/core/double_itb.py`. Anomalous `a` (STTOBILL00) joined
  to Billed twin `b` (STTOBILL07) on same ID_BILLING_SERVICE, INI_DATE,
  END_DATE. READY_USAGE is summed per anomalous item from
  `OUC_ADMIN.GCCOM_READINGS_ITEMSTOBILL` (plus reading count).
  `NEEDS_REBILLING = 1` when that sum <> 0. NISS / account / offered
  service via billing service -> contracted service.
- **Route:** `POST /api/double-itb/detect` (no parameters).
- **Page:** menu id `doubleitb`, built on the hx design: collapsed About,
  command bar, gauges (needs rebilling / zero usage / twin billed in
  another period), tiles (ready usage to rebill, items, NISS, accounts,
  periods), offered-service split, filter panel (search, billing period,
  service, Rebilling segmented control), CSV export.
- Live 2026-09-27: 141 anomalous items with a billed twin, 107 needing
  rebilling, ~2s.

## App-wide "hx" design (2026-09-27)

RJ: "i dont want it to be filters the gauge, i want it to be used in kpis
not as filters, apply the same design to all of my menus".

- Hierarchy gauges are now display-only KPIs (no click, no filtering).
- Shared toolkit in app.js: `hxGaugesHtml`, `hxTilesHtml`, `hxSplitHtml`,
  `hxRenderDashboard(containerId, {gauges, tiles, split})`,
  `hxGaugesAbove(kpiRowSelector, gauges)`, `hxCountBy`, `hxSum`.
- Gauge dashboards (recomputed from the visible/filtered rows) on: DIFF
  DATES Detect All, Reading Validation, TNB CYCLE/DISC, Wrong Stuck in
  Hierarchy (both tabs), Disconnection TNB, Incorrect Billing Period.
  Gauge strips above the existing KPI rows on Bill Issuance Case 1/2/3
  and Bulk Checker.
- Global restyle of shared components: every `.kpi-card` (tile look),
  every `*-filter-row` (filter panel), tables (rounded frame, hover).
- `hxCollapseInfo()` runs at boot: every page's `.warning-banner` becomes
  a collapsed "⚠ Notes" pill and every long static `p.hint-text` a
  collapsed "ⓘ How this works" pill. Text with an id (live status) is
  never touched.

## Wrong Stuck in Hierarchy ITB (2026-09-25)

RJ's "HIERARCHY BUT BILLED PRIMARY" query. First built one period per
scan, then changed the same day ("list all the items without providing
the billing period, so initial search should not have any param"): one
scan now covers every period, and each row is still checked against its
own period because the billed primary and the service-190 item are
joined on `ID_BILLING_PERIOD = itb.ID_BILLING_PERIOD` instead of a
hard-coded id.

- **What it finds:** secondary items to bill still held in hierarchy
  (`STTOBILL09`) whose measuring point's main MP (`ID_MAIN_MP`) belongs to
  a supply whose item in the same period is already billed
  (`STTOBILL07`). Contract status limited to Active / Pending termination
  / Suspended (`ESTSC00002/3/7`) on both sides, exactly as RJ wrote it.
  The account's offered-service-190 item for the same period is shown
  alongside (left join, may be empty).
- **Query:** `app/core/wrong_stuck_hierarchy.py`. Mechanical changes from
  RJ's text: the period is a parameter (used in all 3 places), duplicate
  output names aliased (`ID_ITEM_TO_BILL_190`, `STATUS_190`), and the
  `ID_MAIN_MP IN (subquery)` is a join to a `DISTINCT` CTE of the same
  subquery - same rows, written that way because the literal version
  ran past the 120s timeout on the first live try.
- **Route:** `POST /api/wrong-stuck-hierarchy/detect` - no parameters
  needed; optional `{id_billing_period}` narrows to one period.
- **Page:** menu id `wrongstuckhierarchy`. Scan (no inputs), then filter
  client-side by billing period (newest first, with row counts), search
  (account / NISS / ITB id), main MP, and service-190 ITB status
  (including "(none)"). Sortable columns, CSV export.
- **Update script (2026-09-27):** RJ's template, STTOBILL09 → STTOBILL01
  (`UPDATE_PROGRAM` default `WRONG_ITB_HIERARCHY_STATUS`, user `RMA`,
  `UPDATE_DATE = getdate()`, `WHERE ... AND STATUS = 'STTOBILL09'`). The
  id list is each checked row's stuck item plus its service-190 item when
  that item is also STTOBILL09, de-duplicated, 500 ids per UPDATE. Every
  row is checked after a scan. `POST /api/wrong-stuck-hierarchy/generate`
  (editor role) re-runs detection and only uses rows still stuck, so ids
  come from the DB, not the browser (same pattern as Incorrect Billing
  Period). Recorded in Script History.
- **Tabs (2026-09-27):** the page now has a sub-nav. "Billed Primary" is
  everything above; "Sanitary Stuck, Water Billed/Pending" is new.
- **Sanitary Stuck, Water Billed/Pending:** RJ - "find the ones where the
  sanitary service is in hierarchy status, but the water is already
  billed or pending for the same billing period and billing_date".
  Sanitary (offered service 190) item in STTOBILL09, linked through the
  same account (`ID_PAYMENT_FORM`) to a Water (19) item with the same
  `ID_BILLING_PERIOD` and same `BILLING_DATE` (date only) that is Billed
  (STTOBILL07) or Pending (STTOBILL01). Sanitary contract uses the same
  Active/Pending termination/Suspended filter as tab 1. Route `POST
  /api/wrong-stuck-hierarchy/sanitary/detect`; filters: billing period,
  search, water status; CSV export. Live 2026-09-27: 0 rows - all 10,345
  stuck sanitary items had a water item also in STTOBILL09.
- **Menu Access:** legacy saved configs (no `known_ids`) are now upgraded
  in place on first load, so pages added after this one appear without
  touching `MENU_IDS_ADDED_BEFORE_TRACKING` again.

## Disconnection TNB (2026-09-27)

RJ: "ideally, this disconnection should not be TNB ... find for me all the
reading where the Disconnection reading type is having Terminated not
bill status and the ready usage is not zero. Then add the contract
end_date from gccom_contracted_service linking with the id_sector_supply,
find the nearest ID_CONTRACTED service base on the reading date".

- **Query:** `app/core/disconnection_tnb.py`. GCGT_RE_READING with
  `READING_TYPE = 'TIPTL00010'` (Disconnection), `READ_STATUS =
  '8000STSRED'` (Terminated Not Billed) and `ISNULL(READY_USAGE, 0) <> 0`.
- **Nearest contracted service:** `OUTER APPLY` picks one
  `OUC_COMMON_ADMIN.GCCOM_CONTRACTED_SERVICE` row on the same
  `ID_SECTOR_SUPPLY` whose `END_DATE` is closest to the reading date
  (either direction). Open contracts (no END_DATE) rank after dated ones;
  ties go to the newest id. Shown: contracted service id, its status (in
  English), from date, end date, and `DAYS_FROM_END` (reading date minus
  end date; positive = reading after the contract ended, shown in red).
  No contract-status filter - the status is displayed instead.
- **Columns:** NISS, Billing Period (English), ID Reading, Prev. Date,
  Reading Date, Prev. Value, Value, Reading Usage, Corrected Usage, Ready
  Usage, Read Status, Estimated, then the contract columns.
- **Route:** `POST /api/disconnection-tnb/detect` (no parameters).
- **Page:** menu id `disconnectiontnb`. Scan, then filter client-side by
  billing period, NISS, contract status (incl. "(no contract)") and
  estimated. Sortable, CSV export.

## Security note on stored credentials

The connection password and the Gemini API key are encrypted at rest with `cryptography`'s
Fernet (`data/config.json` never contains plaintext). Being fully honest about what that
does and doesn't buy you: the decryption key lives in a plain file right next to the encrypted
data (`data/scriptgen.key`). Anyone who can read files on this machine can decrypt both. That's
reasonable for a **read-only** reporting account behind a locked-down tunnel, but it is not real
secrets management. If this ever needs to hold a higher-privilege credential, the right next step
is swapping this for Windows Credential Manager via the `keyring` package — the code is already
isolated to `app/utils/crypto.py` so that's a contained change, not a rewrite.

The Gemini API key gets the same at-rest treatment (Fernet, same caveats). **Where the *default*
values come from changed in the 2026-09-12 git-integration round**: both the tunnel connection's
password and the Gemini key used to be hardcoded directly in `app/config.py` — fine for a private
zip handoff, not fine once this repo lives in git (a secret in source is a secret in git history
forever, unlike `data/config.json`, which is gitignored and never tracked). They now come from the
environment instead: `SCRIPTGEN_DB_PASSWORD` / `SCRIPTGEN_AI_API_KEY`, read via `app/config.py`'s
`DEFAULT_DB_PASSWORD`/`DEFAULT_AI_API_KEY` constants. Set them as real environment variables, or
copy `.env.example` to `.env` (gitignored, never commit the real one) and fill it in — either
works, via the small dependency-free loader in `app/utils/dotenv_lite.py` (not python-dotenv, to
keep the project's "no extra deps" philosophy; a real env var always wins over a `.env` value if
both are set). Leave both unset and the app just starts with a blank connection/AI key — enter them
once through Settings afterward instead. Both only seed the *first-ever* `data/config.json`; the
auto-backfill in `load_config()` only fills in a key that's still blank, never clobbers one you've
already set yourself.

**Web login accounts get different, stronger treatment on purpose**: passwords in
`data/web_users.json` are hashed with `bcrypt` (a real one-way KDF), not Fernet-"encrypted" like
the DB password/AI key above — a login password only ever needs to be *verified*, never read back,
so it doesn't need to be recoverable the way a DB credential does. The session cookie is signed
(not encrypted) with a key in `data/web_session.key`, same "plain file next to what it protects"
trade-off as `scriptgen.key`. None of this substitutes for **transport security**: this app does
not terminate TLS itself, so anyone who can see the network traffic between a teammate's browser
and the server can see their login password and session cookie go by in plaintext unless you put
it behind HTTPS (reverse proxy) or a VPN first — see "Running the web version" above. This is a
materially different risk profile than the desktop app's one-person-one-machine model, since it's
now reachable by more than just you.

## Scope decisions worth knowing about

- **SQL Server only in v1** (you confirmed Oracle can wait). The connection layer
  (`app/db/mssql.py`) is the only file that's SQL-Server-specific — adding Oracle later means a
  parallel `app/db/oracle.py` using `python-oracledb` in "thin mode" (also driver-free, same
  reasoning as above) plus a provider switch in the Config dialog.
- **SQLite for internal storage** — zero setup, one file, portable with the app folder.
- **Gemini free tier for AI** — no cost, but does need internet access and is subject to Google's
  free-tier rate limits; the "no LLM, rule-based only" and "local model via Ollama" options are
  still on the table if the free API route turns out to be too limited in practice.
- **PyInstaller / Python**, not .NET — matches what you picked; the trade-off is a somewhat larger
  `.exe` and a build step that has to run on Windows (see above), in exchange for an easier-to-read
  codebase if you want to modify it yourself later.
- **Plain HTML/CSS/JS for the web frontend, no build step, no framework** — matches the rest of
  this project's "as few moving parts as possible" bias (see the pure-Python-driver reasoning
  above). No `npm install`, no bundler, no node_modules; `web/static/app.js` is a single file you
  can read top to bottom. The trade-off is more by-hand DOM code than React/Vue would need for a
  bigger UI later (Dashboard's charts, especially) — worth revisiting if/when this grows enough
  that hand-rolled DOM updates start feeling like the wrong tool.
- **One shared server-side DB connection for the web UI, not per-teammate credentials** — every
  logged-in user runs queries as the same configured account (same read-only tunnel model as the
  desktop app always used). A web login only gates access to the tool; it intentionally does not
  let each teammate bring their own DB credentials. Revisit this if teammates ever need different
  levels of DB access from each other.
- **Phase 2 (not started)**: porting Dashboard, AI Assist, the Tools tab, and a browser-based
  Config UI to the web stack — tracked as its own follow-up rather than attempted in the same pass
  as Phase 1, so Phase 1 could actually ship and be tested rather than staying unfinished
  indefinitely. The Tkinter desktop app keeps all of those working in the meantime.

## Running the tests yourself

166 unit/integration tests cover the diff engine, script/rollback generator (incl. audit-column
stamping and the WHERE-clause original-value guard), the query-formatting helper, snapshot diff,
schema validation, Dashboard stats/histogram/correlation logic, the recent/saved queries +
multi-connection config logic, the AI-assist module's offline code paths, the script-history audit
trail (`test_script_history.py`), and (`test_web_api.py`, now 58 tests) the FastAPI backend's full
route surface — auth/session-gating, query/diff/script/history, and every Phase 2 route (Settings'
connections CRUD + test + activate, AI config get/set/test, saved queries, schema validation,
snapshot export/list/diff, all five AI Assist routes, and the four Dashboard routes) — via
FastAPI's TestClient, no database or network required:

```
pip install -r requirements.txt
pytest tests/ --ignore=tests/smoke_launch.py -v
```

All 166 currently pass. The web UI's full login → run query → edit cells → generate script → view
history → manage connections/AI settings → Tools (saved queries, schema validation, snapshot
export/diff) → AI Assist → Dashboard (stats, histogram, correlation, trend) → theme-toggle flow has
also been exercised end-to-end in a real headless browser (Playwright) against a running `uvicorn`
instance with `app.db.mssql` and `app.core.ai_assist` monkeypatched to avoid any real network call,
confirming every Phase 2 page renders and works through actual HTTP + DOM interaction (and is
console-error-free), not just at the Python-function level — not part of the automated suite above
(no live-browser step is wired into CI yet), but worth knowing it's been checked this way, not just
unit-tested.

There's also `tests/smoke_launch.py`, a headless GUI construction check for the **Tkinter desktop
app specifically** (`main.py`) that builds the main window and Dashboard against a fake query
result and exercises essentially every feature that app has: the key-column picker, resizable
sidebar sash, grid highlighting, SQL syntax highlighting, the Format button, Cancel Query, the
mandatory Jira field, CSV/Excel/internal-DB export, the Dashboard (KPI cards, stats filter/export,
Trend History, Correlation, PDF export), every Tools-tab section including Script History, and the
AI Assist NL-WHERE builder + Script page's AI Review button (needs a display or a tool like Xvfb on
Linux; on Windows you can just run `python main.py` directly instead):

```
xvfb-run -a python tests/smoke_launch.py   # Linux/CI
python tests/smoke_launch.py               # Windows (real display)
```

### Reprocess EFTS (RJ 2026-11-23) - admin only

RJ: "create a new temp menu, reprocess efts, here we need to execute in an ssh. and the ssh is the tunnel itself
... then can be 1 or many id_efts i need to see the result also". New menu **Reprocess EFTS** (Quick fixes,
`web/static/efts.js`, `app/core/efts_reprocess.py`, routes `/api/efts/find | send | route-check`).

- **Find**: one or many `ID_EFTS_INPUT` -> RJ's query (EWA_GCCB_EFTS_INPUT, message -> base64) builds each payload
  and shows the curl exactly in his format. receiver / sender / messageType / priority default to
  EWABBHBMXXXX / BMAGBHBMAEFT / 996 / N and are editable.
- Query fixes (same rows otherwise): `VARBINARY(1000)` -> `VARBINARY(MAX)` and `varchar(1000)` -> `varchar(max)`.
  Base64 is 4/3 the size, so anything over ~750 bytes was cut. Live 2026-11-23: id 18988289 = 115 bytes / 156
  base64 chars in both versions (identical); but 3,392 of 568,180 messages with id > 18,900,000 are over 750 bytes
  (max 134,272) and would have been re-sent truncated by the original query. MESSAGE is varchar(max).
- **Reprocess (n)**: ticked rows only, after a confirm. The server re-reads them live and POSTs each one ONCE to
  `http://localhost:7005/ewaouc-ss-server/services/efts/messageReceived` on the SSH server (RJ: the curl works
  from the MobaXterm SSH session), through the Settings > SSH tunnel login: the built-in tunnel's connection when
  it is up, otherwise a short separate login. Sent as plain HTTP over an SSH port-forward channel
  (`ssh_tunnel.http_post`); only if the SSH server refuses that channel, RJ's curl is run on the server
  (`ssh_tunnel.exec_curl`). A send is never retried. Per row: HTTP status, response, ms, route. Export CSV.
  Every click is saved in History (kind `efts_reprocess`: results + the curl of each message).
- **Test route**: opens and closes a channel to localhost:7005 through SSH - sends nothing.
- Admin only: `menu_access.ADMIN_ONLY_MENUS` strips it from Editor / Viewer on load and save; all routes use
  `require_admin`.
- SSH password: entered by RJ in Settings > SSH tunnel; stored Fernet-encrypted in data/config.json (whole file
  encrypted, key protected by Windows DPAPI). Not baked into the .exe on purpose (see the round notes).

### Bill Issuance Case 1 - tab / Overview card stays on an old number (RJ 2026-11-24)

RJ: "for bill issuance validator, the top cards are not updated, no more to detect but cards are still showing
number, case 1". Two causes, both fixed:
- The tab cards (and Overview cards) show `overviewLive[key]`, which was only refreshed when the Overview page
  loaded; scanning on the page never updated it. `api()` in app.js now calls `sgSyncOverviewCount()`: after a
  scan whose Overview counter runs the same detect with the same (default) parameters, the fresh number goes
  into `overviewLive` and the cards redraw. Wired for Case 1 (`/api/bill-issuance/detect`, rows), Case 4 and
  Case 5 (`account_count`). Case 2 / 3 are left out on purpose: their page scans take a days-back / filter
  setting, so their number can differ from the Overview's default one. Live-checked: card forced to 37,
  Scan Case 1 -> 0 rows -> card 0.
- `_ov_biss1` (Overview counter) ran its own copy of the two queries without the page's 11-periods-ahead window
  and one-row-per-account rule. It now calls `bill_issuance_detect()` and returns the page's row count
  (standing rule: Overview card = the page's own number).

### Sanitary Status dashboard - Case 1 "Disconnected, still charged" (RJ 2026-11-24)

RJ: "create a new menu for new dashboard, sanitary status, first case is to find all sanitary where the premise is
disconnected but the tariff is sanitary billing not subsidized or zero tarif". New Monitor menu **Sanitary Status**
(`app/core/sanitary_status.py`, `web/static/sanitarystatus.js`, `/api/sanitary-status/disc-charged/detect`), tab 1:
- Premise disconnected = its LATEST row in `EWA_GCGT_NS_SANITARY_PREMISE` (FROM_DATE, then ID_SAN_PREMISE) is
  `Disconnected`. Live, Disconnected rows are one-day events (TO_DATE set) - only Connected rows stay open - so
  "TO_DATE IS NULL" would find none. 882 premises today.
- GCCOM_SUPPLY.ID_PREMISE -> GCCOM_SECTOR_SUPPLY -> Sanitary (190) contracted service not Pending / Terminated /
  Cancelled -> billing service ID_FARE not 10000000021 (W-SAN02 Zero) / 10000000022 (W-SAN03 Subsidy) = W-SAN01.
- Extra columns: sanitary bills since the disconnection date (not cancelled / rebilled / credit note), their total.
- Live 2026-11-24: 36 services, 7 premises, all disconnected 2026-01-01, 376 bills / 4,214.910 since; 1.5 s.
  Checked: premise 122657's billing service went W-SAN02 -> W-SAN01 on 2026-01-01 (BILLING_SERVICE_HIST), the
  day of the disconnection, and is billed monthly since. Same premises: 208 services correctly on W-SAN02, 9 on
  W-SAN03 subsidy (left out).
- Overview card `sanitarystatus_disccharged` = the page's own detect (also in the daily digest); scan on the page
  updates the card (`SG_SCAN_COUNTERS`). Auto-scans on open.

### Hierarchy Analysis - tab 2 "Distribution on Main coupled" (RJ 2026-12-01)

Distribution readings (TIPTL00017) created while the MP was Main coupled (TIPEQM0005) under a main on calculation module
**1130** "Hierarchy - Difference billed to the main supply" (RJ: the main should only have that module). Type / main / module
are read as of the reading's CREATE_DATE from GCGT_RE_MEASUREMENT_POINT_HIST (row = state before MODIF_DATE). Groups: case
(main 1130), main on another module, reading-date only. `app/core/coupled_distribution.py`,
`POST /api/hierarchy-analysis/coupled-distribution/detect`, `web/static/hiercoupled.js`, Overview card `hierarchy_coupleddist`.
Read-only, ~40 s full scan. Log: logs/2026-12-01_hierarchy-coupled-distribution-tab.md.

### TNB Dashboard - Case 1 "Billed, debt not transferred" (RJ 2026-11-25)

RJ: "create a new menu for TNB Dashboard, 1st tab is TNB billed but transferred transaction is not done. for EXAMPLE
... RCALL260814218 ... the RCCS is resolved and the account is billed of the rccs, bill number 11029015172609040001
irregularities, fraud cycle". New Monitor menu **TNB Dashboard** (`app/core/tnb_dashboard.py`,
`web/static/tnbdashboard.js`, `/api/tnb-dashboard/not-transferred/detect`), tab 1.
- TNB workflow (graph 10000000781, read live): RCCS 5164COMTYP -> Fraud WO -> Fraud Billing (TIPFAC0013 "Fraud Off
  Cycle" bill on the source/terminated account) -> Destination Account Search (GCCC_COMPLAINT_ATT 'TNBDESTACC' =
  destination REFERENCE) -> Validate Owner -> STEP122094 Debt Transfer (ACTI700308) -> Solved COMPLST054.
- A done transfer (RCALL261035493, 33.02): wfLaunchAction credits the source TNB bill with a TIMOPA0006 "Credit
  Allocation" online collection and creates the same amount as a TIPFAC0004 / TFGEN10027 Off-cycle bill on the
  destination.
- Case: Solved + destination + TNB bill amount > 0 (not cancelled / rebilled) + NO active Credit Allocation
  collection on it. Live 2026-11-25: 72 bills / 67 RCCS / 3,965.90 - all with the Debt Transfer action "Solved".
  23 still pending on the source (1,445.87), 49 paid by the customer on the source (EFT / wire, 2,520.03 - RJ's
  example: 0.45 paid by EFT 2026-09-26, nothing on destination 879834). Normal: 910 transferred. 59 zero-amount TNB
  bills left out.
- KPI "Destination billed, source not credited" (8, 79.66): the destination has the transfer's TFGEN10027 bill
  but the source bill was never credited - charged twice (RCALL251106477: destination bill 1077073448 1.54 paid,
  source 1074620757 1.54 still pending).
- Overview card `tnbdashboard_nottransferred` = page's own detect (also in the daily digest); auto-scan on open.
- RJ (later): "this is the example of debt transfer 10543488322611030004 bill number, please verify if your
  condition is correct". Verified: that bill is the transfer's credit on the source (TFGEN10027 -44.95, account
  216421) applied as TIMOPA0006 Credit Allocation on TNB bill 10543488322611040004; +44.95 went to destination
  1087412712 - so the Credit Allocation check is right. Two fixes: (1) its RCCS is 5163COMTYP (Water TNB) - both
  5163 and 5164 are in scope now; (2) 216421 has 4 TNB RCCS in a row - a bill now belongs to the LATEST TNB RCCS
  (any status) opened before it, listed only if that RCCS is Solved with a destination (216421's 4 RCCS -> their
  own 4 bills, all transferred). Live after: 123 bills / 107 RCCS / 6,994.37 (66 Electricity, 57 Water); 47
  pending on source (3,154.56), 76 paid on source, 19 half done (402.22); 2,127 transferred normally. 1.7 s.

#### TNB Dashboard tab 2 - "TNB on cancelled contract" (RJ 2026-11-25)

RJ: "create 2nd tab, TNB on Cancelled contract, so you check the RCCS id payment form and id offered service, here
you will show if there is an RCCS TNB where its linked to a cancelled contract. show the status of the TNB".
`/api/tnb-dashboard/cancelled-contract/detect`, `tnb_dashboard.build_cancelled_contract_query()`.
- Link: GCCC_COMPLAINT.ID_ACCOUNT = contracted service ID_PAYMENT_FORM + the TNB type's offered service (the complaint
  has no offered-service column: 5164COMTYP Electricity -> 1, 5163COMTYP Water -> 19). Every TNB RCCS (any status)
  with at least one Cancelled (ESTSC00005) contract there is listed.
- TNB status = COD_STATUS_COMPLAINT, which for TNB is the workflow step (COMPLST155 Billing of TNB Usage, 142
  Assignation, 157 Validate Owner Account, 158 Debt Transfer, 054 Solved, 001 Canceled, 061 Rejected, 002 In
  Resolution) - status filter on the page.
- Live 2026-11-25: 202 RCCS (1.7 s). Headline 87 = every contract on that service is Cancelled (70 stuck at Billing
  of TNB Usage; 5 Solved and billed on the cancelled contract). 115 also have an Active / Terminated contract - there
  the TNB bill went to the other contract (e.g. RCALL261006912 -> terminated 20009751). Some cancelled-contract TNBs
  carry suspicious usages (29,874 KWH, 99,992 m3) - the TNB usage from MOTIVE is shown per row.
- Overview card `tnbdashboard_cancelled` = the 87 headline; tab auto-scans when opened.

#### TNB Dashboard redesign - Summary + every TNB menu as a case (RJ 2026-11-25)

RJ: "add all tnb related menu as a case in TNB dashboard menu, make it look more better and advance, add a main
summary page first on the top. make better KPIS and show the data more clean and straight to the point without
loosing the information, and make it elegant and professional looking" + "once added, remove the old menus for tnb".
- Tabs: **Summary** | Case 1 Debt not transferred | Case 2 Cancelled contract | Case 3 Cycle vs Disconnection |
  Case 4 TNB disconnections. Cases 3 / 4 are the former **TNB CYCLE/DISC Analysis** and **Disconnection TNB** menus,
  moved in with their markup / ids / app.js logic (tcd*, dtnb*) unchanged; their nav items and pages are removed
  (index.html, navx.js maps, menu_access MENU_IDS). Their Overview cards (same keys, same counters, digest
  included) now open TNB Dashboard on case 3 / 4.
- Summary (tnbdashboard.js): one **Scan all** runs the 4 cases' own scans in parallel (live: 6.9 s) and every tab
  renders from that result - opening a case tab does not rescan; header Refresh = Scan all on Summary, that case's
  scan on a case tab. Auto-runs the first time the page is shown (MutationObserver on the page).
  - Headline KPIs: Money not transferred, Customers charged twice, TNB stuck on cancelled contract, TNB readings to
    review - each opens its case (charged twice opens case 1 filtered).
  - One card per case: count, 3 key figures, a split bar, Open case. No usage totals on the summary (meter-rollover
    readings make them meaningless - 123 M / 5.4 B); they stay on the case tabs.
  - "Act on first": top 10 - charged twice (by amount), still pending on the old account, open RCCS on a cancelled
    contract (by TNB usage); the RCCS link opens the case filtered to it.
  - Electricity vs Water for cases 1 / 2.
- Styling: `.tnbx-*` in navx.css, theme variables only (light / dark).
- Live 2026-11-25 11:04: case 1 125 bills / 7,000.90 (19 charged twice, 402.22), case 2 87 cancelled-only (73 open),
  case 3 2,532 pairs, case 4 5,312 readings (4,537 read after contract end).

#### TNB Dashboard - Case 1 rework + new Case 2 "Transferred to wrong account" (RJ 2026-11-26)

RJ: drop source = destination rows; "half done" cases look transferred (RCALL260121978); add a "Proposed by system"
column; new tab for TNB billed and transferred but not to the selected destination (TNBDESTACC in RCCS ATT).
- How a Debt Transfer moves money: TFGEN10027 **pairs** - negative on the source, the same positive amount on the
  receiving account at the next ID_BILLs (+1..+50, opposite amount, other ID_PAYMENT_FORM). The TNB bill itself is
  usually settled by a Credit Allocation (TIMOPA0006) collection.
- Queries are a staged temp-table batch (`_stage_sql`: #tc, #tb, #dt, #ca, #px) - ~10-15 s instead of 54-120 s.
- Case 1 now excludes: same account, bill credit-allocated, RCCS-level transfer pair within 10 min of the Debt
  Transfer action, destination got the same amount. Half-done KPI / pill removed (those are transferred).
  New **Proposed by system** column after Destination - placeholder (`proposed_dest` in `shape_rows`) until RJ
  sends the query.
- New **Case 2** (`build_wrong_destination_query`, `/api/tnb-dashboard/wrong-destination/detect`, tnb5): Credit
  Allocation collections on the TNB bill whose transfer pair went to an account other than the selected destination.
  Shows where it actually went, whether that is another RCCS's destination, and whether the transfer happened
  before or after the destination was selected. Overview card `tnbdashboard_wrongdest`.
- Tabs renumbered: Summary | 1 Debt not transferred | 2 Transferred to wrong account | 3 Cancelled contract |
  4 Cycle vs Disconnection | 5 TNB disconnections. Summary hero "Customers charged twice" replaced by
  "Transferred to the wrong account".
- Live 2026-11-26: case 1 38 bills / 35 RCCS / 3,538.35 (5 pending on source, 33 paid on source); case 2 10 bills /
  9 RCCS / 1,217.89 (2 after selection, 6 to another RCCS's destination, 4 to an unselected account).

### Rebilling Monitor tab 3 - "Rebilling complete with offline task error" (RJ 2026-11-26)

RJ: "create a new tab in rebilling monitor menu, rebilling complete with offline task error. there will be 2 main
case, 1 the RCCS, 2 the Service request. Reverse this correction scripts to find all the cases, add the correction
script to correct them" (+ his RCCS fix EWAOUCEAM-13011 and SR fix EWAOUCEAM-15330).
- The massive rebilling of an RCCS / SR is closed by the workflow action **End Massive Rebilling Activity**
  (RCCS ACTI600007 / MODULE0010, SR ACTI600008 / MODULE0011). When the offline task fails the action stays
  **ACTSTA0001** in GCGT_WF_CACTIVITY although the rebilling is **Rebilled (ESTREF0004)**. Example RCALL260613631:
  rebilled 2026-06-24, action pending until the manual fix of 2026-11-10.
- GCOFF_TASK has no reference to the activity, so the case is found by state (`app/core/rebilling_offline_error.py`).
  Rebilling link: RCCS `ID_RECLAMATION = ID_COMPLAINT`; SR `SELECTED_ACCOUNT = SR.ID_ACCOUNT`, created between the
  SR creation and the action + 10 min (or ID_RECLAMATION when filled).
- States: Rebilled - action pending (fixable) / rebilling still open / latest rejected / no rebilling found.
- `/api/rebilling-monitor/offline-error/detect` + `/generate` (re-scans live, only fixable selected cases). Script =
  RJ's two blocks per case type with the codes + an `ID_ACTIVITY IN (...)` guard; rollback restores ACTSTA0001 and the
  original UPDATE_* per activity, guarded on ACTSTA0002 + the program. History kind `rebilling_offline_task_error`.
- UI: `web/static/rbmoffline.js` (sgStd KPIs, case filter, checkboxes only on fixable rows, Export CSV, script +
  rollback). Overview card `rebillingmonitor_offlineerr` = fixable count.
- Live 2026-11-26: 100 pending actions; **44 fixable (12 RCCS, 32 SR)**, 50 rebilling still open, 6 RCCS with no
  rebilling activity. Scan ~5 s.

### Rebilling Monitor tab 4 - "Anomaly in bill date (LACKS DATA)" (RJ 2026-11-26)

RJ: "find all bills in status disputed, and is having an anomalous reb_dn_information. get the reading item to bill
from the item to bill using the id_bill, then get the re_reading ... column for the last billing date, billing date
and reading_prev_date and reading date, add a filter for those with 1 only reading and filter for more than 1, in the
update script, we will update the disputed bill with the reading prev_date value of re reading to its
last_billing_date, make it look nice".
- Scope: GCCOM_BILL **ESTFAC0010 Disputed** + GCCOM_REB_ACTIVITY_INFORMATION **EREALB0008** whose latest
  GCCOM_REB_STATUS_HISTORY anomalous comment is **NOSUFDATFO - Lacks Data**. Readings: GCCOM_ITEMS_TO_BILL (ID_BILL)
  -> GCCOM_READINGS_ITEMSTOBILL -> GCGT_RE_READING (distinct readings per bill).
- Proposed LAST_BILLING_DATE = READING_PREV_DATE (earliest one when the bill has more than one reading). Typical
  case: the bill's LAST_BILLING_DATE is 1 day after the reading's previous date.
- `app/core/rebilling_lacks_data.py`, `/api/rebilling-monitor/lacks-data/detect` + `/generate` (re-scans live).
  Script: one UPDATE per bill guarded on ESTFAC0010 + the old LAST_BILLING_DATE, stamps UPDATE_*; rollback restores
  the old date and UPDATE_* where the bill still has the new date + program. History kind `rebilling_lacks_data_bill_date`.
- UI `web/static/rbmlacksdata.js` + `.rld-*` in navx.css: hero banner with the table chain, KPIs (need change /
  more than 1 day off / already matches / no reading), segmented filter All | 1 reading only | More than 1 reading,
  "only bills that need a change", reading chips (prev date -> reading date, the proposed source highlighted),
  old -> new date with the day difference, CSV one line per reading. Overview card `rebillingmonitor_lacksdata`.
- Live 2026-11-26: **102 bills** (80 accounts), 64 with 1 reading, 37 with more than 1, 1 without; 96 need the change
  (6 more than 1 day off), 5 already match. Scan ~2 s.
- RJ 2026-11-26 (2): "show also related RCCS rebilling, status, and rebilling activity and status, yes for multi, use
  the earliest". New columns **Rebilling activity** (id, status + type in English, created) and **Related RCCS**
  (ID_RECLAMATION = ID_COMPLAINT -> COD_REF_COMPLAINT, GCCC_COMPLAINT_STATUS in English, opened); filters "RCCS
  status" and "rebilling status" with counts; both in the CSV. Multi-reading rule confirmed: earliest READING_PREV_DATE.
  Live 12:33: 100 bills - RCCS Resolved (Applicable) 75, In Resolution (Rebilling) 10, no RCCS 15; rebilling In process
  84, Pending 16.

#### Lacks Data tab - same-day bills only (RJ 2026-11-26 12:44)

RJ: "the rebilling with anomaly lacks data, focus on the billing date and last billing date are the same. remove the
rest, show it better". The detect query now keeps only bills with `CAST(LAST_BILLING_DATE AS date) = CAST(BILLING_DATE AS
date)` (a zero-day period) - live 14 of 100 (13 with 1 reading, 1 with 2; 9 where the reading starts 1 day before, 5
earlier). Layout: Bill | Now (the one date + "0-day period") | Reading (prev -> reading date) | After the fix (timeline
new LAST_BILLING_DATE -> BILLING_DATE, "n-day period", old date struck) | Rebilling + RCCS with status pills. KPIs: same-day
bills, reading starts 1 day before (safe), starts earlier (check), more than 1 reading, ticked. The "only bills that need a
change" toggle is gone (every row needs it). `period_days_after` added in `shape_rows`. Fix script unchanged.
- RJ 2026-11-26 16:01 "include disputed in the checks" (RCALL260804309 was missed: its line is still EREALB0001 Disputed,
  never processed): lines **Disputed (EREALB0001)** are included next to Anomalous Lacks Data; `LINE_STATUS` returned,
  KPIs "Line Anomalous · Lacks Data" / "Line Disputed · not run yet", "Line" pill per row. Live 16:05: 17 bills (16
  Disputed lines + 1 Anomalous) after RJ's 15:20 fix of the earlier ones.

### Uniform design + speed (RJ 2026-11-27)

RJ: "make our dashboard and all menus having uniform design, i like the one in bills statistics, also the scripts make
it standard. and optimize all" (-> shared theme first; scripts = faster queries; optimize = page load & app speed).
- `web/static/sg-theme.css` (loaded last) + navx.js `decorateHeaders`: every page header is the Billing Statistics
  hero (gradient, group eyebrow, title, purpose, white Refresh), cards / KPI tiles / panels / tables / buttons in the same
  style - including rbo-*, hx-*, tnbx-*, overview and settings widgets. CSS only; Billing Statistics unchanged.
- Overview counters cached 10 min per card (`_OVERVIEW_TTL_S`, `?fresh=1` on Refresh, one scan in flight per card);
  Fix Billing card reads its saved result (was 31 s on every open); static files `no-cache` + ETag (304) instead of
  no-store; GZip >= 1 KB; counter requests quiet.
- TNB staging transfer pairs via #pos (positive TFGEN10027 once, matched in tempdb): 9.4 s -> 0.65 s; TNB Case 1
  detect 9.6 s -> 2.1 s, identical rows. Log: logs/2026-11-27_uniform-design-and-speed.md.

### Today's pages - info collapsed, Search screen, new KPI strip (RJ 2026-11-26)

RJ: "for all the recent changes you did today, why the info is show, remeber we wanted it to be minimised as default,
also why no search scrreen, also the cards looks bad, you can do better". Applies to TNB Dashboard case 1 / 2 and
Rebilling Monitor tabs 3 / 4 (rules now in docs/UI_STANDARD.md).
- Info: the Lacks Data hero panel became a standard banner (collapsed "ⓘ How this works"); the "What this script does"
  lists of tabs 3 / 4 are collapsed too.
- Search screen: `.sg-find` block (Search | Detect all) on the 4 tabs, `sgStd.find`. Endpoints take `{ inputs }`
  (`FindRequest`, `app/core/search_inputs.py`, max 500 values) and filter in SQL:
  TNB case 1 / 2 - RCCS code, account (source or destination) or bill number -> keeps the whole account(s) in #tc;
  tab 3 - RCCS / SR code, account reference or id; tab 4 - ID_BILL, bill number, account, RCCS code, rebilling activity.
  TNB Summary says when a case shows a search (Scan all reloads everything). Tab 3 now shows the account reference.
- KPI strip redesign (`sgStd.kpis` + navx.css): one joined card, equal-height cells, dot + label, big number, tone bar.
- RJ 13:07 "filter to search by account rccs rebilling number, the usual you add for the results": the results filter on
  the 4 tabs is now the usual "paste many" box (`sgStd.terms / matches / bindFilter`, textarea `.sg-filter`, "n values"
  counter): values split on spaces / commas / new lines, a row stays when ANY value matches. Fields - Lacks Data: account,
  RCCS, rebilling number, bill, reading, MP; tab 3: account, RCCS / SR, rebilling number, activity; TNB 1 / 2: source /
  destination account, actual account, RCCS, bill. Live: 3 values -> 3 of 14 (Lacks Data), 3 of 97 (tab 3).
- Live SQL check: tab 4 search (bill 7174654 + RCALL240612691) -> 2 bills; tab 3 (RCALL250309218 + SR0020651442) -> 2;
  TNB (RCALL251106980) -> #tc 2,467 -> 4 RCCS of that account.

### FIX BILLING CAMPAIGN 2026: new tab "Cancellation" (2026-11-29)

RJ: "create a new tab, cancellation: here i will input several hundreds of accounts. then we need to cancel by script
the fix billing for them ... EWA_GCCOM_FIXED_BILLING, ind_active = 0, withdrwal = today, to_ID_BILLING_PERIOD = SAME AS
FROM ID_BILLING_PERIOD. THEN ... EWA_GCCOM_SUBSIDY_WALLET CHANGE THE wallet behaviour cod_behaviour to RCCSCRDU03".

- Files: `app/core/fix_billing_campaign.py` (`clean_cancel_accounts`, `build_cancel_fb_query`,
  `build_cancel_wallet_query`, `build_cancel_script`), routes `POST /api/fix-billing-campaign/cancel/scan` (live, no
  cache, 1000 accounts per query) and `/cancel/generate` (editor, re-scans the ticked accounts), history kind
  `fix_billing_cancellation`, `web/static/fbc_cancel.js`, subnav button `data-fbc-sub="cancel"`.
- Script: fixed billing `IND_ACTIVE = 0, WITHDRAWAL_DATE = CAST(GETDATE() AS date), TO_ID_BILLING_PERIOD =
  FROM_ID_BILLING_PERIOD WHERE IND_ACTIVE = 1 AND ID_FIXED_BILLING IN (...)`; wallet `COD_BEHAVIOUR = 'RCCSCRDU03'`
  where not already. Plain statements, explicit ids. Audit columns stamped only when the scan returned them. Rollback =
  scanned values.
- Built while the DB tunnel was down: compile / node check / builder run on sample rows only - live check pending.
- Python change - restart needed, then Ctrl+F5.

### Settings → Updates: who can update, Update now / Roll back, auto-update (2026-12-04)

RJ: "i want in the settings where only admin can do it or specific users i set to auto deploy new changes and update"
(the server / Docker part is parked - see `claude/deployment-plan-shared-server.md` in the project).

- `web/app_updates.py`: `data/update_access.json` (`users` allowed to update + `auto` = off / interval N h / nightly
  HH:MM), `can_update` (admin or ticked user), `apply_update` (GitHub release zipball, zip-slip check, backup of the
  current code to `data/update_backups/<version>` (keep 3), mirror over the app folder - never `data`, `exports`,
  `runtime`, `.git`, `.venv`, `logs`, `ScriptGen.bat`; a copy error puts the backup back), `rollback`, restart =
  process exits with **75** after the response, `data/update_log.json`, auto-update thread (every minute, skips while a
  batch job is queued / running). Only when started by `ScriptGen.bat` (`SCRIPTGEN_LAUNCHER=1`) and not a git folder.
- Routes: `GET /api/updates/status`, `POST /api/updates/apply` and `/rollback` (admin or allowed user, else 403),
  `POST /api/updates/settings` (admin).
- Launcher: loops while `run_web.py` exits with 75 - re-checks packages, restarts with `SCRIPTGEN_NO_BROWSER=1`
  (`run_web.py` then skips opening a new tab).
- UI: Settings → **Updates** (`web/static/updates.js`), visible to every user (versions, what's new, log); buttons for
  allowed users; the user checklist + auto-update for admins. After Update / Roll back the page polls
  `/api/server-info` until the pid changes and reloads. The blue "new version" bar has **Open Updates**.
- Checked in a sandbox copy: version compare, access file sanitising, backup / mirror (data and runtime kept, removed
  files deleted), rollback, log, zip-slip refused. Not yet run on Windows end-to-end (needs a published release and a
  ScriptGen.bat install).
- Python change - restart needed, then Ctrl+F5.

### Dunning - new menu (Monitor): 7-day graph, KPIs, details (RJ 2026-12-06)

RJ: "create a new menu for Dunning, create a dashboard, a graph KPI for the last 7 days. and use this for details" + his
report query (CSD disconnection work orders for non-payment, `$P!{Date_From}` / `$P!{Date_To}`).

- `app/core/dunning.py`: `window()` (default last 7 days, max 92), `build_details_query()` = his query with the same
  12 types (FOCSD... field Electricity / Water, ROCSD... remote) and columns, rewritten for speed: the latest contract of
  the supply read once (OUTER APPLY) instead of 9 times, the RS code as one TOP 1 lookup ('18' row first), meter type /
  balance as OUTER APPLY, the duplicate GCCD_RELATIONSHIP join removed. Checked live on 2026-11-06..12-06: 2,299 rows
  both ways, 0 differences in RS code, balance, meter type (2.2 s). `shape_rows` (service, Field / Remote, status
  group), `summarize` (totals, one point per day, by type / status; debt = negative balances, each account once).
- Status groups: Resolved ACTSTA0014, Cancelled ACTSTA0003, Interrupted ACTSTA0023, everything else Open (Scheduled,
  Sent, In APP, On Field, In External System).
- Route `POST /api/dunning/detect` `{ inputs, date_from, date_to, days }` (Search = account / work order / meter).
- Page `#page-dunning` + `web/static/dunning.js`: window presets 7 / 14 / 30 days or From-To; KPIs Still open
  (headline) / Generated / Resolved + rate / Interrupted / Cancelled / Debt (click = filter); stacked bar graph per day
  (SVG) split by Status / Service / Field-Remote, click a day = filter; By type / By status bars; details table with the
  paste-many filter, service / channel / subsidy filters, Export CSV. Auto-loads on open.
- Overview card `dunning_open` (= the page's "Still open" for the last 7 days), daily digest label, navx (Monitor),
  menu access `dunning`.
- Live 2026-11-30..12-06: 640 work orders - 226 resolved (92.6 %), 396 cancelled, 9 interrupted, 9 open; 618 remote.
- Python change - restart needed, then Ctrl+F5.

### Bill Issuance Validator - ⟳ Refresh re-scans all 5 cases (RJ 2026-12-10)

RJ: "bill issuance validator is not automatically refreshing the KPI cards when you press refresh, refresh should
refresh all cases".

- Cause: `HX_REFRESH.billissuance` (app.js) only clicked the ACTIVE case tab's Scan button; the other tabs kept the
  rows / KPI cards of their last scan (each tab auto-scans only the first time it is opened).
- `web/static/sg-biss-refresh.js` (new, loaded after app.js): replaces `HX_REFRESH.billissuance` with a function that
  clicks every case's own Scan button one after another - the active tab first, then the rest in order - waiting for
  each (`hxWaitIdle`). Sequential on purpose: Case 4 re-runs Cases 1-3 in its own query. The Refresh button shows
  "Case n · i/5" while it runs. `hxRefreshPage` still snapshots / restores every filter on the page around the run.
  Each refreshed tab is added to `hxAutoLoaded` so opening it later doesn't scan again.
- Options considered: all 5 in parallel (faster, heaviest DB load) and per-tab count badges (not asked); RJ chose sequential.
- Case 4 exclusion list: no change needed (no detection logic touched).
- Static files only - no restart, Ctrl+F5.

### Release text + README in two sections: About & credits, then What's new (RJ 2026-12-10)

RJ: "i dont like the description of the scriptgen, i want it to have 2 sections, the main cool description and credits
of the app, then the updates added for the revision" -> both the README page and the GitHub Release text -> option 1
(one shared About text, What's new filled by Publish) -> "proceed".

- `docs/release_about.md` (new): Section 1 - description + credits. The one place to edit the wording.
- `web/release_text.py` (new): `compose_body` (Section 1, `---`, `<!-- sg:whats-new -->`, "## 🆕 What's new in vX.Y.Z ·
  date" + notes), `whats_new_only` (Section 2 of a body; bodies without the marker unchanged), `update_readme`
  (refreshes the `sg:about` and `sg:whats-new` marker blocks in README.md), and a CLI for make_release.ps1.
- `web/app_publish.py`: new step "Release text" after Write VERSION - builds the body and updates README.md before the
  release commit (so the README in each release shows that release); the GitHub Release uses the body. `info()` adds
  `about` for the preview.
- `web/app_updates.py`: `_whats_new()` - the team's Updates panel and the "What's new" popup show only Section 2.
  Copies still on 1.1.0 show the full new text once (their old code), then the trimmed one after updating.
- `web/static/publish.js`: "👁 Preview the release text" under the notes, live as notes / version change.
- `tools/make_release.ps1`: same text via `python -m web.release_text` (.venv, runtime or PATH python).
- README.md: banner + badges, then About (Section 1), What's new (v1.1.0 for now: the 6 notes of the real v1.1.0
  release), then "📖 The details" (TL;DR ... Docs). The old bottom Credits section moved into Section 1.
- Older releases (RJ: "yes update all" -> "commit it on the next publish" -> "i will publish and should update first and
  2nd version"): Publish's new step "Older releases" (after the release is created) lists the repo's releases and
  rewrites each one without the `sg:whats-new` marker via `release_text.upgrade_body` (About + its original notes as
  What's new; an old title-only body for v1.0.0 becomes "First release of ScriptGen for the team."). `_github_api` =
  GitHub CLI, else git's login. Never fails the publish (step shows 👉 skipped; tried again next time). Dry run with a
  fake API: v1.1.0 + v1.0.0 rewritten, second run rewrites nothing.
- Tested in the sandbox: py_compile; CLI on a copy (body + README for 1.2.0, exit 0); README re-render is idempotent;
  `whats_new_only` on new and old bodies. Not yet: a real Publish.
- Python change - restart needed, then Ctrl+F5.

### Readings Hub - one menu for all reading work (RJ 2026-12-10)
- Ask: "reading validation, reading discrepancies, pending validation, accounts and reading" in one place. Chosen: a new
  launcher menu **Readings Hub** (group "Reading fixes"). RJ: no "Unbilled readings" card and no "Active / reactive" card.
- Page = lookup box + 3 cards, no endpoint of its own (`web/static/sg-readings-hub.js` + `sg-readings-hub.css`):
  - lookup box: type a NISS or account, **Search NISS** / **Search account** (Enter: dash or letters = NISS, plain digits =
    account). It opens Reading Validation, fills `#rv-supply-input` / `#rv-account-input` and clicks that page's own Search.
  - **Reading Validation** card (no count - it needs a typed input).
  - **Pending validation > 3 days** card -> Reading Discrepancies tab "pending"; live count = the Overview counter
    `readingdiscrepancies` (`/api/overview/count/readingdiscrepancies`, cached 10 min; header Refresh uses `?fresh=1`).
  - **Accounts & readings** card -> Temp Dashboard tab "accounts" (no count).
  - A card is hidden when its page is not visible to the user / not in the release (menu access still decides).
- Header **Refresh** button = `HX_REFRESH.readingshub` (re-reads the count from the database); added by calling
  `hxInstallRefreshButtons()` again from the module (it skips pages that already have the button).
- New-menu checklist: `index.html` (nav item first in the readings group, page, css + js tags), `navx.js` (`MENU_NAMES`,
  `MENU_DESC`, `ICONS`, `GROUP_OF`, `SPACE_OF`), `menu_access.py` (`MENU_IDS`, `MENU_LABELS`). Deviation: **no Overview
  card** for the hub - it is a launcher, and its one number is already the Reading Discrepancies card.
- Tested in the sandbox: `node --check` on both JS files, `py_compile` of `menu_access.py`, id present in every navx map,
  page markup balanced. Not yet: a live click-through (needs a signed-in session).
- Python change (menu_access.py) - restart needed, then Ctrl+F5. A team copy sees the hub only after the next Publish with
  "Readings Hub" ticked in the menu checklist.

### All About OUC menu (2026-12-10)
RJ: "add a new menu 'All About OUC', you will learn it from this AI ... map them in your memory and database". The learning part is
`docs/ouc_knowledge/*.md` (see its README for how far to trust it). This round adds the menu on top of those notes.
- **`web/ouc_knowledge.py`** (new, all logic): parses the markdown (tables -> rows, bullets -> notes, ```sql blocks -> sql) into
  entries `{module, section, kind, text, cells, head}`, cached by file mtime. `overview()`, `search(q, module, section)`
  (all words must match; exact word scores higher), `verify(conn)`, `notemp_writers(conn)`.
- **Read only DB use.** `verify` first asks `INFORMATION_SCHEMA` where each lookup table lives (schema-first rule; prefers
  `OUC_COMMON_ADMIN`, then `OUC_ADMIN`), then `SELECT COD_DEVELOP, NAME_TYPE FROM <schema>.<table>` for the 13 tables in `LOOKUPS`
  (fixed list, no user input in SQL). A missing table or other columns shows "not found" / the column list instead of an error.
  The result also lists DB codes the notes do not mention. `notemp_writers` = `GCCOM_NOTICE_TMP` grouped by `COD_STATUS` /
  `UPDATE_PROGRAM` / `UPDATE_USER` (answers "who sets 5000NOTEMP?"); only the columns that exist are used.
- **Routes** (thin, in `server.py` before "Connection status"): `GET /api/ouc-knowledge/overview`, `GET .../search`,
  `POST .../verify`, `POST .../notemp-writers`. Owner entry `["/api/ouc-knowledge/", "oucknowledge", ""]` in `SG_ENDPOINT_OWNER`
  (app.js) so "Query used" is filed under this menu and a release without the menu blocks the API.
- **UI** `web/static/sg-ouc-knowledge.js` + `.css`: search box, module / section chips, module cards + "How far to trust these
  notes" on the home view, results grouped by section (tables, notes, SQL with Copy). After "Verify against DB" every code in
  the notes gets its real description next to it (green), and each lookup table is shown with a "In notes" column and a
  "Query used" button. Link "Ask CencoClaw" opens the site.
- Checklist: `index.html` (nav item in the admin group before Documentation, page, css + js tags), `navx.js` (`MENU_NAMES`,
  `MENU_DESC`, `ICONS`, `GROUP_OF` admin, `SPACE_OF` tools), `menu_access.py` (`MENU_IDS`, `MENU_LABELS`). Deviation: **no Overview
  card** (knowledge page, like Documentation).
- Tested in the sandbox: `py_compile` (server, menu_access, module), `node --check` (js, navx, app), parser on the real notes
  (357 entries, 6 modules), search for a code / batch / term, `verify()` against a stubbed `run_query`. **Not yet:** a live run
  (needs a signed-in session on the tunnel): press Verify and "Who sets NOTEMP?".
- Python change - **restart needed**, then Ctrl+F5. A team copy sees the menu only after a Publish with "All About OUC" ticked.

### 2026-12-10 - Pending Bills menu (Round 1: periods -> bills)
RJ: "Create a new menu Pending bills Menu, inside we will show all pending bills, group by each billing period as main page,
then can click the billing period and will show all accounts and bills, then i need explanation why it is still not billed ...
we will build little by little ... use this query ... make a nice view dashboard, show first your design and plan". Design shown
on a canvas (periods -> period bills -> account "why"), option B of 3 agreed ("go"): Round 1 = main page + period view, the bill's
status as the first-level reason. Round 2 = deeper reason per bill, Round 3 = account view.
- **Detection** = RJ's query (verbatim in `app/core/pending_bills.py` `RJ_DETECT_QUERY`): active account, bill with no notice, no
  notice for the account in any later period. As written it timed out in the app (> 120 s, twice); the page runs an equivalent:
  the account's latest noticed period once (`noticed` CTE) instead of the NOT EXISTS per bill. Equivalence reasoning in the module
  header; checked on 1-January 2023 (both 0) and by matching totals. RJ's fixed cap `<= 10000000204` (Dec 2023) returns 0 today, so
  it became a from / to window (default January .. last month; the current period is being billed - Dec 2026 had 189,288 bills).
- **Trap:** `CONVERT(datetime, PERIOD_NAME)` = day = month number ('11-November 2026' -> 2026-11-11). Window bounds are whole
  months: `>= 1st of from` and `< 1st of the month after to` (`ym_to_date_literal(next_month=True)`).
- **Defaults (RJ OK'd):** 0007 cancelled / 0028 disputed-rebilled / 0010 claimed left out ("Include" tick box); Billing fixes section.
- Files: `app/core/pending_bills.py` (SQL), `web/pending_bills.py` (logic, 15-min cache shared by page + Overview card),
  `web/static/sg-pending-bills.js` + `.css` (page). Thin hooks: `server.py` routes `GET /api/pending-bills/periods`,
  `POST .../summary`, `POST .../period/{id}`, `POST .../estimates`, `_ov_pendingbills` + `_OVERVIEW_COUNTERS["pendingbills"]` +
  digest label; `app.js` `SG_ENDPOINT_OWNER`, `SG_SCAN_COUNTERS` (default window only), `OVERVIEW_CARDS`; `index.html` nav item (after
  Bill Issuance), page, css + js tags; `navx.js` names / desc / icon / `GROUP_OF` billing; `menu_access.py` ids + label.
- Live (page SQL via /api/query/run): Jan-Nov 2026 = **3,641 accounts, 9,767 bills** (= 10,032 - 265 no-notice-expected); Oct 1,198,
  Nov 7,797. Summary 59 s; October detail 104 s -> 45 s after starting `noticed` at the opened period (same 1,198 rows).
- Bill Issuance Validator detection unchanged -> Case 4 exclusions: no change needed.
- **Restart needed** (Python). Live click-through after restart: see the log `ScriptGen\logs\2026-12-10_pending_bills.md`.

### 2026-12-10 - Pending Bills Round 2: services with no bill (graph)
RJ: "maybe better make like a graph for the main page, then the idea is to find the service without a bill, so tell how many
service and which service has no bill and why no bill" + "check if there is reading for the service apply for water and ele only"
-> design canvas updated (graph + why panel + services per period) -> "proceed".
- Missing service = Water (19) / Electricity (1) contracted service (ESTSC00002 / 00007 / 00003, today's status) of an account with a
  pending ESTFAC0015 bill in the period, with no GCCOM_BILL of its own (ID_CONTRACTED_SERVICE + period). Why = first match on its newest
  TIPTL00003 / 00005 reading of the period and newest item to bill: STTOBILL09 hierarchy, STTOBILL00 ITB anomalous, no reading, 5000
  anomalous, 1000 / 4000 not calculated, 7000 / 7001 billed no bill (gap), 8000 terminated, other. `app/core/pending_bills.py`
  (`MISSING_REASONS`, `build_missing_services_summary_query` / `_detail_query`), `web/pending_bills.py` (`missing_services`,
  `missing_services_detail`, own 15-min cache), routes `POST /api/pending-bills/services` and `.../services/{id}`.
- Page: main tab "Services with no bill" (stacked bar per period by why or Water / Elec, "Why no bill" panel with fix-in links, table
  by period), tab "Bills with no notice" = Round 1. Period view: tab Services (one row per service: account, NISS, service, reading,
  item to bill, pending billing anomaly, why, fix in; filters; Export CSV) + tab Bills (Round 1). Overview card / digest now =
  services with no bill (the page's headline), `SG_SCAN_COUNTERS` on `/api/pending-bills/services` (default window, no search).
- Live with the page SQL: Jan-Nov 2026 = **1,202 services** (Water 843, Electricity 359): hierarchy 437, ITB anomalous 356, not
  calculated 130, no reading 114, reading anomalous 97, billed no bill 43, terminated 18, other 7 - 12.5 s. October 2026 detail:
  293 rows (112 / 86 / 45 / 24 / 19 / 7) - 11.7 s. index.html section replaced via a staged copy + mtime-guarded write.
- **Restart needed**.

### 2026-12-10 - Pending Bills 2b: point type, account services, bills already created
RJ: "tell if the service is a main, secondary or normal" + "in the detail, i want to see also the bills that are created already, and
how many services" -> plan -> "continue".
- Point = `GCGT_RE_MEASUREMENT_POINT.MP_TYPE` (codes from hierarchy_analysis.py: 0003 Main, 0005 Main coupled, 0002 Secondary, 0001 Normal,
  0004 Control) of the point the period's reading was taken on, else the supply's non-inactive point. New reason **NORMHIER** = STTOBILL09
  on a Normal point (split out of HIER). Detail adds the secondary's main MP + its NISS, the account's services (active / suspended /
  terminating, any type) and how many have a bill in the period, and every bill already created in the period (service | status | id).
  Summary query also returns `KIND = 'ACC_OTHER'` rows: accounts at 0015 with no Water / Elec missing (held by another service).
- SQL Server: no subquery inside SUM() - "services with a bill" counts the non-null side of an OUTER APPLY.
- Page: graph switch Main / Secondary / Normal, Secondary / Normal / Main columns in the table by period, strip "N accounts held by
  another service", period rows: Point column, "Account services & bills already created" column (chips coloured by status, hover = bill
  id), filter by point, CSV with all of it.
- Live 22:15 (data moved since 18:30): live API (Round 2 code) window 1,200 / October 294; new SQL same moment: 1,200 = HIER 435 +
  NORMHIER 13 (= the API's 448) and every other reason equal; points Secondary 687 / Normal 446 / Main 63 / Main coupled 4; October 294
  rows (Secondary 165 / Normal 117 / Main 11 / Main coupled 1); accounts held by another service: Oct 10, **Nov 2,118**. Parsing code
  run on real rows in the sandbox (stub run_query). **Restart needed**.

### 2026-12-10 - Pending Bills 2c: hierarchies per period + View hierarchy
RJ: "create a tab for each billing period, i want to see the hierarchies that are pending, so you need to show me the main, and the
secondaries and Identify which is problematic" + "if its also a hierarch, add a link to open the hierarchy detail for that period, list
main, and all secondaries and identify which is problematic and why it is problematic" + "i mean in the deatail" -> design screens 4 + 5
-> "proceed".
- Pending hierarchy = a main (MP_TYPE 0003 / 0005) that is a missing service of the period or the ID_MAIN_MP of one.
  `build_hierarchies_query` (per main: its newest reading by MP - any type, a main's billable reading can be distribution TIPTL00017 -,
  newest item to bill + bill of its supply, secondaries' counts, which missing services hang on it with their reason) and
  `build_hierarchy_detail_query` (main + every non-inactive secondary: reading, item to bill, the supply's bills of the period).
- Rules (web/pending_bills.py `hierarchy_problem`, `point_status`), first match: main billed (07 / 7000) -> SEC_STUCK if any secondary
  at 09 else SEC_OWN; else MAIN_TERM (8000 or point not 1000STAMPO), MAIN_ANOM (5000), MAIN_ITBANOM (00), MAIN_NOTCALC (none, 1000 /
  4000 or not a cycle / direct / distribution reading), MAIN_PENDING (6000). Per point: 09 + main billed = problem "stuck", 09 + main
  problem = "waiting for the main", billed = ok, disconnected = neutral, 00 / no reading / 5000 / 1000-4000 = problem with why + fix in.
- Routes `POST /api/pending-bills/hierarchies/{period}`, `POST /api/pending-bills/hierarchy/{period}/{main_mp}`. Page: period tab
  Hierarchies, "View hierarchy →" on service rows of a Secondary / Main, panel with verdict + all points (problems first), CSV.
- Live October 2026 (22:30): 49 hierarchies (6.6 s); the 13 behind "waiting for hierarchy" hold exactly its 108 services and split
  main anomalous 9 / main not calculated 2 / main terminated 1 / secondaries stuck 1 (as designed). MP 120929 detail 1.4 s: 3 stuck,
  16 billed, 7 disconnected. Rules run on the real rows in the sandbox. **Restart needed**.

### 2026-12-10 - Menu v2 prototype (web/static/v2/)
RJ: "create a v2 structure prototype, dont touch the original ... play how to best display the menu and groupings as well as the naming
of the functionalities ... related are compact together ... add a menu v2 on the original".
- Separate page `/v2/` (index.html, v2.css, v2.js, v2-map.js). The classic app runs unchanged in an iframe; v2 calls its
  `overviewNavigateTo(page, subAttr, subValue)` and injects only a <style> into the frame (hides classic sidebar / taskbar / page title /
  the tab rows v2 redraws, flattens the hero). Counts = the classic Overview counters (no new queries). Frame navigation is followed.
- Structure lives in `v2-map.js` (data only): 8 areas -> 35 tools -> 78 views; a tool may take tabs from several classic pages
  (e.g. Sanitary Billing Blocks = Wrong Stuck › Sanitary + Double ITB › Sanitary only + SR › Sanitary H2O). Edit that file to play.
- Extras: Ctrl K palette (tools, tabs, old names), pins, collapsible areas / rail, area pages, Home with critical counters,
  "What changed" classic -> v2 table, deep links #/t/<tool>/<view>, theme shared with the classic app.
- Classic change: one "Menu v2" link in the sidebar actions (index.html). No restart (static files).
- 2026-12-11 take 2 (RJ: "this is so bad, you can do better"): sidebar dropped - dark app bar with the 8 areas + hover mega-menu,
  tools row, tab segments with counts; Home = ranked Worklist (critical first); calmer skin injected into the frame (flat cards, no
  gradient hero). Same v2-map.js, same bridge.

## 2026-12-10 - OUC Atlas menu (animated knowledge atlas + presentation)
RJ: "show the information we learned as workflow diagrams, animated, a professional website, inside ScriptGen", plus "an advanced presentation of this menu".
- New menu `oucatlas` ("OUC Atlas", group Admin & help). Front end only: no API, no DB, no Python logic.
- Files (all new): `web/static/sg-ouc-atlas-data.js` (numbers, the 10-stage journey, entity map, 12 state machines), `-data2.js` (11 process flows, ~50 code families, traps, batches, glossary), `-data3.js` (one-time charges, services, hierarchy, tariff additions), `sg-ouc-atlas.js` (engine), `sg-ouc-atlas.css` (prefix `atl-`).
- Engine: one SVG graph renderer (grid nodes, bezier edges, hover / select highlight, moving token) used by the entity map and the state machines; a stepper (`flowView`) for process flows; tabs Overview, Entity map, Process flows, State machines, Code explorer, Traps and facts, Batches, Glossary; **Present** = full-screen slides built from the same data (keys: Right / Space next, Left back, A auto, F full screen, Esc close). `prefers-reduced-motion` is respected. Opens lazily on first click of the menu.
- Every item has "Open in All About OUC": clicks that nav item, fills `#ouckb-q` and fires `input`.
- Wiring: `index.html` (css link, nav item, `#page-oucatlas` with `#atlas-root`, 5 script tags after `sg-ouc-knowledge.js`), `navx.js` (name, description, icon, group), `menu_access.py` (`MENU_IDS` + `MENU_LABELS`; **restart needed**). Team copies: Publish with the new menu ticked.
- Content rule: everything is CODE-DERIVED from `docs/ouc_knowledge/*.md`, not DB-verified; row counts are the PRE snapshot; the debt (dunning) state machine is marked inferred; unknown expansions are shown as unknown. When a note changes, change the data files too.
- Learned the same day: `GCCOM_READINGS_ITEMSTOBILL` (119.8M rows) links items to readings, correcting an earlier note; new notes for tariffs, one-time charges, services, hierarchy, dunning.
- **2026-12-11 plain-language rework** (RJ: "information is so bad like copy pasted"): new `sg-ouc-atlas-plain.js` (`A.plain`: stage stories, per-step text aligned by position with the flows in data2 / data3, five read-first ideas, 15 troubleshooting symptoms). Engine shows plain text first, technical detail under "Under the hood"; new tab Troubleshoot; load order is data, data2, data3, plain, engine. When a flow step is added or reordered in data2 / data3, update the same index in the plain file.
- Checked: `node --check` on all five JS files; headless Chrome render of the menu in light and dark theme (all tabs, machine Play, full slide show, no console errors); real `index.html` loads with 8 tabs and no page errors. Not checked: a click-through inside a signed-in ScriptGen session.


### 2026-12-20 - Reports by e-mail + Fix Billing Campaign paging
- **Reports** (RJ: send the Excel of a chosen dashboard to chosen e-mails; link from the dashboards): `web/reports.py` (storage `data/report_schedules.json`, ~26 sources reusing the Overview detect functions, openpyxl write-only workbook with Summary + Data sheets, 200,000-row / 22 MB limits, `tick()` for the daily send called from `alerts._tick`), admin routes `/api/reports*` in `server.py`, UI `sg-reports.js` + Settings > Reports panel. SMTP = Settings > E-mail alerts.
- **Fix Billing Campaign** (RJ: "very slow ... do paging, show first 1000"): the detect endpoint takes `offset`/`limit` (0 = all); the page shows the first 1000 at once and streams the rest in 5000-row pages from the saved result; grid shows 1000 rows + "Show more". Totals always cover all rows; the dashboard is final when loading completes.
- `tools/smoke_check.py`: parenthesis check now ignores comments and string literals.
- Verified: syntax checks, smoke_check, sandbox tests of reports.py. Not live-tested (needs restart).

### 2026-12-20 (b) - TNB RCCS created, Dunning termination, table export bar
- TNB: "RCCS created" column on cases 1, 2, 3, 6; case 8 shows the latest TNB RCCS creation date. Cases 4 / 5 / 7 have no RCCS (open question to RJ).
- Dunning: `kind` = disconnection | termination (dunning.TERMINATION_TIPOLOGIES); tabs on the page; Overview card + report source for termination.
- `sg-tabletools.js` + `web/table_export.py`: every result table gets the "selected / filtered" count and CSV / Excel where the page has none (Excel reuses the page's CSV export when it exists).

### 2026-12-20 (c) - All About OUC redesign
- RJ: "redo the knowledge base, it is not engaging so plain ... like a professional website presentation". Scope: All About OUC only.
- New `web/static/sg-ouc-kb.js` / `.css` / `-meta.js` (groups, icons, one plain line per topic). Drawings come from the OUC Atlas data files (journey, flows + plain text, machines, traps) matched by `note` = topic id - when a note is added to the Atlas data with a `note`, its topic page shows the drawing automatically.
- `web/ouc_knowledge.py`: `topics()`, `topic(id)` (blocks: h / p / ul / ol (+ nums) / table / code). Routes `/api/ouc-knowledge/topics`, `/topic`.

### 2026-12-21 - Known technical anomalies: SANWATUSG (water vs sanitary consumption)
- New tab in Anomalies Statistics. Variant 1 = GCCOM_BILL_ANOMALY_COMPANY.ANOMALY_COD `SANWATUSG`. Sanitary ITB (anomaly) vs the account's Water (19) ITB of the same period; compare READINGS_ITEMSTOBILL.READY_USAGE (sum) and ITEMS_TO_BILL_XML `<consumption>`.
- Live shape (23 cases): Water = TIPTL00005 0 + TIPTL00017 usage loss; Sanitary = 0. Fix copies the Water total (RJ: "follow the ready usage in READING_ITEM_TO_BILL of water", full total) + ITB 00 -> 01 + ESTAN00005. Add further variants as new entries in `known_anomalies.VARIANTS` + their own query / script.

- **2026-12-21 UI standard - tab cards + buttons:** tab cards (navx.css) = label / big number (red >0, green 0) / `title` line, auto-fit row. Buttons: `web/static/sg-buttons.css` (loaded last) + `sg-buttons.js` (MutationObserver) - 8px radius, 32/28px, primary = Scan/Detect/Search-go/Generate, Query used = ghost, line icons from the label (refresh spins while disabled, CSV blue, Excel green), emoji dropped, "Export CSV" -> "CSV"; opt out `data-sg-btn="off"`. sg-tabletools Excel sits next to the page CSV. See UI_STANDARD.md section 6.

- **2026-12-21 Known anomalies case 2 WATERNOTBI + Menu v2/v3:** `app/core/known_waternotbi.py`, `/api/known-anomalies/waternotbi/{count,detect,generate}`, `sg-known-waternotbi.js` in `#kna-v2`; case switch + `window.sgKnown` in sg-known-anomalies.js (tab count = sum). Fix: Sanitary ITB 00->01, Water ITB 00->01 only when it is the single Water item of the period, anomaly ESTAN00005. Menu v2/v3 share `v2/v2-map.js` - every new menu/tab goes there (smoke_check `check_menu_v2_map`). dunning.js KIND_TEXT self-reference fixed (page was dead since 12-20).

- **2026-12-21 Bill Issuance case priority:** Case 5 (temp stops 5002/5003/5004NOTEMP) > 1 > 2 > 3 > 4 - every case removes the accounts of the cases before it (detect AND generate/release). Case 5 ids via light `build_case5_account_ids_query` (1.6 s) in server `_biss_case5_sql`; helpers `_biss_split`, `_biss_pf`. New cases must join this chain.

- **2026-12-21 Sanitary subsidy fix script:** Sanitary > Subsidized water, sanitary not subsidized now generates: sanitary GCCOM_BILLING_SERVICE.ID_FARE -> 10000000022 (W-SAN03) + GCCOM_CONTRACTED_SERVICE.COD_EXCTARIFF -> EXCTARIF01 Subsidy (live pairing W-SAN01=EXCTARIF06, W-SAN03=EXCTARIF01, W-SAN02=EXCTARIF00/07). `wrong_bill_subsidy_mismatch.build_fix_script`, POST /api/sanitary-status/subsidy-mismatch/generate.

- **2026-12-21 Known anomalies case 3 ERRTARIFF:** `app/core/known_errtariff.py`, `/api/known-anomalies/errtariff/{count,detect}`, `sg-known-errtariff.js` in `#kna-v3`; billing-class check vs the account's other contracted services (Rate 176 out, live vs ended). Read only.


### 2026-12-21 - Readings Hub: Reading Discrepancies merged in + new tab Monthly readers
- RJ: "in the reading menu, create a new tab. Monthly readings from Readers ... parsing the data of EWA_GCGT_RE_ROUTE_INTERFACE.unload
  data ... re_route ... re_cycle ... per billing period ... the reader and the meters he read ... no read code and if it is estimated or
  no. the itinerary (ext_route_ref)." -> "readings hub, also merge the 2" (= Readings Hub absorbs Reading Discrepancies), reader comment included.
- **Merge:** Readings Hub now has tabs `data-rdisc-sub` = hub | monthly | pending | unbilled | actreact. The three Reading Discrepancies
  sub-pages moved into `#page-readingshub` unchanged (same element ids), so app.js / readingactreact.js code is untouched. The sidebar
  item + `#page-readingdiscrepancies` are gone. Old links keep working: `SG_PAGE_ALIAS` in app.js (`overviewNavigateTo("readingdiscrepancies")`
  -> Readings Hub > Pending; used by Pending Bills "fix in", server report page names). A role / release that allows `readingdiscrepancies`
  also shows Readings Hub (`applyMenuVisibilityToUI`). Overview cards `readingdiscrepancies` / `_actreact` -> page `readingshub`.
  `HX_REFRESH.readingshub` picks per tab (hub -> `window.rhubRefresh`, monthly -> `#mrd-detect-btn`); auto-load only on the Pending tab.
  v2-map: Reading Backlog views -> readingshub, new tool Monthly Readers, Readings Hub view = tab hub.
- **Monthly readers:** `app/core/monthly_readers.py` (SQL + source notes), `web/monthly_readers.py` (summary cache 10 min),
  routes `GET /api/monthly-readers/periods`, `POST /api/monthly-readers/summary`, `POST /api/monthly-readers/meters`;
  `web/static/sg-monthly-readers.js` / `.css`. JSON parsed in SQL with OPENJSON (SQL Server 2019, compat 150).
  Chain: interface.ID_ROUTE -> GCGT_RE_ROUTE -> GCGT_RE_CYCLE.ID_BILLING_PERIOD; ROUTE.ID_ROUTE_MASTER -> GCGT_RE_ROUTE_MASTER.EXT_ROUTE_REF;
  JSON idMeasuringPoint -> MP -> device SERIAL_NUM + sector supply NISS; noReadCode -> GCGT_RE_NO_READ_CODE.NAME_TYPE; readingDate = epoch ms UTC (+3 h).
- Verified live (period 12-December 2026): 24 readers, 2,473 itineraries, 21,462 meters, 21,794 readings, 14,980 read, 6,835 no-read,
  5,715 estimated, 1,100 self-read - module SQL = independent count. Summary 2.1 s, one reader (1,086 rows) 1.7 s, search 1.4 s.
  Merged tabs clicked through (Pending 0, Active / reactive 4, Unbilled 14 periods, alias, Overview cards). Monthly screen checked with the
  same SQL in the browser; the real endpoints need the restart. smoke_check OK.


### 2026-12-21 - Wrong Stuck in Hierarchy > Sanitary script generator + Incorrect tariff grouped by service
- RJ: "Wrong Stuck in Hierarchy ITB, make same script generator in Sanitary from water changing the status of itb from 0009 to 0001"
  -> tab "Sanitary Stuck, Water Billed/Pending" gets the Billed Primary card: tick column (all ticked after a scan), Program
  (default WRONG_ITB_SANITARY_STATUS), user, clean, Generate. `POST /api/wrong-stuck-hierarchy/sanitary/generate` (editor) re-runs
  the tab's detection, keeps ticked sanitary ITBs still detected, returns script (STTOBILL09 -> 01, guarded, stamped, chunked) +
  rollback (guarded on STTOBILL01 + program); both in History (KIND_WRONG_STUCK_HIERARCHY). Builders:
  wrong_stuck_hierarchy.build_sanitary_correction_script / build_sanitary_rollback_script. Front end: app.js wshsSelected + tick
  column in wshsRenderTable; the rest in `web/static/sg-wsh-sanitary-fix.js`. Live before: 4 rows (Dec 2026, water STTOBILL07).
- RJ: "for incorrect tariff (known technical anomaly) ... only [unresolved ERRTARIFF] will be listed ... the account and the supply
  where anomaly is detected and the compared other service. group it by the service" -> known_errtariff OTHERS carries each compared
  service's NISS; sg-known-errtariff.js groups by the anomaly's service (header row per service, not exported) and shows one row per
  anomaly x compared service (account | anomaly NISS / contract | anomaly + ITB | tariff | class | compared service / NISS / contract /
  class | check). KPIs / count / Overview unchanged.
- Verified: builders print the expected SQL, node --check, smoke_check OK. NOT live-checked: the ScriptGen server was down at the
  end of the round (no answer on :8420). Restart needed.

### 2026-12-21 (16:46) - Monthly IBOS Reading: month banner + Excel report
- Month banner + month in card titles; two buttons: "Excel report" (Summary per reader + All readings) and "Excel summary".
  `web/monthly_reader_report.py`, `POST /api/monthly-readers/report.xlsx {period_id, full}`, `monthly_readers.build_reader_nrc_query`.
- Fixed: a month picked during a running scan is queued (it was ignored before, so banner and KPIs could disagree).
- Live (after the 16:36 restart): Monthly endpoints, Sanitary Stuck generate (4 items) and ERRTARIFF NISS (167/167) all OK. The report
  route needs one more restart.

### 2026-12-21 (17:31) - Pending Bills: which anomaly
- RJ: "for the pending bill, if the reason is anomaly, specify the anomaly". Detail query: billing anomaly type (ID_PRINCIPAL_ANOMALY ->
  GCCOM_BILL_ANOMALY_COMPANY) for ITBANOM; for RDANOM the reading's anomaly via GCGT_RE_ANOMALY_SET.ID_READING (GCGT_RE_ANOMALY.ID_READING
  alone misses most) -> every type of the pending header, most severe first. Page: "Anomaly (type)" column, anomaly under the reason,
  per-type chips (filter), CSV columns. Live Nov 2026: 177/177 + 49/49 typed, 523 rows unchanged, 3.3 s.

### 2026-12-21 (18:41) - Hierarchy Analysis > Networks (difference billed to main)
- Scope = mains TIPEQM0003 with ID_CALCULATION_MODULE 1130 ("Difference billed to the main supply") + every MP whose ID_MAIN_MP is one
  of them (11,506 + 145,482). Saved in data/hierarchy_networks.db (app/db/hierarchy_networks_db.py); network_nr = running number per
  main, assigned once. Refresh (web/hierarchy_networks.py, background thread): light state read -> add missing points (RJ's #NET1
  columns) -> update changed status / main / type / module -> never delete (linked = 0). Routes /api/hier-networks/*; page
  sg-hier-networks.js. Basis for the next step: readings per billing period for the whole network.

### 2026-12-21 (19:12) - Hierarchy Networks: readings per billing period
- Listed main NISS + From / To periods -> background job saves every point x period (cycle, distribution, usage adjustment, removal;
  "no reading" rows) in data/hierarchy_networks.db (reading_runs, network_readings, network_period_summary); replace per main + period.
  Non-1130 mains (percentage) only after confirmation; unsaved networks are added (networks.manual = 1, refreshed with the rest).
- Open: the main's distribution reading is not exactly main - secondaries in live data (MP 17 Nov: 12 vs 36) - ask RJ for the rule.

### 2026-12-21 (22:00) - Hierarchy Networks readings: one network at a time
- Step 1 saves every listed structure, step 2 processes one network (all periods) per query and saves it; per-network progress in
  reading_run_mains; Continue (POST /api/hier-networks/readings/resume/{run_id}) finishes stopped / partial runs. First real run:
  27 electricity mains x 48 periods = 296,828 rows in 137 s.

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
