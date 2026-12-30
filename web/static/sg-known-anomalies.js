/* =====================================================================
   ScriptGen - Anomalies Statistics, tab "Known technical anomalies" (RJ 2026-12-21).
   RJ: "add a new tab, known technical anomaly, 1st variant is the water and sanitary consumption mismatch. List all
   with pending anomaly of this type. List the consumption of water vs sanitary in ... ITEM_TO_BILL_XML and
   READING_ITEM_TO BILL, the upgrade script is to make them similar. we will follow the ready usage in
   READING_ITEM_TO_BILL of water" -> full Water total; script also moves the Sanitary ITB 00 -> 01 and resolves the
   anomaly (ESTAN00005).
   POST /api/known-anomalies/sanwatusg/detect { inputs } | /generate { anomaly_ids, program, audit_user, clean }
   (app/core/known_anomalies.py). UI standard: header info (collapsed) / Find / KPIs / Results / Fix script.
   CSV / Excel + "selected / filtered" come from sg-tabletools.js. anomstats.js ignores this tab (kind "known").
   ===================================================================== */
(function () {
  const btn = document.querySelector('#page-anomalystats [data-as-top="known"]');   // RJ 2026-12-21: top tab, not a tab card
  const root = document.getElementById("kna-root");
  if (!btn || !root) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const num = (v) => { const n = Number(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : null; };
  const u3 = (v) => { const n = num(v); return n == null ? "-" : n.toLocaleString(undefined, { maximumFractionDigits: 3 }); };
  const S = { d: null, rows: [], sel: new Set(), filter: null, loaded: false };

  // RJ 2026-12-21 "this layout is very badly designed ... you can do better": card per anomaly with Water | Sanitary
  // side by side (big numbers, mismatch in red, the fix as "0 -> 22.338"), compact header, Cards / Table toggle,
  // sticky "n selected - Generate" bar. Table view keeps a data-grid (shared CSV / Excel bar).
  const css = document.createElement("style");
  css.textContent = `
  #kna-root{--kw:#0ea5e9;--ks:#a855f7;--kok:#16a34a;--kbad:#dc2626}
  .kna-head{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  .kna-head h2{margin:0;font-size:18px}
  .kna-chip{display:inline-flex;align-items:center;gap:8px;padding:5px 12px;border-radius:999px;font-size:12.5px;font-weight:600;
    background:color-mix(in srgb,var(--kw) 12%,transparent);border:1px solid color-mix(in srgb,var(--kw) 35%,transparent)}
  .kna-chip code{font-size:11px;opacity:.8}
  .kna-meta{margin-left:auto;font-size:12px;color:var(--text-secondary)}
  .kna-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0 12px}
  .kna-tools .text-input{flex:1 1 220px;min-width:180px}
  .kna-seg{display:inline-flex;border:1px solid var(--card-border);border-radius:999px;overflow:hidden}
  .kna-seg button{font:inherit;font-size:12.5px;padding:5px 12px;border:0;background:none;color:inherit;cursor:pointer}
  .kna-seg button.is-on{background:var(--accent,#6366f1);color:#fff}
  .kna-list{display:flex;flex-direction:column;gap:12px}
  .kna-card{border:1px solid var(--card-border);border-radius:16px;background:var(--card-bg);overflow:hidden;transition:box-shadow .15s,border-color .15s}
  .kna-card:hover{box-shadow:0 10px 24px rgba(15,23,42,.08)}
  .kna-card.is-sel{border-color:color-mix(in srgb,var(--accent,#6366f1) 55%,transparent)}
  .kna-card.is-bad{border-left:4px solid var(--kbad)}
  .kna-top{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:12px 16px;border-bottom:1px solid var(--card-border)}
  .kna-top input{width:17px;height:17px}
  .kna-acc{font-weight:700;font-size:15px}
  .kna-cust{color:var(--text-secondary);font-size:13px}
  .kna-tag{font-size:11.5px;padding:2px 9px;border-radius:999px;background:rgba(127,127,127,.1);color:var(--text-secondary)}
  .kna-state{margin-left:auto;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px}
  .kna-state.ok{background:rgba(245,158,11,.14);color:#b45309}
  .kna-state.bad{background:rgba(239,68,68,.12);color:var(--kbad)}
  .kna-body{display:grid;grid-template-columns:1fr 1fr 190px;gap:0}
  .kna-side{padding:12px 16px;border-right:1px solid var(--card-border)}
  .kna-side h4{margin:0 0 8px;font-size:12px;text-transform:uppercase;letter-spacing:.08em;display:flex;gap:6px;align-items:center}
  .kna-side.w h4{color:var(--kw)} .kna-side.s h4{color:var(--ks)}
  .kna-m{display:flex;justify-content:space-between;align-items:baseline;gap:8px;padding:4px 0}
  .kna-m span{font-size:12px;color:var(--text-secondary)}
  .kna-m b{font-size:20px;font-variant-numeric:tabular-nums;letter-spacing:-.01em}
  .kna-m b.bad{color:var(--kbad)} .kna-m b.ok{color:var(--kok)}
  .kna-sub{font-size:11.5px;color:var(--text-secondary);margin-top:4px;font-family:ui-monospace,Consolas,monospace}
  .kna-fix{padding:12px 16px;display:flex;flex-direction:column;justify-content:center;gap:6px;
    background:color-mix(in srgb,var(--accent,#6366f1) 6%,transparent)}
  .kna-fix small{font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:var(--text-secondary);font-weight:700}
  .kna-arrow{display:flex;align-items:center;gap:8px;font-variant-numeric:tabular-nums}
  .kna-arrow s{color:var(--kbad);text-decoration:none;font-size:15px}
  .kna-arrow i{font-style:normal;color:var(--text-secondary)}
  .kna-arrow b{color:var(--kok);font-size:20px}
  .kna-fix p{margin:0;font-size:11.5px;color:var(--text-secondary)}
  .kna-empty{padding:30px;text-align:center;color:var(--text-secondary);border:1px dashed var(--card-border);border-radius:16px}
  .kna-bar{position:sticky;bottom:0;z-index:5;display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-top:14px;padding:12px 16px;
    border-radius:16px;background:var(--card-bg);border:1px solid var(--card-border);box-shadow:0 -6px 20px rgba(15,23,42,.10)}
  .kna-bar b{font-size:15px}
  .kna-bar .grow{flex:1}
  .kna-bar .text-input{width:150px}
  .kna-opt{position:relative}
  .kna-opt summary{cursor:pointer;list-style:none;font-size:12.5px;padding:6px 12px;border:1px solid var(--card-border);border-radius:999px}
  .kna-opt[open] > div{position:absolute;bottom:calc(100% + 8px);right:0;z-index:6;display:flex;flex-direction:column;gap:8px;padding:12px;
    background:var(--card-bg);border:1px solid var(--card-border);border-radius:12px;box-shadow:0 12px 30px rgba(15,23,42,.18);min-width:240px}
  @container knaw (max-width: 760px){.kna-body{grid-template-columns:1fr 1fr}.kna-fix{grid-column:1 / -1;flex-direction:row;align-items:center;flex-wrap:wrap;gap:12px}
    .kna-side.s{border-right:0}.kna-fix{border-top:1px solid var(--card-border)}}
  @container knaw (max-width: 460px){.kna-body{grid-template-columns:1fr}.kna-side{border-right:0;border-bottom:1px solid var(--card-border)}}
  #kna-root{container:knaw / inline-size}
  .as-top-tabs{display:inline-flex;gap:4px;padding:4px;margin:0 0 14px;border:1px solid var(--card-border);border-radius:12px;background:var(--card-bg)}
  .as-top-tab{display:inline-flex;align-items:center;gap:8px;font:inherit;font-size:13.5px;font-weight:600;padding:8px 16px;border:0;border-radius:9px;
    background:none;color:var(--text-secondary);cursor:pointer}
  .as-top-tab:hover{color:var(--text-primary);background:color-mix(in srgb,var(--text-primary) 5%,transparent)}
  .as-top-tab.is-active{background:var(--accent,#6366f1);color:#fff}
  .as-top-n{font-size:12px;font-weight:700;padding:1px 8px;border-radius:999px;background:rgba(127,127,127,.16)}
  .as-top-tab.is-active .as-top-n{background:rgba(255,255,255,.22)}
  .as-top-n.is-alarm{color:#ef4444} .as-top-tab.is-active .as-top-n.is-alarm{color:#fff}
  .kna-cases{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px;margin-bottom:14px}
  .kna-case{display:flex;align-items:center;gap:12px;text-align:left;font:inherit;color:inherit;cursor:pointer;padding:12px 14px;
    border-radius:14px;border:1px solid var(--card-border);background:var(--card-bg);transition:border-color .12s,box-shadow .12s}
  .kna-case:hover{box-shadow:0 6px 18px rgba(15,23,42,.07)}
  .kna-case.is-on{border-color:var(--accent,#6366f1);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,#6366f1) 18%,transparent)}
  .kna-case .ic{font-size:22px}
  .kna-case .tx{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
  .kna-case .tx b{font-size:13.5px}
  .kna-case .tx span{font-size:11.5px;color:var(--text-secondary)}
  .kna-case .n{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}
  .kna-case .n.is-alarm{color:#ef4444}
  .kna-m b{font-size:18px}`;
  document.head.appendChild(css);

  // RJ 2026-12-21 "make another case for WATERNOTBI": one switch per known case; case 1 lives here (#kna-v1),
  // case 2 in sg-known-waternotbi.js (#kna-v2). The tab number = sum of the cases.
  const CASES = [
    { key: "sanwatusg", icon: "💧", title: "Water vs Sanitary consumption", code: "SANWATUSG" },
    { key: "waternotbi", icon: "🚰", title: "SANITARY - H2O notbilled", code: "WATERNOTBI · fix with script" },   // RJ 2026-12-28 rename
    { key: "waterpending", icon: "⏳", title: "Work needed first", code: "WATERNOTBI · no script yet" },   // RJ 2026-12-28 (sg-known-waterpending.js)
    { key: "errtariff", icon: "🏷️", title: "Incorrect tariff", code: "ERRTARIFF" },   // RJ 2026-12-21 case 3 (sg-known-errtariff.js)
  ];
  const K = window.sgKnown = { parts: {}, active: "sanwatusg", listeners: [],
    setPart(key, n) {
      K.parts[key] = n;
      const c = root.querySelector(`[data-kna-case="${key}"] .n`);
      if (c) { c.textContent = typeof n === "number" ? fmt(n) : n; c.classList.toggle("is-alarm", Number(n) > 0); }
      const vals = Object.values(K.parts), nums = vals.filter((v) => typeof v === "number");
      const tab = document.querySelector('[data-as-count="known"]');
      if (tab && vals.length) { const t = nums.reduce((a, b) => a + b, 0); tab.textContent = nums.length ? fmt(t) : "—"; tab.classList.toggle("is-alarm", t > 0); }
    },
    onCase(fn) { K.listeners.push(fn); } };
  root.innerHTML = `
    <div class="kna-cases" role="tablist" aria-label="Known anomaly case">${CASES.map((c, i) => `
      <button type="button" class="kna-case${i ? "" : " is-on"}" data-kna-case="${c.key}" role="tab" aria-selected="${i ? "false" : "true"}">
        <span class="ic">${c.icon}</span><span class="tx"><b>${c.title}</b><span>${c.code}</span></span><span class="n">…</span></button>`).join("")}
    </div>
    <div id="kna-v1">
    <div class="card">
      <div class="kna-head">
        <h2>⚙ Known technical anomalies</h2>
        <span class="kna-chip">💧 Water vs 🚿 Sanitary consumption <code>SANWATUSG</code></span>
        <span class="kna-meta" id="kna-meta">Not scanned yet</span>
      </div>
      <details class="hx-hint" style="margin-top:8px;"><summary>ⓘ How this works</summary>
        <p class="hint-text">Pending billing anomalies of type <b>SANWATUSG</b> sit on the <b>Sanitary</b> item to bill (STTOBILL00). Its Water twin is
        the account's Water item to bill of the same period. Both are compared in <code>READINGS_ITEMSTOBILL.READY_USAGE</code> and in the
        item-to-bill XML <code>&lt;consumption&gt;</code>. The fix copies the <b>Water total</b> to the Sanitary side, moves the Sanitary item to
        STTOBILL01 and resolves the anomaly (ESTAN00005).</p></details>
      <div class="sg-find" data-sg-find="kna" style="margin-top:10px;">
        <div class="sg-find-modes" role="tablist">
          <button type="button" data-mode="search">🔎 Search</button>
          <button type="button" data-mode="all" class="is-active">⚡ Detect all</button>
        </div>
        <div class="sg-find-pane" data-pane="search" hidden>
          <textarea id="kna-find" class="text-input sg-find-input" rows="2" placeholder="Account, NISS or anomaly id - one per line or comma separated"></textarea>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="kna-find-btn">🔎 Search</button>
            <span class="sg-find-count" id="kna-find-count">Enter = search</span></div>
        </div>
        <div class="sg-find-pane" data-pane="all">
          <p class="sg-find-desc">Every pending SANWATUSG anomaly.</p>
          <div class="sg-find-side"><button type="button" class="btn btn-pill sg-find-go" id="kna-detect-btn">⚡ Detect all</button></div>
        </div>
      </div>
      <div id="kna-kpis" style="margin-top:12px;"></div>
    </div>
    <div class="card">
      <div class="kna-tools">
        <input id="kna-search" class="text-input text-input-sm" placeholder="Filter: account, customer, NISS, anomaly id…" />
        <span class="hint-text" id="kna-search-count"></span>
        <span class="kna-seg" role="group" aria-label="View"><button type="button" data-kna-view="cards" class="is-on">▦ Cards</button><button type="button" data-kna-view="table">☰ Table</button></span>
        <label class="hint-text"><input type="checkbox" id="kna-all" /> select all shown</label>
        <span class="hint-text" id="kna-shown"></span>
      </div>
      <div id="kna-list" class="kna-list"></div>
      <div id="kna-tablewrap" hidden><div class="grid-wrap"><table class="data-grid" id="kna-table">
        <thead><tr><th></th><th>Anomaly</th><th>Account</th><th>Period</th><th>Water READY_USAGE</th><th>Water XML</th><th>Sanitary READY_USAGE</th><th>Sanitary XML</th><th>Sanitary after fix</th><th>Status</th></tr></thead>
        <tbody></tbody></table></div></div>
      <div class="kna-bar">
        <span><b id="kna-selcount">0</b> selected</span>
        <span class="grow"></span>
        <details class="kna-opt"><summary>⚙ Options</summary><div>
          <label class="hint-text">UPDATE_PROGRAM<br><input id="kna-program" class="text-input text-input-sm" value="KNOWN_SANWATUSG" style="width:100%;" /></label>
          <label class="hint-text">UPDATE_USER<br><input id="kna-user" class="text-input text-input-sm" value="RMA" style="width:100%;" /></label>
          <label class="hint-text"><input type="checkbox" id="kna-clean" /> Clean script (no comments)</label></div></details>
        <button type="button" class="btn btn-primary" id="kna-gen-btn" disabled>⚙ Generate script</button>
      </div>
    </div>
    <div class="card" id="kna-script-card" hidden>
      <div class="card-header"><h2>Fix script</h2><div class="card-header-actions"><span class="hint-text" id="kna-gen-summary"></span></div></div>
      <details class="hx-hint"><summary>What this script does</summary><ol class="hint-text">
        <li>Sanitary <code>READINGS_ITEMSTOBILL.READY_USAGE</code> = Water READY_USAGE total (only if still the old value).</li>
        <li>Sanitary XML <code>&lt;consumption&gt;</code> = the same number (only if the old node is still there).</li>
        <li>Sanitary item to bill STTOBILL00 → STTOBILL01.</li>
        <li>Anomaly → ESTAN00005. Every row stamped (UPDATE_DATE / USER / PROGRAM); rollback below.</li></ol></details>
      <pre class="script-output" id="kna-out"></pre>
      <div class="key-panel-row"><button type="button" class="btn btn-pill" id="kna-copy">📋 Copy</button><button type="button" class="btn btn-pill" id="kna-dl">⬇ Download</button></div>
      <details hidden><summary>Rollback</summary><pre class="script-output" id="kna-rb"></pre>
        <div class="key-panel-row"><button type="button" class="btn btn-pill" id="kna-rb-copy">📋 Copy</button><button type="button" class="btn btn-pill" id="kna-rb-dl">⬇ Download</button></div></details>
    </div>
    </div>
    <div id="kna-v2" hidden></div>
    <div id="kna-v3" hidden></div>
    <div id="kna-v4" hidden></div>`;
  const el = (id) => document.getElementById(id);
  const panel = sgStd.scriptPanel({ out: "kna-out", rollback: "kna-rb", copy: "kna-copy", download: "kna-dl", rbCopy: "kna-rb-copy", rbDownload: "kna-rb-dl",
    name: () => `known_sanwatusg_${new Date().toISOString().slice(0, 10)}` });
  S.view = "cards";

  const PRED = { all: () => true, fixable: (r) => r.fixable, check: (r) => !r.fixable };
  function visible() {
    const terms = sgStd.terms(el("kna-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && sgStd.matches(terms, [r.id_anomalous, r.account, r.customer, r.san_niss, r.wat_niss, r.san_itb, r.wat_itb]));
  }
  const same = (a, b) => a != null && b != null && Math.abs(num(a) - num(b)) < 1e-6;
  const typesText = (r) => String(r.wat_reading_types || "").replace(/(\.\d*?)0+(?=,|$)/g, "$1").replace(/\.(?=,|$)/g, "");
  function card(r) {
    const id = String(r.id_anomalous), sel = S.sel.has(id);
    const wTot = num(r.wat_ready_usage), sRu = num(r.san_ready_usage), sX = num(r.san_xml_cons), wX = num(r.wat_xml_cons);
    return `<article class="kna-card${sel ? " is-sel" : ""}${r.fixable ? "" : " is-bad"}">
      <div class="kna-top">
        <input type="checkbox" data-kna-id="${esc(id)}" ${sel ? "checked" : ""} ${r.fixable ? "" : "disabled"} aria-label="Select anomaly ${esc(id)}" />
        <span class="kna-acc">${esc(r.account)}</span><span class="kna-cust">${esc(r.customer || "")}</span>
        <span class="kna-tag">📅 ${esc(r.period_name || r.id_billing_period)}</span>
        <span class="kna-tag">anomaly ${esc(id)} · ${esc(r.anomalous_status)}</span>
        <span class="kna-state ${r.fixable ? "ok" : "bad"}">${r.fixable ? "Ready to fix" : "Check by hand"}</span>
      </div>
      <div class="kna-body">
        <div class="kna-side w"><h4>💧 Water · ${esc(r.wat_niss || "-")}</h4>
          <div class="kna-m"><span>READINGS_ITEMSTOBILL</span><b>${u3(wTot)}</b></div>
          <div class="kna-m"><span>XML &lt;consumption&gt;</span><b>${u3(wX)}</b></div>
          <div class="kna-sub">${esc(typesText(r))}</div>
          <div class="kna-sub">ITB ${esc(r.wat_itb || "-")} · ${esc(r.wat_itb_status || "")} · XML ${esc(r.wat_xml_id || "-")}</div></div>
        <div class="kna-side s"><h4>🚿 Sanitary · ${esc(r.san_niss || "-")}</h4>
          <div class="kna-m"><span>READINGS_ITEMSTOBILL</span><b class="${same(sRu, wTot) ? "ok" : "bad"}">${u3(sRu)}</b></div>
          <div class="kna-m"><span>XML &lt;consumption&gt;</span><b class="${same(sX, wTot) ? "ok" : "bad"}">${u3(sX)}</b></div>
          <div class="kna-sub">ITB ${esc(r.san_itb)} · ${esc(r.san_itb_status)} · XML ${esc(r.san_xml_id || "-")}</div>
          <div class="kna-sub">reading row ${esc(r.san_rit || "-")}</div></div>
        <div class="kna-fix"><small>Fix</small>${r.fixable
          ? `<div class="kna-arrow"><s>${u3(sRu)}</s><i>→</i><b>${u3(r.target)}</b></div><p>Sanitary row + XML · ITB → 01 · anomaly → ESTAN00005</p>`
          : `<p style="color:var(--kbad)">${esc(r.not_fixable_why)}</p>`}</div>
      </div></article>`;
  }
  function tableRow(r) {
    const id = String(r.id_anomalous);
    return `<tr><td><input type="checkbox" data-kna-id="${esc(id)}" ${S.sel.has(id) ? "checked" : ""} ${r.fixable ? "" : "disabled"} /></td>
      <td>${esc(id)}</td><td><b>${esc(r.account)}</b> ${esc(r.customer || "")}</td><td>${esc(r.period_name || r.id_billing_period)}</td>
      <td style="text-align:right;">${u3(r.wat_ready_usage)}</td><td style="text-align:right;">${u3(r.wat_xml_cons)}</td>
      <td style="text-align:right;">${u3(r.san_ready_usage)}</td><td style="text-align:right;">${u3(r.san_xml_cons)}</td>
      <td style="text-align:right;"><b>${r.fixable ? u3(r.target) : "-"}</b></td><td>${r.fixable ? "Ready to fix" : esc(r.not_fixable_why)}</td></tr>`;
  }
  function render() {
    const d = S.d || {};
    sgStd.kpis(el("kna-kpis"), [
      { key: "all", label: "Pending", value: S.d ? d.count : "-", tone: d.count ? "warn" : "ok", sub: S.d ? `${fmt(d.accounts)} accounts` : "" },
      { key: "fixable", label: "Ready to fix", value: S.d ? d.fixable : "-", tone: "info" },
      { key: "check", label: "Check by hand", value: S.d ? d.count - d.fixable : "-", tone: S.d && d.count - d.fixable ? "bad" : "neutral" },
      { key: null, label: "Usage to copy", value: S.d ? u3(d.water_total) : "-", tone: "neutral", sub: "Water total" },
    ], { active: S.filter, onPick: (k) => { S.filter = !k || S.filter === k ? null : k; render(); } });
    const rows = visible();
    el("kna-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)}`;
    const empty = `<div class="kna-empty">${S.loaded ? (S.rows.length ? "No anomaly matches the filter." : "✅ No pending SANWATUSG anomaly.") : "⏳ Scanning…"}</div>`;
    el("kna-list").hidden = S.view !== "cards"; el("kna-tablewrap").hidden = S.view !== "table";
    if (S.view === "cards") el("kna-list").innerHTML = rows.map(card).join("") || empty;
    else el("kna-table").querySelector("tbody").innerHTML = rows.map(tableRow).join("") || `<tr><td colspan="10">${empty}</td></tr>`;
    const fixShown = rows.filter((r) => r.fixable);
    el("kna-all").checked = fixShown.length > 0 && fixShown.every((r) => S.sel.has(String(r.id_anomalous)));
    el("kna-selcount").textContent = fmt(S.sel.size);
    el("kna-gen-btn").disabled = !S.sel.size;
    el("kna-gen-btn").textContent = S.sel.size ? `⚙ Generate script (${S.sel.size})` : "⚙ Generate script";
  }
  // RJ 2026-12-21 "query is not finishing ... optimize it": opening the tab shows the last Detect-all result kept by the
  // server (<= 10 min, cache "prefer") and refreshes it in the background; Detect all / Search always read live. A
  // seconds counter runs while it waits and it gives up with a clear message after 90 s instead of spinning forever.
  async function scan(inputs = "", prefer = false) {
    const b = el("kna-detect-btn"), sb = el("kna-find-btn"); if (b.disabled) return;
    b.disabled = sb.disabled = true;
    const t0 = Date.now(), label = inputs ? "Searching" : "Scanning";
    const tick = setInterval(() => { el("kna-meta").textContent = `⏳ ${label}… ${Math.round((Date.now() - t0) / 1000)} s`; }, 500);
    el("kna-meta").textContent = `⏳ ${label}…`;
    try {
      const d = await Promise.race([
        api("/api/known-anomalies/sanwatusg/detect", { method: "POST", body: { inputs, cache: prefer ? "prefer" : "refresh" } }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("No answer after 90 s - the database may be busy. Try Detect all again.")), 90000)),
      ]);
      S.d = d; S.rows = d.rows || []; S.loaded = true; S.filter = null;
      S.sel = new Set(S.rows.filter((r) => r.fixable).map((r) => String(r.id_anomalous)));
      clearInterval(tick);
      sgStd.scanMeta(el("kna-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: sgStd.scopeNote(d.searched || []) });
      if (d.from_cache) el("kna-meta").textContent += ` · from ${new Date(d.cached_at * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}, refreshing…`;
      if (!inputs) setCount(d.count);
      render();
      if (d.from_cache) setTimeout(() => scan("", false), 0);   // background refresh, after this run has finished
    } catch (err) { el("kna-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true); }
    finally { clearInterval(tick); b.disabled = sb.disabled = false; }
  }
  function setCount(n) { K.setPart("sanwatusg", n); }
  // the tab counter is filled when Anomalies Statistics opens (light COUNT, ~0.7 s), not only after opening the tab
  document.querySelector('.nav-item[data-page="anomalystats"]')?.addEventListener("click", async () => {
    if (S.loaded || S.counting) return;
    S.counting = true;
    try { const d = await api("/api/known-anomalies/sanwatusg/count", { quiet: true }); if (!S.loaded) setCount(d.count); }
    catch (_) {   // count endpoint missing (app not restarted yet) - fall back to the full list
      try { const d = await api("/api/known-anomalies/sanwatusg/detect", { method: "POST", body: { cache: "prefer" }, quiet: true }); if (!S.loaded) setCount(d.count); }
      catch (__) { if (!S.loaded) setCount("—"); }
    }
    finally { S.counting = false; }
  });
  async function generate() {
    const b = el("kna-gen-btn"); b.disabled = true;
    try {
      const d = await api("/api/known-anomalies/sanwatusg/generate", { method: "POST", body: {
        anomaly_ids: [...S.sel], program: el("kna-program").value, audit_user: el("kna-user").value, clean: el("kna-clean").checked } });
      panel.show(d.sql, d.rollback_sql);
      el("kna-script-card").hidden = false; el("kna-script-card").scrollIntoView({ behavior: "smooth", block: "start" });
      el("kna-gen-summary").textContent = `${d.anomalies} anomaly(ies) in the script${d.skipped ? ` · ${d.skipped} kept out (check by hand)` : ""}${d.not_selected_gone ? ` · ${d.not_selected_gone} no longer pending` : ""} · saved in History`;
      showToast("Script generated.");
    } catch (err) { showToast(err.message, true); }
    finally { b.disabled = !S.sel.size; }
  }

  // RJ 2026-12-21 top tabs: "Billing & reading overview" (anomstats.js: billing / reading cards + dashboard, as before) |
  // "Known Technical Anomalies" (this file). Overview cards / Menu v2-v3 open Known via [data-as-kind="known"].
  function show(on) {
    root.hidden = !on;
    const asRoot = document.getElementById("as-root"); if (asRoot) asRoot.hidden = on;
    const sub = document.querySelector("#page-anomalystats .as-subnav"); if (sub) sub.hidden = on;
    document.querySelectorAll("#page-anomalystats [data-as-top]").forEach((x) => {
      const act = (x.dataset.asTop === "known") === on; x.classList.toggle("is-active", act); x.setAttribute("aria-selected", act);
    });
  }
  document.querySelectorAll("#page-anomalystats [data-as-top]").forEach((b) => b.addEventListener("click", () => {
    const on = b.dataset.asTop === "known";
    show(on);
    if (on) openCase(K.active);
  }));
  function openCase(key) {
    K.active = key;
    root.querySelectorAll("[data-kna-case]").forEach((b) => { const on = b.dataset.knaCase === key; b.classList.toggle("is-on", on); b.setAttribute("aria-selected", on); });
    el("kna-v1").hidden = key !== "sanwatusg"; el("kna-v2").hidden = key !== "waternotbi"; el("kna-v3").hidden = key !== "errtariff"; el("kna-v4").hidden = key !== "waterpending";
    if (key === "sanwatusg" && !S.loaded) scan("", true);
    K.listeners.forEach((fn) => fn(key));
  }
  K.open = openCase;   // RJ 2026-12-28: the two WATERNOTBI cards link to each other
  root.querySelectorAll("[data-kna-case]").forEach((b) => b.addEventListener("click", () => openCase(b.dataset.knaCase)));
  el("kna-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="kna"]'), { onSearch: (t) => scan(t) });
  sgStd.bindFilter(el("kna-search"), el("kna-search-count"), render);
  el("kna-gen-btn").addEventListener("click", generate);
  root.querySelectorAll("[data-kna-view]").forEach((b) => b.addEventListener("click", () => {
    S.view = b.dataset.knaView; root.querySelectorAll("[data-kna-view]").forEach((x) => x.classList.toggle("is-on", x === b)); render();
  }));
  root.addEventListener("change", (e) => {
    if (e.target.id === "kna-all") { visible().filter((r) => r.fixable).forEach((r) => { if (e.target.checked) S.sel.add(String(r.id_anomalous)); else S.sel.delete(String(r.id_anomalous)); }); render(); return; }
    const cb = e.target.closest("[data-kna-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.knaId); else S.sel.delete(cb.dataset.knaId);
    render();
  });
  show(false);
  render();
  window.knownAnomalies = { scan, state: S };
})();
