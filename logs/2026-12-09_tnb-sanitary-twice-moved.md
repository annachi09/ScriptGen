# 2026-12-09 - "TNB sanitary billed twice" moved to TNB Dashboard

RJ: "move it to TNB"

- index.html: removed the Sanitary subnav button; added TNB Dashboard **Case 7 · Sanitary billed twice**
  (`data-tnbd-sub="sanitarytwice"`); subpage moved into the TNB Dashboard section (after Case 6).
  Element ids (stt-*) unchanged.
- sanitarytnb2.js: auto-scan on first open now hooks `.da-subnav-btn[data-tnbd-sub="sanitarytwice"]`.
- app.js: Overview card moved to the TNB Dashboard group ("TNB · Sanitary billed twice",
  page tnbdashboard / sanitarytwice); query-log route -> tnbdashboard/sanitarytwice; Refresh map
  moved from sanitarystatus to tnbdashboard (also added the missing Case 6 continues -> #tnb6-detect-btn).
- server.py: Overview label "TNB Dashboard - Sanitary billed twice (not credited)". Endpoint path
  `/api/sanitary-status/tnb-twice/detect` and counter key `sanitarystatus_tnbtwice` kept (critical ticks keep working).
- Restart needed (server label + earlier sg16 server changes), then Ctrl+F5.
