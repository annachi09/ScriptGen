/* =====================================================================
   ScriptGen - All About OUC (RJ 2026-12-10): "add a new menu 'All About OUC' ... learn it from this AI ... map them in your memory and database".
   A searchable reference of how OUC / EWA works (statuses, anomaly rules, batches, error codes, glossary), read from docs/ouc_knowledge/*.md
   (learned from CencoClaw, Minsait's AI - code-derived, NOT DB-verified until you press "Verify against DB").
   Endpoints (web/ouc_knowledge.py):  GET /api/ouc-knowledge/overview | search   POST /api/ouc-knowledge/verify | notemp-writers
   Loaded after app.js (uses $, api, showToast). No other page depends on it.
   ===================================================================== */
(function () {
  const PAGE = "oucknowledge";
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const st = { overview: null, module: "", section: "", q: "", codes: null, loaded: false };

  // after "Verify against DB": a code that appears in the notes gets the real description from the lookup table
  function decorate(text) {
    const safe = esc(text);
    if (!st.codes) return safe;
    return safe.replace(/[A-Za-z0-9_]+/g, (w) => {
      const hit = st.codes[w] || st.codes[w.toUpperCase()];
      return hit && hit.name ? `${w}<span class="ouckb-db" title="${esc(hit.table)}">${esc(hit.name)}</span>` : w;
    });
  }

  function renderOverview() {
    const o = st.overview, box = el("ouckb-home");
    if (!box || !o) return;
    if (!o.found) {
      box.innerHTML = `<div class="ouckb-empty">No notes found in <code>${esc(o.folder)}</code> on this copy of ScriptGen.</div>`;
      return;
    }
    const trust = (o.trust || []).map((t) => t.startsWith("§") ? `<h4>${esc(t.slice(1))}</h4>` : `<p>${esc(t)}</p>`).join("");
    box.innerHTML = `<div class="ouckb-mods">${o.modules.map((m) => `
      <button type="button" class="ouckb-mod" data-mod="${esc(m.id)}"><span class="ouckb-mod-name">${esc(m.label)}</span>
        <span class="ouckb-mod-n">${m.count} entries · ${m.sections.length} sections</span></button>`).join("")}</div>
      <details class="ouckb-trust"><summary>How far to trust these notes</summary>${trust || "<p>No reliability note found.</p>"}
        <p class="ouckb-src">Source: ${esc(o.source)}</p></details>`;
  }

  function renderChips() {
    const o = st.overview;
    if (!o) return;
    el("ouckb-mod-chips").innerHTML = [`<button type="button" class="ouckb-chip ${st.module ? "" : "is-on"}" data-mod="">All</button>`]
      .concat(o.modules.map((m) => `<button type="button" class="ouckb-chip ${st.module === m.id ? "is-on" : ""}" data-mod="${esc(m.id)}">${esc(m.label)}</button>`)).join("");
    const mod = o.modules.find((m) => m.id === st.module);
    el("ouckb-sec-chips").innerHTML = mod ? [`<button type="button" class="ouckb-chip sm ${st.section ? "" : "is-on"}" data-sec="">All sections</button>`]
      .concat(mod.sections.map((s) => `<button type="button" class="ouckb-chip sm ${st.section === s.name ? "is-on" : ""}" data-sec="${esc(s.name)}">${esc(s.name || "(intro)")} <i>${s.count}</i></button>`)).join("") : "";
  }

  function renderEntries(entries) {
    const out = [];
    let i = 0;
    while (i < entries.length) {
      const e = entries[i];
      const key = (x) => `${x.module}|${x.section}`;
      if (i === 0 || key(entries[i - 1]) !== key(e)) out.push(`<div class="ouckb-sec"><span class="ouckb-badge">${esc(e.module_label)}</span> ${esc(e.section || "")}</div>`);
      if (e.kind === "row") {
        const rows = [e];
        while (i + 1 < entries.length && entries[i + 1].kind === "row" && key(entries[i + 1]) === key(e) && JSON.stringify(entries[i + 1].head) === JSON.stringify(e.head)) rows.push(entries[++i]);
        out.push(`<div class="grid-wrap"><table class="ouckb-table"><thead><tr>${(e.head || []).map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${
          rows.map((r) => `<tr>${(r.cells || []).map((c) => `<td>${decorate(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      } else if (e.kind === "sql") {
        out.push(`<pre class="ouckb-sql">${esc(e.text)}</pre><button type="button" class="btn btn-pill btn-sm ouckb-copy">📋 Copy</button>`);
      } else out.push(`<p class="ouckb-note">${decorate(e.text)}</p>`);
      i++;
    }
    return out.join("");
  }

  async function runSearch() {
    const res = el("ouckb-results"), home = el("ouckb-home");
    const browsing = !st.q && !st.module;
    home.hidden = !browsing;
    res.hidden = browsing;
    renderChips();
    if (browsing) return;
    res.innerHTML = `<p class="ouckb-note">Searching…</p>`;
    try {
      const qs = new URLSearchParams({ q: st.q, module: st.module, section: st.section });
      const d = await api(`/api/ouc-knowledge/search?${qs}`, { quiet: true });
      res.innerHTML = `<p class="ouckb-count">${d.total} match${d.total === 1 ? "" : "es"}${d.total > d.shown ? ` (first ${d.shown} shown - narrow the search)` : ""}</p>` +
        (d.entries.length ? renderEntries(d.entries) : `<div class="ouckb-empty">Nothing found. Try a code (e.g. <code>0012</code>), a term (e.g. <code>ITB</code>) or a batch (e.g. <code>INCMSSGD10</code>).</div>`);
    } catch (err) { res.innerHTML = `<div class="ouckb-empty">${esc(err.message)}</div>`; }
  }

  let timer = null;
  el("ouckb-q")?.addEventListener("input", (e) => { st.q = e.target.value.trim(); st.section = ""; clearTimeout(timer); timer = setTimeout(runSearch, 250); });
  el("ouckb-clear")?.addEventListener("click", () => { st.q = ""; st.module = ""; st.section = ""; el("ouckb-q").value = ""; runSearch(); });
  document.getElementById("page-oucknowledge")?.addEventListener("click", (e) => {
    const mod = e.target.closest("[data-mod]");
    if (mod) { st.module = mod.dataset.mod; st.section = ""; runSearch(); return; }
    const sec = e.target.closest("[data-sec]");
    if (sec) { st.section = sec.dataset.sec; runSearch(); return; }
    const cp = e.target.closest(".ouckb-copy");
    if (cp) { const pre = cp.previousElementSibling; navigator.clipboard?.writeText(pre ? pre.textContent : "").then(() => showToast("Query copied."), () => showToast("Copy failed.", true)); }
  });

  // ---- Verify against DB (read only) ----
  async function verify() {
    const btn = el("ouckb-verify-btn"), out = el("ouckb-verify");
    btn.disabled = true;
    out.hidden = false;
    out.innerHTML = `<p class="ouckb-note">Reading the lookup tables…</p>`;
    try {
      const d = await api("/api/ouc-knowledge/verify", { method: "POST", body: {} });
      st.codes = d.codes;
      const cards = d.tables.map((t) => {
        const head = `<div class="card-header"><h2>${esc(t.label)} <small>${esc(t.schema ? `${t.schema}.${t.table}` : t.table)}</small></h2></div>`;
        if (!t.rows.length) return `<div class="card ouckb-vcard">${head}<p class="ouckb-note ${t.found ? "" : "ouckb-bad"}">${esc(t.note || "no rows")}</p></div>`;
        const miss = new Set(t.missing_in_notes);
        return `<div class="card ouckb-vcard">${head}<p class="ouckb-note">${t.rows.length} codes in the DB · ${t.missing_in_notes.length ? `<b>${t.missing_in_notes.length} not in the notes</b>` : "all are in the notes"}</p>
          <div class="grid-wrap"><table class="ouckb-table"><thead><tr><th>Code</th><th>Description in the DB</th><th>In notes</th></tr></thead><tbody>${
            t.rows.map((r) => `<tr class="${miss.has(r.code) ? "ouckb-missing" : ""}"><td>${esc(r.code)}</td><td>${esc(r.name)}</td><td>${miss.has(r.code) ? "✗" : "✓"}</td></tr>`).join("")}</tbody></table></div></div>`;
      }).join("");
      out.innerHTML = `<p class="ouckb-count">${d.found} of ${d.total} lookup tables read. Codes in the notes now show their real description (green).</p>${cards}`;
      showToast(`Verified: ${d.found} of ${d.total} lookup tables read.`);
      if (!el("ouckb-results").hidden) runSearch();
      if (typeof sgAddQueryButtons === "function") sgAddQueryButtons();
    } catch (err) { out.innerHTML = `<div class="ouckb-empty ouckb-bad">${esc(err.message)}</div>`; }
    finally { btn.disabled = false; }
  }
  el("ouckb-verify-btn")?.addEventListener("click", verify);

  // ---- who writes which NOTEMP status (open question from the notes) ----
  async function writers() {
    const btn = el("ouckb-writers-btn"), out = el("ouckb-writers");
    btn.disabled = true;
    out.hidden = false;
    out.innerHTML = `<p class="ouckb-note">Reading GCCOM_NOTICE_TMP…</p>`;
    try {
      const d = await api("/api/ouc-knowledge/notemp-writers", { method: "POST", body: {} });
      if (!d.rows.length) { out.innerHTML = `<div class="ouckb-empty">${esc(d.note || "No rows.")}</div>`; return; }
      const cols = d.columns || Object.keys(d.rows[0]);
      out.innerHTML = `<div class="card ouckb-vcard"><div class="card-header"><h2>GCCOM_NOTICE_TMP: who sets which status</h2></div>
        ${d.note ? `<p class="ouckb-note">${esc(d.note)}</p>` : ""}<div class="grid-wrap"><table class="ouckb-table"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${
          d.rows.map((r) => `<tr>${cols.map((c) => `<td>${esc(r[c])}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
      if (typeof sgAddQueryButtons === "function") sgAddQueryButtons();
    } catch (err) { out.innerHTML = `<div class="ouckb-empty ouckb-bad">${esc(err.message)}</div>`; }
    finally { btn.disabled = false; }
  }
  el("ouckb-writers-btn")?.addEventListener("click", writers);

  async function onOpen() {
    if (st.loaded) return;
    try {
      st.overview = await api("/api/ouc-knowledge/overview", { quiet: true });
      st.loaded = true;
      renderOverview();
      renderChips();
      runSearch();
    } catch (err) { el("ouckb-home").innerHTML = `<div class="ouckb-empty">${esc(err.message)}</div>`; }
  }
  document.querySelector(`.nav-item[data-page="${PAGE}"]`)?.addEventListener("click", () => setTimeout(onOpen, 0));
  if (document.getElementById("page-oucknowledge")?.classList.contains("is-active")) onOpen();
})();
