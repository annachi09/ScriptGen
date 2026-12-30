/* =====================================================================
   ScriptGen - ops features (RJ 2026-12-10): Diagnostics, Share connection setup, Security, What's new.
   Loaded after app.js (uses api, showToast, escapeHtml). One file per feature area - new code does not go into app.js.
   API: GET /api/diagnostics | POST /api/config/connections/export | import | GET,PUT /api/security |
        POST /api/security/sign-out-all | /api/account/sign-out-everywhere | GET /api/whatsnew, POST /api/whatsnew/seen
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const say = (id, text, bad) => { const n = el(id); if (n) { n.textContent = text; n.style.color = bad ? "var(--danger, #dc2626)" : ""; } };
  const busy = async (btn, fn) => {
    if (!btn) return;
    btn.disabled = true;
    try { await fn(); } finally { btn.disabled = false; }
  };
  function saveText(filename, text) {
    const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ---------------- My account: sign out my other sessions ----------------
  el("signout-others-btn")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    try { await api("/api/account/sign-out-everywhere", { method: "POST", body: {} }); say("signout-others-result", "Done - every other session of yours was ended."); }
    catch (err) { say("signout-others-result", err.message, true); }
  }));

  // ---------------- Diagnostics ----------------
  let diag = null;
  el("diag-run-btn")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    say("diag-result", "Collecting (includes a live connection check)...");
    try {
      diag = await api("/api/diagnostics");
      const box = el("diag-text"); box.value = diag.text; box.hidden = false;
      el("diag-download-btn").hidden = false; el("diag-copy-btn").hidden = false;
      say("diag-result", `Ready - ${diag.filename}`);
    } catch (err) { say("diag-result", err.message, true); }
  }));
  el("diag-download-btn")?.addEventListener("click", () => diag && saveText(diag.filename, diag.text));
  el("diag-copy-btn")?.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(diag.text); showToast("Diagnostics copied."); }
    catch (_) { el("diag-text").select(); showToast("Select and copy manually.", true); }
  });

  // ---------------- Share connection setup ----------------
  el("share-exp-btn")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    const pass = el("share-exp-pass").value;
    if (pass.length < 8) { say("share-exp-result", "The passphrase must be at least 8 characters.", true); return; }
    try {
      const r = await api("/api/config/connections/export", { method: "POST", body: {
        passphrase: pass, include_ssh: el("share-exp-ssh").checked, include_ai: el("share-exp-ai").checked,
        include_github: !!el("share-exp-github")?.checked } });
      saveText(r.filename, r.text);
      el("share-exp-pass").value = "";
      say("share-exp-result", `Saved ${r.filename} (${r.summary.connections} connection(s)${r.summary.ssh ? ", SSH tunnel" : ""}${r.summary.ai ? ", AI key" : ""}${r.summary.github ? ", GitHub token" : ""}). Send the passphrase separately.`);
    } catch (err) { say("share-exp-result", err.message, true); }
  }));

  let importText = "";
  async function readFile(input) {
    const f = input.files && input.files[0];
    if (!f) throw new Error("Choose the setup file first.");
    if (f.size > 400000) throw new Error("That file is too big to be a setup file.");
    return await f.text();
  }
  el("share-imp-check")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    el("share-imp-preview").hidden = true;
    try {
      importText = await readFile(el("share-imp-file"));
      const r = await api("/api/config/connections/import", { method: "POST", body: { text: importText, passphrase: el("share-imp-pass").value, apply: false } });
      const p = r.preview;
      el("share-imp-list").innerHTML =
        `<div class="hint-text">From <b>${esc(p.exported_by || "?")}</b>, ${esc((p.exported_utc || "").replace("T", " ").slice(0, 16))} UTC</div>` +
        p.connections.map((c) => `<div class="ops-item"><b>${esc(c.name)}</b> - ${esc(c.server)}:${c.port}${c.database ? " / " + esc(c.database) : ""} as ${esc(c.username)} ${c.has_password ? "(password included)" : "(no password)"}</div>`).join("") +
        (p.ssh ? `<div class="ops-item">SSH tunnel via <b>${esc(p.ssh.host)}</b> as ${esc(p.ssh.user)} (${esc(p.ssh.auth)}), local port ${p.ssh.local_port}</div>` : "");
      el("share-imp-ssh").parentElement.hidden = !p.ssh;
      el("share-imp-ai-wrap").hidden = !p.ai;
      if (el("share-imp-github-wrap")) { el("share-imp-github-wrap").hidden = !p.github; el("share-imp-github").checked = !!p.github; }
      el("share-imp-preview").hidden = false;
      say("share-imp-result", "File opened. Check the list, then import.");
    } catch (err) { say("share-imp-result", err.message, true); }
  }));
  el("share-imp-apply")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    if (!confirm("Import these connections into this copy? Connections with the same name are overwritten.")) return;
    try {
      const r = await api("/api/config/connections/import", { method: "POST", body: {
        text: importText, passphrase: el("share-imp-pass").value, apply: true,
        include_ssh: el("share-imp-ssh").checked, include_ai: el("share-imp-ai").checked, make_active: el("share-imp-active").checked,
        include_github: !!el("share-imp-github")?.checked } });
      const x = r.result;
      el("share-imp-preview").hidden = true; el("share-imp-pass").value = ""; el("share-imp-file").value = ""; importText = "";
      say("share-imp-result", `Imported: ${x.added} added, ${x.updated} updated${x.ssh ? ", SSH tunnel set" : ""}${x.ai ? ", AI key set" : ""}${x.github ? ", GitHub token set" : ""}${x.github_error ? ` (GitHub token not saved: ${x.github_error})` : ""}. Open Settings > Database and press Test connection.`);
      showToast("Connection setup imported.");
    } catch (err) { say("share-imp-result", err.message, true); }
  }));

  // ---------------- Security ----------------
  async function loadSecurity() {
    try {
      const r = await api("/api/security", { quiet: true });
      el("sec-idle").value = r.idle_minutes;
      const lan = el("sec-lan");
      lan.hidden = !r.lan_exposed;
      lan.textContent = r.lan_exposed ? "ScriptGen is open to your network: anyone who can reach this PC sees the login page. To allow this PC only, set SCRIPTGEN_BIND_HOST=127.0.0.1 before starting." : "";
    } catch (_) { /* admin only */ }
  }
  el("sec-save")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    try { const r = await api("/api/security", { method: "PUT", body: { idle_minutes: parseInt(el("sec-idle").value, 10) || 0 } }); el("sec-idle").value = r.idle_minutes; say("sec-result", "Saved."); }
    catch (err) { say("sec-result", err.message, true); }
  }));
  el("sec-signout-all")?.addEventListener("click", (e) => busy(e.currentTarget, async () => {
    if (!confirm("Sign out everyone else? Their open pages stop working until they log in again.")) return;
    try { await api("/api/security/sign-out-all", { method: "POST", body: {} }); say("sec-signout-result", "Done - all other sessions were ended."); }
    catch (err) { say("sec-signout-result", err.message, true); }
  }));
  document.addEventListener("click", (e) => { if (e.target.closest('.set-nav-btn[data-set="security"]')) loadSecurity(); });

  // ---------------- What's new (after an update) ----------------
  // GitHub release notes are markdown: headings, bullets, **bold**, `code`. Rendered safely (escaped first).
  function md(text) {
    const lines = esc(text).split(/\r?\n/);
    let html = "", list = false;
    const inline = (t) => t.replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
    for (const raw of lines) {
      const line = raw.trim();
      const li = line.match(/^[-*]\s+(.*)/);
      if (li) { if (!list) { html += "<ul>"; list = true; } html += `<li>${inline(li[1])}</li>`; continue; }
      if (list) { html += "</ul>"; list = false; }
      const h = line.match(/^#{1,6}\s+(.*)/);
      if (h) html += `<h4>${inline(h[1])}</h4>`;
      else if (line) html += `<p>${inline(line)}</p>`;
    }
    return html + (list ? "</ul>" : "");
  }
  async function closeWhatsNew() {
    el("whatsnew-modal").hidden = true;
    try { await api("/api/whatsnew/seen", { method: "POST", body: {}, quiet: true }); } catch (_) { /* shown again next time */ }
  }
  el("wn-close")?.addEventListener("click", closeWhatsNew);
  el("whatsnew-modal")?.addEventListener("click", (e) => { if (e.target.id === "whatsnew-modal") closeWhatsNew(); });
  let wnChecked = null;
  window.sgOpsOnLogin = async function () {
    const who = typeof state !== "undefined" ? state.username : "";
    if (wnChecked === who) return;            // once per sign-in
    wnChecked = who;
    try {
      const r = await api("/api/whatsnew", { quiet: true });
      if (!r.show) return;
      el("wn-ver").textContent = "v" + r.version;
      el("wn-from").textContent = r.previous ? `Updated from v${r.previous}.` : "";
      el("wn-notes").innerHTML = md(r.notes);
      el("wn-link").href = r.url || "#";
      el("whatsnew-modal").hidden = false;
    } catch (_) { /* offline: no popup */ }
  };
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !el("whatsnew-modal").hidden) closeWhatsNew(); });
})();
