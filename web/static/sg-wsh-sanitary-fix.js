/* =====================================================================
   ScriptGen - Wrong Stuck in Hierarchy ITB > "Sanitary Stuck, Water Billed/Pending": script generator (RJ 2026-12-21)
   RJ: "Wrong Stuck in Hierarchy ITB, make same script generator in Sanitary from water changing the status of itb from
   0009 to 0001" -> same card as Billed Primary: ticked rows' SANITARY items to bill STTOBILL09 -> STTOBILL01.
   POST /api/wrong-stuck-hierarchy/sanitary/generate { item_ids, program, audit_user, clean } (editor) re-runs the tab's
   detection and only keeps ticked items that are still stuck; returns sql_text + rollback_sql (both saved in History).
   SQL: app/core/wrong_stuck_hierarchy.py build_sanitary_correction_script / build_sanitary_rollback_script.
   Selection state (wshsSelected) + the checkbox column live in app.js wshsRenderTable; this file does the rest.
   ===================================================================== */
(function () {
  const $id = (id) => document.getElementById(id);
  const table = $id("wshs-table");
  if (!table || typeof wshsSelected === "undefined") return;

  function sync() {
    const n = wshsSelected.size;
    $id("wshs-selection-hint").textContent = n ? `${n.toLocaleString()} sanitary item(s) selected for the script.` : "No rows selected.";
    $id("wshs-generate-btn").disabled = n === 0;
  }
  window.wshsSelectionChanged = sync;

  table.addEventListener("change", (e) => {
    const cb = e.target;
    if (cb.classList?.contains("wshs-row-check")) {
      if (cb.checked) wshsSelected.add(cb.dataset.id); else wshsSelected.delete(cb.dataset.id);
      const all = $id("wshs-check-all");
      const boxes = [...table.querySelectorAll(".wshs-row-check")];
      if (all) all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
      sync();
    } else if (cb.id === "wshs-check-all") {
      table.querySelectorAll(".wshs-row-check").forEach((b) => {
        b.checked = cb.checked;
        if (cb.checked) wshsSelected.add(b.dataset.id); else wshsSelected.delete(b.dataset.id);
      });
      sync();
    }
  });

  $id("wshs-generate-btn").addEventListener("click", async () => {
    if (!wshsSelected.size) return;
    const program = $id("wshs-program").value.trim();
    if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
    const btn = $id("wshs-generate-btn");
    btn.disabled = true;
    try {
      const r = await api("/api/wrong-stuck-hierarchy/sanitary/generate", {
        method: "POST",
        body: { item_ids: [...wshsSelected], program, audit_user: $id("wshs-audit-user").value.trim(), clean: $id("wshs-clean-toggle").checked },
      });
      $id("wshs-output").textContent = r.sql_text;
      $id("wshs-rollback").textContent = r.rollback_sql || "";
      $id("wshs-rollback-wrap").hidden = !r.rollback_sql;
      let msg = `Script generated: ${r.item_count} sanitary item(s) to bill STTOBILL09 -> STTOBILL01.`;
      if (r.not_found) msg += ` ${r.not_found} selected item(s) are no longer stuck and were skipped.`;
      showToast(msg);
    } catch (err) {
      showToast(err.message, true);
    } finally {
      btn.disabled = wshsSelected.size === 0;
    }
  });

  $id("wshs-copy-btn").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($id("wshs-output").textContent); showToast("Script copied to clipboard."); }
    catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
  });
  $id("wshs-download-btn").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([$id("wshs-output").textContent], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = "wrong_stuck_sanitary_itb_update.sql";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  });
  sync();
})();
