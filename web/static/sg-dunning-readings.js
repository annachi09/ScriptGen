/* =====================================================================
   ScriptGen - Dunning > Termination: update script for the reading type (RJ 2026-12-28)
   RJ: "do an update script in termination, if the reading is out of cycle change it to disconnection."
   Scope = ticked rows, else every row shown by the filters (window.sgDunning.rows()); from those, the readings that are
   Out Of Cycle. POST /api/dunning/reading-type/generate { reading_ids, program, audit_user, clean } re-reads them live and
   returns sql_text + rollback_sql (both saved in History). SQL: app/core/dunning_readings.py.
   ===================================================================== */
(function () {
  const $id = (id) => document.getElementById(id);
  if (!$id("dunr-card") || !window.sgDunning) return;
  const D = window.sgDunning, fmt = (n) => Number(n || 0).toLocaleString();
  const EMPTY = "No script generated yet.";
  const panel = sgStd.scriptPanel({ out: "dunr-output", rollback: "dunr-rollback", copy: "dunr-copy", download: "dunr-download",
    rbCopy: "dunr-rb-copy", rbDownload: "dunr-rb-download", name: () => "dunning_termination_reading_type" });
  let busy = false, builtFor = "";

  function targets() {
    const m = new Map();
    D.rows().forEach((r) => (r.readings || []).forEach((x) => { if (x.reading_type === D.OUT_OF_CYCLE) m.set(String(x.id_reading), x.read_status); }));
    return m;
  }
  const statusText = (counts) => Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${fmt(n)} ${sgLabel("read_status", c)}`).join(" · ");

  function sync() {
    $id("dunr-card").hidden = D.kind() !== "termination";
    if (D.kind() !== "termination") return;
    const t = targets(), counts = {};
    t.forEach((s) => { counts[s] = (counts[s] || 0) + 1; });
    $id("dunr-hint").textContent = t.size
      ? `${fmt(t.size)} Out Of Cycle reading(s) in the ${D.ticked() ? "ticked rows" : "rows shown"}: ${statusText(counts)}`
      : `No Out Of Cycle reading in the ${D.ticked() ? "ticked rows" : "rows shown"}.`;
    $id("dunr-generate").disabled = busy || !t.size;
    // a script built for another selection must not be copied by mistake
    if (builtFor && builtFor !== [...t.keys()].sort().join()) { panel.show(EMPTY, ""); builtFor = ""; }
  }
  document.addEventListener("sg:dunning-rows", sync);

  $id("dunr-generate").addEventListener("click", async () => {
    const ids = [...targets().keys()];
    const program = $id("dunr-program").value.trim();
    if (!ids.length) return;
    if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
    busy = true; sync();
    try {
      const r = await api("/api/dunning/reading-type/generate", { method: "POST",
        body: { reading_ids: ids, program, audit_user: $id("dunr-user").value.trim(), clean: $id("dunr-clean").checked } });
      panel.show(r.sql_text, r.rollback_sql);
      builtFor = ids.sort().join();
      showToast(`Script generated: ${fmt(r.reading_count)} reading(s) Out Of Cycle -> Disconnection.` + (r.skipped ? ` ${fmt(r.skipped)} no longer Out Of Cycle, skipped.` : ""));
    } catch (err) { showToast(err.message, true); }
    finally { busy = false; sync(); }
  });
  sync();
})();
