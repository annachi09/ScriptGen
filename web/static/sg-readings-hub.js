/* =====================================================================
   ScriptGen - Readings Hub (RJ 2026-12-10): "reading validation, reading discrepancies, pending validation, accounts and reading"
   in ONE menu. A launcher page: a lookup box + 3 cards. No new endpoint - it only opens existing pages:
     lookup box              -> Reading Validation, fills #rv-supply-input / #rv-account-input and clicks its Search button
     Reading Validation      -> readingvalidation
     Pending validation > 3d -> readingdiscrepancies, tab "pending" (live count = the Overview counter `readingdiscrepancies`)
     Accounts & readings     -> tempdashboard, tab "accounts"
   (RJ: no "Unbilled readings" and no "Active / reactive" cards.)
   RJ 2026-12-21 "readings hub, also merge the 2": Reading Discrepancies is merged in as tabs (Pending validation > 3 days,
   Unbilled readings, Active / reactive - same element ids, app.js / readingactreact.js unchanged) + new tab Monthly readers
   (sg-monthly-readers.js). This page's launcher content is now the "Hub" tab; cards with data-rhub-tab switch tabs here.
   Loaded after app.js (uses $, api, showToast, overviewNavigateTo, overviewLive, HX_REFRESH, hxInstallRefreshButtons).
   The header "Refresh" button (added by app.js for every page listed in HX_REFRESH) re-reads the count from the database.
   ===================================================================== */
(function () {
  const PAGE = "readingshub";
  const COUNT_KEY = "readingdiscrepancies";     // server.py _OVERVIEW_COUNTERS - same number as the Overview card
  const el = (id) => document.getElementById(id);
  let loading = false;

  // ---- cards: open the target page (+ tab), hide a card whose page this user / release does not have ----
  function syncCards() {
    document.querySelectorAll("#page-readingshub [data-rhub-go]").forEach((card) => {
      const page = card.dataset.rhubGo.split("|")[0];
      const nav = document.querySelector(`.nav-item[data-page="${page}"]`);
      card.hidden = !nav || nav.hidden;
    });
  }
  document.getElementById("page-readingshub")?.addEventListener("click", (e) => {
    const tab = e.target.closest("[data-rhub-tab]");   // RJ 2026-12-21: cards for this page's own tabs
    if (tab) { document.querySelector(`#page-readingshub .da-subnav-btn[data-rdisc-sub="${tab.dataset.rhubTab}"]`)?.click(); return; }
    const card = e.target.closest("[data-rhub-go]");
    if (!card) return;
    const [page, attr, val] = card.dataset.rhubGo.split("|");
    overviewNavigateTo(page, attr || null, val || null);
  });

  // ---- lookup box: hands the value to Reading Validation and runs its own search ----
  function lookup(kind) {
    const q = (el("rhub-q")?.value || "").trim();
    if (!q) { showToast("Type a NISS or an account number first.", true); return; }
    const nav = document.querySelector('.nav-item[data-page="readingvalidation"]');
    if (!nav || nav.hidden) { showToast("You don't have access to Reading Validation.", true); return; }
    nav.click();
    const byAccount = kind === "account";
    const input = el(byAccount ? "rv-account-input" : "rv-supply-input");
    const btn = el(byAccount ? "rv-account-search-btn" : "rv-supply-search-btn");
    if (!input || !btn) { showToast("Reading Validation is not ready yet - try again.", true); return; }
    input.value = q;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    btn.click();
  }
  el("rhub-niss-btn")?.addEventListener("click", () => lookup("niss"));
  el("rhub-acct-btn")?.addEventListener("click", () => lookup("account"));
  // Enter: a value with a dash / letters is a NISS, plain digits are taken as an account number (use the buttons to choose)
  el("rhub-q")?.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    lookup(/^\d+$/.test(el("rhub-q").value.trim()) ? "account" : "niss");
  });

  // ---- live count on the "Pending validation" card ----
  async function loadCounts(fresh) {
    const out = el("rhub-count-pending"), note = el("rhub-count-note");
    if (!out || loading) return;
    loading = true;
    out.textContent = "…";
    if (note) note.textContent = "";
    try {
      let n;
      if (!fresh && typeof overviewLive !== "undefined" && typeof overviewLive[COUNT_KEY] === "number") n = overviewLive[COUNT_KEY];
      else {
        const r = await api(`/api/overview/count/${COUNT_KEY}${fresh ? "?fresh=1" : ""}`, { quiet: true });
        if (r.error) throw new Error(r.error);
        n = r.count;
        if (typeof overviewLive !== "undefined") overviewLive[COUNT_KEY] = n ?? null;   // keep the Overview card in step
      }
      out.textContent = n == null ? "—" : Number(n).toLocaleString();
      out.classList.toggle("is-warn", typeof n === "number" && n > 0);
      if (note) note.textContent = `as of ${new Date().toLocaleTimeString()}`;
    } catch (err) {
      out.textContent = "—";
      out.classList.remove("is-warn");
      if (note) note.textContent = err.message || "could not load";
    } finally { loading = false; }
  }

  // ---- header Refresh button (same one every other menu has) ----
  // RJ 2026-12-21: app.js HX_REFRESH.readingshub now picks per tab (Hub tab -> this function; the merged Reading
  // Discrepancies tabs -> their own Scan buttons; Monthly readers -> #mrd-detect-btn).
  window.rhubRefresh = () => loadCounts(true);
  if (typeof hxInstallRefreshButtons === "function") hxInstallRefreshButtons();

  // ---- first open (and every later open): show what this user may see, load the count once per visit ----
  let counted = false;
  function onOpen() {
    syncCards();
    if (!counted) { counted = true; loadCounts(false); }
  }
  document.querySelector(`.nav-item[data-page="${PAGE}"]`)?.addEventListener("click", () => setTimeout(onOpen, 0));
  if (document.getElementById("page-readingshub")?.classList.contains("is-active")) onOpen();
})();
