/* =====================================================================
   ScriptGen - Settings > Updates (RJ 2026-12-04): "in the settings where only admin can do it or specific users i set
   to auto deploy new changes and update".
   - Everyone: installed vs latest version, what's new, update log.
   - Admins + users an admin ticks: Update now / Roll back (server swaps the code and restarts; this page waits for
     the new server - /api/server-info pid changes - and reloads).
   - Admins: who can update, auto-update (off / every N hours / nightly HH:MM).
   API: GET /api/updates/status, POST /api/updates/apply | rollback | settings, GET /api/users.
   Loaded after settings.js (uses api, showToast, escapeHtml from app.js).
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  const panel = document.querySelector('.set-panel[data-set="updates"]');
  if (!panel) return;
  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(String(s ?? "")) : String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])));
  let last = null;

  function state(tone, txt) { const p = el("upd-state"); p.dataset.tone = tone; p.textContent = txt; }

  function paintMode() {
    const m = el("upd-mode").value;
    panel.querySelectorAll("[data-upd-mode]").forEach((n) => { n.hidden = n.dataset.updMode !== m; });
  }

  async function paintUsers(allowed) {
    const box = el("upd-users");
    try {
      const r = await api("/api/users", { quiet: true });
      const users = (r.users || []).filter((u) => u.active !== false);
      box.innerHTML = users.map((u) => {
        const admin = u.role === "admin";
        return `<label title="${admin ? "Admins can always update" : ""}"><input type="checkbox" value="${esc(u.username)}"` +
          `${admin || allowed.includes(u.username) ? " checked" : ""}${admin ? " disabled" : ""}/> ${esc(u.username)}` +
          ` <span class="sg-pill" data-tone="${admin ? "info" : "neutral"}">${esc(u.role)}</span></label>`;
      }).join("") || `<span class="hint-text">No users.</span>`;
    } catch (err) { box.textContent = `⚠ ${err.message}`; }
  }

  function paintLog(rows) {
    const tb = el("upd-log").querySelector("tbody");
    tb.innerHTML = rows.length ? rows.map((r) => `<tr><td>${esc(r.at)}</td><td>${esc(r.user)}</td><td>${esc(r.action)}</td>` +
      `<td>${esc(r.from)}</td><td>${esc(r.to)}</td><td><span class="sg-pill" data-tone="${r.ok ? "ok" : "bad"}">${r.ok ? "OK" : "Failed"}</span> ` +
      `<span class="hint-text">${esc(r.message)}</span></td></tr>`).join("")
      : `<tr><td colspan="6" class="hint-text">No updates done from inside the app yet.</td></tr>`;
  }

  async function load(force) {
    try {
      const s = await api(`/api/updates/status${force ? "?force=true" : ""}`, { quiet: true });
      last = s;
      el("upd-current").textContent = s.current || "-";
      el("upd-latest").textContent = s.latest || "-";
      if (s.error) state("warn", "Can't check");
      else if (s.update_available) state("info", `${s.latest} available`);
      else state("ok", "Up to date");

      const reasons = [];
      if (s.error) reasons.push(`GitHub: ${s.error}`);
      if (!s.self_update_ok) reasons.push(s.self_update_reason);
      if (s.busy) reasons.push(`Busy: ${s.busy} - updates wait until they finish.`);
      el("upd-reason").hidden = !reasons.length;
      el("upd-reason").textContent = reasons.join(" · ");

      el("upd-notes-box").hidden = !(s.update_available && s.notes);
      el("upd-notes-ver").textContent = s.latest || "";
      el("upd-notes").textContent = s.notes || "";

      el("upd-actions").hidden = !s.can_update;
      el("upd-noperm").hidden = s.can_update;
      el("upd-apply-btn").disabled = !(s.self_update_ok && s.update_available);
      el("upd-apply-btn").textContent = s.update_available ? `Update to ${s.latest}` : "Update now";
      const prev = (s.backups || []).find((b) => b.version !== s.current);
      el("upd-rollback-btn").disabled = !(s.self_update_ok && prev);
      el("upd-rollback-btn").textContent = prev ? `Roll back to ${prev.version}` : "Roll back";
      el("upd-rollback-btn").title = prev ? `Kept copy from ${prev.at}` : "No previous version kept yet (one is kept at each update).";

      el("upd-admin").hidden = !s.is_admin;
      if (s.is_admin) {
        el("upd-mode").value = s.auto.mode; el("upd-hours").value = s.auto.hours; el("upd-at").value = s.auto.at;
        paintMode();
        paintUsers(s.allowed_users || []);
      }
      paintLog(s.log || []);
    } catch (err) { state("bad", "Error"); el("upd-reason").hidden = false; el("upd-reason").textContent = `⚠ ${err.message}`; }
  }

  async function waitForRestart(msg) {
    el("upd-result").textContent = msg;
    let oldPid = null;
    try { oldPid = (await (await fetch("/api/server-info")).json()).pid; } catch (_) { /* already down */ }
    const t0 = Date.now();
    const tick = async () => {
      try {
        const r = await fetch("/api/server-info", { cache: "no-store" });
        if (r.ok) {
          const j = await r.json();
          if (j.pid !== oldPid) { el("upd-result").textContent = "✓ Back up - reloading…"; setTimeout(() => location.reload(), 800); return; }
        }
      } catch (_) { /* restarting */ }
      if (Date.now() - t0 > 180000) {
        el("upd-result").textContent = "⚠ ScriptGen did not come back after 3 minutes - check the ScriptGen console window.";
        return;
      }
      el("upd-result").textContent = `${msg} (${Math.round((Date.now() - t0) / 1000)} s)`;
      setTimeout(tick, 2000);
    };
    setTimeout(tick, 2500);
  }

  async function act(btn, path, confirmText) {
    if (!confirm(confirmText)) return;
    btn.disabled = true;
    el("upd-result").textContent = "Working… (downloading and copying files)";
    try {
      const r = await api(path, { method: "POST" });
      showToast(r.message || "Done.");
      if (r.restarting) { waitForRestart("Restarting ScriptGen…"); return; }
      el("upd-result").textContent = r.message || "";
      load(false);
    } catch (err) {
      el("upd-result").textContent = `⚠ ${err.message}`; showToast(err.message, true);
      load(false);
    } finally { btn.disabled = false; }
  }

  el("upd-check-btn").addEventListener("click", () => { state("neutral", "Checking…"); load(true); });
  el("upd-mode").addEventListener("change", paintMode);
  el("upd-apply-btn").addEventListener("click", () => act(el("upd-apply-btn"), "/api/updates/apply",
    `Update ScriptGen ${last?.current || ""} → ${last?.latest || ""}?\n\nThe current version is kept for Roll back. ScriptGen restarts - ` +
    `everyone using this ScriptGen is disconnected for a few seconds and open pages reload.`));
  el("upd-rollback-btn").addEventListener("click", () => act(el("upd-rollback-btn"), "/api/updates/rollback",
    `${el("upd-rollback-btn").textContent}?\n\nScriptGen restarts and open pages reload.`));
  el("upd-save-btn").addEventListener("click", async () => {
    const btn = el("upd-save-btn"); btn.disabled = true;
    try {
      const users = [...el("upd-users").querySelectorAll("input:checked:not(:disabled)")].map((i) => i.value);
      await api("/api/updates/settings", { method: "POST", body: {
        users, mode: el("upd-mode").value, hours: Number(el("upd-hours").value) || 6, at: el("upd-at").value || "02:00" } });
      el("upd-save-result").textContent = "✓ Saved."; showToast("Update settings saved.");
      load(false);
    } catch (err) { el("upd-save-result").textContent = `⚠ ${err.message}`; showToast(err.message, true); }
    finally { btn.disabled = false; }
  });

  document.addEventListener("sg-updates-open", () => load(false));
  if (panel.classList.contains("is-active")) load(false);   // settings.js opened it before this file loaded
})();
