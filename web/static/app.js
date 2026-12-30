// ScriptGen web UI - Phase 1 client logic: auth, Workspace (query / grid
// edit / diff highlighting / live SQL preview), Script page. Talks only
// to the /api/* routes in web/server.py; all SQL-generation logic still
// lives in Python (app/core) - this file just renders what the backend
// computes and posts back whatever the user typed/edited.

const state = {
  username: null,
  role: null,               // "admin" | "editor" | "viewer"
  mustChangePassword: false,
  allowedMenus: null,       // null = show everything (no /api/session response yet); else array of visible data-page ids

  columns: [],
  displayRows: [],       // string grid as loaded from the server
  editedRows: [],        // current (possibly edited) string grid
  keyColumns: new Set(),
  changedByRow: {},      // row_index -> {changed_columns:[...], preview_line}
  sourceSchema: null,
  sourceTable: null,
  recentQueries: [],
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function showToast(message, isError = false) {
  const toast = $("#toast");
  // Errors render as a notification card pinned to the upper-left corner
  // (see .toast.is-error in styles.css) rather than the bottom-center
  // confirmation pill - the icon prefix here is part of that "this is a
  // distinct alert, not a passive confirmation" treatment. Also given a
  // longer/no auto-dismiss than a success toast, since an error is
  // something to actually read, not just glance at.
  toast.textContent = isError ? `⚠️ ${message}` : message;
  toast.classList.toggle("is-error", isError);
  toast.hidden = false;
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => { toast.hidden = true; }, isError ? 6000 : 3200);
}

// DIFF DATES Anomaly: shared row-highlight helper for "more than 1 distinct
// billing period of GCGT_RE_READING detected for the NISS" (analyst
// request) - used identically by the Single NISS anomaly table, the Detect
// All table, and the Batch results table (see .row-multi-period in
// styles.css for the actual orange styling, light/dark theme both
// covered). Returns a class string (possibly empty) rather than mutating
// the element directly, so every call site can just template it into its
// own tr.className.
function daRowClassForBillingPeriods(count) {
  return count > 1 ? "row-multi-period" : "";
}

// In-flight API call counter - lets the shared ⟳ Refresh button wait for a
// page's own scan to finish before it restores that page's filters.
let _apiInflight = 0;

// ---- Global loading indicator (RJ 2026-10-05: "a modern loading indicator
// whenever a page is loading data, do it to all menu and functionalities").
// Every api() call drives: a thin animated bar at the top of the window, a
// floating "Loading data… Ns" pill, and a spinner on the button that
// started it. Background polling (job status/progress) is ignored so the
// indicator only means "you are waiting for data".
const sgLoader = (() => {
  let count = 0, started = 0, showTimer = null, tick = null, lastBtn = null, lastBtnAt = 0;
  // Overview's per-card counts run in the background (each card already
  // shows its own "…" while loading), so they don't hold the global pill.
  const QUIET = /\/(status|progress|server-info|session)(\b|\?|\/|$)|\/jobs?\/[^/]+$|\/api\/overview\/count\//;
  const els = () => ({ bar: document.getElementById("sg-topbar"), chip: document.getElementById("sg-loading-chip") });
  document.addEventListener("click", (e) => {
    const b = e.target.closest("button, .kpi-card, .overview-card, [data-overview-card]");
    if (b) { lastBtn = b; lastBtnAt = Date.now(); }
  }, true);
  function render() {
    const { bar, chip } = els();
    const on = count > 0;
    bar?.classList.toggle("is-on", on);
    if (chip) {
      chip.hidden = !on;
      const s = Math.floor((Date.now() - started) / 1000);
      const label = chip.querySelector(".sg-chip-text");
      if (label) label.textContent = count > 1 ? `Loading data… ${count} requests · ${s}s` : `Loading data… ${s}s`;
    }
  }
  return {
    start(path) {
      if (QUIET.test(path)) return null;
      const btn = lastBtn && Date.now() - lastBtnAt < 600 ? lastBtn : null;
      if (btn && btn.tagName === "BUTTON") btn.classList.add("is-busy");
      if (count++ === 0) {
        started = Date.now();
        clearTimeout(showTimer);
        showTimer = setTimeout(render, 120); // no flash for instant calls
        clearInterval(tick);
        tick = setInterval(render, 1000);
      }
      return btn;
    },
    end(token, path) {
      if (QUIET.test(path)) return;
      if (token && token.classList) token.classList.remove("is-busy");
      count = Math.max(0, count - 1);
      if (count === 0) { clearTimeout(showTimer); clearInterval(tick); }
      render();
    },
  };
})();

// ---- "Query used" secondary info for every table (RJ 2026-10-21: "always add the query
// used in the information for all our tables in this project ... add it as secondary info
// for all"). The server captures every SQL run per endpoint (web/server.py
// _capture_query_used / GET /api/query-log); here we remember which endpoints were called
// from which page + tab, and a "ℹ Query used" button is added to every result card.
const SG_PAGE_QUERY_PATHS = {};   // "page|tab" -> [paths, most recent first]
function sgQueryKey(el) {
  const page = (el ? el.closest(".page") : document.querySelector(".page.is-active"));
  if (!page) return "";
  const sub = el ? el.closest(".da-subpage") : page.querySelector(".da-subpage.is-active");
  const subVal = sub ? [...sub.attributes].filter((a) => a.name.startsWith("data-") && a.name.endsWith("-sub")).map((a) => a.value).join(",") : "";
  return `${page.id}|${subVal}`;
}
// RJ 2026-10-21: "the query used should be distributed on specific menu. like for rebilling
// only show rebilling". Every endpoint is owned by ONE menu (+ tab) - the query is filed
// there, never under whatever page happened to be open when a slow / background / auto-
// refresh call finished. [path prefix, page, tab or null (= the tab open at call time)].
const SG_ENDPOINT_OWNER = [
  ["/api/ouc-knowledge/", "oucknowledge", ""],   // RJ 2026-12-10 All About OUC
  ["/api/pending-bills/", "pendingbills", ""],   // RJ 2026-12-10 Pending Bills
  ["/api/date-anomaly/detect-all", "dateanomaly", "detectall"],
  ["/api/date-anomaly/batch", "dateanomaly", "batch"],
  ["/api/date-anomaly/history", "dateanomaly", "history"],
  ["/api/date-anomaly/", "dateanomaly", "single"],
  ["/api/hierarchy-analysis/coupled-distribution/", "hierarchy", "coupleddist"],   // RJ 2026-12-01
  ["/api/hierarchy-analysis/", "hierarchy", "pending"],
  ["/api/bill-issuance/case15/", "billissuance", "case15"],   // RJ 2026-12-28
  ["/api/bill-issuance/case2/", "billissuance", "case2"],
  ["/api/bill-issuance/case3/", "billissuance", "case3"],
  ["/api/bill-issuance/case4/", "billissuance", "case4"],
  ["/api/bill-issuance/case5/", "billissuance", "case5"],   // RJ 2026-11-08 Case 5 Temp Stop PCAL  ["/api/bill-issuance/release-complete", "billissuance", null],
  ["/api/bill-issuance/", "billissuance", "case1"],
  ["/api/incorrect-billing-period/", "incorrectbillingperiod", ""],
  ["/api/reading-validation/", "readingvalidation", ""],
  ["/api/tnb-cycle-disc/", "tnbdashboard", "cycledisc"],   // RJ 2026-11-25: now TNB Dashboard case 3
  ["/api/wrong-stuck-hierarchy/sanitary/", "wrongstuckhierarchy", "sanitary"],
  ["/api/wrong-stuck-hierarchy/generate", "wrongstuckhierarchy", null],
  ["/api/wrong-stuck-hierarchy/", "wrongstuckhierarchy", "primary"],
  ["/api/wrong-billed-consumption/", "wrongbilledconsumption", ""],
  ["/api/unusual-sanitary/", "sanitarystatus", "highsan"],   // RJ 2026-12-06 moved to Sanitary
  ["/api/wrong-bill/perc-dist/", "wrongbill", "case2"],
  ["/api/wrong-bill/sanitary-zero/", "sanitarystatus", "san0"],   // RJ 2026-12-06 moved to Sanitary
  ["/api/wrong-bill/first-regularized/", "wrongbill", "case4"],
  ["/api/temp-dashboard/detect", "tempdashboard", "accounts"],
  ["/api/temp-dashboard/sanitary-mismatch", "tempdashboard", "sanitary"],
  ["/api/temp-dashboard/water-sanitary-status", "tempdashboard", "wsstatus"],
  ["/api/temp-dashboard/ddi-complaints", "tempdashboard", "ddi"],
  ["/api/temp-dashboard/rccs-list", "tempdashboard", "rccslist"],
  ["/api/temp-dashboard/sanitary-last-bill-date", "tempdashboard", "sanlbd"],
  ["/api/temp-dashboard/duplicate-rccs", "tempdashboard", "duprccs"],
  ["/api/temp-dashboard/subsidy-missing-bill", "fixbillingcampaign", "subsidy"],   // RJ 2026-10-23: tab moved to FIX BILLING
  // RJ 2026-12-21: Reading Discrepancies merged into Readings Hub (same tabs) + new tab Monthly readers
  ["/api/reading-discrepancies/pending-validation", "readingshub", "pending"],
  ["/api/reading-discrepancies/active-reactive/", "readingshub", "actreact"],   // RJ 2026-12-09 case 3 (before the catch-all below)
  ["/api/reading-discrepancies/", "readingshub", "unbilled"],
  ["/api/monthly-readers/", "readingshub", "monthly"],
  ["/api/fix-billing-campaign/subsidy-planned", "fixbillingcampaign", "planned"],
  ["/api/fix-billing-campaign/bfa-categories", "fixbillingcampaign", "bfacat"],   // RJ 2026-11-01
  ["/api/fix-billing-campaign/wallet-release", "fixbillingcampaign", "walletrelease"],   // RJ 2026-12-30
  ["/api/billing-stats/", "billingstats", null],   // RJ 2026-11-04 Billing Statistics
  ["/api/sr-quick-fix/incorrect-bp/", "srquickfix", "incbp"],   // RJ 2026-11-09 SR Quick FIX
  ["/api/sr-quick-fix/san-h2o/", "srquickfix", "sanh2o"],   // RJ 2026-11-17 Sanitary Anomaly - H2O Pending
  ["/api/mp-tools/tmp-activate/", "mptools", "tmpact"],   // RJ 2026-11-18 MP Tools
  ["/api/efts/", "reprocessefts", ""],   // RJ 2026-11-23 Reprocess EFTS
  ["/api/sanitary-status/disc-charged/", "sanitarystatus", "disccharged"],   // RJ 2026-11-24 Sanitary Status
  ["/api/sanitary-status/water-terminated/", "sanitarystatus", "waterterm"],   // RJ 2026-12-06 Sanitary Status tab 2
  ["/api/sanitary-status/subsidy-mismatch/", "sanitarystatus", "subsidy"],   // RJ 2026-12-06 Sanitary tab 3 (critical)
  ["/api/sanitary-status/subsidy-reverse/", "sanitarystatus", "subsidyrev"],
  ["/api/sanitary-status/tnb-twice/", "tnbdashboard", "sanitarytwice"],   // RJ 2026-12-09 moved to TNB Dashboard Case 7,   // RJ 2026-12-09 TNB sanitary billed twice   // RJ 2026-12-06 water not subsidized, sanitary subsidized (critical)
  ["/api/dunning/", "dunning", ""],   // RJ 2026-12-06 Dunning
  ["/api/tnb-dashboard/not-transferred/", "tnbdashboard", "nottransferred"],   // RJ 2026-11-25 TNB Dashboard
  ["/api/tnb-dashboard/cancelled-contract/", "tnbdashboard", "cancelled"],   // RJ 2026-11-25 TNB Dashboard tab 2
  ["/api/tnb-dashboard/wrong-destination/", "tnbdashboard", "wrongdest"],   // RJ 2026-11-26 TNB Dashboard case 2
  ["/api/tnb-dashboard/only-cancelled/", "tnbdashboard", "onlycancelled"],   // RJ 2026-12-09 TNB Dashboard case 8
  ["/api/fix-billing-campaign/", "fixbillingcampaign", "campaign"],
  ["/api/pending-sr/", "srquickfix", "pending"],   // RJ 2026-12-09 Pending SR merged into Service Requests (SR Quick Fix)
  ["/api/rebilling-monitor/open", "rebillingmonitor", "open"],
  ["/api/rebilling-monitor/detect", "rebillingmonitor", "tagged"],
  ["/api/rebilling-monitor/offline-error/", "rebillingmonitor", "offlineerr"],   // RJ 2026-11-26
  ["/api/rebilling-monitor/lacks-data/", "rebillingmonitor", "lacksdata"],   // RJ 2026-11-26
  ["/api/double-itb/sanitary-only", "doubleitb", "sanonly"],   // RJ 2026-10-24
  ["/api/double-itb/", "doubleitb", "main"],
  ["/api/disconnection-tnb/", "tnbdashboard", "disctnb"],   // RJ 2026-11-25: now TNB Dashboard case 4
  ["/api/bulk-checker/", "bulkchecker", ""],
  ["/api/anomaly-stats/", "anomalystats", ""],
  ["/api/known-anomalies/", "anomalystats", ""],   // RJ 2026-12-21 Known technical anomalies tab
  ["/api/dashboard/", "dashboard", ""],
  ["/api/overview/", "overview", ""],
];
function sgOwnerKey(path) {
  const clean = String(path).split("?")[0];
  const hit = SG_ENDPOINT_OWNER.find(([p]) => clean.startsWith(p));
  if (!hit) return sgQueryKey(null);           // generic endpoints (query/run ...): the open page
  const [, page, tab] = hit;
  if (tab !== null) return `page-${page}|${tab}`;
  const active = sgQueryKey(null);              // ambiguous tab: the one open, if on that page
  return active.startsWith(`page-${page}|`) ? active : `page-${page}|`;
}
function sgRememberQueryPath(path, ownerKey) {
  const clean = String(path).split("?")[0];
  const key = ownerKey || sgOwnerKey(path);
  if (!key) return;
  const list = (SG_PAGE_QUERY_PATHS[key] || []).filter((p) => p !== clean);
  list.unshift(clean);
  SG_PAGE_QUERY_PATHS[key] = list.slice(0, 6);
}
function sgEnsureQueryModal() {
  let m = document.getElementById("sg-query-modal");
  if (m) return m;
  m = document.createElement("div");
  m.id = "sg-query-modal";
  m.className = "fbc-json-modal";
  m.hidden = true;
  m.innerHTML = `<div class="fbc-json-box sg-query-box"><header><h3 id="sg-query-title">Query used</h3>
    <div><button type="button" class="btn btn-pill btn-sm" id="sg-query-copy">📋 Copy</button>
    <button type="button" class="btn btn-pill btn-sm" id="sg-query-close">✕ Close</button></div></header>
    <div id="sg-query-body" class="sg-query-body"></div></div>`;
  document.body.appendChild(m);
  m.addEventListener("click", (e) => { if (e.target === m) m.hidden = true; });
  m.querySelector("#sg-query-close").addEventListener("click", () => { m.hidden = true; });
  m.querySelector("#sg-query-copy").addEventListener("click", async () => {
    const txt = [...m.querySelectorAll("pre")].map((p) => p.textContent).join("\n\n-- ----------------------------------------\n\n");
    try { await navigator.clipboard.writeText(txt); showToast("Query copied."); } catch { showToast("Copy failed.", true); }
  });
  return m;
}
async function sgShowQueryUsed(btn) {
  const m = sgEnsureQueryModal();
  const key = sgQueryKey(btn);
  let paths = SG_PAGE_QUERY_PATHS[key] || [];
  // a table outside any tab of its page: every query filed under that page (this page only)
  if (!paths.length && key.endsWith("|")) {
    paths = [...new Set(Object.keys(SG_PAGE_QUERY_PATHS).filter((k) => k.startsWith(key)).flatMap((k) => SG_PAGE_QUERY_PATHS[k]))];
  }
  const card = btn.closest(".card");
  const title = card?.querySelector(".card-header h2")?.textContent || "this table";
  m.querySelector("#sg-query-title").textContent = `Query used - ${title}`;
  const body = m.querySelector("#sg-query-body");
  m.hidden = false;
  if (!paths.length) {
    body.innerHTML = `<p class="hint-text" style="padding:16px">No query has run for this table yet in this session - click Scan / Search first, then open this again.</p>`;
    return;
  }
  body.innerHTML = `<p class="hint-text" style="padding:12px 16px">Loading…</p>`;
  try {
    const parts = [];
    for (const p of paths) {
      const d = await api(`/api/query-log?path=${encodeURIComponent(p)}`, { quiet: true });
      (d.items || []).forEach((it) => parts.push(it));
    }
    body.innerHTML = parts.map((it) =>
      `<div class="sg-query-item"><div class="sg-query-meta"><code>${escapeHtml(it.method)} ${escapeHtml(it.path)}</code>` +
      `<span>run ${escapeHtml(hxDate(String(it.at).replace("T", " ").slice(0, 16)))} UTC · ${it.queries.length} statement(s)</span></div>` +
      it.queries.map((q, i) => `${it.queries.length > 1 ? `<div class="sg-query-n">Statement ${i + 1}</div>` : ""}<pre>${escapeHtml(String(q).trim())}</pre>`).join("") +
      `</div>`).join("") || `<p class="hint-text" style="padding:16px">The server no longer has the query (it was restarted) - run Scan again.</p>`;
  } catch (err) {
    body.innerHTML = `<p class="hint-text" style="padding:16px">${escapeHtml(err.message)}</p>`;
  }
}
// add the button to every result card (card with a table) - once, at start-up
// RJ 2026-10-21 follow-up ("applied for all?"): driven by every result-table wrapper
// (.grid-wrap), not only by cards - Hierarchy, Wrong Billed Consumption, Anomalies
// Statistics and the Wrong Bill / Bill Issuance cases keep their tables outside a .card.
function sgMakeQueryBtn() {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "btn btn-pill btn-sm sg-query-btn";
  b.title = "Show the SQL query used to load this table";
  b.textContent = "ℹ Query used";
  b.addEventListener("click", () => sgShowQueryUsed(b));
  return b;
}
function sgAddQueryButtons() {
  document.querySelectorAll(".page .grid-wrap, .page .hx-grid").forEach((wrap) => {
    if (!wrap.querySelector("table") || wrap.closest(".hx-modal, .fbc-json-modal, #sg-query-modal")) return;
    const card = wrap.closest(".card");
    if (card) {
      if (card.querySelector(".sg-query-btn")) return;
      const actions = card.querySelector(".card-header-actions") || card.querySelector(".card-header");
      if (actions) { actions.appendChild(sgMakeQueryBtn()); return; }
    }
    // no card header: one small bar right above the table (once per section)
    const section = wrap.closest(".da-subpage") || wrap.closest(".page");
    const prev = wrap.previousElementSibling;
    if (prev && prev.classList.contains("sg-query-bar")) return;
    if (section && section.querySelector(":scope .sg-query-bar") && !card) {
      // a second table in the same section without a card: still give it its own bar
    }
    const bar = document.createElement("div");
    bar.className = "sg-query-bar";
    bar.appendChild(sgMakeQueryBtn());
    wrap.insertAdjacentElement("beforebegin", bar);
  });
}
document.addEventListener("DOMContentLoaded", sgAddQueryButtons);
if (document.readyState !== "loading") setTimeout(sgAddQueryButtons, 0);

// RJ 2026-11-24: "for bill issuance validator, the top cards are not updated, no more to detect but cards are
// still showing number, case 1". The tab cards (and Overview cards) show overviewLive[key], which was only
// refreshed when the Overview page loaded - a new scan on the page itself never updated it. Now a scan on a
// page whose Overview counter calls that same detect (same parameters) pushes its fresh number into
// overviewLive. Only endpoints called WITHOUT parameters are listed (Case 2 / 3 scans take a days-back /
// filter setting, so their number can legitimately differ from the Overview's default one).
// RJ 2026-11-25: TNB Dashboard cases 3 / 4 (former TNB CYCLE/DISC + Disconnection TNB menus) added.
const SG_SCAN_COUNTERS = [
  ["/api/tnb-cycle-disc/detect", "tnbcycledisc", (d) => d.count],
  ["/api/disconnection-tnb/detect", "disconnectiontnb", (d) => d.count],
  ["/api/bill-issuance/detect", "billissuance_case1", (d) => (Array.isArray(d.rows) ? d.rows.length : null)],
  ["/api/bill-issuance/case15/detect", "billissuance_case15", (d) => d.count],   // RJ 2026-12-28
  ["/api/bill-issuance/case4/detect", "billissuance_case4", (d) => d.account_count],
  ["/api/bill-issuance/case5/detect", "billissuance_case5", (d) => d.account_count],
  ["/api/sanitary-status/disc-charged/detect", "sanitarystatus_disccharged", (d) => d.count],   // RJ 2026-11-24
  ["/api/sanitary-status/water-terminated/detect", "sanitarystatus_waterterm", (d) => (d.searched?.length ? null : d.count)],   // RJ 2026-12-06
  ["/api/sanitary-status/subsidy-mismatch/detect", "sanitarystatus_subsidy", (d) => (d.searched?.length || !d.default_period ? null : d.account_count)],   // RJ 2026-12-06 (current period only)
  ["/api/sanitary-status/tnb-twice/detect", "sanitarystatus_tnbtwice", (d) => (d.searched?.length ? null : d.open_pair_count)],   // RJ 2026-12-09
  ["/api/sanitary-status/subsidy-reverse/detect", "sanitarystatus_subsidyrev", (d) => (d.searched?.length || !d.default_period ? null : d.account_count)],   // RJ 2026-12-06 (current period only)
  // RJ 2026-12-06: only the default window (last 7 days, no search) is the Overview number
  ["/api/dunning/detect", "dunning_open", (d) => (d.searched?.length || !d.default_window || (d.kind && d.kind !== "disconnection") ? null : d.totals?.open)],
  ["/api/known-anomalies/sanwatusg/detect", "known_sanwatusg", (d) => (d.searched?.length ? null : d.count)],   // RJ 2026-12-21
  ["/api/known-anomalies/waternotbi/detect", "known_waternotbi", (d) => (d.searched?.length ? null : d.count)],   // RJ 2026-12-21
  ["/api/known-anomalies/waterpending/detect", "known_waterpending", (d) => (d.searched?.length ? null : d.count)],   // RJ 2026-12-28
  ["/api/known-anomalies/errtariff/detect", "known_errtariff", (d) => (d.searched?.length ? null : d.count)],   // RJ 2026-12-21
  ["/api/dunning/detect", "dunning_term_open", (d) => (d.searched?.length || !d.default_window || d.kind !== "termination" ? null : d.totals?.open)],   // RJ 2026-12-20
  // RJ 2026-12-10: Pending Bills - the card = Water / Elec services with no bill (Round 2), page defaults only (default window, no search)
  ["/api/pending-bills/services", "pendingbills", (d) => (d.searched?.length || !d.default_window ? null : d.total?.services)],
  ["/api/tnb-dashboard/not-transferred/detect", "tnbdashboard_nottransferred", (d) => d.count],   // RJ 2026-11-25
  ["/api/tnb-dashboard/cancelled-contract/detect", "tnbdashboard_cancelled", (d) => d.only_cancelled_count],   // RJ 2026-11-25
  ["/api/tnb-dashboard/wrong-destination/detect", "tnbdashboard_wrongdest", (d) => d.count],   // RJ 2026-11-26
  ["/api/tnb-dashboard/only-cancelled/detect", "tnbdashboard_onlycancelled", (d) => (d.searched?.length ? null : d.account_count)],   // RJ 2026-12-09
  ["/api/reading-discrepancies/active-reactive/detect", "readingdiscrepancies_actreact", (d) => (d.searched?.length ? null : d.count)],   // RJ 2026-12-09
  ["/api/rebilling-monitor/offline-error/detect", "rebillingmonitor_offlineerr", (d) => d.complete],   // RJ 2026-11-26
  ["/api/rebilling-monitor/lacks-data/detect", "rebillingmonitor_lacksdata", (d) => d.count],   // RJ 2026-11-26
  ["/api/hierarchy-analysis/coupled-distribution/detect", "hierarchy_coupleddist", (d) => (d.searched?.length ? null : d.count)],   // RJ 2026-12-01
];
function sgSyncOverviewCount(path, data) {
  try {
    // RJ 2026-12-20: one endpoint can feed several cards (Dunning disconnection / termination) - try every match
    for (const hit of (data ? SG_SCAN_COUNTERS.filter(([p]) => p === path) : [])) {
      const n = hit[2](data);
      if (typeof n !== "number" || !Number.isFinite(n)) continue;
      overviewLive[hit[1]] = n;
      delete overviewLiveErr[hit[1]];
      const card = OVERVIEW_CARDS.find((c) => c.key === hit[1]);
      if (card) overviewUpdateCard(card, null);   // also refreshes the tab cards (navxRefresh)
      else window.navxRefresh?.();
    }
  } catch (_) { /* a counter sync must never break the scan itself */ }
}

async function api(path, options = {}) {
  _apiInflight++;
  // options.quiet: background loads (e.g. Bulk Checker prefetch) don't hold
  // the global loading pill while you work on other menus.
  const _ldr = options.quiet ? null : sgLoader.start(path);
  // RJ 2026-10-21: owner menu/tab decided when the call STARTS (not when a slow call ends)
  const _qOwner = sgOwnerKey(path);
  try {
    const resp = await fetch(path, {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json" },
      body: options.body ? JSON.stringify(options.body) : undefined,
      credentials: "same-origin",
    });
    // RJ 2026-10-21: remember which endpoint ran SQL while this page/tab was open,
    // for the "ℹ Query used" button on every result card (sgQueryKey / sgShowQueryUsed).
    if (Number(resp.headers.get("X-SG-Query-Count") || 0) > 0) sgRememberQueryPath(path, _qOwner);
    let data = null;
    try { data = await resp.json(); } catch (_) { /* no body */ }
    if (!resp.ok) {
      const message = (data && data.detail) || `Request failed (${resp.status})`;
      // RJ 2026-12-10: sessions now end (idle timeout / sign out everywhere / account switched off) - go back to the
      // login screen and say why, instead of leaving a dead app on screen with error toasts.
      if (resp.status === 401 && !/^\/api\/(login|session|admin-reset|logout)/.test(path)) sgSessionLost(message);
      throw new Error(message);
    }
    sgSyncOverviewCount(path, data);   // RJ 2026-11-24
    return data;
  } finally {
    _apiInflight--;
    if (!options.quiet) sgLoader.end(_ldr, path);
  }
}

// RJ 2026-12-10: the server ended this session - back to the login screen with the reason
function sgSessionLost(message) {
  if (!$("#login-screen").hidden) return;
  usageState.loadedFor = null;
  usageState.landingApplied = false;
  showLogin();
  const box = $("#login-error");
  if (box) { box.textContent = message || "You were signed out. Please log in again."; box.hidden = false; }
}

// ---------------- Auth ----------------
async function checkSession() {
  try {
    const info = await api("/api/session");
    state.username = info.username;
    state.role = info.role;
    state.mustChangePassword = info.must_change_password;
    state.allowedMenus = info.allowed_menus || null;
    return true;
  } catch (_) {
    return false;
  }
}

function showLogin() {
  $("#login-screen").hidden = false;
  $("#force-password-screen").hidden = true;
  $("#app-shell").hidden = true;
}

function showForcePasswordScreen() {
  $("#login-screen").hidden = true;
  $("#force-password-screen").hidden = false;
  $("#app-shell").hidden = true;
}

function showApp() {
  if (state.mustChangePassword) { showForcePasswordScreen(); return; }
  $("#login-screen").hidden = true;
  $("#force-password-screen").hidden = true;
  $("#app-shell").hidden = false;
  $("#user-name").textContent = state.username;
  $("#user-avatar").textContent = state.username.slice(0, 1).toUpperCase();
  $("#profile-name").textContent = state.username;
  $("#profile-avatar").textContent = state.username.slice(0, 1).toUpperCase();
  $("#profile-role").textContent = state.role || "";
  $("#profile-menu-user").textContent = state.username;
  $("#account-username-text").textContent = state.username;
  $("#account-role-badge").textContent = state.role;
  applyRolePermissionsToUI();
  try { billissUpdateSelectionUI(); } catch (_) { /* Case 1 not rendered yet */ }
  refreshConnectionStatus();
  refreshSidebarConnectionName();
  loadRecentQueries();
  loadOverview(); // Overview is the default landing page - its own nav
  // click handler only fires on a manual click, so the initial render on
  // login/session-restore has to be kicked off here instead.
  // RJ 2026-10-07: warm the Bulk Checker cache in the background right
  // after sign-in, so the page is ready when it's opened.
  setTimeout(() => { try { bcBackgroundPrefetch(); } catch (_) { /* page not allowed */ } }, 4000);
}

// Least-privilege UI: hides/disables the specific actions each role can't
// perform server-side anyway (see web/server.py's require_editor/
// require_admin gates) - this is a UX nicety so a Viewer doesn't hit a
// 403 toast on something they were never going to be allowed to do, NOT
// the actual security boundary (that's enforced server-side, since
// hiding a button client-side is trivially bypassed by calling the API
// directly - see web/auth.py's module docstring for the real gate).
// Matches web/server.py's require_editor gates exactly - snapshot
// diff/compare and AI Explain are deliberately NOT here since those
// stay open to Viewer server-side too (read-only browsing).
const EDITOR_ONLY_IDS = [
  "generate-update-btn", "generate-rollback-btn",
  "save-query-btn", "snapshot-export-btn",
  "ai-suggest-btn", "ai-optimize-btn", "ai-review-btn", "ai-where-btn",
  "da-generate-btn", "da-batch-run-btn", "da-cleanup-generate-btn",
  "biss2-generate-btn", "billiss-release-generate-btn",
  "ibp-generate-btn",
];

function applyRolePermissionsToUI() {
  const isAdmin = state.role === "admin";
  const isViewer = state.role === "viewer";
  $("#admin-settings-section").hidden = !isAdmin;
  EDITOR_ONLY_IDS.forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.disabled = isViewer;
  });
  applyMenuVisibilityToUI();
  favLoad();   // RJ 2026-11-18: this user's favorite menus
  usageLoad(); // RJ 2026-12-09: frequent menus + landing page
  window.sgOpsOnLogin?.();   // RJ 2026-12-10: sg-ops.js - "What's new" popup
}

// ---- Favorite menus (RJ 2026-11-18): "i also want an option to add favorite menus and saved by user
// and option to show only favorites". A ☆ on every sidebar item toggles it (saved per user on the
// server: GET/PUT /api/account/favorites, encrypted file); "★ Favorites only" at the top of the menu
// hides every non-favorite (Overview always stays). Works on top of the role menu access.
const favState = { favorites: [], only: false, loadedFor: null };
async function favLoad() {
  if (favState.loadedFor === state.username) { favApply(); return; }
  try {
    const d = await api("/api/account/favorites");
    favState.favorites = d.favorites || []; favState.only = !!d.only; favState.loadedFor = state.username;
  } catch (_) { /* keep defaults */ }
  favApply();
}
async function favSave() {
  try {
    const d = await api("/api/account/favorites", { method: "PUT", body: { favorites: favState.favorites, only: favState.only } });
    favState.favorites = d.favorites || []; favState.only = !!d.only;
  } catch (err) { showToast(`Favorites not saved: ${err.message}`, true); }
  favApply();
}
function favEnsureUi() {
  const nav = $(".sidebar .nav");
  if (!nav) return;
  if (!$("#fav-only-btn")) {
    const b = document.createElement("button");
    b.type = "button"; b.id = "fav-only-btn"; b.className = "nav-fav-only";
    b.title = "Show only your favorite menus (click ☆ next to a menu to add it)";
    nav.prepend(b);
    b.addEventListener("click", () => {
      if (!favState.favorites.length && !favState.only) { showToast("Add a favorite first: click the ☆ next to a menu.", true); return; }
      favState.only = !favState.only; favSave();
    });
  }
  $$(".nav-item[data-page]").forEach((btn) => {
    if (btn.querySelector(".nav-fav")) return;
    const s = document.createElement("span");
    s.className = "nav-fav"; s.setAttribute("role", "button");
    s.addEventListener("click", (e) => {
      e.stopPropagation(); e.preventDefault();
      const p = btn.dataset.page;
      favState.favorites = favState.favorites.includes(p) ? favState.favorites.filter((x) => x !== p) : favState.favorites.concat([p]);
      if (!favState.favorites.length) favState.only = false;
      favSave();
    });
    btn.appendChild(s);
  });
}
function favApply() {
  favEnsureUi();
  const favs = new Set(favState.favorites);
  $$(".nav-item[data-page]").forEach((btn) => {
    const on = favs.has(btn.dataset.page);
    btn.classList.toggle("is-fav", on);
    const s = btn.querySelector(".nav-fav");
    if (s) { s.textContent = on ? "★" : "☆"; s.title = on ? "Remove from favorites" : "Add to favorites"; }
  });
  const b = $("#fav-only-btn");
  if (b) {
    b.textContent = favState.only ? "★" : "☆";   // RJ 2026-11-18: star icon inside the sidebar search bar (navx.js)
    b.title = favState.only ? "Showing only your favorite menus - click to show all" : "Show only your favorite menus";
    b.classList.toggle("is-active", favState.only);
  }
  applyMenuVisibilityToUI(true);
  window.navxRefresh?.();   // favorites tiles (navx.js)
}

// ---- Learned frequent menus + own landing page (RJ 2026-12-09) ----
// "learn which is the most common menu used for the user ... first thing on the app menu" + "allow user
// to have landing page of its own". Per user on the server (GET /api/account/usage, POST .../menu-visit,
// PUT .../landing; web/usage_prefs.py, encrypted). navx.js draws the Frequent list from sgFrequentPages().
const usageState = { counts: {}, landing: { mode: "overview", menu: "" }, last: "", loadedFor: null, landingApplied: false, applyingLanding: false };
async function usageLoad() {
  if (usageState.loadedFor === state.username) { applyLandingPage(); return; }
  usageState.loadedFor = state.username;
  usageState.landingApplied = false;
  try {
    const d = await api("/api/account/usage", { quiet: true });
    usageState.counts = d.counts || {};
    usageState.landing = d.landing || { mode: "overview", menu: "" };
    usageState.last = d.last || "";
  } catch (_) { /* keep defaults */ }
  startupSync();            // reflect in the Settings > Startup panel if it's on screen
  window.navxRefresh?.();   // the Frequent list in the sidebar
  applyLandingPage();
}
// Top accessible menus by use, most-used first, Overview excluded (it's always pinned at the very top).
function sgFrequentPages(limit = 5) {
  const counts = usageState.counts || {};
  return Object.keys(counts)
    .filter((p) => p !== "overview" && Number(counts[p]) > 0)
    .filter((p) => { const b = document.querySelector(`.nav-item[data-page="${p}"]`); return b && !b.hidden; })
    .sort((a, b) => (Number(counts[b]) - Number(counts[a])) || a.localeCompare(b))
    .slice(0, limit);
}
function usageRecordVisit(page) {
  if (usageState.applyingLanding) return;            // the login auto-jump shouldn't count as a click
  if (!page || page === "overview") return;          // Overview is always first; don't rank it
  if (!usageState.loadedFor) return;                 // not signed in yet
  usageState.counts[page] = (Number(usageState.counts[page]) || 0) + 1;
  usageState.last = page;
  window.navxRefresh?.();
  api("/api/account/menu-visit", { method: "POST", body: { menu: page }, quiet: true }).catch(() => {});
}
function applyLandingPage() {
  if (usageState.landingApplied) return;
  usageState.landingApplied = true;
  const L = usageState.landing || { mode: "overview" };
  let target = null;
  if (L.mode === "menu" && L.menu) target = L.menu;
  else if (L.mode === "last" && usageState.last) target = usageState.last;
  else if (L.mode === "frequent") target = sgFrequentPages(1)[0];
  if (!target || target === "overview") return;      // already on Overview
  const b = document.querySelector(`.nav-item[data-page="${target}"]`);
  if (!b || b.hidden) return;
  usageState.applyingLanding = true;
  try { b.click(); } finally { usageState.applyingLanding = false; }
}
// Settings > Startup panel
function startupPopulateMenus() {
  const sel = document.getElementById("landing-menu"); if (!sel) return;
  const items = $$(".nav-item[data-page]").filter((b) => !b.hidden && b.dataset.page !== "overview");
  const cur = sel.value;
  sel.innerHTML = items.map((b) => `<option value="${b.dataset.page}">${escapeHtml((b.querySelector(".nav-label")?.textContent || b.dataset.page).trim())}</option>`).join("");
  if (cur) sel.value = cur;
}
function startupSync() {
  const mode = document.getElementById("landing-mode"); if (!mode) return;
  startupPopulateMenus();
  const L = usageState.landing || { mode: "overview", menu: "" };
  mode.value = ["overview", "frequent", "last", "menu"].includes(L.mode) ? L.mode : "overview";
  const wrap = document.getElementById("landing-menu-wrap");
  if (wrap) wrap.hidden = mode.value !== "menu";
  if (L.mode === "menu" && L.menu) { const sel = document.getElementById("landing-menu"); if (sel) sel.value = L.menu; }
}


// Hides sidebar nav items this role's menu-access config doesn't include
// (see web/menu_access.py - a visibility convenience, NOT a security
// boundary; every route behind a hidden page still enforces its own
// require_editor/require_admin gate regardless of what the sidebar shows).
// state.allowedMenus is null until the first successful /api/session or
// /api/login response - treated as "show everything" so a page never
// flashes hidden before that first response lands.
function applyMenuVisibilityToUI() {
  let allowed = state.allowedMenus;
  // RJ 2026-12-21: Reading Discrepancies is now a set of Readings Hub tabs - having either menu shows the Hub
  if (allowed && allowed.includes("readingdiscrepancies") && !allowed.includes("readingshub")) allowed = [...allowed, "readingshub"];
  // RJ 2026-11-18: "show only favorites" (Overview always kept)
  const favOnly = typeof favState !== "undefined" && favState.only && favState.favorites.length;
  $$(".nav-item[data-page]").forEach((btn) => {
    const p = btn.dataset.page;
    btn.hidden = (!!allowed && !allowed.includes(p)) || (favOnly && p !== "overview" && !favState.favorites.includes(p));
  });
  // If the page currently showing just got hidden out from under the
  // user (their role's config changed since this session started, or
  // they're mid-session when an admin saves a new config), jump to the
  // first still-visible page rather than leaving a page open with no way
  // to navigate away from it via the sidebar.
  if (allowed) {
    const activePage = $(".page.is-active")?.id?.replace("page-", "");
    if (activePage && !allowed.includes(activePage)) {
      const firstVisible = $$(".nav-item[data-page]").find((b) => !b.hidden);
      if (firstVisible) firstVisible.click();
    }
  }
}

async function refreshSidebarConnectionName() {
  try {
    const { connections } = await api("/api/config/connections");
    const active = connections.find((c) => c.is_active);
    $("#sidebar-conn-name").textContent = active ? active.name : "No connection configured";
  } catch (_) { /* not fatal - leave the placeholder text */ }
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const username = $("#login-username").value.trim();
  const password = $("#login-password").value;
  $("#login-error").hidden = true;
  try {
    const info = await api("/api/login", { method: "POST", body: { username, password } });
    state.username = info.username;
    state.role = info.role;
    state.mustChangePassword = info.must_change_password;
    state.allowedMenus = info.allowed_menus || null;
    showApp();
  } catch (err) {
    $("#login-error").textContent = err.message;
    $("#login-error").hidden = false;
  }
});

// RJ 2026-12-09: "also if main admin password is forgotten, allow users to reset it" - the code only
// lands in data\ on the PC running ScriptGen (web/auth.py start_admin_recovery / complete_admin_recovery).
function adminResetShow(on) {
  $("#login-form").hidden = on;
  $("#admin-reset-form").hidden = !on;
  $("#admin-reset-error").hidden = true;
  if (on) { $("#admin-reset-step1").hidden = false; $("#admin-reset-step2").hidden = true; }
}
function adminResetError(msg) {
  $("#admin-reset-error").textContent = msg;
  $("#admin-reset-error").hidden = !msg;
}
$("#login-forgot-link").addEventListener("click", () => adminResetShow(true));
$("#admin-reset-back").addEventListener("click", () => adminResetShow(false));
$("#admin-reset-send").addEventListener("click", async () => {
  adminResetError("");
  try {
    const r = await api("/api/admin-reset/start", { method: "POST", body: {} });
    $("#admin-reset-info").textContent = (r.opened
      ? "The reset code was opened in Notepad on this PC. "
      : (r.file ? `The reset code is in ${r.file} on the PC running ScriptGen. `
                : "The reset code was written on the PC that runs ScriptGen - ask whoever runs it to open data\\web_admin_password_reset.txt and read it to you. ")) +
      `It is valid for ${r.minutes} minutes and can be used once.`;
    if (r.admins && r.admins.length) $("#admin-reset-user").value = r.admins[0];
    $("#admin-reset-step1").hidden = true;
    $("#admin-reset-step2").hidden = false;
    $("#admin-reset-code").focus();
  } catch (err) { adminResetError(err.message); }
});
$("#admin-reset-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  adminResetError("");
  const pw = $("#admin-reset-new").value;
  if (pw !== $("#admin-reset-confirm").value) { adminResetError("New passwords don't match."); return; }
  try {
    const r = await api("/api/admin-reset/complete", { method: "POST", body: {
      code: $("#admin-reset-code").value, username: $("#admin-reset-user").value.trim(), new_password: pw } });
    $("#admin-reset-form").reset();
    adminResetShow(false);
    $("#login-username").value = r.username;
    $("#login-password").value = "";
    $("#login-password").focus();
    showToast(`Password reset for ${r.username} - sign in with the new password.`);
  } catch (err) { adminResetError(err.message); }
});

$("#force-password-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errorEl = $("#force-pw-error");
  errorEl.hidden = true;
  const oldPw = $("#force-pw-old").value;
  const newPw = $("#force-pw-new").value;
  const confirm = $("#force-pw-confirm").value;
  if (newPw !== confirm) {
    errorEl.textContent = "New passwords don't match.";
    errorEl.hidden = false;
    return;
  }
  try {
    await api("/api/account/change-password", { method: "POST", body: { old_password: oldPw, new_password: newPw } });
    state.mustChangePassword = false;
    $("#force-password-form").reset();
    showToast("Password updated.");
    showApp();
  } catch (err) {
    errorEl.textContent = err.message;
    errorEl.hidden = false;
  }
});

async function signOut() {
  await api("/api/logout", { method: "POST" });
  state.username = null;
  state.role = null;
  state.allowedMenus = null;
  $("#profile-menu").hidden = true;
  showLogin();
}
$("#sign-out-btn").addEventListener("click", signOut);

// Profile menu (top of the sidebar) - RJ 2026-10-04.
function profileMenuToggle(open) {
  const menu = $("#profile-menu");
  const show = open ?? menu.hidden;
  menu.hidden = !show;
  $("#profile-chip").setAttribute("aria-expanded", String(show));
}
$("#profile-chip").addEventListener("click", (e) => { e.stopPropagation(); profileMenuToggle(); });
document.addEventListener("click", (e) => { if (!e.target.closest("#profile-wrap")) profileMenuToggle(false); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") profileMenuToggle(false); });
$("#profile-signout-btn").addEventListener("click", signOut);
$("#profile-theme-btn").addEventListener("click", () => { profileMenuToggle(false); $("#theme-toggle-btn").click(); });
$("#profile-settings-btn").addEventListener("click", () => {
  profileMenuToggle(false);
  document.querySelector('.nav-item[data-page="settings"]')?.click();
});
$("#profile-password-btn").addEventListener("click", () => {
  profileMenuToggle(false);
  document.querySelector('.nav-item[data-page="settings"]')?.click();
  setTimeout(() => {
    const f = $("#change-password-form");
    f?.scrollIntoView({ behavior: "smooth", block: "center" });
    f?.querySelector("input")?.focus();
  }, 150);
});

// ---------------- Overview (home dashboard across every menu) ----------------
// RJ, 2026-09-23, verbatim: "for the whole scriptgen, create a dashboard
// for all our menu, bulk checker, diffdates, bill validator, etc.. i
// want a good dashboard with modern graphs, pie chart... also when the
// graph or dashboard is clicked it will redirect you to the
// details/menu." NOT the same page as "Dashboard" (data-page="dashboard"
// - that one profiles the CURRENT query result grid via _dashboardStats/
// loadDashboard below) - this is the new default landing page, one card
// per other menu plus two charts built from GET /api/overview/stats,
// reusing this file's existing canvas-chart helpers (drawBarChart,
// _categoricalColor, _chartTooltip) rather than a new charting library -
// see drawPieChart below for the one genuinely new chart type this adds.
// `group` is the sidebar menu each card belongs to (RJ: "i like it to be
// grouped base on the menu") - overviewRenderCards renders one section per
// distinct group, in the order groups first appear here, so Bill
// Issuance's 3 cases land together under one "Bill Issuance Validator"
// heading instead of reading as 3 cards flatly mixed with unrelated areas.
const OVERVIEW_CARDS = [
  {
    // RJ 2026-09-30: critical - shown first, red, pulsing when > 0.
    key: "unusualsanitary", icon: "🚨", label: "Sanitary · Unusual high Sanitary", color: "#ef4444",
    desc: "CRITICAL: Sanitary bill > 14,158 and higher than the Water bill — rebill ASAP.",
    page: "sanitarystatus", subAttr: "data-sst-sub", subValue: "highsan", group: "Critical", critical: true,   // RJ 2026-12-06 tab moved to Sanitary
  },
  {
    key: "wrongbill_case2", icon: "🚨", label: "Wrong Bill · Case 2 - % Distribution with metered secondary", color: "#ef4444",
    desc: "CRITICAL: % distribution primaries with a metered Secondary.",
    page: "wrongbill", subAttr: "data-wb-sub", subValue: "case2", group: "Critical", critical: true,
  },
  {
    key: "wrongbill_case3", icon: "🚨", label: "Sanitary · Sanitary 0 with water consumption", color: "#ef4444",
    desc: "CRITICAL: charging-tariff sanitary bill = 0 while water was consumed (current period).",
    page: "sanitarystatus", subAttr: "data-sst-sub", subValue: "san0", group: "Critical", critical: true,   // RJ 2026-12-06 tab moved to Sanitary
  },
  {
    key: "wrongbill_case4", icon: "🚨", label: "Wrong Bill · Case 4 - First bill regularized", color: "#ef4444",
    desc: "CRITICAL: first bill of a contracted service carrying a regularization concept (current period).",
    page: "wrongbill", subAttr: "data-wb-sub", subValue: "case4", group: "Critical", critical: true,
  },
  {
    // RJ 2026-12-06: "SUBSIDIZED Water but Sanitary is not subsidized ... it should be in critical dashboard but in Sanitary
    // menu" - Critical Overview card, opens the Sanitary menu's tab. Headline = accounts.
    key: "sanitarystatus_subsidy", icon: "🚨", label: "Sanitary · Subsidized water, sanitary not subsidized", color: "#ef4444",
    desc: "CRITICAL: water tariff W-D2 while its sanitary tariff is not W-SAN02 / W-SAN03 (RJ 2026-12-08 tariff rule).",
    page: "sanitarystatus", subAttr: "data-sst-sub", subValue: "subsidy", group: "Critical", critical: true,
  },
  {
    // RJ 2026-12-06: "can you check the other way around, water is not subsidized but sanitary is" (W-SAN02 zero tariff ignored).
    key: "sanitarystatus_subsidyrev", icon: "🚨", label: "Sanitary · Water not subsidized, sanitary subsidized", color: "#ef4444",
    desc: "CRITICAL: sanitary tariff W-SAN02 / W-SAN03 while its water tariff is not W-D2 (RJ 2026-12-08 tariff rule).",
    page: "sanitarystatus", subAttr: "data-sst-sub", subValue: "subsidyrev", group: "Critical", critical: true,
  },
  {
    key: "anomstats_billing", icon: "📈", label: "Open billing anomalies", color: "#f59e0b",
    desc: "GCCOM_ANOMALOUS pending + pending after batch (ESTAN00001 / ESTAN00009).",
    page: "anomalystats", subAttr: "data-as-kind", subValue: "billing", group: "Anomalies Statistics",
  },
  {
    key: "anomstats_reading", icon: "📈", label: "Open reading anomalies", color: "#ef4444",
    desc: "GCGT_RE_ANOMALOUS pending to resolve (1000ANMSTA).",
    page: "anomalystats", subAttr: "data-as-kind", subValue: "reading", group: "Anomalies Statistics",
  },
  {
    key: "dateanomaly", icon: "🩹", label: "DIFF DATES Anomaly", color: "#3b5bfd",
    desc: "Open billing/reading date anomalies system-wide.",
    page: "dateanomaly", subAttr: "data-da-sub", subValue: "detectall",
    group: "DIFF DATES Anomaly",
  },
  {
    key: "hierarchy", icon: "🗂️", label: "Hierarchy Analysis", color: "#8b5cf6",
    desc: "Pending primary measuring points awaiting review.",
    page: "hierarchy", subAttr: "data-hier-sub", subValue: "pending",
    group: "Hierarchy Analysis",
  },
  {
    // RJ 2026-12-01: Hierarchy Analysis tab 2 - headline = distribution readings created on a Main coupled MP (main on 1130)
    key: "hierarchy_coupleddist", icon: "🔗", label: "Distribution on Main coupled", color: "#8b5cf6",
    desc: "Distribution readings created while the MP was Main coupled, under a main on 1130 (difference billed to main).",
    page: "hierarchy", subAttr: "data-hier-sub", subValue: "coupleddist",
    group: "Hierarchy Analysis",
  },
  {
    key: "billissuance_case1", icon: "🧾", label: "Case 1", color: "#f59e0b",
    desc: "Rate bill matches: Stuck Bill + New Contract Match.",
    page: "billissuance", subAttr: "data-biss-sub", subValue: "case1",
    group: "Bill Issuance Validator",
  },
  {
    // RJ 2026-12-28 Case 1.5
    key: "billissuance_case15", icon: "🧾", label: "Case 1.5", color: "#f59e0b",
    desc: "Previous period held (waiting / invoicing) while the other service is waiting or generated up to 3 periods later.",
    page: "billissuance", subAttr: "data-biss-sub", subValue: "case15",
    group: "Bill Issuance Validator",
  },
  {
    key: "billissuance_case2", icon: "🧾", label: "Case 2", color: "#f59e0b",
    desc: "Terminated accounts needing a billing-period fix.",
    page: "billissuance", subAttr: "data-biss-sub", subValue: "case2",
    group: "Bill Issuance Validator",
  },
  {
    key: "billissuance_case3", icon: "🧾", label: "Case 3", color: "#f59e0b",
    desc: "Accounts flagged: all contract status, bills complete.",
    page: "billissuance", subAttr: "data-biss-sub", subValue: "case3",
    group: "Bill Issuance Validator",
  },
  {
    key: "billissuance_case4", icon: "🧾", label: "Case 4 - Unclassified", color: "#f59e0b",
    desc: "Accounts not in Case 1, 1.5, 2, 3 or 5.",
    page: "billissuance", subAttr: "data-biss-sub", subValue: "case4",
    group: "Bill Issuance Validator",
  },
  {
    // RJ 2026-11-08: Case 5 headline = held accounts; RJ 2026-12-06: + 5003 / 5004NOTEMP Temp Stop Dec26
    key: "billissuance_case5", icon: "🧾", label: "Case 5 - Temp Stop", color: "#f59e0b",
    desc: "Accounts held by a temp stop (5002 PCAL, 5003 / 5004 Dec26) on an Invoicing bill.",
    page: "billissuance", subAttr: "data-biss-sub", subValue: "case5",
    group: "Bill Issuance Validator",
  },  // ---- Billing anomalies (RJ 2026-10-01: "and all that we have created")
  {
    // RJ 2026-11-09: SR Quick FIX - system-wide sent-to-bill readings lower than previous
    key: "srquickfix_incbp", icon: "🛠️", label: "SR Incorrect Billing Period", color: "#ef4444",
    desc: "Accounts with sent-to-bill readings lower than previous and an Incorrect billing period anomaly on an unresolved SR.",
    page: "srquickfix", subAttr: "data-srq-sub", subValue: "incbp", group: "Service Requests",   // RJ 2026-12-09 merged menu
  },
  {
    // RJ 2026-11-18: MP Tools - input-driven (MP id / NISS), no count
    key: "mptools", icon: "🔌", label: "MP Tools - TMP Activate MP", color: "#14b8a6",
    desc: "Activate an inactive MP: readings in Calculated usage, MP + status history.",
    page: "mptools", group: "MP Tools", nocount: true,
  },
  {
    // RJ 2026-11-23: Reprocess EFTS - input-driven (ID_EFTS_INPUT), admin only, no count
    key: "reprocessefts", icon: "📨", label: "Reprocess EFTS", color: "#a78bfa",
    desc: "Re-send EFTS input messages through the SSH tunnel and see each result.",
    page: "reprocessefts", group: "Quick fixes", nocount: true,
  },
  {
    key: "incorrectbillingperiod", icon: "📅", label: "Incorrect Billing Period", color: "#ec4899",
    desc: "Anomalies with a wrong billing period.",
    page: "incorrectbillingperiod", group: "Billing anomalies",
  },
  {
    key: "doubleitb", icon: "👯", label: "DOUBLE ITB", color: "#ec4899",
    desc: "Anomalous items to bill with a billed twin (same headline as the page).",
    page: "doubleitb", group: "Billing anomalies",
  },
  {
    key: "wrongbilledconsumption", icon: "⚖️", label: "Wrong Billed Consumption", color: "#ec4899",
    desc: "Calc base vs ready usage, current period (heavy scan — run it on the page).",
    page: "wrongbilledconsumption", group: "Billing anomalies", nocount: true,
  },
  // ---- Hierarchy & readings
  {
    key: "wrongstuckhierarchy", icon: "🪜", label: "Wrong Stuck in Hierarchy ITB", color: "#8b5cf6",
    desc: "Billed primary with secondary items stuck.",
    page: "wrongstuckhierarchy", subAttr: "data-wsh-sub", subValue: "primary", group: "Hierarchy & readings",
  },
  {
    key: "wrongstuckhierarchy_sanitary", icon: "🪜", label: "Sanitary Stuck, Water Billed/Pending", color: "#8b5cf6",
    desc: "Sanitary item stuck while the Water item is billed or pending.",
    page: "wrongstuckhierarchy", subAttr: "data-wsh-sub", subValue: "sanitary", group: "Hierarchy & readings",
  },
  {
    key: "readingvalidation", icon: "📏", label: "Reading Validation/Modif", color: "#8b5cf6",
    desc: "Look up and correct readings by NISS / account.",
    page: "readingvalidation", group: "Hierarchy & readings", nocount: true,
  },
  // ---- TNB / disconnection - RJ 2026-11-25: both menus are now TNB Dashboard cases 3 and 4 (same counters)
  {
    key: "tnbcycledisc", icon: "📍", label: "TNB - Cycle vs Disconnection", color: "#38bdf8",
    desc: "Cycle + disconnection reading on the same date, at least one TNB.",
    page: "tnbdashboard", subAttr: "data-tnbd-sub", subValue: "cycledisc", group: "TNB Dashboard",
  },
  {
    key: "disconnectiontnb", icon: "⛔", label: "TNB - Disconnections", color: "#38bdf8",
    desc: "Disconnection readings in TNB with ready usage.",
    page: "tnbdashboard", subAttr: "data-tnbd-sub", subValue: "disctnb", group: "TNB Dashboard",
  },
  {
    key: "bulkchecker", icon: "📋", label: "Bulk Checker", color: "#10b981",
    desc: "Searches run from this workstation.",
    page: "bulkchecker", localValue: (s) => s.bulk_checker_search_count,
    group: "Bulk Checker",
  },
  {
    // RJ 2026-11-25: TNB Dashboard tab 1 - headline = the page's row count (TNB bills not transferred)
    key: "tnbdashboard_nottransferred", icon: "⚡", label: "TNB billed - debt not transferred", color: "#38bdf8",
    desc: "Solved TNB RCCS (Electricity / Water) whose source bill was never transferred to the destination account.",
    page: "tnbdashboard", subAttr: "data-tnbd-sub", subValue: "nottransferred", group: "TNB Dashboard",
  },
  {
    // RJ 2026-11-26: TNB Dashboard case 2 - TNB bills transferred to an account that is not the selected destination
    key: "tnbdashboard_wrongdest", icon: "⚡", label: "TNB transferred to wrong account", color: "#38bdf8",
    desc: "TNB debt transferred, but not to the RCCS's selected destination account.",
    page: "tnbdashboard", subAttr: "data-tnbd-sub", subValue: "wrongdest", group: "TNB Dashboard",
  },
  {
    // RJ 2026-12-09: TNB Case 8 "Account with Only cancelled contracted service for each offered service" - headline = accounts
    key: "tnbdashboard_onlycancelled", icon: "⚡", label: "Accounts with only cancelled contracts", color: "#38bdf8",
    desc: "Accounts whose contracts of a service (electricity, water, sanitary, rate) are all cancelled - per sector supply, created / cancelled.",
    page: "tnbdashboard", subAttr: "data-tnbd-sub", subValue: "onlycancelled", group: "TNB Dashboard",
  },
  {
    // RJ 2026-11-25: TNB Dashboard tab 2 - headline = RCCS whose only contracts on that service are Cancelled
    key: "tnbdashboard_cancelled", icon: "⚡", label: "TNB on cancelled contract", color: "#38bdf8",
    desc: "TNB RCCS whose account has only Cancelled contracts for that service.",
    page: "tnbdashboard", subAttr: "data-tnbd-sub", subValue: "cancelled", group: "TNB Dashboard",
  },
  {
    // RJ 2026-12-09: "for the menu of sanitary, add a new case, TNB Sanitary billed twice, usually same date, same amount"
    key: "sanitarystatus_tnbtwice", icon: "🧾", label: "TNB · Sanitary billed twice", color: "#38bdf8",
    desc: "Sanitary sector supplies with two live TNB bills on the same date (usually same amount) - pairs not credited yet.",
    page: "tnbdashboard", subAttr: "data-tnbd-sub", subValue: "sanitarytwice", group: "TNB Dashboard",
  },
  {
    // RJ 2026-12-06: Dunning - headline = disconnection work orders still open, generated in the last 7 days
    key: "dunning_open", icon: "🔌", label: "Dunning - disconnection WOs still open (7 days)", color: "#38bdf8",
    desc: "CSD disconnection work orders for non-payment generated in the last 7 days, not Resolved / Cancelled / Interrupted.",
    page: "dunning", subAttr: "data-dun-sub", subValue: "disconnection", group: "Dunning",
  },
  {
    // RJ 2026-12-20: Dunning - Termination due to non-payment tab, same headline
    key: "dunning_term_open", icon: "⛔", label: "Dunning - termination WOs still open (7 days)", color: "#38bdf8",
    desc: "Termination-due-to-non-payment work orders (FOCSD..28 / 41, NECSD, RNCSD, ROCSD..28) generated in the last 7 days, not Resolved / Cancelled / Interrupted.",
    page: "dunning", subAttr: "data-dun-sub", subValue: "termination", group: "Dunning",
  },
  {
    // RJ 2026-12-21: Anomalies Statistics - Known technical anomalies, variant 1 SANWATUSG
    key: "known_sanwatusg", icon: "💧", label: "Known anomaly - Water vs Sanitary consumption", color: "#38bdf8",
    desc: "Pending SANWATUSG anomalies: Sanitary item to bill whose consumption differs from the Water READY_USAGE - ready fix script.",
    page: "anomalystats", subAttr: "data-as-kind", subValue: "known", group: "Anomalies",
  },
  {
    // RJ 2026-12-21: Anomalies Statistics - Known technical anomalies, case 2 WATERNOTBI
    key: "known_waternotbi", icon: "🚰", label: "Known anomaly - SANITARY - H2O notbilled", color: "#0891b2",
    desc: "WATERNOTBI anomalies you can fix with a script now: release or cancel the Sanitary item and close the anomaly.",
    page: "anomalystats", subAttr: "data-as-kind", subValue: "known", group: "Anomalies",
  },
  {
    // RJ 2026-12-28 "2 cards, the 47 and the rest": the other pending WATERNOTBI anomalies
    key: "known_waterpending", icon: "⏳", label: "Known anomaly - WATERNOTBI, work needed first", color: "#0e7490",
    desc: "WATERNOTBI anomalies with no script yet: the Water has its own problem to solve first, with what to do.",
    page: "anomalystats", subAttr: "data-as-kind", subValue: "known", group: "Anomalies",
  },
  {
    // RJ 2026-12-21: Anomalies Statistics - Known technical anomalies, case 3 ERRTARIFF
    key: "known_errtariff", icon: "🏷️", label: "Known anomaly - Incorrect tariff (ERRTARIFF)", color: "#f97316",
    desc: "Pending ERRTARIFF (tariff vs RSC + exceptional tariff) with the billing-class check against the account's other services - read only.",
    page: "anomalystats", subAttr: "data-as-kind", subValue: "known", group: "Anomalies",
  },
  {
    // RJ 2026-12-10: Pending Bills - headline = Water / Electricity services with no bill (Round 2), January .. last month
    key: "pendingbills", icon: "⏳", label: "Pending Bills - services with no bill", color: "#f59e0b",
    desc: "Water / Electricity services with no bill on accounts still waiting for their notice (0015), January up to last month - and why.",
    page: "pendingbills", group: "Pending Bills",
  },
  {
    // RJ 2026-11-24: Sanitary Status tab 1 - headline = the page's row count
    key: "sanitarystatus_disccharged", icon: "🚱", label: "Sanitary · Disconnected, still charged", color: "#38bdf8",
    desc: "Premise disconnected from the sanitary network, service still on W-SAN01 Sanitary Charges.",
    page: "sanitarystatus", subAttr: "data-sst-sub", subValue: "disccharged", group: "Sanitary",
  },
  {
    // RJ 2026-12-06: Sanitary Status tab 2 - headline = the page's row count
    key: "sanitarystatus_waterterm", icon: "🚰", label: "Sanitary · Sanitary on, water terminated", color: "#38bdf8",
    desc: "Sanitary Active / Pending termination while the water on the same account and supply is terminated.",
    page: "sanitarystatus", subAttr: "data-sst-sub", subValue: "waterterm", group: "Sanitary",
  },
  {
    // RJ 2026-12-09 "merge pending SR and SR QUICK FIX" - now the Pending SRs tab of Service Requests
    key: "pendingsr", icon: "🎫", label: "Pending Service Request", color: "#ec4899",
    desc: "Open SRs (employees 10000000620 / 10000008456) with a JIRA comment.",
    page: "srquickfix", subAttr: "data-srq-sub", subValue: "pending", group: "Service Requests",
  },
  {
    key: "rebillingmonitor", icon: "🔁", label: "Rebilling Monitor", color: "#0ea5e9",
    desc: "Open rebilling activities - Pending / In process (the page's main tab).",
    page: "rebillingmonitor", subAttr: "data-rbm-sub", subValue: "open", group: "History",
  },
  {
    // RJ 2026-11-26: Rebilling Monitor tab 3 - headline = cases ready to fix (rebilled, action still pending)
    key: "rebillingmonitor_offlineerr", icon: "🔁", label: "Rebilling complete - offline task error", color: "#0ea5e9",
    desc: "RCCS / SR whose rebilling is Rebilled but the End Massive Rebilling action is still Pending.",
    page: "rebillingmonitor", subAttr: "data-rbm-sub", subValue: "offlineerr", group: "History",
  },
  {
    // RJ 2026-11-26: Rebilling Monitor tab 4 - headline = Disputed bills with the Lacks Data rebilling anomaly
    key: "rebillingmonitor_lacksdata", icon: "📅", label: "Rebilling anomaly - Lacks Data (bill date)", color: "#0ea5e9",
    desc: "Disputed bills with billing date = last billing date on an Anomalous (Lacks Data) or still Disputed rebilling line.",
    page: "rebillingmonitor", subAttr: "data-rbm-sub", subValue: "lacksdata", group: "History",
  },
  // RJ 2026-10-21: cards for the menus added after the Overview was built
  {
    key: "readingdiscrepancies", icon: "🔍", label: "Readings Hub - pending validation > 3 days", color: "#8b5cf6",
    desc: "Readings pending validation for more than 3 days (last 6 months).",
    page: "readingshub", subAttr: "data-rdisc-sub", subValue: "pending", group: "Hierarchy & readings",   // RJ 2026-12-21: now a Readings Hub tab
  },
  {
    // RJ 2026-12-09: "Ele Active reactive reading, 1 is sent to bill, 1 anomalous for the same period and sector supply,
    // same reading date. cycle reading" - headline = pairs
    key: "readingdiscrepancies_actreact", icon: "⚡", label: "Active / reactive - sent to bill vs anomalous", color: "#8b5cf6",
    desc: "Electricity cycle readings, same supply, period and date: one of active / reactive Sent to bill, the other Anomalous.",
    page: "readingshub", subAttr: "data-rdisc-sub", subValue: "actreact", group: "Hierarchy & readings",   // RJ 2026-12-21: now a Readings Hub tab
  },
  {
    key: "fixbillingcampaign", icon: "💳", label: "FIX BILLING CAMPAIGN 2026", color: "#10b981",
    desc: "Accounts with a /mobileapp/complaint request after 2026-10-16 that has a CreditAmount (all requests, EWA is info only).",
    page: "fixbillingcampaign", group: "Campaigns",
  },
  {
    // RJ 2026-11-04: = the Billing Statistics page headline (distinct accounts, Service bills, current period)
    key: "billingstats", icon: "💹", label: "Billing Statistics", color: "#6366f1",
    desc: "Accounts with an Invoiced Service bill in the current billing period (by today's date) - the page default.",
    page: "billingstats", group: "Statistics",
  },
  {
    key: "history", icon: "🕓", label: "Script History", color: "#06b6d4",
    desc: "Scripts generated/released, all tools combined.",
    page: "history", localValue: (s) => s.script_total,
    group: "History",
  },
];

// Clicks the sidebar nav button for `page` (same as a real user click -
// runs whatever page-specific load logic that click handler already
// does), then optionally clicks a sub-nav button inside it so the
// analyst lands on the exact case/tab the card was about, not just the
// page's own default sub-tab.
// RJ 2026-12-21: pages merged into another page keep working from old links (Pending Bills "fix in", reports, landing).
const SG_PAGE_ALIAS = { readingdiscrepancies: ["readingshub", "data-rdisc-sub", "pending"] };

function overviewNavigateTo(page, subAttr, subValue) {
  if (SG_PAGE_ALIAS[page]) { const a = SG_PAGE_ALIAS[page]; page = a[0]; if (!subAttr) { subAttr = a[1]; subValue = a[2]; } }
  const navBtn = document.querySelector(`.nav-item[data-page="${page}"]`);
  if (!navBtn) return;
  if (navBtn.hidden) { showToast("You don't have access to that page."); return; }
  navBtn.click();
  if (subAttr && subValue) {
    const subBtn = document.querySelector(`[${subAttr}="${subValue}"]`);
    if (subBtn) subBtn.click();
  }
}

// Live counts, filled card by card from /api/overview/count/{key}
// (RJ 2026-10-01: every menu on Overview - loaded in parallel, max 4 at a
// time, so one slow query never holds the others back).
// overviewLive[key]: undefined = loading, null = failed, number = count.
let overviewLive = {};
let overviewLiveErr = {};
let overviewGen = 0;

function overviewCardVisible(c) {
  const nav = document.querySelector(`.nav-item[data-page="${c.page}"]`);
  return !nav || !nav.hidden;
}

function overviewValueHtml(c, stats) {
  if (c.nocount) return `<span class="overview-card-value is-empty" title="Count runs on the page">Open</span>`;
  const value = c.localValue ? c.localValue(stats) : overviewLive[c.key];
  if (value === undefined && !c.localValue) return `<span class="overview-card-value is-empty overview-card-loading">…</span>`;
  if (value === null || value === undefined) {
    const err = overviewLiveErr[c.key];
    return `<span class="overview-card-value is-empty"${err ? ` title="${escapeHtml(err)}"` : ""}>—</span>`;
  }
  return `<span class="overview-card-value">${Number(value).toLocaleString()}</span>`;
}

// RJ 2026-12-08: "for all the dashboard, add an option to show them to the critical of the overview, just a tick box".
// Every count card has a "Critical" tick (per user, GET/PUT /api/account/critical-cards, web/critical_cards.py).
// Ticked = shown in the Critical group (red, pulsing when > 0); default-critical cards start ticked and can be unticked.
let overviewCrit = { added: [], removed: [], loaded: false };
let overviewLastStats = null;
const overviewCanTick = (c) => !c.nocount && !c.localValue;
function overviewIsCritical(c) {
  if (overviewCrit.removed.includes(c.key)) return false;
  return !!c.critical || overviewCrit.added.includes(c.key);
}
async function overviewLoadCrit() {
  if (overviewCrit.loaded) return;
  try { const r = await api("/api/account/critical-cards", { quiet: true }); overviewCrit = { added: r.added || [], removed: r.removed || [], loaded: true }; }
  catch (_) { overviewCrit.loaded = true; }
}
async function overviewSetCrit(key, on) {
  const c = OVERVIEW_CARDS.find((x) => x.key === key); if (!c) return;
  const added = new Set(overviewCrit.added), removed = new Set(overviewCrit.removed);
  added.delete(key); removed.delete(key);
  if (on && !c.critical) added.add(key);
  if (!on && c.critical) removed.add(key);
  overviewCrit.added = [...added]; overviewCrit.removed = [...removed];
  overviewRenderCards(overviewLastStats || {});
  try {
    const r = await api("/api/account/critical-cards", { method: "PUT", body: { added: overviewCrit.added, removed: overviewCrit.removed } });
    overviewCrit.added = r.added || []; overviewCrit.removed = r.removed || [];
    showToast(on ? `"${c.label}" is now in Critical.` : `"${c.label}" removed from Critical.`);
  } catch (err) { showToast(`Couldn't save: ${err.message}`, true); }
}

function overviewUpdateCard(c, stats) {
  const el = document.querySelector(`[data-overview-card="${c.key}"]`);
  if (!el) return;
  const top = el.querySelector(".overview-card-top");
  top.innerHTML = `<span class="overview-card-icon">${c.icon}</span>${overviewValueHtml(c, stats)}`;
  el.classList.toggle("is-alarm", overviewIsCritical(c) && Number(overviewLive[c.key]) > 0);
  window.navxRefresh?.();   // RJ 2026-11-18: sidebar badges + tab cards use the same counts
}

function overviewRenderCards(stats) {
  overviewLastStats = stats;
  const grid = $("#overview-cards");
  const groups = [{ name: "Critical", cards: [] }]; // Critical first, then first-appearance order from OVERVIEW_CARDS
  OVERVIEW_CARDS.filter(overviewCardVisible).forEach((c) => {
    const name = overviewIsCritical(c) ? "Critical" : (c.group === "Critical" ? "Critical - unticked" : c.group);
    let g = groups.find((x) => x.name === name);
    if (!g) { g = { name, cards: [] }; groups.push(g); }
    g.cards.push(c);
  });
  if (!groups[0].cards.length) groups.shift();
  grid.innerHTML = groups.map((g) => {
    const cardsHtml = g.cards.map((c) => {
      const valueHtml = overviewValueHtml(c, stats);
      const value = overviewLive[c.key];
      const crit = overviewIsCritical(c);
      // a card ticked into Critical keeps its menu name so it's clear where it comes from
      const label = crit && !c.critical && !String(c.label).toLowerCase().startsWith(String(c.group).toLowerCase()) ? `${c.group} · ${c.label}` : c.label;
      return (
        `<div class="overview-card-wrap">` +
        `<button type="button" class="overview-card${crit ? " overview-card-critical" : ""}${crit && Number(value) > 0 ? " is-alarm" : ""}" style="--overview-accent:${crit ? "#ef4444" : c.color}" data-overview-card="${c.key}">` +
        `<div class="overview-card-top"><span class="overview-card-icon">${c.icon}</span>${valueHtml}</div>` +
        `<div class="overview-card-label">${escapeHtml(label)}</div>` +
        `<div class="overview-card-desc">${escapeHtml(c.desc)}</div>` +
        `<div class="overview-card-go">Open →</div>` +
        `</button>` +
        (overviewCanTick(c) ? `<label class="overview-crit-tick" title="${crit ? "Shown in Critical - untick to put it back in its menu group" : "Show this card in Critical (red, alarm when > 0)"}">` +
          `<input type="checkbox" data-ov-crit="${escapeHtml(c.key)}"${crit ? " checked" : ""} /> Critical</label>` : "") +
        `</div>`
      );
    }).join("");
    return (
      `<div class="overview-group">` +
      `<h3 class="overview-group-title">${escapeHtml(g.name)}</h3>` +
      `<div class="overview-group-grid">${cardsHtml}</div>` +
      `</div>`
    );
  }).join("");
  OVERVIEW_CARDS.forEach((c) => {
    const el = grid.querySelector(`[data-overview-card="${c.key}"]`);
    if (el) el.addEventListener("click", () => overviewNavigateTo(c.page, c.subAttr, c.subValue));
  });
  grid.querySelectorAll("[data-ov-crit]").forEach((cb) => cb.addEventListener("change", () => overviewSetCrit(cb.dataset.ovCrit, cb.checked)));
}

// RJ: "i am more interested on the data not on the number of runs" - both
// charts below now plot the same live open-item counts the cards already
// show (stats.live, straight from each area's own query), NOT script_kind_
// counts/script_trend (those count how many times someone clicked
// Generate - a usage metric, not the actual backlog). script_kind_counts/
// script_trend are still returned by the API and still drive History's
// own page - just no longer charted here.
function overviewRenderPie(stats) {
  const canvas = $("#overview-pie-canvas");
  // One slice per Overview group (sum of its cards' live counts).
  const areas = [];
  OVERVIEW_CARDS.filter((c) => !c.localValue && !c.nocount && overviewCardVisible(c)).forEach((c) => {
    const v = overviewLive[c.key];
    if (v === null || v === undefined) return;
    let a = areas.find((x) => x.label === c.group);
    if (!a) { a = { label: c.group, value: 0, page: c.page, subAttr: c.subAttr, subValue: c.subValue }; areas.push(a); }
    a.value += Number(v) || 0;
  });

  const labels = areas.map((a) => a.label);
  const values = areas.map((a) => a.value);
  const onSliceClick = (label) => {
    const area = areas.find((a) => a.label === label);
    if (area) overviewNavigateTo(area.page, area.subAttr, area.subValue);
  };
  // RJ: "graphs and pie chart that are very modern like half moon loading" -
  // drawGaugeChart is the half-moon/speedometer variant (drop-in swap for
  // drawPieChart, same labels/values/options contract).
  drawGaugeChart(canvas, labels, values, { colors: labels.map((lab) => _categoricalColor(lab)), onSliceClick });

  const legendEl = $("#overview-pie-canvas-legend");
  if (!labels.length) {
    legendEl.innerHTML = `<span class="hint-text">${stats.has_connection ? "Loading counts…" : "No database connection yet."}</span>`;
    return;
  }
  legendEl.innerHTML = labels.map((lab, i) => `
    <span class="chart-legend-item" data-legend-label="${escapeHtml(lab)}">
      <span class="chart-legend-swatch" style="background:${_categoricalColor(lab)}"></span>${escapeHtml(lab)} (${values[i]})
    </span>
  `).join("");
  legendEl.querySelectorAll("[data-legend-label]").forEach((el) => {
    el.addEventListener("click", () => onSliceClick(el.dataset.legendLabel));
  });
}

function overviewRenderTrend(stats) {
  const canvas = $("#overview-trend-canvas");
  const live = overviewLive;
  const cases = [
    { label: "Case 1", value: live.billissuance_case1, subValue: "case1" },
    { label: "Case 1.5", value: live.billissuance_case15, subValue: "case15" },
    { label: "Case 2", value: live.billissuance_case2, subValue: "case2" },
    { label: "Case 3", value: live.billissuance_case3, subValue: "case3" },
    { label: "Case 4", value: live.billissuance_case4, subValue: "case4" },
  ].filter((c) => c.value !== null && c.value !== undefined);
  drawBarChart(canvas, cases.map((c) => c.label), cases.map((c) => c.value), {
    colors: cases.map((c) => _categoricalColor(c.label)),
    onBarClick: (label) => {
      const c = cases.find((x) => x.label === label);
      if (c) overviewNavigateTo("billissuance", "data-biss-sub", c.subValue);
    },
  });
}

async function loadOverview(fresh = false) {
  const grid = $("#overview-cards");
  const refreshBtn = $("#overview-refresh-btn");
  const wasEmpty = !grid.children.length;
  if (wasEmpty) grid.innerHTML = `<div class="overview-empty-state">Loading…</div>`;
  if (refreshBtn) { refreshBtn.disabled = true; refreshBtn.textContent = "🔄 Refreshing…"; }
  const gen = ++overviewGen;
  try {
    const [stats] = await Promise.all([api("/api/overview/stats"), overviewLoadCrit()]);
    $("#overview-connection-note").hidden = !!stats.has_connection;
    if (!stats.has_connection) {
      $("#overview-connection-note").textContent =
        "No database connection configured yet — connect one in Settings to see live counts.";
    }
    // Keep previous counts visible while refreshing; mark them loading only on first load.
    if (wasEmpty) { overviewLive = {}; overviewLiveErr = {}; }
    overviewRenderCards(stats);
    overviewRenderPie(stats);
    overviewRenderTrend(stats);
    if (stats.has_connection) {
      const queue = OVERVIEW_CARDS.filter((c) => !c.localValue && !c.nocount && overviewCardVisible(c));
      const worker = async () => {
        while (queue.length && gen === overviewGen) {
          const c = queue.shift();
          try {
            // RJ 2026-11-27: counts come from the server cache (10 min) unless Refresh was clicked
            const r = await api(`/api/overview/count/${encodeURIComponent(c.key)}${fresh ? "?fresh=1" : ""}`, { quiet: true });
            overviewLive[c.key] = r.count ?? null;
            if (r.error) overviewLiveErr[c.key] = r.error; else delete overviewLiveErr[c.key];
          } catch (err) {
            overviewLive[c.key] = null;
            overviewLiveErr[c.key] = err.message;
          }
          if (gen === overviewGen) overviewUpdateCard(c, stats);
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
      if (gen !== overviewGen) return;
      overviewRenderPie(stats);
      overviewRenderTrend(stats);
    }
    const lastUpdated = $("#overview-last-updated");
    if (lastUpdated) lastUpdated.textContent = `Updated ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    grid.innerHTML = `<div class="overview-empty-state">Couldn't load overview: ${escapeHtml(err.message || "unknown error")}</div>`;
  } finally {
    if (refreshBtn && gen === overviewGen) { refreshBtn.disabled = false; refreshBtn.textContent = "🔄 Refresh"; }
  }
}
$("#overview-refresh-btn")?.addEventListener("click", () => loadOverview(true));

// ---------------- Nav ----------------
$$(".nav-item[data-page]").forEach((btn) => {
  btn.addEventListener("click", () => {
    $$(".nav-item[data-page]").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    const page = btn.dataset.page;
    $$(".page").forEach((p) => p.classList.remove("is-active"));
    $(`#page-${page}`).classList.add("is-active");
    if (page === "overview") loadOverview();
    if (page === "history") loadHistory();
    if (page === "dashboard") loadDashboard();
    if (page === "ai") loadAIPage();
    if (page === "tools") loadToolsPage();
    if (page === "settings") loadSettingsPage();
    if (page === "dateanomaly") { daBatchRefreshRecentRuns(); daHistoryRefresh(); }
    if (page === "bulkchecker") bcOnPageShown();
    if (page === "wrongbilledconsumption") wbcOnPageShown();
    if (page === "wrongbill") wbOnPageShown();
    if (page === "sanitarystatus") sanLegacyOnPageShown();   // RJ 2026-12-06 (moved Wrong Bill cases 1 / 3)
  });
});

// RJ 2026-12-09: record every menu open (any .nav-item click, including the Overview-card / search jumps
// that call .click()) so the sidebar can learn this user's most-used menus.
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".nav-item[data-page]");
  if (btn) usageRecordVisit(btn.dataset.page);
});
// Settings > Startup: landing-page selector
document.getElementById("landing-mode")?.addEventListener("change", (e) => {
  const wrap = document.getElementById("landing-menu-wrap");
  if (wrap) wrap.hidden = e.target.value !== "menu";
});
document.getElementById("landing-save-btn")?.addEventListener("click", async () => {
  const mode = document.getElementById("landing-mode")?.value || "overview";
  const menu = document.getElementById("landing-menu")?.value || "";
  const out = document.getElementById("landing-result");
  try {
    const d = await api("/api/account/landing", { method: "PUT", body: { mode, menu } });
    usageState.landing = d;
    if (out) out.textContent = "Saved. It takes effect next time you sign in.";
  } catch (err) { if (out) out.textContent = err.message; }
});
document.addEventListener("click", (e) => { if (e.target.closest('.set-nav-btn[data-set="startup"]')) startupSync(); });

// ---------------- Date Anomaly: in-page sub-nav (Single/Batch/Detect All/History) ----------------
// A lighter-weight tab switch scoped inside #page-dateanomaly, same
// is-active toggling idiom as the top-level nav above but keyed off
// data-da-sub instead of data-page. Defaults to "single" (the markup's
// own initial is-active classes) since that's the most common starting
// point - investigating one NISS you already know about.
$$(".da-subnav-btn[data-da-sub]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.daSub;
    $$(".da-subnav-btn[data-da-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    $$(".da-subpage[data-da-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.daSub === sub));
    if (sub === "history") daHistoryRefresh();
    if (sub === "batch") daBatchRefreshRecentRuns();
  });
});

// ---------------- Theme toggle (light/dark content area) ----------------
(function initTheme() {
  let saved = null;
  try { saved = localStorage.getItem("scriptgen_theme"); } catch (_) { /* private mode etc. */ }
  if (saved === "dark") document.documentElement.setAttribute("data-theme", "dark");
})();

$("#theme-toggle-btn").addEventListener("click", () => {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  if (isDark) {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", "dark");
  }
  try { localStorage.setItem("scriptgen_theme", isDark ? "light" : "dark"); } catch (_) { /* ignore */ }
});

// ---------------- Sidebar collapse (reclaim horizontal space) ----------------
function applySidebarCollapseLabel(collapsed) {
  const btn = $("#sidebar-collapse-btn");
  if (!btn) return;
  btn.title = collapsed ? "Expand sidebar" : "Collapse sidebar";
}

(function initSidebarCollapse() {
  let saved = null;
  try { saved = localStorage.getItem("scriptgen_sidebar_collapsed"); } catch (_) { /* private mode etc. */ }
  const sidebar = $("#sidebar");
  if (saved === "1" && sidebar) sidebar.classList.add("is-collapsed");
  applySidebarCollapseLabel(saved === "1");
})();

$("#sidebar-collapse-btn").addEventListener("click", () => {
  const sidebar = $("#sidebar");
  const isCollapsed = sidebar.classList.toggle("is-collapsed");
  applySidebarCollapseLabel(isCollapsed);
  try { localStorage.setItem("scriptgen_sidebar_collapsed", isCollapsed ? "1" : "0"); } catch (_) { /* ignore */ }
});

function goToScriptPage() {
  $$(".nav-item[data-page]").forEach((b) => b.classList.toggle("is-active", b.dataset.page === "script"));
  $$(".page").forEach((p) => p.classList.remove("is-active"));
  $("#page-script").classList.add("is-active");
}

// ---------------- Connection status ----------------
async function refreshConnectionStatus() {
  const dot = $("#dot-db");
  const text = $("#db-status-text");
  dot.className = "status-dot is-pending";
  text.textContent = "Checking connection…";
  try {
    const status = await api("/api/connection/status");
    dot.className = "status-dot " + (status.connected ? "is-ok" : "is-bad");
    text.textContent = status.connected
      ? `Connected (${status.elapsed_ms.toFixed(0)} ms)`
      : status.message;
  } catch (err) {
    dot.className = "status-dot is-bad";
    text.textContent = "Status check failed.";
  }
  $("#dot-backend").className = "status-dot is-ok";
}

// ---------------- Recent queries ----------------
async function loadRecentQueries() {
  try {
    const data = await api("/api/query/recent");
    state.recentQueries = data.queries || [];
    renderRecentMenu();
  } catch (_) { /* not fatal */ }
}

function renderRecentMenu() {
  const menu = $("#recent-menu");
  menu.innerHTML = "";
  if (!state.recentQueries.length) {
    const item = document.createElement("div");
    item.className = "dropdown-item";
    item.textContent = "(no queries run yet)";
    menu.appendChild(item);
    return;
  }
  state.recentQueries.forEach((sql) => {
    const item = document.createElement("div");
    item.className = "dropdown-item";
    item.textContent = sql.replace(/\s+/g, " ");
    item.title = sql;
    item.addEventListener("click", () => {
      $("#sql-editor").value = sql;
      menu.hidden = true;
    });
    menu.appendChild(item);
  });
}

$("#recent-btn").addEventListener("click", () => {
  $("#recent-menu").hidden = !$("#recent-menu").hidden;
});
document.addEventListener("click", (e) => {
  if (!$("#recent-dropdown").contains(e.target)) $("#recent-menu").hidden = true;
});

// ---------------- Format query ----------------
$("#format-btn").addEventListener("click", async () => {
  const editor = $("#sql-editor");
  const current = editor.value;
  if (!current.trim()) return;
  try {
    const { sql } = await api("/api/query/format", { method: "POST", body: { sql: current } });
    if (sql.trim() === current.trim()) {
      showToast("Query already formatted.");
    } else {
      editor.value = sql;
      showToast("Query formatted.");
    }
  } catch (err) {
    showToast(err.message, true);
  }
});

// ---------------- Run query ----------------
$("#run-btn").addEventListener("click", runQuery);

async function runQuery() {
  const sql = $("#sql-editor").value.trim();
  if (!sql) return;
  const runBtn = $("#run-btn");
  runBtn.disabled = true;
  $("#query-status").textContent = "Running query…";
  try {
    const result = await api("/api/query/run", { method: "POST", body: { sql } });
    state.columns = result.columns;
    state.displayRows = result.display_rows;
    state.editedRows = result.display_rows.map((row) => row.slice());
    state.keyColumns = new Set();
    state.changedByRow = {};
    state.sourceSchema = result.source_schema;
    state.sourceTable = result.source_table;

    $("#target-schema").value = result.source_schema || "dbo";
    $("#target-table").value = result.source_table || "";

    $("#query-status").textContent =
      `${result.row_count} row(s) in ${result.elapsed_ms.toFixed(0)} ms.`;

    renderKeyChips();
    renderGrid();
    loadRecentQueries();
  } catch (err) {
    $("#query-status").textContent = "Query failed.";
    showToast(err.message, true);
  } finally {
    runBtn.disabled = false;
  }
}

document.addEventListener("keydown", (e) => {
  if (e.key === "F5") {
    e.preventDefault();
    runQuery();
  }
});

// ---------------- Key column chips ----------------
function renderKeyChips() {
  const row = $("#key-chip-row");
  row.innerHTML = "";
  state.columns.forEach((col) => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip" + (state.keyColumns.has(col) ? " is-selected" : "");
    chip.textContent = col;
    chip.addEventListener("click", () => {
      if (state.keyColumns.has(col)) state.keyColumns.delete(col);
      else state.keyColumns.add(col);
      renderKeyChips();
      refreshDiff();
    });
    row.appendChild(chip);
  });
}

$("#select-all-keys-btn").addEventListener("click", () => {
  state.keyColumns = new Set(state.columns);
  renderKeyChips();
  refreshDiff();
});
$("#clear-keys-btn").addEventListener("click", () => {
  state.keyColumns = new Set();
  renderKeyChips();
  refreshDiff();
});
$("#autodetect-key-btn").addEventListener("click", async () => {
  const schema = $("#target-schema").value.trim() || "dbo";
  const table = $("#target-table").value.trim();
  if (!table) { showToast("Set a target table first.", true); return; }
  try {
    const { key_columns } = await api("/api/keys/lookup", { method: "POST", body: { schema, table } });
    if (!key_columns.length) {
      showToast("No primary key found for that table - pick key column(s) by hand.", true);
      return;
    }
    state.keyColumns = new Set(key_columns);
    renderKeyChips();
    refreshDiff();
  } catch (err) {
    showToast(err.message, true);
  }
});

["target-schema", "target-table", "program-field"].forEach((id) => {
  $(`#${id}`).addEventListener("input", () => refreshDiff());
});

// ---------------- Grid ----------------
function renderGrid() {
  const thead = document.querySelector("#data-grid thead tr");
  const tbody = document.querySelector("#data-grid tbody");
  thead.innerHTML = '<th class="preview-col">🔗 SQL Preview</th><th>#</th>' +
    state.columns.map((c) => `<th>${escapeHtml(c)}</th>`).join("");

  tbody.innerHTML = "";
  state.editedRows.forEach((row, rowIndex) => {
    const tr = document.createElement("tr");
    tr.dataset.rowIndex = String(rowIndex);

    const previewTd = document.createElement("td");
    previewTd.className = "preview-col";
    previewTd.dataset.role = "preview";
    tr.appendChild(previewTd);

    const idxTd = document.createElement("td");
    idxTd.className = "row-idx";
    idxTd.textContent = String(rowIndex + 1);
    tr.appendChild(idxTd);

    row.forEach((val, colIndex) => {
      const td = document.createElement("td");
      td.textContent = val;
      td.contentEditable = "true";
      td.spellcheck = false;
      td.dataset.row = String(rowIndex);
      td.dataset.col = String(colIndex);
      td.addEventListener("blur", onCellEdited);
      td.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); td.blur(); }
      });
      tr.appendChild(td);
    });

    tbody.appendChild(tr);
  });
}

function onCellEdited(e) {
  const td = e.target;
  const rowIndex = Number(td.dataset.row);
  const colIndex = Number(td.dataset.col);
  state.editedRows[rowIndex][colIndex] = td.textContent;
  refreshDiff();
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

// ---------------- Diff / live preview (debounced) ----------------
let diffTimer = null;
function refreshDiff() {
  clearTimeout(diffTimer);
  diffTimer = setTimeout(doRefreshDiff, 180);
}

async function doRefreshDiff() {
  if (!state.columns.length) return;
  const body = {
    edited_rows: state.editedRows,
    key_columns: Array.from(state.keyColumns),
    schema: $("#target-schema").value.trim(),
    table: $("#target-table").value.trim(),
    program: $("#program-field").value.trim() || undefined,
  };
  try {
    const { changes } = await api("/api/grid/diff", { method: "POST", body });
    applyDiffToGrid(changes);
  } catch (err) {
    // A transient 400 (e.g. mid-edit row-length mismatch) isn't worth
    // surfacing to the user - the next edit event will settle it, same
    // spirit as the desktop app's ValueError-swallow in _refresh_grid_highlights.
  }
}

function applyDiffToGrid(changes) {
  state.changedByRow = {};
  changes.forEach((c) => { state.changedByRow[c.row_index] = c; });

  $$("#data-grid tbody tr").forEach((tr) => {
    const rowIndex = Number(tr.dataset.rowIndex);
    const change = state.changedByRow[rowIndex];
    tr.classList.toggle("row-is-changed", Boolean(change));
    const previewTd = tr.querySelector('[data-role="preview"]');
    previewTd.textContent = change ? change.preview_line : "";

    tr.querySelectorAll("td[data-col]").forEach((td) => {
      const colName = state.columns[Number(td.dataset.col)];
      const isChanged = change && change.changed_columns.includes(colName);
      td.classList.toggle("is-changed", Boolean(isChanged));
    });
  });
}

// ---------------- Script generation ----------------
async function generateScript(kind) {
  const table = $("#target-table").value.trim();
  if (!table) { showToast("Set a target table first.", true); return; }
  const body = {
    edited_rows: state.editedRows,
    key_columns: Array.from(state.keyColumns),
    schema: $("#target-schema").value.trim(),
    table,
    program: $("#program-field").value.trim() || undefined,
    kind,
  };
  try {
    const result = await api("/api/script/generate", { method: "POST", body });
    $("#script-title").textContent = kind === "rollback" ? "Rollback script" : "Generated script";
    $("#script-output").textContent = result.sql_text;
    $("#script-output").dataset.filename = kind === "rollback" ? "rollback_script.sql" : "update_script.sql";
    goToScriptPage();
    if (result.warning_count) {
      showToast(`Generated with ${result.warning_count} warning(s) - review before running.`, true);
    }
  } catch (err) {
    showToast(err.message, true);
  }
}

$("#generate-update-btn").addEventListener("click", () => generateScript("update"));
$("#generate-rollback-btn").addEventListener("click", () => generateScript("rollback"));

$("#copy-script-btn").addEventListener("click", async () => {
  const text = $("#script-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
});

$("#download-script-btn").addEventListener("click", () => {
  const text = $("#script-output").textContent;
  const filename = $("#script-output").dataset.filename || "script.sql";
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- History ----------------
async function loadHistory() {
  const status = $("#history-status");
  const tbody = document.querySelector("#history-table tbody");
  status.textContent = "Loading…";
  try {
    const mineOnly = !$("#history-team-toggle").checked;
    const { entries } = await api(`/api/history?mine_only=${mineOnly}`);
    renderHistory(entries);
    status.textContent = entries.length
      ? `${entries.length} script(s).`
      : "Nothing generated yet — go to Workspace and generate an Update or Rollback script.";
  } catch (err) {
    status.textContent = "Couldn't load history.";
    showToast(err.message, true);
  }
}

function renderHistory(entries) {
  const tbody = document.querySelector("#history-table tbody");
  tbody.innerHTML = "";
  entries.forEach((e) => {
    const tr = document.createElement("tr");
    const table = e.schema_name ? `${e.schema_name}.${e.table_name}` : e.table_name;
    tr.innerHTML = `
      <td>${escapeHtml(e.created_at_utc.slice(0, 16).replace("T", " "))}</td>
      <td>${escapeHtml(e.username)}</td>
      <td>${escapeHtml(HISTORY_KIND_LABELS[e.kind] || e.kind)}</td>
      <td>${escapeHtml(table)}</td>
      <td>${e.statement_count}</td>
      <td>${e.warning_count || ""}</td>
      <td>${escapeHtml(e.source)}</td>
      <td>${historyStateBadge(e)}</td>
      <td></td>
    `;
    const viewTd = tr.lastElementChild;
    const viewBtn = document.createElement("button");
    viewBtn.type = "button";
    viewBtn.className = "btn btn-pill-sm";
    viewBtn.textContent = "View";
    viewBtn.addEventListener("click", () => viewHistoryEntry(e.id));
    viewTd.appendChild(viewBtn);
    if (state.role !== "viewer" && (state.role === "admin" || e.username === state.username)) {
      const markBtn = document.createElement("button");
      markBtn.type = "button";
      markBtn.className = "btn btn-pill-sm";
      markBtn.style.marginLeft = "6px";
      markBtn.textContent = "Mark";
      markBtn.title = "Record that you ran this script (applied / verified, rows affected)";
      markBtn.addEventListener("click", () => markHistoryEntry(e));
      viewTd.appendChild(markBtn);
    }
    tbody.appendChild(tr);
  });
}

// RJ 2026-12-10: applied / verified audit trail (the person's own statement - ScriptGen never runs scripts)
function historyStateBadge(e) {
  if (!e.apply_state) return `<span class="hint-text">not marked</span>`;
  const label = e.apply_state === "verified" ? "✔ Verified" : "▶ Applied";
  const rows = e.rows_affected === null || e.rows_affected === undefined ? "" : ` · ${e.rows_affected} row(s)`;
  const who = `${e.applied_by || ""} ${String(e.applied_at_utc || "").slice(0, 16).replace("T", " ")} UTC`;
  const note = e.apply_note ? ` — ${e.apply_note}` : "";
  return `<span title="${escapeHtml(who + note)}"><strong>${label}</strong>${escapeHtml(rows)}</span>`;
}

async function markHistoryEntry(e) {
  const answer = window.prompt(
    `Script #${e.id} - type  applied,  verified  or  clear  (current: ${e.apply_state || "not marked"}):`,
    e.apply_state === "applied" ? "verified" : "applied");
  if (answer === null) return;
  const choice = answer.trim().toLowerCase();
  if (!["applied", "verified", "clear"].includes(choice)) {
    showToast("Type applied, verified or clear.", true);
    return;
  }
  let rows = null;
  let note = "";
  if (choice !== "clear") {
    const r = window.prompt("Rows affected (as SQL Server reported; leave empty if unknown):", e.rows_affected ?? "");
    if (r === null) return;
    if (r.trim() !== "") {
      rows = Number(r.trim());
      if (!Number.isInteger(rows) || rows < 0) { showToast("Rows affected must be a whole number.", true); return; }
    }
    const n = window.prompt("Optional note (ticket, environment...):", e.apply_note || "");
    if (n === null) return;
    note = n.trim();
  }
  try {
    await api(`/api/history/${e.id}/apply-state`, {
      method: "POST",
      body: { state: choice === "clear" ? null : choice, rows_affected: rows, note },
    });
    showToast(choice === "clear" ? "Mark cleared." : `Marked ${choice}.`);
    loadHistory();
  } catch (err) {
    showToast(err.message, true);
  }
}

// RJ 2026-10-09: readable names for every script kind (app/db/script_history.py)
const HISTORY_KIND_LABELS = {
  bulk_temp_termination: "Bulk Checker - temp termination",   // RJ 2026-12-08
  bulk_temp_termination_revert: "Bulk Checker - revert temp termination",
  update: "Workspace Update", rollback: "Rollback", date_anomaly_correction: "DIFF DATES",
  bill_issuance_correction: "Bill Issuance", incorrect_billing_period_correction: "Incorrect Billing Period",
  wrong_stuck_hierarchy_correction: "Wrong Stuck in Hierarchy", double_itb_fix: "DOUBLE ITB",
  high_sanitary_rebilling: "High Sanitary Rebilling", bill_issuance_release: "Bill Issuance Release",
  generated_rollback: "Rollback (generated)", reading_pending_validation_release: "Reading Discrepancies",
};

async function viewHistoryEntry(id) {
  try {
    const entry = await api(`/api/history/${id}`);
    $("#script-title").textContent =
      `History #${entry.id} — ${HISTORY_KIND_LABELS[entry.kind] || entry.kind} — ${entry.table_name} (${entry.created_at_utc.slice(0, 16).replace("T", " ")} UTC, ${entry.username})`;
    $("#script-output").textContent = entry.sql_text;
    $("#script-output").dataset.filename = `history_${entry.id}.sql`;
    goToScriptPage();
  } catch (err) {
    showToast(err.message, true);
  }
}

$("#history-refresh-btn").addEventListener("click", loadHistory);
$("#history-team-toggle").addEventListener("change", loadHistory);

// ---------------- Settings: connections + AI config ----------------
let _editingConnectionKey = null; // null = the form is in "Add" mode

async function loadSettingsPage() {
  const tasks = [];
  if (state.role === "admin") {
    tasks.push(refreshConnectionsTable(), refreshAIConfigForm(), refreshEmailSettingsForm(), refreshUsersTable(), refreshMenuAccessTable());
  }
  await Promise.all(tasks);
}

// ---------------- Menu Access (admin only) ----------------
// Lets an admin pick which sidebar pages each role sees - see web/
// menu_access.py's module docstring for why this is a visibility
// convenience layered on top of the existing role gates, not a second
// permission system. The table is rebuilt from the server's own
// {menus, access} response each time the Settings page loads (rather
// than assuming the DOM's checkbox state is still correct) so a change
// another admin made in a different session is never silently clobbered
// by a stale Save from this one.
let _menuAccessAdminRequired = "settings";

async function refreshMenuAccessTable() {
  try {
    const { menus, access, admin_required_menu } = await api("/api/config/menu-access");
    _menuAccessAdminRequired = admin_required_menu;
    const tbody = document.querySelector("#menu-access-table tbody");
    tbody.innerHTML = "";
    menus.forEach((menu) => {
      const tr = document.createElement("tr");
      const roleCell = (role) => {
        const locked = role === "admin" && menu.id === admin_required_menu;
        const checked = locked || (access[role] || []).includes(menu.id);
        const lockAttrs = locked ? ` disabled title="Admin must always keep this - otherwise no admin could get back here to fix it."` : "";
        return `<td><input type="checkbox" data-menu-role-cb data-menu-id="${escapeHtml(menu.id)}" data-role="${role}" ${checked ? "checked" : ""}${lockAttrs} /></td>`;
      };
      tr.innerHTML = `<td>${escapeHtml(menu.label)}</td>${roleCell("viewer")}${roleCell("editor")}${roleCell("admin")}`;
      tbody.appendChild(tr);
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

$("#menu-access-save-btn").addEventListener("click", async () => {
  const access = { viewer: [], editor: [], admin: [] };
  $$("#menu-access-table [data-menu-role-cb]").forEach((cb) => {
    // A disabled checkbox (the locked admin/settings cell) doesn't
    // participate in a form's values normally, but this isn't a <form> -
    // read .checked directly regardless of .disabled so the locked cell
    // still gets submitted as checked rather than silently dropping the
    // one entry the server-side guard requires.
    if (cb.checked) access[cb.dataset.role].push(cb.dataset.menuId);
  });
  try {
    await api("/api/config/menu-access", { method: "PUT", body: { access } });
    showToast("Menu access saved. Takes effect for each role's next login (or page refresh).");
  } catch (err) {
    showToast(err.message, true);
  }
});

// ---------------- My Account (self-service password change) ----------------
$("#change-password-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const resultEl = $("#cp-result");
  resultEl.textContent = "";
  const oldPw = $("#cp-old").value;
  const newPw = $("#cp-new").value;
  const confirmPw = $("#cp-confirm").value;
  if (newPw !== confirmPw) { resultEl.textContent = "New passwords don't match."; return; }
  try {
    await api("/api/account/change-password", { method: "POST", body: { old_password: oldPw, new_password: newPw } });
    $("#change-password-form").reset();
    showToast("Password changed.");
  } catch (err) {
    resultEl.textContent = err.message;
  }
});

// ---------------- Users (admin only) ----------------
const ROLE_LABELS = { viewer: "Viewer", editor: "Editor", admin: "Admin" };

async function refreshUsersTable() {
  try {
    const { users } = await api("/api/users");
    const tbody = document.querySelector("#users-table tbody");
    tbody.innerHTML = "";
    users.forEach((u) => {
      const tr = document.createElement("tr");
      const statusBadge = u.active
        ? '<span class="badge">Active</span>'
        : '<span class="hint-text">Deactivated</span>';
      const changeFlag = u.must_change_password ? " <span class=\"hint-text\">(must change password)</span>" : "";
      tr.innerHTML = `
        <td>${escapeHtml(u.username)}${changeFlag}</td>
        <td></td>
        <td>${statusBadge}</td>
        <td>${escapeHtml((u.created_at_utc || "").slice(0, 10))}</td>
        <td></td>
      `;
      const roleTd = tr.children[1];
      const roleSelect = document.createElement("select");
      roleSelect.className = "text-input text-input-sm";
      Object.entries(ROLE_LABELS).forEach(([value, label]) => {
        const opt = document.createElement("option");
        opt.value = value;
        opt.textContent = label;
        if (value === u.role) opt.selected = true;
        roleSelect.appendChild(opt);
      });
      roleSelect.disabled = u.username === state.username; // can't demote/promote yourself by accident
      roleSelect.addEventListener("change", async () => {
        try {
          await api(`/api/users/${encodeURIComponent(u.username)}/role`, { method: "PUT", body: { role: roleSelect.value } });
          showToast(`'${u.username}' is now ${ROLE_LABELS[roleSelect.value]}.`);
          refreshUsersTable();
        } catch (err) {
          showToast(err.message, true);
          refreshUsersTable();
        }
      });
      roleTd.appendChild(roleSelect);

      const actionsTd = tr.lastElementChild;
      const isSelf = u.username === state.username;

      const toggleBtn = document.createElement("button");
      toggleBtn.className = "row-action-btn";
      toggleBtn.textContent = u.active ? "Deactivate" : "Activate";
      toggleBtn.disabled = isSelf && u.active;
      toggleBtn.addEventListener("click", async () => {
        try {
          const action = u.active ? "deactivate" : "reactivate";
          await api(`/api/users/${encodeURIComponent(u.username)}/${action}`, { method: "POST" });
          showToast(`'${u.username}' ${u.active ? "deactivated" : "activated"}.`);
          refreshUsersTable();
        } catch (err) {
          showToast(err.message, true);
        }
      });
      actionsTd.appendChild(toggleBtn);

      const resetBtn = document.createElement("button");
      resetBtn.className = "row-action-btn";
      resetBtn.textContent = "Reset Password";
      resetBtn.addEventListener("click", async () => {
        const newPw = prompt(`New temporary password for '${u.username}' (min 8 characters):`);
        if (newPw === null) return;
        if (newPw.length < 8) { showToast("Password must be at least 8 characters.", true); return; }
        try {
          await api(`/api/users/${encodeURIComponent(u.username)}/reset-password`, { method: "POST", body: { new_password: newPw } });
          showToast(`Password reset for '${u.username}' - they'll be asked to change it on next login.`);
          refreshUsersTable();
        } catch (err) {
          showToast(err.message, true);
        }
      });
      actionsTd.appendChild(resetBtn);

      const deleteBtn = document.createElement("button");
      deleteBtn.className = "row-action-btn is-danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.disabled = isSelf;
      deleteBtn.addEventListener("click", async () => {
        if (!confirm(`Permanently delete user '${u.username}'? This can't be undone.`)) return;
        try {
          await api(`/api/users/${encodeURIComponent(u.username)}`, { method: "DELETE" });
          showToast(`'${u.username}' deleted.`);
          refreshUsersTable();
        } catch (err) {
          showToast(err.message, true);
        }
      });
      actionsTd.appendChild(deleteBtn);

      tbody.appendChild(tr);
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

$("#add-user-btn").addEventListener("click", () => { $("#user-form").hidden = false; });
$("#user-form-cancel-btn").addEventListener("click", () => { $("#user-form").hidden = true; $("#user-form").reset(); });

$("#user-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = {
    username: $("#user-username").value.trim(),
    password: $("#user-password").value,
    role: $("#user-role").value,
  };
  if (!body.username) { showToast("Enter a username.", true); return; }
  try {
    await api("/api/users", { method: "POST", body });
    showToast(`User '${body.username}' created.`);
    $("#user-form").hidden = true;
    $("#user-form").reset();
    refreshUsersTable();
  } catch (err) {
    showToast(err.message, true);
  }
});

async function refreshConnectionsTable() {
  try {
    const { connections } = await api("/api/config/connections");
    const tbody = document.querySelector("#connections-table tbody");
    tbody.innerHTML = "";
    connections.forEach((c) => {
      const tr = document.createElement("tr");
      tr.innerHTML = `
        <td>${escapeHtml(c.name)}</td>
        <td>${escapeHtml(c.server)}:${c.port}</td>
        <td>${escapeHtml(c.database || "(default)")}</td>
        <td>${escapeHtml(c.username)}</td>
        <td>${c.is_active ? '<span class="badge">Active</span>' : ""}</td>
        <td></td>
      `;
      const actionsTd = tr.lastElementChild;
      if (!c.is_active) {
        const activateBtn = document.createElement("button");
        activateBtn.className = "row-action-btn";
        activateBtn.textContent = "Set Active";
        activateBtn.addEventListener("click", () => activateConnection(c.key));
        actionsTd.appendChild(activateBtn);
      }
      const editBtn = document.createElement("button");
      editBtn.className = "row-action-btn";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => openConnectionForm(c));
      actionsTd.appendChild(editBtn);
      const deleteBtn = document.createElement("button");
      deleteBtn.className = "row-action-btn is-danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", () => deleteConnection(c.key, c.is_active));
      actionsTd.appendChild(deleteBtn);
      tbody.appendChild(tr);
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

async function activateConnection(key) {
  try {
    await api(`/api/config/connections/${encodeURIComponent(key)}/activate`, { method: "POST" });
    showToast("Active connection switched.");
    refreshConnectionsTable();
    refreshConnectionStatus();
    refreshSidebarConnectionName();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deleteConnection(key, isActive) {
  if (isActive) { showToast("Can't remove the active connection - switch to another one first.", true); return; }
  try {
    await api(`/api/config/connections/${encodeURIComponent(key)}`, { method: "DELETE" });
    showToast("Connection deleted.");
    refreshConnectionsTable();
  } catch (err) {
    showToast(err.message, true);
  }
}

function openConnectionForm(conn) {
  const form = $("#connection-form");
  form.hidden = false;
  $("#conn-test-result").textContent = "";
  if (conn) {
    _editingConnectionKey = conn.key;
    $("#connection-form-title").textContent = `Edit Connection — ${conn.name}`;
    $("#conn-name").value = conn.name;
    $("#conn-server").value = conn.server;
    $("#conn-port").value = conn.port;
    $("#conn-database").value = conn.database;
    $("#conn-username").value = conn.username;
    $("#conn-password").value = "";
    $("#conn-timeout").value = conn.timeout_seconds;
    $("#conn-notes").value = conn.notes;
  } else {
    _editingConnectionKey = null;
    $("#connection-form-title").textContent = "Add Connection";
    ["conn-name", "conn-server", "conn-database", "conn-username", "conn-password", "conn-notes"].forEach((id) => { $(`#${id}`).value = ""; });
    $("#conn-port").value = 1433;
    $("#conn-timeout").value = 10;
  }
}

$("#add-connection-btn").addEventListener("click", () => openConnectionForm(null));
$("#conn-cancel-btn").addEventListener("click", () => { $("#connection-form").hidden = true; });

function _connectionFormBody() {
  return {
    name: $("#conn-name").value.trim(),
    server: $("#conn-server").value.trim(),
    port: Number($("#conn-port").value) || 1433,
    database: $("#conn-database").value.trim(),
    username: $("#conn-username").value.trim(),
    password: $("#conn-password").value,
    timeout_seconds: Number($("#conn-timeout").value) || 10,
    notes: $("#conn-notes").value.trim(),
  };
}

$("#conn-test-btn").addEventListener("click", async () => {
  const resultEl = $("#conn-test-result");
  resultEl.textContent = "Testing…";
  try {
    const body = _editingConnectionKey
      ? { key: _editingConnectionKey, password: $("#conn-password").value }
      : _connectionFormBody();
    const result = await api("/api/config/connections/test", { method: "POST", body });
    resultEl.textContent = result.connected
      ? `✓ ${result.message} (${result.elapsed_ms.toFixed(0)} ms)`
      : `✗ ${result.message}`;
  } catch (err) {
    resultEl.textContent = `✗ ${err.message}`;
  }
});

$("#connection-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const body = _connectionFormBody();
  if (!body.name || !body.server) { showToast("Name and server are required.", true); return; }
  try {
    if (_editingConnectionKey) {
      await api(`/api/config/connections/${encodeURIComponent(_editingConnectionKey)}`, { method: "PUT", body });
      showToast("Connection updated.");
    } else {
      await api("/api/config/connections", { method: "POST", body });
      showToast("Connection added.");
    }
    $("#connection-form").hidden = true;
    refreshConnectionsTable();
    refreshConnectionStatus();
    refreshSidebarConnectionName();
  } catch (err) {
    showToast(err.message, true);
  }
});

async function refreshAIConfigForm() {
  try {
    const cfg = await api("/api/config/ai");
    $("#ai-model-field").value = cfg.model;
    $("#ai-enabled-checkbox").checked = cfg.enabled;
    $("#ai-key-field").value = "";
    $("#ai-key-field").placeholder = cfg.has_key ? "(leave blank to keep existing key)" : "(no key saved yet)";
    $("#ai-key-status-text").textContent = cfg.has_key ? (cfg.enabled ? "✓ Key saved, AI Assist enabled" : "Key saved, but disabled") : "✗ No key saved";
  } catch (err) {
    showToast(err.message, true);
  }
}

// ---------------- Email alerts (admin; RJ 2026-09-30) ----------------
async function refreshEmailSettingsForm() {
  try {
    const c = await api("/api/settings/email");
    $("#em-host").value = c.smtp_host || "";
    $("#em-port").value = c.smtp_port || 587;
    $("#em-username").value = c.username || "";
    $("#em-password").value = "";
    $("#em-password").placeholder = c.has_password ? "(saved — leave blank to keep)" : "(no password saved yet)";
    $("#em-from").value = c.from_addr || "";
    $("#em-recipients").value = (c.recipients || []).join("; ");
    $("#em-hour").value = c.send_hour ?? 7;
    $("#em-retry").value = c.retry_minutes ?? 15;
    $("#em-tls").checked = !!c.use_tls;
    $("#em-enabled").checked = !!c.alerts_enabled;
    $("#em-result").textContent = c.smtp_host ? "" : "Not configured yet.";
  } catch (err) {
    showToast(err.message, true);
  }
}
async function saveEmailSettings() {
  const body = {
    smtp_host: $("#em-host").value.trim(),
    smtp_port: Number($("#em-port").value) || 587,
    use_tls: $("#em-tls").checked,
    username: $("#em-username").value.trim(),
    password: $("#em-password").value || null,
    from_addr: $("#em-from").value.trim(),
    recipients: $("#em-recipients").value.split(/[;,\s]+/).map((s) => s.trim()).filter(Boolean),
    alerts_enabled: $("#em-enabled").checked,
    send_hour: Number($("#em-hour").value),
    retry_minutes: Number($("#em-retry").value) || 15,
  };
  await api("/api/settings/email", { method: "POST", body });
}
$("#em-save-btn").addEventListener("click", async () => {
  try {
    await saveEmailSettings();
    showToast("Email alert settings saved.");
    refreshEmailSettingsForm();
  } catch (err) {
    showToast(err.message, true);
  }
});
$("#em-test-btn").addEventListener("click", async () => {
  $("#em-result").textContent = "Saving + sending test…";
  try {
    await saveEmailSettings();
    const r = await api("/api/settings/email/test", { method: "POST" });
    $("#em-result").textContent = `✓ Test e-mail sent to ${(r.sent_to || []).join(", ")}`;
    refreshEmailSettingsForm();
  } catch (err) {
    $("#em-result").textContent = `✗ ${err.message}`;
  }
});

$("#ai-key-field").addEventListener("input", () => {
  if ($("#ai-key-field").value) $("#ai-enabled-checkbox").checked = true;
});

$("#ai-save-btn").addEventListener("click", async () => {
  const body = {
    model: $("#ai-model-field").value.trim() || "gemini-3.6-flash",
    api_key: $("#ai-key-field").value,
    enabled: $("#ai-enabled-checkbox").checked,
  };
  try {
    await api("/api/config/ai", { method: "POST", body });
    showToast("AI settings saved.");
    refreshAIConfigForm();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#ai-test-key-btn").addEventListener("click", async () => {
  const statusEl = $("#ai-key-status-text");
  statusEl.textContent = "Testing…";
  try {
    const body = { api_key: $("#ai-key-field").value, model: $("#ai-model-field").value.trim() };
    const result = await api("/api/config/ai/test", { method: "POST", body });
    statusEl.textContent = result.success ? "✓ Key works" : `✗ ${result.text}`;
  } catch (err) {
    statusEl.textContent = `✗ ${err.message}`;
  }
});

// ---------------- Tools: Saved Queries / Schema Validation / Snapshot Diff ----------------
async function loadToolsPage() {
  await Promise.all([refreshSavedQueriesTable(), refreshSnapshotSelects()]);
}

async function refreshSavedQueriesTable() {
  try {
    const { queries } = await api("/api/queries/saved");
    const tbody = document.querySelector("#saved-queries-table tbody");
    tbody.innerHTML = "";
    queries.forEach((q) => {
      const tr = document.createElement("tr");
      const preview = q.sql.replace(/\s+/g, " ");
      tr.innerHTML = `<td>${escapeHtml(q.name)}</td><td title="${escapeHtml(q.sql)}">${escapeHtml(preview.slice(0, 90))}${preview.length > 90 ? "…" : ""}</td><td></td>`;
      const actionsTd = tr.lastElementChild;
      const loadBtn = document.createElement("button");
      loadBtn.className = "row-action-btn";
      loadBtn.textContent = "Load";
      loadBtn.addEventListener("click", () => {
        $("#sql-editor").value = q.sql;
        $$(".nav-item[data-page]").forEach((b) => b.classList.toggle("is-active", b.dataset.page === "workspace"));
        $$(".page").forEach((p) => p.classList.remove("is-active"));
        $("#page-workspace").classList.add("is-active");
        showToast(`Loaded '${q.name}'.`);
      });
      const deleteBtn = document.createElement("button");
      deleteBtn.className = "row-action-btn is-danger";
      deleteBtn.textContent = "Delete";
      deleteBtn.disabled = state.role === "viewer";
      deleteBtn.addEventListener("click", async () => {
        await api(`/api/queries/saved/${encodeURIComponent(q.name)}`, { method: "DELETE" });
        refreshSavedQueriesTable();
      });
      actionsTd.appendChild(loadBtn);
      actionsTd.appendChild(deleteBtn);
      tbody.appendChild(tr);
    });
  } catch (err) {
    showToast(err.message, true);
  }
}

$("#save-query-btn").addEventListener("click", async () => {
  const name = $("#save-query-name").value.trim();
  const sql = $("#sql-editor").value.trim();
  if (!name || !sql) { showToast("Enter a name (the current Workspace query is used as-is).", true); return; }
  try {
    await api("/api/queries/saved", { method: "POST", body: { name, sql } });
    $("#save-query-name").value = "";
    showToast(`Saved '${name}'.`);
    refreshSavedQueriesTable();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#validate-schema-btn").addEventListener("click", async () => {
  const out = $("#schema-validate-output");
  out.classList.remove("is-error");
  out.textContent = "Validating…";
  try {
    const body = {
      schema: $("#target-schema").value.trim() || "dbo",
      table: $("#target-table").value.trim(),
      key_columns: Array.from(state.keyColumns),
    };
    const result = await api("/api/schema/validate", { method: "POST", body });
    if (!result.table_exists) {
      out.classList.add("is-error");
      out.textContent = `Table '${body.schema}.${body.table}' was not found.`;
    } else if (result.ok) {
      out.textContent = `✓ Looks good — every query and key column exists on ${body.schema}.${body.table}.` +
        (result.extra_table_columns.length ? `\n\nColumns on the table but not in your query (informational): ${result.extra_table_columns.join(", ")}` : "");
    } else {
      out.classList.add("is-error");
      let msg = `Problems found on ${body.schema}.${body.table}:`;
      if (result.missing_columns.length) msg += `\n- Query column(s) not on the table: ${result.missing_columns.join(", ")}`;
      if (result.missing_key_columns.length) msg += `\n- Key column(s) not on the table: ${result.missing_key_columns.join(", ")}`;
      out.textContent = msg;
    }
  } catch (err) {
    out.classList.add("is-error");
    out.textContent = err.message;
  }
});

let _snapshotsCache = [];

async function refreshSnapshotSelects() {
  try {
    const { snapshots } = await api("/api/snapshot/list");
    _snapshotsCache = snapshots;
    const opts = snapshots
      .map((s) => `<option value="${escapeHtml(s.snapshot_table)}">${escapeHtml(s.display_name)} · ${escapeHtml(s.created_at_utc.slice(0, 16).replace("T", " "))} · ${s.row_count} rows</option>`)
      .join("");
    $("#snapshot-a-select").innerHTML = opts;
    $("#snapshot-b-select").innerHTML = opts;
  } catch (err) {
    showToast(err.message, true);
  }
}

$("#snapshot-export-btn").addEventListener("click", async () => {
  const name = $("#snapshot-export-name").value.trim();
  if (!name) { showToast("Enter a name for the snapshot.", true); return; }
  try {
    await api("/api/snapshot/export", { method: "POST", body: { name } });
    $("#snapshot-export-name").value = "";
    showToast(`Exported snapshot '${name}'.`);
    refreshSnapshotSelects();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#snapshot-refresh-btn").addEventListener("click", refreshSnapshotSelects);

$("#snapshot-compare-btn").addEventListener("click", async () => {
  const snapA = $("#snapshot-a-select").value;
  const snapB = $("#snapshot-b-select").value;
  if (!snapA || !snapB) { showToast("Pick both an Older and a Newer snapshot first.", true); return; }
  const keyColumns = $("#snapshot-key-columns").value.split(",").map((s) => s.trim()).filter(Boolean);
  try {
    const result = await api("/api/snapshot/diff", { method: "POST", body: { snapshot_a: snapA, snapshot_b: snapB, key_columns: keyColumns } });
    renderSnapshotDiff(result);
  } catch (err) {
    showToast(err.message, true);
  }
});

function renderSnapshotDiff(result) {
  const tbody = document.querySelector("#snapshot-diff-table tbody");
  tbody.innerHTML = "";
  const keyText = (k) => Object.entries(k).map(([col, v]) => `${col}=${v}`).join(", ");
  [...result.added, ...result.removed, ...result.changed].forEach((row) => {
    const detail = row.cell_changes.map((c) => `${c.column}: ${c.old_value} → ${c.new_value}`).join("; ");
    const tr = document.createElement("tr");
    tr.innerHTML = `<td>${escapeHtml(keyText(row.key))}</td><td>${row.status}</td><td>${escapeHtml(detail)}</td>`;
    tbody.appendChild(tr);
  });
  let summary = `${result.added.length} added, ${result.removed.length} removed, ${result.changed.length} changed, ${result.unchanged_count} unchanged`;
  if (result.key_is_full_row) summary += " (no key column given - matched on the full row)";
  $("#snapshot-diff-summary").textContent = summary;
}

// ---------------- Date Anomaly page ----------------
// Web port of the desktop app's "🩹 Date Anomaly" tab - same 3-step
// Detect -> Resolve Bill Links -> Generate Correction Script flow. All
// state (which readings are anomalous, the correct date, the item/XML
// mapping) lives server-side per session (see web/session_store.py's
// DateAnomalyState) - this file only sends the NISS/threshold/program
// inputs and renders whatever comes back.
let daHasAnomalies = false;
let daHasCorrectDate = false;

function daSetResolveEnabled() {
  $("#da-resolve-btn").disabled = !(daHasAnomalies && daHasCorrectDate);
}

$("#da-detect-btn").addEventListener("click", async () => {
  const niss = $("#da-niss").value.trim();
  if (!niss) { showToast("Enter the NISS to investigate.", true); return; }
  const thresholdRaw = $("#da-threshold").value.trim();
  const threshold = thresholdRaw ? parseInt(thresholdRaw, 10) : 0;
  if (Number.isNaN(threshold)) { showToast("Billing period floor must be a whole number.", true); return; }

  // A fresh Detect invalidates anything already resolved/generated for a
  // previous NISS - same reasoning as the desktop app's _da_detect.
  daHasAnomalies = false;
  daHasCorrectDate = false;
  $("#da-resolve-btn").disabled = true;
  $("#da-generate-btn").disabled = true;
  $("#da-explain-ai-btn").disabled = true;
  $("#da-links-summary").textContent = "";
  $("#da-output").textContent = "No correction script generated yet — run Detect and Resolve Bill Links first.";
  const tbody = document.querySelector("#da-anomaly-table tbody");
  tbody.innerHTML = "";
  $("#da-summary").textContent = "Detecting…";
  $("#da-explanation").textContent = "";
  $("#da-explain-ai-output").textContent = "";

  try {
    const result = await api("/api/date-anomaly/detect", { method: "POST", body: { niss, threshold } });
    // Applies to every row, not per-row - the flag is NISS-level (do this
    // NISS's readings span more than one billing period), not per-reading.
    const multiPeriodClass = daRowClassForBillingPeriods(result.billing_period_count);
    result.rows.forEach((r) => {
      const tr = document.createElement("tr");
      tr.className = multiPeriodClass;
      if (multiPeriodClass) tr.title = `${result.billing_period_count} distinct billing periods detected for this NISS`;
      // RJ, 2026-09-13: "if not all cycle, i need to know if it contains
      // removal or not" - shows the actual GCGT_RE_READING_TYPE.DESCRIPTION
      // per reading (falls back to the bare TIPTL code if this reading's
      // type isn't in that lookup), with a non-cycle reading (r.is_cycle_reading
      // false - e.g. Removal, Reconnection) visually flagged so it's not
      // just buried in a plain list.
      const typeLabel = r.reading_type_desc || r.reading_type || "";
      const typeCell = r.is_cycle_reading
        ? escapeHtml(typeLabel)
        : `<span class="badge-noncycle" title="Non-cycle reading type - not Cycle/Direct Connection">${escapeHtml(typeLabel)}</span>`;
      tr.innerHTML = `<td>${escapeHtml(r.id_reading)}</td><td>${escapeHtml(r.id_billing_period)}</td><td>${escapeHtml(r.reading_date)}</td><td>${escapeHtml(r.read_status)}</td><td>${typeCell}</td>`;
      tbody.appendChild(tr);
    });

    let summary = `${result.rows.length} anomalous reading(s) found.`;
    if (result.account) summary += `  Account: ${result.account}.`;
    if (result.billing_period_count > 1) {
      summary += `  ⚠ ${result.billing_period_count} distinct billing periods detected for this NISS.`;
    }
    if (result.correct_date !== null) {
      summary += `  Correct date: ${result.correct_date}  (from ID_READING ${result.correct_date_reading}).`;
    } else {
      summary += "  No correctly-billed reading found above this threshold - can't determine the correct date.";
    }
    $("#da-summary").textContent = summary;
    $("#da-explanation").textContent = result.explanation || "";

    daHasAnomalies = result.rows.length > 0;
    daHasCorrectDate = result.correct_date !== null;
    daSetResolveEnabled();
    $("#da-explain-ai-btn").disabled = false;
    daHistoryRefresh();

    if (result.rows.length === 0) {
      showToast(`No anomalous readings found for NISS ${niss} above billing period ${threshold}.`, true);
    } else if (result.correct_date === null) {
      showToast("Anomalies found, but no correctly-billed reading exists above this threshold to source the date from.", true);
    }
  } catch (err) {
    $("#da-summary").textContent = "";
    showToast(err.message, true);
  }
});

$("#da-resolve-btn").addEventListener("click", async () => {
  $("#da-resolve-btn").disabled = true;
  $("#da-links-summary").textContent = "Resolving…";
  try {
    const result = await api("/api/date-anomaly/resolve", { method: "POST" });
    const itemsPhrase = result.total_items === result.distinct_items
      ? `${result.distinct_items} item-to-bill id(s)`
      : `${result.distinct_items} item-to-bill id(s) (${result.total_items} mapping row(s) - a reading can link to more than one)`;
    $("#da-links-summary").textContent =
      `${result.linked}/${result.total_readings} anomalous reading(s) linked to ${itemsPhrase}; ${result.xml_count} XML row(s) found; ` +
      `${result.item_status_count} item(s) to advance status; ${result.anomalous_count} item(s) with open anomalies to cancel.`;
    if (result.explanation) $("#da-explanation").textContent = result.explanation;
    // Viewers never get this re-enabled - see applyRolePermissionsToUI's
    // EDITOR_ONLY_IDS comment on why the real gate is server-side anyway.
    $("#da-generate-btn").disabled = state.role === "viewer";
  } catch (err) {
    $("#da-links-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    $("#da-resolve-btn").disabled = !(daHasAnomalies && daHasCorrectDate);
  }
});

$("#da-generate-btn").addEventListener("click", async () => {
  const program = $("#da-program").value.trim();
  if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
  try {
    const clean = $("#da-clean-toggle").checked;
    const lowest_billing_period_only = $("#da-lowest-period-toggle").checked;
    const result = await api("/api/date-anomaly/generate", { method: "POST", body: { program, clean, lowest_billing_period_only } });
    $("#da-output").textContent = result.sql_text;
    let msg = `Correction script generated: ${result.reading_count} reading, ${result.item_count} item, ${result.item_status_count} status-transition, ${result.xml_count} XML, ${result.anomalous_count} anomaly-cancel statement(s).`;
    if (result.scoped_to_lowest_period && result.billing_period_count > 1) msg += `  Scoped to the lowest of ${result.billing_period_count} billing periods.`;
    if (result.orphan_reading_count) msg += `  ${result.orphan_reading_count} non-cycle (TIPTL00011) reading(s) also reset.`;
    if (result.warnings.length) msg += `  ${result.warnings.length} warning(s) - see comments at the top of the script.`;
    showToast(msg);
    if (result.explanation) $("#da-explanation").textContent = result.explanation;
    daHistoryRefresh();
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#da-copy-btn").addEventListener("click", async () => {
  const text = $("#da-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Correction script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
});

// "Analyze with AI" - a Gemini second opinion on top of the deterministic
// #da-explanation text, pulled entirely from server-side session state
// (see web/server.py's date_anomaly_explain_ai), so no body is sent here.
$("#da-explain-ai-btn").addEventListener("click", async () => {
  const out = $("#da-explain-ai-output");
  out.classList.remove("is-error");
  out.textContent = "Asking AI Assist…";
  try {
    const result = await api("/api/date-anomaly/explain-ai", { method: "POST" });
    _renderAiOutput(out, result);  // shared helper, defined below - hoisted, safe to call here
  } catch (err) {
    out.textContent = err.message;
    out.classList.add("is-error");
  }
});

$("#da-download-btn").addEventListener("click", () => {
  const text = $("#da-output").textContent;
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "date_anomaly_correction.sql";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Date Anomaly page: Batch / Multi-NISS ----------------
// A batch runs on a background thread server-side (see web/batch_jobs.py)
// instead of inside one blocking request - a long NISS list against a
// real DB could take minutes. This section starts the job
// (/api/date-anomaly/batch/start), then polls
// GET /api/date-anomaly/batch/{job_id} every DA_BATCH_POLL_MS until it
// reaches a terminal status, updating the progress line + results table
// as results come in. daBatchPollTimer/daBatchCurrentJobId track the
// in-flight poll so navigating to another page (or starting a new run)
// can cancel the old poll loop without leaking timers - the background
// job itself keeps running server-side either way, and "Recent runs"
// (populated from /api/date-anomaly/batch/jobs) lets you reattach to it.
const DA_BATCH_POLL_MS = 1500;
const DA_BATCH_TERMINAL_STATUSES = new Set(["done", "cancelled", "failed"]);
let daBatchPollTimer = null;
let daBatchCurrentJobId = null;
// Separate from daBatchCurrentJobId, which is deliberately nulled out once
// a job reaches a terminal status (see daBatchRenderJob) to stop polling -
// this one stays set to whichever job was rendered LAST, so "Analyze with
// AI" keeps working after a run finishes, or after reattaching to a
// recent (already-finished) run from the dropdown below.
let daBatchLastJobId = null;

function daParseBatchNissList() {
  return $("#da-batch-niss").value
    .split(/[\n,]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const DA_BATCH_STATUS_LABEL = {
  ok: "✅ OK",
  no_anomalies: "— No anomalies",
  error: "❌ Error",
};

const DA_BATCH_JOB_STATUS_LABEL = {
  queued: "Queued…",
  running: "Running…",
  done: "Done",
  cancelled: "Cancelled",
  failed: "Failed",
};

function daBatchStopPolling() {
  if (daBatchPollTimer) { clearTimeout(daBatchPollTimer); daBatchPollTimer = null; }
}

function daBatchRenderResultsTable(results) {
  const tbody = document.querySelector("#da-batch-table tbody");
  tbody.innerHTML = "";
  results.forEach((r) => {
    const tr = document.createElement("tr");
    tr.className = daRowClassForBillingPeriods(r.billing_period_count);
    if (tr.className) tr.title = `${r.billing_period_count} distinct billing periods detected for this NISS`;
    const scopedNote = r.scoped_to_lowest_period && r.billing_period_count > 1
      ? ` <span title="Scoped to the lowest of ${r.billing_period_count} billing periods">🔽 lowest only</span>` : "";
    tr.innerHTML = `<td>${escapeHtml(r.niss)}</td><td>${DA_BATCH_STATUS_LABEL[r.status] || r.status}${r.error ? ` — ${escapeHtml(r.error)}` : ""}${scopedNote}</td><td>${r.reading_count}</td><td>${r.item_count}</td><td>${r.item_status_count}</td><td>${r.xml_count}</td><td>${r.anomalous_count}</td><td>${r.orphan_reading_count ?? 0}</td><td>${r.billing_period_count ?? ""}</td><td>${r.warning_count}</td>`;
    tbody.appendChild(tr);
  });
}

function daBatchSetRunningUI(isRunning) {
  $("#da-batch-run-btn").disabled = isRunning || state.role === "viewer";
  $("#da-batch-cancel-btn").hidden = !isRunning;
}

// Seconds since the job actually started running (job.started_at_utc,
// set by the background thread itself - distinct from created_at_utc,
// which is when it was merely queued) up to now (still running) or
// finished_at_utc (terminal) - the denominator for items/sec below.
function daBatchElapsedSeconds(job) {
  if (!job.started_at_utc) return null;
  const start = new Date(job.started_at_utc).getTime();
  const end = job.finished_at_utc ? new Date(job.finished_at_utc).getTime() : Date.now();
  return Math.max((end - start) / 1000, 0.001); // avoid a divide-by-zero flash right at start
}

// Processed/pending/percent/rate strip (RJ, 2026-09-13: "show how many
// processed and how many pending and percentage, with item per second
// processed") - a thin progress bar plus 4 compact KPI cards, both
// hidden until the job has actually started (a still-queued job has no
// started_at_utc yet, nothing meaningful to show).
function daBatchRenderProgress(job) {
  const track = $("#da-batch-progress-track");
  const kpiRow = $("#da-batch-progress-kpi-row");
  if (!job.started_at_utc || job.niss_total === 0) {
    track.hidden = true;
    kpiRow.hidden = true;
    $("#da-batch-progress-phase").hidden = true;
    return;
  }
  const pending = Math.max(job.niss_total - job.processed, 0);
  const percent = (job.processed / job.niss_total) * 100;
  const elapsed = daBatchElapsedSeconds(job);
  const rate = elapsed && job.processed > 0 ? job.processed / elapsed : 0;

  track.hidden = false;
  $("#da-batch-progress-fill").style.width = `${Math.min(percent, 100).toFixed(1)}%`;
  const running = !DA_BATCH_TERMINAL_STATUSES.has(job.status);
  track.classList.toggle("is-running", running);
  track.classList.toggle("is-done", !running);
  $("#da-batch-progress-pct").textContent = `${Math.floor(Math.min(percent, 100))}%  ·  ${job.processed} / ${job.niss_total}`;
  const phaseEl = $("#da-batch-progress-phase");
  phaseEl.hidden = !(running && job.phase);
  phaseEl.textContent = job.phase ? `⚙ ${job.phase}` : "";

  kpiRow.hidden = false;
  const cards = [
    ["Processed", job.processed],
    ["Pending", pending],
    ["Complete", `${percent.toFixed(1)}%`],
    ["Rate", rate > 0 ? `${rate.toFixed(2)}/sec` : "—"],
  ];
  kpiRow.innerHTML = cards.map(([label, value]) =>
    `<div class="kpi-card"><div class="kpi-value">${escapeHtml(String(value))}</div><div class="kpi-label">${escapeHtml(label)}</div></div>`
  ).join("");
}

async function daBatchRenderJob(job) {
  daBatchLastJobId = job.job_id;
  $("#da-batch-explain-ai-btn").disabled = job.results.length === 0;
  daBatchRenderResultsTable(job.results);
  daBatchRenderProgress(job);
  const label = DA_BATCH_JOB_STATUS_LABEL[job.status] || job.status;
  let summary = `${label} — ${job.processed}/${job.niss_total} NISS processed.`;
  if (job.error) summary += `  Job failed: ${job.error}`;
  $("#da-batch-summary").textContent = summary;
  const hasScript = job.combined_sql !== null && job.combined_sql !== undefined && job.combined_sql !== "";
  if (hasScript) {
    $("#da-batch-output").textContent = job.combined_sql;
  } else if (job.results.length === 0) {
    $("#da-batch-output").textContent = "Running…";
  }
  ["#da-batch-copy-btn", "#da-batch-copy-btn-2", "#da-batch-download-btn", "#da-batch-download-btn-2"].forEach((sel) => {
    const btn = $(sel);
    btn.disabled = !hasScript;
    btn.title = hasScript ? "" : "Run a batch first";
  });

  const isRunning = !DA_BATCH_TERMINAL_STATUSES.has(job.status);
  daBatchSetRunningUI(isRunning);

  if (isRunning) {
    daBatchPollTimer = setTimeout(() => daBatchPoll(job.job_id), DA_BATCH_POLL_MS);
    return;
  }

  // Terminal - stop polling and give a final toast.
  daBatchCurrentJobId = null;
  if (job.status === "done") {
    const okCount = job.results.filter((r) => r.status === "ok").length;
    const errCount = job.results.filter((r) => r.status === "error").length;
    showToast(`Batch complete: ${okCount}/${job.results.length} NISS corrected.`, errCount > 0);
  } else if (job.status === "cancelled") {
    showToast(`Batch cancelled after ${job.processed}/${job.niss_total} NISS.`, true);
  } else if (job.status === "failed") {
    showToast(`Batch failed: ${job.error || "unknown error"}`, true);
  }
  daBatchRefreshRecentRuns();
  daHistoryRefresh();
}

async function daBatchPoll(jobId) {
  if (jobId !== daBatchCurrentJobId) return; // a newer run superseded this poll loop
  try {
    const job = await api(`/api/date-anomaly/batch/${jobId}`);
    if (jobId !== daBatchCurrentJobId) return;
    await daBatchRenderJob(job);
  } catch (err) {
    if (jobId !== daBatchCurrentJobId) return;
    daBatchSetRunningUI(false);
    showToast(err.message, true);
  }
}

async function daBatchRefreshRecentRuns() {
  const select = $("#da-batch-recent");
  try {
    const { jobs } = await api("/api/date-anomaly/batch/jobs");
    const current = select.value;
    select.innerHTML = '<option value="">Recent runs…</option>';
    jobs.forEach((j) => {
      const opt = document.createElement("option");
      opt.value = j.job_id;
      const when = new Date(j.created_at_utc).toLocaleString();
      opt.textContent = `${when} — ${DA_BATCH_JOB_STATUS_LABEL[j.status] || j.status} (${j.processed}/${j.niss_total})`;
      select.appendChild(opt);
    });
    select.value = current;
  } catch (_) { /* not fatal - the dropdown just stays as-is */ }
}

// ---------------- Date Anomaly: Analysis History (card 5) ----------------

async function daHistoryRefresh() {
  const tbody = document.querySelector("#da-history-table tbody");
  try {
    const mineOnly = !$("#da-history-team-toggle").checked;
    const { entries } = await api(`/api/date-anomaly/history?mine_only=${mineOnly}`);
    tbody.innerHTML = "";
    $("#da-history-detail").textContent = "";
    entries.forEach((e) => {
      const tr = document.createElement("tr");
      tr.style.cursor = "pointer";
      tr.innerHTML = `
        <td>${escapeHtml(e.updated_at_utc.slice(0, 16).replace("T", " "))}</td>
        <td>${escapeHtml(e.niss)}</td>
        <td>${escapeHtml(e.username)}</td>
        <td>${escapeHtml(e.source)}</td>
        <td>${e.anomaly_count}</td>
        <td>${e.item_count ?? ""}</td>
        <td>${e.item_status_count ?? ""}</td>
        <td>${e.xml_count ?? ""}</td>
        <td>${e.anomalous_count ?? ""}</td>
        <td>${e.generated ? "✓" : ""}</td>
      `;
      tr.addEventListener("click", () => {
        $("#da-history-detail").textContent = e.explanation || "No explanation recorded for this analysis.";
      });
      tbody.appendChild(tr);
    });
  } catch (err) {
    // Not fatal - the rest of the Date Anomaly page still works without
    // history loading successfully.
    tbody.innerHTML = "";
  }
}

$("#da-history-refresh-btn").addEventListener("click", daHistoryRefresh);
$("#da-history-team-toggle").addEventListener("change", daHistoryRefresh);

// Shared by the Batch tab's own Run Batch button AND Detect All's
// "Generate Script for Selected" (see daCleanupGenerateViaBatch below) -
// factored out so Detect All can kick off a real batch run without
// simulating a button click or duplicating the start/poll wiring.
async function daBatchStartRun({ niss_list, threshold, program, clean, lowest_billing_period_only = false }) {
  daBatchStopPolling();
  daBatchSetRunningUI(true);
  $("#da-batch-summary").textContent = `Starting batch for ${niss_list.length} NISS…`;
  $("#da-batch-progress-track").hidden = true;
  $("#da-batch-progress-phase").hidden = true;
  $("#da-batch-progress-kpi-row").hidden = true;
  document.querySelector("#da-batch-table tbody").innerHTML = "";
  $("#da-batch-output").textContent = "Running…";
  $("#da-batch-explain-ai-btn").disabled = true;
  $("#da-batch-explain-ai-output").textContent = "";
  ["#da-batch-copy-btn", "#da-batch-copy-btn-2", "#da-batch-download-btn", "#da-batch-download-btn-2"].forEach((sel) => {
    const btn = $(sel);
    btn.disabled = true;
    btn.title = "Run a batch first";
  });

  try {
    const started = await api("/api/date-anomaly/batch/start", { method: "POST", body: { niss_list, threshold, program, clean, lowest_billing_period_only } });
    daBatchCurrentJobId = started.job_id;
    daBatchPoll(started.job_id);
    return true;
  } catch (err) {
    daBatchSetRunningUI(false);
    $("#da-batch-summary").textContent = "";
    $("#da-batch-output").textContent = "No batch run yet.";
    showToast(err.message, true);
    return false;
  }
}

$("#da-batch-run-btn").addEventListener("click", () => {
  const niss_list = daParseBatchNissList();
  if (!niss_list.length) { showToast("Enter at least one NISS (one per line, or comma-separated).", true); return; }
  const thresholdRaw = $("#da-batch-threshold").value.trim();
  const threshold = thresholdRaw ? parseInt(thresholdRaw, 10) : 0;
  if (Number.isNaN(threshold)) { showToast("Billing period floor must be a whole number.", true); return; }
  const program = $("#da-batch-program").value.trim();
  if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
  const clean = $("#da-batch-clean-toggle").checked;
  const lowest_billing_period_only = $("#da-batch-lowest-period-toggle").checked;
  daBatchStartRun({ niss_list, threshold, program, clean, lowest_billing_period_only });
});

$("#da-batch-cancel-btn").addEventListener("click", async () => {
  if (!daBatchCurrentJobId) return;
  try {
    await api(`/api/date-anomaly/batch/${daBatchCurrentJobId}/cancel`, { method: "POST" });
    showToast("Cancel requested - the batch will stop before its next NISS.");
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#da-batch-recent").addEventListener("change", () => {
  const jobId = $("#da-batch-recent").value;
  if (!jobId) return;
  daBatchStopPolling();
  daBatchCurrentJobId = jobId;
  $("#da-batch-explain-ai-output").textContent = "";
  daBatchPoll(jobId);
});

// Two identical-looking pairs of Copy/Download buttons exist for this one
// script: one up in the card header (same convention as every other
// script-output card in this app - Single NISS, Detect All), one right
// next to #da-batch-output itself. The header pair is easy to lose track
// of once the NISS list/threshold/Jira fields and the results table sit
// between it and the actual output below, especially on a long batch run -
// the second pair exists purely so "copy this" is never more than a
// glance away from the text being copied. Both call the same two
// functions so there's one source of truth for the copy/download logic.
async function daBatchCopyScript() {
  const text = $("#da-batch-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Batch script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
}

function daBatchDownloadScript() {
  const text = $("#da-batch-output").textContent;
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "date_anomaly_correction_batch.sql";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

["#da-batch-copy-btn", "#da-batch-copy-btn-2"].forEach((sel) => $(sel).addEventListener("click", daBatchCopyScript));
["#da-batch-download-btn", "#da-batch-download-btn-2"].forEach((sel) => $(sel).addEventListener("click", daBatchDownloadScript));

// "Analyze with AI" - summarizes the whole batch run (no per-row selection
// exists here, unlike Detect All) via daBatchLastJobId, which stays set
// after the job finishes even though daBatchCurrentJobId is nulled out to
// stop polling - see daBatchLastJobId's own comment above.
$("#da-batch-explain-ai-btn").addEventListener("click", async () => {
  if (!daBatchLastJobId) return;
  const out = $("#da-batch-explain-ai-output");
  out.classList.remove("is-error");
  out.textContent = "Asking AI Assist…";
  try {
    const result = await api(`/api/date-anomaly/batch/${daBatchLastJobId}/explain-ai`, { method: "POST" });
    _renderAiOutput(out, result);  // shared helper, defined below - hoisted, safe to call here
  } catch (err) {
    out.textContent = err.message;
    out.classList.add("is-error");
  }
});

// ---------------- Date Anomaly: Detect All / bulk cleanup (card 6) ----------------
// Unlike every other Date Anomaly workflow, this one is NISS-less and
// stateless: the analyst clicks Detect All, gets a system-wide list of
// open anomalies, checks the ones they want, and generates a script for
// just those - all client-side selection state, nothing kept server-side
// between requests (see web/server.py's date_anomaly_detect_all route
// docstring for why).
let daCleanupRows = [];       // last /detect-all response, keyed by array index
let daCleanupSelected = new Set(); // selected row indices - into daCleanupRows, NOT the filtered view
let daCleanupFilters = { offeredService: "", anomalousType: "", needsAdvance: "", allCycle: "", multiPeriod: "", search: "" };

function daCleanupTypeText(r) {
  // Prefer the description, prefix with the short code when both are
  // present (e.g. "26 — Diff Date System") - falls back to the raw type
  // id if neither lookup resolved. See web/server.py's date_anomaly_
  // detect_all docstring for why codes are still sent alongside text.
  const parts = [r.anomalous_type_code, r.anomalous_type_description].filter(Boolean);
  return parts.length ? parts.join(" — ") : (r.anomalous_type || "");
}

// Rows passing the current filter set - selection (daCleanupSelected)
// deliberately is NOT reset by filtering: a row checked, then hidden by a
// filter, stays checked (same convention as most filter+select UIs) - see
// the "Generate Cleanup Script" card's own hint text about this.
// RJ, 2026-09-15: "if i filter, i want to see how many rows filtered, do
// this also for all of the project." Shared helper used by every
// filterable table's own RenderTable() function (called on both a fresh
// detect AND every filter/search change, so this always reflects the
// current filter state) - blank when no filter is actually narrowing the
// rows, so the unfiltered case isn't cluttered with a redundant "N of N".
function renderFilteredCount(elId, shownCount, totalCount) {
  const el = $(elId);
  if (!el) return;
  el.textContent = (totalCount > 0 && shownCount < totalCount)
    ? `Showing ${shownCount} of ${totalCount} row(s) with current filters.`
    : "";
}

function daCleanupVisibleIndices(ignoreFilters = false) {
  return daCleanupRows
    .map((_, idx) => idx)
    .filter((idx) => {
      if (ignoreFilters) return true;
      const r = daCleanupRows[idx];
      if (daCleanupFilters.offeredService && (r.offered_service || "") !== daCleanupFilters.offeredService) return false;
      if (daCleanupFilters.anomalousType && daCleanupTypeText(r) !== daCleanupFilters.anomalousType) return false;
      if (daCleanupFilters.needsAdvance === "yes" && !r.needs_status_advance) return false;
      if (daCleanupFilters.needsAdvance === "no" && r.needs_status_advance) return false;
      // r.all_cycle can be true/false/null (null = unknown, e.g. the SQL
      // column wasn't there yet) - neither "Yes only" nor "No only" should
      // match a null, same as how a blank/unresolved lookup value doesn't
      // match a specific-value filter elsewhere on this page.
      if (daCleanupFilters.allCycle === "yes" && r.all_cycle !== true) return false;
      if (daCleanupFilters.allCycle === "no" && r.all_cycle !== false) return false;
      // RJ, 2026-09-13: "add cycle with removal, and cycle with
      // reconnection, or cycle with both removal and reconnection" - a
      // finer breakdown of the non-cycle composition than the plain
      // Yes/No above, keyed off r.non_cycle_reading_types (the comma-
      // separated description text from the query's STUFF/FOR XML
      // column - e.g. "Removal", "Reconnection", "Removal, Reconnection").
      // Substring match on the human-readable description, not a code,
      // since that's what this field actually carries.
      if (["removal", "reconnection", "both", "other"].includes(daCleanupFilters.allCycle)) {
        const types = (r.non_cycle_reading_types || "");
        const hasRemoval = types.includes("Removal");
        const hasReconnection = types.includes("Reconnection");
        if (daCleanupFilters.allCycle === "removal" && !(hasRemoval && !hasReconnection)) return false;
        if (daCleanupFilters.allCycle === "reconnection" && !(hasReconnection && !hasRemoval)) return false;
        if (daCleanupFilters.allCycle === "both" && !(hasRemoval && hasReconnection)) return false;
        if (daCleanupFilters.allCycle === "other" && (!types || hasRemoval || hasReconnection)) return false;
      }
      // billing_period_count can be null (see the field's own comment on
      // the /detect-all response shape) - neither option should match a
      // null, same "don't guess" stance as allCycle just above.
      if (daCleanupFilters.multiPeriod === "yes" && !(r.billing_period_count > 1)) return false;
      if (daCleanupFilters.multiPeriod === "no" && (r.billing_period_count == null || r.billing_period_count > 1)) return false;
      if (daCleanupFilters.search) {
        const needle = daCleanupFilters.search.trim().toLowerCase();
        if (needle) {
          const haystack = `${r.account || ""} ${r.supply || ""} ${r.id_item_to_bill || ""}`.toLowerCase();
          if (!haystack.includes(needle)) return false;
        }
      }
      return true;
    });
}

function daCleanupSetGenerateEnabled() {
  $("#da-cleanup-generate-btn").disabled = daCleanupSelected.size === 0 || state.role === "viewer";
  // Explain is deliberately single-row only - the AI prompt is built
  // around one item's context (account/supply/service/anomaly), not a
  // meaningful summary of an arbitrary multi-row selection.
  $("#da-cleanup-explain-btn").disabled = daCleanupSelected.size !== 1;
  if (daCleanupSelected.size !== 1) $("#da-cleanup-explain-output").textContent = "";

  // Both buttons start disabled with no rows checked, which reads as
  // "broken" without an explanation right next to them - this hint makes
  // the actual reason (and how to fix it) visible instead of a tooltip
  // that's easy to miss, and updates live as the selection changes.
  const hint = $("#da-cleanup-selection-hint");
  const n = daCleanupSelected.size;
  if (n === 0) {
    hint.textContent = "☝️ Check one or more rows in the table above to enable Generate — check exactly one to also enable Explain.";
  } else if (n === 1) {
    hint.textContent = "✅ 1 row selected — Generate and Explain are both enabled.";
  } else {
    hint.textContent = `✅ ${n} rows selected — Generate is enabled. Explain needs exactly 1 row selected.`;
  }
}

function daCleanupRenderTable() {
  const tbody = document.querySelector("#da-cleanup-table tbody");
  tbody.innerHTML = "";
  const visible = daCleanupVisibleIndices();
  renderFilteredCount("#da-cleanup-filtered-count", visible.length, daCleanupRows.length);
  visible.forEach((idx) => {
    const r = daCleanupRows[idx];
    const tr = document.createElement("tr");
    tr.className = daRowClassForBillingPeriods(r.billing_period_count);
    if (tr.className) tr.title = `${r.billing_period_count} distinct billing periods detected for this NISS`;
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = daCleanupSelected.has(idx);
    cb.addEventListener("change", () => {
      if (cb.checked) daCleanupSelected.add(idx); else daCleanupSelected.delete(idx);
      $("#da-cleanup-select-all").checked = visible.length > 0 && visible.every((i) => daCleanupSelected.has(i));
      daCleanupSetGenerateEnabled();
    });
    const cbTd = document.createElement("td");
    cbTd.appendChild(cb);
    tr.appendChild(cbTd);
    const statusText = r.anomalous_status_description || r.anomalous_status || "";
    // insertAdjacentHTML, NOT tr.innerHTML += - the latter re-serializes
    // and re-parses the WHOLE row (including the checkbox <td> appended
    // above), which silently destroys the checkbox's addEventListener
    // binding and resets its .checked property (a JS property, not a
    // reflected HTML attribute, so it doesn't survive the round-trip
    // through markup either) - the checkbox would still be visible but
    // permanently inert, exactly the "Generate/Explain never become
    // clickable" bug this comment is here to stop from recurring.
    // insertAdjacentHTML only parses and appends the NEW markup, leaving
    // the already-attached checkbox node untouched.
    tr.insertAdjacentHTML("beforeend", `
      <td>${escapeHtml(r.id_item_to_bill)}</td>
      <td>${escapeHtml(r.account ?? "")}</td>
      <td>${escapeHtml(r.supply ?? "")}</td>
      <td>${escapeHtml(r.offered_service ?? "")}</td>
      <td>${escapeHtml(r.contract_status ?? "")}</td>
      <td>${escapeHtml(daCleanupTypeText(r))}</td>
      <td>${escapeHtml(statusText)}</td>
      <td>${escapeHtml(r.item_status ?? "")}</td>
      <td>${r.needs_status_advance ? "Yes" : ""}</td>
      <td>${r.all_cycle === true ? "Yes" : r.all_cycle === false ? "No" : ""}</td>
      <td>${r.non_cycle_reading_types ? `<span class="badge-noncycle">${escapeHtml(r.non_cycle_reading_types)}</span>` : ""}</td>
      <td>${r.billing_period_count ?? ""}</td>
    `);
    // RJ 2026-10-07: same colour as the "still pending" KPI card.
    if (r.needs_status_advance && !tr.classList.contains("row-multi-period")) kpiRowTag(tr, "pending");
    tbody.appendChild(tr);
  });
  $("#da-cleanup-select-all").checked = visible.length > 0 && visible.every((i) => daCleanupSelected.has(i));
  daCleanupRenderDashboard(visible.map((idx) => daCleanupRows[idx]));
}

// ---------------- Detect All: filter dropdowns ----------------
// Populated from the FULL scan result (not the filtered view) each time a
// fresh Detect All completes, so switching one filter doesn't shrink the
// options available in the others.
function daCleanupPopulateFilterOptions() {
  const services = [...new Set(daCleanupRows.map((r) => r.offered_service).filter(Boolean))].sort();
  const types = [...new Set(daCleanupRows.map((r) => daCleanupTypeText(r)).filter(Boolean))].sort();
  const opt = (v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`;
  $("#da-cleanup-filter-service").innerHTML = `<option value="">All</option>` + services.map(opt).join("");
  $("#da-cleanup-filter-type").innerHTML = `<option value="">All</option>` + types.map(opt).join("");
  // Rebuilding innerHTML resets a <select>'s own selectedIndex, so
  // re-apply whatever's still in daCleanupFilters (relevant after the
  // silent post-generate rescan, which intentionally keeps filters set -
  // see daCleanupRunDetect) so the dropdown's displayed value doesn't
  // drift from what's actually being filtered.
  $("#da-cleanup-filter-service").value = daCleanupFilters.offeredService;
  $("#da-cleanup-filter-type").value = daCleanupFilters.anomalousType;
  $("#da-cleanup-filter-advance").value = daCleanupFilters.needsAdvance;
  $("#da-cleanup-filter-cycle").value = daCleanupFilters.allCycle;
  $("#da-cleanup-filter-multiperiod").value = daCleanupFilters.multiPeriod;
  $("#da-cleanup-filter-row").hidden = daCleanupRows.length === 0;
  $("#da-cleanup-chart-grid").hidden = daCleanupRows.length === 0;
  $("#da-cleanup-export-csv-btn").hidden = daCleanupRows.length === 0;
  $("#da-cleanup-export-xlsx-btn").hidden = daCleanupRows.length === 0;
  $("#da-cleanup-export-all-wrap").hidden = daCleanupRows.length === 0;
}

// Exports whatever's currently VISIBLE (i.e. filtered/searched), not the
// full scan - matches the export button living right next to the filter
// bar, and matches the #dashboard-export-csv-btn convention elsewhere on
// this page (build lines, Blob, temp <a download>, revoke).
$("#da-cleanup-export-csv-btn").addEventListener("click", () => {
  const exportAll = !!$("#da-cleanup-export-all")?.checked;
  const visible = daCleanupVisibleIndices(exportAll);
  if (!visible.length) return;
  const header = ["id_item_to_bill", "account", "supply", "offered_service", "contract_status", "anomalous_type", "anomalous_status", "item_status", "needs_status_advance", "all_cycle", "non_cycle_reading_types", "billing_period_count"];
  const lines = [header.join(",")];
  visible.forEach((idx) => {
    const r = daCleanupRows[idx];
    const row = [
      r.id_item_to_bill, r.account, r.supply, r.offered_service, r.contract_status,
      daCleanupTypeText(r), r.anomalous_status_description || r.anomalous_status || "",
      r.item_status, r.needs_status_advance ? "Yes" : "",
      r.all_cycle === true ? "Yes" : r.all_cycle === false ? "No" : "",
      r.non_cycle_reading_types ?? "",
      r.billing_period_count ?? "",
    ].map((v) => `"${String(v ?? "").replace(/"/g, '""')}"`);
    lines.push(row.join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = exportAll ? "detect_all_anomalies_all.csv" : "detect_all_anomalies.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// Excel counterpart to the CSV export above - same "whatever's currently
// visible" rows, same columns, but a browser can't write a real .xlsx
// binary on its own, so this one round-trips through the server
// (POST /api/date-anomaly/detect-all/export-xlsx, openpyxl-built) instead
// of building a Blob client-side like the CSV button does.
$("#da-cleanup-export-xlsx-btn").addEventListener("click", async () => {
  const exportAll = !!$("#da-cleanup-export-all")?.checked;
  const visible = daCleanupVisibleIndices(exportAll);
  if (!visible.length) return;
  const btn = $("#da-cleanup-export-xlsx-btn");
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Exporting…";
  try {
    const rows = visible.map((idx) => {
      const r = daCleanupRows[idx];
      return {
        id_item_to_bill: String(r.id_item_to_bill ?? ""),
        account: String(r.account ?? ""),
        supply: String(r.supply ?? ""),
        offered_service: String(r.offered_service ?? ""),
        contract_status: String(r.contract_status ?? ""),
        anomalous_type: daCleanupTypeText(r),
        anomalous_status: String(r.anomalous_status_description || r.anomalous_status || ""),
        item_status: String(r.item_status ?? ""),
        needs_status_advance: !!r.needs_status_advance,
        all_cycle: r.all_cycle === true || r.all_cycle === false ? r.all_cycle : null,
        non_cycle_reading_types: String(r.non_cycle_reading_types ?? ""),
        billing_period_count: r.billing_period_count ?? null,
      };
    });
    const resp = await fetch("/api/date-anomaly/detect-all/export-xlsx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows }),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || `Export failed (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = exportAll ? "detect_all_anomalies_all.xlsx" : "detect_all_anomalies.xlsx";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showToast(err.message || "Excel export failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

["#da-cleanup-filter-service", "#da-cleanup-filter-type", "#da-cleanup-filter-advance", "#da-cleanup-filter-cycle", "#da-cleanup-filter-multiperiod"].forEach((sel) => {
  $(sel).addEventListener("change", () => {
    daCleanupFilters = {
      ...daCleanupFilters,
      offeredService: $("#da-cleanup-filter-service").value,
      anomalousType: $("#da-cleanup-filter-type").value,
      needsAdvance: $("#da-cleanup-filter-advance").value,
      allCycle: $("#da-cleanup-filter-cycle").value,
      multiPeriod: $("#da-cleanup-filter-multiperiod").value,
    };
    daCleanupRenderTable();
  });
});

// Debounced (not by timer, just by the fact that typing fires this a lot) -
// input rather than change so results narrow live as the analyst types,
// which matters more here than on the dropdowns since a search box is
// meant to feel instant.
$("#da-cleanup-filter-search").addEventListener("input", () => {
  daCleanupFilters = { ...daCleanupFilters, search: $("#da-cleanup-filter-search").value };
  daCleanupRenderTable();
});

$("#da-cleanup-filter-clear-btn").addEventListener("click", () => {
  daCleanupFilters = { offeredService: "", anomalousType: "", needsAdvance: "", allCycle: "", multiPeriod: "", search: "" };
  ["#da-cleanup-filter-service", "#da-cleanup-filter-type", "#da-cleanup-filter-advance", "#da-cleanup-filter-cycle", "#da-cleanup-filter-multiperiod"].forEach((sel) => { $(sel).value = ""; });
  $("#da-cleanup-filter-search").value = "";
  daCleanupRenderTable();
});

// ---------------- Detect All: mini dashboard (KPI cards + 2 bar charts) --
// Deliberately reacts to the FILTERED view (rows passed in), not the full
// scan, so narrowing by offered service etc. immediately updates the
// summary too - filters and dashboard are one connected view, not two
// separate features bolted together. Reuses the Dashboard page's own
// .kpi-card markup and drawBarChart() canvas helper (one hue per chart,
// no library) rather than introducing new chart machinery.
function daCleanupRenderDashboard(rows) {
  const total = rows.length;
  const needsAdvance = rows.filter((r) => r.needs_status_advance).length;
  const distinctServices = new Set(rows.map((r) => r.offered_service).filter(Boolean)).size;
  const distinctAccounts = new Set(rows.map((r) => r.account).filter(Boolean)).size;

  const advanceActive = daCleanupFilters.needsAdvance === "yes";
  // "Needs status advance" (RJ, 2026-09-13: "not clear what that is") means
  // this item's GCCOM_ITEMS_TO_BILL.STATUS is still ITEM_STATUS_FROM
  // (STTOBILL00, "pending") and hasn't been moved to ITEM_STATUS_TO
  // (STTOBILL01) yet - see app/core/date_anomaly.py's Part 3 comment. The
  // Generate Cleanup Script button below does that move for whatever's
  // checked, so this count is "how many rows still need that one-time
  // status bump" - spelled out in the card label itself now instead of
  // relying on a hover tooltip nobody may notice.
  // hx dashboard (RJ 2026-09-27, app-wide redesign) - gauges are KPIs
  // only; the old clickable KPI row below stays in the DOM but hidden (its
  // "needs advance" filter is still on the filter row's own select).
  hxRenderDashboard("da-cleanup-dash", {
    gauges: total ? [
      { label: "Billing status still pending", count: needsAdvance, total, c1: "#f59e0b", c2: "#f97316",
        hint: "GCCOM_ITEMS_TO_BILL.STATUS still STTOBILL00 - not yet advanced to STTOBILL01" },
      { label: "All cycle readings", count: rows.filter((r) => r.all_cycle === true).length, total, c1: "#10b981", c2: "#22c55e" },
      { label: "More than one billing period", count: rows.filter((r) => Number(r.billing_period_count) > 1).length, total, c1: "#ef4444", c2: "#ec4899" },
    ] : [],
    tiles: [
      { icon: "🩹", label: "Anomalies shown", value: total.toLocaleString(), accent: true },
      { icon: "👤", label: "Distinct accounts", value: distinctAccounts.toLocaleString() },
      { icon: "🧩", label: "Offered services", value: distinctServices.toLocaleString() },
    ],
  });
  const advanceTitle = "Billing STATUS is still STTOBILL00 (“pending”) - hasn't been advanced to STTOBILL01 yet. Generate Cleanup Script does that for whatever's checked. Click to toggle this filter.";
  $("#da-cleanup-kpi-row").innerHTML = [
    ["Shown", total, false, ""],
    ["Billing status still pending (STTOBILL00)", needsAdvance, true, advanceTitle],
    ["Distinct offered services", distinctServices, false, ""],
    ["Distinct accounts", distinctAccounts, false, ""],
  ].map(([label, value, clickable, title]) =>
    `<div class="kpi-card${clickable ? " kpi-card-clickable" : ""}${clickable && advanceActive ? " is-active" : ""}"${clickable ? ` id="da-cleanup-kpi-advance" data-kpi="pending" title="${title}"` : ""}><div class="kpi-value">${value}</div><div class="kpi-label">${label}</div></div>`
  ).join("");

  const advanceCard = $("#da-cleanup-kpi-advance");
  if (advanceCard) {
    advanceCard.addEventListener("click", () => {
      daCleanupFilters = { ...daCleanupFilters, needsAdvance: advanceActive ? "" : "yes" };
      $("#da-cleanup-filter-advance").value = daCleanupFilters.needsAdvance;
      daCleanupRenderTable();
      $("#da-cleanup-table").scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  daCleanupDrawBreakdown("#da-cleanup-chart-service", rows, (r) => r.offered_service, "offeredService");
  daCleanupDrawBreakdown("#da-cleanup-chart-type", rows, daCleanupTypeText, "anomalousType");
}

// Top-8-plus-"Other" bar chart of how many rows fall under each distinct
// value of keyFn - capped so a service/type list with hundreds of
// distinct values doesn't render an unreadable wall of bars. filterKey
// names which daCleanupFilters field a bar click should set ("Other" and
// "(none)" are excluded from click-to-filter - see drawBarChart's
// onBarClick - since they don't map to one real filterable value.
function daCleanupDrawBreakdown(canvasSel, rows, keyFn, filterKey) {
  const canvas = $(canvasSel);
  const counts = new Map();
  rows.forEach((r) => {
    const key = keyFn(r) || "(none)";
    counts.set(key, (counts.get(key) || 0) + 1);
  });
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const top = entries.slice(0, 8);
  const otherCount = entries.slice(8).reduce((sum, [, n]) => sum + n, 0);
  if (otherCount > 0) top.push(["Other", otherCount]);
  if (!top.length) { _clearCanvas(canvas); return; }
  const labels = top.map(([k]) => k);
  const onBarClick = (label) => {
    if (label === "Other" || label === "(none)") {
      showToast(`"${label}" groups multiple values — use the dropdown filter above to narrow further.`);
      return;
    }
    daCleanupFilters = { ...daCleanupFilters, [filterKey]: label };
    $(filterKey === "offeredService" ? "#da-cleanup-filter-service" : "#da-cleanup-filter-type").value = label;
    daCleanupRenderTable();
    $("#da-cleanup-table").scrollIntoView({ behavior: "smooth", block: "center" });
  };
  drawBarChart(canvas, labels, top.map(([, n]) => n), {
    colors: labels.map((lab) => _categoricalColor(lab)),
    onBarClick,
  });

  const legendEl = $(`${canvasSel}-legend`);
  if (legendEl) {
    legendEl.innerHTML = labels.map((lab) => `
      <span class="chart-legend-item" data-legend-label="${escapeHtml(lab)}">
        <span class="chart-legend-swatch" style="background:${_categoricalColor(lab)}"></span>${escapeHtml(lab)}
      </span>
    `).join("");
    legendEl.querySelectorAll("[data-legend-label]").forEach((el) => {
      el.addEventListener("click", () => onBarClick(el.dataset.legendLabel));
    });
  }
}

// Shared by the Detect All button and the post-generate auto-refresh below
// (silent=true skips the "Scanning…" placeholder and toast-on-error, since
// the auto-refresh runs right after a success toast already fired and a
// stale scan just means "no rows to show below" - not something the
// analyst needs to be alerted about again).
async function daCleanupRunDetect({ silent = false } = {}) {
  if (!silent) $("#da-cleanup-summary").textContent = "Scanning…";
  daCleanupSelected = new Set();
  // A manual re-scan starts clean; the silent post-generate auto-rescan
  // deliberately KEEPS whatever filters were active, so the analyst's
  // narrowed-down view (e.g. one offered service) doesn't reset out from
  // under them right after they just used it to pick what to generate.
  if (!silent) {
    daCleanupFilters = { offeredService: "", anomalousType: "", needsAdvance: "", allCycle: "", multiPeriod: "", search: "" };
    ["#da-cleanup-filter-service", "#da-cleanup-filter-type", "#da-cleanup-filter-advance", "#da-cleanup-filter-cycle", "#da-cleanup-filter-multiperiod"].forEach((sel) => { $(sel).value = ""; });
    $("#da-cleanup-filter-search").value = "";
  }
  try {
    const { rows, possibly_truncated, limit } = await api("/api/date-anomaly/detect-all", { method: "POST" });
    daCleanupRows = rows;
    daCleanupPopulateFilterOptions();
    daCleanupRenderTable();
    let summary = rows.length
      ? `${rows.length} open anomaly/anomalies found.`
      : "No open Diff Date System anomalies found system-wide.";
    if (possibly_truncated) {
      summary += ` Showing the first ${limit} — there may be more; narrow this down or re-run after processing some.`;
    }
    $("#da-cleanup-summary").textContent = summary;
    daCleanupSetGenerateEnabled();
    return true;
  } catch (err) {
    if (!silent) {
      $("#da-cleanup-summary").textContent = "";
      showToast(err.message, true);
    }
    return false;
  }
}

$("#da-cleanup-detect-btn").addEventListener("click", () => daCleanupRunDetect());

$("#da-cleanup-select-all").addEventListener("change", (e) => {
  // Only the currently visible (filtered) rows - a filtered-out row's
  // selection state, checked or not, is left untouched by this control.
  const visible = daCleanupVisibleIndices();
  if (e.target.checked) visible.forEach((idx) => daCleanupSelected.add(idx));
  else visible.forEach((idx) => daCleanupSelected.delete(idx));
  daCleanupRenderTable();
  daCleanupSetGenerateEnabled();
});

// "Generate Script for Selected" used to call /api/date-anomaly/detect-
// all/generate, which only emits the narrow STATUS-advance + anomaly-
// cancel script (build_cleanup_script) - deliberately, since that route
// has no NISS to run the full Detect->Resolve->Generate pipeline against,
// only item-to-bill ids. Per explicit user request ("i want it to do the
// original, fix all"), this now instead runs the SAME full correction as
// Single NISS / Batch (READING_PREV_DATE, INI_DATE, XML_TO_BILL, STATUS,
// GCCOM_ANOMALOUS cancel) by delegating to the Batch pipeline: each
// selected row's own SUPPLY/NISS (already present from the detect-all
// query's billing-service enrichment join) is collected into a NISS list
// and handed to daBatchStartRun - reuses the already-built, already-
// tested batch job machinery rather than duplicating it, and the analyst
// lands on the Batch tab to watch it run/poll exactly like a normal batch.
// The old narrow route/build_cleanup_script still exist server-side
// (unused by this button now) in case a future round wants a
// "bookkeeping only" quick-cleanup option back.
$("#da-cleanup-generate-btn").addEventListener("click", async () => {
  const program = $("#da-cleanup-program").value.trim();
  if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
  const clean = $("#da-cleanup-clean-toggle").checked;
  const lowest_billing_period_only = $("#da-cleanup-lowest-period-toggle").checked;

  const selectedRows = [...daCleanupSelected].map((idx) => daCleanupRows[idx]);
  const withNiss = selectedRows.filter((r) => (r.supply || "").trim());
  const skipped = selectedRows.length - withNiss.length;
  if (!withNiss.length) {
    showToast("None of the selected rows have a known Supply/NISS - can't run the full correction without one.", true);
    return;
  }
  // Dedup NISS, preserving first-seen order - the same NISS can show up
  // more than once if it has multiple open anomalies selected.
  const niss_list = [...new Set(withNiss.map((r) => r.supply.trim()))];

  // Switch to the Batch tab and populate it exactly like a manual batch
  // run would be - so what's about to happen (and its results) is visible
  // in the same place Batch results always show up, not hidden behind a
  // Detect All button click.
  document.querySelector('.da-subnav-btn[data-da-sub="batch"]').click();
  $("#da-batch-niss").value = niss_list.join("\n");
  $("#da-batch-threshold").value = "0";
  $("#da-batch-program").value = program;
  $("#da-batch-clean-toggle").checked = clean;
  $("#da-batch-lowest-period-toggle").checked = lowest_billing_period_only;

  showToast(
    skipped > 0
      ? `Running the full correction for ${niss_list.length} NISS (${skipped} selected row(s) skipped - no Supply/NISS known).`
      : `Running the full correction for ${niss_list.length} NISS…`
  );
  await daBatchStartRun({ niss_list, threshold: 0, program, clean, lowest_billing_period_only });
});

$("#da-cleanup-explain-btn").addEventListener("click", async () => {
  // Button is only enabled when daCleanupSelected.size === 1 (see
  // daCleanupSetGenerateEnabled), so this is safe without a re-check -
  // but guard anyway in case a stray click races a selection change.
  if (daCleanupSelected.size !== 1) return;
  const row = daCleanupRows[[...daCleanupSelected][0]];
  const out = $("#da-cleanup-explain-output");
  out.textContent = "Asking AI Assist…";
  out.classList.remove("is-error");
  try {
    const result = await api("/api/date-anomaly/detect-all/explain", { method: "POST", body: row });
    _renderAiOutput(out, result);  // shared helper, defined below - hoisted, safe to call here
  } catch (err) {
    out.textContent = err.message;
    out.classList.add("is-error");
  }
});

$("#da-cleanup-copy-btn").addEventListener("click", async () => {
  const text = $("#da-cleanup-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Cleanup script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
});

$("#da-cleanup-download-btn").addEventListener("click", () => {
  const text = $("#da-cleanup-output").textContent;
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "date_anomaly_bulk_cleanup.sql";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- AI Assist page ----------------
async function loadAIPage() {
  try {
    const cfg = await api("/api/config/ai");
    $("#ai-not-configured").hidden = cfg.enabled && cfg.has_key;
  } catch (_) { /* not fatal */ }
}

$("#ai-goto-settings-link").addEventListener("click", (e) => {
  e.preventDefault();
  $$(".nav-item[data-page]").forEach((b) => b.classList.toggle("is-active", b.dataset.page === "settings"));
  $$(".page").forEach((p) => p.classList.remove("is-active"));
  $("#page-settings").classList.add("is-active");
  loadSettingsPage();
});

let _lastAiExtractedSql = "";

function _renderAiOutput(el, result) {
  el.classList.toggle("is-error", !result.success);
  el.textContent = result.text;
}

async function _runAiAction(path, body, outputEl, showApply) {
  outputEl.classList.remove("is-error");
  outputEl.textContent = "Thinking…";
  $("#ai-apply-row").hidden = true;
  try {
    const result = await api(path, { method: "POST", body });
    _renderAiOutput(outputEl, result);
    if (showApply && result.success && result.extracted_sql) {
      _lastAiExtractedSql = result.extracted_sql;
      $("#ai-apply-row").hidden = false;
    }
  } catch (err) {
    outputEl.classList.add("is-error");
    outputEl.textContent = err.message;
  }
}

$("#ai-suggest-btn").addEventListener("click", () => {
  const sql = $("#sql-editor").value;
  const intent = $("#ai-intent-field").value.trim() || "improve this query";
  _runAiAction("/api/ai/suggest", { sql, intent }, $("#ai-main-output"), true);
});
$("#ai-optimize-btn").addEventListener("click", () => {
  _runAiAction("/api/ai/optimize", { sql: $("#sql-editor").value }, $("#ai-main-output"), true);
});
$("#ai-explain-btn").addEventListener("click", () => {
  _runAiAction("/api/ai/explain", { sql: $("#sql-editor").value }, $("#ai-main-output"), false);
});
$("#ai-apply-btn").addEventListener("click", () => {
  if (!_lastAiExtractedSql) return;
  $("#sql-editor").value = _lastAiExtractedSql;
  showToast("Applied to Workspace query.");
});

$("#ai-where-btn").addEventListener("click", async () => {
  const request = $("#ai-where-field").value.trim();
  if (!request) { showToast("Describe the rows you want first.", true); return; }
  await _runAiAction("/api/ai/nl_where", { request }, $("#ai-where-output"), false);
});

// ---------------- Script page: AI Pre-Flight Review ----------------
$("#ai-review-btn").addEventListener("click", async () => {
  const text = $("#script-output").textContent.trim();
  if (!text) { showToast("Generate a script first.", true); return; }
  $("#ai-review-card").hidden = false;
  const out = $("#ai-review-output");
  out.classList.remove("is-error");
  out.textContent = "Reviewing…";
  try {
    const result = await api("/api/ai/review", { method: "POST", body: { sql_text: text } });
    _renderAiOutput(out, result);
  } catch (err) {
    out.classList.add("is-error");
    out.textContent = err.message;
  }
});

// ---------------- Dashboard ----------------
let _dashboardStats = null;
let _statsSortKey = null;
let _statsSortDir = 1; // 1 = ascending, -1 = descending

async function loadDashboard() {
  try {
    _dashboardStats = await api("/api/dashboard/stats");
  } catch (_) {
    $("#dashboard-empty").hidden = false;
    $("#dashboard-body").hidden = true;
    return;
  }
  $("#dashboard-empty").hidden = true;
  $("#dashboard-body").hidden = false;
  renderKpiRow(_dashboardStats);
  renderQualityFlags(_dashboardStats);
  renderStatsTable(_dashboardStats);
  populateDashboardColumnSelects(_dashboardStats);
  drawBoxPlots($("#boxplot-canvas"), _dashboardStats.columns.filter((c) => c.kind === "numeric"));
  $("#trend-hint").textContent = _dashboardStats.source_table
    ? `Table: ${_dashboardStats.source_table}` : "No source table detected for this query.";
}

$("#dashboard-refresh-btn").addEventListener("click", loadDashboard);

// data-kpi drives the colored top-accent bar in CSS (see .kpi-card[data-
// kpi=...]::before) - color follows the metric's meaning, not decorative
// rank, same stance as the rest of this app's charts.
function renderKpiRow(stats) {
  const totalCells = stats.row_count * stats.column_count;
  const completenessPct = totalCells > 0
    ? Math.round(100 * (1 - stats.summary.total_nulls / totalCells)) : 100;
  const cards = [
    ["rows", "📄", "Rows", stats.row_count],
    ["columns", "📐", "Columns", stats.column_count],
    ["numeric", "🔢", "Numeric", stats.summary.numeric_columns],
    ["categorical", "🏷️", "Categorical", stats.summary.categorical_columns],
    ["empty", "🕳️", "Empty", stats.summary.empty_columns],
    ["nulls", "❔", "Total NULLs", stats.summary.total_nulls],
    ["duplicates", "🧬", "Duplicate rows", stats.duplicate_row_count],
    ["completeness", "✅", "Completeness", `${completenessPct}%`],
  ];
  $("#kpi-row").innerHTML = cards.map(([kpi, icon, label, value]) =>
    `<div class="kpi-card" data-kpi="${kpi}">
      <div class="kpi-value">${value}</div>
      <div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${label}</div>
    </div>`
  ).join("");
}

const QUALITY_FLAG_ICON = { likely_key: "🔑", constant: "🧱", high_nulls: "❔", has_outliers: "📤" };
const QUALITY_FLAG_LABEL = { likely_key: "Likely key", constant: "Constant", high_nulls: "High NULLs", has_outliers: "Has outliers" };

function renderQualityFlags(stats) {
  const flags = stats.quality_flags || [];
  $("#quality-flags").innerHTML = flags.map((f) =>
    `<span class="quality-flag" data-kind="${f.kind}" title="${escapeHtml(f.detail)}">
      ${QUALITY_FLAG_ICON[f.kind] || "ℹ️"} <b>${escapeHtml(f.column)}</b> — ${QUALITY_FLAG_LABEL[f.kind] || f.kind}
    </span>`
  ).join("");
}

function _fmtNum(v) {
  return v === null || v === undefined ? "" : (Number.isInteger(v) ? String(v) : v.toFixed(2));
}

function _fmtPct(v) {
  return v === null || v === undefined ? "" : `${Math.round(v * 100)}%`;
}

// Sort comparator over the same field names the table renders - null/
// undefined always sorts last regardless of direction, so switching
// direction never buries real values under a wall of blanks.
function _statsSortedColumns(columns) {
  if (!_statsSortKey) return columns;
  const key = _statsSortKey;
  return [...columns].sort((a, b) => {
    const av = a[key], bv = b[key];
    if (av === null || av === undefined) return 1;
    if (bv === null || bv === undefined) return -1;
    if (typeof av === "string") return _statsSortDir * av.localeCompare(bv);
    return _statsSortDir * (av - bv);
  });
}

function renderStatsTable(stats) {
  const tbody = document.querySelector("#stats-table tbody");
  tbody.innerHTML = "";
  _statsSortedColumns(stats.columns).forEach((c) => {
    const topValues = c.top_values && c.top_values.length
      ? c.top_values.slice(0, 3).map(([v, n]) => `${v} (${n})`).join(", ") : "";
    const completenessPct = c.row_count > 0 ? Math.round(100 * c.non_null_count / c.row_count) : 0;
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${escapeHtml(c.name)}</td>
      <td><span class="kind-badge" data-kind="${c.kind}">${c.kind}</span></td>
      <td>
        <span class="completeness-bar" title="${c.non_null_count} of ${c.row_count} non-null, ${c.null_count} NULL">
          <span class="completeness-bar-track"><span class="completeness-bar-fill" style="width:${completenessPct}%;"></span></span>
          <span class="completeness-bar-text">${completenessPct}%</span>
        </span>
      </td>
      <td>${c.distinct_count}</td>
      <td>${_fmtPct(c.unique_ratio)}</td>
      <td>${_fmtNum(c.min_value)}</td><td>${_fmtNum(c.max_value)}</td>
      <td>${_fmtNum(c.mean_value)}</td><td>${_fmtNum(c.median_value)}</td><td>${_fmtNum(c.stdev_value)}</td>
      <td>${c.outlier_count === null || c.outlier_count === undefined ? "" : c.outlier_count}</td>
      <td title="${escapeHtml(topValues)}">${escapeHtml(topValues.slice(0, 60))}</td>
    `;
    tbody.appendChild(tr);
  });
}

document.querySelectorAll("#stats-table .stats-table-th-sortable").forEach((th) => {
  th.addEventListener("click", () => {
    const key = th.dataset.sort;
    _statsSortDir = _statsSortKey === key ? -_statsSortDir : 1;
    _statsSortKey = key;
    document.querySelectorAll("#stats-table .stats-table-th-sortable").forEach((h) => {
      h.querySelector(".stats-table-sort-arrow")?.remove();
    });
    th.insertAdjacentHTML("beforeend", `<span class="stats-table-sort-arrow">${_statsSortDir === 1 ? "▲" : "▼"}</span>`);
    if (_dashboardStats) renderStatsTable(_dashboardStats);
  });
});

$("#dashboard-export-csv-btn").addEventListener("click", () => {
  if (!_dashboardStats) return;
  const header = ["column", "kind", "non_null", "null", "distinct", "unique_ratio",
    "min", "max", "mean", "median", "stdev", "outliers", "top_values"];
  const lines = [header.join(",")];
  _dashboardStats.columns.forEach((c) => {
    const top = (c.top_values || []).map(([v, n]) => `${v}:${n}`).join("|");
    const row = [c.name, c.kind, c.non_null_count, c.null_count, c.distinct_count, _fmtPct(c.unique_ratio),
      _fmtNum(c.min_value), _fmtNum(c.max_value), _fmtNum(c.mean_value), _fmtNum(c.median_value),
      _fmtNum(c.stdev_value), c.outlier_count ?? "", top]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`);
    lines.push(row.join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "dashboard_stats.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

function populateDashboardColumnSelects(stats) {
  const numericCols = stats.columns.filter((c) => c.kind === "numeric").map((c) => c.name);
  const opts = numericCols.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
  $("#hist-column-select").innerHTML = opts;
  $("#corr-a-select").innerHTML = opts;
  $("#corr-b-select").innerHTML = opts;
  if (numericCols.length > 1) $("#corr-b-select").selectedIndex = 1;
}

$("#hist-draw-btn").addEventListener("click", async () => {
  const column = $("#hist-column-select").value;
  if (!column) { showToast("No numeric columns in this result.", true); return; }
  const bins = Math.max(2, Math.min(40, Number($("#hist-bins").value) || 12));
  try {
    const { labels, counts } = await api("/api/dashboard/histogram", { method: "POST", body: { column, bins } });
    $("#hist-empty-hint").hidden = counts.length > 0;
    drawBarChart($("#hist-canvas"), labels, counts);
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#corr-draw-btn").addEventListener("click", async () => {
  const columnA = $("#corr-a-select").value;
  const columnB = $("#corr-b-select").value;
  if (!columnA || !columnB) { showToast("Pick two numeric columns.", true); return; }
  try {
    const { r, points } = await api("/api/dashboard/correlation", { method: "POST", body: { column_a: columnA, column_b: columnB } });
    $("#corr-r-text").textContent = r === null
      ? "Correlation undefined (not enough variance/data)." : `Pearson r = ${r.toFixed(3)} (${_correlationStrength(r)})`;
    drawScatter($("#corr-canvas"), points);
  } catch (err) {
    showToast(err.message, true);
  }
});

$("#trend-draw-btn").addEventListener("click", async () => {
  const table = (_dashboardStats && _dashboardStats.source_table) || "";
  try {
    const { points } = await api("/api/dashboard/trend?" + new URLSearchParams({ table }));
    if (!points.length) {
      $("#trend-hint").textContent = "No exported snapshots of this table yet - use Tools > Snapshot Diff Viewer to export one.";
    }
    drawLineChart($("#trend-canvas"), points.map((p) => p.row_count), points.map((p) => p.created_at_utc.slice(0, 16).replace("T", " ")));
  } catch (err) {
    showToast(err.message, true);
  }
});

// ---------------- Canvas chart helpers (no library - plain 2D canvas) ----------------
function _canvasColors() {
  const dark = document.documentElement.getAttribute("data-theme") === "dark";
  return {
    bar: dark ? "#5b7cfa" : "#3b5bfd",
    axis: dark ? "#4a4d63" : "#d7dbe6",
    text: dark ? "#9aa0b4" : "#6b7280",
    point: dark ? "#5b7cfa" : "#3b5bfd",
    line: dark ? "#5b7cfa" : "#3b5bfd",
  };
}

// Distinct-hue palette for CATEGORICAL bar charts only (e.g. Detect All's
// "by offered service"/"by anomaly type" breakdowns, where each bar is a
// different real-world category the analyst can click into) - kept
// separate from _canvasColors()'s single accent hue, which stays the only
// color used for non-categorical charts (the numeric histogram, scatter,
// trend line) where a rainbow would be decorative noise, not information
// (per this app's established dataviz stance - see the KPI-card round's
// notes). "Other" and "(none)" always render in a muted gray (assigned
// below, not from this array) since they're catch-all buckets, not a
// single real category.
const CATEGORICAL_PALETTE = {
  light: ["#3b5bfd", "#f59e0b", "#10b981", "#ef4444", "#8b5cf6", "#06b6d4", "#ec4899", "#84cc16"],
  dark: ["#5b7cfa", "#fbbf24", "#34d399", "#f87171", "#a78bfa", "#22d3ee", "#f472b6", "#a3e635"],
};
const _categoricalColorCache = new Map();
function _categoricalColor(label) {
  const dark = document.documentElement.getAttribute("data-theme") === "dark";
  if (label === "Other" || label === "(none)") return dark ? "#5a5f75" : "#b7bcc9";
  // Stable per-label assignment (not just per-index) so the same category
  // keeps the same color across re-renders/filter changes, not just
  // across one chart's own bars.
  const key = (dark ? "d:" : "l:") + label;
  if (!_categoricalColorCache.has(key)) {
    const palette = CATEGORICAL_PALETTE[dark ? "dark" : "light"];
    _categoricalColorCache.set(key, palette[_categoricalColorCache.size % palette.length]);
  }
  return _categoricalColorCache.get(key);
}

function _clearCanvas(canvas) {
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  return ctx;
}

// Shared floating tooltip element for all canvas charts - created once,
// repositioned/shown on hover. A single div reused across every chart
// rather than one per canvas, since only one can be hovered at a time.
function _chartTooltip() {
  let el = document.getElementById("chart-tooltip");
  if (!el) {
    el = document.createElement("div");
    el.id = "chart-tooltip";
    el.className = "chart-tooltip";
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

// Attaches hover-tooltip (+ optional click-to-filter) behavior to a
// canvas, reading whatever bar geometry drawBarChart last stored on
// canvas._bars. Bound once per canvas element (guarded by a flag) since
// drawBarChart runs on every redraw but listeners should not stack.
function _bindChartInteractivity(canvas, onBarClick) {
  canvas._onBarClick = onBarClick || null; // always refresh to the latest closure (captures current rows/filters)
  if (canvas._chartInteractiveBound) return;
  canvas._chartInteractiveBound = true;
  const tooltip = _chartTooltip();

  function barAt(evtX, evtY) {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width, scaleY = canvas.height / rect.height;
    const x = (evtX - rect.left) * scaleX, y = (evtY - rect.top) * scaleY;
    return (canvas._bars || []).find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  }

  canvas.addEventListener("mousemove", (e) => {
    const bar = barAt(e.clientX, e.clientY);
    canvas.style.cursor = bar && canvas._onBarClick ? "pointer" : "default";
    if (!bar) { tooltip.hidden = true; return; }
    tooltip.hidden = false;
    tooltip.textContent = `${bar.label}: ${bar.value}`;
    tooltip.style.left = `${e.clientX + 12}px`;
    tooltip.style.top = `${e.clientY + 12}px`;
  });
  canvas.addEventListener("mouseleave", () => { tooltip.hidden = true; canvas.style.cursor = "default"; });
  canvas.addEventListener("click", (e) => {
    if (!canvas._onBarClick) return;
    const bar = barAt(e.clientX, e.clientY);
    if (bar) canvas._onBarClick(bar.label, bar.value);
  });
}

// options.colors: optional array, one fill color per bar (categorical
// charts only - see _categoricalColor); falls back to the single accent
// hue when omitted, unchanged from before this round (the Dashboard
// page's numeric histogram never passes this).
// options.onBarClick(label, value): optional click-to-filter callback.
function drawBarChart(canvas, labels, values, options = {}) {
  const ctx = _clearCanvas(canvas);
  const colors = _canvasColors();
  const W = canvas.width, H = canvas.height;
  const padL = 36, padB = 28, padT = 10, padR = 10;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const maxVal = Math.max(1, ...values);

  ctx.strokeStyle = colors.axis;
  ctx.beginPath();
  ctx.moveTo(padL, padT); ctx.lineTo(padL, H - padB); ctx.lineTo(W - padR, H - padB);
  ctx.stroke();

  const n = values.length || 1;
  const barW = plotW / n;
  const bars = [];
  values.forEach((v, i) => {
    const h = (v / maxVal) * (plotH - 6);
    const x = padL + i * barW + barW * 0.12;
    const w = barW * 0.76;
    const y = H - padB - h;
    ctx.fillStyle = (options.colors && options.colors[i]) || colors.bar;
    ctx.fillRect(x, y, w, h);
    // Hit box is the bar's full column width (not just the drawn bar),
    // and extends up through the empty space above a short bar, so
    // hovering/clicking near a small value is just as easy as a tall one.
    bars.push({ x: padL + i * barW, y: padT, w: barW, h: H - padB - padT, label: String(labels[i]), value: v });
  });
  canvas._bars = bars;
  _bindChartInteractivity(canvas, options.onBarClick);

  ctx.fillStyle = colors.text;
  ctx.font = "10px sans-serif";
  ctx.textAlign = "center";
  const labelStep = Math.max(1, Math.ceil(n / 8));
  labels.forEach((lab, i) => {
    if (i % labelStep !== 0) return;
    ctx.fillText(String(lab), padL + i * barW + barW / 2, H - padB + 14);
  });
  ctx.textAlign = "left";
  ctx.fillText(String(maxVal), 2, padT + 8);
}

// Pie-slice equivalent of _bindChartInteractivity above - separate
// because hit-testing a slice is angle/radius-based, not the rectangular
// box test drawBarChart's bars use. Reads canvas._slices/_pieCenter,
// last set by drawPieChart. Bound once per canvas (guarded the same way).
function _bindPieInteractivity(canvas, onSliceClick) {
  canvas._onSliceClick = onSliceClick || null;
  if (canvas._pieInteractiveBound) return;
  canvas._pieInteractiveBound = true;
  const tooltip = _chartTooltip();

  function sliceAt(evtX, evtY) {
    const center = canvas._pieCenter;
    if (!center) return null;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width, scaleY = canvas.height / rect.height;
    const x = (evtX - rect.left) * scaleX, y = (evtY - rect.top) * scaleY;
    const dx = x - center.cx, dy = y - center.cy;
    if (Math.sqrt(dx * dx + dy * dy) > center.r) return null;
    let angle = Math.atan2(dy, dx);
    if (angle < -Math.PI / 2) angle += Math.PI * 2; // match drawPieChart's slice range: [-PI/2, 3PI/2)
    return (canvas._slices || []).find((s) => angle >= s.start && angle < s.end);
  }

  canvas.addEventListener("mousemove", (e) => {
    const slice = sliceAt(e.clientX, e.clientY);
    canvas.style.cursor = slice && canvas._onSliceClick ? "pointer" : "default";
    if (!slice) { tooltip.hidden = true; return; }
    tooltip.hidden = false;
    tooltip.textContent = `${slice.label}: ${slice.value}`;
    tooltip.style.left = `${e.clientX + 12}px`;
    tooltip.style.top = `${e.clientY + 12}px`;
  });
  canvas.addEventListener("mouseleave", () => { tooltip.hidden = true; canvas.style.cursor = "default"; });
  canvas.addEventListener("click", (e) => {
    if (!canvas._onSliceClick) return;
    const slice = sliceAt(e.clientX, e.clientY);
    if (slice) canvas._onSliceClick(slice.label, slice.value);
  });
}

// options.colors: array, one fill color per slice (categorical - see
// _categoricalColor, same convention drawBarChart's own options.colors
// uses). options.onSliceClick(label, value): optional click-to-navigate
// callback (see the Overview page's own use of this, below).
function drawPieChart(canvas, labels, values, options = {}) {
  const ctx = _clearCanvas(canvas);
  const colors = _canvasColors();
  const W = canvas.width, H = canvas.height;
  const cx = W / 2, cy = H / 2;
  const r = Math.min(W, H) / 2 - 8;
  const total = values.reduce((a, b) => a + b, 0);

  if (!total) {
    canvas._slices = [];
    canvas._pieCenter = { cx, cy, r };
    _bindPieInteractivity(canvas, options.onSliceClick);
    ctx.fillStyle = colors.text;
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("No data yet", cx, cy);
    return;
  }

  let start = -Math.PI / 2; // 12 o'clock
  const slices = [];
  labels.forEach((lab, i) => {
    const value = values[i];
    const end = start + (value / total) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, r, start, end);
    ctx.closePath();
    ctx.fillStyle = (options.colors && options.colors[i]) || colors.bar;
    ctx.fill();
    slices.push({ label: String(lab), value, start, end });
    start = end;
  });
  canvas._slices = slices;
  canvas._pieCenter = { cx, cy, r };
  _bindPieInteractivity(canvas, options.onSliceClick);
}

// Ring-band hit-testing for drawGaugeChart - same idea as
// _bindPieInteractivity but the hit test is an annulus (distance from
// center within half the ring's stroke width of the radius) rather than
// "anywhere inside r", since a gauge is a stroked arc band, not a filled
// wedge. Angle convention matches drawPieChart (0 = 3 o'clock, increasing
// clockwise); the gauge only ever occupies [PI, 2*PI) (the top half), so
// clicks on the empty bottom half simply match no slice.
function _bindGaugeInteractivity(canvas, onSliceClick) {
  canvas._onSliceClick = onSliceClick || null;
  if (canvas._gaugeInteractiveBound) return;
  canvas._gaugeInteractiveBound = true;
  const tooltip = _chartTooltip();

  function sliceAt(evtX, evtY) {
    const center = canvas._gaugeCenter;
    if (!center) return null;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width, scaleY = canvas.height / rect.height;
    const x = (evtX - rect.left) * scaleX, y = (evtY - rect.top) * scaleY;
    const dx = x - center.cx, dy = y - center.cy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (Math.abs(dist - center.r) > center.ringWidth / 2 + 2) return null;
    let angle = Math.atan2(dy, dx);
    if (angle < 0) angle += Math.PI * 2; // normalize into [0, 2*PI)
    return (canvas._slices || []).find((s) => angle >= s.start && angle < s.end);
  }

  canvas.addEventListener("mousemove", (e) => {
    const slice = sliceAt(e.clientX, e.clientY);
    canvas.style.cursor = slice && canvas._onSliceClick ? "pointer" : "default";
    if (!slice) { tooltip.hidden = true; return; }
    tooltip.hidden = false;
    tooltip.textContent = `${slice.label}: ${slice.value}`;
    tooltip.style.left = `${e.clientX + 12}px`;
    tooltip.style.top = `${e.clientY + 12}px`;
  });
  canvas.addEventListener("mouseleave", () => { tooltip.hidden = true; canvas.style.cursor = "default"; });
  canvas.addEventListener("click", (e) => {
    if (!canvas._onSliceClick) return;
    const slice = sliceAt(e.clientX, e.clientY);
    if (slice) canvas._onSliceClick(slice.label, slice.value);
  });
}

// "Half moon" gauge chart - a modern speedometer-style ring spanning the
// top 180 degrees only (from 9 o'clock, over 12 o'clock, to 3 o'clock),
// each category drawn as a rounded-cap arc segment proportional to its
// share of the total, with the running total shown as a big number in
// the center. Same options.colors/options.onSliceClick contract as
// drawPieChart, so the two are drop-in swappable at call sites.
function drawGaugeChart(canvas, labels, values, options = {}) {
  const ctx = _clearCanvas(canvas);
  const colors = _canvasColors();
  const W = canvas.width, H = canvas.height;
  const cx = W / 2, cy = H - 14;
  const r = Math.max(20, Math.min(W / 2, H) - 18);
  const ringWidth = Math.max(12, r * 0.34);
  const total = values.reduce((a, b) => a + b, 0);

  // Background track for the full half-circle, faint, drawn first so
  // segments layer cleanly on top of it.
  ctx.beginPath();
  ctx.arc(cx, cy, r, Math.PI, Math.PI * 2, false);
  ctx.lineWidth = ringWidth;
  ctx.lineCap = "round";
  ctx.strokeStyle = colors.axis;
  ctx.globalAlpha = 0.35;
  ctx.stroke();
  ctx.globalAlpha = 1;

  canvas._gaugeCenter = { cx, cy, r, ringWidth };

  if (!total) {
    canvas._slices = [];
    _bindGaugeInteractivity(canvas, options.onSliceClick);
    ctx.fillStyle = colors.text;
    ctx.font = "12px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("No data yet", cx, cy - r / 2);
    return;
  }

  const gap = labels.length > 1 ? 0.035 : 0; // small visual seam between segments
  let start = Math.PI; // 9 o'clock
  const slices = [];
  labels.forEach((lab, i) => {
    const value = values[i];
    const end = start + (value / total) * Math.PI;
    const isFirst = i === 0, isLast = i === labels.length - 1;
    const drawStart = start + (isFirst ? 0 : gap / 2);
    const drawEnd = end - (isLast ? 0 : gap / 2);
    if (drawEnd > drawStart) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, drawStart, drawEnd, false);
      ctx.lineWidth = ringWidth;
      ctx.lineCap = "round";
      ctx.strokeStyle = (options.colors && options.colors[i]) || colors.bar;
      ctx.stroke();
    }
    slices.push({ label: String(lab), value, start, end });
    start = end;
  });
  canvas._slices = slices;
  _bindGaugeInteractivity(canvas, options.onSliceClick);

  // Center readout: total across all segments, the number a "how much
  // is outstanding right now" gauge is really answering.
  ctx.textAlign = "center";
  ctx.fillStyle = colors.text;
  ctx.font = "bold 20px sans-serif";
  ctx.fillText(String(total), cx, cy - ringWidth - 6);
  ctx.font = "10px sans-serif";
  ctx.globalAlpha = 0.75;
  ctx.fillText("total open", cx, cy - ringWidth + 10);
  ctx.globalAlpha = 1;
}

function drawScatter(canvas, points) {
  const ctx = _clearCanvas(canvas);
  const colors = _canvasColors();
  const W = canvas.width, H = canvas.height;
  const padL = 44, padB = 28, padT = 10, padR = 10;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  ctx.strokeStyle = colors.axis;
  ctx.beginPath();
  ctx.moveTo(padL, padT); ctx.lineTo(padL, H - padB); ctx.lineTo(W - padR, H - padB);
  ctx.stroke();

  if (!points.length) return;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const spanX = maxX - minX || 1, spanY = maxY - minY || 1;

  ctx.fillStyle = colors.point;
  points.forEach(([x, y]) => {
    const px = padL + ((x - minX) / spanX) * plotW;
    const py = H - padB - ((y - minY) / spanY) * plotH;
    ctx.beginPath();
    ctx.arc(px, py, 2.6, 0, Math.PI * 2);
    ctx.fill();
  });

  ctx.fillStyle = colors.text;
  ctx.font = "10px sans-serif";
  ctx.fillText(minX.toFixed(1), padL, H - padB + 14);
  ctx.textAlign = "right";
  ctx.fillText(maxX.toFixed(1), W - padR, H - padB + 14);
  ctx.textAlign = "left";
  ctx.fillText(maxY.toFixed(1), 2, padT + 8);
  ctx.fillText(minY.toFixed(1), 2, H - padB);
}

function drawLineChart(canvas, values, labels) {
  const ctx = _clearCanvas(canvas);
  const colors = _canvasColors();
  const W = canvas.width, H = canvas.height;
  const padL = 40, padB = 28, padT = 10, padR = 10;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  ctx.strokeStyle = colors.axis;
  ctx.beginPath();
  ctx.moveTo(padL, padT); ctx.lineTo(padL, H - padB); ctx.lineTo(W - padR, H - padB);
  ctx.stroke();

  if (values.length < 1) return;
  const maxV = Math.max(1, ...values);
  const minV = Math.min(0, ...values);
  const spanV = (maxV - minV) || 1;
  const n = values.length;
  const stepX = n > 1 ? plotW / (n - 1) : 0;

  ctx.strokeStyle = colors.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = padL + i * stepX;
    const y = H - padB - ((v - minV) / spanV) * (plotH - 6);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.lineWidth = 1;

  ctx.fillStyle = colors.line;
  values.forEach((v, i) => {
    const x = padL + i * stepX;
    const y = H - padB - ((v - minV) / spanV) * (plotH - 6);
    ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.fill();
  });

  ctx.fillStyle = colors.text;
  ctx.font = "10px sans-serif";
  ctx.textAlign = "left";
  ctx.fillText(String(maxV), 2, padT + 8);
  if (labels && labels.length) {
    ctx.textAlign = "center";
    const step = Math.max(1, Math.ceil(n / 6));
    labels.forEach((lab, i) => {
      if (i % step !== 0) return;
      ctx.fillText(lab, padL + i * stepX, H - padB + 14);
    });
    ctx.textAlign = "left";
  }
}

// Plain-language reading of a Pearson r - purely a label next to the
// number the API already returns, no new backend field needed. Thresholds
// are the common rule-of-thumb bands (Cohen-ish), not a statistical claim.
function _correlationStrength(r) {
  const a = Math.abs(r);
  const dir = r >= 0 ? "positive" : "negative";
  if (a >= 0.7) return `strong ${dir}`;
  if (a >= 0.4) return `moderate ${dir}`;
  if (a >= 0.2) return `weak ${dir}`;
  return "negligible";
}

// Horizontal box-and-whisker plot, one row per numeric column, drawn from
// the SAME per-column stats /api/dashboard/stats already returns (min/p25/
// median/p75/max/outlier_count) - no extra request. Whiskers extend to
// min/max; the box spans P25-P75 with a line at the median; a small
// outlier count badge renders next to a row that has any, since plotting
// the individual outlier VALUES would need row-level data this endpoint
// intentionally doesn't return (it's a column-stats summary, not raw
// rows) - the count is enough to flag "look at the Outliers column above".
function drawBoxPlots(canvas, numericColumns) {
  const ctx = _clearCanvas(canvas);
  const colors = _canvasColors();
  const W = canvas.width, H = canvas.height;
  $("#boxplot-empty-hint").hidden = numericColumns.length > 0;
  if (!numericColumns.length) return;

  const padL = 110, padR = 50, padT = 14, padB = 24;
  const plotW = W - padL - padR;
  const rowH = Math.min(34, (H - padT - padB) / numericColumns.length);

  const globalMin = Math.min(...numericColumns.map((c) => c.min_value));
  const globalMax = Math.max(...numericColumns.map((c) => c.max_value));
  const span = (globalMax - globalMin) || 1;
  const xFor = (v) => padL + ((v - globalMin) / span) * plotW;

  ctx.font = "10.5px sans-serif";
  numericColumns.forEach((c, i) => {
    const cy = padT + i * rowH + rowH / 2;
    const boxTop = cy - rowH * 0.28, boxBottom = cy + rowH * 0.28;

    // Whisker (min -> max)
    ctx.strokeStyle = colors.axis;
    ctx.beginPath();
    ctx.moveTo(xFor(c.min_value), cy); ctx.lineTo(xFor(c.max_value), cy);
    ctx.stroke();
    [c.min_value, c.max_value].forEach((v) => {
      ctx.beginPath();
      ctx.moveTo(xFor(v), boxTop); ctx.lineTo(xFor(v), boxBottom);
      ctx.stroke();
    });

    // Box (P25 -> P75)
    const bx0 = xFor(c.p25_value), bx1 = xFor(c.p75_value);
    ctx.fillStyle = colors.bar;
    ctx.globalAlpha = 0.28;
    ctx.fillRect(bx0, boxTop, Math.max(1, bx1 - bx0), boxBottom - boxTop);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = colors.bar;
    ctx.strokeRect(bx0, boxTop, Math.max(1, bx1 - bx0), boxBottom - boxTop);

    // Median line
    ctx.beginPath();
    ctx.moveTo(xFor(c.median_value), boxTop); ctx.lineTo(xFor(c.median_value), boxBottom);
    ctx.stroke();

    // Row label (left) and outlier badge (right), truncated so a long
    // column name never overlaps the plot area itself.
    ctx.fillStyle = colors.text;
    ctx.textAlign = "right";
    let label = c.name;
    if (label.length > 16) label = label.slice(0, 15) + "…";
    ctx.fillText(label, padL - 8, cy + 3);
    if (c.outlier_count) {
      ctx.fillStyle = "#f59e0b";
      ctx.textAlign = "left";
      ctx.fillText(`⚠ ${c.outlier_count}`, W - padR + 6, cy + 3);
    }
  });
  ctx.textAlign = "left";
}

// ---------------- Hierarchy Analysis ----------------
// System-wide scan for PRIMARY meter hierarchies (GCGT_RE_MEASUREMENT_
// POINT.IND_DIST_PPAL = 1) with a not-yet-billed reading - see app/core/
// hierarchy_analysis.py's module docstring for the full background and
// the "KNOWN ASSUMPTIONS" this whole page is built against (still a
// draft pending the analyst's own review). Structurally mirrors Detect
// All (daCleanup* above): a full-scan array kept client-side, a filters
// object + visible-indices function, a KPI row, and CSV/Excel export of
// whatever's currently visible - same conventions, new page.
let hierRows = [];
let hierFilters = { search: "", status: "", type: "", mpStatus: "", billingPeriod: "", primaryOnly: false, periodBilled: "" };
// Column-sort state for the main Pending Primaries table (task 2026-09-
// 11: "allow to order by the different columns the main and detail").
// null key = no manual sort, table keeps its natural query order.
let hierSortKey = null;
let hierSortDir = 1; // 1 = ascending, -1 = descending
// Drill-down (Hierarchy Detail) state - separate from the main hierRows/
// hierFilters above since it's a different result set (one hierarchy's
// members, not the system-wide primaries scan).
let hierDetailRows = [];
let hierDetailNotBilledOnly = false;
// Detail table's own column-sort state - independent of the main
// table's. When set, it REPLACES the "not-billed members sort to top"
// default (see hierRenderDetailTable) with a plain sort on the chosen
// column - picking a column is an explicit request to see THAT order.
let hierDetailSortKey = null;
let hierDetailSortDir = 1;

// Generic column-sort comparator shared by both Hierarchy Analysis
// tables. Values here always arrive as already-formatted strings
// (diff_engine.cell_display on the server), not raw numbers/dates, so
// this tries a numeric compare first (Number() on both sides - works
// for ids/counts/billing periods) and falls back to a locale string
// compare otherwise. Blank/null always sorts last regardless of
// direction, same convention the Dashboard stats table's own
// _statsSortedColumns uses, so switching direction never buries real
// values under a wall of blanks.
function _hierCompareValues(av, bv, dir) {
  const aBlank = av === null || av === undefined || av === "";
  const bBlank = bv === null || bv === undefined || bv === "";
  if (aBlank && bBlank) return 0;
  if (aBlank) return 1;
  if (bBlank) return -1;
  const an = Number(av), bn = Number(bv);
  if (!Number.isNaN(an) && !Number.isNaN(bn)) return dir * (an - bn);
  return dir * String(av).localeCompare(String(bv));
}

// Wires click-to-sort onto every `th[data-sort]` inside `tableSelector`
// (both Hierarchy tables reuse the Dashboard stats table's own
// `.stats-table-th-sortable`/`.stats-table-sort-arrow` CSS - it isn't
// actually specific to that one table). `getKey`/`setKey`/`getDir`/
// `setDir` read/write whichever module-level sort state belongs to this
// table; `rerender` redraws it afterward.
function hierWireSortableHeaders(tableSelector, getKey, setKey, getDir, setDir, rerender) {
  document.querySelectorAll(`${tableSelector} thead th[data-sort]`).forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      setDir(getKey() === key ? -getDir() : 1);
      setKey(key);
      document.querySelectorAll(`${tableSelector} thead th[data-sort]`).forEach((h) => {
        h.querySelector(".stats-table-sort-arrow")?.remove();
      });
      th.insertAdjacentHTML("beforeend", `<span class="stats-table-sort-arrow">${getDir() === 1 ? "▲" : "▼"}</span>`);
      rerender();
    });
  });
}

// "Billed" (for highlight/sort/filter purposes, Hierarchy Detail only) =
// READ_STATUS 7000STSRED "Facturada", 7001STSRED "UAU - Billed" (both
// literally named "Billed" on GCGT_RE_READ_STATUS, live-verified earlier
// this project - see app/core/hierarchy_analysis.py's module docstring
// for the full lookup), 8000STSRED "Terminated Not Billed" - per the
// analyst's own direction to treat THAT one the same as billed here even
// though its own name says "Not Billed": it's a closed/resolved state
// (won't ever be billed), not a pending one that needs a second look -
// and, per a later analyst clarification, 6000STSRED "Enviado a
// Facturar" (Sent to Bill) too: "sent to bill status is already ok,
// only count as not ok status Anomalous and Available" - it's moving on
// its own, out of the analyst's queue, same "already handled" reasoning
// as SECONDARY_NOT_SENT_STATUSES uses for the main table's green
// highlight (see app/core/hierarchy_analysis.py). So the red "not
// billed" flag here now fires ONLY for 1000STSRED (Available) and
// 5000STSRED (Anomalous) - or no reading at all (blank read_status, from
// the query's LEFT JOIN, which still counts as needing attention).
const HIER_BILLED_READ_STATUSES = new Set(["6000STSRED", "7000STSRED", "7001STSRED", "8000STSRED"]);
function hierIsBilled(readStatus) {
  return HIER_BILLED_READ_STATUSES.has(readStatus);
}

function hierVisibleIndices(ignoreFilters = false) {
  const search = hierFilters.search.trim().toLowerCase();
  const filtered = hierRows
    .map((r, i) => [r, i])
    .filter(([r]) => {
      if (ignoreFilters) return true;
      if (hierFilters.status && r.read_status !== hierFilters.status) return false;
      if (hierFilters.type && r.reading_type !== hierFilters.type) return false;
      if (hierFilters.mpStatus && r.mp_status !== hierFilters.mpStatus) return false;
      if (hierFilters.billingPeriod && String(r.id_billing_period ?? "") !== hierFilters.billingPeriod) return false;
      if (hierFilters.primaryOnly && Number(r.secondaries_not_sent_count ?? 0) !== 0) return false;
      if (hierFilters.periodBilled && String(r.period_billed ?? "0") !== hierFilters.periodBilled) return false;
      if (search) {
        const haystack = `${r.niss || ""} ${r.id_measuring_point || ""}`.toLowerCase();
        if (!haystack.includes(search)) return false;
      }
      return true;
    });
  if (hierSortKey) {
    filtered.sort(([a], [b]) => _hierCompareValues(a[hierSortKey], b[hierSortKey], hierSortDir));
  }
  return filtered.map(([, i]) => i);
}

function hierPopulateFilterOptions() {
  const statuses = [...new Set(hierRows.map((r) => r.read_status).filter(Boolean))].sort();
  const types = [...new Set(hierRows.map((r) => r.reading_type).filter(Boolean))].sort();
  const mpStatuses = [...new Set(hierRows.map((r) => r.mp_status).filter(Boolean))].sort();
  // Sorted numerically (billing periods are numeric ids like 10000000194),
  // not lexically - a string sort would put "10000000199" before
  // "10000000200".
  const billingPeriods = [...new Set(hierRows.map((r) => String(r.id_billing_period ?? "")).filter(Boolean))]
    .sort((a, b) => Number(a) - Number(b));
  const opt = (v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`;
  $("#hier-filter-status").innerHTML = `<option value="">All</option>` + statuses.map(opt).join("");
  $("#hier-filter-type").innerHTML = `<option value="">All</option>` + types.map(opt).join("");
  $("#hier-filter-mpstatus").innerHTML = `<option value="">All</option>` + mpStatuses.map(opt).join("");
  $("#hier-filter-billingperiod").innerHTML = `<option value="">All</option>` + billingPeriods.map(opt).join("");
  $("#hier-filter-status").value = hierFilters.status;
  $("#hier-filter-type").value = hierFilters.type;
  $("#hier-filter-mpstatus").value = hierFilters.mpStatus;
  $("#hier-filter-billingperiod").value = hierFilters.billingPeriod;
  $("#hier-filter-primaryonly").checked = hierFilters.primaryOnly;
  hierSyncPeriodBilledSeg();
  $("#hier-filter-row").hidden = hierRows.length === 0;
  $("#hier-export-all-wrap").hidden = hierRows.length === 0;
  $("#hier-dashboard-card").hidden = hierRows.length === 0;
}

// Segmented "Period billed" control (All / Billed / Not billed) - replaces
// the old <select>; hierFilters.periodBilled keeps the same "", "1", "0".
function hierSyncPeriodBilledSeg() {
  $$("#hier-filter-periodbilled button").forEach((b) =>
    b.classList.toggle("is-active", b.dataset.value === (hierFilters.periodBilled || "")));
}

// Active-filter count badge on the Filters panel header.
function hierUpdateFilterBadge() {
  const f = hierFilters;
  const n = [f.search.trim(), f.status, f.type, f.mpStatus, f.billingPeriod, f.periodBilled].filter(Boolean).length
    + (f.primaryOnly ? 1 : 0);
  const badge = $("#hier-filter-badge");
  badge.textContent = String(n);
  badge.hidden = n === 0;
}

// --- Modern dashboard helpers (RJ 2026-09-27: "modern, using gauge meter
// style") ---------------------------------------------------------------
// Semicircle gauge: arc filled to `pct` (0-100) plus a needle. pathLength
// =100 lets stroke-dasharray take the percentage directly.
function hxGaugeSvg(pct, colorFrom, colorTo, id) {
  const p = Math.max(0, Math.min(100, pct));
  const angle = -90 + (p * 180) / 100;
  return `
    <svg viewBox="0 0 120 72" class="hx-gauge-svg" aria-hidden="true">
      <defs><linearGradient id="hxg-${id}" x1="0" x2="1" y1="0" y2="0">
        <stop offset="0%" stop-color="${colorFrom}"/><stop offset="100%" stop-color="${colorTo}"/>
      </linearGradient></defs>
      <path d="M12 62 A48 48 0 0 1 108 62" class="hx-gauge-track" pathLength="100"/>
      <path d="M12 62 A48 48 0 0 1 108 62" class="hx-gauge-fill" pathLength="100"
            stroke="url(#hxg-${id})" stroke-dasharray="${p} 100"/>
      <g transform="rotate(${angle} 60 62)">
        <line x1="60" y1="62" x2="60" y2="22" class="hx-gauge-needle"/>
      </g>
      <circle cx="60" cy="62" r="4.5" class="hx-gauge-hub"/>
    </svg>`;
}

function hierRenderGauges(visibleRows) {
  const n = visibleRows.length || 0;
  const billed = visibleRows.filter((r) => String(r.period_billed) === "1").length;
  const primaryOnly = visibleRows.filter((r) => Number(r.secondaries_not_sent_count ?? NaN) === 0).length;
  const anomalous = visibleRows.filter((r) => r.read_status === "5000STSRED").length;
  const pct = (x) => (n ? Math.round((x / n) * 1000) / 10 : 0);
  // KPI-only (RJ 2026-09-27: "i dont want it to be filters the gauge, i
  // want it to be used in kpis") - display, no click behaviour.
  $("#hier-gauge-row").innerHTML = hxGaugesHtml([
    { label: "Period already billed", count: billed, total: n, c1: "#f97316", c2: "#ef4444",
      hint: "Pending reading whose period already has a matching bill" },
    { label: "Primary-only fixes", count: primaryOnly, total: n, c1: "#10b981", c2: "#22c55e",
      hint: "Every secondary already sent — only the primary is left" },
    { label: "Anomalous reads", count: anomalous, total: n, c1: "#f59e0b", c2: "#eab308",
      hint: "Primary reading in 5000STSRED (Anomalous)" },
  ]);
}

// ---------------------------------------------------------------------
// Shared "hx" dashboard toolkit (RJ 2026-09-27: "apply the same design to
// all of my menus"). Every page builds its KPI strip with these:
//   hxGaugesHtml([{label, count, total, c1, c2, hint}])  -> gauge cards
//   hxTilesHtml([{icon, label, value, accent, sub}])      -> stat tiles
//   hxRenderDashboard(containerId, {gauges, tiles, split}) -> both, into
//     a .hx-dashboard container (split = {title, entries:[[label,count]]})
// Gauges are KPIs only - never filters.
// ---------------------------------------------------------------------
// RJ 2026-12-06: "what can be replacement for this guage, it looks corny" - the semicircle gauge is replaced by a
// share card (label + "37 of 38", big %, thin bar filled to the share = bullet-chart style). Same
// call, so every page that had gauges gets it. Styles + bar / count-up animation: sg-motion.css / sg-motion.js.
function hxGaugesHtml(gauges) {
  return gauges.map((g) => {
    const total = Number(g.total) || 0;
    const count = Number(g.count) || 0;
    const pct = total ? Math.round((count / total) * 1000) / 10 : 0;
    const left = Math.max(0, total - count);
    return `
    <div class="hx-gauge hx-share${left === 0 && total ? " is-full" : ""}" title="${escapeHtml(g.hint || "")}"
         style="--c1:${g.c1 || "#6366f1"};--c2:${g.c2 || "#06b6d4"}">
      <div class="hx-share-head"><span class="hx-share-label">${escapeHtml(g.label)}</span>
        <span class="hx-share-count">${count.toLocaleString()} of ${total.toLocaleString()}</span></div>
      <div class="hx-share-value">${pct}<small>%</small></div>
      <div class="hx-share-bar"><span style="--p:${Math.min(100, pct)}%"></span></div>
    </div>`;
  }).join("");
}

function hxTilesHtml(tiles) {
  return tiles.map((t) => `
    <div class="hx-tile${t.accent ? " hx-tile-accent" : ""}">
      <div class="hx-tile-icon">${t.icon || "•"}</div>
      <div><div class="hx-tile-value">${t.value}${t.sub ? ` <small>${escapeHtml(t.sub)}</small>` : ""}</div>
      <div class="hx-tile-label">${escapeHtml(t.label)}</div></div>
    </div>`).join("");
}

const HX_SPLIT_PALETTE = ["#6366f1", "#06b6d4", "#f59e0b", "#10b981", "#ec4899", "#8b5cf6", "#ef4444", "#94a3b8"];
function hxSplitHtml(title, entries) {
  if (!entries || !entries.length) return "";
  const total = entries.reduce((s, [, c]) => s + c, 0) || 1;
  const color = (i) => HX_SPLIT_PALETTE[i % HX_SPLIT_PALETTE.length];
  return `
    <div class="hx-split-title">${escapeHtml(title)}</div>
    <div class="hx-split-bar">${entries.map(([label, count], i) =>
      `<span style="width:${(count / total) * 100}%;background:${color(i)}" title="${escapeHtml(label)}: ${count}"></span>`).join("")}</div>
    <div class="hx-split-legend">${entries.map(([label, count], i) =>
      `<span><i style="background:${color(i)}"></i>${escapeHtml(label)} <b>${count.toLocaleString()}</b> <em>${Math.round((count / total) * 100)}%</em></span>`).join("")}</div>`;
}

// Counts rows by a key function -> [[label, count], ...] sorted desc.
function hxCountBy(rows, keyFn, emptyLabel = "(none)") {
  const m = new Map();
  rows.forEach((r) => { const k = keyFn(r) || emptyLabel; m.set(k, (m.get(k) || 0) + 1); });
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function hxSum(rows, key) {
  return rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
}

// Collapses every page's static explanation text by default (RJ
// 2026-09-27: "by default the information about the functionality should
// be collapsed, it is eating space" - now app-wide). Wraps:
//   - .warning-banner                      -> "⚠ Notes"
//   - long static <p class="hint-text">    -> "ⓘ How this works"
// Only STATIC text is touched: anything with an id, or containing an
// element with an id, is left alone (those are live status lines the code
// updates). Consecutive paragraphs in the same spot share one pill.
// Modals and the already-collapsed Hierarchy "About" section are skipped.
function hxCollapseInfo() {
  const skip = (el) => el.closest(".hier-reading-modal, .hx-info, .hx-hint, .hx-modal, #login-overlay, .login-card");
  const wrap = (el, summaryText, warn) => {
    const prev = el.previousElementSibling;
    if (prev && prev.matches("details.hx-hint[data-hx-auto]") && prev.classList.contains("hx-hint-warn") === warn) {
      prev.appendChild(el);
      return;
    }
    const d = document.createElement("details");
    d.className = "hx-hint" + (warn ? " hx-hint-warn" : "");
    d.dataset.hxAuto = "1";
    const s = document.createElement("summary");
    s.textContent = summaryText;
    el.parentNode.insertBefore(d, el);
    d.appendChild(s);
    d.appendChild(el);
  };
  $$(".page .warning-banner").forEach((el) => {
    if (skip(el) || el.id || el.querySelector("[id]")) return;
    wrap(el, "⚠ Notes", true);
  });
  $$(".page p.hint-text, .page div.hint-text").forEach((el) => {
    if (skip(el) || el.id || el.querySelector("[id], input, select, button")) return;
    if (el.textContent.trim().length < 90) return;
    wrap(el, "ⓘ How this works", false);
  });
  // RJ 2026-09-30: "again the infos, should be minimized by default" - the
  // Bill Issuance "How this works" banners and long page subtitles were
  // still always open.
  $$(".page .biss-info-banner").forEach((el) => {
    if (skip(el) || el.id || el.querySelector("[id]")) return;
    wrap(el, "ⓘ How this works", false);
  });
  $$(".page p.page-subtitle").forEach((el) => {
    if (skip(el) || el.id || el.querySelector("[id]")) return;
    const text = el.textContent.trim().replace(/\s+/g, " ");
    if (text.length < 160) return;
    const first = (text.match(/^.*?[.!?](\s|$)/) || [text])[0].trim();
    const summary = first.length > 120 ? first.slice(0, 117) + "…" : first;
    wrap(el, `ⓘ ${summary}`, false);
    el.closest("details")?.classList.add("hx-hint-subtitle");
  });
}

// For pages that already have their own KPI row (Bill Issuance cases, Bulk
// Checker): puts a gauge strip directly above that row, reusing one
// container per row so re-renders replace rather than stack.
function hxGaugesAbove(kpiRowSelector, gauges) {
  const row = $(kpiRowSelector);
  if (!row) return;
  let strip = row.previousElementSibling;
  if (!strip || !strip.classList.contains("hx-gauge-strip")) {
    strip = document.createElement("div");
    strip.className = "hx-gauges hx-gauge-strip";
    row.parentNode.insertBefore(strip, row);
  }
  const shown = gauges.filter((g) => Number(g.total) > 0);
  strip.hidden = shown.length === 0;
  strip.classList.remove("hx-gauges-1", "hx-gauges-2", "hx-gauges-3", "hx-gauges-4");
  strip.classList.add(`hx-gauges-${Math.min(Math.max(shown.length, 1), 4)}`);
  strip.innerHTML = hxGaugesHtml(shown);
}

// RJ 2026-10-08: a scan that finds nothing must reset the KPIs, not leave
// the previous scan's numbers. Keeps the tile labels, sets every value to 0
// and drops the gauges / split bar (nothing to show a share of).
function hxZeroDashboard(containerId) {
  const el = document.getElementById(containerId);
  if (!el || !el.innerHTML.trim()) return;
  el.querySelectorAll(".hx-gauges, .hx-split").forEach((g) => g.remove());
  el.classList.add("hx-dashboard-nogauges");
  el.querySelectorAll(".hx-tile-value").forEach((v) => { v.textContent = "0"; });
}

function hxRenderDashboard(containerId, { gauges = [], tiles = [], split = null } = {}) {
  const el = document.getElementById(containerId);
  if (!el) return;
  el.hidden = false;
  el.classList.toggle("hx-dashboard-nogauges", gauges.length === 0);
  el.innerHTML =
    (gauges.length ? `<div class="hx-gauges hx-gauges-${Math.min(gauges.length, 4)}">${hxGaugesHtml(gauges)}</div>` : "") +
    `<div class="hx-tiles">${hxTilesHtml(tiles)}</div>` +
    (split && split.entries && split.entries.length ? `<div class="hx-split">${hxSplitHtml(split.title, split.entries)}</div>` : "");
}

const HX_READ_STATUS = {
  "1000STSRED": ["Available", "hx-pill-blue"],
  "5000STSRED": ["Anomalous", "hx-pill-amber"],
  "6000STSRED": ["Sent to bill", "hx-pill-violet"],
  "7000STSRED": ["Billed", "hx-pill-green"],
  "7001STSRED": ["UAU billed", "hx-pill-green"],
  "8000STSRED": ["TNB", "hx-pill-gray"],
};
function hxStatusPill(code) {
  if (!code) return `<span class="hx-pill hx-pill-gray">—</span>`;
  const [label, cls] = HX_READ_STATUS[code] || [code, "hx-pill-gray"];
  return `<span class="hx-pill ${cls}" title="${escapeHtml(code)}">${escapeHtml(label)}</span>`;
}
function hxDate(v) {
  return escapeHtml(String(v ?? "").replace(/ 00:00:00(\.0+)?$/, ""));
}

// (hierRenderKpiRow replaced by hierRenderGauges + the tiles in
// hierRenderDashboard - RJ 2026-09-27 redesign.)

// Small "Overview" dashboard shown above the main card - same "recompute
// from whatever's currently visible" convention as hierRenderKpiRow just
// above, kept as its own function/row (rather than folded into that one)
// since it's meant to stay visible even while scrolled past the filter
// row, and because the type breakdown below it needs its own strip.
function hierRenderDashboard(visibleRows) {
  // READY_USAGE is the analyst's own most-important field on this page
  // (see the matching comment on the server-side response mapping) -
  // its total leads the row, ahead of the structural counts.
  const totalReadyUsage = visibleRows.reduce((sum, r) => sum + (Number(r.ready_usage) || 0), 0);
  const totalSecondaries = visibleRows.reduce((sum, r) => sum + (Number(r.secondary_count) || 0), 0);
  const avgSecondaries = visibleRows.length ? (totalSecondaries / visibleRows.length).toFixed(1) : "0.0";
  const distinctNiss = new Set(visibleRows.map((r) => r.niss).filter(Boolean)).size;
  const periodRows = visibleRows.filter((r) => r.id_billing_period);
  const oldest = periodRows.reduce((m, r) => (!m || Number(r.id_billing_period) < Number(m.id_billing_period) ? r : m), null);
  const tiles = [
    ["★", "Total ready usage", totalReadyUsage.toLocaleString(), "hx-tile-accent"],
    ["🗂️", "Pending primaries", visibleRows.length.toLocaleString(), ""],
    ["🔌", "Distinct NISS", distinctNiss.toLocaleString(), ""],
    ["🔗", "Secondaries", `${totalSecondaries.toLocaleString()} <small>avg ${avgSecondaries}</small>`, ""],
    ["📅", "Oldest period", oldest ? escapeHtml(oldest.billing_period_desc || oldest.id_billing_period) : "—", ""],
  ];
  $("#hier-dashboard-kpi-row").innerHTML = tiles.map(([icon, label, value, cls]) =>
    `<div class="hx-tile ${cls}">
      <div class="hx-tile-icon">${icon}</div>
      <div><div class="hx-tile-value">${value}</div><div class="hx-tile-label">${label}</div></div>
    </div>`).join("");

  // Calc-module split as one stacked bar + legend (was a row of cards).
  // Unlabeled rows grouped as "Unclassified" so the parts add up.
  const typeCounts = new Map();
  visibleRows.forEach((r) => {
    const label = r.calc_module_type || "Unclassified";
    typeCounts.set(label, (typeCounts.get(label) || 0) + 1);
  });
  const entries = [...typeCounts.entries()].sort((a, b) => b[1] - a[1]);
  const total = visibleRows.length || 1;
  const palette = ["#6366f1", "#06b6d4", "#f59e0b", "#10b981", "#ec4899", "#94a3b8"];
  $("#hier-dashboard-type-row").innerHTML = entries.length ? `
    <div class="hx-split-title">Calculation module</div>
    <div class="hx-split-bar">${entries.map(([label, count], i) =>
      `<span style="width:${(count / total) * 100}%;background:${palette[i % palette.length]}" title="${escapeHtml(label)}: ${count}"></span>`).join("")}</div>
    <div class="hx-split-legend">${entries.map(([label, count], i) =>
      `<span><i style="background:${palette[i % palette.length]}"></i>${escapeHtml(label)} <b>${count}</b> <em>${Math.round((count / total) * 100)}%</em></span>`).join("")}</div>`
    : "";
}

function hierRenderTable() {
  const visible = hierVisibleIndices();
  const tbody = $("#hier-table tbody");
  tbody.innerHTML = "";
  renderFilteredCount("#hier-filtered-count", visible.length, hierRows.length);
  visible.forEach((idx) => {
    const r = hierRows[idx];
    const tr = document.createElement("tr");
    // Primary-only (green) takes priority over the orange "Anomalous"
    // flag below - a green row means the WHOLE hierarchy needs no more
    // than this one primary reading fixed, which is more useful signal
    // to lead with than the primary's own read_status. Reuses the same
    // orange row-highlight class Date Anomaly's multi-period rows use
    // for the non-green case - a different condition (5000STSRED reads)
    // but the same "needs a second look" visual intent, so no new CSS
    // was needed for that one.
    // Redesign (RJ 2026-09-27): identity + what-to-act-on first (NISS,
    // MP, period, status, billed?, ready usage), structural detail after.
    // Primary-only rows get a green left accent instead of a full-row
    // fill; anomalous an amber accent. Whole row opens the detail pop-out.
    const isPrimaryOnly = Number(r.secondaries_not_sent_count ?? NaN) === 0;
    tr.className = "hx-row" + (isPrimaryOnly ? " hx-row-primaryonly" : (r.read_status === "5000STSRED" ? " hx-row-anomalous" : ""));
    tr.dataset.idx = String(idx);
    const notSent = Number(r.secondaries_not_sent_count ?? 0);
    tr.innerHTML = (
      `<td><span class="hx-niss">${escapeHtml(r.niss ?? "")}</span></td>` +
      `<td class="hx-mono">${escapeHtml(r.id_measuring_point ?? "")}${r.id_main_mp ? `<div class="hx-sub">main ${escapeHtml(r.id_main_mp)}</div>` : ""}</td>` +
      `<td title="${escapeHtml(r.id_billing_period ?? "")}">${escapeHtml(r.billing_period_desc || r.id_billing_period || "")}</td>` +
      `<td>${hxStatusPill(r.read_status)}</td>` +
      `<td>${String(r.period_billed) === "1" ? `<span class="hx-pill hx-pill-billed">Billed</span>` : `<span class="hx-pill hx-pill-ghost">Open</span>`}</td>` +
      `<td class="hx-num"><strong>${escapeHtml(r.ready_usage ?? "")}</strong></td>` +
      `<td class="hx-num">${escapeHtml(r.secondary_count ?? "0")}</td>` +
      `<td class="hx-num">${notSent === 0 ? `<span class="hx-pill hx-pill-green">0</span>` : escapeHtml(String(notSent))}</td>` +
      `<td>${hxDate(r.reading_date)}</td>` +
      `<td title="${escapeHtml(r.reading_type ?? "")}">${escapeHtml(r.reading_type_desc || r.reading_type || "")}</td>` +
      `<td class="hx-clip" title="${escapeHtml(r.calc_module_type ?? "")}">${escapeHtml(r.calc_module_type ?? "")}</td>` +
      `<td title="${escapeHtml(r.mp_status ?? "")}">${escapeHtml(r.mp_status_desc || r.mp_status || "")}</td>` +
      `<td class="hx-mono">${escapeHtml(r.id_reading ?? "")}</td>` +
      `<td><button type="button" class="hx-icon-btn hier-drill-btn" data-idx="${idx}" title="Open hierarchy detail">🔗</button></td>`
    );
    tbody.appendChild(tr);
  });
  const visibleRows = visible.map((idx) => hierRows[idx]);
  hierRenderGauges(visibleRows);
  hierRenderDashboard(visibleRows);
  hierUpdateFilterBadge();
}

hierWireSortableHeaders(
  "#hier-table",
  () => hierSortKey, (k) => { hierSortKey = k; },
  () => hierSortDir, (d) => { hierSortDir = d; },
  hierRenderTable,
);
hierWireSortableHeaders(
  "#hier-detail-table",
  () => hierDetailSortKey, (k) => { hierDetailSortKey = k; },
  () => hierDetailSortDir, (d) => { hierDetailSortDir = d; },
  hierRenderDetailTable,
);

$("#hier-detect-btn").addEventListener("click", async () => {
  const btn = $("#hier-detect-btn");
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = "Scanning…";
  try {
    const data = await api("/api/hierarchy-analysis/detect", { method: "POST" });
    hierRows = data.rows;
    hierFilters = { search: "", status: "", type: "", mpStatus: "", billingPeriod: "", primaryOnly: false, periodBilled: "" };
    $("#hier-filter-search").value = "";
    hierPopulateFilterOptions();
    hierRenderTable();
    $("#hier-summary").textContent = data.possibly_truncated
      ? `${hierRows.length}+ pending primaries found (capped at ${data.limit} - list may be incomplete).`
      : `${hierRows.length} pending primary/primaries found.`;
    $("#hier-detail-card").hidden = true;
  } catch (err) {
    showToast(err.message || "Detect failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

$("#hier-filter-search").addEventListener("input", () => {
  hierFilters = { ...hierFilters, search: $("#hier-filter-search").value };
  hierRenderTable();
});
["#hier-filter-status", "#hier-filter-type", "#hier-filter-mpstatus", "#hier-filter-billingperiod"].forEach((sel) => {
  $(sel).addEventListener("change", () => {
    hierFilters = {
      ...hierFilters,
      status: $("#hier-filter-status").value,
      type: $("#hier-filter-type").value,
      mpStatus: $("#hier-filter-mpstatus").value,
      billingPeriod: $("#hier-filter-billingperiod").value,
    };
    hierRenderTable();
  });
});
$("#hier-filter-primaryonly").addEventListener("change", () => {
  hierFilters = { ...hierFilters, primaryOnly: $("#hier-filter-primaryonly").checked };
  hierRenderTable();
});
$("#hier-filter-periodbilled").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-value]");
  if (!b) return;
  hierFilters = { ...hierFilters, periodBilled: b.dataset.value };
  hierSyncPeriodBilledSeg();
  hierRenderTable();
});

$("#hier-filter-clear-btn").addEventListener("click", (ev) => {
  // Lives inside the Filters <summary> - don't let the click also
  // collapse/expand the panel.
  ev.preventDefault();
  ev.stopPropagation();
  hierFilters = { search: "", status: "", type: "", mpStatus: "", billingPeriod: "", primaryOnly: false, periodBilled: "" };
  hierSyncPeriodBilledSeg();
  $("#hier-filter-search").value = "";
  $("#hier-filter-status").value = "";
  $("#hier-filter-type").value = "";
  $("#hier-filter-mpstatus").value = "";
  $("#hier-filter-billingperiod").value = "";
  $("#hier-filter-primaryonly").checked = false;
  hierRenderTable();
});

// Renders #hier-detail-table from hierDetailRows/hierDetailNotBilledOnly.
// Default order: not-billed members sort to the top (stable sort keeps
// the query's own order - primary first, then children - within each of
// the two groups); toggling "Not billed only" narrows the same in-memory
// set rather than re-fetching. Clicking a column header (hierDetailSort
// Key) REPLACES this default with a plain sort on that column instead -
// picking a column is an explicit request for that order, so the not-
// billed-to-top grouping steps aside rather than fighting it. Either way
// the .row-not-billed highlight itself is unconditional - only the ORDER
// changes.
function hierRenderDetailTable() {
  const rows = hierDetailNotBilledOnly
    ? hierDetailRows.filter((r) => !hierIsBilled(r.read_status))
    : hierDetailRows;
  let sorted;
  if (hierDetailSortKey) {
    sorted = rows
      .map((r, i) => [r, i])
      .sort(([a], [b]) => _hierCompareValues(a[hierDetailSortKey], b[hierDetailSortKey], hierDetailSortDir))
      .map(([r]) => r);
  } else {
    sorted = rows
      .map((r, i) => [r, i])
      .sort(([a, ai], [b, bi]) => {
        const aNotBilled = !hierIsBilled(a.read_status);
        const bNotBilled = !hierIsBilled(b.read_status);
        if (aNotBilled !== bNotBilled) return aNotBilled ? -1 : 1;
        return ai - bi; // stable within each group
      })
      .map(([r]) => r);
  }

  const tbody = $("#hier-detail-table tbody");
  tbody.innerHTML = "";
  sorted.forEach((r) => {
    const tr = document.createElement("tr");
    tr.className = hierIsBilled(r.read_status) ? "" : "row-not-billed";
    // "Primary" follows the corrected definition (MP_TYPE IN Principal /
    // Principal acoplado), not the IND_DIST_PPAL flag this drill-down
    // query still happens to return - see hierarchy_analysis.py.
    const isPrimary = ["TIPEQM0003", "TIPEQM0005"].includes(r.mp_type);
    tr.innerHTML = (
      `<td><span class="hx-niss">${escapeHtml(r.niss ?? "")}</span></td>` +
      `<td class="hx-mono">${escapeHtml(r.id_measuring_point ?? "")}</td>` +
      `<td>${isPrimary ? `<span class="hx-pill hx-pill-violet">Primary</span>` : `<span class="hx-pill hx-pill-ghost">Secondary</span>`}</td>` +
      `<td class="hx-num">${escapeHtml(r.perc_dist ?? "")}</td>` +
      `<td>${hxStatusPill(r.read_status)}</td>` +
      `<td class="hx-num"><strong>${escapeHtml(r.ready_usage ?? "")}</strong></td>` +
      `<td class="hx-num">${escapeHtml(r.value ?? "")}</td>` +
      `<td>${hxDate(r.reading_date)}</td>` +
      `<td title="${escapeHtml(r.reading_type ?? "")}">${escapeHtml(r.reading_type_desc || r.reading_type || "")}</td>` +
      `<td title="${escapeHtml(r.id_billing_period ?? "")}">${escapeHtml(r.billing_period_desc || r.id_billing_period || "")}</td>` +
      `<td>${escapeHtml(r.status ?? "")}</td>` +
      `<td class="hx-mono">${escapeHtml(r.id_reading ?? "")}</td>` +
      // Opens the reading-history popup (task #143) for this row's own
      // supply, highlighting the billing period this row itself is at -
      // the analyst's own ask ("highlight the reading in the pop up
      // window when we click it from the details"). No button when the
      // row has no ID_SECTOR_SUPPLY to look up (shouldn't normally
      // happen - every hierarchy member has one - but guards against a
      // blank LEFT JOIN member row).
      (r.id_sector_supply
        ? `<td><button type="button" class="btn btn-pill-sm hier-detail-reading-btn" ` +
          `data-sector-supply="${escapeHtml(r.id_sector_supply)}" ` +
          `data-billing-period="${escapeHtml(r.id_billing_period ?? "")}">📖 Readings</button></td>`
        : `<td></td>`)
    );
    tbody.appendChild(tr);
  });
}

// ---------------- Reading-history popup (task #143) ----------------
function hierRenderReadingModal(rows, checkingBillingPeriod) {
  const tbody = $("#hier-reading-modal-table tbody");
  tbody.innerHTML = "";
  rows.forEach((r) => {
    const tr = document.createElement("tr");
    if (checkingBillingPeriod && String(r.billing_period) === String(checkingBillingPeriod)) {
      tr.className = "row-checking-period";
    }
    tr.innerHTML = (
      `<td>${escapeHtml(r.billing_period ?? "")}</td>` +
      `<td>${escapeHtml(r.id_reading ?? "")}</td>` +
      // RJ 2026-10-07: measuring point type (description, code on hover)
      `<td title="MP ${escapeHtml(r.id_measuring_point ?? "")} · ${escapeHtml(r.mp_type ?? "")}">${escapeHtml(r.mp_type_desc || r.mp_type || "")}</td>` +
      `<td>${escapeHtml(r.reading_type ?? "")}</td>` +
      `<td>${escapeHtml(r.usage_type ?? "")}</td>` +
      `<td>${escapeHtml(r.read_status ?? "")}</td>` +
      `<td>${hxDate(r.prev_date)}</td>` +
      `<td>${hxDate(r.reading_date)}</td>` +
      `<td>${escapeHtml(r.prev_value ?? "")}</td>` +
      `<td>${escapeHtml(r.value ?? "")}</td>` +
      `<td>${escapeHtml(r.reading_usage ?? "")}</td>` +
      `<td><strong>${escapeHtml(r.ready_usage ?? "")}</strong></td>` +
      `<td>${escapeHtml(r.ind_estimate ?? "")}</td>`
    );
    tbody.appendChild(tr);
  });
}

$("#hier-detail-table tbody").addEventListener("click", async (ev) => {
  const btn = ev.target.closest(".hier-detail-reading-btn");
  if (!btn) return;
  const sectorSupply = btn.dataset.sectorSupply;
  const billingPeriod = btn.dataset.billingPeriod;
  if (!sectorSupply) return;
  btn.disabled = true;
  try {
    const data = await api("/api/hierarchy-analysis/reading-history", {
      method: "POST",
      body: { id_sector_supply: sectorSupply },
    });
    hierRenderReadingModal(data.rows, billingPeriod);
    $("#hier-reading-modal-title").textContent =
      `Supply ${sectorSupply} · ${data.rows.length} reading(s)` +
      (billingPeriod ? ` · checking period ${billingPeriod}` : "");
    hxOpenModal("hier-reading-modal-overlay");
  } catch (err) {
    showToast(err.message || "Could not load reading history.", true);
  } finally {
    btn.disabled = false;
  }
});

$("#hier-reading-modal-close-btn").addEventListener("click", () => hxCloseModal("hier-reading-modal-overlay"));
$("#hier-reading-modal-overlay").addEventListener("click", (ev) => {
  if (ev.target.id === "hier-reading-modal-overlay") hxCloseModal("hier-reading-modal-overlay");
});

$("#hier-table tbody").addEventListener("click", async (ev) => {
  const btn = ev.target.closest(".hier-drill-btn");
  if (!btn) return;
  const row = hierRows[Number(btn.dataset.idx)];
  if (!row) return;
  btn.disabled = true;
  try {
    const data = await api("/api/hierarchy-analysis/detail", {
      method: "POST",
      // Scope every child's reading to the SAME billing period the
      // primary row was pending in, not its full reading history.
      body: { id_measuring_point: row.id_measuring_point, id_billing_period: row.id_billing_period },
    });
    hierDetailRows = data.rows;
    hierDetailNotBilledOnly = false;
    $("#hier-detail-filter-notbilled").checked = false;
    hierRenderDetailTable();
    const notBilledCount = hierDetailRows.filter((r) => !hierIsBilled(r.read_status)).length;
    const totalReady = hierDetailRows.reduce((s, r) => s + (Number(r.ready_usage) || 0), 0);
    $("#hier-detail-title").textContent =
      `${row.niss || ""} · measuring point ${row.id_measuring_point}` +
      (row.id_billing_period ? ` · ${row.billing_period_desc || row.id_billing_period}` : "");
    const stat = (label, value, cls = "") => `<div class="hx-mstat ${cls}"><b>${value}</b><span>${label}</span></div>`;
    $("#hier-detail-stats").innerHTML =
      stat("Members", hierDetailRows.length) +
      stat("Not billed", notBilledCount, notBilledCount ? "hx-mstat-warn" : "hx-mstat-ok") +
      stat("Ready usage", totalReady.toLocaleString()) +
      stat("Period", String(row.period_billed) === "1" ? "Billed" : "Open", String(row.period_billed) === "1" ? "hx-mstat-warn" : "");
    hxOpenModal("hier-detail-card");
  } catch (err) {
    showToast(err.message || "Could not load hierarchy detail.", true);
  } finally {
    btn.disabled = false;
  }
});

$("#hier-detail-filter-notbilled").addEventListener("change", () => {
  hierDetailNotBilledOnly = $("#hier-detail-filter-notbilled").checked;
  hierRenderDetailTable();
});

$("#hier-detail-close-btn").addEventListener("click", () => hxCloseModal("hier-detail-card"));
$("#hier-detail-card").addEventListener("click", (ev) => {
  if (ev.target.id === "hier-detail-card") hxCloseModal("hier-detail-card");
});

// Whole-row click opens the detail pop-out (the 🔗 button still works via
// the handler above; this covers clicks anywhere else on the row).
$("#hier-table tbody").addEventListener("click", (ev) => {
  if (ev.target.closest(".hier-drill-btn")) return;
  const tr = ev.target.closest("tr.hx-row");
  if (!tr) return;
  tr.querySelector(".hier-drill-btn")?.click();
});

// --- Pop-out helpers: open/close, maximize, Esc (RJ 2026-09-27: "a
// popout when you press it that can be maximized") -------------------
function hxOpenModal(id) {
  $(`#${id}`).hidden = false;
  document.body.classList.add("hx-modal-open");
}
function hxCloseModal(id) {
  $(`#${id}`).hidden = true;
  if (!$$(".hier-reading-modal-overlay").some((o) => !o.hidden)) document.body.classList.remove("hx-modal-open");
}
document.addEventListener("click", (ev) => {
  const btn = ev.target.closest("[data-maximize]");
  if (!btn) return;
  const box = document.getElementById(btn.dataset.maximize);
  if (!box) return;
  const max = box.classList.toggle("is-max");
  btn.textContent = max ? "⤡" : "⤢";
});
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  // Close the top-most open pop-out only (readings sits above detail).
  if (!$("#hier-reading-modal-overlay").hidden) { hxCloseModal("hier-reading-modal-overlay"); return; }
  if (!$("#hier-detail-card").hidden) hxCloseModal("hier-detail-card");
});

$("#hier-export-csv-btn").addEventListener("click", () => {
  const exportAll = !!$("#hier-export-all")?.checked;
  const visible = hierVisibleIndices(exportAll);
  if (!visible.length) return;
  const header = ["id_measuring_point", "id_main_mp", "niss", "mp_type", "mp_status", "secondary_count", "secondaries_not_sent_count", "id_calculation_module", "calc_module_type", "id_billing_period", "billing_period_desc", "id_reading", "reading_date", "reading_type", "reading_type_desc", "read_status", "period_billed", "ready_usage", "reading_usage"];
  const lines = [header.join(",")];
  visible.forEach((idx) => {
    const r = { ...hierRows[idx] };
    r.period_billed = String(r.period_billed) === "1" ? "Yes" : "No";
    lines.push(header.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = exportAll ? "hierarchy_analysis_all.csv" : "hierarchy_analysis.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

$("#hier-export-xlsx-btn").addEventListener("click", async () => {
  const exportAll = !!$("#hier-export-all")?.checked;
  const visible = hierVisibleIndices(exportAll);
  if (!visible.length) return;
  const btn = $("#hier-export-xlsx-btn");
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Exporting…";
  try {
    const rows = visible.map((idx) => {
      const r = hierRows[idx];
      return {
        id_measuring_point: String(r.id_measuring_point ?? ""),
        id_main_mp: String(r.id_main_mp ?? ""),
        niss: String(r.niss ?? ""),
        mp_type: String(r.mp_type ?? ""),
        mp_status: String(r.mp_status ?? ""),
        secondary_count: String(r.secondary_count ?? ""),
        secondaries_not_sent_count: String(r.secondaries_not_sent_count ?? ""),
        id_calculation_module: String(r.id_calculation_module ?? ""),
        calc_module_type: String(r.calc_module_type ?? ""),
        id_billing_period: String(r.id_billing_period ?? ""),
        billing_period_desc: String(r.billing_period_desc ?? ""),
        id_reading: String(r.id_reading ?? ""),
        reading_date: String(r.reading_date ?? ""),
        reading_type: String(r.reading_type ?? ""),
        reading_type_desc: String(r.reading_type_desc ?? ""),
        read_status: String(r.read_status ?? ""),
        ready_usage: String(r.ready_usage ?? ""),
        reading_usage: String(r.reading_usage ?? ""),
      };
    });
    const resp = await fetch("/api/hierarchy-analysis/export-xlsx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows }),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || `Export failed (HTTP ${resp.status})`);
    }
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = exportAll ? "hierarchy_analysis_all.xlsx" : "hierarchy_analysis.xlsx";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showToast(err.message || "Excel export failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

// ---------------- Bill Issuance Validator: in-page sub-nav (Case 1/2/...) ----------------
// Same "lighter-weight tab switch" idiom as DIFF DATES Anomaly's own
// sub-nav (see that comment above), but keyed off data-biss-sub instead
// of data-da-sub and with its OWN listener - deliberately NOT reusing
// the data-da-sub selector/listener, which is scoped by attribute value
// but still queries ALL `.da-subnav-btn`/`.da-subpage` elements in the
// document; if Bill Issuance's buttons carried data-da-sub too, clicking
// one would strip `is-active` from every DA subnav button (none of
// which match this page's sub value), silently breaking DIFF DATES
// Anomaly's own sub-nav state next time that page is opened. Reuses the
// same `.da-subnav`/`.da-subnav-btn`/`.da-subpage` CSS classes for
// identical styling - those rules are generic tab-bar styling, nothing
// DA-specific about them.
$$(".da-subnav-btn[data-biss-sub]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.bissSub;
    $$(".da-subnav-btn[data-biss-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    $$(".da-subpage[data-biss-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.bissSub === sub));
  });
});

// ---------------- Bill Issuance Validator ----------------
// RJ, 2026-09-15: accounts whose next Electricity/Water bill is stuck
// (BILLING_STATUS ESTFAC0015) behind a Rate (176) bill still being put to
// collection - see app/core/bill_issuance_validator.py's module docstring
// for the full query chain. Stateless, single flat result set.
//
// RJ, 2026-09-14: "enhancing Case 1, I found cases that the next water or
// ele bills can be up to 11 billing period ahead of the rate bills, and
// they are valid... add a column on how much months and then a filter as
// well, i noticed that the excel download is also missing." The query
// itself now scans up to 11 periods ahead by default (see build_stuck_
// bills_query's own docstring - live-confirmed the exact-next-period-only
// version currently finds ZERO accounts, the widened one finds 74) and
// returns `periods_ahead` per row; this adds a client-side min/max filter
// over that already-fetched column (same "filter what's already on
// screen, don't re-query" convention as every other client-side filter in
// this app) plus a real .xlsx export next to the existing CSV one.
//
// RJ, 2026-09-14 (later same day), verbatim: "I wanted the 2 cases merged
// in 1 table, maybe you can do union but there will be clear identifier
// of the case that i can use to filter." Stuck Bill and New Contract
// Match (formerly a second, separate table - see app/core/bill_issuance_
// validator.py's "Case 1: New Contract Match" comment block for that
// pattern's own business rule and the 1102978994 period-uniqueness fix)
// are now merged into ONE `billissRows` array by the server (see
// bill_issuance_detect in web/server.py), each row tagged `pattern` -
// "stuck_bill" or "new_contract". Common columns (reference, notice_
// update_date, id_bill_rate, period_rate) are populated for both
// patterns; pattern-specific columns are blank ("") on rows where they
// don't apply - the table just renders "-" for those cells. The old
// standalone New Contract Match card/table/detect-button and its own
// `billissNc*` state are gone; the standalone API route
// (/api/bill-issuance/case1/new-contract-match/detect) is kept as-is for
// programmatic access to just that one pattern (Case 4 "Unclassified"
// still calls the query builder function directly, not this route).
let billissRows = [];
let billissSortKey = null;
let billissSortDir = 1;

// ---- Bill Issuance Validator: click a KPI card to filter (RJ 2026-10-04) ----
// One active KPI per case. Clicking a filterable card toggles it; clicking
// the "total" card clears it. Cards with no row-level meaning (averages,
// excluded counts) are not clickable.
const bissKpi = { billiss: null, biss2: null, biss3: null, biss4: null };
const BISS_KPI_PRED = {
  billiss: {
    stuck: (r) => r.pattern === "stuck_bill",
    newcontract: (r) => r.pattern === "new_contract",
    electricity: (r) => r.pattern === "stuck_bill" && String(r.offered_service_next) === "1",
    water: (r) => r.pattern === "stuck_bill" && String(r.offered_service_next) === "19",
  },
  // RJ 2026-12-21 "case 2 ... is again not matching it's cards": cards = the sub-tabs, one tab per account
  // (Missing Rate bill first, then period mismatch) so Missing Rate + Period mismatch = Needs action exactly.
  biss2: {
    needsaction: (a) => !a.complete,
    missingbill: (a) => biss2MissingRate(a),
    complete: (a) => a.complete,
    services: (a) => !a.complete && !biss2MissingRate(a),
  },
  biss3: {
    active: (r) => r.with_active_contract === "YES",
    inactive: (r) => r.with_active_contract === "NO",
  },
  biss4: {},
};
const BISS_KPI_CLEAR = { billiss: ["rows"], biss2: ["accounts"], biss3: ["rows", "accounts"], biss4: [] };

// RJ 2026-10-07: "same with the colors of the KPI across the project, i want
// the rows also highlighted by the same color of its kpi". A row gets
// class kpi-row + data-kpi="<card key>"; polish.css keys its colour on
// [data-kpi=...] for BOTH the card and the row, so they can never drift.
// The order lists the most specific KPI first (a row matching several
// cards takes the first).
const BISS_ROW_KPI_ORDER = {
  billiss: ["electricity", "water", "stuck", "newcontract"],
  biss2: ["missingbill", "services", "complete"],
  biss3: ["active", "inactive"],
};
function kpiRowTag(tr, kpi) {
  if (!tr || !kpi) return tr;
  tr.classList.add("kpi-tint");   // NOT "kpi-row" - that's the KPI card grid class
  tr.dataset.kpi = kpi;
  return tr;
}
function bissRowKpi(key, row) {
  return (BISS_ROW_KPI_ORDER[key] || []).find((k) => BISS_KPI_PRED[key][k] && BISS_KPI_PRED[key][k](row)) || null;
}

// RJ 2026-12-08: "for the Bill Issuance, in all cases, add a check box to include customer in fix billing / all or not
// fix billing or fix billing. to determine, use ewa_gccom_fix_billing, ind_active = 1 and end_billing period is null".
// One "Fix billing" selector next to every case's search (cases 1-5, kept in sync): All / Fix billing only / Not in fix
// billing. Accounts = GET /api/fix-billing/active-accounts (OUC_ADMIN.EWA_GCCOM_FIXED_BILLING, IND_ACTIVE = 1 AND
// TO_ID_BILLING_PERIOD IS NULL), matched on the row's account reference.
const bissFix = { mode: "all", set: null, loading: null, count: 0, at: "" };
function bissFixMatch(ref) {
  if (bissFix.mode === "all" || !bissFix.set) return true;
  const inFb = bissFix.set.has(String(ref ?? "").trim());
  return bissFix.mode === "only" ? inFb : !inFb;
}
window.bissFixMatch = bissFixMatch;
function bissFixApply(rows, indices) { return bissFix.mode === "all" ? indices : indices.filter((i) => bissFixMatch(rows[i]?.reference)); }
async function bissFixLoad(fresh = false) {
  if (bissFix.set && !fresh) return;
  if (!bissFix.loading) {
    bissFix.loading = api(`/api/fix-billing/active-accounts${fresh ? "?fresh=1" : ""}`, { quiet: true })
      .then((d) => { bissFix.set = new Set(d.references || []); bissFix.count = d.count || 0; bissFix.at = d.loaded_at || ""; })
      .catch((err) => { showToast(`Fix billing list: ${err.message}`, true); })
      .finally(() => { bissFix.loading = null; bissFixSyncUi(); });
  }
  await bissFix.loading;
}
const BISS_FIX_SEARCH_IDS = ["billiss-search", "biss2-search", "biss3-search", "biss4-search", "bis5-search", "biss15-search"];
function bissFixSyncUi() {
  document.querySelectorAll(".biss-fix-sel").forEach((sel) => {
    sel.value = bissFix.mode;
    sel.title = bissFix.set ? `${bissFix.count.toLocaleString()} accounts in fix billing (IND_ACTIVE = 1, no end period) - loaded ${bissFix.at}`
      : "Fix billing list not loaded yet";
  });
}
function bissFixRerender() {
  try { billissRenderTable(); } catch (_) { /* case not loaded */ }
  try { biss2RenderTable(); } catch (_) { }
  try { biss3RenderTable(); } catch (_) { }
  try { biss4RenderTable(biss4LastData); } catch (_) { }
  try { window.bissCase5?.applyFilters?.(); } catch (_) { }
  try { window.bissCase15?.applyFilters?.(); } catch (_) { }
}
window.bissFixInstall = function () {   // called again by pages built after app.js (sg-biss-case15.js)
  BISS_FIX_SEARCH_IDS.forEach((id) => {
    const inp = document.getElementById(id); if (!inp || inp.parentElement.querySelector(".biss-fix-sel")) return;
    const wrap = document.createElement("label");
    wrap.className = "biss-fix-wrap";
    wrap.innerHTML = `<span>Fix billing</span><select class="text-input text-input-sm biss-fix-sel">` +
      `<option value="all">All customers</option><option value="only">Fix billing only</option><option value="exclude">Not in fix billing</option></select>`;
    inp.after(wrap);
    wrap.querySelector("select").addEventListener("change", async (e) => {
      bissFix.mode = e.target.value; bissFixSyncUi();
      if (bissFix.mode !== "all") await bissFixLoad();
      bissFixRerender();
    });
  });
  bissFixSyncUi();
  // load the list when the Bill Issuance page is opened, so the selector tooltip shows the count
  if (!bissFix.bound) { bissFix.bound = true; document.querySelector('.nav-item[data-page="billissuance"]')?.addEventListener("click", () => bissFixLoad()); }
};
window.bissFixInstall();

function bissKpiApply(key, rows, indices) {
  const pred = bissKpi[key] && BISS_KPI_PRED[key][bissKpi[key]];
  return pred ? indices.filter((i) => pred(rows[i])) : indices;
}

function bissKpiCardsHtml(key, cards) {
  return cards.map(([kpi, icon, label, value]) => {
    const filt = !!BISS_KPI_PRED[key][kpi];
    const clear = BISS_KPI_CLEAR[key].includes(kpi);
    let active = filt ? bissKpi[key] === kpi : (clear && !bissKpi[key]);
    // Case 2: a KPI also lights up when its matching sub-tab / Status is on.
    if (key === "biss2" && !bissKpi.biss2 && typeof biss2ActiveKpi === "function") {
      active = biss2ActiveKpi() === kpi;
    }
    const tip = filt ? (active ? "Click to clear this filter" : "Click to show only these") : clear ? "Click to show all" : "";
    return `<div class="kpi-card${filt || clear ? " kpi-card-clickable" : ""}${active ? " is-active" : ""}" data-kpi="${kpi}"${tip ? ` title="${tip}"` : ""}>
      <div class="kpi-value">${value}</div>
      <div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${label}</div>
    </div>`;
  }).join("");
}

function bissKpiWire(key, rowSel, rerender, beforeApply) {
  $(rowSel)?.addEventListener("click", (e) => {
    const card = e.target.closest(".kpi-card[data-kpi]");
    if (!card) return;
    const kpi = card.dataset.kpi;
    if (BISS_KPI_PRED[key][kpi]) bissKpi[key] = bissKpi[key] === kpi ? null : kpi;
    else if (BISS_KPI_CLEAR[key].includes(kpi)) bissKpi[key] = null;
    else return;
    if (beforeApply) beforeApply(bissKpi[key]);
    rerender();
  });
}

function billissVisibleIndices(ignoreFilters = false) {
  let indices = billissRows.map((_, i) => i);
  if (!ignoreFilters) {
    const min = Number($("#billiss-ahead-min")?.value) || 1;
    const max = Number($("#billiss-ahead-max")?.value) || 11;
    // Months-ahead filter only makes sense for Stuck Bill rows -
    // New Contract Match rows have no periods_ahead value and always pass.
    indices = indices.filter((i) => {
      const r = billissRows[i];
      if (r.pattern !== "stuck_bill") return true;
      const n = Number(r.periods_ahead);
      return Number.isFinite(n) && n >= min && n <= max;
    });
    const pattern = $("#billiss-pattern-filter")?.value || "";
    if (pattern) indices = indices.filter((i) => billissRows[i].pattern === pattern);
    const term = ($("#billiss-search")?.value || "").trim().toLowerCase();
    if (term) indices = indices.filter((i) => String(billissRows[i].reference ?? "").toLowerCase().includes(term));
    indices = bissFixApply(billissRows, indices);   // RJ 2026-12-08 fix billing filter
    indices = bissKpiApply("billiss", billissRows, indices);
  }
  if (billissSortKey) {
    indices.sort((a, b) => _hierCompareValues(billissRows[a][billissSortKey], billissRows[b][billissSortKey], billissSortDir));
  }
  return indices;
}

function billissRenderKpiRow() {
  // No duplicates by design (RJ, 2026-09-15: "i dont want duplicates") -
  // one row per account, Electricity preferred over Water - so among
  // Stuck Bill rows, "rows" and "distinct accounts" are always the same
  // number; only the Electricity/Water split is worth its own card.
  const stuckRows = billissRows.filter((r) => r.pattern === "stuck_bill");
  const ncRows = billissRows.filter((r) => r.pattern === "new_contract");
  const electricityCount = stuckRows.filter((r) => String(r.offered_service_next) === "1").length;
  const waterCount = stuckRows.filter((r) => String(r.offered_service_next) === "19").length;
  const aheadValues = stuckRows.map((r) => Number(r.periods_ahead)).filter((n) => Number.isFinite(n));
  const avgAhead = aheadValues.length ? (aheadValues.reduce((a, b) => a + b, 0) / aheadValues.length).toFixed(1) : "—";
  const cards = [
    ["rows", "🧾", "Total rows", billissRows.length],
    ["stuck", "⛔", "Stuck Bill", stuckRows.length],
    ["newcontract", "🆕", "New Contract Match", ncRows.length],
    ["electricity", "⚡", "Electricity blocked", electricityCount],
    ["water", "💧", "Water blocked (Electricity OK)", waterCount],
    ["avgahead", "📅", "Avg. months ahead (Stuck Bill)", avgAhead],
  ];
  hxGaugesAbove("#billiss-kpi-row", [
    { label: "Stuck Bill", count: stuckRows.length, total: billissRows.length, c1: "#ef4444", c2: "#f97316" },
    { label: "New Contract Match", count: ncRows.length, total: billissRows.length, c1: "#6366f1", c2: "#06b6d4" },
    { label: "Electricity blocked (of stuck)", count: electricityCount, total: stuckRows.length, c1: "#f59e0b", c2: "#eab308" },
  ]);
  $("#billiss-kpi-row").innerHTML = bissKpiCardsHtml("billiss", cards);
}
bissKpiWire("billiss", "#billiss-kpi-row", () => billissRenderTable());

const _billissPatternLabel = { stuck_bill: "Stuck Bill", new_contract: "New Contract Match" };

// RJ 2026-10-04: Case 1 row selection - only checked bills go into the
// release script. Keyed by ID_BILL_RATE so it survives sort/filter.
let billissSelected = new Set();
const _billissKey = (r) => String(r.id_bill_rate ?? "");

function billissUpdateSelectionUI(visible) {
  visible = visible || billissVisibleIndices();
  const all = $("#billiss-select-all");
  const nVis = visible.filter((i) => billissSelected.has(_billissKey(billissRows[i]))).length;
  if (all) {
    all.checked = visible.length > 0 && nVis === visible.length;
    all.indeterminate = nVis > 0 && nVis < visible.length;
  }
  const n = billissSelected.size;
  $("#billiss-selection-hint").textContent = n
    ? `${n} bill(s) selected for the release script.`
    : "☝️ Check one or more rows in the table above to enable Generate.";
  $("#billiss-release-generate-btn").disabled = n === 0 || state.role === "viewer";
}

function billissRenderTable() {
  const visible = billissVisibleIndices();
  const tbody = $("#billiss-table tbody");
  tbody.innerHTML = "";
  renderFilteredCount("#billiss-filtered-count", visible.length, billissRows.length);
  visible.forEach((idx) => {
    const r = billissRows[idx];
    const tr = document.createElement("tr");
    const key = _billissKey(r);
    tr.innerHTML = (
      `<td><input type="checkbox" class="billiss-row-cb" data-key="${escapeHtml(key)}"${billissSelected.has(key) ? " checked" : ""} /></td>` +
      `<td>${escapeHtml(r.reference ?? "")}</td>` +
      `<td>${escapeHtml(_billissPatternLabel[r.pattern] ?? r.pattern ?? "")}</td>` +
      `<td>${escapeHtml(r.notice_update_date ?? "")}</td>` +
      `<td>${escapeHtml(r.id_bill_rate ?? "")}</td>` +
      `<td>${escapeHtml(r.period_rate ?? "")}</td>` +
      `<td>${escapeHtml(r.id_bill_next ?? "") || "-"}</td>` +
      `<td title="ID_OFFERED_SERVICE ${escapeHtml(r.offered_service_next ?? "")}">${escapeHtml(r.offered_service_next_desc ?? r.offered_service_next ?? "") || "-"}</td>` +
      `<td>${escapeHtml(r.period_next ?? "") || "-"}</td>` +
      `<td>${escapeHtml(r.periods_ahead ?? "") || "-"}</td>` +
      `<td title="${escapeHtml(r.status_next ?? "")}">${escapeHtml(r.status_next_desc ?? r.status_next ?? "") || "-"}</td>` +
      `<td>${escapeHtml(r.billing_status_desc ?? "") || "-"}</td>` +
      `<td>${escapeHtml(r.last_billing_date ?? "") || "-"}</td>` +
      `<td>${escapeHtml(r.contract_from_date ?? "") || "-"}</td>` +
      `<td>${escapeHtml(r.contract_status ?? "") || "-"}</td>`
    );
    if (billissSelected.has(key)) tr.classList.add("is-selected");
    kpiRowTag(tr, bissRowKpi("billiss", r));
    tbody.appendChild(tr);
  });
  billissUpdateSelectionUI(visible);
  billissRenderKpiRow();
  $("#billiss-export-csv-btn").hidden = billissRows.length === 0;
  $("#billiss-export-xlsx-btn").hidden = billissRows.length === 0;
  $("#billiss-export-all-wrap").hidden = billissRows.length === 0;
}

hierWireSortableHeaders(
  "#billiss-table",
  () => billissSortKey, (k) => { billissSortKey = k; },
  () => billissSortDir, (d) => { billissSortDir = d; },
  billissRenderTable,
);

$("#billiss-table tbody").addEventListener("change", (e) => {
  const cb = e.target.closest(".billiss-row-cb");
  if (!cb) return;
  if (cb.checked) billissSelected.add(cb.dataset.key); else billissSelected.delete(cb.dataset.key);
  cb.closest("tr").classList.toggle("is-selected", cb.checked);
  billissUpdateSelectionUI();
});
$("#billiss-select-all").addEventListener("change", (e) => {
  const visible = billissVisibleIndices();
  visible.forEach((i) => {
    const k = _billissKey(billissRows[i]);
    if (e.target.checked) billissSelected.add(k); else billissSelected.delete(k);
  });
  billissRenderTable();
});
$("#billiss-ahead-min").addEventListener("input", () => billissRenderTable());
$("#billiss-ahead-max").addEventListener("input", () => billissRenderTable());
$("#billiss-search").addEventListener("input", () => billissRenderTable());
$("#billiss-pattern-filter").addEventListener("change", () => billissRenderTable());

$("#billiss-detect-btn").addEventListener("click", async () => {
  const btn = $("#billiss-detect-btn");
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = "Scanning…";
  try {
    const data = await api("/api/bill-issuance/detect", { method: "POST" });
    billissRows = data.rows;
    billissSelected = new Set();
    billissSortKey = null;
    billissSortDir = 1;
    $("#billiss-ahead-min").value = "1";
    $("#billiss-ahead-max").value = String(data.max_periods_ahead || 11);
    $("#billiss-search").value = "";
    $("#billiss-pattern-filter").value = "";
    document.querySelectorAll("#billiss-table thead th[data-sort]").forEach((h) => {
      h.querySelector(".stats-table-sort-arrow")?.remove();
    });
    billissRenderTable();
    $("#billiss-summary").textContent = data.possibly_truncated
      ? `${billissRows.length} row(s) found (${data.stuck_bill_count} Stuck Bill, ${data.new_contract_match_count} New Contract Match - one or both may be capped at their own limit, list may be incomplete).`
      : `${billissRows.length} row(s) found: ${data.stuck_bill_count} Stuck Bill (up to ${data.max_periods_ahead} billing period(s) ahead), ${data.new_contract_match_count} New Contract Match.`;
    // RJ 2026-12-21: Case 5 (temp stop 5002 / 5003 / 5004) is detected first - its accounts are not repeated here
    if (data.excluded_case5_accounts) $("#billiss-summary").textContent += ` ${data.excluded_case5_accounts} account(s) hidden because they're already in Case 5 (temp stop).`;
  } catch (err) {
    showToast(err.message || "Scan failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

const _billissCsvHeader = ["id_payment_form", "reference", "pattern", "notice_update_date", "id_bill_rate", "period_rate", "id_bill_next", "offered_service_next", "offered_service_next_desc", "period_next", "periods_ahead", "status_next", "status_next_desc", "billing_status_desc", "last_billing_date", "contract_from_date", "contract_status"];

$("#billiss-export-csv-btn").addEventListener("click", () => {
  const exportAll = !!$("#billiss-export-all")?.checked;
  const visible = billissVisibleIndices(exportAll);
  if (!visible.length) return;
  const lines = [_billissCsvHeader.join(",")];
  visible.forEach((idx) => {
    const r = billissRows[idx];
    lines.push(_billissCsvHeader.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = exportAll ? "bill_issuance_validator_all.csv" : "bill_issuance_validator.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

$("#billiss-export-xlsx-btn").addEventListener("click", async () => {
  const exportAll = !!$("#billiss-export-all")?.checked;
  const visible = billissVisibleIndices(exportAll);
  if (!visible.length) return;
  const btn = $("#billiss-export-xlsx-btn");
  btn.disabled = true;
  try {
    const rows = visible.map((idx) => {
      const r = billissRows[idx];
      return {
        reference: r.reference ?? "", pattern: r.pattern ?? "", notice_update_date: r.notice_update_date ?? "",
        id_bill_rate: r.id_bill_rate ?? "", period_rate: r.period_rate ?? "",
        id_bill_next: r.id_bill_next ?? "", offered_service_next_desc: r.offered_service_next_desc ?? "",
        period_next: r.period_next ?? "", periods_ahead: r.periods_ahead ?? "",
        status_next_desc: r.status_next_desc ?? "",
        billing_status_desc: r.billing_status_desc ?? "", last_billing_date: r.last_billing_date ?? "",
        contract_from_date: r.contract_from_date ?? "", contract_status: r.contract_status ?? "",
      };
    });
    const res = await fetch("/api/bill-issuance/export-xlsx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || "Export failed.");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = exportAll ? "bill_issuance_case1_all.xlsx" : "bill_issuance_case1.xlsx";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showToast(err.message || "Excel export failed.", true);
  } finally {
    btn.disabled = false;
  }
});

// Case 1 "Generate Release Script" - RJ, 2026-09-14: "for case 1, create
// script for all detected, 'Generate Release script'" with RJ's own exact
// UPDATE GCCOM_NOTICE_TMP template. Always acts on every currently
// detected Rate bill (the server re-runs the Stuck Bills scan fresh right
// before generating - same "re-verify at generate time" pattern as Case
// 2's own Generate button) - no row-selection UI here, unlike Case 2/4,
// since RJ's own request was "for all detected", not a per-row pick.
$("#billiss-release-generate-btn").addEventListener("click", async () => {
  const program = $("#billiss-release-program").value.trim();
  const audit_user = $("#billiss-release-user").value.trim();
  const clean = $("#billiss-release-clean-toggle").checked;
  const ids = [...billissSelected].filter(Boolean);
  if (!ids.length) { showToast("Check one or more rows first (or use the select-all box).", true); return; }
  const btn = $("#billiss-release-generate-btn");
  btn.disabled = true;
  try {
    const result = await api("/api/bill-issuance/generate-release", {
      method: "POST",
      body: { program, audit_user, clean, id_bill_rates: ids, max_periods_ahead: Number($("#billiss-ahead-max")?.value) || 11 },
    });
    $("#billiss-release-output").textContent = result.sql_text;
    let msg = `Release script generated: ${result.bill_count} of ${ids.length} selected bill(s).`;
    if (result.warnings.length) msg += `  ${result.warnings.length} warning(s) - see comments at the top of the script.`;
    showToast(msg);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    billissUpdateSelectionUI();
  }
});

$("#billiss-release-copy-btn").addEventListener("click", async () => {
  const text = $("#billiss-release-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Release script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
});

$("#billiss-release-download-btn").addEventListener("click", () => {
  const text = $("#billiss-release-output").textContent;
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "bill_issuance_case1_release.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// Case 1 "New Contract Match" - RJ, 2026-09-14 (later same day), verbatim:
// "incorporate in case 1, the existing case 1 is ok, now i only want to
// add the case that its is only rate which is in pending validation
// notice_tmp and invoicing gccom_bill, the contract start (from_date) of
// gccom_contracted service is same as last_billing_date of gccom_bill" -
// see app/core/bill_issuance_validator.py's own "Case 1: New Contract
// Match" comment block for RJ's exact starting SQL and the uniqueness-
// filter fix he explicitly asked for. Originally its own second, flat
// table within the Case 1 tab; RJ, 2026-09-14 (later still, same day)
// then asked to merge it with Stuck Bill into one table with a filterable
// case identifier (see the "billissRows" comment block above) - the
// billissNc* UI state/table/detect-button that used to live here is gone,
// its rows now render as `pattern: "new_contract"` inside #billiss-table.
// The standalone API route (/api/bill-issuance/case1/new-contract-match/
// detect) is unchanged and still callable directly.

// ---------------- Bill Issuance Validator: Case 2 (terminated account, --
// billing-period mismatch) ----------------
// RJ, 2026-09-15, redesigned 2026-09-16/17 (RJ's own words: "i want to
// see clearly the grouped account and which one has an issue... the idea
// is i only want to see the accounts, maybe its a drill down to show the
// bills"). See app/core/bill_issuance_validator.py's Case 2 comment
// block for the full business-rule narrative, RJ's own 342702 example,
// and the 2026-09-17 performance fix (index seeks defeated by N'...'
// string literals - see app/core/sql_format.py). One row per ACCOUNT
// (not per bill/service) with an expandable drill-down for per-service
// detail - reuses the same sort-header convention as Case 1/Hierarchy
// Analysis, plus a checkbox column (same idiom as Detect All's
// da-cleanup-select-all/daCleanupSelected) so the analyst can scope the
// generated script to specific accounts, or leave nothing checked to
// generate for every flagged account (see biss2-generate-btn).
let biss2Accounts = [];
let biss2SortKey = null;
let biss2SortDir = 1;
let biss2Selected = new Set(); // selected row indices - into biss2Accounts
const bissRelScan = {}; // last scan scope per case - reused by the complete-account release script
let biss2Expanded = new Set(); // expanded row indices - into biss2Accounts

// RJ, 2026-09-17: "add the filters and sort" - sort (column headers) was
// already wired below; this is the missing filter half. Plain substring
// match against the account REFERENCE, same "search box narrows the
// visible rows, doesn't re-query" convention as Detect All's own search
// box (see daCleanupSearchTerm elsewhere in this file).
function biss2VisibleIndices(ignoreFilters = false) {
  // RJ, 2026-09-17: "I need to have a filter to see the complete one, or
  // to see only the ones with missing" - replaced the old single "Show
  // Complete accounts too" checkbox with a proper 3-way status filter.
  // RJ, 2026-09-14: "you did not add the filter to see the ones that need
  // action where the bill is missing" - "needs action" was conflating two
  // different reasons (no bill found at all vs. a bill that just needs
  // its period moved - see _case2_group_rows_by_account's own docstring
  // server-side), so this now has dedicated missing-bill/period-mismatch
  // options alongside the original "either reason" one.
  // RJ, 2026-09-14 (later same day): "add additional filter on case 2,
  // check box to say with missing bill or not" - added as a standalone
  // checkbox that ANDs on top of whatever the status dropdown already
  // shows (e.g. "All" + checked narrows to every account, complete or
  // not, that has ever had a missing bill), rather than folding it into
  // the dropdown's own mutually-exclusive options.
  // `ignoreFilters=true` is used by the Export All button (see
  // biss2AllIndices) to get every row in current sort order, skipping
  // the status/search/missing-bill filters entirely.
  let indices = biss2Accounts.map((_, i) => i);
  if (!ignoreFilters) {
    // RJ 2026-09-30 sub-tabs: the active tab is the primary filter; the
    // Status dropdown only applies on the "All" tab.
    const tabFn = BISS2_TABS[biss2Tab]?.match;
    if (tabFn) indices = indices.filter((i) => tabFn(biss2Accounts[i]));
    const statusFilter = biss2Tab === "all" ? ($("#biss2-status-filter")?.value || "needs-action") : "all";
    const term = ($("#biss2-search")?.value || "").trim().toLowerCase();
    const missingBillOnly = !!$("#biss2-missing-bill-only")?.checked;
    if (statusFilter === "needs-action") indices = indices.filter((i) => !biss2Accounts[i].complete);
    else if (statusFilter === "missing-bill") indices = indices.filter((i) => biss2Accounts[i].missing_bill_count > 0);
    else if (statusFilter === "period-mismatch") indices = indices.filter((i) => biss2Accounts[i].period_mismatch_count > 0);
    else if (statusFilter === "complete") indices = indices.filter((i) => biss2Accounts[i].complete);
    if (missingBillOnly) indices = indices.filter((i) => biss2Accounts[i].missing_bill_count > 0);
    // RJ 2026-09-30: "a filter on which bill is missing".
    const missingSvc = $("#biss2-missing-service")?.value || "";
    if (missingSvc) indices = indices.filter((i) => (biss2Accounts[i].missing_services || []).includes(missingSvc));
    if (term) indices = indices.filter((i) => String(biss2Accounts[i].reference ?? "").toLowerCase().includes(term));
    indices = bissFixApply(biss2Accounts, indices);   // RJ 2026-12-08 fix billing filter
    indices = bissKpiApply("biss2", biss2Accounts, indices);
  }
  if (biss2SortKey) {
    indices.sort((a, b) => _hierCompareValues(biss2Accounts[a][biss2SortKey], biss2Accounts[b][biss2SortKey], biss2SortDir));
  }
  return indices;
}

// Case 2 sub-tabs (RJ 2026-09-30): "1. Accounts with missing rate bill,
// 2 is accounts needing action period mismatch, 3 accounts already complete".
// RJ 2026-12-21: an account needing action sits in ONE tab - Missing Rate bill first (fix the Rate bill, then it
// moves to Period mismatch on the next scan), so the two tab counts add up to "Accounts needing action".
function biss2MissingRate(a) { return !a.complete && (a.missing_services || []).includes("Rate"); }
const BISS2_TABS = {
  "missing-rate": {
    match: (a) => biss2MissingRate(a),
    mode: "missing_rate",
    hint: "Terminated accounts whose Rate final bill is missing. Generate = anomaly INSERTs (GCCOM_ANOMALOUS + GCCOM_DETECTED_ANOMALY) + COD_PERIODICITY fix where NULL.",
  },
  "period-mismatch": {
    match: (a) => !a.complete && !biss2MissingRate(a),
    mode: "period_mismatch",
    hint: "Accounts with a final bill in the wrong billing period (still Invoicing). Generate = GCCOM_BILL + GCCOM_ITEMS_TO_BILL period UPDATEs.",
  },
  "complete": {
    match: (a) => a.complete,
    mode: null,
    hint: "Every service's final bill already aligned (or already invoiced). Generate = release script for the pending notices (5000 / 5002 / 5003 / 5004NOTEMP -> 1000NOTEMP).",
  },
  "all": { match: null, mode: "", hint: "Every scanned account - use the Status dropdown to narrow." },
};
let biss2Tab = "missing-rate";

function biss2UpdateTabs() {
  Object.entries(BISS2_TABS).forEach(([k, t]) => {
    const el = document.querySelector(`#biss2-tabs [data-count="${k}"]`);
    if (el) el.textContent = (t.match ? biss2Accounts.filter(t.match) : biss2Accounts).length;
  });
  $$("#biss2-tabs [data-biss2-tab]").forEach((b) => b.classList.toggle("is-active", b.dataset.biss2Tab === biss2Tab));
  $("#biss2-tab-hint").textContent = BISS2_TABS[biss2Tab].hint;
  $("#biss2-status-wrap").hidden = biss2Tab !== "all";
  const gen = $("#biss2-generate-btn");
  if (gen) gen.disabled = state.role === "viewer" || BISS2_TABS[biss2Tab].mode === null;
  // RJ 2026-10-04: show only the script card that fits the selected tab -
  // Complete = release script; every other tab = update script.
  const isComplete = biss2Tab === "complete" ||
    (biss2Tab === "all" && $("#biss2-status-filter")?.value === "complete");
  const upd = $("#biss2-update-card");
  const rel = document.querySelector('.biss-rel-card[data-biss-rel="case2"]');
  if (upd) upd.hidden = isComplete;
  if (rel) rel.hidden = !isComplete;
}

biss2UpdateTabs(); // initial state (before the first scan)

$("#biss2-tabs").addEventListener("click", (e) => {
  const b = e.target.closest("[data-biss2-tab]");
  if (!b) return;
  biss2Tab = b.dataset.biss2Tab;
  bissKpi.biss2 = null; // picking a tab replaces any KPI filter
  biss2Selected = new Set();
  biss2RenderTable();
});

function biss2RenderKpiRow() {
  const total = biss2Accounts.length;
  const needsAction = biss2Accounts.filter((a) => !a.complete).length;
  const complete = total - needsAction;
  // RJ 2026-11-08: "the cards are not updated" - this card summed needs_update_count, which also
  // counts MISSING bills (79 live) while its tab "Needs action - period mismatch" shows 0. It now
  // counts only services whose final bill exists but sits in the wrong period, same as the tab.
  // RJ 2026-12-21 "again not matching it's cards": the cards are the sub-tabs, counted in accounts, one tab per
  // account - Missing Rate bill + Period mismatch = Needs action, Needs action + Complete = total.
  const missingRate = biss2Accounts.filter(BISS2_TABS["missing-rate"].match).length;
  const periodMismatch = biss2Accounts.filter(BISS2_TABS["period-mismatch"].match).length;
  const cards = [
    ["accounts", "🧾", "Terminated accounts with a pending notice", total],
    ["needsaction", "⚠️", "Accounts needing action", needsAction],
    ["missingbill", "❓", "Missing Rate bill", missingRate],
    ["services", "🔧", "Needs action - period mismatch", periodMismatch],
    ["complete", "✅", "Accounts already Complete", complete],
  ];
  hxGaugesAbove("#biss2-kpi-row", [
    { label: "Accounts needing action", count: needsAction, total, c1: "#f59e0b", c2: "#f97316" },
    { label: "Accounts already complete", count: complete, total, c1: "#10b981", c2: "#22c55e" },
    { label: "Missing Rate bill", count: missingRate, total, c1: "#ef4444", c2: "#ec4899" },
  ]);
  $("#biss2-kpi-row").innerHTML = bissKpiCardsHtml("biss2", cards);
}
// KPIs count across every account, so a KPI filter switches to the "All"
// tab (Status = All) - otherwise e.g. "Complete" on the Missing Rate tab
// would always show 0 rows.
bissKpiWire("biss2", "#biss2-kpi-row", () => { biss2Selected = new Set(); biss2RenderTable(); }, (kpi) => {
  // RJ 2026-10-07: "Accounts already Complete" must land on the Complete
  // tab, so the RELEASE script card shows (not the BP-update card).
  // RJ 2026-10-07: "automatically select also the tab, if the same kpi is
  // selected" - a KPI with its own sub-tab switches to that tab (so the right
  // script card shows); the others go to All with the matching Status.
  const KPI_TAB = { complete: "complete", services: "period-mismatch", missingbill: "missing-rate" };   // RJ 2026-12-21: card = tab
  if (kpi && KPI_TAB[kpi]) { biss2Tab = KPI_TAB[kpi]; bissKpi.biss2 = null; return; }
  biss2Tab = "all";
  const sf = $("#biss2-status-filter");
  if (sf) sf.value = ({ needsaction: "needs-action", missingbill: "missing-bill" })[kpi] || "all";
  if (kpi === "missingbill") bissKpi.biss2 = null;   // the Status filter already does it
});

// Tab -> KPI card it corresponds to, so the KPI lights up with its tab.
const BISS2_TAB_KPI = { complete: "complete", "period-mismatch": "services", "missing-rate": "missingbill" };
function biss2ActiveKpi() {
  if (BISS2_TAB_KPI[biss2Tab]) return BISS2_TAB_KPI[biss2Tab];
  if (biss2Tab !== "all") return null;
  const sf = $("#biss2-status-filter")?.value;
  return ({ "needs-action": "needsaction", "missing-bill": "missingbill", complete: "complete", all: "accounts" })[sf] || null;
}

function biss2RenderServiceRows(idx) {
  const acct = biss2Accounts[idx];
  const rows = acct.services.map((s) => (
    `<tr class="biss2-service-row ${s.needs_update ? "row-needs-action" : ""}">` +
      `<td></td><td></td>` +
      `<td title="ID_OFFERED_SERVICE ${escapeHtml(s.id_offered_service ?? "")}">${escapeHtml(s.offered_service_desc || s.id_offered_service || "")}</td>` +
      `<td colspan="3">Final bill (termination date ${escapeHtml(s.end_date ?? "")}): ` +
        (s.id_bill
          ? `Bill ${escapeHtml(s.id_bill)}, period ${escapeHtml(s.id_billing_period ?? "")}, status ${escapeHtml(s.billing_status ?? "")}`
          : `<span class="hx-pill hx-pill-billed">❓ ${escapeHtml(s.offered_service_desc || "Bill")} bill missing</span> - no bill dated this service's termination date`) +
      `</td>` +
      `<td>${s.needs_update ? "⚠️ Needs update" : "✅ OK"}</td>` +
    `</tr>`
  )).join("");
  return rows;
}

// Case 2 row markup - RJ, 2026-09-13: "its difficult to copy the account,
// also can you use a different look and feel, a modern one where each row
// is clearly recognized the design is so bad." Account number now gets
// its own dedicated copy button (data-biss2-copy) instead of relying on
// manual text selection inside a click-to-toggle cell, and status is a
// pill badge (.biss2-status-pill) instead of plain text. The account
// text itself still expands the row on click (data-biss2-toggle) since
// that's a bigger, more forgiving click target than just the chevron -
// the copy button uses stopPropagation so it never triggers the toggle.
function biss2RenderTable() {
  const visible = biss2VisibleIndices();
  const tbody = $("#biss2-table tbody");
  tbody.innerHTML = "";
  renderFilteredCount("#biss2-filtered-count", visible.length, biss2Accounts.length);
  visible.forEach((idx) => {
    const acct = biss2Accounts[idx];
    const expanded = biss2Expanded.has(idx);
    const tr = document.createElement("tr");
    tr.className = `biss2-account-row ${acct.complete ? "is-complete" : "is-needs-action"} ${expanded ? "is-expanded" : ""}`;
    const td0 = document.createElement("td");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = biss2Selected.has(idx);
    cb.addEventListener("change", () => {
      if (cb.checked) biss2Selected.add(idx); else biss2Selected.delete(idx);
      $("#biss2-select-all").checked = visible.length > 0 && visible.every((i) => biss2Selected.has(i));
    });
    td0.appendChild(cb);
    tr.appendChild(td0);
    const ref = escapeHtml(acct.reference ?? "");
    tr.insertAdjacentHTML("beforeend", (
      `<td class="biss2-toggle-cell" data-biss2-toggle="${idx}">${expanded ? "▾" : "▸"}</td>` +
      `<td><div class="biss2-account-cell">` +
        `<span class="biss2-account-num" data-biss2-toggle="${idx}">${ref}</span>` +
        `<button type="button" class="biss2-copy-btn" data-biss2-copy="${ref}" title="Copy account number">📋</button>` +
      `</div></td>` +
      `<td>${acct.service_count}</td>` +
      `<td>${acct.needs_update_count}</td>` +
      // RJ 2026-09-30: "an indicator to see immediately what is the missing bill"
      `<td>${(acct.missing_services || []).map((s) =>
        `<span class="hx-pill ${s === "Rate" ? "hx-pill-billed" : "hx-pill-amber"}" title="${escapeHtml(s)} final bill missing${s === "Rate" ? " - Generate adds the anomaly INSERTs" : ""}">❓ ${escapeHtml(s)}</span>`).join(" ") || '<span class="hint-text">—</span>'}</td>` +
      `<td>${escapeHtml(acct.target_period ?? "")}</td>` +
      `<td><span class="biss2-status-pill ${acct.complete ? "is-complete" : "is-needs-action"}">${acct.complete ? "✅ Complete" : "⚠️ Needs action"}</span></td>`
    ));
    kpiRowTag(tr, bissRowKpi("biss2", acct));
    tbody.appendChild(tr);
    if (expanded) {
      tbody.insertAdjacentHTML("beforeend", biss2RenderServiceRows(idx));
    }
  });
  tbody.querySelectorAll("[data-biss2-toggle]").forEach((el) => {
    el.addEventListener("click", () => {
      const idx = Number(el.dataset.biss2Toggle);
      if (biss2Expanded.has(idx)) biss2Expanded.delete(idx); else biss2Expanded.add(idx);
      biss2RenderTable();
    });
  });
  tbody.querySelectorAll("[data-biss2-copy]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const value = btn.dataset.biss2Copy || "";
      biss2CopyAccount(value, btn);
    });
  });
  biss2RenderKpiRow();
  biss2UpdateTabs();
  $("#biss2-export-csv-btn").hidden = biss2Accounts.length === 0;
  $("#biss2-export-all-wrap").hidden = biss2Accounts.length === 0;
  $("#biss2-select-all").checked = visible.length > 0 && visible.every((i) => biss2Selected.has(i));
}

function biss2CopyAccount(value, btn) {
  const done = (ok) => {
    if (!btn) return;
    const original = btn.textContent;
    btn.textContent = ok ? "✓" : "✕";
    btn.classList.toggle("is-copied", ok);
    setTimeout(() => {
      btn.textContent = original;
      btn.classList.remove("is-copied");
    }, 1200);
  };
  // Fallback for contexts without the async Clipboard API, or where it's
  // present but permission is denied (some embedded/kiosk browsers block
  // it outright even for a genuine user click) - a plain textarea +
  // execCommand("copy") still works in those cases.
  const legacyFallback = () => {
    try {
      const ta = document.createElement("textarea");
      ta.value = value;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      done(ok);
    } catch {
      done(false);
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(value).then(() => done(true)).catch(legacyFallback);
  } else {
    legacyFallback();
  }
}

hierWireSortableHeaders(
  "#biss2-table",
  () => biss2SortKey, (k) => { biss2SortKey = k; },
  () => biss2SortDir, (d) => { biss2SortDir = d; },
  biss2RenderTable,
);

$("#biss2-select-all").addEventListener("change", (e) => {
  const visible = biss2VisibleIndices();
  if (e.target.checked) visible.forEach((idx) => biss2Selected.add(idx));
  else visible.forEach((idx) => biss2Selected.delete(idx));
  biss2RenderTable();
});

$("#biss2-status-filter").addEventListener("change", () => biss2RenderTable());
$("#biss2-search").addEventListener("input", () => biss2RenderTable());
$("#biss2-missing-bill-only").addEventListener("change", () => biss2RenderTable());
$("#biss2-missing-service").addEventListener("change", () => biss2RenderTable());

// Missing-bill filter options = service names actually missing in this scan (with counts).
function biss2FillMissingServiceOptions() {
  const sel = $("#biss2-missing-service");
  const cur = sel.value;
  const counts = new Map();
  biss2Accounts.forEach((a) => (a.missing_services || []).forEach((s) => counts.set(s, (counts.get(s) || 0) + 1)));
  sel.innerHTML = `<option value="">Any</option>` + [...counts.entries()].sort((a, b) => b[1] - a[1])
    .map(([s, n]) => `<option value="${escapeHtml(s)}">${escapeHtml(s)} (${n})</option>`).join("");
  sel.value = counts.has(cur) ? cur : "";
}

$("#biss2-detect-btn").addEventListener("click", async () => {
  const btn = $("#biss2-detect-btn");
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = "Scanning…";
  try {
    const daysBack = Number($("#biss2-days-back").value) || 0; // 0 = "All time" (no lookback filter)
    const data = await api(`/api/bill-issuance/case2/detect?days_back=${daysBack}`, { method: "POST" });
    bissRelScan.case2 = { days_back: daysBack };
    biss2Accounts = data.accounts;
    biss2Selected = new Set();
    biss2Expanded = new Set();
    biss2SortKey = null;
    biss2SortDir = 1;
    $("#biss2-search").value = "";
    biss2FillMissingServiceOptions();
    document.querySelectorAll("#biss2-table thead th[data-sort]").forEach((h) => {
      h.querySelector(".stats-table-sort-arrow")?.remove();
    });
    biss2RenderTable();
    $("#biss2-summary").textContent = data.possibly_truncated
      ? `${data.account_count}+ account(s) with a pending notice found (row cap of ${data.limit} hit - list may be incomplete, try a shorter lookback), ${data.accounts_needing_action} needing action (${data.accounts_with_missing_bill} with a missing bill).`
      : `${data.account_count} terminated account(s) with a pending notice found, ${data.accounts_needing_action} needing action (${data.accounts_with_missing_bill} with a missing bill).`;
    if (data.excluded_case5_accounts) $("#biss2-summary").textContent += ` ${data.excluded_case5_accounts} account(s) hidden because they're already in Case 5 (temp stop).`;
    if (data.excluded_case1_accounts) $("#biss2-summary").textContent += ` ${data.excluded_case1_accounts} account(s) hidden because they're already in Case 1.`;
    if (data.excluded_case15_accounts) $("#biss2-summary").textContent += ` ${data.excluded_case15_accounts} account(s) hidden because they're already in Case 1.5.`;
  } catch (err) {
    showToast(err.message || "Scan failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

$("#biss2-export-csv-btn").addEventListener("click", () => {
  // RJ, 2026-09-14 (later same day): "for case 2, i need the bills and
  // status to be included in the export, now it only gives me the
  // account and service count" - the export was account-level only
  // (service_count etc.), with the actual per-service bill/status detail
  // (acct.services[]) only visible in the UI's own drill-down, never in
  // the CSV. Added joined-string columns built from acct.services -
  // same "row per account, bill-level detail as semicolon-joined
  // columns" convention Case 4's own CSV export already uses (see
  // biss4-export-csv-btn below), so each account still exports as one
  // row but now carries every service's bill id, billing period, and
  // status alongside it.
  const exportAll = !!$("#biss2-export-all")?.checked;
  const visible = biss2VisibleIndices(exportAll);
  if (!visible.length) return;
  // RJ 2026-10-05: on the Missing Rate bill tab, export a dedicated row
  // for the Rate service only (its own NISS / contract / bill columns),
  // instead of every service of the account joined together.
  if (biss2Tab === "missing-rate") {
    const rh = ["id_payment_form", "reference", "rate_niss", "rate_id_contracted_service", "rate_end_date",
      "rate_id_bill", "rate_billing_period", "rate_billing_status", "rate_status", "target_period", "other_missing_bills"];
    const out = [rh.join(",")];
    visible.forEach((idx) => {
      const a = biss2Accounts[idx];
      (a.services || []).filter((s) => String(s.id_offered_service) === "176" || s.offered_service_desc === "Rate").forEach((s) => {
        const row = {
          id_payment_form: a.id_payment_form, reference: a.reference,
          rate_niss: s.niss || "", rate_id_contracted_service: s.id_contracted_service || "", rate_end_date: s.end_date || "",
          rate_id_bill: s.id_bill || "(none)", rate_billing_period: s.id_billing_period || "", rate_billing_status: s.billing_status || "",
          rate_status: s.reason === "missing_bill" ? "Missing bill" : s.reason === "period_mismatch" ? "Period mismatch" : "OK",
          target_period: a.target_period || "",
          other_missing_bills: (a.missing_services || []).filter((m) => m !== "Rate").join("; "),
        };
        out.push(rh.map((k) => `"${String(row[k] ?? "").replace(/"/g, '""')}"`).join(","));
      });
    });
    const blob = new Blob([out.join("\n")], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a2 = document.createElement("a");
    a2.href = url; a2.download = exportAll ? "bill_issuance_case2_rate_all.csv" : "bill_issuance_case2_missing_rate.csv";
    document.body.appendChild(a2); a2.click(); a2.remove();
    URL.revokeObjectURL(url);
    return;
  }
  const header = [
    "id_payment_form", "reference", "niss", "service_count", "needs_update_count", "missing_bill_count",
    "missing_bills", "period_mismatch_count", "target_period", "complete",
    "offered_services", "service_niss", "bills", "billing_periods", "billing_statuses",
  ];
  const lines = [header.join(",")];
  visible.forEach((idx) => {
    const a = biss2Accounts[idx];
    // Positionally aligned (NOT independently filtered) - a service with
    // no matching bill (the "missing bill" case) still gets a slot so
    // the Nth entry in every column below is still the same service,
    // rather than the arrays silently drifting out of sync with each
    // other once one column drops an empty value the others don't.
    const services = a.services || [];
    const row = {
      ...a,
      missing_bills: (a.missing_services || []).join("; "),
      niss: (a.niss || []).join("; "),
      service_niss: services.map((s) => s.niss || "-").join("; "),
      offered_services: services.map((s) => s.offered_service_desc || "?").join("; "),
      bills: services.map((s) => s.id_bill || "(none)").join("; "),
      billing_periods: services.map((s) => s.id_billing_period || "-").join("; "),
      billing_statuses: services.map((s) => s.billing_status || "-").join("; "),
    };
    lines.push(header.map((k) => `"${String(row[k] ?? "").replace(/"/g, '""')}"`).join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a2 = document.createElement("a");
  a2.href = url; a2.download = exportAll ? "bill_issuance_validator_case2_all.csv" : "bill_issuance_validator_case2.csv";
  document.body.appendChild(a2); a2.click(); a2.remove();
  URL.revokeObjectURL(url);
});

$("#biss2-generate-btn").addEventListener("click", async () => {
  const program = $("#biss2-program").value.trim();
  if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
  const clean = $("#biss2-clean-toggle").checked;
  // Sub-tabs (RJ 2026-09-30): nothing selected = every account on the
  // ACTIVE tab; the tab also picks which script parts are generated (mode).
  const tab = BISS2_TABS[biss2Tab];
  if (tab.mode === null) { showToast("Nothing to generate for complete accounts.", true); return; }
  // RJ 2026-10-07: on the All tab, complete accounts get the RELEASE script
  // and the rest get the update script - one combined output.
  if (biss2Tab === "all") { await biss2GenerateMixed(program, clean); return; }
  const picked = biss2Selected.size ? [...biss2Selected] : biss2VisibleIndices();
  if (!picked.length) { showToast("No accounts on this tab.", true); return; }
  const selectedForms = [...new Set(picked.map((idx) => String(biss2Accounts[idx].id_payment_form)))];
  const btn = $("#biss2-generate-btn");
  btn.disabled = true;
  try {
    const result = await api("/api/bill-issuance/case2/generate", {
      method: "POST",
      body: { id_payment_forms: selectedForms, program, clean, mode: tab.mode },
    });
    $("#biss2-output").textContent = result.sql_text;
    let msg = `Script generated: ${result.update_count} bill update(s)` +
      (result.anomaly_count ? `, ${result.anomaly_count} missing-Rate-bill anomaly insert(s)` : "") + ".";
    if (result.warnings.length) msg += `  ${result.warnings.length} warning(s) - see comments at the top of the script.`;
    showToast(msg);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = state.role === "viewer";
  }
});

// All tab: checked rows (or every visible row) split into complete ->
// release script (/release-complete) and needs-action -> update script
// (/case2/generate, mode "" = every part). Explicit id lists, never "all".
async function biss2GenerateMixed(program, clean) {
  const picked = biss2Selected.size ? [...biss2Selected] : biss2VisibleIndices();
  if (!picked.length) { showToast("No accounts to generate for.", true); return; }
  const ids = (list) => [...new Set(list.map((a) => String(a.id_payment_form)))];
  const accts = picked.map((i) => biss2Accounts[i]).filter(Boolean);
  const completeIds = ids(accts.filter((a) => a.complete));
  const actionIds = ids(accts.filter((a) => !a.complete));
  const relCard = document.querySelector('.biss-rel-card[data-biss-rel="case2"]');
  const btn = $("#biss2-generate-btn");
  btn.disabled = true;
  const parts = [];
  const msgs = [];
  try {
    if (actionIds.length) {
      const r = await api("/api/bill-issuance/case2/generate", {
        method: "POST", body: { id_payment_forms: actionIds, program, clean, mode: "" },
      });
      parts.push(r.sql_text);
      msgs.push(`${r.update_count} bill update(s)` + (r.anomaly_count ? `, ${r.anomaly_count} anomaly insert(s)` : ""));
    }
    if (completeIds.length) {
      if (!bissRelScan.case2) throw new Error("Scan Terminated Accounts first.");
      const r = await api("/api/bill-issuance/release-complete", {
        method: "POST",
        body: {
          case: "case2", id_payment_forms: completeIds, ...bissRelScan.case2, program,
          // empty -> omit so the server default user applies
          audit_user: relCard?.querySelector("[data-rel-user]")?.value.trim() || undefined,
          clean,
        },
      });
      parts.push(r.sql_text || "-- No complete accounts to release.");
      msgs.push(`${r.account_count} complete account(s) released`);
    }
    $("#biss2-output").textContent = parts.join("\n\n");
    showToast(`Script generated: ${msgs.join("; ")}.`);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = state.role === "viewer";
  }
}

$("#biss2-copy-btn").addEventListener("click", async () => {
  const text = $("#biss2-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Update script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
});

$("#biss2-download-btn").addEventListener("click", () => {
  const text = $("#biss2-output").textContent;
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "bill_issuance_case2_update.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Bill Issuance Validator: Case 3 (All Contract Status -
// Bills Complete) ----------------
// RJ, 2026-09-14: per-account, per-2026-billing-period rows where the
// account's total contracted-service count already exactly equals its
// still-invoicing cycle-bill count for that period - see
// app/core/bill_issuance_validator.py's Case 3 comment block for RJ's own
// verbatim SQL and the "1 by 1, to obtain the correct result" per-period
// reasoning. Read-only/informational (no Generate button - these accounts
// have nothing wrong to fix), flat one-row-per-(account,period) table,
// same sort-header/CSV-export/client-side-search convention as Case 1/2,
// plus a server-side period + With-Active-Contract filter (re-scans on
// Scan click, same idiom as Case 2's days-back dropdown) since those two
// filters change which SQL actually runs, not just which already-fetched
// rows are visible.
let biss3Rows = [];
let biss3SortKey = null;
let biss3SortDir = 1;

async function biss3LoadPeriods() {
  const yearSel = $("#biss3-year");
  const periodSel = $("#biss3-period-filter");
  const year = Number(yearSel.value) || bill_issuance_case3_default_year;
  try {
    const data = await api(`/api/bill-issuance/case3/billing-periods?year=${year}`, { method: "GET" });
    const current = periodSel.value;
    periodSel.innerHTML = `<option value="">All ${year} periods</option>` + data.periods.map((p) =>
      `<option value="${escapeHtml(p.id_billing_period)}">${escapeHtml(p.period_name)}</option>`
    ).join("");
    if ([...periodSel.options].some((o) => o.value === current)) periodSel.value = current;
  } catch (_) { /* not fatal - period dropdown just stays on "All periods" */ }
}
const bill_issuance_case3_default_year = 2026;
$("#biss3-year").addEventListener("change", biss3LoadPeriods);

function biss3VisibleIndices(ignoreFilters = false) {
  let indices = biss3Rows.map((_, i) => i);
  if (!ignoreFilters) {
    const term = ($("#biss3-search")?.value || "").trim().toLowerCase();
    if (term) indices = indices.filter((i) => String(biss3Rows[i].reference ?? "").toLowerCase().includes(term));
    indices = bissFixApply(biss3Rows, indices);   // RJ 2026-12-08 fix billing filter
    indices = bissKpiApply("biss3", biss3Rows, indices);
  }
  if (biss3SortKey) {
    indices.sort((a, b) => _hierCompareValues(biss3Rows[a][biss3SortKey], biss3Rows[b][biss3SortKey], biss3SortDir));
  }
  return indices;
}

function biss3RenderKpiRow(data) {
  const cards = [
    ["rows", "🧾", "Account/period rows", biss3Rows.length],
    ["accounts", "🏠", "Distinct accounts", data?.account_count ?? new Set(biss3Rows.map((r) => r.id_payment_form)).size],
    ["active", "✅", "With active contract (YES)", data?.with_active_contract_count ?? biss3Rows.filter((r) => r.with_active_contract === "YES").length],
    ["inactive", "⛔", "No active contract (NO)", biss3Rows.filter((r) => r.with_active_contract === "NO").length],
  ];
  hxGaugesAbove("#biss3-kpi-row", [
    { label: "Rows with an active contract", count: biss3Rows.filter((r) => r.with_active_contract === "YES").length, total: biss3Rows.length, c1: "#10b981", c2: "#22c55e" },
  ]);
  $("#biss3-kpi-row").innerHTML = bissKpiCardsHtml("biss3", cards);
}
bissKpiWire("biss3", "#biss3-kpi-row", () => biss3RenderTable());

function biss3RenderTable() {
  const visible = biss3VisibleIndices();
  const tbody = $("#biss3-table tbody");
  tbody.innerHTML = "";
  renderFilteredCount("#biss3-filtered-count", visible.length, biss3Rows.length);
  visible.forEach((idx) => {
    const r = biss3Rows[idx];
    const tr = document.createElement("tr");
    tr.innerHTML = (
      `<td>${escapeHtml(r.reference ?? "")}</td>` +
      `<td title="ID_BILLING_PERIOD ${escapeHtml(r.id_billing_period ?? "")}">${escapeHtml(r.billing_period_name ?? r.id_billing_period ?? "")}</td>` +
      `<td>${escapeHtml(r.contracted_services ?? "")}</td>` +
      `<td>${escapeHtml(r.bills ?? "")}</td>` +
      `<td><span class="biss2-status-pill ${r.with_active_contract === "YES" ? "is-complete" : "is-needs-action"}">${escapeHtml(r.with_active_contract ?? "")}</span></td>`
    );
    kpiRowTag(tr, bissRowKpi("biss3", r));
    tbody.appendChild(tr);
  });
  biss3RenderKpiRow();
  $("#biss3-export-csv-btn").hidden = biss3Rows.length === 0;
  $("#biss3-export-all-wrap").hidden = biss3Rows.length === 0;
}

hierWireSortableHeaders(
  "#biss3-table",
  () => biss3SortKey, (k) => { biss3SortKey = k; },
  () => biss3SortDir, (d) => { biss3SortDir = d; },
  biss3RenderTable,
);

$("#biss3-search").addEventListener("input", () => biss3RenderTable());

$("#biss3-detect-btn").addEventListener("click", async () => {
  const btn = $("#biss3-detect-btn");
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = "Scanning…";
  try {
    const year = Number($("#biss3-year").value) || bill_issuance_case3_default_year;
    const periodId = $("#biss3-period-filter").value;
    const activeFilter = $("#biss3-active-filter").value;
    const params = new URLSearchParams({ year: String(year) });
    if (periodId) params.set("billing_period_id", periodId);
    if (activeFilter) params.set("with_active_contract", activeFilter);
    const data = await api(`/api/bill-issuance/case3/detect?${params.toString()}`, { method: "POST" });
    bissRelScan.case3 = { year, billing_period_id: periodId || null, with_active_contract: activeFilter || null };
    biss3Rows = data.rows;
    biss3SortKey = null;
    biss3SortDir = 1;
    $("#biss3-search").value = "";
    document.querySelectorAll("#biss3-table thead th[data-sort]").forEach((h) => {
      h.querySelector(".stats-table-sort-arrow")?.remove();
    });
    biss3RenderTable(data);
    $("#biss3-summary").textContent = data.possibly_truncated
      ? `${data.row_count}+ row(s) found (capped at ${data.limit} - list may be incomplete, try narrowing the period filter), ${data.account_count} distinct account(s).`
      : `${data.row_count} row(s) found, ${data.account_count} distinct account(s), ${data.with_active_contract_count} with an active contract.`;
    if (data.excluded_higher_case_accounts) $("#biss3-summary").textContent += ` ${data.excluded_higher_case_accounts} account(s) hidden because they're already in Case 5, 1, 1.5 or 2.`;
  } catch (err) {
    showToast(err.message || "Scan failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

$("#biss3-export-csv-btn").addEventListener("click", () => {
  const exportAll = !!$("#biss3-export-all")?.checked;
  const visible = biss3VisibleIndices(exportAll);
  if (!visible.length) return;
  const header = ["reference", "id_payment_form", "contracted_services", "bills", "missing_bills", "id_billing_period", "billing_period_name", "with_active_contract"];
  const lines = [header.join(",")];
  visible.forEach((idx) => {
    const r = biss3Rows[idx];
    lines.push(header.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = exportAll ? "bill_issuance_validator_case3_all.csv" : "bill_issuance_validator_case3.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// Populate the period-filter dropdown once at load (default year 2026) -
// same "fetch lookup data once, page opens ready to filter" convention as
// Bulk Checker's own billing-period picker.
biss3LoadPeriods();

// ---------------- Bill Issuance Validator: Case 4 (Unclassified) --------
// RJ, 2026-09-14 (same day), own words: "create a 4th case,
// 'Unclassified' those that are pending validation in notice TMP, and
// not in case 1, case 2, case 3, and any other case that we will add in
// the future. Make it look like case 2, where there is a drill down on
// the bills and just showing the accounts on the row and option to copy
// and export to excel." No select-all/checkbox column and no Generate
// button here (unlike Case 2) - Case 4 is read-only/informational, same
// as Case 3: every account here needs its own manual investigation,
// there's nothing this tool could safely auto-correct.
let biss4Accounts = [];
let biss4SortKey = null;
let biss4SortDir = 1;
let biss4Expanded = new Set(); // expanded row indices - into biss4Accounts

function biss4VisibleIndices(ignoreFilters = false) {
  let indices = biss4Accounts.map((_, i) => i);
  if (!ignoreFilters) {
    const term = ($("#biss4-search")?.value || "").trim().toLowerCase();
    if (term) indices = indices.filter((i) => String(biss4Accounts[i].reference ?? "").toLowerCase().includes(term));
    indices = bissFixApply(biss4Accounts, indices);   // RJ 2026-12-08 fix billing filter
  }
  if (biss4SortKey) {
    indices.sort((a, b) => _hierCompareValues(biss4Accounts[a][biss4SortKey], biss4Accounts[b][biss4SortKey], biss4SortDir));
  }
  return indices;
}

let biss4LastData = null; // keeps the excluded-case counts across re-renders
function biss4RenderKpiRow(data) {
  if (data) biss4LastData = data; else data = biss4LastData;
  const totalBills = biss4Accounts.reduce((sum, a) => sum + a.bill_count, 0);
  const cards = [
    ["accounts", "🧾", "Unclassified accounts", biss4Accounts.length],
    ["bills", "📄", "Pending bills across them", totalBills],
    ["case5", "5️⃣", "Excluded - Case 5 (temp stop)", data?.case5_account_count ?? "—"],   // RJ 2026-12-21: Case 5 first
    ["case1", "1️⃣", "Excluded - Case 1", data?.case1_account_count ?? "—"],
    ["case1nc", "1️⃣", "Excluded - New Contract Match", data?.new_contract_match_account_count ?? "—"],
    ["case2", "2️⃣", "Excluded - Case 2", data?.case2_account_count ?? "—"],
    ["case3", "3️⃣", "Excluded - Case 3", data?.case3_account_count ?? "—"],
  ];
  $("#biss4-kpi-row").innerHTML = bissKpiCardsHtml("biss4", cards);
}

function biss4RenderBillRows(idx) {
  const acct = biss4Accounts[idx];
  return acct.bills.map((b) => (
    `<tr class="biss2-service-row">` +
      `<td></td>` +
      `<td colspan="2">Bill ${escapeHtml(b.id_bill ?? "")}, period ${escapeHtml(b.id_billing_period ?? "")}` +
        (b.bill_type ? `, type ${escapeHtml(b.bill_type)}` : "") +
        ` — ${escapeHtml(b.offered_service_desc || "")}` +
        ` — ${escapeHtml(b.billing_status_desc || "")}` +
        (b.billing_date ? `, billed ${escapeHtml(b.billing_date)}` : "") +
      `</td>` +
    `</tr>`
  )).join("");
}

// Row markup mirrors Case 2's own (biss2RenderTable) - dedicated copy
// button (reuses biss2CopyAccount, which isn't actually Case-2-specific
// in what it does), click-to-expand account cell, drill-down rows for
// the account's pending bills.
function biss4RenderTable(data) {
  const visible = biss4VisibleIndices();
  const tbody = $("#biss4-table tbody");
  tbody.innerHTML = "";
  renderFilteredCount("#biss4-filtered-count", visible.length, biss4Accounts.length);
  visible.forEach((idx) => {
    const acct = biss4Accounts[idx];
    const expanded = biss4Expanded.has(idx);
    const tr = document.createElement("tr");
    tr.className = `biss2-account-row is-needs-action ${expanded ? "is-expanded" : ""}`;
    const ref = escapeHtml(acct.reference ?? "");
    tr.innerHTML = (
      `<td class="biss2-toggle-cell" data-biss4-toggle="${idx}">${expanded ? "▾" : "▸"}</td>` +
      `<td><div class="biss2-account-cell">` +
        `<span class="biss2-account-num" data-biss4-toggle="${idx}">${ref}</span>` +
        `<button type="button" class="biss2-copy-btn" data-biss4-copy="${ref}" title="Copy account number">📋</button>` +
      `</div></td>` +
      `<td>${acct.bill_count}</td>`
    );
    tbody.appendChild(tr);
    if (expanded) {
      tbody.insertAdjacentHTML("beforeend", biss4RenderBillRows(idx));
    }
  });
  tbody.querySelectorAll("[data-biss4-toggle]").forEach((el) => {
    el.addEventListener("click", () => {
      const idx = Number(el.dataset.biss4Toggle);
      if (biss4Expanded.has(idx)) biss4Expanded.delete(idx); else biss4Expanded.add(idx);
      biss4RenderTable();
    });
  });
  tbody.querySelectorAll("[data-biss4-copy]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const value = btn.dataset.biss4Copy || "";
      biss2CopyAccount(value, btn);
    });
  });
  biss4RenderKpiRow(data);
  $("#biss4-export-csv-btn").hidden = biss4Accounts.length === 0;
  $("#biss4-export-xlsx-btn").hidden = biss4Accounts.length === 0;
  $("#biss4-export-all-wrap").hidden = biss4Accounts.length === 0;
}

hierWireSortableHeaders(
  "#biss4-table",
  () => biss4SortKey, (k) => { biss4SortKey = k; },
  () => biss4SortDir, (d) => { biss4SortDir = d; },
  biss4RenderTable,
);

$("#biss4-search").addEventListener("input", () => biss4RenderTable());

$("#biss4-detect-btn").addEventListener("click", async () => {
  const btn = $("#biss4-detect-btn");
  btn.disabled = true;
  const originalText = btn.textContent;
  btn.textContent = "Scanning…";
  try {
    const data = await api("/api/bill-issuance/case4/detect", { method: "POST" });
    biss4Accounts = data.accounts;
    biss4SortKey = null;
    biss4SortDir = 1;
    biss4Expanded = new Set();
    $("#biss4-search").value = "";
    document.querySelectorAll("#biss4-table thead th[data-sort]").forEach((h) => {
      h.querySelector(".stats-table-sort-arrow")?.remove();
    });
    biss4RenderTable(data);
    $("#biss4-summary").textContent = data.possibly_truncated
      ? `${data.account_count}+ unclassified account(s) found (bill scan capped at ${data.limit} rows - list may be incomplete).`
      : `${data.account_count} unclassified account(s), ${data.bill_count} pending bill(s) total.`;
  } catch (err) {
    showToast(err.message || "Scan failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

$("#biss4-export-csv-btn").addEventListener("click", () => {
  const exportAll = !!$("#biss4-export-all")?.checked;
  const visible = biss4VisibleIndices(exportAll);
  if (!visible.length) return;
  const header = ["reference", "id_payment_form", "bill_count", "offered_services", "billing_periods"];
  const lines = [header.join(",")];
  visible.forEach((idx) => {
    const acct = biss4Accounts[idx];
    const row = {
      reference: acct.reference,
      id_payment_form: acct.id_payment_form,
      bill_count: acct.bill_count,
      offered_services: acct.bills.map((b) => b.offered_service_desc).filter(Boolean).join("; "),
      billing_periods: acct.bills.map((b) => b.id_billing_period).filter(Boolean).join("; "),
    };
    lines.push(header.map((k) => `"${String(row[k] ?? "").replace(/"/g, '""')}"`).join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = exportAll ? "bill_issuance_validator_case4_all.csv" : "bill_issuance_validator_case4.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

$("#biss4-export-xlsx-btn").addEventListener("click", async () => {
  const exportAll = !!$("#biss4-export-all")?.checked;
  const visible = biss4VisibleIndices(exportAll);
  if (!visible.length) return;
  const btn = $("#biss4-export-xlsx-btn");
  btn.disabled = true;
  try {
    const rows = visible.map((idx) => {
      const acct = biss4Accounts[idx];
      return {
        reference: acct.reference ?? "",
        id_payment_form: acct.id_payment_form ?? "",
        bill_count: String(acct.bill_count ?? ""),
        offered_services: acct.bills.map((b) => b.offered_service_desc).filter(Boolean).join("; "),
        billing_periods: acct.bills.map((b) => b.id_billing_period).filter(Boolean).join("; "),
      };
    });
    const res = await fetch("/api/bill-issuance/case4/export-xlsx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows }),
    });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || "Export failed.");
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = exportAll ? "bill_issuance_case4_all.xlsx" : "bill_issuance_case4.xlsx";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    showToast(err.message || "Excel export failed.", true);
  } finally {
    btn.disabled = false;
  }
});

// ---------------- Server-start diagnostic (login screen + sidebar) ------
// Unauthenticated /api/server-info - see server.py's SERVER_STARTED_AT
// comment. Fetched once at boot, before login, so it's visible even on the
// login screen: if this timestamp doesn't move after "restarting" the app,
// an old process is still bound to port 8420 and none of your code changes
// are actually being served - that's a server/process problem, not a
// browser-cache or code problem, and no amount of hard-refreshing fixes it.
async function loadServerInfo() {
  try {
    const info = await api("/api/server-info");
    const started = new Date(info.started_at);
    const text = `Server started ${started.toLocaleString()} · PID ${info.pid}`;
    const loginEl = $("#login-server-info");
    const sidebarEl = $("#sidebar-server-info");
    if (loginEl) loginEl.textContent = text;
    if (sidebarEl) sidebarEl.textContent = text;
  } catch (_) { /* not fatal - just no diagnostic line shown */ }
}

// ---------------- Incorrect Billing Period ----------------
// RJ, 2026-09-23, own SQL (RATE INCORRECT BILLING PERIOD) - see
// app/core/incorrect_billing_period.py's module docstring for the full
// query and correction-script provenance. Grouped by ID_OFFERED_SERVICE
// (RJ: "Group it with id_offered_service, and can be filtered with
// ID_OFFERED_SERVICE description") via group-divider rows inserted right
// into the one flat <table> - same select-all-visible/filter/checkbox
// machinery as da-cleanup-table, just with a divider row wherever the
// group changes instead of a second nested table.
let ibpGroups = [];          // raw groups from the API: [{id_offered_service, offered_service_desc, anomalies:[...]}]
let ibpRows = [];            // flattened anomalies, each carrying its own offered_service_desc
const ibpSelected = new Set(); // selected id_anomalous values, as strings
const IBP_COL_COUNT = 17;

function ibpFlattenGroups() {
  const out = [];
  ibpGroups.forEach((g) => {
    (g.anomalies || []).forEach((a) => out.push({ ...a, offered_service_desc: g.offered_service_desc || "(none)" }));
  });
  return out;
}

function ibpVisibleRows() {
  const service = $("#ibp-service-filter").value;
  const search = $("#ibp-search").value.trim().toLowerCase();
  return ibpRows.filter((r) => {
    if (service && r.offered_service_desc !== service) return false;
    if (search) {
      const hay = `${r.account || ""} ${r.niss || ""} ${r.id_anomalous || ""}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });
}

function ibpUpdateGenerateEnabled() {
  $("#ibp-generate-btn").disabled = ibpSelected.size === 0 || state.role === "viewer";
  $("#ibp-selection-hint").textContent = ibpSelected.size
    ? `${ibpSelected.size} anomaly(ies) selected.`
    : "☝️ Check one or more rows in the table above to enable Generate.";
}

function ibpRenderTable() {
  const tbody = document.querySelector("#ibp-table tbody");
  const visible = ibpVisibleRows();
  let lastGroup = null;
  const parts = [];
  visible.forEach((r) => {
    if (r.offered_service_desc !== lastGroup) {
      lastGroup = r.offered_service_desc;
      const count = visible.filter((x) => x.offered_service_desc === lastGroup).length;
      parts.push(`<tr class="ibp-group-row"><td colspan="${IBP_COL_COUNT}">${escapeHtml(lastGroup)} (${count})</td></tr>`);
    }
    const idStr = String(r.id_anomalous);
    const checked = ibpSelected.has(idStr) ? "checked" : "";
    parts.push(
      `<tr data-ibp-id="${escapeHtml(idStr)}">` +
      `<td><input type="checkbox" class="ibp-row-check" ${checked} /></td>` +
      `<td>${escapeHtml(r.id_anomalous ?? "")}</td>` +
      `<td>${escapeHtml(r.anomalous_status ?? "")}</td>` +
      `<td>${escapeHtml(r.account ?? "")}</td>` +
      `<td>${escapeHtml(r.niss ?? "")}</td>` +
      `<td>${escapeHtml(r.last_billing_date ?? "")}</td>` +
      `<td>${escapeHtml(r.billing_date ?? "")}</td>` +
      `<td>${escapeHtml(r.id_billing_period ?? "")}</td>` +
      `<td>${escapeHtml(r.id_item_to_bill ?? "")}</td>` +
      `<td>${escapeHtml(r.item_status ?? "")}</td>` +
      `<td>${escapeHtml(r.id_reading ?? "")}</td>` +
      `<td>${escapeHtml(r.read_status ?? "")}</td>` +
      `<td>${escapeHtml(r.reading_type ?? "")}</td>` +
      `<td>${escapeHtml(r.ready_usage ?? "")}</td>` +
      `<td>${escapeHtml(r.reading_prev_date ?? "")}</td>` +
      `<td>${escapeHtml(r.reading_date ?? "")}</td>` +
      `<td>${escapeHtml(r.niss_at_reading ?? "")}</td>` +
      `</tr>`
    );
  });
  tbody.innerHTML = parts.join("") ||
    `<tr><td colspan="${IBP_COL_COUNT}" class="hint-text">No anomalies match the current filters.</td></tr>`;
  tbody.querySelectorAll(".ibp-row-check").forEach((cb) => {
    cb.addEventListener("change", (e) => {
      const id = e.target.closest("tr").dataset.ibpId;
      if (e.target.checked) ibpSelected.add(id); else ibpSelected.delete(id);
      ibpUpdateGenerateEnabled();
      $("#ibp-select-all").checked = visible.length > 0 && visible.every((r) => ibpSelected.has(String(r.id_anomalous)));
    });
  });
  $("#ibp-select-all").checked = visible.length > 0 && visible.every((r) => ibpSelected.has(String(r.id_anomalous)));
  renderFilteredCount("#ibp-filtered-count", visible.length, ibpRows.length);
  if (!ibpRows.length) hxZeroDashboard("ibp-dash");
  if (ibpRows.length) {
    const n = visible.length;
    hxRenderDashboard("ibp-dash", {
      gauges: [
        { label: "Reading already billed", count: visible.filter((r) => ["7000STSRED", "7001STSRED"].includes(r.read_status)).length, total: n, c1: "#6366f1", c2: "#06b6d4" },
        { label: "Item to bill billed", count: visible.filter((r) => r.item_status === "STTOBILL07").length, total: n, c1: "#10b981", c2: "#22c55e" },
      ],
      tiles: [
        { icon: "📆", label: "Open anomalies", value: new Set(visible.map((r) => r.id_anomalous)).size.toLocaleString(), accent: true },
        { icon: "👤", label: "Accounts", value: new Set(visible.map((r) => r.account).filter(Boolean)).size.toLocaleString() },
        { icon: "★", label: "Total ready usage", value: hxSum(visible, "ready_usage").toLocaleString() },
        { icon: "🧩", label: "Offered services", value: new Set(visible.map((r) => r.offered_service_desc)).size.toLocaleString() },
      ],
      split: { title: "Offered service", entries: hxCountBy(visible, (r) => r.offered_service_desc) },
    });
  }
}

$("#ibp-select-all").addEventListener("change", (e) => {
  ibpVisibleRows().forEach((r) => {
    const idStr = String(r.id_anomalous);
    if (e.target.checked) ibpSelected.add(idStr); else ibpSelected.delete(idStr);
  });
  ibpUpdateGenerateEnabled();
  ibpRenderTable();
});
$("#ibp-service-filter").addEventListener("change", ibpRenderTable);
$("#ibp-search").addEventListener("input", ibpRenderTable);
$("#ibp-filter-clear-btn").addEventListener("click", () => {
  $("#ibp-service-filter").value = "";
  $("#ibp-search").value = "";
  ibpRenderTable();
});

async function ibpDetect() {
  const btn = $("#ibp-detect-btn");
  btn.disabled = true;
  $("#ibp-summary").textContent = "Scanning…";
  try {
    const data = await api("/api/incorrect-billing-period/detect", { method: "POST" });
    ibpGroups = data.groups || [];
    ibpRows = ibpFlattenGroups();
    ibpSelected.clear();

    const serviceSel = $("#ibp-service-filter");
    const current = serviceSel.value;
    const descs = [...new Set(ibpGroups.map((g) => g.offered_service_desc || "(none)"))];
    serviceSel.innerHTML = `<option value="">All</option>` +
      descs.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("");
    if (descs.includes(current)) serviceSel.value = current;

    $("#ibp-filter-row").hidden = ibpRows.length === 0;
    $("#ibp-summary").textContent = data.possibly_truncated
      ? `${data.anomaly_count} anomaly(ies) found (capped at ${data.limit} - refine or re-run if you expect more).`
      : `${data.anomaly_count} anomaly(ies) found across ${ibpGroups.length} offered service(s).`;
    ibpUpdateGenerateEnabled();
    ibpRenderTable();
  } catch (err) {
    $("#ibp-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}
$("#ibp-detect-btn").addEventListener("click", ibpDetect);

$("#ibp-generate-btn").addEventListener("click", async () => {
  if (!ibpSelected.size) return;
  const program = $("#ibp-program").value.trim();
  if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
  const audit_user = $("#ibp-audit-user").value.trim();
  const clean = $("#ibp-clean-toggle").checked;
  const btn = $("#ibp-generate-btn");
  btn.disabled = true;
  try {
    const result = await api("/api/incorrect-billing-period/generate", {
      method: "POST",
      body: { anomaly_ids: [...ibpSelected], program, audit_user, clean },
    });
    $("#ibp-output").textContent = result.sql_text;
    let msg = `Correction script generated: ${result.anomaly_count} anomaly(ies).`;
    if (result.warnings.length) msg += `  ${result.warnings.length} warning(s) - see comments at the top of the script.`;
    showToast(msg);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = state.role === "viewer";
  }
});

$("#ibp-copy-btn").addEventListener("click", async () => {
  const text = $("#ibp-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Correction script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
});

$("#ibp-download-btn").addEventListener("click", () => {
  const text = $("#ibp-output").textContent;
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "incorrect_billing_period_correction.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- TNB CYCLE/DISC Analysis ----------------
// RJ, 2026-09-25 - see app/core/tnb_cycle_disc.py for the query. One scan
// (POST /api/tnb-cycle-disc/detect), then billing period / NISS / TNB-side
// filtering and sorting all client-side.
const TCD_TNB_CODE = "8000STSRED";
const TCD_SIDE_COLS = [
  ["id_reading", "ID Reading"],
  ["reading_type", "Reading Type"],
  ["reading_prev_date", "Prev. Date"],
  ["reading_date", "Reading Date"],
  ["prev_value", "Prev. Value"],
  ["value", "Value"],
  ["reading_usage", "Reading Usage"],
  ["corrected_usage", "Corrected Usage"],
  ["ready_usage", "Ready Usage"],
  ["read_status", "Read Status"],
];
const TCD_COLUMNS = [
  { key: "niss", label: "NISS" },
  { key: "billing_period", label: "Billing Period" },
  { key: "usage_name", label: "Usage" },
  { key: "in_contract", label: "In Contract" },
  // RJ 2026-12-20: "if you are showing tnb rccs, show their creation date" - the TNB RCCS opened for the reading
  // (else latest TNB RCCS on the supply's accounts), from app/core/tnb_rccs_lookup.py
  { key: "tnb_rccs", label: "TNB RCCS" },
  { key: "tnb_rccs_date", label: "RCCS created" },
  { key: "tnb_rccs_status_en", label: "RCCS status" },
  { key: "tnb_rccs_source", label: "RCCS found via" },
  ...TCD_SIDE_COLS.map(([k, l]) => ({ key: `c_${k}`, label: l, side: "c" })),
  ...TCD_SIDE_COLS.map(([k, l]) => ({ key: `d_${k}`, label: l, side: "d" })),
];
const TCD_DATE_KEYS = new Set(["c_reading_prev_date", "c_reading_date", "d_reading_prev_date", "d_reading_date"]);
let tcdRows = [];
let tcdSortKey = null;
let tcdSortDir = 1;

function tcdFmt(key, v) {
  if (key === "in_contract") return String(v) === "1" ? "Yes" : "No";
  const s = v ?? "";
  return TCD_DATE_KEYS.has(key) && typeof s === "string" ? s.replace(/ 00:00:00$/, "") : s;
}

function tcdVisibleRows() {
  const bp = $("#tcd-filter-bp").value;
  const niss = $("#tcd-filter-niss").value.trim().toLowerCase();
  const tnb = $("#tcd-filter-tnb").value;
  const contract = $("#tcd-filter-contract").value;
  let rows = tcdRows.filter((r) => {
    if (contract === "yes" && String(r.in_contract) !== "1") return false;
    if (contract === "no" && String(r.in_contract) === "1") return false;
    if (bp && r.billing_period !== bp && r.c_billing_period !== bp && r.d_billing_period !== bp) return false;
    if (niss && !String(r.niss ?? "").toLowerCase().includes(niss)) return false;
    const cT = r.c_read_status_code === TCD_TNB_CODE;
    const dT = r.d_read_status_code === TCD_TNB_CODE;
    if (tnb === "cycle" && !cT) return false;
    if (tnb === "disc" && !dT) return false;
    if (tnb === "both" && !(cT && dT)) return false;
    return true;
  });
  if (tcdSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[tcdSortKey], b[tcdSortKey], tcdSortDir));
  return rows;
}

function tcdRenderHeader() {
  const tr = document.querySelector("#tcd-table thead tr.tcd-col-row");
  tr.innerHTML = TCD_COLUMNS.map((c) => {
    const arrow = tcdSortKey === c.key ? `<span class="stats-table-sort-arrow">${tcdSortDir === 1 ? "▲" : "▼"}</span>` : "";
    const cls = c.side === "c" ? " tcd-col-cycle" : c.side === "d" ? " tcd-col-disc" : "";
    return `<th class="stats-table-th-sortable${cls}" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  tr.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    tcdSortDir = tcdSortKey === k ? -tcdSortDir : 1;
    tcdSortKey = k;
    tcdRenderTable();
  }));
}

function tcdRenderTable() {
  tcdRenderHeader();
  const rows = tcdVisibleRows();
  const tbody = document.querySelector("#tcd-table tbody");
  tbody.innerHTML = rows.length
    ? rows.map((r) => "<tr>" + TCD_COLUMNS.map((c) => {
        const classes = [];
        if (c.side === "c") classes.push("tcd-cell-cycle");
        if (c.side === "d") classes.push("tcd-cell-disc");
        if (c.key === "c_read_status" && r.c_read_status_code === TCD_TNB_CODE) classes.push("tcd-tnb");
        if (c.key === "d_read_status" && r.d_read_status_code === TCD_TNB_CODE) classes.push("tcd-tnb");
        if (c.key === "in_contract") classes.push(String(r.in_contract) === "1" ? "tcd-in-contract" : "tcd-no-contract");
        return `<td${classes.length ? ` class="${classes.join(" ")}"` : ""}>${escapeHtml(tcdFmt(c.key, r[c.key]))}</td>`;
      }).join("") + "</tr>").join("")
    : `<tr><td colspan="${TCD_COLUMNS.length}" class="hint-text">No pairs match the current filters.</td></tr>`;
  renderFilteredCount("#tcd-filtered-count", rows.length, tcdRows.length);
  if (!tcdRows.length) hxZeroDashboard("tcd-dash");
  if (tcdRows.length) {
    const n = rows.length;
    hxRenderDashboard("tcd-dash", {
      gauges: [
        { label: "Reading date in contract", count: rows.filter((r) => String(r.in_contract) === "1").length, total: n, c1: "#10b981", c2: "#22c55e",
          hint: "A non-cancelled contracted service covers the reading date" },
        { label: "Cycle is TNB", count: rows.filter((r) => r.c_read_status_code === TCD_TNB_CODE).length, total: n, c1: "#6366f1", c2: "#3b82f6" },
        { label: "Disconnection is TNB", count: rows.filter((r) => r.d_read_status_code === TCD_TNB_CODE).length, total: n, c1: "#f59e0b", c2: "#f97316" },
      ],
      tiles: [
        { icon: "★", label: "Ready usage (cycle + disc.)", value: (hxSum(rows, "c_ready_usage") + hxSum(rows, "d_ready_usage")).toLocaleString(), accent: true },
        { icon: "🔌", label: "Pairs", value: n.toLocaleString() },
        { icon: "🏠", label: "Sector supplies", value: new Set(rows.map((r) => r.id_sector_supply)).size.toLocaleString() },
        { icon: "📅", label: "Billing periods", value: new Set(rows.map((r) => r.billing_period).filter(Boolean)).size.toLocaleString() },
        { icon: "⚡", label: "Both TNB", value: rows.filter((r) => r.c_read_status_code === TCD_TNB_CODE && r.d_read_status_code === TCD_TNB_CODE).length.toLocaleString() },
      ],
      split: { title: "Usage type", entries: hxCountBy(rows, (r) => r.usage_name) },
    });
  }
}

async function tcdDetect() {
  const btn = $("#tcd-detect-btn");
  btn.disabled = true;
  $("#tcd-summary").textContent = "Scanning… (~20–30s)";
  try {
    const data = await api("/api/tnb-cycle-disc/detect", { method: "POST" });
    tcdRows = data.rows || [];
    const sel = $("#tcd-filter-bp");
    const current = sel.value;
    // Billing periods newest first (by id), shown in words.
    const periods = new Map();
    tcdRows.forEach((r) => {
      [[r.billing_period, r.id_billing_period], [r.c_billing_period, r.c_id_billing_period], [r.d_billing_period, r.d_id_billing_period]]
        .forEach(([name, id]) => { if (name && !periods.has(name)) periods.set(name, Number(id) || 0); });
    });
    const names = [...periods.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
    sel.innerHTML = `<option value="">All</option>` + names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    if (names.includes(current)) sel.value = current;
    $("#tcd-filter-row").hidden = tcdRows.length === 0;
    $("#tcd-export-btn").disabled = tcdRows.length === 0;
    const outside = tcdRows.filter((r) => String(r.in_contract) !== "1").length;
    $("#tcd-summary").textContent = `${data.count} cycle/disconnection pair(s) across ${data.supply_count} sector supply(ies) — ${outside} with the reading date outside any non-cancelled contracted service.`;
    tcdRenderTable();
  } catch (err) {
    $("#tcd-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}
$("#tcd-detect-btn").addEventListener("click", tcdDetect);
$("#tcd-filter-bp").addEventListener("change", tcdRenderTable);
$("#tcd-filter-tnb").addEventListener("change", tcdRenderTable);
$("#tcd-filter-contract").addEventListener("change", tcdRenderTable);
$("#tcd-filter-niss").addEventListener("input", tcdRenderTable);
$("#tcd-filter-clear-btn").addEventListener("click", () => {
  $("#tcd-filter-contract").value = "";
  $("#tcd-filter-bp").value = "";
  $("#tcd-filter-niss").value = "";
  $("#tcd-filter-tnb").value = "";
  tcdRenderTable();
});
$("#tcd-export-btn").addEventListener("click", () => {
  const rows = tcdVisibleRows();
  if (!rows.length) return;
  const header = TCD_COLUMNS.map((c) => (c.side === "c" ? "Cycle " : c.side === "d" ? "Disc " : "") + c.label);
  const lines = [header.map((h) => `"${h}"`).join(",")];
  rows.forEach((r) => lines.push(TCD_COLUMNS.map((c) => `"${String(tcdFmt(c.key, r[c.key]) ?? "").replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "tnb_cycle_disc.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});
tcdRenderHeader();

// ---------------- Wrong Stuck in Hierarchy ITB ----------------
// RJ, 2026-09-25 - see app/core/wrong_stuck_hierarchy.py. One scan with
// no parameters covers every billing period ("initial search should not
// have any param"); billing period / search / main MP / service-190
// status are all filters applied client-side afterwards.
const WSH_COLUMNS = [
  { key: "reference", label: "Account" },
  { key: "niss", label: "NISS" },
  { key: "id_item_to_bill", label: "ID Item To Bill (stuck)" },
  { key: "id_main_mp", label: "ID Main MP" },
  { key: "description", label: "Billing Period" },
  { key: "id_item_to_bill_190", label: "ID Item To Bill (service 190)" },
  { key: "status_190", label: "Status (service 190)" },
  // RJ 2026-12-09: the main's billed item that matched - its contract can be terminated since (move-out), e.g. 10485394-301
  { key: "main_niss", label: "Main NISS" },
  { key: "main_id_item_to_bill", label: "Main Item To Bill (billed)" },
  { key: "main_cs_status_name", label: "Main contract status" },
];
let wshRows = [];
let wshSortKey = null;
let wshSortDir = 1;
let wshSelected = new Set(); // stuck ID_ITEM_TO_BILL of each checked row

function wshUpdateSelectionUI() {
  const n = wshSelected.size;
  const partners = wshRows.filter((r) => wshSelected.has(String(r.id_item_to_bill)) && r.status_190 === "STTOBILL09").length;
  $("#wsh-selection-hint").textContent = n
    ? `${n} row(s) selected → ${n} stuck item(s)${partners ? ` + up to ${partners} service-190 item(s) in STTOBILL09` : ""}.`
    : "No rows selected.";
  $("#wsh-generate-btn").disabled = n === 0;
}

function wshVisibleRows() {
  const period = $("#wsh-filter-period").value;
  const q = $("#wsh-filter-search").value.trim().toLowerCase();
  const mainMp = $("#wsh-filter-mainmp").value.trim();
  const st = $("#wsh-filter-status190").value;
  let rows = wshRows.filter((r) => {
    if (period && String(r.id_billing_period) !== period) return false;
    if (q && ![r.reference, r.niss, r.id_item_to_bill, r.id_item_to_bill_190].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    if (mainMp && !String(r.id_main_mp ?? "").includes(mainMp)) return false;
    if (st === "__none__" && r.status_190) return false;
    if (st && st !== "__none__" && r.status_190 !== st) return false;
    return true;
  });
  if (wshSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[wshSortKey], b[wshSortKey], wshSortDir));
  return rows;
}

function wshRenderTable() {
  const head = document.querySelector("#wsh-table thead tr");
  const rowsForHeader = wshVisibleRows();
  const allChecked = rowsForHeader.length > 0 && rowsForHeader.every((r) => wshSelected.has(String(r.id_item_to_bill)));
  head.innerHTML = `<th><input type="checkbox" id="wsh-select-all" title="Select all visible rows"${allChecked ? " checked" : ""} /></th>` +
    WSH_COLUMNS.map((c) => {
    const arrow = wshSortKey === c.key ? `<span class="stats-table-sort-arrow">${wshSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  $("#wsh-select-all").addEventListener("change", (ev) => {
    wshVisibleRows().forEach((r) => {
      if (ev.target.checked) wshSelected.add(String(r.id_item_to_bill));
      else wshSelected.delete(String(r.id_item_to_bill));
    });
    wshRenderTable();
  });
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    wshSortDir = wshSortKey === k ? -wshSortDir : 1;
    wshSortKey = k;
    wshRenderTable();
  }));
  const rows = wshVisibleRows();
  document.querySelector("#wsh-table tbody").innerHTML = rows.length
    ? rows.map((r) => {
        const id = String(r.id_item_to_bill);
        return `<tr><td><input type="checkbox" class="wsh-row-check" data-id="${escapeHtml(id)}"${wshSelected.has(id) ? " checked" : ""} /></td>` +
          WSH_COLUMNS.map((c) => {
            const v = r[c.key] ?? "";
            const cls = c.key === "status_190" && !v ? ' class="hint-text"' : "";
            return `<td${cls}>${escapeHtml(c.key === "status_190" && !v ? "(none)" : v)}</td>`;
          }).join("") + "</tr>";
      }).join("")
    : `<tr><td colspan="${WSH_COLUMNS.length + 1}" class="hint-text">${wshRows.length ? "No rows match the current filters." : "No stuck secondaries found."}</td></tr>`;
  renderFilteredCount("#wsh-filtered-count", rows.length, wshRows.length);
  wshUpdateSelectionUI();
  // RJ 2026-10-08: always redraw - a scan that finds nothing must reset the
  // KPIs to 0 instead of leaving the previous scan's numbers on screen.
  {
    const n = rows.length;
    hxRenderDashboard("wsh-dash", {
      gauges: n === 0 ? [] : [
        { label: "Service-190 also stuck", count: rows.filter((r) => r.status_190 === "STTOBILL09").length, total: n, c1: "#f97316", c2: "#ef4444",
          hint: "The account's service-190 item for the same period is also STTOBILL09 (goes in the script too)" },
        { label: "No service-190 item", count: rows.filter((r) => !r.status_190).length, total: n, c1: "#94a3b8", c2: "#64748b" },
        { label: "Selected for script", count: rows.filter((r) => wshSelected.has(String(r.id_item_to_bill))).length, total: n, c1: "#6366f1", c2: "#06b6d4" },
      ],
      tiles: [
        { icon: "🪜", label: "Stuck items", value: new Set(rows.map((r) => r.id_item_to_bill)).size.toLocaleString(), accent: true },
        { icon: "👤", label: "Accounts", value: new Set(rows.map((r) => r.reference)).size.toLocaleString() },
        { icon: "🎯", label: "Main MPs", value: new Set(rows.map((r) => r.id_main_mp)).size.toLocaleString() },
        { icon: "📅", label: "Billing periods", value: new Set(rows.map((r) => r.id_billing_period)).size.toLocaleString() },
      ],
      split: { title: "Billing period", entries: hxCountBy(rows, (r) => r.description) },
    });
  }
}

document.querySelector("#wsh-table tbody").addEventListener("change", (ev) => {
  const cb = ev.target.closest(".wsh-row-check");
  if (!cb) return;
  if (cb.checked) wshSelected.add(cb.dataset.id); else wshSelected.delete(cb.dataset.id);
  wshRenderTable(); // refreshes select-all, the selection hint and the "Selected for script" gauge
});

$("#wsh-generate-btn").addEventListener("click", async () => {
  if (!wshSelected.size) return;
  const program = $("#wsh-program").value.trim();
  if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
  const btn = $("#wsh-generate-btn");
  btn.disabled = true;
  try {
    const result = await api("/api/wrong-stuck-hierarchy/generate", {
      method: "POST",
      body: { item_ids: [...wshSelected], program, audit_user: $("#wsh-audit-user").value.trim(), clean: $("#wsh-clean-toggle").checked },
    });
    $("#wsh-output").textContent = result.sql_text;
    let msg = `Script generated: ${result.item_count} item(s) to bill (${result.stuck_count} stuck + ${result.partner_count} service-190).`;
    if (result.not_found) msg += ` ${result.not_found} selected item(s) are no longer stuck and were skipped.`;
    showToast(msg);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = wshSelected.size === 0;
  }
});
$("#wsh-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#wsh-output").textContent); showToast("Script copied to clipboard."); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#wsh-download-btn").addEventListener("click", () => {
  const blob = new Blob([$("#wsh-output").textContent], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "wrong_stuck_hierarchy_itb_update.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

$("#wsh-detect-btn").addEventListener("click", async () => {
  const btn = $("#wsh-detect-btn");
  btn.disabled = true;
  $("#wsh-summary").textContent = "Scanning all billing periods…";
  try {
    const data = await api("/api/wrong-stuck-hierarchy/detect", { method: "POST", body: {} });
    wshRows = data.rows || [];
    // RJ: "for all ITB that is in status STTOBILL09" - every row starts checked.
    wshSelected = new Set(wshRows.map((r) => String(r.id_item_to_bill)));
    // Billing period filter: newest first, labelled in words.
    const periods = new Map();
    wshRows.forEach((r) => { if (r.id_billing_period && !periods.has(r.id_billing_period)) periods.set(r.id_billing_period, r.description || r.id_billing_period); });
    const pSel = $("#wsh-filter-period");
    const pCur = pSel.value;
    const pIds = [...periods.keys()].sort((a, b) => Number(b) - Number(a));
    pSel.innerHTML = `<option value="">All</option>` + pIds.map((id) => {
      const n = wshRows.filter((r) => r.id_billing_period === id).length;
      return `<option value="${escapeHtml(id)}">${escapeHtml(periods.get(id))} (${n})</option>`;
    }).join("");
    if (pIds.includes(pCur)) pSel.value = pCur;
    const statuses = [...new Set(wshRows.map((r) => r.status_190).filter(Boolean))].sort();
    const hasNone = wshRows.some((r) => !r.status_190);
    const sel = $("#wsh-filter-status190");
    sel.innerHTML = `<option value="">All</option>` +
      statuses.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("") +
      (hasNone ? `<option value="__none__">(none)</option>` : "");
    $("#wsh-filter-row").hidden = wshRows.length === 0;
    $("#wsh-export-btn").disabled = wshRows.length === 0;
    $("#wsh-summary").textContent = `${data.count} stuck item(s) across ${data.period_count} billing period(s), ${data.account_count} account(s), ${data.main_mp_count} main MP(s).`;
    wshRenderTable();
  } catch (err) {
    $("#wsh-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

["#wsh-filter-search", "#wsh-filter-mainmp"].forEach((id) => $(id).addEventListener("input", wshRenderTable));
$("#wsh-filter-status190").addEventListener("change", wshRenderTable);
$("#wsh-filter-period").addEventListener("change", wshRenderTable);
$("#wsh-filter-clear-btn").addEventListener("click", () => {
  $("#wsh-filter-period").value = "";
  $("#wsh-filter-search").value = "";
  $("#wsh-filter-mainmp").value = "";
  $("#wsh-filter-status190").value = "";
  wshRenderTable();
});
$("#wsh-export-btn").addEventListener("click", () => {
  const rows = wshVisibleRows();
  if (!rows.length) return;
  const lines = [WSH_COLUMNS.map((c) => `"${c.label}"`).join(",")];
  rows.forEach((r) => lines.push(WSH_COLUMNS.map((c) => `"${String(r[c.key] ?? "").replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "wrong_stuck_hierarchy_itb.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// Wrong Stuck in Hierarchy sub-nav (own data attribute, same reason as
// the Bill Issuance sub-nav comment explains).
$$(".da-subnav-btn[data-wsh-sub]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.wshSub;
    $$(".da-subnav-btn[data-wsh-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    $$(".da-subpage[data-wsh-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.wshSub === sub));
  });
});

// --- Tab 2: Sanitary stuck, Water billed/pending (RJ, 2026-09-27) ---
const WSHS_COLUMNS = [
  { key: "reference", label: "Account" },
  { key: "description", label: "Billing Period" },
  { key: "billing_date", label: "Billing Date", date: true },
  { key: "sanitary_niss", label: "Sanitary NISS" },
  { key: "id_item_to_bill_sanitary", label: "ID Item To Bill (Sanitary)" },
  { key: "status_sanitary", label: "Status (Sanitary)" },
  { key: "water_niss", label: "Water NISS" },
  { key: "id_item_to_bill_water", label: "ID Item To Bill (Water)" },
  { key: "status_water", label: "Status (Water)" },
];
let wshsRows = [];
// RJ 2026-12-21: tab 2 now has a script generator (sg-wsh-sanitary-fix.js) - ticked sanitary ID_ITEM_TO_BILL
let wshsSelected = new Set();
let wshsSortKey = null;
let wshsSortDir = 1;

function wshsFmt(c, v) {
  const s = v ?? "";
  return c.date && typeof s === "string" ? s.replace(/ 00:00:00(\.0+)?$/, "") : s;
}

function wshsVisibleRows() {
  const period = $("#wshs-filter-period").value;
  const q = $("#wshs-filter-search").value.trim().toLowerCase();
  const water = $("#wshs-filter-water").value;
  let rows = wshsRows.filter((r) => {
    if (period && String(r.id_billing_period) !== period) return false;
    if (water && r.status_water !== water) return false;
    if (q && ![r.reference, r.sanitary_niss, r.water_niss, r.id_item_to_bill_sanitary, r.id_item_to_bill_water]
      .some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    return true;
  });
  if (wshsSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[wshsSortKey], b[wshsSortKey], wshsSortDir));
  return rows;
}

function wshsRenderTable() {
  const head = document.querySelector("#wshs-table thead tr");
  const visible = wshsVisibleRows();
  const allOn = visible.length > 0 && visible.every((r) => wshsSelected.has(String(r.id_item_to_bill_sanitary)));
  head.innerHTML = `<th><input type="checkbox" id="wshs-check-all" title="Tick / untick every row shown"${allOn ? " checked" : ""} /></th>` + WSHS_COLUMNS.map((c) => {
    const arrow = wshsSortKey === c.key ? `<span class="stats-table-sort-arrow">${wshsSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    wshsSortDir = wshsSortKey === k ? -wshsSortDir : 1;
    wshsSortKey = k;
    wshsRenderTable();
  }));
  const rows = wshsVisibleRows();
  document.querySelector("#wshs-table tbody").innerHTML = rows.length
    ? rows.map((r) => { const id = String(r.id_item_to_bill_sanitary); return `<tr><td><input type="checkbox" class="wshs-row-check" data-id="${escapeHtml(id)}"${wshsSelected.has(id) ? " checked" : ""} /></td>` + WSHS_COLUMNS.map((c) => `<td>${escapeHtml(wshsFmt(c, r[c.key]))}</td>`).join("") + "</tr>"; }).join("")
    : `<tr><td colspan="${WSHS_COLUMNS.length + 1}" class="hint-text">${wshsRows.length ? "No rows match the current filters." : "No sanitary items stuck while water is billed/pending."}</td></tr>`;
  renderFilteredCount("#wshs-filtered-count", rows.length, wshsRows.length);
  if (typeof window.wshsSelectionChanged === "function") window.wshsSelectionChanged();
  const n = rows.length;
  hxRenderDashboard("wshs-dash", {
    gauges: n ? [
      { label: "Water already billed", count: rows.filter((r) => r.status_water === "STTOBILL07").length, total: n, c1: "#ef4444", c2: "#f97316" },
      { label: "Water pending", count: rows.filter((r) => r.status_water === "STTOBILL01").length, total: n, c1: "#f59e0b", c2: "#eab308" },
    ] : [],
    tiles: [
      { icon: "🚿", label: "Stuck sanitary items", value: new Set(rows.map((r) => r.id_item_to_bill_sanitary)).size.toLocaleString(), accent: true },
      { icon: "👤", label: "Accounts", value: new Set(rows.map((r) => r.reference)).size.toLocaleString() },
      { icon: "📅", label: "Billing periods", value: new Set(rows.map((r) => r.id_billing_period)).size.toLocaleString() },
    ],
  });
}

$("#wshs-detect-btn").addEventListener("click", async () => {
  const btn = $("#wshs-detect-btn");
  btn.disabled = true;
  $("#wshs-summary").textContent = "Scanning all billing periods…";
  try {
    const data = await api("/api/wrong-stuck-hierarchy/sanitary/detect", { method: "POST" });
    wshsRows = data.rows || [];
    wshsSelected = new Set(wshsRows.map((r) => String(r.id_item_to_bill_sanitary)));   // like Billed Primary: every row starts ticked
    const periods = new Map();
    wshsRows.forEach((r) => { if (r.id_billing_period && !periods.has(r.id_billing_period)) periods.set(r.id_billing_period, r.description || r.id_billing_period); });
    const pIds = [...periods.keys()].sort((a, b) => Number(b) - Number(a));
    $("#wshs-filter-period").innerHTML = `<option value="">All</option>` +
      pIds.map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(periods.get(id))}</option>`).join("");
    $("#wshs-filter-row").hidden = wshsRows.length === 0;
    $("#wshs-export-btn").disabled = wshsRows.length === 0;
    $("#wshs-summary").textContent = data.count
      ? `${data.count} sanitary item(s) stuck across ${data.account_count} account(s), ${data.period_count} billing period(s).`
      : "None found — every stuck sanitary item's water item is also still in hierarchy (or has no match).";
    wshsRenderTable();
  } catch (err) {
    $("#wshs-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
["#wshs-filter-period", "#wshs-filter-water"].forEach((id) => $(id).addEventListener("change", wshsRenderTable));
$("#wshs-filter-search").addEventListener("input", wshsRenderTable);
$("#wshs-filter-clear-btn").addEventListener("click", () => {
  ["#wshs-filter-period", "#wshs-filter-water", "#wshs-filter-search"].forEach((id) => { $(id).value = ""; });
  wshsRenderTable();
});
$("#wshs-export-btn").addEventListener("click", () => {
  const rows = wshsVisibleRows();
  if (!rows.length) return;
  const lines = [WSHS_COLUMNS.map((c) => `"${c.label}"`).join(",")];
  rows.forEach((r) => lines.push(WSHS_COLUMNS.map((c) => `"${String(wshsFmt(c, r[c.key]) ?? "").replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "sanitary_stuck_water_billed.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Wrong Billed Consumption (RJ 2026-09-27, reworked 09-28) ----------------
// See app/core/wrong_billed_consumption.py + web/wbc_jobs.py. Bill-centric:
// per bill of the chosen (default: current) billing period, three sources of
// usage are compared - the bill's calculation base (CONCSMO003 + CC210), the
// READINGS_ITEMSTOBILL ready usage of its items, and the GCGT_RE_READING
// ready usage of those readings. The period is scanned in ID_BILL chunks as a
// background job (one query over ~1.7M bills can't fit the 120s timeout);
// the page polls for progress. Filters/sort client-side.
function wbcDiffPill(v, title) {
  const d = Number(v);
  if (!v || Math.abs(d) < 0.001) return `<span class="hint-text">0</span>`;
  return `<span class="hx-pill ${d > 0 ? "hx-pill-billed" : "hx-pill-blue"}" title="${escapeHtml(title)}">${d > 0 ? "+" : ""}${escapeHtml(v)}</span>`;
}
const WBC_COLUMNS = [
  { key: "niss", label: "NISS", render: (r) => `<span class="hx-niss">${escapeHtml(r.niss ?? "")}</span>` },
  { key: "id_bill", label: "Bill", mono: true },
  { key: "usage_type", label: "Usage Type", render: (r) => `<span title="${escapeHtml(r.usage_type ?? "")}">${escapeHtml(r.usage_type_desc || r.usage_type || "")}</span>` },
  { key: "calculation_base", label: "★ Calculation Base", num: true, render: (r) => `<strong class="wbc-billed">${escapeHtml(r.calculation_base ?? "")}</strong>` },
  { key: "rit_ready_usage", label: "★ Ready Usage (Reading ITB)", num: true, render: (r) => `<strong>${wbcMarkDiff(r.rit_ready_usage, r.calculation_base)}</strong>` },
  { key: "reading_ready_usage", label: "★ Ready Usage (RE_READING)", num: true, render: (r) => `<strong>${wbcMarkDiff(r.reading_ready_usage, r.calculation_base)}</strong>` },
  { key: "diff_calc_vs_rit", label: "Calc − ITB", num: true, render: (r) => wbcDiffPill(r.diff_calc_vs_rit, "Calculation base − READINGS_ITEMSTOBILL ready usage") },
  { key: "diff_calc_vs_reading", label: "Calc − Reading", num: true, render: (r) => wbcDiffPill(r.diff_calc_vs_reading, "Calculation base − GCGT_RE_READING ready usage") },
  { key: "diff_rit_vs_reading", label: "ITB − Reading", num: true, render: (r) => wbcDiffPill(r.diff_rit_vs_reading, "READINGS_ITEMSTOBILL − GCGT_RE_READING ready usage") },
  { key: "reading_count", label: "Readings #", num: true },
  { key: "id_readings", label: "Readings", mono: true, render: (r) =>
      `<span title="${escapeHtml((r.reading_details || "").split(" ; ").join("\n"))}">${escapeHtml(r.id_readings || "")}</span>` },
  { key: "id_item_to_bill", label: "Item To Bill", mono: true, render: (r) => escapeHtml(r.id_item_to_bill ?? "") +
      (Number(r.item_to_bill_count) > 1 ? ` <span class="hint-text">(+${Number(r.item_to_bill_count) - 1})</span>` : "") },
  // ---- supporting columns ----
  { key: "bill_status", label: "Bill Status", divider: true, render: (r) => `<span class="hx-pill ${r.bill_status === "ESTFAC0005" ? "hx-pill-green" : "hx-pill-blue"}" title="${escapeHtml(r.bill_status ?? "")}">${escapeHtml(r.bill_status_desc || r.bill_status || "")}</span>` },
  { key: "billing_type", label: "Billing Type", render: (r) => `<span title="${escapeHtml(r.billing_type ?? "")}">${escapeHtml(r.billing_type_desc || r.billing_type || "")}</span>` },
  { key: "id_contracted_service", label: "Contracted Service", mono: true },
  { key: "mp_type", label: "MP Type", render: (r) => `<span class="hx-pill ${r.mp_type === "TIPEQM0001" ? "hx-pill-blue" : "hx-pill-amber"}" title="${escapeHtml(r.mp_types || r.mp_type || "")}">${escapeHtml(r.mp_type_desc || r.mp_type || "—")}</span>` },
  { key: "billing_period", label: "Billing Period" },
  { key: "reading_date", label: "Reading Date", date: true },
];
let wbcJobId = null;
let wbcRows = [];
let wbcSortKey = null;
let wbcSortDir = 1;
let wbcDir = "";
let wbcPeriodsLoaded = false;
// Rendering speed (RJ 2026-09-27: "the rendering is a little bit slow"):
// the table shows one page of WBC_PAGE_SIZE rows at a time instead of up
// to 2,000, and the search box waits for a short pause in typing.
const WBC_PAGE_SIZE = 100;
let wbcPage = 0;
let _wbcSearchTimer = null;

// Highlights a billed start/end value that differs from the reading's own.
function wbcMarkDiff(billed, own) {
  const nb = Number(billed), no = Number(own);
  const same = billed !== "" && billed != null && own !== "" && own != null && !isNaN(nb) && !isNaN(no)
    ? Math.abs(nb - no) < 0.001
    : String(billed ?? "") === String(own ?? "");
  return same ? escapeHtml(billed ?? "") : `<span class="wbc-diff" title="Reading has ${escapeHtml(own ?? "")}">${escapeHtml(billed ?? "")}</span>`;
}

async function wbcOnPageShown() {
  if (wbcPeriodsLoaded) return;
  const sel = $("#wbc-period");
  try {
    const data = await api("/api/wrong-billed-consumption/billing-periods");
    const periods = data.periods || [];
    sel.innerHTML = periods.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.description || p.id)}${p.is_current ? " (current)" : ""}</option>`).join("");
    // "we start always with the current billing period" (RJ 2026-09-28).
    const cur = periods.find((p) => p.is_current) || periods[1] || periods[0];
    if (cur) sel.value = cur.id;
    wbcPeriodsLoaded = true;
  } catch (err) {
    sel.innerHTML = `<option value="">(couldn't load periods)</option>`;
    showToast(err.message, true);
  }
}

function wbcVisibleRows() {
  const q = $("#wbc-filter-search").value.trim().toLowerCase();
  const usage = $("#wbc-filter-usage").value;
  const status = $("#wbc-filter-status").value;
  // MP type checkboxes (default: Normal only). "" = readings with no MP type.
  const mpTypes = new Set($$("#wbc-filter-mptype input:checked").map((c) => c.value));
  let rows = wbcRows.filter((r) => {
    // A grouped row passes when ANY of its readings' MP types is ticked.
    const rowTypes = r.mp_types != null ? String(r.mp_types).split(",") : [r.mp_type || ""];
    if (!rowTypes.some((t) => mpTypes.has(t.trim()))) return false;
    if (usage && r.usage_type !== usage) return false;
    if (status && r.bill_status !== status) return false;
    if (wbcDir === "over" && !(Number(r.diff_calc_vs_rit) > 0)) return false;
    if (wbcDir === "under" && !(Number(r.diff_calc_vs_rit) < 0)) return false;
    if (wbcDir === "itbreading" && !(Math.abs(Number(r.diff_rit_vs_reading)) >= 0.001)) return false;
    if (q && ![r.niss, r.id_bill, r.id_readings, r.id_item_to_bill].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    return true;
  });
  if (wbcSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[wbcSortKey], b[wbcSortKey], wbcSortDir));
  return rows;
}

function wbcRenderTable() {
  const head = document.querySelector("#wbc-table thead tr");
  head.innerHTML = WBC_COLUMNS.map((c) => {
    const arrow = wbcSortKey === c.key ? `<span class="stats-table-sort-arrow">${wbcSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable${c.divider ? " wbc-divider" : ""}" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    wbcSortDir = wbcSortKey === k ? -wbcSortDir : 1;
    wbcSortKey = k;
    wbcPage = 0;
    wbcRenderTable();
  }));
  const all = wbcVisibleRows();
  const pages = Math.max(1, Math.ceil(all.length / WBC_PAGE_SIZE));
  wbcPage = Math.min(wbcPage, pages - 1);
  const rows = all.slice(wbcPage * WBC_PAGE_SIZE, (wbcPage + 1) * WBC_PAGE_SIZE);
  document.querySelector("#wbc-table tbody").innerHTML = rows.length
    ? rows.map((r) => `<tr class="hx-row ${Number(r.diff_calc_vs_rit) > 0 ? "hx-row-anomalous" : ""}">` +
        WBC_COLUMNS.map((c) => `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}${c.divider ? " wbc-divider" : ""}">${c.render ? c.render(r) : (c.date ? hxDate(r[c.key]) : escapeHtml(r[c.key] ?? ""))}</td>`).join("") +
        "</tr>").join("")
    : `<tr><td colspan="${WBC_COLUMNS.length}" class="hint-text">${wbcRows.length ? "No rows match the current filters." : "No mismatches in this billing period."}</td></tr>`;
  const pager = $("#wbc-pager");
  pager.hidden = pages <= 1;
  pager.innerHTML = pages <= 1 ? "" :
    `<button type="button" class="hx-icon-btn" data-wbc-page="prev" ${wbcPage === 0 ? "disabled" : ""} title="Previous page">‹</button>` +
    `<span>Rows ${(wbcPage * WBC_PAGE_SIZE + 1).toLocaleString()}–${Math.min((wbcPage + 1) * WBC_PAGE_SIZE, all.length).toLocaleString()} of ${all.length.toLocaleString()} · page ${wbcPage + 1} / ${pages}</span>` +
    `<button type="button" class="hx-icon-btn" data-wbc-page="next" ${wbcPage >= pages - 1 ? "disabled" : ""} title="Next page">›</button>`;
  renderFilteredCount("#wbc-filtered-count", all.length, wbcRows.length);
  if (!wbcRows.length) hxZeroDashboard("wbc-dash");
  if (wbcRows.length) {
    const n = all.length;
    const nz = (k) => all.filter((r) => Math.abs(Number(r[k])) >= 0.001);
    hxRenderDashboard("wbc-dash", {
      gauges: [
        { label: "Calc ≠ Reading ITB", count: nz("diff_calc_vs_rit").length, total: n, c1: "#ef4444", c2: "#f97316", hint: "Calculation base differs from READINGS_ITEMSTOBILL ready usage" },
        { label: "Calc ≠ RE_READING", count: nz("diff_calc_vs_reading").length, total: n, c1: "#6366f1", c2: "#06b6d4", hint: "Calculation base differs from GCGT_RE_READING ready usage" },
        { label: "ITB ≠ RE_READING", count: nz("diff_rit_vs_reading").length, total: n, c1: "#f59e0b", c2: "#eab308", hint: "READINGS_ITEMSTOBILL differs from GCGT_RE_READING ready usage" },
      ],
      tiles: [
        { icon: "⚖️", label: "Net Calc − ITB", value: hxSum(all, "diff_calc_vs_rit").toLocaleString(), accent: true },
        { icon: "📐", label: "Net Calc − Reading", value: hxSum(all, "diff_calc_vs_reading").toLocaleString() },
        { icon: "🔗", label: "Net ITB − Reading", value: hxSum(all, "diff_rit_vs_reading").toLocaleString() },
        { icon: "🧾", label: "Bills", value: n.toLocaleString() },
        { icon: "🔌", label: "NISS", value: new Set(all.map((r) => r.niss).filter(Boolean)).size.toLocaleString() },
      ],
      split: { title: "Usage type", entries: hxCountBy(all, (r) => r.usage_type_desc || r.usage_type) },
    });
  }
}

function wbcSetProgress(done, total) {
  const bar = $("#wbc-progress");
  if (!bar) return;
  bar.hidden = total === null;
  const pct = total ? Math.round((done / total) * 100) : 0;
  bar.querySelector(".wbc-progress-fill").style.width = `${pct}%`;
}

async function wbcPollJob(jobId, label) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 2000));
    if (wbcJobId !== jobId) return null; // superseded
    const s = await api(`/api/wrong-billed-consumption/jobs/${encodeURIComponent(jobId)}`);
    wbcSetProgress(s.chunks_done, s.chunks_total || 1);
    $("#wbc-summary").textContent = `Scanning ${label}… chunk ${s.chunks_done}/${s.chunks_total || "?"} · ` +
      `${Number(s.bill_count || 0).toLocaleString()} bills in period · ${Number(s.count || 0).toLocaleString()} mismatch(es) so far`;
    if (s.status !== "running") return s;
  }
}

$("#wbc-cancel-btn")?.addEventListener("click", async () => {
  if (!wbcJobId) return;
  try { await api(`/api/wrong-billed-consumption/jobs/${encodeURIComponent(wbcJobId)}/cancel`, { method: "POST" }); } catch (_) { /* ignore */ }
});

$("#wbc-detect-btn").addEventListener("click", async () => {
  const id = $("#wbc-period").value;
  if (!id) { showToast("Pick a billing period first.", true); return; }
  const btn = $("#wbc-detect-btn");
  btn.disabled = true;
  const cancelBtn = $("#wbc-cancel-btn");
  if (cancelBtn) cancelBtn.hidden = false;
  const label = $("#wbc-period").selectedOptions[0]?.textContent || id;
  $("#wbc-summary").textContent = `Starting scan of ${label}…`;
  wbcSetProgress(0, 1);
  try {
    const start = await api("/api/wrong-billed-consumption/detect", { method: "POST", body: { id_billing_period: id } });
    wbcJobId = start.job_id;
    const data = await wbcPollJob(start.job_id, label);
    if (!data) return;
    if (data.status === "failed") throw new Error(data.error || "Scan failed.");
    wbcRows = data.rows || [];
    wbcPage = 0;
    const opts = (key, descKey) => {
      const m = new Map();
      wbcRows.forEach((r) => { if (r[key] && !m.has(r[key])) m.set(r[key], r[descKey] || r[key]); });
      return `<option value="">All</option>` + [...m.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])))
        .map(([v, d]) => `<option value="${escapeHtml(v)}">${escapeHtml(d)}</option>`).join("");
    };
    const usageCur = $("#wbc-filter-usage").value, statusCur = $("#wbc-filter-status").value;
    $("#wbc-filter-usage").innerHTML = opts("usage_type", "usage_type_desc");
    $("#wbc-filter-status").innerHTML = opts("bill_status", "bill_status_desc");
    $("#wbc-filter-usage").value = usageCur; $("#wbc-filter-status").value = statusCur;
    $("#wbc-filters").hidden = wbcRows.length === 0;
    $("#wbc-export-btn").disabled = wbcRows.length === 0;
    $("#wbc-dash").hidden = wbcRows.length === 0;
    $("#wbc-summary").textContent = `${label}: ${data.count.toLocaleString()} bill(s) with a mismatch out of ` +
      `${Number(data.bill_count || 0).toLocaleString()} bills, ${Number(data.supply_count || 0).toLocaleString()} NISS` +
      (data.status === "cancelled" ? ` — cancelled after ${data.chunks_done}/${data.chunks_total} chunks.` : ".") +
      (data.truncated ? " (capped at 50,000 rows)" : "");
    wbcRenderTable();
  } catch (err) {
    $("#wbc-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    if (cancelBtn) cancelBtn.hidden = true;
    wbcSetProgress(0, null);
  }
});
["#wbc-filter-usage", "#wbc-filter-status", "#wbc-filter-mptype"].forEach((id) => $(id).addEventListener("change", () => { wbcPage = 0; wbcRenderTable(); }));
$("#wbc-filter-search").addEventListener("input", () => {
  clearTimeout(_wbcSearchTimer);
  _wbcSearchTimer = setTimeout(() => { wbcPage = 0; wbcRenderTable(); }, 250);
});
$("#wbc-pager").addEventListener("click", (ev) => {
  const b = ev.target.closest("[data-wbc-page]");
  if (!b || b.disabled) return;
  wbcPage += b.dataset.wbcPage === "next" ? 1 : -1;
  wbcRenderTable();
  $("#wbc-table").scrollIntoView({ block: "start", behavior: "smooth" });
});
$("#wbc-filter-dir").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-value]");
  if (!b) return;
  wbcPage = 0;
  wbcDir = b.dataset.value;
  $$("#wbc-filter-dir button").forEach((x) => x.classList.toggle("is-active", x === b));
  wbcRenderTable();
});
$("#wbc-filter-clear-btn").addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  ["#wbc-filter-usage", "#wbc-filter-status", "#wbc-filter-search"].forEach((id) => { $(id).value = ""; });
  $$("#wbc-filter-mptype input").forEach((c) => { c.checked = c.value === "TIPEQM0001"; });
  wbcDir = "";
  $$("#wbc-filter-dir button").forEach((x) => x.classList.toggle("is-active", x.dataset.value === ""));
  wbcRenderTable();
});
$("#wbc-export-btn").addEventListener("click", () => {
  const rows = wbcVisibleRows();
  if (!rows.length) return;
  const keys = ["niss", "id_bill", "usage_type", "calculation_base", "rit_ready_usage", "reading_ready_usage",
    "diff_calc_vs_rit", "diff_calc_vs_reading", "diff_rit_vs_reading", "reading_count", "id_readings", "reading_details",
    "id_item_to_bill", "item_to_bill_count", "link_rows", "bill_status", "bill_status_desc", "billing_type", "billing_type_desc",
    "id_contracted_service", "mp_type", "mp_types", "mp_type_desc", "id_billing_period", "billing_period", "reading_date"];
  const lines = [keys.join(",")];
  rows.forEach((r) => lines.push(keys.map((k) => `"${String(r[k] ?? "").replace(/ 00:00:00(\.0+)?$/, "").replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `wrong_billed_consumption_${$("#wbc-period").value}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Wrong Bill CASE 1 - Unusual high Sanitary (RJ 2026-09-30) ----------------
// See app/core/unusual_sanitary.py + web/alerts.py (daily 7 AM e-mail).
const USAN_COLUMNS = [
  { key: "reference", label: "Account", render: (r) => `<span class="hx-niss">${escapeHtml(r.reference ?? "")}</span>` },
  { key: "niss", label: "NISS", mono: true },
  { key: "total_amount", label: "★ Total Amount", num: true, render: (r) => `<strong class="usan-amount">${escapeHtml(hxFmtNum(r.total_amount))}</strong>` },
  { key: "water_total_amount", label: "Water Bill Amount", num: true, render: (r) => escapeHtml(hxFmtNum(r.water_total_amount)) },
  { key: "sanitary_minus_water", label: "Sanitary − Water", num: true, render: (r) => `<span class="usan-amount">${escapeHtml(hxFmtNum(r.sanitary_minus_water))}</span>` },
  { key: "base", label: "Base (÷0.155)", num: true, render: (r) => escapeHtml(hxFmtNum(r.base)) },
  { key: "id_billing_period", label: "Billing Period", mono: true },
  { key: "id_bill", label: "ID Bill", mono: true },
  { key: "bill_number", label: "Bill Number", mono: true },
  { key: "water_id_bill", label: "Water ID Bill", mono: true, render: (r) => escapeHtml(r.water_id_bill ?? "") + (Number(r.water_bill_count) > 1 ? ` <span class="hx-pill hx-pill-ghost" title="Water bills summed">×${escapeHtml(r.water_bill_count)}</span>` : "") },
  { key: "billing_date", label: "Billing Date", date: true },
  { key: "create_date", label: "Created", date: true },
  { key: "billing_status", label: "Status", render: (r) => `<span class="hx-pill hx-pill-amber">${escapeHtml(r.billing_status ?? "")}</span>` },
  { key: "cod_concept", label: "Concept", mono: true },
  { key: "print_description", label: "Description" },
];
let usanRows = [];
let usanSortKey = null;
let usanSortDir = 1;
let usanStatusLoaded = false;
let usanScanned = false;

function hxFmtNum(v) {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || Number.isNaN(n)) return v ?? "";
  return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function usanVisibleRows() {
  const q = $("#usan-filter-search").value.trim().toLowerCase();
  const bp = $("#usan-filter-bp").value;
  const st = $("#usan-filter-status").value;
  let rows = usanRows.filter((r) => {
    if (bp && String(r.id_billing_period) !== bp) return false;
    if (st && r.billing_status !== st) return false;
    if (q && ![r.reference, r.niss, r.id_bill, r.bill_number, r.water_id_bill].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    return true;
  });
  if (usanSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[usanSortKey], b[usanSortKey], usanSortDir));
  return rows;
}

// RJ 2026-10-09: rebilling selection (keyed by the Sanitary ID_BILL).
let usanSelected = new Set();
function usanUpdateSelectionUI(rows) {
  rows = rows || usanVisibleRows();
  const all = $("#usan-select-all");
  const nVis = rows.filter((r) => usanSelected.has(String(r.id_bill))).length;
  if (all) { all.checked = rows.length > 0 && nVis === rows.length; all.indeterminate = nVis > 0 && nVis < rows.length; }
  const n = usanSelected.size;
  $("#usan-selection-hint").textContent = n
    ? `${n} Sanitary bill(s) selected - each becomes one rebilling activity with its Water bill.`
    : "☝️ Check one or more bills above to enable Generate.";
  $("#usan-generate-btn").disabled = n === 0 || state.role === "viewer";
}

function usanRenderTable() {
  const head = document.querySelector("#usan-table thead tr");
  head.innerHTML = `<th><input type="checkbox" id="usan-select-all" title="Select all visible bills" /></th>` + USAN_COLUMNS.map((c) => {
    const arrow = usanSortKey === c.key ? `<span class="stats-table-sort-arrow">${usanSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  $("#usan-select-all").addEventListener("change", (ev) => {
    usanVisibleRows().forEach((r) => { if (ev.target.checked) usanSelected.add(String(r.id_bill)); else usanSelected.delete(String(r.id_bill)); });
    usanRenderTable();
  });
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    usanSortDir = usanSortKey === k ? -usanSortDir : 1;
    usanSortKey = k;
    usanRenderTable();
  }));
  const rows = usanVisibleRows();
  document.querySelector("#usan-table tbody").innerHTML = rows.length
    ? rows.map((r) => { const id = String(r.id_bill ?? ""); return `<tr class="hx-row hx-row-anomalous${usanSelected.has(id) ? " is-selected" : ""}">` +
        `<td><input type="checkbox" class="usan-row-cb" data-id="${escapeHtml(id)}"${usanSelected.has(id) ? " checked" : ""} /></td>` + USAN_COLUMNS.map((c) =>
        `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${c.render ? c.render(r) : c.date ? hxDate(r[c.key]) : escapeHtml(r[c.key] ?? "")}</td>`).join("") + "</tr>"; }).join("")
    : `<tr><td colspan="${USAN_COLUMNS.length + 1}" class="hint-text">${usanRows.length ? "No rows match the current filters." : "✅ No unusual high Sanitary bills found."}</td></tr>`;
  renderFilteredCount("#usan-filtered-count", rows.length, usanRows.length);
  usanUpdateSelectionUI(rows);
  if (!usanRows.length) hxZeroDashboard("usan-dash");
  if (usanRows.length) {
    hxRenderDashboard("usan-dash", {
      gauges: [],
      tiles: [
        { icon: "🚨", label: "Bills to rebill", value: new Set(rows.map((r) => r.id_bill)).size.toLocaleString(), accent: true },
        { icon: "💰", label: "Total amount", value: hxFmtNum(hxSum(rows, "total_amount")) },
        { icon: "👤", label: "Accounts", value: new Set(rows.map((r) => r.reference).filter(Boolean)).size.toLocaleString() },
        { icon: "🔌", label: "NISS", value: new Set(rows.map((r) => r.niss).filter(Boolean)).size.toLocaleString() },
        { icon: "📅", label: "Billing periods", value: new Set(rows.map((r) => r.id_billing_period).filter(Boolean)).size.toLocaleString() },
      ],
      split: { title: "Bill status", entries: hxCountBy(rows, (r) => r.billing_status) },
    });
  }
}

async function usanScan() {
  const btn = $("#usan-detect-btn");
  usanScanned = true;
  btn.disabled = true;
  $("#usan-summary").textContent = "Scanning…";
  try {
    const data = await api("/api/unusual-sanitary/detect", { method: "POST" });
    usanRows = data.rows || [];
    // keep only selections that are still detected; a new scan invalidates the old script
    // "automatically generate": every detected bill starts checked
    usanSelected = new Set(usanRows.map((r) => String(r.id_bill)));
    $("#usan-output").textContent = "No rebilling script generated yet — Scan, check the bills, then Generate.";
    $("#usan-gen-summary").textContent = "";
    const keepBp = $("#usan-filter-bp").value, keepSt = $("#usan-filter-status").value;
    $("#usan-filter-bp").innerHTML = `<option value="">All</option>` +
      [...new Set(usanRows.map((r) => String(r.id_billing_period)))].sort().reverse().map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#usan-filter-status").innerHTML = `<option value="">All</option>` +
      [...new Set(usanRows.map((r) => r.billing_status).filter(Boolean))].sort().map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#usan-filter-bp").value = keepBp; $("#usan-filter-status").value = keepSt;
    $("#usan-filters").hidden = usanRows.length === 0;
    $("#usan-dash").hidden = usanRows.length === 0;
    $("#usan-export-btn").disabled = usanRows.length === 0;
    $("#usan-summary").textContent = usanRows.length
      ? `🚨 ${data.bill_count} bill(s) on ${data.account_count} account(s) — review and apply rebilling ASAP.`
      : "✅ No unusual high Sanitary bills found.";
    wbSetTabCount("case1", data.bill_count);
    usanRenderTable();
  } catch (err) {
    wbSetTabCount("case1", null);
    $("#usan-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

document.querySelector("#usan-table tbody").addEventListener("change", (ev) => {
  const cb = ev.target.closest(".usan-row-cb");
  if (!cb) return;
  if (cb.checked) usanSelected.add(cb.dataset.id); else usanSelected.delete(cb.dataset.id);
  cb.closest("tr").classList.toggle("is-selected", cb.checked);
  usanUpdateSelectionUI();
});

$("#usan-generate-btn").addEventListener("click", async () => {
  const ids = [...usanSelected];
  if (!ids.length) { showToast("Check one or more bills first.", true); return; }
  const btn = $("#usan-generate-btn");
  btn.disabled = true;
  try {
    const res = await api("/api/unusual-sanitary/rebilling", {
      method: "POST",
      body: {
        bill_ids: ids, user: $("#usan-user").value.trim(), program: $("#usan-program").value.trim(),
        creation_user: Number($("#usan-creation-user").value) || 10000008456,
        batch: $("#usan-batch").checked, clean: $("#usan-clean").checked,
      },
    });
    $("#usan-output").textContent = res.sql_text;
    sgShowRollback("usan", res.rollback_sql);
    $("#usan-gen-summary").textContent = `${res.rebilling_count} rebilling activit${res.rebilling_count === 1 ? "y" : "ies"} with ${res.bill_count} bill row(s) (Sanitary + Water).` +
      (res.warnings.length ? ` ${res.warnings.length} warning(s) - see the top of the script.` : "");
    showToast("Rebilling script generated.");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    usanUpdateSelectionUI();
  }
});
$("#usan-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#usan-output").textContent); showToast("Script copied to clipboard."); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#usan-download-btn").addEventListener("click", () => {
  const blob = new Blob([$("#usan-output").textContent], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "wrong_sanitary_high_rebilling.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// RJ 2026-10-09: daily digest e-mail (web/alerts.py run_daily_digest)
async function digestLoadStatus() {
  try {
    const { log } = await api("/api/alerts/digest/status");
    const last = (log || [])[0];
    $("#digest-last").textContent = last ? `Last: ${String(last.attempted_at).slice(0, 16).replace("T", " ")} - ${last.status}${last.detail ? " (" + last.detail + ")" : ""}` : "Not run yet.";
  } catch (_) { /* optional */ }
}
$("#digest-send-now-btn").addEventListener("click", async () => {
  const btn = $("#digest-send-now-btn");
  btn.disabled = true;
  try {
    const r = await api("/api/alerts/digest/send-now", { method: "POST" });
    showToast(r.status === "sent" ? `Digest sent (${r.areas} area(s) with cases).` : `Digest: ${r.status}${r.detail ? " - " + r.detail : ""}`, r.status === "error");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    digestLoadStatus();
  }
});

const USAN_STATUS_LABELS = { sent: "✅ Sent", no_cases: "— No cases", error: "⚠️ Error", already_sent: "Already sent" };
async function usanLoadAlertStatus() {
  try {
    const s = await api("/api/alerts/unusual-sanitary/status");
    const parts = [];
    if (!s.configured) parts.push("⚠️ E-mail is NOT configured yet — an admin must fill in Settings › Email alerts.");
    else if (!s.enabled) parts.push("⏸ Daily alert is disabled in Settings › Email alerts.");
    else parts.push(`Daily from ${String(s.send_hour).padStart(2, "0")}:00, retrying every ${s.retry_minutes} min until sent.`);
    parts.push(s.sent_today ? "Today's e-mail: ✅ sent." : "Today's e-mail: not sent yet.");
    parts.push(`Recipients: ${(s.recipients || []).join(", ") || "—"}`);
    $("#usan-alert-summary").textContent = parts.join("  ·  ");
    const log = s.log || [];
    document.querySelector("#usan-alert-log tbody").innerHTML = log.length
      ? log.map((l) => `<tr><td class="hx-mono">${escapeHtml(l.attempted_at)}</td><td>${escapeHtml(USAN_STATUS_LABELS[l.status] || l.status)}</td>` +
          `<td class="hx-num">${escapeHtml(l.row_count ?? "")}</td><td>${escapeHtml(l.detail ?? "")}</td></tr>`).join("")
      : `<tr><td colspan="4" class="hint-text">No checks yet.</td></tr>`;
    usanStatusLoaded = true;
  } catch (err) {
    $("#usan-alert-summary").textContent = `Couldn't load alert status: ${err.message}`;
  }
}

// ---- Wrong Bill menu: case tabs with a count badge each (RJ 2026-09-30:
// "WRONG Bill will be the menu and case 1 is a tab inside, will add more
// tabs later ... show how many for each tab"). To add a case: a
// .da-subnav-btn[data-wb-sub=caseN] with a [data-wb-count=caseN] badge, a
// .da-subpage[data-wb-sub=caseN], an entry in WB_TABS, and HX_REFRESH.wrongbill.
const WB_TABS = {
  case2: { scan: () => wbpdScan(), loaded: () => wbpdScanned },
  case4: { scan: () => wbfrScan(), loaded: () => wbfrScanned, onShow: () => wbfrLoadPeriods() },
};
// RJ 2026-12-06: Wrong Bill Case 1 / 3 moved to the Sanitary menu (tabs highsan / san0) - same first-visit scan +
// on-show hooks as WB_TABS, run when the Sanitary page / those tabs are shown.
const SAN_LEGACY_TABS = {
  highsan: { scan: () => usanScan(), loaded: () => usanScanned, onShow: () => { usanLoadAlertStatus(); digestLoadStatus(); } },
  san0: { scan: () => wbszScan(), loaded: () => wbszScanned, onShow: () => wbszLoadPeriods() },
};
function sanLegacyOnPageShown() {
  Object.values(SAN_LEGACY_TABS).forEach((t) => { t.onShow && t.onShow(); if (!t.loaded()) t.scan(); });
}
$$(".da-subnav-btn[data-sst-sub]").forEach((btn) => btn.addEventListener("click", () => {
  const t = SAN_LEGACY_TABS[btn.dataset.sstSub];
  if (t && t.onShow) t.onShow();
}));
function wbSetTabCount(sub, n) {
  const el = document.querySelector(`[data-wb-count="${sub}"]`);
  if (!el) return;
  el.textContent = n === null || n === undefined ? "!" : String(n);
  el.classList.toggle("is-alarm", Number(n) > 0);
  el.classList.toggle("is-zero", Number(n) === 0);
}
function wbOnPageShown() {
  // Fill every tab's count on first visit, so all badges show without opening each tab.
  Object.entries(WB_TABS).forEach(([sub, t]) => {
    t.onShow && t.onShow();
    if (!t.loaded()) t.scan();
  });
}
$$(".da-subnav-btn[data-wb-sub]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.wbSub;
    $$(".da-subnav-btn[data-wb-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    $$(".da-subpage[data-wb-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.wbSub === sub));
    const t = WB_TABS[sub];
    if (t && t.onShow) t.onShow();
  });
});

// ---- Wrong Bill Case 2: % distribution primary with a metered secondary (RJ 2026-10-01)
// See app/core/wrong_bill_perc_dist.py. One row per primary; secondaries
// render only when expanded (984 primaries / ~6k secondaries live).
let wbpdPrimaries = [];
let wbpdScanned = false;
let wbpdSortKey = null;
let wbpdSortDir = 1;
let wbpdPerc = "";
let wbpdPdev = "";
const wbpdOpen = new Set();
const WBPD_COLUMNS = [
  { key: "_toggle", label: "", nosort: true },
  { key: "p_id_mp", label: "Primary MP", mono: true },
  { key: "p_niss", label: "NISS", render: (p) => `<span class="hx-niss">${escapeHtml(p.p_niss ?? "")}</span>` + wbpdCopyBtn(p.p_niss, "Copy main sector supply (NISS)") },
  { key: "p_account", label: "Account", mono: true, render: (p) => escapeHtml(p.p_account ?? "") + wbpdCopyBtn(p.p_account, "Copy account number") },
  { key: "metered_count", label: "★ Metered secondaries", num: true, render: (p) => `<span class="hx-pill hx-pill-billed">${p.metered_count}</span>` },
  { key: "secondary_count", label: "Active secondaries", num: true },
  { key: "metered_types", label: "Metered type", render: (p) => (p.metered_types || []).map((t) => `<span class="hx-pill hx-pill-amber">${escapeHtml(t)}</span>`).join(" ") },
  { key: "perc_dist_sum", label: "Σ % (primary + secondaries)", num: true, render: (p) => {
      const ok = Math.abs(Number(p.perc_dist_sum) - 100) < 0.05;
      return `<span class="${ok ? "" : "usan-amount"}">${escapeHtml(String(p.perc_dist_sum))}</span>`; } },
  { key: "p_perc_dist", label: "Primary %", num: true },
  { key: "p_id_device", label: "Primary device", mono: true },
  { key: "p_mp_type_desc", label: "Primary type" },
  { key: "p_status_desc", label: "Primary status" },
];
const WBPD_SEC_COLUMNS = [
  ["id_mp", "Secondary MP"], ["niss", "NISS"], ["mp_type_desc", "Type"], ["status_desc", "Status"],
  ["perc_dist", "%"], ["ind_dist_ppal", "IND_DIST_PPAL"], ["id_device", "ID Device"], ["serial_num", "Serial"],
  ["installation_date", "Installed"], ["calc_module", "Calc module"],
];

// RJ 2026-10-01: "add a way to copy the main sector supply or account".
function wbpdCopyBtn(value, title) {
  if (!value) return "";
  return ` <button type="button" class="biss2-copy-btn" data-wbpd-copy="${escapeHtml(value)}" title="${escapeHtml(title)}">📋</button>`;
}

function wbpdIsPerc100(p) { return Math.abs(Number(p.perc_dist_sum) - 100) < 0.05; }

function wbpdVisible() {
  const q = $("#wbpd-filter-search").value.trim().toLowerCase();
  const ps = $("#wbpd-filter-pstatus").value;
  const st = $("#wbpd-filter-stype").value;
  let rows = wbpdPrimaries.filter((p) => {
    if (ps && p.p_status_desc !== ps) return false;
    if (st && !(p.metered_types || []).includes(st)) return false;
    if (wbpdPerc === "100" && !wbpdIsPerc100(p)) return false;
    if (wbpdPerc === "not100" && wbpdIsPerc100(p)) return false;
    if (wbpdPdev === "1" && !p.p_id_device) return false;
    if (wbpdPdev === "0" && p.p_id_device) return false;
    if (q) {
      const hay = [p.p_id_mp, p.p_niss, p.p_account, p.p_id_device]
        .concat(...(p.secondaries || []).map((s) => [s.id_mp, s.niss, s.id_device, s.serial_num]));
      if (!hay.some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    }
    return true;
  });
  if (wbpdSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(
    Array.isArray(a[wbpdSortKey]) ? a[wbpdSortKey].join(",") : a[wbpdSortKey],
    Array.isArray(b[wbpdSortKey]) ? b[wbpdSortKey].join(",") : b[wbpdSortKey], wbpdSortDir));
  return rows;
}

function wbpdDetailHtml(p) {
  const head = WBPD_SEC_COLUMNS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  const body = (p.secondaries || []).map((s) => {
    const metered = String(s.has_device) === "1";
    return `<tr class="${metered ? "wbpd-sec-metered" : ""}">` + WBPD_SEC_COLUMNS.map(([k]) => {
      let v = s[k] ?? "";
      if (k === "installation_date") return `<td>${hxDate(v)}</td>`;
      if (k === "id_device" && metered) return `<td class="hx-mono"><strong>${escapeHtml(v)}</strong> <span class="hx-pill hx-pill-billed">device</span></td>`;
      return `<td class="${["id_mp", "id_device", "serial_num"].includes(k) ? "hx-mono" : ""}">${escapeHtml(v)}</td>`;
    }).join("") + "</tr>";
  }).join("");
  return `<tr class="wbpd-detail-row"><td colspan="${WBPD_COLUMNS.length}"><div class="wbpd-detail"><table class="data-grid wbpd-sec-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></td></tr>`;
}

function wbpdRender() {
  const head = document.querySelector("#wbpd-table thead tr");
  head.innerHTML = WBPD_COLUMNS.map((c) => {
    if (c.nosort) return `<th></th>`;
    const arrow = wbpdSortKey === c.key ? `<span class="stats-table-sort-arrow">${wbpdSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    wbpdSortDir = wbpdSortKey === k ? -wbpdSortDir : 1;
    wbpdSortKey = k;
    wbpdRender();
  }));
  const rows = wbpdVisible();
  document.querySelector("#wbpd-table tbody").innerHTML = rows.length
    ? rows.map((p) => {
        const open = wbpdOpen.has(String(p.p_id_mp));
        const main = `<tr class="hx-row wbpd-main${open ? " is-open" : ""}" data-wbpd-mp="${escapeHtml(p.p_id_mp)}">` + WBPD_COLUMNS.map((c) => {
          if (c.key === "_toggle") return `<td class="wbpd-toggle">${open ? "▾" : "▸"}</td>`;
          const v = c.render ? c.render(p) : escapeHtml(p[c.key] ?? "");
          return `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${v}</td>`;
        }).join("") + "</tr>";
        return open ? main + wbpdDetailHtml(p) : main;
      }).join("")
    : `<tr><td colspan="${WBPD_COLUMNS.length}" class="hint-text">${wbpdPrimaries.length ? "No primaries match the current filters." : "✅ No % distribution primary with a metered secondary."}</td></tr>`;
  renderFilteredCount("#wbpd-filtered-count", rows.length, wbpdPrimaries.length);
  if (wbpdPrimaries.length) {
    const n = rows.length;
    const metered = rows.reduce((a, p) => a + p.metered_count, 0);
    const meteredSecs = rows.flatMap((p) => (p.secondaries || []).filter((s) => String(s.has_device) === "1"));
    const discon = rows.filter((p) => (p.secondaries || []).some((s) => String(s.has_device) === "1" && s.status === "2000STAMPO")).length;
    hxRenderDashboard("wbpd-dash", {
      gauges: [
        { label: "Σ % ≠ 100", count: rows.filter((p) => !wbpdIsPerc100(p)).length, total: n, c1: "#ef4444", c2: "#f97316",
          hint: "Primary + secondaries' PERC_DIST does not add up to 100" },
        { label: "Primary has a device", count: rows.filter((p) => p.p_id_device).length, total: n, c1: "#6366f1", c2: "#06b6d4" },
        { label: "Metered secondary disconnected", count: discon, total: n, c1: "#f59e0b", c2: "#eab308",
          hint: "At least one metered secondary has status Disconnected" },
      ],
      tiles: [
        { icon: "🏢", label: "Primaries", value: n.toLocaleString(), accent: true },
        { icon: "🔌", label: "Metered secondaries", value: metered.toLocaleString() },
        { icon: "🔗", label: "Non-inactive secondaries", value: rows.reduce((a, p) => a + p.secondary_count, 0).toLocaleString() },
        { icon: "👤", label: "Accounts", value: new Set(rows.map((p) => p.p_account).filter(Boolean)).size.toLocaleString() },
      ],
      split: { title: "Metered secondary status", entries: hxCountBy(meteredSecs, (s) => s.status_desc) },
    });
  }
}

async function wbpdScan() {
  const btn = $("#wbpd-detect-btn");
  wbpdScanned = true;
  btn.disabled = true;
  $("#wbpd-summary").textContent = "Scanning… (about 10–15 s)";
  try {
    const data = await api("/api/wrong-bill/perc-dist/detect", { method: "POST" });
    wbpdPrimaries = data.primaries || [];
    const keepPs = $("#wbpd-filter-pstatus").value, keepSt = $("#wbpd-filter-stype").value;
    $("#wbpd-filter-pstatus").innerHTML = `<option value="">All</option>` +
      [...new Set(wbpdPrimaries.map((p) => p.p_status_desc).filter(Boolean))].sort().map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#wbpd-filter-stype").innerHTML = `<option value="">All</option>` +
      [...new Set(wbpdPrimaries.flatMap((p) => p.metered_types || []).filter(Boolean))].sort().map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#wbpd-filter-pstatus").value = keepPs; $("#wbpd-filter-stype").value = keepSt;
    $("#wbpd-filters").hidden = wbpdPrimaries.length === 0;
    $("#wbpd-dash").hidden = wbpdPrimaries.length === 0;
    $("#wbpd-export-btn").disabled = wbpdPrimaries.length === 0;
    $("#wbpd-expand-btn").disabled = wbpdPrimaries.length === 0;
    $("#wbpd-copy-niss-btn").disabled = wbpdPrimaries.length === 0;
    $("#wbpd-copy-acct-btn").disabled = wbpdPrimaries.length === 0;
    $("#wbpd-summary").textContent = wbpdPrimaries.length
      ? `${data.primary_count} primary(ies) with ${data.metered_secondary_count} metered secondary(ies).`
      : "✅ None found.";
    wbSetTabCount("case2", data.primary_count);
    wbpdRender();
  } catch (err) {
    wbSetTabCount("case2", null);
    $("#wbpd-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

$("#wbpd-detect-btn").addEventListener("click", wbpdScan);
document.querySelector("#wbpd-table tbody").addEventListener("click", (ev) => {
  const copyBtn = ev.target.closest("[data-wbpd-copy]");
  if (copyBtn) { ev.stopPropagation(); biss2CopyAccount(copyBtn.dataset.wbpdCopy, copyBtn); return; }
  const tr = ev.target.closest("tr.wbpd-main");
  if (!tr || ev.target.closest("a, button")) return;
  const id = tr.dataset.wbpdMp;
  if (wbpdOpen.has(id)) wbpdOpen.delete(id); else wbpdOpen.add(id);
  wbpdRender();
});
$("#wbpd-expand-btn").addEventListener("click", () => {
  const vis = wbpdVisible();
  const allOpen = vis.length && vis.every((p) => wbpdOpen.has(String(p.p_id_mp)));
  if (allOpen) vis.forEach((p) => wbpdOpen.delete(String(p.p_id_mp)));
  else vis.forEach((p) => wbpdOpen.add(String(p.p_id_mp)));
  $("#wbpd-expand-btn").textContent = allOpen ? "⊞ Expand all" : "⊟ Collapse all";
  wbpdRender();
});
[["#wbpd-copy-niss-btn", "p_niss", "NISS"], ["#wbpd-copy-acct-btn", "p_account", "account(s)"]].forEach(([id, key, what]) => {
  $(id).addEventListener("click", () => {
    const vals = [...new Set(wbpdVisible().map((p) => p[key]).filter(Boolean))];
    if (!vals.length) return;
    biss2CopyAccount(vals.join("\n"), null);
    showToast(`Copied ${vals.length} ${what} (one per line).`);
  });
});
["#wbpd-filter-pstatus", "#wbpd-filter-stype"].forEach((id) => $(id).addEventListener("change", wbpdRender));
$("#wbpd-filter-search").addEventListener("input", wbpdRender);
[["#wbpd-filter-perc", (v) => { wbpdPerc = v; }], ["#wbpd-filter-pdev", (v) => { wbpdPdev = v; }]].forEach(([id, set]) => {
  $(id).addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-value]");
    if (!b) return;
    set(b.dataset.value);
    $$(`${id} button`).forEach((x) => x.classList.toggle("is-active", x === b));
    wbpdRender();
  });
});
$("#wbpd-filter-clear-btn").addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  ["#wbpd-filter-pstatus", "#wbpd-filter-stype", "#wbpd-filter-search"].forEach((id) => { $(id).value = ""; });
  wbpdPerc = ""; wbpdPdev = "";
  ["#wbpd-filter-perc", "#wbpd-filter-pdev"].forEach((id) => $$(`${id} button`).forEach((x) => x.classList.toggle("is-active", x.dataset.value === "")));
  wbpdRender();
});
$("#wbpd-export-btn").addEventListener("click", () => {
  const rows = wbpdVisible();
  if (!rows.length) return;
  const pCols = ["p_id_mp", "p_niss", "p_account", "p_mp_type_desc", "p_status_desc", "p_perc_dist", "p_id_device", "metered_count", "secondary_count", "perc_dist_sum"];
  const sCols = WBPD_SEC_COLUMNS.map(([k]) => k).concat("has_device");
  const lines = [pCols.concat(sCols.map((k) => "s_" + k)).map((c) => `"${c.toUpperCase()}"`).join(",")];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  rows.forEach((p) => (p.secondaries || []).forEach((s) =>
    lines.push(pCols.map((k) => esc(p[k])).concat(sCols.map((k) => esc(s[k]))).join(","))));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `wrong_bill_case2_perc_dist_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Wrong Bill Case 3: Sanitary 0 while water consumed (RJ 2026-10-01)
// See app/core/wrong_bill_sanitary_zero.py.
let wbszRows = [];
let wbszScanned = false;
let wbszPeriodsLoaded = false;
let wbszSortKey = null;
let wbszSortDir = 1;
let wbszConcept = "";
const WBSZ_COLUMNS = [
  { key: "reference", label: "Account", render: (r) => `<span class="hx-niss">${escapeHtml(r.reference ?? "")}</span>` + wbpdCopyBtn(r.reference, "Copy account number") },
  { key: "niss", label: "NISS", mono: true, render: (r) => escapeHtml(r.niss ?? "") + wbpdCopyBtn(r.niss, "Copy NISS") },
  { key: "water_consumption", label: "★ Water consumption", num: true, render: (r) => `<strong>${escapeHtml(hxFmtNum(r.water_consumption))}</strong>` },
  { key: "sanitary_amount", label: "Sanitary amount", num: true, render: (r) => `<span class="usan-amount">${escapeHtml(hxFmtNum(r.sanitary_amount))}</span>` },
  { key: "sanitary_concept_count", label: "Sanitary concept", render: (r) => Number(r.sanitary_concept_count) > 0
      ? `<span class="hx-pill hx-pill-amber">Present, 0</span>` : `<span class="hx-pill hx-pill-billed">Missing</span>` },
  { key: "billing_period_desc", label: "Billing period" },
  { key: "billing_date", label: "Billing date", date: true },
  { key: "create_date", label: "Created", date: true },
  { key: "sanitary_id_bill", label: "Sanitary ID Bill", mono: true },
  { key: "sanitary_bill_number", label: "Bill number", mono: true },
  { key: "billing_status_desc", label: "Status" },
  { key: "billing_type_desc", label: "Billing type", render: (r) => `${escapeHtml(r.billing_type_desc ?? "")} <span class="hint-text">${escapeHtml(r.billing_type ?? "")}</span>` },
  { key: "fare_name", label: "Tariff (billed)", render: (r) => `${escapeHtml(r.fare_name ?? "")} <span class="hint-text" title="${escapeHtml(r.fare_source ?? "")}">${escapeHtml(r.id_fare ?? "")}</span>` +
      (r.billing_service_fare && String(r.billing_service_fare) !== String(r.id_fare) ? ` <span class="hx-pill hx-pill-amber" title="Billing service fare today">BS ${escapeHtml(r.billing_service_fare)}</span>` : "") },
  { key: "id_billing_service", label: "Billing service", mono: true },
  { key: "sanitary_total_amount", label: "Sanitary bill total", num: true, render: (r) => escapeHtml(hxFmtNum(r.sanitary_total_amount)) },
  { key: "water_id_bill", label: "Water ID Bill", mono: true, render: (r) => escapeHtml(r.water_id_bill ?? "") + (Number(r.water_bill_count) > 1 ? ` <span class="hx-pill hx-pill-ghost">×${escapeHtml(r.water_bill_count)}</span>` : "") },
  // RJ 2026-12-06: the water matched through the sanitary contract's BILLTRIGGER_SECSUPPLY (not any water of the account)
  { key: "water_niss", label: "Water NISS", mono: true, render: (r) => escapeHtml(r.water_niss ?? "") +
      (r.water_match && r.water_match !== "Bill trigger" ? ` <span class="hx-pill hx-pill-warn" title="No BILLTRIGGER_SECSUPPLY on the sanitary contract - every water of the account">account</span>` : "") },
];

async function wbszLoadPeriods() {
  if (wbszPeriodsLoaded) return;
  try {
    const d = await api("/api/wrong-billed-consumption/billing-periods");
    // RJ 2026-10-01: "the selection of id billing period to be by checkbox"
    $("#wbsz-period").innerHTML = (d.periods || []).map((p) =>
      `<label class="${p.is_current ? "is-current" : ""}"><input type="checkbox" value="${escapeHtml(p.id)}" data-desc="${escapeHtml(p.description)}"${p.is_current ? " checked" : ""} />` +
      `${escapeHtml(p.description)}${p.is_current ? " (current)" : ""}</label>`).join("") || `<span class="hint-text">No periods.</span>`;
    wbszPeriodsLoaded = true;
    wbszScopeHint();
  } catch { /* nothing selected = server uses the current period */ }
}

function wbszSelectedPeriods() {
  return [...document.querySelectorAll("#wbsz-period input[type=checkbox]:checked")].map((o) => o.value).filter(Boolean);
}

function wbszScopeHint() {
  const n = wbszSelectedPeriods().length;
  const f = $("#wbsz-date-from").value, t = $("#wbsz-date-to").value;
  const parts = [];
  if (n) parts.push(`${n} billing period(s)`);
  if (f && t) parts.push(`created ${f} → ${t}`);
  $("#wbsz-scope-hint").textContent = parts.length ? `Scope: ${parts.join(" AND ")}` : "Scope: current billing period";
}

function wbszVisible() {
  const q = $("#wbsz-filter-search").value.trim().toLowerCase();
  const st = $("#wbsz-filter-status").value;
  const bd = $("#wbsz-filter-bdate").value;
  let rows = wbszRows.filter((r) => {
    if (st && r.billing_status_desc !== st) return false;
    if (bd && String(r.billing_date).slice(0, 10) !== bd) return false;
    if (wbszConcept === "zero" && !(Number(r.sanitary_concept_count) > 0)) return false;
    if (wbszConcept === "missing" && Number(r.sanitary_concept_count) > 0) return false;
    if (q && ![r.reference, r.niss, r.sanitary_id_bill, r.sanitary_bill_number, r.water_id_bill, r.id_billing_service]
      .some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    return true;
  });
  if (wbszSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[wbszSortKey], b[wbszSortKey], wbszSortDir));
  return rows;
}

function wbszRender() {
  const head = document.querySelector("#wbsz-table thead tr");
  head.innerHTML = WBSZ_COLUMNS.map((c) => {
    const arrow = wbszSortKey === c.key ? `<span class="stats-table-sort-arrow">${wbszSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    wbszSortDir = wbszSortKey === k ? -wbszSortDir : 1;
    wbszSortKey = k;
    wbszRender();
  }));
  const rows = wbszVisible();
  document.querySelector("#wbsz-table tbody").innerHTML = rows.length
    ? rows.map((r) => `<tr class="hx-row hx-row-anomalous">` + WBSZ_COLUMNS.map((c) =>
        `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${c.render ? c.render(r) : c.date ? hxDate(r[c.key]) : escapeHtml(r[c.key] ?? "")}</td>`).join("") + "</tr>").join("")
    : `<tr><td colspan="${WBSZ_COLUMNS.length}" class="hint-text">${wbszRows.length ? "No rows match the current filters." : "✅ No sanitary bill at 0 with water consumption."}</td></tr>`;
  renderFilteredCount("#wbsz-filtered-count", rows.length, wbszRows.length);
  if (!wbszRows.length) hxZeroDashboard("wbsz-dash");
  if (wbszRows.length) {
    const n = rows.length;
    hxRenderDashboard("wbsz-dash", {
      gauges: [
        { label: "Sanitary concept missing", count: rows.filter((r) => !(Number(r.sanitary_concept_count) > 0)).length, total: n, c1: "#ef4444", c2: "#f97316",
          hint: "No SANITARY concept on the bill at all" },
        { label: "Sanitary concept present, 0", count: rows.filter((r) => Number(r.sanitary_concept_count) > 0).length, total: n, c1: "#f59e0b", c2: "#eab308" },
        { label: "Already invoiced", count: rows.filter((r) => r.billing_status === "ESTFAC0005").length, total: n, c1: "#6366f1", c2: "#06b6d4",
          hint: "Sanitary bill status Invoiced (ESTFAC0005) - needs rebilling" },
      ],
      tiles: [
        { icon: "🚨", label: "Sanitary bills", value: n.toLocaleString(), accent: true },
        { icon: "💧", label: "Water consumption (sum)", value: hxFmtNum(hxSum(rows, "water_consumption")) },
        { icon: "👤", label: "Accounts", value: new Set(rows.map((r) => r.reference).filter(Boolean)).size.toLocaleString() },
        { icon: "📅", label: "Billing dates", value: new Set(rows.map((r) => String(r.billing_date).slice(0, 10))).size.toLocaleString() },
      ],
      split: { title: "Bill status", entries: hxCountBy(rows, (r) => r.billing_status_desc) },
    });
  }
}

async function wbszScan() {
  const btn = $("#wbsz-detect-btn");
  wbszScanned = true;
  btn.disabled = true;
  $("#wbsz-summary").textContent = "Scanning…";
  try {
    await wbszLoadPeriods();
    const f = $("#wbsz-date-from").value, t = $("#wbsz-date-to").value;
    if ((f && !t) || (!f && t)) throw new Error("Give both creation dates (from and to), or clear them.");
    const body = { billing_periods: wbszSelectedPeriods(), date_from: f || null, date_to: t || null };
    const data = await api("/api/wrong-bill/sanitary-zero/detect", { method: "POST", body });
    wbszRows = data.rows || [];
    const keepSt = $("#wbsz-filter-status").value, keepBd = $("#wbsz-filter-bdate").value;
    $("#wbsz-filter-status").innerHTML = `<option value="">All</option>` +
      [...new Set(wbszRows.map((r) => r.billing_status_desc).filter(Boolean))].sort().map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#wbsz-filter-bdate").innerHTML = `<option value="">All</option>` +
      [...new Set(wbszRows.map((r) => String(r.billing_date).slice(0, 10)))].sort().reverse().map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#wbsz-filter-status").value = keepSt; $("#wbsz-filter-bdate").value = keepBd;
    $("#wbsz-filters").hidden = wbszRows.length === 0;
    $("#wbsz-dash").hidden = wbszRows.length === 0;
    $("#wbsz-export-btn").disabled = wbszRows.length === 0;
    $("#wbsz-copy-acct-btn").disabled = wbszRows.length === 0;
    const pNames = (data.scope.billing_periods || []).map((id) =>
      document.querySelector(`#wbsz-period input[value="${id}"]`)?.dataset.desc || id);
    const scopeTxt = [pNames.length ? pNames.join(", ") : "",
      data.scope.date_from ? `created ${data.scope.date_from} → ${data.scope.date_to}` : ""].filter(Boolean).join(" · ");
    $("#wbsz-summary").textContent = wbszRows.length
      ? `🚨 ${data.count} sanitary bill(s) on ${data.account_count} account(s) — ${scopeTxt}.`
      : `✅ None found — ${scopeTxt}.`;
    wbSetTabCount("case3", data.count);
    wbszRender();
  } catch (err) {
    wbSetTabCount("case3", null);
    $("#wbsz-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

$("#wbsz-detect-btn").addEventListener("click", wbszScan);
["#wbsz-period", "#wbsz-date-from", "#wbsz-date-to"].forEach((id) => $(id).addEventListener("change", wbszScopeHint));
$("#wbsz-period").addEventListener("change", (ev) => {
  if (ev.target.matches("input[type=checkbox]") && ev.target.checked && wbszSelectedPeriods().length > 12) {
    ev.target.checked = false;
    showToast("Pick at most 12 billing periods.", true);
    wbszScopeHint();
  }
});
$("#wbsz-period-none-btn").addEventListener("click", () => {
  document.querySelectorAll("#wbsz-period input[type=checkbox]").forEach((c) => { c.checked = false; });
  wbszScopeHint();
});
$("#wbsz-dates-clear-btn").addEventListener("click", () => {
  $("#wbsz-date-from").value = ""; $("#wbsz-date-to").value = "";
  wbszScopeHint();
});
$("#wbsz-filter-concept").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-value]");
  if (!b) return;
  wbszConcept = b.dataset.value;
  $$("#wbsz-filter-concept button").forEach((x) => x.classList.toggle("is-active", x === b));
  wbszRender();
});
["#wbsz-filter-status", "#wbsz-filter-bdate"].forEach((id) => $(id).addEventListener("change", wbszRender));
$("#wbsz-filter-search").addEventListener("input", wbszRender);
$("#wbsz-filter-clear-btn").addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  ["#wbsz-filter-status", "#wbsz-filter-bdate", "#wbsz-filter-search"].forEach((id) => { $(id).value = ""; });
  wbszConcept = "";
  $$("#wbsz-filter-concept button").forEach((x) => x.classList.toggle("is-active", x.dataset.value === ""));
  wbszRender();
});
document.querySelector("#wbsz-table tbody").addEventListener("click", (ev) => {
  const copyBtn = ev.target.closest("[data-wbpd-copy]");
  if (copyBtn) { ev.stopPropagation(); biss2CopyAccount(copyBtn.dataset.wbpdCopy, copyBtn); }
});
$("#wbsz-copy-acct-btn").addEventListener("click", () => {
  const vals = [...new Set(wbszVisible().map((r) => r.reference).filter(Boolean))];
  if (!vals.length) return;
  biss2CopyAccount(vals.join("\n"), null);
  showToast(`Copied ${vals.length} account(s) (one per line).`);
});
$("#wbsz-export-btn").addEventListener("click", () => {
  const rows = wbszVisible();
  if (!rows.length) return;
  const cols = ["reference", "niss", "id_billing_period", "billing_period_desc", "billing_date", "create_date", "sanitary_id_bill", "sanitary_bill_number",
    "billing_status", "billing_status_desc", "billing_type", "billing_type_desc", "id_billing_service", "id_fare", "fare_name", "fare_source", "billing_service_fare", "sanitary_amount", "sanitary_concept_count",
    "sanitary_total_amount", "water_id_bill", "water_bill_count", "water_consumption", "water_sector_supply", "water_niss", "water_match"];
  const lines = [cols.map((c) => `"${c.toUpperCase()}"`).join(",")];
  rows.forEach((r) => lines.push(cols.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `wrong_bill_case3_sanitary_zero_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Wrong Bill Case 4: First bill regularized (RJ 2026-10-02)
// See app/core/wrong_bill_first_regularized.py. Summary per billing period
// (click a period = drill down) + one row per first bill with its
// regularized bills (ID_REG_BILL) in a collapsed detail.
let wbfrBills = [];
let wbfrPeriods = [];
let wbfrScanned = false;
let wbfrPeriodsLoaded = false;
let wbfrSortKey = null;
let wbfrSortDir = 1;
let wbfrReg = "";
const wbfrOpen = new Set();
const WBFR_COLUMNS = [
  { key: "_toggle", label: "", nosort: true },
  { key: "reference", label: "Account", render: (b) => `<span class="hx-niss">${escapeHtml(b.reference ?? "")}</span>` + wbpdCopyBtn(b.reference, "Copy account number") },
  { key: "niss", label: "NISS", mono: true, render: (b) => escapeHtml(b.niss ?? "") + wbpdCopyBtn(b.niss, "Copy NISS") },
  { key: "offered_service", label: "Service" },
  { key: "id_bill", label: "ID Bill", mono: true, render: (b) => escapeHtml(b.id_bill ?? "") + wbpdCopyBtn(b.id_bill, "Copy ID_BILL") },
  { key: "billing_status_desc", label: "Bill status", render: (b) => `${escapeHtml(b.billing_status_desc ?? "")} <span class="hint-text">${escapeHtml(b.billing_status ?? "")}</span>` },
  { key: "billing_type_desc", label: "Billing type" },
  { key: "billing_period_desc", label: "Billing period" },
  { key: "last_billing_date", label: "Last billing date = CS from", date: true },
  { key: "reg_concepts", label: "★ Regularization concepts", render: (b) => `<span class="usan-amount">${escapeHtml(b.reg_concepts ?? "")}</span>` },
  { key: "reg_amount", label: "Reg. amount", num: true, render: (b) => escapeHtml(hxFmtNum(b.reg_amount)) },
  { key: "regularized_count", label: "Regularized bills", num: true, render: (b) => b.regularized_count
      ? `<span class="hx-pill hx-pill-billed">${b.regularized_count}</span>` + (b.other_cs_count ? ` <span class="hx-pill hx-pill-warn" title="Regularized bill(s) on another contracted service">Other CS ${b.other_cs_count}</span>` : "")
      : `<span class="hx-pill hx-pill-ghost">none</span>` },
  { key: "billing_date", label: "Billing date", date: true },
  { key: "total_amount", label: "Bill total", num: true, render: (b) => escapeHtml(hxFmtNum(b.total_amount)) },
  { key: "id_contracted_service", label: "Contracted service", mono: true },
];
const WBFR_REG_COLUMNS = [
  ["id_bill", "Regularized ID Bill"], ["bill_number", "Bill number"], ["billing_period_desc", "Billing period"], ["billing_date", "Billing date"],
  ["billing_status_desc", "Status"], ["billing_type_desc", "Billing type"], ["total_amount", "Total"], ["id_contracted_service", "Contracted service"], ["same_cs", "Same CS?"],
];

async function wbfrLoadPeriods() {
  if (wbfrPeriodsLoaded) return;
  try {
    const d = await api("/api/wrong-billed-consumption/billing-periods");
    $("#wbfr-period").innerHTML = (d.periods || []).map((p) =>
      `<label class="${p.is_current ? "is-current" : ""}"><input type="checkbox" value="${escapeHtml(p.id)}" data-desc="${escapeHtml(p.description)}"${p.is_current ? " checked" : ""} />` +
      `${escapeHtml(p.description)}${p.is_current ? " (current)" : ""}</label>`).join("") || `<span class="hint-text">No periods.</span>`;
    wbfrPeriodsLoaded = true;
  } catch { /* nothing selected = server uses the current period */ }
}
function wbfrSelectedPeriods() {
  return [...document.querySelectorAll("#wbfr-period input[type=checkbox]:checked")].map((o) => o.value).filter(Boolean);
}
function wbfrPeriodName(id, fallback) {
  return fallback || document.querySelector(`#wbfr-period input[value="${id}"]`)?.dataset.desc || String(id);
}

function wbfrVisible() {
  const q = $("#wbfr-filter-search").value.trim().toLowerCase();
  const per = $("#wbfr-filter-period").value, svc = $("#wbfr-filter-service").value, st = $("#wbfr-filter-status").value;
  let rows = wbfrBills.filter((b) => {
    if (per && String(b.id_billing_period) !== per) return false;
    if (svc && b.offered_service !== svc) return false;
    if (st && b.billing_status_desc !== st) return false;
    if (wbfrReg === "other" && !b.other_cs_count) return false;
    if (wbfrReg === "none" && b.regularized_count) return false;
    if (q) {
      const hay = [b.reference, b.niss, b.id_bill, b.bill_number, b.id_contracted_service].concat(...(b.regularized || []).map((r) => [r.id_bill, r.bill_number]));
      if (!hay.some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    }
    return true;
  });
  if (wbfrSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[wbfrSortKey], b[wbfrSortKey], wbfrSortDir));
  return rows;
}

function wbfrDetailHtml(b) {
  const head = WBFR_REG_COLUMNS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  const body = (b.regularized || []).length
    ? b.regularized.map((r) => "<tr>" + WBFR_REG_COLUMNS.map(([k]) => {
        const v = r[k] ?? "";
        if (k === "billing_date") return `<td>${hxDate(v)}</td>`;
        if (k === "total_amount") return `<td class="hx-num">${escapeHtml(hxFmtNum(v))}</td>`;
        if (k === "same_cs") return `<td>${String(v) === "1" ? "Same" : `<span class="hx-pill hx-pill-warn">Other CS</span>`}</td>`;
        if (k === "billing_status_desc") return `<td>${escapeHtml(v)} <span class="hint-text">${escapeHtml(r.billing_status ?? "")}</span></td>`;
        return `<td class="${["id_bill", "bill_number", "id_contracted_service"].includes(k) ? "hx-mono" : ""}">${escapeHtml(v)}${k === "id_bill" ? wbpdCopyBtn(v, "Copy ID_BILL") : ""}</td>`;
      }).join("") + "</tr>").join("")
    : `<tr><td colspan="${WBFR_REG_COLUMNS.length}" class="hint-text">No regularized bill points to this bill (ID_REG_BILL) — or only Cancelled / Rebilled / credit-note ones.</td></tr>`;
  const info = `<div class="hint-text wbfr-detail-info">CS ${escapeHtml(b.id_contracted_service ?? "")} from ${hxDate(b.cs_from_date)} · last billing date ${hxDate(b.last_billing_date)} · concepts: ${escapeHtml(b.reg_concepts ?? "")}</div>`;
  return `<tr class="wbpd-detail-row"><td colspan="${WBFR_COLUMNS.length}"><div class="wbpd-detail">${info}<table class="data-grid wbpd-sec-table"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div></td></tr>`;
}

function wbfrRenderPeriods() {
  $("#wbfr-period-card").hidden = !wbfrPeriods.length;
  const sel = $("#wbfr-filter-period").value;
  const cols = [["billing_period_desc", "Billing period"], ["count", "★ First bills regularized"], ["account_count", "Accounts"], ["electricity", "Electricity"],
    ["water", "Water"], ["sanitary", "Sanitary"], ["regularized_bills", "Regularized bills"], ["no_regularized", "No regularized bill found"], ["reg_amount", "Reg. amount"]];
  document.querySelector("#wbfr-period-table thead tr").innerHTML = cols.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  document.querySelector("#wbfr-period-table tbody").innerHTML = wbfrPeriods.map((p) =>
    `<tr class="hx-row wbfr-period-row${sel === String(p.id_billing_period) ? " is-selected" : ""}" data-wbfr-period="${escapeHtml(p.id_billing_period)}" title="Click to drill down (click again to show all)">` +
    cols.map(([k]) => {
      if (k === "billing_period_desc") return `<td><strong>${escapeHtml(wbfrPeriodName(p.id_billing_period, p.billing_period_desc))}</strong> <span class="hint-text">${escapeHtml(p.id_billing_period)}</span></td>`;
      if (k === "count") return `<td class="hx-num">${p.count ? `<span class="hx-pill hx-pill-billed">${p.count}</span>` : "0"}</td>`;
      if (k === "reg_amount") return `<td class="hx-num">${escapeHtml(hxFmtNum(p.reg_amount))}</td>`;
      return `<td class="hx-num">${escapeHtml(p[k] ?? 0)}</td>`;
    }).join("") + "</tr>").join("");
}

function wbfrRender() {
  wbfrRenderPeriods();
  const head = document.querySelector("#wbfr-table thead tr");
  head.innerHTML = WBFR_COLUMNS.map((c) => {
    if (c.nosort) return `<th></th>`;
    const arrow = wbfrSortKey === c.key ? `<span class="stats-table-sort-arrow">${wbfrSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    wbfrSortDir = wbfrSortKey === k ? -wbfrSortDir : 1;
    wbfrSortKey = k;
    wbfrRender();
  }));
  const rows = wbfrVisible();
  document.querySelector("#wbfr-table tbody").innerHTML = rows.length
    ? rows.map((b) => {
        const open = wbfrOpen.has(String(b.id_bill));
        const main = `<tr class="hx-row hx-row-anomalous wbpd-main${open ? " is-open" : ""}" data-wbfr-bill="${escapeHtml(b.id_bill)}">` + WBFR_COLUMNS.map((c) => {
          if (c.key === "_toggle") return `<td class="wbpd-toggle">${open ? "▾" : "▸"}</td>`;
          const v = c.render ? c.render(b) : c.date ? hxDate(b[c.key]) : escapeHtml(b[c.key] ?? "");
          return `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${v}</td>`;
        }).join("") + "</tr>";
        return open ? main + wbfrDetailHtml(b) : main;
      }).join("")
    : `<tr><td colspan="${WBFR_COLUMNS.length}" class="hint-text">${wbfrBills.length ? "No bills match the current filters." : "✅ No first bill carrying a regularization."}</td></tr>`;
  renderFilteredCount("#wbfr-filtered-count", rows.length, wbfrBills.length);
  if (wbfrBills.length) {
    const n = rows.length;
    hxRenderDashboard("wbfr-dash", {
      gauges: [
        { label: "Regularizes another CS", count: rows.filter((b) => b.other_cs_count).length, total: n, c1: "#ef4444", c2: "#f97316",
          hint: "At least one regularized bill is on another contracted service (previous contract)" },
        { label: "No regularized bill found", count: rows.filter((b) => !b.regularized_count).length, total: n, c1: "#f59e0b", c2: "#eab308",
          hint: "No (non-cancelled/rebilled/credit-note) bill has ID_REG_BILL = this bill" },
        { label: "Already invoiced", count: rows.filter((b) => b.billing_status === "ESTFAC0005").length, total: n, c1: "#6366f1", c2: "#06b6d4" },
      ],
      tiles: [
        { icon: "🚨", label: "First bills regularized", value: n.toLocaleString(), accent: true },
        { icon: "👤", label: "Accounts", value: new Set(rows.map((b) => b.reference).filter(Boolean)).size.toLocaleString() },
        { icon: "🧾", label: "Regularized bills", value: rows.reduce((a, b) => a + b.regularized_count, 0).toLocaleString() },
        { icon: "Σ", label: "Reg. amount", value: hxFmtNum(hxSum(rows, "reg_amount")) },
      ],
      split: { title: "Service", entries: hxCountBy(rows, (b) => b.offered_service) },
    });
  }
}

let wbfrSeq = 0;  // latest scan wins - an older, slower response is ignored
async function wbfrScan() {
  const btn = $("#wbfr-detect-btn");
  const seq = ++wbfrSeq;
  wbfrScanned = true;
  btn.disabled = true;
  await wbfrLoadPeriods();
  const periods = wbfrSelectedPeriods();
  const df = $("#wbfr-date-from").value, dt = $("#wbfr-date-to").value;
  $("#wbfr-summary").textContent = df || dt ? "Scanning the creation dates…" : `Scanning ${periods.length || 1} billing period(s)… (~6–20 s each)`;
  try {
    if ((df && !dt) || (!df && dt)) throw new Error("Give both creation dates (from and to), or clear them.");
    const data = await api("/api/wrong-bill/first-regularized/detect", { method: "POST",
      body: { billing_periods: periods, date_from: df || null, date_to: dt || null } });
    if (seq !== wbfrSeq) return;
    wbfrBills = data.bills || [];
    wbfrPeriods = data.periods || [];
    const opts = (id, vals) => {
      const keep = $(id).value;
      $(id).innerHTML = `<option value="">All</option>` + vals.map(([v, l]) => `<option value="${escapeHtml(v)}">${escapeHtml(l)}</option>`).join("");
      $(id).value = vals.some(([v]) => v === keep) ? keep : "";
    };
    opts("#wbfr-filter-period", wbfrPeriods.map((p) => [String(p.id_billing_period), wbfrPeriodName(p.id_billing_period, p.billing_period_desc)]));
    opts("#wbfr-filter-service", [...new Set(wbfrBills.map((b) => b.offered_service).filter(Boolean))].sort().map((s) => [s, s]));
    opts("#wbfr-filter-status", [...new Set(wbfrBills.map((b) => b.billing_status_desc).filter(Boolean))].sort().map((s) => [s, s]));
    const has = wbfrBills.length > 0;
    $("#wbfr-filters").hidden = !has;
    $("#wbfr-dash").hidden = !has;
    ["#wbfr-export-btn", "#wbfr-expand-btn", "#wbfr-copy-acct-btn"].forEach((id) => { $(id).disabled = !has; });
    const names = [(data.scope.billing_periods || []).map((id) => wbfrPeriodName(id)).join(", "),
      data.scope.date_from ? `created ${data.scope.date_from} → ${data.scope.date_to}` : ""].filter(Boolean).join(" · ");
    $("#wbfr-summary").textContent = has
      ? `🚨 ${data.count} first bill(s) on ${data.account_count} account(s), ${data.regularized_count} regularized bill(s) — ${names} (${data.seconds}s).`
      : `✅ None found — ${names} (${data.seconds}s).`;
    wbSetTabCount("case4", data.count);
    wbfrRender();
  } catch (err) {
    if (seq !== wbfrSeq) return;
    wbSetTabCount("case4", null);
    $("#wbfr-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    if (seq === wbfrSeq) btn.disabled = false;
  }
}

$("#wbfr-detect-btn").addEventListener("click", wbfrScan);
$("#wbfr-period").addEventListener("change", (ev) => {
  if (ev.target.matches("input[type=checkbox]") && ev.target.checked && wbfrSelectedPeriods().length > 12) {
    ev.target.checked = false;
    showToast("Pick at most 12 billing periods.", true);
  }
});
$("#wbfr-period-none-btn").addEventListener("click", () => {
  document.querySelectorAll("#wbfr-period input[type=checkbox]").forEach((c) => { c.checked = false; });
  wbfrScopeHint();
});
// RJ 2026-10-02: "I want to also see the cases for the latest 7 days" -
// bill CREATE_DATE range; dates + ticked periods = AND.
function wbfrScopeHint() {
  const n = wbfrSelectedPeriods().length, f = $("#wbfr-date-from").value, t = $("#wbfr-date-to").value;
  const parts = [];
  if (f && t) parts.push(`created ${f} → ${t}`);
  if (n) parts.push(`${n} billing period(s)`);
  $("#wbfr-scope-hint").textContent = parts.length ? `Scope: ${parts.join(" AND ")}` : "Scope: current billing period";
}
const wbfrIso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
$("#wbfr-last7-btn").addEventListener("click", () => {
  const today = new Date();
  $("#wbfr-date-to").value = wbfrIso(today);
  $("#wbfr-date-from").value = wbfrIso(new Date(today.getTime() - 6 * 86400000));
  // Any billing period: untick the periods so only the dates apply.
  document.querySelectorAll("#wbfr-period input[type=checkbox]").forEach((c) => { c.checked = false; });
  wbfrScopeHint();
  wbfrScan();
});
$("#wbfr-dates-clear-btn").addEventListener("click", () => {
  $("#wbfr-date-from").value = ""; $("#wbfr-date-to").value = "";
  wbfrScopeHint();
});
["#wbfr-period", "#wbfr-date-from", "#wbfr-date-to"].forEach((id) => $(id).addEventListener("change", wbfrScopeHint));
document.querySelector("#wbfr-period-table tbody").addEventListener("click", (ev) => {
  const tr = ev.target.closest("tr[data-wbfr-period]");
  if (!tr) return;
  const sel = $("#wbfr-filter-period");
  sel.value = sel.value === tr.dataset.wbfrPeriod ? "" : tr.dataset.wbfrPeriod;
  wbfrRender();
  if (sel.value) document.querySelector("#wbfr-table").scrollIntoView({ behavior: "smooth", block: "start" });
});
document.querySelector("#wbfr-table tbody").addEventListener("click", (ev) => {
  const copyBtn = ev.target.closest("[data-wbpd-copy]");
  if (copyBtn) { ev.stopPropagation(); biss2CopyAccount(copyBtn.dataset.wbpdCopy, copyBtn); return; }
  const tr = ev.target.closest("tr[data-wbfr-bill]");
  if (!tr || ev.target.closest("a, button")) return;
  const id = tr.dataset.wbfrBill;
  if (wbfrOpen.has(id)) wbfrOpen.delete(id); else wbfrOpen.add(id);
  wbfrRender();
});
$("#wbfr-expand-btn").addEventListener("click", () => {
  const vis = wbfrVisible();
  const allOpen = vis.length && vis.every((b) => wbfrOpen.has(String(b.id_bill)));
  if (allOpen) vis.forEach((b) => wbfrOpen.delete(String(b.id_bill)));
  else vis.forEach((b) => wbfrOpen.add(String(b.id_bill)));
  $("#wbfr-expand-btn").textContent = allOpen ? "⊞ Expand all" : "⊟ Collapse all";
  wbfrRender();
});
["#wbfr-filter-period", "#wbfr-filter-service", "#wbfr-filter-status"].forEach((id) => $(id).addEventListener("change", wbfrRender));
$("#wbfr-filter-search").addEventListener("input", wbfrRender);
$("#wbfr-filter-reg").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-value]");
  if (!b) return;
  wbfrReg = b.dataset.value;
  $$("#wbfr-filter-reg button").forEach((x) => x.classList.toggle("is-active", x === b));
  wbfrRender();
});
$("#wbfr-filter-clear-btn").addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  ["#wbfr-filter-period", "#wbfr-filter-service", "#wbfr-filter-status", "#wbfr-filter-search"].forEach((id) => { $(id).value = ""; });
  wbfrReg = "";
  $$("#wbfr-filter-reg button").forEach((x) => x.classList.toggle("is-active", x.dataset.value === ""));
  wbfrRender();
});
$("#wbfr-copy-acct-btn").addEventListener("click", () => {
  const vals = [...new Set(wbfrVisible().map((b) => b.reference).filter(Boolean))];
  if (!vals.length) return;
  biss2CopyAccount(vals.join("\n"), null);
  showToast(`Copied ${vals.length} account(s) (one per line).`);
});
$("#wbfr-export-btn").addEventListener("click", () => {
  const rows = wbfrVisible();
  if (!rows.length) return;
  const bCols = ["id_billing_period", "billing_period_desc", "reference", "niss", "offered_service", "id_contracted_service", "id_bill", "bill_number",
    "billing_status", "billing_status_desc", "billing_type_desc", "billing_date", "last_billing_date", "cs_from_date", "total_amount", "reg_concepts", "reg_amount", "regularized_count"];
  const rCols = ["id_bill", "bill_number", "id_billing_period", "billing_period_desc", "billing_date", "billing_status", "billing_status_desc", "billing_type_desc", "total_amount", "id_contracted_service", "same_cs"];
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [bCols.concat(rCols.map((k) => "reg_" + k)).map((c) => `"${c.toUpperCase()}"`).join(",")];
  rows.forEach((b) => {
    const base = bCols.map((k) => esc(b[k]));
    if (!(b.regularized || []).length) lines.push(base.concat(rCols.map(() => '""')).join(","));
    else b.regularized.forEach((r) => lines.push(base.concat(rCols.map((k) => esc(r[k]))).join(",")));
  });
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `wrong_bill_case4_first_bill_regularized_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

$("#usan-detect-btn").addEventListener("click", usanScan);
["#usan-filter-bp", "#usan-filter-status"].forEach((id) => $(id).addEventListener("change", usanRenderTable));
$("#usan-filter-search").addEventListener("input", usanRenderTable);
$("#usan-filter-clear-btn").addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  ["#usan-filter-bp", "#usan-filter-status", "#usan-filter-search"].forEach((id) => { $(id).value = ""; });
  usanRenderTable();
});
$("#usan-alert-refresh-btn").addEventListener("click", usanLoadAlertStatus);
$("#usan-send-now-btn").addEventListener("click", async () => {
  if (!confirm("Run the check now and e-mail the detected cases to the configured recipients (even if today's e-mail was already sent)?")) return;
  const btn = $("#usan-send-now-btn");
  btn.disabled = true;
  try {
    const r = await api("/api/alerts/unusual-sanitary/send-now", { method: "POST" });
    if (r.status === "sent") showToast(`E-mail sent (${r.row_count} row(s)).`);
    else if (r.status === "no_cases") showToast("No cases found — nothing to send.");
    else showToast(r.detail || r.status, true);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
    usanLoadAlertStatus();
  }
});
$("#usan-export-btn").addEventListener("click", () => {
  const rows = usanVisibleRows();
  if (!rows.length) return;
  const cols = ["reference", "niss", "id_billing_period", "id_bill", "bill_number", "billing_date", "create_date", "billing_status", "cod_concept", "print_description", "total_amount", "base",
    "water_id_bill", "water_bill_count", "water_total_amount", "sanitary_minus_water"];
  const lines = [cols.map((c) => `"${c.toUpperCase()}"`).join(",")];
  rows.forEach((r) => lines.push(cols.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = `unusual_high_sanitary_${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- DOUBLE ITB (RJ 2026-09-27) ----------------
// See app/core/double_itb.py. One scan; filters/sort client-side; built
// with the shared hx dashboard + filter panel from the start.
const DITB_COLUMNS = [
  { key: "niss", label: "NISS", render: (r) => `<span class="hx-niss">${escapeHtml(r.niss ?? "")}</span>` },
  { key: "billing_period", label: "Billing Period" },
  // RJ 2026-12-02: no rebilling when the billed bill already carries the reading consumption
  { key: "needs_rebilling", label: "Rebilling", render: (r) => String(r.needs_rebilling) === "1"
      ? `<span class="hx-pill hx-pill-billed">Needs rebilling</span>`
      : (Number(r.anom_ready_usage || 0) !== 0 ? `<span class="hx-pill hx-pill-ghost" title="Billed consumption already equals the reading usage">No - already billed</span>` : `<span class="hx-pill hx-pill-ghost">No</span>`) },
  { key: "anom_ready_usage", label: "★ Ready Usage (anomalous)", num: true, render: (r) => `<strong>${escapeHtml(r.anom_ready_usage ?? "")}</strong>` },
  { key: "billed_consumption", label: "Consumption billed", num: true },
  { key: "anom_reading_count", label: "Readings", num: true },
  { key: "reading_types", label: "Reading type", render: (r) => ditbReadingTypePills(r.reading_types) },
  { key: "anom_id_item_to_bill", label: "Anomalous ITB", mono: true },
  { key: "anom_status", label: "Status", render: (r) => `<span class="hx-pill hx-pill-amber" title="${escapeHtml(r.anom_status ?? "")}">Anomalous</span>` },
  { key: "anom_billing_date", label: "Billing Date", date: true },
  { key: "billed_id_item_to_bill", label: "Billed ITB", mono: true },
  { key: "billed_status", label: "Status", render: (r) => `<span class="hx-pill hx-pill-green" title="${escapeHtml(r.billed_status ?? "")}">Billed</span>` },
  { key: "billed_id_bill", label: "ID Bill", mono: true },
  { key: "san_anom_id_item_to_bill", label: "Sanitary dup. ITB (water)", mono: true, render: (r) => escapeHtml(r.san_anom_id_item_to_bill || (/water/i.test(r.offered_service || "") ? "—" : "")) },
  { key: "ini_date", label: "INI Date", date: true },
  { key: "end_date", label: "END Date", date: true },
  { key: "id_billing_service", label: "Billing Service", mono: true },
  { key: "account", label: "Account", mono: true },
  { key: "offered_service", label: "Service" },
];
let ditbRows = [];
let ditbSortKey = null;
let ditbSortDir = 1;
let ditbRebill = "";
let ditbReadingType = "";
// RJ 2026-10-06: reading type sent to bill, colour-coded (red = Removal).
// Removal = TIPTL00002, Disconnection = TIPTL00010 (two different types).
const DITB_RT_CLASS = { "cycle": "rt-cycle", "removal": "rt-removal", "disconnection": "rt-disconnection", "direct connection": "rt-direct", "distribution": "rt-distribution" };
function ditbReadingTypePills(v) {
  return String(v || "").split(",").map((s) => s.trim()).filter(Boolean).map((t) => {
    const cls = DITB_RT_CLASS[t.toLowerCase()] || "rt-other";
    return `<span class="ditb-rt-pill ${cls}" title="${escapeHtml(t)}">${escapeHtml(t)}</span>`;
  }).join(" ") || "—";
}
// RJ 2026-10-05: fix-script selection (duplicate = Anomalous ITB id)
let ditbSelected = new Set();

function ditbUpdateSelectionUI(visible) {
  visible = visible || ditbVisibleRows();
  const all = $("#ditb-select-all");
  const n = visible.filter((r) => ditbSelected.has(String(r.anom_id_item_to_bill))).length;
  if (all) { all.checked = visible.length > 0 && n === visible.length; all.indeterminate = n > 0 && n < visible.length; }
  const sel = ditbRows.filter((r) => ditbSelected.has(String(r.anom_id_item_to_bill)));
  const reb = sel.filter((r) => String(r.needs_rebilling) === "1").length;
  const hint = $("#ditb-selection-hint");
  if (hint) hint.textContent = sel.length
    ? `${sel.length} item(s) selected - ${reb} with ready usage > 0 will get a rebilling activity.`
    : "☝️ Check one or more rows above (or the header box for every row shown) to enable Generate.";
  const gen = $("#ditb-generate-btn");
  if (gen) gen.disabled = sel.length === 0 || state.role === "viewer";
}

function ditbVisibleRows() {
  const q = $("#ditb-filter-search").value.trim().toLowerCase();
  const bp = $("#ditb-filter-bp").value;
  const svc = $("#ditb-filter-service").value;
  let rows = ditbRows.filter((r) => {
    if (bp && r.billing_period !== bp) return false;
    if (svc && String(r.offered_service || "").toLowerCase() !== svc.toLowerCase()) return false;
    if (ditbRebill && String(r.needs_rebilling) !== ditbRebill) return false;
    if (ditbReadingType && !String(r.reading_types || "").split(",").some((t) => t.trim().toLowerCase() === ditbReadingType.toLowerCase())) return false;
    if (q && ![r.niss, r.account, r.anom_id_item_to_bill, r.billed_id_item_to_bill, r.id_billing_service]
      .some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    return true;
  });
  if (ditbSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[ditbSortKey], b[ditbSortKey], ditbSortDir));
  return rows;
}

function ditbCell(c, r) {
  if (c.render) return c.render(r);
  if (c.date) return hxDate(r[c.key]);
  return escapeHtml(r[c.key] ?? "");
}

function ditbRenderTable() {
  const head = document.querySelector("#ditb-table thead tr");
  head.innerHTML = `<th><input type="checkbox" id="ditb-select-all" title="Select / unselect every row shown" /></th>` + DITB_COLUMNS.map((c) => {
    const arrow = ditbSortKey === c.key ? `<span class="stats-table-sort-arrow">${ditbSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    ditbSortDir = ditbSortKey === k ? -ditbSortDir : 1;
    ditbSortKey = k;
    ditbRenderTable();
  }));
  const rows = ditbVisibleRows();
  document.querySelector("#ditb-table tbody").innerHTML = rows.length
    ? rows.map((r) => { const k = String(r.anom_id_item_to_bill); return `<tr class="${String(r.needs_rebilling) === "1" ? "hx-row hx-row-anomalous" : "hx-row"}${ditbSelected.has(k) ? " is-selected" : ""}">` +
        `<td><input type="checkbox" class="ditb-row-cb" data-key="${escapeHtml(k)}"${ditbSelected.has(k) ? " checked" : ""} /></td>` +
        DITB_COLUMNS.map((c) => `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${ditbCell(c, r)}</td>`).join("") + "</tr>"; }).join("")
    : `<tr><td colspan="${DITB_COLUMNS.length + 1}" class="hint-text">${ditbRows.length ? "No rows match the current filters." : "No double items to bill found."}</td></tr>`;
  renderFilteredCount("#ditb-filtered-count", rows.length, ditbRows.length);
  ditbUpdateSelectionUI(rows);
  if (!ditbRows.length) hxZeroDashboard("ditb-dash");
  if (ditbRows.length) {
    const n = rows.length;
    const rebill = rows.filter((r) => String(r.needs_rebilling) === "1");
    hxRenderDashboard("ditb-dash", {
      gauges: [
        { label: "Needs rebilling", count: rebill.length, total: n, c1: "#ef4444", c2: "#f97316",
          hint: "Anomalous item's ready usage is not zero" },
        { label: "Zero ready usage", count: n - rebill.length, total: n, c1: "#10b981", c2: "#22c55e" },
        { label: "Twin billed in another period", count: rows.filter((r) => r.billed_id_billing_period && r.billed_id_billing_period !== r.id_billing_period).length, total: n, c1: "#6366f1", c2: "#06b6d4",
          hint: "The billed twin's billing period differs from the anomalous item's" },
      ],
      tiles: [
        { icon: "★", label: "Ready usage to rebill", value: hxSum(rebill, "anom_ready_usage").toLocaleString(), accent: true },
        { icon: "👯", label: "Anomalous items", value: new Set(rows.map((r) => r.anom_id_item_to_bill)).size.toLocaleString() },
        { icon: "🔌", label: "NISS", value: new Set(rows.map((r) => r.niss).filter(Boolean)).size.toLocaleString() },
        { icon: "👤", label: "Accounts", value: new Set(rows.map((r) => r.account).filter(Boolean)).size.toLocaleString() },
        { icon: "📅", label: "Billing periods", value: new Set(rows.map((r) => r.billing_period).filter(Boolean)).size.toLocaleString() },
      ],
      split: { title: "Offered service", entries: hxCountBy(rows, (r) => r.offered_service) },
    });
  }
}

$("#ditb-detect-btn").addEventListener("click", async () => {
  const btn = $("#ditb-detect-btn");
  btn.disabled = true;
  $("#ditb-summary").textContent = "Scanning…";
  // RJ 2026-10-08: a new scan invalidates any script built from the old rows.
  $("#ditb-output").textContent = "No fix script generated yet — Scan, check the rows, then Generate.";
  $("#ditb-gen-summary").textContent = "";
  try {
    const data = await api("/api/double-itb/detect", { method: "POST" });
    ditbRows = data.rows || [];
    ditbSelected = new Set();
    const periods = new Map();
    ditbRows.forEach((r) => { if (r.billing_period && !periods.has(r.billing_period)) periods.set(r.billing_period, Number(r.id_billing_period) || 0); });
    $("#ditb-filter-bp").innerHTML = `<option value="">All</option>` +
      [...periods.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    $("#ditb-filter-service").innerHTML = `<option value="">All</option>` +
      [...new Set(ditbRows.map((r) => r.offered_service).filter(Boolean))].sort().map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#ditb-filters").hidden = ditbRows.length === 0;
    $("#ditb-export-btn").disabled = ditbRows.length === 0;
    $("#ditb-summary").textContent = `${data.anomalous_item_count} anomalous item(s) with a billed twin — ${data.needs_rebilling_count} need rebilling.`;
    ditbRenderTable();
  } catch (err) {
    $("#ditb-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#ditb-table").addEventListener("change", (e) => {
  if (e.target.id === "ditb-select-all") {
    ditbVisibleRows().forEach((r) => { const k = String(r.anom_id_item_to_bill); if (e.target.checked) ditbSelected.add(k); else ditbSelected.delete(k); });
    ditbRenderTable();
    return;
  }
  const cb = e.target.closest(".ditb-row-cb");
  if (!cb) return;
  if (cb.checked) ditbSelected.add(cb.dataset.key); else ditbSelected.delete(cb.dataset.key);
  cb.closest("tr").classList.toggle("is-selected", cb.checked);
  ditbUpdateSelectionUI();
});
$("#ditb-generate-btn").addEventListener("click", async () => {
  const ids = [...ditbSelected];
  if (!ids.length) { showToast("Check one or more rows first.", true); return; }
  const btn = $("#ditb-generate-btn");
  btn.disabled = true;
  try {
    const res = await api("/api/double-itb/generate", {
      method: "POST",
      body: {
        anom_ids: ids,
        user: $("#ditb-user").value.trim(), program: $("#ditb-program").value.trim(),
        creation_user: Number($("#ditb-creation-user").value) || 10000008456,
        batch: $("#ditb-batch").checked, clean: $("#ditb-clean").checked,
      },
    });
    $("#ditb-output").textContent = res.sql_text;
    sgShowRollback("ditb", res.rollback_sql);
    $("#ditb-gen-summary").textContent = `${res.itb_count} item(s) to bill cancelled (incl. Sanitary twins), ${res.reading_count} reading(s) set to Billed, ${res.rebilling_count} rebilling activit${res.rebilling_count === 1 ? "y" : "ies"} with ${res.rebilling_bill_count ?? res.rebilling_count} bill row(s).` +
      (res.warnings.length ? ` ${res.warnings.length} warning(s) - see the top of the script.` : "");
    showToast("Fix script generated.");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    ditbUpdateSelectionUI();
  }
});
$("#ditb-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#ditb-output").textContent); showToast("Script copied to clipboard."); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#ditb-download-btn").addEventListener("click", () => {
  const blob = new Blob([$("#ditb-output").textContent], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "double_itb_fix.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});
["#ditb-filter-bp", "#ditb-filter-service"].forEach((id) => $(id).addEventListener("change", ditbRenderTable));
$("#ditb-filter-search").addEventListener("input", ditbRenderTable);
$("#ditb-filter-rtype").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-value]");
  if (!b) return;
  ditbReadingType = b.dataset.value;
  $$("#ditb-filter-rtype button").forEach((x) => x.classList.toggle("is-active", x === b));
  ditbRenderTable();
});
$("#ditb-filter-svc-seg").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-value]");
  if (!b) return;
  const sel = $("#ditb-filter-service");
  if (b.dataset.value && ![...sel.options].some((o) => o.value === b.dataset.value)) sel.add(new Option(b.dataset.value, b.dataset.value));
  sel.value = b.dataset.value;
  $$("#ditb-filter-svc-seg button").forEach((x) => x.classList.toggle("is-active", x === b));
  ditbRenderTable();
});
$("#ditb-filter-rebill").addEventListener("click", (ev) => {
  const b = ev.target.closest("button[data-value]");
  if (!b) return;
  ditbRebill = b.dataset.value;
  $$("#ditb-filter-rebill button").forEach((x) => x.classList.toggle("is-active", x === b));
  ditbRenderTable();
});
$("#ditb-filter-clear-btn").addEventListener("click", (ev) => {
  ev.preventDefault();
  ev.stopPropagation();
  ["#ditb-filter-bp", "#ditb-filter-service", "#ditb-filter-search"].forEach((id) => { $(id).value = ""; });
  ditbRebill = "";
  $$("#ditb-filter-rebill button").forEach((x) => x.classList.toggle("is-active", x.dataset.value === ""));
  $$("#ditb-filter-svc-seg button").forEach((x) => x.classList.toggle("is-active", x.dataset.value === ""));
  ditbReadingType = "";
  $$("#ditb-filter-rtype button").forEach((x) => x.classList.toggle("is-active", x.dataset.value === ""));
  ditbRenderTable();
});
$("#ditb-export-btn").addEventListener("click", () => {
  const rows = ditbVisibleRows();
  if (!rows.length) return;
  const cols = DITB_COLUMNS.map((c) => c.key);
  const labels = ["NISS", "Billing Period", "Needs Rebilling", "Ready Usage (anomalous)", "Readings", "Reading Type", "Anomalous ITB", "Anomalous Status",
    "Anomalous Billing Date", "Billed ITB", "Billed Status", "ID Bill", "Sanitary duplicate ITB (water)", "INI Date", "END Date", "Billing Service", "Account", "Service"];
  const lines = [labels.map((l) => `"${l}"`).join(",")];
  rows.forEach((r) => lines.push(cols.map((k) => {
    let v = r[k] ?? "";
    if (k === "needs_rebilling") v = String(v) === "1" ? "Yes" : "No";
    if (["anom_billing_date", "ini_date", "end_date"].includes(k)) v = String(v).replace(/ 00:00:00(\.0+)?$/, "");
    return `"${String(v).replace(/"/g, '""')}"`;
  }).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "double_itb.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Disconnection TNB ----------------
// RJ, 2026-09-27 - see app/core/disconnection_tnb.py. One scan, no
// parameters; billing period / NISS / contract status / estimated
// filters are client-side.
const DTNB_COLUMNS = [
  { key: "niss", label: "NISS" },
  { key: "billing_period", label: "Billing Period" },
  { key: "id_reading", label: "ID Reading" },
  { key: "reading_prev_date", label: "Prev. Date", date: true },
  { key: "reading_date", label: "Reading Date", date: true },
  { key: "prev_value", label: "Prev. Value" },
  { key: "value", label: "Value" },
  { key: "reading_usage", label: "Reading Usage" },
  { key: "corrected_usage", label: "Corrected Usage" },
  { key: "ready_usage", label: "Ready Usage" },
  { key: "read_status", label: "Read Status" },
  { key: "ind_estimate", label: "Estimated" },
  // RJ 2026-12-20: "if you are showing tnb rccs, show their creation date" - the TNB RCCS opened for the reading
  // (else latest TNB RCCS on the supply's accounts), from app/core/tnb_rccs_lookup.py
  { key: "tnb_rccs", label: "TNB RCCS" },
  { key: "tnb_rccs_date", label: "RCCS created" },
  { key: "tnb_rccs_status_en", label: "RCCS status" },
  { key: "tnb_rccs_source", label: "RCCS found via" },
  { key: "id_contracted_service", label: "Nearest Contracted Service", contract: true },
  { key: "contract_status", label: "Contract Status", contract: true },
  { key: "contract_from_date", label: "Contract From", date: true, contract: true },
  { key: "contract_end_date", label: "Contract End Date", date: true, contract: true },
  { key: "days_from_end", label: "Days After End", contract: true },
];
let dtnbRows = [];
let dtnbSortKey = null;
let dtnbSortDir = 1;

function dtnbFmt(c, v) {
  const s = v ?? "";
  if (c.date && typeof s === "string") return s.replace(/ 00:00:00(\.0+)?$/, "");
  if (c.key === "ind_estimate") return String(s) === "1" ? "Yes" : String(s) === "0" ? "No" : s;
  return s;
}

function dtnbVisibleRows() {
  const bp = $("#dtnb-filter-bp").value;
  const niss = $("#dtnb-filter-niss").value.trim().toLowerCase();
  const cs = $("#dtnb-filter-contract").value;
  const est = $("#dtnb-filter-est").value;
  let rows = dtnbRows.filter((r) => {
    if (bp && r.billing_period !== bp) return false;
    if (niss && !String(r.niss ?? "").toLowerCase().includes(niss)) return false;
    if (cs === "__none__" && r.id_contracted_service) return false;
    if (cs && cs !== "__none__" && r.contract_status !== cs) return false;
    if (est && String(r.ind_estimate) !== est) return false;
    return true;
  });
  if (dtnbSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[dtnbSortKey], b[dtnbSortKey], dtnbSortDir));
  return rows;
}

function dtnbRenderTable() {
  const head = document.querySelector("#dtnb-table thead tr");
  head.innerHTML = DTNB_COLUMNS.map((c) => {
    const arrow = dtnbSortKey === c.key ? `<span class="stats-table-sort-arrow">${dtnbSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable${c.contract ? " dtnb-col-contract" : ""}" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    const k = th.dataset.sort;
    dtnbSortDir = dtnbSortKey === k ? -dtnbSortDir : 1;
    dtnbSortKey = k;
    dtnbRenderTable();
  }));
  const rows = dtnbVisibleRows();
  document.querySelector("#dtnb-table tbody").innerHTML = rows.length
    ? rows.map((r) => "<tr>" + DTNB_COLUMNS.map((c) => {
        const cls = [];
        if (c.contract) cls.push("dtnb-cell-contract");
        if (c.key === "ready_usage") cls.push("dtnb-ready");
        if (c.key === "days_from_end" && r.days_from_end !== "" && Number(r.days_from_end) > 0) cls.push("dtnb-after-end");
        return `<td${cls.length ? ` class="${cls.join(" ")}"` : ""}>${escapeHtml(dtnbFmt(c, r[c.key]))}</td>`;
      }).join("") + "</tr>").join("")
    : `<tr><td colspan="${DTNB_COLUMNS.length}" class="hint-text">${dtnbRows.length ? "No rows match the current filters." : "No TNB disconnections with ready usage found."}</td></tr>`;
  renderFilteredCount("#dtnb-filtered-count", rows.length, dtnbRows.length);
  if (!dtnbRows.length) hxZeroDashboard("dtnb-dash");
  if (dtnbRows.length) {
    const n = rows.length;
    hxRenderDashboard("dtnb-dash", {
      gauges: [
        { label: "Read after contract end", count: rows.filter((r) => r.days_from_end !== "" && Number(r.days_from_end) > 0).length, total: n, c1: "#ef4444", c2: "#f97316",
          hint: "Reading date is later than the nearest contracted service's end date" },
        { label: "Estimated readings", count: rows.filter((r) => String(r.ind_estimate) === "1").length, total: n, c1: "#f59e0b", c2: "#eab308" },
        { label: "No contract found", count: rows.filter((r) => !r.id_contracted_service).length, total: n, c1: "#94a3b8", c2: "#64748b" },
      ],
      tiles: [
        { icon: "★", label: "Total ready usage", value: hxSum(rows, "ready_usage").toLocaleString(), accent: true },
        { icon: "⛔", label: "TNB disconnections", value: n.toLocaleString() },
        { icon: "🏠", label: "Sector supplies", value: new Set(rows.map((r) => r.id_sector_supply)).size.toLocaleString() },
        { icon: "📅", label: "Billing periods", value: new Set(rows.map((r) => r.billing_period).filter(Boolean)).size.toLocaleString() },
      ],
      split: { title: "Nearest contract status", entries: hxCountBy(rows, (r) => r.contract_status, "(no contract)") },
    });
  }
}

$("#dtnb-detect-btn").addEventListener("click", async () => {
  const btn = $("#dtnb-detect-btn");
  btn.disabled = true;
  $("#dtnb-summary").textContent = "Scanning…";
  try {
    const data = await api("/api/disconnection-tnb/detect", { method: "POST" });
    dtnbRows = data.rows || [];
    const periods = new Map();
    dtnbRows.forEach((r) => { if (r.billing_period && !periods.has(r.billing_period)) periods.set(r.billing_period, Number(r.id_billing_period) || 0); });
    const bpSel = $("#dtnb-filter-bp");
    const bpCur = bpSel.value;
    const bpNames = [...periods.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
    bpSel.innerHTML = `<option value="">All</option>` + bpNames.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    if (bpNames.includes(bpCur)) bpSel.value = bpCur;
    const statuses = [...new Set(dtnbRows.map((r) => r.contract_status).filter(Boolean))].sort();
    $("#dtnb-filter-contract").innerHTML = `<option value="">All</option>` +
      statuses.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("") +
      (data.no_contract_count ? `<option value="__none__">(no contract)</option>` : "");
    $("#dtnb-filter-row").hidden = dtnbRows.length === 0;
    $("#dtnb-export-btn").disabled = dtnbRows.length === 0;
    $("#dtnb-summary").textContent = `${data.count} TNB disconnection reading(s) with ready usage across ${data.supply_count} sector supply(ies)` +
      (data.no_contract_count ? ` — ${data.no_contract_count} with no contracted service found.` : ".");
    dtnbRenderTable();
  } catch (err) {
    $("#dtnb-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
["#dtnb-filter-bp", "#dtnb-filter-contract", "#dtnb-filter-est"].forEach((id) => $(id).addEventListener("change", dtnbRenderTable));
$("#dtnb-filter-niss").addEventListener("input", dtnbRenderTable);
$("#dtnb-filter-clear-btn").addEventListener("click", () => {
  ["#dtnb-filter-bp", "#dtnb-filter-contract", "#dtnb-filter-est", "#dtnb-filter-niss"].forEach((id) => { $(id).value = ""; });
  dtnbRenderTable();
});
$("#dtnb-export-btn").addEventListener("click", () => {
  const rows = dtnbVisibleRows();
  if (!rows.length) return;
  const lines = [DTNB_COLUMNS.map((c) => `"${c.label}"`).join(",")];
  rows.forEach((r) => lines.push(DTNB_COLUMNS.map((c) => `"${String(dtnbFmt(c, r[c.key]) ?? "").replace(/"/g, '""')}"`).join(",")));
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "disconnection_tnb.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});
dtnbRenderTable();

// ---------------- Reading Validation/Modif ----------------
// RJ, 2026-09-23, own SQL - see app/core/reading_validation.py's module
// docstring for the full query provenance. Phase 1 scope only (RJ: "this
// is the main query for now"): display, filter, sort - no edit/modif
// capability yet despite the menu's own name.
let rvRows = [];              // raw rows from the last detect call (already display-formatted server-side)
let rvSortKey = null;
let rvSortDir = 1;
let rvSupplies = [];          // from search-account: [{id_sector_supply, niss, offered_service_desc, contract_status}]
let rvActiveSupply = null;    // the id_sector_supply currently loaded (string)
let rvDetailLevel = "medium"; // "important" | "medium" | "full" - RJ, 2026-09-23: "we will have
                               // 3 option for the detail, the full option, medium option (what we
                               // display now by defualt) and important detail" - medium stays the
                               // default, same as before this 3-tier round.
let rvSelectedIdReading = null;  // id_reading of the last-clicked row (chain-highlight anchor)
let rvRowByIdReading = new Map(); // id_reading (string) -> row object, rebuilt on every load
let rvReferenceMode = "id";      // "id" (default) | "order" - RJ, 2026-09-23 (4th round): "add a
                                  // new referencing mode ... by row order" - see rvFindChainRows.

// Inline editing (RJ, 2026-09-25: "I want to be able to update the
// following columns reading prev date, reading date, reading_type
// (dropdown, id not description), prev_value, value, reading_usage,
// corrected_usage, ready usage. Only this columns."). Mirrors app/core/
// reading_validation.py's EDITABLE_COLUMNS / CASCADING_COLUMNS - the
// server is the authority for which DB column each key maps to and
// which kind it coerces to, this is just the client-side column set
// used to decide which cells render as inputs and which edits cascade.
const RV_EDITABLE_COLUMNS = new Set([
  "reading_prev_date", "reading_date", "reading_type",
  "prev_value", "reading", "metered_usage", "corrected_usage", "bill_ready_usage",
  "read_status", "ind_usage_to_cal",   // RJ 2026-11-18: status dropdown + IND_USAGE_TO_CAL 0/1
]);
// RJ 2026-11-18: code-backed dropdown columns - the cell shows the description, the script uses the code.
const RV_CODE_DROPDOWNS = {
  reading_type: { codeKey: "reading_type_code", opts: () => rvReadingTypeOptions },
  read_status: { codeKey: "read_status_code", opts: () => rvReadStatusOptions },
};
let rvReadStatusOptions = [];          // [{code, description}] from /api/reading-validation/read-statuses
const RV_CASCADE_COLUMNS = new Set(["reading_prev_date", "reading_date", "prev_value", "reading"]);
let rvOriginalByIdReading = new Map(); // id_reading -> {col: original display string}, snapshot at load
let rvDirtyIds = new Set();            // id_reading of every row with at least one pending edit
let rvReadingTypeOptions = [];         // [{code, description}], fetched once and cached
let rvReadingTypeOptionsLoaded = false;

// RJ, 2026-09-25 (follow-up round): "the dates, remove the :0000" - every
// reading_prev_date/reading_date in this app's real data is always a
// midnight timestamp (the time-of-day portion never carries real
// information), so displaying " 00:00:00" on every single row is just
// noise. Stripped once here, at row-ingestion time (rvSetRows), rather
// than only at render time, so the STRIPPED string is what ends up in
// rvOriginalByIdReading's snapshot too - keeps the original-vs-edited
// diffing, the cascade, and what's ultimately sent as old_value/new_value
// to /api/reading-validation/generate-script all consistent with what's
// on screen. A row with a genuine non-midnight time (none seen in this
// app's own data, but just in case) is left completely alone - the
// regex only matches an exact " 00:00:00" suffix.
function rvStripMidnightTime(v) {
  if (typeof v !== "string") return v;
  return v.replace(/ 00:00:00$/, "");
}

// RJ, 2026-09-25 (follow-up round): "the corrected usage, reading usage
// and ready usage should automatically be updated as well if you change
// the value. for reading usage, it is equal to the value - prev_value,
// for [corrected usage and ready usage] it is equal to the value - prev
// value, multiplied by the multiplier column". Recomputes all three
// usage columns on ONE row from its current reading/prev_value/
// usage_multiplier - called after any direct edit to reading/prev_value
// AND after rvCascadeEdit propagates a new reading/prev_value onto a
// linked row, so the usage columns stay correct however the value
// actually changed. usage_multiplier comes straight from build_readings_
// query's own GCGT_ME_USAGE_TYPE_METER join (see reading_validation.py);
// missing/non-numeric multiplier falls back to 1 (no scaling) rather than
// blanking the usage columns out.
function rvFormatUsageNumber(n) {
  if (!Number.isFinite(n)) return "";
  const rounded = Math.round(n * 1e6) / 1e6; // guard against float noise (0.1+0.2 style)
  return String(rounded);
}

function rvRecalcUsage(row) {
  const val = parseFloat(row.reading);
  const prev = parseFloat(row.prev_value);
  if (Number.isNaN(val) || Number.isNaN(prev)) return;
  const diff = val - prev;
  const multiplierRaw = parseFloat(row.usage_multiplier);
  const multiplier = Number.isFinite(multiplierRaw) ? multiplierRaw : 1;
  row.metered_usage = rvFormatUsageNumber(diff);
  row.corrected_usage = rvFormatUsageNumber(diff * multiplier);
  row.bill_ready_usage = rvFormatUsageNumber(diff * multiplier);
}

function rvVisibleIndices() {
  const billingPeriod = $("#rv-filter-billing-period").value;
  const dateFrom = $("#rv-filter-date-from").value;
  const dateTo = $("#rv-filter-date-to").value;
  const readingType = $("#rv-filter-reading-type").value;
  const readStatus = $("#rv-filter-read-status").value;
  const usageType = $("#rv-filter-usage-type").value;
  const search = $("#rv-search-box").value.trim().toLowerCase();
  return rvRows
    .map((r, i) => [r, i])
    .filter(([r]) => {
      if (billingPeriod && String(r.billing_period ?? "") !== billingPeriod) return false;
      if (readingType && (r.reading_type ?? "") !== readingType) return false;
      if (readStatus && (r.read_status ?? "") !== readStatus) return false;
      if (usageType && (r.usage_name ?? "") !== usageType) return false;
      if (dateFrom || dateTo) {
        // reading_date arrives already display-formatted (diff_engine.
        // cell_display), which for a date/datetime column is "YYYY-MM-DD"
        // or "YYYY-MM-DD HH:MM:SS" - a plain string compare against an
        // ISO <input type=date> value works fine either way since both
        // start with YYYY-MM-DD.
        const rd = String(r.reading_date ?? "");
        if (!rd) return false;
        if (dateFrom && rd < dateFrom) return false;
        if (dateTo && rd.slice(0, 10) > dateTo) return false;
      }
      if (search) {
        const hay = Object.values(r).join(" ").toLowerCase();
        if (!hay.includes(search)) return false;
      }
      return true;
    })
    .map(([, i]) => i);
}

// Column definitions, in display order, each tagged with the smallest
// detail tier it appears in - a column shows at its own tier AND every
// wider one ("important" < "medium" < "full"). RJ, 2026-09-23 (2nd
// round): "we will have 3 option for the detail, the full option,
// medium option (what we display now by defualt) and important detail
// which will be: [his own explicit, smaller column list]". So "medium"
// is exactly the column set this page already defaulted to before this
// round (still the default), "important" is RJ's new, smaller list
// (verbatim order), and "full" is everything, including the columns
// that were already "all details"-only. id_last_reading is deliberately
// NOT a visible column at any tier - it exists purely so the click-to-
// highlight chain logic below can look it up per row.
const RV_COLUMN_DEFS = [
  { key: "niss", label: "NISS", tier: "important" },
  { key: "id_reading", label: "ID Reading", tier: "important" },
  { key: "company_meter_num", label: "Meter #", tier: "important" },
  { key: "reading_type", label: "Reading Type", tier: "important", editable: "dropdown" },
  { key: "reading_prev_date", label: "Prev. Date", tier: "important", editable: "text" },
  { key: "reading_date", label: "Reading Date", tier: "important", editable: "text" },
  { key: "usage_name", label: "Consumption Type", tier: "important" },
  { key: "read_status", label: "Read Status", tier: "important", editable: "dropdown" },
  { key: "ind_usage_to_cal", label: "Usage To Calc", tier: "important", editable: "flag" },
  { key: "prev_value", label: "Prev. Value", tier: "important", editable: "text" },
  { key: "reading", label: "Reading", tier: "important", editable: "text" },
  { key: "metered_usage", label: "Metered Usage", tier: "important", editable: "text" },
  { key: "corrected_usage", label: "Corrected Usage", tier: "important", editable: "text" },
  { key: "bill_ready_usage", label: "Bill Ready Usage", tier: "important", editable: "text" },
  { key: "ind_estimate", label: "Estimated?", tier: "important" },
  { key: "billing_period", label: "Billing Period", tier: "important" },
  { key: "id_sector_supply", label: "Sector Supply", tier: "medium" },
  { key: "id_measuring_point", label: "Measuring Point", tier: "medium" },
  { key: "id_device", label: "ID Device", tier: "medium" },
  { key: "model_name", label: "Model", tier: "medium" },
  { key: "usage_code", label: "Usage Code", tier: "medium" },
  { key: "reading_unit", label: "Unit", tier: "medium" },
  { key: "corrected_unit", label: "Corrected Unit", tier: "medium" },
  { key: "bill_unit", label: "Bill Unit", tier: "medium" },
  { key: "ind_negative_usage", label: "Negative?", tier: "medium" },
  { key: "reading_time_ts", label: "Reading Time", tier: "full" },
  { key: "update_user", label: "Update User", tier: "full" },
  { key: "power_factor", label: "Power Factor", tier: "full" },
  { key: "ind_modreb", label: "Modif. Reb.?", tier: "full" },
  { key: "reader_name", label: "Reader", tier: "full" },
  { key: "reading_origin", label: "Origin", tier: "full" },
  { key: "digitizer", label: "Digitizer", tier: "full" },
];
const RV_TIER_RANK = { important: 0, medium: 1, full: 2 };

function rvColumnDefs() {
  const rank = RV_TIER_RANK[rvDetailLevel] ?? RV_TIER_RANK.medium;
  return RV_COLUMN_DEFS.filter((c) => RV_TIER_RANK[c.tier] <= rank);
}

// Header is rebuilt on every render (detail-level toggle changes the
// column set) - same "rebuild + rewire each time" approach bcState's
// dynamic-column tables already use (see bcWireSortableHeaders above),
// rather than the wire-once hierWireSortableHeaders pattern the old
// static header used.
function rvRenderTableHeader() {
  const headRow = document.querySelector("#rv-table thead tr");
  headRow.innerHTML = rvColumnDefs().map((c) => {
    const arrow = rvSortKey === c.key ? `<span class="stats-table-sort-arrow">${rvSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  headRow.querySelectorAll("th[data-sort]").forEach((th) => {
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      rvSortDir = rvSortKey === key ? -rvSortDir : 1;
      rvSortKey = key;
      rvRenderTable();
    });
  });
}

// Reading-chain highlight (RJ, 2026-09-23: "each reading is being
// referenced by id_reading and id_last_reading, so the id_reading of a
// row, is the id_last reading of the next row ... highlight the
// reference if a row is clicked, same with the reading date ... and
// value reference from a prev_value of the previous row"). Clicking a
// row highlights: the row it chains FROM (its own id_last_reading ==
// that row's id_reading) and the row that chains FROM it (whose
// id_last_reading == this row's id_reading) - plus the specific
// date/value cells that carry that relationship on both rows.
// RJ, 2026-09-23 (2nd round): "change the row color for the referencing
// rows, and a different color for readings and dates" - so the linked
// ROW gets its own color (rv-row-linked, distinct from rv-row-selected),
// and the two kinds of linked CELL get their own separate colors too:
// rv-cell-linked-date for the reading_date/reading_prev_date pair,
// rv-cell-linked-value for the reading/prev_value pair (see styles.css).
//
// RJ, 2026-09-23 (4th round): "add a new referencing mode ... by row
// order, the idea is the first row is referencing to its lower row that
// it is following, for example row 1 reading prev date and prev value,
// references row 2 reading date and value". So there are now two ways
// to find the "prev"/"next" linked row for a click, chosen by
// rvReferenceMode ("id", the default, or "order"):
//   - "id": via the real ID_READING/ID_LAST_READING FK chain, same as
//     before - independent of whatever order the table happens to be
//     sorted/filtered into.
//   - "order": purely positional - whichever row is physically the next
//     <tr> below the clicked one in the CURRENTLY RENDERED table (so it
//     respects the active sort/filter) is treated as the row the
//     clicked one's prev_date/prev_value refer to, and the row directly
//     above is treated as the row that refers to the clicked one. This
//     is a plain DOM-sibling lookup, not a data lookup, precisely
//     because "row order" means screen position, not any DB relationship.
// Once prevTr/nextTr are found, the actual cell-highlighting is
// identical for both modes.
//
// Takes the id_reading straight off `selRow` itself (data-id-reading)
// rather than the globally-selected/clicked row, so this same function
// can also drive edit cascading (rvCascadeEdit) for ANY row - not only
// whichever one the user last clicked to highlight.
function rvFindChainRows(selRow) {
  const idReading = selRow.dataset.idReading;
  if (rvReferenceMode === "order") {
    return { prevTr: selRow.nextElementSibling?.hasAttribute("data-id-reading") ? selRow.nextElementSibling : null,
             nextTr: selRow.previousElementSibling?.hasAttribute("data-id-reading") ? selRow.previousElementSibling : null };
  }
  const tbody = document.querySelector("#rv-table tbody");
  const cur = rvRowByIdReading.get(idReading);
  let prevTr = null;
  if (cur) {
    const prevKey = cur.id_last_reading !== null && cur.id_last_reading !== undefined ? String(cur.id_last_reading) : null;
    if (prevKey && rvRowByIdReading.has(prevKey)) {
      prevTr = tbody.querySelector(`tr[data-id-reading="${CSS.escape(prevKey)}"]`);
    }
  }
  const nextTr = tbody.querySelector(`tr[data-id-last-reading="${CSS.escape(idReading)}"]`);
  return { prevTr, nextTr };
}

function rvApplyChainHighlight() {
  const tbody = document.querySelector("#rv-table tbody");
  tbody.querySelectorAll("tr[data-id-reading]").forEach((tr) => {
    tr.classList.remove("rv-row-selected", "rv-row-linked");
    tr.querySelectorAll("td[data-col]").forEach((td) => td.classList.remove("rv-cell-linked-date", "rv-cell-linked-value"));
  });
  if (rvSelectedIdReading === null) return;
  const selRow = tbody.querySelector(`tr[data-id-reading="${CSS.escape(rvSelectedIdReading)}"]`);
  if (!selRow) return;
  selRow.classList.add("rv-row-selected");

  const { prevTr, nextTr } = rvFindChainRows(selRow);

  // The row this one refers FROM (its own prev_date/prev_value == that
  // row's reading_date/reading).
  if (prevTr) {
    prevTr.classList.add("rv-row-linked");
    selRow.querySelector('td[data-col="reading_prev_date"]')?.classList.add("rv-cell-linked-date");
    prevTr.querySelector('td[data-col="reading_date"]')?.classList.add("rv-cell-linked-date");
    selRow.querySelector('td[data-col="prev_value"]')?.classList.add("rv-cell-linked-value");
    prevTr.querySelector('td[data-col="reading"]')?.classList.add("rv-cell-linked-value");
  }
  // The row that refers TO this one (its reading_date/reading == this
  // row's prev_date/prev_value).
  if (nextTr) {
    nextTr.classList.add("rv-row-linked");
    nextTr.querySelector('td[data-col="reading_prev_date"]')?.classList.add("rv-cell-linked-date");
    selRow.querySelector('td[data-col="reading_date"]')?.classList.add("rv-cell-linked-date");
    nextTr.querySelector('td[data-col="prev_value"]')?.classList.add("rv-cell-linked-value");
    selRow.querySelector('td[data-col="reading"]')?.classList.add("rv-cell-linked-value");
  }
}

// Renders one <td>'s contents for a given column def + row - a plain
// escaped text node for a display-only column, or an input/select for
// an editable one (RJ, 2026-09-25). The dropdown's selected value is
// the row's RAW reading_type_code (never the translated reading_type
// description it sits next to in the column - see EDITABLE_COLUMNS'
// own comment in reading_validation.py for why).
// RJ, 2026-09-25 (follow-up round): "make the values that are updated to
// be know, maybe make it bold and change the color to mark it as
// modified" - `dirty` marks THIS specific cell as changed from its
// original snapshot value (not just "this row has some edit somewhere",
// which rv-row-dirty already covers) - see rv-edit-dirty in styles.css
// for the actual bold+color treatment.
function rvRenderCell(c, r, rowIdx, dirty) {
  const dirtyClass = dirty ? " rv-edit-dirty" : "";
  if (c.editable === "flag") {   // RJ 2026-11-18: IND_USAGE_TO_CAL 0/1
    const v = String(r[c.key] ?? "");
    const opts = ["0", "1"].concat(v && v !== "0" && v !== "1" ? [v] : []);
    return `<select class="rv-edit-select rv-edit-flag${dirtyClass}" data-col="${c.key}" data-row-idx="${rowIdx}">` +
      (v === "" ? `<option value="" selected>—</option>` : "") +
      opts.map((o) => `<option value="${escapeHtml(o)}"${o === v ? " selected" : ""}>${escapeHtml(o)}</option>`).join("") + `</select>`;
  }
  if (c.editable === "dropdown") {
    const dd = RV_CODE_DROPDOWNS[c.key];
    const currentCode = r[dd.codeKey] ?? "";
    const loaded = dd.opts();
    const options = loaded.length
      ? loaded
      : (currentCode ? [{ code: currentCode, description: r[c.key] ?? currentCode }] : []);
    const optionsHtml = options.map((o) => {
      const sel = String(o.code) === String(currentCode) ? " selected" : "";
      return `<option value="${escapeHtml(o.code)}"${sel}>${escapeHtml(o.description)}</option>`;
    }).join("");
    return `<select class="rv-edit-select${dirtyClass}" data-col="${c.key}" data-row-idx="${rowIdx}">${optionsHtml}</select>`;
  }
  if (c.editable === "text") {
    return `<input type="text" class="rv-edit-input${dirtyClass}" data-col="${c.key}" data-row-idx="${rowIdx}" value="${escapeHtml(r[c.key] ?? "")}" />`;
  }
  return escapeHtml(r[c.key] ?? "");
}

function rvRenderTable() {
  rvRenderTableHeader();
  const cols = rvColumnDefs();
  let indices = rvVisibleIndices();
  if (rvSortKey) {
    indices = [...indices].sort((a, b) => _hierCompareValues(rvRows[a][rvSortKey], rvRows[b][rvSortKey], rvSortDir));
  }
  const tbody = document.querySelector("#rv-table tbody");
  tbody.innerHTML = indices.length
    ? indices.map((i) => {
        const r = rvRows[i];
        const idReading = r.id_reading !== null && r.id_reading !== undefined ? String(r.id_reading) : "";
        const idLastReading = r.id_last_reading !== null && r.id_last_reading !== undefined ? String(r.id_last_reading) : "";
        const rowDirty = rvDirtyIds.has(idReading);
        const dirtyClass = rowDirty ? " rv-row-dirty" : "";
        const original = rowDirty ? rvOriginalByIdReading.get(idReading) : null;
        return `<tr class="${dirtyClass.trim()}" data-row-idx="${i}" data-id-reading="${escapeHtml(idReading)}" data-id-last-reading="${escapeHtml(idLastReading)}">` +
          cols.map((c) => {
            const cellDirty = c.editable && original
              ? String(rvEditableFieldValue(r, c.key)) !== String(original[c.key] ?? "")
              : false;
            return `<td data-col="${c.key}"${c.editable ? ' class="rv-cell-editable"' : ""}>${rvRenderCell(c, r, i, cellDirty)}</td>`;
          }).join("") +
          `</tr>`;
      }).join("")
    : `<tr><td colspan="${cols.length}" class="hint-text">No readings match the current filters.</td></tr>`;
  renderFilteredCount("#rv-filtered-count", indices.length, rvRows.length);
  rvApplyChainHighlight();
  rvUpdateDirtyUI();
  if (!rvRows.length) hxZeroDashboard("rv-dash");
  if (rvRows.length) {
    const vis = indices.map((i) => rvRows[i]);
    const n = vis.length;
    const status = (r) => String(r.read_status || "").toLowerCase();
    hxRenderDashboard("rv-dash", {
      gauges: [
        { label: "Billed readings", count: vis.filter((r) => status(r).includes("billed") && !status(r).includes("not billed")).length, total: n, c1: "#10b981", c2: "#22c55e" },
        { label: "Estimated", count: vis.filter((r) => String(r.ind_estimate) === "1").length, total: n, c1: "#f59e0b", c2: "#eab308" },
        { label: "Terminated not billed", count: vis.filter((r) => status(r).includes("terminated")).length, total: n, c1: "#ef4444", c2: "#f97316" },
      ],
      tiles: [
        { icon: "★", label: "Total bill-ready usage", value: hxSum(vis, "bill_ready_usage").toLocaleString(), accent: true },
        { icon: "📏", label: "Readings", value: n.toLocaleString() },
        { icon: "📅", label: "Billing periods", value: new Set(vis.map((r) => r.billing_period).filter(Boolean)).size.toLocaleString() },
        { icon: "🔢", label: "Meters", value: new Set(vis.map((r) => r.company_meter_num).filter(Boolean)).size.toLocaleString() },
        { icon: "✏️", label: "Pending edits", value: rvDirtyIds.size.toLocaleString() },
      ],
      split: { title: "Reading type", entries: hxCountBy(vis, (r) => r.reading_type) },
    });
  }
}

document.querySelector("#rv-table tbody").addEventListener("click", (ev) => {
  if (ev.target.closest(".rv-edit-input, .rv-edit-select")) return; // editing, not selecting
  const tr = ev.target.closest("tr[data-id-reading]");
  if (!tr) return;
  const idReading = tr.dataset.idReading;
  if (!idReading) return;
  rvSelectedIdReading = rvSelectedIdReading === idReading ? null : idReading;
  rvApplyChainHighlight();
});

// --- Inline editing (RJ, 2026-09-25) ----------------------------------

function rvEditableFieldValue(row, col) {
  const dd = RV_CODE_DROPDOWNS[col];
  return dd ? (row[dd.codeKey] ?? "") : (row[col] ?? "");
}

function rvMarkDirty(row) {
  const idReading = row.id_reading !== null && row.id_reading !== undefined ? String(row.id_reading) : "";
  if (!idReading) return;
  const original = rvOriginalByIdReading.get(idReading);
  if (!original) return;
  const stillDirty = [...RV_EDITABLE_COLUMNS].some((col) => String(rvEditableFieldValue(row, col)) !== String(original[col] ?? ""));
  if (stillDirty) rvDirtyIds.add(idReading);
  else rvDirtyIds.delete(idReading);
}

function rvUpdateDirtyUI() {
  const scriptCard = $("#rv-script-card");
  if (!scriptCard) return;
  scriptCard.hidden = rvRows.length === 0;
  $("#rv-dirty-count").textContent = rvDirtyIds.size
    ? `${rvDirtyIds.size} row(s) with pending edits.`
    : "No pending edits.";
  $("#rv-generate-btn").disabled = rvDirtyIds.size === 0;
}

// Cascades an edited date/value cell to the linked row (RJ, 2026-09-25:
// "Any update in the dates and reading values ... should reflect on the
// referenced value"). Single hop only - reuses rvFindChainRows (now
// keyed off the EDITED row, not necessarily the clicked/selected one),
// so it automatically follows whichever reference mode (ID chain or row
// order) is currently active, matching both of RJ's own examples.
function rvCascadeEdit(row, col, newVal) {
  if (!RV_CASCADE_COLUMNS.has(col)) return;
  const idReading = row.id_reading !== null && row.id_reading !== undefined ? String(row.id_reading) : "";
  const tbody = document.querySelector("#rv-table tbody");
  const selRow = tbody.querySelector(`tr[data-id-reading="${CSS.escape(idReading)}"]`);
  if (!selRow) return;
  const { prevTr, nextTr } = rvFindChainRows(selRow);
  const prevRow = prevTr ? rvRows[Number(prevTr.dataset.rowIdx)] : null;
  const nextRow = nextTr ? rvRows[Number(nextTr.dataset.rowIdx)] : null;

  if (col === "reading_prev_date" && prevRow) { prevRow.reading_date = newVal; rvMarkDirty(prevRow); }
  if (col === "prev_value" && prevRow) { prevRow.reading = newVal; rvRecalcUsage(prevRow); rvMarkDirty(prevRow); }
  if (col === "reading_date" && nextRow) { nextRow.reading_prev_date = newVal; rvMarkDirty(nextRow); }
  if (col === "reading" && nextRow) { nextRow.prev_value = newVal; rvRecalcUsage(nextRow); rvMarkDirty(nextRow); }
}

document.querySelector("#rv-table tbody").addEventListener("change", (ev) => {
  const el = ev.target;
  const isInput = el.classList.contains("rv-edit-input");
  const isSelect = el.classList.contains("rv-edit-select");
  if (!isInput && !isSelect) return;
  const rowIdx = Number(el.dataset.rowIdx);
  const col = el.dataset.col;
  const row = rvRows[rowIdx];
  if (!row) return;

  const dd = RV_CODE_DROPDOWNS[col];
  if (dd) {
    const opt = dd.opts().find((o) => String(o.code) === String(el.value));
    row[dd.codeKey] = el.value;
    row[col] = opt ? opt.description : el.value;
  } else {
    row[col] = el.value;
  }
  if (col === "reading" || col === "prev_value") rvRecalcUsage(row);
  rvMarkDirty(row);
  rvCascadeEdit(row, col, el.value);
  rvRenderTable();
});

async function rvLoadReadingTypeOptionsOnce() {
  if (rvReadingTypeOptionsLoaded) return;
  try {
    const data = await api("/api/reading-validation/reading-types");
    rvReadingTypeOptions = data.reading_types || [];
    rvReadingTypeOptionsLoaded = true;
  } catch (err) {
    showToast("Couldn't load Reading Type options: " + err.message, true);
  }
  try {   // RJ 2026-11-18: Read Status dropdown
    const st = await api("/api/reading-validation/read-statuses");
    rvReadStatusOptions = (st.read_statuses || []).map((o) => ({ code: o.code, description: `${o.description} (${o.code.slice(0, 4)})` }));
  } catch (err) {
    showToast("Couldn't load Read Status options: " + err.message, true);
  }
}

// Snapshots the current (just-loaded) value of every editable column per
// row, keyed by id_reading - the ORIGINAL values rvMarkDirty compares
// against and, ultimately, what the generated script's WHERE clause
// guards on (RJ: "in the where clause, we need to put the original
// values").
function rvSnapshotOriginals() {
  rvOriginalByIdReading = new Map();
  rvDirtyIds = new Set();
  for (const row of rvRows) {
    const idReading = row.id_reading !== null && row.id_reading !== undefined ? String(row.id_reading) : "";
    if (!idReading) continue;
    const snapshot = {};
    for (const col of RV_EDITABLE_COLUMNS) snapshot[col] = rvEditableFieldValue(row, col);
    rvOriginalByIdReading.set(idReading, snapshot);
  }
}

function rvResetEdits() {
  for (const row of rvRows) {
    const idReading = row.id_reading !== null && row.id_reading !== undefined ? String(row.id_reading) : "";
    const original = rvOriginalByIdReading.get(idReading);
    if (!original) continue;
    for (const col of RV_EDITABLE_COLUMNS) {
      const dd = RV_CODE_DROPDOWNS[col];
      if (dd) {
        row[dd.codeKey] = original[col];
        const opt = dd.opts().find((o) => String(o.code) === String(original[col]));
        row[col] = opt ? opt.description : row[col];
      } else {
        row[col] = original[col];
      }
    }
  }
  rvDirtyIds = new Set();
  rvRenderTable();
}
$("#rv-reset-edits-btn").addEventListener("click", rvResetEdits);

$("#rv-generate-btn").addEventListener("click", async () => {
  if (!rvDirtyIds.size) return;
  const program = $("#rv-program").value.trim();
  if (!program) { showToast("Enter the Jira/Program # this change is for.", true); return; }
  const auditUser = $("#rv-audit-user").value.trim();
  const rowsPayload = [];
  for (const idReading of rvDirtyIds) {
    const row = rvRows.find((r) => String(r.id_reading) === idReading);
    const original = rvOriginalByIdReading.get(idReading);
    if (!row || !original) continue;
    const edits = [];
    for (const col of RV_EDITABLE_COLUMNS) {
      const oldVal = original[col] ?? "";
      const newVal = rvEditableFieldValue(row, col);
      if (String(oldVal) !== String(newVal)) edits.push({ column: col, old_value: String(oldVal), new_value: String(newVal) });
    }
    if (edits.length) rowsPayload.push({ id_reading: idReading, edits });
  }
  if (!rowsPayload.length) { showToast("No changes to generate a script for.", true); return; }

  const btn = $("#rv-generate-btn");
  btn.disabled = true;
  try {
    const result = await api("/api/reading-validation/generate-script", {
      method: "POST",
      // RJ 2026-11-17: "also add option for clean script" (no comment lines)
      body: { rows: rowsPayload, program, audit_user: auditUser, kind: "update", clean: !!$("#rv-clean")?.checked },
    });
    $("#rv-script-output").textContent = result.sql_text;
    let msg = `Update script generated: ${result.statement_count} statement(s).`;
    if (result.warning_count) msg += `  ${result.warning_count} warning(s) - see comments at the top of the script.`;
    if (result.sent_to_bill_statements) msg += `  Incl. ${result.sent_to_bill_statements} Sent-to-bill statement(s) (reading items to bill / XML consumption).`;
    if (result.notes && result.notes.length) msg += `  Note: ${result.notes.join(" | ")}`;
    // RJ 2026-11-17: UAU - Billed readings are left out - shown as a warning (red toast)
    if (result.warning) msg = `⚠ ${result.warning}  ${msg}`;
    showToast(msg, !!result.warning);
  } catch (err) {
    showToast(err.message, true);
  } finally {
    btn.disabled = rvDirtyIds.size === 0;
  }
});

$("#rv-script-copy-btn").addEventListener("click", async () => {
  const text = $("#rv-script-output").textContent;
  try {
    await navigator.clipboard.writeText(text);
    showToast("Update script copied to clipboard.");
  } catch (_) {
    showToast("Couldn't copy - select and copy manually.", true);
  }
});

$("#rv-script-download-btn").addEventListener("click", () => {
  const text = $("#rv-script-output").textContent;
  const blob = new Blob([text], { type: "text/plain" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "reading_validation_update.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

document.querySelectorAll('input[name="rv-detail-level"]').forEach((radio) => {
  radio.addEventListener("change", (ev) => {
    if (!ev.target.checked) return;
    rvDetailLevel = ev.target.value;
    rvRenderTable();
  });
});

document.querySelectorAll('input[name="rv-reference-mode"]').forEach((radio) => {
  radio.addEventListener("change", (ev) => {
    if (!ev.target.checked) return;
    rvReferenceMode = ev.target.value;
    rvApplyChainHighlight();
  });
});

// Populates a <select> filter with the distinct values found in rvRows
// for one column, preserving the current selection when it's still a
// valid option - same convention as ibpDetect's own offered-service
// filter dropdown.
function rvPopulateFilter(selectId, column) {
  const sel = $(selectId);
  const current = sel.value;
  const values = [...new Set(rvRows.map((r) => r[column]).filter((v) => v !== null && v !== undefined && v !== ""))]
    .sort((a, b) => String(a).localeCompare(String(b)));
  sel.innerHTML = `<option value="">All</option>` +
    values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
  if (values.includes(current)) sel.value = current;
}

function rvPopulateAllFilters() {
  rvPopulateFilter("#rv-filter-billing-period", "billing_period");
  rvPopulateFilter("#rv-filter-reading-type", "reading_type");
  rvPopulateFilter("#rv-filter-read-status", "read_status");
  rvPopulateFilter("#rv-filter-usage-type", "usage_name");
}

["#rv-filter-billing-period", "#rv-filter-reading-type", "#rv-filter-read-status", "#rv-filter-usage-type"].forEach((id) => {
  $(id).addEventListener("change", rvRenderTable);
});
$("#rv-filter-date-from").addEventListener("change", rvRenderTable);
$("#rv-filter-date-to").addEventListener("change", rvRenderTable);
$("#rv-search-box").addEventListener("input", rvRenderTable);
$("#rv-filter-clear-btn").addEventListener("click", () => {
  $("#rv-filter-billing-period").value = "";
  $("#rv-filter-reading-type").value = "";
  $("#rv-filter-read-status").value = "";
  $("#rv-filter-usage-type").value = "";
  $("#rv-filter-date-from").value = "";
  $("#rv-filter-date-to").value = "";
  $("#rv-search-box").value = "";
  rvRenderTable();
});

// Common "new result set just arrived" bookkeeping - rebuilds the
// id_reading lookup map the chain-highlight feature needs and clears
// any highlight/sort left over from the previous supply, since row
// indices and id_reading values from a different supply are meaningless
// once you've switched supplies.
function rvSetRows(rows) {
  rvRows = rows || [];
  for (const row of rvRows) {
    row.reading_prev_date = rvStripMidnightTime(row.reading_prev_date);
    row.reading_date = rvStripMidnightTime(row.reading_date);
  }
  rvRowByIdReading = new Map(
    rvRows
      .filter((r) => r.id_reading !== null && r.id_reading !== undefined)
      .map((r) => [String(r.id_reading), r])
  );
  rvSelectedIdReading = null;
  rvSortKey = null;
  rvSortDir = 1;
  rvSnapshotOriginals();
}

async function rvLoadSupply(idSectorSupply, nissLabel) {
  $("#rv-search-status").textContent = "Loading readings…";
  await rvLoadReadingTypeOptionsOnce();
  try {
    const data = await api("/api/reading-validation/detect", {
      method: "POST",
      body: { id_sector_supply: String(idSectorSupply) },
    });
    rvActiveSupply = String(idSectorSupply);
    rvSetRows(data.rows);
    rvPopulateAllFilters();
    $("#rv-results-card").hidden = false;
    $("#rv-results-niss").textContent = nissLabel ? `— ${nissLabel} (sector supply ${idSectorSupply})` : `— sector supply ${idSectorSupply}`;
    $("#rv-search-status").textContent = `${rvRows.length} reading(s) found.`;
    rvRenderTable();
  } catch (err) {
    $("#rv-search-status").textContent = "";
    showToast(err.message, true);
  }
}

function rvRenderSupplyTabs() {
  const nav = $("#rv-supply-tabs");
  if (rvSupplies.length < 1) { nav.hidden = true; nav.innerHTML = ""; return; }
  nav.hidden = false;
  nav.innerHTML = rvSupplies.map((s) => {
    const label = `${s.niss || s.id_sector_supply}${s.offered_service_desc ? " — " + s.offered_service_desc : ""}`;
    const active = String(s.id_sector_supply) === rvActiveSupply ? "is-active" : "";
    return `<button type="button" class="da-subnav-btn ${active}" data-rv-supply="${escapeHtml(String(s.id_sector_supply))}">${escapeHtml(label)}</button>`;
  }).join("");
  nav.querySelectorAll("[data-rv-supply]").forEach((btn) => {
    btn.addEventListener("click", () => {
      nav.querySelectorAll(".da-subnav-btn").forEach((b) => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      const supply = rvSupplies.find((s) => String(s.id_sector_supply) === btn.dataset.rvSupply);
      rvLoadSupply(btn.dataset.rvSupply, supply?.niss);
    });
  });
}

$("#rv-supply-search-btn").addEventListener("click", async () => {
  const raw = $("#rv-supply-input").value.trim();
  if (!raw) { showToast("Enter a sector supply id or NISS.", true); return; }
  rvSupplies = [];
  rvRenderSupplyTabs();
  const body = /^\d+$/.test(raw) ? { id_sector_supply: raw } : { niss: raw };
  const btn = $("#rv-supply-search-btn");
  btn.disabled = true;
  await rvLoadReadingTypeOptionsOnce();
  try {
    const data = await api("/api/reading-validation/detect", { method: "POST", body });
    rvActiveSupply = String(data.id_sector_supply);
    rvSetRows(data.rows);
    rvPopulateAllFilters();
    $("#rv-results-card").hidden = false;
    $("#rv-results-niss").textContent = `— sector supply ${data.id_sector_supply}`;
    $("#rv-search-status").textContent = `${rvRows.length} reading(s) found.`;
    rvRenderTable();
  } catch (err) {
    $("#rv-search-status").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("#rv-account-search-btn").addEventListener("click", async () => {
  const account = $("#rv-account-input").value.trim();
  if (!account) { showToast("Enter an account number.", true); return; }
  const btn = $("#rv-account-search-btn");
  btn.disabled = true;
  $("#rv-search-status").textContent = "Searching…";
  try {
    const data = await api("/api/reading-validation/search-account", { method: "POST", body: { account_number: account } });
    rvSupplies = data.supplies || [];
    if (!rvSupplies.length) {
      $("#rv-search-status").textContent = `No sector supply found for account ${account}.`;
      rvRenderSupplyTabs();
      return;
    }
    rvActiveSupply = String(rvSupplies[0].id_sector_supply);
    rvRenderSupplyTabs();
    $("#rv-search-status").textContent = `${rvSupplies.length} supply(ies) found for account ${account}.`;
    await rvLoadSupply(rvSupplies[0].id_sector_supply, rvSupplies[0].niss);
  } catch (err) {
    $("#rv-search-status").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});

$("#rv-export-csv-btn").addEventListener("click", () => {
  const indices = rvVisibleIndices();
  if (!indices.length) return;
  const csvKeys = rvColumnDefs().map((c) => c.key);
  const lines = [csvKeys.join(",")];
  indices.forEach((i) => {
    const r = rvRows[i];
    lines.push(csvKeys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(","));
  });
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = "reading_validation.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Bulk Checker ----------------
// Ported from the standalone EWA Bulk Checker project (2026-09-12, RJ's
// request - see app/core/bulk_checker.py's module docstring for the full
// provenance note). Finds bulk accounts with no generated file yet for a
// billing cycle and drills into one account's bills. This first round
// covers search/filter/drill-down/notes/export - saved searches, Trend
// history, and multi-account bulk export already have working backend
// routes (see web/server.py) but no frontend UI yet; a follow-up round
// can wire those in once this core is live-verified.
const bcState = {
  columns: [], rows: [],          // raw values from the last search (rows[i][j] aligns with columns[j])
  statusFilter: "nofile_majority",   // RJ 2026-10-07 default view
  search: "",
  amountMin: "", amountMax: "",   // pending_amount range filter, applied client-side (RJ, 2026-09-13)
  billingPeriod: "",
  notes: {},                      // account_number -> {status, note, updated_by, updated_at_utc}
  reviewed: {},                   // RJ 2026-12-08 bulk -> {by, at} for the searched billing period
  noteModalAccount: null,

  detailColumns: [], detailRows: [],
  detailAccount: null,
  detailFilter: "all",
  detailSearch: "",

  billingPeriodsLoaded: false,
};

// Column-name-keyed sort state for the Results and Bills-detail tables
// (RJ, 2026-09-13: "sortable table" from the feature roadmap). Reuses
// _hierCompareValues (generic, not actually hierarchy-specific) since
// both tables store rows as plain arrays aligned to a columns array,
// same shape that comparator already expects.
let bcSortKey = null, bcSortDir = 1;
let bcDetailSortKey = null, bcDetailSortDir = 1;

// Same idea as hierWireSortableHeaders, but Bulk Checker's <thead> is
// rebuilt from scratch (dynamic SQL columns) on every render, so the
// click listeners AND the current sort arrow both need to be reapplied
// each time rather than wired once at page load.
function bcWireSortableHeaders(tableSelector, getKey, setKey, getDir, setDir, rerender) {
  document.querySelectorAll(`${tableSelector} thead th[data-sort]`).forEach((th) => {
    if (th.dataset.sort === getKey()) {
      th.insertAdjacentHTML("beforeend", `<span class="stats-table-sort-arrow">${getDir() === 1 ? "▲" : "▼"}</span>`);
    }
    th.addEventListener("click", () => {
      const key = th.dataset.sort;
      setDir(getKey() === key ? -getDir() : 1);
      setKey(key);
      rerender();
    });
  });
}

const BC_NOTE_STATUS_LABELS = { open: "Open", being_handled: "Being handled", resolved: "Resolved" };
function bcNoteIcon(status) {
  if (status === "being_handled") return "🛠";
  if (status === "resolved") return "✅";
  return "📝";
}

// Case-insensitive column lookup - same reasoning as the app's existing
// _da_col helper (app/ui/main_window.py, web/server.py): SQL Server
// column names come back however the driver/query defines them.
function bcColIdx(columns, name) {
  return columns.findIndex((c) => c.toLowerCase() === name.toLowerCase());
}
function bcCell(columns, row, name) {
  const idx = bcColIdx(columns, name);
  return idx === -1 ? "" : row[idx];
}

const BC_LABEL_OVERRIDES = {
  ACCOUNT_NUMBER: "Bulk Account", NEXT_GROUP_DATE: "Next Group Date", IND_GROUP_BILLS: "Group Bills",
  send_date: "Lot Send Date", total_reg: "Total Reg", total_amount: "Total Amount",
  pending_amount: "Pending Amount", process_date: "Process Date", file_number: "File Number",
  num_account: "# Accounts in Lot", is_pending: "Status", BULK_ACCOUNT: "Bulk Account",
  SUB_ACCOUNT: "Sub Account", FILE_NUMBER: "File Number", send_date_RV: "Lot Send Date",
  process_date_RV: "Lot Process Date", niss: "NISS", id_bill: "ID Bill", num_services: "# Services",
};
function bcPrettifyLabel(name) {
  if (BC_LABEL_OVERRIDES[name]) return BC_LABEL_OVERRIDES[name];
  return name.replace(/_/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(" ").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

const BC_ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T/;
function bcFormatCell(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "string" && BC_ISO_DATETIME_RE.test(value)) return value.slice(0, 10);
  return String(value);
}

// Columns hidden from the main results grid - shown instead as the row's
// highlight color (is_pending -> red "not billed" row) or a small badge
// (has_missing_bill / has_bill_in_invoicing), same idea as EWA's own
// PENDING_HIDDEN_COLUMNS.
const BC_RESULTS_HIDDEN_COLUMNS = new Set(["ID_PAYMENT_FORM_BUNCHER", "has_missing_bill", "has_bill_in_invoicing", "is_pending"]);

// Billing cycles always start on the 1st (confirmed live: every
// GCCOM_BILLING_PERIOD row's INITIAL_DATE/END_DATE spans exactly one
// calendar month) - so the date pickers only need a month, not a full
// date. bcMonthToDate turns the <input type="month"> value ("YYYY-MM")
// into the actual "YYYY-MM-01" ISO date the backend expects; the reverse
// (bcDateToMonth) is used when auto-filling from the billing-period
// picker below.
function bcMonthToDate(monthStr) {
  return monthStr ? `${monthStr}-01` : "";
}
function bcDateToMonth(dateStr) {
  // RJ 2026-10-06: saved searches can come back as "2026-09-01 00:00:00",
  // "2026-09-01T..." or a locale date - normalise to "YYYY-MM" so the
  // month inputs never end up silently blank.
  if (!dateStr) return "";
  const s = String(dateStr).trim();
  if (/^\d{4}-\d{2}/.test(s)) return s.slice(0, 7);
  const d = new Date(s);
  return isNaN(d) ? "" : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}
// One calendar month after the given "YYYY-MM" string.
function bcNextMonth(monthStr) {
  const [y, m] = monthStr.split("-").map(Number);
  const d = new Date(y, m, 1); // m is already 1-indexed-next since Date's month arg is 0-indexed
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function bcDefaultDates() {
  if (!$("#bc-date-from").value && !$("#bc-date-to").value) {
    const now = new Date();
    const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
    $("#bc-date-from").value = thisMonth;
    $("#bc-date-to").value = bcNextMonth(thisMonth);
  }
}

// RJ 2026-10-07: "try to cache the data so that it loads in the background".
// Picks the billing period whose INITIAL_DATE is in the From month, then runs
// the search quietly (no global loading pill). The server caches the result,
// so opening the page / clicking KPIs afterwards is instant.
let bcPrefetchStarted = false;
async function bcBackgroundPrefetch() {
  if (bcPrefetchStarted || bcState.columns.length) return;
  if (state.allowedMenus && !state.allowedMenus.includes("bulkchecker")) return;
  bcPrefetchStarted = true;
  bcDefaultDates();
  await bcEnsureBillingPeriods();
  if (!$("#bc-billing-period").value.trim()) {
    const month = $("#bc-date-from").value;
    const hit = Object.entries(bcPeriodsById).find(([, p]) => bcDateToMonth(p.initialDate) === month);
    if (!hit) { bcPrefetchStarted = false; return; }
    $("#bc-billing-period").value = hit[0];
  }
  await bcRunSearch({ background: true });
}

let _bcPeriodsPromise = null;
function bcEnsureBillingPeriods() {
  if (!_bcPeriodsPromise) {
    bcState.billingPeriodsLoaded = true;
    _bcPeriodsPromise = bcLoadBillingPeriods();
  }
  return _bcPeriodsPromise;
}

function bcOnPageShown() {
  bcEnsureBillingPeriods();
  bcDefaultDates();
  bcBackgroundPrefetch();
}

// account_number -> billing period info ({initialDate}), keyed for the
// auto-fill-dates-on-click behavior below.
const bcPeriodsById = {};

async function bcLoadBillingPeriods() {
  try {
    const data = await api("/api/bulk-checker/billing-periods");
    if (!data.available || !data.rows.length) return;
    const idIdx = bcColIdx(data.columns, "ID_BILLING_PERIOD");
    // Prefer DESCRIPTION; PERIOD_NAME is the same live human label
    // (e.g. "9-September 2026") as a fallback if DESCRIPTION is blank.
    const descIdx = bcColIdx(data.columns, "DESCRIPTION");
    const nameIdx = bcColIdx(data.columns, "PERIOD_NAME");
    const initialDateIdx = bcColIdx(data.columns, "INITIAL_DATE");
    if (idIdx === -1) return;
    const menu = $("#bc-period-menu");
    menu.innerHTML = "";
    data.rows.forEach((row) => {
      const id = String(row[idIdx]);
      const description = (descIdx !== -1 && row[descIdx]) || (nameIdx !== -1 && row[nameIdx]) || "";
      if (initialDateIdx !== -1 && row[initialDateIdx]) {
        bcPeriodsById[id] = { initialDate: String(row[initialDateIdx]) };
      }
      const item = document.createElement("div");
      item.className = "dropdown-item";
      item.textContent = description ? `${id} — ${description}` : id;
      item.addEventListener("click", () => {
        $("#bc-billing-period").value = id;
        const info = bcPeriodsById[id];
        if (info) {
          const fromMonth = bcDateToMonth(info.initialDate);
          $("#bc-date-from").value = fromMonth;
          $("#bc-date-to").value = bcNextMonth(fromMonth);
        }
        menu.hidden = true;
      });
      menu.appendChild(item);
    });
    $("#bc-period-btn").hidden = false;
  } catch (_) {
    // Best-effort convenience only - typing the ID by hand always works.
  }
}

$("#bc-period-btn").addEventListener("click", () => {
  $("#bc-period-menu").hidden = !$("#bc-period-menu").hidden;
});
document.addEventListener("click", (e) => {
  if (!$("#bc-period-dropdown").contains(e.target)) $("#bc-period-menu").hidden = true;
});

// ---------------- Search ----------------
$("#bc-search-btn").addEventListener("click", () => bcRunSearch());
$("#bc-status-filter").addEventListener("change", () => {
  bcState.statusFilter = $("#bc-status-filter").value;
  if (bcState.columns.length) bcRunSearch();
});
$("#bc-search-box").addEventListener("input", () => {
  bcState.search = $("#bc-search-box").value;
  bcRenderResultsTable();
});
$("#bc-amount-min").addEventListener("input", () => {
  bcState.amountMin = $("#bc-amount-min").value;
  bcRenderResultsTable();
});
$("#bc-amount-max").addEventListener("input", () => {
  bcState.amountMax = $("#bc-amount-max").value;
  bcRenderResultsTable();
});

async function bcRunSearch(opts = {}) {
  // RJ 2026-10-06: a KPI click (or Refresh) after a saved search re-uses the
  // last successful search's cycle if the fields are empty/invalid now.
  const last = bcState.lastSearch;
  if (last) {
    if (!$("#bc-date-from").value) $("#bc-date-from").value = bcDateToMonth(last.date_from);
    if (!$("#bc-date-to").value) $("#bc-date-to").value = bcDateToMonth(last.date_to);
    if (!$("#bc-billing-period").value.trim()) $("#bc-billing-period").value = last.billing_period;
  }
  const date_from = bcMonthToDate($("#bc-date-from").value) || (last && last.date_from) || "";
  const date_to = bcMonthToDate($("#bc-date-to").value) || (last && last.date_to) || "";
  const billing_period = $("#bc-billing-period").value.trim() || (last && last.billing_period) || "";
  if (!date_from || !date_to || !billing_period) {
    showToast("Fill in both dates and the billing period.", true);
    return;
  }
  const btn = $("#bc-search-btn");
  btn.disabled = true;
  // RJ 2026-10-07: first load per cycle can take up to 5 min; it runs in the
  // background (other menus stay usable) and every filter/KPI click after
  // that is served from the server cache.
  $("#bc-search-status").innerHTML = `<span class="bc-bg-spinner"></span> ${opts.background ? "Loading in the background" : "Loading"} — first load of a cycle can take up to 5 min; you can keep working on other menus.`;
  try {
    const result = await api("/api/bulk-checker/search", {
      method: "POST",
      body: { date_from, date_to, billing_period, status_filter: bcState.statusFilter, refresh: !!opts.refresh },
      quiet: !!opts.background,
    });
    bcState.columns = result.columns;
    bcState.rows = result.display_rows;
    bcState.billingPeriod = billing_period;
    bcState.lastSearch = { date_from, date_to, billing_period };
    $("#bc-search-status").textContent =
      `${result.row_count} of ${result.total_row_count ?? result.row_count} row(s) shown — ` +
      (result.from_cache ? `cached data from ${result.cached_at} (Refresh ↻ to reload from the DB).`
                         : `loaded from the DB in ${(result.elapsed_ms / 1000).toFixed(1)} s, now cached.`);
    $("#bc-results-card").hidden = false;
    bcRenderKpiRow(result);
    await bcLoadNotesForPeriod(billing_period);
    await bcLoadTags(billing_period);   // RJ 2026-12-08 temp-termination tags + reviewed (internal db)
    bcRenderResultsTable();
    if (result.total_row_count != null || bcState.statusFilter === "all") {
      bcLoadTrendContext(billing_period);
    } else {
      $("#bc-trend-hint").hidden = true;
    }
  } catch (err) {
    $("#bc-search-status").textContent = "Search failed.";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

// ---------------- Trend context (RJ, 2026-09-13: "context and trends,
// not just totals") ----------------
// /api/bulk-checker/trend returns one row per billing period ever fully
// ("all"-filter) searched (bulk_checker_db._SEARCH_HISTORY_TABLE keys on
// billing_period, so it's always that period's LATEST full search, not a
// log of every search run). There's no due-date/aging concept anywhere
// in the analyst-supplied queries this page is built on, so rather than
// invent one, "trend" here means: compare this billing period's numbers
// to the nearest lower billing period that's ever been fully searched -
// labeled by period, not by calendar assumption, since periods aren't
// guaranteed to have been searched back-to-back.
async function bcLoadTrendContext(currentBillingPeriod) {
  try {
    const data = await api("/api/bulk-checker/trend");
    const entries = data.entries || [];
    const idx = entries.findIndex((e) => String(e.billing_period) === String(currentBillingPeriod));
    if (idx <= 0) { $("#bc-trend-hint").hidden = true; return; }
    bcRenderTrendContext(entries[idx], entries[idx - 1]);
  } catch (_) {
    $("#bc-trend-hint").hidden = true;
  }
}

function bcTrendDelta(curr, prev) {
  const diff = curr - prev;
  if (prev === 0) return diff === 0 ? "" : " (new)";
  const pctVal = (diff / Math.abs(prev)) * 100;
  const arrow = diff > 0 ? "▲" : diff < 0 ? "▼" : "→";
  return ` ${arrow}${Math.abs(pctVal).toFixed(1)}%`;
}

function bcRenderTrendContext(current, previous) {
  const money = (v) => Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 });
  $("#bc-trend-hint").hidden = false;
  $("#bc-trend-hint").textContent =
    `📈 vs billing period ${previous.billing_period} (last searched ${bcFormatCell(previous.searched_at_utc)}): ` +
    `Total ${previous.total} → ${current.total}${bcTrendDelta(current.total, previous.total)}, ` +
    `Outstanding ${money(previous.outstanding_amount)} → ${money(current.outstanding_amount)}${bcTrendDelta(current.outstanding_amount, previous.outstanding_amount)}`;
}

// ---------------- Analyze One Account (RJ, 2026-09-13) - a standalone
// lookup straight into the Bills drill-down for one account, without
// needing to run the bulk search above first. Reuses the same cycle
// dates + billing period fields since build_bill_detail_sql still needs
// them to scope the query. ----------------
function bcRunSingleAccountLookup() {
  const accountNumber = $("#bc-single-account").value.trim();
  const billing_period = $("#bc-billing-period").value.trim();
  if (!accountNumber) {
    showToast("Enter an account number.", true);
    return;
  }
  if (!$("#bc-date-from").value || !$("#bc-date-to").value || !billing_period) {
    showToast("Fill in the cycle dates and billing period above first.", true);
    return;
  }
  bcState.billingPeriod = billing_period;
  bcOpenDetail(accountNumber);
}
$("#bc-single-account-btn").addEventListener("click", bcRunSingleAccountLookup);
$("#bc-single-account").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); bcRunSingleAccountLookup(); }   // preventDefault: the global Enter handler skips it
});

// ---------------- Saved Searches (backend already existed from round 1;
// wired to the UI now - RJ, 2026-09-13) ----------------
async function bcLoadSavedSearches() {
  try {
    const data = await api("/api/bulk-checker/saved-searches");
    const menu = $("#bc-saved-menu");
    menu.innerHTML = "";
    if (!data.searches.length) {
      menu.innerHTML = `<div class="dropdown-item hint-text">No saved searches yet.</div>`;
    }
    data.searches.forEach((s) => {
      const item = document.createElement("div");
      item.className = "dropdown-item";
      item.style.display = "flex";
      item.style.justifyContent = "space-between";
      item.style.alignItems = "center";
      item.style.gap = "8px";
      const label = document.createElement("span");
      label.textContent = `${s.name} — period ${s.billing_period}`;
      label.style.cursor = "pointer";
      label.title = `${s.date_from} to ${s.date_to}`;
      label.addEventListener("click", () => {
        $("#bc-date-from").value = bcDateToMonth(s.date_from);
        $("#bc-date-to").value = bcDateToMonth(s.date_to);
        $("#bc-billing-period").value = s.billing_period;
        $("#bc-saved-menu").hidden = true;
        bcRunSearch();
      });
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-pill-sm";
      delBtn.textContent = "✕";
      delBtn.title = "Delete this saved search";
      delBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        try {
          await api(`/api/bulk-checker/saved-searches/${s.id}`, { method: "DELETE" });
          bcLoadSavedSearches();
        } catch (err) {
          showToast(err.message || "Could not delete saved search.", true);
        }
      });
      item.appendChild(label);
      item.appendChild(delBtn);
      menu.appendChild(item);
    });
  } catch (_) {
    // Best-effort - the search/detail flows work fine without this.
  }
}

$("#bc-saved-btn").addEventListener("click", () => {
  const menu = $("#bc-saved-menu");
  if (menu.hidden) bcLoadSavedSearches();
  menu.hidden = !menu.hidden;
});
document.addEventListener("click", (e) => {
  if (!$("#bc-saved-dropdown").contains(e.target)) $("#bc-saved-menu").hidden = true;
});

$("#bc-save-search-btn").addEventListener("click", async () => {
  const date_from = bcMonthToDate($("#bc-date-from").value);
  const date_to = bcMonthToDate($("#bc-date-to").value);
  const billing_period = $("#bc-billing-period").value.trim();
  if (!date_from || !date_to || !billing_period) {
    showToast("Fill in both dates and the billing period first.", true);
    return;
  }
  const name = prompt("Name this search (e.g. \"This month's outstanding\"):");
  if (!name || !name.trim()) return;
  try {
    await api("/api/bulk-checker/saved-searches", {
      method: "POST",
      body: { name: name.trim(), date_from, date_to, billing_period },
    });
    showToast("Search saved.");
  } catch (err) {
    showToast(err.message || "Could not save search.", true);
  }
});

// Cards whose value maps directly onto a STATUS_FILTERS value can act as
// a filter toggle (RJ, 2026-09-13: "make every component actionable") -
// clicking one sets that status filter and reruns the search; clicking
// the already-active one clears back to "all". "Total" and "Outstanding"
// have no matching single-status filter, so they stay plain.
function bcRenderKpiRow(result) {
  const n = (v) => (v == null ? "—" : Number(v).toLocaleString());
  const cards = [
    ["rows", "📄", "Bulk accounts (all)", n(result.total_row_count ?? result.row_count), "all"],
    // RJ 2026-10-07: default view - most sub-accounts still have no file.
    ["nofilemaj", "🗂️", "No file for most accounts", n(result.nofile_majority_count), "nofile_majority"],
    // RJ 2026-10-05: totals across the bulks - sub-accounts, services,
    // services with no bill this period, and bulks that are complete
    // (every service billed) but still have no file.
    ["accounts", "👥", "Total accounts", n(result.total_accounts), null],
    ["services", "🔌", "Total services", n(result.total_services), null],
    ["missingsvc", "❗", "Services missing a bill", n(result.missing_services), "missing_bill"],
    ["completenofile", "📦", "All billed, no file yet", n((result.filter_counts || {}).complete_no_file ?? result.complete_no_file_count), "complete_no_file"],
    ["pending", "🕓", "Pending (no file)", n((result.filter_counts || {}).pending ?? result.pending_count), "pending"],
    ["missing", "⚠️", "Bulks with missing bill", n((result.filter_counts || {}).missing_bill ?? result.missing_bill_count), "missing_bill"],
    ["invoicing", "🧾", "In invoicing", n((result.filter_counts || {}).in_invoicing ?? result.in_invoicing_count), "in_invoicing"],
    ["outstanding", "💰", "Outstanding", result.outstanding_amount.toLocaleString(undefined, { maximumFractionDigits: 2 }), null],
  ];
  hxGaugesAbove("#bc-kpi-row", [
    { label: "Pending (no file)", count: result.pending_count, total: result.row_count, c1: "#f59e0b", c2: "#f97316" },
    { label: "Missing bill", count: result.missing_bill_count, total: result.row_count, c1: "#ef4444", c2: "#ec4899" },
    { label: "In invoicing", count: result.in_invoicing_count, total: result.row_count, c1: "#6366f1", c2: "#06b6d4" },
  ]);
  $("#bc-kpi-row").innerHTML = cards.map(([kpi, icon, label, value, filterValue]) => {
    const clickable = filterValue !== null;
    const active = clickable && bcState.statusFilter === filterValue;
    return `<div class="kpi-card${clickable ? " kpi-card-clickable" : ""}${active ? " is-active" : ""}" data-kpi="${kpi}"` +
      `${clickable ? ` data-bc-status-filter="${filterValue}" title="Click to filter to this status - click again to clear"` : ""}>` +
      `<div class="kpi-value">${escapeHtml(String(value))}</div>` +
      `<div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${label}</div></div>`;
  }).join("");
}

$("#bc-kpi-row").addEventListener("click", (ev) => {
  const card = ev.target.closest("[data-bc-status-filter]");
  if (!card) return;
  const filterValue = card.dataset.bcStatusFilter;
  bcState.statusFilter = bcState.statusFilter === filterValue ? "all" : filterValue;
  $("#bc-status-filter").value = bcState.statusFilter;
  bcRunSearch();   // served from the server cache - instant after the first load
});

// Same predicates as bulk_checker.row_matches_status (server), most
// specific first: missing bill (red) > all billed, no file (green) >
// no file for most accounts (teal) > pending (amber).
function bcTruthy(v) { return v === true || v === "1" || v === "Yes" || v === "true" || v === "True" || Number(v) > 0; }
function bcRowKpi(row) {
  const c = bcState.columns;
  const g = (name) => bcCell(c, row, name);
  const noFile = g("file_number") === "" || g("file_number") == null;
  if (bcTruthy(g("has_missing_bill"))) return "missing";
  if (noFile && Number(g("total_services")) > 0) return "completenofile";
  if (Number(g("accounts_with_file") || 0) * 2 < Number(g("total_accounts") || 0)) return "nofilemaj";
  if (noFile) return "pending";
  return null;
}

// RJ 2026-12-08: "move the file number next to group bills, then next to it will be the total services missing services
// total accounts and so on, then move the rest" - display order; columns not listed keep their SQL order at the end.
const BC_RESULTS_ORDER = ["NEXT_GROUP_DATE", "ACCOUNT_NUMBER", "IND_GROUP_BILLS", "file_number", "total_services", "missing_services",
  "total_accounts", "accounts_with_file", "send_date", "total_reg", "total_amount", "pending_amount", "process_date", "num_account"]
  .map((c) => c.toLowerCase());
function bcVisibleColumnIdx() {
  const rank = (c) => { const k = BC_RESULTS_ORDER.indexOf(String(c).toLowerCase()); return k === -1 ? 999 : k; };
  return bcState.columns.map((c, i) => i).filter((i) => !BC_RESULTS_HIDDEN_COLUMNS.has(bcState.columns[i]))
    .sort((a, b) => rank(bcState.columns[a]) - rank(bcState.columns[b]) || a - b);
}

function bcVisibleResultRows(ignoreFilters = false) {
  let rows = bcState.rows;
  if (!ignoreFilters) {
    const search = bcState.search.trim().toLowerCase();
    const visibleIdx = bcVisibleColumnIdx();
    if (search) rows = rows.filter((row) => visibleIdx.some((i) => String(row[i]).toLowerCase().includes(search)));

    // Amount-range filter (RJ, 2026-09-13) - client-side over the already-
    // loaded result set, same pattern as every other Results filter here.
    const amountIdx = bcColIdx(bcState.columns, "pending_amount");
    if (amountIdx !== -1) {
      const min = parseFloat(bcState.amountMin);
      const max = parseFloat(bcState.amountMax);
      if (!Number.isNaN(min)) rows = rows.filter((row) => { const v = parseFloat(row[amountIdx]); return !Number.isNaN(v) && v >= min; });
      if (!Number.isNaN(max)) rows = rows.filter((row) => { const v = parseFloat(row[amountIdx]); return !Number.isNaN(v) && v <= max; });
    }
  }

  if (bcSortKey) {
    const idx = bcColIdx(bcState.columns, bcSortKey);
    if (idx !== -1) rows = [...rows].sort((a, b) => _hierCompareValues(a[idx], b[idx], bcSortDir));
  }
  return rows;
}

function bcRenderResultsTable() {
  const visibleIdx = bcVisibleColumnIdx();
  const thead = $("#bc-results-table thead tr");
  thead.innerHTML = visibleIdx.map((i) =>
    `<th class="stats-table-th-sortable" data-sort="${escapeHtml(bcState.columns[i])}">${escapeHtml(bcPrettifyLabel(bcState.columns[i]))}</th>`
  ).join("") + `<th title="Temp termination / revert tags and Reviewed (saved in ScriptGen's internal db)">Tags / Review</th><th>Missing/Invoicing</th><th>Notes</th><th></th>`;
  bcWireSortableHeaders("#bc-results-table", () => bcSortKey, (k) => { bcSortKey = k; }, () => bcSortDir, (d) => { bcSortDir = d; }, bcRenderResultsTable);

  const accountIdx = bcColIdx(bcState.columns, "ACCOUNT_NUMBER");
  const isPendingIdx = bcColIdx(bcState.columns, "is_pending");
  const missingIdx = bcColIdx(bcState.columns, "has_missing_bill");
  const invoicingIdx = bcColIdx(bcState.columns, "has_bill_in_invoicing");

  const tbody = $("#bc-results-table tbody");
  tbody.innerHTML = "";
  const visibleRows = bcVisibleResultRows();
  $("#bc-results-hint").nextSibling; // no-op, keeps diff minimal if hint gains an id later
  visibleRows.forEach((row) => {
    const tr = document.createElement("tr");
    // RJ 2026-10-07: row colour = colour of the KPI card it falls under.
    kpiRowTag(tr, bcRowKpi(row));
    tr.innerHTML = visibleIdx.map((i) => `<td>${escapeHtml(bcFormatCell(row[i]))}</td>`).join("");

    const accNo = accountIdx !== -1 ? String(row[accountIdx]) : "";
    const tagTd = document.createElement("td");
    tagTd.innerHTML = bcTagCellHtml(accNo);
    tagTd.addEventListener("click", (e) => { if (e.target.closest(".bc-rv-tick")) e.stopPropagation(); });
    tagTd.querySelector("[data-bc-rv]")?.addEventListener("change", (e) => bcToggleReviewed(e.target.dataset.bcRv));
    tr.appendChild(tagTd);

    const flagsTd = document.createElement("td");
    const flags = [];
    if (missingIdx !== -1 && (row[missingIdx] === "1" || row[missingIdx] === "Yes" || row[missingIdx] === "true"))
      flags.push('<span class="hint-text">⚠️ missing bill</span>');
    if (invoicingIdx !== -1 && (row[invoicingIdx] === "1" || row[invoicingIdx] === "Yes" || row[invoicingIdx] === "true"))
      flags.push('<span class="hint-text">🧾 in invoicing</span>');
    flagsTd.innerHTML = flags.join("<br/>");
    tr.appendChild(flagsTd);

    const accountNumber = accountIdx !== -1 ? String(row[accountIdx]) : "";
    const noteTd = document.createElement("td");
    const note = bcState.notes[accountNumber];
    const noteBtn = document.createElement("button");
    noteBtn.type = "button";
    noteBtn.className = "btn btn-pill-sm";
    noteBtn.title = note ? `${BC_NOTE_STATUS_LABELS[note.status] || note.status}${note.note ? ": " + note.note : ""}` : "Add a note";
    noteBtn.textContent = note ? bcNoteIcon(note.status) : "📝";
    noteBtn.addEventListener("click", (e) => { e.stopPropagation(); bcOpenNoteModal(accountNumber); });
    noteTd.appendChild(noteBtn);
    tr.appendChild(noteTd);

    const billsTd = document.createElement("td");
    const billsBtn = document.createElement("button");
    billsBtn.type = "button";
    billsBtn.className = "btn btn-pill-sm";
    billsBtn.textContent = "Bills →";
    billsBtn.addEventListener("click", (e) => { e.stopPropagation(); bcOpenDetail(accountNumber); });
    billsTd.appendChild(billsBtn);
    tr.appendChild(billsTd);

    tr.addEventListener("click", () => { if (accountNumber) bcOpenDetail(accountNumber); });
    tbody.appendChild(tr);
  });
}

// ---------------- Notes ----------------
async function bcLoadNotesForPeriod(billingPeriod) {
  try {
    const data = await api(`/api/bulk-checker/notes?billing_period=${encodeURIComponent(billingPeriod)}`);
    bcState.notes = data.notes || {};
  } catch (_) {
    bcState.notes = {};
  }
}

function bcOpenNoteModal(accountNumber) {
  bcState.noteModalAccount = accountNumber;
  const existing = bcState.notes[accountNumber];
  $("#bc-note-modal-account").textContent = accountNumber;
  $("#bc-note-modal-status").value = existing ? existing.status : "open";
  $("#bc-note-modal-text").value = existing ? existing.note : "";
  $("#bc-note-modal-status-msg").textContent = "";
  $("#bc-note-modal-overlay").hidden = false;
}

function bcCloseNoteModal() { $("#bc-note-modal-overlay").hidden = true; }
$("#bc-note-modal-close-btn").addEventListener("click", bcCloseNoteModal);
$("#bc-note-modal-overlay").addEventListener("click", (e) => { if (e.target.id === "bc-note-modal-overlay") bcCloseNoteModal(); });

$("#bc-note-modal-save-btn").addEventListener("click", async () => {
  const accountNumber = bcState.noteModalAccount;
  if (!accountNumber) return;
  try {
    await api(`/api/bulk-checker/notes/${encodeURIComponent(accountNumber)}`, {
      method: "PUT",
      body: { billing_period: bcState.billingPeriod, status: $("#bc-note-modal-status").value, note: $("#bc-note-modal-text").value },
    });
    await bcLoadNotesForPeriod(bcState.billingPeriod);
    bcRenderResultsTable();
    showToast("Note saved.");
    bcCloseNoteModal();
  } catch (err) {
    $("#bc-note-modal-status-msg").textContent = err.message;
  }
});

$("#bc-note-modal-clear-btn").addEventListener("click", async () => {
  const accountNumber = bcState.noteModalAccount;
  if (!accountNumber) return;
  try {
    await api(`/api/bulk-checker/notes/${encodeURIComponent(accountNumber)}?billing_period=${encodeURIComponent(bcState.billingPeriod)}`, { method: "DELETE" });
    await bcLoadNotesForPeriod(bcState.billingPeriod);
    bcRenderResultsTable();
    showToast("Note cleared.");
    bcCloseNoteModal();
  } catch (err) {
    $("#bc-note-modal-status-msg").textContent = err.message;
  }
});

// ---------------- Detail drill-down ----------------
// ID_SECTOR_SUPPLY is fetched (see app/core/bulk_checker.py) only so the
// Readings button below can look up that supply's reading history - it's
// not a column an analyst needs to see or export, so it's hidden the same
// way BC_RESULTS_HIDDEN_COLUMNS hides internal-only columns on the main
// results grid.
// RJ 2026-11-19: descriptions shown, the raw codes stay in the data (CSV / Excel export) but not on screen
const BC_DETAIL_HIDDEN_COLUMNS = new Set(["ID_SECTOR_SUPPLY", "BILLING_STATUS_CODE", "BILL_TYPE_CODE", "CONTRACT_STATUS_CODE", "ID_BILLING_PERIOD"]);

async function bcOpenDetail(accountNumber) {
  const date_from = bcMonthToDate($("#bc-date-from").value);
  const date_to = bcMonthToDate($("#bc-date-to").value);
  const billing_period = bcState.billingPeriod || $("#bc-billing-period").value.trim();
  bcState.detailAccount = accountNumber;
  bcState.detailFilter = "all";
  bcState.detailColumns = []; bcState.detailRows = [];
  bcState.colFilters = {}; bcState.openGroups = null; bcState.bsFilter = "";   // RJ 2026-11-19 grouped view: fresh per bulk
  if ($("#bc-bs-legend")) $("#bc-bs-legend").innerHTML = "";
  if ($("#bc-drawer")) $("#bc-drawer").hidden = true;
  // RJ 2026-12-06: "for bulk checker there is no way to copy the account inside the detail" - 📋 next to every account
  $("#bc-detail-account-name").innerHTML = escapeHtml(String(accountNumber ?? "")) + bcCopyBtn(accountNumber, "Copy bulk account");
  $("#bc-detail-kpi-row").innerHTML = "";
  if ($("#bc-detail-summary")) $("#bc-detail-summary").innerHTML = "";
  $("#bc-detail-table thead").innerHTML = "<tr></tr>";
  $("#bc-detail-table tbody").innerHTML = "";
  $("#bc-detail-status").textContent = "Loading…";
  // RJ 2026-10-07: pop-out window, same as the reading detail.
  hxOpenModal("bc-detail-card");
  if (!bcState.tagsLoadedFor || bcState.tagsLoadedFor !== String(billing_period)) {   // RJ 2026-12-08 tags / reviewed
    await bcLoadTags(billing_period); bcState.tagsLoadedFor = String(billing_period);
  }
  try {
    // Always fetch the full, unfiltered bill list - the done/pending/
    // missing summary cards and their click-to-filter behavior (RJ's
    // request, 2026-09-12) are computed and applied entirely client-side
    // so switching filters is instant and the counts always match what's
    // in the table.
    const result = await api("/api/bulk-checker/detail", {
      method: "POST",
      body: { date_from, date_to, billing_period, account_number: accountNumber, bill_filter: "all" },
    });
    bcState.detailColumns = result.columns;
    bcState.detailRows = result.display_rows;
    $("#bc-detail-status").textContent = `${result.row_count} bill(s) in ${result.elapsed_ms.toFixed(0)} ms.`;
    bcRenderDetailKpiRow();
    bcRenderDetailTable();
  } catch (err) {
    $("#bc-detail-status").textContent = "Failed to load bills.";
    showToast(err.message, true);
  }
}

// Move the pop-out to <body> so no page container can clip/transform it.
document.body.appendChild($("#bc-detail-card"));
$("#bc-detail-close-btn").addEventListener("click", () => hxCloseModal("bc-detail-card"));
$("#bc-detail-card").addEventListener("click", (e) => { if (e.target.id === "bc-detail-card") hxCloseModal("bc-detail-card"); });
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || $("#bc-detail-card").hidden) return;
  if (!$("#hier-reading-modal-overlay").hidden) return;   // readings closes first
  hxCloseModal("bc-detail-card");
}, true);   // capture: runs before the readings handler closes its popup
$("#bc-detail-search-box").addEventListener("input", () => {
  bcState.detailSearch = $("#bc-detail-search-box").value;
  bcRenderDetailTable();
});

// A bill row is "done" once it has both an id_bill AND a file_number
// (invoiced/sent to the lot), "pending" once it has an id_bill but no
// file_number yet, and "missing" when it has no id_bill at all - same
// three-way split BILL_FILTERS already uses server-side for "pending"/
// "missing"; "done" is just their complement, computed client-side since
// there's no separate server round-trip for it.
function bcClassifyDetailRow(row) {
  const idBillIdx = bcColIdx(bcState.detailColumns, "id_bill");
  const fileNumberIdx = bcColIdx(bcState.detailColumns, "file_number");
  const hasBill = idBillIdx !== -1 && row[idBillIdx] !== null && row[idBillIdx] !== undefined && row[idBillIdx] !== "";
  if (!hasBill) return "missing";
  const hasFileNumber = fileNumberIdx !== -1 && row[fileNumberIdx] !== null && row[fileNumberIdx] !== undefined && row[fileNumberIdx] !== "";
  if (hasFileNumber) return "done";
  // RJ 2026-11-19: "its invoiced and shows under not invoiced in the card kpi" - a bill already in status
  // Invoiced (ESTFAC0005) but not yet in a file is its own state, not "billed, not invoiced".
  return bcIsInvoicedRow(row) ? "invoiced" : "pending";
}

function bcIsInvoicedRow(row) {
  const codeIdx = bcColIdx(bcState.detailColumns, "BILLING_STATUS_CODE");
  if (codeIdx !== -1 && row[codeIdx]) return String(row[codeIdx]).trim().toUpperCase() === "ESTFAC0005";
  const txtIdx = bcColIdx(bcState.detailColumns, "bill_status");   // fallback before the server restart
  return txtIdx !== -1 && /^\s*invoiced\s*$/i.test(String(row[txtIdx] ?? ""));
}

// detail status -> KPI colour key (shared with the row tint)
const BC_DETAIL_KPI = { all: "total", done: "complete", invoiced: "invoicing", pending: "pending", missing: "missing" };

// RJ 2026-11-19: "for bulk check, when i press analyze and the pop up open, i want to see the main information on
// the top, like next group date, no. of accounts, no. of service, no. pending (like statistics/kpi)" - a summary
// strip above the status cards, computed from the same detail rows (no extra query).
function bcRenderDetailSummary() {
  let box = $("#bc-detail-summary");
  if (!box) {
    box = document.createElement("div");
    box.id = "bc-detail-summary";
    box.className = "bc-sum";
    $("#bc-detail-kpi-row").before(box);
  }
  const cols = bcState.detailColumns, rows = bcState.detailRows;
  if (!rows.length) { box.innerHTML = ""; return; }
  const get = (row, name) => { const i = bcColIdx(cols, name); return i === -1 ? null : row[i]; };
  const has = (v) => v !== null && v !== undefined && v !== "";
  const distinct = (name) => new Set(rows.map((r) => get(r, name)).filter(has));
  const ngd = [...distinct("next_group_date")].sort();
  const subAccounts = distinct("SUB_ACCOUNT").size;
  const services = distinct("ID_CONTRACTED_SERVICE").size;
  const files = distinct("FILE_NUMBER").size;
  const bills = new Map();
  rows.forEach((r) => { const b = get(r, "id_bill"); if (has(b)) bills.set(String(b), Number(get(r, "TOTAL_AMOUNT")) || 0); });
  const amount = [...bills.values()].reduce((s, v) => s + v, 0);
  const st = { done: 0, invoiced: 0, pending: 0, missing: 0 };
  rows.forEach((r) => { st[bcClassifyDetailRow(r)]++; });
  const pct = rows.length ? Math.round((100 * st.done) / rows.length) : 0;
  const n = (v) => Number(v).toLocaleString();
  const today = new Date().toISOString().slice(0, 10);
  const ngdTxt = ngd.length ? ngd[0] : "-";
  const ngdTone = !ngd.length ? "neutral" : ngd[0] < today ? "bad" : "info";
  const cards = [
    ["📅", "Next group date", ngdTxt, ngd.length > 1 ? `${ngd.length} different dates` : (ngd.length && ngd[0] < today ? "in the past" : ""), ngdTone],
    ["👥", "Accounts", n(subAccounts), "sub-accounts in the bulk", "info"],
    ["🔌", "Services", n(services), "contracted services", "info"],
    ["🧾", "Bills", n(bills.size), `${amount.toLocaleString(undefined, { maximumFractionDigits: 3 })} total amount`, "neutral"],
    ["📨", "Invoiced", n(st.invoiced), "waiting for a file", st.invoiced ? "info" : "ok"],
    ["🕓", "Not invoiced", n(st.pending), "billed, not invoiced yet", st.pending ? "warn" : "ok"],
    ["⚠️", "No bill", n(st.missing), "services without a bill", st.missing ? "bad" : "ok"],
    ["✅", "Done", `${pct}%`, `${n(st.done)} in ${n(files)} file(s)`, pct === 100 ? "ok" : "neutral"],
  ];
  box.innerHTML = `<div class="bc-sum-head"><b>Bulk ${escapeHtml(String(get(rows[0], "BULK_ACCOUNT") ?? bcState.detailAccount ?? ""))}</b>` +
    `<span>billing period ${escapeHtml(String(bcState.billingPeriod || [...distinct("ID_BILLING_PERIOD")][0] || "-"))}</span></div>` +
    `<div class="bc-sum-grid">` + cards.map(([ico, label, value, sub, tone]) =>
      `<div class="bc-sum-card" data-tone="${tone}"><span class="bc-sum-ico">${ico}</span><span class="bc-sum-txt">` +
      `<span class="bc-sum-label">${escapeHtml(label)}</span><span class="bc-sum-value">${escapeHtml(String(value))}</span>` +
      (sub ? `<span class="bc-sum-sub">${escapeHtml(sub)}</span>` : "") + `</span></div>`).join("") + `</div>`;
}

function bcRenderDetailKpiRow() {
  bcRenderDetailSummary();
  const rows = bcState.detailRows;
  const c = { done: 0, invoiced: 0, pending: 0, missing: 0 };
  rows.forEach((row) => { c[bcClassifyDetailRow(row)]++; });
  const cards = [
    ["all", "Total bills", rows.length],
    ["done", "Done (in a file)", c.done],
    ["invoiced", "Invoiced, waiting for file", c.invoiced],
    ["pending", "Billed, not invoiced", c.pending],
    ["missing", "Still no bill", c.missing],
  ];
  $("#bc-detail-kpi-row").innerHTML = cards.map(([key, label, value]) => {
    const active = bcState.detailFilter === key;
    return `<div class="kpi-card kpi-card-clickable${active ? " is-active" : ""}" data-kpi="${BC_DETAIL_KPI[key]}" data-bc-kpi-filter="${key}" title="Click to filter the table to this status - click again to clear">` +
      `<div class="kpi-value">${value}</div><div class="kpi-label">${escapeHtml(label)}</div></div>`;
  }).join("");
}

$("#bc-detail-kpi-row").addEventListener("click", (ev) => {
  const card = ev.target.closest("[data-bc-kpi-filter]");
  if (!card) return;
  const key = card.dataset.bcKpiFilter;
  bcState.detailFilter = bcState.detailFilter === key ? "all" : key;
  bcRenderDetailKpiRow();
  bcRenderDetailTable();
});

// ---------------------------------------------------------------------------------------------------------------
// RJ 2026-11-19 ("all agree"): Analyze pop-up table redesign - grouped by sub-account (problem accounts first,
// expandable), Flat view toggle, density toggle, column chooser (~9 default columns), per-column filters, sticky
// key column and a row detail drawer. View prefs are per-browser (localStorage); data is unchanged.
// ---------------------------------------------------------------------------------------------------------------
const BC_DEFAULT_DETAIL_COLS = ["SUB_ACCOUNT", "niss", "BILL_TYPE", "bill_number", "bill_status", "BILLING_PERIOD",
  "TOTAL_AMOUNT", "FILE_NUMBER", "contract_status"];
const BC_STATUS_RANK = { missing: 0, pending: 1, invoiced: 2, done: 3 };
const BC_STATUS_LABEL = { missing: "No bill", pending: "Not invoiced", invoiced: "Invoiced", done: "Done" };
const bcPrefs = (() => {
  let p = {};
  try { p = JSON.parse(localStorage.getItem("scriptgen_bc_detail_view") || "{}") || {}; } catch (_) { p = {}; }
  return { view: p.view === "flat" ? "flat" : "grouped", density: p.density === "compact" ? "compact" : "comfortable",
    cols: Array.isArray(p.cols) && p.cols.length ? p.cols : null };
})();
function bcSavePrefs() { try { localStorage.setItem("scriptgen_bc_detail_view", JSON.stringify(bcPrefs)); } catch (_) { /* ignore */ } }
bcState.colFilters = {};
bcState.openGroups = null;   // null = use the default (problem accounts open when the list is short)

function bcVisibleDetailColumnIdx() {
  const cols = bcState.detailColumns;
  const allowed = (name) => !BC_DETAIL_HIDDEN_COLUMNS.has(name);
  const wanted = (bcPrefs.cols || BC_DEFAULT_DETAIL_COLS).map((n) => bcColIdx(cols, n)).filter((i) => i !== -1 && allowed(cols[i]));
  return wanted.length ? wanted : cols.map((c, i) => i).filter((i) => allowed(cols[i]));
}

// RJ 2026-11-19: "what is important for me is to know the bill status, make the color different for each status".
// One colour per GCCOM_BILL_STATUS (texts read live from GCCOM_BILL_STATUS + GCTS_DICTIONARY EN); keyed on the
// EN text so it works with or without BILLING_STATUS_CODE. Unknown statuses get a stable colour from a palette.
const BC_BILL_STATUS_COLORS = {
  "invoiced": "#2563eb", "invoicing": "#0891b2", "generated": "#7c3aed", "additional generated": "#a855f7",
  "pending approval": "#ca8a04", "waiting for other services": "#d97706", "waiting for final bill": "#ea580c",
  "sent": "#0d9488", "paid": "#059669", "compensated": "#65a30d", "cancelled": "#64748b", "cancel and refund": "#475569",
  "in budget plan": "#0284c7", "in budget": "#0284c7", "in installment contract": "#0369a1",
  "debt transferred to subsequent bill": "#9333ea",
};
const BC_NO_BILL_COLOR = "#dc2626";
function bcBillStatusColor(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return BC_NO_BILL_COLOR;
  if (BC_BILL_STATUS_COLORS[t]) return BC_BILL_STATUS_COLORS[t];
  if (t.startsWith("disputed")) return "#e11d48";
  if (t.startsWith("rebilled")) return "#4f46e5";
  if (/debt|disconnect|legal|terminat|overdue|write|collection|power reduction|non disconnectable/.test(t)) return "#b91c1c";
  const pal = ["#db2777", "#0f766e", "#7e22ce", "#c2410c", "#1d4ed8", "#15803d"];
  let h = 0; for (const ch of t) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return pal[h % pal.length];
}
function bcBillStatusText(row) {
  const i = bcColIdx(bcState.detailColumns, "bill_status");
  const v = i === -1 ? "" : String(row[i] ?? "").trim();
  if (v) return v;
  const b = bcColIdx(bcState.detailColumns, "id_bill");
  return b !== -1 && row[b] !== null && row[b] !== undefined && row[b] !== "" ? "(unknown)" : "No bill";
}
function bcBillStatusChip(text, n) {
  const c = text === "No bill" ? BC_NO_BILL_COLOR : bcBillStatusColor(text);
  return `<span class="bc-bs" style="--bs:${c}"><i></i>${escapeHtml(text)}${n !== undefined ? ` <b>${n}</b>` : ""}</span>`;
}

function bcVisibleDetailRows(ignoreFilters = false, skipBillStatus = false) {
  let rows = bcState.detailRows;
  if (!ignoreFilters) {
    if (bcState.bsFilter && !skipBillStatus) rows = rows.filter((row) => bcBillStatusText(row) === bcState.bsFilter);
    const search = bcState.detailSearch.trim().toLowerCase();
    if (bcState.detailFilter !== "all") {
      rows = rows.filter((row) => bcClassifyDetailRow(row) === bcState.detailFilter);
    }
    if (search) rows = rows.filter((row) => row.some((v) => String(v).toLowerCase().includes(search)));
    Object.entries(bcState.colFilters || {}).forEach(([name, txt]) => {
      const q = String(txt || "").trim().toLowerCase(); if (!q) return;
      const i = bcColIdx(bcState.detailColumns, name); if (i === -1) return;
      rows = rows.filter((row) => bcFormatCell(row[i]).toLowerCase().includes(q));
    });
  }
  if (bcDetailSortKey) {
    const idx = bcColIdx(bcState.detailColumns, bcDetailSortKey);
    if (idx !== -1) rows = [...rows].sort((a, b) => _hierCompareValues(a[idx], b[idx], bcDetailSortDir));
  }
  return rows;
}

function bcRenderDetailTable() {
  bcRenderDetailHead();
  bcRenderDetailBody();
}

function bcRenderDetailHead() {
  const cols = bcState.detailColumns;
  const visibleIdx = bcVisibleDetailColumnIdx();
  const grouped = bcPrefs.view === "grouped";
  const table = $("#bc-detail-table");
  table.classList.toggle("bc-dense", bcPrefs.density === "compact");
  table.classList.toggle("bc-grouped", grouped);
  document.querySelectorAll("#bc-view-seg [data-bc-view]").forEach((b) => b.classList.toggle("is-active", b.dataset.bcView === bcPrefs.view));
  document.querySelectorAll("#bc-density-seg [data-bc-density]").forEach((b) => b.classList.toggle("is-active", b.dataset.bcDensity === bcPrefs.density));
  ["#bc-expand-all", "#bc-collapse-all"].forEach((s) => { if ($(s)) $(s).hidden = !grouped; });
  // RJ 2026-11-19: grouped view shows bill cards (no column grid) - Columns / column filters are Flat-view tools
  ["#bc-clear-filters", ".bc-cols-wrap"].forEach((s) => { const n = document.querySelector(s); if (n) n.hidden = grouped; });
  if (grouped) { $("#bc-detail-table thead").innerHTML = ""; return; }
  const lead = "";
  const head = lead + visibleIdx.map((i, k) =>
    `<th class="stats-table-th-sortable${k === 0 ? " bc-key" : ""}" data-sort="${escapeHtml(cols[i])}">${escapeHtml(bcPrettifyLabel(cols[i]))}</th>`
  ).join("") + `<th>Readings</th>`;
  const filt = (grouped ? `<th class="bc-lead"></th>` : "") + visibleIdx.map((i, k) =>
    `<th class="bc-filter-th${k === 0 ? " bc-key" : ""}"><input class="bc-col-filter" data-col="${escapeHtml(cols[i])}" ` +
    `value="${escapeHtml(bcState.colFilters[cols[i]] || "")}" placeholder="Filter…" /></th>`).join("") + `<th class="bc-filter-th"></th>`;
  $("#bc-detail-table thead").innerHTML = `<tr>${head}</tr><tr class="bc-filter-row">${filt}</tr>`;
  bcWireSortableHeaders("#bc-detail-table", () => bcDetailSortKey, (k) => { bcDetailSortKey = k; }, () => bcDetailSortDir, (d) => { bcDetailSortDir = d; }, bcRenderDetailTable);
}

function bcReadingsCell(row) {
  // Same reading-history popup Hierarchy Analysis uses (RJ: "add a link again to open readings same as the
  // hierarchy checker") - reused via /api/hierarchy-analysis/reading-history + hierRenderReadingModal.
  const i = bcColIdx(bcState.detailColumns, "ID_SECTOR_SUPPLY");
  const ss = i !== -1 ? row[i] : null;
  return `<td style="white-space:nowrap;">${bcTTBtn(row)}${ss ? `<button type="button" class="btn btn-pill-sm bc-detail-reading-btn" data-sector-supply="${escapeHtml(ss)}" ` +
    `data-billing-period="${escapeHtml(bcState.billingPeriod ?? "")}">📖 Readings</button>` : ""}</td>`;
}

function bcBillRowHtml(row, rowIdx, visibleIdx, grouped) {
  const bs = bcBillStatusText(row);
  const bsCol = bcColIdx(bcState.detailColumns, "bill_status");
  const accCols = new Set(BC_COPY_COLS.map((n) => bcColIdx(bcState.detailColumns, n)).filter((i) => i !== -1));
  return `<tr class="bc-bill-row bc-bs-row" style="--bs:${bs === "No bill" ? BC_NO_BILL_COLOR : bcBillStatusColor(bs)}" data-row="${rowIdx}">` +
    visibleIdx.map((i, k) => `<td${k === 0 ? ' class="bc-key"' : ""}>${i === bsCol ? bcBillStatusChip(bs) : escapeHtml(bcFormatCell(row[i]))}` +
      `${accCols.has(i) && bcFormatCell(row[i]) !== "" ? bcCopyBtn(bcFormatCell(row[i])) : ""}</td>`).join("") +
    bcReadingsCell(row) + `</tr>`;
}

// RJ 2026-11-19: "i dont like the format of the details of per account make something better. what is important
// for me is to know the bill status, make the color different for each status" - each bill of an account is a
// card led by its coloured bill-status badge; file / amount / period / service on the same line.
function bcBillCardHtml(row, rowIdx) {
  const cols = bcState.detailColumns;
  const g = (n) => { const i = bcColIdx(cols, n); return i === -1 ? "" : bcFormatCell(row[i]); };
  const bs = bcBillStatusText(row);
  const color = bs === "No bill" ? BC_NO_BILL_COLOR : bcBillStatusColor(bs);
  const amt = g("TOTAL_AMOUNT");
  const file = g("FILE_NUMBER");
  const ssI = bcColIdx(cols, "ID_SECTOR_SUPPLY");
  const ss = ssI !== -1 ? row[ssI] : null;
  const codeI = bcColIdx(cols, "BILLING_STATUS_CODE");
  const code = codeI !== -1 && row[codeI] ? ` (${row[codeI]})` : "";
  return `<div class="bc-bill" style="--bs:${color}" data-row="${rowIdx}">` +
    `<div class="bc-bill-st" title="${escapeHtml(bs + code)}">${escapeHtml(bs)}</div>` +
    `<div class="bc-bill-main"><b>${escapeHtml(g("bill_number") || (bs === "No bill" ? "No bill generated" : g("id_bill")))}</b>` +
    `<span>${escapeHtml([g("BILL_TYPE"), g("BILLING_TYPE"), g("BILLING_PERIOD")].filter(Boolean).join(" · "))}</span></div>` +
    (bs === "No bill"
      // RJ 2026-11-19: "if its missing, then for this cases, show the contract status and to and from date"
      ? `<div class="bc-bill-f"><small>NISS</small>${escapeHtml(g("niss") || "-")}</div>` +
        `<div class="bc-bill-f"><small>Contract status</small><b class="bc-cs">${escapeHtml(g("contract_status") || "-")}</b></div>` +
        `<div class="bc-bill-f"><small>Contract from → to</small>${escapeHtml(g("Contract_start") || "-")} → ${escapeHtml(g("Contract_end") || "open")}</div>`
      : `<div class="bc-bill-f"><small>NISS</small>${escapeHtml(g("niss") || "-")}<span class="bc-bill-sub">${escapeHtml(g("contract_status"))}</span></div>` +
        `<div class="bc-bill-f"><small>Invoice date</small>${escapeHtml(g("invoice_date") || g("creation_date") || "-")}</div>` +
        `<div class="bc-bill-f"><small>File</small>${file ? escapeHtml(file) : '<span class="bc-nofile">not in a file</span>'}</div>`) +
    `<div class="bc-bill-amt">${amt !== "" ? Number(amt).toLocaleString(undefined, { maximumFractionDigits: 3 }) : "-"}</div>` +
    `<div class="bc-bill-btns">${bcTTBtn(row)}${ss ? `<button type="button" class="btn btn-pill-sm bc-detail-reading-btn" data-sector-supply="${escapeHtml(ss)}" ` +
      `data-billing-period="${escapeHtml(bcState.billingPeriod ?? "")}">📖 Readings</button>` : ""}</div></div>`;
}

function bcRenderBsLegend() {
  let box = $("#bc-bs-legend");
  if (!box) {
    box = document.createElement("div"); box.id = "bc-bs-legend"; box.className = "bc-bs-legend";
    document.querySelector("#bc-detail-modal .hx-modal-body").before(box);
  }
  const counts = new Map();
  bcVisibleDetailRows(false, true).forEach((r) => { const t = bcBillStatusText(r); counts.set(t, (counts.get(t) || 0) + 1); });
  if (!counts.size) { box.innerHTML = ""; return; }
  box.innerHTML = `<span class="bc-bs-legend-l">Bill status</span>` + [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) =>
    `<button type="button" class="bc-bs-btn${bcState.bsFilter === t ? " is-active" : ""}" data-bs="${escapeHtml(t)}" title="Click to show only ${escapeHtml(t)} - click again to clear">${bcBillStatusChip(t, n)}</button>`).join("") +
    (bcState.bsFilter ? `<button type="button" class="btn btn-pill-sm" data-bs="">Show all</button>` : "");
}

function bcRenderDetailBody() {
  bcTTRenderBar();
  const cols = bcState.detailColumns;
  const visibleIdx = bcVisibleDetailColumnIdx();
  const rows = bcVisibleDetailRows();
  const tbody = $("#bc-detail-table tbody");
  const rowIndex = new Map(bcState.detailRows.map((r, i) => [r, i]));
  bcRenderBsLegend();
  const span = bcPrefs.view === "grouped" ? 1 : visibleIdx.length + 1;
  if (!rows.length) { tbody.innerHTML = `<tr><td colspan="${span}" class="hint-text" style="padding:14px;">No bills match the current filters.</td></tr>`; return; }
  if (bcPrefs.view !== "grouped") {
    tbody.innerHTML = rows.map((r) => bcBillRowHtml(r, rowIndex.get(r), visibleIdx, false)).join("");
    return;
  }
  const get = (r, n) => { const i = bcColIdx(cols, n); return i === -1 ? null : r[i]; };
  const groups = new Map();
  rows.forEach((r) => {
    const key = String(get(r, "SUB_ACCOUNT") ?? "-");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  });
  const list = [...groups.entries()].map(([key, rs]) => {
    const c = { missing: 0, pending: 0, invoiced: 0, done: 0 };
    rs.forEach((r) => { c[bcClassifyDetailRow(r)]++; });
    const worst = ["missing", "pending", "invoiced", "done"].find((s) => c[s]) || "done";
    const bills = new Map();
    rs.forEach((r) => { const b = get(r, "id_bill"); if (b !== null && b !== undefined && b !== "") bills.set(String(b), Number(get(r, "TOTAL_AMOUNT")) || 0); });
    return { key, rs, c, worst, bills: bills.size, amount: [...bills.values()].reduce((s, v) => s + v, 0),
      services: new Set(rs.map((r) => get(r, "ID_CONTRACTED_SERVICE"))).size,
      niss: [...new Set(rs.map((r) => get(r, "niss")).filter(Boolean))] };
  });
  list.sort((a, b) => BC_STATUS_RANK[a.worst] - BC_STATUS_RANK[b.worst] || a.key.localeCompare(b.key, undefined, { numeric: true }));
  if (!bcState.openGroups) {
    bcState.openGroups = new Set(list.length <= 15 ? list.filter((g) => g.worst !== "done").map((g) => g.key) : []);
  }
  tbody.innerHTML = list.map((g) => {
    const open = bcState.openGroups.has(g.key);
    const bsCount = new Map();
    g.rs.forEach((r) => { const t = bcBillStatusText(r); bsCount.set(t, (bsCount.get(t) || 0) + 1); });
    const bsList = [...bsCount.entries()].sort((a, b) => b[1] - a[1]);
    const bar = `<span class="bc-grp-bar">` + bsList.map(([t, n]) =>
      `<i style="flex:${n};background:${t === "No bill" ? BC_NO_BILL_COLOR : bcBillStatusColor(t)}" title="${escapeHtml(t)}: ${n}"></i>`).join("") + `</span>`;
    // RJ 2026-11-19: "if all bills for the account are created, status should be complete, if its complete tell
    // which is the status of the bill, or its missing" - account verdict badge first.
    const nMissing = g.c.missing;
    const billed = bsList.filter(([t]) => t !== "No bill").map(([t]) => t);
    const verdict = nMissing
      ? `<span class="bc-verdict is-missing" title="Services of this account without a bill">Missing · ${nMissing} of ${g.rs.length}</span>`
      : `<span class="bc-verdict is-complete" title="Every service of this account has a bill">Complete</span>` +
        `<span class="bc-verdict-sub">${billed.length === 1 ? `all bills ${escapeHtml(billed[0])}` : "bills in " + billed.length + " statuses"}</span>`;
    const head = `<tr class="bc-grp-row${open ? " is-open" : ""}" data-kpi="${nMissing ? "missing" : "complete"}" data-grp="${escapeHtml(g.key)}">` +
      `<td colspan="${span}"><div class="bc-grp-line"><span class="bc-grp-chev">${open ? "▾" : "▸"}</span>` +
      `<span class="bc-verdict-wrap">${verdict}</span>` +
      `<span class="bc-grp-id"><b class="bc-grp-acc">${escapeHtml(g.key)}</b>${g.key !== "-" ? bcCopyBtn(g.key) : ""}` +
      `<span class="bc-grp-meta">${g.services} service(s) · ${g.bills} bill(s) · ${g.amount.toLocaleString(undefined, { maximumFractionDigits: 3 })}</span></span>` +
      `${bar}<span class="bc-grp-chips">${bsList.map(([t, n]) => bcBillStatusChip(t, n)).join("")}</span></div></td></tr>`;
    const body = open ? `<tr class="bc-grp-body"><td colspan="${span}"><div class="bc-bills">` +
      g.rs.map((r) => bcBillCardHtml(r, rowIndex.get(r))).join("") + `</div></td></tr>` : "";
    return head + body;
  }).join("");
}

// RJ 2026-12-08: "for the bulk checker, in the detail of the not billed, i want to be able to tag it, (like a button to
// press for each sector supply for temp termination,) then we generate a script to temp terminate them, from
// gccom_contracted_service, change status from active 0002 to terminated 00004".
// "⏸ Temp terminate" on every No-bill row whose contracted service is Active; tags are kept while the page is open (across
// bulks) until Clear. Generate -> POST /api/bulk-checker/temp-terminate/generate (re-checks live, only still-Active go in).
const bcTT = new Map();   // ID_CONTRACTED_SERVICE -> { cs, niss, ss, account, bulk }
// RJ 2026-12-08 "add also a revert of course": Terminated (ESTSC00004) rows get "↩ Revert" - tagged separately; the
// server only reverts services this tool terminated (UPDATE_PROGRAM = BULK_TEMP_TERM), the rest are listed as skipped.
const bcTR = new Map();
function bcTREligible(row) { const t = bcTTInfo(row); return t.status === "ESTSC00004" && !!t.cs; }
function bcTTInfo(row) {
  const g = (n) => { const i = bcColIdx(bcState.detailColumns, n); return i === -1 ? "" : bcFormatCell(row[i]); };
  return { cs: g("ID_CONTRACTED_SERVICE"), niss: g("niss"), ss: g("ID_SECTOR_SUPPLY"), account: g("SUB_ACCOUNT"),
    bulk: g("BULK_ACCOUNT") || String(bcState.detailAccount || ""), status: g("CONTRACT_STATUS_CODE"), bill: g("id_bill") };
}
function bcTTEligible(row) { const t = bcTTInfo(row); return !t.bill && t.status === "ESTSC00002" && !!t.cs; }
function bcTTBtn(row) {
  if (bcTREligible(row)) {
    const t = bcTTInfo(row), on = bcTR.has(t.cs);
    return `<button type="button" class="btn btn-pill-sm bc-tt-btn bc-tr-btn${on ? " is-on" : ""}" data-bc-tr="${escapeHtml(t.cs)}" ` +
      `title="${on ? "Tagged to revert - click to untag" : "Tag to revert the temp termination (Terminated -> Active)"}">${on ? "✓ Revert tagged" : "↩ Revert"}</button> `;
  }
  if (!bcTTEligible(row) && !bcTT.has(bcTTInfo(row).cs)) return "";
  const t = bcTTInfo(row), on = bcTT.has(t.cs);
  const auto = on && bcTT.get(t.cs)?.auto_from;
  return `<button type="button" class="btn btn-pill-sm bc-tt-btn${on ? " is-on" : ""}" data-bc-tt="${escapeHtml(t.cs)}" ` +
    `title="${on ? "Tagged for temp termination - click to untag" : "Tag this sector supply's service for temp termination (Active -> Terminated)"}">` +
    `${on ? (auto ? "✓ Tagged (with water)" : "✓ Tagged") : "⏸ Temp terminate"}</button> `;
}
function bcTTEnsureUi() {
  if ($("#bc-tt-bar")) return;
  const bar = document.createElement("div");
  bar.id = "bc-tt-bar"; bar.className = "bc-tt-bar";
  document.querySelector("#bc-detail-modal .hx-modal-body").before(bar);
  const panel = document.createElement("div");
  panel.id = "bc-tt-panel"; panel.className = "bc-tt-panel"; panel.hidden = true;
  panel.innerHTML = `<div class="bc-tt-panel-head"><b>Temp termination script</b><span class="hint-text" id="bc-tt-meta"></span>` +
    `<span class="bc-tb-sp"></span><button type="button" class="btn btn-pill-sm" id="bc-tt-clip">📋 Copy</button>` +
    `<button type="button" class="btn btn-pill-sm" id="bc-tt-dl">⬇ .sql</button>` +
    `<button type="button" class="hx-icon-btn" id="bc-tt-close" title="Hide">✕</button></div>` +
    `<pre class="script-output" id="bc-tt-output"></pre>` +
    `<details><summary>Rollback</summary><pre class="script-output" id="bc-tt-rollback"></pre></details>`;
  document.querySelector("#bc-detail-modal .hx-modal-body").after(panel);
  $("#bc-tt-close").addEventListener("click", () => { panel.hidden = true; });
  $("#bc-tt-clip").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText($("#bc-tt-output").textContent); showToast("Script copied."); } catch (_) { showToast("Could not copy.", true); }
  });
  $("#bc-tt-dl").addEventListener("click", () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([$("#bc-tt-output").textContent], { type: "text/plain" }));
    a.download = `bulk_temp_termination_${new Date().toISOString().slice(0, 10)}.sql`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  });
  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-bc-tt-act]"); if (!b) return;
    const act = b.dataset.bcTtAct;
    if (act === "all") { const add = bcVisibleDetailRows().filter(bcTTEligible).map(bcTTInfo); add.forEach((t) => bcTT.set(t.cs, t)); bcTagsPut("terminate", add, []); }
    if (act === "clear" && confirmClear("temp termination")) { bcTT.clear(); bcTagsPut("terminate", [], [], true); }
    if (act === "rall") { const add = bcVisibleDetailRows().filter(bcTREligible).map(bcTTInfo); add.forEach((t) => bcTR.set(t.cs, t)); bcTagsPut("revert", add, []); }
    if (act === "rclear" && confirmClear("revert")) { bcTR.clear(); bcTagsPut("revert", [], [], true); }
    if (act === "review") { bcToggleReviewed(); return; }
    if (act === "gen") { bcTTGenerate("terminate"); return; }
    if (act === "rgen") { bcTTGenerate("revert"); return; }
    bcRenderDetailBody();
  });
}
function bcTTRenderBar() {
  bcTTEnsureUi();
  const eligible = bcState.detailRows.filter(bcTTEligible).length;
  const here = [...bcTT.values()].filter((t) => String(t.bulk) === String(bcState.detailAccount)).length;
  const bar = $("#bc-tt-bar");
  const rElig = bcState.detailRows.filter(bcTREligible).length;
  bar.hidden = !eligible && !bcTT.size && !rElig && !bcTR.size;
  const rv = (bcState.reviewed || {})[String(bcState.detailAccount)];
  bar.hidden = false;
  bcRvHeadRender(rv);
  bar.innerHTML = `<span class="bc-tt-l">⏸ Temp termination</span>` +
    `<span>${fmt0(eligible)} not-billed Active service(s) here · <b>${fmt0(bcTT.size)}</b> tagged` +
    `${bcTT.size !== here ? ` (${fmt0(here)} in this bulk)` : ""}</span>` +
    `<button type="button" class="btn btn-pill-sm" data-bc-tt-act="all" ${eligible ? "" : "disabled"} title="Tag every eligible row the current filters show">Tag all shown</button>` +
    `<button type="button" class="btn btn-pill-sm" data-bc-tt-act="clear" ${bcTT.size ? "" : "disabled"}>Clear tags</button>` +
    `<button type="button" class="btn btn-pill-sm btn-primary" data-bc-tt-act="gen" ${bcTT.size ? "" : "disabled"}>⚙ Generate script (${fmt0(bcTT.size)})</button>` +
    ((rElig || bcTR.size) ? `<span class="bc-tt-break"></span><span class="bc-tt-l bc-tr-l">↩ Revert</span>` +
      `<span>${fmt0(rElig)} Terminated service(s) here · <b>${fmt0(bcTR.size)}</b> tagged</span>` +
      `<button type="button" class="btn btn-pill-sm" data-bc-tt-act="rall" ${rElig ? "" : "disabled"} title="Tag every Terminated row the current filters show">Tag all shown</button>` +
      `<button type="button" class="btn btn-pill-sm" data-bc-tt-act="rclear" ${bcTR.size ? "" : "disabled"}>Clear tags</button>` +
      `<button type="button" class="btn btn-pill-sm btn-primary" data-bc-tt-act="rgen" ${bcTR.size ? "" : "disabled"} title="Only services this tool terminated (BULK_TEMP_TERM) are reverted">⚙ Generate revert (${fmt0(bcTR.size)})</button>` : "");
}
function fmt0(n) { return Number(n || 0).toLocaleString(); }
async function bcTTGenerate(mode = "terminate") {
  const panel = $("#bc-tt-panel");
  const out = $("#bc-tt-output");
  const tags = mode === "revert" ? bcTR : bcTT;
  panel.hidden = false; out.textContent = "-- Generating…"; $("#bc-tt-rollback").textContent = ""; $("#bc-tt-meta").textContent = "";
  panel.querySelector(".bc-tt-panel-head b").textContent = mode === "revert" ? "Revert temp termination script" : "Temp termination script";
  const bulks = [...new Set([...tags.values()].map((t) => t.bulk))];
  try {
    const d = await api("/api/bulk-checker/temp-terminate/generate", { method: "POST",
      body: { contracted_services: [...tags.keys()], bulk: bulks.length === 1 ? bulks[0] : "", mode } });
    out.textContent = d.sql; $("#bc-tt-rollback").textContent = d.rollback_sql;
    $("#bc-tt-meta").textContent = `${fmt0(d.count)} service(s)` + (d.skipped?.length ? ` · ${d.skipped.length} skipped (no longer Active: ${d.skipped.slice(0, 5).map((x) => `${x.id_contracted_service} ${x.status}`).join(", ")}${d.skipped.length > 5 ? "…" : ""})` : "");
    panel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    showToast(`${mode === "revert" ? "Revert" : "Temp termination"} script: ${d.count} service(s).`);
  } catch (err) { out.textContent = `-- ${err.message}`; showToast(err.message, true); }
}
// Saved in the internal db (GET/PUT /api/bulk-checker/tags, PUT /api/bulk-checker/reviewed/{bulk}).
function confirmClear(what) { return window.confirm(`Clear every ${what} tag (all bulks)?`); }
async function bcLoadTags(billingPeriod) {
  try {
    const d = await api(`/api/bulk-checker/tags?billing_period=${encodeURIComponent(billingPeriod || "")}`, { quiet: true });
    bcTT.clear(); bcTR.clear();
    (d.tags || []).forEach((t) => (t.kind === "revert" ? bcTR : bcTT).set(String(t.cs), t));
    bcState.reviewed = d.reviewed || {};
  } catch (_) { /* keep what we have */ }
}
async function bcTagsPut(kind, add, remove, clearAll = false) {
  try {
    const d = await api("/api/bulk-checker/tags", { method: "PUT", quiet: true, body: { kind, add, remove, clear_all: clearAll } });
    // RJ 2026-12-08: the server auto-tags the sanitary billed with a tagged water (and drops it with the water) - resync
    bcTT.clear(); bcTR.clear();
    (d.tags || []).forEach((t) => (t.kind === "revert" ? bcTR : bcTT).set(String(t.cs), t));
    if (d.auto_added?.length) showToast(`+${d.auto_added.length} sanitary service(s) tagged with the water (NISS ${d.auto_added.slice(0, 3).map((t) => t.niss).join(", ")}${d.auto_added.length > 3 ? "…" : ""}).`);
    if (!$("#bc-detail-card").hidden) bcRenderDetailBody();
  } catch (err) { showToast(`Tag not saved: ${err.message}`, true); }
  if (bcState.rows?.length) bcRenderResultsTable();
}
async function bcToggleReviewed(bulkArg) {
  const bulk = String(bulkArg || bcState.detailAccount || ""), period = String(bcState.billingPeriod || "");
  if (!bulk || !period) { showToast("Run a search first (billing period).", true); return; }
  bcState.reviewed = bcState.reviewed || {};
  const on = !bcState.reviewed[bulk];
  try {
    const d = await api(`/api/bulk-checker/reviewed/${encodeURIComponent(bulk)}`, { method: "PUT", body: { billing_period: period, reviewed: on } });
    if (d.reviewed) bcState.reviewed[bulk] = d.reviewed; else delete bcState.reviewed[bulk];
    showToast(on ? `Bulk ${bulk} marked reviewed.` : `Bulk ${bulk} unmarked.`);
  } catch (err) { showToast(err.message, true); }
  if (!$("#bc-detail-card").hidden) bcTTRenderBar();
  if (bcState.rows?.length) bcRenderResultsTable();
}
// RJ 2026-12-08: "i want to be able to tag as reviewed inside the details for the main account" - Reviewed tick box in the
// detail header next to the bulk (main) account number; same record as the tick on the main report row.
function bcRvHeadRender(rv) {
  const h2 = $("#bc-detail-account-name")?.closest("h2"); if (!h2) return;
  let lab = $("#bc-detail-rv");
  if (!lab) {
    lab = document.createElement("label"); lab.id = "bc-detail-rv"; lab.className = "bc-rv-tick bc-rv-head";
    h2.after(lab);
    lab.addEventListener("change", (e) => { if (e.target.matches("input")) bcToggleReviewed(); });
  }
  lab.classList.toggle("is-on", !!rv);
  lab.title = rv ? `Reviewed by ${rv.by} ${String(rv.at).slice(0, 16).replace("T", " ")} UTC - untick to clear`
    : `Tick when this bulk (main account) is reviewed for billing period ${bcState.billingPeriod || ""}`;
  lab.innerHTML = `<input type="checkbox"${rv ? " checked" : ""} /> Reviewed${rv ? ` <small>${escapeHtml(rv.by)} · ${escapeHtml(String(rv.at).slice(0, 10))}</small>` : ""}`;
}

function bcTagCellHtml(bulk) {
  const tt = [...bcTT.values()].filter((t) => String(t.bulk) === bulk).length;
  const tr = [...bcTR.values()].filter((t) => String(t.bulk) === bulk).length;
  const rv = (bcState.reviewed || {})[bulk];
  const out = [];
  if (tt) out.push(`<span class="sg-pill bc-tag-pill" data-tone="warn" title="Services tagged for temp termination">⏸ ${tt} temp term.</span>`);
  if (tr) out.push(`<span class="sg-pill bc-tag-pill" data-tone="info" title="Services tagged to revert">↩ ${tr} revert</span>`);
  // RJ 2026-12-08: "i mean to tick the main account that it was reviewed not the sub account" - tick box on the bulk row
  out.unshift(`<label class="bc-rv-tick${rv ? " is-on" : ""}" title="${rv ? `Reviewed by ${escapeHtml(rv.by)} ${escapeHtml(String(rv.at).slice(0, 16).replace("T", " "))} UTC - untick to clear` : "Tick when this bulk (main account) is reviewed for this billing period"}">` +
    `<input type="checkbox" data-bc-rv="${escapeHtml(bulk)}"${rv ? " checked" : ""} /> Reviewed${rv ? ` <small>${escapeHtml(rv.by)}</small>` : ""}</label>`);
  return out.join(" ");
}
$("#bc-detail-card").addEventListener("click", (e) => {
  const b = e.target.closest("[data-bc-tt], [data-bc-tr]"); if (!b) return;
  e.stopPropagation(); e.preventDefault();
  const map = b.dataset.bcTr ? bcTR : bcTT;
  const kind = b.dataset.bcTr ? "revert" : "terminate";
  const cs = b.dataset.bcTr || b.dataset.bcTt;
  if (map.has(cs)) { map.delete(cs); bcTagsPut(kind, [], [cs]); }
  else { const row = bcState.detailRows.find((r) => bcTTInfo(r).cs === cs); if (row) { map.set(cs, bcTTInfo(row)); bcTagsPut(kind, [bcTTInfo(row)], []); } }
  bcRenderDetailBody();
}, true);

// RJ 2026-12-06: copy buttons inside the Bulk Checker detail (header, account rows, flat cells, drawer). Clicking one
// copies only - it does not open / close the account or the bill drawer. "📋 Accounts" copies every account shown.
const BC_COPY_COLS = ["SUB_ACCOUNT", "BULK_ACCOUNT", "niss", "bill_number"];
function bcCopyBtn(value, title = "Copy") {
  return ` <button type="button" class="biss2-copy-btn bc-copy" data-bc-clip="${escapeHtml(String(value ?? ""))}" title="${escapeHtml(title)}">📋</button>`;
}
$("#bc-detail-card").addEventListener("click", (e) => {
  const b = e.target.closest("[data-bc-clip]"); if (!b) return;
  e.stopPropagation(); e.preventDefault();
  biss2CopyAccount(b.dataset.bcClip, b);
}, true);
(function bcAddCopyAccountsBtn() {
  const exp = $("#bc-detail-export-csv-btn"); if (!exp || $("#bc-detail-acc-clip-btn")) return;
  const btn = document.createElement("button");
  btn.type = "button"; btn.className = "btn btn-pill"; btn.id = "bc-detail-acc-clip-btn";
  btn.title = "Copy every account (sub-account) shown in the table, one per line"; btn.textContent = "📋 Accounts";
  exp.before(btn);
  btn.addEventListener("click", async () => {
    const i = bcColIdx(bcState.detailColumns, "SUB_ACCOUNT"); if (i === -1) { showToast("No account column.", true); return; }
    const acc = [...new Set(bcVisibleDetailRows().map((r) => r[i]).filter((v) => v !== null && v !== undefined && v !== "").map(String))];
    try { await navigator.clipboard.writeText(acc.join("\n")); showToast(`Copied ${acc.length.toLocaleString()} account(s).`); }
    catch { showToast("Copy failed.", true); }
  });
})();

function bcOpenDrawer(rowIdx) {
  const row = bcState.detailRows[rowIdx]; if (!row) return;
  const cols = bcState.detailColumns;
  const get = (n) => { const i = bcColIdx(cols, n); return i === -1 ? "" : bcFormatCell(row[i]); };
  $("#bc-drawer-title").innerHTML = `Bill ${escapeHtml(get("bill_number") || get("id_bill") || "(none)")} ` + bcBillStatusChip(bcBillStatusText(row));
  $("#bc-drawer-body").innerHTML = `<dl class="bc-dl">` + cols.map((c, i) =>
    `<dt>${escapeHtml(bcPrettifyLabel(c))}</dt><dd>${escapeHtml(bcFormatCell(row[i])) || '<span class="hint-text">-</span>'}` +
    `${BC_COPY_COLS.includes(c) && bcFormatCell(row[i]) !== "" ? bcCopyBtn(bcFormatCell(row[i])) : ""}</dd>`).join("") + `</dl>`;
  $("#bc-drawer").hidden = false;
  document.querySelectorAll("#bc-detail-table .is-selected").forEach((t) => t.classList.remove("is-selected"));
  document.querySelector(`#bc-detail-table [data-row="${rowIdx}"]`)?.classList.add("is-selected");
}

function bcRenderColsPop() {
  const cols = bcState.detailColumns.filter((c) => !BC_DETAIL_HIDDEN_COLUMNS.has(c));
  const on = new Set(bcVisibleDetailColumnIdx().map((i) => bcState.detailColumns[i]));
  $("#bc-cols-pop").innerHTML = `<div class="bc-cols-actions"><button type="button" class="btn btn-pill-sm" data-bc-cols="default">Default</button>` +
    `<button type="button" class="btn btn-pill-sm" data-bc-cols="all">All</button></div>` +
    cols.map((c) => `<label class="bc-cols-item"><input type="checkbox" data-bc-col="${escapeHtml(c)}"${on.has(c) ? " checked" : ""}/> ${escapeHtml(bcPrettifyLabel(c))}</label>`).join("");
}

$("#bc-detail-table thead").addEventListener("input", (e) => {
  const inp = e.target.closest(".bc-col-filter"); if (!inp) return;
  bcState.colFilters[inp.dataset.col] = inp.value;
  bcRenderDetailBody();
});
$("#bc-detail-table tbody").addEventListener("click", (e) => {
  if (e.target.closest(".bc-detail-reading-btn")) return;
  const g = e.target.closest(".bc-grp-row");
  if (g) {
    const k = g.dataset.grp;
    if (bcState.openGroups.has(k)) bcState.openGroups.delete(k); else bcState.openGroups.add(k);
    bcRenderDetailBody();
    return;
  }
  const tr = e.target.closest(".bc-bill-row, .bc-bill");
  if (tr) bcOpenDrawer(Number(tr.dataset.row));
});
// bill-status legend: click a status to show only those bills (RJ 2026-11-19)
document.addEventListener("click", (e) => {
  const b = e.target.closest("#bc-bs-legend [data-bs]"); if (!b) return;
  const t = b.dataset.bs;
  bcState.bsFilter = !t || bcState.bsFilter === t ? "" : t;
  bcRenderDetailBody();
});
$("#bc-drawer-close").addEventListener("click", () => { $("#bc-drawer").hidden = true; });
$("#bc-view-seg").addEventListener("click", (e) => {
  const b = e.target.closest("[data-bc-view]"); if (!b) return;
  bcPrefs.view = b.dataset.bcView; bcSavePrefs(); bcRenderDetailTable();
});
$("#bc-density-seg").addEventListener("click", (e) => {
  const b = e.target.closest("[data-bc-density]"); if (!b) return;
  bcPrefs.density = b.dataset.bcDensity; bcSavePrefs(); bcRenderDetailHead();
});
$("#bc-expand-all").addEventListener("click", () => {
  const i = bcColIdx(bcState.detailColumns, "SUB_ACCOUNT");
  bcState.openGroups = new Set(bcVisibleDetailRows().map((r) => String((i === -1 ? null : r[i]) ?? "-")));
  bcRenderDetailBody();
});
$("#bc-collapse-all").addEventListener("click", () => { bcState.openGroups = new Set(); bcRenderDetailBody(); });
$("#bc-clear-filters").addEventListener("click", () => { bcState.colFilters = {}; bcRenderDetailTable(); });
$("#bc-cols-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  const pop = $("#bc-cols-pop");
  pop.hidden = !pop.hidden;
  $("#bc-cols-btn").setAttribute("aria-expanded", String(!pop.hidden));
  if (!pop.hidden) bcRenderColsPop();
});
$("#bc-cols-pop").addEventListener("click", (e) => {
  e.stopPropagation();
  const act = e.target.closest("[data-bc-cols]");
  if (act) {
    bcPrefs.cols = act.dataset.bcCols === "all" ? bcState.detailColumns.filter((c) => !BC_DETAIL_HIDDEN_COLUMNS.has(c)) : null;
    bcSavePrefs(); bcRenderColsPop(); bcRenderDetailTable();
  }
});
$("#bc-cols-pop").addEventListener("change", (e) => {
  const cb = e.target.closest("[data-bc-col]"); if (!cb) return;
  const cur = bcVisibleDetailColumnIdx().map((i) => bcState.detailColumns[i]);
  const next = cb.checked ? [...cur, cb.dataset.bcCol] : cur.filter((c) => c !== cb.dataset.bcCol);
  if (!next.length) { cb.checked = true; return; }
  // keep the query's column order so the table reads the same as the export
  bcPrefs.cols = bcState.detailColumns.filter((c) => next.includes(c));
  bcSavePrefs(); bcRenderDetailTable();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".bc-cols-wrap") && $("#bc-cols-pop") && !$("#bc-cols-pop").hidden) $("#bc-cols-pop").hidden = true;
});

$("#bc-detail-table tbody").addEventListener("click", async (ev) => {
  const btn = ev.target.closest(".bc-detail-reading-btn");
  if (!btn) return;
  const sectorSupply = btn.dataset.sectorSupply;
  const billingPeriod = btn.dataset.billingPeriod;
  if (!sectorSupply) return;
  btn.disabled = true;
  try {
    const data = await api("/api/hierarchy-analysis/reading-history", {
      method: "POST",
      body: { id_sector_supply: sectorSupply },
    });
    hierRenderReadingModal(data.rows, billingPeriod);
    $("#hier-reading-modal-title").textContent =
      `Supply ${sectorSupply} · ${data.rows.length} reading(s)` +
      (billingPeriod ? ` · checking period ${billingPeriod}` : "");
    hxOpenModal("hier-reading-modal-overlay");
  } catch (err) {
    showToast(err.message || "Could not load reading history.", true);
  } finally {
    btn.disabled = false;
  }
});

// ---------------- Export (CSV client-side, Excel round-trips the server -
// same pattern as Hierarchy Analysis / Detect All's own export buttons) ----
function bcCsvBlobFor(columns, rows) {
  const escapeCsv = (v) => {
    const s = bcFormatCell(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [columns.map(escapeCsv).join(",")];
  rows.forEach((row) => lines.push(row.map(escapeCsv).join(",")));
  return new Blob([lines.join("\n")], { type: "text/csv" });
}

function bcDownloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

$("#bc-export-csv-btn").addEventListener("click", () => {
  const exportAll = !!$("#bc-export-all")?.checked;
  const rows = bcVisibleResultRows(exportAll);
  if (!rows.length) { showToast("No rows to export.", true); return; }
  bcDownloadBlob(bcCsvBlobFor(bcState.columns, rows), `bulk_checker_${bcState.billingPeriod || "search"}${exportAll ? "_all" : ""}.csv`);
});

$("#bc-detail-export-csv-btn").addEventListener("click", () => {
  const exportAll = !!$("#bc-detail-export-all")?.checked;
  const rows = bcVisibleDetailRows(exportAll);
  if (!rows.length) { showToast("No rows to export.", true); return; }
  bcDownloadBlob(bcCsvBlobFor(bcState.detailColumns, rows), `bulk_checker_bills_${bcState.detailAccount || "account"}${exportAll ? "_all" : ""}.csv`);
});

async function bcExportXlsx(btn, headers, rows, filename) {
  if (!rows.length) { showToast("No rows to export.", true); return; }
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "Exporting…";
  try {
    const resp = await fetch("/api/bulk-checker/export-xlsx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename, headers, rows }),
    });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({}));
      throw new Error(body.detail || `Export failed (HTTP ${resp.status})`);
    }
    bcDownloadBlob(await resp.blob(), filename);
  } catch (err) {
    showToast(err.message || "Excel export failed.", true);
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

$("#bc-export-xlsx-btn").addEventListener("click", () => {
  const exportAll = !!$("#bc-export-all")?.checked;
  bcExportXlsx(
    $("#bc-export-xlsx-btn"),
    bcState.columns.map(bcPrettifyLabel),
    bcVisibleResultRows(exportAll).map((row) => row.map(bcFormatCell)),
    `bulk_checker_${bcState.billingPeriod || "search"}${exportAll ? "_all" : ""}.xlsx`
  );
});

$("#bc-detail-export-xlsx-btn").addEventListener("click", () => {
  const exportAll = !!$("#bc-detail-export-all")?.checked;
  bcExportXlsx(
    $("#bc-detail-export-xlsx-btn"),
    bcState.detailColumns.map(bcPrettifyLabel),
    bcVisibleDetailRows(exportAll).map((row) => row.map(bcFormatCell)),
    `bulk_checker_bills_${bcState.detailAccount || "account"}${exportAll ? "_all" : ""}.xlsx`
  );
});

// ---------------- ⟳ Refresh on every menu (RJ 2026-09-27) ----------------
// "add a refresh in all menu, this will refresh the data using the same
// filters". One shared button per page header. It:
//   1. snapshots the page's filter controls (every input/select/textarea
//      with an id, plus hx segmented controls) - table cells, modals and
//      select-all boxes are skipped,
//   2. re-runs that page's own scan/load (HX_REFRESH below - for pages
//      with sub-tabs, the ACTIVE sub-tab's scan),
//   3. waits until the scan's button is re-enabled and no api() call is
//      in flight,
//   4. puts back every control whose value the scan reset, firing that
//      control's own input/change handlers so the page re-filters exactly
//      as it does when you change a filter by hand.
// Pages whose data comes from a person's typed search (Workspace query,
// Reading Validation NISS, DIFF DATES single NISS, Bulk Checker) simply
// re-run that same search.
function hxActiveSub(attr) {
  const b = document.querySelector(`.da-subnav-btn.is-active[${attr}]`);
  return b ? b.getAttribute(attr) : null;
}

const HX_REFRESH = {
  // (Overview keeps its own existing 🔄 Refresh button, so it's not here.)
  workspace: () => ({ btn: "#run-btn" }),
  history: () => ({ fn: loadHistory }),
  dashboard: () => ({ fn: loadDashboard }),
  ai: () => ({ fn: loadAIPage }),
  tools: () => ({ fn: loadToolsPage }),
  settings: () => ({ fn: loadSettingsPage }),
  dateanomaly: () => {
    const sub = hxActiveSub("data-da-sub");
    if (sub === "single") return { btn: "#da-detect-btn" };
    if (sub === "detectall") return { btn: "#da-cleanup-detect-btn" };
    if (sub === "history") return { fn: daHistoryRefresh };
    return { fn: daBatchRefreshRecentRuns };
  },
  hierarchy: () => (hxActiveSub("data-hier-sub") === "networks"   // RJ 2026-12-21: Refresh re-reads the saved copy (OUC refresh = its own button)
    ? { fn: () => (typeof window.hnetReload === "function" ? window.hnetReload() : null) }
    : { btn: hxActiveSub("data-hier-sub") === "coupleddist" ? "#hcd-detect-btn" : "#hier-detect-btn" }),
  readingvalidation: () => (rvActiveSupply
    ? { fn: () => rvLoadSupply(rvActiveSupply) }
    : { btn: "#rv-supply-search-btn" }),
  wrongstuckhierarchy: () => ({ btn: hxActiveSub("data-wsh-sub") === "sanitary" ? "#wshs-detect-btn" : "#wsh-detect-btn" }),
  doubleitb: () => ({ btn: hxActiveSub("data-ditb-sub") === "sanonly" ? "#dsan-detect-btn" : "#ditb-detect-btn" }),
  // Wrong Bill: one entry per case tab (add more as cases are added).
  wrongbill: () => ({ btn: ({ case2: "#wbpd-detect-btn", case4: "#wbfr-detect-btn" })[hxActiveSub("data-wb-sub") || "case2"] || "#wbpd-detect-btn" }),   // RJ 2026-12-06: cases 1 / 3 -> Sanitary
  wrongbilledconsumption: () => ({ btn: "#wbc-detect-btn" }),
  billissuance: () => {
    const sub = hxActiveSub("data-biss-sub") || "case1";
    // RJ 2026-11-08: Case 5's scan button is #bis5-detect-btn
    return { btn: sub === "case1" ? "#billiss-detect-btn" : sub === "case5" ? "#bis5-detect-btn" : `#biss${sub.replace("case", "")}-detect-btn` };
  },
  incorrectbillingperiod: () => ({ btn: "#ibp-detect-btn" }),
  // Refresh bypasses the server cache (RJ 2026-10-07 cache).
  bulkchecker: () => ({ fn: () => bcRunSearch({ refresh: true }) }),
  rebillingmonitor: () => ({ btn: { tagged: "#rbm-detect-btn", offlineerr: "#rbx-detect-btn", lacksdata: "#rld-detect-btn" }[hxActiveSub("data-rbm-sub")] || "#rbo-detect-btn" }),
  tempdashboard: () => ({ btn: ({ sanitary: "#tsan-detect-btn", wsstatus: "#tws-detect-btn", ddi: "#tddi-detect-btn", rccslist: "#trl-detect-btn", sanlbd: "#tslb-detect-btn", duprccs: "#tdr-detect-btn" })[hxActiveSub("data-tmpd-sub")] || "#tmpd-detect-btn" }),
  // RJ 2026-12-21: Reading Discrepancies merged into Readings Hub - one Refresh, per tab (hub = the card counts,
  // sg-readings-hub.js window.rhubRefresh; monthly = sg-monthly-readers.js Scan)
  readingshub: () => {
    const sub = hxActiveSub("data-rdisc-sub") || "hub";
    if (sub === "hub") return { fn: () => (typeof window.rhubRefresh === "function" ? window.rhubRefresh() : null) };
    if (sub === "monthly") return { btn: "#mrd-detect-btn" };
    return { btn: ({ unbilled: "#rdu-detect-btn", actreact: "#rar-detect-btn" })[sub] || "#rdisc-detect-btn" };
  },
  fixbillingcampaign: () => ({ btn: ({ planned: "#fsp-detect-btn", subsidy: "#tsub-detect-btn", bfacat: "#fbk-detect-btn", cancel: "#fbx-detect-btn", walletrelease: "#fwr-refresh-btn" })[hxActiveSub("data-fbc-sub")] || "#fbc-detect-btn" }),   // RJ 2026-11-29: + Cancellation
  srquickfix: () => ({ btn: ({ sanh2o: "#sh2o-detect-btn", pending: "#psr-detect-btn" })[hxActiveSub("data-srq-sub")] || "#srq-detect-btn" }),   // RJ 2026-12-09 + Pending SRs tab
  sanitarystatus: () => ({ btn: ({ waterterm: "#sst2-detect-btn", subsidy: "#wbsub-detect-btn", subsidyrev: "#wbsr-detect-btn", highsan: "#usan-detect-btn", san0: "#wbsz-detect-btn" })[hxActiveSub("data-sst-sub")] || "#sst1-detect-btn" }),   // RJ 2026-11-24 / 12-06 tabs 2-3
  dunning: () => ({ btn: "#dun-detect-btn" }),   // RJ 2026-12-06
  // RJ 2026-11-25: TNB Dashboard - Refresh on the Summary re-scans all 4 cases, on a case tab just that case
  tnbdashboard: () => {
    const sub = hxActiveSub("data-tnbd-sub") || "summary";
    if (sub === "summary") return { fn: () => window.tnbDashboard?.scanAll() };
    return { btn: { nottransferred: "#tnb1-detect-btn", wrongdest: "#tnb5-detect-btn", cancelled: "#tnb2-detect-btn", cycledisc: "#tcd-detect-btn", disctnb: "#dtnb-detect-btn", continues: "#tnb6-detect-btn", sanitarytwice: "#stt-detect-btn", onlycancelled: "#tnb8-detect-btn" }[sub] };
  },
  reprocessefts: () => ({ btn: "#efts-find-btn" }),   // RJ 2026-11-23 (re-runs Find)
  mptools: () => ({ btn: "#mpt-detect-btn" }),   // RJ 2026-11-18 (re-runs the last scan)   // RJ 2026-11-09 / 11-17 SR Quick FIX
  billingstats: () => ({ btn: "#bst-refresh-btn" }),   // RJ 2026-11-04 (page loads itself on open, like Anomalies Statistics)   // multi (RJ 2026-10-28) re-runs the campaign Scan
};

// ---- Enter = Scan / Search everywhere (RJ 2026-11-17): "for all search in this project, i want enter
// to trigger scan or search right now i need to press scan which not good".
// One document-level handler: Enter in an input (or Enter without Shift in a short list textarea) clicks
// the nearest Scan / Search / Load button - looked up from the field outwards, stopping at its .card,
// so a field next to its own button (Reading Validation: NISS -> Search, account -> Search by account)
// gets that button. Left alone: the SQL editor, live filter boxes (*filter*, they already filter as you
// type), script fields (program / user), forms (login, settings - they have their own submit), grid
// edit cells, checkboxes, and any field whose own handler already handled Enter (defaultPrevented).
// *-search inputs and the FIX BILLING date / credit ranges are live client-side filters (no re-scan);
// da-batch-niss is a one-NISS-per-line list (Enter = new line, the batch has its own Run button)
const ENTER_SKIP_ID = /sql-editor|filter|search-box|-search$|fbc-(dt|cr)-|program|audit-user|-user$|password|note|bc-note|da-batch-niss/i;
const ENTER_BTN_ID = /-(detect|search|scan|lookup|load|find)(-[a-z]+)?-btn$|-search-btn$|-detect-btn$/i;
const ENTER_BTN_TEXT = /^\s*(🔍|🔎|▶)|\b(scan|search|look ?up|load)\b/i;
const ENTER_BTN_NOT = /export|copy|clear|download|gen|reset|sel-|delete|remove|save/i;
function enterFindButton(field) {
  const isScan = (b) => !b.disabled && b.offsetParent !== null && !ENTER_BTN_NOT.test(b.id || "") &&
    (ENTER_BTN_ID.test(b.id || "") || ENTER_BTN_TEXT.test(b.textContent || ""));
  const stop = field.closest(".card, .da-subpage, section.page");
  for (let n = field.parentElement; n; n = n.parentElement) {
    const btn = [...n.querySelectorAll("button")].find(isScan);
    if (btn) return btn;
    if (n === stop) break;
  }
  return null;
}
document.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.defaultPrevented || e.isComposing || e.altKey) return;
  const f = e.target;
  if (!(f instanceof HTMLElement) || f.closest("form, table, .modal, [role='dialog']")) return;
  const tag = f.tagName;
  if (tag === "TEXTAREA") {
    if (e.shiftKey || ENTER_SKIP_ID.test(f.id || "")) return;   // Shift+Enter = new line in a list box
  } else if (tag === "INPUT") {
    const t = (f.type || "text").toLowerCase();
    if (["checkbox", "radio", "button", "submit", "file", "range", "color"].includes(t)) return;
    if (ENTER_SKIP_ID.test(f.id || "")) return;
  } else if (tag !== "SELECT") return;
  const btn = enterFindButton(f);
  if (!btn) return;
  e.preventDefault();
  btn.click();
});

// ---- Auto-load on open (RJ 2026-10-04): "from overview, when you click an
// item, it should load the data as it opens, also same with menus". The
// first time a menu / case tab is opened, its Scan button runs by itself
// (reusing HX_REFRESH's button map). Not repeated on later visits - use
// Refresh for that. Pages that need an input first (Workspace query,
// Reading Validation NISS, DIFF DATES single NISS / batch, Bulk Checker)
// are left alone; Wrong Bill and Anomalies Statistics already auto-load.
const HX_AUTO_PAGES = new Set(["hierarchy", "wrongstuckhierarchy", "doubleitb",
  "wrongbilledconsumption", "billissuance", "incorrectbillingperiod", "dateanomaly", "rebillingmonitor", "srquickfix",   // RJ 2026-12-09 srquickfix: only its Pending SRs tab auto-loads (hxAutoTarget)
  "readingshub", "fixbillingcampaign", "sanitarystatus", "dunning"]);   // RJ 2026-12-21 readingdiscrepancies -> readingshub
const hxAutoLoaded = new Set();
let hxAutoTimer = null;

function hxAutoKey(page) {
  const sub = { dateanomaly: "data-da-sub", wrongstuckhierarchy: "data-wsh-sub", billissuance: "data-biss-sub", rebillingmonitor: "data-rbm-sub", tnbdashboard: "data-tnbd-sub", hierarchy: "data-hier-sub", sanitarystatus: "data-sst-sub", srquickfix: "data-srq-sub", readingshub: "data-rdisc-sub" }[page];
  return sub ? `${page}:${hxActiveSub(sub) || ""}` : page;
}

function hxAutoTarget(page) {
  if (!HX_AUTO_PAGES.has(page) || !HX_REFRESH[page]) return null;
  if (page === "dateanomaly" && hxActiveSub("data-da-sub") !== "detectall") return null;
  if (page === "srquickfix" && hxActiveSub("data-srq-sub") !== "pending") return null;
  if (page === "readingshub" && hxActiveSub("data-rdisc-sub") !== "pending") return null;   // RJ 2026-12-21: other Hub tabs load themselves   // RJ 2026-12-09: the quick fixes stay manual, as before
  const t = HX_REFRESH[page]();
  return t && t.btn ? document.querySelector(t.btn) : null;
}

async function hxAutoRun() {
  const page = document.querySelector(".page.is-active")?.id?.replace("page-", "");
  if (!page) return;
  const key = hxAutoKey(page);
  if (hxAutoLoaded.has(key)) return;
  const btn = hxAutoTarget(page);
  if (!btn) return;
  hxAutoLoaded.add(key);
  // Wrong Billed Consumption needs its billing-period list first.
  if (page === "wrongbilledconsumption") {
    for (let i = 0; i < 50 && !$("#wbc-period")?.value; i++) await new Promise((r) => setTimeout(r, 100));
  }
  if (!btn.disabled) btn.click();
}

function hxAutoSchedule() {
  clearTimeout(hxAutoTimer);
  // short delay so Overview's "open page + pick tab" only loads the tab it lands on
  hxAutoTimer = setTimeout(hxAutoRun, 80);
}

document.addEventListener("click", (e) => {
  if (e.target.closest(".nav-item[data-page], .da-subnav-btn")) { hxAutoSchedule(); return; }
  // a manual Scan also counts as "loaded" for that menu / tab
  const page = document.querySelector(".page.is-active")?.id?.replace("page-", "");
  const target = page && hxAutoTarget(page);
  if (target && e.target.closest("button") === target) hxAutoLoaded.add(hxAutoKey(page));
});

// "✕ Clear filters" (RJ 2026-09-30, Bill Issuance cases): resets every
// input/select/checkbox in the button's own filter row to its HTML default
// and fires input+change so the page re-renders with no filters.
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-hx-clear-row]");
  if (!btn) return;
  const row = btn.closest(".key-panel-row, .hx-filter-grid, .hx-filters");
  if (!row) return;
  row.querySelectorAll("input, select").forEach((el) => {
    if (el.type === "checkbox" || el.type === "radio") el.checked = el.defaultChecked;
    else if (el.tagName === "SELECT") {
      const def = [...el.options].find((o) => o.defaultSelected) || el.options[0];
      el.value = def ? def.value : "";
    } else el.value = el.defaultValue;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
});

function hxSnapshotFilters(page) {
  const skip = (el) => !el.id || el.closest("table, .hier-reading-modal, .hx-modal") ||
    /select-all|password|program|audit-user|jira/i.test(el.id) || ["file", "password", "button", "submit"].includes(el.type);
  const controls = [...page.querySelectorAll("input, select, textarea")].filter((el) => !skip(el))
    .map((el) => ({ id: el.id, check: el.type === "checkbox" || el.type === "radio", value: el.type === "checkbox" || el.type === "radio" ? el.checked : el.value }));
  const segs = [...page.querySelectorAll(".hx-seg[id]")]
    .map((s) => ({ id: s.id, value: s.querySelector("button.is-active")?.dataset.value ?? "" }));
  return { controls, segs };
}

function hxRestoreFilters(snap) {
  snap.controls.forEach((c) => {
    const el = document.getElementById(c.id);
    if (!el) return;
    if (c.check) {
      if (el.checked === c.value) return;
      el.checked = c.value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return;
    }
    if (el.value === c.value) return;
    if (el.tagName === "SELECT" && ![...el.options].some((o) => o.value === c.value)) return; // value gone after refresh
    el.value = c.value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  snap.segs.forEach((s) => {
    const seg = document.getElementById(s.id);
    const active = seg?.querySelector("button.is-active")?.dataset.value ?? "";
    if (!seg || active === s.value) return;
    seg.querySelector(`button[data-value="${CSS.escape(s.value)}"]`)?.click();
  });
}

const hxSleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function hxWaitIdle(btn, timeoutMs = 10 * 60 * 1000) {
  const start = Date.now();
  await hxSleep(150); // let the click handler start its request
  while (Date.now() - start < timeoutMs) {
    if (_apiInflight === 0 && !(btn && btn.disabled)) return;
    await hxSleep(200);
  }
}

async function hxRefreshPage(pageId, refreshBtn) {
  const page = document.getElementById(`page-${pageId}`);
  const spec = HX_REFRESH[pageId]?.();
  if (!page || !spec) return;
  const snap = hxSnapshotFilters(page);
  refreshBtn.disabled = true;
  refreshBtn.classList.add("is-spinning");
  try {
    if (spec.fn) {
      await spec.fn();
      await hxWaitIdle(null);
    } else {
      const btn = $(spec.btn);
      if (!btn) return;
      if (btn.disabled) { showToast("A scan is already running on this page.", true); return; }
      btn.click();
      await hxWaitIdle(btn);
    }
    hxRestoreFilters(snap);
    const t = new Date().toLocaleTimeString();
    refreshBtn.title = `Refresh data (keeps your filters) — last refreshed ${t}`;
    showToast(`Refreshed at ${t}.`);
  } catch (err) {
    showToast(err.message || "Refresh failed.", true);
  } finally {
    refreshBtn.disabled = false;
    refreshBtn.classList.remove("is-spinning");
  }
}

// ---------------- Temp Dashboard (RJ 2026-10-11) ----------------
// See app/core/temp_dashboard.py. "I want to get all account where there is
// reading for them" -> default view = accounts with a reading (Electricity or
// Water); every KPI card filters, rows tinted green (reading) / red (none).
let tmpdRows = [];
let tmpdKpi = "anyreading";
let tmpdSortKey = null, tmpdSortDir = 1;
const tmpdYes = (v) => v === "YES";
const tmpdAny = (r) => tmpdYes(r.with_reading_ele) || tmpdYes(r.with_reading_water);
const TMPD_PRED = {
  anyreading: tmpdAny,
  noreading: (r) => !tmpdAny(r),
  ele: (r) => tmpdYes(r.with_ele),
  readele: (r) => tmpdYes(r.with_reading_ele),
  water: (r) => tmpdYes(r.with_water),
  readwater: (r) => tmpdYes(r.with_reading_water),
  // RJ 2026-10-11: billed columns - "read but not billed" is the actionable set
  elenotbilled: (r) => tmpdYes(r.with_reading_ele) && !tmpdYes(r.ele_billed),
  waternotbilled: (r) => tmpdYes(r.with_reading_water) && !tmpdYes(r.water_billed),
};
const TMPD_COLUMNS = [
  { key: "account", label: "Account" }, { key: "with_ele", label: "With Electricity" },
  { key: "with_reading_ele", label: "Reading Electricity" }, { key: "with_water", label: "With Water" },
  { key: "with_reading_water", label: "Reading Water" },
  { key: "ele_billed", label: "Electricity Billed" }, { key: "water_billed", label: "Water Billed" },
];
// RJ 2026-10-11: "add filters, with reading ele, not billed ele, with reading
// water, not billed water or both" - one dropdown per service + Both/Either.
const TMPD_SVC_TEST = {
  read: (rd, b) => rd,
  notbilled: (rd, b) => rd && !b,
  billed: (rd, b) => b,
  noread: (rd, b) => !rd,
};
function tmpdSvcFilter() {
  const fe = $("#tmpd-f-ele").value, fw = $("#tmpd-f-water").value, mode = $("#tmpd-f-mode").value;
  const te = fe && ((r) => TMPD_SVC_TEST[fe](tmpdYes(r.with_reading_ele), tmpdYes(r.ele_billed)));
  const tw = fw && ((r) => TMPD_SVC_TEST[fw](tmpdYes(r.with_reading_water), tmpdYes(r.water_billed)));
  if (te && tw) return mode === "or" ? (r) => te(r) || tw(r) : (r) => te(r) && tw(r);
  return te || tw || (() => true);
}
function tmpdVisible() {
  // RJ 2026-10-11: one token = "contains" search; several pasted accounts
  // (one per line / comma / space, "account" header ignored) = exact list filter.
  const toks = [...new Set($("#tmpd-filter-search").value.toLowerCase().split(/[\s,;]+/).filter((t) => t && t !== "account"))];
  const set = toks.length > 1 ? new Set(toks) : null;
  const q = toks.length === 1 ? toks[0] : "";
  const svc = tmpdSvcFilter();
  let rows = tmpdRows.filter((r) => (!tmpdKpi || TMPD_PRED[tmpdKpi](r)) && svc(r) &&
    (set ? set.has(String(r.account).toLowerCase()) : (!q || String(r.account).toLowerCase().includes(q))));
  const cEl = $("#tmpd-filter-search-count");
  if (cEl) {
    const missing = set ? toks.filter((t) => !tmpdRows.some((r) => String(r.account).toLowerCase() === t)) : [];
    cEl.textContent = set ? `${toks.length} accounts pasted${missing.length ? ` - ${missing.length} not in results` : ""}` : "";
    cEl.title = missing.join("\n");
  }
  if (tmpdSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[tmpdSortKey], b[tmpdSortKey], tmpdSortDir));
  return rows;
}
function tmpdRender() {
  const n = (k) => tmpdRows.filter(TMPD_PRED[k]).length;
  const cards = [
    [null, "total", "📋", "All accounts", tmpdRows.length],
    ["anyreading", "complete", "📖", "With a reading", n("anyreading")],
    ["noreading", "missing", "🚫", "No reading", n("noreading")],
    ["ele", "electricity", "⚡", "With Electricity", n("ele")],
    ["readele", "pending", "⚡", "Electricity reading", n("readele")],
    ["water", "water", "💧", "With Water", n("water")],
    ["readwater", "services", "💧", "Water reading", n("readwater")],
    ["elenotbilled", "missingbill", "⚡", "Electricity read, not billed", n("elenotbilled")],
    ["waternotbilled", "missingsvc", "💧", "Water read, not billed", n("waternotbilled")],
  ];
  $("#tmpd-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v]) =>
    `<div class="kpi-card kpi-card-clickable${(f === null ? !tmpdKpi : tmpdKpi === f) ? " is-active" : ""}" data-kpi="${kpi}" data-tmpd-filter="${f ?? ""}" title="Click to filter">` +
    `<div class="kpi-value">${v.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${label}</div></div>`).join("");
  const head = $("#tmpd-table thead tr");
  head.innerHTML = TMPD_COLUMNS.map((c) => `<th class="stats-table-th-sortable" data-sort="${c.key}">${c.label}${tmpdSortKey === c.key ? `<span class="stats-table-sort-arrow">${tmpdSortDir === 1 ? "▲" : "▼"}</span>` : ""}</th>`).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    tmpdSortDir = tmpdSortKey === th.dataset.sort ? -tmpdSortDir : 1; tmpdSortKey = th.dataset.sort; tmpdRender();
  }));
  const rows = tmpdVisible();
  const tbody = $("#tmpd-table tbody");
  // big result sets: render the first 2,000 rows (filters / export cover all)
  const shown = rows.slice(0, 2000);
  // green = read and billed, amber = read but a service not billed, red = no reading
  const tint = (r) => !tmpdAny(r) ? "missing" : (TMPD_PRED.elenotbilled(r) || TMPD_PRED.waternotbilled(r)) ? "pending" : "complete";
  tbody.innerHTML = shown.map((r) => `<tr class="kpi-tint" data-kpi="${tint(r)}">` + TMPD_COLUMNS.map((c) => {
    const v = r[c.key] ?? "";
    if (c.key === "account") return `<td class="hx-mono"><strong>${escapeHtml(v)}</strong></td>`;
    return `<td><span class="hx-pill ${v === "YES" ? "hx-pill-green" : "hx-pill-gray"}">${escapeHtml(v)}</span></td>`;
  }).join("") + "</tr>").join("") || `<tr><td colspan="${TMPD_COLUMNS.length}" class="hint-text">${tmpdRows.length ? "No accounts match." : "No accounts."}</td></tr>`;
  renderFilteredCount("#tmpd-filtered-count", rows.length, tmpdRows.length);
  if (rows.length > shown.length) $("#tmpd-filtered-count").textContent += ` (table shows the first ${shown.length.toLocaleString()} - use Export / Copy for all)`;
}
$("#tmpd-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-tmpd-filter]");
  if (!c) return;
  const f = c.dataset.tmpdFilter || null;
  tmpdKpi = tmpdKpi === f ? null : f;
  tmpdRender();
});
$("#tmpd-filter-search").addEventListener("input", tmpdRender);
["#tmpd-f-ele", "#tmpd-f-water", "#tmpd-f-mode"].forEach((s) => $(s).addEventListener("change", tmpdRender));
$("#tmpd-f-clear").addEventListener("click", () => {
  $("#tmpd-f-ele").value = $("#tmpd-f-water").value = ""; $("#tmpd-f-mode").value = "and";
  $("#tmpd-filter-search").value = ""; tmpdRender();
});
// RJ 2026-10-11 "let's focus on this accounts for now": pasted account list,
// count shown live, remembered per browser so the focus list survives a reload.
function tmpdAccountCount() {
  const n = new Set($("#tmpd-account").value.split(/[\s,;]+/).filter((t) => /^\w+$/.test(t) && t.toLowerCase() !== "account")).size;
  $("#tmpd-account-count").textContent = n ? `${n} account(s)` : "";
  try { localStorage.setItem("tmpd-accounts", $("#tmpd-account").value); } catch (e) { /* ignore */ }
}
try { $("#tmpd-account").value = localStorage.getItem("tmpd-accounts") || ""; } catch (e) { /* ignore */ }
tmpdAccountCount();
$("#tmpd-account").addEventListener("input", tmpdAccountCount);
$("#tmpd-detect-btn").addEventListener("click", async () => {
  const btn = $("#tmpd-detect-btn");
  btn.disabled = true;
  $("#tmpd-summary").textContent = "Loading… (can take a few minutes for all accounts)";
  try {
    const data = await api("/api/temp-dashboard/detect", {
      method: "POST", body: { billing_period: Number($("#tmpd-bp").value) || 10000000237, account: $("#tmpd-account").value.trim() || null },
    });
    tmpdRows = data.rows || [];
    if (data.requested_accounts > 1) tmpdKpi = null;   // focus list: show every pasted account
    $("#tmpd-filter-row").hidden = false;
    $("#tmpd-export-btn").disabled = $("#tmpd-copy-btn").disabled = tmpdRows.length === 0;
    const nf = data.not_found || [];
    $("#tmpd-summary").textContent = `${data.count.toLocaleString()} account(s)` +
      (data.requested_accounts ? ` of ${data.requested_accounts.toLocaleString()} pasted` : "") +
      `, ${data.with_any_reading.toLocaleString()} with a reading in period ${data.billing_period} - ${(data.elapsed_ms / 1000).toFixed(1)}s.` +
      (nf.length ? ` Not found / September amount not 0 (${nf.length}): ${nf.slice(0, 20).join(", ")}${nf.length > 20 ? "…" : ""}` : "");
    tmpdRender();
  } catch (err) {
    $("#tmpd-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#tmpd-copy-btn").addEventListener("click", async () => {
  const rows = tmpdVisible();
  try { await navigator.clipboard.writeText(rows.map((r) => r.account).join("\n")); showToast(`Copied ${rows.length.toLocaleString()} account(s).`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#tmpd-export-btn").addEventListener("click", () => {
  const rows = tmpdVisible();
  if (!rows.length) return;
  const keys = TMPD_COLUMNS.map((c) => c.key).concat(["id_payment_form"]);
  const lines = [keys.map((k) => k.toUpperCase()).join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = `temp_dashboard_${$("#tmpd-bp").value}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Temp Dashboard tabs + tab 2 "SANITARY not Match Water Status" (RJ 2026-10-12) ----
// See temp_dashboard.build_sanitary_mismatch_query. One row per not-billed
// Sanitary item; Mismatch = no Billed Sanitary item in its INI/END group.
$$(".da-subnav-btn[data-tmpd-sub]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.tmpdSub;
    $$(".da-subnav-btn[data-tmpd-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    $$(".da-subpage[data-tmpd-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.tmpdSub === sub));
    if (sub === "sanitary" && !tsanLoaded) $("#tsan-detect-btn").click();
    if (sub === "wsstatus" && !twsLoaded) $("#tws-detect-btn").click();
    if (sub === "ddi" && !tddiLoaded) $("#tddi-detect-btn").click();
    if (sub === "rccslist" && !trlLoaded) trlLoadDefault().then(() => $("#trl-detect-btn").click());
    if (sub === "sanlbd" && !tslbLoaded) $("#tslb-detect-btn").click();
    if (sub === "duprccs" && !tdrLoaded) $("#tdr-detect-btn").click();
  });
});

// ---- RJ 2026-10-25: Temp Dashboard tab "Duplicate RCCS" (campaign vs non-campaign) ----------
let tdrRows = [], tdrLoaded = false, tdrF = { kpi: null, kind: null, status: null };
const TDR_ROLE_KPI = { "CAMPAIGN": "complete", "CAMPAIGN (older request)": "case0", "NON-CAMPAIGN": "missing" };
// pair kind per RCCS reference = which roles share it
function tdrKinds(rows) {
  const by = new Map();
  rows.forEach((r) => { const s = by.get(r.rccs) || new Set(); s.add(r.rccs_role); by.set(r.rccs, s); });
  rows.forEach((r) => {
    const s = by.get(r.rccs);
    r._kind = s.has("NON-CAMPAIGN") ? "Campaign vs Non-campaign"
      : s.has("CAMPAIGN (older request)") ? "Campaign vs older campaign request"
      : "Campaign on 2+ accounts";
  });
}
const TDR_KPI = { main: (r) => r.rccs_role !== "NON-CAMPAIGN", dup: (r) => r.rccs_role === "NON-CAMPAIGN" };
function tdrMatch(r, skip) {
  if (skip !== "kpi" && tdrF.kpi && !TDR_KPI[tdrF.kpi](r)) return false;
  if (skip !== "kind" && tdrF.kind && r._kind !== tdrF.kind) return false;
  if (skip !== "status" && tdrF.status && (r.rccs_status_en || r.rccs_status) !== tdrF.status) return false;
  const q = ($("#tdr-filter-search").value || "").trim().toLowerCase();
  if (q && ![r.rccs, r.account, r.id_complaint, r.account_latest_campaign_rccs].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
  return true;
}
const TDR_COLS = [["rccs", "RCCS", "mono"], ["n_complaints", "# complaints", "num"], ["rccs_role", "Role", "role"], ["account", "Account", "mono"],
  ["id_complaint", "ID_COMPLAINT", "mono"], ["rccs_date", "RCCS created", "dt"], ["rccs_updated", "RCCS updated", "dt"], ["req_date", "Campaign request date", "dt"],
  ["rccs_status_en", "RCCS status", "status"], ["rccs_type", "RCCS type"], ["cod_origin", "Origin"], ["update_user", "Updated by"],
  ["account_latest_campaign_rccs", "Account's latest campaign RCCS", "mono"], ["account_latest_req_date", "Latest request date", "dt"]];
function tdrRender() {
  const base = tdrRows.filter((r) => tdrMatch(r, "kpi"));
  const refs = (rows) => new Set(rows.map((r) => r.rccs)).size;
  // RJ 2026-10-25 (later): "the main rccs is the campaign, but the duplicating should be non campaign"
  const cards = [
    [null, "total", "🔁", "Duplicate RCCS", refs(base), `${base.length.toLocaleString()} complaint(s) · ${new Set(base.map((r) => r.account)).size.toLocaleString()} account(s)`],
    ["main", "complete", "⭐", "Main (campaign) complaints", base.filter(TDR_KPI.main).length, "RCCS from the campaign request"],
    ["dup", "missing", "⚠", "Duplicates (non-campaign)", base.filter(TDR_KPI.dup).length, "same RCCS, not from the campaign"],
  ];
  $("#tdr-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v, sub]) =>
    `<div class="rbo-kpi${f && tdrF.kpi === f ? " is-active" : ""}" data-kpi="${kpi}" data-tdr-kpi="${f || ""}" title="${escapeHtml(label)} - click to filter, click again to clear">` +
    `<span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span>` +
    `<span class="rbo-kpi-value">${v.toLocaleString()}</span><span class="rbo-sub">${escapeHtml(sub)}</span></div>`).join("");
  const cardsOf = (rows, keyFn, attr, active, kpiFn) => {
    const m = new Map(); rows.forEach((r) => { const k = keyFn(r); const o = m.get(k) || { n: 0, refs: new Set() }; o.n++; o.refs.add(r.rccs); m.set(k, o); });
    return `<div class="fbc-beh-cards">${[...m.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, o]) =>
      `<button type="button" class="fbc-beh-card${active === k ? " is-active" : ""}" data-kpi="${kpiFn(k)}" ${attr}="${escapeHtml(k)}">` +
      `<span class="fbc-beh-name">${escapeHtml(k)}</span><span class="fbc-beh-pct">${o.refs.size.toLocaleString()}</span>` +
      `<span class="fbc-beh-sub">RCCS · ${o.n.toLocaleString()} complaint(s)</span></button>`).join("") || "<span class='hint-text'>-</span>"}</div>`;
  };
  $("#tdr-kind").innerHTML = cardsOf(tdrRows.filter((r) => tdrMatch(r, "kind")), (r) => r._kind, "data-tdr-kind", tdrF.kind,
    (k) => (/Non-campaign/.test(k) ? "missing" : /older/.test(k) ? "case0" : "services"));
  $("#tdr-status").innerHTML = cardsOf(tdrRows.filter((r) => tdrMatch(r, "status")), (r) => r.rccs_status_en || r.rccs_status || "?", "data-tdr-status", tdrF.status,
    (k) => (/cancel/i.test(k) ? "missing" : /solved|resolved|approved/i.test(k) ? "complete" : "case0"));
  $("#tdr-table thead tr").innerHTML = TDR_COLS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  const vis = tdrRows.filter((r) => tdrMatch(r));
  let prev = null, band = 0;
  $("#tdr-table tbody").innerHTML = vis.map((r) => {
    if (r.rccs !== prev) { band ^= 1; prev = r.rccs; }   // alternate shading per RCCS group
    return `<tr${r.rccs_role === "NON-CAMPAIGN" ? ' class="kpi-tint" data-kpi="missing"' : ""}${band ? ' style="background:var(--surface-2, rgba(127,127,127,.06))"' : ""}>` + TDR_COLS.map(([k, , kind]) => {
      const v = r[k] ?? "";
      if (kind === "dt") return `<td>${escapeHtml(String(v).slice(0, 19))}</td>`;
      if (kind === "role") return `<td><span class="rbo-pill" data-kpi="${TDR_ROLE_KPI[v] || "services"}">${escapeHtml(v === "NON-CAMPAIGN" ? "DUPLICATE (non-campaign)" : `MAIN (${v.toLowerCase()})`)}</span></td>`;
      if (kind === "status") return `<td>${escapeHtml(String(v || r.rccs_status || ""))} <small class="hint-text">${escapeHtml(r.rccs_status || "")}</small></td>`;
      return `<td${kind === "num" ? ' class="hx-num"' : kind === "mono" ? ' class="hx-mono"' : ""}>${escapeHtml(String(v))}</td>`;
    }).join("") + "</tr>";
  }).join("") || `<tr><td colspan="${TDR_COLS.length}" class="hint-text">No rows match.</td></tr>`;
  $("#tdr-filtered-count").textContent = `${vis.length.toLocaleString()} of ${tdrRows.length.toLocaleString()} complaints · ${refs(vis).toLocaleString()} RCCS`;
  $("#tdr-active-filters").textContent = [tdrF.kpi ? `KPI: ${tdrF.kpi}` : "", tdrF.kind ? `Kind: ${tdrF.kind}` : "", tdrF.status ? `Status: ${tdrF.status}` : ""].filter(Boolean).join(" · ");
  $("#tdr-copy-btn").disabled = $("#tdr-export-btn").disabled = vis.length === 0;
}
$("#tdr-dash").addEventListener("click", (e) => {
  const k = e.target.closest("[data-tdr-kpi]");
  if (k) { const f = k.dataset.tdrKpi || null; tdrF.kpi = !f || tdrF.kpi === f ? null : f; tdrRender(); return; }
  for (const [attr, key] of [["data-tdr-kind", "kind"], ["data-tdr-status", "status"]]) {
    const t = e.target.closest(`[${attr}]`);
    if (t) { const v = t.getAttribute(attr); tdrF[key] = tdrF[key] === v ? null : v; tdrRender(); return; }
  }
});
$("#tdr-filter-search").addEventListener("input", () => tdrRender());
$("#tdr-clear-btn").addEventListener("click", () => { tdrF = { kpi: null, kind: null, status: null }; $("#tdr-filter-search").value = ""; tdrRender(); });
$("#tdr-detect-btn").addEventListener("click", async () => {
  const btn = $("#tdr-detect-btn");
  btn.disabled = true; tdrLoaded = true;
  $("#tdr-summary").textContent = "Loading… (~20s)";
  try {
    const data = await api("/api/temp-dashboard/duplicate-rccs", { method: "POST" });
    tdrRows = data.rows || [];
    tdrKinds(tdrRows);
    $("#tdr-dash").hidden = false; $("#tdr-filter-row").hidden = false;
    $("#tdr-summary").textContent = `${new Set(tdrRows.map((r) => r.rccs)).size.toLocaleString()} campaign RCCS reference(s) also used by a non-campaign complaint (${data.count.toLocaleString()} complaints) - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    tdrRender();
  } catch (err) {
    $("#tdr-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#tdr-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText([...new Set(tdrRows.filter((r) => tdrMatch(r)).map((r) => r.rccs))].join("\n")); showToast("RCCS copied."); } catch { showToast("Copy failed.", true); }
});
$("#tdr-export-btn").addEventListener("click", () => {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const keys = TDR_COLS.map(([k]) => k).concat(["rccs_status", "_kind"]);
  const csv = [keys.map((k) => (k === "_kind" ? "PAIR_KIND" : k.toUpperCase())).join(",")].concat(tdrRows.filter((r) => tdrMatch(r)).map((r) => keys.map((k) => q(r[k])).join(","))).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `duplicate_rccs_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

// ---- RJ 2026-10-24: Temp Dashboard tab "Sanitary: last bill date > billing date" ----------
let tslbRows = [], tslbLoaded = false, tslbF = { kpi: null, status: null, bp: null };
const tslbNum = (v) => { const n = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const tslbMoney = (v) => v.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const tslbStatus = (r) => r.bill_status || r.billing_status || "?";
const tslbBp = (r) => r.billing_period || r.id_billing_period || "?";
const TSLB_KPI = { pending: (r) => tslbNum(r.pending_amount) !== 0, settled: (r) => tslbNum(r.pending_amount) === 0, negative: (r) => tslbNum(r.bill_amount) < 0 };
function tslbMatch(r, skip) {
  if (skip !== "kpi" && tslbF.kpi && !TSLB_KPI[tslbF.kpi](r)) return false;
  if (skip !== "status" && tslbF.status && tslbStatus(r) !== tslbF.status) return false;
  if (skip !== "bp" && tslbF.bp && tslbBp(r) !== tslbF.bp) return false;
  const q = ($("#tslb-filter-search").value || "").trim().toLowerCase();
  if (q && ![r.account, r.niss, r.id_bill, r.bill_number].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
  return true;
}
const TSLB_COLS = [["account", "Account", "mono"], ["niss", "NISS", "mono"], ["id_bill", "ID_BILL", "mono"], ["bill_number", "Bill number", "mono"],
  ["bill_status", "Status", "status"], ["billing_period", "Billing period"], ["billing_date", "Billing date", "date"],
  ["last_billing_date", "Last billing date", "date"], ["days_after", "Days after", "num"], ["bill_amount", "Bill amount", "money"],
  ["pending_amount", "Pending amount", "money"], ["bill_type", "Bill type"]];
function tslbRender() {
  const base = tslbRows.filter((r) => tslbMatch(r, "kpi"));
  const sum = (rows, k) => rows.reduce((s, r) => s + tslbNum(r[k]), 0);
  const acc = (rows) => new Set(rows.map((r) => r.account)).size;
  const cards = [
    [null, "total", "🧾", "Sanitary bills", base.length, `${acc(base).toLocaleString()} account(s) · amount ${tslbMoney(sum(base, "bill_amount"))}`],
    ["pending", "missing", "⏳", "With a pending amount", base.filter(TSLB_KPI.pending).length, `pending ${tslbMoney(sum(base, "pending_amount"))}`],
    ["settled", "complete", "✅", "Nothing pending", base.filter(TSLB_KPI.settled).length, ""],
    ["negative", "case0", "➖", "Negative bill amount", base.filter(TSLB_KPI.negative).length, "credit bills"],
  ];
  $("#tslb-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v, sub]) =>
    `<div class="rbo-kpi${f && tslbF.kpi === f ? " is-active" : ""}" data-kpi="${kpi}" data-tslb-kpi="${f || ""}" title="${escapeHtml(label)} - click to filter, click again to clear">` +
    `<span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span>` +
    `<span class="rbo-kpi-value">${v.toLocaleString()}</span><span class="rbo-sub">${escapeHtml(sub)}</span></div>`).join("");
  const cardsOf = (rows, keyFn, attr, active) => {
    const m = new Map(); rows.forEach((r) => { const k = keyFn(r); const o = m.get(k) || { n: 0, a: 0, p: 0 }; o.n++; o.a += tslbNum(r.bill_amount); o.p += tslbNum(r.pending_amount); m.set(k, o); });
    return `<div class="fbc-beh-cards">${[...m.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, o]) =>
      `<button type="button" class="fbc-beh-card${active === k ? " is-active" : ""}" data-kpi="${/cancel|rebill/i.test(k) ? "missing" : "services"}" ${attr}="${escapeHtml(k)}">` +
      `<span class="fbc-beh-name">${escapeHtml(k)}</span><span class="fbc-beh-pct">${o.n.toLocaleString()}</span>` +
      `<span class="fbc-beh-sub">amount ${tslbMoney(o.a)} · pending ${tslbMoney(o.p)}</span></button>`).join("") || "<span class='hint-text'>-</span>"}</div>`;
  };
  $("#tslb-status").innerHTML = cardsOf(tslbRows.filter((r) => tslbMatch(r, "status")), tslbStatus, "data-tslb-status", tslbF.status);
  $("#tslb-bp").innerHTML = cardsOf(tslbRows.filter((r) => tslbMatch(r, "bp")), tslbBp, "data-tslb-bp", tslbF.bp);
  $("#tslb-table thead tr").innerHTML = TSLB_COLS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  const vis = tslbRows.filter((r) => tslbMatch(r));
  $("#tslb-table tbody").innerHTML = vis.map((r) => `<tr${TSLB_KPI.pending(r) ? ' class="kpi-tint" data-kpi="pending"' : ""}>` + TSLB_COLS.map(([k, , kind]) => {
    const raw = k === "bill_status" ? tslbStatus(r) : r[k];
    if (kind === "date") return `<td>${escapeHtml(String(raw ?? "").slice(0, 10))}</td>`;
    if (kind === "money") return `<td class="hx-num">${raw === "" || raw == null ? "" : tslbMoney(tslbNum(raw))}</td>`;
    if (kind === "status") return `<td><span class="rbo-pill" data-kpi="${/cancel|rebill/i.test(raw) ? "missing" : "complete"}">${escapeHtml(String(raw))}</span> <small class="hint-text">${escapeHtml(r.billing_status || "")}</small></td>`;
    return `<td${kind === "num" ? ' class="hx-num"' : kind === "mono" ? ' class="hx-mono"' : ""}>${escapeHtml(String(raw ?? ""))}</td>`;
  }).join("") + "</tr>").join("") || `<tr><td colspan="${TSLB_COLS.length}" class="hint-text">No bills match.</td></tr>`;
  $("#tslb-filtered-count").textContent = `${vis.length.toLocaleString()} of ${tslbRows.length.toLocaleString()} bills · amount ${tslbMoney(sum(vis, "bill_amount"))} · pending ${tslbMoney(sum(vis, "pending_amount"))}`;
  $("#tslb-active-filters").textContent = [tslbF.kpi ? `KPI: ${tslbF.kpi}` : "", tslbF.status ? `Status: ${tslbF.status}` : "", tslbF.bp ? `Period: ${tslbF.bp}` : ""].filter(Boolean).join(" · ");
  $("#tslb-copy-btn").disabled = $("#tslb-export-btn").disabled = vis.length === 0;
}
$("#tslb-dash").addEventListener("click", (e) => {
  const k = e.target.closest("[data-tslb-kpi]");
  if (k) { const f = k.dataset.tslbKpi || null; tslbF.kpi = !f || tslbF.kpi === f ? null : f; tslbRender(); return; }
  for (const [attr, key] of [["data-tslb-status", "status"], ["data-tslb-bp", "bp"]]) {
    const t = e.target.closest(`[${attr}]`);
    if (t) { const v = t.getAttribute(attr); tslbF[key] = tslbF[key] === v ? null : v; tslbRender(); return; }
  }
});
$("#tslb-filter-search").addEventListener("input", () => tslbRender());
$("#tslb-clear-btn").addEventListener("click", () => { tslbF = { kpi: null, status: null, bp: null }; $("#tslb-filter-search").value = ""; tslbRender(); });
$("#tslb-detect-btn").addEventListener("click", async () => {
  const btn = $("#tslb-detect-btn");
  btn.disabled = true; tslbLoaded = true;
  $("#tslb-summary").textContent = "Loading…";
  try {
    const data = await api("/api/temp-dashboard/sanitary-last-bill-date", { method: "POST" });
    tslbRows = data.rows || [];
    $("#tslb-dash").hidden = false; $("#tslb-filter-row").hidden = false;
    $("#tslb-summary").textContent = `${data.count.toLocaleString()} Sanitary bill(s) with LAST_BILLING_DATE after BILLING_DATE - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    tslbRender();
  } catch (err) {
    $("#tslb-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#tslb-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText([...new Set(tslbRows.filter((r) => tslbMatch(r)).map((r) => r.account))].join("\n")); showToast("Accounts copied."); } catch { showToast("Copy failed.", true); }
});
$("#tslb-export-btn").addEventListener("click", () => {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const keys = TSLB_COLS.map(([k]) => k).concat(["billing_status", "id_billing_period"]);
  const csv = [keys.map((k) => k.toUpperCase()).join(",")].concat(tslbRows.filter((r) => tslbMatch(r)).map((r) => keys.map((k) => q(r[k])).join(","))).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `sanitary_last_bill_date_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

// ---- RJ 2026-10-22: Temp Dashboard tab 6 "RCCS list check" --------------------------
// "use rccs and account, give me the id_complaint, status, id_wallet" + "add for me the
// wallet amount and generate a temp dashboard". Pasted rows -> /api/temp-dashboard/rccs-list
// (one result row per pasted row, same order). KPI cards / matrix / behaviour bars filter.
let trlRows = [], trlLoaded = false, trlF = { kpi: null, status: null, group: null, beh: null };
const TRL_COLUMNS = [
  ["n", "#"], ["rccs", "RCCS"], ["account", "Account"], ["group", "Comment"], ["id_complaint", "ID_COMPLAINT"],
  ["status_en", "Status"], ["status_code", "Status code"], ["complaint_type", "Type"], ["id_payment_form", "Payment form"],
  ["id_wallet", "ID_WALLET"], ["wallet_amount", "Wallet amount"], ["behaviour_desc", "Behaviour"], ["note", "Note"],
];
const trlNum = (v) => { const n = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const trlMoney = (v) => v.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const trlStatus = (r) => r.status_en || (r.id_complaint ? r.status_code : "Not found");
const trlBeh = (r) => (r.cod_behaviour ? `${r.behaviour_desc || r.cod_behaviour}` : "No wallet");
const TRL_KPI = {
  all: () => true,
  matched: (r) => !!r.id_complaint,
  notfound: (r) => !r.id_complaint,
  wallet: (r) => !!r.id_wallet,
  nowallet: (r) => !!r.id_complaint && !r.id_wallet,
  dup: (r) => trlDupKeys.has(`${r.rccs}|${r.account}`),
};
let trlDupKeys = new Set();
async function trlLoadDefault() {
  if ($("#trl-input").value.trim()) return;
  try { const t = await (await fetch("/data/rccs_list_default.txt", { cache: "no-store" })).text(); $("#trl-input").value = t.trim(); } catch (_) { /* paste manually */ }
}
function trlMatch(r, skip) {
  const sk = (k) => skip === k || (Array.isArray(skip) && skip.includes(k));
  if (!sk("kpi") && trlF.kpi && !TRL_KPI[trlF.kpi](r)) return false;
  if (!sk("status") && trlF.status && trlStatus(r) !== trlF.status) return false;
  if (!sk("group") && trlF.group && (r.group || "(none)") !== trlF.group) return false;
  if (!sk("beh") && trlF.beh && trlBeh(r) !== trlF.beh) return false;
  const q = ($("#trl-filter-search").value || "").trim().toLowerCase();
  if (q && ![r.rccs, r.account, r.id_complaint, r.id_wallet, r.id_payment_form].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
  return true;
}
const trlVisible = () => trlRows.filter((r) => trlMatch(r));
function trlRender() {
  const base = trlRows.filter((r) => trlMatch(r, "kpi"));
  const amt = (rows) => rows.reduce((s, r) => s + trlNum(r.wallet_amount), 0);
  const cards = [
    ["all", "total", "📋", "Rows in the list", base.length, ""],
    ["matched", "complete", "✅", "RCCS matched", base.filter(TRL_KPI.matched).length, ""],
    ["notfound", "missing", "❓", "Not found", base.filter(TRL_KPI.notfound).length, ""],
    ["wallet", "services", "👛", "With a wallet", base.filter(TRL_KPI.wallet).length, `amount ${trlMoney(amt(base.filter(TRL_KPI.wallet)))}`],
    ["nowallet", "pending", "🚫", "Matched, no wallet", base.filter(TRL_KPI.nowallet).length, ""],
    ["dup", "case0", "🔁", "Duplicate rows in list", base.filter(TRL_KPI.dup).length, "same RCCS + account twice"],
  ];
  $("#trl-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v, sub]) =>
    `<div class="kpi-card kpi-card-clickable${(trlF.kpi || "all") === f ? " is-active" : ""}" data-kpi="${kpi}" data-trl-kpi="${f}" title="Click to filter">` +
    `<div class="kpi-value">${v.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${label}</div>` +
    (sub ? `<div class="hint-text" style="font-size:11px;">${escapeHtml(sub)}</div>` : "") + `</div>`).join("") +
    `<div class="kpi-card" data-kpi="services"><div class="kpi-value">${trlMoney(amt(base))}</div><div class="kpi-label"><span class="kpi-card-icon">💰</span>Total wallet amount</div></div>`;
  // status x comment matrix (rows + wallet amount), cells filter
  const mRows = trlRows.filter((r) => trlMatch(r, ["status", "group"]));
  const statuses = [...new Set(mRows.map(trlStatus))].sort();
  const groups = [...new Set(mRows.map((r) => r.group || "(none)"))];
  const cell = (s, g) => { const rs = mRows.filter((r) => trlStatus(r) === s && (r.group || "(none)") === g); return rs.length ? `<b>${rs.length}</b><br><small>${trlMoney(amt(rs))}</small>` : "<span class='hint-text'>-</span>"; };
  const sKpi = (s) => (/cancel/i.test(s) ? "missing" : /not found/i.test(s) ? "case0" : "complete");
  $("#trl-matrix").innerHTML = `<table class="data-grid trl-matrix"><thead><tr><th>Status</th>${groups.map((g) => `<th class="trl-click${trlF.group === g ? " is-active" : ""}" data-trl-group="${escapeHtml(g)}">${escapeHtml(g)}</th>`).join("")}<th>Total</th></tr></thead><tbody>` +
    statuses.map((s) => { const rs = mRows.filter((r) => trlStatus(r) === s); return `<tr><td class="trl-click${trlF.status === s ? " is-active" : ""}" data-trl-status="${escapeHtml(s)}"><span class="rbo-pill" data-kpi="${sKpi(s)}">${escapeHtml(s)}</span></td>` +
      groups.map((g) => `<td class="hx-num">${cell(s, g)}</td>`).join("") + `<td class="hx-num"><b>${rs.length}</b><br><small>${trlMoney(amt(rs))}</small></td></tr>`; }).join("") + "</tbody></table>";
  // behaviour bars
  const bRows = trlRows.filter((r) => trlMatch(r, "beh"));
  const bMap = new Map(); bRows.forEach((r) => { const k = trlBeh(r); const o = bMap.get(k) || { n: 0, a: 0 }; o.n++; o.a += trlNum(r.wallet_amount); bMap.set(k, o); });
  const bTot = Math.max(1, bRows.length);
  const bKpi = (k) => (/Freeze/.test(k) ? "missing" : /Oustanding|Outstanding/.test(k) ? "pending" : /No wallet/.test(k) ? "case0" : "complete");
  $("#trl-beh").innerHTML = [...bMap.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, o]) =>
    `<button type="button" class="fbc-beh-card${trlF.beh === k ? " is-active" : ""}" data-kpi="${bKpi(k)}" data-trl-beh="${escapeHtml(k)}" style="width:100%;margin-bottom:6px;">` +
    `<span class="fbc-beh-name">${escapeHtml(k)}</span><span class="fbc-beh-pct">${(100 * o.n / bTot).toFixed(1)}%</span>` +
    `<span class="fbc-beh-sub">${o.n.toLocaleString()} row(s) · amount ${trlMoney(o.a)}</span></button>`).join("") || "<span class='hint-text'>No rows.</span>";
  // table
  $("#trl-table thead tr").innerHTML = TRL_COLUMNS.map(([, l]) => `<th>${l}</th>`).join("");
  const vis = trlVisible();
  $("#trl-table tbody").innerHTML = vis.map((r) => {
    const tint = !r.id_complaint ? "missing" : !r.id_wallet ? "pending" : "";
    return `<tr${tint ? ` class="kpi-tint" data-kpi="${tint}"` : ""}>` + TRL_COLUMNS.map(([k]) => {
      let v = r[k] ?? "";
      if (k === "wallet_amount") return `<td class="hx-num">${v === "" ? "" : trlMoney(trlNum(v))}</td>`;
      if (k === "status_en" && r.id_complaint) return `<td><span class="rbo-pill" data-kpi="${sKpi(String(v))}">${escapeHtml(String(v))}</span></td>`;
      if (k === "note" && v) return `<td style="color:#dc2626;font-weight:600">⚠ ${escapeHtml(String(v))}</td>`;
      return `<td${/^(rccs|account|id_)/.test(k) ? ' class="hx-mono"' : ""}>${escapeHtml(String(v))}</td>`;
    }).join("") + "</tr>";
  }).join("") || `<tr><td colspan="${TRL_COLUMNS.length}" class="hint-text">No rows match.</td></tr>`;
  $("#trl-filtered-count").textContent = `${vis.length.toLocaleString()} of ${trlRows.length.toLocaleString()} rows shown · wallet amount ${trlMoney(amt(vis))}`;
  const act = [trlF.kpi && trlF.kpi !== "all" ? `KPI: ${trlF.kpi}` : "", trlF.status ? `Status: ${trlF.status}` : "", trlF.group ? `Comment: ${trlF.group}` : "", trlF.beh ? `Behaviour: ${trlF.beh}` : ""].filter(Boolean);
  $("#trl-active-filters").textContent = act.length ? `Filters: ${act.join(" · ")} (click again to clear)` : "";
  $("#trl-copy-btn").disabled = $("#trl-export-btn").disabled = vis.length === 0;
}
$("#trl-dash").addEventListener("click", (e) => {
  const k = e.target.closest("[data-trl-kpi]");
  if (k) { const f = k.dataset.trlKpi; trlF.kpi = f === "all" || trlF.kpi === f ? null : f; trlRender(); return; }
  for (const [attr, key] of [["data-trl-status", "status"], ["data-trl-group", "group"], ["data-trl-beh", "beh"]]) {
    const t = e.target.closest(`[${attr}]`);
    if (t) { const v = t.getAttribute(attr); trlF[key] = trlF[key] === v ? null : v; trlRender(); return; }
  }
});
$("#trl-filter-search").addEventListener("input", () => trlRender());
$("#trl-reset-btn").addEventListener("click", async () => { $("#trl-input").value = ""; await trlLoadDefault(); });
$("#trl-detect-btn").addEventListener("click", async () => {
  const btn = $("#trl-detect-btn");
  btn.disabled = true; trlLoaded = true;
  $("#trl-summary").textContent = "Checking…";
  try {
    await trlLoadDefault();
    const data = await api("/api/temp-dashboard/rccs-list", { method: "POST", body: { text: $("#trl-input").value } });
    trlRows = data.rows || [];
    const cnt = new Map(); trlRows.forEach((r) => { const k = `${r.rccs}|${r.account}`; cnt.set(k, (cnt.get(k) || 0) + 1); });
    trlDupKeys = new Set([...cnt.entries()].filter(([, n]) => n > 1).map(([k]) => k));
    trlF = { kpi: null, status: null, group: null, beh: null };
    $("#trl-dash").hidden = false; $("#trl-filter-row").hidden = false;
    $("#trl-summary").textContent = `${trlRows.length.toLocaleString()} pasted row(s) checked - one result row per pasted row, same order - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    trlRender();
  } catch (err) {
    $("#trl-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#trl-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(trlVisible().map((r) => r.account).join("\n")); showToast("Accounts copied."); } catch { showToast("Copy failed.", true); }
});
$("#trl-export-btn").addEventListener("click", () => {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const keys = TRL_COLUMNS.map(([k]) => k).concat(["cod_behaviour"]);
  const csv = [keys.map((k) => k.toUpperCase()).join(",")].concat(trlVisible().map((r) => keys.map((k) => q(r[k])).join(","))).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `rccs_list_check_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
let tsanRows = [], tsanKpi = null, tsanLoaded = false, tsanSortKey = null, tsanSortDir = 1;
const TSAN_COLUMNS = [
  { key: "mismatch", label: "Mismatch" },
  { key: "san_niss", label: "Sanitary NISS" },
  { key: "account", label: "Account" },
  { key: "ini_date", label: "INI date" },
  { key: "end_date", label: "END date" },
  { key: "san_id_item_to_bill", label: "Sanitary ITB" },
  { key: "san_status_name", label: "Sanitary status" },
  { key: "group_count", label: "Items same dates" },
  { key: "group_items", label: "Group items (ITB:status)" },
  { key: "san_id_billing_service", label: "Sanitary billing svc" },
  { key: "water_niss", label: "Water NISS" },
  { key: "water_id_item_to_bill", label: "Water ITB (Billed)" },
  { key: "water_id_bill", label: "Water bill" },
  { key: "water_id_billing_service", label: "Water billing svc" },
  { key: "readings", label: "Readings" },
];
const TSAN_PRED = {
  mismatch: (r) => r.mismatch === "YES",
  twin: (r) => r.mismatch !== "YES",
};
function tsanVisible() {
  const toks = [...new Set($("#tsan-filter-search").value.toLowerCase().split(/[\s,;]+/).filter((t) => t && t !== "account" && t !== "niss"))];
  const set = toks.length > 1 ? new Set(toks) : null;
  const q = toks.length === 1 ? toks[0] : "";
  const keysOf = (r) => [r.san_niss, r.account, r.water_niss, r.san_id_item_to_bill].map((v) => String(v ?? "").toLowerCase());
  let rows = tsanRows.filter((r) => {
    if (tsanKpi && TSAN_PRED[tsanKpi] && !TSAN_PRED[tsanKpi](r)) return false;
    if (tsanKpi && tsanKpi.startsWith("st:") && r.san_status !== tsanKpi.slice(3)) return false;
    if (set) return keysOf(r).some((k) => set.has(k));
    return !q || keysOf(r).some((k) => k.includes(q)) || String(r.water_id_item_to_bill ?? "").includes(q);
  });
  $("#tsan-filter-search-count").textContent = set ? `${toks.length} values pasted` : "";
  if (tsanSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[tsanSortKey], b[tsanSortKey], tsanSortDir));
  return rows;
}
function tsanRender() {
  const byStatus = {};
  tsanRows.forEach((r) => { byStatus[r.san_status] = byStatus[r.san_status] || { n: 0, name: r.san_status_name }; byStatus[r.san_status].n++; });
  const stKpi = { STTOBILL00: "stuck", STTOBILL01: "pending", STTOBILL04: "services", STTOBILL05: "electricity" };
  const cards = [
    [null, "total", "📋", "All Anomalous Sanitary items", tsanRows.length],
    ["mismatch", "missing", "🚨", "Mismatch - Sanitary never billed", tsanRows.filter(TSAN_PRED.mismatch).length],
    ["twin", "complete", "✅", "A Sanitary twin is billed", tsanRows.filter(TSAN_PRED.twin).length],
  ].concat(Object.keys(byStatus).sort().map((s) => [`st:${s}`, stKpi[s] || "water", "🏷", `${byStatus[s].name} (${s})`, byStatus[s].n]));
  $("#tsan-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v]) =>
    `<div class="kpi-card kpi-card-clickable${(f === null ? !tsanKpi : tsanKpi === f) ? " is-active" : ""}" data-kpi="${kpi}" data-tsan-filter="${f ?? ""}" title="Click to filter">` +
    `<div class="kpi-value">${v.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${escapeHtml(label)}</div></div>`).join("");
  const head = $("#tsan-table thead tr");
  head.innerHTML = TSAN_COLUMNS.map((c) => `<th class="stats-table-th-sortable" data-sort="${c.key}">${c.label}${tsanSortKey === c.key ? `<span class="stats-table-sort-arrow">${tsanSortDir === 1 ? "▲" : "▼"}</span>` : ""}</th>`).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    tsanSortDir = tsanSortKey === th.dataset.sort ? -tsanSortDir : 1; tsanSortKey = th.dataset.sort; tsanRender();
  }));
  const rows = tsanVisible();
  const shown = rows.slice(0, 2000);
  const cell = (r, k) => {
    const v = r[k] ?? "";
    if (k === "mismatch") return v === "YES" ? "<b>🚨 YES</b>" : "no";
    if (k === "ini_date" || k === "end_date") return escapeHtml(String(v).slice(0, 10));
    return escapeHtml(String(v));
  };
  $("#tsan-table tbody").innerHTML = shown.map((r) => `<tr class="kpi-tint" data-kpi="${r.mismatch === "YES" ? "missing" : "complete"}">` +
    TSAN_COLUMNS.map((c) => `<td>${cell(r, c.key)}</td>`).join("") + "</tr>").join("") ||
    `<tr><td colspan="${TSAN_COLUMNS.length}" class="hint-text">${tsanRows.length ? "No items match." : "No items."}</td></tr>`;
  renderFilteredCount("#tsan-filtered-count", rows.length, tsanRows.length);
  if (rows.length > shown.length) $("#tsan-filtered-count").textContent += ` (table shows the first ${shown.length.toLocaleString()} - use Export / Copy for all)`;
}
$("#tsan-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-tsan-filter]");
  if (!c) return;
  const f = c.dataset.tsanFilter || null;
  tsanKpi = tsanKpi === f ? null : f;
  tsanRender();
});
$("#tsan-filter-search").addEventListener("input", tsanRender);
$("#tsan-detect-btn").addEventListener("click", async () => {
  const btn = $("#tsan-detect-btn");
  btn.disabled = true; tsanLoaded = true;
  $("#tsan-summary").textContent = "Loading…";
  try {
    const data = await api("/api/temp-dashboard/sanitary-mismatch", {
      method: "POST", body: { billing_period: Number($("#tsan-bp").value) || 10000000237 },
    });
    tsanRows = data.rows || [];
    $("#tsan-filter-row").hidden = false;
    $("#tsan-export-btn").disabled = $("#tsan-copy-btn").disabled = tsanRows.length === 0;
    $("#tsan-summary").textContent = `${data.count.toLocaleString()} Anomalous Sanitary item(s) with a Billed Water twin in period ${data.billing_period}: ` +
      `${data.mismatch.toLocaleString()} mismatch (Sanitary never billed), ${data.twin_billed.toLocaleString()} with a billed Sanitary twin - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    tsanRender();
  } catch (err) {
    $("#tsan-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#tsan-copy-btn").addEventListener("click", async () => {
  const rows = tsanVisible();
  const niss = [...new Set(rows.map((r) => r.san_niss))];
  try { await navigator.clipboard.writeText(niss.join("\n")); showToast(`Copied ${niss.length.toLocaleString()} NISS.`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#tsan-export-btn").addEventListener("click", () => {
  const rows = tsanVisible();
  if (!rows.length) return;
  const keys = TSAN_COLUMNS.map((c) => c.key).concat(["san_status", "san_billed_in_group", "id_billing_period"]);
  const lines = [keys.map((k) => k.toUpperCase()).join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = `sanitary_not_match_water_${$("#tsan-bp").value}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Reading Discrepancies (RJ 2026-10-13) ----------------
// See app/core/reading_discrepancies.py. Tab 1: readings still Pending
// validation (9000STSRED) > 3 days after the reading date, last 6 months;
// update script 9000 -> 1000STSRED (Available) + IND_USAGE_TO_CAL = 1.
let rdiscRows = [], rdiscKpi = null, rdiscSortKey = null, rdiscSortDir = 1;
const rdiscSelected = new Set();
const RDISC_COLUMNS = [
  { key: "account", label: "Account" },
  { key: "supply", label: "Supply" },
  { key: "id_reading", label: "Reading" },
  { key: "read_status_name", label: "Read status" },
  { key: "billing_period", label: "Billing period" },
  { key: "reading_type_name", label: "Reading type" },
  { key: "reading_prev_date", label: "Prev date" },
  { key: "reading_date", label: "Reading date" },
  { key: "days_pending", label: "Days" },
  { key: "prev_value", label: "Prev value" },
  { key: "value", label: "Value" },
  { key: "reading_usage", label: "Reading usage" },
  { key: "ready_usage", label: "Ready usage" },
  { key: "ind_usage_to_cal", label: "Usage to cal" },
];
function rdiscVisible() {
  const toks = [...new Set($("#rdisc-filter-search").value.toLowerCase().split(/[\s,;]+/).filter((t) => t && t !== "account"))];
  const set = toks.length > 1 ? new Set(toks) : null;
  const q = toks.length === 1 ? toks[0] : "";
  const keysOf = (r) => [r.account, r.supply, r.id_reading].map((v) => String(v ?? "").toLowerCase());
  let rows = rdiscRows.filter((r) => (!rdiscKpi || (rdiscKpi.startsWith("bp:") ? r.billing_period === rdiscKpi.slice(3)
      : rdiscKpi === "old7" ? Number(r.days_pending) > 7 : true)) &&
    (set ? keysOf(r).some((k) => set.has(k)) : (!q || keysOf(r).some((k) => k.includes(q)))));
  $("#rdisc-filter-search-count").textContent = set ? `${toks.length} values pasted` : "";
  if (rdiscSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[rdiscSortKey], b[rdiscSortKey], rdiscSortDir));
  return rows;
}
function rdiscUpdateSelectionUI() {
  const n = rdiscSelected.size;
  $("#rdisc-generate-btn").disabled = n === 0;
  $("#rdisc-selection-hint").textContent = n ? `${n.toLocaleString()} reading(s) selected.` : "☝️ Check one or more rows above (or the header box for every row shown) to enable Generate.";
}
function rdiscRender() {
  const byBp = {};
  rdiscRows.forEach((r) => { byBp[r.billing_period] = (byBp[r.billing_period] || 0) + 1; });
  const bpKpis = ["pending", "stuck", "services", "electricity", "water"];
  const cards = [
    [null, "total", "📋", "Pending validation > 3 days", rdiscRows.length],
    ["old7", "missing", "⏰", "Older than 7 days", rdiscRows.filter((r) => Number(r.days_pending) > 7).length],
  ].concat(Object.keys(byBp).map((bp, i) => [`bp:${bp}`, bpKpis[i % bpKpis.length], "🗓", bp, byBp[bp]]));
  $("#rdisc-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v]) =>
    `<div class="kpi-card kpi-card-clickable${(f === null ? !rdiscKpi : rdiscKpi === f) ? " is-active" : ""}" data-kpi="${kpi}" data-rdisc-filter="${f ?? ""}" title="Click to filter">` +
    `<div class="kpi-value">${v.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${escapeHtml(label)}</div></div>`).join("");
  const rows = rdiscVisible();
  const shown = rows.slice(0, 2000);
  const allChecked = shown.length > 0 && shown.every((r) => rdiscSelected.has(String(r.id_reading)));
  const head = $("#rdisc-table thead tr");
  head.innerHTML = `<th><input type="checkbox" id="rdisc-check-all" ${allChecked ? "checked" : ""} title="Select every row shown" /></th>` +
    RDISC_COLUMNS.map((c) => `<th class="stats-table-th-sortable" data-sort="${c.key}">${c.label}${rdiscSortKey === c.key ? `<span class="stats-table-sort-arrow">${rdiscSortDir === 1 ? "▲" : "▼"}</span>` : ""}</th>`).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    rdiscSortDir = rdiscSortKey === th.dataset.sort ? -rdiscSortDir : 1; rdiscSortKey = th.dataset.sort; rdiscRender();
  }));
  $("#rdisc-check-all").addEventListener("change", (e) => {
    shown.forEach((r) => (e.target.checked ? rdiscSelected.add(String(r.id_reading)) : rdiscSelected.delete(String(r.id_reading))));
    rdiscRender();
  });
  const cell = (r, k) => {
    const v = r[k] ?? "";
    return (k === "reading_date" || k === "reading_prev_date") ? escapeHtml(String(v).slice(0, 10)) : escapeHtml(String(v));
  };
  $("#rdisc-table tbody").innerHTML = shown.map((r) => `<tr class="kpi-tint" data-kpi="${Number(r.days_pending) > 7 ? "missing" : "pending"}">` +
    `<td><input type="checkbox" data-rdisc-id="${escapeHtml(String(r.id_reading))}" ${rdiscSelected.has(String(r.id_reading)) ? "checked" : ""} /></td>` +
    RDISC_COLUMNS.map((c) => `<td>${cell(r, c.key)}</td>`).join("") + "</tr>").join("") ||
    `<tr><td colspan="${RDISC_COLUMNS.length + 1}" class="hint-text">${rdiscRows.length ? "No readings match." : "No readings."}</td></tr>`;
  renderFilteredCount("#rdisc-filtered-count", rows.length, rdiscRows.length);
  if (rows.length > shown.length) $("#rdisc-filtered-count").textContent += ` (table shows the first ${shown.length.toLocaleString()} - use Export for all)`;
  rdiscUpdateSelectionUI();
}
$("#rdisc-table").addEventListener("change", (e) => {
  const cb = e.target.closest("input[data-rdisc-id]");
  if (!cb) return;
  cb.checked ? rdiscSelected.add(cb.dataset.rdiscId) : rdiscSelected.delete(cb.dataset.rdiscId);
  rdiscUpdateSelectionUI();
});
$("#rdisc-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-rdisc-filter]");
  if (!c) return;
  const f = c.dataset.rdiscFilter || null;
  rdiscKpi = rdiscKpi === f ? null : f;
  rdiscRender();
});
$("#rdisc-filter-search").addEventListener("input", rdiscRender);
$("#rdisc-detect-btn").addEventListener("click", async () => {
  const btn = $("#rdisc-detect-btn");
  btn.disabled = true;
  $("#rdisc-summary").textContent = "Loading…";
  try {
    const data = await api("/api/reading-discrepancies/pending-validation", { method: "POST", body: {} });
    rdiscRows = data.rows || [];
    const ids = new Set(rdiscRows.map((r) => String(r.id_reading)));
    [...rdiscSelected].forEach((id) => { if (!ids.has(id)) rdiscSelected.delete(id); });
    $("#rdisc-filter-row").hidden = false;
    $("#rdisc-export-btn").disabled = $("#rdisc-copy-btn").disabled = rdiscRows.length === 0;
    $("#rdisc-summary").textContent = `${data.count.toLocaleString()} reading(s) in Pending validation with a reading date from ${data.date_from} to before ${data.date_to_exclusive} - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    rdiscRender();
  } catch (err) {
    $("#rdisc-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#rdisc-copy-btn").addEventListener("click", async () => {
  const acc = [...new Set(rdiscVisible().map((r) => r.account).filter(Boolean))];
  try { await navigator.clipboard.writeText(acc.join("\n")); showToast(`Copied ${acc.length.toLocaleString()} account(s).`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#rdisc-export-btn").addEventListener("click", () => {
  const rows = rdiscVisible();
  if (!rows.length) return;
  const keys = RDISC_COLUMNS.map((c) => c.key).concat(["read_status", "id_billing_period", "reading_type"]);
  const lines = [keys.map((k) => k.toUpperCase()).join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = "reading_pending_validation.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});
$("#rdisc-generate-btn").addEventListener("click", async () => {
  const ids = [...rdiscSelected];
  if (!ids.length) { showToast("Check one or more rows first.", true); return; }
  const btn = $("#rdisc-generate-btn");
  btn.disabled = true;
  try {
    const res = await api("/api/reading-discrepancies/generate", {
      method: "POST",
      body: { reading_ids: ids, audit_user: $("#rdisc-user").value.trim(), program: $("#rdisc-program").value.trim(), clean: $("#rdisc-clean").checked },
    });
    $("#rdisc-output").textContent = res.sql;
    sgShowRollback("rdisc", res.rollback_sql);
    $("#rdisc-gen-summary").textContent = `${res.reading_count} reading(s) -> Available (1000STSRED), IND_USAGE_TO_CAL = 1.` +
      (res.skipped ? ` ${res.skipped} selected reading(s) are no longer Pending validation and were left out.` : "");
    showToast("Update script generated.");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    rdiscUpdateSelectionUI();
  }
});
$("#rdisc-script-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#rdisc-output").textContent); showToast("Script copied to clipboard."); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#rdisc-script-download-btn").addEventListener("click", () => {
  const url = URL.createObjectURL(new Blob([$("#rdisc-output").textContent], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url; a.download = "reading_pending_validation_to_available.sql";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Temp Dashboard tab 4 "Water vs Sanitary status" (RJ 2026-10-14) ----
// See temp_dashboard.build_water_sanitary_status_query. Case A = Water Active +
// Sanitary Pending termination; Case B = Water Cancelled + Sanitary Pending.
let twsRows = [], twsKpi = null, twsLoaded = false, twsSortKey = null, twsSortDir = 1;
const TWS_COLUMNS = [
  { key: "case_label", label: "Case" },
  { key: "account", label: "Account" },
  { key: "id_supply", label: "Supply" },
  { key: "san_niss", label: "Sanitary NISS" },
  { key: "san_status_name", label: "Sanitary status" },
  { key: "san_from", label: "Sanitary from" },
  { key: "san_drop", label: "Sanitary drop" },
  { key: "water_niss", label: "Water NISS" },
  { key: "water_status_name", label: "Water status" },
  { key: "water_from", label: "Water from" },
  { key: "water_drop", label: "Water drop" },
  { key: "san_cs", label: "Sanitary CS" },
  { key: "water_cs", label: "Water CS" },
];
const TWS_PRED = {
  A: (r) => r.case_type === "A", B: (r) => r.case_type === "B",
};
function twsVisible() {
  const toks = [...new Set($("#tws-filter-search").value.toLowerCase().split(/[\s,;]+/).filter((t) => t && t !== "account"))];
  const set = toks.length > 1 ? new Set(toks) : null;
  const q = toks.length === 1 ? toks[0] : "";
  const keysOf = (r) => [r.account, r.san_niss, r.water_niss].map((v) => String(v ?? "").toLowerCase());
  let rows = twsRows.filter((r) => (!twsKpi || TWS_PRED[twsKpi](r)) &&
    (set ? keysOf(r).some((k) => set.has(k)) : (!q || keysOf(r).some((k) => k.includes(q)))));
  $("#tws-filter-search-count").textContent = set ? `${toks.length} values pasted` : "";
  if (twsSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[twsSortKey], b[twsSortKey], twsSortDir));
  return rows;
}
function twsRender() {
  const n = (k) => twsRows.filter(TWS_PRED[k]).length;
  const cards = [
    [null, "total", "📋", "All mismatches", twsRows.length],
    ["A", "pending", "💧", "A: Sanitary Pending termination / Water Active", n("A")],
    ["B", "missing", "🚫", "B: Water Cancelled / Sanitary Pending", n("B")],
  ];
  $("#tws-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v]) =>
    `<div class="kpi-card kpi-card-clickable${(f === null ? !twsKpi : twsKpi === f) ? " is-active" : ""}" data-kpi="${kpi}" data-tws-filter="${f ?? ""}" title="Click to filter">` +
    `<div class="kpi-value">${v.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${escapeHtml(label)}</div></div>`).join("");
  const head = $("#tws-table thead tr");
  head.innerHTML = TWS_COLUMNS.map((c) => `<th class="stats-table-th-sortable" data-sort="${c.key}">${c.label}${twsSortKey === c.key ? `<span class="stats-table-sort-arrow">${twsSortDir === 1 ? "▲" : "▼"}</span>` : ""}</th>`).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    twsSortDir = twsSortKey === th.dataset.sort ? -twsSortDir : 1; twsSortKey = th.dataset.sort; twsRender();
  }));
  const rows = twsVisible();
  const cell = (r, k) => /_from$|_drop$/.test(k) ? escapeHtml(String(r[k] ?? "").slice(0, 10)) : escapeHtml(String(r[k] ?? ""));
  $("#tws-table tbody").innerHTML = rows.slice(0, 2000).map((r) => `<tr class="kpi-tint" data-kpi="${r.case_type === "A" ? "pending" : "missing"}">` +
    TWS_COLUMNS.map((c) => `<td>${cell(r, c.key)}</td>`).join("") + "</tr>").join("") ||
    `<tr><td colspan="${TWS_COLUMNS.length}" class="hint-text">${twsRows.length ? "No rows match." : "No mismatches."}</td></tr>`;
  renderFilteredCount("#tws-filtered-count", rows.length, twsRows.length);
}
$("#tws-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-tws-filter]");
  if (!c) return;
  const f = c.dataset.twsFilter || null;
  twsKpi = twsKpi === f ? null : f;
  twsRender();
});
$("#tws-filter-search").addEventListener("input", twsRender);
$("#tws-detect-btn").addEventListener("click", async () => {
  const btn = $("#tws-detect-btn");
  btn.disabled = true; twsLoaded = true;
  $("#tws-summary").textContent = "Loading…";
  try {
    const data = await api("/api/temp-dashboard/water-sanitary-status", { method: "POST", body: {} });
    twsRows = (data.rows || []).map((r) => ({ ...r, case_label: r.case_type === "A" ? "A - San. Pending termination / Water Active" : "B - Water Cancelled / San. Pending" }));
    $("#tws-filter-row").hidden = false;
    $("#tws-export-btn").disabled = $("#tws-copy-btn").disabled = twsRows.length === 0;
    $("#tws-summary").textContent = `${data.count.toLocaleString()} account(s) with Water and Sanitary on the same account and supply: ${data.case_a} Case A, ${data.case_b} Case B - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    twsRender();
  } catch (err) {
    $("#tws-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#tws-copy-btn").addEventListener("click", async () => {
  const acc = [...new Set(twsVisible().map((r) => r.account).filter(Boolean))];
  try { await navigator.clipboard.writeText(acc.join("\n")); showToast(`Copied ${acc.length.toLocaleString()} account(s).`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#tws-export-btn").addEventListener("click", () => {
  const rows = twsVisible();
  if (!rows.length) return;
  const keys = TWS_COLUMNS.map((c) => c.key).concat(["san_status", "water_status"]);
  const lines = [keys.map((k) => k.toUpperCase()).join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = "water_vs_sanitary_status.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Reading Discrepancies tab 2 "Unbilled readings" dashboard (RJ 2026-10-16) ----
// See reading_discrepancies.build_unbilled_*. Cycle / Direct Connection /
// Distribution / Removal / Disconnection readings not Billed (7000), not UAU
// Billed (7001), not Terminated Not Billed (8000). KPI cards + type x status
// matrix + per-period bars all filter the checkable table.
$$(".da-subnav-btn[data-rdisc-sub]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.rdiscSub;
    $$(".da-subnav-btn[data-rdisc-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    $$(".da-subpage[data-rdisc-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.rdiscSub === sub));
    if (sub === "unbilled") rduInit();
  });
});
const RDU_TYPES = { TIPTL00003: "Cycle", TIPTL00005: "Direct Connection", TIPTL00017: "Distribution", TIPTL00002: "Removal", TIPTL00010: "Disconnection" };
const RDU_TYPE_ICON = { TIPTL00003: "🔄", TIPTL00005: "🔌", TIPTL00017: "🏢", TIPTL00002: "📤", TIPTL00010: "⛔" };
const RDU_TYPE_KPI = { TIPTL00003: "electricity", TIPTL00005: "water", TIPTL00017: "services", TIPTL00002: "pending", TIPTL00010: "missing" };
let rduRows = [], rduSummary = [], rduStatusNames = {}, rduInitDone = false, rduLoaded = false;
let rduFilter = { type: null, status: null, period: null, old7: false };
let rduSortKey = null, rduSortDir = 1;
const rduSelected = new Set();
const rduTypesOn = new Set(Object.keys(RDU_TYPES));
const RDU_COLUMNS = [
  { key: "account", label: "Account" }, { key: "supply", label: "Supply" }, { key: "id_reading", label: "Reading" },
  { key: "reading_type_name", label: "Type" }, { key: "read_status_name", label: "Status" },
  { key: "billing_period", label: "Billing period" }, { key: "reading_prev_date", label: "Prev date" },
  { key: "reading_date", label: "Reading date" }, { key: "days_open", label: "Days" },
  { key: "prev_value", label: "Prev value" }, { key: "value", label: "Value" },
  { key: "reading_usage", label: "Reading usage" }, { key: "ready_usage", label: "Ready usage" },
];
async function rduInit() {
  if (rduInitDone) return;
  rduInitDone = true;
  $("#rdu-types").innerHTML = Object.entries(RDU_TYPES).map(([k, v]) =>
    `<button type="button" class="btn btn-pill btn-sm is-active rdu-type-chip" data-rdu-type="${k}">${RDU_TYPE_ICON[k]} ${v}</button>`).join(" ");
  try {
    const p = await api("/api/reading-discrepancies/periods", { quiet: true });
    $("#rdu-bp").innerHTML = `<option value="">All - last 6 months</option>` +
      // open on the latest CLOSED period (index 1) - the current one is mostly work in progress
      (p.periods || []).map((x, i) => `<option value="${x.id}"${i === Math.min(1, (p.periods || []).length - 1) ? " selected" : ""}>${escapeHtml(x.name || String(x.id))}</option>`).join("");
  } catch (_) { /* picker keeps "All" */ }
  if (!rduLoaded) $("#rdu-detect-btn").click();
}
$("#rdu-types").addEventListener("click", (e) => {
  const b = e.target.closest("[data-rdu-type]");
  if (!b) return;
  const t = b.dataset.rduType;
  if (rduTypesOn.has(t) && rduTypesOn.size > 1) rduTypesOn.delete(t); else rduTypesOn.add(t);
  b.classList.toggle("is-active", rduTypesOn.has(t));
});
function rduMatch(r) {
  return (!rduFilter.type || r.reading_type === rduFilter.type) && (!rduFilter.status || r.read_status === rduFilter.status) &&
    (!rduFilter.period || String(r.id_billing_period) === String(rduFilter.period)) && (!rduFilter.old7 || Number(r.days_open) > 7);
}
function rduVisible() {
  const toks = [...new Set($("#rdu-filter-search").value.toLowerCase().split(/[\s,;]+/).filter((t) => t && t !== "account"))];
  const set = toks.length > 1 ? new Set(toks) : null;
  const q = toks.length === 1 ? toks[0] : "";
  const keysOf = (r) => [r.account, r.supply, r.id_reading].map((v) => String(v ?? "").toLowerCase());
  let rows = rduRows.filter((r) => rduMatch(r) && (set ? keysOf(r).some((k) => set.has(k)) : (!q || keysOf(r).some((k) => k.includes(q)))));
  $("#rdu-filter-search-count").textContent = set ? `${toks.length} values pasted` : "";
  if (rduSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[rduSortKey], b[rduSortKey], rduSortDir));
  return rows;
}
// Summary rows (counts for ALL unbilled readings, not only the loaded detail rows)
function rduSum(pred) { return rduSummary.filter(pred).reduce((a, s) => a + Number(s.n || 0), 0); }
function rduSummaryMatch(s, skip) {
  return (skip === "type" || !rduFilter.type || s.reading_type === rduFilter.type) &&
    (skip === "status" || !rduFilter.status || s.read_status === rduFilter.status) &&
    (skip === "period" || !rduFilter.period || String(s.id_billing_period) === String(rduFilter.period));
}
function rduRender() {
  const total = rduSum(() => true);
  const old7 = rduSummary.reduce((a, s) => a + Number(s.older_7d || 0), 0);
  const cards = [[null, "total", "📋", "All unbilled readings", total], ["old7", "missing", "⏰", "Reading date > 7 days ago", old7]]
    .concat(Object.keys(RDU_TYPES).filter((t) => rduTypesOn.has(t)).map((t) =>
      [`t:${t}`, RDU_TYPE_KPI[t], RDU_TYPE_ICON[t], RDU_TYPES[t], rduSum((s) => s.reading_type === t && rduSummaryMatch(s, "type"))]));
  const active = (f) => f === null ? !rduFilter.type && !rduFilter.old7 && !rduFilter.status && !rduFilter.period
    : f === "old7" ? rduFilter.old7 : rduFilter.type === f.slice(2);
  $("#rdu-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v]) =>
    `<div class="kpi-card kpi-card-clickable${active(f) ? " is-active" : ""}" data-kpi="${kpi}" data-rdu-kpi="${f ?? ""}" title="Click to filter">` +
    `<div class="kpi-value">${Number(v).toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${escapeHtml(label)}</div></div>`).join("");
  // type x status matrix (counts from the summary)
  const statuses = [...new Set(rduSummary.map((s) => s.read_status))].sort();
  const types = Object.keys(RDU_TYPES).filter((t) => rduSummary.some((s) => s.reading_type === t));
  $("#rdu-matrix-wrap").hidden = !rduSummary.length;
  $("#rdu-matrix thead tr").innerHTML = `<th>Type \\ Status</th>` + statuses.map((s) =>
    `<th class="rdu-mx-head${rduFilter.status === s ? " is-active" : ""}" data-rdu-status="${s}" title="${s}">${escapeHtml(rduStatusNames[s] || s)}</th>`).join("") + "<th>Total</th>";
  const cellN = (t, s) => rduSum((x) => x.reading_type === t && x.read_status === s && (!rduFilter.period || String(x.id_billing_period) === String(rduFilter.period)));
  const maxN = Math.max(1, ...types.flatMap((t) => statuses.map((s) => cellN(t, s))));
  $("#rdu-matrix tbody").innerHTML = types.map((t) => `<tr><th class="rdu-mx-row${rduFilter.type === t ? " is-active" : ""}" data-rdu-type-row="${t}">${RDU_TYPE_ICON[t]} ${RDU_TYPES[t]}</th>` +
    statuses.map((s) => { const n = cellN(t, s); const on = rduFilter.type === t && rduFilter.status === s;
      return `<td class="rdu-mx-cell${on ? " is-active" : ""}" data-rdu-cell="${t}|${s}" style="--rdu-w:${n ? Math.max(6, Math.round(100 * n / maxN)) : 0}%">${n ? n.toLocaleString() : "·"}</td>`; }).join("") +
    `<td><b>${statuses.reduce((a, s) => a + cellN(t, s), 0).toLocaleString()}</b></td></tr>`).join("");
  // per-period bars (useful with "All")
  const periods = [...new Map(rduSummary.map((s) => [String(s.id_billing_period), s.billing_period])).entries()];
  const pn = (p) => rduSum((s) => String(s.id_billing_period) === p && rduSummaryMatch(s, "period"));
  const pmax = Math.max(1, ...periods.map(([p]) => pn(p)));
  $("#rdu-periods").hidden = periods.length < 2;
  $("#rdu-periods").innerHTML = periods.map(([p, name]) => `<div class="rdu-bar${String(rduFilter.period) === p ? " is-active" : ""}" data-rdu-period="${p}" title="Click to filter">` +
    `<span class="rdu-bar-label">${escapeHtml(name || p)}</span><span class="rdu-bar-track"><span class="rdu-bar-fill" style="width:${Math.round(100 * pn(p) / pmax)}%"></span></span>` +
    `<span class="rdu-bar-n">${pn(p).toLocaleString()}</span></div>`).join("");
  // table
  const rows = rduVisible();
  const shown = rows.slice(0, 2000);
  const allChecked = shown.length > 0 && shown.every((r) => rduSelected.has(String(r.id_reading)));
  const head = $("#rdu-table thead tr");
  head.innerHTML = `<th><input type="checkbox" id="rdu-check-all" ${allChecked ? "checked" : ""} title="Check every row shown" /></th>` +
    RDU_COLUMNS.map((c) => `<th class="stats-table-th-sortable" data-sort="${c.key}">${c.label}${rduSortKey === c.key ? `<span class="stats-table-sort-arrow">${rduSortDir === 1 ? "▲" : "▼"}</span>` : ""}</th>`).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    rduSortDir = rduSortKey === th.dataset.sort ? -rduSortDir : 1; rduSortKey = th.dataset.sort; rduRender();
  }));
  $("#rdu-check-all").addEventListener("change", (e) => {
    rows.forEach((r) => (e.target.checked ? rduSelected.add(String(r.id_reading)) : rduSelected.delete(String(r.id_reading))));
    rduRender();
  });
  const cell = (r, k) => /date$/.test(k) ? escapeHtml(String(r[k] ?? "").slice(0, 10)) : escapeHtml(String(r[k] ?? ""));
  $("#rdu-table tbody").innerHTML = shown.map((r) => `<tr class="kpi-tint" data-kpi="${RDU_TYPE_KPI[r.reading_type] || "pending"}">` +
    `<td><input type="checkbox" data-rdu-id="${escapeHtml(String(r.id_reading))}" ${rduSelected.has(String(r.id_reading)) ? "checked" : ""} /></td>` +
    RDU_COLUMNS.map((c) => `<td>${cell(r, c.key)}</td>`).join("") + "</tr>").join("") ||
    `<tr><td colspan="${RDU_COLUMNS.length + 1}" class="hint-text">${rduRows.length ? "No readings match." : "No unbilled readings."}</td></tr>`;
  renderFilteredCount("#rdu-filtered-count", rows.length, rduRows.length);
  if (rows.length > shown.length) $("#rdu-filtered-count").textContent += ` (table shows the first ${shown.length.toLocaleString()} - Copy / Export cover all)`;
  $("#rdu-selection").textContent = rduSelected.size ? `${rduSelected.size.toLocaleString()} reading(s) checked` : "";
}
$("#rdu-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-rdu-kpi]");
  if (!c) return;
  const f = c.dataset.rduKpi;
  if (!f) rduFilter = { type: null, status: null, period: null, old7: false };
  else if (f === "old7") rduFilter.old7 = !rduFilter.old7;
  else { const t = f.slice(2); rduFilter.type = rduFilter.type === t ? null : t; }
  rduRender();
});
$("#rdu-matrix").addEventListener("click", (e) => {
  const cl = e.target.closest("[data-rdu-cell]"), hd = e.target.closest("[data-rdu-status]"), rw = e.target.closest("[data-rdu-type-row]");
  if (cl) { const [t, s] = cl.dataset.rduCell.split("|"); const same = rduFilter.type === t && rduFilter.status === s; rduFilter.type = same ? null : t; rduFilter.status = same ? null : s; }
  else if (hd) rduFilter.status = rduFilter.status === hd.dataset.rduStatus ? null : hd.dataset.rduStatus;
  else if (rw) rduFilter.type = rduFilter.type === rw.dataset.rduTypeRow ? null : rw.dataset.rduTypeRow;
  else return;
  rduRender();
});
$("#rdu-periods").addEventListener("click", (e) => {
  const b = e.target.closest("[data-rdu-period]");
  if (!b) return;
  rduFilter.period = String(rduFilter.period) === b.dataset.rduPeriod ? null : b.dataset.rduPeriod;
  rduRender();
});
$("#rdu-table").addEventListener("change", (e) => {
  const cb = e.target.closest("input[data-rdu-id]");
  if (!cb) return;
  cb.checked ? rduSelected.add(cb.dataset.rduId) : rduSelected.delete(cb.dataset.rduId);
  $("#rdu-selection").textContent = rduSelected.size ? `${rduSelected.size.toLocaleString()} reading(s) checked` : "";
});
$("#rdu-filter-search").addEventListener("input", rduRender);
$("#rdu-clear-btn").addEventListener("click", () => {
  rduFilter = { type: null, status: null, period: null, old7: false };
  $("#rdu-filter-search").value = ""; rduSelected.clear(); rduRender();
});
$("#rdu-detect-btn").addEventListener("click", async () => {
  const btn = $("#rdu-detect-btn");
  btn.disabled = true; rduLoaded = true;
  $("#rdu-summary").textContent = "Loading…";
  try {
    const bp = $("#rdu-bp").value;
    const data = await api("/api/reading-discrepancies/unbilled", {
      method: "POST", body: { billing_period: bp ? Number(bp) : null, reading_types: [...rduTypesOn] },
    });
    rduRows = data.rows || []; rduSummary = data.summary || []; rduStatusNames = data.statuses || {};
    rduSelected.clear(); rduFilter = { type: null, status: null, period: null, old7: false };
    $("#rdu-filter-row").hidden = false;
    $("#rdu-export-btn").disabled = $("#rdu-copy-btn").disabled = $("#rdu-copy-ids-btn").disabled = rduRows.length === 0;
    $("#rdu-summary").textContent = `${data.total.toLocaleString()} unbilled reading(s) in ${bp ? $("#rdu-bp").selectedOptions[0].textContent : "the last 6 months"}` +
      (data.truncated ? ` - table holds the oldest ${data.row_count.toLocaleString()} (cap ${data.cap.toLocaleString()}); the cards and matrix count all of them` : "") +
      ` - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    rduRender();
  } catch (err) {
    $("#rdu-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
function rduPicked() {
  const rows = rduVisible();
  return rduSelected.size ? rduRows.filter((r) => rduSelected.has(String(r.id_reading))) : rows;
}
$("#rdu-copy-btn").addEventListener("click", async () => {
  const acc = [...new Set(rduPicked().map((r) => r.account).filter(Boolean))];
  try { await navigator.clipboard.writeText(acc.join("\n")); showToast(`Copied ${acc.length.toLocaleString()} account(s).`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#rdu-copy-ids-btn").addEventListener("click", async () => {
  const ids = rduPicked().map((r) => r.id_reading);
  try { await navigator.clipboard.writeText(ids.join("\n")); showToast(`Copied ${ids.length.toLocaleString()} reading id(s).`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#rdu-export-btn").addEventListener("click", () => {
  const rows = rduPicked();
  if (!rows.length) return;
  const keys = RDU_COLUMNS.map((c) => c.key).concat(["reading_type", "read_status", "id_billing_period", "ind_usage_to_cal"]);
  const lines = [keys.map((k) => k.toUpperCase()).join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = `unbilled_readings_${$("#rdu-bp").value || "last6m"}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Temp Dashboard tab 3 "Subsidized, bill not generated" (RJ 2026-10-12) ----
// See temp_dashboard.build_subsidy_missing_bill_query. One row per account
// with a subsidized (Bahraini First Account) service with >= 6 cycle bills,
// where at least one active service has no bill in the period.
let tsubRows = [], tsubKpi = "NONE", tsubLoaded = false, tsubSortKey = null, tsubSortDir = 1, tsubTotal = null;
const TSUB_COLUMNS = [
  { key: "period_bill_status", label: "Period bill" },
  { key: "account", label: "Account" },
  { key: "services", label: "Active services" },
  { key: "services_billed", label: "Services billed" },
  { key: "last_invoiced_period", label: "Latest invoiced period" },
  { key: "last_invoiced_from", label: "Invoiced from" },
  { key: "missing_services", label: "Missing bill" },
  { key: "billed_services", label: "Billed" },
  { key: "subsidized_tariffs", label: "Subsidized tariff (cycle bills)" },
  { key: "pending_readings", label: "Not-yet-billed readings" },
  { key: "min_cycle_bills", label: "Min cycle bills" },
  { key: "last_cycle_period", label: "Last cycle period" },
  { key: "id_payment_form", label: "Payment form" },
];
function tsubVisible() {
  const toks = [...new Set($("#tsub-filter-search").value.toLowerCase().split(/[\s,;]+/).filter((t) => t && t !== "account"))];
  const set = toks.length > 1 ? new Set(toks) : null;
  const q = toks.length === 1 ? toks[0] : "";
  let rows = tsubRows.filter((r) => (!tsubKpi || r.period_bill_status === tsubKpi) &&
    (set ? set.has(String(r.account).toLowerCase()) : (!q || String(r.account).toLowerCase().includes(q))));
  const missing = set ? toks.filter((t) => !tsubRows.some((r) => String(r.account).toLowerCase() === t)) : [];
  $("#tsub-filter-search-count").textContent = set ? `${toks.length} accounts pasted${missing.length ? ` - ${missing.length} not in results` : ""}` : "";
  $("#tsub-filter-search-count").title = missing.join("\n");
  if (tsubSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[tsubSortKey], b[tsubSortKey], tsubSortDir));
  return rows;
}
function tsubRender() {
  const n = (s) => tsubRows.filter((r) => r.period_bill_status === s).length;
  const cards = [
    [null, "total", "📋", "Accounts missing a bill", tsubRows.length],
    ["NONE", "missing", "🚫", "No service billed (main)", n("NONE")],
    ["PARTIAL", "pending", "◐", "Some services billed", n("PARTIAL")],
  ];
  $("#tsub-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v]) =>
    `<div class="kpi-card kpi-card-clickable${(f === null ? !tsubKpi : tsubKpi === f) ? " is-active" : ""}" data-kpi="${kpi}" data-tsub-filter="${f ?? ""}" title="Click to filter">` +
    `<div class="kpi-value">${v.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${label}</div></div>`).join("") +
    (tsubTotal != null ? `<div class="kpi-card" data-kpi="services" title="Accounts missing a bill before requiring a not-yet-billed reading"><div class="kpi-value">${tsubTotal.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">🔎</span>Missing a bill (any reading)</div></div>` : "");
  const head = $("#tsub-table thead tr");
  head.innerHTML = TSUB_COLUMNS.map((c) => `<th class="stats-table-th-sortable" data-sort="${c.key}">${c.label}${tsubSortKey === c.key ? `<span class="stats-table-sort-arrow">${tsubSortDir === 1 ? "▲" : "▼"}</span>` : ""}</th>`).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    tsubSortDir = tsubSortKey === th.dataset.sort ? -tsubSortDir : 1; tsubSortKey = th.dataset.sort; tsubRender();
  }));
  const rows = tsubVisible();
  $("#tsub-table tbody").innerHTML = rows.slice(0, 2000).map((r) => `<tr class="kpi-tint" data-kpi="${r.period_bill_status === "NONE" ? "missing" : "pending"}">` +
    TSUB_COLUMNS.map((c) => `<td>${escapeHtml(String(r[c.key] ?? ""))}</td>`).join("") + "</tr>").join("") ||
    `<tr><td colspan="${TSUB_COLUMNS.length}" class="hint-text">${tsubRows.length ? "No accounts match." : "No accounts."}</td></tr>`;
  renderFilteredCount("#tsub-filtered-count", rows.length, tsubRows.length);
}
$("#tsub-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-tsub-filter]");
  if (!c) return;
  const f = c.dataset.tsubFilter || null;
  tsubKpi = tsubKpi === f ? null : f;
  tsubRender();
});
$("#tsub-filter-search").addEventListener("input", tsubRender);
$("#tsub-detect-btn").addEventListener("click", async () => {
  const btn = $("#tsub-detect-btn");
  btn.disabled = true; tsubLoaded = true;
  $("#tsub-summary").textContent = "Loading… (about 30 seconds)";
  try {
    const data = await api("/api/temp-dashboard/subsidy-missing-bill", {
      method: "POST", body: { billing_period: Number($("#tsub-bp").value) || 10000000237 },
    });
    tsubRows = data.rows || [];
    tsubTotal = data.missing_before_reading_check;
    $("#tsub-filter-row").hidden = false;
    $("#tsub-export-btn").disabled = $("#tsub-copy-btn").disabled = tsubRows.length === 0;
    $("#tsub-summary").textContent = `Period ${data.billing_period}: ${data.count.toLocaleString()} subsidized account(s) missing a bill - ` +
      `${data.none.toLocaleString()} with no service billed, ${data.partial.toLocaleString()} partial - all with a not-yet-billed reading` +
      (data.missing_before_reading_check != null ? ` (${data.missing_before_reading_check.toLocaleString()} missing a bill before the reading check)` : "") +
      ` - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    tsubRender();
  } catch (err) {
    $("#tsub-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#tsub-copy-btn").addEventListener("click", async () => {
  const rows = tsubVisible();
  try { await navigator.clipboard.writeText(rows.map((r) => r.account).join("\n")); showToast(`Copied ${rows.length.toLocaleString()} account(s).`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#tsub-export-btn").addEventListener("click", () => {
  const rows = tsubVisible();
  if (!rows.length) return;
  const keys = TSUB_COLUMNS.map((c) => c.key);
  const lines = [keys.map((k) => k.toUpperCase()).join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = `subsidized_bill_not_generated_${$("#tsub-bp").value}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Pending Service Request (RJ 2026-10-09) ----------------
// See app/core/pending_service_request.py. One KPI card per status (each its
// own colour, rows tinted the same); "Old" = older than the days box.
let psrRows = [];
let psrKpi = null;              // status text, "__old", or null
let psrSortKey = null, psrSortDir = 1;
const PSR_PALETTE = ["#6366f1", "#f59e0b", "#0ea5e9", "#8b5cf6", "#14b8a6", "#ec4899", "#10b981", "#64748b"];
let psrStatusColor = {};
const PSR_COLUMNS = [
  { key: "sr_code", label: "SR Code", mono: true },
  { key: "status", label: "Status" },
  { key: "jira", label: "Jira", mono: true },
  { key: "jira_comment", label: "JIRA comment" },
  { key: "creation_sr_date", label: "Created", date: true },
  { key: "age_days", label: "Age (days)", num: true },
  { key: "servreq_type", label: "SR Type", mono: true },
  { key: "responsible_employee", label: "Responsible", mono: true },
];
function psrOldDays() { const n = Number($("#psr-old-days").value); return Number.isFinite(n) ? n : 30; }
function psrIsOld(r) { return Number(r.age_days) > psrOldDays(); }
// "Jira 19097", "jira 18570", "CLEWAOUCEA-18781" -> the ticket number
function psrJira(comment) {
  const s = String(comment || "");
  const m = s.match(/[A-Z]{2,}-\d{3,6}/) || s.match(/jira\s*[#:\-]?\s*(\d{3,6})/i) || s.match(/(\d{3,6})\s*jira/i);
  return m ? (m[1] || m[0]) : "";
}
function psrVisible() {
  const q = $("#psr-filter-search").value.trim().toLowerCase();
  let rows = psrRows.filter((r) => {
    if (psrKpi === "__old" && !psrIsOld(r)) return false;
    if (psrKpi && psrKpi !== "__old" && r.status !== psrKpi) return false;
    if (q && ![r.sr_code, r.jira, r.jira_comment, r.status].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    return true;
  });
  if (psrSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[psrSortKey], b[psrSortKey], psrSortDir));
  return rows;
}
function psrRender() {
  const statuses = Object.entries(psrRows.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]);
  const card = (key, icon, label, value, color) => {
    const active = (key === null && !psrKpi) || (key !== null && psrKpi === key);
    return `<div class="kpi-card kpi-card-clickable${active ? " is-active" : ""}" style="--kpi-c:${color}" data-psr-filter="${escapeHtml(key ?? "")}" title="Click to filter - click again to clear">` +
      `<div class="kpi-value">${value}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${escapeHtml(label)}</div></div>`;
  };
  $("#psr-kpi-row").innerHTML =
    card(null, "🎫", "Pending SRs", psrRows.length, "#ec4899") +
    card("__old", "⏰", `Older than ${psrOldDays()} days`, psrRows.filter(psrIsOld).length, "#ef4444") +
    statuses.map(([s, n]) => card(s, "•", s, n, psrStatusColor[s])).join("");
  const head = $("#psr-table thead tr");
  head.innerHTML = PSR_COLUMNS.map((c) => {
    const arrow = psrSortKey === c.key ? `<span class="stats-table-sort-arrow">${psrSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    psrSortDir = psrSortKey === th.dataset.sort ? -psrSortDir : 1;
    psrSortKey = th.dataset.sort;
    psrRender();
  }));
  const rows = psrVisible();
  const tbody = $("#psr-table tbody");
  tbody.innerHTML = rows.length ? "" : `<tr><td colspan="${PSR_COLUMNS.length}" class="hint-text">${psrRows.length ? "No SRs match the current filters." : "No pending service requests."}</td></tr>`;
  rows.forEach((r) => {
    const tr = document.createElement("tr");
    tr.innerHTML = PSR_COLUMNS.map((c) => {
      let v = c.date ? hxDate(r[c.key]) : escapeHtml(r[c.key] ?? "");
      if (c.key === "status") v = `<span class="hx-pill" style="background:color-mix(in srgb, ${psrStatusColor[r.status]} 16%, transparent);color:${psrStatusColor[r.status]};">${v}</span>`;
      if (c.key === "age_days" && psrIsOld(r)) v = `<strong title="Older than ${psrOldDays()} days">⏰ ${v}</strong>`;
      if (c.key === "jira_comment") v = `<span title="${escapeHtml(r.jira_comment ?? "")}">${escapeHtml(String(r.jira_comment ?? "").slice(0, 110))}${String(r.jira_comment ?? "").length > 110 ? "…" : ""}</span>`;
      return `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${v}</td>`;
    }).join("");
    kpiRowTag(tr, "psr");
    tr.style.setProperty("--kpi-c", psrIsOld(r) ? "#ef4444" : psrStatusColor[r.status]);
    tbody.appendChild(tr);
  });
  renderFilteredCount("#psr-filtered-count", rows.length, psrRows.length);
}
$("#psr-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-psr-filter]");
  if (!c) return;
  const f = c.dataset.psrFilter || null;
  psrKpi = psrKpi === f ? null : f;
  psrRender();
});
$("#psr-filter-search").addEventListener("input", psrRender);
$("#psr-old-days").addEventListener("input", psrRender);
$("#psr-detect-btn").addEventListener("click", async () => {
  const btn = $("#psr-detect-btn");
  btn.disabled = true;
  $("#psr-summary").textContent = "Loading…";
  try {
    const data = await api("/api/pending-sr/detect", { method: "POST" });
    psrRows = (data.rows || []).map((r) => ({ ...r, jira: psrJira(r.jira_comment) }));
    psrStatusColor = {};
    Object.keys(data.by_status || {}).sort((a, b) => (data.by_status[b] - data.by_status[a])).forEach((s, i) => { psrStatusColor[s] = PSR_PALETTE[i % PSR_PALETTE.length]; });
    $("#psr-filter-row").hidden = false;
    $("#psr-export-btn").disabled = $("#psr-copy-btn").disabled = psrRows.length === 0;
    $("#psr-summary").textContent = `${data.count} pending service request(s) with a JIRA comment, ${Object.keys(data.by_status || {}).length} status(es).`;
    psrRender();
  } catch (err) {
    $("#psr-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#psr-copy-btn").addEventListener("click", async () => {
  const codes = psrVisible().map((r) => r.sr_code).join("\n");
  try { await navigator.clipboard.writeText(codes); showToast(`Copied ${psrVisible().length} SR code(s).`); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#psr-export-btn").addEventListener("click", () => {
  const rows = psrVisible();
  if (!rows.length) return;
  const keys = PSR_COLUMNS.map((c) => c.key).concat(["servreq_status", "id_servreq"]);
  const lines = [keys.join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = "pending_service_requests.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---------------- Rebilling Monitor (RJ 2026-10-09) ----------------
// See app/core/rebilling_monitor.py. KPI cards filter the table; rows are
// tinted with their card's colour (kpiRowTag). "Stuck" = still open and
// older than the "Stuck after (days)" box.
let rbmRows = [];
let rbmKpi = null;
let rbmSortKey = null, rbmSortDir = 1;
const RBM_STATUS_KPI = { ESTREF0001: "pending", ESTREF0002: "invoicing", ESTREF0004: "complete", ESTREF0003: "inactive" };
const RBM_COLUMNS = [
  { key: "id_rebilling_activity", label: "Activity", mono: true },
  { key: "source", label: "Source" },
  { key: "account", label: "Account", mono: true },
  { key: "status_en", label: "Status" },
  { key: "create_date", label: "Created", date: true },
  { key: "age_days", label: "Age (days)", num: true },
  { key: "bills_number", label: "# Bills", num: true },
  { key: "bill_statuses", label: "Bills (current status)", mono: true },
  { key: "id_customer", label: "Customer", mono: true },
  { key: "update_date", label: "Last update", date: true },
  { key: "update_program", label: "Updated by program" },
];
function rbmStuckDays() { const n = Number($("#rbm-stuck-days").value); return Number.isFinite(n) ? n : 3; }
function rbmIsStuck(r) { return r.is_open && Number(r.age_days) > rbmStuckDays(); }
const RBM_KPI_PRED = {
  open: (r) => r.is_open,
  stuck: (r) => rbmIsStuck(r),
  pending: (r) => r.reb_activity_status === "ESTREF0001",
  invoicing: (r) => r.reb_activity_status === "ESTREF0002",
  complete: (r) => r.reb_activity_status === "ESTREF0004",
  inactive: (r) => r.reb_activity_status === "ESTREF0003",
};
function rbmVisibleRows() {
  const src = $("#rbm-filter-source").value;
  const q = $("#rbm-filter-search").value.trim().toLowerCase();
  let rows = rbmRows.filter((r) => {
    if (src && r.source !== src) return false;
    if (rbmKpi && RBM_KPI_PRED[rbmKpi] && !RBM_KPI_PRED[rbmKpi](r)) return false;
    if (q && ![r.id_rebilling_activity, r.account, r.bill_ids, r.id_customer].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
    return true;
  });
  if (rbmSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[rbmSortKey], b[rbmSortKey], rbmSortDir));
  return rows;
}
function rbmRender() {
  const all = rbmRows;
  const cnt = (k) => all.filter(RBM_KPI_PRED[k]).length;
  const cards = [
    ["total", "🔁", "All tagged activities", all.length],
    ["open", "⏳", "Open (not Rebilled / Rejected)", cnt("open")],
    ["missing", "🚨", `Stuck > ${rbmStuckDays()} day(s)`, cnt("stuck")],
    ["pending", "🕓", "Pending", cnt("pending")],
    ["invoicing", "⚙️", "In process", cnt("invoicing")],
    ["complete", "✅", "Rebilled", cnt("complete")],
    ["inactive", "⛔", "Rejected", cnt("inactive")],
  ];
  const filterOf = { total: null, open: "open", missing: "stuck", pending: "pending", invoicing: "invoicing", complete: "complete", inactive: "inactive" };
  $("#rbm-kpi-row").innerHTML = cards.map(([kpi, icon, label, value]) => {
    const f = filterOf[kpi];
    const active = f ? rbmKpi === f : !rbmKpi;
    return `<div class="kpi-card kpi-card-clickable${active ? " is-active" : ""}" data-kpi="${kpi}" data-rbm-filter="${f ?? ""}" title="Click to filter - click again to clear">` +
      `<div class="kpi-value">${value}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${escapeHtml(label)}</div></div>`;
  }).join("");
  const head = $("#rbm-table thead tr");
  head.innerHTML = RBM_COLUMNS.map((c) => {
    const arrow = rbmSortKey === c.key ? `<span class="stats-table-sort-arrow">${rbmSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    rbmSortDir = rbmSortKey === th.dataset.sort ? -rbmSortDir : 1;
    rbmSortKey = th.dataset.sort;
    rbmRender();
  }));
  const rows = rbmVisibleRows();
  const tbody = $("#rbm-table tbody");
  tbody.innerHTML = "";
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="${RBM_COLUMNS.length}" class="hint-text">${rbmRows.length ? "No activities match the current filters." : "No tagged rebilling activities yet."}</td></tr>`;
  }
  rows.forEach((r) => {
    const tr = document.createElement("tr");
    tr.innerHTML = RBM_COLUMNS.map((c) => {
      let v = c.date ? hxDate(r[c.key]) : escapeHtml(r[c.key] ?? "");
      if (c.key === "age_days" && rbmIsStuck(r)) v = `<strong title="Open longer than ${rbmStuckDays()} day(s)">🚨 ${v}</strong>`;
      return `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${v}</td>`;
    }).join("");
    kpiRowTag(tr, rbmIsStuck(r) ? "missing" : RBM_STATUS_KPI[r.reb_activity_status]);
    tbody.appendChild(tr);
  });
  renderFilteredCount("#rbm-filtered-count", rows.length, rbmRows.length);
}
$("#rbm-kpi-row").addEventListener("click", (e) => {
  const card = e.target.closest("[data-rbm-filter]");
  if (!card) return;
  const f = card.dataset.rbmFilter || null;
  rbmKpi = rbmKpi === f ? null : f;
  rbmRender();
});
["#rbm-filter-source", "#rbm-stuck-days"].forEach((id) => $(id).addEventListener("change", rbmRender));
["#rbm-filter-search", "#rbm-stuck-days"].forEach((id) => $(id).addEventListener("input", rbmRender));
$("#rbm-detect-btn").addEventListener("click", async () => {
  const btn = $("#rbm-detect-btn");
  btn.disabled = true;
  $("#rbm-summary").textContent = "Loading…";
  try {
    const data = await api("/api/rebilling-monitor/detect", { method: "POST" });
    rbmRows = data.rows || [];
    const keep = $("#rbm-filter-source").value;
    $("#rbm-filter-source").innerHTML = `<option value="">All</option>` +
      Object.values(data.tags || {}).map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
    $("#rbm-filter-source").value = keep;
    $("#rbm-filter-row").hidden = false;
    $("#rbm-export-btn").disabled = rbmRows.length === 0;
    $("#rbm-summary").textContent = `${data.count} tagged activit${data.count === 1 ? "y" : "ies"}, ${data.open_count} still open.`;
    rbmRender();
  } catch (err) {
    $("#rbm-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#rbm-export-btn").addEventListener("click", () => {
  const rows = rbmVisibleRows();
  if (!rows.length) return;
  const keys = RBM_COLUMNS.map((c) => c.key).concat(["reb_activity_status", "bill_ids", "description"]);
  const lines = [keys.join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = "rebilling_monitor.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Rebilling Monitor main tab "Open rebillings" (RJ 2026-10-18) ----
// "in the rebilling monitor, the existing will be moved to 2nd tab, add a main
// tab to show all rebilling that are not closed, i want it to have KPI, type
// and status. and aging and by period". Every activity not Rejected/Rebilled
// (rebilling_monitor.build_open_query). KPI cards, type x status matrix, aging
// bars, reason bars and per-period columns all filter the table.
$$(".da-subnav-btn[data-rbm-sub]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const sub = btn.dataset.rbmSub;
    $$(".da-subnav-btn[data-rbm-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
    $$(".da-subpage[data-rbm-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.rbmSub === sub));
    if (typeof hxAutoSchedule === "function") hxAutoSchedule();
  });
});
const RBO_STATUS_KPI = { ESTREF0001: "pending", ESTREF0002: "invoicing" };
const RBO_STATUS_COLOR = { ESTREF0001: "#f59e0b", ESTREF0002: "#0ea5e9" };
const RBO_AGING_KPI = { "0-7 days": "complete", "8-30 days": "services", "31-90 days": "pending", "91-180 days": "stuck", "181-365 days": "missing", "Over 1 year": "outstanding" };
let rboRows = [], rboBuckets = [], rboSortKey = null, rboSortDir = 1;
let rboF = { kpi: null, type: null, status: null, aging: null, reason: null, period: null, state: null, anom: null };
// RJ 2026-10-18 (2): rebilling state from the bill lines (rebilling_monitor.REB_STATES)
const RBO_STATE_KPI = { "Anomalous": "missing", "Batch recalculation": "outstanding", "Substitutive rebilling": "invoicing",
  "Partly rebilled": "complete", "Disputed - waiting": "pending", "Compliant": "active", "Cancelled lines": "case0",
  "No bill lines": "case0", "Other": "total" };   // case* = neutral slate
let rboStates = [], rboDnNames = {};
const rboAnomList = (r) => String(r.anomaly_reason || "").split(/\s*(?:\||;)\s*/).map((s) => s.trim()).filter(Boolean);
const RBO_COLUMNS = [
  { key: "id_rebilling_activity", label: "Activity", mono: true },
  { key: "status_en", label: "Status" },
  { key: "rebilling_state", label: "Rebilling state" },
  { key: "lines_status", label: "Bill lines" },
  { key: "anomaly_reason", label: "Anomaly reason" },
  { key: "type_en", label: "Type" },
  { key: "reason_en", label: "Reason" },
  { key: "create_date", label: "Created", date: true },
  { key: "age_days", label: "Age (days)", num: true },
  { key: "aging", label: "Aging" },
  { key: "bill_count", label: "Bills", num: true },
  { key: "account", label: "Account", mono: true },
  { key: "total_amount", label: "Bills amount", num: true },
  { key: "billing_period", label: "Bills' billing period" },
  { key: "description", label: "Description" },
  { key: "creation_user", label: "Created by" },
  { key: "update_date", label: "Last update", date: true },
  { key: "update_user", label: "Updated by" },
  { key: "processing_info", label: "Processing info" },
];
const RBO_KPI_PRED = {
  anom: (r) => Number(r.anomalous_lines) > 0,
  pending: (r) => r.reb_activity_status === "ESTREF0001",
  inproc: (r) => r.reb_activity_status === "ESTREF0002",
  d30: (r) => Number(r.age_days) > 30,
  d90: (r) => Number(r.age_days) > 90,
  d365: (r) => Number(r.age_days) > 365,
  nobills: (r) => !Number(r.bill_count),
  sg: (r) => !!r.source,
};
let rboPeriodMode = "created";
const rboPeriodKey = (r) => (rboPeriodMode === "billing" ? (r.billing_period || "(no bills)") : (r.created_month || "?"));
const rboTypeKey = (r) => r.type_en || r.reb_activity_type || "?";
const rboReasonKey = (r) => r.reason_en || r.reason_type || "(no reason)";
function rboSearchTerms() {
  return $("#rbo-filter-search").value.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
}
// skip = one filter left out, so each chart shows its own breakdown under the others
function rboMatch(r, skip) {
  if (skip !== "kpi" && rboF.kpi && !RBO_KPI_PRED[rboF.kpi](r)) return false;
  if (skip !== "type" && rboF.type && rboTypeKey(r) !== rboF.type) return false;
  if (skip !== "status" && rboF.status && r.reb_activity_status !== rboF.status) return false;
  if (skip !== "aging" && rboF.aging && r.aging !== rboF.aging) return false;
  if (skip !== "reason" && rboF.reason && rboReasonKey(r) !== rboF.reason) return false;
  if (skip !== "period" && rboF.period && rboPeriodKey(r) !== rboF.period) return false;
  if (skip !== "state" && rboF.state && r.rebilling_state !== rboF.state) return false;
  if (skip !== "anom" && rboF.anom && !rboAnomList(r).includes(rboF.anom)) return false;
  const terms = rboSearchTerms();
  if (terms.length) {
    const hay = [r.id_rebilling_activity, r.account, r.bill_ids, r.id_customer, r.description, r.creation_user, r.update_user, r.anomaly_reason]
      .map((v) => String(v ?? "").toLowerCase()).join(" | ");
    if (!terms.some((t) => hay.includes(t))) return false;
  }
  return true;
}
function rboVisibleRows() {
  let rows = rboRows.filter((r) => rboMatch(r));
  if (rboSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[rboSortKey], b[rboSortKey], rboSortDir));
  return rows;
}
function rboCount(rows, keyFn) {
  const m = new Map();
  rows.forEach((r) => { const k = keyFn(r); m.set(k, (m.get(k) || 0) + 1); });
  return m;
}
function rboBarsHtml(entries, attr, active, kpiOf) {
  const max = Math.max(1, ...entries.map(([, n]) => n));
  return entries.map(([k, n]) => {
    const kpi = kpiOf ? kpiOf(k) : null;
    const w = `width:${Math.round(100 * n / max)}%`;
    const fill = kpi ? ` data-kpi="${kpi}" style="${w};background:var(--kpi-c)"` : ` style="${w}"`;
    return `<div class="rdu-bar${active === k ? " is-active" : ""}" ${attr}="${escapeHtml(k)}" title="Click to filter">` +
      `<span class="rdu-bar-label">${escapeHtml(k)}</span><span class="rdu-bar-track"><span class="rdu-bar-fill"${fill}></span></span>` +
      `<span class="rdu-bar-n">${n.toLocaleString()}</span></div>`;
  }).join("") || `<div class="hint-text">Nothing to show.</div>`;
}
function rboRender() {
  const all = rboRows;
  const base = all.filter((r) => rboMatch(r, "kpi"));
  const cnt = (k) => base.filter(RBO_KPI_PRED[k]).length;
  // hero: total, Pending / In process split, age stats
  const pN = cnt("pending"), iN = cnt("inproc"), tN = Math.max(1, base.length);
  const ages = base.map((r) => Number(r.age_days)).filter(Number.isFinite).sort((a, b) => a - b);
  const median = ages.length ? ages[Math.floor(ages.length / 2)] : 0;
  const oldest = ages.length ? ages[ages.length - 1] : 0;
  const last30 = ages.filter((a) => a <= 30).length;
  const fmtAge = (d) => (d >= 365 ? `${(d / 365).toFixed(1)} yrs` : `${d} days`);
  $("#rbo-hero").innerHTML =
    `<div class="rbo-hero-total" data-rbo-kpi="" title="Show all"><b>${base.length.toLocaleString()}</b><span>open rebilling activities</span></div>` +
    `<div><div class="rbo-split-bar">` +
      `<span data-rbo-kpi="pending" style="width:${100 * pN / tN}%;background:var(--rbo-pend)" title="Pending: ${pN}"></span>` +
      `<span data-rbo-kpi="inproc" style="width:${100 * iN / tN}%;background:var(--rbo-proc)" title="In process: ${iN}"></span></div>` +
      `<div class="rbo-split-legend"><span><i style="background:var(--rbo-pend)"></i>Pending <b>${pN.toLocaleString()}</b> (${Math.round(100 * pN / tN)}%)</span>` +
      `<span><i style="background:var(--rbo-proc)"></i>In process <b>${iN.toLocaleString()}</b> (${Math.round(100 * iN / tN)}%)</span></div></div>` +
    `<div class="rbo-hero-stats"><div>Median age<b>${fmtAge(median)}</b></div><div>Oldest<b>${fmtAge(oldest)}</b></div><div>Created ≤ 30 days<b>${last30.toLocaleString()}</b></div></div>`;

  const cards = [
    ["missing", "⚠️", "Anomalous bill lines", cnt("anom"), "anom"],
    ["pending", "🕓", "Pending", cnt("pending"), "pending"],
    ["invoicing", "⚙️", "In process", cnt("inproc"), "inproc"],
    ["stuck", "⏳", "Older than 30 days", cnt("d30"), "d30"],
    ["missing", "🚨", "Older than 90 days", cnt("d90"), "d90"],
    ["outstanding", "🧊", "Older than 1 year", cnt("d365"), "d365"],
    ["nofilemaj", "📭", "No bills attached", cnt("nobills"), "nobills"],
    ["services", "🧩", "Created by ScriptGen", cnt("sg"), "sg"],
  ];
  $("#rbo-kpi-row").innerHTML = cards.map(([kpi, icon, label, value, f]) => {
    const active = f ? rboF.kpi === f : !rboF.kpi;
    const pct = base.length ? Math.round(100 * value / base.length) : 0;
    return `<div class="rbo-kpi${active && f ? " is-active" : ""}" data-kpi="${kpi}" data-rbo-kpi="${f ?? ""}" title="${escapeHtml(label)} - click to filter, click again to clear">` +
      `<span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span>` +
      `<span class="rbo-kpi-value">${value.toLocaleString()}<small>${pct}%</small></span>` +
      `<span class="rbo-kpi-meter"><span style="width:${pct}%"></span></span></div>`;
  }).join("");

  // section 2: rebilling state / anomaly reasons / bill lines by status
  const stRows = all.filter((r) => rboMatch(r, "state"));
  const stc = rboCount(stRows, (r) => r.rebilling_state || "Other");
  const stEntries = rboStates.filter((s) => stc.get(s)).map((s) => [s, stc.get(s)]);
  const stMax = Math.max(1, ...stEntries.map(([, n]) => n));
  $("#rbo-states").innerHTML = stEntries.map(([k, n]) =>
    `<div class="rbo-reason${rboF.state === k ? " is-active" : ""}" data-rbo-state="${escapeHtml(k)}" title="${escapeHtml(k)}: ${n.toLocaleString()} - click to filter">` +
    `<span class="rbo-reason-name"><span class="rbo-pill" data-kpi="${RBO_STATE_KPI[k] || "total"}">${escapeHtml(k)}</span></span>` +
    `<span class="rbo-reason-track"><span data-kpi="${RBO_STATE_KPI[k] || "total"}" style="width:${100 * n / stMax}%"></span></span>` +
    `<span class="rbo-reason-n">${n.toLocaleString()}</span></div>`).join("") || `<div class="hint-text">Nothing to show.</div>`;

  const anRows = all.filter((r) => rboMatch(r, "anom"));
  const anc = new Map();
  anRows.forEach((r) => rboAnomList(r).forEach((a) => anc.set(a, (anc.get(a) || 0) + 1)));
  const anEntries = [...anc.entries()].sort((a, b) => b[1] - a[1]);
  const anActs = anRows.filter(RBO_KPI_PRED.anom).length;
  $("#rbo-anom-sub").textContent = anActs ? `${anActs.toLocaleString()} activit${anActs === 1 ? "y" : "ies"} with anomalous lines` : "";
  $("#rbo-anoms").innerHTML = anEntries.map(([k, n]) => {
    const m = k.match(/^(\S+)\s+-\s+(.*)$/);
    return `<div class="rbo-anom${rboF.anom === k ? " is-active" : ""}" data-rbo-anom="${escapeHtml(k)}" title="Click to filter">` +
      `<code>${escapeHtml(m ? m[1] : "?")}</code><span class="rbo-anom-text">${escapeHtml(m ? m[2] : k)}</span><span class="rbo-anom-n">${n.toLocaleString()}</span></div>`;
  }).join("") || `<div class="rbo-anom-none">✓ No anomalous bill lines in the current selection</div>`;

  const dnc = new Map();
  base.forEach((r) => Object.entries(r.dn_lines || {}).forEach(([k, n]) => dnc.set(k, (dnc.get(k) || 0) + Number(n))));
  const dnEntries = Object.values(rboDnNames).filter((k) => dnc.get(k)).map((k) => [k, dnc.get(k)]).sort((a, b) => b[1] - a[1]);
  const dnMax = Math.max(1, ...dnEntries.map(([, n]) => n));
  $("#rbo-dn").innerHTML = dnEntries.map(([k, n]) =>
    `<div class="rbo-reason" style="cursor:default" title="${escapeHtml(k)}: ${n.toLocaleString()} line(s)"><span class="rbo-reason-name">${escapeHtml(k)}</span>` +
    `<span class="rbo-reason-track"><span${k.startsWith("Anomalous") ? ' data-kpi="missing"' : ""} style="width:${100 * n / dnMax}%"></span></span>` +
    `<span class="rbo-reason-n">${n.toLocaleString()}</span></div>`).join("") || `<div class="hint-text">No bill lines.</div>`;

  // type x status: one stacked bar per type (segment = status), scaled to the largest type
  const mxRows = all.filter((r) => rboMatch(r, "type") && rboMatch(r, "status"));
  const statuses = [...new Map(all.map((r) => [r.reb_activity_status, r.status_en || r.reb_activity_status])).entries()].sort();
  const tcount = [...rboCount(mxRows, rboTypeKey).entries()].sort((a, b) => b[1] - a[1]);
  const cell = new Map();
  mxRows.forEach((r) => { const k = rboTypeKey(r) + "|" + r.reb_activity_status; cell.set(k, (cell.get(k) || 0) + 1); });
  const tmax = Math.max(1, ...tcount.map(([, n]) => n));
  const stColor = (c) => (c === "ESTREF0001" ? "var(--rbo-pend)" : c === "ESTREF0002" ? "var(--rbo-proc)" : "var(--accent)");
  $("#rbo-legend-types").innerHTML = statuses.map(([c, n]) =>
    `<span data-rbo-st="${c}" style="cursor:pointer${rboF.status === c && !rboF.type ? ";font-weight:600" : ""}"><i style="background:${stColor(c)}"></i>${escapeHtml(n)}</span>`).join("");
  $("#rbo-types").innerHTML = tcount.map(([t, tot]) => {
    const segs = statuses.map(([c, n]) => {
      const v = cell.get(t + "|" + c) || 0;
      if (!v) return "";
      const w = 100 * v / tot;
      return `<span class="${rboF.type === t && rboF.status === c ? "is-active" : ""}" data-rbo-ty="${escapeHtml(t)}" data-rbo-st="${c}" ` +
        `style="width:${w}%;background:${stColor(c)}" title="${escapeHtml(t)} - ${escapeHtml(n)}: ${v.toLocaleString()}">${100 * v / tmax >= 10 ? v.toLocaleString() : ""}</span>`;
    }).join("");
    return `<div class="rbo-trow${rboF.type === t && !rboF.status ? " is-active" : ""}">` +
      `<span class="rbo-trow-name" data-rbo-ty="${escapeHtml(t)}" title="${escapeHtml(t)} - click to filter">${escapeHtml(t)}</span>` +
      `<div><div class="rbo-tbar" style="width:${Math.max(4, 100 * tot / tmax)}%">${segs}</div></div>` +
      `<span class="rbo-trow-n">${tot.toLocaleString()}</span></div>`;
  }).join("") || `<div class="hint-text">Nothing to show.</div>`;

  // aging: vertical columns, green -> red
  const ag = rboCount(all.filter((r) => rboMatch(r, "aging")), (r) => r.aging);
  const amax = Math.max(1, ...rboBuckets.map((b) => ag.get(b) || 0));
  $("#rbo-aging").innerHTML = rboBuckets.map((b) => {
    const n = ag.get(b) || 0;
    return `<div class="rbo-agecol${rboF.aging === b ? " is-active" : ""}" data-rbo-ag="${escapeHtml(b)}" title="${escapeHtml(b)}: ${n.toLocaleString()} - click to filter">` +
      `<span class="rbo-agecol-n">${n.toLocaleString()}</span>` +
      `<span class="rbo-agecol-bar" data-kpi="${RBO_AGING_KPI[b] || "total"}" style="height:${Math.max(2, Math.round(130 * n / amax))}px"></span>` +
      `<span class="rbo-agecol-label">${escapeHtml(b.replace(" days", "")).replace("Over 1 year", "&gt; 1 year")}${b.endsWith("days") ? "<br>days" : ""}</span></div>`;
  }).join("");

  // reasons: all of them, two-column list
  const rs = [...rboCount(all.filter((r) => rboMatch(r, "reason")), rboReasonKey).entries()].sort((a, b) => b[1] - a[1]);
  const rmax = Math.max(1, ...rs.map(([, n]) => n));
  $("#rbo-reasons").innerHTML = rs.map(([k, n]) =>
    `<div class="rbo-reason${rboF.reason === k ? " is-active" : ""}" data-rbo-rs="${escapeHtml(k)}" title="${escapeHtml(k)}: ${n.toLocaleString()}">` +
    `<span class="rbo-reason-name">${escapeHtml(k)}</span><span class="rbo-reason-track"><span style="width:${100 * n / rmax}%"></span></span>` +
    `<span class="rbo-reason-n">${n.toLocaleString()}</span></div>`).join("") || `<div class="hint-text">Nothing to show.</div>`;

  // by period: columns stacked by status
  const pr = all.filter((r) => rboMatch(r, "period"));
  const per = new Map();
  pr.forEach((r) => {
    const k = rboPeriodKey(r);
    const o = per.get(k) || { n: 0, s: {} };
    o.n++; o.s[r.reb_activity_status] = (o.s[r.reb_activity_status] || 0) + 1;
    per.set(k, o);
  });
  const billing = rboPeriodMode === "billing";
  const keys = [...per.keys()].sort((a, b) => {
    if (billing) { // billing period descriptions: order by the period id of any row
      const id = (k) => Number((pr.find((r) => rboPeriodKey(r) === k) || {}).id_billing_period || 0);
      return id(a) - id(b);
    }
    return a.localeCompare(b);
  });
  const pmax = Math.max(1, ...[...per.values()].map((o) => o.n));
  let prevYear = null;
  $("#rbo-periods").innerHTML = keys.map((k) => {
    const o = per.get(k);
    const yr = billing ? null : k.slice(0, 4);
    const newYear = yr && prevYear && yr !== prevYear;
    prevYear = yr;
    const segs = statuses.map(([c]) => o.s[c] ? `<span style="height:${100 * o.s[c] / o.n}%;background:${stColor(c)}" title="${escapeHtml(k)} - ${escapeHtml((statuses.find((s) => s[0] === c) || [])[1] || c)}: ${o.s[c]}"></span>` : "").join("");
    return `<div class="rbo-col${rboF.period === k ? " is-active" : ""}${newYear ? " rbo-yr" : ""}" data-rbo-pe="${escapeHtml(k)}" title="${escapeHtml(k)}: ${o.n.toLocaleString()} - click to filter">` +
      `<span class="rbo-col-n">${o.n.toLocaleString()}</span><span class="rbo-col-bar" style="height:${Math.max(2, Math.round(150 * Math.sqrt(o.n / pmax)))}px">${segs}</span>` +
      `<span class="rbo-col-label">${escapeHtml(k)}</span></div>`;
  }).join("") || `<div class="hint-text">Nothing to show.</div>`;
  $$("#rbo-period-seg button").forEach((b) => b.classList.toggle("is-active", b.dataset.mode === rboPeriodMode));

  // active filter chips text
  const labels = [];
  if (rboF.type) labels.push(`Type: ${rboF.type}`);
  if (rboF.status) labels.push(`Status: ${(statuses.find((s) => s[0] === rboF.status) || [, rboF.status])[1]}`);
  if (rboF.aging) labels.push(`Aging: ${rboF.aging}`);
  if (rboF.reason) labels.push(`Reason: ${rboF.reason}`);
  if (rboF.state) labels.push(`State: ${rboF.state}`);
  if (rboF.anom) labels.push(`Anomaly: ${rboF.anom}`);
  if (rboF.period) labels.push(`${billing ? "Billing period" : "Created"}: ${rboF.period}`);
  $("#rbo-active-filters").textContent = labels.join(" · ");

  // table
  const head = $("#rbo-table thead tr");
  head.innerHTML = RBO_COLUMNS.map((c) => {
    const arrow = rboSortKey === c.key ? `<span class="stats-table-sort-arrow">${rboSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    rboSortDir = rboSortKey === th.dataset.sort ? -rboSortDir : 1;
    rboSortKey = th.dataset.sort;
    rboRender();
  }));
  const rows = rboVisibleRows();
  const RBO_MAX = 3000;
  const tbody = $("#rbo-table tbody");
  const html = rows.slice(0, RBO_MAX).map((r) => {
    // v2: no full-row tint (most rows are > 90 days, the table went all red) - status + aging pills instead;
    // only activities with anomalous bill lines are tinted red.
    return `<tr${Number(r.anomalous_lines) > 0 ? ' class="kpi-tint" data-kpi="missing"' : ""}>` + RBO_COLUMNS.map((c) => {
      let v = c.date ? hxDate(String(r[c.key] ?? "").replace(/(\d{2}:\d{2}):\d{2}\.\d+$/, "$1")) : escapeHtml(r[c.key] ?? "");
      if (c.key === "status_en") v = `<span class="rbo-pill" data-kpi="${RBO_STATUS_KPI[r.reb_activity_status] || "total"}">${v}</span>`;
      if (c.key === "aging") v = `<span class="rbo-pill" data-kpi="${RBO_AGING_KPI[r.aging] || "total"}">${v}</span>`;
      if (c.key === "rebilling_state") v = `<span class="rbo-pill" data-kpi="${RBO_STATE_KPI[r.rebilling_state] || "total"}">${v}</span>`;
      if (c.key === "anomaly_reason" && r.anomaly_reason) v = `<span style="color:#dc2626;font-weight:600">⚠ ${v}</span>`;
      if (c.key === "create_date") v = v.replace(/ \d{2}:\d{2}$/, "");
      if (c.key === "bill_count" && r.bill_ids) v = `<span title="${escapeHtml(r.bill_ids)}">${v}</span>`;
      if (c.key === "description" && r.source) v = `<span title="ScriptGen: ${escapeHtml(r.source)}">🧩 ${v}</span>`;
      return `<td class="${c.num ? "hx-num" : ""}${c.mono ? " hx-mono" : ""}">${v}</td>`;
    }).join("") + `</tr>`;
  }).join("");
  tbody.innerHTML = html || `<tr><td colspan="${RBO_COLUMNS.length}" class="hint-text">${rboRows.length ? "No activities match the current filters." : "No open rebilling activities."}</td></tr>`;
  if (rows.length > RBO_MAX) tbody.insertAdjacentHTML("beforeend", `<tr><td colspan="${RBO_COLUMNS.length}" class="hint-text">Showing the first ${RBO_MAX.toLocaleString()} of ${rows.length.toLocaleString()} - narrow the filters or use Export CSV for all.</td></tr>`);
  renderFilteredCount("#rbo-filtered-count", rows.length, rboRows.length);
  $("#rbo-export-btn").disabled = rows.length === 0;
  $("#rbo-copy-btn").disabled = rows.length === 0;
}
$("#rbo-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-rbo-kpi]");
  if (!c) return;
  const f = c.dataset.rboKpi || null;
  rboF.kpi = rboF.kpi === f ? null : f;
  rboRender();
});
$("#rbo-panels").addEventListener("click", (e) => {
  const t = e.target.closest("[data-rbo-ty],[data-rbo-st],[data-rbo-ag],[data-rbo-rs],[data-rbo-pe],[data-rbo-state],[data-rbo-anom]");
  if (!t) return;
  const d = t.dataset;
  const toggle = (k, v) => { rboF[k] = rboF[k] === v ? null : v; };
  if (d.rboState !== undefined) toggle("state", d.rboState);
  else if (d.rboAnom !== undefined) toggle("anom", d.rboAnom);
  else if (d.rboAg !== undefined) toggle("aging", d.rboAg);
  else if (d.rboRs !== undefined) toggle("reason", d.rboRs);
  else if (d.rboPe !== undefined) toggle("period", d.rboPe);
  else if (d.rboTy !== undefined && d.rboSt !== undefined) {
    const same = rboF.type === d.rboTy && rboF.status === d.rboSt;
    rboF.type = same ? null : d.rboTy; rboF.status = same ? null : d.rboSt;
  } else if (d.rboTy !== undefined) { const same = rboF.type === d.rboTy && !rboF.status; rboF.type = same ? null : d.rboTy; rboF.status = null; }
  else if (d.rboSt !== undefined) { const same = rboF.status === d.rboSt && !rboF.type; rboF.status = same ? null : d.rboSt; rboF.type = null; }
  rboRender();
});
$("#rbo-period-seg").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-mode]");
  if (!b || b.dataset.mode === rboPeriodMode) return;
  rboPeriodMode = b.dataset.mode; rboF.period = null; rboRender();
});
// hero total / split-bar segments act like the KPI cards
$("#rbo-hero").addEventListener("click", (e) => {
  const c = e.target.closest("[data-rbo-kpi]");
  if (!c) return;
  const f = c.dataset.rboKpi || null;
  rboF.kpi = f && rboF.kpi === f ? null : f;
  rboRender();
});
$("#rbo-filter-search").addEventListener("input", () => {
  const n = rboSearchTerms().length;
  $("#rbo-filter-search-count").textContent = n > 1 ? `${n} values` : "";
  rboRender();
});
$("#rbo-clear-btn").addEventListener("click", () => {
  rboF = { kpi: null, type: null, status: null, aging: null, reason: null, period: null, state: null, anom: null };
  $("#rbo-filter-search").value = "";
  $("#rbo-filter-search-count").textContent = "";
  rboRender();
});
$("#rbo-detect-btn").addEventListener("click", async () => {
  const btn = $("#rbo-detect-btn");
  btn.disabled = true;
  $("#rbo-summary").textContent = "Loading open rebilling activities…";
  try {
    const data = await api("/api/rebilling-monitor/open", { method: "POST" });
    rboRows = data.rows || [];
    rboBuckets = data.aging_buckets || [];
    rboStates = data.states || [];
    rboDnNames = data.dn_status_names || {};
    $("#rbo-acts-title").hidden = false;
    $("#rbo-panels").hidden = false;
    $("#rbo-filter-row").hidden = false;
    const pend = rboRows.filter(RBO_KPI_PRED.pending).length;
    $("#rbo-summary").textContent = `${data.count.toLocaleString()} open rebilling activit${data.count === 1 ? "y" : "ies"} (${pend.toLocaleString()} Pending, ${(data.count - pend).toLocaleString()} In process) - loaded in ${((data.elapsed_ms || 0) / 1000).toFixed(1)}s.`;
    rboRender();
  } catch (err) {
    $("#rbo-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#rbo-copy-btn").addEventListener("click", async () => {
  const ids = rboVisibleRows().map((r) => r.id_rebilling_activity).join("\n");
  try { await navigator.clipboard.writeText(ids); showToast(`Copied ${rboVisibleRows().length} activity id(s).`); }
  catch { showToast("Copy failed - use Export CSV.", true); }
});
$("#rbo-export-btn").addEventListener("click", () => {
  const rows = rboVisibleRows();
  if (!rows.length) return;
  const keys = RBO_COLUMNS.map((c) => c.key).concat(["reb_activity_status", "reb_activity_type", "reason_type", "created_month", "id_billing_period", "bill_ids", "id_customer", "bills_number", "source"]);
  const lines = [keys.join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = "open_rebillings.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- Temp Dashboard tab 5 "DDI eligibility x complaints" (RJ 2026-10-18) ----
// "create new temp dashboard with all this customer select * from
// EWA_DDI_ELIGIBILITY, connect to gccc_complaint, with complaint type
// 4102COMTYP and 4103COMTYP" - temp_dashboard.build_ddi_complaint_query.
// Columns come from the server (every EWA column + complaint columns).
let tddiRows = [], tddiCols = [], tddiLoaded = false, tddiSortKey = null, tddiSortDir = 1;
let tddiF = { kpi: null, last: null, s4102: null, s4103: null };
const TDDI_FIRST = ["account", "id_payment_form", "n_complaints", "n_4102", "n_4103", "last_complaint_ref", "last_type",
  "last_status_en", "last_complaint_date", "last_4102_status_en", "last_4103_status_en", "first_complaint_date"];
const TDDI_HIDE = new Set(["last_type_code", "last_status", "last_4102_status", "last_4103_status"]);
const TDDI_LABEL = { account: "Account", id_payment_form: "Payment form", n_complaints: "Complaints", n_4102: "4102 DD Set Up", n_4103: "4103 Internal DD",
  last_complaint_ref: "Latest complaint", last_type: "Latest type", last_status_en: "Latest status", last_complaint_date: "Latest created",
  last_complaint_update: "Latest updated", last_4102_status_en: "4102 latest status", last_4103_status_en: "4103 latest status",
  first_complaint_date: "First complaint" };
const TDDI_KPI_PRED = {
  with: (r) => Number(r.n_complaints) > 0,
  without: (r) => !Number(r.n_complaints),
  both: (r) => Number(r.n_4102) > 0 && Number(r.n_4103) > 0,
  only4102: (r) => Number(r.n_4102) > 0 && !Number(r.n_4103),
  only4103: (r) => Number(r.n_4103) > 0 && !Number(r.n_4102),
  multi: (r) => Number(r.n_complaints) > 1,
};
const tddiKey = { last: (r) => r.last_status_en || "(none)", s4102: (r) => r.last_4102_status_en || "(no 4102)", s4103: (r) => r.last_4103_status_en || "(no 4103)" };
function tddiColumns() {
  const rest = tddiCols.filter((c) => !TDDI_FIRST.includes(c) && !TDDI_HIDE.has(c));
  return TDDI_FIRST.filter((c) => tddiCols.includes(c)).concat(rest);
}
function tddiMatch(r, skip) {
  if (skip !== "kpi" && tddiF.kpi && !TDDI_KPI_PRED[tddiF.kpi](r)) return false;
  for (const k of ["last", "s4102", "s4103"]) if (skip !== k && tddiF[k] && tddiKey[k](r) !== tddiF[k]) return false;
  const terms = $("#tddi-filter-search").value.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (terms.length) {
    const hay = [r.account, r.id_payment_form, r.last_complaint_ref].map((v) => String(v ?? "").toLowerCase()).join(" | ");
    if (!terms.some((t) => hay.includes(t))) return false;
  }
  return true;
}
function tddiVisibleRows() {
  let rows = tddiRows.filter((r) => tddiMatch(r));
  if (tddiSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[tddiSortKey], b[tddiSortKey], tddiSortDir));
  return rows;
}
function tddiRender() {
  const base = tddiRows.filter((r) => tddiMatch(r, "kpi"));
  const cnt = (k) => base.filter(TDDI_KPI_PRED[k]).length;
  const cards = [
    ["total", "👥", "Rows loaded", base.length, null],
    ["complete", "📨", "With 4102/4103 complaint", cnt("with"), "with"],
    ["nulls", "🚫", "Without complaint", cnt("without"), "without"],
    ["services", "🏦", "Only 4102 DD Set Up", cnt("only4102"), "only4102"],
    ["water", "🔁", "Only 4103 Internal DD", cnt("only4103"), "only4103"],
    ["outstanding", "🔗", "Both types", cnt("both"), "both"],
    ["pending", "📚", "More than 1 complaint", cnt("multi"), "multi"],
  ];
  $("#tddi-kpi-row").innerHTML = cards.map(([kpi, icon, label, value, f]) => {
    const active = f ? tddiF.kpi === f : !tddiF.kpi;
    return `<div class="kpi-card kpi-card-clickable${active ? " is-active" : ""}" data-kpi="${kpi}" data-tddi-kpi="${f ?? ""}" title="Click to filter - click again to clear">` +
      `<div class="kpi-value">${value.toLocaleString()}</div><div class="kpi-label"><span class="kpi-card-icon">${icon}</span>${escapeHtml(label)}</div></div>`;
  }).join("");
  for (const k of ["last", "s4102", "s4103"]) {
    const m = rboCount(tddiRows.filter((r) => tddiMatch(r, k)), tddiKey[k]);
    $(`#tddi-${k}`).innerHTML = rboBarsHtml([...m.entries()].sort((a, b) => b[1] - a[1]), `data-tddi-${k}`, tddiF[k]);
  }
  $("#tddi-active-filters").textContent = [["last", "Latest"], ["s4102", "4102"], ["s4103", "4103"]]
    .filter(([k]) => tddiF[k]).map(([k, l]) => `${l}: ${tddiF[k]}`).join(" · ");
  const cols = tddiColumns();
  const head = $("#tddi-table thead tr");
  head.innerHTML = cols.map((c) => {
    const arrow = tddiSortKey === c ? `<span class="stats-table-sort-arrow">${tddiSortDir === 1 ? "▲" : "▼"}</span>` : "";
    return `<th class="stats-table-th-sortable" data-sort="${c}">${escapeHtml(TDDI_LABEL[c] || c)}${arrow}</th>`;
  }).join("");
  head.querySelectorAll("th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    tddiSortDir = tddiSortKey === th.dataset.sort ? -tddiSortDir : 1;
    tddiSortKey = th.dataset.sort;
    tddiRender();
  }));
  const rows = tddiVisibleRows();
  const MAX = 3000;
  const dateCol = (c) => /date|update$/.test(c);
  $("#tddi-table tbody").innerHTML = rows.slice(0, MAX).map((r) => {
    const kpi = !Number(r.n_complaints) ? "" : (Number(r.n_4102) && Number(r.n_4103) ? "outstanding" : Number(r.n_4102) ? "services" : "water");
    return `<tr class="${kpi ? "kpi-tint" : ""}" ${kpi ? `data-kpi="${kpi}"` : ""}>` + cols.map((c) => {
      const raw = String(r[c] ?? "");
      const v = dateCol(c) ? hxDate(raw.replace(/(\d{2}:\d{2}):\d{2}\.\d+$/, "$1")) : escapeHtml(raw);
      return `<td class="${/^(n_|bill_amount|outstanding|debt|credit|calculated)/.test(c) ? "hx-num" : ""}${c === "account" || c === "id_payment_form" ? " hx-mono" : ""}">${v}</td>`;
    }).join("") + `</tr>`;
  }).join("") || `<tr><td colspan="${cols.length}" class="hint-text">${tddiRows.length ? "No rows match the current filters." : "No rows."}</td></tr>`;
  if (rows.length > MAX) $("#tddi-table tbody").insertAdjacentHTML("beforeend", `<tr><td colspan="${cols.length}" class="hint-text">Showing the first ${MAX.toLocaleString()} of ${rows.length.toLocaleString()} - narrow the filters or use Export CSV for all.</td></tr>`);
  renderFilteredCount("#tddi-filtered-count", rows.length, tddiRows.length);
  $("#tddi-export-btn").disabled = rows.length === 0;
  $("#tddi-copy-btn").disabled = rows.length === 0;
}
$("#tddi-kpi-row").addEventListener("click", (e) => {
  const c = e.target.closest("[data-tddi-kpi]");
  if (!c) return;
  const f = c.dataset.tddiKpi || null;
  tddiF.kpi = tddiF.kpi === f ? null : f;
  tddiRender();
});
$("#tddi-panels").addEventListener("click", (e) => {
  for (const k of ["last", "s4102", "s4103"]) {
    const t = e.target.closest(`[data-tddi-${k}]`);
    if (t) { const v = t.getAttribute(`data-tddi-${k}`); tddiF[k] = tddiF[k] === v ? null : v; tddiRender(); return; }
  }
});
$("#tddi-filter-search").addEventListener("input", () => {
  const n = $("#tddi-filter-search").value.split(/[\s,;]+/).filter(Boolean).length;
  $("#tddi-filter-search-count").textContent = n > 1 ? `${n} values` : "";
  tddiRender();
});
$("#tddi-clear-btn").addEventListener("click", () => {
  tddiF = { kpi: null, last: null, s4102: null, s4103: null };
  $("#tddi-filter-search").value = ""; $("#tddi-filter-search-count").textContent = "";
  tddiRender();
});
$("#tddi-scope").addEventListener("change", () => $("#tddi-detect-btn").click());
$("#tddi-detect-btn").addEventListener("click", async () => {
  const btn = $("#tddi-detect-btn");
  btn.disabled = true;
  tddiLoaded = true;
  $("#tddi-summary").textContent = "Loading (about 10-20s)…";
  try {
    const scope = $("#tddi-scope").value;
    const data = await api("/api/temp-dashboard/ddi-complaints", { method: "POST", body: { scope } });
    tddiRows = data.rows || [];
    tddiCols = data.columns || [];
    tddiF = { kpi: null, last: null, s4102: null, s4103: null };
    $("#tddi-panels").hidden = false;
    $("#tddi-filter-row").hidden = false;
    const tot = Number(data.ewa_total || 0), w = Number(data.ewa_with_complaint || 0);
    const capped = scope !== "with" && data.count >= data.row_cap ? ` (capped at ${Number(data.row_cap).toLocaleString()} - Export CSV holds these rows only)` : "";
    $("#tddi-summary").textContent = `EWA_DDI_ELIGIBILITY: ${tot.toLocaleString()} customers - ${w.toLocaleString()} with a 4102/4103 complaint, ${(tot - w).toLocaleString()} without. Loaded ${data.count.toLocaleString()} row(s)${capped} in ${((data.elapsed_ms || 0) / 1000).toFixed(1)}s.`;
    tddiRender();
  } catch (err) {
    $("#tddi-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#tddi-copy-btn").addEventListener("click", async () => {
  const rows = tddiVisibleRows();
  try { await navigator.clipboard.writeText(rows.map((r) => r.account).join("\n")); showToast(`Copied ${rows.length} account(s).`); }
  catch { showToast("Copy failed - use Export CSV.", true); }
});
$("#tddi-export-btn").addEventListener("click", () => {
  const rows = tddiVisibleRows();
  if (!rows.length) return;
  const keys = tddiColumns().concat([...TDDI_HIDE]);
  const lines = [keys.join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = "ddi_eligibility_complaints.csv";
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
});

// ---- FIX BILLING CAMPAIGN 2026 (RJ 2026-10-18) ----
// EWA_DDI_ELIGIBILITY + subsidy wallet (credit, behaviour) + /mobileapp/complaint
// request + linked RCCS with its 4 attributes. See app/core/fix_billing_campaign.py.
let fbcRows = [], fbcEwaCols = [], fbcSortKey = null, fbcSortDir = 1;
let fbcF = { kpi: null, beh: null, rst: null, rtype: null, range: null, issue: null, fday: null };
// RJ 2026-11-17: "add it in the dashboard to show the fix day in the details from the ewa subsidy
// wallet" - EWA_GCCOM_SUBSIDY_WALLET.FIXED_DAY bucket per customer (clickable filter)
const FBC_FDAY_NULL = "Wallet, no payment day (NULL)";
function fbcFdayKey(r) {
  if (!r.has_wallet) return "(no wallet)";
  const n = fbcNum(r.wallet_fixed_day);
  return n === null ? FBC_FDAY_NULL : `Day ${n}`;
}
const FBC_RANGES = [[0, "0"], [50, "0-50"], [100, "50-100"], [250, "100-250"], [500, "250-500"], [Infinity, "> 500"]];
const FBC_RANGE_KPI = { "0": "case0", "0-50": "complete", "50-100": "services", "100-250": "pending", "250-500": "stuck", "> 500": "missing" };
const fbcNum = (v) => { const n = Number(String(v ?? "").replace(/,/g, "")); return String(v ?? "").trim() === "" || !Number.isFinite(n) ? null : n; };
const fbcMoney = (v) => { const n = fbcNum(v); return n === null ? "" : n.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 }); };
// RJ 2026-10-28: "for the credit amount we will get it from the wallet movement table" - credit =
// EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT WALMOV0001 amount (wallet_credit_amount), not the live balance.
const FBC_CREDIT = "wallet_credit_amount";
function fbcRange(r) {
  const n = fbcNum(r[FBC_CREDIT]);
  if (n === null) return "(no wallet)";
  if (n <= 0) return "0";
  return FBC_RANGES.find(([lim]) => n <= lim)[1];
}
const fbcBehKey = (r) => (r.cod_behaviour ? `${r.behaviour_desc || "?"} (${r.cod_behaviour})` : "(no wallet)");
const fbcRstKey = (r) => r.rccs_status_en || (r.has_request ? "(no RCCS found)" : "(no request)");
// RJ 2026-10-18: the 3 main RCCS groups - 4102 = Direct Debit Request; 4103 = No Bank when the
// no-bank amount (RCCS attribute RCCSNOBAMT, request noBankAmount when no RCCS) is filled,
// otherwise Benefit. Same rule as fix_billing_campaign.category() on the server.
function fbcCategory(r) {
  if (r.category) return r.category;
  const t = String(r.req_complaint_type || "").trim();
  if (t === "4102COMTYP") return "Direct Debit Request";
  if (t === "4103COMTYP") {
    const nob = String(r.id_complaint || "").trim() ? r.att_nobank_amt : r.req_nobank_amount;
    return String(nob ?? "").trim() === "" ? "Benefit" : "No Bank";
  }
  return "Other";
}
const fbcTypeKey = (r) => fbcCategory(r);
const FBC_CATEGORIES = ["Direct Debit Request", "No Bank", "Benefit"];
const FBC_TYPE_NAMES = { "4102COMTYP": "4102 Direct Debit Set Up", "4103COMTYP": "4103 Internal - DD Request",
  "Direct Debit Request": "4102COMTYP", "No Bank": "4103COMTYP with No Bank Amount", "Benefit": "4103COMTYP, no No Bank Amount", "Other": "no / other request type" };
const FBC_KPI_PRED = {
  wallet: (r) => r.has_wallet, request: (r) => r.has_request, rccs: (r) => r.has_rccs,
  full: (r) => r.has_wallet && r.has_request && r.has_rccs,
  noRccs: (r) => r.has_request && !r.has_rccs, noWallet: (r) => r.has_request && !r.has_wallet,
  issues: (r) => (r.issues || []).length > 0, multi: (r) => Number(r.req_count) > 1,
  // RJ 2026-10-18: "add a kpi for more than 1 account in an rccs number"
  sharedRccs: (r) => Number(r.rccs_accounts) > 1,
  // RJ 2026-10-29: account with more than one RCCS (successful requests)
  multiRccs: (r) => fbcRccsN(r) > 1,
  // RJ 2026-11-01: "include it but add a filter, i want to see them" - wallet exists, RCCS Canceled
  walletCancelled: (r) => r.has_wallet && fbcIsCancelled(r),
  notInEwa: (r) => String(r.in_ewa || "").toUpperCase() !== "YES",
  // RJ 2026-10-25: request has a deductionDay but the wallet's FIXED_DAY (payment day) is null
  dayNoWalletDay: (r) => String(r.req_deduction_day ?? "").trim() !== "" && r.has_wallet && String(r.wallet_fixed_day ?? "").trim() === "",
  // RJ 2026-10-25: "no bank with no paymentDAy in credit wallet table"
  nobankNoWalletDay: (r) => fbcCategory(r) === "No Bank" && r.has_wallet && String(r.wallet_fixed_day ?? "").trim() === "",
};
// how many accounts point at the same RCCS reference (latest request per account)
function fbcMarkShared(rows) {
  const m = new Map();
  rows.forEach((r) => { if (r.rccs_ref) { const s = m.get(r.rccs_ref) || new Set(); s.add(r.account); m.set(r.rccs_ref, s); } });
  rows.forEach((r) => {
    const s = r.rccs_ref ? m.get(r.rccs_ref) : null;
    r.rccs_accounts = s ? s.size : "";
    r.rccs_other_accounts = s && s.size > 1 ? [...s].filter((a) => a !== r.account).join(", ") : "";
  });
}
// column groups: [group label, accent, columns]
const FBC_GROUPS = [
  // RJ 2026-10-21: rows come from the requests; "In EWA" = also in EWA_DDI_ELIGIBILITY (info)
  ["Customer", "#6366f1", [["account", "Account", "mono"], ["rccs_n", "Multi RCCS", "multi"], ["id_payment_form", "Payment form", "mono"], ["category", "RCCS group", "cat"], ["req_complaint_type", "Type", "type"], ["in_ewa", "In EWA"], ["link_state", "Link"]]],
  ["Subsidy wallet", "#10b981", [["wallet_credit_amount", "Credit (movement WALMOV0001)", "money"], ["wallet_credit_date", "Credit date", "date"], ["wallet_balance", "Balance", "money"], ["cod_behaviour", "Behaviour", "beh"], ["wallet_fixed_day", "Payment day (wallet FIXED_DAY)", "num"], ["wallet_updated", "Wallet updated", "date"]]],
  // RJ 2026-10-18 v2: "for third table for json, just show 1 column for JSON and just display,
  // request CREDIT, NO_BANK, DEDUCTION" - JSON opens the raw request on demand.
  // RJ 2026-11-09: main table = EWA_GCCOM_FIXED_BILLING (1 row per active enrolment)
  ["Fixed billing (EWA_GCCOM_FIXED_BILLING)", "#14b8a6", [["fb_enrollment_date", "Enrolled", "date"], ["fb_monthly_amount", "Monthly amount", "money"],
    ["fb_from_period", "From period", "mono"], ["has_request", "Has request"]]],
  ["Request (JSON)", "#0ea5e9", [["req_id", "JSON", "json"], ["req_date", "Request date", "date"],["req_credit_amount", "CREDIT", "money"],
    ["req_nobank_amount", "NO_BANK", "money"], ["req_deduction_amount", "DEDUCTION", "money"], ["req_deduction_day", "Payment day (request deductionDay)", "num"]]],
  ["RCCS (GCCC_COMPLAINT)", "#f59e0b", [["rccs_ref", "RCCS", "mono"], ["rccs_accounts", "Accounts on RCCS", "shared"], ["rccs_status_en", "Status", "rst"], ["rccs_date", "Created", "date"],
    ["att_credit_amt", "CREDITAMT", "money"], ["att_nobank_amt", "NOBANK AMT", "money"], ["att_credit_usage", "Credit usage", "usage"],
    ["att_deduction_amt", "Deduction amount", "money"], ["att_deduction_day", "Payment day (RCCS RCCSDEDDAT)", "num"]]],
  ["Checks", "#ef4444", [["issue_text", "Issues", "issues"]]],
];
function fbcColumns() {
  const groups = FBC_GROUPS.map((g) => [...g]);
  if ($("#fbc-ewa-cols").checked) {
    const skip = new Set(["account", "id_payment_form"]);
    groups.push(["EWA_DDI_ELIGIBILITY (info)", "#64748b", fbcEwaCols.filter((c) => !skip.has(c)).map((c) => { const n = c.replace(/^ewa_/, ""); return [c, n, /^(bill_amount|outstanding|debt|credit|calculated)/.test(n) ? "money" : ""]; })]);
  }
  return groups;
}
// ---- RJ 2026-10-28: "i only want to see 1 account and 1 rccs, only the successful request,
// create a 3rd tab for those with multi rccs, for both remove the cancelled by default but add a
// tick button to include them, i also want to have date and time filter and range filter".
// Rows = one per (account, RCCS) from successful requests. Campaign tab = accounts with exactly 1
// RCCS, Multi RCCS tab = 2+; cancelled RCCS (COMPLST001) are left out of the rows AND the count
// unless the tab's "Include cancelled RCCS" box is ticked.
let FBC_CANCELLED = "COMPLST001";
const fbcIsCancelled = (r) => String(r.rccs_status || "") === FBC_CANCELLED;
// per-account RCCS count within the pool (cancelled in / out) -> Map account -> n
function fbcRccsCounts(includeCancelled) {
  const m = new Map();
  // RJ 2026-11-09: rows are now 1 per fixed-billing account - the RCCS count comes from the server
  // (ACC_RCCS_COUNT = distinct RCCS of the account's successful requests)
  fbcRows.forEach((r) => {
    if (r.acc_rccs_count !== undefined && r.acc_rccs_count !== "") m.set(r.account, Number(String(r.acc_rccs_count).replace(/,/g, "")) || 0);
    else if (includeCancelled || !fbcIsCancelled(r)) m.set(r.account, (m.get(r.account) || 0) + 1);
  });
  return m;
}
let fbcMainCounts = new Map();
function fbcRecount() {
  fbcMainCounts = fbcRccsCounts($("#fbc-incl-cancel").checked);
  fbcRows.forEach((r) => { r.rccs_n = fbcMainCounts.get(r.account) || ""; });   // also exported in the CSV
}
// RJ 2026-10-29: "i want to see all successful in messages in, and the account, then just add a
// marker if there are multi rccs for the account" - every successful request row is shown again;
// fbcRccsN(r) = RCCS count of the account (same cancelled rule) -> "Multi RCCS" marker + KPI.
const fbcInMain = (r) => $("#fbc-incl-cancel").checked || !fbcIsCancelled(r);
const fbcRccsN = (r) => fbcMainCounts.get(r.account) || 0;
const fbcDtKey = (v) => String(v ?? "").replace("T", " ").slice(0, 16);   // "YYYY-MM-DD HH:MM"
// date-time + credit range check for a tab (prefix "fbc" / "fmr")
function fbcRangeOk(r, p) {
  const from = $(`#${p}-dt-from`).value, to = $(`#${p}-dt-to`).value;
  const d = fbcDtKey(r.req_date);
  if (from && d < fbcDtKey(from)) return false;
  if (to && d > fbcDtKey(to)) return false;
  const lo = $(`#${p}-cr-min`).value, hi = $(`#${p}-cr-max`).value;
  if (lo !== "" || hi !== "") {
    const c = parseFloat(String(r[FBC_CREDIT] ?? "").replace(/,/g, ""));   // wallet movement WALMOV0001
    if (!Number.isFinite(c)) return false;
    if (lo !== "" && c < parseFloat(lo)) return false;
    if (hi !== "" && c > parseFloat(hi)) return false;
  }
  return true;
}
function fbcMatch(r, skip) {
  if (!fbcInMain(r) || !fbcRangeOk(r, "fbc")) return false;
  if (skip !== "kpi" && fbcF.kpi && !FBC_KPI_PRED[fbcF.kpi](r)) return false;
  if (skip !== "beh" && fbcF.beh && fbcBehKey(r) !== fbcF.beh) return false;
  if (skip !== "rst" && fbcF.rst && fbcRstKey(r) !== fbcF.rst) return false;
  if (skip !== "rtype" && fbcF.rtype && fbcTypeKey(r) !== fbcF.rtype) return false;
  if (skip !== "range" && fbcF.range && fbcRange(r) !== fbcF.range) return false;
  if (skip !== "issue" && fbcF.issue && !(r.issues || []).includes(fbcF.issue)) return false;
  if (skip !== "fday" && fbcF.fday && fbcFdayKey(r) !== fbcF.fday) return false;   // RJ 2026-11-17
  // RJ 2026-10-21 "the search is very slow": terms are parsed once per keystroke (not per
  // row), each row's search text is built once, and a pasted list (> 20 values) is an
  // exact Set lookup instead of substring scans.
  if (fbcTerms.length) {
    if (fbcTermSet) {
      if (!(fbcTermSet.has(String(r.account ?? "").toLowerCase()) || fbcTermSet.has(String(r.id_payment_form ?? "").toLowerCase())
        || fbcTermSet.has(String(r.rccs_ref ?? "").toLowerCase()) || fbcTermSet.has(String(r.id_wallet ?? "").toLowerCase()))) return false;
    } else {
      if (r._hay === undefined) r._hay = [r.account, r.id_payment_form, r.rccs_ref, r.id_wallet].map((v) => String(v ?? "").toLowerCase()).join(" | ");
      if (!fbcTerms.some((t) => r._hay.includes(t))) return false;
    }
  }
  return true;
}
let fbcTerms = [], fbcTermSet = null;
function fbcUpdateTerms() {
  fbcTerms = $("#fbc-filter-search").value.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  fbcTermSet = fbcTerms.length > 20 ? new Set(fbcTerms) : null;
}
function fbcVisibleRows() {
  let rows = fbcRows.filter((r) => fbcMatch(r));
  if (fbcSortKey) rows = [...rows].sort((a, b) => _hierCompareValues(a[fbcSortKey], b[fbcSortKey], fbcSortDir));
  else if (fbcF.kpi === "sharedRccs") rows = [...rows].sort((a, b) => String(a.rccs_ref).localeCompare(String(b.rccs_ref)));  // keep each RCCS's accounts together
  else if (fbcF.kpi === "multiRccs") rows = [...rows].sort((a, b) => String(a.account).localeCompare(String(b.account)) || String(a.req_date).localeCompare(String(b.req_date)));  // keep each account's RCCS together
  return rows;
}
function fbcListHtml(entries, attr, active, kpiOf, extraOf) {
  const max = Math.max(1, ...entries.map(([, n]) => n));
  return entries.map(([k, n]) => {
    const kpi = kpiOf ? kpiOf(k) : null;
    return `<div class="rbo-reason${active === k ? " is-active" : ""}" ${attr}="${escapeHtml(k)}" title="${escapeHtml(k)}: ${n.toLocaleString()} - click to filter">` +
      `<span class="rbo-reason-name">${escapeHtml(k)}${extraOf ? `<small class="rbo-sub" style="margin-left:6px">${extraOf(k)}</small>` : ""}</span>` +
      `<span class="rbo-reason-track"><span${kpi ? ` data-kpi="${kpi}"` : ""} style="width:${100 * n / max}%"></span></span>` +
      `<span class="rbo-reason-n">${n.toLocaleString()}</span></div>`;
  }).join("") || `<div class="hint-text">Nothing to show.</div>`;
}
// v2 dashboard (RJ 2026-10-18: "I am more focused on the Type and number of customer.
// wallet credit can be one widget"): type cards + one wallet widget + type x RCCS status.
const FBC_TYPE_COLOR = { "Direct Debit Request": "#0ea5e9", "No Bank": "#f59e0b", "Benefit": "#a855f7", "Other": "#64748b" };
const FBC_TYPE_ICON = { "Direct Debit Request": "🏦", "No Bank": "💵", "Benefit": "🎁", "Other": "❔" };
// hollow (donut) chart: one arc per category, click = filter
function fbcDonutSvg(entries, total, active) {
  const R = 78, C = 2 * Math.PI * R, gap = entries.length > 1 ? 4 : 0;
  let off = 0;
  const arcs = entries.map(([k, n]) => {
    const len = total ? Math.max(0, (C * n) / total - gap) : 0;
    const arc = `<circle class="fbc-donut-arc${active === k ? " is-active" : ""}${active && active !== k ? " is-dim" : ""}" data-fbc-rtype="${escapeHtml(k)}" r="${R}" cx="100" cy="100" fill="none"
      stroke="${FBC_TYPE_COLOR[k] || "#64748b"}" stroke-width="22" stroke-linecap="butt"
      stroke-dasharray="${len.toFixed(2)} ${(C - len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}"
      style="--glow:${FBC_TYPE_COLOR[k] || "#64748b"}"><title>${escapeHtml(k)}: ${n.toLocaleString()} (${total ? (100 * n / total).toFixed(1) : 0}%)</title></circle>`;
    off += (C * n) / (total || 1);
    return arc;
  }).join("");
  const sel = active ? entries.find(([k]) => k === active) : null;
  return `<svg viewBox="0 0 200 200" class="fbc-donut" role="img" aria-label="Customers by RCCS group">
    <defs><linearGradient id="fbcRing" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="rgba(99,102,241,.10)"/><stop offset="1" stop-color="rgba(14,165,233,.04)"/></linearGradient></defs>
    <circle r="${R}" cx="100" cy="100" fill="none" stroke="url(#fbcRing)" stroke-width="22"/>
    <circle r="${R - 20}" cx="100" cy="100" fill="none" stroke="var(--card-border)" stroke-width="1" stroke-dasharray="2 4"/>
    <g transform="rotate(-90 100 100)">${arcs}</g>
    <text x="100" y="94" text-anchor="middle" class="fbc-donut-n">${(sel ? sel[1] : total).toLocaleString()}</text>
    <text x="100" y="116" text-anchor="middle" class="fbc-donut-l">${escapeHtml(sel ? sel[0] : "customers")}</text>
  </svg>`;
}
function fbcRenderDash() {
  const sum = (rows, key) => rows.reduce((s, r) => s + (fbcNum(r[key]) || 0), 0);
  // 1. type cards (customers per type, under every filter except type)
  const tRows = fbcRows.filter((r) => fbcMatch(r, "rtype"));
  const tc = rboCount(tRows, fbcTypeKey);
  const tTotal = tRows.length || 1;
  // the 3 main groups always shown (even at 0), "Other" only when present
  const typeKeys = FBC_CATEGORIES.concat([...tc.keys()].filter((k) => !FBC_CATEGORIES.includes(k)));
  const rstMini = (rows) => {
    const m = rboCount(rows, fbcRstKey);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4)
      .map(([k, n]) => `<span>${escapeHtml(k)} <b>${n.toLocaleString()}</b></span>`).join("") || "<span>-</span>";
  };
  const donutEntries = typeKeys.map((k) => [k, tc.get(k) || 0]);
  $("#fbc-types").innerHTML =
    `<div class="fbc-donut-card">${fbcDonutSvg(donutEntries, tRows.length, fbcF.rtype)}` +
      `<div class="fbc-donut-legend">${donutEntries.map(([k, n]) =>
        `<span class="${fbcF.rtype === k ? "is-active" : ""}" data-fbc-rtype="${escapeHtml(k)}"><i style="background:${FBC_TYPE_COLOR[k] || "#64748b"}"></i>${escapeHtml(k)}<b>${tRows.length ? Math.round(100 * n / tRows.length) : 0}%</b></span>`).join("")}` +
      `${fbcF.rtype ? `<span class="fbc-donut-all" data-fbc-rtype-all="1">✕ show all</span>` : ""}</div></div>` +
    `<div class="fbc-cat-cards">${typeKeys.map((k) => {
      const n = tc.get(k) || 0, rows = tRows.filter((r) => fbcTypeKey(r) === k), pct = tRows.length ? Math.round(100 * n / tRows.length) : 0;
      const color = FBC_TYPE_COLOR[k] || "#f59e0b";
      return `<div class="fbc-type${fbcF.rtype === k ? " is-active" : ""}${n ? "" : " is-empty"}" style="--t:${color}" data-fbc-rtype="${escapeHtml(k)}" title="Click to filter: ${escapeHtml(k)}">` +
        `<span class="fbc-type-label"><span class="fbc-cat-ico">${FBC_TYPE_ICON[k] || "•"}</span>${escapeHtml(k)}</span>` +
        `<b class="fbc-type-n">${n.toLocaleString()}</b>` +
        `<span class="fbc-type-bar"><span style="width:${pct}%"></span></span>` +
        `<span class="fbc-type-sub">${pct}% · ${escapeHtml(FBC_TYPE_NAMES[k] || "")} · credit ${fbcMoney(sum(rows, FBC_CREDIT))}</span>` +
        `<span class="fbc-type-mini">${rstMini(rows)}</span></div>`;
    }).join("")}</div>`;

  // 2. wallet credit - one widget
  const wRows = fbcRows.filter((r) => fbcMatch(r) && r.has_wallet);
  const bals = wRows.map((r) => fbcNum(r[FBC_CREDIT])).filter((n) => n !== null);
  const total = bals.reduce((s, n) => s + n, 0);
  const rg = rboCount(wRows, fbcRange);
  const rgKeys = FBC_RANGES.map((x) => x[1]);
  const rgTot = Math.max(1, wRows.length);
  // RJ 2026-10-21: "in the kpi, i want to also filter and see the percentage of the credit
  // behaviour" - one clickable card per behaviour (count, % of wallets, credit); counted
  // without the behaviour filter itself so the other behaviours stay visible while filtering.
  const bRows = fbcRows.filter((r) => fbcMatch(r, "beh") && r.has_wallet);
  const bTot = Math.max(1, bRows.length);
  const bCount = rboCount(bRows, fbcBehKey);
  const bKpi = (k) => (/Freeze/.test(k) ? "missing" : /Oustanding|Outstanding/.test(k) ? "pending" : "complete");
  const bKeys = [...bCount.keys()].sort((a, b) => bCount.get(b) - bCount.get(a));
  const beh = `<div class="fbc-beh-strip">${bKeys.map((k) => `<span data-kpi="${bKpi(k)}" data-fbc-beh="${escapeHtml(k)}" class="${fbcF.beh === k ? "is-active" : ""}" style="flex:${bCount.get(k)}" title="${escapeHtml(k)}: ${bCount.get(k).toLocaleString()} - click to filter"></span>`).join("")}</div>` +
    `<div class="fbc-beh-cards">${bKeys.map((k) => {
      const n = bCount.get(k);
      const rowsK = bRows.filter((r) => fbcBehKey(r) === k);
      return `<button type="button" class="fbc-beh-card${fbcF.beh === k ? " is-active" : ""}" data-kpi="${bKpi(k)}" data-fbc-beh="${escapeHtml(k)}" title="Click to filter, click again to clear">` +
        `<span class="fbc-beh-name">${escapeHtml(k)}</span>` +
        `<span class="fbc-beh-pct">${(100 * n / bTot).toFixed(1)}%</span>` +
        `<span class="fbc-beh-sub">${n.toLocaleString()} wallet(s) · credit ${fbcMoney(sum(rowsK, FBC_CREDIT))}</span></button>`;
    }).join("")}</div>`;
  $("#fbc-wallet").innerHTML =
    `<span class="fbc-type-label" title="Credit = EWA_GCCOM_SUBSIDY_WALLET_MOVEMENT.AMOUNT, MOVEMENT_TYPE WALMOV0001 (via the wallet)">👛 Wallet credit (WALLET_MOVEMENT WALMOV0001)</span>` +
    `<b class="fbc-wallet-total">${fbcMoney(total)}</b>` +
    `<div class="fbc-wallet-stats"><div>Customers<b>${wRows.length.toLocaleString()}</b></div>` +
      `<div>Average<b>${fbcMoney(bals.length ? total / bals.length : 0)}</b></div>` +
      `<div>Max<b>${fbcMoney(bals.length ? bals.reduce((a, b) => (b > a ? b : a), -Infinity) : 0)}</b></div>` +
      `<div>RCCS CREDITAMT<b>${fbcMoney(sum(wRows, "att_credit_amt"))}</b></div></div>` +
    `<div class="fbc-wallet-strip">${rgKeys.map((k) => { const n = rg.get(k) || 0; return n ? `<span data-kpi="${FBC_RANGE_KPI[k]}" data-fbc-range="${escapeHtml(k)}" class="${fbcF.range === k ? "is-active" : ""}" style="flex:${n}" title="${escapeHtml(k)} BHD: ${n.toLocaleString()} customer(s) - click to filter"></span>` : ""; }).join("")}</div>` +
    `<div class="fbc-wallet-legend">${rgKeys.map((k) => `<span data-fbc-range="${escapeHtml(k)}"><i data-kpi="${FBC_RANGE_KPI[k]}"></i>${escapeHtml(k)} <b>${(rg.get(k) || 0).toLocaleString()}</b> <small>${Math.round(100 * (rg.get(k) || 0) / rgTot)}%</small></span>`).join("")}</div>` +
    `<div class="fbc-wallet-beh"><span class="fbc-beh-title">Credit behaviour${fbcF.beh ? ` <small>(filtered - click again to clear)</small>` : ""}</span>${bKeys.length ? beh : "none"}</div>`;

  // KPI strip (RJ 2026-10-18: "add a kpi for more than 1 account in an rccs number")
  const kBase = fbcRows.filter((r) => fbcMatch(r, "kpi"));
  const sharedRows = kBase.filter(FBC_KPI_PRED.sharedRccs);
  const sharedRccs = new Set(sharedRows.map((r) => r.rccs_ref)).size;
  const kCards = [
    ["missing", "🔗", "RCCS with more than 1 account", sharedRccs, `${sharedRows.length.toLocaleString()} accounts share them`, "sharedRccs"],
    ["missing", "🚫", "Wallet with cancelled RCCS", kBase.filter(FBC_KPI_PRED.walletCancelled).length, $("#fbc-incl-cancel").checked ? "wallet exists, RCCS Canceled (COMPLST001)" : "tick 'Include cancelled RCCS' to see them", "walletCancelled"],
    ["missing", "🧾", "Accounts with more than 1 RCCS", new Set(kBase.filter(FBC_KPI_PRED.multiRccs).map((r) => r.account)).size, `${kBase.filter(FBC_KPI_PRED.multiRccs).length.toLocaleString()} RCCS rows`, "multiRccs"],
    ["pending", "❓", "Request without RCCS", kBase.filter(FBC_KPI_PRED.noRccs).length, "RCCS reference not found", "noRccs"],
    ["case0", "🗂️", "Not in EWA_DDI_ELIGIBILITY", kBase.filter(FBC_KPI_PRED.notInEwa).length, "request accounts outside the EWA list", "notInEwa"],
    ["stuck", "⚠️", "Customers with issues", kBase.filter(FBC_KPI_PRED.issues).length, "see consistency checks", "issues"],
    ["missing", "📅", "deductionDay, wallet payment day NULL", kBase.filter(FBC_KPI_PRED.dayNoWalletDay).length, "request deductionDay set, FIXED_DAY empty", "dayNoWalletDay"],
    ["missing", "🏦", "No Bank, wallet payment day NULL", kBase.filter(FBC_KPI_PRED.nobankNoWalletDay).length, "No Bank customers, FIXED_DAY empty", "nobankNoWalletDay"],
  ];
  $("#fbc-kpi-row").innerHTML = kCards.map(([kpi, icon, label, value, sub, f]) =>
    `<div class="rbo-kpi${fbcF.kpi === f ? " is-active" : ""}" data-kpi="${kpi}" data-fbc-kpi="${f}" title="${escapeHtml(label)} - click to filter, click again to clear">` +
    `<span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span>` +
    `<span class="rbo-kpi-value">${value.toLocaleString()}</span>` +
    `<span class="rbo-sub">${escapeHtml(sub)}</span></div>`).join("");

  // RJ 2026-11-17: wallet payment day (EWA_GCCOM_SUBSIDY_WALLET.FIXED_DAY) - set / NULL per RCCS group
  // + days list; counted without the payment-day filter itself, click = filter (again = clear)
  const fdEl = $("#fbc-fday");
  if (fdEl) {
    const dRows = fbcRows.filter((r) => fbcMatch(r, "fday"));
    const grp = FBC_CATEGORIES.concat([...new Set(dRows.map(fbcTypeKey))].filter((k) => !FBC_CATEGORIES.includes(k)));
    const cell = (rows, key, label, cls) => {
      const n = rows.filter((r) => fbcFdayKey(r) === key || (key === "*set" && /^Day /.test(fbcFdayKey(r)))).length;
      return `<td class="${cls || ""}">${n ? n.toLocaleString() : "<span class=\"hint-text\">0</span>"}</td>`;
    };
    const tbl = `<table class="fbc-matrix"><thead><tr><th>RCCS group</th><th>Payment day set</th><th>No payment day (NULL)</th><th>No wallet</th></tr></thead><tbody>` +
      grp.map((g) => { const rs = dRows.filter((r) => fbcTypeKey(r) === g);
        return rs.length ? `<tr><td><b>${escapeHtml(g)}</b></td>${cell(rs, "*set")}${cell(rs, FBC_FDAY_NULL, "", "fbc-fday-null")}${cell(rs, "(no wallet)")}</tr>` : ""; }).join("") +
      `</tbody></table>`;
    const days = [...rboCount(dRows, fbcFdayKey).entries()]
      .sort((a, b) => { const na = /^Day /.test(a[0]) ? Number(a[0].slice(4)) : (a[0] === FBC_FDAY_NULL ? 100 : 200);
                        const nb = /^Day /.test(b[0]) ? Number(b[0].slice(4)) : (b[0] === FBC_FDAY_NULL ? 100 : 200); return na - nb; });
    fdEl.innerHTML = `<div class="fbc-fday-grid"><div>${tbl}</div><div>` +
      fbcListHtml(days, "data-fbc-fday", fbcF.fday, (k) => (k === FBC_FDAY_NULL ? "missing" : k === "(no wallet)" ? "case0" : "complete")) +
      `</div></div>`;
    $("#fbc-fday-sub").textContent = fbcF.fday ? `filtered: ${fbcF.fday} (click again to clear)` : "click a day to filter the customers";
  }

  // 3. type x RCCS status matrix (customers)
  const mRows = fbcRows.filter((r) => fbcMatch(r, "rtype") && fbcMatch(r, "rst"));
  const sts = [...rboCount(mRows, fbcRstKey).entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const types = [...rboCount(mRows, fbcTypeKey).entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  const cell = new Map();
  mRows.forEach((r) => { const k = fbcTypeKey(r) + "|" + fbcRstKey(r); cell.set(k, (cell.get(k) || 0) + 1); });
  // v3 (RJ 2026-10-18: "the table 2 looks bad, all are not properly proportioned"):
  // one 100%-wide stacked bar per type (segment width = share of customers), then a
  // fixed-layout table (equal status columns) with count + % of the type per cell.
  const stColor = (s) => (s.startsWith("(") ? "#94a3b8" : /reject|cancel/i.test(s) ? "#ef4444"
    : /solved|approved|resolved/i.test(s) ? "#10b981" : /request|pending|process/i.test(s) ? "#f59e0b" : "#6366f1");
  $("#fbc-status-bars").innerHTML = types.map((t) => {
    const tot = sts.reduce((a, s) => a + (cell.get(t + "|" + s) || 0), 0) || 1;
    return `<div class="fbc-sbar-row"><span class="fbc-sbar-type" style="--t:${FBC_TYPE_COLOR[t] || "#f59e0b"}"><code>${escapeHtml(t)}</code><b>${tot.toLocaleString()}</b></span>` +
      `<div class="fbc-sbar">${sts.map((s) => {
        const n = cell.get(t + "|" + s) || 0;
        if (!n) return "";
        const pct = 100 * n / tot;
        return `<span class="${fbcF.rtype === t && fbcF.rst === s ? "is-active" : ""}" data-fbc-cell="${escapeHtml(t)}|${escapeHtml(s)}" style="flex:${n};background:${stColor(s)}" title="${escapeHtml(t)} · ${escapeHtml(s)}: ${n.toLocaleString()} (${pct.toFixed(1)}%)">${pct >= 7 ? `${escapeHtml(s)} ${Math.round(pct)}%` : ""}</span>`;
      }).join("")}</div></div>`;
  }).join("");
  const colW = sts.length ? (70 / sts.length).toFixed(2) : 70;
  $("#fbc-matrix-cols").innerHTML = `<col style="width:18%">` + sts.map(() => `<col style="width:${colW}%">`).join("") + `<col style="width:12%">`;
  $("#fbc-matrix thead").innerHTML = `<tr><th class="fbc-mx-type">Type</th>${sts.map((s) =>
    `<th class="${fbcF.rst === s && !fbcF.rtype ? "is-active" : ""}" data-fbc-rst="${escapeHtml(s)}" title="Filter: ${escapeHtml(s)}"><i style="background:${stColor(s)}"></i>${escapeHtml(s)}</th>`).join("")}<th>Total</th></tr>`;
  $("#fbc-matrix tbody").innerHTML = types.map((t) => {
    const tot = sts.reduce((s, x) => s + (cell.get(t + "|" + x) || 0), 0);
    return `<tr><th class="fbc-mx-type" data-fbc-rtype="${escapeHtml(t)}" style="--t:${FBC_TYPE_COLOR[t] || "#f59e0b"}"><code>${escapeHtml(t)}</code>` +
      `<small>${escapeHtml(FBC_TYPE_NAMES[t] ? FBC_TYPE_NAMES[t].replace(/^\d+ /, "") : "")}</small></th>` +
      sts.map((s) => {
        const n = cell.get(t + "|" + s) || 0;
        const pct = tot ? 100 * n / tot : 0;
        return `<td class="${fbcF.rtype === t && fbcF.rst === s ? "is-active" : ""}${n ? "" : " is-zero"}" data-fbc-cell="${escapeHtml(t)}|${escapeHtml(s)}" style="--c:${stColor(s)}">` +
          `<b>${n ? n.toLocaleString() : "–"}</b>${n ? `<small>${pct < 0.1 ? "<0.1" : pct.toFixed(1)}%</small>` : ""}</td>`;
      }).join("") + `<td class="fbc-mx-total"><b>${tot.toLocaleString()}</b></td></tr>`;
  }).join("") + (types.length > 1 ? `<tr class="fbc-mx-foot"><th class="fbc-mx-type">Total</th>${sts.map((s) => `<td><b>${types.reduce((a, t) => a + (cell.get(t + "|" + s) || 0), 0).toLocaleString()}</b></td>`).join("")}<td class="fbc-mx-total"><b>${mRows.length.toLocaleString()}</b></td></tr>` : "");
}
function fbcRender(tableOnly) {
  tableOnly = tableOnly === true;   // event listeners pass an Event here
  if (!tableOnly) {   // RJ 2026-12-20: "Show more" only redraws the table, not the whole dashboard
  fbcRenderDash();
  // issues
  const isRows = fbcRows.filter((r) => fbcMatch(r, "issue"));
  const isC = new Map();
  isRows.forEach((r) => (r.issues || []).forEach((i) => isC.set(i, (isC.get(i) || 0) + 1)));
  const withIss = isRows.filter(FBC_KPI_PRED.issues).length;
  $("#fbc-issue-sub").textContent = withIss ? `${withIss.toLocaleString()} customer(s)` : "";
  $("#fbc-issues").innerHTML = [...isC.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) =>
    `<div class="rbo-anom${fbcF.issue === k ? " is-active" : ""}" data-fbc-issue="${escapeHtml(k)}" title="Click to filter">` +
    `<code>CHECK</code><span class="rbo-anom-text">${escapeHtml(k)}</span><span class="rbo-anom-n">${n.toLocaleString()}</span></div>`).join("")
    || `<div class="rbo-anom-none">✓ No inconsistencies in the current selection</div>`;

  const labels = [];
  if (fbcF.beh) labels.push(`Behaviour: ${fbcF.beh}`);
  if (fbcF.rst) labels.push(`RCCS: ${fbcF.rst}`);
  if (fbcF.rtype) labels.push(`Type: ${fbcF.rtype}`);
  if (fbcF.range) labels.push(`Credit: ${fbcF.range}`);
  if (fbcF.issue) labels.push(`Check: ${fbcF.issue}`);
  $("#fbc-active-filters").textContent = labels.join(" · ");
  }

  // table: grouped two-row header
  const groups = fbcColumns();
  const cols = groups.flatMap(([g, color, cs]) => cs.map((c, i) => ({ key: c[0], label: c[1], kind: c[2] || "", color, first: i === 0 })));
  const rows = fbcVisibleRows();
  // RJ 2026-12-20: "show first 1000 and just add more if i reach the end" - the grid shows 1000 rows and grows by
  // 1000 each time the "Show more" row is reached (or clicked). A new filter / sort / search starts at 1000 again.
  const showSig = [JSON.stringify(fbcF), fbcSortKey, fbcSortDir, fbcTerms.join("|"), $("#fbc-incl-cancel").checked,
    ...["dt-from", "dt-to", "cr-min", "cr-max"].map((x) => $("#fbc-" + x)?.value ?? "")].join("§");
  if (showSig !== fbcShowSig) { fbcShowSig = showSig; fbcShowN = FBC_PAGE_FIRST; }
  const MAX = fbcShowN;
  const pageRows = rows.slice(0, MAX);
  fbcPageRows = pageRows;
  const pageAllSel = pageRows.length > 0 && pageRows.every((r) => fbcSel.has(fbcKey(r)));
  $("#fbc-table thead").innerHTML =
    `<tr class="fbc-group-row"><th rowspan="2" style="width:28px;"><input type="checkbox" id="fbc-sel-head" title="Select / unselect the current page"${pageAllSel ? " checked" : ""} /></th>${groups.map(([g, color, cs]) => `<th colspan="${cs.length}" style="--g:${color}">${escapeHtml(g)}</th>`).join("")}</tr>` +
    `<tr>${cols.map((c) => {
      const arrow = fbcSortKey === c.key ? `<span class="stats-table-sort-arrow">${fbcSortDir === 1 ? "▲" : "▼"}</span>` : "";
      return `<th class="stats-table-th-sortable${c.first ? " fbc-gstart" : ""}" style="--g:${c.color}" data-sort="${c.key}">${escapeHtml(c.label)}${arrow}</th>`;
    }).join("")}</tr>`;
  $$("#fbc-table thead th[data-sort]").forEach((th) => th.addEventListener("click", () => {
    fbcSortDir = fbcSortKey === th.dataset.sort ? -fbcSortDir : 1;
    fbcSortKey = th.dataset.sort;
    fbcRender();
  }));
  $("#fbc-table tbody").innerHTML = pageRows.map((r) => {
    const tint = (r.issues || []).length ? ' class="kpi-tint" data-kpi="missing"' : "";
    const k = escapeHtml(fbcKey(r));
    return `<tr${tint}><td><input type="checkbox" class="fbc-sel-cb" data-fbc-sel="${k}"${fbcSel.has(fbcKey(r)) ? " checked" : ""} /></td>` + cols.map((c) => {
      const raw = r[c.key];
      let v = escapeHtml(raw ?? "");
      if (c.kind === "money") v = fbcMoney(raw);
      else if (c.kind === "date") v = hxDate(String(raw ?? "").replace(/(\d{2}:\d{2}):\d{2}(\.\d+)?$/, "$1"));
      else if (c.kind === "beh" && raw) v = `<span class="rbo-pill" data-kpi="${String(r.behaviour_desc || "").includes("Freeze") ? "missing" : "complete"}">${escapeHtml(r.behaviour_desc || raw)}</span> <small class="hint-text">${escapeHtml(raw)}</small>`;
      else if (c.kind === "usage" && raw) v = `${escapeHtml(r.att_credit_usage_desc || raw)} <small class="hint-text">${escapeHtml(raw)}</small>`;
      else if (c.kind === "rst" && raw) v = `<span class="rbo-pill" data-kpi="${/reject|cancel/i.test(raw) ? "missing" : /solved|approved/i.test(raw) ? "complete" : "pending"}">${escapeHtml(raw)}</span>`;
      else if (c.kind === "type" && raw) v = `<span title="${escapeHtml(FBC_TYPE_NAMES[raw] || raw)}">${escapeHtml(raw)}</span>`;
      else if (c.kind === "issues" && raw) v = `<span style="color:#dc2626;font-weight:600">⚠ ${escapeHtml(raw)}</span>`;
      else if (c.kind === "multi") { const n = fbcRccsN(r); v = n > 1 ? `<span class="rbo-pill" data-kpi="missing" title="This account has ${n} RCCS from successful requests">⚠ ${n} RCCS</span>` : ""; }
      else if (c.kind === "latest" && raw) v = `<span class="rbo-pill" data-kpi="${raw === "YES" ? "complete" : "case0"}">${raw === "YES" ? "latest" : `older #${escapeHtml(r.req_seq ?? "")}`}</span>`;
      else if (c.kind === "shared") v = Number(raw) > 1
        ? `<span class="rbo-pill" data-kpi="missing" title="Also on this RCCS: ${escapeHtml(r.rccs_other_accounts || "")}">⚠ ${escapeHtml(raw)} accounts</span>`
        : escapeHtml(raw ?? "");
      else if (c.kind === "cat") { const k = fbcCategory(r); v = `<span class="fbc-cat-pill" style="--t:${FBC_TYPE_COLOR[k] || "#64748b"}">${FBC_TYPE_ICON[k] || ""} ${escapeHtml(k)}</span>`; }
      else if (c.kind === "json") v = raw ? `<button type="button" class="fbc-json-btn" data-fbc-json="${escapeHtml(raw)}" data-fbc-acc="${escapeHtml(r.account || "")}" title="Open the request JSON (message ${escapeHtml(raw)})">{ } JSON</button>` : "";
      if (c.key === "link_state") v = `<span class="rbo-pill" data-kpi="${raw === "Wallet + Request + RCCS" ? "complete" : raw === "Not in campaign" ? "case0" : "pending"}">${v}</span>`;
      return `<td class="${c.first ? "fbc-gstart " : ""}${c.kind === "money" || c.kind === "num" ? "hx-num" : ""}${c.kind === "mono" ? " hx-mono" : ""}" style="--g:${c.color}">${v}</td>`;
    }).join("") + `</tr>`;
  }).join("") || `<tr><td colspan="${cols.length + 1}" class="hint-text">${fbcRows.length ? "No customers match the current filters." : "No rows."}</td></tr>`;
  if (rows.length > MAX) {
    $("#fbc-table tbody").insertAdjacentHTML("beforeend", `<tr id="fbc-more-row"><td colspan="${cols.length + 1}" class="hint-text"><button type="button" class="btn btn-secondary" id="fbc-more-btn">⬇ Show ${FBC_PAGE_FIRST.toLocaleString()} more</button> Showing ${MAX.toLocaleString()} of ${rows.length.toLocaleString()} - scrolling to the end adds more; "Select all filtered" and Export CSV (filtered) always cover all of them.</td></tr>`);
    const more = () => { fbcShowN += FBC_PAGE_FIRST; fbcRender(true); };
    $("#fbc-more-btn").addEventListener("click", more);
    if ("IntersectionObserver" in window) {
      const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) { io.disconnect(); more(); } }, { rootMargin: "200px" });
      io.observe($("#fbc-more-row"));
    }
  }
  renderFilteredCount("#fbc-filtered-count", rows.length, fbcRows.length);
  $("#fbc-export-btn").disabled = rows.length === 0;
  $("#fbc-copy-btn").disabled = rows.length === 0;
  $("#fbc-sel-row").hidden = fbcRows.length === 0;
  fbcSelInfo(rows);
}
// RJ 2026-12-20: grid paging state (see fbcRender)
const FBC_PAGE_FIRST = 1000, FBC_PAGE_NEXT = 5000;
let fbcShowN = FBC_PAGE_FIRST, fbcShowSig = "", fbcLoadToken = 0;
// ---- RJ 2026-10-25: "add to export only selected rows, also add select in current page,
// select all filtered" - row selection kept across filters/sorts (key = account + request id).
let fbcSel = new Set(), fbcPageRows = [];
const fbcKey = (r) => `${r.account ?? ""}|${r.req_id ?? ""}`;
function fbcSelInfo(vis) {
  const filteredKeys = new Set((vis || fbcVisibleRows()).map(fbcKey));   // RJ 2026-12-20: reuse the list fbcRender already built (it sorted all rows twice)
  const inFilter = [...fbcSel].filter((k) => filteredKeys.has(k)).length;
  $("#fbc-sel-count").textContent = fbcSel.size
    ? `${fbcSel.size.toLocaleString()} selected${inFilter !== fbcSel.size ? ` (${inFilter.toLocaleString()} in the current filter)` : ""}`
    : "No rows selected";
  $("#fbc-export-sel-btn").disabled = fbcSel.size === 0;
  $("#fbc-export-sel-btn").textContent = fbcSel.size ? `⬇ Export selected (${fbcSel.size.toLocaleString()})` : "⬇ Export selected";
  const head = $("#fbc-sel-head");
  if (head) {
    const n = fbcPageRows.filter((r) => fbcSel.has(fbcKey(r))).length;
    head.checked = n > 0 && n === fbcPageRows.length;
    head.indeterminate = n > 0 && n < fbcPageRows.length;
  }
}
$("#fbc-table").addEventListener("change", (e) => {
  if (e.target.id === "fbc-sel-head") {
    fbcPageRows.forEach((r) => (e.target.checked ? fbcSel.add(fbcKey(r)) : fbcSel.delete(fbcKey(r))));
    $$("#fbc-table .fbc-sel-cb").forEach((cb) => { cb.checked = e.target.checked; });
    fbcSelInfo(); return;
  }
  const cb = e.target.closest(".fbc-sel-cb");
  if (cb) { cb.checked ? fbcSel.add(cb.dataset.fbcSel) : fbcSel.delete(cb.dataset.fbcSel); fbcSelInfo(); }
});
$("#fbc-sel-page-btn").addEventListener("click", () => {
  fbcPageRows.forEach((r) => fbcSel.add(fbcKey(r)));
  $$("#fbc-table .fbc-sel-cb").forEach((cb) => { cb.checked = true; });
  fbcSelInfo();
});
$("#fbc-sel-all-btn").addEventListener("click", () => {
  fbcVisibleRows().forEach((r) => fbcSel.add(fbcKey(r)));
  $$("#fbc-table .fbc-sel-cb").forEach((cb) => { cb.checked = true; });
  fbcSelInfo();
});
$("#fbc-sel-clear-btn").addEventListener("click", () => {
  fbcSel.clear();
  $$("#fbc-table .fbc-sel-cb").forEach((cb) => { cb.checked = false; });
  fbcSelInfo();
});
$("#fbc-dash").addEventListener("click", (e) => {
  if (e.target.closest("[data-fbc-rtype-all]")) { fbcF.rtype = null; fbcF.rst = null; fbcRender(); return; }
  const cellEl = e.target.closest("[data-fbc-cell]");
  if (cellEl) {
    const [t, s] = cellEl.dataset.fbcCell.split("|");
    const same = fbcF.rtype === t && fbcF.rst === s;
    fbcF.rtype = same ? null : t; fbcF.rst = same ? null : s; fbcRender(); return;
  }
  const k = e.target.closest("[data-fbc-kpi]");
  if (k) { const f = k.dataset.fbcKpi || null; fbcF.kpi = f && fbcF.kpi === f ? null : f; fbcRender(); return; }
  for (const [attr, key] of [["data-fbc-beh", "beh"], ["data-fbc-rst", "rst"], ["data-fbc-rtype", "rtype"], ["data-fbc-range", "range"], ["data-fbc-issue", "issue"], ["data-fbc-fday", "fday"]]) {
    const t = e.target.closest(`[${attr}]`);
    if (t) { const v = t.getAttribute(attr); fbcF[key] = fbcF[key] === v ? null : v; fbcRender(); return; }
  }
});
let fbcSearchTimer = null;
$("#fbc-filter-search").addEventListener("input", () => {
  // debounced: re-render once typing / pasting pauses (was a full re-render per keystroke)
  clearTimeout(fbcSearchTimer);
  fbcSearchTimer = setTimeout(() => {
    fbcUpdateTerms();
    $("#fbc-filter-search-count").textContent = fbcTerms.length > 1 ? `${fbcTerms.length} values` : "";
    fbcRender();
  }, 250);
});
$("#fbc-ewa-cols").addEventListener("change", fbcRender);
$("#fbc-incl-cancel").addEventListener("change", () => { fbcRecount(); fbcRender(); });
["#fbc-dt-from", "#fbc-dt-to", "#fbc-cr-min", "#fbc-cr-max"].forEach((s) => $(s).addEventListener("change", fbcRender));
$("#fbc-range-clear-btn").addEventListener("click", () => {
  ["#fbc-dt-from", "#fbc-dt-to", "#fbc-cr-min", "#fbc-cr-max"].forEach((s) => { $(s).value = ""; });
  fbcRender();
});
// request JSON viewer (fetched on demand: GET /api/fix-billing-campaign/request/{id})
$("#fbc-table").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-fbc-json]");
  if (!b) return;
  const id = b.dataset.fbcJson;
  $("#fbc-json-title").textContent = `Request ${id} - account ${b.dataset.fbcAcc}`;
  $("#fbc-json-body").textContent = "Loading…";
  $("#fbc-json-modal").hidden = false;
  try {
    const d = await api(`/api/fix-billing-campaign/request/${encodeURIComponent(id)}`);
    let body = d.requestentity || "";
    try { body = JSON.stringify(JSON.parse(body), null, 2); } catch { /* not JSON - show as is */ }
    $("#fbc-json-body").textContent = body;
    $("#fbc-json-title").textContent = `Request ${id} - account ${b.dataset.fbcAcc} - ${d.create_date || ""} - response ${d.responseentity || ""} (${d.reponsestatus || ""})`;
  } catch (err) {
    $("#fbc-json-body").textContent = err.message;
  }
});
$("#fbc-json-close").addEventListener("click", () => { $("#fbc-json-modal").hidden = true; });
$("#fbc-json-modal").addEventListener("click", (e) => { if (e.target.id === "fbc-json-modal") $("#fbc-json-modal").hidden = true; });
$("#fbc-json-copy").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#fbc-json-body").textContent); showToast("JSON copied."); } catch { showToast("Copy failed.", true); }
});
$("#fbc-clear-btn").addEventListener("click", () => {
  fbcF = { kpi: null, beh: null, rst: null, rtype: null, range: null, issue: null, fday: null };
  $("#fbc-filter-search").value = ""; $("#fbc-filter-search-count").textContent = "";
  fbcUpdateTerms();
  fbcRender();
});
// RJ 2026-11-08: a scope change re-uses the last loaded data (scope is applied server-side in Python)
$("#fbc-scope").addEventListener("change", () => { $("#fbc-detect-btn").dataset.prefer = "1"; $("#fbc-detect-btn").click(); });

// RJ 2026-11-08: "have a cache of the last data loaded" - the FIRST load of each FIX BILLING tab in
// this browser session asks for the last loaded result ("prefer": instant, from the server's disk
// cache); Scan / Refresh afterwards run the query ("refresh"). data-prefer="1" forces one prefer.
const FBC_LOADED_ONCE = {};
function fbcCacheMode(kind, btn) {
  const forced = btn && btn.dataset.prefer === "1";
  if (btn) delete btn.dataset.prefer;
  const mode = forced || !FBC_LOADED_ONCE[kind] ? "prefer" : "refresh";
  FBC_LOADED_ONCE[kind] = true;
  return mode;
}
function fbcCacheNote(data) {
  const at = data.cached_at ? new Date(data.cached_at) : null;
  const when = at ? at.toLocaleString([], { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
  return data.from_cache
    ? `📦 last loaded ${when} (cached - Scan / Refresh to reload)`
    : `loaded in ${((data.elapsed_ms || 0) / 1000).toFixed(1)}s${when ? ` at ${when}` : ""}`;
}

// ---- RJ 2026-10-23: FIX BILLING tab 2 "Subsidized - planned billing" -------------------------
// "for all the subsidized account, i want to see the planned billing date on their readings for
// September 2026, make KPI" + wallet (has / amount / behaviour) + "use reading_date +3".
// One row per subsidized account (/api/fix-billing-campaign/subsidy-planned). KPI cards, day bars,
// behaviour and tariff cards all filter the table; everything is computed on all rows.
let fbcActiveSub = "campaign";
$$(".da-subnav-btn[data-fbc-sub]").forEach((btn) => btn.addEventListener("click", () => {
  const sub = btn.dataset.fbcSub;
  fbcActiveSub = sub;
  $$(".da-subnav-btn[data-fbc-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
  $$(".da-subpage[data-fbc-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.fbcSub === sub));
  if (sub === "planned" && !fspLoaded) $("#fsp-detect-btn").click();
  if (sub === "subsidy" && !tsubLoaded) $("#tsub-detect-btn").click();   // RJ 2026-10-23: moved from Temp Dashboard
  if (sub === "bfacat" && !fbkLoaded) $("#fbk-detect-btn").click();     // RJ 2026-11-01
}));
// ---- RJ 2026-11-01: tab "Bahraini First Account categories" ---------------------------------
// 3 categories (BFA under fix billing / BFA not under fix billing / others = campaign, not BFA)
// + tick "Bill generated (Invoicing)" for the selected billing period (default November 2026).
let fbkRows = [], fbkLoaded = false, fbkCat = null, fbkCats = [], fbkTotals = {}, fbkAllOthers = false;
const FBK_CAT_KPI = { 1: "complete", 2: "pending", 3: "services" };
const FBK_CAT_ICON = { 1: "🇧🇭", 2: "🏠", 3: "🧾" };
const FBK_COLS = [["account", "Account", "mono"], ["category", "Category", "cat"], ["tariffs", "BFA tariff"], ["under_fix_billing", "Under fix billing"],
  ["last_req_date", "Last campaign request", "date"], ["rccs_count", "# RCCS", "num"], ["wallet_balance", "Wallet balance", "money"],
  ["bill_generated", "Bill generated (Invoicing)", "gen"], ["invoicing_bills", "# Invoicing bills", "num"], ["invoicing_bill_numbers", "Bill number(s)", "mono"],
  ["invoicing_amount", "Invoicing amount", "money"], ["invoicing_bill_date", "Billing date", "date"], ["id_payment_form", "Payment form", "mono"]];
// RJ 2026-11-01: the 3 category ticks in the filter bar (cards set / clear them too)
const fbkCatOn = () => new Set($$(".fbk-cat-cb").filter((c) => c.checked).map((c) => c.value));
function fbkSyncCat() {
  const on = fbkCatOn();
  fbkCat = on.size === 1 ? Number([...on][0]) : null;   // card highlight when exactly one is ticked
}
function fbkMatch(r, skip) {
  if (skip !== "cat" && !fbkCatOn().has(String(r.cat_no))) return false;
  if ($("#fbk-gen-only").checked && r.bill_generated !== "YES") return false;
  if ($("#fbk-notgen-only").checked && r.bill_generated === "YES") return false;
  const q = ($("#fbk-search").value || "").trim().toLowerCase();
  if (q && ![r.account, r.id_payment_form, r.tariffs, r.invoicing_bill_numbers].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
  return true;
}
function fbkRender() {
  // RJ 2026-11-01 (later): card numbers = SQL totals over ALL accounts (Others is ~294k and only
  // partly listed unless "List all Others" is ticked) - the table below follows the filters.
  const tn = (k) => Number(String(fbkTotals[k] ?? 0).replace(/,/g, "")) || 0;
  const catCards = [1, 2, 3].map((n) => [n, FBK_CAT_KPI[n], FBK_CAT_ICON[n], fbkCats[n - 1] || `Category ${n}`, tn(`cat${n}_total`), tn(`cat${n}_gen`)]);
  const cards = [[null, "total", "👥", "All accounts", catCards.reduce((s, c) => s + c[4], 0), catCards.reduce((s, c) => s + c[5], 0)]].concat(catCards);
  $("#fbk-kpi-row").innerHTML = cards.map(([n, kpi, icon, label, v, gen]) => {
    const listed = n ? fbkRows.filter((r) => String(r.cat_no) === String(n)).length : fbkRows.length;
    const part = listed < v ? ` · ${listed.toLocaleString()} listed` : "";
    return `<div class="rbo-kpi${n && String(fbkCat) === String(n) ? " is-active" : ""}" data-kpi="${kpi}" data-fbk-cat="${n || ""}" title="${escapeHtml(label)} - click to filter, click again to clear">` +
      `<span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span><span class="rbo-kpi-value">${v.toLocaleString()}</span>` +
      `<span class="rbo-sub">${gen.toLocaleString()} with an Invoicing bill (${v ? (100 * gen / v).toFixed(v > 1000 ? 2 : 0) : 0}%)${part}</span></div>`;
  }).join("");
  $("#fbk-table thead tr").innerHTML = FBK_COLS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  const vis = fbkRows.filter((r) => fbkMatch(r));
  $("#fbk-table tbody").innerHTML = vis.slice(0, 3000).map((r) => `<tr>` + FBK_COLS.map(([k, , kind]) => {
    const raw = r[k] ?? "";
    let v = escapeHtml(raw);
    if (kind === "money") v = fbcMoney(raw);
    else if (kind === "date") v = escapeHtml(String(raw).slice(0, 16));
    else if (kind === "cat") v = `<span class="rbo-pill" data-kpi="${FBK_CAT_KPI[r.cat_no] || "services"}">${escapeHtml(raw)}</span>`;
    else if (kind === "gen") v = raw === "YES" ? `<span class="rbo-pill" data-kpi="complete">✔ Generated</span>` : `<span class="rbo-pill" data-kpi="case0">Not yet</span>`;
    return `<td class="${kind === "money" || kind === "num" ? "hx-num" : ""}${kind === "mono" ? " hx-mono" : ""}">${v}</td>`;
  }).join("") + "</tr>").join("") || `<tr><td colspan="${FBK_COLS.length}" class="hint-text">No accounts match.</td></tr>`;
  if (vis.length > 3000) $("#fbk-table tbody").insertAdjacentHTML("beforeend", `<tr><td colspan="${FBK_COLS.length}" class="hint-text">Showing the first 3,000 of ${vis.length.toLocaleString()} - use Export CSV for all.</td></tr>`);
  renderFilteredCount("#fbk-filtered-count", vis.length, fbkRows.length);
  const onCats = fbkCatOn();
  $("#fbk-active-filters").textContent = [onCats.size < 3 ? `Category: ${[...onCats].sort().map((n) => fbkCats[n - 1] || n).join(" + ") || "none"}` : "", $("#fbk-gen-only").checked ? "Bill generated" : "", $("#fbk-notgen-only").checked ? "Bill not generated" : ""].filter(Boolean).join(" · ");
  $("#fbk-copy-btn").disabled = $("#fbk-export-btn").disabled = vis.length === 0;
}
$("#fbk-dash").addEventListener("click", (e) => {
  const k = e.target.closest("[data-fbk-cat]");
  if (!k) return;
  const n = k.dataset.fbkCat || null;
  fbkCat = !n || String(fbkCat) === n ? null : Number(n);
  // card click = tick only that category (click again / "All accounts" = tick all 3)
  $$(".fbk-cat-cb").forEach((c) => { c.checked = !fbkCat || c.value === String(fbkCat); });
  fbkRender();
});
$$(".fbk-cat-cb").forEach((c) => c.addEventListener("change", () => { fbkSyncCat(); fbkRender(); }));
$("#fbk-gen-only").addEventListener("change", () => { if ($("#fbk-gen-only").checked) $("#fbk-notgen-only").checked = false; fbkRender(); });
$("#fbk-notgen-only").addEventListener("change", () => { if ($("#fbk-notgen-only").checked) $("#fbk-gen-only").checked = false; fbkRender(); });
$("#fbk-search").addEventListener("input", () => fbkRender());
$("#fbk-all-others").addEventListener("change", () => $("#fbk-detect-btn").click());   // re-scan with / without all Others
$("#fbk-clear-btn").addEventListener("click", () => { fbkCat = null; $$(".fbk-cat-cb").forEach((c) => { c.checked = true; }); $("#fbk-gen-only").checked = $("#fbk-notgen-only").checked = false; $("#fbk-search").value = ""; fbkRender(); });
$("#fbk-detect-btn").addEventListener("click", async () => {
  const btn = $("#fbk-detect-btn");
  btn.disabled = true; fbkLoaded = true;
  $("#fbk-summary").textContent = "Loading (about 2 minutes)…";
  try {
    const data = await api("/api/fix-billing-campaign/bfa-categories", { method: "POST", body: { billing_period: Number($("#fbk-bp").value), since: $("#fbk-since").value || "2026-10-16", include_all_others: $("#fbk-all-others").checked, cache: fbcCacheMode("bfa", btn) } });
    fbkRows = data.rows || [];
    fbkCats = data.categories || [];
    fbkTotals = data.totals || {};
    fbkAllOthers = !!data.all_others;
    $("#fbk-dash").hidden = false;
    const pName = (fbkRows[0] && fbkRows[0].billing_period_name) || data.billing_period;
    const gen = fbkRows.filter((r) => r.bill_generated === "YES").length;
    $("#fbk-summary").textContent = `${data.count.toLocaleString()} account(s) listed${fbkAllOthers ? "" : " (Others: only those with an Invoicing bill or a campaign request - tick 'List all Others' to list all)"} · ${gen.toLocaleString()} with an Invoicing bill in ${pName} · campaign requests after ${data.since} - ${fbcCacheNote(data)}.`;
    fbkRender();
  } catch (err) {
    $("#fbk-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#fbk-copy-btn").addEventListener("click", async () => {
  const accs = [...new Set(fbkRows.filter((r) => fbkMatch(r)).map((r) => r.account))];
  try { await navigator.clipboard.writeText(accs.join("\n")); showToast(`Copied ${accs.length} account(s).`); } catch { showToast("Copy failed.", true); }
});
$("#fbk-export-btn").addEventListener("click", () => {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const keys = FBK_COLS.map(([k]) => k).concat(["cat_no", "id_wallet", "billing_period_name"]);
  const csv = [keys.map((k) => k.toUpperCase()).join(",")].concat(fbkRows.filter((r) => fbkMatch(r)).map((r) => keys.map((k) => q(r[k])).join(","))).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `bahraini_first_account_categories_${$("#fbk-bp").value}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
/* RJ 2026-10-29: tab "Multi RCCS accounts" (2026-10-28) removed - "i want to see all successful in
   messages in, and the account, then just add a marker if there are multi rccs for the account".
   Replaced by the "Multi RCCS" marker column + KPI card on the Campaign tab.
let fmrLoaded = false;
const FMR_COLS = [["account", "Account", "mono"], ["rccs_n", "# RCCS", "num"], ["rccs_ref", "RCCS", "mono"], ["rccs_status_en", "RCCS status", "rst"],
  ["rccs_date", "RCCS created", "date"], ["req_date", "Request date", "date"], ["req_id", "Request ID", "mono"], ["category", "RCCS group"],
  ["wallet_credit_amount", "Credit (WALMOV0001)", "money"], ["req_credit_amount", "Request credit", "money"], ["req_nobank_amount", "No Bank", "money"], ["req_deduction_day", "Payment day (request)", "num"],
  ["att_credit_amt", "RCCS credit", "money"], ["att_credit_usage_desc", "RCCS credit usage"],
  ["wallet_balance", "Wallet balance", "money"], ["wallet_fixed_day", "Wallet payment day", "num"], ["behaviour_desc", "Wallet behaviour"], ["issue_text", "Issues"]];
function fmrVisibleRows() {
  const incl = $("#fmr-incl-cancel").checked;
  const counts = fbcRccsCounts(incl);
  const q = ($("#fmr-search").value || "").trim().toLowerCase();
  return fbcRows
    .filter((r) => (incl || !fbcIsCancelled(r)) && (counts.get(r.account) || 0) > 1)
    .map((r) => { r.rccs_n = counts.get(r.account); return r; })
    .filter((r) => fbcRangeOk(r, "fmr"))
    .filter((r) => !q || [r.account, r.rccs_ref, r.id_payment_form].some((v) => String(v ?? "").toLowerCase().includes(q)))
    .sort((a, b) => String(a.account).localeCompare(String(b.account)) || String(b.req_date).localeCompare(String(a.req_date)));
}
function fmrRender() {
  if (!fmrLoaded) return;
  const incl = $("#fmr-incl-cancel").checked;
  const cnt = fbcRccsCounts(incl);
  const all = fbcRows.filter((r) => (incl || !fbcIsCancelled(r)) && (cnt.get(r.account) || 0) > 1);
  const rows = fmrVisibleRows();
  const accs = new Set(rows.map((r) => r.account));
  const canc = rows.filter(fbcIsCancelled).length;
  const wallet = new Set(rows.filter((r) => r.has_wallet).map((r) => r.account)).size;
  $("#fmr-dash").hidden = false; $("#fmr-filter-row").hidden = false;
  $("#fmr-summary").textContent = `${new Set(all.map((r) => r.account)).size.toLocaleString()} account(s) with 2+ RCCS${incl ? " (cancelled included)" : " (cancelled left out)"}.`;
  $("#fmr-kpi-row").innerHTML = [["total", "👥", "Accounts", accs.size, `${rows.length.toLocaleString()} RCCS`],
    ["complete", "💳", "Accounts with a wallet", wallet, ""],
    ["missing", "🚫", "Cancelled RCCS shown", canc, incl ? "included by the tick" : "tick to include"]]
    .map(([kpi, icon, label, v, sub]) => `<div class="rbo-kpi" data-kpi="${kpi}"><span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span><span class="rbo-kpi-value">${v.toLocaleString()}</span><span class="rbo-sub">${escapeHtml(sub)}</span></div>`).join("");
  $("#fmr-table thead tr").innerHTML = FMR_COLS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  let prev = null, band = 0;
  $("#fmr-table tbody").innerHTML = rows.slice(0, 3000).map((r) => {
    if (r.account !== prev) { band ^= 1; prev = r.account; }
    const tint = fbcIsCancelled(r) ? ' class="kpi-tint" data-kpi="missing"' : "";
    return `<tr${tint}${band ? ' style="background:rgba(127,127,127,.07)"' : ""}>` + FMR_COLS.map(([k, , kind]) => {
      const raw = r[k] ?? "";
      let v = escapeHtml(raw);
      if (kind === "money") v = fbcMoney(raw);
      else if (kind === "date") v = escapeHtml(String(raw).slice(0, 16));
      else if (kind === "rst" && raw) v = `<span class="rbo-pill" data-kpi="${fbcIsCancelled(r) ? "missing" : /solved|approved/i.test(raw) ? "complete" : "pending"}">${escapeHtml(raw)}</span>`;
      return `<td class="${kind === "money" || kind === "num" ? "hx-num" : ""}${kind === "mono" ? " hx-mono" : ""}">${v}</td>`;
    }).join("") + "</tr>";
  }).join("") || `<tr><td colspan="${FMR_COLS.length}" class="hint-text">No accounts with more than one RCCS for these filters.</td></tr>`;
  renderFilteredCount("#fmr-filtered-count", rows.length, all.length);
  $("#fmr-copy-btn").disabled = $("#fmr-export-btn").disabled = rows.length === 0;
}
$("#fmr-detect-btn").addEventListener("click", () => $("#fbc-detect-btn").click());
["#fmr-incl-cancel", "#fmr-dt-from", "#fmr-dt-to", "#fmr-cr-min", "#fmr-cr-max"].forEach((s) => $(s).addEventListener("change", fmrRender));
$("#fmr-search").addEventListener("input", () => fmrRender());
$("#fmr-clear-btn").addEventListener("click", () => {
  ["#fmr-dt-from", "#fmr-dt-to", "#fmr-cr-min", "#fmr-cr-max", "#fmr-search"].forEach((s) => { $(s).value = ""; });
  $("#fmr-incl-cancel").checked = false;
  fmrRender();
});
$("#fmr-copy-btn").addEventListener("click", async () => {
  const accs = [...new Set(fmrVisibleRows().map((r) => r.account))];
  try { await navigator.clipboard.writeText(accs.join("\n")); showToast(`Copied ${accs.length} account(s).`); } catch { showToast("Copy failed.", true); }
});
$("#fmr-export-btn").addEventListener("click", () => {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const keys = FMR_COLS.map(([k]) => k).concat(["rccs_status", "id_complaint", "id_payment_form", "id_wallet"]);
  const csv = [keys.map((k) => k.toUpperCase()).join(",")].concat(fmrVisibleRows().map((r) => keys.map((k) => q(r[k])).join(","))).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `fix_billing_campaign_multi_rccs_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
*/
let fspRows = [], fspLoaded = false, fspF = { kpi: null, day: null, beh: null, tariff: null }, fspTerms = null;
const fspToday = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const fspNum = (v) => { const n = parseFloat(String(v ?? "").replace(/,/g, "")); return Number.isFinite(n) ? n : 0; };
const fspMoney = (v) => v.toLocaleString(undefined, { minimumFractionDigits: 3, maximumFractionDigits: 3 });
// RJ 2026-10-23 (later): cycle readings only; the account's planned billing date = the HIGHEST
// planned date of its cycle readings (electricity / water) - one record per account.
const fspDay = (r) => (r.planned_billing_date ? String(r.planned_billing_date).slice(0, 10) : "No reading");
const fspBeh = (r) => (r.id_wallet ? (r.behaviour_desc || r.cod_behaviour || "?") : "No wallet");
const fspState = (r) => (!Number(r.readings) ? "No reading" : Number(r.not_billed_readings) ? "Not billed" : "Billed");
const FSP_KPI = {
  reading: (r) => Number(r.readings) > 0,
  noreading: (r) => !Number(r.readings),
  billed: (r) => Number(r.readings) > 0 && !Number(r.not_billed_readings),
  pending: (r) => Number(r.not_billed_readings) > 0,
  overdue: (r) => Number(r.not_billed_readings) > 0 && r.unbilled_planned_date && String(r.unbilled_planned_date).slice(0, 10) < fspToday(),
  upcoming: (r) => Number(r.not_billed_readings) > 0 && r.unbilled_planned_date && String(r.unbilled_planned_date).slice(0, 10) >= fspToday(),
  wallet: (r) => !!r.id_wallet,
  nowallet: (r) => !r.id_wallet,
};
function fspMatch(r, skip) {
  const sk = (k) => skip === k || (Array.isArray(skip) && skip.includes(k));
  if (!sk("kpi") && fspF.kpi && !FSP_KPI[fspF.kpi](r)) return false;
  if (!sk("day") && fspF.day && fspDay(r) !== fspF.day) return false;
  if (!sk("beh") && fspF.beh && fspBeh(r) !== fspF.beh) return false;
  if (!sk("tariff") && fspF.tariff && !String(r.tariffs || "").split(", ").includes(fspF.tariff)) return false;
  if (fspTerms) {
    if (fspTerms.size > 1) { if (!fspTerms.has(String(r.account)) && !fspTerms.has(String(r.id_payment_form))) return false; }
    else { const q = [...fspTerms][0]; if (!String(r.account).includes(q) && !String(r.id_payment_form).includes(q)) return false; }
  }
  return true;
}
const FSP_COLS = [
  ["account", "Account", "mono"], ["id_payment_form", "Payment form", "mono"], ["tariffs", "Tariff"], ["state", "Sept state", "state"],
  ["planned_billing_date", "Planned billing date", "date"], ["elec_planned_date", "Electricity planned", "date"],
  ["water_planned_date", "Water planned", "date"],
  ["unbilled_planned_date", "Planned - not billed", "date"], ["readings", "Cycle readings", "num"], ["billed_readings", "Billed", "num"],
  ["not_billed_readings", "Not billed", "num"], ["id_wallet", "ID_WALLET", "mono"], ["wallet_amount", "Wallet amount", "money"],
  ["behaviour_desc", "Behaviour", "beh"], ["readings_detail", "Readings (reading date -> planned billing date, status)", "detail"],
];
function fspRender() {
  const today = fspToday();
  const base = fspRows.filter((r) => fspMatch(r, "kpi"));
  const sumAmt = (rows) => rows.reduce((s, r) => s + fspNum(r.wallet_amount), 0);
  const cnt = (k) => base.filter(FSP_KPI[k]).length;
  const tot = Math.max(1, base.length);
  const cards = [
    [null, "total", "🏠", "Subsidized accounts", base.length, "E-D2 / W-D2 / E-D2-NM active"],
    ["reading", "services", "📖", "With a cycle reading in the period", cnt("reading"), `${(100 * cnt("reading") / tot).toFixed(1)}%`],
    ["noreading", "case0", "∅", "No cycle reading in the period", cnt("noreading"), `${(100 * cnt("noreading") / tot).toFixed(1)}%`],
    ["billed", "complete", "✅", "All cycle readings billed", cnt("billed"), `${(100 * cnt("billed") / tot).toFixed(1)}%`],
    ["pending", "pending", "⏳", "Has a not-billed cycle reading", cnt("pending"), `${(100 * cnt("pending") / tot).toFixed(1)}%`],
    ["overdue", "missing", "🚨", "Planned date passed, not billed", cnt("overdue"), `planned before ${today}`],
    ["upcoming", "pending", "📅", "Not billed, planned today or later", cnt("upcoming"), ""],
    ["wallet", "complete", "👛", "With a subsidy wallet", cnt("wallet"), `amount ${fspMoney(sumAmt(base.filter(FSP_KPI.wallet)))}`],
    ["nowallet", "case0", "🚫", "No subsidy wallet", cnt("nowallet"), ""],
  ];
  $("#fsp-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v, sub]) =>
    `<div class="rbo-kpi${(fspF.kpi || null) === f && f ? " is-active" : ""}" data-kpi="${kpi}" data-fsp-kpi="${f || ""}" title="${escapeHtml(label)} - click to filter, click again to clear">` +
    `<span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span>` +
    `<span class="rbo-kpi-value">${v.toLocaleString()}</span><span class="rbo-sub">${escapeHtml(sub)}</span></div>`).join("");
  // day bars (first planned billing date of the account)
  const dRows = fspRows.filter((r) => fspMatch(r, "day"));
  const dMap = new Map(); dRows.forEach((r) => { const k = fspDay(r); const o = dMap.get(k) || { n: 0, nb: 0 }; o.n++; if (Number(r.not_billed_readings)) o.nb++; dMap.set(k, o); });
  const days = [...dMap.keys()].sort((a, b) => (a === "No reading") - (b === "No reading") || a.localeCompare(b));
  const max = days.reduce((m, k) => Math.max(m, dMap.get(k).n), 1);
  $("#fsp-days").innerHTML = days.map((k) => {
    const o = dMap.get(k); const past = k !== "No reading" && k < today;
    return `<button type="button" class="fsp-day${fspF.day === k ? " is-active" : ""}" data-fsp-day="${escapeHtml(k)}" title="${escapeHtml(k)}: ${o.n.toLocaleString()} account(s), ${o.nb.toLocaleString()} with a not-billed reading - click to filter">` +
      `<span class="fsp-day-bar"><span style="height:${Math.max(2, 100 * o.n / max)}%"></span><span class="fsp-day-nb" style="height:${100 * o.nb / max}%"></span></span>` +
      `<span class="fsp-day-n">${o.n.toLocaleString()}</span><span class="fsp-day-lbl${past ? "" : " is-future"}">${k === "No reading" ? "none" : escapeHtml(k.slice(5))}</span></button>`;
  }).join("") + `<div class="hint-text" style="width:100%;font-size:11px;">Bar = accounts whose planned billing date (highest of its cycle readings) is that day; red part = accounts with a not-billed cycle reading.</div>`;
  // wallet behaviour cards + tariff
  const bRows = fspRows.filter((r) => fspMatch(r, "beh"));
  const bMap = new Map(); bRows.forEach((r) => { const k = fspBeh(r); const o = bMap.get(k) || { n: 0, a: 0 }; o.n++; o.a += fspNum(r.wallet_amount); bMap.set(k, o); });
  const bTot = Math.max(1, bRows.length);
  const bKpi = (k) => (/Freeze/.test(k) ? "missing" : /Oustanding|Outstanding/.test(k) ? "pending" : /No wallet/.test(k) ? "case0" : "complete");
  $("#fsp-wallet-sub").textContent = `${bRows.filter((r) => r.id_wallet).length.toLocaleString()} wallet(s) · ${fspMoney(sumAmt(bRows))}`;
  $("#fsp-beh").innerHTML = `<div class="fbc-beh-cards">${[...bMap.entries()].sort((a, b) => b[1].n - a[1].n).map(([k, o]) =>
    `<button type="button" class="fbc-beh-card${fspF.beh === k ? " is-active" : ""}" data-kpi="${bKpi(k)}" data-fsp-beh="${escapeHtml(k)}">` +
    `<span class="fbc-beh-name">${escapeHtml(k)}</span><span class="fbc-beh-pct">${(100 * o.n / bTot).toFixed(1)}%</span>` +
    `<span class="fbc-beh-sub">${o.n.toLocaleString()} account(s)${o.a ? ` · amount ${fspMoney(o.a)}` : ""}</span></button>`).join("")}</div>`;
  const tRows = fspRows.filter((r) => fspMatch(r, "tariff"));
  const tMap = new Map(); tRows.forEach((r) => String(r.tariffs || "").split(", ").filter(Boolean).forEach((t) => tMap.set(t, (tMap.get(t) || 0) + 1)));
  $("#fsp-tariff").innerHTML = `<div class="fbc-beh-cards">${[...tMap.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) =>
    `<button type="button" class="fbc-beh-card${fspF.tariff === k ? " is-active" : ""}" data-kpi="services" data-fsp-tariff="${escapeHtml(k)}">` +
    `<span class="fbc-beh-name">${escapeHtml(k)}</span><span class="fbc-beh-pct">${n.toLocaleString()}</span><span class="fbc-beh-sub">accounts with this tariff</span></button>`).join("")}</div>`;
  // table (first 2000 rows drawn; KPIs / export use all)
  $("#fsp-table thead tr").innerHTML = FSP_COLS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  const vis = fspRows.filter((r) => fspMatch(r));
  $("#fsp-table tbody").innerHTML = vis.slice(0, 2000).map((r) => {
    const st = fspState(r); const over = FSP_KPI.overdue(r);
    return `<tr${over ? ' class="kpi-tint" data-kpi="missing"' : st === "Not billed" ? ' class="kpi-tint" data-kpi="pending"' : ""}>` + FSP_COLS.map(([k, , kind]) => {
      const raw = k === "state" ? st : r[k];
      let v = escapeHtml(String(raw ?? ""));
      if (kind === "date") v = escapeHtml(String(raw ?? "").slice(0, 10));
      else if (kind === "money") v = raw === "" || raw == null ? "" : fspMoney(fspNum(raw));
      else if (kind === "state") v = `<span class="rbo-pill" data-kpi="${st === "Billed" ? "complete" : st === "Not billed" ? (over ? "missing" : "pending") : "case0"}">${escapeHtml(st)}</span>`;
      else if (kind === "beh") v = r.id_wallet ? `${escapeHtml(r.behaviour_desc || "")} <small class="hint-text">${escapeHtml(r.cod_behaviour || "")}</small>` : `<span class="hint-text">no wallet</span>`;
      else if (kind === "detail") v = `<span style="font-size:11px;white-space:normal;">${v}</span>`;
      return `<td${kind === "num" || kind === "money" ? ' class="hx-num"' : kind === "mono" ? ' class="hx-mono"' : ""}>${v}</td>`;
    }).join("") + "</tr>";
  }).join("") || `<tr><td colspan="${FSP_COLS.length}" class="hint-text">No accounts match.</td></tr>`;
  $("#fsp-filtered-count").textContent = `${vis.length.toLocaleString()} of ${fspRows.length.toLocaleString()} accounts${vis.length > 2000 ? " (table shows the first 2,000 - export has all)" : ""} · wallet amount ${fspMoney(sumAmt(vis))}`;
  const act = [fspF.kpi ? `KPI: ${fspF.kpi}` : "", fspF.day ? `Planned: ${fspF.day}` : "", fspF.beh ? `Wallet: ${fspF.beh}` : "", fspF.tariff ? `Tariff: ${fspF.tariff}` : ""].filter(Boolean);
  $("#fsp-active-filters").textContent = act.join(" · ");
  $("#fsp-copy-btn").disabled = $("#fsp-export-btn").disabled = vis.length === 0;
}
$("#fsp-dash").addEventListener("click", (e) => {
  const k = e.target.closest("[data-fsp-kpi]");
  if (k) { const f = k.dataset.fspKpi || null; fspF.kpi = !f || fspF.kpi === f ? null : f; fspRender(); return; }
  for (const [attr, key] of [["data-fsp-day", "day"], ["data-fsp-beh", "beh"], ["data-fsp-tariff", "tariff"]]) {
    const t = e.target.closest(`[${attr}]`);
    if (t) { const v = t.getAttribute(attr); fspF[key] = fspF[key] === v ? null : v; fspRender(); return; }
  }
});
let fspSearchTimer = null;
$("#fsp-filter-search").addEventListener("input", () => {
  clearTimeout(fspSearchTimer);
  fspSearchTimer = setTimeout(() => {
    const toks = $("#fsp-filter-search").value.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
    fspTerms = toks.length ? new Set(toks) : null; fspRender();
  }, 250);
});
$("#fsp-clear-btn").addEventListener("click", () => { fspF = { kpi: null, day: null, beh: null, tariff: null }; fspTerms = null; $("#fsp-filter-search").value = ""; fspRender(); });
$("#fsp-detect-btn").addEventListener("click", async () => {
  const btn = $("#fsp-detect-btn");
  btn.disabled = true; fspLoaded = true;
  $("#fsp-summary").textContent = "Loading… (about a minute)";
  try {
    const data = await api("/api/fix-billing-campaign/subsidy-planned", { method: "POST", body: { billing_period: Number($("#fsp-bp").value) || 10000000237, cache: fbcCacheMode("planned", btn) } });
    fspRows = data.rows || [];
    $("#fsp-dash").hidden = false; $("#fsp-filter-row").hidden = false;
    $("#fsp-summary").textContent = `${fspRows.length.toLocaleString()} subsidized account(s) - period ${data.billing_period}, planned billing date = reading date + ${data.planned_days} days - ${fbcCacheNote(data)}.`;
    fspRender();
  } catch (err) {
    $("#fsp-summary").textContent = "";
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#fsp-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText(fspRows.filter((r) => fspMatch(r)).map((r) => r.account).join("\n")); showToast("Accounts copied."); } catch { showToast("Copy failed.", true); }
});
$("#fsp-export-btn").addEventListener("click", () => {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const keys = FSP_COLS.map(([k]) => k).concat(["cod_behaviour", "sub_services"]);
  const csv = [keys.map((k) => k.toUpperCase()).join(",")].concat(fspRows.filter((r) => fspMatch(r)).map((r) => keys.map((k) => q(k === "state" ? fspState(r) : r[k])).join(","))).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `subsidized_planned_billing_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

// ---- RJ 2026-10-24: DOUBLE ITB tab 2 "Double ITB - Sanitary only" ---------------------------
// "double ITB sanitary only (means the water is ok, but still have in sanitary)" -
// /api/double-itb/sanitary-only (double_itb.build_sanitary_only_query). KPI / period / reading
// type cards filter the table.
$$(".da-subnav-btn[data-ditb-sub]").forEach((btn) => btn.addEventListener("click", () => {
  const sub = btn.dataset.ditbSub;
  $$(".da-subnav-btn[data-ditb-sub]").forEach((b) => b.classList.toggle("is-active", b === btn));
  $$(".da-subpage[data-ditb-sub]").forEach((p) => p.classList.toggle("is-active", p.dataset.ditbSub === sub));
  if (sub === "sanonly" && !dsanLoaded) $("#dsan-detect-btn").click();
}));
let dsanRows = [], dsanLoaded = false, dsanF = { kpi: null, bp: null, rt: null };
const dsanSel = new Set();   // RJ 2026-11-19: selected Anomalous Sanitary ITB ids
function dsanUpdateSel() {
  const live = new Set(dsanRows.map((r) => String(r.anom_id_item_to_bill)));
  [...dsanSel].forEach((id) => { if (!live.has(id)) dsanSel.delete(id); });
  const btn = $("#dsan-generate-btn");
  if (btn) {
    btn.disabled = dsanSel.size === 0 || state.role === "viewer";
    btn.textContent = `📝 Generate Fix Script (${dsanSel.size.toLocaleString()})`;
  }
}
const dsanWater = (r) => (!r.water_niss ? "No water service" : Number(r.water_billed_count) > 0 ? "Water billed" : r.water_itbs ? "Water not billed yet" : "No water item for these dates");
const DSAN_KPI = {
  rebill: (r) => r.needs_rebilling === "1",
  zero: (r) => r.needs_rebilling !== "1",
  wbilled: (r) => dsanWater(r) === "Water billed",
  wother: (r) => dsanWater(r) !== "Water billed",
};
const dsanRt = (r) => r.reading_types || "(no reading)";
function dsanMatch(r, skip) {
  if (skip !== "kpi" && dsanF.kpi && !DSAN_KPI[dsanF.kpi](r)) return false;
  if (skip !== "bp" && dsanF.bp && (r.billing_period || r.id_billing_period) !== dsanF.bp) return false;
  if (skip !== "rt" && dsanF.rt && dsanRt(r) !== dsanF.rt) return false;
  const q = ($("#dsan-filter-search").value || "").trim().toLowerCase();
  if (q && ![r.niss, r.account, r.anom_id_item_to_bill, r.billed_id_item_to_bill, r.billed_id_bill, r.water_niss].some((v) => String(v ?? "").toLowerCase().includes(q))) return false;
  return true;
}
const DSAN_COLS = [
  ["niss", "Sanitary NISS", "mono"], ["account", "Account", "mono"], ["billing_period", "Billing period"],
  ["ini_date", "INI_DATE", "date"], ["end_date", "END_DATE", "date"],
  ["anom_id_item_to_bill", "Anomalous ITB (duplicate)", "mono"], ["billed_id_item_to_bill", "Billed ITB", "mono"],
  ["billed_id_bill", "Billed bill", "mono"], ["anom_ready_usage", "Ready usage", "num"],
  ["billed_consumption", "Consumption billed", "num"],   // RJ 2026-12-02
  ["needs_rebilling", "Rebilling", "reb"],
  ["reading_types", "Reading type"], ["water_niss", "Water NISS", "mono"], ["water", "Water (same dates)", "water"], ["water_itbs", "Water ITB(s)"],
];
function dsanRender() {
  const base = dsanRows.filter((r) => dsanMatch(r, "kpi"));
  const acc = (rows) => new Set(rows.map((r) => r.account)).size;
  const cards = [
    [null, "total", "🚿", "Sanitary duplicates (water OK)", base.length, `${acc(base).toLocaleString()} account(s)`],
    ["rebill", "missing", "💰", "Needs rebilling", base.filter(DSAN_KPI.rebill).length, "usage ≠ 0 and ≠ consumption billed"],
    ["zero", "complete", "0️⃣", "No rebilling", base.filter(DSAN_KPI.zero).length, "zero usage or already billed - cancel only"],
    ["wbilled", "services", "💧", "Water billed for these dates", base.filter(DSAN_KPI.wbilled).length, ""],
    ["wother", "case0", "❔", "Water not billed / no water", base.filter(DSAN_KPI.wother).length, "check the water side"],
  ];
  $("#dsan-kpi-row").innerHTML = cards.map(([f, kpi, icon, label, v, sub]) =>
    `<div class="rbo-kpi${f && dsanF.kpi === f ? " is-active" : ""}" data-kpi="${kpi}" data-dsan-kpi="${f || ""}" title="${escapeHtml(label)} - click to filter, click again to clear">` +
    `<span class="rbo-kpi-label"><span>${icon}</span>${escapeHtml(label)}</span>` +
    `<span class="rbo-kpi-value">${v.toLocaleString()}</span><span class="rbo-sub">${escapeHtml(sub)}</span></div>`).join("");
  const cardsOf = (rows, keyFn, attr, active) => {
    const m = new Map(); rows.forEach((r) => m.set(keyFn(r), (m.get(keyFn(r)) || 0) + 1));
    return `<div class="fbc-beh-cards">${[...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) =>
      `<button type="button" class="fbc-beh-card${active === k ? " is-active" : ""}" data-kpi="${/Removal|Disconnection/.test(k) ? "missing" : "services"}" ${attr}="${escapeHtml(k)}">` +
      `<span class="fbc-beh-name">${escapeHtml(k)}</span><span class="fbc-beh-pct">${n.toLocaleString()}</span>` +
      `<span class="fbc-beh-sub">${(100 * n / Math.max(1, rows.length)).toFixed(1)}%</span></button>`).join("") || "<span class='hint-text'>-</span>"}</div>`;
  };
  $("#dsan-bp").innerHTML = cardsOf(dsanRows.filter((r) => dsanMatch(r, "bp")), (r) => r.billing_period || r.id_billing_period, "data-dsan-bp", dsanF.bp);
  $("#dsan-rt").innerHTML = cardsOf(dsanRows.filter((r) => dsanMatch(r, "rt")), dsanRt, "data-dsan-rt", dsanF.rt);
  // RJ 2026-11-19: select rows -> same fix script as the Water & Electricity tab (/api/double-itb/generate)
  $("#dsan-table thead tr").innerHTML = `<th><input type="checkbox" id="dsan-select-all" title="Select / unselect every row shown" /></th>` +
    DSAN_COLS.map(([, l]) => `<th>${escapeHtml(l)}</th>`).join("");
  const vis = dsanRows.filter((r) => dsanMatch(r));
  $("#dsan-table tbody").innerHTML = vis.slice(0, 3000).map((r) =>
    `<tr${r.needs_rebilling === "1" ? ' class="kpi-tint" data-kpi="missing"' : ""}>` +
    `<td><input type="checkbox" data-dsan-id="${escapeHtml(r.anom_id_item_to_bill)}"${dsanSel.has(String(r.anom_id_item_to_bill)) ? " checked" : ""} /></td>` +
    DSAN_COLS.map(([k, , kind]) => {
      const raw = r[k];
      if (kind === "date") return `<td>${escapeHtml(String(raw ?? "").slice(0, 10))}</td>`;
      if (kind === "reb") return `<td>${raw === "1" ? '<span class="rbo-pill" data-kpi="missing">Rebill</span>' : Number(r.anom_ready_usage || 0) !== 0 ? '<span class="rbo-pill" data-kpi="complete" title="Billed consumption already equals the reading usage">Already billed</span>' : '<span class="rbo-pill" data-kpi="complete">Zero</span>'}</td>`;
      if (kind === "water") { const w = dsanWater(r); return `<td><span class="rbo-pill" data-kpi="${w === "Water billed" ? "complete" : "case0"}">${escapeHtml(w)}</span></td>`; }
      return `<td${kind === "num" ? ' class="hx-num"' : kind === "mono" ? ' class="hx-mono"' : ""}>${escapeHtml(String(raw ?? ""))}</td>`;
    }).join("") + "</tr>").join("") || `<tr><td colspan="${DSAN_COLS.length + 1}" class="hint-text">${dsanRows.length ? "No rows match." : "No Sanitary-only double ITB found."}</td></tr>`;
  const sa = $("#dsan-select-all");
  if (sa) sa.checked = vis.length > 0 && vis.slice(0, 3000).every((r) => dsanSel.has(String(r.anom_id_item_to_bill)));
  dsanUpdateSel();
  $("#dsan-filtered-count").textContent = `${vis.length.toLocaleString()} of ${dsanRows.length.toLocaleString()} rows · ${acc(vis).toLocaleString()} account(s)`;
  $("#dsan-active-filters").textContent = [dsanF.kpi ? `KPI: ${dsanF.kpi}` : "", dsanF.bp ? `Period: ${dsanF.bp}` : "", dsanF.rt ? `Reading: ${dsanF.rt}` : ""].filter(Boolean).join(" · ");
  $("#dsan-copy-btn").disabled = $("#dsan-export-btn").disabled = vis.length === 0;
}
$("#dsan-dash").addEventListener("click", (e) => {
  const k = e.target.closest("[data-dsan-kpi]");
  if (k) { const f = k.dataset.dsanKpi || null; dsanF.kpi = !f || dsanF.kpi === f ? null : f; dsanRender(); return; }
  for (const [attr, key] of [["data-dsan-bp", "bp"], ["data-dsan-rt", "rt"]]) {
    const t = e.target.closest(`[${attr}]`);
    if (t) { const v = t.getAttribute(attr); dsanF[key] = dsanF[key] === v ? null : v; dsanRender(); return; }
  }
});
$("#dsan-filter-search").addEventListener("input", () => dsanRender());
$("#dsan-clear-btn").addEventListener("click", () => { dsanF = { kpi: null, bp: null, rt: null }; $("#dsan-filter-search").value = ""; dsanRender(); });
$("#dsan-detect-btn").addEventListener("click", async () => {
  const btn = $("#dsan-detect-btn");
  btn.disabled = true; dsanLoaded = true;
  $("#dsan-summary").textContent = "Loading…";
  try {
    const data = await api("/api/double-itb/sanitary-only", { method: "POST" });
    dsanRows = data.rows || [];
    $("#dsan-dash").hidden = false; $("#dsan-filter-row").hidden = false;
    $("#dsan-summary").textContent = `${data.count.toLocaleString()} Sanitary duplicate item(s) where the Water is OK - ${data.account_count.toLocaleString()} account(s), ${data.needs_rebilling_count.toLocaleString()} need rebilling - ${(data.elapsed_ms / 1000).toFixed(1)}s.`;
    dsanRender();
  } catch (err) {
    // RJ 2026-12-02: "2nd tab does not bring anything" - a failed first load (logged out / tunnel down)
    // left the tab marked loaded with an empty summary, so re-opening the tab never retried. Show the
    // error and let the next tab click / Scan try again.
    dsanLoaded = false;
    $("#dsan-summary").textContent = `⚠ Could not load: ${err.message} - press Scan to retry.`;
    showToast(err.message, true);
  } finally {
    btn.disabled = false;
  }
});
$("#dsan-table").addEventListener("change", (e) => {
  if (e.target.id === "dsan-select-all") {
    dsanRows.filter((r) => dsanMatch(r)).slice(0, 3000).forEach((r) => {
      const id = String(r.anom_id_item_to_bill);
      if (e.target.checked) dsanSel.add(id); else dsanSel.delete(id);
    });
    dsanRender(); return;
  }
  const cb = e.target.closest("[data-dsan-id]"); if (!cb) return;
  if (cb.checked) dsanSel.add(cb.dataset.dsanId); else dsanSel.delete(cb.dataset.dsanId);
  dsanUpdateSel();
});
$("#dsan-generate-btn").addEventListener("click", async () => {
  const ids = [...dsanSel];
  if (!ids.length) { showToast("Check one or more rows first.", true); return; }
  const btn = $("#dsan-generate-btn");
  btn.disabled = true;
  try {
    const res = await api("/api/double-itb/generate", {
      method: "POST",
      body: {
        anom_ids: ids,
        user: $("#dsan-user").value.trim(), program: $("#dsan-program").value.trim(),
        creation_user: Number($("#dsan-creation-user").value) || 10000008456,
        batch: $("#dsan-batch").checked, clean: $("#dsan-clean").checked,
      },
    });
    $("#dsan-output").textContent = res.sql_text;
    sgShowRollback("dsan", res.rollback_sql);
    $("#dsan-gen-summary").textContent = `${res.itb_count} Sanitary item(s) to bill cancelled, ${res.reading_count} reading(s) set to Billed, ` +
      `${res.rebilling_count} rebilling activit${res.rebilling_count === 1 ? "y" : "ies"}.` +
      (res.warnings.length ? ` ${res.warnings.length} warning(s) - see the top of the script.` : "") + " Saved in History.";
    showToast("Fix script generated.");
  } catch (err) {
    showToast(err.message, true);
  } finally {
    dsanUpdateSel();
  }
});
$("#dsan-copy-script-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText($("#dsan-output").textContent); showToast("Script copied to clipboard."); }
  catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
});
$("#dsan-download-btn").addEventListener("click", () => {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([$("#dsan-output").textContent], { type: "text/plain" }));
  a.download = `${$("#dsan-program").value.trim() || "DOUBLE_ITB_SAN"}_double_itb_sanitary_fix.sql`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
$("#dsan-copy-btn").addEventListener("click", async () => {
  try { await navigator.clipboard.writeText([...new Set(dsanRows.filter((r) => dsanMatch(r)).map((r) => r.account))].join("\n")); showToast("Accounts copied."); } catch { showToast("Copy failed.", true); }
});
$("#dsan-export-btn").addEventListener("click", () => {
  const q = (v) => { v = String(v ?? ""); return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v; };
  const keys = DSAN_COLS.map(([k]) => k).concat(["id_billing_service", "id_billing_period", "anom_reading_count", "anom_creation_date", "billed_id_billing_period"]);
  const csv = [keys.map((k) => k.toUpperCase()).join(",")].concat(dsanRows.filter((r) => dsanMatch(r)).map((r) => keys.map((k) => q(k === "water" ? dsanWater(r) : r[k])).join(","))).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  a.download = `double_itb_sanitary_only_${new Date().toISOString().slice(0, 10)}.csv`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
// RJ 2026-12-20: the Campaign tab used to download all ~50k rows (~93 MB of JSON) before showing anything. Now the
// first FBC_PAGE_FIRST rows arrive and render at once, and the rest follow in the background in pages
// (/api/fix-billing-campaign/detect offset/limit - later pages always read the server's saved result, never re-run
// the query). The dashboard cards are complete when the last page is in; until then the summary says "loading".
function fbcSummaryText(data, loadingNote) {
  const accN = new Set(fbcRows.map((r) => r.account)).size;
  const canc = fbcRows.filter(fbcIsCancelled).length;
  const wN = new Set(fbcRows.filter((r) => r.has_wallet).map((r) => r.id_wallet)).size;
  const capped = data.row_cap && data.count >= data.row_cap ? ` (capped at ${Number(data.row_cap).toLocaleString()})` : "";
  if (loadingNote) return loadingNote;
  return `${accN.toLocaleString()} account(s) enrolled in fixed billing (EWA_GCCOM_FIXED_BILLING, active) - each with its latest successful request / RCCS ·${wN.toLocaleString()} wallet(s) · ${canc.toLocaleString()} cancelled RCCS (${fbcRows.filter((r) => r.has_wallet && fbcIsCancelled(r)).length.toLocaleString()} with a wallet) · ${new Set(fbcRows.filter((r) => fbcRccsN(r) > 1).map((r) => r.account)).size.toLocaleString()} account(s) marked Multi RCCS${capped} - successful requests after ${data.since} - ${fbcCacheNote(data)}.`;
}
async function fbcStreamRest(first, body, token) {
  const total = first.count || 0;
  let offset = fbcRows.length;
  while (offset < total) {
    if (token !== fbcLoadToken) return;   // a newer Scan started - drop this one
    $("#fbc-summary").textContent = `⏳ ${offset.toLocaleString()} of ${total.toLocaleString()} rows loaded - the first ${FBC_PAGE_FIRST.toLocaleString()} are in the grid already; the dashboard numbers are final when all rows are in…`;
    const more = await api("/api/fix-billing-campaign/detect", { method: "POST", body: { ...body, cache: "prefer", offset, limit: FBC_PAGE_NEXT } });
    if (token !== fbcLoadToken) return;
    if (more.cached_at !== first.cached_at) {   // the saved result was replaced meanwhile (idle refresh / Scan elsewhere)
      showToast("The data was refreshed while loading - reloading it.", true);
      const b = $("#fbc-detect-btn"); b.dataset.prefer = "1"; b.click();
      return;
    }
    const rows = more.rows || [];
    if (!rows.length) break;
    rows.forEach((r) => { r.category = fbcCategory(r); });
    for (const r of rows) fbcRows.push(r);
    offset += rows.length;
  }
  fbcMarkShared(fbcRows);
  fbcRecount();
  $("#fbc-summary").textContent = fbcSummaryText(first);
  fbcRender();
}
$("#fbc-detect-btn").addEventListener("click", async () => {
  const btn = $("#fbc-detect-btn");
  const token = ++fbcLoadToken;
  btn.disabled = true;
  $("#fbc-summary").textContent = "Loading (about 15s)…";
  try {
    const body = { scope: $("#fbc-scope").value, since: $("#fbc-since").value || "2026-10-16", cache: fbcCacheMode("detect", btn), offset: 0, limit: FBC_PAGE_FIRST };
    const data = await api("/api/fix-billing-campaign/detect", { method: "POST", body });
    if (token !== fbcLoadToken) return;
    window.fbcLastData = data;
    fbcRows = data.rows || [];
    fbcSel.clear();   // RJ 2026-10-25: a new Scan starts with no rows selected
    fbcRows.forEach((r) => { r.category = fbcCategory(r); });
    fbcMarkShared(fbcRows);
    fbcUpdateTerms();
    fbcEwaCols = data.ewa_columns || [];
    fbcF = { kpi: null, beh: null, rst: null, rtype: null, range: null, issue: null, fday: null };
    fbcShowSig = "";   // grid back to the first page
    if (data.cancelled_status) FBC_CANCELLED = data.cancelled_status;
    // RJ 2026-11-01: the "Cancelled RCCS - with a wallet" scope needs cancelled rows shown
    if ($("#fbc-scope").value === "cancelled_with_wallet") $("#fbc-incl-cancel").checked = true;
    fbcRecount();
    $("#fbc-dash").hidden = false; $("#fbc-filter-row").hidden = false; $("#fbc-range-row").hidden = false; $("#fbc-acts-title").hidden = false;
    // RJ 2026-10-28 / 10-29 / 11-01: one row per account + RCCS; all successful requests shown; cancelled included by default
    $("#fbc-summary").textContent = fbcSummaryText(data, data.has_more ? `⏳ ${fbcRows.length.toLocaleString()} of ${(data.count || 0).toLocaleString()} rows loaded - the rest are loading in the background…` : "");
    if (!data.has_more) $("#fbc-summary").textContent = fbcSummaryText(data);
    fbcRender();
    btn.disabled = false;
    if (data.has_more) await fbcStreamRest(data, body, token);
  } catch (err) {
    if (token === fbcLoadToken) { $("#fbc-summary").textContent = ""; showToast(err.message, true); }
  } finally {
    if (token === fbcLoadToken) btn.disabled = false;
  }
});
$("#fbc-copy-btn").addEventListener("click", async () => {
  const rows = fbcVisibleRows();
  const accs = [...new Set(rows.map((r) => r.account))];   // RJ 2026-10-25: rows are requests now - one line per account
  try { await navigator.clipboard.writeText(accs.join("\n")); showToast(`Copied ${accs.length} account(s).`); }
  catch { showToast("Copy failed - use Export CSV.", true); }
});
function fbcExportCsv(rows, fileName) {
  if (!rows.length) return;
  const keys = FBC_GROUPS.flatMap((g) => g[2].map((c) => c[0])).concat(["behaviour_desc", "att_credit_usage_desc", "id_wallet", "id_complaint", "req_id", "req_status"])
    .concat(fbcEwaCols.filter((c) => c !== "account" && c !== "id_payment_form"));
  const lines = [keys.join(",")].concat(rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")));
  const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url; a.download = fileName;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}
$("#fbc-export-btn").addEventListener("click", () => fbcExportCsv(fbcVisibleRows(), "fix_billing_campaign_2026.csv"));
// RJ 2026-10-25: export only the ticked rows (in the table's current sort order; selected rows
// hidden by a later filter are still exported - the counter shows how many are outside the filter)
$("#fbc-export-sel-btn").addEventListener("click", () => {
  const visible = fbcVisibleRows();
  const seen = new Set(visible.map(fbcKey));
  const rows = visible.filter((r) => fbcSel.has(fbcKey(r))).concat(fbcRows.filter((r) => fbcSel.has(fbcKey(r)) && !seen.has(fbcKey(r))));
  fbcExportCsv(rows, "fix_billing_campaign_2026_selected.csv");
  showToast(`Exported ${rows.length.toLocaleString()} selected row(s).`);
});

// ---- Clear the old script before every Generate (RJ 2026-10-08: "in all
// generate script functionality, always clean the old ones before generating
// new one, specifically in the double ITB"). Capture phase, so it runs
// before each page's own Generate handler: if that handler then fails or
// stops on a validation message, no stale script is left to be copied.
const SG_GEN_OUTPUTS = {
  "generate-update-btn": ["#script-output"],
  "generate-rollback-btn": ["#script-output"],
  "da-generate-btn": ["#da-output"],
  "da-cleanup-generate-btn": ["#da-cleanup-output"],
  "rv-generate-btn": ["#rv-script-output"],
  "wsh-generate-btn": ["#wsh-output"],
  "ditb-generate-btn": ["#ditb-output", "#ditb-gen-summary"],
  "dsan-generate-btn": ["#dsan-output", "#dsan-gen-summary"],
  "billiss-release-generate-btn": ["#billiss-release-output"],
  "biss2-generate-btn": ["#biss2-output"],
  "ibp-generate-btn": ["#ibp-output"],
  "usan-generate-btn": ["#usan-output", "#usan-gen-summary"],
  "rdisc-generate-btn": ["#rdisc-output", "#rdisc-gen-summary"],
};
const SG_GEN_CLEARED = "-- Previous script cleared (a new one appears here when Generate succeeds).";
// RJ 2026-10-09: rollback generated together with the fix (DOUBLE ITB, Case 1)
function sgShowRollback(prefix, sql) {
  const wrap = $(`#${prefix}-rollback-wrap`);
  if (!wrap) return;
  $(`#${prefix}-rollback`).textContent = sql || "";
  wrap.hidden = !sql;
}
document.addEventListener("click", async (e) => {
  const c = e.target.closest("[data-rb-copy]");
  if (c) {
    try { await navigator.clipboard.writeText($(c.dataset.rbCopy).textContent); showToast("Rollback copied to clipboard."); }
    catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
    return;
  }
  const d = e.target.closest("[data-rb-download]");
  if (d) {
    const url = URL.createObjectURL(new Blob([$(d.dataset.rbDownload).textContent], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url; a.download = d.dataset.rbName || "rollback.sql";
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  }
});

function sgClearScriptOutputs(sels) {
  sels.forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.textContent = el.tagName === "PRE" ? SG_GEN_CLEARED : "";
  });
}
document.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn || btn.disabled) return;
  if (SG_GEN_OUTPUTS[btn.id]) {
    sgClearScriptOutputs(SG_GEN_OUTPUTS[btn.id]);
    sgShowRollback(btn.id.replace(/-generate-btn$/, ""), "");   // old rollback goes too
    return;
  }
  if (btn.hasAttribute("data-rel-generate")) {
    const card = btn.closest(".biss-rel-card");
    card?.querySelector("[data-rel-output]") && (card.querySelector("[data-rel-output]").textContent = SG_GEN_CLEARED);
    card?.querySelector("[data-rel-summary]") && (card.querySelector("[data-rel-summary]").textContent = "");
  }
}, true);
// Copy / Download must never hand out the "cleared" placeholder as a script.
document.addEventListener("click", (e) => {
  const btn = e.target.closest("button");
  if (!btn || !/(copy|download)/i.test(btn.id + " " + [...btn.attributes].map((a) => a.name).join(" "))) return;
  const scope = btn.closest(".card, .biss-rel-card, .page") || document;
  const pre = scope.querySelector("pre.script-output");
  if (pre && pre.textContent.startsWith("-- Previous script cleared")) {
    e.stopImmediatePropagation();
    e.preventDefault();
    showToast("No script yet - Generate first.", true);
  }
}, true);

function hxInstallRefreshButtons() {
  Object.keys(HX_REFRESH).forEach((pageId) => {
    const header = document.querySelector(`#page-${pageId} > .page-header`);
    if (!header || header.querySelector(".hx-refresh-btn")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "hx-refresh-btn";
    btn.title = "Refresh data (keeps your filters)";
    btn.innerHTML = `<span class="hx-refresh-icon">⟳</span><span>Refresh</span>`;
    btn.addEventListener("click", () => hxRefreshPage(pageId, btn));
    header.classList.add("hx-has-refresh");
    header.appendChild(btn);
  });
}

// ---------------- Bill Issuance Validator: Case 2 / Case 3 release script
// for COMPLETE accounts (RJ 2026-10-04) ----------------
// Uses RJ's own UPDATE GCCOM_NOTICE_TMP template (5000NOTEMP -> 1000NOTEMP,
// bill ESTFAC0012). The server re-runs the case's detect with the last scan's
// scope and only keeps accounts that are still complete.
function bissRelPickedIds(kind) {
  if (kind === "case2") {
    // Checked complete accounts if any, else every complete account (server default).
    const picked = [...biss2Selected].map((i) => biss2Accounts[i]).filter((a) => a && a.complete);
    return [...new Set(picked.map((a) => String(a.id_payment_form)))];
  }
  // Case 3: a search narrows to the visible accounts; no search = all.
  if (!($("#biss3-search")?.value || "").trim()) return [];
  return [...new Set(biss3VisibleIndices().map((i) => String(biss3Rows[i].id_payment_form)))];
}

document.querySelectorAll(".biss-rel-card").forEach((card) => {
  const kind = card.dataset.bissRel;
  const q = (sel) => card.querySelector(sel);
  const out = q("[data-rel-output]");
  q("[data-rel-generate]").addEventListener("click", async () => {
    if (!bissRelScan[kind]) { showToast(kind === "case2" ? "Scan Terminated Accounts first." : "Scan Bills Complete first.", true); return; }
    const ids = bissRelPickedIds(kind);
    if (kind === "case3" && ($("#biss3-search")?.value || "").trim() && !ids.length) { showToast("No accounts match the search.", true); return; }
    const btn = q("[data-rel-generate]");
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = "Re-checking…";
    try {
      const res = await api("/api/bill-issuance/release-complete", {
        method: "POST",
        body: {
          case: kind, id_payment_forms: ids, ...bissRelScan[kind],
          program: q("[data-rel-program]").value.trim(),
          audit_user: q("[data-rel-user]").value.trim(),
          clean: q("[data-rel-clean]").checked,
        },
      });
      out.textContent = res.sql_text || "-- No complete accounts to release.";
      let msg = `${res.account_count} complete account(s) in the release script${ids.length ? " (selection)" : ""}.`;
      if (res.warnings && res.warnings.length) msg += " " + res.warnings.join(" ");
      // RJ 2026-10-07: the server re-checks live; if the page still shows
      // complete accounts but none are complete now, the data moved on
      // (e.g. the statement batch already processed the notices).
      const shown = kind === "case2" ? biss2Accounts.filter((a) => a.complete).length : biss3Rows.length;
      if (!res.account_count && shown) {
        msg += ` ⚠ The page still shows ${shown} complete account(s) from your last scan, but none are pending any more in the DB - press ⟳ Refresh / Scan again.`;
      }
      q("[data-rel-summary]").textContent = msg;
      showToast(`Release script generated: ${res.account_count} account(s).`);
    } catch (err) {
      showToast(err.message || "Generate failed.", true);
    } finally {
      btn.disabled = state.role === "viewer";
      btn.textContent = original;
    }
  });
  q("[data-rel-copy]").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(out.textContent); showToast("Release script copied to clipboard."); }
    catch (_) { showToast("Couldn't copy - select and copy manually.", true); }
  });
  q("[data-rel-download]").addEventListener("click", () => {
    const blob = new Blob([out.textContent], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `bill_issuance_${kind}_release_complete.sql`;
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
  });
});

// ---------------- Boot ----------------
(async function init() {
  try { hxCollapseInfo(); } catch (e) { console.error("hxCollapseInfo", e); }
  try { hxInstallRefreshButtons(); } catch (e) { console.error("hxInstallRefreshButtons", e); }
  loadServerInfo();
  const loggedIn = await checkSession();
  if (loggedIn) showApp();
  else showLogin();
})();
