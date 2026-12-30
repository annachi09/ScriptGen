/* =====================================================================
   ScriptGen - Anomalies Statistics > Known technical anomalies, card "SANITARY - H2O notbilled" (WATERNOTBI).
   RJ 2026-12-28 22:49: "rework also WATERNOTBI anomaly, it is confusing i need to know which ones i can fix with scripts".
   This card = ONLY what a script can fix, grouped by what the script does (release / cancel / both / decide first); everything
   else is on the "Work needed first" card (sg-known-waterpending.js). Rows of "decide first" are never pre-ticked.
   POST /api/known-anomalies/waternotbi/detect { inputs, cache } | /generate { anomaly_ids, program, audit_user, clean }
   (app/core/known_waternotbi_page.py; rules in known_waternotbi.py + known_waterpending.py). Renders into #kna-v2.
   ===================================================================== */
(function () {
  const root = document.getElementById("kna-v2");
  const K = window.sgKnown;
  if (!root || !K) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (v) => String(v || "").slice(0, 10);
  const use = (v) => Number(v || 0).toLocaleString(undefined, { maximumFractionDigits: 3 });
  const S = { d: null, rows: [], sel: new Set(), filter: null, loaded: false };
  const HINT = {
    release: "Water is billed, Sanitary is not. The script sends the Sanitary to billing.",
    cancel: "A second Sanitary item for the same dates. The script cancels it; the other one is released above.",
    both: "The Water has no problem left. The script sends Water and Sanitary to billing.",
    decide: "The script would cancel these, but they hold usage that was never billed. Not ticked: rebill that usage first, or tick them to cancel anyway.",
  };
  const css = document.createElement("style");
  css.textContent = `
  #kna-v2 td small{display:block;color:var(--text-secondary);font-size:11.5px}
  #kna-v2 .knw-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
  #kna-v2 .knw-tools .text-input{flex:1 1 220px;min-width:180px}
  #kna-v2 tr.knw-group td{background:color-mix(in srgb,var(--accent,#6366f1) 7%,transparent);padding-top:12px;padding-bottom:10px}
  #kna-v2 tr.knw-group.is-decide td{background:rgba(245,158,11,.12)}
  #kna-v2 tr.knw-group b{font-size:14px}
  #kna-v2 td.knw-what{font-weight:600;max-width:360px;white-space:normal}`;
  document.head.appendChild(css);

  root.innerHTML = `
    <div class="card">
      <div class="kna-head">
        <h2>⚙ Known technical anomalies</h2>
        <span class="kna-chip">🚰 SANITARY - H2O notbilled <code>WATERNOTBI</code></span>
        <span class="kna-meta" id="knw-meta">Not scanned yet</span>
      </div>
      <details class="hx-hint" style="margin-top:8px;"><summary>ⓘ How this works</summary>
        <p class="hint-text">Only the <b>WATERNOTBI</b> anomalies a <b>script can fix</b>, grouped by what the script does. Every fix also closes the anomaly (ESTAN00005).
        Water and Sanitary are linked by <code>BILLTRIGGER_SECSUPPLY</code> of the Sanitary contract, same account, same billing period and billing date.
        With two Sanitary items ending on the same date, the longer one is released and the one it covers is cancelled. Cancelled items, bills and contracts are not considered.</p></details>
      <div class="sg-find" data-sg-find="knw" style="margin-top:10px;">
        <div class="sg-find-modes" role="tablist">
          <button type="button" data-mode="search">Search</button>
          <button type="button" data-mode="all" class="is-active">Detect all</button>
        </div>
        <div class="sg-find-pane" data-pane="search" hidden>
          <textarea id="knw-find" class="text-input sg-find-input" rows="2" placeholder="Account, NISS or anomaly id - one per line or comma separated"></textarea>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="knw-find-btn">Search</button>
            <span class="sg-find-count">Enter = search</span></div>
        </div>
        <div class="sg-find-pane" data-pane="all">
          <p class="sg-find-desc">Every WATERNOTBI anomaly a script can fix now.</p>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="knw-detect-btn">Detect all</button></div>
        </div>
      </div>
      <p class="hint-text" id="knw-link" style="margin:12px 0 0;"></p>
      <div id="knw-kpis" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="card-header"><h2>Fix with script</h2></div>
      <div class="knw-tools">
        <input id="knw-search" class="text-input text-input-sm" placeholder="Filter: account, customer, NISS, item to bill, anomaly id…" />
        <span class="hint-text" id="knw-search-count"></span>
      </div>
      <div class="grid-wrap"><table class="data-grid" id="knw-table">
        <thead><tr><th><input type="checkbox" id="knw-all" aria-label="Select all shown except decide first" /></th><th>What the script does</th><th>Account</th>
          <th>Billing date</th><th>Water</th><th>Sanitary</th><th>Anomaly</th></tr></thead>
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
        <li>Release: item to bill STTOBILL00 → STTOBILL01 (only if still 00).</li>
        <li>Cancel: item to bill STTOBILL00 → STTOBILL04 (only if still 00).</li>
        <li>Anomaly → ESTAN00005 (only if still its pending status). Every row stamped; rollback below. Readings are not changed.</li></ol></details>
      <pre class="script-output" id="knw-out"></pre>
      <div class="key-panel-row"><button type="button" class="btn btn-pill" id="knw-copy">Copy</button><button type="button" class="btn btn-pill" id="knw-dl">Download</button></div>
      <details hidden><summary>Rollback</summary><pre class="script-output" id="knw-rb"></pre>
        <div class="key-panel-row"><button type="button" class="btn btn-pill" id="knw-rb-copy">Copy</button><button type="button" class="btn btn-pill" id="knw-rb-dl">Download</button></div></details>
    </div>`;
  const el = (id) => document.getElementById(id);
  const panel = sgStd.scriptPanel({ out: "knw-out", rollback: "knw-rb", copy: "knw-copy", download: "knw-dl", rbCopy: "knw-rb-copy", rbDownload: "knw-rb-dl",
    name: () => `known_waternotbi_${new Date().toISOString().slice(0, 10)}` });
  const idOf = (r) => String(r.id_anomalous);

  function visible() {
    const terms = sgStd.terms(el("knw-search"));
    return S.rows.filter((r) => (!S.filter || r.group === S.filter)
      && sgStd.matches(terms, [r.id_anomalous, r.account, r.customer, r.san_niss, r.wat_niss, r.san_itb, r.wat_itb, r.wat_bill, r.what]));
  }
  const item = (id, status, a, b, u) => `${esc(id)} ${sgStd.pill(String(status || "-"))}<small>${esc(day(a))} to ${esc(day(b))} · usage ${use(u)}</small>`;
  function row(r) {
    const id = idOf(r);
    return `<tr><td><input type="checkbox" data-knw-id="${esc(id)}" ${S.sel.has(id) ? "checked" : ""} aria-label="Select anomaly ${esc(id)}" /></td>
      <td class="knw-what">${esc(r.what)}</td>
      <td><b>${esc(r.account)}</b><small>${esc(r.customer || "")}</small><small>${esc(r.san_niss || "")}</small></td>
      <td>${esc(day(r.billing_date))}<small>${esc(r.period_name || r.id_billing_period)}</small></td>
      <td>${item(r.wat_itb, r.wat_itb_status, r.wat_ini, r.wat_end, r.wat_usage)}</td>
      <td>${item(r.san_itb, r.san_itb_status, r.san_ini, r.san_end, r.san_usage)}</td>
      <td>${esc(id)}<small>${sgStd.pill(String(r.anomalous_status || "-"))}</small></td></tr>`;
  }
  function render() {
    const d = S.d, groups = d ? d.groups : [], rows = visible();
    sgStd.kpis(el("knw-kpis"), [
      { key: "all", label: "Can fix with script", value: d ? d.count : "-", tone: "info", sub: d ? `${fmt(d.ready)} ticked, ready to generate` : "" },
      ...groups.map((g) => ({ key: g.key, label: g.label, value: g.count, tone: g.key === "decide" && g.count ? "warn" : "neutral", sub: g.key === "decide" ? "not ticked" : "ticked" })),
    ], { active: S.filter || "all", onPick: (k) => { S.filter = !k || k === "all" || S.filter === k ? null : k; render(); } });
    el("knw-link").innerHTML = d ? `<b>${fmt(d.manual_count)}</b> other WATERNOTBI anomalies have no script yet, because the Water needs work first: <button type="button" class="btn btn-pill-sm" data-knw-open>See what to do</button>` : "";
    el("knw-table").querySelector("tbody").innerHTML = groups.map((g) => {
      const part = rows.filter((r) => r.group === g.key);
      return part.length ? `<tr class="knw-group is-${g.key}"><td colspan="7"><b>${esc(g.label)} (${fmt(part.length)})</b><small>${esc(HINT[g.key] || "")}</small></td></tr>${part.map(row).join("")}` : "";
    }).join("") || `<tr><td colspan="7"><div class="kna-empty">${S.loaded ? (S.rows.length ? "No anomaly matches the filter." : "✅ Nothing to fix with a script.") : "⏳ Scanning…"}</div></td></tr>`;
    const tickable = rows.filter((r) => r.preselect);
    el("knw-all").checked = tickable.length > 0 && tickable.every((r) => S.sel.has(idOf(r)));
    el("knw-selcount").textContent = fmt(S.sel.size);
    const b = el("knw-gen-btn"); b.disabled = !S.sel.size;
    b.textContent = S.sel.size ? `Generate script (${fmt(S.sel.size)})` : "Generate script";
  }
  async function scan(inputs = "", prefer = false) {
    const b = el("knw-detect-btn"), sb = el("knw-find-btn"); if (b.disabled) return;
    b.disabled = sb.disabled = true;
    const t0 = Date.now(), label = inputs ? "Searching" : "Scanning";
    el("knw-meta").textContent = `⏳ ${label}…`;
    const tick = setInterval(() => { el("knw-meta").textContent = `⏳ ${label}… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const d = await api("/api/known-anomalies/waternotbi/detect", { method: "POST", body: { inputs, cache: prefer ? "prefer" : "refresh" } });
      if ((d.version || 0) < 5) throw new Error("This page changed - restart ScriptGen once to load it.");
      S.d = d; S.rows = d.rows || []; S.loaded = true; S.filter = null;
      S.sel = new Set(S.rows.filter((r) => r.preselect).map(idOf));
      clearInterval(tick);
      sgStd.scanMeta(el("knw-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: sgStd.scopeNote(d.searched || []) });
      if (!inputs) { K.setPart("waternotbi", d.count); K.setPart("waterpending", d.manual_count); }
      render();
      if (d.from_cache) setTimeout(() => scan("", false), 0);
    } catch (err) { el("knw-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true); }
    finally { clearInterval(tick); b.disabled = sb.disabled = false; }
  }
  async function generate() {
    const n = S.rows.filter((r) => r.group === "decide" && S.sel.has(idOf(r))).length;
    if (n && !confirm(`${n} selected item(s) hold usage that was never billed. Cancelling them means that usage is not billed.\n\nPut them in the script anyway?`)) return;
    const b = el("knw-gen-btn"); b.disabled = true;
    try {
      const d = await api("/api/known-anomalies/waternotbi/generate", { method: "POST", body: {
        anomaly_ids: [...S.sel], program: el("knw-program").value, audit_user: el("knw-user").value, clean: el("knw-clean").checked } });
      panel.show(d.sql, d.rollback_sql);
      el("knw-script-card").hidden = false; el("knw-script-card").scrollIntoView({ behavior: "smooth", block: "start" });
      const g = d.groups, parts = [[g.release, "Sanitary released"], [g.cancel + g.decide, "duplicate(s) cancelled"], [g.both, "Water + Sanitary released"]].filter((x) => x[0]);
      el("knw-gen-summary").textContent = `${parts.map((x) => `${x[0]} ${x[1]}`).join(", ")}${d.not_selected_gone ? ` · ${d.not_selected_gone} no longer fixable, left out` : ""} · saved in History`;
      showToast("Script generated.");
    } catch (err) { showToast(err.message, true); }
    finally { b.disabled = !S.sel.size; }
  }
  // the card number is filled when Anomalies Statistics opens (same scan as the page, kept for both cards)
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
  root.addEventListener("click", (e) => { if (e.target.closest("[data-knw-open]")) K.open("waterpending"); });
  root.addEventListener("change", (e) => {
    if (e.target.id === "knw-all") { visible().filter((r) => r.preselect).forEach((r) => { if (e.target.checked) S.sel.add(idOf(r)); else S.sel.delete(idOf(r)); }); render(); return; }
    const cb = e.target.closest("[data-knw-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.knwId); else S.sel.delete(cb.dataset.knwId);
    render();
  });
  render();
  window.knownWaternotbi = { scan, state: S };
})();
