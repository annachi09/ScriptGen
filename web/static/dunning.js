/* =====================================================================
   ScriptGen - Dunning (RJ 2026-12-06): "create a new menu for Dunning, create a dashboard, a graph KPI for the last
   7 days. and use this for details" + his CSD disconnection work-order report query.
   POST /api/dunning/detect { inputs, date_from, date_to, days } (app/core/dunning.py) -> rows + totals + one point
   per day. Read only (Monitor). UI standard: docs/UI_STANDARD.md (header / find / KPIs / results).
   - Window: Last 7 days (default) / 14 / 30 or From-To (max 92 days).
   - KPIs (click = filter the details): Open (headline = Overview card), Generated, Resolved + rate, Interrupted,
     Cancelled, Debt (each account once).
   - Graph: stacked bars per day split by Status / Service / Field-Remote (SVG, no library); click a day = filter.
   - By type / by status bars, details table with the paste-many filter, service / channel / subsidy filters, CSV.
   - RJ 2026-12-20: tab "Termination due to non payment" - same dashboard, work-order types FOCSDEME28, FOCSDENM28,
     FOCSDNET28, FOCSDWME28, FOCSDWME41, FOCSDWNM28, NECSDEME28, RNCSDEME28, ROCSDEME28, ROCSDNET28 (body kind).
     Each tab keeps its own last result, so switching back is instant.
   - RJ 2026-12-28 "link the WO with the reading, i want to see the reading type and the value and status, both termination
     and disconnection": r.readings (app/core/dunning_readings.py) -> columns Reading type / value / status / date, filters,
     CSV. Termination also has the update script Out Of Cycle -> Disconnection (sg-dunning-readings.js, via window.sgDunning).
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  if (!el("dun-detect-btn")) return;
  const esc = (s) => escapeHtml(String(s ?? ""));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const money = (n) => Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const S = { d: null, rows: [], filter: null, day: null, split: "status", days: 7, sel: new Set() };
  S.kind = "disconnection";
  const KIND_TEXT = {
    disconnection: { sub: "Disconnection work orders for non-payment (CSD): last 7 days graph, open vs resolved, debt, details. Read only.",
      find: "Every dunning disconnection work order generated in the window.", file: "dunning", none: "No disconnection work order in this window." },
    termination: { sub: "Termination due to non-payment (CSD termination work orders): last 7 days graph, open vs resolved, debt, details, and the reading type fix.",
      find: "Every termination-due-to-non-payment work order generated in the window.", file: "dunning_termination", none: "No termination work order in this window." },
  };
  const cache = {};   // kind -> last response
  const MAX_SHOWN = 2000;

  const SPLITS = {
    status: [["open", "Open", "#f59e0b"], ["resolved", "Resolved", "#10b981"], ["interrupted", "Interrupted", "#ef4444"], ["cancelled", "Cancelled", "#94a3b8"]],
    service: [["electricity", "Electricity", "#facc15"], ["water", "Water", "#38bdf8"]],
    channel: [["field", "Field", "#8b5cf6"], ["remote", "Remote", "#22d3ee"]],
  };
  const STATUS_TONE = { resolved: "ok", open: "warn", interrupted: "bad", cancelled: "neutral" };
  const PRED = {
    open: (r) => r.status_group === "open", resolved: (r) => r.status_group === "resolved",
    interrupted: (r) => r.status_group === "interrupted", cancelled: (r) => r.status_group === "cancelled",
    debt: (r) => Number(r.balance) < 0, all: () => true,
    ooc: (r) => (r.readings || []).some((x) => x.reading_type === OUT_OF_CYCLE),
  };

  // ---------------- reading of the work order (RJ 2026-12-28) ----------------
  const OUT_OF_CYCLE = "TIPTL00006";
  const notMeasured = (r) => /^FOCSD[EW]NM/.test(r.cod_tipology || "");
  /** Why a work order has no reading: "Not measured" (no meter) / "No reading" (resolved, should have one) / "" (not resolved yet). */
  const noReading = (r) => ((r.readings || []).length ? "" : notMeasured(r) ? "Not measured" : r.status_group === "resolved" ? "No reading" : "");
  const num = (v) => (v === null || v === undefined || v === "" ? "-" : Number(v).toLocaleString(undefined, { maximumFractionDigits: 6 }));
  function readingCells(r) {
    const list = r.readings || [], many = list.length > 1;
    if (!list.length) {
      const why = noReading(r);
      const tip = why === "Not measured" ? "Non measured service - there is no meter to read" : why ? "Resolved, but no reading is linked to this work order" : "The reading is recorded when the work order is resolved";
      return `<td title="${esc(tip)}">${why === "No reading" ? `<span class="sg-pill" data-tone="bad">No reading</span>` : `<span class="hint-text">${esc(why || "-")}</span>`}</td><td></td><td></td><td></td>`;
    }
    const col = (fn, style = "") => `<td${style}>${list.map((x) => `<div class="dun-rd">${fn(x)}</div>`).join("")}</td>`;
    return col((x) => `<span class="sg-pill" data-tone="${x.reading_type === OUT_OF_CYCLE && S.kind === "termination" ? "warn" : "info"}" title="${esc(x.reading_type)} · reading ${esc(x.id_reading)}">${esc(sgLabel("reading_type", x.reading_type))}</span>${many ? ` <small class="hint-text">${esc(sgLabel("usage_type", x.usage_type))}</small>` : ""}`)
      + col((x) => {
        const diff = x.wo_value !== null && x.wo_value !== "" && x.value !== null && x.value !== "" && Number(x.wo_value) !== Number(x.value);
        return esc(num(x.value)) + (diff ? ` <small class="hint-text" title="Value noted on the work order - the reading was changed afterwards">WO: ${esc(num(x.wo_value))}</small>` : "");
      }, ' style="text-align:right;"')
      + col((x) => sgStd.pill(x.read_status, sgLabel("read_status", x.read_status)))
      + col((x) => esc(x.reading_date));
  }
  /** Fill a filter with the values present in the scan (keeps the pick when it still exists). */
  function fillFilter(id, first, kind, key) {
    const sel = el(id), keep = sel.value, n = {};
    S.rows.forEach((r) => new Set((r.readings || []).map((x) => x[key])).forEach((c) => { n[c] = (n[c] || 0) + 1; }));
    const none = id === "dun-f-rtype" ? ["No reading", "Not measured"].map((w) => [w, S.rows.filter((r) => noReading(r) === w).length]).filter((x) => x[1]) : [];
    sel.innerHTML = `<option value="">${first}</option>` + Object.keys(n).sort().map((c) => `<option value="${esc(c)}">${esc(sgLabel(kind, c))} (${fmt(n[c])})</option>`).join("")
      + none.map(([w, c]) => `<option value="${w}">${w} (${fmt(c)})</option>`).join("");
    sel.value = [...sel.options].some((o) => o.value === keep) ? keep : "";
  }
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const dayLabel = (s) => { const d = new Date(`${s}T00:00:00`); return d.toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" }); };

  function setPreset(days) {
    S.days = days;
    const to = new Date(), from = new Date(); from.setDate(to.getDate() - (days - 1));
    el("dun-from").value = iso(from); el("dun-to").value = iso(to);
    document.querySelectorAll("[data-dun-days]").forEach((b) => b.classList.toggle("is-active", Number(b.dataset.dunDays) === days));
  }

  // ---------------- KPIs ----------------
  function renderKpis() {
    const t = S.d?.totals || {};
    const n = (S.d?.series || []).length || S.days;
    sgStd.kpis(el("dun-kpis"), [
      { key: "open", label: "Still open", value: t.open ?? "-", tone: t.open ? "warn" : "ok",
        sub: "Scheduled · Sent · In APP · On Field · External", tip: "Not Resolved, Cancelled or Interrupted - the Overview card's number for the last 7 days" },
      { key: "all", label: `Generated (${n} day${n === 1 ? "" : "s"})`, value: t.total ?? "-", tone: "info",
        sub: S.d ? `${fmt(t.accounts)} accounts · ${fmt(t.electricity)} Elec · ${fmt(t.water)} Water · ${fmt(t.remote)} remote` : "" },
      { key: "resolved", label: "Resolved", value: t.resolved ?? "-", tone: "ok",
        sub: t.resolved_rate != null ? `${t.resolved_rate}% resolution rate (cancelled left out)` : "" },
      { key: "interrupted", label: "Interrupted", value: t.interrupted ?? "-", tone: t.interrupted ? "bad" : "neutral" },
      { key: "cancelled", label: "Cancelled", value: t.cancelled ?? "-", tone: "neutral" },
      { key: "debt", label: "Debt on these accounts", value: S.d ? money(t.debt) : "-", tone: t.debt ? "bad" : "neutral",
        sub: S.d ? `${fmt(t.debtors)} account(s) owing · ${fmt(t.subsidized)} WO on subsidized tariff` : "", tip: "Sum of negative balances, each account once" },
      ...(S.kind === "termination" ? [{ key: "ooc", label: "Reading Out Of Cycle", value: S.d ? S.rows.filter(PRED.ooc).length : "-", tone: S.rows.some(PRED.ooc) ? "warn" : "ok",
        sub: "Should be Disconnection - see the update script", tip: "Work orders whose reading type is Out Of Cycle (TIPTL00006)" }] : []),
    ], { active: S.filter, onPick: (k) => { S.filter = S.filter === k ? null : k; renderKpis(); renderTable(); } });
  }

  // ---------------- graph (SVG stacked bars) ----------------
  function niceMax(v) {
    if (v <= 5) return 5;
    const p = 10 ** Math.floor(Math.log10(v)), m = v / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }
  function renderChart() {
    const series = S.d?.series || [];
    const parts = SPLITS[S.split];
    el("dun-chart-title").textContent = `Work orders per day${S.d ? ` · ${dayLabel(S.d.date_from)} - ${dayLabel(S.d.date_to)}` : ""}`;
    el("dun-legend").innerHTML = parts.map(([, label, c]) => `<span><i style="background:${c}"></i>${esc(label)}</span>`).join("");
    if (!series.length) { el("dun-chart").innerHTML = `<p class="hint-text" style="padding:20px 0;">${S.d ? "No work orders in this window." : "Scanning…"}</p>`; return; }
    const W = 760, H = 280, padL = 40, padR = 10, padT = 18, padB = 36;
    const plotW = W - padL - padR, plotH = H - padT - padB;
    const max = niceMax(Math.max(1, ...series.map((p) => p.total)));
    const colW = plotW / series.length, barW = Math.min(46, colW * 0.62);
    const y = (v) => padT + plotH - (v / max) * plotH;
    const muted = "var(--text-muted, #8a8f98)";
    let svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Work orders per day">`;
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i, yy = y(v);
      svg += `<line x1="${padL}" x2="${W - padR}" y1="${yy}" y2="${yy}" stroke="${muted}" stroke-opacity="${i ? 0.18 : 0.5}" />`;
      svg += `<text x="${padL - 6}" y="${yy + 4}" text-anchor="end" font-size="11" fill="${muted}">${fmt(Math.round(v))}</text>`;
    }
    const labelStep = Math.max(1, Math.ceil(series.length / 12));
    series.forEach((p, i) => {
      const cx = padL + colW * i + colW / 2, x = cx - barW / 2;
      const tip = `${dayLabel(p.day)}: ${fmt(p.total)} work order(s)\n` + parts.map(([k, label]) => `${label}: ${fmt(p[k])}`).join("\n");
      svg += `<g class="dun-col${S.day === p.day ? " is-picked" : ""}" data-dun-day="${p.day}"><title>${esc(tip)}</title>`;
      svg += `<rect class="dun-hit" x="${padL + colW * i}" y="${padT}" width="${colW}" height="${plotH}" fill="transparent" rx="6" />`;
      let acc = 0;
      parts.forEach(([k, , c], j) => {
        const v = p[k] || 0; if (!v) return;
        const top = y(acc + v), h = y(acc) - top; acc += v;
        const last = parts.slice(j + 1).every(([k2]) => !p[k2]);
        svg += `<rect class="dun-bar" x="${x}" y="${top}" width="${barW}" height="${Math.max(h, 1)}" fill="${c}" ${last ? 'rx="3"' : ""} />`;
      });
      if (p.total) svg += `<text x="${cx}" y="${y(p.total) - 5}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--text-primary, #222)">${fmt(p.total)}</text>`;
      if (i % labelStep === 0) {
        const d = new Date(`${p.day}T00:00:00`);
        svg += `<text x="${cx}" y="${H - padB + 15}" text-anchor="middle" font-size="11" fill="${muted}">${esc(d.toLocaleDateString(undefined, { weekday: "short" }))}</text>`;
        svg += `<text x="${cx}" y="${H - padB + 28}" text-anchor="middle" font-size="10" fill="${muted}">${esc(d.toLocaleDateString(undefined, { day: "2-digit", month: "short" }))}</text>`;
      }
      svg += "</g>";
    });
    el("dun-chart").innerHTML = svg + "</svg>";
  }

  function hbars(target, list) {
    const max = Math.max(1, ...list.map((x) => x.count));
    el(target).innerHTML = list.length ? list.map((x) => `<div class="dun-hbar-row" title="${esc(x.label)}">
      <span>${esc(x.label)}</span><b>${fmt(x.count)}</b>
      <div class="dun-hbar-track"><div class="dun-hbar-fill" style="width:${(100 * x.count / max).toFixed(1)}%"></div></div></div>`).join("")
      : `<span class="hint-text">-</span>`;
  }

  // ---------------- details ----------------
  function visible() {
    const terms = sgStd.terms(el("dun-search"));
    const svc = el("dun-f-service").value, ch = el("dun-f-channel").value, sub = el("dun-f-sub").value;
    const rt = el("dun-f-rtype").value, rs = el("dun-f-rstatus").value;
    const hit = (r) => (!rt && !rs) || (rt && noReading(r) === rt && !rs) || (r.readings || []).some((x) => (!rt || x.reading_type === rt) && (!rs || x.read_status === rs));
    return S.rows.filter((r) => (!S.filter || PRED[S.filter](r)) && (!S.day || r.day === S.day)
      && (!svc || r.service === svc) && (!ch || r.channel === ch) && (!sub || r.subsidized === sub) && hit(r)
      && sgStd.matches(terms, [r.account_no, r.work_order, r.meter_number, r.customer_name, r.id_sector_supply, (r.readings || []).map((x) => x.id_reading)]));
  }
  function renderTable() {
    const rows = visible();
    const any = S.filter || S.day || el("dun-search").value || el("dun-f-service").value || el("dun-f-channel").value || el("dun-f-sub").value || el("dun-f-rtype").value || el("dun-f-rstatus").value;
    el("dun-clear").hidden = !any;
    el("dun-shown").textContent = `${fmt(rows.length)} of ${fmt(S.rows.length)} rows shown` + (S.day ? ` · ${dayLabel(S.day)}` : "")
      + (rows.length > MAX_SHOWN ? ` · first ${fmt(MAX_SHOWN)} listed (Export CSV has all)` : "");
    el("dun-table").querySelector("tbody").innerHTML = rows.slice(0, MAX_SHOWN).map((r) => `<tr>
      <td><input type="checkbox" data-dun-id="${esc(r.work_order)}" ${S.sel.has(String(r.work_order)) ? "checked" : ""} /></td>
      <td><b>${esc(r.work_order)}</b><br><small class="hint-text">NISS ${esc(r.id_sector_supply)}</small></td>
      <td>${esc(r.type)}<br><small class="hint-text">${esc(r.cod_tipology)} · ${esc(r.service)} · ${esc(r.channel)}</small></td>
      <td><span class="sg-pill" data-tone="${STATUS_TONE[r.status_group] || "neutral"}" title="${esc(r.status_code)}">${esc(r.status)}</span></td>
      <td>${esc(r.generation_date)}</td><td>${esc(r.request_time)}</td><td>${esc(r.execution_time)}</td>${readingCells(r)}
      <td>${esc(r.account_no)}</td><td>${esc(r.customer_name)}</td>
      <td>${r.meter_number ? `${esc(r.meter_number)}<br><small class="hint-text">${esc(r.meter_type || "")}</small>` : `<span class="hint-text">No meter</span>`}</td>
      <td>${esc(r.signal)}</td>
      <td style="text-align:right;" class="${Number(r.balance) < 0 ? "dun-money-neg" : ""}">${money(r.balance)}</td>
      <td>${r.subsidized === "Tariff Subsidized" ? `<span class="sg-pill" data-tone="info">Subsidized</span>` : `<span class="hint-text">No</span>`}</td>
      <td>${esc(r.nationality)}</td><td>${esc(r.rscode || "")}</td>
    </tr>`).join("") || `<tr><td colspan="19" class="hint-text">${S.rows.length ? "No row matches the filter." : (S.d ? KIND_TEXT[S.kind].none : "Scanning…")}</td></tr>`;
    const shown = rows.slice(0, MAX_SHOWN);
    el("dun-check-all").checked = shown.length > 0 && shown.every((r) => S.sel.has(String(r.work_order)));
    el("dun-export-btn").disabled = !S.rows.length;
    el("dun-export-btn").textContent = S.sel.size ? `⬇ Export CSV (${S.sel.size} ticked)` : "⬇ Export CSV";
    document.dispatchEvent(new CustomEvent("sg:dunning-rows"));
  }

  function renderAll() {
    fillFilter("dun-f-rtype", "All reading types", "reading_type", "reading_type"); fillFilter("dun-f-rstatus", "All reading statuses", "read_status", "read_status");
    renderKpis(); renderChart();
    hbars("dun-bytype", S.d?.by_type || []); hbars("dun-bystatus", S.d?.by_status || []);
    renderTable();
  }

  async function scan(inputs = "") {
    const btn = el("dun-detect-btn"), sbtn = el("dun-find-btn"); if (btn.disabled) return;
    btn.disabled = sbtn.disabled = true; el("dun-meta").textContent = inputs ? "Searching…" : "Scanning…";
    try {
      const body = { inputs, readings: true, kind: S.kind, date_from: el("dun-from").value || null, date_to: el("dun-to").value || null, days: S.days };
      const d = await api("/api/dunning/detect", { method: "POST", body });
      if (d.kind && d.kind !== S.kind) return;   // switched tab while scanning
      if (!inputs) cache[S.kind] = d;
      S.d = d; S.rows = d.rows || []; S.filter = null; S.day = null; S.sel = new Set();
      sgStd.scanMeta(el("dun-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(d.searched)} · ${d.date_from} → ${d.date_to} · read only` });
      renderAll();
    } catch (err) { el("dun-meta").textContent = `⚠ ${err.message}`; showToast(err.message, true); }
    finally { btn.disabled = sbtn.disabled = false; }
  }

  function exportCsv() {
    const list = S.sel.size ? S.rows.filter((r) => S.sel.has(String(r.work_order))) : visible();
    const cols = ["id_sector_supply", "work_order", "cod_tipology", "type", "service", "channel", "generation_date", "request_time", "execution_time",
      "meter_number", "account_no", "customer_name", "signal", "meter_type", "status_code", "status", "balance", "subsidized", "nationality", "rscode"];
    const RD = [["READING_TYPE", (x) => sgLabel("reading_type", x.reading_type)], ["READING_TYPE_CODE", (x) => x.reading_type], ["READING_VALUE", (x) => x.value], ["WO_VALUE", (x) => x.wo_value],
      ["READING_STATUS", (x) => sgLabel("read_status", x.read_status)], ["READING_STATUS_CODE", (x) => x.read_status], ["READING_DATE", (x) => x.reading_date], ["ID_READING", (x) => x.id_reading]];
    const rd = (r, name, fn) => ((r.readings || []).length ? r.readings.map(fn).map((v) => v ?? "").join(" | ") : name === "READING_TYPE" ? noReading(r) : "");
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [[...cols.map((c) => c.toUpperCase()), ...RD.map((x) => x[0])].join(","), ...list.map((r) => [...cols.map((c) => q(r[c])), ...RD.map(([n, fn]) => q(rd(r, n, fn)))].join(","))].join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `${KIND_TEXT[S.kind].file}_${S.d?.date_from || ""}_${S.d?.date_to || ""}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  // ---------------- wiring ----------------
  document.querySelectorAll("[data-dun-days]").forEach((b) => b.addEventListener("click", () => { setPreset(Number(b.dataset.dunDays)); scan(""); }));
  ["dun-from", "dun-to"].forEach((id) => el(id).addEventListener("change", () => {
    document.querySelectorAll("[data-dun-days]").forEach((b) => b.classList.remove("is-active"));
    const f = new Date(`${el("dun-from").value}T00:00:00`), t = new Date(`${el("dun-to").value}T00:00:00`);
    if (!isNaN(f) && !isNaN(t)) S.days = Math.round(Math.abs(t - f) / 864e5) + 1;
  }));
  document.querySelectorAll("[data-dun-split]").forEach((b) => b.addEventListener("click", () => {
    S.split = b.dataset.dunSplit;
    document.querySelectorAll("[data-dun-split]").forEach((x) => x.classList.toggle("is-active", x === b));
    renderChart();
  }));
  el("dun-chart").addEventListener("click", (e) => {
    const g = e.target.closest("[data-dun-day]"); if (!g) return;
    S.day = S.day === g.dataset.dunDay ? null : g.dataset.dunDay;
    renderChart(); renderTable();
  });
  el("dun-detect-btn").addEventListener("click", () => scan(""));
  sgStd.find(document.querySelector('[data-sg-find="dun"]'), { onSearch: (t) => scan(t) });
  el("dun-export-btn").addEventListener("click", exportCsv);
  sgStd.bindFilter(el("dun-search"), el("dun-search-count"), renderTable);
  ["dun-f-service", "dun-f-channel", "dun-f-sub", "dun-f-rtype", "dun-f-rstatus"].forEach((id) => el(id).addEventListener("change", renderTable));
  el("dun-clear").addEventListener("click", () => {
    S.filter = null; S.day = null; el("dun-search").value = ""; el("dun-search-count").textContent = "";
    ["dun-f-service", "dun-f-channel", "dun-f-sub", "dun-f-rtype", "dun-f-rstatus"].forEach((id) => { el(id).value = ""; });
    renderKpis(); renderChart(); renderTable();
  });
  el("dun-table").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-dun-id]"); if (!cb) return;
    if (cb.checked) S.sel.add(cb.dataset.dunId); else S.sel.delete(cb.dataset.dunId);
    renderTable();
  });
  el("dun-check-all").addEventListener("change", (e) => {
    visible().slice(0, MAX_SHOWN).forEach((r) => { if (e.target.checked) S.sel.add(String(r.work_order)); else S.sel.delete(String(r.work_order)); });
    renderTable();
  });

  document.querySelectorAll("[data-dun-sub]").forEach((b) => b.addEventListener("click", () => {
    if (S.kind === b.dataset.dunSub) return;
    S.kind = b.dataset.dunSub;
    document.querySelectorAll("[data-dun-sub]").forEach((x) => x.classList.toggle("is-active", x === b));
    el("dun-subtitle").textContent = KIND_TEXT[S.kind].sub;
    el("dun-find-desc").textContent = KIND_TEXT[S.kind].find;
    const d = cache[S.kind];
    S.d = d || null; S.rows = d?.rows || []; S.filter = null; S.day = null; S.sel = new Set();
    if (d) sgStd.scanMeta(el("dun-meta"), { rows: d.count, elapsedMs: d.elapsed_ms, note: `${sgStd.scopeNote(d.searched)} · ${d.date_from} → ${d.date_to} · read only` });
    else el("dun-meta").textContent = "Not scanned yet";
    renderAll();
    if (!d) scan("");
  }));

  // RJ 2026-12-28: what sg-dunning-readings.js (termination update script) needs from this page
  window.sgDunning = { kind: () => S.kind, ticked: () => S.sel.size, rows: () => (S.sel.size ? S.rows.filter((r) => S.sel.has(String(r.work_order))) : visible()), OUT_OF_CYCLE };

  setPreset(7);
  renderAll();
})();
