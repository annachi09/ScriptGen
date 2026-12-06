/* =====================================================================
   ScriptGen - Sanitary tab "Water not subsidized, sanitary subsidized" (RJ 2026-12-06). Critical Overview card.
   RJ: "can you check the other way around, water is not subsidized but sanitary is" -> "disregard sanitary zero tariff"
   -> "no i mean the tariff itself" (= sanitary tariff W-SAN02 left out).
   POST /api/sanitary-status/subsidy-reverse/detect { inputs, billing_period } (app/core/sanitary_subsidy_reverse.py)
   - one row per sanitary + the water it is billed with (BILLTRIGGER_SECSUPPLY). The sanitary counts as subsidized by
   RSC 110, by contract tariff W-SAN03, or because its bill of the period was charged on W-SAN03 (whole / part).
   Mirror of wbsubsidy.js. Read only. Auto-scan / Refresh: app.js HX_REFRESH.sanitarystatus.
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("wbsr-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const money = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
  // Water tariffs that are a category of their own (W-C3 RSC 362, W-Z1 RSC 309, W-P1 Royal Palace)
  const SPECIAL_WATER = { "10000000012": "W-C3", "10000000013": "W-Z1", "10000000014": "W-P1" };
  const S = { rows: [], sel: new Set(), filter: null, loaded: false, period: null, periodsLoaded: false };
  const key = (r) => `${r.water_cs}|${r.san_cs}`;
  const on = (v) => String(v) === "1";
  const special = (r) => Object.prototype.hasOwnProperty.call(SPECIAL_WATER, String(r.water_fare));
  const contractSub = (r) => on(r.san_rsc_sub) || on(r.san_tariff_sub);
  const PRED = {
    billedonly: (r) => !contractSub(r) && (r.billed_w_san03 === "whole" || r.billed_w_san03 === "part"),
    contract: (r) => contractSub(r) && !special(r),
    special: (r) => contractSub(r) && special(r),
    whole: (r) => r.billed_w_san03 === "whole",
    part: (r) => r.billed_w_san03 === "part",
    selected: (r) => S.sel.has(key(r)),
  };

  async function loadPeriods() {
    if (S.periodsLoaded) return;
    try {
      const d = await api("/api/wrong-billed-consumption/billing-periods", { quiet: true });
      const sel = el("wbsr-period");
      sel.innerHTML = `<option value="">Current</option>` + (d.periods || []).slice(0, 24).map((p) =>
        `<option value="${esc(p.id)}">${esc(p.description || p.id)}${p.is_current ? " (current)" : ""}</option>`).join("");
      S.periodsLoaded = true;
    } catch (_) { /* keep "Current" */ }
  }

  function visible() {
    const terms = sgStd.terms(el("wbsr-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && sgStd.matches(terms, [r.reference, r.id_payment_form, r.water_niss, r.san_niss, r.customer_name, r.water_cs, r.san_cs, r.id_supply, r.bill_id]));
  }

  function why(r) {
    const out = [];
    if (on(r.san_rsc_sub)) out.push(`<span class="sg-pill" data-tone="bad">RSC 110 Subsidized</span>`);
    if (on(r.san_tariff_sub)) out.push(`<span class="sg-pill" data-tone="bad">Tariff W-SAN03</span>`);
    if (r.billed_w_san03 === "whole") out.push(`<span class="sg-pill" data-tone="bad">Billed W-SAN03 - whole bill</span>`);
    if (r.billed_w_san03 === "part") out.push(`<span class="sg-pill" data-tone="warn">Billed W-SAN03 - part of the bill</span>`);
    return out.join(" ");
  }

  function render() {
    const n = (p) => S.rows.filter(p).length;
    sgStd.kpis(el("wbsr-kpis"), [
      { key: null, label: "Accounts", value: new Set(S.rows.map((r) => r.reference)).size, tone: S.rows.length ? "bad" : "ok",
        sub: "water not subsidized, sanitary subsidized" },
      { key: "billedonly", label: "Contract W-SAN01, billed W-SAN03", value: n(PRED.billedonly), tone: "bad", sub: "sanitary contract not subsidized, bill charged on W-SAN03" },
      { key: "contract", label: "Sanitary contract subsidized", value: n(PRED.contract), tone: "bad", sub: "RSC 110 / W-SAN03 on a W-D1 / W-C1 water" },
      { key: "special", label: "Special water tariff", value: n(PRED.special), tone: "warn", sub: "W-Z1 / W-P1 / W-C3 water with RSC 110 / W-SAN03" },
      { key: "whole", label: "Billed W-SAN03 - whole bill", value: n(PRED.whole), tone: "bad", sub: "every SANITARY line on W-SAN03" },
      { key: "part", label: "Billed W-SAN03 - part", value: n(PRED.part), tone: "warn", sub: "some SANITARY lines on W-SAN03" },
      { key: "selected", label: "Ticked", value: S.sel.size, tone: "neutral" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });

    const rows = visible();
    el("wbsr-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} rows shown`;
    el("wbsr-clear").hidden = !(S.filter || el("wbsr-search").value);
    el("wbsr-table").querySelector("tbody").innerHTML = rows.slice(0, 2000).map((r) => `<tr>
      <td><input type="checkbox" data-wbsr-id="${esc(key(r))}" ${S.sel.has(key(r)) ? "checked" : ""} /></td>
      <td><b>${esc(r.reference)}</b><br><small class="hint-text">ID_PAYMENT_FORM ${esc(r.id_payment_form)} · supply ${esc(r.id_supply)}</small></td>
      <td>${esc(r.customer_name)}<br><small class="hint-text">nationality ${esc(r.nationality)}</small></td>
      <td><span class="sg-pill" data-tone="${special(r) ? "info" : "neutral"}" title="${esc(r.water_exc)}">${esc(r.water_rsc || r.water_exc || "-")}</span>
        ${special(r) ? ` <span class="sg-pill" data-tone="info">${esc(SPECIAL_WATER[String(r.water_fare)])}</span>` : ""}
        <br><small class="hint-text">${esc(r.water_rate)} ${esc(r.water_fare_name)} · CS ${esc(r.water_cs)} ${esc(r.water_status_name)} · NISS ${esc(r.water_niss)}</small></td>
      <td><b>${esc(day(r.water_from))}</b></td>
      <td><span class="sg-pill" data-tone="${on(r.san_rsc_sub) ? "bad" : "neutral"}" title="${esc(r.san_exc)}">${esc(r.san_rsc || r.san_exc || "-")}</span>
        <br><small class="hint-text">${esc(r.san_rate)} ${esc(r.san_fare_name)} · CS ${esc(r.san_cs)} ${esc(r.san_status_name)} · NISS ${esc(r.san_niss)}</small></td>
      <td><b>${esc(day(r.san_from))}</b></td>
      <td>${why(r)}</td>
      <td>${r.bill_id ? `${esc(day(r.bill_date))} · bill ${esc(r.bill_id)}<br><small class="hint-text">W-SAN03 ${money(r.san03_amount)} of ${money(r.san_amount)} · ${esc(r.san03_concepts)}/${esc(r.san_concepts)} line(s)</small>`
        : `<span class="hint-text">no bill in the period</span>`}</td>
    </tr>`).join("") || `<tr><td colspan="9" class="hint-text">${S.rows.length ? "No row matches the filter." : (S.loaded ? "No non-subsidized water with a subsidized sanitary." : "Scanning…")}</td></tr>`;
    el("wbsr-check-all").checked = rows.length > 0 && rows.slice(0, 2000).every((r) => S.sel.has(key(r)));
    el("wbsr-export-btn").disabled = el("wbsr-copy-btn").disabled = !S.rows.length;
    el("wbsr-export-btn").textContent = S.sel.size ? `⬇ Export CSV (${S.sel.size} ticked)` : "⬇ Export CSV";
  }

  async function scan(inputs = "") {
    const btn = el("wbsr-detect-btn"), sbtn = el("wbsr-find-btn"); if (btn.disabled) return;
    loadPeriods();
    btn.disabled = sbtn.disabled = true; el("wbsr-meta").textContent = inputs ? "Searching…" : "Scanning… (~15 s)";
    try {
      const p = el("wbsr-period").value;
      const d = await api("/api/sanitary-status/subsidy-reverse/detect", { method: "POST", body: { inputs, billing_period: p ? Number(p) : null } });
      S.rows = d.rows || []; S.sel = new Set(); S.filter = null; S.loaded = true; S.period = d.billing_period;
      sgStd.scanMeta(el("wbsr-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(d.searched || [])} · bills of period ${d.billing_period} · read only` });
      render();
    } catch (err) {
      el("wbsr-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = sbtn.disabled = false; }
  }

  const COLS = ["reference", "id_payment_form", "id_supply", "customer_name", "nationality", "water_cs", "water_status", "water_from", "water_niss",
    "water_exc", "water_rsc", "water_fare", "water_rate", "water_fare_name", "san_cs", "san_status", "san_from",
    "san_niss", "san_exc", "san_rsc", "san_fare", "san_rate", "san_fare_name", "san_bs", "san_rsc_sub", "san_tariff_sub", "id_billing_period",
    "bill_id", "bill_date", "san_concepts", "san03_concepts", "san03_amount", "san_amount", "billed_w_san03"];
  function exportCsv() {
    const list = S.sel.size ? S.rows.filter((r) => S.sel.has(key(r))) : visible();
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [COLS.map((c) => c.toUpperCase()).join(","), ...list.map((r) => COLS.map((c) => q(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `sanitary_water_not_subsidized_sanitary_subsidized_${S.period || ""}_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  el("wbsr-detect-btn").addEventListener("click", () => scan(""));
  el("wbsr-period").addEventListener("change", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="wbsr"]'), { onSearch: (t) => scan(t) });
  el("wbsr-export-btn").addEventListener("click", exportCsv);
  el("wbsr-copy-btn").addEventListener("click", async () => {
    const accts = [...new Set(visible().map((r) => r.reference))];
    try { await navigator.clipboard.writeText(accts.join("\n")); showToast(`${accts.length} account(s) copied.`); }
    catch (_) { showToast("Could not copy.", true); }
  });
  sgStd.bindFilter(el("wbsr-search"), el("wbsr-search-count"), render);
  el("wbsr-clear").addEventListener("click", () => { S.filter = null; el("wbsr-search").value = ""; el("wbsr-search-count").textContent = ""; render(); });
  el("wbsr-table").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-wbsr-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.wbsrId); else S.sel.delete(cb.dataset.wbsrId);
    render();
  });
  el("wbsr-check-all").addEventListener("change", (e) => {
    visible().slice(0, 2000).forEach((r) => { if (e.target.checked) S.sel.add(key(r)); else S.sel.delete(key(r)); });
    render();
  });
  render();
  window.wbSubRev = { scan, loaded: () => S.loaded, state: S };
})();
