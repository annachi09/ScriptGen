/* =====================================================================
   ScriptGen - TNB Dashboard Case 8 "Accounts with only cancelled contracts" (RJ 2026-12-09).
   RJ: "For TNB, create a new case, Account with Only cancelled contracted service for each offered service. List the
   account and the sector supply under it, when was created and cancelled".
   POST /api/tnb-dashboard/only-cancelled/detect { inputs } (app/core/tnb_only_cancelled.py) - one row per cancelled
   contract (= sector supply) of an account + offered service whose contracts are ALL Cancelled.
   Loaded before tnbdashboard.js: the TNB Summary's "Scan all" runs this case too and reads window.tnbOnlyCancelled.
   Read only. Refresh: app.js HX_REFRESH.tnbdashboard (onlycancelled -> #tnb8-detect-btn).
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("tnb8-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const year = (s) => String(s || "").slice(0, 4);
  const MAX_RENDER = 2000;
  const THIS_YEAR = String(new Date().getFullYear());
  const SVC_ICON = { "1": "⚡", "19": "💧", "190": "🚿", "176": "🏠" };
  const S = { rows: [], sel: new Set(), filter: null, loaded: false, searched: [] };
  const key = (r) => String(r.id_contracted_service);
  const accts = (list) => new Set(list.map((r) => r.id_payment_form)).size;
  const PRED = {
    allcanc: (r) => String(r.acct_all_cancelled) === "1",
    notlive: (r) => !r.supply_live_ref,
    tnb: (r) => Number(r.n_tnb_rccs) > 0,
    thisyear: (r) => year(r.cancel_date) === THIS_YEAR,
    selected: (r) => S.sel.has(key(r)),
  };

  function fillSelects() {
    const svc = el("tnb8-service"), yr = el("tnb8-year");
    const keepS = svc.value, keepY = yr.value;
    const svcs = {};
    S.rows.forEach((r) => { svcs[r.id_offered_service] = r.offered_service || r.id_offered_service; });
    svc.innerHTML = `<option value="">All services</option>` + Object.entries(svcs).sort((a, b) => String(a[1]).localeCompare(String(b[1])))
      .map(([id, name]) => `<option value="${esc(id)}">${esc(name)} (${fmt(S.rows.filter((r) => String(r.id_offered_service) === String(id)).length)})</option>`).join("");
    const years = [...new Set(S.rows.map((r) => year(r.cancel_date)).filter(Boolean))].sort().reverse();
    yr.innerHTML = `<option value="">Any year</option>` + years.map((y) => `<option value="${esc(y)}">${esc(y)}</option>`).join("");
    if ([...svc.options].some((o) => o.value === keepS)) svc.value = keepS;
    if ([...yr.options].some((o) => o.value === keepY)) yr.value = keepY;
  }

  function visible() {
    const terms = sgStd.terms(el("tnb8-search"));
    const svc = el("tnb8-service").value, yr = el("tnb8-year").value;
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r))
      && (!svc || String(r.id_offered_service) === svc) && (!yr || year(r.cancel_date) === yr)
      && sgStd.matches(terms, [r.reference, r.id_payment_form, r.customer_name, r.niss, r.id_supply, r.id_sector_supply,
        r.id_contracted_service, r.supply_live_ref, r.last_tnb_rccs]));
  }

  function render() {
    const n = (p) => S.rows.filter(p).length;
    sgStd.kpis(el("tnb8-kpis"), [
      { key: null, label: "Accounts", value: accts(S.rows), tone: S.rows.length ? "warn" : "ok", sub: "with every contract of a service cancelled" },
      { key: "allcanc", label: "All services cancelled", value: accts(S.rows.filter(PRED.allcanc)), tone: "warn", sub: "accounts with no other contract at all" },
      { key: null, label: "Sector supplies", value: fmt(S.rows.length), tone: "info", sub: "cancelled contracts listed" },
      { key: "notlive", label: "Supply not live elsewhere", value: n(PRED.notlive), tone: n(PRED.notlive) ? "bad" : "ok", sub: "no live contract of that service on the supply now" },
      { key: "tnb", label: "With a TNB RCCS", value: accts(S.rows.filter(PRED.tnb)), tone: n(PRED.tnb) ? "bad" : "ok", sub: `accounts · ${fmt(n(PRED.tnb))} contract(s)` },
      { key: "thisyear", label: `Cancelled in ${THIS_YEAR}`, value: n(PRED.thisyear), tone: "neutral", sub: "contracts" },
      { key: "selected", label: "Ticked", value: S.sel.size, tone: "neutral" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });

    const rows = visible();
    el("tnb8-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} rows shown${rows.length > MAX_RENDER ? ` (first ${fmt(MAX_RENDER)} in the table - filter or export for all)` : ""}`;
    el("tnb8-clear").hidden = !(S.filter || el("tnb8-search").value || el("tnb8-service").value || el("tnb8-year").value);
    el("tnb8-table").querySelector("tbody").innerHTML = rows.slice(0, MAX_RENDER).map((r) => {
      const all = String(r.acct_all_cancelled) === "1";
      return `<tr>
      <td><input type="checkbox" data-tnb8-id="${esc(key(r))}" ${S.sel.has(key(r)) ? "checked" : ""} /></td>
      <td><b>${esc(r.reference)}</b><br><small class="hint-text">ID_PAYMENT_FORM ${esc(r.id_payment_form)} · ${esc(r.customer_name)}</small></td>
      <td><span class="sg-pill" data-tone="neutral">${SVC_ICON[String(r.id_offered_service)] || ""} ${esc(r.offered_service || r.id_offered_service)}</span>
        <br><small class="hint-text">${esc(r.n_contracts)} contract(s) on the account · CS ${esc(r.id_contracted_service)}</small></td>
      <td><b>${esc(r.niss)}</b><br><small class="hint-text">sector supply ${esc(r.id_sector_supply)} · supply ${esc(r.id_supply)}</small></td>
      <td><b>${esc(day(r.creation_date))}</b>${r.from_date && day(r.from_date) !== day(r.creation_date) ? `<br><small class="hint-text">from ${esc(day(r.from_date))}</small>` : ""}</td>
      <td><b>${esc(day(r.cancel_date))}</b><br><small class="hint-text" title="${esc(r.cancel_program)} · user ${esc(r.cancel_user)}">${esc(r.cancel_date_src)} · ${esc(String(r.cancel_program || "").slice(0, 40))}</small>
        ${r.drop_reason ? `<br><small class="hint-text">reason ${esc(r.drop_reason)}</small>` : ""}</td>
      <td><span class="sg-pill" data-tone="${all ? "warn" : "neutral"}">${all ? "All services cancelled" : "Has other live services"}</span></td>
      <td>${r.supply_live_ref ? `<span class="sg-pill" data-tone="ok">${esc(r.supply_live_ref)}</span><br><small class="hint-text">${esc(r.supply_live_status_name)}</small>`
        : `<span class="sg-pill" data-tone="bad">Not live elsewhere</span>`}</td>
      <td>${Number(r.n_tnb_rccs) > 0 ? `<span class="sg-pill" data-tone="bad">${esc(r.n_tnb_rccs)} TNB</span><br><small class="hint-text">last ${esc(r.last_tnb_rccs)}</small><br><small class="hint-text" title="GCCC_COMPLAINT.CREATE_DATE of the latest TNB RCCS (RJ 2026-12-20)">created ${esc(String(r.last_tnb_rccs_date || "").slice(0, 16).replace("T", " ")) || "-"}</small>` : `<span class="hint-text">-</span>`}</td>
    </tr>`; }).join("") || `<tr><td colspan="9" class="hint-text">${S.rows.length ? "No row matches the filter." : (S.loaded ? "No account with only cancelled contracts." : "Scanning…")}</td></tr>`;
    el("tnb8-check-all").checked = rows.length > 0 && rows.slice(0, MAX_RENDER).every((r) => S.sel.has(key(r)));
    el("tnb8-export-btn").disabled = el("tnb8-copy-btn").disabled = !S.rows.length;
    el("tnb8-export-btn").textContent = S.sel.size ? `⬇ Export CSV (${S.sel.size} ticked)` : "⬇ Export CSV";
  }

  async function scan(inputs = "") {
    const btn = el("tnb8-detect-btn"), sbtn = el("tnb8-find-btn"); if (btn.disabled) return;
    btn.disabled = sbtn.disabled = true; el("tnb8-meta").textContent = inputs ? "Searching…" : "Scanning… (~15 s)";
    try {
      const d = await api("/api/tnb-dashboard/only-cancelled/detect", { method: "POST", body: { inputs } });
      S.rows = d.rows || []; S.sel = new Set(); S.filter = null; S.loaded = true; S.searched = d.searched || [];
      fillSelects();
      sgStd.scanMeta(el("tnb8-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(S.searched)} · ${fmt(d.account_count)} account(s) · read only` });
      render();
      if (window.tnbDashboard?.renderSummary) window.tnbDashboard.renderSummary();
    } catch (err) {
      el("tnb8-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true);
    } finally { btn.disabled = sbtn.disabled = false; }
  }

  const COLS = ["reference", "id_payment_form", "customer_name", "id_offered_service", "offered_service", "n_contracts", "id_contracted_service",
    "id_sector_supply", "niss", "id_supply", "creation_date", "from_date", "drop_date", "drop_reason", "update_date", "cancel_date", "cancel_date_src",
    "cancel_program", "cancel_user", "acct_all_cancelled", "n_tnb_rccs", "last_tnb_rccs", "last_tnb_rccs_date", "supply_live_ref", "supply_live_status_name"];
  function exportCsv() {
    const list = S.sel.size ? S.rows.filter((r) => S.sel.has(key(r))) : visible();
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [COLS.map((c) => c.toUpperCase()).join(","), ...list.map((r) => COLS.map((c) => q(r[c])).join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `tnb_only_cancelled_contracts_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  el("tnb8-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="tnb8"]'), { onSearch: (t) => scan(t) });
  el("tnb8-export-btn").addEventListener("click", exportCsv);
  el("tnb8-copy-btn").addEventListener("click", async () => {
    const list = [...new Set(visible().map((r) => r.reference))];
    try { await navigator.clipboard.writeText(list.join("\n")); showToast(`${list.length} account(s) copied.`); }
    catch (_) { showToast("Could not copy.", true); }
  });
  sgStd.bindFilter(el("tnb8-search"), el("tnb8-search-count"), render);
  el("tnb8-service").addEventListener("change", render);
  el("tnb8-year").addEventListener("change", render);
  el("tnb8-clear").addEventListener("click", () => {
    S.filter = null; el("tnb8-search").value = ""; el("tnb8-search-count").textContent = ""; el("tnb8-service").value = ""; el("tnb8-year").value = ""; render();
  });
  el("tnb8-table").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-tnb8-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.tnb8Id); else S.sel.delete(cb.dataset.tnb8Id);
    render();
  });
  el("tnb8-check-all").addEventListener("change", (e) => {
    visible().slice(0, MAX_RENDER).forEach((r) => { if (e.target.checked) S.sel.add(key(r)); else S.sel.delete(key(r)); });
    render();
  });
  // opening the tab directly (Overview card / menu) before "Scan all" reached it -> scan once
  document.addEventListener("click", (e) => {
    if (e.target.closest('.da-subnav-btn[data-tnbd-sub="onlycancelled"]') && !S.loaded) setTimeout(() => scan(""), 120);
  });
  render();
  window.tnbOnlyCancelled = { scan, loaded: () => S.loaded, state: S };
})();
