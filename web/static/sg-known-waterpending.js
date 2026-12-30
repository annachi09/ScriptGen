/* =====================================================================
   ScriptGen - Anomalies Statistics > Known technical anomalies, card "WATERNOTBI - work needed first" (RJ 2026-12-28).
   RJ: "2 cards, the 47 and the rest." - the 47 = sg-known-waternotbi.js; this card = every other pending WATERNOTBI anomaly,
   with what to do first. RJ 22:49 "i need to know which ones i can fix with scripts": this card has NO script; the ones a script
   can fix are all on the other card.
   GET /api/known-anomalies/waterpending/count | POST /detect { inputs, cache } (app/core/known_waterpending.py, known_waternotbi_page.py).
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
  const S = { d: null, rows: [], filter: null, loaded: false };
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
        <span class="kna-chip">⏳ Work needed first <code>WATERNOTBI</code></span>
        <span class="kna-meta" id="kwp-meta">Not scanned yet</span>
      </div>
      <details class="hx-hint" style="margin-top:8px;"><summary>ⓘ How this works</summary>
        <p class="hint-text">The <b>WATERNOTBI</b> anomalies a script can <b>not</b> fix yet. Here the Water of the same billing period and
        billing date is <b>not billed yet</b>, usually because it has its own anomaly: solve that one first. Once the Water is billed, a Sanitary that is still
        held moves to the <b>fix with script</b> card by itself.</p></details>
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
          <p class="sg-find-desc">Every pending WATERNOTBI anomaly a script can not fix yet.</p>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="kwp-detect-btn">Detect all</button></div>
        </div>
      </div>
      <p class="hint-text" id="kwp-link" style="margin:12px 0 0;"></p>
      <div id="kwp-kpis" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="card-header"><h2>What to do first</h2></div>
      <div class="kwp-tools">
        <input id="kwp-search" class="text-input text-input-sm" placeholder="Filter: account, customer, NISS, item to bill, anomaly id…" />
        <span class="hint-text" id="kwp-search-count"></span>
      </div>
      <div class="grid-wrap"><table class="data-grid" id="kwp-table">
        <thead><tr><th>What to do first</th><th>Water held by</th><th>Anomaly</th><th>Account</th><th>Billing date</th>
          <th>Water ITB</th><th>Sanitary ITB</th><th>Previous Water</th></tr></thead>
        <tbody></tbody></table></div>
    </div>`;
  const el = (id) => document.getElementById(id);
  function visible() {
    const terms = sgStd.terms(el("kwp-search"));
    return S.rows.filter((r) => (!S.filter || r.reason === S.filter)
      && sgStd.matches(terms, [r.id_anomalous, r.account, r.customer, r.san_niss, r.wat_niss, r.san_itb, r.wat_itb, r.reason_text]));
  }
  const item = (id, status, a, b, u) => (id ? `${esc(id)}<small>${sgStd.pill(String(status || "-"))}</small><small>${esc(day(a))} to ${esc(day(b))} · usage ${use(u)}</small>`
    : '<span class="hint-text">none</span>');
  function row(r) {
    const id = String(r.id_anomalous);
    return `<tr><td><b>${esc(r.correction)}</b></td><td title="${esc(r.reason)}">${esc(r.reason_text)}</td>
      <td><b>${esc(id)}</b><small>${sgStd.pill(String(r.anomalous_status || "-"))} ${esc(day(r.detection_date))}</small></td>
      <td><b>${esc(r.account)}</b><small>${esc(r.customer || "")}</small><small>${esc(r.san_niss || "-")}</small></td>
      <td>${esc(day(r.billing_date))}<small>${esc(r.period_name || r.id_billing_period)}</small></td>
      <td>${item(r.wat_itb, r.wat_itb_status, r.wat_ini, r.wat_end, r.wat_usage)}</td>
      <td>${item(r.san_itb, r.san_itb_status, r.san_ini, r.san_end, r.san_usage)}</td>
      <td>${r.prev_itb ? `to ${esc(day(r.prev_end))}<small>${sgStd.pill(String(r.prev_itb_status || "-"))}</small>${r.prev_bill ? `<small>bill ${esc(r.prev_bill)} · <span title="${esc(r.prev_bill_status)}">${esc(BILL[r.prev_bill_status] || r.prev_bill_status || "")}</span></small>` : ""}` : '<span class="hint-text">-</span>'}</td></tr>`;
  }
  function render() {
    const d = S.d;
    sgStd.kpis(el("kwp-kpis"), [
      { key: "all", label: "Work needed first", value: d ? d.count : "-", tone: d && !d.count ? "ok" : "warn", sub: d ? `${fmt(d.accounts)} accounts` : "" },
      ...(d ? d.reasons : []).map((g) => ({ key: g.key, label: g.label, value: g.count, tone: g.key === "check" ? "bad" : "neutral" })),
    ], { active: S.filter || "all", onPick: (k) => { S.filter = !k || k === "all" || S.filter === k ? null : k; render(); } });
    const rows = visible();
    el("kwp-table").querySelector("tbody").innerHTML = rows.map(row).join("")
      || `<tr><td colspan="8"><div class="kna-empty">${S.loaded ? (S.rows.length ? "No anomaly matches the filter." : "✅ Nothing left that needs work first.") : "⏳ Scanning…"}</div></td></tr>`;
    const link = el("kwp-link");
    link.innerHTML = d ? `No script on this card. <b>${fmt(d.script_count)}</b> other WATERNOTBI anomalies can be fixed with a script: <button type="button" class="btn btn-pill-sm" data-kwp-open>Open them</button>` : "";
  }
  async function scan(inputs = "", prefer = false) {
    const b = el("kwp-detect-btn"), sb = el("kwp-find-btn"); if (b.disabled) return;
    b.disabled = sb.disabled = true;
    const t0 = Date.now(), label = inputs ? "Searching" : "Scanning";
    el("kwp-meta").textContent = `⏳ ${label}…`;
    const tick = setInterval(() => { el("kwp-meta").textContent = `⏳ ${label}… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const d = await api("/api/known-anomalies/waterpending/detect", { method: "POST", body: { inputs, cache: prefer ? "prefer" : "refresh" } });
      if ((d.version || 0) < 5) throw new Error("This page changed - restart ScriptGen once to load it.");
      S.d = d; S.rows = d.rows || []; S.loaded = true; S.filter = null;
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
  root.addEventListener("click", (e) => { if (e.target.closest("[data-kwp-open]")) K.open("waternotbi"); });
  render();
  window.knownWaterpending = { scan, state: S };
})();
