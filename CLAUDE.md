# Working with RJ on ScriptGen

Read this before touching anything in this repo. It documents how RJ actually
works, not generic best practice — deviate from it and the round will need
redoing.

## Standing rule: the workflow for every change (RJ, 2026-12-10)

"make it a habit to follow a workflow, plan, brainstorm, investigate, confirm and implement. or something similar
which is established". This is the established Explore -> Plan -> Code -> Verify loop, with a brainstorm step and an
explicit sign-off from RJ before any code. Use it for every change, big or small. Only the size of each step changes.

1. **Understand.** Restate the ask in one or two lines: what changes, which menu or module, and what "done" looks
   like. If RJ's message holds several asks, list them in his order.
2. **Investigate (read-only).** Read the module's dated comments, `docs/db_schema_reference.md` and the related logs.
   Pull RJ's real accounts / NISS live and find the real cause. Measure how widespread it is. Try to disprove the
   obvious explanation (see "Investigate live" below). No code edits in this step.
3. **Brainstorm.** Give 2-3 ways to do it, each with its trade-off (risk, speed, files touched, effect on Overview
   cards / Case 4 exclusions / other menus). Recommend one. If there's only one sensible way, say so in a line.
4. **Plan.** For the chosen option: the files to change (new code in its own module), the SQL or logic change, how it
   will be verified live (which accounts, which before/after counts), and whether a restart will be needed.
5. **Confirm.** Show RJ the findings + options + plan and **wait for his OK before editing code**. Read-only
   investigation (step 2) needs no OK. If he already said exactly what to build, steps 3-4 can be one short message,
   but still wait for the OK.
6. **Implement.** Only what was agreed. If something new comes up mid-way that changes the plan, stop and go back to
   step 5 rather than widening the change silently.
7. **Verify.** Live: real before/after counts, with the actual output shown (Guardrails: evidence, not claims). Plus
   `tools/smoke_check.py` when Python or the static files changed.
