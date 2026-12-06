/* =====================================================================
   ScriptGen - Sanitary tab "Subsidized water, sanitary not subsidized" (RJ 2026-12-06). Critical Overview card.
   RJ: "SUBSIDIZED Water but Sanitary is not subsidized (Base on RSC code and Tariff), list the accounts and from dates"
   -> "it should be in critical dashboard but in Sanitary menu" -> "not just check the rsc code, check also the tariff".
   POST /api/sanitary-status/subsidy-mismatch/detect { inputs, billing_period } (app/core/wrong_bill_subsidy_mismatch.py)
   - one row per sanitary + the water it is billed with (BILLTRIGGER_SECSUPPLY). The sanitary counts as not subsidized
   by RSC 100, by contract tariff W-SAN01, or because its bill of the period was charged on W-SAN01 (whole / part).
   Read only. Auto-scan / Refresh: app.js HX_REFRESH.sanitarystatus.
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("wbsub-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const money = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
  const S = { rows: [], sel: new Set(), filter: null, loaded: false, period: null, periodsLoaded: false };
  const key = (r) => `${r.water_cs}|${r.san_cs}`;
  const on = (v) => String(v) === "1";
  const PRED = {
    contract: (r) => on(r.san_rsc_nonsub) || on(r.san_tariff_nonsub),
    whole: (r) => r.billed_w_san01 === "whole",
    part: (r) => r.billed_w_san01 === "part",
    charged: (r) => Number(r.san01_amount) > 0,
    selected: (r) => S.sel.has(key(r)),
  };

  async function loadPeriods() {
    if (S.periodsLoaded) return;
    try {
      const d = await api("/api/wrong-billed-consumption/billing-periods", { quiet: true });
      const sel = el("wbsub-period");
      sel.innerHTML = `<option value="">Current</option>` + (d.periods || []).slice(0, 24).map((p) =>
        `<option value="${esc(p.id)}">${esc(p.description || p.id)}${p.is_current ? " (current)" : ""}</option>`).join("");
      S.periodsLoaded = true;
    } catch (_) { /* keep "Current" */ }
  }

  function visible() {
    const terms = sgStd.terms(el("wbsub-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && sgStd.matches(terms, [r.reference, r.id_payment_form, r.water_niss, r.san_niss, r.customer_name, r.water_cs, r.san_cs, r.id_supply, r.bill_id]));
  }

  function why(r) {
    const out = [];
    if (on(r.san_rsc_nonsub)) out.push(`<span class="sg-pill" data-tone="bad">RSC 100 Non-Subsidized</span>`);
    if (on(r.san_tariff_nonsub)) out.push(`<span class="sg-pill" data-tone="bad">Tariff W-SAN01</span>`);
    if (r.billed_w_san01 === "whole") out.push(`<span class="sg-pill" data-tone="bad">Billed W-SAN01 - whole bill</span>`);
    if (r.billed_w_san01 === "part") out.push(`<span class="sg-pill" data-tone="warn">Billed W-SAN01 - part of the bill</span>`);
    return out.join(" ");
  }

  function render() {
    const n = (p) => S.rows.filter(p).length;
    const charged = S.rows.reduce((s, r) => s + (Number(r.san01_amount) || 0), 0);
    sgStd.kpis(el("wbsub-kpis"), [
      { key: null, label: "Accounts", value: new Set(S.rows.map((r) => r.reference)).size, tone: S.rows.length ? "bad" : "ok",
        sub: "subsidized water, sanitary not subsidized" },
      { key: "contract", label: "RSC / contract tariff", value: n(PRED.contract), tone: "bad", sub: "RSC 100 Non-Subsidized or tariff W-SAN01" },
      { key: "whole", label: "Billed W-SAN01 - whole bill", value: n(PRED.whole), tone: "bad", sub: "contract says subsidized, bill charged on W-SAN01" },
      { key: "part", label: "Billed W-SAN01 - part", value: n(PRED.part), tone: "warn", sub: "some SANITARY lines on W-SAN01" },
      { key: "charged", label: "Charged on W-SAN01", value: money(charged), tone: charged ? "bad" : "neutral",
        sub: `${fmt(n(PRED.charged))} bill(s) with an amount > 0 in the period` },
      { key: "selected", label: "Ticked", value: S.sel.size, tone: "neutral" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });

    const rows = visible();
    el("wbsub-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} rows shown`;
    el("wbsub-clear").hidden = !(S.filter || el("wbsub-search").value);
    el("wbsub-table").querySelector("tbody").innerHTML = rows.slice(0, 2000).map((r) => `<tr>
      <td><input type="checkbox" data-wbsub-id="${esc(key(r))}" ${S.sel.has(key(r)) ? "checked" : ""} /></td>
      <td><b>${esc(r.reference)}</b><br><small class="hint-text">ID_PAYMENT_FORM ${esc(r.id_payment_form)} · supply ${esc(r.id_supply)}</small></td>
      <td>${esc(r.customer_name)}<br><small class="hint-text">nationality ${esc(r.nationality)}</small></td>
      <td><span class="sg-pill" data-tone="ok" title="${esc(r.water_exc)}">${esc(r.water_rsc || r.water_exc)}</span>
        <br><small class="hint-text">${esc(r.water_rate)} ${esc(r.water_fare_name)} · CS ${esc(r.water_cs)} ${esc(r.water_status_name)} · NISS ${esc(r.water_niss)}</small></td>
      <td><b>${esc(day(r.water_from))}</b></td>
      <td><span class="sg-pill" data-tone="${on(r.san_rsc_nonsub) ? "bad" : "neutral"}" title="${esc(r.san_exc)}">${esc(r.san_rsc || r.san_exc)}</span>
        <br><small class="hint-text">${esc(r.san_rate)} ${esc(r.san_fare_name)} · CS ${esc(r.san_cs)} ${esc(r.san_status_name)} · NISS ${esc(r.san_niss)}</small></td>
      <td><b>${esc(day(r.san_from))}</b></td>
      <td>${why(r)}</td>
      <td>${r.bill_id ? `${esc(day(r.bill_date))} · bill ${esc(r.bill_id)}<br><small class="hint-text">W-SAN01 ${money(r.san01_amount)} of ${money(r.san_amount)} · ${esc(r.san01_concepts)}/${esc(r.san_concepts)} line(s)</small>`
        : `<span class="hint-text">no bill in the period</span>`}</td>
    </tr>`).join("") || `<tr><td colspan="9" class="hint-text">${S.rows.length ? "No row matches the filter." : (S.loaded ? "No subsidized water with a non-subsidized sanitary." : "Scanning…")}</td></tr>`;
    el("wbsub-check-all").checked = rows.length > 0 && rows.slice(0, 2000).every((r) => S.sel.has(key(r)));
    el("wbsub-export-btn").disabled = el("wbsub-copy-btn").disabled = !S.rows.length;
    el("wbsub-export-btn").textContent = S.sel.size ? `⬇ Export CSV (${S.sel.size} ticked)` : "⬇ Export CSV";
  }

  async function scan(inputs = "") {
    const btn = el("wbsub-detect-btn"), sbtn = el("wbsub-find-btn"); if (btn.disabled) return;
    loadPeriods();
    btn.disabled = sbtn.disabled = true; el("wbsub-meta").textContent = inputs ? "Searching…" : "Scanning… (~15 s)";
    try {
      const p = el("wbsub-period").value;
      const d = await api("/api/sanitary-status/subsidy-mismatch/detect", { method: "POST", body: { inputs, billing_period: p ? Number(p) : null } });
      S.rows = d.rows || []; S.sel = new Set(); S.filter = null; S.loaded = true; S.period = d.billing_period;
      sgStd.scanMeta(el("wbsub-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(d.searched || [])} · bills of period ${d.billing_period} · read only` });
      render();
    } catch (err) {
      el("wbsub-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = sbtn.disabled = false; }
  }

  const COLS = ["reference", "id_payment_form", "id_supply", "customer_name", "nationality", "water_cs", "water_status", "water_from", "water_niss",
    "water_exc", "water_rsc", "water_fare", "water_rate", "water_fare_name", "water_rsc_sub", "water_tariff_sub", "san_cs", "san_status", "san_from",
    "san_niss", "san_exc", "san_rsc", "san_fare", "san_rate", "san_fare_name", "san_bs", "san_rsc_nonsub", "san_tariff_nonsub", "id_billing_period",
    "bill_id", "bill_date", "san_concepts", "san01_concepts", "san01_amount", "san_amount", "billed_w_san01"];
  function exportCsv() {
    const list = S.sel.size ? S.rows.filter((r) => S.sel.has(key(r))) : visible();
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [COLS.map((c) => c.toUpperCase()).join(","), ...list.map((r) => COLS.map((c) => q(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `sanitary_subsidized_water_sanitary_not_${S.period || ""}_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  el("wbsub-detect-btn").addEventListener("click", () => scan(""));
  el("wbsub-period").addEventListener("change", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="wbsub"]'), { onSearch: (t) => scan(t) });
  el("wbsub-export-btn").addEventListener("click", exportCsv);
  el("wbsub-copy-btn").addEventListener("click", async () => {
    const accts = [...new Set(visible().map((r) => r.reference))];
    try { await navigator.clipboard.writeText(accts.join("\n")); showToast(`${accts.length} account(s) copied.`); }
    catch (_) { showToast("Could not copy.", true); }
  });
  sgStd.bindFilter(el("wbsub-search"), el("wbsub-search-count"), render);
  el("wbsub-clear").addEventListener("click", () => { S.filter = null; el("wbsub-search").value = ""; el("wbsub-search-count").textContent = ""; render(); });
  el("wbsub-table").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-wbsub-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.wbsubId); else S.sel.delete(cb.dataset.wbsubId);
    render();
  });
  el("wbsub-check-all").addEventListener("change", (e) => {
    visible().slice(0, 2000).forEach((r) => { if (e.target.checked) S.sel.add(key(r)); else S.sel.delete(key(r)); });
    render();
  });
  render();
  window.wbSubsidy = { scan, loaded: () => S.loaded, state: S };
})();
