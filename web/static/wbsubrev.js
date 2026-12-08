/* =====================================================================
   ScriptGen - Sanitary tab "Water not subsidized, sanitary subsidized" (RJ 2026-12-06, rule reset RJ 2026-12-08). Critical Overview card.
   RJ 2026-12-08: "the basic is: the water has subsidized tariff, and the sanitary has not. same goes to the last case, the
   sanitary has subsidized tariff but the water has not. both sanitary zero and sanitary subsidized are considered sanitary
   [subsidized], then check the latest bill" -> latest bill = info only (column + filter).
   POST /api/sanitary-status/subsidy-reverse/detect { inputs } (app/core/sanitary_subsidy_reverse.py) - one row per live sanitary + the water it is billed with (BILLTRIGGER_SECSUPPLY).
   Listed on billing-service tariffs only: sanitary tariff W-SAN02 / W-SAN03 and water tariff not W-D2.
   Latest bill = the sanitary's latest bill with SANITARY lines (any period; not Cancelled / Rebilled / credit note).
   Read only. Auto-scan / Refresh: app.js HX_REFRESH.sanitarystatus.
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("wbsr-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const money = (n) => (n === null || n === undefined || n === "" ? "-" : Number(n).toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
  const S = { rows: [], sel: new Set(), filter: null, loaded: false };
  const key = (r) => `${r.water_cs}|${r.san_cs}`;
  const B = (r) => r.billed_sub;
  const PRED = {
    whole: (r) => B(r) === "whole", part: (r) => B(r) === "part", other: (r) => B(r) === "not subsidized", nobill: (r) => B(r) === "no bill",
    selected: (r) => S.sel.has(key(r)),
  };
  // the old period picker is not used any more (latest bill, any period)
  const per = el("wbsr-period"); if (per) per.closest(".key-panel-row").style.display = "none";

  function visible() {
    const terms = sgStd.terms(el("wbsr-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && sgStd.matches(terms, [r.reference, r.id_payment_form, r.water_niss, r.san_niss, r.customer_name, r.water_cs, r.san_cs, r.id_supply, r.bill_id]));
  }

  function billCell(r) {
    if (!r.bill_id) return `<span class="sg-pill" data-tone="neutral">No bill yet</span>`;
    const pill = { whole: `<span class="sg-pill" data-tone="bad">Fully billed subsidized</span>`, part: `<span class="sg-pill" data-tone="warn">Part of the bill</span>`,
      "not subsidized": `<span class="sg-pill" data-tone="ok">Billed not subsidized</span>` }[B(r)] || "";
    return `${pill}<br><small class="hint-text">${esc(day(r.bill_date))} · bill ${esc(r.bill_id)} · period ${esc(r.bill_period)}<br>` +
      `SANITARY on ${esc(r.bill_san_rates || "-")} · ${esc(r.san_sub_lines)} subsidized / ${esc(r.san_nonsub_lines)} not subsidized line(s) · ` +
      `${money(r.san_amount)} (not subsidized ${money(r.san_nonsub_amount)})</small>`;
  }

  function render() {
    const n = (p) => S.rows.filter(p).length;
    sgStd.kpis(el("wbsr-kpis"), [
      { key: null, label: "Accounts", value: new Set(S.rows.map((r) => r.reference)).size, tone: S.rows.length ? "bad" : "ok", sub: "sanitary W-SAN02 / W-SAN03, water not W-D2" },
      { key: "whole", label: "Latest bill fully subsidized", value: n(PRED.whole), tone: "bad", sub: "latest bill - every SANITARY line" },
      { key: "part", label: "Latest bill - part", value: n(PRED.part), tone: "warn", sub: "some SANITARY lines" },
      { key: "other", label: "Latest bill not subsidized", value: n(PRED.other), tone: "info", sub: "no SANITARY line on W-SAN02 / W-SAN03" },
      { key: "nobill", label: "No bill yet", value: n(PRED.nobill), tone: "neutral" },
      { key: "selected", label: "Ticked", value: S.sel.size, tone: "neutral" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });

    const rows = visible();
    el("wbsr-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} rows shown`;
    el("wbsr-clear").hidden = !(S.filter || el("wbsr-search").value);
    el("wbsr-table").querySelector("tbody").innerHTML = rows.slice(0, 2000).map((r) => `<tr>
      <td><input type="checkbox" data-wbsr-id="${esc(key(r))}" ${S.sel.has(key(r)) ? "checked" : ""} /></td>
      <td><b>${esc(r.reference)}</b><br><small class="hint-text">ID_PAYMENT_FORM ${esc(r.id_payment_form)} · supply ${esc(r.id_supply)}</small></td>
      <td>${esc(r.customer_name)}<br><small class="hint-text">nationality ${esc(r.nationality)}</small></td>
      <td><span class="sg-pill" data-tone="neutral" title="${esc(r.water_fare_name)}">${esc(r.water_rate || "-")}</span> ${esc(r.water_fare_name)}
        <br><small class="hint-text">RSC ${esc(r.water_rsc || r.water_exc || "-")} · CS ${esc(r.water_cs)} ${esc(r.water_status_name)} · NISS ${esc(r.water_niss)}</small></td>
      <td><b>${esc(day(r.water_from))}</b></td>
      <td><span class="sg-pill" data-tone="bad" title="${esc(r.san_fare_name)}">${esc(r.san_rate || "-")}</span> ${esc(r.san_fare_name)}
        <br><small class="hint-text">RSC ${esc(r.san_rsc || r.san_exc || "-")} · CS ${esc(r.san_cs)} ${esc(r.san_status_name)} · NISS ${esc(r.san_niss)}</small></td>
      <td><b>${esc(day(r.san_from))}</b></td>
      <td>${billCell(r)}</td>
    </tr>`).join("") || `<tr><td colspan="8" class="hint-text">${S.rows.length ? "No row matches the filter." : (S.loaded ? "No non-W-D2 water with a subsidized / zero sanitary tariff." : "Scanning…")}</td></tr>`;
    el("wbsr-check-all").checked = rows.length > 0 && rows.slice(0, 2000).every((r) => S.sel.has(key(r)));
    el("wbsr-export-btn").disabled = el("wbsr-copy-btn").disabled = !S.rows.length;
    el("wbsr-export-btn").textContent = S.sel.size ? `⬇ Export CSV (${S.sel.size} ticked)` : "⬇ Export CSV";
  }

  async function scan(inputs = "") {
    const btn = el("wbsr-detect-btn"), sbtn = el("wbsr-find-btn"); if (btn.disabled) return;
    btn.disabled = sbtn.disabled = true; el("wbsr-meta").textContent = inputs ? "Searching…" : "Scanning…";
    try {
      const d = await api("/api/sanitary-status/subsidy-reverse/detect", { method: "POST", body: { inputs } });
      S.rows = d.rows || []; S.sel = new Set(); S.filter = null; S.loaded = true;
      sgStd.scanMeta(el("wbsr-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(d.searched || [])} · latest sanitary bill · read only` });
      render();
    } catch (err) {
      el("wbsr-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = sbtn.disabled = false; }
  }

  const COLS = ["reference", "id_payment_form", "id_supply", "customer_name", "nationality", "water_cs", "water_status", "water_from", "water_niss",
    "water_exc", "water_rsc", "water_fare", "water_rate", "water_fare_name", "san_cs", "san_status", "san_from", "san_niss", "san_exc", "san_rsc",
    "san_fare", "san_rate", "san_fare_name", "san_bs", "bill_id", "bill_date", "bill_period", "bill_san_rates", "san_lines", "san_sub_lines",
    "san_nonsub_lines", "san_nonsub_amount", "san_amount", "billed_sub"];
  function exportCsv() {
    const list = S.sel.size ? S.rows.filter((r) => S.sel.has(key(r))) : visible();
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [COLS.map((c) => c.toUpperCase()).join(","), ...list.map((r) => COLS.map((c) => q(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `sanitary_water_not_subsidized_sanitary_subsidized_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  el("wbsr-detect-btn").addEventListener("click", () => scan(""));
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
