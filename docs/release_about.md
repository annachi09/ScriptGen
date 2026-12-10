<!--
  Section 1 of every ScriptGen release text and of the README (RJ 2026-12-10): the description + credits.
  Edit the wording HERE only - Publish (Settings > Updates) copies it into the GitHub Release and the README.
  This comment block is not copied.
-->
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
