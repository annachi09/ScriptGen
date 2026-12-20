/* ScriptGen - Settings > Reports (RJ 2026-12-20): e-mail a dashboard's Excel to chosen people, now or daily.
   API: GET/PUT /api/reports, DELETE /api/reports/{id}, POST /api/reports/{id}/send[?test=true].
   Also puts an "E-mail this dashboard" link at the top of each dashboard page that has a report source.
   Loaded after app.js (uses api, showToast). */
(function () {
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const say = (text, bad) => { const n = el("rep-result"); if (n) { n.textContent = text; n.style.color = bad ? "var(--danger, #dc2626)" : ""; } };
  const isAdmin = () => !document.getElementById("admin-settings-section")?.hidden;
  let sources = [], reports = [], editingId = "";

  function fillForm(r) {
    editingId = r?.id || "";
    el("rep-source").value = r?.source || el("rep-source").options[0]?.value || "";
    el("rep-name").value = r?.name || "";
    el("rep-recipients").value = (r?.recipients || []).join("; ");
    el("rep-time").value = r?.daily_time || "";
    el("rep-enabled").checked = r ? !!r.enabled : true;
    el("rep-save").textContent = editingId ? "Save changes" : "Save report";
  }

  function paint() {
    el("rep-source").innerHTML = sources.map((s) => `<option value="${esc(s.key)}">${esc(s.label)}</option>`).join("");
    const label = (k) => sources.find((s) => s.key === k)?.label || k;
    el("rep-table").querySelector("tbody").innerHTML = reports.map((r) => {
      const last = r.last_run_at ? `${esc(String(r.last_run_at).replace("T", " "))} - ${esc(r.last_status || "")}${r.last_rows != null ? ` (${Number(r.last_rows).toLocaleString()} rows)` : ""}` : "never";
      const bad = String(r.last_status || "").startsWith("error");
      return `<tr data-id="${esc(r.id)}"><td><b>${esc(r.name)}</b></td><td>${esc(label(r.source))}</td><td>${esc((r.recipients || []).join(", "))}</td>
        <td>${r.daily_time ? `${esc(r.daily_time)}${r.enabled ? "" : " (paused)"}` : "manual"}</td>
        <td style="${bad ? "color:var(--danger,#dc2626)" : ""}">${last}</td>
        <td style="white-space:nowrap"><button type="button" class="btn btn-pill-sm" data-act="send">Send now</button>
          <button type="button" class="btn btn-pill-sm" data-act="test" title="Build the Excel without sending anything">Test</button>
          <button type="button" class="btn btn-pill-sm" data-act="edit">Edit</button>
          <button type="button" class="btn btn-pill-sm" data-act="del">Delete</button></td></tr>`;
    }).join("") || `<tr><td colspan="6" class="hint-text">No reports yet - choose a dashboard above and save one.</td></tr>`;
  }

  async function load() {
    try {
      const r = await api("/api/reports", { quiet: true });
      sources = r.sources || []; reports = r.reports || [];
      el("rep-mail-warn").hidden = !!r.email_configured;
      paint();
      if (!editingId) fillForm(null);
      say("");
    } catch (err) { say(err.message, true); }
  }

  el("rep-new")?.addEventListener("click", () => fillForm(null));
  el("rep-save")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget; btn.disabled = true;
    try {
      await api("/api/reports", { method: "PUT", body: { id: editingId, name: el("rep-name").value, source: el("rep-source").value,
        recipients: el("rep-recipients").value, daily_time: el("rep-time").value, enabled: el("rep-enabled").checked } });
      say("Saved."); editingId = ""; await load(); fillForm(null);
    } catch (err) { say(err.message, true); }
    finally { btn.disabled = false; }
  });

  el("rep-table")?.addEventListener("click", async (e) => {
    const b = e.target.closest("button[data-act]"); if (!b) return;
    const id = b.closest("tr").dataset.id; const r = reports.find((x) => x.id === id); if (!r) return;
    const act = b.dataset.act;
    if (act === "edit") { fillForm(r); el("rep-name").focus(); return; }
    if (act === "del") {
      if (!window.confirm(`Delete the report "${r.name}"?`)) return;
      try { await api(`/api/reports/${id}`, { method: "DELETE" }); say("Deleted."); if (editingId === id) fillForm(null); await load(); } catch (err) { say(err.message, true); }
      return;
    }
    b.disabled = true;
    say(act === "test" ? "Building the Excel (this runs the dashboard's query - it can take a minute)…" : "Building and sending (this runs the dashboard's query - it can take a minute)…");
    try {
      const res = await api(`/api/reports/${id}/send${act === "test" ? "?test=true" : ""}`, { method: "POST", body: {} });
      say(`${res.detail} ${Number(res.rows).toLocaleString()} rows, ${res.size_mb} MB.`);
    } catch (err) { say(err.message, true); }
    finally { b.disabled = false; await load(); }
  });

  document.addEventListener("click", (e) => { if (e.target.closest('.set-nav-btn[data-set="reports"]')) load(); });

  // ---- link on the dashboard pages: opens Settings > Reports with that dashboard preselected ----
  async function addLinks() {
    if (!isAdmin()) return;
    let srcs = [];
    try { srcs = (await api("/api/reports", { quiet: true })).sources || []; } catch (_) { return; }
    const byPage = {};
    srcs.forEach((s) => { (byPage[s.page] = byPage[s.page] || []).push(s); });
    Object.entries(byPage).forEach(([page, list]) => {
      const sec = document.getElementById(`page-${page}`);
      if (!sec || sec.querySelector(".sg-rep-link")) return;
      const bar = document.createElement("div");
      bar.className = "sg-rep-link";
      bar.style.cssText = "margin:0 0 8px;font-size:.85rem;";
      bar.innerHTML = `✉ <a href="#">E-mail this dashboard as Excel…</a>`;
      bar.querySelector("a").addEventListener("click", async (ev) => {
        ev.preventDefault();
        document.querySelector('.nav-item[data-page="settings"]')?.click();
        document.querySelector('.set-nav-btn[data-set="reports"]')?.click();
        await load();
        fillForm(null);
        el("rep-source").value = list[0].key;
        el("rep-name").focus();
      });
      sec.insertBefore(bar, sec.firstChild);
    });
  }
  window.sgReportsOnLogin = addLinks;
  const mo = document.getElementById("admin-settings-section");
  if (mo) new MutationObserver(() => { if (isAdmin()) addLinks(); }).observe(mo, { attributes: true, attributeFilter: ["hidden"] });
  if (isAdmin()) addLinks();
})();
