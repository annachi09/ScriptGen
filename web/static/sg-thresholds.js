/* ScriptGen - Settings > Digest thresholds (RJ 2026-12-10). API: GET/PUT /api/alerts/thresholds. Loaded after app.js. */
(function () {
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const say = (text, bad) => { const n = el("thr-result"); if (n) { n.textContent = text; n.style.color = bad ? "var(--danger, #dc2626)" : ""; } };

  async function load() {
    try {
      const { cases } = await api("/api/alerts/thresholds", { quiet: true });
      const tb = document.querySelector("#thr-table tbody");
      tb.innerHTML = cases.map((c) => `<tr data-key="${esc(c.key)}"><td>${esc(c.label)}</td>
        <td><input class="text-input thr-at" type="number" min="1" style="width:110px" value="${c.at_least ?? ""}" /></td>
        <td><input class="text-input thr-rise" type="number" min="1" style="width:110px" value="${c.rise_by ?? ""}" /></td></tr>`).join("");
      say("");
    } catch (err) { say(err.message, true); }
  }

  el("thr-save")?.addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    const rules = {};
    document.querySelectorAll("#thr-table tbody tr").forEach((tr) => {
      const at = tr.querySelector(".thr-at").value.trim();
      const rise = tr.querySelector(".thr-rise").value.trim();
      if (at || rise) rules[tr.dataset.key] = { at_least: at || null, rise_by: rise || null };
    });
    btn.disabled = true;
    try { const r = await api("/api/alerts/thresholds", { method: "PUT", body: { rules } }); say(`Saved ${r.saved} rule(s).`); }
    catch (err) { say(err.message, true); }
    finally { btn.disabled = false; }
  });

  document.addEventListener("click", (e) => { if (e.target.closest('.set-nav-btn[data-set="thresholds"]')) load(); });
})();
