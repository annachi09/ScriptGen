/* =====================================================================
   ScriptGen - Pending Bills (RJ 2026-12-10): "Create a new menu Pending bills Menu, inside we will show all pending
   bills, group by each billing period as main page, then can click the billing period and will show all accounts and
   bills, then i need explanation why it is still not billed ... we will build little by little".
   Design agreed on the canvas (3 screens), option B, Round 1 ("go"):
     main page   = pending bills per billing period, split by bill status (first-level reason), KPI cards + reason
                   chips filter the periods; from / to window (default Jan .. last month), bills that need no notice
                   (0007 / 0028 / 0010) left out unless ticked; Search = account numbers.
     period view = click a period: one row per bill (account, service, bill, status + why, notice temp row, amount,
                   dates), filters, Load estimates (RJ's Water_Estim / Elec_Estim), Export CSV.
   Round 2 (RJ 2026-12-10: "make like a graph for the main page, then the idea is to find the service without a bill, so
   tell how many service and which service has no bill and why no bill" + "check if there is reading for the service
   apply for water and ele only" -> "proceed"): the page now leads with the Water / Elec SERVICES that have no bill -
     main tab "Services with no bill" = stacked bar per period (by why | Water / Elec), "Why no bill" panel (click =
     filter, link to the menu that fixes it), table by period; KPI cards = services. Tab "Bills with no notice" = Round 1.
     period view tab "Services with no bill" = one row per service (account, NISS, service, reading, item to bill,
     pending billing anomaly, why, fix in), filters, Export CSV; tab "Bills with no notice" = Round 1 bill list.
   Back end: web/pending_bills.py (logic) + app/core/pending_bills.py (SQL), routes /api/pending-bills/*.
   Loaded after app.js and sg-std.js (uses api, escapeHtml, showToast, sgStd, HX_REFRESH, hxInstallRefreshButtons).
   ===================================================================== */
