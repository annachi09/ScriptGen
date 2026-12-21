/* =====================================================================
   ScriptGen - Anomalies Statistics > Known technical anomalies, case 2 WATERNOTBI (RJ 2026-12-21).
   RJ: "make another case for WATERNOTBI, here is always linked to SR, so what we need is to list all of this anomaly
   which is pending, with its sector supply and account, for the correction, we need to make sure that both water and
   sanitary ITB is in status 0001, and cancel the anomaly" + (asked) SR = the anomaly's own SR; Water billed or several
   Water items -> Sanitary only; target STTOBILL01.
   POST /api/known-anomalies/waternotbi/detect { inputs, cache } | /generate { anomaly_ids, program, audit_user, clean }
   (app/core/known_waternotbi.py). Renders into #kna-v2 (case switch lives in sg-known-anomalies.js, window.sgKnown).
   UI standard: Find / KPIs / Results (data-grid -> shared CSV / Excel bar + Query used) / Fix script.
   ===================================================================== */
(function () {
  const root = document.getElementById("kna-v2");
  const K = window.sgKnown;
  if (!root || !K) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (v) => String(v || "").slice(0, 10);
  const S = { d: null, rows: [], sel: new Set(), filter: null, loaded: false };

  const css = document.createElement("style");
  css.textContent = `
  #kna-v2 .knw-pill{display:inline-block;font-size:11.5px;font-weight:600;padding:2px 9px;border-radius:999px;white-space:nowrap}
  #kna-v2 .knw-pill.both{background:rgba(22,163,74,.12);color:#15803d}
  #kna-v2 .knw-pill.san{background:rgba(245,158,11,.14);color:#b45309}
  #kna-v2 .knw-pill.bad{background:rgba(239,68,68,.12);color:#dc2626}
  #kna-v2 .knw-st{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;color:var(--text-secondary)}
  #kna-v2 .knw-st.s00{color:#dc2626} #kna-v2 .knw-st.s01{color:#16a34a} #kna-v2 .knw-st.s07{color:#2563eb}
  #kna-v2 td small{display:block;color:var(--text-secondary);font-size:11.5px}
  #kna-v2 .knw-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
  #kna-v2 .knw-tools .text-input{flex:1 1 220px;min-width:180px}`;
  document.head.appendChild(css);

  root.innerHTML = `
    <div class="card">
      <div class="kna-head">
        <h2>⚙ Known technical anomalies</h2>
        <span class="kna-chip">🚰 Water not yet Billed <code>WATERNOTBI</code></span>
        <span class="kna-meta" id="knw-meta">Not scanned yet</span>
      </div>
      <details class="hx-hint" style="margin-top:8px;"><summary>ⓘ How this works</summary>
        <p class="hint-text">Pending <b>WATERNOTBI</b> anomalies hold the <b>Sanitary</b> item to bill (service 190, STTOBILL00). The Water item
        to bill is the account's service 19 item of the same billing period. The SR column is the anomaly's own SR (<code>GCCOM_ANOMALOUS.ID_SERVREQ</code>).
        The fix moves the Sanitary item to <b>STTOBILL01</b>, the Water item to STTOBILL01 too when it is the <b>only</b> Water item of the period and still
        STTOBILL00, and cancels the anomaly (<b>ESTAN00005</b>). When Water is already billed or the period has several Water items, only the Sanitary side is fixed.</p></details>
      <div class="sg-find" data-sg-find="knw" style="margin-top:10px;">
        <div class="sg-find-modes" role="tablist">
          <button type="button" data-mode="search">🔎 Search</button>
          <button type="button" data-mode="all" class="is-active">⚡ Detect all</button>
        </div>
        <div class="sg-find-pane" data-pane="search" hidden>
          <textarea id="knw-find" class="text-input sg-find-input" rows="2" placeholder="Account, NISS, SR code or anomaly id - one per line or comma separated"></textarea>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="knw-find-btn">🔎 Search</button>
            <span class="sg-find-count">Enter = search</span></div>
        </div>
        <div class="sg-find-pane" data-pane="all">
          <p class="sg-find-desc">Every pending WATERNOTBI anomaly.</p>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="knw-detect-btn">⚡ Detect all</button></div>
        </div>
      </div>
      <div id="knw-kpis" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="card-header"><h2>Pending WATERNOTBI</h2></div>
      <div class="knw-tools">
        <input id="knw-search" class="text-input text-input-sm" placeholder="Filter: account, customer, NISS, SR, anomaly id…" />
        <span class="hint-text" id="knw-search-count"></span>
      </div>
      <div class="grid-wrap"><table class="data-grid" id="knw-table">
        <thead><tr><th><input type="checkbox" id="knw-all" aria-label="Select all shown" /></th><th>Anomaly</th><th>Account</th><th>Sector supply</th>
          <th>Period</th><th>Sanitary ITB</th><th>Water ITB</th><th>SR</th><th>Fix</th></tr></thead>
        <tbody></tbody></table></div>
      <div class="kna-bar">
        <span><b id="knw-selcount">0</b> selected</span>
        <span class="grow"></span>
        <details class="kna-opt"><summary>⚙ Options</summary><div>
          <label class="hint-text">UPDATE_PROGRAM<br><input id="knw-program" class="text-input text-input-sm" value="KNOWN_WATERNOTBI" style="width:100%;" /></label>
          <label class="hint-text">UPDATE_USER<br><input id="knw-user" class="text-input text-input-sm" value="RMA" style="width:100%;" /></label>
          <label class="hint-text"><input type="checkbox" id="knw-clean" /> Clean script (no comments)</label></div></details>
        <button type="button" class="btn btn-primary" id="knw-gen-btn" disabled>Generate script</button>
      </div>
    </div>
    <div class="card" id="knw-script-card" hidden>
      <div class="card-header"><h2>Fix script</h2><div class="card-header-actions"><span class="hint-text" id="knw-gen-summary"></span></div></div>
      <details class="hx-hint"><summary>What this script does</summary><ol class="hint-text">
        <li>Sanitary item to bill STTOBILL00 → STTOBILL01 (only if still 00).</li>
        <li>Water item to bill STTOBILL00 → STTOBILL01 when it is the only Water item of the period (only if still 00).</li>
        <li>Anomaly → ESTAN00005 (only if still its pending status). Every row stamped (UPDATE_DATE / USER / PROGRAM); rollback below.</li></ol></details>
      <pre class="script-output" id="knw-out"></pre>
      <div class="key-panel-row"><button type="button" class="btn btn-pill" id="knw-copy">Copy</button><button type="button" class="btn btn-pill" id="knw-dl">Download</button></div>
      <details hidden><summary>Rollback</summary><pre class="script-output" id="knw-rb"></pre>
        <div class="key-panel-row"><button type="button" class="btn btn-pill" id="knw-rb-copy">Copy</button><button type="button" class="btn btn-pill" id="knw-rb-dl">Download</button></div></details>
    </div>`;
  const el = (id) => document.getElementById(id);
  const panel = sgStd.scriptPanel({ out: "knw-out", rollback: "knw-rb", copy: "knw-copy", download: "knw-dl", rbCopy: "knw-rb-copy", rbDownload: "knw-rb-dl",
    name: () => `known_waternotbi_${new Date().toISOString().slice(0, 10)}` });

  const PRED = { all: () => true, both: (r) => r.fixable && !r.sanitary_only, san: (r) => r.fixable && r.sanitary_only, sr: (r) => !!r.id_servreq, check: (r) => !r.fixable };
  function visible() {
    const terms = sgStd.terms(el("knw-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && sgStd.matches(terms, [r.id_anomalous, r.account, r.customer, r.san_niss, r.wat_niss, r.san_itb, r.wat_itb, r.sr_code, r.san_id_sector_supply]));
  }
  const st = (v) => { const s = String(v || ""); return `<span class="knw-st s${s.slice(-2)}">${esc(s || "-")}</span>`; };
  function row(r) {
    const id = String(r.id_anomalous), n = Number(r.water_items) || 0;
    const water = n > 1
      ? `${n} items<small>${esc(r.wat_itb_list || "")}</small>`
      : n === 1 ? `${esc(r.wat_itb)}<small>${st(r.wat_itb_status)}</small>` : `<span class="hint-text">none</span>`;
    const fix = !r.fixable ? `<span class="knw-pill bad">Check by hand</span><small>${esc(r.not_fixable_why)}</small>`
      : r.sanitary_only ? `<span class="knw-pill san">Sanitary only</span><small>${esc(r.water_note)}</small>`
      : `<span class="knw-pill both">Both → 01</span><small>${esc(r.water_note)}</small>`;
    return `<tr><td><input type="checkbox" data-knw-id="${esc(id)}" ${S.sel.has(id) ? "checked" : ""} ${r.fixable ? "" : "disabled"} /></td>
      <td><b>${esc(id)}</b><small>${esc(r.anomalous_status)} · ${esc(day(r.detection_date))}</small></td>
      <td><b>${esc(r.account)}</b><small>${esc(r.customer || "")}</small></td>
      <td>${esc(r.san_niss || "-")} <span class="hint-text">(${esc(r.san_id_sector_supply || "-")})</span><small>Water ${esc(r.wat_niss || "-")}${r.wat_id_sector_supply ? ` (${esc(r.wat_id_sector_supply)})` : ""}</small></td>
      <td>${esc(r.period_name || r.id_billing_period)}</td>
      <td>${esc(r.san_itb)}<small>${st(r.san_itb_status)}</small></td>
      <td>${water}</td>
      <td>${r.sr_code ? `<b>${esc(r.sr_code)}</b><small>${esc(r.servreq_status_name || r.servreq_status || "")} · ${esc(day(r.sr_created))}</small>` : '<span class="hint-text">-</span>'}</td>
      <td>${fix}</td></tr>`;
  }
  function render() {
    const d = S.d || {};
    sgStd.kpis(el("knw-kpis"), [
      { key: "all", label: "Pending", value: S.d ? d.count : "-", tone: d.count ? "warn" : "ok", sub: S.d ? `${fmt(d.accounts)} accounts` : "" },
      { key: "both", label: "Both ITBs → 01", value: S.d ? d.both : "-", tone: "info" },
      { key: "san", label: "Sanitary only", value: S.d ? d.sanitary_only : "-", tone: "neutral", sub: "Water billed / several" },
      { key: "sr", label: "With SR", value: S.d ? d.with_sr : "-", tone: "neutral" },
      { key: "check", label: "Check by hand", value: S.d ? d.count - d.fixable : "-", tone: S.d && d.count - d.fixable ? "bad" : "neutral" },
    ], { active: S.filter, onPick: (k) => { S.filter = !k || S.filter === k ? null : k; render(); } });
    const rows = visible();
    el("knw-table").querySelector("tbody").innerHTML = rows.map(row).join("")
      || `<tr><td colspan="9"><div class="kna-empty">${S.loaded ? (S.rows.length ? "No anomaly matches the filter." : "✅ No pending WATERNOTBI anomaly.") : "⏳ Scanning…"}</div></td></tr>`;
    const fixShown = rows.filter((r) => r.fixable);
    el("knw-all").checked = fixShown.length > 0 && fixShown.every((r) => S.sel.has(String(r.id_anomalous)));
    el("knw-selcount").textContent = fmt(S.sel.size);
    el("knw-gen-btn").disabled = !S.sel.size;
    el("knw-gen-btn").textContent = S.sel.size ? `Generate script (${fmt(S.sel.size)})` : "Generate script";
  }
  async function scan(inputs = "", prefer = false) {
    const b = el("knw-detect-btn"), sb = el("knw-find-btn"); if (b.disabled) return;
    b.disabled = sb.disabled = true;
    const t0 = Date.now(), label = inputs ? "Searching" : "Scanning";
    const tick = setInterval(() => { el("knw-meta").textContent = `⏳ ${label}… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    el("knw-meta").textContent = `⏳ ${label}…`;
    try {
      const d = await Promise.race([
        api("/api/known-anomalies/waternotbi/detect", { method: "POST", body: { inputs, cache: prefer ? "prefer" : "refresh" } }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("No answer after 90 s - the database may be busy. Try Detect all again.")), 90000)),
      ]);
      S.d = d; S.rows = d.rows || []; S.loaded = true; S.filter = null;
      S.sel = new Set(S.rows.filter((r) => r.fixable).map((r) => String(r.id_anomalous)));
      clearInterval(tick);
      sgStd.scanMeta(el("knw-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: sgStd.scopeNote(d.searched || []) });
      if (d.from_cache) el("knw-meta").textContent += ` · from ${new Date(d.cached_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, refreshing…`;
      if (!inputs) K.setPart("waternotbi", d.count);
      render();
      if (d.from_cache) setTimeout(() => scan("", false), 0);
    } catch (err) {
      const msg = /not found|method not allowed/i.test(err.message) ? "This case is new - restart ScriptGen once to load it." : err.message;
      el("knw-meta").textContent = `⚠ ${msg}`; showToast(msg, true);
    }
    finally { clearInterval(tick); b.disabled = sb.disabled = false; }
  }
  async function generate() {
    const b = el("knw-gen-btn"); b.disabled = true;
    try {
      const d = await api("/api/known-anomalies/waternotbi/generate", { method: "POST", body: {
        anomaly_ids: [...S.sel], program: el("knw-program").value, audit_user: el("knw-user").value, clean: el("knw-clean").checked } });
      panel.show(d.sql, d.rollback_sql);
      el("knw-script-card").hidden = false; el("knw-script-card").scrollIntoView({ behavior: "smooth", block: "start" });
      el("knw-gen-summary").textContent = `${d.anomalies} anomaly(ies), ${d.water_items} Water item(s) in the script${d.skipped ? ` · ${d.skipped} kept out` : ""}${d.not_selected_gone ? ` · ${d.not_selected_gone} no longer pending` : ""} · saved in History`;
      showToast("Script generated.");
    } catch (err) { showToast(err.message, true); }
    finally { b.disabled = !S.sel.size; }
  }
  // the case card count is filled when Anomalies Statistics opens (light COUNT)
  document.querySelector('.nav-item[data-page="anomalystats"]')?.addEventListener("click", async () => {
    if (S.loaded || S.counting) return;
    S.counting = true;
    try { const d = await api("/api/known-anomalies/waternotbi/count", { quiet: true }); if (!S.loaded) K.setPart("waternotbi", d.count); }
    catch (_) { if (!S.loaded) K.setPart("waternotbi", "—"); }
    finally { S.counting = false; }
  });
  K.onCase((key) => { if (key === "waternotbi" && !S.loaded) scan("", true); });
  el("knw-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="knw"]'), { onSearch: (t) => scan(t) });
  sgStd.bindFilter(el("knw-search"), el("knw-search-count"), render);
  el("knw-gen-btn").addEventListener("click", generate);
  root.addEventListener("change", (e) => {
    if (e.target.id === "knw-all") { visible().filter((r) => r.fixable).forEach((r) => { if (e.target.checked) S.sel.add(String(r.id_anomalous)); else S.sel.delete(String(r.id_anomalous)); }); render(); return; }
    const cb = e.target.closest("[data-knw-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.knwId); else S.sel.delete(cb.dataset.knwId);
    render();
  });
  render();
  window.knownWaternotbi = { scan, state: S };
})();