8. **Document + hand over.** Module / JS header comment, DEVELOPMENT_NOTES section, log in `ScriptGen\logs\`,
   and `docs/memory/` (see "Documentation convention"), then the **Restart needed** / **Ctrl+F5** line.

Scale: a one-line fix is a short message covering steps 1-5 and then the change. A big change (more than ~5 files
or a new menu) is the point to suggest `/harness`, which runs the same loop with separate plan / build / review roles.

## The standing habit: review the OUC schema first

Before writing a query, a filter, or a status/type constant that touches any
`GCCOM_*`, `GCCB_*`, or `GCGT_*` table, check `docs/db_schema_reference.md`
first. It's a cached snapshot (table list, FK graph, full column dump) built
from `INFORMATION_SCHEMA`/`sys.foreign_keys` so this doesn't need re-querying
every round. If the reference doesn't have what's needed (a lookup table's
code values, an index, a row-count estimate), confirm it LIVE against the
real tunnel DB (see below) — never guess a status code or column name. This
is the single most consistent thing RJ asks for across rounds, whether or not
he says it that turn.

### Join hints RJ has given (keep, reuse)
- Reading anomalies -> reading (RJ, 2026-10-06): link `GCGT_RE_ANOMALOUS`
  to a reading through `RE_ANOMALY_SET.ID_READING` ("in the future you can
  link it with re_anomaly_set.id_reading"). Not needed for DOUBLE ITB today
  (the GCGT_RE_ANOMALOUS step there was reverted).

## Investigate live before writing code

RJ gives a business rule in his own words, often with a real account number
("check account 1059650711…", "account 342702..."). The pattern every round:

1. Pull that account's actual rows live via the app's own DB access — never
   invent what the data probably looks like.
2. Find the real mechanism behind the symptom (e.g. `END_DATE` carrying a
   non-midnight time-of-day while `BILLING_DATE` is always midnight — found
   by comparing raw rows, not by guessing).
3. Quantify how widespread it is (a % over a real sample) before deciding
   whether it's a one-off or a systemic bug worth a general fix.
4. Before committing to a fix, actively try to disprove the obvious
   alternative explanation (e.g. the "Rate lags a period" hypothesis was
   tested against 14 other accounts and rejected) rather than pattern-
   matching to an existing rule and moving on.
5. Report real before/after counts from the live data, not "should be
   fixed."

There is no local test DB and no mocking. Every `app/core/*.py` query is
validated by actually running it (or the raw SQL equivalent) against the
tunnel DB via the app's own `/api/query/run` endpoint, from a browser session
already authenticated into the running app. `mcp__workspace__bash` /
pytest are NOT used for SQL validation — the shell sandbox can't reach the
tunnel DB, only the app's own Windows process can.

## Standing rule: always say whether a restart is needed (RJ, 2026-09-30)

"always tell me if i need to restart like before". End every change with
an explicit line: **Restart needed** (any change to Python - web/server.py,
app/core/*, web/*.py - the server doesn't auto-reload) or **No restart,
just refresh (Ctrl+F5)** (only web/static files changed).

## Standing rule: always run the unit tests (RJ, 2026-09-30)

STOPPED - RJ, 2026-09-30 (later same day): "just do your usual test, no
need for the unit test". Don't run pytest by default any more; keep the
usual verification (live-checking queries / the running app via
`/api/query/run` and the browser). Earlier the same day he had asked for
unit tests by default "just stop when i say" - this is that stop.

## Guardrails - every session (RJ, 2026-11-22)

Short rules that apply to all work, big or small. The full plan/build/review workflow is
opt-in only: `/harness` (`.claude/skills/harness/`), Opus plans + reviews, Sonnet builds in a worktree.

- Don't commit to `main` unless RJ asks. `/harness` work stays on `feat/<id>` until RJ approves
  the squash-merge. The guard hook (`.claude/hooks/guard.py`) blocks main commits without
  `[approved-by-RJ]`, plus rm -rf / force-push / reset --hard / download-into-shell.
  Don't work around a block - stop and ask.
- Evidence, not claims: only say a check passed when you show its real output (live query
  counts, command output + exit code). The usual live verification counts.
- Never edit, weaken or delete a test or check to make it pass without RJ's OK.
- Same error twice -> stop, show the raw error, ask RJ. No third blind attempt.
- Big change (more than ~5 files, or a new menu) -> suggest `/harness`; don't start it unasked.
- Repeat mistakes go in `.claude/rules/learned_patterns.md` (one line, only on the second time).

## Code shape

- `app/core/*.py` modules are pure logic: they build SQL text and never
  execute anything themselves. `web/server.py` (or the desktop app) is the
  only thing that calls `app/db/mssql.py` to actually run a query.
- `run_web.py` runs uvicorn WITHOUT `reload=True`. Any Python change needs a
  manual process restart before it's live — static HTML/CSS/JS serves fresh
  every request, but `.py` changes don't take effect until restarted. The
  `/api/server-info` route (returns `{started_at, pid}`) confirms whether a
  restart actually picked up the change.
- RJ gives explicit permission to optimize a query he supplies, as long as
  the result is provably identical — always state the equivalence reasoning
  (e.g. "GROUP BY already partitions by period with no cross-period
  contamination, so widening one hardcoded period to an IN(...) list is
  the same as unioning one run per period") rather than just asserting it.
- SQL literals go through `format_sql_literal` — it must emit plain
  (non-`N'...'`) string literals for varchar columns, or comparisons
  silently lose their index via an implicit `CONVERT()`. This has bitten
  a real round before; don't reintroduce `N'...'`.
- A date-range comparison on a possibly-non-midnight datetime column should
  leave the OTHER side of the join (the always-midnight column, e.g.
  `BILLING_DATE`) un-wrapped — `CAST()` only the side that needs it, so any
  index on the untouched column stays sargable.

## Documentation convention

Every round that changes real behavior gets these write-ups, in order:
1. A dated comment block in the `app/core/*.py` module itself (RJ's own
   words quoted where he gave one), explaining the business rule and why —
   this is the primary record, since the next round's investigation starts
   by reading it. (Front-end-only rounds: the header comment of the new
   `web/static/sg-<feature>.js` / page JS file instead.)
2. A dated `### ...` section appended to `docs/DEVELOPMENT_NOTES.md`. Since
   2026-12-09 `README.md` is the GitHub landing page - don't append round
   sections to it.
3. A dated log file `ScriptGen\logs\<yyyy-mm-dd>_<topic>.md` (outer folder,
   per the workspace CLAUDE.md).
4. **Memory (RJ 2026-12-10: "do this for all future")** - the project memory
   lives in the repo at `docs/memory/`: a dated round entry at the top of the
   round record in `docs/memory/scriptgen_architecture.md`, a one-line entry
   under "Rounds" in `docs/memory/MEMORY.md`, and the "Open items" /
   "Lessons" lists kept current. Not `mcp__memory`, and not Claude's own
   `.claude` folder (sessions can't reach it - that is how the old memory
   was lost).

Skip none of them, even for a "just a query fix" round — the module
comment in particular is what keeps the next round from re-discovering the
same bug from scratch.

**Start of every session:** read `docs/memory/MEMORY.md` (and
`scriptgen_architecture.md` when the task touches an area listed there)
before investigating.

## Bill Issuance Validator: Case 4 "Unclassified" must reflect every case change

RJ, 2026-09-14, after New Contract Match (a same-tab addition to Case 1) shipped without this:
"was this new rule considered in case for unclassified?" It hadn't been — a real gap that shipped
and had to be caught reactively.

Case 4's `bill_issuance_case4_detect` (in `web/server.py`) doesn't re-derive Case 1/2/3's own
business rules — it calls each case's own query builder directly (unlimited, `limit=None`) and
unions their account-ID sets into `excluded_ids`, so "Unclassified" only shows accounts none of the
other cases already explain. **This exclusion list does not update itself.** Any change to what
Case 1, 2, or 3 detect — a new sub-pattern (like New Contract Match), a tightened filter, a new
numbered Case — needs its account set manually added to (or adjusted in) `excluded_ids`, or
Unclassified silently starts showing accounts another case already covers (or stops excluding ones
it shouldn't).

**Standing rule: before finishing any round that changes Bill Issuance Validator detection logic
in any case (1, 2, 3, or a future one), explicitly check whether Case 4's exclusion list needs the
same change — and say so even if the answer is "no change needed," rather than leaving it for RJ
to ask.** This applies to every kind of change: a new detection pattern, a tightened/loosened
filter on an existing one, or a bug fix that changes which accounts a case matches.

## Communication style

RJ's messages are terse, dense, and often arrive as one run-on paragraph
covering several asks at once — read the whole thing before starting, since
the ordering of sub-asks in the message is usually the intended execution
order (e.g. "do X, then once done, do Y" really does mean sequence, not
"pick whichever"). He gives exact literal SQL when he has it — translate it
faithfully first, confirm the semantics live, and only then optimize. He
also drops real account numbers/IDs as the actual spec for a bug fix — those
are test cases to live-verify against, not illustrative examples to
paraphrase.

## Standing rule: new code goes in its own module (RJ, 2026-12-10)

`web/server.py` (~8,000 lines) and `web/static/app.js` (~14,600 lines) are too big to keep growing. When RJ
approved "implement all" on the improvement list, the agreed approach for splitting them was **not** a big-bang
rewrite but this rule: **new features go in their own file, not into those two.**

- Back end: a new `web/<feature>.py` holding the logic (see `web/security.py`, `web/conn_share.py`,
  `web/diagnostics.py`, `web/thresholds.py`, `web/usage_prefs.py`); `server.py` only gets the thin route that calls it.
- Front end: a new `web/static/sg-<feature>.js` (+ `.css`) loaded from `index.html` after `app.js`
  (see `sg-ops.js`, `sg-thresholds.js`); `app.js` only gets a hook when it genuinely has to.
- When touching an old area anyway, it is fine to move that piece out - but never as a separate risky refactor.

## Tools

- `python tools/smoke_check.py` - no-database sanity pass (SQL builders parse, endpoint-owner prefixes match routes,
  static files exist, everything compiles). Not a unit-test suite; RJ's standing rule is live-checking, so this is
  only the quick "did I break something obvious" step.
