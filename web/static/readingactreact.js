/* =====================================================================
   ScriptGen - Reading Discrepancies case 3 "Active / reactive: sent vs anomalous" (RJ 2026-12-09).
   RJ: "in reading descrepancies, add a new case, Ele Active reactive reading, 1 is sent to bill, 1 anomalous for the same
   period and sector supply, same reading date. cycle reading".
   POST /api/reading-discrepancies/active-reactive/detect { inputs } (app/core/reading_active_reactive.py) - one row per pair.
   Read only. Refresh: app.js HX_REFRESH.readingdiscrepancies (actreact -> #rar-detect-btn).
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("rar-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const num = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString(undefined, { maximumFractionDigits: 3 }));
  const S = { rows: [], filter: null, loaded: false, searched: [] };
  const PRED = {
    reactiveSent: (r) => r.sent_usage === "TPCONS0002",
    activeSent: (r) => r.sent_usage === "TPCONS0001",
    usage: (r) => Number(r.anom_ready_usage) > 0,
  };

  function visible() {
    const terms = sgStd.terms(el("rar-search"));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && sgStd.matches(terms, [r.reference, r.id_payment_form, r.customer_name, r.niss, r.id_supply, r.id_sector_supply,
        r.sent_id_reading, r.anom_id_reading, r.sent_itb]));
  }

  const readingCell = (r, p, tone, label) => `<span class="sg-pill" data-tone="${tone}">${esc(label)} · ${esc(r[p + "_usage_name"])}</span>
    <br><small class="hint-text">reading ${esc(r[p + "_id_reading"])} · ${esc(day(r[p + "_prev_date"]))} → ${esc(day(r[p + "_date"]))}</small>
    <br><small class="hint-text">value ${num(r[p + "_prev_value"])} → ${num(r[p + "_value"])} · usage ${num(r[p + "_reading_usage"])} · ready ${num(r[p + "_ready_usage"])}</small>`;

  function render() {
    const n = (p) => S.rows.filter(p).length;
    sgStd.kpis(el("rar-kpis"), [
      { key: null, label: "Pairs", value: S.rows.length, tone: S.rows.length ? "bad" : "ok", sub: "one Sent to bill, one Anomalous" },
      { key: null, label: "Sector supplies", value: new Set(S.rows.map((r) => r.id_sector_supply)).size, tone: "info" },
      { key: "reactiveSent", label: "Reactive sent, active anomalous", value: n(PRED.reactiveSent), tone: n(PRED.reactiveSent) ? "bad" : "neutral" },
      { key: "activeSent", label: "Active sent, reactive anomalous", value: n(PRED.activeSent), tone: n(PRED.activeSent) ? "warn" : "neutral" },
      { key: "usage", label: "Anomalous with ready usage > 0", value: n(PRED.usage), tone: n(PRED.usage) ? "warn" : "neutral", sub: "usage held back from the bill" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });
    const rows = visible();
    el("rar-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} pairs shown`;
    el("rar-clear").hidden = !(S.filter || el("rar-search").value);
    el("rar-table").querySelector("tbody").innerHTML = rows.slice(0, 2000).map((r) => `<tr>
      <td><b>${esc(r.niss)}</b><br><small class="hint-text">sector supply ${esc(r.id_sector_supply)} · supply ${esc(r.id_supply)}</small></td>
      <td><b>${esc(r.reference || "-")}</b><br><small class="hint-text">${esc(r.customer_name)}${r.id_contracted_service ? ` · CS ${esc(r.id_contracted_service)}` : ""}</small></td>
      <td><b>${esc(r.billing_period || r.id_billing_period)}</b><br><small class="hint-text">period ${esc(r.id_billing_period)} · read ${esc(day(r.read_day))}</small></td>
      <td>${readingCell(r, "sent", "info", "Sent to bill")}${r.sent_itb ? `<br><small class="hint-text">item to bill ${esc(r.sent_itb)}</small>` : ""}</td>
      <td>${readingCell(r, "anom", "bad", "Anomalous")}<br><small class="hint-text">updated ${esc(day(r.anom_update_date))} · ${esc(r.anom_update_program)}</small></td>
    </tr>`).join("") || `<tr><td colspan="5" class="hint-text">${S.rows.length ? "No pair matches the filter." : (S.loaded ? "No active / reactive pair split between Sent to bill and Anomalous." : "Scanning…")}</td></tr>`;
    el("rar-export-btn").disabled = el("rar-copy-btn").disabled = !S.rows.length;
  }

  async function scan(inputs = "") {
    const btn = el("rar-detect-btn"), sbtn = el("rar-find-btn"); if (btn.disabled) return;
    btn.disabled = sbtn.disabled = true; el("rar-meta").textContent = inputs ? "Searching…" : "Scanning…";
    try {
      const d = await api("/api/reading-discrepancies/active-reactive/detect", { method: "POST", body: { inputs } });
      S.rows = d.rows || []; S.filter = null; S.loaded = true; S.searched = d.searched || [];
      sgStd.scanMeta(el("rar-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(S.searched)} · read only` });
      render();
    } catch (err) {
      el("rar-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = sbtn.disabled = false; }
  }

  const COLS = ["id_sector_supply", "niss", "id_supply", "reference", "id_payment_form", "customer_name", "id_contracted_service", "cs_status",
    "id_billing_period", "billing_period", "read_day",
    "sent_id_reading", "sent_usage", "sent_usage_name", "sent_prev_date", "sent_date", "sent_prev_value", "sent_value", "sent_reading_usage", "sent_ready_usage", "sent_itb",
    "anom_id_reading", "anom_usage", "anom_usage_name", "anom_prev_date", "anom_date", "anom_prev_value", "anom_value", "anom_reading_usage",
    "anom_corrected_usage", "anom_ready_usage", "anom_update_date", "anom_update_program"];
  function exportCsv() {
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [COLS.map((c) => c.toUpperCase()).join(","), ...visible().map((r) => COLS.map((c) => q(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `reading_active_reactive_sent_vs_anomalous_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  el("rar-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="rar"]'), { onSearch: (t) => scan(t) });
  el("rar-export-btn").addEventListener("click", exportCsv);
  el("rar-copy-btn").addEventListener("click", async () => {
    const ids = visible().flatMap((r) => [r.sent_id_reading, r.anom_id_reading]);
    try { await navigator.clipboard.writeText(ids.join("\n")); showToast(`${ids.length} reading id(s) copied.`); }
    catch (_) { showToast("Could not copy.", true); }
  });
  sgStd.bindFilter(el("rar-search"), el("rar-search-count"), render);
  el("rar-clear").addEventListener("click", () => { S.filter = null; el("rar-search").value = ""; el("rar-search-count").textContent = ""; render(); });
  // the page auto-loads only the tab it opens on - opening this tab scans it once
  document.addEventListener("click", (e) => {
    if (e.target.closest('.da-subnav-btn[data-rdisc-sub="actreact"]') && !S.loaded) setTimeout(() => scan(""), 120);
  });
  render();
  window.readingActReact = { scan, loaded: () => S.loaded, state: S };
})();
