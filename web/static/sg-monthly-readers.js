/* =====================================================================
   ScriptGen - Readings Hub > Monthly IBOS Reading (RJ 2026-12-21; tab first named "Monthly readers", renamed 16:29)
   RJ: "in the reading menu, create a new tab. Monthly readings from Readers. Here the main data will come from parsing the
   data of EWA_GCGT_RE_ROUTE_INTERFACE.unload data. so we begin with re_route table, and to know the billing period, we
   check the re_cycle. What i want is per billing period to get the reader and the meters he read, important also is the
   no read code and if it is estimated or no. the itinerary (ext_route_ref)." -> in Readings Hub, with the reader's comment.

   Flow: billing period (GET /api/monthly-readers/periods, newest first) -> POST /api/monthly-readers/summary
   (itineraries of the period; this file adds them up per reader; 10-minute server cache, Scan / Refresh = fresh)
   -> click a reader or an itinerary -> POST /api/monthly-readers/meters (one row per reading in the Route App JSON).
   The meters card also searches the whole period (NISS / meter serial / itinerary ref / reading id / MP id).
   Back end: web/monthly_readers.py, SQL: app/core/monthly_readers.py (source tables, JSON shape, live numbers).
   RJ 2026-12-21 (16:46): "i want to see which month i filtered and add 2 new button. generate an excel report with good
   formatting ... all readings for that month, on 2nd tab. and first tab will be summary per reader" -> month banner + the
   month in the card titles; "Excel report" (POST /api/monthly-readers/report.xlsx full=true: Summary per reader + All
   readings) and "Excel summary" (full=false) - web/monthly_reader_report.py.
   Read only. Loaded after app.js + sg-std.js (uses api, escapeHtml, showToast, sgStd).
   ===================================================================== */