(function () {
  const PAGE = "pendingbills";
  const root = document.getElementById(`page-${PAGE}`);
  if (!root) return;
  const el = (id) => document.getElementById(id);
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString());
  const TONE = { ESTFAC0015: "s15", ESTFAC0012: "s12", ESTFAC0008: "s08", ESTFAC0007: "s07", ESTFAC0028: "s28",
    ESTFAC0010: "s10", ESTFAC0016: "s16", ESTFAC0031: "s31", ESTFAC0005: "s05" };
  const tone = (code) => TONE[code] || "sxx";
  const short = (code) => String(code || "").replace("ESTFAC", "");

  const st = { summary: null, statusFilter: null, period: null, detail: null, est: null, busy: false, detailStatus: "", detailService: "",
    svc: null, reasonFilter: null, chartMode: "why", mtab: "svc", dtab: "svc", sdetail: null, sReason: "", sService: "" };
  const SVC_COLOR = { Water: "#0ea5e9", Electricity: "#f59e0b" };

  // app.js api(): records the endpoint for "ℹ Query used" and pushes the summary into the Overview card
  // (SG_SCAN_COUNTERS "/api/pending-bills/summary" - exact path, so Refresh sends fresh in the body, not the URL).
  const call = (url, body) => api(url, body === undefined ? {} : { method: "POST", body });

  // ---------------- Find block: window + options ----------------
  function params() {
    const f = el("pbl-find");
    const mode = f?.dataset.mode || "all";
    return {
      from_ym: el("pbl-from")?.value || "", to_ym: el("pbl-to")?.value || "",
      include_no_notice: !!el("pbl-include-nonotice")?.checked,
      inputs: mode === "search" ? (f.querySelector(".sg-find-input")?.value || "") : "",
    };
  }

  async function loadPeriods() {
    try {
      const r = await call("/api/pending-bills/periods");
      const opts = r.periods.slice().reverse().map((p) => `<option value="${esc(p.ym)}">${esc(p.name)}</option>`).join("");
      for (const [id, def] of [["pbl-from", r.default.from], ["pbl-to", r.default.to]]) {
        const s = el(id); if (!s) continue;
        s.innerHTML = opts; s.value = def;
      }
    } catch (err) {
      showToast(`Pending Bills: could not load the billing periods - ${err.message}`, true);
    }
  }

  // ---------------- main page ----------------
  async function scan(fresh) {
    if (st.busy) return;
    st.busy = true;
    const btn = el(`${PAGE}-detect-btn`), meta = el("pbl-meta");
    if (btn) { btn.disabled = true; btn.dataset.label = btn.dataset.label || btn.textContent; btn.textContent = "Scanning… (up to ~1 min)"; }
    if (meta) meta.textContent = "Scanning the services and bills with no notice…";
    const p = { ...params(), fresh: !!fresh };
    // services (~15 s) and bills (~45 s) run side by side; the graph shows as soon as the services are in
    const svcP = call("/api/pending-bills/services", p).then((r) => {
      st.svc = r; st.reasonFilter = null; showMain(); renderSvc();
      if (meta) {
        sgStd.scanMeta(meta, { rows: r.total.services, elapsedMs: r.elapsed_ms, note: `${sgStd.scopeNote(r.searched)}${r.cached ? ` · from cache (${Math.round(r.age_s / 60)} min old - Refresh to rescan)` : ""}` });
        meta.textContent = meta.textContent.replace("row(s)", "service(s) with no bill");
      }
    });
    const billP = call("/api/pending-bills/summary", p).then((r) => { st.summary = r; st.statusFilter = null; renderMain(); renderSvcKpis(); });
    const res = await Promise.allSettled([svcP, billP]);
    const bad = res.filter((x) => x.status === "rejected");
    if (bad.length) {
      const msg = bad.map((x) => x.reason?.message || String(x.reason)).join(" · ");
      if (meta && !st.svc) meta.textContent = `Scan failed: ${msg}`;
      showToast(`Pending Bills: ${msg}`, true);
    }
    st.busy = false;
    if (btn) { btn.disabled = false; btn.textContent = btn.dataset.label || "Scan"; }
  }

  // ---------------- main page, tab "Services with no bill" (Round 2) ----------------
  function renderSvcKpis() {
    const r = st.svc; if (!r) return;
    const tot = r.total.services, w = r.total.by_service.Water || 0, e = r.total.by_service.Electricity || 0;
    const top = r.by_reason.slice().sort((a, b) => b.services - a.services)[0];
    const pct = (n) => (tot ? `${Math.round((n / tot) * 100)}%` : "");
    sgStd.kpis(el("pbl-kpis"), [
      { key: "", label: "Services with no bill", value: tot, sub: "Water + Electricity, per period", tone: "bad" },
      { key: "Water", label: "Water", value: w, sub: `${pct(w)} of the missing bills`, tone: "info" },
      { key: "Electricity", label: "Electricity", value: e, sub: `${pct(e)} of the missing bills`, tone: "warn" },
      { key: "", label: "Top reason", value: top ? top.label : "-", sub: top ? `${fmt(top.services)} services · ${pct(top.services)}` : "", tone: "neutral" },
      { key: "", label: "Pending accounts / bills", value: st.summary ? st.summary.total.accounts : "…",
        sub: st.summary ? `${fmt(st.summary.total.bills)} bills with no notice` : "bills scan still running", tone: "neutral" },
    ], { active: st.serviceFilter || null, onPick: (k) => { st.serviceFilter = k && st.serviceFilter !== k ? k : null; renderSvc(); } });
  }

  function renderSvc() {
    const r = st.svc; if (!r) return;
    renderSvcKpis();
    // why panel
    const tot = r.total.services || 0;
    el("pbl-why").innerHTML = r.by_reason.map((x) => {
      const pct = tot ? (x.services / tot) * 100 : 0;
      return `<button type="button" class="pbl-why-item${st.reasonFilter === x.code ? " is-active" : ""}" data-pbl-reason="${esc(x.code)}" style="--c:${esc(x.color)}" title="${esc(x.why)}">` +
        `<span class="pbl-why-top"><span><i class="pbl-sw2"></i>${esc(x.label)}</span><span><b>${fmt(x.services)}</b> <small>· ${pct.toFixed(0)}%</small></span></span>` +
        `<span class="pbl-why-bar"><span style="width:${pct.toFixed(1)}%"></span></span>` +
        `<span class="pbl-why-txt">${esc(x.why)}${x.fix_label ? ` · fix in <a href="#" data-pbl-fix="${esc(x.fix_page)}">${esc(x.fix_label)}</a>` : ""}</span></button>`;
    }).join("") || `<span class="hint-text">No Water / Electricity service is missing its bill in this window.</span>`;
    renderChart();
    renderSvcPeriods();
  }

  function periodValue(p) {
    if (st.reasonFilter) return p.by_reason[st.reasonFilter] || 0;
    if (st.serviceFilter) return p.by_service[st.serviceFilter] || 0;
    return p.services;
  }

  function renderChart() {
    const r = st.svc; const box = el("pbl-chart"); if (!r || !box) return;
    const list = r.periods;
    const max = Math.max(1, ...list.map(periodValue));
    const H = 260;
    const colors = Object.fromEntries(r.reasons.map((x) => [x.code, x.color]));
    const labels = Object.fromEntries(r.reasons.map((x) => [x.code, x.label]));
    box.innerHTML = list.map((p) => {
      let parts;
      if (st.chartMode === "svc" && !st.reasonFilter) {
        parts = Object.entries(p.by_service).filter(([k]) => !st.serviceFilter || k === st.serviceFilter).map(([k, v]) => [k, v, SVC_COLOR[k] || "#64748b", k]);
      } else {
        parts = r.reasons.map((x) => x.code).filter((c) => p.by_reason[c] && (!st.reasonFilter || c === st.reasonFilter))
          .map((c) => [c, p.by_reason[c], colors[c], labels[c]]);
        if (st.serviceFilter && !st.reasonFilter) parts = [[st.serviceFilter, p.by_service[st.serviceFilter] || 0, SVC_COLOR[st.serviceFilter], st.serviceFilter]];
      }
      const v = periodValue(p);
      const segs = parts.slice().reverse().map(([, n, c, l]) => `<span style="height:${((n / max) * H).toFixed(1)}px;background:${c}" title="${esc(l)}: ${fmt(n)}"></span>`).join("");
      const nm = String(p.name || "").replace(/^\d+-/, "");
      return `<button type="button" class="pbl-col" data-pbl-open-svc="${esc(p.id)}" title="${esc(p.name)} - ${fmt(v)} services · click to open">` +
        `<b>${fmt(v)}</b><span class="pbl-stack">${segs}</span><small>${esc(nm.slice(0, 3))} ${esc(nm.slice(-2))}</small></button>`;
    }).join("") || `<span class="hint-text">No data.</span>`;
    el("pbl-chart-legend").innerHTML = (st.chartMode === "svc" && !st.reasonFilter
      ? Object.entries(SVC_COLOR).map(([k, c]) => `<span><i style="background:${c}"></i>${esc(k)}</span>`)
      : r.reasons.filter((x) => r.by_reason.some((y) => y.code === x.code)).map((x) => `<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`)).join("");
    root.querySelectorAll("[data-pbl-chart-mode]").forEach((b) => b.classList.toggle("is-active", b.dataset.pblChartMode === st.chartMode));
    const f = st.reasonFilter ? labels[st.reasonFilter] : st.serviceFilter;
    el("pbl-chart-filter").textContent = f ? `Showing: ${f} · click it again to clear` : "Stacked by why · click a bar to open the period";
  }

  function renderSvcPeriods() {
    const r = st.svc;
    const q = sgStd.terms(el("pbl-svc-period-search"));
    const rows = r.periods.filter((p) => periodValue(p) > 0 && sgStd.matches(q, [p.name, p.id, p.ym])).slice().reverse();
    el("pbl-svc-periods-body").innerHTML = rows.map((p) => {
      const top = st.reasonFilter ? r.reasons.find((x) => x.code === st.reasonFilter) : p.top;
      const topN = p.by_reason[top.code] || 0;
      return `<tr class="pbl-row" data-pbl-open-svc="${esc(p.id)}" tabindex="0">` +
        `<td><b>${esc(p.name)}</b><div class="pbl-sub">${esc(p.id)}</div></td>` +
        `<td class="num"><b>${fmt(periodValue(p))}</b></td><td class="num">${fmt(p.by_service.Water || 0)}</td><td class="num">${fmt(p.by_service.Electricity || 0)}</td>` +
        `<td><span class="pbl-why-inline" style="--c:${esc(top.color)}"><i class="pbl-sw2"></i>${esc(top.label)} · ${p.services ? Math.round((topN / p.services) * 100) : 0}%</span></td>` +
        `<td class="num"><button type="button" class="btn-pill-sm">Open →</button></td></tr>`;
    }).join("") || `<tr><td colspan="6" class="hint-text">No period matches.</td></tr>`;
    el("pbl-svc-periods-count").textContent = `${rows.length} of ${r.periods.length} periods shown`;
  }

  function exportSvcPeriods() {
    const r = st.svc; if (!r) return;
    const codes = r.reasons.map((x) => x.code);
    const lines = [["Billing period", "ID_BILLING_PERIOD", "Services with no bill", "Water", "Electricity", ...r.reasons.map((x) => x.label)].map((v) => `"${v}"`).join(",")];
    r.periods.forEach((p) => lines.push([`"${p.name}"`, p.id, p.services, p.by_service.Water || 0, p.by_service.Electricity || 0, ...codes.map((c) => p.by_reason[c] || 0)].join(",")));
    download(`pending_bills_services_by_period_${r.window.from}_${r.window.to}.csv`, lines.join("\n"));
  }

  function statusTotals() {
    const m = {}; (st.summary?.by_status || []).forEach((s) => { m[s.code] = s; }); return m;
  }

  function renderMain() {
    const r = st.summary; if (!r) return;
    const s = statusTotals();
    const pct = (n) => (r.total.bills ? `${Math.round((n / r.total.bills) * 100)}%` : "");
    const periodsWithBills = r.periods.filter((p) => p.bills > 0);
    sgStd.kpis(el("pbl-bill-kpis"), [
      { key: "", label: "Pending accounts", value: r.total.accounts, sub: "active, no notice since", tone: "bad" },
      { key: "", label: "Pending bills", value: r.total.bills, sub: `${periodsWithBills.length} period(s) · oldest ${periodsWithBills[0]?.name || "-"}`, tone: "info" },
      { key: "ESTFAC0015", label: "Waiting other services", value: s.ESTFAC0015?.bills || 0, sub: `ESTFAC0015 · ${pct(s.ESTFAC0015?.bills || 0)}`, tone: "warn" },
      { key: "ESTFAC0012", label: "In invoicing, no notice", value: s.ESTFAC0012?.bills || 0, sub: `ESTFAC0012 · ${pct(s.ESTFAC0012?.bills || 0)}`, tone: "bad" },
      { key: "ESTFAC0008", label: "Never dispatched", value: s.ESTFAC0008?.bills || 0, sub: `ESTFAC0008 · ${pct(s.ESTFAC0008?.bills || 0)}`, tone: "info" },
    ], { active: st.statusFilter, onPick: pickStatus });

    el("pbl-chips").innerHTML = r.by_status.map((x) =>
      `<button type="button" class="pbl-chip${st.statusFilter === x.code ? " is-active" : ""}" data-pbl-status="${esc(x.code)}" title="${esc(x.why)}">` +
      `<i class="pbl-sw" data-t="${tone(x.code)}"></i>${esc(x.label)} · ${esc(short(x.code))} <b>${fmt(x.bills)}</b></button>`).join("") ||
      `<span class="hint-text">No pending bills in this window.</span>`;
    el("pbl-excluded-note").textContent = r.include_no_notice
      ? "Bills that need no notice (0007 cancelled, 0028 rebilled, 0010 claimed) are included."
      : "Bills that need no notice (0007 cancelled, 0028 rebilled, 0010 claimed) are left out - tick the box in Find to include them.";
    renderPeriods();
  }

  function pickStatus(code) {
    st.statusFilter = code && st.statusFilter !== code ? code : null;
    renderMain();
  }

  function renderPeriods() {
    const r = st.summary; const f = st.statusFilter;
    const q = sgStd.terms(el("pbl-period-search"));
    const rows = r.periods.filter((p) => (!f || p.by_status[f]) && sgStd.matches(q, [p.name, p.id, p.ym]));
    const body = rows.map((p) => {
      const bills = f ? p.by_status[f].bills : p.bills;
      const accounts = f ? p.by_status[f].accounts : p.accounts;
      const segs = Object.entries(p.by_status).sort((a, b) => b[1].bills - a[1].bills)
        .map(([c, v]) => `<span data-t="${tone(c)}" style="width:${((v.bills / p.bills) * 100).toFixed(2)}%" title="${esc(short(c))}: ${fmt(v.bills)}"></span>`).join("");
      const top = p.top ? `<span class="pbl-pill" data-t="${tone(p.top.code)}" title="${esc(p.top.why)}">${esc(p.top.label)} · ${Math.round(((p.by_status[p.top.code]?.bills || 0) / p.bills) * 100)}%</span>` : "";
      return `<tr class="pbl-row" data-pbl-period="${esc(p.id)}" tabindex="0">` +
        `<td><b>${esc(p.name)}</b><div class="pbl-sub">${esc(p.id)}</div></td>` +
        `<td class="num"><b>${fmt(accounts)}</b></td><td class="num">${fmt(bills)}</td>` +
        `<td><div class="pbl-bar">${segs}</div></td><td>${top}</td>` +
        `<td class="num"><button type="button" class="btn-pill-sm" data-pbl-open="${esc(p.id)}">Open →</button></td></tr>`;
    }).join("");
    el("pbl-periods-body").innerHTML = body || `<tr><td colspan="6" class="hint-text">No period matches.</td></tr>`;
    el("pbl-periods-foot").innerHTML = f || q.length ? "" :
      `<tr><td><b>Total</b></td><td class="num"><b>${fmt(r.total.accounts)}</b></td><td class="num"><b>${fmt(r.total.bills)}</b></td>` +
      `<td colspan="3" class="pbl-sub">distinct accounts - one account can be pending in several periods</td></tr>`;
    el("pbl-periods-count").textContent = `${rows.length} of ${r.periods.length} periods shown${f ? ` · ${short(f)} only` : ""}`;
  }

  function exportPeriods() {
    const r = st.summary; if (!r) return;
    const codes = r.by_status.map((s) => s.code);
    const lines = [["Billing period", "ID_BILLING_PERIOD", "Accounts", "Bills", ...codes].join(",")];
    r.periods.forEach((p) => lines.push([`"${p.name}"`, p.id, p.accounts, p.bills, ...codes.map((c) => p.by_status[c]?.bills || 0)].join(",")));
    download(`pending_bills_by_period_${r.window.from}_${r.window.to}.csv`, lines.join("\n"));
  }

  // ---------------- period view ----------------
  async function openPeriod(id, tab) {
    const p = st.summary?.periods.find((x) => String(x.id) === String(id)) || st.svc?.periods.find((x) => String(x.id) === String(id));
    if (!p) return;
    st.period = { id: p.id, name: p.name }; st.detail = null; st.est = null; st.sdetail = null;
    st.detailStatus = st.statusFilter || ""; st.detailService = ""; st.sReason = st.reasonFilter || ""; st.sService = st.serviceFilter || "";
    st.dtab = tab || st.mtab || "svc";
    showDetail();
    el("pbl-detail-title").textContent = `${p.name}`;
    el("pbl-detail-sub").textContent = `${p.id}`;
    setDtab(st.dtab);
  }

  function setDtab(tab) {
    st.dtab = tab;
    root.querySelectorAll("[data-pbl-dtab]").forEach((b) => b.classList.toggle("is-active", b.dataset.pblDtab === tab));
    el("pbl-dsvc").hidden = tab !== "svc"; el("pbl-dbills").hidden = tab !== "bills";
    if (tab === "svc" && !st.sdetail) loadSvcDetail();
    if (tab === "bills" && !st.detail) loadBillDetail();
  }

  async function loadSvcDetail() {
    const per = st.period; if (!per) return;
    el("pbl-sdetail-body").innerHTML = `<tr><td colspan="8" class="hint-text">Loading the services with no bill… (~15 s)</td></tr>`;
    try {
      const r = await call(`/api/pending-bills/services/${encodeURIComponent(per.id)}`, params());
      if (st.period !== per) return;
      st.sdetail = r;
      el("pbl-dtab-svc-n").textContent = fmt(r.services);
      el("pbl-sf-reason").innerHTML = `<option value="">All reasons</option>` + r.by_reason.map((x) => `<option value="${esc(x.code)}">${esc(x.label)} (${fmt(x.services)})</option>`).join("");
      el("pbl-sf-reason").value = st.sReason;
      el("pbl-sf-service").value = st.sService;
      renderSvcDetail();
    } catch (err) {
      el("pbl-sdetail-body").innerHTML = `<tr><td colspan="8" class="hint-text">Could not load: ${esc(err.message)}</td></tr>`;
    }
  }

  function svcDetailRows() {
    const r = st.sdetail; if (!r) return [];
    const q = sgStd.terms(el("pbl-sf-search"));
    return r.rows.filter((x) => (!st.sReason || x.reason.code === st.sReason) && (!st.sService || x.service === st.sService) &&
      sgStd.matches(q, [x.reference, x.niss, x.id_contracted_service, x.id_payment_form]));
  }

  function renderSvcDetail() {
    const r = st.sdetail; if (!r) return;
    sgStd.kpis(el("pbl-sdetail-kpis"), r.by_reason.slice(0, 5).map((x) => ({ key: x.code, label: x.label, value: x.services, sub: x.fix_label ? `fix in ${x.fix_label}` : "", tone: "neutral", tip: x.why })),
      { active: st.sReason || null, onPick: (k) => { st.sReason = k && st.sReason !== k ? k : ""; el("pbl-sf-reason").value = st.sReason; renderSvcDetail(); } });
    const rows = svcDetailRows(); const shown = rows.slice(0, 2000);
    el("pbl-sdetail-body").innerHTML = shown.map((x) => {
      const rd = x.read_status ? `${sgStd.pill(x.read_status)}<div class="pbl-sub">${esc((x.reading_date || "").slice(0, 10))} · ${esc(x.reading_type === "TIPTL00005" ? "direct connection" : "cycle")}</div>` : `<span class="pbl-sub">none in the period</span>`;
      const itb = x.itb_status ? `${sgStd.pill(x.itb_status)}<div class="pbl-sub">${esc(x.id_itb)}</div>` : `<span class="pbl-sub">none</span>`;
      const an = x.anomalous_status ? `${sgStd.pill(x.anomalous_status)}<div class="pbl-sub">since ${esc((x.anomaly_date || "").slice(0, 10))}</div>` : `<span class="pbl-sub">-</span>`;
      return `<tr><td><input type="checkbox" data-sg-id="${esc(x.id_contracted_service)}" aria-label="Select service ${esc(x.id_contracted_service)}"></td>` +
        `<td><b>${esc(x.reference)}</b><div class="pbl-sub">NISS ${esc(x.niss || "-")}</div></td>` +
        `<td><b>${esc(x.service)}</b><div class="pbl-sub">${esc(x.cs_status)} · CS ${esc(x.id_contracted_service)}</div></td>` +
        `<td>${rd}</td><td>${itb}</td><td>${an}</td>` +
        `<td><span class="pbl-why-inline" style="--c:${esc(x.reason.color)}"><i class="pbl-sw2"></i><b>${esc(x.reason.label)}</b></span><div class="pbl-why">${esc(x.reason.why)}</div></td>` +
        `<td>${x.reason.fix_page ? `<a href="#" data-pbl-fix="${esc(x.reason.fix_page)}">${esc(x.reason.fix_label)} →</a>` : "-"}</td></tr>`;
    }).join("") || `<tr><td colspan="8" class="hint-text">No service matches the filters.</td></tr>`;
    el("pbl-sdetail-count").textContent = `${fmt(rows.length)} of ${fmt(r.rows.length)} services shown${rows.length > shown.length ? " (first 2,000 drawn - Export CSV for all)" : ""}`;
  }

  function exportSvcDetail() {
    const rows = svcDetailRows(); if (!rows.length) return;
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const head = ["Account", "ID_PAYMENT_FORM", "NISS", "Service", "ID_CONTRACTED_SERVICE", "Service status", "ID_READING", "READ_STATUS", "READING_TYPE", "READING_DATE",
      "ID_ITEM_TO_BILL", "ITB status", "ID_ANOMALOUS", "Anomaly status", "Anomaly date", "Why", "Fix in"];
    const lines = [head.join(",")].concat(rows.map((x) => [x.reference, x.id_payment_form, x.niss, x.service, x.id_contracted_service, x.cs_status, x.id_reading,
      x.read_status, x.reading_type, x.reading_date, x.id_itb, x.itb_status, x.id_anomalous, x.anomalous_status, x.anomaly_date, x.reason.label, x.reason.fix_label].map(q).join(",")));
    download(`pending_bills_services_${st.period?.id}.csv`, lines.join("\n"));
  }

  async function loadBillDetail() {
    const per = st.period; if (!per) return;
    el("pbl-detail-body").innerHTML = `<tr><td colspan="10" class="hint-text">Loading the bills… (~45 s)</td></tr>`;
    try {
      const r = await call(`/api/pending-bills/period/${encodeURIComponent(per.id)}`, params());
      if (st.period !== per) return;
      st.detail = r;
      el("pbl-dtab-bills-n").textContent = fmt(r.bills);
      const svc = [...new Set(r.rows.map((x) => x.service || `Service ${x.service_id}`))].sort();
      el("pbl-f-service").innerHTML = `<option value="">All services</option>` + svc.map((s) => `<option>${esc(s)}</option>`).join("");
      el("pbl-f-status").innerHTML = `<option value="">All statuses</option>` + r.by_status.map((s) => `<option value="${esc(s.code)}">${esc(short(s.code))} · ${esc(s.label)} (${fmt(s.bills)})</option>`).join("");
      el("pbl-f-status").value = st.detailStatus;
      renderDetail();
    } catch (err) {
      el("pbl-detail-body").innerHTML = `<tr><td colspan="10" class="hint-text">Could not load: ${esc(err.message)}</td></tr>`;
    }
  }

  function detailRows() {
    const r = st.detail; if (!r) return [];
    const q = sgStd.terms(el("pbl-f-search"));
    return r.rows.filter((x) => (!st.detailStatus || x.status === st.detailStatus) &&
      (!st.detailService || (x.service || `Service ${x.service_id}`) === st.detailService) &&
      sgStd.matches(q, [x.reference, x.id_bill, x.id_payment_form]));
  }

  function renderDetail() {
    const r = st.detail; if (!r) return;
    sgStd.kpis(el("pbl-detail-kpis"), r.by_status.slice(0, 5).map((s) => ({
      key: s.code, label: s.label, value: s.bills, sub: `${s.code}`, tone: s.tone, tip: s.why })),
      { active: st.detailStatus || null, onPick: (k) => { st.detailStatus = k && st.detailStatus !== k ? k : ""; el("pbl-f-status").value = st.detailStatus; renderDetail(); } });
    const rows = detailRows();
    const shown = rows.slice(0, 2000);
    el("pbl-detail-body").innerHTML = shown.map((x) => {
      const e = st.est?.[String(x.id_payment_form)];
      return `<tr>` +
        `<td><input type="checkbox" data-sg-id="${esc(x.id_bill)}" aria-label="Select bill ${esc(x.id_bill)}"></td>` +
        `<td><b>${esc(x.reference)}</b><div class="pbl-sub">PF ${esc(x.id_payment_form)}</div></td>` +
        `<td>${esc(x.service || `Service ${x.service_id}`)}</td>` +
        `<td class="mono">${esc(x.id_bill)}<div class="pbl-sub">${esc(x.bill_type || "")}</div></td>` +
        `<td><span class="pbl-pill" data-t="${tone(x.status)}" title="${esc(x.status)}">${esc(short(x.status))} · ${esc(x.reason.label)}</span></td>` +
        `<td>${x.notemp ? `<span class="pbl-nt" data-nt="${esc(String(x.notemp).slice(0, 4))}" title="${esc(x.notemp)} · ${esc(x.notemp_date || "")}">${esc(x.notemp_label)}</span>` : `<span class="pbl-sub">none</span>`}</td>` +
        `<td class="num">${x.amount == null ? "-" : Number(x.amount).toLocaleString(undefined, { maximumFractionDigits: 3 })}</td>` +
        `<td>${esc((x.created || "").slice(0, 10))}<div class="pbl-sub">${x.dispatched ? `dispatched ${esc(x.dispatched.slice(0, 10))}` : ""}</div></td>` +
        `<td class="num">${e ? `${fmt(e.elec)} / ${fmt(e.water)}` : `<span class="pbl-sub">-</span>`}</td>` +
        `<td class="pbl-why">${esc(x.reason.why)}</td></tr>`;
    }).join("") || `<tr><td colspan="10" class="hint-text">No bill matches the filters.</td></tr>`;
    el("pbl-detail-count").textContent = `${fmt(rows.length)} of ${fmt(r.rows.length)} bills shown${rows.length > shown.length ? " (first 2,000 drawn - narrow the filters or Export CSV)" : ""}`;
  }

  async function loadEstimates() {
    const r = st.detail; if (!r) return;
    const ids = [...new Set(detailRows().map((x) => x.id_payment_form))];
    if (!ids.length) return;
    const b = el("pbl-est-btn"); b.disabled = true; b.textContent = `Loading estimates for ${fmt(ids.length)} accounts…`;
    try {
      const res = await call("/api/pending-bills/estimates", { payment_form_ids: ids });
      st.est = { ...(st.est || {}), ...res.estimates };
      renderDetail();
      showToast(`Estimates loaded for ${fmt(res.count)} accounts (${(res.elapsed_ms / 1000).toFixed(1)} s).`);
    } catch (err) {
      showToast(`Estimates: ${err.message}`, true);
    } finally { b.disabled = false; b.textContent = "Load Elec / Water estimates"; }
  }

  function exportDetail() {
    const rows = detailRows(); if (!rows.length) return;
    const head = ["Account", "ID_PAYMENT_FORM", "Service", "ID_BILL", "BILL_TYPE", "BILLING_STATUS", "Why", "NOTEMP", "NOTEMP date", "Amount", "Created", "Dispatched", "Elec_Estim", "Water_Estim"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [head.join(",")].concat(rows.map((x) => {
      const e = st.est?.[String(x.id_payment_form)] || {};
      return [x.reference, x.id_payment_form, x.service || x.service_id, x.id_bill, x.bill_type, x.status, x.reason.label, x.notemp, x.notemp_date,
        x.amount, x.created, x.dispatched, e.elec, e.water].map(q).join(",");
    }));
    download(`pending_bills_${st.period?.id}.csv`, lines.join("\n"));
  }

  function download(name, text) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
    a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function showMain() { el("pbl-main").hidden = false; el("pbl-detail").hidden = true; st.period = null; }
  function setMtab(tab) {
    st.mtab = tab;
    root.querySelectorAll("[data-pbl-mtab]").forEach((b) => b.classList.toggle("is-active", b.dataset.pblMtab === tab));
    el("pbl-msvc").hidden = tab !== "svc"; el("pbl-mbills").hidden = tab !== "bills";
  }
  function showDetail() { el("pbl-main").hidden = true; el("pbl-detail").hidden = false; root.scrollIntoView({ block: "start" }); }

  // ---------------- wiring ----------------
  sgStd.find(el("pbl-find"), { onSearch: () => scan(false) });
  el(`${PAGE}-detect-btn`)?.addEventListener("click", () => { el("pbl-find").dataset.mode = "all"; scan(false); });
  el("pbl-chips")?.addEventListener("click", (e) => { const b = e.target.closest("[data-pbl-status]"); if (b) pickStatus(b.dataset.pblStatus); });
  el("pbl-period-search")?.addEventListener("input", () => st.summary && renderPeriods());
  el("pbl-periods-body")?.addEventListener("click", (e) => { const tr = e.target.closest("[data-pbl-period]"); if (tr) openPeriod(tr.dataset.pblPeriod, "bills"); });
  el("pbl-periods-body")?.addEventListener("keydown", (e) => { if (e.key !== "Enter") return; const tr = e.target.closest("[data-pbl-period]"); if (tr) openPeriod(tr.dataset.pblPeriod, "bills"); });
  // Round 2 wiring
  root.addEventListener("click", (e) => {
    const fix = e.target.closest("[data-pbl-fix]");
    if (fix) { e.preventDefault(); e.stopPropagation(); if (typeof overviewNavigateTo === "function") overviewNavigateTo(fix.dataset.pblFix); return; }
    const mt = e.target.closest("[data-pbl-mtab]"); if (mt) { setMtab(mt.dataset.pblMtab); return; }
    const dt = e.target.closest("[data-pbl-dtab]"); if (dt) { setDtab(dt.dataset.pblDtab); return; }
    const cm = e.target.closest("[data-pbl-chart-mode]"); if (cm) { st.chartMode = cm.dataset.pblChartMode; renderChart(); return; }
    const rs = e.target.closest("[data-pbl-reason]");
    if (rs) { st.reasonFilter = st.reasonFilter === rs.dataset.pblReason ? null : rs.dataset.pblReason; st.serviceFilter = null; renderSvc(); return; }
    const op = e.target.closest("[data-pbl-open-svc]"); if (op) { openPeriod(op.dataset.pblOpenSvc, "svc"); }
  });
  el("pbl-svc-periods-body")?.addEventListener("keydown", (e) => { if (e.key !== "Enter") return; const tr = e.target.closest("[data-pbl-open-svc]"); if (tr) openPeriod(tr.dataset.pblOpenSvc, "svc"); });
  el("pbl-svc-period-search")?.addEventListener("input", () => st.svc && renderSvcPeriods());
  el("pbl-svc-periods-export")?.addEventListener("click", exportSvcPeriods);
  el("pbl-sf-reason")?.addEventListener("change", (e) => { st.sReason = e.target.value; renderSvcDetail(); });
  el("pbl-sf-service")?.addEventListener("change", (e) => { st.sService = e.target.value; renderSvcDetail(); });
  el("pbl-sf-search")?.addEventListener("input", () => renderSvcDetail());
  el("pbl-sf-clear")?.addEventListener("click", () => { st.sReason = ""; st.sService = ""; el("pbl-sf-reason").value = ""; el("pbl-sf-service").value = ""; el("pbl-sf-search").value = ""; renderSvcDetail(); });
  el("pbl-sdetail-export")?.addEventListener("click", exportSvcDetail);
  sgStd.selection(el("pbl-sdetail-table"), { allId: "pbl-sdetail-all" });
  el("pbl-periods-export")?.addEventListener("click", exportPeriods);
  el("pbl-back")?.addEventListener("click", () => { showMain(); renderSvc(); renderMain(); });
  el("pbl-prev")?.addEventListener("click", () => step(-1));
  el("pbl-next")?.addEventListener("click", () => step(1));
  el("pbl-f-status")?.addEventListener("change", (e) => { st.detailStatus = e.target.value; renderDetail(); });
  el("pbl-f-service")?.addEventListener("change", (e) => { st.detailService = e.target.value; renderDetail(); });
  el("pbl-f-search")?.addEventListener("input", () => renderDetail());
  el("pbl-f-clear")?.addEventListener("click", () => { st.detailStatus = ""; st.detailService = ""; el("pbl-f-status").value = ""; el("pbl-f-service").value = ""; el("pbl-f-search").value = ""; renderDetail(); });
  el("pbl-est-btn")?.addEventListener("click", loadEstimates);
  el("pbl-detail-export")?.addEventListener("click", exportDetail);
  sgStd.selection(el("pbl-detail-table"), { allId: "pbl-detail-all" });

  function step(d) {
    const list = (st.dtab === "svc" ? st.svc?.periods : st.summary?.periods) || [];
    const i = list.findIndex((x) => String(x.id) === String(st.period?.id));
    const n = list[i + d]; if (n) openPeriod(n.id, st.dtab);
  }

  if (typeof HX_REFRESH !== "undefined") {
    HX_REFRESH[PAGE] = () => ({ fn: () => (st.period ? openPeriod(st.period.id, st.dtab) : scan(true)) });
    if (typeof hxInstallRefreshButtons === "function") hxInstallRefreshButtons();
  }

  // first open: fill the period pickers, then the main page (server cache = instant when the Overview already ran it)
  let opened = false;
  async function onOpen() {
    if (opened) return; opened = true;
    await loadPeriods();
    scan(false);
  }
  document.querySelector(`.nav-item[data-page="${PAGE}"]`)?.addEventListener("click", () => setTimeout(onOpen, 0));
  if (root.classList.contains("is-active")) onOpen();
})();
