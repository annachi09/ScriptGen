/* =====================================================================
   ScriptGen - Bill Issuance Validator, Case 1.5 "Previous period held, other service waiting in a later period" (RJ 2026-12-28; +1 .. +3 periods, 22:48).
   RJ: "add case 1.5 tab ... release both bills in the previous billing period together: the one in invoicing held by the notice
   tmp = same update; the one waiting for other service = change status to invoicing and insert a record in notice_tmp".
   POST /api/bill-issuance/case15/detect | /generate { keys, program, audit_user, clean } (app/core/bill_issuance_case15.py).
   Renders into #biss15-root. Rows with a check are listed but not pre-ticked. Loaded after app.js / sg-std.js.
   ===================================================================== */
(function () {
  const root = document.getElementById("biss15-root");
  if (!root) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const PAGE = 3000;   // high on purpose: the shared CSV / Excel bar exports the rows in the table
  const S = { d: null, rows: [], view: [], sel: new Set(), filter: null, page: 0, loaded: false };
  const BILL = { ESTFAC0005: ["Issued", "ok"], ESTFAC0008: ["Generated", "info"], ESTFAC0012: ["Invoicing", "warn"], ESTFAC0015: ["Waiting for other services", "bad"],
    ESTFAC0016: ["Waiting for final bill", "info"], ESTFAC0031: ["Pending approval", "info"], ESTFAC0041: ["Compensated", "neutral"], ESTFAC0042: ["Rebilled", "neutral"] };
  const NOTICE = { "5000NOTEMP": "For validation", "5002NOTEMP": "Temp Stop PCAL", "5003NOTEMP": "Temp Stop Dec26 1", "5004NOTEMP": "Temp Stop Dec26 2" };
  const pill = (code) => { const [t, tone] = BILL[code] || [code || "-", "neutral"]; return `<span class="sg-pill" data-tone="${tone}" title="${esc(code)}">${esc(t)}</span>`; };

  const css = document.createElement("style");
  css.textContent = `
  #biss15-root .b15-l{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:2px 0;font-size:12.5px}
  #biss15-root .b15-l b{min-width:64px}
  #biss15-root td small{color:var(--text-secondary);font-size:11.5px}
  #biss15-root .b15-warn{color:#b45309;font-size:12px;margin:2px 0}
  #biss15-root .b15-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
  #biss15-root .b15-bar{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-top:12px}
  #biss15-root .b15-bar .grow{flex:1}`;
  document.head.appendChild(css);

  root.innerHTML = `
    <div class="card">
      <div class="card-header"><h2>Previous period held, other service waiting in a later period</h2>
        <div class="card-header-actions"><span class="hint-text" id="biss15-meta">Not scanned yet</span>
          <button type="button" class="btn btn-pill" id="biss15-detect-btn">Scan Case 1.5</button></div></div>
      <details class="hx-hint"><summary>ⓘ How this works</summary><p class="hint-text">Lists an account and billing period when its bills are
        <b>waiting for other services</b> (ESTFAC0015) or <b>invoicing but held by the notice</b> (ESTFAC0012 with 5000 / 5002 / 5003 / 5004NOTEMP), while another service has
        <b>no bill in that period</b> and its next bill, up to <b>3 periods later</b>, is itself waiting (ESTFAC0015) or generated (ESTFAC0008) and not issued. That missing bill will never come, so the period waits for ever and blocks the later one
        (example 1103113674: October Electricity and Rate wait, the first Water and Sanitary bills carry November).<br>All held bills of the period are released together.
        Accounts already in Case 5 or Case 1 are left out. Rows with a warning are listed but not ticked: another service may still have to be billed for that period.</p></details>
      <div id="biss15-kpis" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="card-header"><h2>Periods to release</h2></div>
      <div class="b15-tools">
        <input id="biss15-search" class="text-input text-input-sm" placeholder="Filter: accounts, bill ids - paste many…" style="flex:1 1 260px;min-width:200px;" />
        <span class="hint-text" id="biss15-search-count"></span>
        <select id="biss15-period" class="text-input text-input-sm" style="width:190px;" aria-label="Billing period"></select>
        <select id="biss15-nst" class="text-input text-input-sm" style="width:230px;" aria-label="Status of the later bill"><option value="">Later bill: any status</option>
          <option value="waiting">Later bill: Waiting for other services</option><option value="generated">Later bill: Generated</option></select>
        <select id="biss15-ahead" class="text-input text-input-sm" style="width:150px;" aria-label="Periods ahead"><option value="">+1 to +3 periods</option>
          <option value="1">+1 period</option><option value="2">+2 periods</option><option value="3">+3 periods</option></select>
      </div>
      <div class="grid-wrap"><table class="data-grid" id="biss15-table">
        <thead><tr><th><input type="checkbox" id="biss15-all" aria-label="Select all shown" /></th><th>Account</th><th>Held period</th><th>Held bills</th>
          <th>Other services, next bill</th><th>Check</th></tr></thead><tbody></tbody></table></div>
      <div class="b15-bar">
        <span><b id="biss15-selcount">0</b> selected</span><span class="hint-text" id="biss15-page"></span>
        <button type="button" class="btn btn-pill-sm" id="biss15-prev">Previous</button><button type="button" class="btn btn-pill-sm" id="biss15-next">Next</button>
        <span class="grow"></span>
        <label class="hint-text">Program <input id="biss15-program" class="text-input text-input-sm" value="VALIDATION RELEASE_TERMINATED" style="width:230px;" /></label>
        <label class="hint-text">User <input id="biss15-user" class="text-input text-input-sm" value="RMA" style="width:80px;" /></label>
        <label class="hint-text"><input type="checkbox" id="biss15-clean" /> Clean script</label>
        <button type="button" class="btn btn-primary" id="biss15-gen-btn" disabled>Generate script</button>
      </div>
    </div>
    <div class="card" id="biss15-script-card" hidden>
      <div class="card-header"><h2>Release script</h2><div class="card-header-actions"><span class="hint-text" id="biss15-gen-summary"></span></div></div>
      <details class="hx-hint"><summary>What this script does</summary><ol class="hint-text">
        <li>Invoicing bills held by the notice: notice → 1000NOTEMP, pending invoice generation (same as Case 1).</li>
        <li>Waiting bills: a new GCCOM_NOTICE_TMP record in 1000NOTEMP, only when the bill has none.</li>
        <li>Waiting bills: ESTFAC0015 → ESTFAC0012 (Invoicing), only when their notice record is there. Run steps 2 and 3 together.</li></ol></details>
      <pre class="script-output" id="biss15-out"></pre>
      <div class="key-panel-row"><button type="button" class="btn btn-pill" id="biss15-copy">Copy</button><button type="button" class="btn btn-pill" id="biss15-dl">Download</button></div>
      <details hidden><summary>Rollback</summary><pre class="script-output" id="biss15-rb"></pre>
        <div class="key-panel-row"><button type="button" class="btn btn-pill" id="biss15-rb-copy">Copy</button><button type="button" class="btn btn-pill" id="biss15-rb-dl">Download</button></div></details>
    </div>`;
  const el = (id) => document.getElementById(id);
  const panel = sgStd.scriptPanel({ out: "biss15-out", rollback: "biss15-rb", copy: "biss15-copy", download: "biss15-dl", rbCopy: "biss15-rb-copy", rbDownload: "biss15-rb-dl",
    name: () => `bill_issuance_case1_5_${new Date().toISOString().slice(0, 10)}` });
  const PRED = { all: () => true, ready: (r) => r.ready, mixed: (r) => r.kind === "mixed", invoicing: (r) => r.kind === "invoicing", waiting: (r) => r.kind === "waiting", check: (r) => !r.ready };

  function applyFilters() {
    const terms = sgStd.terms(el("biss15-search")), p = el("biss15-period").value, ns = el("biss15-nst").value, ah = el("biss15-ahead").value;
    S.view = S.rows.filter((r) => (!S.filter || PRED[S.filter](r)) && (!p || String(r.id_billing_period) === p) && (!ns || r.next_status === ns) && (!ah || String(r.next_ahead) === ah)
      && (!window.bissFixMatch || window.bissFixMatch(r.reference))
      && sgStd.matches(terms, [r.reference, r.customer, ...r.held.map((b) => b.id_bill), ...r.others.map((o) => o.id_bill)]));
    S.page = 0; render();
  }
  function row(r) {
    return `<tr><td><input type="checkbox" data-b15="${esc(r.key)}" ${S.sel.has(r.key) ? "checked" : ""} /></td>
      <td><b>${esc(r.reference)}</b><br><small>${esc(r.customer || "")}</small></td>
      <td>${esc(r.period_name || r.id_billing_period)}${r.older_periods ? `<br><small>${r.older_periods} older period(s) also held</small>` : ""}</td>
      <td>${r.held.map((b) => `<div class="b15-l"><b>${esc(b.service)}</b> ${esc(b.id_bill)} ${pill(b.status)}${b.notice ? `<small title="${esc(b.notice)}">${esc(NOTICE[b.notice] || b.notice)}</small>` : ""}</div>`).join("")}</td>
      <td>${r.others.map((o) => `<div class="b15-l"><b>${esc(o.service)}</b> ${o.id_bill ? `${esc(o.id_bill)} ${pill(o.status)}<small>${o.ahead === 1 ? "next period" : `${o.ahead} periods later`} · ${esc(o.from)} to ${esc(o.to)}</small>` : "<small>no bill yet</small>"}</div>`).join("")}</td>
      <td>${r.checks.length ? r.checks.map((c) => `<div class="b15-warn">⚠ ${esc(c)}</div>`).join("") : `<span class="sg-pill" data-tone="ok">Ready</span>`}</td></tr>`;
  }
  function render() {
    const d = S.d;
    sgStd.kpis(el("biss15-kpis"), [
      { key: "all", label: "Periods held", value: d ? d.count : "-", tone: d && !d.count ? "ok" : "warn", sub: d ? `${fmt(d.account_count)} accounts` : "" },
      { key: "ready", label: "Ready to release", value: d ? d.ready : "-", tone: "info", sub: "ticked by default" },
      { key: "mixed", label: "Invoicing + waiting", value: d ? d.mixed : "-", tone: "neutral" },
      { key: "invoicing", label: "All invoicing", value: d ? d.invoicing : "-", tone: "neutral" },
      { key: "waiting", label: "All waiting", value: d ? d.waiting : "-", tone: "neutral" },
      { key: "check", label: "Check first", value: d ? d.check : "-", tone: d && d.check ? "bad" : "neutral", sub: "not ticked" },
    ], { active: S.filter, onPick: (k) => { S.filter = !k || k === "all" || S.filter === k ? null : k; applyFilters(); } });
    const start = S.page * PAGE, part = S.view.slice(start, start + PAGE);
    el("biss15-table").querySelector("tbody").innerHTML = part.map(row).join("")
      || `<tr><td colspan="6" class="hint-text">${S.loaded ? (S.rows.length ? "Nothing matches these filters." : "No period held this way.") : "Press Scan Case 1.5."}</td></tr>`;
    el("biss15-page").textContent = S.view.length ? `${fmt(start + 1)}-${fmt(start + part.length)} of ${fmt(S.view.length)}` : "";
    el("biss15-prev").disabled = !S.page; el("biss15-next").disabled = start + PAGE >= S.view.length;
    el("biss15-all").checked = S.view.length > 0 && S.view.every((r) => S.sel.has(r.key));
    const n = S.sel.size; el("biss15-selcount").textContent = fmt(n);
    const g = el("biss15-gen-btn"); g.disabled = !n; g.textContent = n ? `Generate script (${fmt(n)})` : "Generate script";
  }
  async function scan() {
    const b = el("biss15-detect-btn"); if (b.disabled) return;
    b.disabled = true; const t0 = Date.now();
    el("biss15-meta").textContent = "⏳ Scanning…";
    const tick = setInterval(() => { el("biss15-meta").textContent = `⏳ Scanning… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const d = await api("/api/bill-issuance/case15/detect", { method: "POST" });
      S.d = d; S.rows = d.rows || []; S.loaded = true; S.filter = null;
      S.sel = new Set(S.rows.filter((r) => r.ready).map((r) => r.key));
      const per = new Map(S.rows.map((r) => [String(r.id_billing_period), r.period_name || r.id_billing_period]));
      el("biss15-period").innerHTML = `<option value="">All billing periods</option>` + [...per].sort((a, b2) => (a[0] < b2[0] ? 1 : -1)).map(([v, t]) => `<option value="${esc(v)}">${esc(t)}</option>`).join("");
      clearInterval(tick);
      sgStd.scanMeta(el("biss15-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${fmt(d.excluded_accounts)} account(s) already in Case 5 or 1` });
      applyFilters();
    } catch (err) {
      const msg = /not found|method not allowed/i.test(err.message) ? "Case 1.5 is new - restart ScriptGen once to load it." : err.message;
      el("biss15-meta").textContent = `⚠ ${msg}`; showToast(msg, true);
    } finally { clearInterval(tick); b.disabled = false; }
  }
  async function generate() {
    const b = el("biss15-gen-btn"), picked = S.rows.filter((r) => S.sel.has(r.key)), warn = picked.filter((r) => !r.ready).length;
    if (warn && !confirm(`${warn} selected period(s) have a check to review: another service may still have to be billed for that period.\n\nGenerate the script with them anyway?`)) return;
    b.disabled = true; b.textContent = "Checking live…";
    try {
      const d = await api("/api/bill-issuance/case15/generate", { method: "POST", body: {
        keys: picked.map((r) => r.key), program: el("biss15-program").value, audit_user: el("biss15-user").value, clean: el("biss15-clean").checked } });
      panel.show(d.sql, d.rollback_sql);
      el("biss15-script-card").hidden = false; el("biss15-script-card").scrollIntoView({ behavior: "smooth", block: "start" });
      el("biss15-gen-summary").textContent = `${fmt(d.accounts)} account(s): ${fmt(d.invoicing_bills)} invoicing + ${fmt(d.waiting_bills)} waiting bill(s)${d.gone ? ` · ${fmt(d.gone)} no longer held, left out` : ""} · saved in History`;
      showToast("Script generated.");
    } catch (err) { showToast(err.message, true); }
    finally { render(); }
  }
  el("biss15-detect-btn").addEventListener("click", scan);
  el("biss15-gen-btn").addEventListener("click", generate);
  sgStd.bindFilter(el("biss15-search"), el("biss15-search-count"), applyFilters);
  ["biss15-period", "biss15-nst", "biss15-ahead"].forEach((id) => el(id).addEventListener("change", applyFilters));
  el("biss15-prev").addEventListener("click", () => { if (S.page) { S.page--; render(); } });
  el("biss15-next").addEventListener("click", () => { S.page++; render(); });
  root.addEventListener("change", (e) => {
    if (e.target.id === "biss15-all") { S.view.forEach((r) => { if (e.target.checked) S.sel.add(r.key); else S.sel.delete(r.key); }); render(); return; }
    const cb = e.target.closest("[data-b15]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.b15); else S.sel.delete(cb.dataset.b15);
    render();
  });
  // first open: app.js auto-load clicks #biss15-detect-btn; fallback only if it did not
  document.querySelector('.da-subnav-btn[data-biss-sub="case15"]')?.addEventListener("click", () => setTimeout(() => { if (!S.loaded && !el("biss15-detect-btn").disabled) scan(); }, 400));
  window.bissFixInstall?.();   // "Fix billing" selector next to the search, as in the other cases
  render();
  window.bissCase15 = { scan, state: S, applyFilters };
})();
