/* =====================================================================
   ScriptGen - expected rows on every generated script (RJ 2026-12-06: "on all the generated script, i want to know
   how many rows are expected to be updated and inserted").
   Watches every <pre class="script-output"> (static or added later). When a script appears, a line above it shows
   the rows it is expected to update / insert / delete, counted LIVE by POST /api/script/impact (read only, the DB as
   it is now, before the script runs). Rollbacks get statement counts only - their rows match after the fix runs.
   ===================================================================== */
(function () {
  const esc = (s) => (typeof escapeHtml === "function" ? escapeHtml(String(s ?? "")) : String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]));
  const fmt = (n) => Number(n || 0).toLocaleString();
  const DML = /\b(UPDATE|INSERT|DELETE|MERGE)\b/i;
  const seen = new WeakMap();      // pre -> last text checked
  const timers = new WeakMap();

  function isRollback(pre) {
    const id = (pre.id || "").toLowerCase();
    if (/rollback|rb-out|-rb$/.test(id)) return true;
    if (/rollback/i.test(pre.dataset.filename || "")) return true;
    const d = pre.closest("details");
    return !!(d && /rollback/i.test(d.querySelector("summary")?.textContent || ""));
  }

  function bar(pre) {
    let b = pre.previousElementSibling;
    if (!b || !b.classList?.contains("sg-impact")) {
      b = document.createElement("div");
      b.className = "sg-impact";
      pre.before(b);
    }
    return b;
  }

  // static count of statements per kind (rollback / no connection)
  function staticCounts(text) {
    const body = text.replace(/--[^\n]*/g, "");
    const n = (re) => (body.match(re) || []).length;
    return { update: n(/^\s*UPDATE\s/gim), insert: n(/^\s*INSERT\s/gim), delete: n(/^\s*DELETE\s/gim) };
  }

  function part(label, icon, t) {
    if (!t || !t.statements) return "";
    return `<span class="sg-impact-k" data-kind="${label}">${icon} <b>${fmt(t.rows)}</b> row${t.rows === 1 ? "" : "s"} ${label}` +
      `<small> · ${fmt(t.statements)} ${label === "inserted" ? "INSERT" : label === "updated" ? "UPDATE" : "DELETE"}</small></span>`;
  }

  function render(b, d) {
    const t = d.totals || {};
    const parts = [part("updated", "✎", t.update), part("inserted", "＋", t.insert), part("deleted", "✕", t.delete)].filter(Boolean);
    const at = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const zero = (d.items || []).filter((it) => it.rows === 0);
    const unchecked = (d.items || []).filter((it) => it.rows === null || it.rows === undefined);
    const tone = zero.length ? "warn" : "ok";
    b.dataset.tone = tone;
    b.innerHTML = `<div class="sg-impact-line"><span class="sg-impact-title">Expected</span>${parts.join("") || "<span>no data change found</span>"}` +
      `<span class="sg-impact-meta">checked live ${esc(at)} · ${(Number(d.elapsed_ms || 0) / 1000).toFixed(1)} s</span>` +
      `<button type="button" class="btn btn-pill-sm sg-impact-re" title="Count again">↻</button></div>` +
      (zero.length ? `<div class="sg-impact-warn">⚠ ${fmt(zero.length)} statement${zero.length === 1 ? "" : "s"} match 0 rows right now - already changed, or it depends on an earlier statement of this script.</div>` : "") +
      (unchecked.length ? `<div class="sg-impact-note">${fmt(unchecked.length)} statement${unchecked.length === 1 ? "" : "s"} not counted (uses a variable / not understood) - counted from the script only.</div>` : "") +
      ((d.items || []).length ? `<details class="sg-impact-det"><summary>Per statement (${fmt(d.items.length)})</summary><table class="data-grid"><thead><tr><th>#</th><th>Kind</th><th>Table</th><th style="text-align:right;">Rows</th><th>Statement</th></tr></thead><tbody>` +
        d.items.slice(0, 500).map((it) => `<tr${it.rows === 0 ? ' class="sg-impact-zero"' : ""}><td>${it.i + 1}</td><td>${esc(String(it.kind).toUpperCase())}</td><td>${esc(it.table)}</td>` +
          `<td style="text-align:right;">${it.rows === null || it.rows === undefined ? `<span class="hint-text" title="${esc(it.note)}">-</span>` : fmt(it.rows)}</td>` +
          `<td><code title="${esc(it.text)}">${esc(String(it.text).replace(/\s+/g, " ").slice(0, 140))}</code>${it.note ? ` <small class="hint-text">${esc(it.note)}</small>` : ""}</td></tr>`).join("") +
        (d.items.length > 500 ? `<tr><td colspan="5" class="hint-text">first 500 shown</td></tr>` : "") + `</tbody></table></details>` : "");
  }

  async function check(pre, force) {
    const text = pre.textContent || "";
    if (!DML.test(text.replace(/--[^\n]*/g, ""))) {      // placeholder / nothing generated
      const b = pre.previousElementSibling;
      if (b?.classList?.contains("sg-impact")) b.remove();
      seen.set(pre, text); return;
    }
    if (!force && seen.get(pre) === text) return;
    seen.set(pre, text);
    const b = bar(pre);
    if (isRollback(pre)) {
      const c = staticCounts(text);
      b.dataset.tone = "neutral";
      b.innerHTML = `<div class="sg-impact-line"><span class="sg-impact-title">Rollback</span>` +
        [["UPDATE", c.update], ["INSERT", c.insert], ["DELETE", c.delete]].filter(([, n]) => n).map(([k, n]) => `<span class="sg-impact-k"><b>${fmt(n)}</b> ${k}</span>`).join("") +
        `<span class="sg-impact-meta">its rows only match after the script has run - not counted live</span></div>`;
      return;
    }
    b.dataset.tone = "neutral";
    b.innerHTML = `<div class="sg-impact-line"><span class="sg-impact-title">Expected</span><span>counting the rows this script touches…</span></div>`;
    try {
      const d = await api("/api/script/impact", { method: "POST", body: { sql: text } });
      if ((pre.textContent || "") !== text) return;        // a newer script replaced it meanwhile
      render(b, d);
    } catch (err) {
      const c = staticCounts(text);
      b.dataset.tone = "warn";
      b.innerHTML = `<div class="sg-impact-line"><span class="sg-impact-title">Expected</span>` +
        `<span>${fmt(c.update)} UPDATE · ${fmt(c.insert)} INSERT · ${fmt(c.delete)} DELETE statements</span>` +
        `<span class="sg-impact-meta">⚠ could not count rows live: ${esc(err.message)}</span>` +
        `<button type="button" class="btn btn-pill-sm sg-impact-re" title="Try again">↻</button></div>`;
    }
  }

  function schedule(pre, force = false) {
    clearTimeout(timers.get(pre));
    timers.set(pre, setTimeout(() => check(pre, force), 200));   // RJ 2026-12-06 "make it fast"
  }

  document.addEventListener("click", (e) => {
    const r = e.target.closest(".sg-impact-re"); if (!r) return;
    const pre = r.closest(".sg-impact")?.nextElementSibling;
    if (pre?.matches("pre.script-output")) schedule(pre, true);
  });

  const watched = new WeakSet();
  function watch(pre) {
    if (watched.has(pre)) return;
    watched.add(pre);
    new MutationObserver(() => schedule(pre)).observe(pre, { childList: true, characterData: true, subtree: true });
    schedule(pre);
  }
  document.querySelectorAll("pre.script-output").forEach(watch);
  new MutationObserver((muts) => {
    muts.forEach((m) => m.addedNodes.forEach((n) => {
      if (n.nodeType !== 1) return;
      if (n.matches?.("pre.script-output")) watch(n);
      n.querySelectorAll?.("pre.script-output").forEach(watch);
    }));
  }).observe(document.body, { childList: true, subtree: true });
  window.sgImpact = { check: (pre) => schedule(pre, true) };
})();
