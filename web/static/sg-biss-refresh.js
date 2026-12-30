/* ScriptGen - Bill Issuance Validator: Refresh re-scans ALL cases (RJ 2026-12-10).
 *
 * RJ: "bill issuance validator is not automatically refreshing the KPI cards when you press refresh, refresh should
 * refresh all cases". Before this, the page's ⟳ Refresh (app.js HX_REFRESH.billissuance) only clicked the ACTIVE case
 * tab's Scan button, so the other tabs kept the rows / KPI cards of their last scan.
 *
 * Now Refresh runs every case's own Scan button, ONE AFTER ANOTHER (not in parallel: Case 4 re-runs Cases 1-3 inside
 * its own query, so five at once would put the heaviest load on the tunnel / DB). The tab you are looking at goes
 * first, so it updates first. Each case keeps its own scan inputs (Case 2 lookback, Case 3 year / period / active
 * filter), and app.js's hxRefreshPage still snapshots and restores every filter on the page around the whole run.
 * Each refreshed tab is marked as loaded so opening it afterwards doesn't scan it again.
 *
 * Only replaces HX_REFRESH.billissuance; nothing else in app.js changes. Loaded after app.js (own-module rule).
 */
(function () {
  if (typeof HX_REFRESH === "undefined") return;

  const CASES = [
    ["case1", "#billiss-detect-btn"],
    ["case15", "#biss15-detect-btn"],   // RJ 2026-12-28 Case 1.5
    ["case2", "#biss2-detect-btn"],
    ["case3", "#biss3-detect-btn"],
    ["case4", "#biss4-detect-btn"],
    ["case5", "#bis5-detect-btn"],
  ];

  function setLabel(text) {
    const span = document.querySelector("#page-billissuance .hx-refresh-btn span:last-child");
    if (span) span.textContent = text;
  }

  async function refreshAllCases() {
    const active = hxActiveSub("data-biss-sub") || "case1";
    const order = CASES.filter((c) => c[0] === active).concat(CASES.filter((c) => c[0] !== active));
    try {
      for (let i = 0; i < order.length; i++) {
        const [sub, sel] = order[i];
        const btn = document.querySelector(sel);
        if (!btn) continue;
        setLabel(`Case ${sub === "case15" ? "1.5" : sub.slice(4)} · ${i + 1}/${order.length}`);
        if (!btn.disabled) btn.click();   // already scanning (e.g. auto-load) -> just wait for it
        await hxWaitIdle(btn);
        try { hxAutoLoaded.add(`billissuance:${sub}`); } catch (e) { /* auto-load bookkeeping only */ }
      }
    } finally {
      setLabel("Refresh");
    }
  }

  HX_REFRESH.billissuance = () => ({ fn: refreshAllCases });
})();
