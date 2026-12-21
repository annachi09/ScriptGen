/* =====================================================================
   ScriptGen - shared table tools (RJ 2026-12-20)
   RJ: "review all menu, each one with a report, should have an update script section and export excel, csv section.
   also the ones with sub filter, should show how many is filtered like 50/2000 selected/filtered"
   -> chose "Keep existing, add where missing".

   Every results table (table.data-grid inside a page) gets one small bar above it:
     "50 / 2,000  selected / filtered  · 50,590 total"   ⬇ CSV (only when the page has none)   ⬇ Excel (when none)
   - Excel: when the card already has its own CSV button, that button is run and its file is captured (so Excel =
     exactly the page's CSV: all filtered / ticked rows, all columns, even past the rows drawn on screen) and sent to
     POST /api/export/xlsx (web/table_export.py). Otherwise the rows on screen are used.
   - Counts: selected = "(n ticked)" on the page's export button, else ticked boxes on screen; filtered / total =
     the page's own "n of m ..." line, else the rows on screen.
   New menus get it automatically - keep result tables as table.data-grid inside the page.
   Opt out: data-sg-tt="off" on the table or a parent.
   ===================================================================== */
(function () {
  const SKIP_PAGES = new Set(["page-settings", "page-documentation", "page-oucatlas", "page-oucknowledge", "page-overview"]);
  const fmt = (n) => Number(n || 0).toLocaleString();
  const num = (s) => Number(String(s).replace(/,/g, ""));
  const tools = new WeakMap();   // table -> bar element
  let seq = 0;

  const css = document.createElement("style");
  css.textContent = `.sg-tt-bar{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin:6px 0;font-size:12.5px}
  .sg-tt-count{color:var(--text-muted,#8a8f98)} .sg-tt-count b{color:var(--text-primary,#222);font-variant-numeric:tabular-nums}
  .sg-tt-bar .sg-tt-btns{margin-left:auto;display:flex;gap:6px}`;
  document.head.appendChild(css);

  function container(table) {
    return table.closest(".card") || table.closest(".da-subpage") || table.closest("section.page");
  }
  function ownButtons(table) {
    const box = container(table);
    const btns = box ? [...box.querySelectorAll("button")].filter((b) => !b.closest(".sg-tt-bar")) : [];
    const label = (b) => `${b.id} ${b.textContent}`;
    return {
      csv: btns.find((b) => /csv|export/i.test(label(b)) && !/xlsx|excel|all\b/i.test(label(b)) && !/sel-btn/.test(b.id)) || null,
      xlsx: btns.find((b) => /xlsx|excel/i.test(label(b))) || null,
    };
  }

  // ---------- reading the table on screen ----------
  function isCheckCol(th) { return !!th.querySelector('input[type="checkbox"]') || !th.textContent.trim(); }
  function domData(table) {
    const ths = [...(table.tHead?.rows[table.tHead.rows.length - 1]?.cells || [])];
    const keep = ths.map((th, i) => !(i === 0 && isCheckCol(th)));
    const columns = ths.filter((_, i) => keep[i]).map((th) => th.textContent.trim().replace(/\s+/g, " "));
    const all = dataRows(table);
    const ticked = all.filter((tr) => tr.cells[0]?.querySelector('input[type="checkbox"]:checked'));
    const use = ticked.length ? ticked : all;
    const rows = use.map((tr) => [...tr.cells].filter((_, i) => keep[i]).map((td) => td.innerText.trim().replace(/\s*\n+\s*/g, " | ")));
    return { columns, rows };
  }
  function dataRows(table) {
    return [...(table.tBodies[0]?.rows || [])].filter((tr) => !(tr.cells.length === 1 && tr.cells[0].colSpan > 1) && tr.style.display !== "none" && !tr.hidden);
  }

  // ---------- capturing the page's own CSV ----------
  function parseCsv(text) {
    const out = []; let row = [], f = "", q = false;
    text = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
      if (c === '"') q = true;
      else if (c === ",") { row.push(f); f = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(f); out.push(row); row = []; f = ""; }
      else f += c;
    }
    if (f !== "" || row.length) { row.push(f); out.push(row); }
    return out.filter((r) => r.length > 1 || r[0] !== "");
  }
  async function captureCsv(btn) {
    if (!btn || btn.disabled) return null;
    let blob = null;
    const origURL = URL.createObjectURL, origClick = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = function (b) { if (b instanceof Blob && !blob) blob = b; return origURL.call(URL, b); };
    HTMLAnchorElement.prototype.click = function () { if (String(this.href).startsWith("blob:")) return; return origClick.call(this); };
    try {
      btn.click();
      for (let i = 0; i < 60 && !blob; i++) await new Promise((r) => setTimeout(r, 50));
    } finally { URL.createObjectURL = origURL; HTMLAnchorElement.prototype.click = origClick; }
    if (!blob) return null;
    const rows = parseCsv(await blob.text());
    return rows.length ? { columns: rows[0], rows: rows.slice(1) } : null;
  }

  // ---------- naming ----------
  function title(table) {
    const page = table.closest("section.page");
    const h1 = page?.querySelector(".page-header h1")?.textContent.trim() || "export";
    const sub = table.closest(".da-subpage")?.dataset;
    const tab = page?.querySelector(".da-subnav-btn.is-active")?.textContent.trim();
    const cardH = container(table)?.querySelector(".card-header h2, .card-header h3")?.textContent.trim();
    const parts = [h1, sub && tab ? tab : "", cardH && cardH !== h1 ? cardH : ""].filter(Boolean);
    return `${parts.join(" - ").slice(0, 80)} ${new Date().toISOString().slice(0, 10)}`;
  }
  function download(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = name;
    HTMLAnchorElement.prototype.click.call(a);
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
  }

  async function exportExcel(table, btn) {
    const old = btn.textContent; btn.disabled = true; btn.textContent = "⏳ Excel…";
    try {
      const own = ownButtons(table);
      const data = (own.csv && (await captureCsv(own.csv))) || domData(table);
      if (!data.rows.length) throw new Error("No rows to export.");
      const t = title(table);
      const resp = await fetch("/api/export/xlsx", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: t, columns: data.columns, rows: data.rows }) });
      if (!resp.ok) { const b = await resp.json().catch(() => ({})); throw new Error(b.detail || `Export failed (HTTP ${resp.status})`); }
      download(await resp.blob(), `${t.replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/ +/g, "_")}.xlsx`);
      window.showToast?.(`Excel ready - ${fmt(data.rows.length)} row(s)`);
    } catch (err) { window.showToast?.(err.message, true); }
    finally { btn.disabled = false; btn.textContent = old; }
  }
  function exportCsv(table) {
    const { columns, rows } = domData(table);
    if (!rows.length) { window.showToast?.("No rows to export.", true); return; }
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = "\uFEFF" + [columns.map(q).join(","), ...rows.map((r) => r.map(q).join(","))].join("\r\n");
    download(new Blob([csv], { type: "text/csv" }), `${title(table).replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/ +/g, "_")}.csv`);
  }

  // ---------- counts ----------
  function counts(table) {
    const box = container(table);
    const own = ownButtons(table);
    let sel = null;
    const m = own.csv && /\(([\d,]+)\s+(ticked|selected)/i.exec(own.csv.textContent);
    if (m) sel = num(m[1]);
    const shown = dataRows(table);
    if (sel == null) sel = shown.filter((tr) => tr.cells[0]?.querySelector('input[type="checkbox"]:checked')).length;
    let filtered = shown.length, total = null;
    // the page's own "n of m" line: its *-shown / *-filtered-count element first, then any short text
    const lines = box ? [...box.querySelectorAll('[id$="-shown"], [id$="-filtered-count"]'),
      ...box.querySelectorAll('[id$="-count"], .hint-text, small, span')] : [];
    for (const e of lines) {
      if (e.closest(".sg-tt-bar") || e.children.length > 3) continue;
      const mm = /([\d,]+)\s+of\s+([\d,]+)/.exec(e.textContent);
      if (mm) { filtered = num(mm[1]); total = num(mm[2]); break; }
    }
    const hasBoxes = !!table.querySelector('tbody input[type="checkbox"], thead input[type="checkbox"]');
    return { sel, filtered, total, hasBoxes };
  }

  function attach(table) {
    const own = ownButtons(table);
    const tid = `t${++seq}`;
    const bar = document.createElement("div");
    bar.className = "sg-tt-bar";
    bar.innerHTML = `<span class="sg-tt-count"></span><span class="sg-tt-btns">
      ${own.csv ? "" : `<button type="button" class="btn btn-pill-sm" data-tt="csv" data-tt-for="${tid}" title="Download the rows on screen (ticked ones if any) as CSV">⬇ CSV</button>`}
      ${own.xlsx ? "" : `<button type="button" class="btn btn-pill-sm" data-tt="xlsx" data-tt-for="${tid}" title="Download as Excel - same rows as the CSV export">⬇ Excel</button>`}</span>`;
    const anchor = table.closest(".grid-wrap") || table;
    anchor.parentNode.insertBefore(bar, anchor);
    (bar.closest(".card") || bar.parentNode).addEventListener("click", (e) => {
      const b = e.target.closest("[data-tt]");
      if (!b || b.dataset.ttFor !== tid) return;
      if (b.dataset.tt === "csv") exportCsv(table); else exportExcel(table, b);
    });
    // RJ 2026-12-21 button standard: when the page has its own CSV button, our Excel goes right next to it
    const x = bar.querySelector('[data-tt="xlsx"]');
    if (x && own.csv && own.csv.parentNode) own.csv.after(x);
    tools.set(table, bar);
  }
  function update(table) {
    const bar = tools.get(table); if (!bar) return;
    const c = counts(table);
    const total = c.total != null && c.total !== c.filtered ? ` · ${fmt(c.total)} total` : "";
    bar.querySelector(".sg-tt-count").innerHTML = c.hasBoxes
      ? `<b>${fmt(c.sel)}</b> / <b>${fmt(c.filtered)}</b> selected / filtered${total}`
      : `<b>${fmt(c.filtered)}</b> filtered${total}`;
  }

  function scan() {
    document.querySelectorAll("section.page table.data-grid").forEach((t) => {
      if (!t.offsetParent) return;                                    // only the page / tab on screen
      const page = t.closest("section.page");
      if (SKIP_PAGES.has(page?.id) || t.closest('[data-sg-tt="off"], .modal, dialog')) return;
      if ((t.tHead?.rows[0]?.cells.length || 0) < 2) return;
      if (!tools.has(t)) attach(t);
      update(t);
    });
  }
  setInterval(scan, 1000);
  document.addEventListener("change", (e) => { if (e.target.matches?.('input[type="checkbox"]')) setTimeout(scan, 30); });
  window.sgTableTools = { scan, parseCsv };
})();
