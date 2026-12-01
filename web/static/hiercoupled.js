/* =====================================================================
   ScriptGen - Hierarchy Analysis tab 2 "Distribution on Main coupled" (RJ 2026-12-01).
   Distribution readings (TIPTL00017) created while the MP was Main coupled (TIPEQM0005, from MP history)
   under a main on calculation module 1130 "Difference billed to the main supply" (RJ: "the main meter should only
   have the id_calculation module, difference between main and secondary, billed to main").
   POST /api/hierarchy-analysis/coupled-distribution/detect (app/core/coupled_distribution.py). Read-only: no fix
   script. UI standard: docs/UI_STANDARD.md.
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("hcd-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const day = (s) => String(s || "").slice(0, 10);
  const num = (n) => Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const S = { rows: [], group: "created", filter: null, supply: "", loaded: false, searched: [], sum: {} };

  // ---- tab bar: Pending primaries | Distribution on Main coupled -------------------------------------------------
  document.querySelectorAll(".da-subnav-btn[data-hier-sub]").forEach((btn) => btn.addEventListener("click", () => {
    const sub = btn.dataset.hierSub;
    document.querySelectorAll(".da-subnav-btn[data-hier-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    document.querySelectorAll(".da-subpage[data-hier-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.hierSub === sub));
    if (sub === "coupleddist" && !S.loaded) scan("");
    if (typeof hxAutoSchedule === "function") hxAutoSchedule();
  }));

  const PRED = {
    still: (r) => r.still_coupled,
    negative: (r) => r.negative,
    electricity: (r) => r.service === "Electricity",
    water: (r) => r.service === "Water",
    billed: (r) => r.itb_status === "STTOBILL07",
    notbilled: (r) => r.itb_status !== "STTOBILL07",
  };
  const inGroup = (r) => !S.group || r.group === S.group;

  function visible() {
    const terms = sgStd.terms(el("hcd-search"));
    return S.rows.filter((r) => inGroup(r) && (!S.filter || PRED[S.filter](r)) && (!S.supply || r.niss === S.supply)
      && sgStd.matches(terms, [r.niss, r.account, r.id_measuring_point, r.id_reading, r.main_niss, r.main_at_create, r.bill_number]));
  }

  // per-supply summary of the rows in the active group
  function bySupply() {
    const m = new Map();
    S.rows.filter(inGroup).forEach((r) => {
      const k = r.niss || `MP ${r.id_measuring_point}`;
      const s = m.get(k) || { niss: k, mp: r.id_measuring_point, main: r.main_niss, calc: r.main_calc_en, still: r.still_coupled,
        unit: r.unit, n: 0, usage: 0, neg: 0, first: r.reading_date, last: r.reading_date };
      s.n++; s.usage += r.usage; if (r.negative) s.neg++;
      if (r.reading_date < s.first) s.first = r.reading_date;
      if (r.reading_date > s.last) s.last = r.reading_date;
      m.set(k, s);
    });
    return [...m.values()].sort((a, b) => b.n - a.n || Math.abs(b.usage) - Math.abs(a.usage));
  }

  function typePath(r) {
    const step = (label, code, en) => `<span class="sg-pill" data-tone="${code === "TIPEQM0005" ? "bad" : "neutral"}" title="${esc(label)} · ${esc(code)}">${esc(en || "?")}</span>`;
    return `<div class="rld-st">
      <div><small>Created</small>${step("MP type when the reading was created", r.type_at_create, r.type_at_create_en)}</div>
      <div><small>Read date</small>${step("MP type on the reading date", r.type_at_reading, r.type_at_reading_en)}</div>
      <div><small>Now</small>${step("MP type now", r.type_now, r.type_now_en)} ${sgStd.pill(r.mp_status_now)}</div></div>`;
  }

  function mainCell(r) {
    if (!r.main_at_create) return `<span class="hint-text">no main linked</span>`;
    const ok = String(r.main_calc_at_create) === "1130";
    return `<b>${esc(r.main_niss || "MP " + r.main_at_create)}</b>
      <div class="hint-text">MP ${esc(r.main_at_create)} · ${esc(r.main_type_at_create_en || r.main_type_at_create)}</div>
      <span class="sg-pill" data-tone="${ok ? "info" : "warn"}" title="Main's ID_CALCULATION_MODULE when the reading was created: ${esc(r.main_calc_at_create)}${r.main_calc_now !== r.main_calc_at_create ? " · now " + esc(r.main_calc_now || "none") : ""}">${esc(r.main_calc_at_create || "none")} · ${esc(r.main_calc_en || "no module")}</span>`;
  }

  function render() {
    const base = S.rows.filter(inGroup), c = (p) => base.filter(p).length;
    const mps = new Set(base.map((r) => r.id_measuring_point)).size;
    sgStd.kpis(el("hcd-kpis"), [
      { key: null, label: "Distribution readings", value: base.length, tone: base.length ? "bad" : "ok", sub: `${fmt(mps)} MP${mps === 1 ? "" : "s"} · ${S.group === "created" ? "coupled when created · main on 1130" : S.group === "other_module" ? "main on another module" : S.group === "reading_only" ? "coupled on the reading date only" : "every group"}` },
      { key: "still", label: "Still Main coupled", value: c(PRED.still), tone: "bad", sub: "will keep getting distributions" },
      { key: "negative", label: "Negative usage", value: c(PRED.negative), tone: "warn", sub: "distribution below zero" },
      { key: "electricity", label: "Electricity", value: c(PRED.electricity), tone: "info", sub: `${num(base.filter(PRED.electricity).reduce((s, r) => s + r.usage, 0))} kWh` },
      { key: "water", label: "Water", value: c(PRED.water), tone: "info", sub: `${num(base.filter(PRED.water).reduce((s, r) => s + r.usage, 0))} m³` },
      { key: "billed", label: "Billed", value: c(PRED.billed), tone: "neutral", sub: "item to bill STTOBILL07" },
      { key: "notbilled", label: "Not billed", value: c(PRED.notbilled), tone: "warn", sub: "usage modified / pending / none" },
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; render(); } });

    const g = (k) => S.rows.filter((r) => !k || r.group === k).length;
    el("hcd-seg-created").textContent = fmt(g("created"));
    el("hcd-seg-other").textContent = fmt(g("other_module"));
    el("hcd-seg-reading").textContent = fmt(g("reading_only"));
    el("hcd-seg-all").textContent = fmt(g(""));
    el("hcd-seg").querySelectorAll("button").forEach((b) => b.classList.toggle("is-active", b.dataset.g === S.group));
    el("hcd-migrated").textContent = S.loaded ? `${fmt(S.sum.ever_coupled)} MPs ever Main coupled · ${fmt(S.sum.migrated)} migrated distribution readings (before 2023-02-05, no MP history) not checked` : "";

    const sup = bySupply();
    el("hcd-supply").querySelector("tbody").innerHTML = sup.map((s) => `<tr class="${S.supply === s.niss ? "is-ticked" : ""}" data-hcd-supply="${esc(s.niss)}" style="cursor:pointer;">
      <td><b>${esc(s.niss)}</b><div class="hint-text">MP ${esc(s.mp)}</div></td>
      <td>${fmt(s.n)}${s.neg ? ` <span class="sg-pill" data-tone="warn">${fmt(s.neg)} neg</span>` : ""}</td>
      <td style="text-align:right;">${num(s.usage)} ${esc(s.unit)}</td>
      <td>${esc(day(s.first))} → ${esc(day(s.last))}</td>
      <td>${esc(s.main || "")}<div class="hint-text">${esc(s.calc || "")}</div></td>
      <td>${s.still ? `<span class="sg-pill" data-tone="bad">Still coupled</span>` : `<span class="sg-pill" data-tone="ok">Changed</span>`}</td></tr>`).join("")
      || `<tr><td colspan="6" class="hint-text">${S.loaded ? "No supply in this group." : "Loading…"}</td></tr>`;
    el("hcd-supply-count").textContent = `${fmt(sup.length)} suppl${sup.length === 1 ? "y" : "ies"}${S.supply ? " · click again to clear" : " · click one to filter"}`;

    const rows = visible();
    el("hcd-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} readings shown`;
    el("hcd-table").querySelector("tbody").innerHTML = rows.map((r) => `<tr>
      <td><b>${esc(r.niss)}</b><div class="hint-text">MP ${esc(r.id_measuring_point)}${r.account ? " · account " + esc(r.account) : ""}</div>
        <div class="hint-text">${esc(r.service)}</div></td>
      <td><b>${esc(day(r.reading_prev_date))} → ${esc(day(r.reading_date))}</b><div class="hint-text">#${esc(r.id_reading)} · ${esc(r.billing_period || r.id_billing_period)}</div>
        <div class="hint-text">${sgStd.pill(r.read_status)}</div></td>
      <td style="text-align:right;"><b style="color:${r.negative ? "#ef4444" : "inherit"};">${num(r.usage)}</b> ${esc(r.unit)}</td>
      <td>${typePath(r)}</td>
      <td>${mainCell(r)}</td>
      <td>${r.itb_status ? sgStd.pill(r.itb_status, r.itb_status_en) : `<span class="hint-text">no item to bill</span>`}
        ${r.bill_number ? `<div class="hint-text">bill ${esc(r.bill_number)} · ${esc(r.billing_status)}</div>` : ""}</td>
      <td>${esc(day(r.rd_created))}<div class="hint-text" title="${esc(r.update_program)}">${esc(String(r.update_program || "").split(".").pop())}</div></td>
    </tr>`).join("") || `<tr><td colspan="7" class="hint-text">${S.loaded ? "No reading matches the current filters." : "Loading…"}</td></tr>`;
    el("hcd-export-btn").disabled = !S.rows.length;
  }

  async function scan(inputs = "") {
    const btn = el("hcd-detect-btn"), sbtn = el("hcd-find-btn");
    btn.disabled = sbtn.disabled = true; el("hcd-meta").textContent = inputs ? "Searching…" : "Scanning (MP history, ~40 s)…";
    try {
      const d = await api("/api/hierarchy-analysis/coupled-distribution/detect", { method: "POST", body: { inputs } });
      S.searched = d.searched || [];
      S.rows = (d.rows || []).map((r) => ({ ...r, usage: Number(r.usage) || 0 }));
      S.sum = d; S.loaded = true; S.supply = "";
      if (S.searched.length) { S.filter = null; S.group = ""; }
      el("hcd-toolbar").hidden = false;
      sgStd.scanMeta(el("hcd-meta"), { rows: S.rows.length, elapsedMs: d.elapsed_ms,
        note: `${sgStd.scopeNote(S.searched)} · ${fmt(d.count)} case reading${d.count === 1 ? "" : "s"} on ${fmt(d.mps)} MP${d.mps === 1 ? "" : "s"}` });
      render();
    } catch (e) { el("hcd-meta").textContent = ""; showToast(e.message, true); }
    finally { btn.disabled = sbtn.disabled = false; }
  }

  function exportCsv() {
    const head = ["GROUP", "NISS", "ID_MEASURING_POINT", "ACCOUNT", "ID_READING", "READING_PREV_DATE", "READING_DATE", "READY_USAGE", "UNIT",
      "BILLING_PERIOD", "READ_STATUS", "TYPE_AT_CREATE", "TYPE_AT_READING", "TYPE_NOW", "MP_STATUS_NOW", "MAIN_MP", "MAIN_NISS",
      "MAIN_TYPE_AT_CREATE", "MAIN_CALC_AT_CREATE", "MAIN_CALC_NOW", "ITB_STATUS", "BILL_NUMBER", "BILLING_STATUS", "CREATE_DATE", "UPDATE_PROGRAM"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [head.join(",")].concat(visible().map((r) => [r.group, r.niss, r.id_measuring_point, r.account, r.id_reading, day(r.reading_prev_date),
      day(r.reading_date), r.ready_usage, r.unit, r.billing_period, r.read_status, r.type_at_create, r.type_at_reading, r.type_now, r.mp_status_now,
      r.main_at_create, r.main_niss, r.main_type_at_create, r.main_calc_at_create, r.main_calc_now, r.itb_status, r.bill_number, r.billing_status,
      r.rd_created, r.update_program].map(q).join(",")));
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([lines.join("\r\n")], { type: "text/csv" }));
    a.download = `distribution_on_main_coupled_${new Date().toISOString().slice(0, 10)}.csv`; a.click();
  }

  el("hcd-seg").addEventListener("click", (e) => { const b = e.target.closest("button[data-g]"); if (!b) return; S.group = b.dataset.g; S.supply = ""; render(); });
  el("hcd-supply").addEventListener("click", (e) => { const tr = e.target.closest("[data-hcd-supply]"); if (!tr) return;
    S.supply = S.supply === tr.dataset.hcdSupply ? "" : tr.dataset.hcdSupply; render(); });
  el("hcd-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="hcd"]'), { onSearch: (t) => scan(t) });
  el("hcd-export-btn").addEventListener("click", exportCsv);
  sgStd.bindFilter(el("hcd-search"), el("hcd-search-count"), render);
  el("hcd-clear").addEventListener("click", () => { el("hcd-search").value = ""; el("hcd-search-count").textContent = ""; S.group = "created"; S.filter = null; S.supply = ""; render(); });

  window.hierCoupled = { scan, state: S };
})();
