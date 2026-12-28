/* =====================================================================
   ScriptGen - Anomalies Statistics > Known technical anomalies, card "WATERNOTBI - water not billed yet" (RJ 2026-12-28).
   RJ: "2 cards, the 47 and the rest." - the 47 = sg-known-waternotbi.js; this card = every other pending WATERNOTBI anomaly,
   with the anomaly that holds the Water and its correction. Script only where the Water has no anomaly left.
   GET /api/known-anomalies/waterpending/count | POST /detect { inputs, cache } | /generate (app/core/known_waterpending.py).
   Renders into #kna-v4 (card switch lives in sg-known-anomalies.js, window.sgKnown). Shares the .kna-* / .knw-pill look.
   ===================================================================== */
(function () {
  const root = document.getElementById("kna-v4");
  const K = window.sgKnown;
  if (!root || !K) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (v) => String(v || "").slice(0, 10);
  const use = (v) => Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 3 });
  const BILL = { ESTFAC0005: "Issued", ESTFAC0007: "Cancelled", ESTFAC0008: "Generated", ESTFAC0012: "In process", ESTFAC0015: "Waiting for other services",
    ESTFAC0016: "Waiting for final bill", ESTFAC0031: "Pending approval", ESTFAC0042: "Rebilled", ESTFAC8801: "Collected" };   // GCCOM_BILL_STATUS
  const S = { d: null, rows: [], sel: new Set(), filter: null, loaded: false };
  const css = document.createElement("style");
  css.textContent = `
  #kna-v4 td small{display:block;color:var(--text-secondary);font-size:11.5px}
  #kna-v4 .kwp-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
  #kna-v4 .kwp-tools .text-input{flex:1 1 220px;min-width:180px}`;
  document.head.appendChild(css);

  root.innerHTML = `
    <div class="card">
      <div class="kna-head">
        <h2>⚙ Known technical anomalies</h2>
        <span class="kna-chip">⏳ Water not billed yet <code>WATERNOTBI</code></span>
        <span class="kna-meta" id="kwp-meta">Not scanned yet</span>
      </div>
      <details class="hx-hint" style="margin-top:8px;"><summary>ⓘ How this works</summary>
        <p class="hint-text">Every pending <b>WATERNOTBI</b> anomaly that is not on the <b>SANITARY - H2O notbilled</b> card. Here the Water of the same billing period and
        billing date is <b>not billed yet</b>, usually because it has its own anomaly: solve that one first. Once the Water is billed, a Sanitary that is still
        held moves to the other card. A script is offered only when the Water has <b>no anomaly left</b>: both items go to Pending (STTOBILL01) and the anomaly
        is cancelled (<b>ESTAN00005</b>).</p></details>
      <div class="sg-find" data-sg-find="kwp" style="margin-top:10px;">
        <div class="sg-find-modes" role="tablist">
          <button type="button" data-mode="search">Search</button>
          <button type="button" data-mode="all" class="is-active">Detect all</button>
        </div>
        <div class="sg-find-pane" data-pane="search" hidden>
          <textarea id="kwp-find" class="text-input sg-find-input" rows="2" placeholder="Account, NISS, item to bill or anomaly id - one per line or comma separated"></textarea>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="kwp-find-btn">Search</button>
            <span class="sg-find-count">Enter = search</span></div>
        </div>
        <div class="sg-find-pane" data-pane="all">
          <p class="sg-find-desc">Every other pending WATERNOTBI anomaly: the Water is not billed yet.</p>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="kwp-detect-btn">Detect all</button></div>
        </div>
      </div>
      <div id="kwp-kpis" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="card-header"><h2>Water not billed yet</h2></div>
      <div class="kwp-tools">
        <input id="kwp-search" class="text-input text-input-sm" placeholder="Filter: account, customer, NISS, item to bill, anomaly id…" />
        <span class="hint-text" id="kwp-search-count"></span>
      </div>
      <div class="grid-wrap"><table class="data-grid" id="kwp-table">
        <thead><tr><th><input type="checkbox" id="kwp-all" aria-label="Select all shown" /></th><th>Anomaly</th><th>Account</th><th>Billing date</th>
          <th>Water held by</th><th>Correction</th><th>Water ITB</th><th>Sanitary ITB</th><th>Previous Water</th></tr></thead>
        <tbody></tbody></table></div>
      <div class="kna-bar">
        <span><b id="kwp-selcount">0</b> selected</span>
        <span class="grow"></span>
        <details class="kna-opt"><summary>⚙ Options</summary><div>
          <label class="hint-text">UPDATE_PROGRAM<br><input id="kwp-program" class="text-input text-input-sm" value="KNOWN_WATERPENDING" style="width:100%;" /></label>
          <label class="hint-text">UPDATE_USER<br><input id="kwp-user" class="text-input text-input-sm" value="RMA" style="width:100%;" /></label>
          <label class="hint-text"><input type="checkbox" id="kwp-clean" /> Clean script (no comments)</label></div></details>
        <button type="button" class="btn btn-primary" id="kwp-gen-btn" disabled>Generate script</button>
      </div>
    </div>
    <div class="card" id="kwp-script-card" hidden>
      <div class="card-header"><h2>Fix script</h2><div class="card-header-actions"><span class="hint-text" id="kwp-gen-summary"></span></div></div>
      <details class="hx-hint"><summary>What this script does</summary><ol class="hint-text">
        <li>Water and Sanitary item to bill STTOBILL00 → STTOBILL01 (only if still 00).</li>
        <li>Anomaly → ESTAN00005 (only if still its pending status). Every row stamped; rollback below.</li></ol></details>
      <pre class="script-output" id="kwp-out"></pre>
      <div class="key-panel-row"><button type="button" class="btn btn-pill" id="kwp-copy">Copy</button><button type="button" class="btn btn-pill" id="kwp-dl">Download</button></div>
      <details hidden><summary>Rollback</summary><pre class="script-output" id="kwp-rb"></pre>
        <div class="key-panel-row"><button type="button" class="btn btn-pill" id="kwp-rb-copy">Copy</button><button type="button" class="btn btn-pill" id="kwp-rb-dl">Download</button></div></details>
    </div>`;
  const el = (id) => document.getElementById(id);
  const panel = sgStd.scriptPanel({ out: "kwp-out", rollback: "kwp-rb", copy: "kwp-copy", download: "kwp-dl", rbCopy: "kwp-rb-copy", rbDownload: "kwp-rb-dl",
    name: () => `known_waterpending_${new Date().toISOString().slice(0, 10)}` });

  function visible() {
    const terms = sgStd.terms(el("kwp-search"));
    return S.rows.filter((r) => (!S.filter || r.reason === S.filter)
      && sgStd.matches(terms, [r.id_anomalous, r.account, r.customer, r.san_niss, r.wat_niss, r.san_itb, r.wat_itb, r.reason_text]));
  }
  const item = (id, status, a, b, u) => (id ? `${esc(id)}<small>${sgStd.pill(String(status || "-"))}</small><small>${esc(day(a))} to ${esc(day(b))} · usage ${use(u)}</small>`
    : '<span class="hint-text">none</span>');
  function row(r) {
    const id = String(r.id_anomalous);
    return `<tr><td><input type="checkbox" data-kwp-id="${esc(id)}" ${S.sel.has(id) ? "checked" : ""} ${r.fixable ? "" : "disabled"} /></td>
      <td><b>${esc(id)}</b><small>${sgStd.pill(String(r.anomalous_status || "-"))} ${esc(day(r.detection_date))}</small></td>
      <td><b>${esc(r.account)}</b><small>${esc(r.customer || "")}</small><small>${esc(r.san_niss || "-")}</small></td>
      <td>${esc(day(r.billing_date))}<small>${esc(r.period_name || r.id_billing_period)}</small></td>
      <td title="${esc(r.reason)}">${esc(r.reason_text)}</td><td>${esc(r.correction)}</td>
      <td>${item(r.wat_itb, r.wat_itb_status, r.wat_ini, r.wat_end, r.wat_usage)}</td>
      <td>${item(r.san_itb, r.san_itb_status, r.san_ini, r.san_end, r.san_usage)}</td>
      <td>${r.prev_itb ? `to ${esc(day(r.prev_end))}<small>${sgStd.pill(String(r.prev_itb_status || "-"))}</small>${r.prev_bill ? `<small>bill ${esc(r.prev_bill)} · <span title="${esc(r.prev_bill_status)}">${esc(BILL[r.prev_bill_status] || r.prev_bill_status || "")}</span></small>` : ""}` : '<span class="hint-text">-</span>'}</td></tr>`;
  }
  function render() {
    const d = S.d;
    sgStd.kpis(el("kwp-kpis"), [
      { key: "all", label: "Pending", value: d ? d.count : "-", tone: d && !d.count ? "ok" : "warn", sub: d ? `${fmt(d.accounts)} accounts` : "" },
      ...(d ? d.reasons : []).map((g) => ({ key: g.key, label: g.label, value: g.count, tone: g.key === "ready" ? "info" : g.key === "check" ? "bad" : "neutral",
        sub: g.key === "ready" ? "script available" : "" })),
    ], { active: S.filter || "all", onPick: (k) => { S.filter = !k || k === "all" || S.filter === k ? null : k; render(); } });
    const rows = visible();
    el("kwp-table").querySelector("tbody").innerHTML = rows.map(row).join("")
      || `<tr><td colspan="9"><div class="kna-empty">${S.loaded ? (S.rows.length ? "No anomaly matches the filter." : "✅ No other pending WATERNOTBI anomaly.") : "⏳ Scanning…"}</div></td></tr>`;
    const fixShown = rows.filter((r) => r.fixable);
    el("kwp-all").checked = fixShown.length > 0 && fixShown.every((r) => S.sel.has(String(r.id_anomalous)));
    el("kwp-selcount").textContent = fmt(S.sel.size);
    el("kwp-gen-btn").disabled = !S.sel.size;
    el("kwp-gen-btn").textContent = S.sel.size ? `Generate script (${fmt(S.sel.size)})` : "Generate script";
  }
  async function scan(inputs = "", prefer = false) {
    const b = el("kwp-detect-btn"), sb = el("kwp-find-btn"); if (b.disabled) return;
    b.disabled = sb.disabled = true;
    const t0 = Date.now(), label = inputs ? "Searching" : "Scanning";
    el("kwp-meta").textContent = `⏳ ${label}…`;
    const tick = setInterval(() => { el("kwp-meta").textContent = `⏳ ${label}… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const d = await api("/api/known-anomalies/waterpending/detect", { method: "POST", body: { inputs, cache: prefer ? "prefer" : "refresh" } });
      S.d = d; S.rows = d.rows || []; S.loaded = true; S.filter = null;
      S.sel = new Set(S.rows.filter((r) => r.fixable).map((r) => String(r.id_anomalous)));
      clearInterval(tick);
      sgStd.scanMeta(el("kwp-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: sgStd.scopeNote(d.searched || []) });
      if (!inputs) K.setPart("waterpending", d.count);
      render();
      if (d.from_cache) setTimeout(() => scan("", false), 0);
    } catch (err) {
      const msg = /not found|method not allowed/i.test(err.message) ? "This card is new - restart ScriptGen once to load it." : err.message;
      el("kwp-meta").textContent = `⚠ ${msg}`; showToast(msg, true);
    }
    finally { clearInterval(tick); b.disabled = sb.disabled = false; }
  }
  async function generate() {
    const b = el("kwp-gen-btn"); b.disabled = true;
    try {
      const d = await api("/api/known-anomalies/waterpending/generate", { method: "POST", body: {
        anomaly_ids: [...S.sel], program: el("kwp-program").value, audit_user: el("kwp-user").value, clean: el("kwp-clean").checked } });
      panel.show(d.sql, d.rollback_sql);
      el("kwp-script-card").hidden = false; el("kwp-script-card").scrollIntoView({ behavior: "smooth", block: "start" });
      el("kwp-gen-summary").textContent = `${d.anomalies} anomaly(ies) in the script${d.skipped ? ` · ${d.skipped} kept out` : ""}${d.not_selected_gone ? ` · ${d.not_selected_gone} no longer here` : ""} · saved in History`;
      showToast("Script generated.");
    } catch (err) { showToast(err.message, true); }
    finally { b.disabled = !S.sel.size; }
  }
  document.querySelector('.nav-item[data-page="anomalystats"]')?.addEventListener("click", async () => {
    if (S.loaded || S.counting) return;
    S.counting = true;
    try { const d = await api("/api/known-anomalies/waterpending/count", { quiet: true }); if (!S.loaded) K.setPart("waterpending", d.count); }
    catch (_) { if (!S.loaded) K.setPart("waterpending", "—"); }
    finally { S.counting = false; }
  });
  K.onCase((key) => { if (key === "waterpending" && !S.loaded) scan("", true); });
  el("kwp-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="kwp"]'), { onSearch: (t) => scan(t) });
  sgStd.bindFilter(el("kwp-search"), el("kwp-search-count"), render);
  el("kwp-gen-btn").addEventListener("click", generate);
  root.addEventListener("change", (e) => {
    if (e.target.id === "kwp-all") { visible().filter((r) => r.fixable).forEach((r) => { if (e.target.checked) S.sel.add(String(r.id_anomalous)); else S.sel.delete(String(r.id_anomalous)); }); render(); return; }
    const cb = e.target.closest("[data-kwp-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.kwpId); else S.sel.delete(cb.dataset.kwpId);
    render();
  });
  render();
  window.knownWaterpending = { scan, state: S };
})();