(function () {
  const $id = (id) => document.getElementById(id);
  const root = document.querySelector('#page-readingshub .da-subpage[data-rdisc-sub="monthly"]');
  if (!root) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString());
  const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : "-");
  const day = (s) => (s ? String(s).slice(0, 10) : "");
  const dtm = (s) => (s ? String(s).slice(0, 16).replace(/ 00:00$/, "") : "");
  const ROUTE_STATUS = {
    RUSTA00001: "Scheduled", RUSTA00002: "Being read", RUSTA00003: "Generated", RUSTA00005: "Closed",
    RUSTA00007: "Partially read", RUSTA00009: "In generation", RUSTA00010: "In generation BOS", RUSTA00015: "Downloaded",
    RUSTA00016: "Pending validation", RUSTA00017: "Reassigned", RUSTA00018: "Pending iBOS / batch validation",
  };
  const routeStatus = (c) => (c ? `<span class="sg-pill" data-tone="${c === "RUSTA00005" ? "ok" : c === "RUSTA00016" ? "warn" : "neutral"}" title="${esc(c)}">${esc(ROUTE_STATUS[c] || c)}</span>` : "");
  const yes = (b, tone) => (b ? `<span class="sg-pill" data-tone="${tone}">Yes</span>` : `<span class="mrd-no">No</span>`);

  const S = {
    inited: false, periods: [], data: null, view: "readers", sort: { readers: ["reader_name", 1], itins: ["ext_ref", 1] },
    sel: null,            // {kind: "reader"|"route"|"search", id, label}
    meters: null,         // {columns, rows}
    mk: "", busy: false, mbusy: false,
  };

  const curPeriod = () => S.periods.find((p) => p.id === Number($id("mrd-period").value)) || null;
  const monthName = () => (S.data && S.periods.find((p) => p.id === S.data.period_id)?.name) || curPeriod()?.name || "";
  function showMonth() {
    const p = curPeriod(), box = $id("mrd-month");
    $id("mrd-sum-title").textContent = p ? `Readers of ${p.name}` : "Readers of the period";
    if (!p) { box.hidden = true; return; }
    const t = S.data?.period_id === p.id ? S.data.totals : null;
    box.hidden = false;
    if (!t) {   // only claim a month once its numbers are on screen
      $id("mrd-sum-title").textContent = `Loading ${p.name}…`;
      box.innerHTML = `<span class="mrd-month-ico">⏳</span><span class="mrd-month-name">${esc(p.name)}</span><span class="mrd-month-sub">loading…</span>`;
      return;
    }
    box.innerHTML = `<span class="mrd-month-ico">📅</span><span class="mrd-month-name">${esc(p.name)}</span>` +
      `<span class="mrd-month-sub">Billing period ${esc(p.id)} · ${fmt(t ? t.itineraries : p.itineraries)} itineraries · ${fmt(t ? t.readers : p.readers)} readers` +
      `${p.last_unload ? ` · last unload ${esc(day(p.last_unload))}` : ""}</span>`;
  }

  // ---------------- periods + summary ----------------
  async function init() {
    if (S.inited) return;
    S.inited = true;
    const sel = $id("mrd-period");
    try {
      const r = await api("/api/monthly-readers/periods");
      S.periods = r.periods || [];
      sel.innerHTML = S.periods.length
        ? S.periods.map((p) => `<option value="${p.id}">${esc(p.name)} · ${fmt(p.itineraries)} itineraries · ${fmt(p.readers)} readers</option>`).join("")
        : `<option value="">No Route App unloads found</option>`;
      if (S.periods.length) loadSummary(false);
    } catch (err) {
      S.inited = false;
      sel.innerHTML = `<option value="">Could not load periods</option>`;
      $id("mrd-meta").textContent = err.message || "Could not load the billing periods.";
    }
  }

  async function loadSummary(fresh) {
    const pid = Number($id("mrd-period").value);
    if (!pid) return;
    // RJ 2026-12-21 fix: a month picked while another month is loading used to be ignored (banner showed the new month,
    // KPIs the old one) - now it is queued and loaded as soon as the running scan ends.
    if (S.busy) { S.again = { fresh: !!fresh || !!S.again?.fresh }; return; }
    S.busy = true;
    const btn = $id("mrd-detect-btn");
    btn.disabled = true;
    S.data = null;
    showMonth();
    reportButtons();
    $id("mrd-meta").textContent = "Reading the Route App unloads of the period…";
    const t0 = performance.now();
    try {
      const d = await api("/api/monthly-readers/summary", { method: "POST", body: { period_id: pid, fresh: !!fresh } });
      S.data = d;
      showMonth();
      clearMeters(`Click a reader or an itinerary above, or search the whole period.`);
      renderKpis();
      renderCodes();
      renderSummary();
      const p = S.periods.find((x) => x.id === pid);
      sgStd.scanMeta($id("mrd-meta"), {
        rows: d.itineraries.length, elapsedMs: d.cached ? null : performance.now() - t0,
        note: `${p ? p.name : pid}${d.cached ? ` · from cache (scanned ${String(d.scanned_at || "").slice(11, 16)}) - Scan to re-read` : ""}`,
      });
    } catch (err) {
      $id("mrd-meta").textContent = err.message || "Scan failed.";
    } finally {
      S.busy = false; btn.disabled = false; reportButtons();
      const again = S.again; S.again = null;
      if (again || (S.data && S.data.period_id !== Number($id("mrd-period").value))) loadSummary(again ? again.fresh : false);
    }
  }

  // ---------------- Excel report (2 buttons) ----------------
  function reportButtons() {
    const ok = !!S.data && !S.busy && !S.rbusy;
    $id("mrd-report-btn").disabled = !ok;
    $id("mrd-report-sum-btn").disabled = !ok;
  }
  async function report(full) {
    const p = S.data && S.periods.find((x) => x.id === S.data.period_id);   // the month on screen
    if (!p || S.rbusy) return;
    S.rbusy = true; reportButtons();
    const btn = $id(full ? "mrd-report-btn" : "mrd-report-sum-btn");
    const label = btn.textContent, t0 = Date.now();
    const tick = setInterval(() => { btn.textContent = `${full ? "Building report" : "Building summary"}… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const resp = await fetch("/api/monthly-readers/report.xlsx", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ period_id: p.id, full }) });
      if (!resp.ok) {
        const b = await resp.json().catch(() => ({}));
        throw new Error(resp.status === 404 || resp.status === 405 ? "The report is new - restart ScriptGen once to load it." : (b.detail || `Report failed (HTTP ${resp.status})`));
      }
      const name = (resp.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/)?.[1]
        || `Monthly_IBOS_Reading_${p.name.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/ +/g, "_")}.xlsx`;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await resp.blob()); a.download = name;
      HTMLAnchorElement.prototype.click.call(a);
      setTimeout(() => URL.revokeObjectURL(a.href), 3000);
      showToast(`${full ? "Excel report" : "Excel summary"} ready - ${p.name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      clearInterval(tick); btn.textContent = label; S.rbusy = false; reportButtons();
    }
  }
  $id("mrd-report-btn").addEventListener("click", () => report(true));
  $id("mrd-report-sum-btn").addEventListener("click", () => report(false));

  function renderKpis() {
    const t = S.data.totals;
    sgStd.kpis($id("mrd-kpis"), [
      { label: "Readers", value: t.readers, sub: `${fmt(t.itineraries)} itineraries`, tone: "info" },
      { label: "Meters", value: t.meters, sub: `${fmt(t.readings)} readings sent`, tone: "neutral" },
      { label: "Read", value: t.read, sub: `${pct(t.read, t.readings)} of readings have a value`, tone: "ok" },
      { label: "No-read", value: t.no_read, sub: `${pct(t.no_read, t.readings)} with a no-read code`, tone: t.no_read ? "warn" : "ok" },
      { label: "Estimated", value: t.estimated, sub: `${pct(t.estimated, t.readings)} flagged estimated`, tone: t.estimated ? "bad" : "ok" },
      { label: "Self-read", value: t.self_read, sub: `${pct(t.self_read, t.readings)} self-read`, tone: "neutral" },
    ]);
  }

  function renderCodes() {
    const box = $id("mrd-nrc");
    const codes = S.data.no_read_codes || [];
    box.hidden = !codes.length;
    box.innerHTML = `<span class="mrd-chips-label">No-read codes</span>` + codes.map((c) =>
      `<span class="mrd-chip" title="${esc(c.code)} · ${fmt(c.estimated)} estimated">${esc(c.name || c.code)} <b>${fmt(c.readings)}</b></span>`).join("");
  }

  // ---------------- summary table (by reader / by itinerary) ----------------
  const COLS = {
    readers: [
      ["reader_name", "Reader", (r) => `<b>${esc(r.reader_name || "(no reader)")}</b>`],
      ["reader_code", "Code", (r) => esc(r.reader_code)],
      ["itineraries", "Itineraries", (r) => fmt(r.itineraries), "num"],
      ["meters", "Meters", (r) => fmt(r.meters), "num"],
      ["readings", "Readings", (r) => fmt(r.readings), "num"],
      ["read", "Read", (r) => fmt(r.read), "num"],
      ["no_read", "No-read", (r) => fmt(r.no_read), "num"],
      ["estimated", "Estimated", (r) => fmt(r.estimated), "num"],
      ["self_read", "Self-read", (r) => fmt(r.self_read), "num"],
      ["pct_read", "% read", (r) => pct(r.read, r.readings), "num"],
      ["last_unload", "Last unload", (r) => day(r.last_unload)],
      ["errors", "Process errors", (r) => (r.errors ? `<span class="sg-pill" data-tone="bad">${fmt(r.errors)}</span>` : "0"), "num"],
    ],
    itins: [
      ["ext_ref", "Itinerary", (r) => `<b>${esc(r.ext_ref || r.route_id)}</b>`],
      ["route_desc", "Description", (r) => esc(r.route_desc)],
      ["reader_name", "Reader", (r) => esc(r.reader_name || "")],
      ["route_status", "Route status", (r) => routeStatus(r.route_status)],
      ["unload_date", "Unloaded", (r) => day(r.unload_date)],
      ["meters", "Meters", (r) => fmt(r.meters), "num"],
      ["readings", "Readings", (r) => fmt(r.readings), "num"],
      ["read", "Read", (r) => fmt(r.read), "num"],
      ["no_read", "No-read", (r) => fmt(r.no_read), "num"],
      ["estimated", "Estimated", (r) => fmt(r.estimated), "num"],
      ["self_read", "Self-read", (r) => fmt(r.self_read), "num"],
      ["pct_read", "% read", (r) => pct(r.read, r.readings), "num"],
      ["process_error", "Process error", (r) => (r.process_error ? `<span class="sg-pill" data-tone="bad">Yes</span>` : ""), ""],
    ],
  };
  const sortVal = (r, k) => (k === "pct_read" ? (r.readings ? r.read / r.readings : -1) : r[k]);

  function summaryRows() {
    const list = S.view === "readers" ? S.data.readers : S.data.itineraries;
    const terms = sgStd.terms($id("mrd-filter"));
    const rows = list.filter((r) => sgStd.matches(terms, [r.reader_name, r.reader_code, r.ext_ref, r.route_desc, r.route_id]));
    const [k, dir] = S.sort[S.view];
    rows.sort((a, b) => {
      const x = sortVal(a, k), y = sortVal(b, k);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true })) * dir;
    });
    return { rows, total: list.length };
  }

  function renderSummary() {
    if (!S.data) return;
    const cols = COLS[S.view];
    const [sk, sd] = S.sort[S.view];
    const tbl = $id("mrd-sum-table");
    tbl.querySelector("thead tr").innerHTML = cols.map(([k, label, , cls]) =>
      `<th class="${cls || ""} mrd-sortable" data-mrd-sort="${k}">${esc(label)}${k === sk ? (sd > 0 ? " ▲" : " ▼") : ""}</th>`).join("");
    const { rows, total } = summaryRows();
    const idKey = S.view === "readers" ? "reader_id" : "route_id";
    const selKind = S.view === "readers" ? "reader" : "route";
    tbl.querySelector("tbody").innerHTML = rows.map((r) =>
      `<tr class="mrd-row${S.sel && S.sel.kind === selKind && S.sel.id === r[idKey] ? " is-selected" : ""}" data-mrd-id="${esc(r[idKey] ?? "")}">` +
      cols.map(([, , cell, cls]) => `<td class="${cls || ""}">${cell(r)}</td>`).join("") + "</tr>").join("") ||
      `<tr><td colspan="${cols.length}" class="hint-text">No rows.</td></tr>`;
    $id("mrd-shown").textContent = `${fmt(rows.length)} of ${fmt(total)} ${S.view === "readers" ? "readers" : "itineraries"} shown · click a row for its meters`;
  }

  // ---------------- meters ----------------
  function clearMeters(msg) {
    S.sel = null; S.meters = null;
    $id("mrd-meters-title").textContent = monthName() ? `Meters · ${monthName()}` : "Meters";
    $id("mrd-meters-meta").textContent = msg || "";
    $id("mrd-mfilter-row").hidden = true;
    const t = $id("mrd-meters-table");
    t.querySelector("thead tr").innerHTML = "";
    t.querySelector("tbody").innerHTML = "";
  }

  async function loadMeters(sel) {
    const pid = Number($id("mrd-period").value);
    if (!pid || S.mbusy) return;
    S.mbusy = true;
    S.sel = sel;
    renderSummary();
    $id("mrd-meters-title").textContent = `Meters - ${sel.label} · ${monthName()}`;
    $id("mrd-meters-meta").textContent = sel.kind === "search" ? "Searching the whole period…" : "Loading…";
    const body = { period_id: pid };
    if (sel.kind === "reader") body.reader_id = sel.id;
    if (sel.kind === "route") body.route_id = sel.id;
    if (sel.kind === "search") body.inputs = sel.inputs;
    const t0 = performance.now();
    try {
      const d = await api("/api/monthly-readers/meters", { method: "POST", body });
      const ci = Object.fromEntries(d.columns.map((c, i) => [c, i]));
      S.meters = { rows: d.rows.map((r) => Object.fromEntries(Object.entries(ci).map(([c, i]) => [c, r[i]]))) };
      fillCodeFilter();
      $id("mrd-mfilter-row").hidden = false;
      renderMeters();
      sgStd.scanMeta($id("mrd-meters-meta"), {
        rows: d.total, elapsedMs: performance.now() - t0,
        note: (sel.kind === "search" ? sgStd.scopeNote(d.searched) : "") + (d.truncated ? ` · first ${fmt(d.rows.length)} shown - narrow the search` : ""),
      });
    } catch (err) {
      $id("mrd-meters-meta").textContent = err.message || "Could not load the meters.";
    } finally { S.mbusy = false; }
  }

  function fillCodeFilter() {
    const sel = $id("mrd-mnrc");
    const counts = {}, names = {};
    S.meters.rows.forEach((r) => { if (r.nrc) { counts[r.nrc] = (counts[r.nrc] || 0) + 1; names[r.nrc] = r.nrc_name || r.nrc; } });
    sel.innerHTML = `<option value="">Any no-read code</option>` + Object.keys(counts).sort((a, b) => counts[b] - counts[a]).map((c) =>
      `<option value="${esc(c)}">${esc(names[c])} (${fmt(counts[c])})</option>`).join("");
  }

  const MCOLS = [
    ["Itinerary", (r) => esc(r.ext_ref || r.route_id)],
    ["Seq", (r) => fmt(r.read_seq), "num"],
    ["Reader", (r) => esc(r.reader_name || ""), "", "multi"],
    ["Meter", (r) => `<b>${esc(r.serial || "")}</b>`],
    ["NISS", (r) => esc(r.niss || "")],
    ["MP", (r) => esc(r.mp_id ?? "")],
    ["Reading id", (r) => esc(r.reading_id ?? "")],
    ["Value", (r) => (r.value === null || r.value === undefined ? "" : fmt(r.value)), "num"],
    ["Reading date", (r) => dtm(r.reading_date)],
    ["No-read code", (r) => (r.nrc ? `<span class="sg-pill" data-tone="warn" title="${esc(r.nrc)}">${esc(r.nrc.replace(/^NRDCOD/, ""))}</span>` : "")],
    ["No-read reason", (r) => esc(r.nrc_name || "")],
    ["Estimated", (r) => yes(r.estimated, "bad")],
    ["Self-read", (r) => yes(r.self_read, "info")],
    ["Zero cons.", (r) => (r.zero_cons ? `<span class="sg-pill" data-tone="neutral">Yes</span>` : "")],
    ["Tries", (r) => fmt(r.tries), "num"],
    ["Comment", (r) => (r.comments ? `<span class="mrd-comment" dir="auto" title="${esc(r.comments)}">${esc(r.comments)}</span>` : "")],
  ];

  function meterRows() {
    const terms = sgStd.terms($id("mrd-mfilter"));
    const code = $id("mrd-mnrc").value;
    return S.meters.rows.filter((r) =>
      (!S.mk || (S.mk === "read" && r.value !== null && r.value !== undefined) || (S.mk === "noread" && r.nrc) ||
        (S.mk === "est" && r.estimated) || (S.mk === "self" && r.self_read)) &&
      (!code || r.nrc === code) &&
      sgStd.matches(terms, [r.niss, r.serial, r.ext_ref, r.mp_id, r.reading_id, r.nrc, r.nrc_name, r.comments, r.reader_name]));
  }

  function renderMeters() {
    if (!S.meters) return;
    const multi = S.sel?.kind !== "reader";
    const cols = MCOLS.filter((c) => multi || c[3] !== "multi");
    const tbl = $id("mrd-meters-table");
    tbl.querySelector("thead tr").innerHTML = cols.map(([label, , cls]) => `<th class="${cls || ""}">${esc(label)}</th>`).join("");
    const rows = meterRows();
    const LIMIT = 5000;
    tbl.querySelector("tbody").innerHTML = rows.slice(0, LIMIT).map((r) =>
      `<tr${r.estimated ? ' class="mrd-est"' : ""}>` + cols.map(([, cell, cls]) => `<td class="${cls || ""}">${cell(r)}</td>`).join("") + "</tr>").join("") ||
      `<tr><td colspan="${cols.length}" class="hint-text">No rows match the filters.</td></tr>`;
    $id("mrd-mshown").textContent = `${fmt(rows.length)} of ${fmt(S.meters.rows.length)} rows shown` + (rows.length > LIMIT ? ` (first ${fmt(LIMIT)} drawn - filter to narrow)` : "");
  }

  // ---------------- events ----------------
  $id("mrd-period").addEventListener("change", () => loadSummary(false));
  $id("mrd-detect-btn").addEventListener("click", () => { if (!S.periods.length) { S.inited = false; init(); } else loadSummary(true); });
  sgStd.bindFilter($id("mrd-filter"), $id("mrd-filter-count"), renderSummary);
  sgStd.bindFilter($id("mrd-mfilter"), $id("mrd-mfilter-count"), renderMeters);
  $id("mrd-mnrc").addEventListener("change", renderMeters);

  root.addEventListener("click", (e) => {
    const v = e.target.closest("[data-mrd-view]");
    if (v) {
      S.view = v.dataset.mrdView;
      root.querySelectorAll("[data-mrd-view]").forEach((b) => b.classList.toggle("is-active", b === v));
      renderSummary();
      return;
    }
    const th = e.target.closest("[data-mrd-sort]");
    if (th) {
      const k = th.dataset.mrdSort, cur = S.sort[S.view];
      S.sort[S.view] = [k, cur[0] === k ? -cur[1] : (COLS[S.view].find((c) => c[0] === k)?.[3] === "num" ? -1 : 1)];
      renderSummary();
      return;
    }
    const tr = e.target.closest("#mrd-sum-table tbody tr[data-mrd-id]");
    if (tr && S.data) {
      const id = tr.dataset.mrdId === "" ? null : Number(tr.dataset.mrdId);
      if (S.view === "readers") {
        const r = S.data.readers.find((x) => x.reader_id === id);
        if (id == null) { showToast("These itineraries have no reader - open them from By itinerary.", true); return; }
        loadMeters({ kind: "reader", id, label: `${r?.reader_name || id}${r?.reader_code ? ` (${r.reader_code})` : ""}` });
      } else {
        const r = S.data.itineraries.find((x) => x.route_id === id);
        loadMeters({ kind: "route", id, label: `itinerary ${r?.ext_ref || id}${r?.reader_name ? ` · ${r.reader_name}` : ""}` });
      }
      return;
    }
    const mk = e.target.closest("[data-mrd-mk]");
    if (mk) {
      S.mk = mk.dataset.mrdMk;
      root.querySelectorAll("[data-mrd-mk]").forEach((b) => b.classList.toggle("is-active", b === mk));
      renderMeters();
      return;
    }
    if (e.target.closest("#mrd-mclear")) {
      S.mk = ""; $id("mrd-mfilter").value = ""; $id("mrd-mfilter-count").textContent = ""; $id("mrd-mnrc").value = "";
      root.querySelectorAll("[data-mrd-mk]").forEach((b) => b.classList.toggle("is-active", !b.dataset.mrdMk));
      renderMeters();
    }
  });

  function search() {
    const raw = $id("mrd-find").value.trim();
    if (!raw) { showToast("Type a NISS, meter serial, itinerary, reading id or MP id first.", true); return; }
    if (!Number($id("mrd-period").value)) { showToast("Pick a billing period first.", true); return; }
    const n = sgStd.terms($id("mrd-find")).length;
    loadMeters({ kind: "search", inputs: raw, id: null, label: `search · ${n} value${n === 1 ? "" : "s"}` });
  }
  $id("mrd-find-btn").addEventListener("click", search);
  $id("mrd-find").addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); search(); } });
  $id("mrd-find").addEventListener("input", () => {
    const n = sgStd.terms($id("mrd-find")).length;
    $id("mrd-find-count").textContent = n ? `${n} value${n === 1 ? "" : "s"} · Enter = search` : "Enter = search the whole period";
  });

  // ---------------- open: first time the tab shows ----------------
  const isShown = () => document.getElementById("page-readingshub")?.classList.contains("is-active") && root.classList.contains("is-active");
  document.addEventListener("click", (e) => {
    if (e.target.closest('.da-subnav-btn[data-rdisc-sub="monthly"], .nav-item[data-page="readingshub"], [data-rhub-tab="monthly"]')) {
      setTimeout(() => { if (isShown()) init(); }, 60);
    }
  });
  if (isShown()) init();
})();
