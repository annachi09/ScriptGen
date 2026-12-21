/* =====================================================================
   ScriptGen - Anomalies Statistics > Known technical anomalies, case 3 ERRTARIFF "Incorrect tariff" (RJ 2026-12-21).
   RJ: "create new one for incorrect tariff, if it is [electricity], sanitary or water add a column if the one with anomaly
   has different billing class compared to the rest of the contracted service same as its id payment form, do not include
   rate in the checking of billing class".
   GET /api/known-anomalies/errtariff/count | POST /detect { inputs, cache } (app/core/known_errtariff.py). Read only.
   Renders into #kna-v3 (case switch in sg-known-anomalies.js, window.sgKnown).
   UI standard: Find / KPIs / Results (data-grid -> shared CSV / Excel bar + Query used).
   RJ 2026-12-21 (16:13): "the main driver is it has an existing unresolved incorrect tariff anomaly, only those will be
   listed. I need to have the account and the supply where anomaly is detected and the compared other service. group it
   by the service" -> grouped by the anomaly's service (a header row per service = skipped by the CSV / Excel export),
   one row per anomaly x compared service (account | anomaly supply | compared service + its NISS | check);
   an anomaly with nothing to compare keeps one row ("No other service").
   ===================================================================== */
(function () {
  const root = document.getElementById("kna-v3");
  const K = window.sgKnown;
  if (!root || !K) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (v) => String(v || "").slice(0, 10);
  const S = { d: null, rows: [], filter: null, svc: "", loaded: false };

  const css = document.createElement("style");
  css.textContent = `
  #kna-v3 td small{display:block;color:var(--text-secondary);font-size:11.5px}
  #kna-v3 .ket-pill{display:inline-block;font-size:11.5px;font-weight:600;padding:2px 9px;border-radius:999px;white-space:nowrap}
  #kna-v3 .ket-pill.different{background:rgba(239,68,68,.12);color:#dc2626}
  #kna-v3 .ket-pill.same{background:rgba(22,163,74,.12);color:#15803d}
  #kna-v3 .ket-pill.alone{background:rgba(100,116,139,.14);color:var(--text-secondary)}
  #kna-v3 .ket-pill.other_err{background:rgba(245,158,11,.14);color:#b45309}
  #kna-v3 .ket-err{font-size:10.5px;font-weight:700;color:#b45309;margin-left:4px}
  #kna-v3 .ket-o{display:block;font-size:11.5px;color:var(--text-secondary);white-space:nowrap}
  #kna-v3 .ket-o.diff{color:#dc2626;font-weight:600}
  #kna-v3 .ket-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}
  #kna-v3 .ket-tools .text-input{flex:1 1 220px;min-width:180px}
  #kna-v3 tr.ket-grp td{background:var(--surface-2,rgba(99,102,241,.07));font-weight:700;font-size:13px;padding:9px 12px;border-top:2px solid var(--border,#e5e7eb)}
  #kna-v3 tr.ket-grp td span{font-weight:500;color:var(--text-secondary);margin-left:8px;font-size:12px}
  #kna-v3 tr.ket-cont td.ket-a{opacity:.45}
  #kna-v3 td.ket-cmp-diff{color:#dc2626;font-weight:600}`;
  document.head.appendChild(css);

  root.innerHTML = `
    <div class="card">
      <div class="kna-head">
        <h2>⚙ Known technical anomalies</h2>
        <span class="kna-chip">🏷️ Incorrect tariff <code>ERRTARIFF</code></span>
        <span class="kna-meta" id="ket-meta">Not scanned yet</span>
      </div>
      <details class="hx-hint" style="margin-top:8px;"><summary>ⓘ How this works</summary>
        <p class="hint-text">Pending <b>ERRTARIFF</b> anomalies ("Tariff does not match with RSC + Exceptional tariff") on electricity, water or sanitary.
        The anomaly's contract is the one of its billing service. <b>Billing class check</b>: its <code>BILLING_CLASS</code> is compared with the other
        contracted services of the same <code>ID_PAYMENT_FORM</code> - <b>Rate (176), Terminated and Cancelled left out</b>. Tagged <b>Different</b> only when a
        service with another class has <b>no pending ERRTARIFF</b> of its own; when only services that also have ERRTARIFF differ it is shown apart, not tagged.
        <b>No other service</b> = nothing to compare. Read only.</p></details>
      <div class="sg-find" data-sg-find="ket" style="margin-top:10px;">
        <div class="sg-find-modes" role="tablist">
          <button type="button" data-mode="search">Search</button>
          <button type="button" data-mode="all" class="is-active">Detect all</button>
        </div>
        <div class="sg-find-pane" data-pane="search" hidden>
          <textarea id="ket-find" class="text-input sg-find-input" rows="2" placeholder="Account, NISS, contracted service or anomaly id - one per line or comma separated"></textarea>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="ket-find-btn">Search</button>
            <span class="sg-find-count">Enter = search</span></div>
        </div>
        <div class="sg-find-pane" data-pane="all">
          <p class="sg-find-desc">Every pending ERRTARIFF anomaly (~2 s).</p>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="ket-detect-btn">Detect all</button></div>
        </div>
      </div>
      <div id="ket-kpis" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="card-header"><h2>Pending ERRTARIFF</h2></div>
      <div class="ket-tools">
        <input id="ket-search" class="text-input text-input-sm" placeholder="Filter: account, customer, NISS, tariff, billing class…" />
        <select id="ket-svc" class="text-input text-input-sm" style="width:auto;"><option value="">All services</option></select>
        <span class="hint-text" id="ket-search-count"></span>
        <span class="hint-text" id="ket-shown"></span>
      </div>
      <div class="grid-wrap"><table class="data-grid" id="ket-table">
        <thead><tr><th>Account</th><th>Supply with the anomaly (NISS)</th><th>Anomaly · item to bill</th><th>Tariff · exceptional tariff</th>
          <th>Billing class</th><th>Compared service</th><th>Compared supply (NISS)</th><th>Compared contract · status</th>
          <th>Compared billing class</th><th>Check</th></tr></thead>
        <tbody></tbody></table></div>
    </div>`;
  const el = (id) => document.getElementById(id);

  const PRED = { all: () => true, different: (r) => r.bc_check === "different", same: (r) => r.bc_check === "same",
    alone: (r) => r.bc_check === "alone", other_err: (r) => r.bc_check === "other_err" };
  function visible() {
    const terms = sgStd.terms(el("ket-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r)) && (!S.svc || r.service === S.svc)
      && sgStd.matches(terms, [r.id_anomalous, r.account, r.customer, r.niss, r.cs, r.rate_code, r.fare_name, r.billing_class_name, r.cod_exctariff, r.rsc, r.bc_others_text,
        (r.others_list || []).map((o) => o.niss)]));
  }
  const SVC_ORDER = ["Electricity", "Water", "Sanitary"];
  // one row per anomaly x compared service; the anomaly's own cells repeat (faded) so every exported row is complete
  function rowsOf(r) {
    const a = `<td class="ket-a"><b>${esc(r.account)}</b><small>${esc(r.customer || "")}</small></td>
      <td class="ket-a"><b>${esc(r.niss || "-")}</b><small>${esc(r.service)} · CS ${esc(r.cs)} · ${esc(r.cs_status_name)}</small></td>
      <td class="ket-a">${esc(r.id_anomalous)}<small>${esc(r.anomalous_status)} · ${esc(day(r.detection_date))} · ITB ${esc(r.itb || "-")} ${esc(r.itb_status || "")} · ${esc(r.period_name || "")}</small></td>
      <td class="ket-a"><b>${esc(r.rate_code || "-")}</b><small>${esc(r.cod_exctariff || "-")} ${esc(r.exctariff_name || "")} · RSC ${esc(r.rsc || "-")}</small></td>
      <td class="ket-a"><b>${esc(r.billing_class_name || r.billing_class || "-")}</b><small>${esc(r.billing_class || "")}</small></td>`;
    const list = r.others_list || [];
    if (!list.length) return [`<tr>${a}<td colspan="4" class="hint-text">No other service on the account (Rate / Terminated / Cancelled left out)</td>` +
      `<td><span class="ket-pill alone">${esc(r.bc_check_label)}</span></td></tr>`];
    return list.map((o, i) => {
      const diff = !o.same;
      const tag = o.same ? `<span class="ket-pill same">Same class</span>`
        : o.errtariff ? `<span class="ket-pill other_err">Different · has ERRTARIFF</span>` : `<span class="ket-pill different">Different class</span>`;
      return `<tr${i ? ' class="ket-cont"' : ""}>${a}<td><b>${esc(o.service)}</b></td><td>${esc(o.niss || "-")}</td>
        <td>${esc(o.cs)}<small>${esc(o.status)}</small></td>
        <td class="${diff ? "ket-cmp-diff" : ""}">${esc(o.billing_class_name || o.billing_class || "-")}<small>${esc(o.billing_class || "")}</small></td>
        <td>${tag}${o.errtariff ? '<span class="ket-err">ERRTARIFF</span>' : ""}</td></tr>`;
    });
  }
  function render() {
    const d = S.d || {};
    sgStd.kpis(el("ket-kpis"), [
      { key: "all", label: "Pending", value: S.d ? d.count : "-", tone: d.count ? "warn" : "ok",
        sub: S.d ? Object.entries(d.by_service || {}).map(([k, v]) => `${k} ${fmt(v)}`).join(" · ") : "" },
      { key: "different", label: "Different billing class", value: S.d ? d.different : "-", tone: S.d && d.different ? "bad" : "neutral", sub: "other service without ERRTARIFF" },
      { key: "same", label: "Same billing class", value: S.d ? d.same : "-", tone: "info" },
      { key: "alone", label: "No other service", value: S.d ? d.alone : "-", tone: "neutral" },
      { key: "other_err", label: "Differs, other has ERRTARIFF", value: S.d ? d.other_err : "-", tone: "neutral", sub: "not tagged" },
    ], { active: S.filter, onPick: (k) => { S.filter = !k || S.filter === k ? null : k; render(); } });
    const rows = visible();
    el("ket-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)}`;
    const groups = {};
    rows.slice(0, 2000).forEach((r) => (groups[r.service] = groups[r.service] || []).push(r));
    const names = Object.keys(groups).sort((x, y) => ((SVC_ORDER.indexOf(x) + 1) || 9) - ((SVC_ORDER.indexOf(y) + 1) || 9) || x.localeCompare(y));
    el("ket-table").querySelector("tbody").innerHTML = names.map((g) => {
      const list = groups[g];
      const diff = list.filter((r) => r.bc_check === "different").length;
      return `<tr class="ket-grp"><td colspan="10">${esc(g)} · ${fmt(list.length)} anomal${list.length === 1 ? "y" : "ies"}` +
        `<span>${fmt(new Set(list.map((r) => r.account)).size)} account(s) · ${fmt(diff)} with a different billing class</span></td></tr>` +
        list.flatMap(rowsOf).join("");
    }).join("")
      || `<tr><td colspan="10"><div class="kna-empty">${S.loaded ? (S.rows.length ? "No anomaly matches the filter." : "No pending ERRTARIFF anomaly.") : "Scanning…"}</div></td></tr>`;
  }
  async function scan(inputs = "", prefer = false) {
    const b = el("ket-detect-btn"), sb = el("ket-find-btn"); if (b.disabled) return;
    b.disabled = sb.disabled = true;
    const t0 = Date.now(), label = inputs ? "Searching" : "Scanning";
    const tick = setInterval(() => { el("ket-meta").textContent = `⏳ ${label}… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    try {
      const d = await Promise.race([
        api("/api/known-anomalies/errtariff/detect", { method: "POST", body: { inputs, cache: prefer ? "prefer" : "refresh" } }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("No answer after 90 s - the database may be busy. Try Detect all again.")), 90000)),
      ]);
      S.d = d; S.rows = d.rows || []; S.loaded = true; S.filter = null;
      const svcs = [...new Set(S.rows.map((r) => r.service))].sort();
      el("ket-svc").innerHTML = `<option value="">All services</option>` + svcs.map((v) => `<option${v === S.svc ? " selected" : ""}>${esc(v)}</option>`).join("");
      clearInterval(tick);
      sgStd.scanMeta(el("ket-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(d.searched || [])} · read only` });
      if (d.from_cache) el("ket-meta").textContent += ` · from ${new Date(d.cached_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, refreshing…`;
      if (!inputs) K.setPart("errtariff", d.count);
      render();
      if (d.from_cache) setTimeout(() => scan("", false), 0);
    } catch (err) {
      const msg = /not found|method not allowed/i.test(err.message) ? "This case is new - restart ScriptGen once to load it." : err.message;
      el("ket-meta").textContent = `⚠ ${msg}`; showToast(msg, true);
    } finally { clearInterval(tick); b.disabled = sb.disabled = false; }
  }
  document.querySelector('.nav-item[data-page="anomalystats"]')?.addEventListener("click", async () => {
    if (S.loaded || S.counting) return;
    S.counting = true;
    try { const d = await api("/api/known-anomalies/errtariff/count", { quiet: true }); if (!S.loaded) K.setPart("errtariff", d.count); }
    catch (_) { if (!S.loaded) K.setPart("errtariff", "—"); }
    finally { S.counting = false; }
  });
  K.onCase((key) => { if (key === "errtariff" && !S.loaded) scan("", true); });
  el("ket-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="ket"]'), { onSearch: (t) => scan(t) });
  sgStd.bindFilter(el("ket-search"), el("ket-search-count"), render);
  el("ket-svc").addEventListener("change", (e) => { S.svc = e.target.value; render(); });
  render();
  window.knownErrtariff = { scan, state: S };
})();
