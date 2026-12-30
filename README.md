<div align="center">

<img src="docs/assets/banner.svg" alt="ScriptGen - detect, fix and script SQL Server billing data. Crafted by RJ." width="100%"/>

<br/>

![Windows](https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?style=for-the-badge&logo=windows11&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.14%20portable-3776AB?style=for-the-badge&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?style=for-the-badge&logo=fastapi&logoColor=white)
![SQL Server](https://img.shields.io/badge/SQL%20Server-T--SQL-CC2927?style=for-the-badge&logo=microsoftsqlserver&logoColor=white)
![JavaScript](https://img.shields.io/badge/Vanilla-JS-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)

![zero install](https://img.shields.io/badge/install-zero%20prerequisites-22c55e?style=flat-square)
![self updating](https://img.shields.io/badge/updates-self--updating%20from%20releases-6366f1?style=flat-square)
![read only](https://img.shields.io/badge/database-read--only%20by%20design-0ea5e9?style=flat-square)
![scripts](https://img.shields.io/badge/scripts-generated%2C%20never%20executed-e879f9?style=flat-square)
![made by](https://img.shields.io/badge/crafted%20by-RJ-f97316?style=flat-square)

[About](#about) ·
[What's new](#whats-new) ·
[Quick start](#-quick-start) ·
[Features](#-what-it-does) ·
[Architecture](#-architecture) ·
[Safety](#-safety-model) ·
[Releases](#-shipping-releases)

</div>

---

<a id="about"></a>
<!-- sg:about:start -->
## 🛠️ ScriptGen · the billing-ops cockpit

**Hunts billing and reading anomalies in the OUC database, shows the exact query behind every number, and writes the
fix as a guarded, review-ready SQL script with its rollback.** It only reads - people run the scripts.

- 🔎 **25+ detection menus** - TNB, Sanitary, Wrong Bills, Bill Issuance, Reading fixes, Dunning and more
- 📊 **Live dashboards and critical alerts** - an Overview card per menu, daily digest, tunnel / database watchdog
- 🛠️ **Fix scripts you can trust** - every `UPDATE` guarded on its old value, rollback included, expected rows counted
- 🚀 **Zero install, self-updating** - double-click `ScriptGen.bat`; new versions arrive on their own

### 🏆 Credits

**Crafted by RJ** ([@annachi09](https://github.com/annachi09)) - creator and maintainer. Designed, built and runs
ScriptGen end to end: the case logic, the SQL, the dashboards and the release pipeline, turning day-to-day billing
operations knowledge into a tool the whole team uses.

<sub>Built on [FastAPI](https://fastapi.tiangolo.com) · [Uvicorn](https://www.uvicorn.org) ·
[python-tds](https://github.com/denisenkom/pytds) · [Paramiko](https://www.paramiko.org) ·
[openpyxl](https://openpyxl.readthedocs.io) · [sqlparse](https://github.com/andialbrecht/sqlparse) ·
[Google Gemini API](https://ai.google.dev)</sub>
<!-- sg:about:end -->

---

<a id="whats-new"></a>
<!-- sg:whats-new:start -->
## 🆕 What's new in v1.2.0 · 2026-12-28

- Login throttling, session idle timeout, LAN warning
- Rotating log file + Diagnostics bundle
- Share connection setup + "What's new" popup
- DIFF DATES batch: multi-NISS queries + game-style progress bar
- Script applied / verified tracking (History)
- Per-case threshold alerts in the daily digest
- Smoke check script + "new code in its own module" rule
- Standing rule: workflow for every change
- Bill Issuance Validator: Refresh re-scans all 5 cases
- Project memory moved into the repo
- Release text + README: About & credits, then What's new
- Readings Hub
- OUC knowledge from CencoClaw
- All About OUC menu
- OUC knowledge, round 2 (CencoClaw)
- Pending Bills menu (Round 1)
- OUC Atlas menu + CencoClaw round 3 (tariffs, OTC, services, hierarchy, dunning)
- Menu v2 prototype
- Fix Billing Campaign: paging instead of loading everything at once
- Settings > Reports: e-mail a dashboard's Excel
- Dunning: Termination due to non-payment dashboard
- Every table: CSV / Excel + selected / filtered count
- TNB: RCCS creation date column
- All About OUC redesign (knowledge base)
- Anomalies Statistics: "Known technical anomalies" tab, variant 1 SANWATUSG
- Tab cards + buttons as the project standard
- Known anomalies case 2 WATERNOTBI + Menu v2 / v3 kept in step
- Bill Issuance Validator: Case 5 first, one case per account
- Sanitary "Subsidized water, sanitary not subsidized": correction script
- Known anomalies case 3: Incorrect tariff (ERRTARIFF)
- Bill Issuance Case 2: cards match the sub-tabs again
- Anomalies Statistics: overview first + Known tab; Water not yet Billed; ERRTARIFF without E-C22
- Readings Hub: Monthly readers tab + Reading Discrepancies merged in
- Wrong Stuck in Hierarchy: Sanitary script generator + Incorrect tariff grouped by service
- Pending Bills: name the anomaly behind an anomaly reason
- Hierarchy Analysis: Networks (difference billed to main), saved locally
- 2026-12-28 (12:06) - Dunning: reading of each work order + termination reading type script

<sub>Every version: [Releases](https://github.com/annachi09/ScriptGen/releases)</sub>
<!-- sg:whats-new:end -->

<br/>

---

# 📖 The details

## ⚡ TL;DR

```text
┌─────────────────────────────────────────────────────────────────────────────┐
│  ScriptGen  ::  your billing-ops cockpit                                    │
├─────────────────────────────────────────────────────────────────────────────┤
│  in   →  a READ-ONLY SQL Server login (through your tunnel, or direct)      │
│  do   →  25+ detection menus · live dashboards · critical alerts            │
│  out  →  plain T-SQL UPDATE / INSERT + rollback, WHERE-guarded, never run   │
│  run  →  double-click ScriptGen.bat · no Python, no admin rights, no ODBC   │
└─────────────────────────────────────────────────────────────────────────────┘
```

ScriptGen started as a small "edit the grid, get an `UPDATE`" helper and grew into the daily cockpit for a utility
billing operations team: it **detects** broken cases (bills, readings, contracts, items to bill), **explains** them
with the exact query used, and **writes the fix** as plain SQL for someone with write access to review and run.
It never writes to the source database itself.

---

## 🧠 What it does

<table>
<tr>
<td width="50%" valign="top">

### 🔎 Detect
- **25+ case menus** - TNB Dashboard (8 cases), Sanitary (6 checks), Wrong Bills, Bill Issuance Validator,
  Reading Discrepancies, Stuck Hierarchy ITBs, Double ITBs, Incorrect Billing Period, Dunning, Rebilling Monitor…
- **Search or detect-all** on every page - paste hundreds of accounts / NISS / RCCS at once.
- **"ℹ Query used"** on every table - the exact SQL behind each number, no black boxes.

</td>
<td width="50%" valign="top">

### 🛠️ Fix
- **Grid editing → `UPDATE` script** with a matching **rollback**.
- **Guarded `WHERE`**: every statement carries the original values, so a row that changed since is left alone.
- **Expected rows** counted per statement before you run anything.
- Plain statements only - no `DECLARE`, `GO` or variables. Paste and run.

</td>
</tr>
<tr>
<td valign="top">

### 📊 See
- **Overview** home: one card per menu, each showing that page's own number, plus a red **Critical** group.
- Share cards, 7-day trends, Billing / Anomaly statistics dashboards.
- **Windows-style taskbar** of opened menus with **live hover previews**.
- Daily e-mail digest + tunnel / database **watchdog** alerts.

</td>
<td valign="top">

### 🚀 Ship
- **Zero-prerequisite launcher**: portable Python + packages, fetched on first start.
- **Self-updating** from GitHub Releases, with **one-click rollback**.
- **Publish from inside the app** (Settings → Updates) with live steps.
- **Release menu lock** - choose which menus team copies get.

</td>
</tr>
</table>

<details>
<summary><b>🗂️ The full menu map</b> (click to expand)</summary>

| Area | Menus |
|---|---|
| **Monitor** | Overview · Anomaly Statistics · Billing Statistics · TNB Dashboard · Dunning · Sanitary · Temp Dashboard · Rebilling Monitor |
| **Billing fixes** | Bill Issuance Validator · Double ITBs · Wrong Bills · Wrong Billed Consumption · Incorrect Billing Period · Fix Billing Campaign |
| **Reading fixes** | Diff Dates Anomalies · Reading Validation · Hierarchy Analysis · Stuck Hierarchy ITBs · Reading Discrepancies |
| **Quick fixes** | Service Requests · MP Tools · Reprocess EFTS |
| **Lookup & SQL** | Bulk Checker · Workspace · Script · AI Assist (Gemini) |
| **Admin & help** | History · Dashboard · Documentation · Tools · Settings |

</details>

---

## 🏗️ Architecture

```mermaid
flowchart LR
    subgraph PC["🖥️ Your PC"]
        direction LR
        UI["🌐 Browser UI<br/><sub>vanilla JS · 25+ modules<br/>taskbar · live previews</sub>"]
        API["⚙️ FastAPI server<br/><sub>web/server.py · uvicorn<br/>logins · roles · menu access</sub>"]
        CORE["🧩 SQL builders<br/><sub>app/core/* · pure SELECT text<br/>script generator</sub>"]
        DB["🔌 TDS driver<br/><sub>python-tds · no ODBC<br/>tunnel or direct route</sub>"]
        LOCAL[("🗄️ SQLite<br/><sub>history · exports<br/>snapshots</sub>")]
    end
    SQL[("🏢 SQL Server<br/><sub>read-only login</sub>")]
    GH["🐙 GitHub Releases<br/><sub>versions · notes<br/>menu lock</sub>"]
    AI["✨ Gemini API<br/><sub>optional SQL assist</sub>"]

    UI <-->|JSON| API --> CORE --> DB -->|SSH tunnel / LAN| SQL
    API <--> LOCAL
    API -.->|check · update · publish| GH
    API -.->|optional| AI
```

| Layer | Tech | Why |
|---|---|---|
| UI | HTML · CSS · **vanilla JS** | No build step, instant reloads, every page is one file |
| API | **FastAPI** + uvicorn, bcrypt, itsdangerous | Typed routes, sessions, role-based access |
| SQL | Hand-written **T-SQL** builders (`app/core`) | Every query is readable, reviewable and shown in the UI |
| Driver | **python-tds** (pure Python) | Talks to SQL Server with no ODBC driver to install |
| Network | **paramiko** SSH tunnel + route probe | Built-in tunnel, or straight to the server on the LAN |
| Storage | SQLite + JSON in `data/` | Local, per user, never committed |
| Exports | openpyxl · CSV | Excel-friendly results |

---

## 🛡️ Safety model

> **ScriptGen reads. Humans write.**

| Rule | How |
|---|---|
| 🔒 **Read-only by design** | Built around a read-only DB login. Detection pages only ever run `SELECT`. |
| 📝 **Scripts are text, not actions** | Generated `UPDATE` / `INSERT` statements are shown, copied, downloaded - never executed by the app. |
| 🎯 **Guarded `WHERE`** | Each statement matches the original values (dates on the date only), so it can't overwrite a row that moved on. |
| ↩️ **Rollback included** | Every generated script has its reverse script. |
| 🔢 **Rows checked** | Expected affected rows are counted per statement before you run it. |
| 🙈 **Secrets stay home** | Logins, connection passwords and history live in `data/` - git-ignored, never part of a release. |
| 🧱 **Release lock** | A team copy only shows the menus its release ships - for every user, its own admin too. |

---

## 🚀 Quick start

```powershell
# 1. Get the release zip (Releases → Latest → "Source code (zip)", or from RJ) → right-click → Properties → Unblock
# 2. Extract it to a folder you own, e.g. C:\ScriptGen
# 3. Start it:
C:\ScriptGen> ScriptGen.bat

  ▸ checking GitHub for a newer release ........ ok
  ▸ portable Python + packages (first start) ... ok
  ▸ ScriptGen on http://127.0.0.1:8420 ......... ready
```

First start opens your browser and shows your **own admin login** (Notepad). Then **Settings → Connections →
Test connection**. Every start after that checks for a new release and updates itself.

📘 Step-by-step for teammates: **[TEAM_SETUP.md](TEAM_SETUP.md)**

---

## 📦 Shipping releases

```mermaid
sequenceDiagram
    autonumber
    actor RJ as 👨‍💻 RJ (developer copy)
    participant App as ⚙️ ScriptGen<br/>Settings → Updates
    participant GH as 🐙 GitHub
    actor Team as 👥 Team copies

    RJ->>App: pick version · notes · menus the team gets
    App->>App: checks (branch, version, no secrets staged)
    App->>GH: commit · tag · push · create Release
    Team->>GH: ScriptGen.bat start / "Update now"
    GH-->>Team: new version (data/ untouched, backup kept)
    Note over Team: menus outside the release<br/>are locked for every user
```

---

## 🧭 Project layout

```text
ScriptGen/
├── ScriptGen.bat              # zero-install launcher (portable Python, auto-update)
├── run_web.py                 # starts the FastAPI server on :8420
├── VERSION                    # current release
├── release_menus.json         # menus shipped to team copies
├── app/
│   ├── core/                  # one module per case: pure T-SQL builders + script generator
│   └── db/mssql.py            # python-tds connection layer (tunnel / direct route)
├── web/
│   ├── server.py              # API routes, overview counters, query capture
│   ├── app_updates.py         # check · update · rollback from GitHub Releases
│   ├── app_publish.py         # publish a release from the app
│   ├── menu_access.py         # roles · menu access · release menu lock
│   └── static/                # the UI - one JS file per page + sg-taskbar, navx, sg-std kit
├── tools/                     # launcher, release script, auto-commit
├── docs/                      # UI standard · DB schema reference · development notes
└── data/                      # 🔒 local only: users, connections, history (git-ignored)
```

---

## 📚 Docs

| Doc | What's inside |
|---|---|
| [TEAM_SETUP.md](TEAM_SETUP.md) | Install, daily use, updates, troubleshooting |
| [docs/UI_STANDARD.md](docs/UI_STANDARD.md) | The 5-block page standard every menu follows |
| [docs/db_schema_reference.md](docs/db_schema_reference.md) | Reading / billing tables cheat-sheet |
| [docs/DEVELOPMENT_NOTES.md](docs/DEVELOPMENT_NOTES.md) | The full build log - every feature, fix and decision since day one |

---

<div align="center">

<sub>⌘ ScriptGen · crafted by <b>RJ</b> · © 2026</sub>

</div>
