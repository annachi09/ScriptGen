/* =====================================================================
   ScriptGen - Settings > Updates > GitHub access (RJ 2026-12-28: "i will make scriptgen private, add a config for github
   token we will add it on the app, so it will still allow download").
   Admins only. Save = tested with GitHub first; the token is never sent back to the page (only its last 4 characters).
   API: GET / POST / DELETE /api/updates/github, POST /api/updates/github/test (web/github_access.py).
   Also ticks for the Share setup file: "Include the GitHub token" (sg-ops.js reads #share-exp-github / #share-imp-github).
   ===================================================================== */
(function () {
  const el = (id) => document.getElementById(id);
  const box = el("gha-box");
  if (!box) return;
  const say = (msg, bad) => { const r = el("gha-result"); r.textContent = msg || ""; r.style.color = bad ? "var(--danger, #dc2626)" : ""; };
  function paint(s) {
    const p = el("gha-state");
    p.dataset.tone = s.saved ? "ok" : "neutral";
    p.textContent = s.saved ? `Saved, ends in ${s.last4}${s.expires ? ` · expires ${s.expires}` : ""}` : "No token saved";
    el("gha-test").disabled = el("gha-remove").disabled = !s.saved;
    const w = el("gha-warn"); w.hidden = !s.warning; w.textContent = s.warning ? `⚠ ${s.warning}` : "";
  }
  async function load() {
    try { paint(await api("/api/updates/github", { quiet: true })); box.hidden = false; }
    catch (err) {
      if (/admin/i.test(err.message)) { box.hidden = true; return; }
      box.hidden = false; say(/not found|method not allowed/i.test(err.message) ? "New setting - restart ScriptGen once to load it." : err.message, true);
    }
  }
  async function run(btn, busy, fn) {
    btn.disabled = true; say(busy);
    try { const s = await fn(); paint(s); say(s.message ? `✓ ${s.message}` : ""); el("upd-check-btn")?.click(); }
    catch (err) { say(`⚠ ${err.message}`, true); }
    finally { btn.disabled = btn !== el("gha-save") && el("gha-state").dataset.tone !== "ok"; }
  }
  el("gha-save").addEventListener("click", () => {
    const v = el("gha-value").value.trim();
    if (!v) { say("Paste the token first.", true); return; }
    run(el("gha-save"), "Checking with GitHub…", async () => {
      const s = await api("/api/updates/github", { method: "POST", body: { value: v } });
      el("gha-value").value = ""; return s;
    });
  });
  el("gha-test").addEventListener("click", () => run(el("gha-test"), "Checking with GitHub…", () => api("/api/updates/github/test", { method: "POST" })));
  el("gha-remove").addEventListener("click", () => {
    if (!confirm("Remove the GitHub token from this copy?\n\nWhile the repository is private, this copy can't check for or download updates without it.")) return;
    run(el("gha-remove"), "Removing…", () => api("/api/updates/github", { method: "DELETE" }));
  });
  document.addEventListener("sg-updates-open", load);
  if (document.querySelector('.set-panel[data-set="updates"]')?.classList.contains("is-active")) load();
})();
