/* =====================================================================
   ScriptGen - Sanitary tab "Subsidized water, sanitary not subsidized" (RJ 2026-12-06, rule reset RJ 2026-12-08). Critical Overview card.
   RJ 2026-12-08: "the basic is: the water has subsidized tariff, and the sanitary has not. same goes to the last case, the
   sanitary has subsidized tariff but the water has not. both sanitary zero and sanitary subsidized are considered sanitary
   [subsidized], then check the latest bill" -> latest bill = info only (column + filter).
   POST /api/sanitary-status/subsidy-mismatch/detect { inputs } (app/core/wrong_bill_subsidy_mismatch.py) - one row per live sanitary + the water it is billed with (BILLTRIGGER_SECSUPPLY).
   Listed on billing-service tariffs only: water tariff W-D2 and sanitary tariff not W-SAN02 / W-SAN03 (W-SAN01).
   Latest bill = the sanitary's latest bill with SANITARY lines (any period; not Cancelled / Rebilled / credit note).
   Auto-scan / Refresh: app.js HX_REFRESH.sanitarystatus.
   RJ 2026-12-21 fix script: ticked rows -> POST /api/sanitary-status/subsidy-mismatch/generate { keys, program, audit_user, clean }:
   sanitary GCCOM_BILLING_SERVICE.ID_FARE -> W-SAN03 (10000000022), GCCOM_CONTRACTED_SERVICE.COD_EXCTARIFF -> EXCTARIF01 Subsidy.
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("wbsub-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const money = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
  const S = { rows: [], sel: new Set(), filter: null, loaded: false };
  const key = (r) => `${r.water_cs}|${r.san_cs}`;
  const B = (r) => r.billed_nonsub;
  const PRED = {
    whole: (r) => B(r) === "whole", part: (r) => B(r) === "part", other: (r) => B(r) === "subsidized", nobill: (r) => B(r) === "no bill",
    selected: (r) => S.sel.has(key(r)),
  };
  // the old period picker is not used any more (latest bill, any period)
  const per = el("wbsub-period"); if (per) per.closest(".key-panel-row").style.display = "none";

  function visible() {
    const terms = sgStd.terms(el("wbsub-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && sgStd.matches(terms, [r.reference, r.id_payment_form, r.water_niss, r.san_niss, r.customer_name, r.water_cs, r.san_cs, r.id_supply, r.bill_id]));
  }

  function billCell(r) {
    if (!r.bill_id) return `<span class="sg-pill" data-tone="neutral">No bill yet</span>`;
    const pill = { whole: `<span class="sg-pill" data-tone="bad">Fully billed not subsidized</span>`, part: `<span class="sg-pill" data-tone="warn">Part of the bill</span>`,
      "subsidized": `<span class="sg-pill" data-tone="ok">Billed subsidized</span>` }[B(r)] || "";
    return `${pill}<br><small class="hint-text">${esc(day(r.bill_date))} · bill ${esc(r.bill_id)} · period ${esc(r.bill_period)}<br>` +
      `SANITARY on ${esc(r.bill_san_rates || "-")} · ${esc(r.san_sub_lines)} subsidized / ${esc(r.san_nonsub_lines)} not subsidized line(s) · ` +
      `${money(r.san_amount)} (not subsidized ${money(r.san_nonsub_amount)})</small>`;
  }

  function render() {
    const n = (p) => S.rows.filter(p).length;
    sgStd.kpis(el("wbsub-kpis"), [
      { key: null, label: "Accounts", value: new Set(S.rows.map((r) => r.reference)).size, tone: S.rows.length ? "bad" : "ok", sub: "water W-D2, sanitary not W-SAN02 / W-SAN03" },
      { key: "whole", label: "Latest bill fully not subsidized", value: n(PRED.whole), tone: "bad", sub: "latest bill - every SANITARY line" },
      { key: "part", label: "Latest bill - part", value: n(PRED.part), tone: "warn", sub: "some SANITARY lines" },
      { key: "other", label: "Latest bill subsidized", value: n(PRED.other), tone: "info", sub: "all SANITARY lines on W-SAN02 / W-SAN03" },
      { key: "nobill", label: "No bill yet", value: n(PRED.nobill), tone: "neutral" },
      { key: "selected", label: "Ticked", value: S.sel.size, tone: "neutral" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });

    const rows = visible();
    el("wbsub-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} rows shown`;
    el("wbsub-clear").hidden = !(S.filter || el("wbsub-search").value);
    el("wbsub-table").querySelector("tbody").innerHTML = rows.slice(0, 2000).map((r) => `<tr>
      <td><input type="checkbox" data-wbsub-id="${esc(key(r))}" ${S.sel.has(key(r)) ? "checked" : ""} /></td>
      <td><b>${esc(r.reference)}</b><br><small class="hint-text">ID_PAYMENT_FORM ${esc(r.id_payment_form)} · supply ${esc(r.id_supply)}</small></td>
      <td>${esc(r.customer_name)}<br><small class="hint-text">nationality ${esc(r.nationality)}</small></td>
      <td><span class="sg-pill" data-tone="ok" title="${esc(r.water_fare_name)}">${esc(r.water_rate || "-")}</span> ${esc(r.water_fare_name)}
        <br><small class="hint-text">RSC ${esc(r.water_rsc || r.water_exc || "-")} · CS ${esc(r.water_cs)} ${esc(r.water_status_name)} · NISS ${esc(r.water_niss)}</small></td>
      <td><b>${esc(day(r.water_from))}</b></td>
      <td><span class="sg-pill" data-tone="bad" title="${esc(r.san_fare_name)}">${esc(r.san_rate || "-")}</span> ${esc(r.san_fare_name)}
        <br><small class="hint-text">RSC ${esc(r.san_rsc || r.san_exc || "-")} · CS ${esc(r.san_cs)} ${esc(r.san_status_name)} · NISS ${esc(r.san_niss)}</small></td>
      <td><b>${esc(day(r.san_from))}</b></td>
      <td>${billCell(r)}</td>
    </tr>`).join("") || `<tr><td colspan="8" class="hint-text">${S.rows.length ? "No row matches the filter." : (S.loaded ? "No W-D2 water with a non-subsidized sanitary tariff." : "Scanning…")}</td></tr>`;
    el("wbsub-check-all").checked = rows.length > 0 && rows.slice(0, 2000).every((r) => S.sel.has(key(r)));
    el("wbsub-export-btn").disabled = el("wbsub-copy-btn").disabled = !S.rows.length;
    el("wbsub-export-btn").textContent = S.sel.size ? `⬇ Export CSV (${S.sel.size} ticked)` : "⬇ Export CSV";
    el("wbsub-gen-btn").disabled = !S.sel.size;
    el("wbsub-gen-btn").textContent = S.sel.size ? `Generate script (${fmt(S.sel.size)} ticked)` : "Generate script (tick rows)";
  }
  const panel = sgStd.scriptPanel({ out: "wbsub-out", rollback: "wbsub-rb", copy: "wbsub-copy", download: "wbsub-dl", rbCopy: "wbsub-rb-copy", rbDownload: "wbsub-rb-dl",
    name: () => `sanitary_subsidy_fix_${new Date().toISOString().slice(0, 10)}` });
  async function generate() {
    const b = el("wbsub-gen-btn"); b.disabled = true;
    try {
      const d = await api("/api/sanitary-status/subsidy-mismatch/generate", { method: "POST", body: {
        keys: [...S.sel], program: el("wbsub-program").value, audit_user: el("wbsub-user").value, clean: el("wbsub-clean").checked } });
      panel.show(d.sql, d.rollback_sql);
      el("wbsub-out").hidden = false; el("wbsub-out-actions").hidden = false;
      el("wbsub-gen-summary").textContent = `${d.accounts} account(s): ${d.billing_services} billing service tariff(s), ${d.contracts} exceptional tariff(s)${d.gone ? ` · ${d.gone} no longer matching` : ""} · saved in History`;
      showToast("Script generated.");
    } catch (err) { showToast(err.message, true); }
    finally { b.disabled = !S.sel.size; }
  }

  async function scan(inputs = "") {
    const btn = el("wbsub-detect-btn"), sbtn = el("wbsub-find-btn"); if (btn.disabled) return;
    btn.disabled = sbtn.disabled = true; el("wbsub-meta").textContent = inputs ? "Searching…" : "Scanning…";
    try {
      const d = await api("/api/sanitary-status/subsidy-mismatch/detect", { method: "POST", body: { inputs } });
      S.rows = d.rows || []; S.sel = new Set(); S.filter = null; S.loaded = true;
      sgStd.scanMeta(el("wbsub-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(d.searched || [])} · latest sanitary bill · read only` });
      render();
    } catch (err) {
      el("wbsub-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = sbtn.disabled = false; }
  }

  const COLS = ["reference", "id_payment_form", "id_supply", "customer_name", "nationality", "water_cs", "water_status", "water_from", "water_niss",
    "water_exc", "water_rsc", "water_fare", "water_rate", "water_fare_name", "san_cs", "san_status", "san_from", "san_niss", "san_exc", "san_rsc",
    "san_fare", "san_rate", "san_fare_name", "san_bs", "bill_id", "bill_date", "bill_period", "bill_san_rates", "san_lines", "san_sub_lines",
    "san_nonsub_lines", "san_nonsub_amount", "san_amount", "billed_nonsub"];
  function exportCsv() {
    const list = S.sel.size ? S.rows.filter((r) => S.sel.has(key(r))) : visible();
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [COLS.map((c) => c.toUpperCase()).join(","), ...list.map((r) => COLS.map((c) => q(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `sanitary_subsidized_water_sanitary_not_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  el("wbsub-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="wbsub"]'), { onSearch: (t) => scan(t) });
  el("wbsub-export-btn").addEventListener("click", exportCsv);
  el("wbsub-gen-btn").addEventListener("click", generate);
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
